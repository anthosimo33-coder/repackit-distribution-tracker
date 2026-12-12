/**
 * DÉTAIL DU CALCUL d'un cycle, pour le panneau déplié de l'écran Paiements :
 * « 10 vidéos × 16,67 € · Créatrice FR », « 312 236 vues × 1,65 € pour 1 000 vues ».
 *
 * RIEN N'EST RECALCULÉ ICI. Chaque chiffre est lu sur `perPricing`, la sortie du
 * moteur de paie (lib/pricing-engine ↔ convex/pricing), qui ne voit que le
 * barème FIGÉ de chaque vidéo — jamais le barème courant. Le montant d'une
 * ligne est celui du moteur (`fixed`, `cpm`) : l'addition des lignes retombe
 * donc sur le total affiché, au centime.
 *
 * Deux limites assumées :
 *  - « vues × taux » refait de tête peut différer de quelques centimes du
 *    montant : le moteur arrondit le CPM vidéo par vidéo ;
 *  - le NOM du barème est son nom actuel (le snapshot n'en porte pas).
 */

/** Un groupe de `perPricing` tel que l'écran le reçoit. */
export type DetailGroup = {
  pricingId: string;
  videoCount: number;
  nbVideosCible: number;
  montantFixe: number;
  fixePerVideo: number;
  fixed: number;
  cpm: number;
  seuilVuesFixe: number;
  groupViews: number;
  fixeBloque: boolean;
  minVuesParVideo?: number;
  videosSousMinimum?: number;
  extras?: number;
  extrasRemplacantes?: number;
  // Champs d'affichage du moteur. Absents d'une ligne rangée en cache avant
  // leur arrivée : l'écran garde alors l'ancien détail (cf pricingDetailLines).
  tauxCPM?: number;
  cpmViews?: number;
  cpmRogne?: number;
  videosPlafonnees?: number;
  videosAuFixe?: number;
  videosHorsForfait?: number;
};

export type FixeLine = {
  key: string;
  amount: number;
  /** Nom du barème, à poser sur cette ligne (null : pas d'étiquette). */
  pricingName: string | null;
  /** « {count} vidéos × {perVideo} ». */
  count: number;
  perVideo: number;
  /** Forfait plein : « {eligible} vidéos, forfait plein : {count} × {perVideo} ». */
  forfaitPlein: { eligible: number } | null;
  /** Seuil de vues non atteint : le fixe tombe à 0. */
  bloque: { views: number; seuil: number } | null;
  /** Missions sous le minimum de vues par vidéo : sans fixe. */
  sousMinimum: { count: number; min: number } | null;
  /** Vidéos en plus qui ont pris la place d'une mission sous le minimum. */
  extrasRemplacantes: number;
  /** Vidéos en plus restées sans fixe. */
  extrasSansFixe: number;
};

export type CpmLine = {
  key: string;
  amount: number;
  pricingName: string | null;
  views: number;
  taux: number;
  /** Plafond par vidéo atteint : sur combien de vidéos, et ce qu'il a retiré. */
  plafond: { videos: number; rogne: number } | null;
};

export type DetailLines = { fixe: FixeLine[]; cpm: CpmLine[] };

const groupKey = (g: DetailGroup, i: number) =>
  `${g.pricingId}:${g.montantFixe}:${g.nbVideosCible}:${g.tauxCPM ?? ""}:${i}`;

/**
 * Les lignes Fixe puis CPM d'un cycle, une par groupe de barème qui en porte.
 *
 * `null` = pas de détail à montrer, l'écran garde ses deux lignes de total :
 * cycle gelé (payé, `perPricing` vide) ou ligne en cache d'avant ces champs.
 */
export function pricingDetailLines(
  groups: readonly DetailGroup[],
  names: readonly { pricingId: string; name: string }[] | undefined,
): DetailLines | null {
  if (groups.length === 0) return null;
  if (groups.some((g) => g.tauxCPM === undefined || g.videosAuFixe === undefined)) return null;
  const nameOf = new Map((names ?? []).map((n) => [n.pricingId, n.name]));

  // Un barème sans fixe (CPM seul) n'a pas de ligne Fixe à 0 ; un barème sans
  // CPM (fixe seul) pas de ligne CPM à 0. Un montant non nul garde toujours sa
  // ligne, quoi que dise le contrat.
  const hasFixe = (g: DetailGroup) => g.montantFixe > 0 || g.fixed > 0;
  const hasCpm = (g: DetailGroup) => (g.tauxCPM ?? 0) > 0 || g.cpm > 0;
  const visibles = groups.filter((g) => hasFixe(g) || hasCpm(g));
  // Plusieurs barèmes dans le cycle : chaque ligne dit le sien, sinon une ligne
  // CPM sans nom ne se rattache à aucun fixe.
  const plusieurs = visibles.length > 1;

  const fixe: FixeLine[] = [];
  const cpm: CpmLine[] = [];
  groups.forEach((g, i) => {
    const name = nameOf.get(g.pricingId) ?? null;
    const key = groupKey(g, i);
    const sousMin = Math.max(0, g.videosSousMinimum ?? 0);
    const auFixe = Math.max(0, g.videosAuFixe ?? 0);
    const horsForfait = Math.max(0, g.videosHorsForfait ?? 0);
    const extras = Math.max(0, g.extras ?? 0);
    const remplacantes = Math.max(0, g.extrasRemplacantes ?? 0);
    if (hasFixe(g)) {
      fixe.push({
        key,
        amount: g.fixed,
        pricingName: name,
        // Bloqué par le seuil, aucune vidéo n'a de part : on compte celles qui
        // l'auraient eue, pour que « × 11,67 € » ait un sens.
        count: g.fixeBloque ? Math.max(0, g.videoCount - sousMin) : auFixe,
        perVideo: g.fixePerVideo,
        forfaitPlein: !g.fixeBloque && horsForfait > 0 ? { eligible: auFixe + horsForfait } : null,
        bloque: g.fixeBloque ? { views: g.groupViews, seuil: g.seuilVuesFixe } : null,
        sousMinimum: sousMin > 0 ? { count: sousMin, min: Math.max(0, g.minVuesParVideo ?? 0) } : null,
        extrasRemplacantes: remplacantes,
        extrasSansFixe: Math.max(0, extras - remplacantes),
      });
    }
    if (hasCpm(g)) {
      const rogne = Math.max(0, g.cpmRogne ?? 0);
      const plafonnees = Math.max(0, g.videosPlafonnees ?? 0);
      cpm.push({
        key,
        amount: g.cpm,
        pricingName: !hasFixe(g) || plusieurs ? name : null,
        views: Math.max(0, g.cpmViews ?? 0),
        taux: g.tauxCPM ?? 0,
        plafond: plafonnees > 0 && rogne >= 0.005 ? { videos: plafonnees, rogne } : null,
      });
    }
  });
  return { fixe, cpm };
}

/**
 * Taux CPM : 2 décimales au moins, 4 au plus. `formatMoney` arrondit au
 * centime, et un taux de 1,125 € s'y lirait 1,13 € — un faux tarif.
 */
export function formatCpmRate(n: number, currency: string | null | undefined, locale: string): string {
  const code = currency && currency.trim() !== "" ? currency.trim().toUpperCase() : null;
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
    ...(code === null ? {} : { style: "currency" as const, currency: code, currencyDisplay: "narrowSymbol" as const }),
  }).format(n);
}
