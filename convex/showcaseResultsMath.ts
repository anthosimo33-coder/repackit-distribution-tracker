import type { DisplayAmount } from "./currencyRate";

/**
 * LES RÉSULTATS DE LA VITRINE — les deux chiffres de la section « Les
 * résultats » de la page d'accueil publique : le CPM et le coût d'acquisition
 * d'un client de l'app en vitrine, depuis ses débuts.
 *
 * Ce module est PUR : il reçoit ce que la carte Rentabilité et l'onglet
 * Économie unitaire calculent déjà (mêmes fonctions, cf convex/showcaseResults)
 * et décide seulement de ce qui peut s'afficher. Un chiffre qui ne se calcule
 * pas proprement n'est jamais remplacé par un zéro ni par une valeur
 * approchée : la fonction rend `null` et le cache garde le dernier chiffre
 * juste (cf `refresh`).
 */

export type ShowcaseResults = {
  /** Paie versée aux créateurs pour 1 000 vues suivies, warmup compris. */
  cpm: number;
  /** Paie des vidéos de promo divisée par les nouveaux clients payants. */
  cac: number;
  /** Devise du REVENU : les deux montants y sont exprimés. */
  currency: string;
  /** Vues suivies du projet : le dénominateur du CPM. */
  views: number;
};

/** Le cumul de la carte Rentabilité, vues suivies TOUTES comptées. */
export type ShowcaseCpmInput = {
  /** Taux paie → revenu effectif ; `null` si les devises ne sont pas reliées. */
  fxRate: number | null;
  /** Coût créateurs cumulé, en devise de PAIE. */
  creatorCost: number;
  /** Vues suivies (toggle « inclure les non facturées »). */
  views: number;
  /** Devise du revenu. */
  currency: string | null;
};

/** La fenêtre « depuis le premier jour de données » de l'Économie unitaire. */
export type ShowcaseCacInput = {
  /** `false` sans client ou quand le garde-fou PostHog/Whop suspend la division. */
  canDivide: boolean;
  acquisition: DisplayAmount | null;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

export function showcaseResultsOf(
  cpm: ShowcaseCpmInput,
  cac: ShowcaseCacInput,
): ShowcaseResults | null {
  // Whop écrit ses devises en minuscules (« eur ») : rangée en code ISO.
  const currency = cpm.currency?.toUpperCase() ?? null;
  if (currency === null || !/^[A-Z]{3}$/.test(currency)) return null;
  // Sans taux, le coût reste en devise de paie : pas de CPM en devise du revenu.
  if (cpm.fxRate === null || !(cpm.fxRate > 0)) return null;
  if (!(cpm.views > 0) || !(cpm.creatorCost > 0)) return null;
  if (!cac.canDivide || cac.acquisition === null) return null;
  // Le coût d'acquisition n'est convertible que si le taux existe : resté en
  // devise de paie, il ne s'affiche pas à côté d'un CPM en devise du revenu.
  if (cac.acquisition.currency?.toUpperCase() !== currency) return null;
  if (!(cac.acquisition.value > 0)) return null;
  return {
    cpm: round2(((cpm.creatorCost * cpm.fxRate) / cpm.views) * 1000),
    cac: round2(cac.acquisition.value),
    currency,
    views: cpm.views,
  };
}

/**
 * Relit le JSON du cache. `null` pour une ligne illisible : la page d'accueil
 * masque alors la section, elle n'affiche jamais un chiffre douteux.
 */
export function parseShowcaseResults(json: string): ShowcaseResults | null {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (raw === null || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const positive = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x > 0;
  if (!positive(r.cpm) || !positive(r.cac) || !positive(r.views)) return null;
  if (typeof r.currency !== "string" || !/^[A-Z]{3}$/.test(r.currency)) return null;
  return { cpm: r.cpm, cac: r.cac, currency: r.currency, views: r.views };
}
