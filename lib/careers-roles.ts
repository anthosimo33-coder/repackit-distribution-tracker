import { CAREER_ROLE_SLUGS, type CareerRoleSlug } from "@/convex/careersMath";

/**
 * POSTES OUVERTS — côté front. La liste elle-même vit dans
 * `convex/careersMath.ts` (la mutation des candidatures la lit, et `convex/`
 * n'importe rien de `lib/`). Le menu de l'accueil en tire son compteur
 * (« On recrute 4 »), la page `/careers` ses lignes, chaque offre son URL
 * (`/careers/<slug>`). Fermer un poste = retirer son slug là-bas : le compteur,
 * la liste et les pages suivent.
 *
 * Aucun texte affiché ici : le menu de l'accueil, qui lit ce module, est dans
 * le périmètre i18n. Les noms de pays et de langue (en anglais, comme les
 * offres) vivent avec les pages carrières (components/careers/roles.ts).
 */
export { CAREER_ROLE_SLUGS, type CareerRoleSlug };

export function isCareerRoleSlug(value: string): value is CareerRoleSlug {
  return (CAREER_ROLE_SLUGS as readonly string[]).includes(value);
}

/** Le chemin de la page carrières, partagé par le menu et les pages. */
export const CAREERS_PATH = "/careers";

/**
 * La page « Privacy » : ce que deviennent les données d'un visiteur et d'un
 * candidat. Le formulaire de candidature y renvoie depuis sa case de
 * consentement, et les pieds de page des pages publiques en anglais aussi.
 */
export const PRIVACY_PATH = "/privacy";
