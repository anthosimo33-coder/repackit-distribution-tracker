import { v } from "convex/values";
import { internalAction, internalQuery, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { e2eMutation, type ProjectQueryCtx } from "./functions";
import { getProjectBySlug } from "./projects";
import { showcaseSlug } from "./showcase";
import { readDashboardCache, writeDashboardCacheIfChanged } from "./dashboardCache";
import { profitabilityRevenueCore } from "./profitability";
import {
  assembleRevenueAndCosts,
  profitabilityReport,
  type ProfitabilityCosts,
} from "./profitabilityMath";
import { getAttributionCore, getReliabilityCore, getRevenueBreakdownCore } from "./analyticsHub";
import { agregatsFenetre, ecartDashboardWhop } from "./unitEconomics";
import { dataRangeOf } from "./analyticsDates";
import { parisYesterdayKey } from "./viewsDaily";
import {
  showcaseResultsOf,
  type ShowcaseCacInput,
  type ShowcaseCpmInput,
} from "./showcaseResultsMath";

/**
 * LES RÉSULTATS DE LA VITRINE, recalculés une fois par jour (convex/crons) et
 * rangés dans `dashboardCache` (clé `showcaseResults`) pour le projet en
 * vitrine. La page d'accueil publique ne lit que cette ligne
 * (`api.showcase.getShowcaseResults`) : une lecture d'un document par visite,
 * jamais le calcul.
 *
 * LES MÊMES CALCULS QUE L'ADMIN, pas des copies :
 *   - CPM : le cumul de la carte Rentabilité (`profitabilityReport`, toutes
 *     les vues suivies), son coût converti en devise du revenu ;
 *   - coût d'acquisition : l'agrégat de l'onglet Économie unitaire
 *     (`agregatsFenetre`), sur la fenêtre « premier jour de données → hier »,
 *     avec son garde-fou PostHog/Whop.
 *
 * Un chiffre incalculable ce jour-là (cache de paie invalidé, garde-fou
 * déclenché, taux de change absent) n'écrase RIEN : le cache garde le dernier
 * chiffre juste. Une fois par jour et pas toutes les 3 h : un cumul depuis le
 * lancement bouge peu d'un jour à l'autre, et les cœurs de l'onglet Analytics
 * lisent plusieurs Mo par appel (cf lib/lectures-points-chauds.test).
 */

/**
 * Les cœurs de l'admin prennent un contexte de PROJET avec une personne
 * (`ProjectQueryCtx`) ; aucun ne lit `ctx.userId`. Ce calcul tourne sans
 * personne (cron) : l'identifiant est un marqueur, jamais lu comme un document.
 */
function systemCtx(ctx: QueryCtx, projectId: Id<"projects">): ProjectQueryCtx {
  return { ...ctx, projectId, userId: "system" as Id<"users"> };
}

export const showcaseProject = internalQuery({
  args: {},
  handler: async (ctx): Promise<Id<"projects"> | null> =>
    (await getProjectBySlug(ctx, showcaseSlug()))?._id ?? null,
});

/** Le cumul de la carte Rentabilité, depuis ses deux lots en cache. */
export const lireCpm = internalQuery({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }): Promise<ShowcaseCpmInput | null> => {
    const revenue = await profitabilityRevenueCore(systemCtx(ctx, projectId));
    if (revenue === null) return null;
    const lots: ProfitabilityCosts[] = [];
    for (const key of ["profitCosts:0/2", "profitCosts:1/2"] as const) {
      const json = await readDashboardCache(ctx, projectId, key);
      // Lot invalidé par une mutation d'argent, pas encore recalculé : on
      // n'assemble pas une moitié de projet.
      if (json === null) return null;
      lots.push(JSON.parse(json) as ProfitabilityCosts);
    }
    const source = assembleRevenueAndCosts(revenue, lots);
    const rapport = profitabilityReport(source, true);
    return {
      fxRate: rapport.fxRate,
      creatorCost: rapport.total.creatorCost,
      views: rapport.total.views,
      currency: source.currency,
    };
  },
});

