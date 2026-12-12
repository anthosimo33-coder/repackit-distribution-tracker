import { permissionMutation, permissionQuery } from "./functions";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { CHALLENGE_SCRIPT_MAX, requireChallenge } from "./challenges";
import { ERR, err } from "./errorCodes";
import {
  CHALLENGE_OVERLAY_MAX,
  CHALLENGE_SCRIPT_NAME_MAX,
  CHALLENGE_SCRIPTS_MAX,
  effectiveScripts,
  nextScriptId,
  offeredScripts,
  type ChallengeScript,
} from "./challengeScriptRules";

/**
 * SCRIPTS AU CHOIX D'UN DÉFI — l'administration.
 *
 * L'admin compose la liste (ajout depuis une campagne ou à la main, réglage,
 * ordre, retrait) ; le créateur choisit en lançant sa vidéo
 * (`challengePortal.startChallengeVideo`). Les règles vivent dans le module pur
 * `challengeScriptRules`.
 *
 * Un défi d'avant (seulement `script`) est converti à sa PREMIÈRE modification
 * de scripts : l'ancien texte devient le script `s0`, et `script` est effacé —
 * un défi ne porte jamais les deux formes à la fois.
 */

type StoredScript = NonNullable<Doc<"challenges">["scripts"]>[number];

const modelVideoValidator = v.object({
  url: v.string(),
  views: v.optional(v.number()),
  handle: v.optional(v.string()),
});

function cleanName(raw: string): string {
  const t = raw.trim();
  if (t === "") {
    throw err(ERR.CHALLENGE_SCRIPT_NAME_REQUIRED, "Donne un nom au script : c'est ce que les créateurs liront.");
  }
  if (t.length > CHALLENGE_SCRIPT_NAME_MAX) {
    throw err(ERR.CHALLENGE_SCRIPT_NAME_TOO_LONG, `Nom trop long (${CHALLENGE_SCRIPT_NAME_MAX} caractères au plus).`, { max: CHALLENGE_SCRIPT_NAME_MAX });
  }
  return t;
}

function cleanText(raw: string): string {
  const t = raw.trim();
  if (t === "") throw err(ERR.CHALLENGE_SCRIPT_TEXT_REQUIRED, "Le script est vide.");
  if (t.length > CHALLENGE_SCRIPT_MAX) {
    throw err(ERR.CHALLENGE_SCRIPT_TOO_LONG, `Script trop long (${t.length} caractères, maximum ${CHALLENGE_SCRIPT_MAX}).`, { length: t.length, p2: CHALLENGE_SCRIPT_MAX });
  }
  return t;
}

/** Vide = pas de texte à incruster. */
function cleanOverlay(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const t = raw.trim();
  if (t === "") return undefined;
  if (t.length > CHALLENGE_OVERLAY_MAX) {
    throw err(ERR.CHALLENGE_OVERLAY_TOO_LONG, `Texte à incruster trop long (${CHALLENGE_OVERLAY_MAX} caractères au plus).`, { max: CHALLENGE_OVERLAY_MAX });
  }
  return t;
}

function cleanModelVideo(
  raw: { url: string; views?: number; handle?: string } | null | undefined,
): StoredScript["modelVideo"] {
  if (raw === null || raw === undefined) return undefined;
  const url = raw.url.trim();
  if (url === "") return undefined;
  if (!/^https?:\/\/\S+$/i.test(url)) {
    throw err(ERR.CHALLENGE_SCRIPT_VIDEO_URL_INVALID, "Le lien de la vidéo à copier doit commencer par https://.");
  }
  return {
    url,
    ...(raw.views !== undefined && Number.isFinite(raw.views) && raw.views >= 0
      ? { views: Math.round(raw.views) }
      : {}),
    ...(raw.handle !== undefined && raw.handle.trim() !== ""
      ? { handle: raw.handle.trim() }
      : {}),
  };
}

/** Les scripts du défi sous leur forme STOCKÉE (un défi d'avant est converti). */
function storedScripts(c: Doc<"challenges">): StoredScript[] {
  return effectiveScripts(c).map((s: ChallengeScript | StoredScript) => ({
    id: s.id,
    name: s.name,
    text: s.text,
    ...(s.overlayText !== undefined ? { overlayText: s.overlayText } : {}),
    ...(s.modelVideo !== undefined ? { modelVideo: s.modelVideo } : {}),
    ...(s.sourceBrickId !== undefined
      ? { sourceBrickId: s.sourceBrickId as Id<"scriptBricks"> }
      : {}),
    ...(s.withdrawnAt !== undefined ? { withdrawnAt: s.withdrawnAt } : {}),
    addedAt: s.addedAt,
  }));
}

