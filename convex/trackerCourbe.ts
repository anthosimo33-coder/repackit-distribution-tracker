/**
 * LA COURBE DU TRACKER, LUE PAR PAGES.
 *
 * `trackerData.trackerViewsDaily` lit tous les relevés de la fenêtre en une
 * seule query. Sur Snytch, sans « Du », c'est tout l'historique : 44 565
 * relevés au 10/12/2026, au-delà de ce qu'une query Convex peut lire — la
 * courbe tombait en « Server Error » et emportait l'écran.
 *
 * Ici, une ACTION lit d'abord le contexte (posts retenus, marchés, borne
 * basse), puis les relevés page par page (`relevesVuesPage`, la lecture de
 * l'outil `vues`), et assemble avec les MÊMES fonctions que la query :
 * `assemblerCourbe` et `assemblerDetailJour`. Même calcul, au chiffre près.
 *
 * Lecture seule. La garde est celle de la query (`content.analytics`) : une
 * action ne lit pas la base, elle passe par `assertContentAnalytics`.
 */
import { v } from "convex/values";
import { internalQuery, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { authedAction } from "./functions";
import {
  assemblerCourbe,
  assemblerDetailJour,
  borneHauteReleves,
  COURBE_VIDE,
  DETAIL_JOUR_VIDE,
  filterArgs,
  lireContexteCourbe,
  relevesVuesParPages,
  type ContexteCourbe,
  type FilterArgs,
} from "./trackerData";
import type { SnapshotPoint } from "./viewsDaily";

export const lireContexte = internalQuery({
  args: { projectId: v.id("projects"), filters: v.object(filterArgs) },
  handler: async (ctx, { projectId, filters }): Promise<ContexteCourbe | null> =>
    lireContexteCourbe(Object.assign(ctx, { projectId }), filters),
});

/** Tranches lues en parallèle. */
const TRANCHES = 8;

/**
 * `[de, a[` coupé en tranches contiguës de même durée, jusqu'à `maintenant` ;
 * la dernière va jusqu'à `a`, ouverte si « Au » ne l'est pas.
 */
export function tranches(de: number, a: number, maintenant: number): [number, number][] {
  const fin = Math.min(a, maintenant);
  const pas = Math.floor((fin - de) / TRANCHES);
  if (pas <= 0) return [[de, a]];
  const out: [number, number][] = [];
  for (let i = 0; i < TRANCHES; i++) {
    out.push([de + i * pas, i === TRANCHES - 1 ? a : de + (i + 1) * pas]);
  }
  return out;
}

/** Garde, contexte et relevés de la fenêtre, par tranches lues en parallèle. */
async function lire(
  ctx: ActionCtx & { userId: Id<"users"> },
  projectId: Id<"projects">,
  filters: FilterArgs,
): Promise<{ c: ContexteCourbe; releves: SnapshotPoint[] } | null> {
  await ctx.runQuery(internal.refonteAnalytics.assertContentAnalytics, {
    userId: ctx.userId,
    projectId,
  });
  const c = await ctx.runQuery(internal.trackerCourbe.lireContexte, { projectId, filters });
  if (c === null) return null;
  // Plusieurs TRANCHES de temps lues en même temps, chacune page par page :
  // une lecture en file de tout l'historique de Snytch prenait ~12 s. Bout à
  // bout dans l'ordre, les tranches rendent les relevés dans l'ordre de l'index
  // — exactement ce qu'aurait rendu une seule lecture.
  const suivis = new Set(c.posts.map((p) => p.publicationId));
  const parTranche = await Promise.all(
    tranches(c.lower, borneHauteReleves(filters.dateTo), Date.now()).map(([de, a]) =>
      relevesVuesParPages(
        (cursor) =>
          ctx.runQuery(internal.refonteAnalytics.lireRelevesPage, { projectId, de, a, cursor }),
        suivis,
      ),
    ),
  );
  const releves = parTranche.flat();
  return { c, releves };
}

/** La courbe de l'écran Tracker (mode Charts) : même forme que `trackerViewsDaily`. */
export const lireCourbe = authedAction({
  args: { projectId: v.id("projects"), filters: v.object(filterArgs) },
  handler: async (ctx, { projectId, filters }) => {
    const lu = await lire(ctx, projectId, filters);
    if (lu === null) return COURBE_VIDE;
    return assemblerCourbe(lu.c, lu.releves);
  },
});

/** Le détail d'un jour cliqué : même forme que `trackerViewsDayDetail`. */
export const lireDetailJour = authedAction({
  args: {
    projectId: v.id("projects"),
    filters: v.object(filterArgs),
    day: v.string(),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, { projectId, filters, day, limit }) => {
    const lu = await lire(ctx, projectId, filters);
    if (lu === null) return DETAIL_JOUR_VIDE;
    return assemblerDetailJour(lu.c, lu.releves, day, limit);
  },
});
