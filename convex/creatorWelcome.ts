import { adminViewAsQuery, creatorMutation, creatorQuery } from "./functions";
import type { Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";

/**
 * LES PREMIERS PAS (axe 8 de l'audit du 04/12) — ce qui n'est pas lié aux
 * comptes : le guide lu (étape « Comment tu es payée ») et la vidéo modèle de
 * « Tout est prêt ». L'état des comptes est dans `comptes.getMyWelcomeState`.
 */

/**
 * Elle a ouvert le guide : l'étape « Comment tu es payée » est faite. Posé une
 * fois, jamais réécrit (la 1re lecture fait foi).
 */
export const markMyGuideSeen = creatorMutation({
  args: {},
  handler: async (ctx) => {
    const creator = await ctx.db.get(ctx.creatorId);
    if (!creator || creator.guideSeenAt !== undefined) return { changed: false };
    await ctx.db.patch(ctx.creatorId, { guideSeenAt: Date.now() });
    return { changed: true };
  },
});

/**
 * « Regarder une vidéo modèle » (maquette A2) : avant sa première mission, elle
 * n'a pas encore de campagne. On lui montre la 1re vidéo exemple de la campagne
 * ACTIVE du projet modifiée le plus récemment — celle qui a le plus de chances
 * de lui être assignée. Aucune → pas de bouton.
 */
async function welcomeModelVideo(ctx: QueryCtx, projectId: Id<"projects">) {
  const campaigns = await ctx.db
    .query("scriptCampaigns")
    .withIndex("by_project", (q) => q.eq("projectId", projectId))
    .collect();
  const withVideo = campaigns
    .filter((c) => c.status === "active" && (c.modelVideos?.length ?? 0) > 0)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  return withVideo[0]?.modelVideos?.[0] ?? null;
}

export const getMyWelcomeModelVideo = creatorQuery({
  args: {},
  handler: async (ctx) => welcomeModelVideo(ctx, ctx.projectId),
});

export const getWelcomeModelVideoAsAdmin = adminViewAsQuery({
  args: {},
  handler: async (ctx) => welcomeModelVideo(ctx, ctx.projectId),
});
