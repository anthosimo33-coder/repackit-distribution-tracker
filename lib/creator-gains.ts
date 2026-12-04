/**
 * « GAINS » — ce que la page décide, isolé et testé (axe 5, maquettes A1/A2).
 *
 * Aucun montant n'est calculé ici : le cycle, sa répartition et le bonus de
 * chaque vidéo viennent du moteur de paie (convex/payments, convex/creatorVideos).
 * On choisit quoi montrer : quel cycle, quelle vidéo est la plus proche d'un
 * palier, combien de vidéos et de paliers résument un versement.
 */

type Cycle = { cycleStart: number; cycleEnd: number };

/** Le cycle EN COURS : celui qui contient maintenant, sinon le plus récent. */
export function currentCycle<T extends Cycle>(list: readonly T[], now: number): T | null {
  return list.find((p) => now >= p.cycleStart && now < p.cycleEnd) ?? list[0] ?? null;
}

type FixeGroup = {
  montantFixe: number;
  nbVideosCible: number;
  videoCount: number;
  fixed: number;
  seuilVuesFixe: number;
  groupViews: number;
  fixeBloque: boolean;
  minVuesParVideo?: number;
  videosSousMinimum?: number;
  /** Vidéos en plus qui ont pris la place d'une mission sous le minimum. */
  extrasRemplacantes?: number;
};

export type FixeProgress = {
  /** Vidéos publiées qui comptent pour le fixe ce cycle. */
  done: number;
  /** Objectif du cycle. */
  target: number;
  /** Seuil de vues du cycle qui débloque le fixe (0 = aucun). */
  seuil: number;
  groupViews: number;
  fixeBloque: boolean;
  /** Vidéos sous le minimum de vues par vidéo (fixe non dû), et ce minimum. */
  sousMinimum: number;
  minVues: number;
  /** Vidéos en plus entrées dans le fixe à la place d'une mission sous le minimum. */
  extrasRemplacantes: number;
};

/**
 * Où en est le FIXE du cycle : la barre « 12 vidéos publiées sur 30 ».
 *
 * Lu sur les groupes du breakdown qui portent un fixe — un barème à fixe nul
 * (celui des défis) n'a pas d'objectif à montrer. Plusieurs groupes (un barème
 * modifié en cours de cycle) s'additionnent. Sans aucune vidéo encore, le
 * breakdown est vide : on part du contrat, à zéro. `null` = pas de fixe.
 */
export function fixeProgress(
  groups: readonly FixeGroup[],
  terms: {
    montantFixe: number;
    nbVideosCible: number;
    seuilVuesFixe: number;
    minVuesParVideo: number;
  } | null,
): FixeProgress | null {
  const withFixe = groups.filter((g) => g.montantFixe > 0 || g.fixed > 0);
  if (withFixe.length === 0) {
    if (!terms || terms.montantFixe <= 0) return null;
    return {
      done: 0,
      target: terms.nbVideosCible,
      seuil: terms.seuilVuesFixe,
      groupViews: 0,
      fixeBloque: terms.seuilVuesFixe > 0,
      sousMinimum: 0,
      minVues: terms.minVuesParVideo,
      extrasRemplacantes: 0,
    };
  }
  const sum = (f: (g: FixeGroup) => number) => withFixe.reduce((s, g) => s + f(g), 0);
  return {
    done: sum((g) => g.videoCount),
    target: sum((g) => g.nbVideosCible),
    seuil: sum((g) => g.seuilVuesFixe),
    groupViews: sum((g) => g.groupViews),
    fixeBloque: withFixe.some((g) => g.fixeBloque),
    sousMinimum: sum((g) => g.videosSousMinimum ?? 0),
    minVues: Math.max(...withFixe.map((g) => g.minVuesParVideo ?? 0)),
    extrasRemplacantes: sum((g) => g.extrasRemplacantes ?? 0),
  };
}

/** Bonus du cycle : paliers par vidéo, paliers de cumul et primes de défi. */
export function cycleBonus(b: {
  videoBonusTotal: number;
  bonusTierCashTotal: number;
  challengeTotal: number;
}): number {
  return Math.round((b.videoBonusTotal + b.bonusTierCashTotal + b.challengeTotal) * 100) / 100;
}

type NextTier = { views: number; adds: number; progress: number };

/**
 * La vidéo la plus PROCHE de son palier suivant — la carte « Prochain palier ».
 *
 * `bonus.next` n'existe que si le palier peut encore tomber (fenêtre de paie
 * ouverte, mission payable : cf convex/missionVideoBonus). On prend la plus
 * avancée en proportion ; à égalité, celle qui rapporte le plus.
 */
