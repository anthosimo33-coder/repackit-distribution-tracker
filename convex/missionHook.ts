/**
 * LE HOOK D'UNE MISSION — le titre sous lequel la créatrice la reconnaît.
 *
 * Toutes les missions d'une campagne portaient le même nom (« Format 3 - POV
 * Demo ») : dans « Missions » comme sur l'accueil, impossible de savoir
 * laquelle est laquelle sans l'ouvrir. Le hook, lui, est propre à chaque vidéo,
 * et c'est la phrase qu'elle a lue en tournant.
 *
 * Le texte figé d'un script est monté hook → flux → cta, séparés par une ligne
 * vide (`assembleNoLabels`, défis compris) : le hook est donc son PREMIER
 * PARAGRAPHE. On le lit dans le texte figé, pas dans la brique : c'est ce texte
 * que la fiche montre (variables remplies, corrections faites sur la mission).
 *
 * Module PUR (aucun import `_generated`) : testé en vitest
 * (lib/mission-hook.test.ts).
 */

/** Au-delà, le titre est coupé : c'est une ligne de liste, pas le script. */
export const HOOK_MAX = 140;

/**
 * Le premier paragraphe non vide d'un texte, sur une ligne, coupé à `HOOK_MAX`
 * caractères (« … » compris). `undefined` = pas de texte : l'appelant garde son
 * titre d'avant (nom de campagne ou de format).
 */
export function hookDuTexte(text: string | null | undefined): string | undefined {
  if (!text) return undefined;
  const premier = text
    .split(/\n[ \t]*\n/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .find((p) => p.length > 0);
  if (premier === undefined) return undefined;
  if (premier.length <= HOOK_MAX) return premier;
  return `${premier.slice(0, HOOK_MAX - 1).trimEnd()}…`;
}
