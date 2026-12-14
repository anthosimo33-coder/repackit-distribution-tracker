import { publicQuery } from "./functions";
import { getProjectBySlug } from "./projects";
import { readDashboardCache } from "./dashboardCache";
import { parseShowcaseResults, type ShowcaseResults } from "./showcaseResultsMath";
import { parseShowcasePulse, type ShowcasePulse } from "./showcasePulseMath";

/**
 * Chiffres de la page d'accueil publique (`/`, visiteur non connecté) : la
 * vitrine d'UNE app du studio, lue en direct.
 *
 * Endpoint PUBLIC (pré-session) : il ne renvoie que des TOTAUX — aucun nom,
 * aucun handle, aucun montant. Le slug est figé ici, jamais reçu du client :
 * la page ne peut pas s'en servir pour interroger un autre projet.
 *
 * Périmètre :
 *   - videos   : publications du projet, warmup compris (ce sont des vidéos
 *                réellement en ligne) ;
 *   - views    : somme des dernières vues relevées (`vuesLatest`) ;
 *   - accounts : comptes distincts qui ont publié ;
 *   - creators : fiches créateurs au statut « active ».
 * `null` si le projet n'existe pas (déploiement de dev, e2e) : la page masque
 * alors le bloc de chiffres au lieu d'afficher des zéros.
 */
/**
 * Quel projet est en vitrine sur la page d'accueil. Réglage du DÉPLOIEMENT
 * (variable Convex `SHOWCASE_PROJECT_SLUG`), pas du client : changer d'app en
 * vitrine ne demande pas de redéployer le front, et le visiteur ne peut pas
 * demander les chiffres d'un autre projet. Défaut : la première app du studio.
 *
 * Le backend e2e pointe ce réglage sur son propre projet (cf
 * scripts/convex-local.sh) : sans ça, le bloc de chiffres n'est jamais rendu
 * pendant les tests — c'est ce trou qui a laissé passer l'erreur 500 du
 * 20/09/2026.
 */
export const DEFAULT_SHOWCASE_SLUG = "snytch";

export function showcaseSlug(): string {
  return process.env.SHOWCASE_PROJECT_SLUG || DEFAULT_SHOWCASE_SLUG;
}

export const getShowcaseStats = publicQuery({
  args: {},
  handler: async (ctx) => {
    const project = await getProjectBySlug(ctx, showcaseSlug());
    if (project === null) return null;

    const publications = await ctx.db
      .query("publications")
      .withIndex("by_project", (q) => q.eq("projectId", project._id))
      .collect();
    let views = 0;
    const accounts = new Set<string>();
    let firstPublishedAt: number | null = null;
    for (const p of publications) {
      if (typeof p.vuesLatest === "number") views += p.vuesLatest;
      if (p.compte) accounts.add(p.compte.toLowerCase());
      if (typeof p.datePubli === "number") {
        firstPublishedAt =
          firstPublishedAt === null
            ? p.datePubli
            : Math.min(firstPublishedAt, p.datePubli);
      }
    }

    const creators = await ctx.db
      .query("creators")
      .withIndex("by_project", (q) => q.eq("projectId", project._id))
      .collect();

    return {
      videos: publications.length,
      views,
      accounts: accounts.size,
      creators: creators.filter((c) => c.status === "active").length,
      firstPublishedAt,
    };
  },
});

/**
 * Les deux chiffres de la section « Les résultats » (CPM, coût d'acquisition
 * d'un client), tels que le cron quotidien les a rangés (cf
 * convex/showcaseResults). Une ligne lue, jamais le calcul : c'est ce qui
 * permet de l'appeler à chaque visite. Endpoint PUBLIC : deux montants, leur
 * devise et le nombre de vues — aucun nom, aucun nombre de clients.
 * `null` sans ligne (projet absent, jamais calculé) : la section est masquée.
 */
export const getShowcaseResults = publicQuery({
  args: {},
  handler: async (ctx): Promise<ShowcaseResults | null> => {
    const project = await getProjectBySlug(ctx, showcaseSlug());
    if (project === null) return null;
    const json = await readDashboardCache(ctx, project._id, "showcaseResults");
    return json === null ? null : parseShowcaseResults(json);
  },
});

/**
 * Le pouls du studio (page carrières) : vues gagnées par jour sur deux semaines
 * et changements livrés sur Jarvia par jour sur trente jours, tels que le cron
 * quotidien les a rangés (cf convex/showcasePulse). Une ligne lue, jamais le
 * calcul. Endpoint PUBLIC : des totaux par jour — aucun nom, aucun compte,
 * aucun montant. `null` sans ligne : les cartes se montrent sans graphique.
 */
export const getShowcasePulse = publicQuery({
  args: {},
  handler: async (ctx): Promise<ShowcasePulse | null> => {
    const project = await getProjectBySlug(ctx, showcaseSlug());
    if (project === null) return null;
    const json = await readDashboardCache(ctx, project._id, "showcasePulse");
    return json === null ? null : parseShowcasePulse(json);
  },
});
