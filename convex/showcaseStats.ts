/**
 * LES COMPTEURS DE LA VITRINE (page d'accueil publique) — le calcul, seul.
 *
 * Deux chemins le prennent sur les MÊMES documents (publications et fiches du
 * projet en vitrine, index by_project) :
 *   - `showcase.getShowcaseStats`, en direct, quand le cache n'a pas de ligne ;
 *   - la passe horaire des décisions (`dashboardDecisions.computeDecisionsJson`),
 *     qui lit déjà ces documents et range le résultat dans `dashboardCache`
 *     (clé `showcaseStats`).
 * Une seule fonction pour les deux : le cache ne peut pas dire autre chose que
 * le calcul direct au même instant.
 *
 * Périmètre :
 *   - videos   : publications du projet, warmup compris (ce sont des vidéos
 *                réellement en ligne) ;
 *   - views    : somme des dernières vues relevées (`vuesLatest`) ;
 *   - accounts : comptes distincts qui ont publié ;
 *   - creators : fiches créateurs au statut « active ».
 */

export type ShowcaseStats = {
  videos: number;
  views: number;
  accounts: number;
  creators: number;
  firstPublishedAt: number | null;
};

export function showcaseStatsOf(
  publications: readonly { vuesLatest?: number; compte: string; datePubli: number }[],
  creators: readonly { status: string }[],
): ShowcaseStats {
  let views = 0;
  const accounts = new Set<string>();
  let firstPublishedAt: number | null = null;
  for (const p of publications) {
    if (typeof p.vuesLatest === "number") views += p.vuesLatest;
    if (p.compte) accounts.add(p.compte.toLowerCase());
    if (typeof p.datePubli === "number") {
      firstPublishedAt =
        firstPublishedAt === null
          ? p.datePubli
          : Math.min(firstPublishedAt, p.datePubli);
    }
  }
  return {
    videos: publications.length,
    views,
    accounts: accounts.size,
    creators: creators.filter((c) => c.status === "active").length,
    firstPublishedAt,
  };
}

/**
 * Relit la ligne du cache. `null` (ligne illisible ou d'une autre forme) : le
 * lecteur calcule en direct — jamais un zéro fabriqué.
 */
export function parseShowcaseStats(json: string): ShowcaseStats | null {
  let x: unknown;
  try {
    x = JSON.parse(json);
  } catch {
    return null;
  }
  if (x === null || typeof x !== "object") return null;
  const o = x as Record<string, unknown>;
  const entier = (k: string) => typeof o[k] === "number" && Number.isFinite(o[k]);
  if (!entier("videos") || !entier("views") || !entier("accounts") || !entier("creators")) {
    return null;
  }
  if (o.firstPublishedAt !== null && !entier("firstPublishedAt")) return null;
  return {
    videos: o.videos as number,
    views: o.views as number,
    accounts: o.accounts as number,
    creators: o.creators as number,
    firstPublishedAt: o.firstPublishedAt as number | null,
  };
}
