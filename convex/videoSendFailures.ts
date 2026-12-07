/**
 * ENVOIS RATÉS — ce que le téléphone d'un créateur remonte quand une vidéo ne
 * part pas (table `videoSendFailures`), et sa lecture par l'équipe (écran
 * Validation, outil MCP `validation`).
 *
 * POURQUOI. Le 07/12/2026, un créateur « n'arrivait pas à déposer » sa vidéo.
 * Côté serveur : rien. Sa mission était restée « à faire », aucun fichier
 * n'était arrivé, aucune erreur dans les logs. Le format et le poids se
 * décident dans le navigateur, avant tout appel : un refus n'y laissait aucune
 * trace, et l'équipe ne pouvait que demander une capture d'écran.
 *
 * Écrit par le CRÉATEUR (ou le clippeur) sur SON projet, lu par qui valide les
 * vidéos (`review.manage`), dans son périmètre de créateurs.
 *
 * Les règles pures sont dans convex/videoSendFailureRules.
 */

import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { clipperMutation, creatorMutation, creatorScopeFor, permissionQuery, type ProjectQueryCtx } from "./functions";
import { filterByCreatorScope } from "./creatorScope";
import { ERR, err } from "./errorCodes";
import {
  ENVOIS_RATES_DEPUIS,
  ENVOIS_RATES_JOURS,
  LIMITES,
  VIDEO_SEND_CONTEXTS,
  VIDEO_SEND_FAILURE_KINDS,
  appareilDe,
  couper,
  videoArriveeDepuis,
} from "./videoSendFailureRules";

const JOUR_MS = 86_400_000;

/** Validateurs partagés par la table et la mutation (une seule liste). */
export const videoSendKindValidator = v.union(
  ...VIDEO_SEND_FAILURE_KINDS.map((k) => v.literal(k)),
);
export const videoSendContextValidator = v.union(
  ...VIDEO_SEND_CONTEXTS.map((c) => v.literal(c)),
);

const reportArgs = {
  context: videoSendContextValidator,
  kind: videoSendKindValidator,
  /** Le texte que le créateur a vu, dans sa langue. */
  message: v.string(),
  assignmentId: v.optional(v.id("assignments")),
  /** Code d'un refus de Jarvia (ConvexError), quand il y en a un. */
  code: v.optional(v.string()),
  httpStatus: v.optional(v.number()),
  /** Octets partis avant la coupure, et durée de l'envoi jusque-là. */
  sentBytes: v.optional(v.number()),
  elapsedMs: v.optional(v.number()),
  fileType: v.optional(v.string()),
  fileSize: v.optional(v.number()),
  fileName: v.optional(v.string()),
  userAgent: v.optional(v.string()),
};

type ReportArgs = {
  context: Doc<"videoSendFailures">["context"];
  kind: Doc<"videoSendFailures">["kind"];
  message: string;
  assignmentId?: Id<"assignments">;
  code?: string;
  httpStatus?: number;
  sentBytes?: number;
  elapsedMs?: number;
  fileType?: string;
  fileSize?: number;
  fileName?: string;
  userAgent?: string;
};

async function enregistrer(
  ctx: MutationCtx & { projectId: Id<"projects">; creatorId: Id<"creators"> },
  a: ReportArgs,
): Promise<null> {
  // La mission nommée doit être la sienne : même réponse « introuvable » que
  // les autres gestes du portail, pour ne rien confirmer d'une mission d'autrui.
  if (a.assignmentId !== undefined) {
    const m = await ctx.db.get(a.assignmentId);
    if (!m || m.creatorId !== ctx.creatorId) {
      throw err(ERR.ASSIGNMENT_NOT_FOUND, "Assignment introuvable.");
    }
  }
  const fini = (n: number | undefined) =>
    n !== undefined && Number.isFinite(n) && n >= 0 ? Math.round(n) : undefined;
  await ctx.db.insert("videoSendFailures", {
    projectId: ctx.projectId,
    creatorId: ctx.creatorId,
    context: a.context,
    kind: a.kind,
    message: couper(a.message, LIMITES.message) ?? "",
    ...(a.assignmentId !== undefined ? { assignmentId: a.assignmentId } : {}),
    ...(couper(a.code, 100) !== undefined ? { code: couper(a.code, 100) } : {}),
    ...(fini(a.httpStatus) !== undefined ? { httpStatus: fini(a.httpStatus) } : {}),
    ...(fini(a.sentBytes) !== undefined ? { sentBytes: fini(a.sentBytes) } : {}),
    ...(fini(a.elapsedMs) !== undefined ? { elapsedMs: fini(a.elapsedMs) } : {}),
    ...(a.fileType !== undefined ? { fileType: a.fileType.slice(0, LIMITES.fileType) } : {}),
    ...(fini(a.fileSize) !== undefined ? { fileSize: fini(a.fileSize) } : {}),
    ...(couper(a.fileName, LIMITES.fileName) !== undefined
      ? { fileName: couper(a.fileName, LIMITES.fileName) }
      : {}),
    ...(couper(a.userAgent, LIMITES.userAgent) !== undefined
      ? { userAgent: couper(a.userAgent, LIMITES.userAgent) }
      : {}),
    at: Date.now(),
  });
  return null;
}

