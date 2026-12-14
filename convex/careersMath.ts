/**
 * CANDIDATURES — ce qu'une candidature Country Manager contient, et les règles
 * qu'elle doit tenir. Module PUR : le formulaire public s'en sert pour dire, à
 * chaque étape, ce qui manque ; la mutation (convex/careers) pour refuser ce
 * qui serait passé à côté du formulaire. Une seule source, deux lecteurs.
 *
 * Les huit questions sont celles du texte validé le 14/12/2026. Aucun texte
 * affiché ici : des identifiants de champ, que l'écran traduit en messages.
 */

/**
 * Les postes ouverts, par slug — la liste qui fait foi (le menu du site en tire
 * son compteur, les pages carrières leurs URL, la mutation le poste accepté).
 * Elle vit ici, dans `convex/`, parce que la mutation la lit (règle A6 :
 * `convex/` n'importe rien de `lib/`) ; `lib/careers-roles` la ré-exporte pour
 * le front.
 */
export const CAREER_ROLE_SLUGS = ["germany", "italy", "spain", "united-states"] as const;
export type CareerRoleSlug = (typeof CAREER_ROLE_SLUGS)[number];

export const MANAGED_CHOICES = ["never", "a_few", "whole_team"] as const;
export type ManagedChoice = (typeof MANAGED_CHOICES)[number];

export const FIRST_MONTH_CHOICES = ["0_4", "5_8", "9_plus"] as const;
export type FirstMonthChoice = (typeof FIRST_MONTH_CHOICES)[number];

export const ACCOUNT_PLATFORMS = ["tiktok", "instagram"] as const;
export type AccountPlatform = (typeof ACCOUNT_PLATFORMS)[number];

/** Au plus : assez pour un profil réel, trop peu pour servir de dépôt. */
export const MAX_ACCOUNTS = 6;

/**
 * CONSERVATION — une candidature est effacée deux ans après son envoi (tâche
 * quotidienne `careers.purgeOldApplications`). La page `/privacy` le promet
 * (« two years after you apply ») : changer l'un, c'est changer l'autre.
 */
export const APPLICATION_RETENTION_DAYS = 730;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Toute candidature reçue AVANT cet instant a fait son temps. */
export function applicationPurgeBefore(now: number): number {
  return now - APPLICATION_RETENTION_DAYS * DAY_MS;
}

export const LIMITS = {
  name: 120,
  email: 254,
  whatsapp: 32,
  handle: 120,
  managedFor: 200,
  exclusiveWith: 200,
  why: 2000,
} as const;

export type ApplicationInput = {
  role: string;
  name: string;
  email: string;
  whatsapp: string;
  livesInCountry: boolean | null;
  accounts: { platform: AccountPlatform; handle: string }[];
  managed: ManagedChoice | null;
  managedFor: string;
  firstMonth: FirstMonthChoice | null;
  exclusive: boolean | null;
  exclusiveWith: string;
  why: string;
  consent: boolean;
};

export type ApplicationField =
  | "role"
  | "name"
  | "email"
  | "whatsapp"
  | "livesInCountry"
  | "accounts"
  | "managed"
  | "managedFor"
  | "firstMonth"
  | "exclusive"
  | "exclusiveWith"
  | "why"
  | "consent";

/** Les étapes du formulaire (une étape = un écran) et les champs que chacune valide. */
export const APPLICATION_STEPS: readonly (readonly ApplicationField[])[] = [
  ["name", "email", "whatsapp", "livesInCountry"],
  ["accounts", "managed", "managedFor"],
  ["firstMonth", "exclusive", "exclusiveWith"],
  ["why", "consent"],
];

/** Une adresse plausible : un @, un domaine avec un point, rien d'autre d'exotique. */
export function isPlausibleEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim()) && email.trim().length <= LIMITS.email;
}

/** Un numéro WhatsApp : au moins 6 chiffres, et seulement des chiffres, espaces, +, -, (, ), points. */
export function isPlausiblePhone(phone: string): boolean {
  const t = phone.trim();
  return /^[+\d(][\d\s().-]*$/.test(t) && t.replace(/\D/g, "").length >= 6 && t.length <= LIMITS.whatsapp;
}

/** Rempli, et pas plus long que `max`. (Écrit sans « > … < » : la garde i18n y lirait du JSX.) */
const filled = (s: string, max: number) => s.trim().length !== 0 && !(s.trim().length > max);

/**
 * Les champs en défaut, dans l'ordre du formulaire. `fields` restreint la
 * vérification à une étape ; sans lui, tout est vérifié (envoi final).
 */
export function applicationErrors(
  input: ApplicationInput,
  fields: readonly ApplicationField[] = APPLICATION_STEPS.flat(),
  roles: readonly string[] | null = null,
): ApplicationField[] {
  const bad = new Set<ApplicationField>();
  if (roles !== null && !roles.includes(input.role)) bad.add("role");
  if (!filled(input.name, LIMITS.name)) bad.add("name");
  if (!isPlausibleEmail(input.email)) bad.add("email");
  if (!isPlausiblePhone(input.whatsapp)) bad.add("whatsapp");
  if (input.livesInCountry === null) bad.add("livesInCountry");
  const accounts = input.accounts.filter((a) => a.handle.trim().length > 0);
  if (
    accounts.length === 0 ||
    input.accounts.length > MAX_ACCOUNTS ||
    accounts.some((a) => !ACCOUNT_PLATFORMS.includes(a.platform) || a.handle.trim().length > LIMITS.handle)
  ) {
    bad.add("accounts");
  }
  if (input.managed === null || !MANAGED_CHOICES.includes(input.managed)) bad.add("managed");
  // « Pour quelle app ou marque ? » : facultatif, mais borné.
  if (input.managedFor.trim().length > LIMITS.managedFor) bad.add("managedFor");
  if (input.firstMonth === null || !FIRST_MONTH_CHOICES.includes(input.firstMonth)) bad.add("firstMonth");
  if (input.exclusive === null) bad.add("exclusive");
  // « Oui, laquelle ? » : le nom est demandé dès qu'on répond oui.
  if (input.exclusive === true && !filled(input.exclusiveWith, LIMITS.exclusiveWith)) bad.add("exclusiveWith");
  if (input.exclusiveWith.trim().length > LIMITS.exclusiveWith) bad.add("exclusiveWith");
  if (!filled(input.why, LIMITS.why)) bad.add("why");
  if (input.consent !== true) bad.add("consent");
  return fields.filter((f) => bad.has(f)).concat(bad.has("role") && !fields.includes("role") ? ["role"] : []);
}

/**
 * Un pseudo tel qu'on le range : sans espace autour, sans « @ » de tête, et
 * réduit au pseudo quand on a collé le lien du profil.
 */
export function normalizeHandle(handle: string): string {
  const t = handle.trim();
  const fromUrl = /(?:tiktok\.com\/@|instagram\.com\/)([^/?#\s]+)/i.exec(t);
  return (fromUrl ? fromUrl[1] : t).replace(/^@+/, "");
}
