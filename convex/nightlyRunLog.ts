/**
 * JOURNAL DU RELEVÉ DE NUIT, en base — et la veille qui constate une chaîne
 * arrêtée. Les règles vivent dans convex/nightlyRunRules.ts (pur, testé) ; ici,
 * seulement les écritures et l'envoi.
 *
 * ⚠️ LE JOURNAL NE DOIT JAMAIS ARRÊTER LA CHAÎNE. Ses appels sont encapsulés
 * côté chaîne (`journaliser` dans nightlyViewsSync.ts) : un journal en échec
 * coûte une ligne de log, jamais un relevé.
 */

import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import { internal } from "./_generated/api";
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { deliver, resolveNotifyContext } from "./notifications";
import { buildSyncInterruptedMessage } from "./notificationMessage";
import {
  NIGHTLY_RUN_RETENTION_MS,
  chaineArretee,
  comptesNonReleves,
  lotDArret,
  releveDeNuitEnCours,
} from "./nightlyRunRules";

const lotPlanValidator = v.object({
  plateforme: v.string(),
  cibles: v.number(),
  comptes: v.array(v.object({ projectId: v.id("projects"), compte: v.string() })),
});

/**
 * Le relevé de nuit tourne-t-il en ce moment ? Lu par le relevé rapide, qui
 * s'efface tant que c'est vrai (cf `releveDeNuitEnCours`). Un seul document lu.
 */
export const releveDeNuitTourne = internalQuery({
  args: { now: v.number() },
  handler: async (ctx, { now }): Promise<boolean> => {
    const run = await ctx.db.query("nightlyRuns").withIndex("by_startedAt").order("desc").first();
    return releveDeNuitEnCours(run, now);
  },
});

/** Ouvre le journal d'un run (plan des lots) et purge les runs de plus de 90 jours. */
export const ouvrirRun = internalMutation({
  args: { startedAt: v.number(), lots: v.array(lotPlanValidator) },
  handler: async (ctx, { startedAt, lots }): Promise<Id<"nightlyRuns">> => {
    const id = await ctx.db.insert("nightlyRuns", {
      startedAt,
      lots,
      lastProgressAt: startedAt,
    });
    const anciens = await ctx.db
      .query("nightlyRuns")
      .withIndex("by_startedAt", (q) => q.lt("startedAt", startedAt - NIGHTLY_RUN_RETENTION_MS))
      .take(50);
    for (const r of anciens) await ctx.db.delete(r._id);
    return id;
  },
});

/** Début d'un lot : s'il ne finit jamais, c'est là que la chaîne est morte. */
export const debutLot = internalMutation({
  args: { runId: v.id("nightlyRuns"), index: v.number(), at: v.number() },
  handler: async (ctx, { runId, index, at }): Promise<null> => {
    const run = await ctx.db.get(runId);
    if (run === null || run.lots[index] === undefined) return null;
    const lots = run.lots.map((l, i) => (i === index ? { ...l, debut: at } : l));
    await ctx.db.patch(runId, { lots, lastProgressAt: at });
    return null;
  },
});

/** Fin d'un lot : ce qu'il a relevé, et pourquoi le reste ne l'a pas été. */
export const finLot = internalMutation({
  args: {
    runId: v.id("nightlyRuns"),
    index: v.number(),
    at: v.number(),
    releves: v.number(),
    motif: v.optional(v.string()),
  },
  handler: async (ctx, { runId, index, at, releves, motif }): Promise<null> => {
    const run = await ctx.db.get(runId);
    if (run === null || run.lots[index] === undefined) return null;
    const lots = run.lots.map((l, i) =>
      i === index ? { ...l, fin: at, releves, ...(motif !== undefined ? { motif } : {}) } : l,
    );
    await ctx.db.patch(runId, { lots, lastProgressAt: at });
    return null;
  },
});

/** Fin du run, avec son bilan par compte (YouTube compris). */
export const fermerRun = internalMutation({
  args: {
    runId: v.id("nightlyRuns"),
    at: v.number(),
    comptesTentes: v.number(),
    comptesSansReleve: v.number(),
  },
  handler: async (ctx, { runId, at, comptesTentes, comptesSansReleve }): Promise<null> => {
    const run = await ctx.db.get(runId);
    if (run === null) return null;
    await ctx.db.patch(runId, {
      finishedAt: at,
      lastProgressAt: at,
      comptesTentes,
      comptesSansReleve,
    });
    return null;
  },
});

/**
 * Le DERNIER run s'est-il arrêté sans finir ? Si oui, le marque (une seule
 * alerte par run) et rend ce qu'il faut pour prévenir chaque projet.
 */
export const constaterArret = internalMutation({
  args: { now: v.number() },
  handler: async (ctx, { now }) => {
    const run = await ctx.db
      .query("nightlyRuns")
      .withIndex("by_startedAt")
      .order("desc")
      .first();
    if (run === null || !chaineArretee(run, now)) return null;
    await ctx.db.patch(run._id, { interruptedAt: now });
    const arret = lotDArret(run);
    return {
      lotIndex: arret?.index ?? null,
      plateforme: arret?.lot.plateforme ?? null,
      lotTotal: run.lots.length,
      arretA: run.lastProgressAt,
      parProjet: [...comptesNonReleves(run)].map(([projectId, comptes]) => ({
        projectId: projectId as Id<"projects">,
        comptes,
      })),
    };
  },
});

/**
 * VEILLE (cron) — une chaîne arrêtée n'atteint jamais `finishNightlyRun`, donc
 * jamais son alerte. C'est ici qu'on la constate : une alerte par projet dont
 * des comptes n'ont pas été relevés, sur l'événement « Relevé de vues en panne »
 * (`sync_failures`), déjà allumé là où l'équipe veut savoir.
 */
export const veillerReleveDeNuit = internalAction({
  args: {},
  handler: async (ctx): Promise<null> => {
    const arret = await ctx.runMutation(internal.nightlyRunLog.constaterArret, {
      now: Date.now(),
    });
    if (arret === null) return null;
    console.error(
      `[nightly-views] chaîne ARRÊTÉE sans finir — lot ${
        arret.lotIndex === null ? "?" : arret.lotIndex + 1
      }/${arret.lotTotal} (${arret.plateforme ?? "?"}), dernier signe de vie à ${new Date(
        arret.arretA,
      ).toISOString()}.`,
    );
    for (const { projectId, comptes } of arret.parProjet) {
      if (comptes.length === 0) continue;
      const nctx = await resolveNotifyContext(ctx, projectId, "sync_failures");
      if (nctx === null) continue;
      await deliver(
        ctx,
        nctx.cfg,
        "relevé de vues interrompu",
        buildSyncInterruptedMessage({
          lotIndex: arret.lotIndex,
          lotTotal: arret.lotTotal,
          plateforme: arret.plateforme,
          arretA: arret.arretA,
          comptes,
          appBaseUrl: nctx.cfg.appBaseUrl,
          projectSlug: nctx.projectSlug,
        }),
      );
    }
    return null;
  },
});