async function writeScripts(
  ctx: MutationCtx,
  c: Doc<"challenges">,
  next: StoredScript[],
): Promise<void> {
  await ctx.db.patch(c._id, {
    scripts: next,
    // La nouvelle forme SOLDE l'ancienne : `script` ne serait plus jamais lu.
    ...(c.script !== undefined ? { script: undefined } : {}),
  });
}

function findIndex(list: StoredScript[], scriptId: string): number {
  const i = list.findIndex((s) => s.id === scriptId);
  if (i === -1) {
    throw err(ERR.CHALLENGE_SCRIPT_NOT_FOUND, "Ce script n'est plus proposé dans le défi.");
  }
  return i;
}

function assertRoom(list: StoredScript[]): void {
  if (offeredScripts(list).length >= CHALLENGE_SCRIPTS_MAX) {
    throw err(ERR.CHALLENGE_SCRIPTS_MAX, `Un défi propose au plus ${CHALLENGE_SCRIPTS_MAX} scripts.`, { max: CHALLENGE_SCRIPTS_MAX });
  }
}

/** AJOUTER un script au défi — en dernier. */
export const addChallengeScript = permissionMutation("challenges.money")({
  args: {
    id: v.id("challenges"),
    name: v.string(),
    text: v.string(),
    overlayText: v.optional(v.string()),
    modelVideo: v.optional(modelVideoValidator),
    sourceBrickId: v.optional(v.id("scriptBricks")),
  },
  handler: async (ctx, args): Promise<{ scriptId: string }> => {
    const c = await requireChallenge(ctx, args.id, ctx.projectId);
    const list = storedScripts(c);
    assertRoom(list);
    if (args.sourceBrickId !== undefined) {
      const brick = await ctx.db.get(args.sourceBrickId);
      if (!brick || brick.projectId !== ctx.projectId) {
        throw err(ERR.CHALLENGE_BRICK_NOT_FOUND, "Brique du script du défi introuvable.");
      }
    }
    const scriptId = nextScriptId(list);
    const overlayText = cleanOverlay(args.overlayText);
    const modelVideo = cleanModelVideo(args.modelVideo);
    list.push({
      id: scriptId,
      name: cleanName(args.name),
      text: cleanText(args.text),
      ...(overlayText !== undefined ? { overlayText } : {}),
      ...(modelVideo !== undefined ? { modelVideo } : {}),
      ...(args.sourceBrickId !== undefined ? { sourceBrickId: args.sourceBrickId } : {}),
      addedAt: Date.now(),
    });
    await writeScripts(ctx, c, list);
    return { scriptId };
  },
});

/**
 * MODIFIER un script. Ne réécrit AUCUNE mission déjà créée : le texte y a été
 * recopié, un créateur qui a commencé garde le sien.
 */
export const updateChallengeScript = permissionMutation("challenges.money")({
  args: {
    id: v.id("challenges"),
    scriptId: v.string(),
    name: v.optional(v.string()),
    text: v.optional(v.string()),
    /** Vide = retirer le texte à incruster. */
    overlayText: v.optional(v.string()),
    /** `null` = retirer la vidéo à copier. */
    modelVideo: v.optional(v.union(modelVideoValidator, v.null())),
  },
  handler: async (ctx, args): Promise<{ ok: true }> => {
    const c = await requireChallenge(ctx, args.id, ctx.projectId);
    const list = storedScripts(c);
    const i = findIndex(list, args.scriptId);
    const cur = list[i];
    const next: StoredScript = { ...cur };
    if (args.name !== undefined) next.name = cleanName(args.name);
    if (args.text !== undefined) next.text = cleanText(args.text);
    if (args.overlayText !== undefined) {
      const o = cleanOverlay(args.overlayText);
      if (o === undefined) delete next.overlayText;
      else next.overlayText = o;
    }
    if (args.modelVideo !== undefined) {
      const mv = cleanModelVideo(args.modelVideo);
      if (mv === undefined) delete next.modelVideo;
      else next.modelVideo = mv;
    }
    list[i] = next;
    await writeScripts(ctx, c, list);
    return { ok: true };
  },
});

/**
 * RETIRER un script : il n'est plus proposé.
 *
 * Supprimé pour de bon tant qu'aucune vidéo ne l'a pris ; sinon seulement
 * MARQUÉ retiré — ses vidéos gardent leur script, et l'admin continue de lire
 * ce qu'il a donné.
 */
export const removeChallengeScript = permissionMutation("challenges.money")({
  args: { id: v.id("challenges"), scriptId: v.string() },
  handler: async (ctx, { id, scriptId }): Promise<{ withdrawn: boolean }> => {
    const c = await requireChallenge(ctx, id, ctx.projectId);
    const list = storedScripts(c);
    const i = findIndex(list, scriptId);
    const used = (
      await ctx.db
        .query("assignments")
        .withIndex("by_challenge", (q) => q.eq("challengeId", id))
        .collect()
    ).some((a) => a.challengeScriptId === scriptId);
    if (used) {
      list[i] = { ...list[i], withdrawnAt: Date.now() };
    } else {
      list.splice(i, 1);
    }
    await writeScripts(ctx, c, list);
    return { withdrawn: used };
  },
});

