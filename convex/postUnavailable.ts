/**
 * POST QUE LA PLATEFORME DIT INDISPONIBLE — privé ou supprimé.
 *
 * Le relevé écrit son échec en TEXTE (`publications.lastCollectFailureReason`),
 * une phrase faite pour être lue à l'écran. Parmi ces phrases, certaines sont
 * un FAIT déclaré par la plateforme (« ce post est privé », « il n'existe
 * plus »), d'autres une panne de notre côté (quota, réseau, actor muet). Ce
 * module est le point unique qui sépare les deux, et les producteurs écrivent
 * leurs motifs avec SES constantes : une phrase reformulée chez eux ne peut pas
 * faire sortir un post privé de la règle sans casser le test qui les lie.
 *
 * Ce qui n'est PAS une indisponibilité, volontairement :
 *   - « Apify n'a pas rendu le post », un quota, un 5xx : on ne sait pas ;
 *   - « bloqué hors de sa région par TikTok » : le post existe et il est
 *     public, c'est TikTok qui le restreint ;
 *   - « ScrapeCreators n'a pas rendu le post (privé, supprimé, ou photo sans
 *     vues) » : trois causes possibles, dont une qui n'en est pas une.
 *
 * Pur : aucun accès base, importable par les tests et par n'importe quel module.
 */

/** TikTok : post réglé « visible par moi uniquement » (statusMsg status_self_see). */
// i18n-exempt: motif stocké en base par le relevé et comparé tel quel, pas un texte d'interface
export const TIKTOK_SELF_SEE_LABEL = "visible par son autrice uniquement";

/** TikTok : post supprimé ou inexistant (statusMsg « delete » / « doesn't exist »). */
// i18n-exempt: motif stocké en base par le relevé et comparé tel quel, pas un texte d'interface
export const TIKTOK_DELETED_LABEL = "supprimé";

/** Snapchat : la page du Spotlight répond 404. */
// i18n-exempt: motif stocké en base par le relevé et comparé tel quel, pas un texte d'interface
export const SNAPCHAT_GONE_LABEL = "introuvable sur Snapchat (supprimé ou retiré de Spotlight)";

/** Début de tout motif d'erreur ScrapeCreators (cf scrapeCreatorsViews.scFailureReason). */
// i18n-exempt: motif stocké en base par le relevé et comparé tel quel, pas un texte d'interface
export const SC_ERROR_PREFIX = "ScrapeCreators en erreur";

/**
 * ScrapeCreators répond 404 « Post not found » / « Video not found » : il a
 * cherché CE post et ne l'a pas trouvé. Lu n'importe où dans le motif, car le
 * relevé TikTok le préfixe parfois de son propre échec
 * (« webapp.video-detail absent ; ScrapeCreators en erreur (404) — … »).
 */
const SC_NOT_FOUND = `${SC_ERROR_PREFIX} (404)`;

export type PostUnavailability = "privee" | "supprimee";

/** Le motif d'échec dit-il que la plateforme ne montre plus ce post ? */
export function unavailabilityOf(reason: string | undefined): PostUnavailability | null {
  if (reason === undefined) return null;
  if (reason === TIKTOK_SELF_SEE_LABEL) return "privee";
  if (reason === TIKTOK_DELETED_LABEL || reason === SNAPCHAT_GONE_LABEL) return "supprimee";
  if (reason.includes(SC_NOT_FOUND)) return "supprimee";
  return null;
}
