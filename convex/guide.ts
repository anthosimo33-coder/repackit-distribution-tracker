import {
  creatorQuery,
  permissionMutation,
  permissionQuery,
} from "./functions";
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";

/**
 * P7 — guide « Comment ça marche » du projet (markdown, éditable admin, lu par
 * les créateurs). Un seul row par projet (upsert). Si aucun row, on renvoie un
 * placeholder de départ (seed implicite, `isDefault`) : c'est le texte de départ
 * de l'éditeur admin. Côté créatrice, `isDefault` affiche le guide par défaut
 * TRADUIT et chiffré sur son barème (components/portal/DefaultGuide) — ce texte
 * en est la version markdown, à garder alignée.
 */

export const DEFAULT_GUIDE = `# Comment ça marche

Quatre étapes, toujours les mêmes.

## 1. Tu reçois un script
Il arrive dans **Missions**, avec le jour où le publier.

## 2. Tu tournes et tu envoies
Suis le script, puis envoie ta vidéo depuis la mission.

## 3. L'équipe valide
En général en 20 minutes. Si elle te demande de refaire, le motif est dans la
mission.

## 4. Tu publies et tu colles le lien
Le jour prévu, sur chaque réseau. Lien collé, la vidéo compte pour ta paie.

## Comment tu es payée
Ton barème est dans **Gains → Mon contrat** : le montant par vidéo, et les
bonus selon les vues.
`;

async function readGuide(ctx: QueryCtx, projectId: Id<"projects">) {
  const row = await ctx.db
    .query("projectGuide")
    .withIndex("by_project", (q) => q.eq("projectId", projectId))
    .first();
  return {
    content: row?.content ?? DEFAULT_GUIDE,
    updatedAt: row?.updatedAt ?? null,
    isDefault: row === null,
  };
}

/** Lecture créateur (isolé : ctx.projectId du creator courant). */
export const getMyGuide = creatorQuery({
  args: {},
  handler: async (ctx) => readGuide(ctx, ctx.projectId),
});

/** Lecture admin (page d'édition). */
export const getGuideForAdmin = permissionQuery("guide.manage")({
  args: {},
  handler: async (ctx) => readGuide(ctx, ctx.projectId),
});

/** Upsert du guide (admin). Au plus un row par projet. */
export const updateProjectGuide = permissionMutation("guide.manage")({
  args: { content: v.string() },
  handler: async (ctx, { content }) => {
    const existing = await ctx.db
      .query("projectGuide")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .first();
    const now = Date.now();
    if (existing) {
      await ctx.db.patch(existing._id, { content, updatedAt: now });
    } else {
      await ctx.db.insert("projectGuide", {
        projectId: ctx.projectId,
        content,
        updatedAt: now,
      });
    }
  },
});
