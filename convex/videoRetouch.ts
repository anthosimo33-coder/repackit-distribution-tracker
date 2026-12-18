/**
 * RETOUCHE D'UNE VIDÉO EN VALIDATION — couper les blancs, accélérer ×1,25, ou
 * les deux (décision du 15/12/2026, cf lib/video-retouch.ts pour le traitement).
 *
 * Le circuit, sans secret ni variable d'environnement :
 *  1. l'écran Validation appelle `startVideoRetouch` → la mission passe en
 *     « retouche en cours », identifiée par `retouchStartedAt` ;
 *  2. l'écran appelle la route Next `/api/video-retouch`, qui lit le travail
 *     (`retouchJob`) et dépose son résultat (`retouchUploadUrl`,
 *     `finishVideoRetouch` / `failVideoRetouch`) AVEC LA SESSION de l'admin :
 *     la route n'accepte aucune URL du navigateur, c'est Convex qui lui dit
 *     quoi lire, et chaque appel repasse par le droit « review.manage » ;
 *  3. la décision tranche : « Valider la version coupée » fait du fichier
 *     retouché LA vidéo soumise (le créateur la récupère, cf `applyRetouch`),
 *     l'originale validée, un refus ou un renvoi effacent la retouche.
 *
 * Un passage remplacé (nouveau choix, décision prise pendant le calcul) qui
 * rend quand même son fichier le voit effacé : seul le passage en cours écrit.
 */

import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { PatchMissionNeutre } from "./creatorActivity";
import { ERR, err } from "./errorCodes";
import {
  e2eMutation,
  permissionMutation,
  permissionQuery,
  requireCreatorInScope,
} from "./functions";
import { STREAM_PUBLIC_BASE } from "./mcpVideo";
import { deleteStorageBestEffort } from "./storageCleanup";
import { isRetouchStale } from "./videoRetouchPlan";
import { urlVideo } from "./r2";

const retouchModeV = v.union(v.literal("cut"), v.literal("speed"), v.literal("both"));

/** Les champs de la retouche remis à zéro — à étaler dans un `patch`. */
export const RETOUCH_CLEARED = {
  retouchMode: undefined,
  retouchStatus: undefined,
  retouchStartedAt: undefined,
  retouchStorageId: undefined,
  retouchSourceSec: undefined,
  retouchOutputSec: undefined,
  retouchBlanksRemoved: undefined,
  retouchNoBlanks: undefined,
} as const;

/**
 * Efface le fichier retouché en attente (s'il y en a un) et rend le patch qui
 * vide les champs. Pour l'originale validée, le refus, le renvoi, la
 * publication : la retouche n'a plus d'objet.
 */
export async function clearRetouch(
  ctx: MutationCtx,
  a: Doc<"assignments">,
): Promise<typeof RETOUCH_CLEARED> {
  if (a.retouchStorageId) await deleteStorageBestEffort(ctx, a.retouchStorageId);
  return RETOUCH_CLEARED;
}

/**
 * « Valider la version retouchée » : le fichier retouché DEVIENT la vidéo
 * soumise. Tout ce qui lit la vidéo d'une mission (l'écran « à publier » du
 * créateur, son téléchargement, la purge à la publication, l'archive d'une
 * mission supprimée) prend alors la bonne sans rien savoir de la retouche.
 * L'original est effacé, sa copie Stream aussi, et le fichier retouché part en
 * copie Stream à son tour. Restent la vitesse et les durées, pour que l'écran du
 * créateur dise ce qui a changé.
 */
export async function applyRetouch(
  ctx: MutationCtx,
  a: Doc<"assignments">,
): Promise<PatchMissionNeutre> {
  if (a.retouchStatus !== "ready" || !a.retouchStorageId) {
    throw err(ERR.RETOUCH_NOT_READY, "La version retouchée n'est pas prête.");
  }
  if (a.submittedVideoStorageId && a.submittedVideoStorageId !== a.retouchStorageId) {
    await deleteStorageBestEffort(ctx, a.submittedVideoStorageId);
  }
  if (a.submittedVideoStreamUid) {
    await ctx.scheduler.runAfter(0, internal.cloudflareStream.deleteStreamAsset, {
      uid: a.submittedVideoStreamUid,
    });
  }
  await ctx.scheduler.runAfter(0, internal.cloudflareStream.startStreamCopy, {
    assignmentId: a._id,
  });
  return {
    submittedVideoStorageId: a.retouchStorageId,
    submittedVideoMimeType: "video/mp4",
    submittedVideoStreamUid: undefined,
    submittedVideoStreamStatus: undefined,
    retouchStatus: "applied",
    retouchStorageId: undefined,
    retouchStartedAt: undefined,
    retouchNoBlanks: undefined,
  };
}

async function assignmentInScope(
  ctx: (QueryCtx | MutationCtx) & { userId: Id<"users">; projectId: Id<"projects"> },
  id: Id<"assignments">,
): Promise<Doc<"assignments">> {
  const a = await ctx.db.get(id);
  if (!a || a.projectId !== ctx.projectId) {
    throw err(ERR.ASSIGNMENT_NOT_FOUND, "Assignment introuvable.");
  }
  await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, a.creatorId);
  return a;
}

/** Le passage en cours est-il bien celui-là ? */
function isCurrentRun(a: Doc<"assignments">, startedAt: number): boolean {
  return (
    a.status === "video_submitted" &&
    a.retouchStatus === "processing" &&
    a.retouchStartedAt === startedAt
  );
}

