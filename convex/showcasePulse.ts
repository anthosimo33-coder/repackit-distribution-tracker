import { v } from "convex/values";
import { internalAction, internalQuery } from "./_generated/server";
import { internal } from "./_generated/api";
import { readDashboardCache } from "./dashboardCache";
import { calculerVuesGagnees, fenetreVues, relevesVuesParPages } from "./trackerData";
import { parisYesterdayKey } from "./viewsDaily";
import {
  PULSE_CHANGE_DAYS,
  PULSE_VIEW_DAYS,
  dayWindow,
  mergePulse,
  parseShowcasePulse,
  pulseChangesOf,
  pulseViewsOf,
  type ShowcasePulse,
} from "./showcasePulseMath";

/**
 * LE POULS DU STUDIO, recalculé une fois par jour (convex/crons) et rangé dans
 * `dashboardCache` (clé `showcasePulse`) pour le projet en vitrine. La page
 * carrières ne lit que cette ligne (`api.showcase.getShowcasePulse`).
 *
 * Deux séries, deux sources, chacune indépendante (cf `mergePulse`) :
 *   - VUES : le calcul de l'onglet Analytics (`calculerVuesGagnees`, mêmes
 *     posts — chauffe exclue —, mêmes relevés lus par pages, même prorata pour
 *     un relevé manqué), sur les `PULSE_VIEW_DAYS` jours qui finissent hier ;
 *   - CHANGEMENTS : les commits de la branche principale du dépôt de Jarvia,
 *     lus sur l'API publique de GitHub (le dépôt est public). Le dépôt fusionne
 *     en squash : un commit = une PR livrée.
 *
 * Une fois par jour : deux semaines de relevés de l'app en vitrine se lisent
 * en quelques Mo, et l'API de GitHub sans jeton accorde 60 appels par heure.
 */

/** Le dépôt de Jarvia sur GitHub. Réglage du déploiement possible, pour un fork. */
const DEFAULT_REPO = "anthosimo33-coder/repackit-distribution-tracker";
/** Au plus 5 pages de 100 commits : 500 changements en 30 jours, très au-delà du rythme réel. */
const MAX_PAGES = 5;

/** La ligne en cache, pour garder une série que la passe du jour n'a pas su recalculer. */
export const lirePouls = internalQuery({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }): Promise<ShowcasePulse | null> => {
    const json = await readDashboardCache(ctx, projectId, "showcasePulse");
    return json === null ? null : parseShowcasePulse(json);
  },
});

/** Les dates des commits de la branche principale depuis `since` ; `null` si GitHub ne répond pas proprement. */
async function commitTimesSince(since: number): Promise<number[] | null> {
  const repo = process.env.SHOWCASE_GITHUB_REPO || DEFAULT_REPO;
  const times: number[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const url =
      `https://api.github.com/repos/${repo}/commits` +
      `?sha=main&since=${new Date(since).toISOString()}&per_page=100&page=${page}`;
    let res: Response;
    try {
      res = await fetch(url, {
        headers: { Accept: "application/vnd.github+json", "User-Agent": "jarvia-showcase-pulse" },
      });
    } catch {
      return null;
    }
    if (!res.ok) return null;
    const body: unknown = await res.json();
    if (!Array.isArray(body)) return null;
    for (const c of body as { commit?: { committer?: { date?: string } } }[]) {
      const t = Date.parse(c.commit?.committer?.date ?? "");
      if (Number.isFinite(t)) times.push(t);
    }
    if (body.length < 100) return times;
  }
  return times;
}

/** Le cron quotidien. Rend ce qu'il a fait, pour le journal des crons. */
export const refresh = internalAction({
  args: {},
  handler: async (ctx): Promise<{ written: boolean; views: boolean; changes: boolean }> => {
    const projectId = await ctx.runQuery(internal.showcaseResults.showcaseProject, {});
    if (projectId === null) return { written: false, views: false, changes: false };
    const lastDay = parisYesterdayKey(Date.now());

    // Vues : la fenêtre de l'onglet Analytics, ramenée à deux semaines.
    const [du] = dayWindow(lastDay, PULSE_VIEW_DAYS);
    const posts = await ctx.runQuery(internal.refonteAnalytics.lirePostsParMarche, { projectId });
    const { de, a } = fenetreVues(du, lastDay);
    const releves = await relevesVuesParPages(
      (cursor) => ctx.runQuery(internal.refonteAnalytics.lireRelevesPage, { projectId, de, a, cursor }),
      new Set(posts.map((p) => p.publicationId)),
    );
    const views = pulseViewsOf(calculerVuesGagnees(posts, releves, { du, au: lastDay }).parJour, lastDay);

    // Changements : un jour de marge avant la fenêtre, le découpage par jour
    // de Paris se fait ensuite (`pulseChangesOf`).
    const [premier] = dayWindow(lastDay, PULSE_CHANGE_DAYS);
    const since = fenetreVues(premier, premier).de;
    const times = await commitTimesSince(since);
    const changes = times === null ? null : pulseChangesOf(times, lastDay);

    const previous = await ctx.runQuery(internal.showcasePulse.lirePouls, { projectId });
    const pulse = mergePulse(previous, { views, changes });
    if (pulse.views === null && pulse.changes === null) {
      return { written: false, views: false, changes: false };
    }
    const { changed } = await ctx.runMutation(internal.dashboardCache.writeJson, {
      projectId,
      key: "showcasePulse",
      json: JSON.stringify(pulse),
    });
    return { written: changed, views: views !== null, changes: changes !== null };
  },
});
