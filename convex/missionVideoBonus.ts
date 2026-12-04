import type { QueryCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { evaluateVideoBonus, loadVideoBonusGrids } from "./pricing";

export type MissionVideoBonusGrid = {
  tiers: { seuilVues: number; montant: number }[];
  cumulative: boolean;
};

/**
 * GRILLE DE BONUS PAR VIDÉO du barème de CETTE mission — celle que la paie lui
 * appliquera : lue en direct sur le barème de son snapshot (cf
 * loadVideoBonusGrids), pas sur le barème courant de la créatrice, qui peut
 * avoir changé depuis l'attribution. Même exposition que `pricingSnapshot`
 * (l'écran la masque sans le droit « Paiements »). Paliers vides ou nuls
 * écartés, triés par seuil — comme le contrat (creatorTerms).
 *
 * Partagée par la fiche mission (convex/assignments), la fiche publiée
 * (convex/missionResult) et les vidéos de la page Gains (convex/creatorVideos).
 */
export async function missionVideoBonusOf(
  ctx: QueryCtx,
  a: Doc<"assignments">,
): Promise<MissionVideoBonusGrid | null> {
  const id = a.pricingSnapshot?.pricingId;
  if (!id) return null;
  const grid = (await loadVideoBonusGrids(ctx, a.projectId, [a])).get(id) ?? null;
  if (!grid) return null;
  const tiers = grid.tiers
    .filter((t) => t.montant > 0 && t.seuilVues > 0)
    .map((t) => ({ seuilVues: t.seuilVues, montant: t.montant }))
    .sort((x, y) => x.seuilVues - y.seuilVues);
  return tiers.length > 0 ? { tiers, cumulative: grid.cumulative === true } : null;
}

export type VideoBonusNow = {
  /** Ce que la vidéo touche AUJOURD'HUI en bonus. */
  amount: number;
  /** Paliers franchis, avec ce que chacun ajoute (un seul si seul le plus haut compte). */
  tiers: { views: number; amount: number }[];
  /**
   * Le palier suivant, seulement s'il peut encore tomber (fenêtre de paie
   * ouverte, mission payable). `adds` = ce qu'il AJOUTE : toute sa prime si les
   * paliers s'ajoutent, sinon l'écart avec la prime déjà gagnée.
   */
  next: { views: number; adds: number; progress: number } | null;
};

/**
 * Le bonus d'une vidéo à `views` vues (l'assiette `bonusTierViews` de la paie) :
 * MÊME fonction que le passage de paie en direct (`evaluateVideoBonus`), rien
 * de recalculé à côté. Le montant est ce que la vidéo VAUT aujourd'hui ; un
 * bonus déjà versé dans un cycle clos n'est pas redécompté (cf
 * convex/videoBonusCarry) : la paie, elle, ne verse que le complément.
 */
export function videoBonusNow(
  grid: MissionVideoBonusGrid | null,
  views: number,
  canRise: boolean,
): VideoBonusNow {
  const bonus = evaluateVideoBonus(views, grid);
  const current = bonus.amount;
  return {
    amount: current,
    tiers: grid?.cumulative
      ? bonus.crossed.map((t) => ({ views: t.seuilVues, amount: t.montant }))
      : bonus.crossed.length > 0
        ? [{ views: bonus.crossed[bonus.crossed.length - 1].seuilVues, amount: current }]
        : [],
    next:
      canRise && bonus.nextTier
        ? {
            views: bonus.nextTier.seuilVues,
            adds: grid?.cumulative
              ? bonus.nextTier.montant
              : Math.max(0, bonus.nextTier.montant - current),
            progress: views,
          }
        : null,
  };
}
