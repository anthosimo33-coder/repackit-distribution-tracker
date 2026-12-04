/**
 * Progression créatrice — VIEW-MODEL PUR (testé Vitest), consommé par la carte
 * Accueil, l'écran Progression et l'overlay de célébration.
 *
 * Règle A6 : un module `convex/` ne peut pas importer `lib/`. La query serveur
 * (`convex/progression.ts`) ne fait donc que COLLECTER les données brutes
 * (cumul, grille de paliers, unlocks persistés, nb posts) ; toute la mise en
 * forme (échelle, prochain palier, progression 0..1, victoires, emoji) vit ICI,
 * réutilisée côté client. On RÉUTILISE `evaluateBonusTiers`/`BonusTier` du moteur
 * (jamais de duplication de la logique paliers).
 *
 * ARGENT : ce module ne calcule AUCUN dollar dû. Le cash crédité vient des
 * `bonusUnlocks` persistés (serveur) ; ici on n'expose que de l'AFFICHAGE. Une
 * récompense NATURE (physique) est `kind: "item"` SANS montant $ — jamais
 * additionnée à des dollars.
 */
import { evaluateBonusTiers, type BonusTier } from "./pricing-engine";

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Récompense d'un palier, prête à l'affichage. `item` = physique (jamais $). */
export type ProgressionReward =
  | { kind: "cash"; amount: number; emoji: string }
  // `label` porte la DONNÉE saisie par l'admin (tier.libelle) — jamais traduite.
  // `null` = aucune saisie : c'est à l'affichage de poser le repli
  // `progression.reward`, dans la langue du lecteur.
  | { kind: "item"; label: string | null; emoji: string };

/** Un unlock PERSISTÉ (brut serveur) — récompense figée au déblocage. */
export type ProgressionUnlock = {
  seuilVues: number;
  rewardType: "cash" | "nature";
  montant?: number;
  libelle?: string;
  unlockedAt: number;
};

/** Un barreau de l'échelle des récompenses du projet. */
export type LadderEntry = {
  threshold: number;
  reward: ProgressionReward;
  unlocked: boolean;
  /** Présent si un unlock persisté existe pour ce seuil (date de déblocage). */
  unlockedAt?: number;
};

/** Une victoire (badge léger) dérivée des données existantes. */
export type ProgressionVictory = {
  id: string;
  emoji: string;
  /** Clé i18n du libellé, résolue à l'affichage (lib/use-label). */
  labelKey: string;
  labelParams?: Record<string, string | number>;
  /** Compteur BRUT (« 3/10 ») : des chiffres, aucune langue. */
  hint?: string;
  /** ...ou une clé i18n quand l'indice est une phrase. */
  hintKey?: string;
  achieved: boolean;
  /** Avancement vers la victoire, dans [0, 1] (1 = atteinte). */
  progress: number;
};

/** Entrée brute (serveur) du view-model. */
export type ProgressionInput = {
  cumulViews: number;
  tiers: BonusTier[];
  unlocks: ProgressionUnlock[];
  publishedPostsCount: number;
};

/** View-model complet de la progression. */
export type ProgressionView = {
  cumulViews: number;
  publishedPostsCount: number;
  ladder: LadderEntry[];
  /** Récompense du prochain palier non franchi, ou null si tout est débloqué. */
  nextReward: ProgressionReward | null;
  nextThreshold: number | null;
  /** Fraction 0..1 de la barre vers le prochain palier (1 si tout débloqué). */
  progressToNext: number;
  /** Vues restantes avant le prochain palier (0 si aucun). */
  remainingViews: number;
  /** Total $ des paliers CASH débloqués (persistés). Affichage seulement. */
  cashUnlockedTotal: number;
  /** Récompenses PHYSIQUES débloquées (jamais des dollars). */
  itemsUnlocked: { label: string | null; emoji: string; unlockedAt: number }[];
  victories: ProgressionVictory[];
};

const CASH_EMOJI = "💶";
const DEFAULT_ITEM_EMOJI = "🎁";

