import { CAREER_ROLE_SLUGS, type CareerRoleSlug } from "@/lib/careers-roles";

/**
 * Les postes ouverts, tels que les pages carrières les écrivent. EN ANGLAIS pour
 * les quatre pays, Espagne comprise : c'est le texte validé le 14/12/2026
 * (une seule offre, seuls le pays et la langue changent).
 *
 * L'ordre et la liste viennent de `CAREER_ROLE_SLUGS` : un poste fermé là
 * disparaît ici sans rien d'autre à toucher (le `satisfies` refuse un pays
 * oublié ou en trop).
 */
export type CareerRole = {
  slug: CareerRoleSlug;
  /**
   * Dans une phrase : « In {countryPhrase}, we need you. » — « the United States ».
   * (Pas `country` : dans ce dépôt, un champ `country` porte un code ISO, et
   * lib/country-name.test refuse qu'on l'affiche tel quel.)
   */
  countryPhrase: string;
  /** Seul, en titre ou en liste : « United States ». */
  countryName: string;
  /** « speak {language} natively ». */
  language: string;
  /** Classe du drapeau (`fl f-xx`), code ISO en minuscules. */
  flag: "de" | "it" | "es" | "us";
};

const ROLES = {
  germany: { slug: "germany", countryPhrase: "Germany", countryName: "Germany", language: "German", flag: "de" },
  italy: { slug: "italy", countryPhrase: "Italy", countryName: "Italy", language: "Italian", flag: "it" },
  spain: {
    slug: "spain",
    countryPhrase: "Spain",
    countryName: "Spain",
    language: "Spanish (from Spain)",
    flag: "es",
  },
  "united-states": {
    slug: "united-states",
    countryPhrase: "the United States",
    countryName: "United States",
    language: "English",
    flag: "us",
  },
} satisfies Record<CareerRoleSlug, CareerRole>;

export const CAREER_ROLES: readonly CareerRole[] = CAREER_ROLE_SLUGS.map((slug) => ROLES[slug]);

export function careerRole(slug: CareerRoleSlug): CareerRole {
  return ROLES[slug];
}

/** La paie, affichée telle quelle sur chaque offre (décision du 14/12/2026). */
export const CAREER_PAY = {
  fixedPerMonth: "$650",
  perThousandViews: "$0.50",
} as const;
