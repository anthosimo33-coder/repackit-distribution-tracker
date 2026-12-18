/**
 * VIDÉOS EN PLUS — postées à l'INITIATIVE du créateur, hors de nos missions
 * (décisions du fondateur, 04/12/2026).
 *
 * - Sans script : le créateur tourne ce qu'il veut et tape son hook, qui sert de
 *   titre partout (`scriptHook`).
 * - Validée par l'équipe dans TOUS les cas, même chez un créateur de confiance
 *   (`skipVideoReview`) : la vidéo est envoyée à la création, la mission naît
 *   « en validation ». Elle ne passe donc PAS par `initialMissionState`, qui la
 *   ferait naître « à publier » chez un créateur de confiance.
 * - Pas de plafond par jour : rien ici ne compte ses vidéos.
 * - Paie (option B) : même barème que ses missions, pour tomber dans le même
 *   groupe de paie ; le moteur ne lui ouvre le fixe que pour remplacer une
 *   mission du groupe restée sous le minimum de vues (cf lib/pricing-engine
 *   `PayoutItem.extra`).
 */
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { creatorMutation, creatorQuery } from "./functions";
import { ERR, err } from "./errorCodes";
import { targetInputValidator, validateTargets } from "./assignments";
import { resolveCreatorKind } from "./roles";
import { resolveCreatorPricing } from "./creatorPricing";
import { buildPricingSnapshotFor, type PricingSnapshot } from "./pricing";
import { poserVideoSoumise } from "./videoSubmission";
import { deleteStorageBestEffort } from "./storageCleanup";
import { assertAcceptsNewMissions } from "./accountDeletionGuard";
import { insererMission } from "./creatorActivity";

/** Longueur maximale du hook tapé par le créateur. */
export const EXTRA_VIDEO_HOOK_MAX = 200;

/** Hook ramené sur une ligne, espaces réduits. */
export function normaliserHook(hook: string): string {
  return hook.replace(/\s+/g, " ").trim();
}

/**
 * Le barème d'une vidéo en plus : celui de sa DERNIÈRE mission (hors défi, hors
 * vidéo en plus, hors annulée), recopié tel quel — c'est ce qui la met dans le
 * même groupe de paie que ses missions, donc en position de remplacer l'une
 * d'elles. Sans mission sous barème : le barème du créateur (le sien, sinon
 * celui du projet), comme à l'assignation. `null` = aucun contrat.
 */
async function baremeDeReference(
  ctx: QueryCtx,
  creator: Doc<"creators">,
): Promise<{ snapshot: PricingSnapshot } | { pricingId: Id<"pricings"> } | null> {
  const recentes = ctx.db
    .query("assignments")
    .withIndex("by_creator", (q) => q.eq("creatorId", creator._id))
    .order("desc");
  for await (const a of recentes) {
    if (
      a.pricingSnapshot !== undefined &&
      a.challengeId === undefined &&
      a.initiative === undefined &&
      a.status !== "cancelled"
    ) {
      return { snapshot: a.pricingSnapshot as PricingSnapshot };
    }
  }
  const project = await ctx.db.get(creator.projectId);
  const pricings = await ctx.db
    .query("pricings")
    .withIndex("by_project", (q) => q.eq("projectId", creator.projectId))
    .collect();
  const resolu = resolveCreatorPricing(creator, project?.defaultBonusPricingId ?? null, pricings);
  return resolu.pricingId ? { pricingId: resolu.pricingId as Id<"pricings"> } : null;
}

/** Le créateur peut-il poster une vidéo en plus ? (partenaire sous contrat) */
async function peutPosterEnPlus(ctx: QueryCtx, creator: Doc<"creators"> | null): Promise<boolean> {
  if (!creator || resolveCreatorKind(creator.kind) !== "partner") return false;
  return (await baremeDeReference(ctx, creator)) !== null;
}

/** Le bouton « Vidéo en plus » de l'espace créateur : affiché seulement si vrai. */
export const myEligibility = creatorQuery({
  args: {},
  handler: async (ctx): Promise<{ allowed: boolean }> => {
    const creator = await ctx.db.get(ctx.creatorId);
    return { allowed: await peutPosterEnPlus(ctx, creator) };
  },
});

/**
 * Crée la vidéo en plus AVEC sa vidéo, déjà envoyée dans le stockage par le
 * client (même circuit que `submitVideo` : `generateUploadUrl` puis l'id). Elle
 * entre directement dans la file Validation.
 */