/** Lance une retouche : la carte passe en « en cours », l'ancien résultat est effacé. */
export const startVideoRetouch = permissionMutation("review.manage")({
  args: { id: v.id("assignments"), mode: retouchModeV },
  handler: async (ctx, { id, mode }) => {
    const a = await assignmentInScope(ctx, id);
    if (a.status !== "video_submitted" || !a.submittedVideoStorageId) {
      throw err(ERR.RETOUCH_NO_VIDEO, "Pas de vidéo à retoucher.");
    }
    const now = Date.now();
    if (
      a.retouchStatus === "processing" &&
      a.retouchStartedAt !== undefined &&
      !isRetouchStale(a.retouchStartedAt, now)
    ) {
      throw err(ERR.RETOUCH_RUNNING, "Une retouche est déjà en cours sur cette vidéo.");
    }
    if (mode !== "speed" && a.retouchNoBlanks) {
      throw err(ERR.RETOUCH_NO_BLANKS, "Cette vidéo n'a aucun blanc à couper.");
    }
    if (a.retouchStorageId) await deleteStorageBestEffort(ctx, a.retouchStorageId);
    await ctx.db.patch(id, {
      retouchMode: mode,
      retouchStatus: "processing",
      retouchStartedAt: now,
      retouchStorageId: undefined,
      retouchSourceSec: undefined,
      retouchOutputSec: undefined,
      retouchBlanksRemoved: undefined,
    });
    return { startedAt: now };
  },
});

/**
 * Ce que la route doit lire pour CE passage : le mode, et la source — la
 * playlist HLS de Stream quand le transcodage est prêt (1080p H.264, rapide à
 * décoder), sinon le fichier envoyé. Null quand le passage n'est plus le bon.
 */
export const retouchJob = permissionQuery("review.manage")({
  args: { id: v.id("assignments"), startedAt: v.number() },
  handler: async (ctx, { id, startedAt }) => {
    const a = await assignmentInScope(ctx, id);
    if (!isCurrentRun(a, startedAt) || !a.retouchMode || !a.submittedVideoStorageId) {
      return null;
    }
    const hlsUrl =
      a.submittedVideoStreamUid && a.submittedVideoStreamStatus === "ready"
        ? `${STREAM_PUBLIC_BASE}/${a.submittedVideoStreamUid}/manifest/video.m3u8`
        : null;
    return {
      mode: a.retouchMode,
      hlsUrl,
      fileUrl: await urlVideo(ctx, a.submittedVideoStorageId),
    };
  },
});

/** URL d'envoi du fichier retouché (même droit que la retouche). */
export const retouchUploadUrl = permissionMutation("review.manage")({
  args: {},
  handler: async (ctx) => await ctx.storage.generateUploadUrl(),
});

/** Le fichier retouché est en ligne : la carte montre les deux versions. */
export const finishVideoRetouch = permissionMutation("review.manage")({
  args: {
    id: v.id("assignments"),
    startedAt: v.number(),
    storageId: v.id("_storage"),
    sourceSec: v.number(),
    outputSec: v.number(),
    blanksRemoved: v.number(),
  },
  handler: async (ctx, args) => {
    const a = await assignmentInScope(ctx, args.id);
    if (!isCurrentRun(a, args.startedAt)) {
      await deleteStorageBestEffort(ctx, args.storageId);
      return { ok: false };
    }
    await ctx.db.patch(args.id, {
      retouchStatus: "ready",
      retouchStorageId: args.storageId,
      retouchSourceSec: args.sourceSec,
      retouchOutputSec: args.outputSec,
      retouchBlanksRemoved: args.blanksRemoved,
    });
    return { ok: true };
  },
});

/**
 * Le passage n'a rien rendu. `noBlanks` : la coupe ne retirerait rien — la
 * carte grise « Couper » et « Les deux » au lieu d'annoncer un échec.
 */
export const failVideoRetouch = permissionMutation("review.manage")({
  args: { id: v.id("assignments"), startedAt: v.number(), noBlanks: v.boolean() },
  handler: async (ctx, { id, startedAt, noBlanks }) => {
    const a = await assignmentInScope(ctx, id);
    if (!isCurrentRun(a, startedAt)) return { ok: false };
    await ctx.db.patch(
      id,
      noBlanks
        ? { ...RETOUCH_CLEARED, retouchNoBlanks: true }
        : { retouchStatus: "failed" },
    );
    return { ok: true };
  },
});

/**
 * E2E — pose une retouche dans l'état voulu sans passer par ffmpeg (la CI n'a
 * ni Stream ni vraie vidéo) : « ready » avec un blob fourni, « processing »,
 * « failed », ou « nothing » pour une vidéo sans blanc.
 */
export const e2eSetVideoRetouch = e2eMutation({
  args: {
    id: v.id("assignments"),
    state: v.union(
      v.literal("ready"),
      v.literal("processing"),
      v.literal("failed"),
      v.literal("nothing"),
    ),
    mode: v.optional(retouchModeV),
    storageId: v.optional(v.id("_storage")),
  },
  handler: async (ctx, { id, state, mode, storageId }) => {
    const now = Date.now();
    if (state === "nothing") {
      await ctx.db.patch(id, { ...RETOUCH_CLEARED, retouchNoBlanks: true });
    } else if (state === "ready") {
      await ctx.db.patch(id, {
        retouchMode: mode ?? "both",
        retouchStatus: "ready",
        retouchStartedAt: now,
        retouchStorageId: storageId,
        retouchSourceSec: 71,
        retouchOutputSec: 49.6,
        retouchBlanksRemoved: 12,
      });
    } else {
      await ctx.db.patch(id, {
        retouchMode: mode ?? "both",
        retouchStatus: state,
        retouchStartedAt: now,
      });
    }
    return { ok: true };
  },
});
