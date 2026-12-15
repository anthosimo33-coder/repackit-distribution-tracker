import { publicQuery } from "./functions";
import { getProjectBySlug } from "./projects";
import { readDashboardCache } from "./dashboardCache";
import { parseShowcaseResults, type ShowcaseResults } from "./showcaseResultsMath";
import { parseShowcasePulse, type ShowcasePulse } from "./showcasePulseMath";
import { parseShowcaseStats, showcaseStatsOf, type ShowcaseStats } from "./showcaseStats";

/**
 * Chiffres de la page d'accueil publique (`/`, visiteur non connecté) : la
 * vitrine d'UNE app du studio, rangés chaque heure (cf `getShowcaseStats`).
 *
 * Endpoint PUBLIC (pré-session) : il ne renvoie que des TOTAUX — aucun nom,
 * aucun handle, aucun montant. Le slug est figé ici, jamais reçu du client :
 * la page ne peut pas s'en servir pour interroger un autre projet.
 *
 * Périmètre et calcul : convex/showcaseStats. `null` si le projet n'existe pas
 * (déploiement de dev, e2e) : la page masque alors le bloc de chiffres au lieu
 * d'afficher des zéros.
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
  handler: async (ctx): Promise<ShowcaseStats | null> => {
    const project = await getProjectBySlug(ctx, showcaseSlug());
    if (project === null) return null;

    // LU DANS LE CACHE, rangé chaque heure par la passe des décisions (cf
    // convex/dashboardDecisions `computeDecisionsJson`), qui lit déjà ces
    // publications et ces fiches. Le calcul direct relisait toutes les
    // publications de Snytch (≈ 3,7 Mio) à chaque visite qui suivait une
    // écriture — 0,22 Gio par jour le 15/12/2026. Jusqu'à 1 h de retard sur ces
    // compteurs, validé par le fondateur. Sans ligne (projet neuf, déploiement
    // de test) : calcul direct, par la même fonction.
    const json = await readDashboardCache(ctx, project._id, "showcaseStats");
    const cached = json === null ? null : parseShowcaseStats(json);
    if (cached !== null) return cached;

    const publications = await ctx.db
      .query("publications")
      .withIndex("by_project", (q) => q.eq("projectId", project._id))
      .collect();
    const creators = await ctx.db
      .query("creators")
      .withIndex("by_project", (q) => q.eq("projectId", project._id))
      .collect();
    return showcaseStatsOf(publications, creators);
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