export const lireRevenus = internalQuery({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => getRevenueBreakdownCore(systemCtx(ctx, projectId)),
});

export const lireAttribution = internalQuery({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => getAttributionCore(systemCtx(ctx, projectId)),
});

export const lireFiabilite = internalQuery({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => getReliabilityCore(systemCtx(ctx, projectId)),
});

/** Le cron quotidien. Rend ce qu'il a fait, pour le journal des crons. */
export const refresh = internalAction({
  args: {},
  handler: async (ctx): Promise<{ written: boolean; reason: string }> => {
    const projectId = await ctx.runQuery(internal.showcaseResults.showcaseProject, {});
    if (projectId === null) return { written: false, reason: "aucun projet en vitrine" };

    const cpm = await ctx.runQuery(internal.showcaseResults.lireCpm, { projectId });
    if (cpm === null) return { written: false, reason: "rentabilité indisponible" };

    // Les trois agrégats de l'onglet, lus séparément comme l'écran les lit
    // (chacun dans ses propres limites de lecture) — cf l'outil MCP
    // `economie_unitaire`, dont ce bloc reprend les entrées.
    const revenu = await ctx.runQuery(internal.showcaseResults.lireRevenus, { projectId });
    const attribution = await ctx.runQuery(internal.showcaseResults.lireAttribution, { projectId });
    const fiabilite = await ctx.runQuery(internal.showcaseResults.lireFiabilite, { projectId });
    const coh = fiabilite.coherence;
    const ecart = ecartDashboardWhop({
      ...coh,
      windowReconciliation: coh.windowReconciliation ?? undefined,
    });
    const donnees = dataRangeOf([
      ...revenu.dailyNet.map((d) => d.day),
      ...coh.dailyPaidClients.map((d) => d.day),
    ]);
    if (donnees === null) return { written: false, reason: "aucune donnée de revenu" };
    const unit = agregatsFenetre(
      {
        dailyPaidClients: coh.dailyPaidClients,
        revenu,
        attributionRows: attribution.rows,
        promoBonusByDay: attribution.costs.promoBonusByDay,
        fx: {
          payCurrency: attribution.payCurrency,
          revenueCurrency: revenu.currency,
          fxRateToRevenue: attribution.fxRateToRevenue,
        },
        suspendu: ecart?.masks === true,
      },
      { from: donnees.first, to: parisYesterdayKey(Date.now()) },
    );
    const cac: ShowcaseCacInput = { canDivide: unit.canDivide, acquisition: unit.acquisition };

    const results = showcaseResultsOf(cpm, cac);
    if (results === null) return { written: false, reason: "chiffre incalculable, dernier gardé" };
    const { changed } = await ctx.runMutation(internal.dashboardCache.writeJson, {
      projectId,
      key: "showcaseResults",
      json: JSON.stringify(results),
    });
    return { written: changed, reason: changed ? "mis à jour" : "inchangé" };
  },
});

/**
 * E2E — range (ou efface, sans valeurs) les résultats du projet en vitrine :
 * le backend de test n'a ni Whop ni paie à cumuler, et la page d'accueil doit
 * pouvoir être vérifiée avec et sans section.
 */
export const e2eSetShowcaseResults = e2eMutation({
  args: {
    results: v.union(
      v.null(),
      v.object({ cpm: v.number(), cac: v.number(), currency: v.string(), views: v.number() }),
    ),
  },
  handler: async (ctx, { results }): Promise<{ changed: boolean }> => {
    const project = await getProjectBySlug(ctx, showcaseSlug());
    if (project === null) throw new Error("Aucun projet en vitrine sur ce déploiement"); // i18n-exempt: erreur de test
    if (results === null) {
      const row = await ctx.db
        .query("dashboardCache")
        .withIndex("by_project_key", (q) => q.eq("projectId", project._id).eq("key", "showcaseResults"))
        .first();
      if (row === null) return { changed: false };
      await ctx.db.delete(row._id);
      return { changed: true };
    }
    return writeDashboardCacheIfChanged(ctx, project._id, "showcaseResults", JSON.stringify(results));
  },
});
