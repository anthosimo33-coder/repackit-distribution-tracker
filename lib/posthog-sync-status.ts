/**
 * État de la synchro PostHog du hub Analytics, tel que le cache le décrit :
 * ce qui a échoué, POURQUOI, et de quand datent les chiffres affichés.
 *
 * Avant (09/12/2026) : la clé API révoquée faisait échouer les 38 agrégats, et
 * l'écran disait « Dernière synchro : 09:45 » au-dessus de chiffres de la
 * veille, puis « synchronisation partielle — abArms, abFlippers, … » sans la
 * cause. Ce module rend ce que l'en-tête et le bandeau doivent dire. Pur.
 */

export interface SyncErrorRow {
  key: string;
  message: string;
  /** Dernière lecture réussie de l'agrégat ; null = inconnue. */
  okAt: number | null;
}

export type SyncCause = "cle" | "quota" | "delai" | "reseau" | "panne" | "autre";

/** Le message brut, sans le préfixe d'agrégat (« abExperiment: HTTP 403: … »). */
export function rawSyncMessage(message: string): string {
  return message.replace(/^[A-Za-z]+: (?=HTTP |network: |rate_limited|délai|réponse)/, "");
}

/** Classe un message d'échec de `runHogQL` (cf convex/posthogApi). */
export function syncCause(message: string): SyncCause {
  const m = rawSyncMessage(message);
  if (/^HTTP 40[13]\b/.test(m)) return "cle";
  if (/^rate_limited|^HTTP 429\b/.test(m)) return "quota";
  if (/^délai dépassé|^HTTP 504\b|max(imum)? execution time/i.test(m)) return "delai";
  if (/^network:/.test(m)) return "reseau";
  if (/^HTTP 5\d\d\b/.test(m)) return "panne";
  return "autre";
}

export interface SyncFailure {
  cause: SyncCause;
  keys: string[];
  /** Réponse brute du premier agrégat du groupe. */
  detail: string;
  /** Âge des chiffres les plus anciens du groupe ; null si un seul est inconnu. */
  oldestOkAt: number | null;
}

export interface SyncStatus {
  state: "ok" | "partial" | "failed";
  failures: SyncFailure[];
  failedCount: number;
  total: number;
  /** Âge des chiffres en échec les plus anciens, toutes causes ; null = inconnu. */
  oldestOkAt: number | null;
}

/** Plus petite date, ou null dès qu'une est inconnue : on ne rajeunit jamais un chiffre. */
function oldest(okAts: (number | null)[]): number | null {
  if (okAts.length === 0 || okAts.some((t) => t === null)) return null;
  return Math.min(...(okAts as number[]));
}

export function syncStatus(errors: readonly SyncErrorRow[], total: number): SyncStatus {
  const byCause = new Map<SyncCause, SyncErrorRow[]>();
  for (const e of errors) {
    const c = syncCause(e.message);
    byCause.set(c, [...(byCause.get(c) ?? []), e]);
  }
  const failures = [...byCause.entries()]
    .map(([cause, rows]) => ({
      cause,
      keys: rows.map((r) => r.key),
      detail: rawSyncMessage(rows[0].message),
      oldestOkAt: oldest(rows.map((r) => r.okAt)),
    }))
    .sort((a, b) => b.keys.length - a.keys.length);
  return {
    state: errors.length === 0 ? "ok" : errors.length >= total ? "failed" : "partial",
    failures,
    failedCount: errors.length,
    total: Math.max(total, errors.length),
    oldestOkAt: oldest(errors.map((e) => e.okAt)),
  };
}

const REESSAIE = "La synchro de l'heure suivante réessaie.";

const CAUSES: Record<
  SyncCause,
  { titre: string; pourquoi: string; quoiFaire: (envVar: string) => string }
> = {
  cle: {
    titre: "PostHog refuse la clé API",
    pourquoi:
      "Elle a été révoquée, supprimée ou a expiré, ou il lui manque le droit Query : Read.",
    quoiFaire: (envVar) =>
      `Pour réparer : une nouvelle clé personnelle dans ${envVar}, puis Actualiser.`,
  },
  quota: {
    titre: "PostHog a limité les appels",
    pourquoi: "Trop de requêtes en même temps.",
    quoiFaire: () => REESSAIE,
  },
  delai: {
    titre: "requêtes trop longues chez PostHog",
    pourquoi: "Elles ont dépassé le délai accordé.",
    quoiFaire: () => REESSAIE,
  },
  reseau: { titre: "PostHog injoignable", pourquoi: "", quoiFaire: () => REESSAIE },
  panne: {
    titre: "PostHog en panne",
    pourquoi: "L'erreur vient de chez eux.",
    quoiFaire: () => REESSAIE,
  },
  autre: { titre: "erreur inattendue", pourquoi: "", quoiFaire: () => "" },
};

export interface SyncNoticeGroup {
  /** « PostHog refuse la clé API » */
  titre: string;
  /** Ce que la cause veut dire ; vide si rien d'utile à dire. */
  pourquoi: string;
  /** Ce qui est touché et depuis quand. */
  portee: string;
  /** Quoi faire ; vide si rien d'utile à dire. */
  quoiFaire: string;
  /** Réponse brute de PostHog. */
  detail: string;
}

export interface SyncNotice {
  /** « Synchro PostHog en échec » / « Synchro PostHog partielle » */
  titre: string;
  groupes: SyncNoticeGroup[];
  /** Ce qui ne dépend pas de PostHog — seulement quand tout a échoué. */
  aJour: string | null;
}

const agregats = (n: number) => (n === 1 ? "1 agrégat" : `${n} agrégats`);

/**
 * Le bandeau, en phrases. `fmt` formate un instant (l'écran passe son format
 * d'en-tête, les tests un format fixe).
 */
export function syncNotice(
  status: SyncStatus,
  envVar: string | null,
  fmt: (ms: number) => string,
): SyncNotice | null {
  if (status.state === "ok") return null;
  const total = status.state === "failed";
  const depuis = (okAt: number | null, n: number) =>
    okAt === null
      ? `${n === 1 ? "n'est" : "ne sont"} plus à jour (dernière lecture réussie inconnue)`
      : `${n === 1 ? "date" : "datent"} du ${fmt(okAt)}`;
  return {
    titre: total ? "Synchro PostHog en échec" : "Synchro PostHog partielle",
    groupes: status.failures.map((f) => {
      const n = f.keys.length;
      const portee = total && status.failures.length === 1
        ? `Les ${agregats(n)} PostHog ${depuis(f.oldestOkAt, n)}.`
        : `${agregats(n)} sur ${status.total} ${depuis(f.oldestOkAt, n)} : ${f.keys.join(", ")}.`;
      return {
        titre: CAUSES[f.cause].titre,
        pourquoi: CAUSES[f.cause].pourquoi,
        portee,
        quoiFaire: CAUSES[f.cause].quoiFaire(envVar ?? "la variable d'env de la clé PostHog"),
        detail: f.detail,
      };
    }),
    aJour: total ? "Revenus Whop, coûts et vues Jarvia restent à jour." : null,
  };
}
