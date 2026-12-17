/**
 * « Plus de nouvelles missions » dès qu'une créatrice a demandé la fermeture de
 * son compte (cf convex/accountDeletion.ts).
 *
 * Module à part, sans dépendance lourde : il est importé par les chemins qui
 * CRÉENT une mission (assignFormat, assignScriptCampaignCore — qui sert aussi le
 * Pilote et le MCP —, createChallengeAssignment, extraVideos.create). Le placer
 * dans accountDeletion.ts créerait un cycle d'imports avec convex/creators.ts.
 */
import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { ERR, err } from "./errorCodes";
import { resolveCreatorKind } from "./roles";

/** Sa demande en cours, s'il y en a une. */
export async function pendingDeletionOf(
  ctx: QueryCtx,
  userId: Id<"users">,
): Promise<Doc<"accountDeletionRequests"> | null> {
  const rows = await ctx.db
    .query("accountDeletionRequests")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .collect();
  return rows.find((r) => r.status === "pending") ?? null;
}

/**
 * Refuse une nouvelle mission sur une fiche créatrice dont la titulaire a
 * demandé la suppression. Les fiches talent et clippeur ne sont pas concernées :
 * la fermeture depuis l'app ne porte que sur les fiches créatrice.
 */
export async function assertAcceptsNewMissions(
  ctx: QueryCtx,
  creator: Doc<"creators">,
): Promise<void> {
  if (creator.userId === undefined) return;
  if (resolveCreatorKind(creator.kind) !== "partner") return;
  if ((await pendingDeletionOf(ctx, creator.userId)) === null) return;
  throw err(
    ERR.CREATOR_DELETION_PENDING,
    `Suppression du compte demandée (${creator.name}) : plus de nouvelle mission.`,
    { name: creator.name },
  );
}
