/**
 * LE FIL D'UNE MISSION — axe 6 de l'espace créatrice (maquettes A1 et A2).
 *
 * La créatrice et l'équipe s'écrivent SUR une mission :
 *  - le motif d'un refus y entre comme le premier message de l'équipe
 *    (`kind: "rejection"`, posé par `reviewVideoRejectCore`) ;
 *  - la créatrice répond depuis sa fiche, en un tap (réponses rapides) ou en
 *    écrivant ; l'équipe en est prévenue dans son groupe Telegram (événement
 *    « Message d'une créatrice ») ;
 *  - l'équipe répond par Claude (outil MCP `repondre_mission`) ; chaque réponse
 *    part aussi par email à la créatrice.
 *
 * Un refus d'AVANT le fil n'a pas de ligne ici : son motif n'était écrit que sur
 * la mission (`videoReviewFeedback`). Il est rendu comme un message de l'équipe
 * tant que la mission le porte, pour qu'aucune créatrice ne perde le motif d'une
 * vidéo à refaire le jour où le fil remplace l'encadré.
 *
 * Le texte franchit une frontière de rôle : rendu en TEXTE BRUT des deux côtés.
 */

import { v } from "convex/values";
import { internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { adminViewAsQuery, creatorMutation, creatorQuery } from "./functions";
import { ERR, err } from "./errorCodes";

import { BURST_MAX, BURST_WINDOW_MS, cleanMissionMessage, MISSION_MESSAGE_MAX, teamFirstName } from "./missionThreadModel";

export { BURST_MAX, BURST_WINDOW_MS, cleanMissionMessage, MISSION_MESSAGE_MAX, teamFirstName };

export type ThreadMessage = {
  id: string;
  from: "creator" | "team";
  kind: "message" | "rejection";
  text: string;
  at: number;
  /** Prénom de qui a écrit côté équipe ; `null` = inconnu (signé « l'équipe »). */
  author: string | null;
};

async function rowsOf(ctx: QueryCtx | MutationCtx, assignmentId: Id<"assignments">) {
  return ctx.db
    .query("missionMessages")
    .withIndex("by_assignment", (q) => q.eq("assignmentId", assignmentId))
    .collect();
}

/**
 * Les messages d'une mission, du plus ancien au plus récent, avec le motif d'un
 * refus d'avant le fil quand la mission le porte encore.
 */
export async function threadMessages(
  ctx: QueryCtx,
  a: Doc<"assignments">,
): Promise<ThreadMessage[]> {
  const rows = await rowsOf(ctx, a._id);
  const names = new Map<string, string | null>();
  const nameOf = async (userId: Id<"users"> | undefined) => {
    if (!userId) return null;
    if (!names.has(userId)) names.set(userId, teamFirstName((await ctx.db.get(userId))?.name));
    return names.get(userId) ?? null;
  };
  const out: ThreadMessage[] = [];
  const feedback = a.videoReviewFeedback?.trim();
  if (feedback && !rows.some((r) => r.kind === "rejection")) {
    // La décision de la Validation dit QUI a refusé (mesurée depuis octobre).
    const decisions = await ctx.db
      .query("videoReviews")
      .withIndex("by_assignment", (q) => q.eq("assignmentId", a._id))
      .collect();
    const refus = decisions
      .filter((d) => d.decision === "rejected")
      .sort((x, y) => y.decidedAt - x.decidedAt)[0];
    out.push({
      id: `refus-${a._id}`,
      from: "team",
      kind: "rejection",
      text: feedback,
      at: a.videoRejectedAt ?? refus?.decidedAt ?? a._creationTime,
      author: await nameOf(refus?.by),
    });
  }
  for (const r of rows) {
    out.push({
      id: r._id,
      from: r.from,
      kind: r.kind,
      text: r.text,
      at: r.at,
      author: r.from === "team" ? await nameOf(r.authorUserId) : null,
    });
  }
  return out.sort((x, y) => x.at - y.at);
}

async function threadFor(
  ctx: QueryCtx,
  projectId: Id<"projects">,
  creatorId: Id<"creators">,
  id: Id<"assignments">,
) {
  const a = await ctx.db.get(id);
  if (!a || a.creatorId !== creatorId || a.projectId !== projectId) return null;
  const project = await ctx.db.get(projectId);
  return {
    /** « l'équipe Snytch » : le nom du projet signe les messages de l'équipe. */
    projectName: project?.name ?? "",
    messages: await threadMessages(ctx, a),
  };
}

export type MissionThread = NonNullable<Awaited<ReturnType<typeof threadFor>>>;

/** Le fil de MA mission. Filtré serveur par ctx.creatorId. */
export const getMyMissionThread = creatorQuery({
  args: { id: v.id("assignments") },
  handler: (ctx, { id }) => threadFor(ctx, ctx.projectId, ctx.creatorId, id),
});

/** ADMIN view-as — le même fil, en lecture (aucun envoi par ce chemin). */
export const getMissionThreadAsAdmin = adminViewAsQuery({
  args: { id: v.id("assignments") },
  handler: (ctx, { id }) => threadFor(ctx, ctx.projectId, ctx.creatorId, id),
});

/**
 * La créatrice écrit sur le fil de SA mission (champ libre ou réponse rapide).
 * L'équipe est prévenue dans son groupe Telegram, si l'événement y est allumé.
 */
export const sendMyMissionMessage = creatorMutation({
  args: { id: v.id("assignments"), text: v.string() },
  handler: async (ctx, { id, text }) => {
    const a = await ctx.db.get(id);
    if (
      !a ||
      a.creatorId !== ctx.creatorId ||
      a.projectId !== ctx.projectId ||
      a.status === "cancelled"
    ) {
      throw err(ERR.ASSIGNMENT_NOT_FOUND, "Mission introuvable.");
    }
    const t = cleanMissionMessage(text);
    if (t === null) {
      throw err(ERR.MISSION_MESSAGE_INVALID, `Un message de 1 à ${MISSION_MESSAGE_MAX} caractères.`, { max: MISSION_MESSAGE_MAX });
    }
    const now = Date.now();
    const recents = await ctx.db
      .query("missionMessages")
      .withIndex("by_assignment", (q) => q.eq("assignmentId", id).gt("at", now - BURST_WINDOW_MS))
      .collect();
    if (recents.filter((m) => m.from === "creator").length >= BURST_MAX) {
      throw err(ERR.MISSION_MESSAGE_TOO_MANY, `Pas plus de ${BURST_MAX} messages en 10 minutes sur une mission.`, { max: BURST_MAX });
    }
    const messageId = await ctx.db.insert("missionMessages", {
      projectId: a.projectId,
      assignmentId: a._id,
      creatorId: a.creatorId,
      from: "creator",
      kind: "message",
      text: t,
      at: now,
    });
    await ctx.scheduler.runAfter(0, internal.notifications.notifyCreatorMessage, { messageId });
    return messageId;
  },
});

/** Le motif d'un refus entre dans le fil (appelé par `reviewVideoRejectCore`). */
export async function addRejectionMessage(
  ctx: MutationCtx,
  a: Doc<"assignments">,
  text: string,
  by: { userId?: Id<"users">; via?: "claude" },
): Promise<void> {
  await ctx.db.insert("missionMessages", {
    projectId: a.projectId,
    assignmentId: a._id,
    creatorId: a.creatorId,
    from: "team",
    kind: "rejection",
    text,
    ...(by.userId ? { authorUserId: by.userId } : {}),
    ...(by.via ? { via: by.via } : {}),
    at: Date.now(),
  });
}

/** L'équipe répond sur le fil ; la réponse part aussi par email. */
export async function addTeamReply(
  ctx: MutationCtx,
  a: Doc<"assignments">,
  text: string,
  by: { userId: Id<"users">; via?: "claude" },
): Promise<Id<"missionMessages">> {
  const t = cleanMissionMessage(text);
  if (t === null) {
    throw err(ERR.MISSION_MESSAGE_INVALID, `Un message de 1 à ${MISSION_MESSAGE_MAX} caractères.`, { max: MISSION_MESSAGE_MAX });
  }
  const messageId = await ctx.db.insert("missionMessages", {
    projectId: a.projectId,
    assignmentId: a._id,
    creatorId: a.creatorId,
    from: "team",
    kind: "message",
    text: t,
    authorUserId: by.userId,
    ...(by.via ? { via: by.via } : {}),
    at: Date.now(),
  });
  await ctx.scheduler.runAfter(0, internal.emails.sendMissionReply, { messageId });
  return messageId;
}

/** Le fil part avec la mission. */
export async function deleteThreadOf(
  ctx: MutationCtx,
  assignmentId: Id<"assignments">,
): Promise<void> {
  for (const r of await rowsOf(ctx, assignmentId)) await ctx.db.delete(r._id);
}

/**
 * Ce qu'il faut pour prévenir : l'alerte Telegram (message de la créatrice) et
 * l'email (réponse de l'équipe). `null` = message ou mission disparus.
 */
export const getMessageForNotify = internalQuery({
  args: { messageId: v.id("missionMessages") },
  handler: async (ctx, { messageId }) => {
    const m = await ctx.db.get(messageId);
    if (!m) return null;
    const a = await ctx.db.get(m.assignmentId);
    if (!a) return null;
    const creator = await ctx.db.get(a.creatorId);
    const campaign = a.scriptCombo ? await ctx.db.get(a.scriptCombo.campaignId) : null;
    const format = a.formatId ? await ctx.db.get(a.formatId) : null;
    const author = m.authorUserId ? await ctx.db.get(m.authorUserId) : null;
    const project = await ctx.db.get(a.projectId);
    return {
      projectId: a.projectId,
      assignmentId: a._id,
      creatorId: a.creatorId,
      creatorName: creator?.name ?? a.creatorNameSnapshot ?? "—",
      email: creator?.email ?? null,
      locale: creator?.locale ?? null,
      campaignName: campaign?.name ?? null,
      formatName: format?.name ?? null,
      hook: a.scriptHook ?? null,
      postDate: a.postDate ?? null,
      text: m.text,
      author: teamFirstName(author?.name),
      projectName: project?.name ?? "",
    };
  },
});