/** REMETTRE un script retiré : il est de nouveau proposé. */
export const restoreChallengeScript = permissionMutation("challenges.money")({
  args: { id: v.id("challenges"), scriptId: v.string() },
  handler: async (ctx, { id, scriptId }): Promise<{ ok: true }> => {
    const c = await requireChallenge(ctx, id, ctx.projectId);
    const list = storedScripts(c);
    const i = findIndex(list, scriptId);
    if (list[i].withdrawnAt === undefined) return { ok: true };
    assertRoom(list);
    const next = { ...list[i] };
    delete next.withdrawnAt;
    list[i] = next;
    await writeScripts(ctx, c, list);
    return { ok: true };
  },
});

/** DÉPLACER un script d'un cran : l'ordre est celui que lisent les créateurs. */
export const moveChallengeScript = permissionMutation("challenges.money")({
  args: {
    id: v.id("challenges"),
    scriptId: v.string(),
    direction: v.union(v.literal("up"), v.literal("down")),
  },
  handler: async (ctx, { id, scriptId, direction }): Promise<{ ok: true }> => {
    const c = await requireChallenge(ctx, id, ctx.projectId);
    const list = storedScripts(c);
    const i = findIndex(list, scriptId);
    const j = direction === "up" ? i - 1 : i + 1;
    if (j < 0 || j >= list.length) return { ok: true };
    [list[i], list[j]] = [list[j], list[i]];
    await writeScripts(ctx, c, list);
    return { ok: true };
  },
});

// ─── Sources : prendre un script dans une campagne ───────────────────────────

/** Les campagnes actives du projet, pour la modale « Ajouter un script ». */
export const challengeSourceCampaigns = permissionQuery("challenges.money")({
  args: {},
  handler: async (ctx) => {
    const campaigns = await ctx.db
      .query("scriptCampaigns")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    return campaigns
      .filter((c) => c.status !== "archived")
      .map((c) => ({ _id: c._id, name: c.name }))
      .sort((a, b) => a.name.localeCompare(b.name, "fr", { sensitivity: "base" }));
  },
});

/**
 * Les hooks d'UNE campagne, classés par leur MEILLEURE vidéo : on prend dans un
 * défi ce qui a déjà marché. Chaque hook vient avec le lien de cette vidéo et
 * le texte à incruster qu'elle portait, pour pré-remplir le réglage.
 *
 * Lu par l'index de campagne (`by_campaign`), jamais tout le projet.
 */
export const challengeSourceHooks = permissionQuery("challenges.money")({
  args: { campaignId: v.id("scriptCampaigns") },
  handler: async (ctx, { campaignId }) => {
    const campaign = await ctx.db.get(campaignId);
    if (!campaign || campaign.projectId !== ctx.projectId) return [];
    const [bricks, missions] = await Promise.all([
      ctx.db
        .query("scriptBricks")
        .withIndex("by_campaign", (q) => q.eq("campaignId", campaignId))
        .collect(),
      ctx.db
        .query("assignments")
        .withIndex("by_campaign", (q) => q.eq("scriptCombo.campaignId", campaignId))
        .collect(),
    ]);

    type Best = { views: number; url: string | null; handle: string | null; overlayText: string | null };
    const best = new Map<string, Best>();
    for (const a of missions) {
      const hookId = a.scriptCombo?.hookBrickId as string | undefined;
      if (hookId === undefined) continue;
      for (const t of a.targets ?? []) {
        if (t.publicationId === undefined) continue;
        const pub = await ctx.db.get(t.publicationId);
        const views = pub?.vuesLatest ?? 0;
        const cur = best.get(hookId);
        if (cur === undefined || views > cur.views) {
          best.set(hookId, {
            views,
            url: t.publishedUrl ?? pub?.postUrl ?? null,
            handle: pub?.compte ?? null,
            overlayText: a.overlayText ?? null,
          });
        }
      }
    }

    return bricks
      .filter((b) => b.kind === "hook")
      .map((b) => {
        const top = best.get(b._id as string);
        return {
          brickId: b._id,
          text: b.content,
          active: b.active !== false,
          bestViews: top?.views ?? null,
          bestUrl: top?.url ?? null,
          bestHandle: top?.handle ?? null,
          overlayText: top?.overlayText ?? null,
        };
      })
      .sort((a, b) => (b.bestViews ?? -1) - (a.bestViews ?? -1));
  },
});
