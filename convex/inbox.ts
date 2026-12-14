/**
 * LA MESSAGERIE DE L'ADMIN — la liste des fils, tous projets confondus.
 *
 * Le bouton en bas à droite de l'admin la lit sur chaque page. Elle parcourt les
 * projets de la personne et ne garde que ceux où elle lit les créateurs
 * (`creators.read`), dans son périmètre de créateurs. Un projet sans le bloc est
 * SAUTÉ, il ne lève pas : la query est montée sur toutes les pages, une erreur
 * ici emporterait l'écran entier (cf. page-meurt-sur-bloc-voisin).
 *
 * Le fil lui-même (`missionThread.getTeamThread`) et la réponse
 * (`missionThread.sendTeamReply`) restent gardés projet par projet.
 *
 * Règles (qui attend, depuis quand, l'ordre) : convex/inboxModel.ts.
 */

import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { authedQuery, creatorScopeFor, hasPermission } from "./functions";
import { isInCreatorScope } from "./creatorScope";
import {
  derniereReaction,
  etatDuFil,
  INBOX_FENETRE_MS,
  plafonner,
  trierFils,
} from "./inboxModel";
import {
  filOuvertALEquipe,
  missionLabel,
  photoDuCreateur,
  teamFirstName,
  teamThreadMessages,
} from "./missionThread";

/** Les projets de la personne : tous pour un superadmin, sinon ses memberships. */
async function mesProjets(ctx: QueryCtx, userId: Id<"users">): Promise<Doc<"projects">[]> {
  const user = await ctx.db.get(userId);
  if (user?.role === "superadmin") return await ctx.db.query("projects").collect();
  const memberships = await ctx.db
    .query("memberships")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .collect();
  const projets: Doc<"projects">[] = [];
  for (const m of memberships) {
    const p = await ctx.db.get(m.projectId);
    if (p) projets.push(p);
  }
  return projets;
}

export const listInbox = authedQuery({
  args: {},
  handler: async (ctx) => {
    const maintenant = Date.now();
    const fils = [];
    // Lit-elle les créateurs quelque part ? Sinon l'écran ne montre pas de bouton.
    let lecteur = false;
    for (const projet of await mesProjets(ctx, ctx.userId)) {
      if (!(await hasPermission(ctx, ctx.userId, projet._id, "creators.read"))) continue;
      lecteur = true;
      const peutRepondre = await hasPermission(ctx, ctx.userId, projet._id, "creators.manage");
      const scope = await creatorScopeFor(ctx, ctx.userId, projet._id);
      const recents = await ctx.db
        .query("missionMessages")
        .withIndex("by_project_at", (q) =>
          q.eq("projectId", projet._id).gt("at", maintenant - INBOX_FENETRE_MS),
        )
        .collect();
      const missions = new Set<Id<"assignments">>();
      for (const m of recents) {
        if (isInCreatorScope(scope, m.creatorId)) missions.add(m.assignmentId);
      }
      const createurs = new Map<Id<"creators">, { doc: Doc<"creators"> | null; photoUrl: string | null }>();
      for (const id of missions) {
        const a = await ctx.db.get(id);
        if (!a) continue;
        const messages = await teamThreadMessages(ctx, a);
        const dernier = messages[messages.length - 1];
        if (!dernier) continue;
        // Une réaction plus récente que le dernier message : la ligne la montre.
        const r = derniereReaction(messages);
        let c = createurs.get(a.creatorId);
        if (!c) {
          c = {
            doc: await ctx.db.get(a.creatorId),
            photoUrl: await photoDuCreateur(ctx, a.projectId, a.creatorId),
          };
          createurs.set(a.creatorId, c);
        }
        fils.push({
          ...etatDuFil(messages),
          assignmentId: a._id,
          projectId: projet._id,
          projectSlug: projet.slug,
          projectName: projet.name,
          creator: {
            id: a.creatorId,
            name: c.doc?.name ?? a.creatorNameSnapshot ?? "—",
            locale: c.doc?.locale ?? null,
            photoUrl: c.photoUrl,
          },
          mission: await missionLabel(ctx, a),
          dernier: {
            from: dernier.from,
            kind: dernier.kind,
            text: dernier.text,
            at: dernier.at,
            author: dernier.author,
            mine: dernier.authorUserId !== null && dernier.authorUserId === ctx.userId,
            via: dernier.via,
          },
          reaction: r
            ? {
                emoji: r.reaction.emoji,
                mine: r.reaction.userId === ctx.userId,
                author: teamFirstName((await ctx.db.get(r.reaction.userId))?.name),
                /** Le message auquel elle répond. */
                text: r.message.text,
              }
            : null,
          canReply: peutRepondre && filOuvertALEquipe(a, c.doc),
        });
      }
    }
    const tries = plafonner(trierFils(fils));
    return {
      lecteur,
      fils: tries,
      aRepondre: tries.filter((f) => f.aRepondre).length,
    };
  },
});
