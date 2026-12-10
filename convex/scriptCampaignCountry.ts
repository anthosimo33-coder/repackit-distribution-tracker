import { SUPPORTED_COUNTRIES } from "./countries";

/**
 * PAYS D'UNE CAMPAGNE DE SCRIPTS — lu dans le champ, sinon dans le drapeau du nom.
 *
 * Avant le champ `scriptCampaigns.country`, l'équipe notait le pays d'une
 * campagne en collant un drapeau emoji dans son nom (« Format parlé 🇧🇷 »). Ces
 * noms restent tels quels : AUCUNE migration. Le pays se DÉDUIT à la lecture,
 * et le champ, quand il est posé (fenêtre de création ou de modification),
 * l'emporte.
 *
 *  - `country` posé (un code)  → ce pays ;
 *  - `country === null`        → « sans pays », choisi exprès : le drapeau du nom
 *                                n'est plus lu (sinon retirer le pays d'une
 *                                campagne « 🇫🇷 » serait impossible sans
 *                                réécrire son nom) ;
 *  - `country` absent          → le drapeau du nom, s'il n'y en a qu'UN pays ;
 *                                deux drapeaux différents = ambigu = sans pays.
 *
 * Pur, partagé par l'écran Scripts et les tests (lib/scripts-par-pays.test.ts).
 */

const SUPPORTED: ReadonlySet<string> = new Set(SUPPORTED_COUNTRIES);

/** Une paire d'indicateurs régionaux = un drapeau (🇫🇷 = U+1F1EB U+1F1F7). */
const FLAG = /[\u{1F1E6}-\u{1F1FF}]{2}/gu;
/** Le même, avec les espaces qui l'entourent (pour le retirer proprement). */
const FLAG_SPACED = /\s*([\u{1F1E6}-\u{1F1FF}]{2})\s*/gu;

function codeOfFlag(flag: string): string {
  return [...flag]
    .map((ch) => String.fromCharCode((ch.codePointAt(0) ?? 0) - 0x1f1e6 + 65))
    .join("");
}

/** Codes des drapeaux présents dans un texte, dans l'ordre (doublons compris). */
export function flagCodesIn(text: string): string[] {
  return [...text.matchAll(FLAG)].map((m) => codeOfFlag(m[0]));
}

/** Le pays porté par le nom : un seul pays reconnu, sinon `null`. */
export function countryFromName(name: string): string | null {
  const codes = new Set(flagCodesIn(name).filter((c) => SUPPORTED.has(c)));
  return codes.size === 1 ? [...codes][0] : null;
}

export type CampaignCountrySource = "field" | "flag" | "none";

/** Pays effectif d'une campagne, et d'où il vient. */
export function effectiveCampaignCountry(campaign: {
  name: string;
  country?: string | null;
}): { country: string | null; source: CampaignCountrySource } {
  if (campaign.country === null) return { country: null, source: "field" };
  if (campaign.country !== undefined) {
    return { country: campaign.country, source: "field" };
  }
  const fromName = countryFromName(campaign.name);
  return fromName
    ? { country: fromName, source: "flag" }
    : { country: null, source: "none" };
}

/**
 * Le titre à AFFICHER : le nom sans le drapeau du pays connu — le pays se lit
 * déjà dans le filtre et le groupe. Un drapeau d'un AUTRE pays reste visible
 * (c'est une incohérence à montrer, pas à cacher). Le nom stocké n'est jamais
 * réécrit ; un nom qui ne serait qu'un drapeau reste affiché tel quel.
 */
export function campaignTitle(name: string, country: string | null): string {
  if (!country) return name;
  let removed = false;
  const stripped = name.replace(FLAG_SPACED, (match, flag: string) => {
    if (codeOfFlag(flag) !== country) return match;
    removed = true;
    return " ";
  });
  if (!removed) return name;
  const clean = stripped.replace(/\s{2,}/g, " ").trim();
  return clean.length > 0 ? clean : name;
}
