import { v } from "convex/values";
import { creatorQuery, adminViewAsMoneyQuery } from "./functions";
import type { QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { toCreatorVideo } from "./creatorVideos";
import { creatorVideoStatus } from "./creatorVideoStatus";
import { resolvePayCurrency } from "./payCurrency";
import type { Plateforme } from "./platforms";

/**
 * LA FICHE D'UNE VIDÉO PUBLIÉE (axe 4, maquette A3) — ses vues, ce qu'elle a
 * rapporté, le palier suivant, et chaque post.
 *
 * Aucun montant n'est calculé ici à côté du moteur : tout vient de
 * `toCreatorVideo`, la ligne de la vidéo sur la page Gains —
 *  - la BASE (fixe + CPM) : même plafond, même fenêtre J+30, mêmes posts warmup
 *    exclus que la paie ;
 *  - le BONUS : `evaluateVideoBonus(bonusTierViews, grille)`, la fonction et
 *    l'assiette du passage de paie en direct, sur la grille que la fiche montre
 *    déjà (convex/missionVideoBonus).
 *
 * Le montant affiché est donc ce que la vidéo VAUT aujourd'hui. Un bonus déjà
 * versé dans un cycle clos n'est pas redécompté (cf convex/videoBonusCarry) : la
 * paie, elle, ne verse que le complément.
 *
 * `null` : mission introuvable pour cette créatrice, ou pas encore en ligne.
 */
async function missionResultFor(
  ctx: QueryCtx,
  projectId: Id<"projects">,
  creatorId: Id<"creators">,
  id: Id<"assignments">,
) {
  const a = await ctx.db.get(id);
  if (!a || a.creatorId !== creatorId || a.projectId !== projectId) return null;
  const status = creatorVideoStatus(a, projectId);
  if (status !== "published" && status !== "paid") return null;
  const project = await ctx.db.get(projectId);
  const video = await toCreatorVideo(
    ctx,
    a,
    status,
    resolvePayCurrency(null, project?.payCurrency),
  );
  // Un post par plateforme, dans l'ordre des cibles : ses vues relevées et son
  // lien. Un post sans relevé garde `views: null` (« en cours de calcul »).
  const posts: { platform: Plateforme; views: number | null; url: string | null }[] = [];
  for (const t of a.targets ?? []) {
    if (!t.publicationId) continue;
    const pub = await ctx.db.get(t.publicationId);
    if (!pub) continue;
    posts.push({
      platform: t.platform,
      views: pub.latestSnapshotAt !== undefined ? (pub.vuesLatest ?? 0) : null,
      url: t.publishedUrl ?? pub.postUrl ?? null,
    });
  }

  return {
    status,
    publishedAt: video.publishedAt,
    views: video.views,
    base: video.gain ?? 0,
    bonus: video.bonus.amount,
    /** Paliers franchis, avec ce que chacun a ajouté (un seul si seul le plus haut compte). */
    tiers: video.bonus.tiers,
    next: video.bonus.next,
    currency: video.currency,
    capped: video.capped,
    payWindowClosed: video.payWindowClosed,
    viewsOutsideWindow: video.viewsOutsideWindow,
    posts,
  };
}

export type MissionResult = NonNullable<Awaited<ReturnType<typeof missionResultFor>>>;

/** La fiche de MA vidéo publiée. Filtré serveur par ctx.creatorId. */
export const getMyMissionResult = creatorQuery({
  args: { id: v.id("assignments") },
  handler: (ctx, { id }) => missionResultFor(ctx, ctx.projectId, ctx.creatorId, id),
});

/**
 * ADMIN view-as — même fiche pour la créatrice observée. Garde ARGENT : la
 * fiche porte des gains, elle se ferme comme « Mes vidéos » à un manager sans
 * `payments.manage`.
 */
export const getMissionResultAsAdmin = adminViewAsMoneyQuery({
  args: { id: v.id("assignments") },
  handler: (ctx, { id }) => missionResultFor(ctx, ctx.projectId, ctx.creatorId, id),
});