export const create = creatorMutation({
  args: {
    hook: v.string(),
    targets: v.array(targetInputValidator),
    storageId: v.id("_storage"),
    mimeType: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<{ assignmentId: Id<"assignments"> }> => {
    const creator = await ctx.db.get(ctx.creatorId);
    if (!creator || creator.projectId !== ctx.projectId) {
      throw err(ERR.CREATOR_NOT_IN_PROJECT, "Créateur introuvable dans le projet.");
    }
    if (resolveCreatorKind(creator.kind) !== "partner") {
      throw err(ERR.EXTRA_VIDEO_PARTNER_ONLY, "Les vidéos en plus sont réservées aux créateurs sous contrat.");
    }
    await assertAcceptsNewMissions(ctx, creator);
    const hook = normaliserHook(args.hook);
    if (hook.length === 0) {
      throw err(ERR.EXTRA_VIDEO_HOOK_REQUIRED, "Écris le hook de ta vidéo.");
    }
    if (hook.length > EXTRA_VIDEO_HOOK_MAX) {
      throw err(ERR.EXTRA_VIDEO_HOOK_TOO_LONG, `Ton hook dépasse ${EXTRA_VIDEO_HOOK_MAX} caractères.`, {
        max: EXTRA_VIDEO_HOOK_MAX,
      });
    }
    await validateTargets(ctx, ctx.projectId, ctx.creatorId, args.targets);
    // Un compte GÉRÉ PAR L'ÉQUIPE : c'est elle qui y publie, sur nos missions.
    // Une vidéo en plus se publie par le créateur, sur SES comptes.
    for (const t of args.targets) {
      const compte = await ctx.db.get(t.accountId);
      if (compte?.managedByAdmin) {
        throw err(ERR.EXTRA_VIDEO_MANAGED_ACCOUNT, `Le compte ${compte.handle} est géré par l'équipe.`, {
          handle: compte.handle,
        });
      }
    }
    const bareme = await baremeDeReference(ctx, creator);
    if (bareme === null) {
      throw err(ERR.EXTRA_VIDEO_NO_CONTRACT, "Aucun contrat : l'équipe doit d'abord t'en poser un.");
    }
    const pricingSnapshot =
      "snapshot" in bareme
        ? bareme.snapshot
        : await buildPricingSnapshotFor(ctx, ctx.projectId, bareme.pricingId, creator);

    const now = Date.now();
    const assignmentId = await insererMission(ctx, {
      projectId: ctx.projectId,
      creatorId: ctx.creatorId,
      initiative: "creator",
      scriptHook: hook,
      // Ni combo, ni format, ni script : la publication se matérialise sans
      // (cf materializeTargetPublication), comme celle d'un défi.
      targets: args.targets,
      // Pas d'échéance de tournage (la vidéo est déjà là) : `dueDate` est requis,
      // il vaut l'instant d'envoi. PAS de `postDate` : une vidéo en plus n'est
      // pas dans le calendrier de publication, elle ne peut être ni « en
      // retard » ni « hors date » au taux de ponctualité.
      dueDate: now,
      status: "todo",
      // Placeholder neutre : `pricingSnapshot` présent, il n'est jamais lu.
      rateSnapshot: { basePerPost: 0 },
      pricingSnapshot,
      createdAt: now,
    });
    const a = await ctx.db.get(assignmentId);
    if (!a) throw err(ERR.ASSIGNMENT_NOT_FOUND, "Assignment introuvable.");
    await poserVideoSoumise(ctx, a, args.storageId, args.mimeType);
    await ctx.scheduler.runAfter(0, internal.notifications.notifySubmission, {
      assignmentId,
      isResubmission: false,
    });
    return { assignmentId };
  },
});

/** Statuts d'où le créateur peut retirer sa vidéo en plus (jamais publiée). */
const RETIRABLE = new Set(["video_submitted", "video_rejected", "to_publish"]);

/**
 * « Retirer cette vidéo » — le créateur renonce à sa vidéo en plus avant de
 * l'avoir publiée. Elle passe « annulée » (hors paie, hors listes), son fichier
 * est purgé comme à la publication.
 */
export const withdraw = creatorMutation({
  args: { id: v.id("assignments") },
  handler: async (ctx, { id }): Promise<{ ok: true }> => {
    const a = await ctx.db.get(id);
    if (!a || a.creatorId !== ctx.creatorId || a.initiative !== "creator") {
      throw err(ERR.ASSIGNMENT_NOT_FOUND, "Assignment introuvable.");
    }
    if (!RETIRABLE.has(a.status)) {
      throw err(ERR.EXTRA_VIDEO_NOT_WITHDRAWABLE, "Cette vidéo ne peut plus être retirée.");
    }
    await purgerVideo(ctx, a);
    await ctx.db.patch(a._id, {
      status: "cancelled",
      inReviewSince: undefined,
      submittedVideoStorageId: undefined,
      submittedVideoStreamUid: undefined,
      submittedVideoStreamStatus: undefined,
    });
    return { ok: true };
  },
});

async function purgerVideo(ctx: MutationCtx, a: Doc<"assignments">): Promise<void> {
  if (a.submittedVideoStorageId) {
    await deleteStorageBestEffort(ctx, a.submittedVideoStorageId);
  }
  if (a.submittedVideoStreamUid) {
    await ctx.scheduler.runAfter(0, internal.cloudflareStream.deleteStreamAsset, {
      uid: a.submittedVideoStreamUid,
    });
  }
}