// Dérivation emoji d'une récompense physique depuis son libellé libre (le schéma
// ne stocke pas d'emoji — édition en admin = follow-up). Défaut 🎁.
const ITEM_EMOJI_RULES: { re: RegExp; emoji: string }[] = [
  { re: /iphone|smartphone|t[ée]l[ée]phone|pixel|galaxy/i, emoji: "📱" },
  { re: /macbook|laptop|ordi|imac|\bpc\b/i, emoji: "💻" },
  { re: /ipad|tablet/i, emoji: "📱" },
  { re: /airpod|casque|[ée]couteur|headphone/i, emoji: "🎧" },
  { re: /watch|montre/i, emoji: "⌚" },
  { re: /voiture|\bcar\b|tesla|v[ée]hicule|scooter|moto/i, emoji: "🚗" },
  { re: /voyage|trip|vacances|travel|s[ée]jour/i, emoji: "✈️" },
  { re: /console|playstation|\bps5\b|xbox|nintendo|switch/i, emoji: "🎮" },
  { re: /cam[ée]ra|gopro|objectif|appareil photo/i, emoji: "📷" },
  { re: /v[ée]lo|bike/i, emoji: "🚲" },
];

/** Emoji d'affichage d'une récompense physique (dérivé du libellé). */
export function rewardEmoji(libelle?: string): string {
  const s = (libelle ?? "").trim();
  if (!s) return DEFAULT_ITEM_EMOJI;
  for (const r of ITEM_EMOJI_RULES) if (r.re.test(s)) return r.emoji;
  return DEFAULT_ITEM_EMOJI;
}

/** Récompense d'affichage d'un palier (cash → $, nature → item physique). */
export function rewardOf(tier: {
  rewardType: "cash" | "nature";
  montant?: number;
  libelle?: string;
}): ProgressionReward {
  if (tier.rewardType === "cash") {
    return { kind: "cash", amount: round2(tier.montant ?? 0), emoji: CASH_EMOJI };
  }
  const label = (tier.libelle ?? "").trim() || null;
  return { kind: "item", label, emoji: rewardEmoji(tier.libelle) };
}

/** Clamp d'une fraction dans [0, 1] (NaN/Inf → 0). */
export function clamp01(x: number): number {
  if (!Number.isFinite(x)) return 0;
  return Math.max(0, Math.min(1, x));
}

// Seuils GÉNÉRIQUES de victoires (badges) — distincts des paliers bonus du
// projet (qui, eux, viennent de la config, jamais en dur). Petit set volontaire.
const POST_MILESTONES = [1, 5, 10, 25] as const;
const VIEW_MILESTONES = [100_000, 1_000_000] as const;

/** Victoires (badges) dérivées à la lecture — aucune persistance. */
export function computeVictories(input: {
  cumulViews: number;
  publishedPostsCount: number;
  tiersUnlocked: number;
}): ProgressionVictory[] {
  const { cumulViews, publishedPostsCount, tiersUnlocked } = input;
  const out: ProgressionVictory[] = [];
  // Posts publiés.
  const postEmojis: Record<number, string> = {
    1: "🎬",
    5: "🎥",
    10: "📹",
    25: "🍿",
  };
  for (const m of POST_MILESTONES) {
    out.push({
      id: `posts-${m}`,
      emoji: postEmojis[m] ?? "🎬",
      labelKey:
        m === 1 ? "progression.firstVideo" : "progression.videosPublished",
      labelParams: { count: m },
      hint: `${publishedPostsCount}/${m}`,
      achieved: publishedPostsCount >= m,
      progress: clamp01(publishedPostsCount / m),
    });
  }
  // Vues cumulées (badges génériques).
  const viewEmojis: Record<number, string> = {
    100_000: "🔥",
    1_000_000: "🚀",
  };
  const viewLabelKeys: Record<number, string> = {
    100_000: "progression.views100k",
    1_000_000: "progression.views1m",
  };
  for (const m of VIEW_MILESTONES) {
    out.push({
      id: `views-${m}`,
      emoji: viewEmojis[m] ?? "🔥",
      labelKey: viewLabelKeys[m] ?? "progression.viewsGeneric",
      labelParams: { count: m },
      hintKey: "progression.hintViews",
      achieved: cumulViews >= m,
      progress: clamp01(cumulViews / m),
    });
  }
  // Premier palier de récompense débloqué.
  out.push({
    id: "tier-1",
    emoji: "🏆",
    labelKey: "progression.firstTier",
    hintKey: "progression.hintRewards",
    achieved: tiersUnlocked >= 1,
    progress: tiersUnlocked >= 1 ? 1 : 0,
  });
  return out;
}

/** Famille d'une victoire : `posts`, `views` ou `tier` (préfixe de l'id). */
export function victoryFamily(v: Pick<ProgressionVictory, "id">): string {
  return v.id.split("-")[0];
}

