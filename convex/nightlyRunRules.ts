/**
 * JOURNAL DU RELEVÉ DE NUIT — les règles, sans base (module pur, testé depuis
 * lib/nightly-run.test.ts).
 *
 * ── POURQUOI CE JOURNAL ───────────────────────────────────────────────────────
 * La nuit du 4 au 5 décembre 2026, la chaîne de lots s'est arrêtée à 0 h 36 :
 * 7 comptes Instagram relevés, environ 25 comptes actifs sans rien, et aucun
 * lot Snapchat ni Facebook. Sept jours plus tard, la cause n'était plus
 * vérifiable : les journaux Convex ne remontent qu'à une heure environ, et le
 * motif d'échec d'un post est effacé à son relevé réussi suivant. La chaîne ne
 * gardait son état que dans les arguments de ses lots, et ils disparaissent
 * avec elle.
 *
 * Désormais chaque run laisse un document (`nightlyRuns`) : le plan des lots,
 * le début et la fin de chacun, ce qu'il a relevé et son motif d'échec. Et une
 * veille (`veillerReleveDeNuit`, cron) constate une chaîne qui ne donne plus
 * signe de vie sans être allée au bout — le seul cas que l'alerte de fin de run
 * ne pouvait pas voir, puisqu'une chaîne arrêtée n'atteint jamais sa fin.
 */

/**
 * Silence au-delà duquel une chaîne non terminée est déclarée arrêtée.
 *
 * Un lot vit au plus 10 minutes (limite d'une action Convex), suivi de 30 à
 * 60 s de temporisation : entre deux signes de vie (début ou fin d'un lot), une
 * chaîne vivante ne reste jamais plus de ~11 minutes muette. 25 minutes laissent
 * plus du double, pour ne jamais alerter sur une chaîne simplement lente.
 */
export const NIGHTLY_STALL_MS = 25 * 60 * 1000;

/** Journal gardé 90 jours. */
export const NIGHTLY_RUN_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

export type CompteDuLot = { projectId: string; compte: string };

export type LotJournal = {
  plateforme: string;
  /** Posts visés par le lot. */
  cibles: number;
  /** Comptes du lot, un par (projet, @). */
  comptes: CompteDuLot[];
  /** Posé au DÉBUT du lot : un lot commencé sans fin est celui où la chaîne est morte. */
  debut?: number;
  fin?: number;
  /** Posts relevés (écrits) par le lot. */
  releves?: number;
  /** Pourquoi des posts n'ont pas été relevés, quand le lot le sait. */
  motif?: string;
};

export type RunJournal = {
  startedAt: number;
  lots: LotJournal[];
  /** Dernier signe de vie de la chaîne : démarrage, début ou fin d'un lot. */
  lastProgressAt: number;
  finishedAt?: number;
  interruptedAt?: number;
};

/** Comptes d'un lot, sans doublon, dans l'ordre de première apparition. */
export function comptesDesCibles(
  cibles: readonly { projectId: string; compte: string }[],
): CompteDuLot[] {
  const vus = new Set<string>();
  const out: CompteDuLot[] = [];
  for (const c of cibles) {
    const cle = `${c.projectId}\u0000${c.compte}`;
    if (vus.has(cle)) continue;
    vus.add(cle);
    out.push({ projectId: c.projectId, compte: c.compte });
  }
  return out;
}

/**
 * La chaîne s'est-elle arrêtée sans finir ? Vrai seulement pour un run ni
 * terminé ni déjà constaté arrêté, muet depuis plus de `NIGHTLY_STALL_MS`.
 * Déjà constaté ⇒ faux : on n'alerte qu'une fois par run.
 */
export function chaineArretee(run: RunJournal, now: number): boolean {
  if (run.finishedAt !== undefined) return false;
  if (run.interruptedAt !== undefined) return false;
  return now - run.lastProgressAt > NIGHTLY_STALL_MS;
}

/**
 * Le relevé de nuit est-il EN TRAIN de tourner ? Vrai pour un run ni terminé ni
 * constaté arrêté, qui a donné signe de vie depuis moins de `NIGHTLY_STALL_MS`.
 * Le relevé rapide s'efface tant que c'est vrai : les deux appellent les mêmes
 * pages TikTok et le même ScrapeCreators (le 5/12, le rapide relevait à 0 h 35
 * en pleine partie Instagram du nocturne). Une chaîne morte cesse de compter
 * au bout de 25 min — elle ne fait jamais taire le relevé rapide pour de bon.
 */
export function releveDeNuitEnCours(
  run: Pick<RunJournal, "finishedAt" | "interruptedAt" | "lastProgressAt"> | null,
  now: number,
): boolean {
  if (run === null) return false;
  if (run.finishedAt !== undefined) return false;
  if (run.interruptedAt !== undefined) return false;
  return now - run.lastProgressAt <= NIGHTLY_STALL_MS;
}

/** Le lot où la chaîne s'est arrêtée : le premier lot sans fin. */
export function lotDArret(run: RunJournal): { index: number; lot: LotJournal } | null {
  const index = run.lots.findIndex((l) => l.fin === undefined);
  return index === -1 ? null : { index, lot: run.lots[index] };
}

/**
 * Comptes que la chaîne n'a pas fini de relever, par projet : ceux d'un lot
 * jamais terminé (celui où elle est morte, et tous les suivants). Un compte
 * réparti sur plusieurs lots y figure dès qu'UN de ses lots n'a pas fini — il
 * n'a alors été relevé qu'en partie.
 */
export function comptesNonReleves(run: RunJournal): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const lot of run.lots) {
    if (lot.fin !== undefined) continue;
    for (const c of lot.comptes) {
      const liste = out.get(c.projectId) ?? [];
      if (!liste.includes(c.compte)) liste.push(c.compte);
      out.set(c.projectId, liste);
    }
  }
  return out;
}

const HEURE_PARIS = new Intl.DateTimeFormat("fr-FR", {
  timeZone: "Europe/Paris",
  hour: "numeric",
  minute: "2-digit",
  hourCycle: "h23",
});

/** « 0 h 36 » — l'heure de Paris, à la française. */
export function heureParis(ts: number): string {
  const parts = HEURE_PARIS.formatToParts(ts);
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  const m = parts.find((p) => p.type === "minute")?.value ?? "00";
  return `${h} h ${m}`;
}
