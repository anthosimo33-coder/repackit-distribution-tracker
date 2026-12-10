/**
 * REFONTE ADMIN — lectures de l'écran Analytics (maquette validée le
 * 10/12/2026). LECTURE SEULE : aucune écriture, aucun appel externe.
 *
 * « VUES GAGNÉES » sur la période du hub, jour par jour (part estimée
 * comprise), ventilées par marché et comparées à la période d'avant. C'est le
 * calcul de l'outil MCP `vues` (`calculerVuesGagnees`, convex/trackerData) —
 * mêmes posts (publiés, lien posé, chauffe exclue), même répartition au prorata,
 * mêmes départs — appelé sur la fenêtre du sélecteur au lieu d'une période
 * tapée.
 *
 * POURQUOI UNE ACTION ET PAS UNE QUERY : la lecture des relevés d'une période
 * est PAGINÉE. En une seule query, 15 jours de Snytch (13 831 documents)
 * dépassaient la seconde de calcul d'une query Convex en production
 * (19/11/2026). L'action lit les posts puis les relevés page par page (une
 * query interne par page), exactement comme l'outil MCP, et calcule hors query.
 *
 * GARDE : `content.analytics`, le bloc des lectures voisines (courbe du Tracker
 * `trackerViewsDaily`, outil `vues`). Une action ne lit pas la base : la garde
 * passe par une query interne, sans quoi l'action saurait seulement qu'un
 * humain est connecté, pas qu'il a le droit de lire CE projet.
 */
import { v } from "convex/values";
import { internalQuery } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { authedAction, requirePermission } from "./functions";
import { shiftDay } from "./analyticsDates";
import {
  calculerVuesGagnees,
  fenetreVues,
  minuitParisDe,
  postsVuesCore,
  relevesVuesPage,
  relevesVuesParPages,
  type PageReleves,
  type PostVues,
} from "./trackerData";

/**
 * Profondeur lue au plus. Au-delà, la période affichée est ramenée à ses
 * derniers jours et la réponse le dit (`tronquee`) : « Tout » couvre des mois,
 * et la période d'avant double encore la lecture.
 */
export const VUES_REFONTE_MAX_JOURS = 92;

export const assertContentAnalytics = internalQuery({
  args: { userId: v.id("users"), projectId: v.id("projects") },
  handler: async (ctx, { userId, projectId }): Promise<true> => {
    await requirePermission(ctx, userId, projectId, "content.analytics");
    return true;
  },
});

/** Les posts suivis, ventilés par marché (pays visé du compte, ou marché composé). */
export const lirePostsParMarche = internalQuery({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }): Promise<PostVues[]> =>
    postsVuesCore(Object.assign(ctx, { projectId }), {
      par: "pays",
      warmup: "exclude",
    }),
});

/** Une page de relevés du projet, capturés dans `[de, a[`. */
export const lireRelevesPage = internalQuery({
  args: {
    projectId: v.id("projects"),
    de: v.number(),
    a: v.number(),
    cursor: v.union(v.string(), v.null()),
  },
  handler: async (ctx, { projectId, ...args }): Promise<PageReleves> =>
    relevesVuesPage(Object.assign(ctx, { projectId }), args),
});

export type VuesGagneesRefonte = {
  du: string;
  au: string;
  /** Vrai quand la période demandée a été ramenée à `VUES_REFONTE_MAX_JOURS`. */
  tronquee: boolean;
  total: number;
  /** Total de la période d'avant, de même durée. */
  totalAvant: number;
  parJour: { jour: string; vues: number; vuesEstimees: number }[];
  /** Par marché, du plus gros au plus petit. `cle` = code pays ou marché composé. */
  parMarche: { cle: string; libelle: string; vues: number }[];
};

/** Nombre de jours de `du` à `au`, bornes comprises. */
function joursEntre(du: string, au: string): number {
  let n = 1;
  while (shiftDay(du, n) <= au) n += 1;
  return n;
}

export const vuesGagnees = authedAction({
  args: {
    projectId: v.id("projects"),
    /** Jours Europe/Paris « AAAA-MM-JJ », bornes comprises. */
    du: v.string(),
    au: v.string(),
  },
  handler: async (ctx, args): Promise<VuesGagneesRefonte> => {
    const projectId: Id<"projects"> = args.projectId;
    await ctx.runQuery(internal.refonteAnalytics.assertContentAnalytics, {
      userId: ctx.userId,
      projectId,
    });
    if (minuitParisDe(args.du) === null || minuitParisDe(args.au) === null) {
      throw new Error("Dates attendues au format AAAA-MM-JJ.");
    }
    if (args.du > args.au) throw new Error("« du » doit précéder « au ».");
    let du = args.du;
    const au = args.au;
    let jours = joursEntre(du, au);
    const tronquee = jours > VUES_REFONTE_MAX_JOURS;
    if (tronquee) {
      du = shiftDay(au, -(VUES_REFONTE_MAX_JOURS - 1));
      jours = VUES_REFONTE_MAX_JOURS;
    }

    const posts = await ctx.runQuery(internal.refonteAnalytics.lirePostsParMarche, {
      projectId,
    });
    // La période d'avant se lit dans la même passe : sa fenêtre de relevés
    // touche celle de la période (7 jours de marge de part et d'autre).
    const duAvant = shiftDay(du, -jours);
    const auAvant = shiftDay(du, -1);
    const de = fenetreVues(duAvant, auAvant).de;
    const { a } = fenetreVues(du, au);
    const releves = await relevesVuesParPages(
      (cursor) =>
        ctx.runQuery(internal.refonteAnalytics.lireRelevesPage, {
          projectId,
          de,
          a,
          cursor,
        }),
      new Set(posts.map((p) => p.publicationId)),
    );
    const r = calculerVuesGagnees(posts, releves, { du, au });
    const avant = calculerVuesGagnees(posts, releves, { du: duAvant, au: auAvant });
    return {
      du,
      au,
      tronquee,
      total: r.total,
      totalAvant: avant.total,
      parJour: r.parJour.map((j) => ({
        jour: j.jour,
        vues: j.vues,
        vuesEstimees: j.vuesEstimees,
      })),
      parMarche: r.repartition.map((m) => ({
        cle: m.cle,
        libelle: m.libelle,
        vues: m.vues,
      })),
    };
  },
});