/** Un envoi raté, remonté par le téléphone du créateur (mission, vidéo en plus). */
export const report = creatorMutation({
  args: reportArgs,
  handler: (ctx, args) => enregistrer(ctx, args),
});

/** Le même, depuis l'espace clippeur. */
export const reportClip = clipperMutation({
  args: reportArgs,
  handler: (ctx, args) => enregistrer(ctx, args),
});

/** Les envois ratés partent avec la mission (même règle que ses décisions). */
export async function supprimerEchecsDe(ctx: MutationCtx, assignmentId: Id<"assignments">): Promise<void> {
  const lignes = await ctx.db
    .query("videoSendFailures")
    .withIndex("by_assignment", (q) => q.eq("assignmentId", assignmentId))
    .collect();
  for (const l of lignes) await ctx.db.delete(l._id);
}

export type EnvoiRate = {
  _id: Id<"videoSendFailures">;
  at: number;
  creatorName: string;
  context: Doc<"videoSendFailures">["context"];
  kind: Doc<"videoSendFailures">["kind"];
  message: string;
  code: string | null;
  httpStatus: number | null;
  sentBytes: number | null;
  elapsedMs: number | null;
  fileType: string | null;
  fileSize: number | null;
  fileName: string | null;
  appareil: { os: string | null; appli: string | null } | null;
  /** La mission visée : son titre, son jour prévu, et si sa vidéo est arrivée depuis. */
  mission: {
    _id: Id<"assignments">;
    titre: string | null;
    postDate: number | null;
    arriveeDepuis: boolean;
  } | null;
};

/**
 * Les envois ratés des `ENVOIS_RATES_JOURS` derniers jours, le plus récent
 * d'abord, dans le périmètre de créateurs de qui lit. `mesureDepuis` dit depuis
 * quand on relève : avant, aucun échec n'était écrit (absent ≠ aucun).
 */
export async function listEnvoisRatesCore(
  ctx: ProjectQueryCtx,
): Promise<{
  lignes: EnvoiRate[];
  jours: number;
  mesureDepuis: string;
  /** Le relevé a commencé DANS la fenêtre : « aucun » ne vaut que depuis ce jour-là. */
  releveRecent: boolean;
}> {
  const depuis = Date.now() - ENVOIS_RATES_JOURS * JOUR_MS;
  const lignes = filterByCreatorScope(
    await ctx.db
      .query("videoSendFailures")
      .withIndex("by_project_at", (q) => q.eq("projectId", ctx.projectId).gte("at", depuis))
      .order("desc")
      .take(200),
    (l) => l.creatorId,
    await creatorScopeFor(ctx, ctx.userId, ctx.projectId),
  );
  const noms = new Map<Id<"creators">, string>();
  const missions = new Map<Id<"assignments">, Doc<"assignments"> | null>();
  const rows: EnvoiRate[] = [];
  for (const l of lignes) {
    if (!noms.has(l.creatorId)) noms.set(l.creatorId, (await ctx.db.get(l.creatorId))?.name ?? "—");
    let m: Doc<"assignments"> | null = null;
    if (l.assignmentId !== undefined) {
      if (!missions.has(l.assignmentId)) missions.set(l.assignmentId, await ctx.db.get(l.assignmentId));
      m = missions.get(l.assignmentId) ?? null;
    }
    rows.push({
      _id: l._id,
      at: l.at,
      creatorName: noms.get(l.creatorId) ?? "—",
      context: l.context,
      kind: l.kind,
      message: l.message,
      code: l.code ?? null,
      httpStatus: l.httpStatus ?? null,
      sentBytes: l.sentBytes ?? null,
      elapsedMs: l.elapsedMs ?? null,
      fileType: l.fileType ?? null,
      fileSize: l.fileSize ?? null,
      fileName: l.fileName ?? null,
      appareil: appareilDe(l.userAgent),
      mission: m
        ? {
            _id: m._id,
            titre: m.scriptHook ?? null,
            postDate: m.postDate ?? null,
            arriveeDepuis: videoArriveeDepuis(m.status),
          }
        : null,
    });
  }
  return {
    lignes: rows,
    jours: ENVOIS_RATES_JOURS,
    mesureDepuis: ENVOIS_RATES_DEPUIS,
    // Minuit à Paris le premier jour (UTC+1 en décembre) : à une heure près, sans effet.
    releveRecent: Date.parse(`${ENVOIS_RATES_DEPUIS}T00:00:00+01:00`) > depuis,
  };
}

/** Écran Validation : les envois ratés. Même bloc que la file. */
export const listRecent = permissionQuery("review.manage")({
  args: {},
  handler: (ctx) => listEnvoisRatesCore(ctx),
});