export function closestNextTier<V extends { bonus: { next: NextTier | null } }>(
  videos: readonly V[],
): (V & { bonus: { next: NextTier } }) | null {
  let best: (V & { bonus: { next: NextTier } }) | null = null;
  let bestRatio = -1;
  for (const v of videos) {
    const n = v.bonus.next;
    if (!n || n.views <= 0) continue;
    const ratio = Math.min(1, n.progress / n.views);
    if (
      ratio > bestRatio ||
      (ratio === bestRatio && best !== null && n.adds > best.bonus.next.adds)
    ) {
      best = v as V & { bonus: { next: NextTier } };
      bestRatio = ratio;
    }
  }
  return best;
}

/** Les vidéos EN LIGNE, la plus récente d'abord — la liste « Mes vidéos ». */
export function onlineVideos<
  V extends { status: string; publishedAt: number | null },
>(videos: readonly V[]): (V & { publishedAt: number })[] {
  return videos
    .filter(
      (v): v is V & { publishedAt: number } =>
        v.publishedAt !== null && (v.status === "published" || v.status === "paid"),
    )
    .sort((a, b) => b.publishedAt - a.publishedAt);
}

/**
 * Ce qu'une vidéo a rapporté : sa base (fixe + vues, même plafond que la paie)
 * PLUS son bonus de palier. `null` tant qu'elle n'a rien de mesuré.
 */
export function videoEarned(v: { gain: number | null; bonus: { amount: number } }): number | null {
  if (v.gain === null && v.bonus.amount === 0) return null;
  return Math.round(((v.gain ?? 0) + v.bonus.amount) * 100) / 100;
}

/**
 * « 28 vidéos · 4 paliers » sous un versement.
 *
 * Un cycle payé est GELÉ : son breakdown n'a plus de groupes (convex/payments,
 * breakdown reconstitué des lignes), le nombre de vidéos se relit alors sur ses
 * lignes de fixe. Les paliers sont les bonus par vidéo, une ligne chacun.
 */
export function cycleCounts(p: {
  pricingBreakdown: { perPricing: readonly { videoCount: number }[]; videoBonuses: readonly unknown[] };
  lineItems: readonly { kind: string; detail?: { videoCount?: number } }[];
}): { videos: number; tiers: number } {
  const groups = p.pricingBreakdown.perPricing;
  const videos =
    groups.length > 0
      ? groups.reduce((s, g) => s + g.videoCount, 0)
      : p.lineItems
          .filter((li) => li.kind === "fixed")
          .reduce((s, li) => s + (li.detail?.videoCount ?? 0), 0);
  return { videos, tiers: p.pricingBreakdown.videoBonuses.length };
}

/**
 * Ce que la paie du cycle dit d'UNE vidéo, pour sa ligne dans « Mes vidéos ».
 *
 * - `replaces` : vidéo en plus entrée dans le fixe à la place d'une mission
 *   restée sous le minimum (`fixed` = la part qu'elle y touche).
 * - `outside` : vidéo en plus hors forfait (le fixe est resté aux missions).
 * - `underMin` : mission sous le minimum de vues, sans fixe.
 *
 * Lu sur les lignes `perAssignment` des cycles. Un cycle payé est gelé sans
 * elles : ses vidéos n'ont pas de note, l'écran dit seulement « En plus ».
 */
export type VideoPayNote =
  | { kind: "replaces"; replacedId: string; fixed: number }
  | { kind: "outside" }
  | { kind: "underMin" };

export function videoPayNotes(
  payments: readonly {
    pricingBreakdown: {
      perAssignment: readonly {
        assignmentId: string;
        fixed: number;
        sousMinimum: boolean;
        extra?: true;
        remplace?: string;
      }[];
    };
  }[],
): Map<string, VideoPayNote> {
  const out = new Map<string, VideoPayNote>();
  for (const p of payments) {
    for (const e of p.pricingBreakdown.perAssignment) {
      if (out.has(e.assignmentId)) continue;
      if (e.extra) {
        out.set(
          e.assignmentId,
          e.remplace !== undefined
            ? { kind: "replaces", replacedId: e.remplace, fixed: e.fixed }
            : { kind: "outside" },
        );
      } else if (e.sousMinimum) {
        out.set(e.assignmentId, { kind: "underMin" });
      }
    }
  }
  return out;
}