/**
 * LES VICTOIRES À MONTRER EN TÊTE (rangée de Gains) — au plus `max`.
 *
 * La PROCHAINE de chaque famille (la première non atteinte) passe toujours :
 * c'est ce qui donne un but (« 1/5 », « 18 % »). Le reste de la place va aux
 * victoires ATTEINTES, les plus hautes d'abord dans chaque famille — la 25ᵉ
 * vidéo dit plus que la 1re. Ordre de rendu : atteintes, puis prochaines.
 */
export function featuredVictories(
  victories: readonly ProgressionVictory[],
  max = 4,
): ProgressionVictory[] {
  const next: ProgressionVictory[] = [];
  const seen = new Set<string>();
  for (const v of victories) {
    const f = victoryFamily(v);
    if (!v.achieved && !seen.has(f)) {
      seen.add(f);
      next.push(v);
    }
  }
  const room = Math.max(0, max - next.length);
  const achieved = victories.filter((v) => v.achieved);
  // Par famille, la plus haute d'abord (l'ordre d'origine va du plus petit au
  // plus grand), puis tour à tour : la plus haute de chaque famille passe avant
  // la deuxième de n'importe laquelle.
  const byFamily = new Map<string, ProgressionVictory[]>();
  for (const v of achieved) {
    const f = victoryFamily(v);
    byFamily.set(f, [v, ...(byFamily.get(f) ?? [])]);
  }
  const kept = new Set<string>();
  for (let round = 0; kept.size < room; round++) {
    let added = false;
    for (const list of byFamily.values()) {
      if (kept.size >= room) break;
      if (round < list.length) {
        kept.add(list[round].id);
        added = true;
      }
    }
    if (!added) break;
  }
  return [...achieved.filter((v) => kept.has(v.id)), ...next].slice(0, max);
}

/**
 * Construit le view-model de progression à partir des données brutes serveur.
 * RÉUTILISE `evaluateBonusTiers` (moteur) pour crossed/nextTier/viewsToNext.
 */
export function buildProgression(input: ProgressionInput): ProgressionView {
  const cumulViews = Math.max(0, input.cumulViews);
  const sorted = [...input.tiers].sort((a, b) => a.seuilVues - b.seuilVues);
  const ev = evaluateBonusTiers(cumulViews, sorted);

  // Date de déblocage la plus PRÉCOCE par seuil (unlocks persistés).
  const unlockedAtByThreshold = new Map<number, number>();
  for (const u of input.unlocks) {
    const prev = unlockedAtByThreshold.get(u.seuilVues);
    if (prev === undefined || u.unlockedAt < prev) {
      unlockedAtByThreshold.set(u.seuilVues, u.unlockedAt);
    }
  }

  const ladder: LadderEntry[] = sorted.map((t) => {
    const unlockedAt = unlockedAtByThreshold.get(t.seuilVues);
    return {
      threshold: t.seuilVues,
      reward: rewardOf(t),
      unlocked: cumulViews >= t.seuilVues,
      ...(unlockedAt !== undefined ? { unlockedAt } : {}),
    };
  });

  // Progression vers le prochain palier : du seuil franchi le plus haut (ou 0)
  // jusqu'au prochain seuil.
  const next = ev.nextTier;
  const prevThreshold =
    ev.crossed.length > 0 ? ev.crossed[ev.crossed.length - 1].seuilVues : 0;
  const span = next ? next.seuilVues - prevThreshold : 0;
  const done = next ? cumulViews - prevThreshold : 0;
  const progressToNext = next ? clamp01(span > 0 ? done / span : 1) : 1;

  const cashUnlockedTotal = round2(
    input.unlocks
      .filter((u) => u.rewardType === "cash")
      .reduce((s, u) => s + (u.montant ?? 0), 0),
  );
  const itemsUnlocked = input.unlocks
    .filter((u) => u.rewardType === "nature")
    .map((u) => ({
      label: (u.libelle ?? "").trim() || null,
      emoji: rewardEmoji(u.libelle),
      unlockedAt: u.unlockedAt,
    }))
    .sort((a, b) => a.unlockedAt - b.unlockedAt);

  return {
    cumulViews,
    publishedPostsCount: Math.max(0, input.publishedPostsCount),
    ladder,
    nextReward: next ? rewardOf(next) : null,
    nextThreshold: next ? next.seuilVues : null,
    progressToNext,
    remainingViews: ev.viewsToNext ?? 0,
    cashUnlockedTotal,
    itemsUnlocked,
    victories: computeVictories({
      cumulViews,
      publishedPostsCount: input.publishedPostsCount,
      tiersUnlocked: ladder.filter((l) => l.unlocked).length,
    }),
  };
}
