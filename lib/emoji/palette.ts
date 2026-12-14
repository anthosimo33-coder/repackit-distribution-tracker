/**
 * LA PALETTE D'EMOJIS de la messagerie de l'admin — données et recherche.
 *
 * `emojis.json` est généré par `scripts/emoji-data-gen.mjs` (emojibase-data,
 * Emoji 15.0 au plus). Chargé à la PREMIÈRE ouverture de la palette (≈ 70 Ko
 * compressés) : la barre de réactions rapides n'en a pas besoin.
 */
import { RECENTS_PAR_DEFAUT } from "../../convex/emojiModel";

/** [caractère, groupe emojibase, libellé FR, libellé EN, mots cherchés]. */
export type EmojiLigne = [string, number, string, string, string];

/**
 * Les onglets du bas, dans l'ordre de la maquette (le 14/12/2026) : smileys,
 * personnes, animaux, nourriture, activités, voyages, objets. Les symboles et
 * les drapeaux suivent les objets dans la liste, sous le même onglet.
 */
export const GROUPES = [
  { id: 0, onglet: "😀" },
  { id: 1, onglet: "👋" },
  { id: 3, onglet: "🐶" },
  { id: 4, onglet: "🍕" },
  { id: 6, onglet: "⚽" },
  { id: 5, onglet: "✈️" },
  { id: 7, onglet: "💡" },
  { id: 8, onglet: null },
  { id: 9, onglet: null },
] as const;

export const ONGLET_RECENTS = "🕘";

/** Chaque famille de la liste, et l'onglet qu'elle allume quand on la voit. */
export const SECTIONS = GROUPES.map((g, i) => ({
  id: g.id,
  cle: g.onglet ?? `g${g.id}`,
  onglet: GROUPES.slice(0, i + 1).findLast((x) => x.onglet !== null)?.onglet ?? ONGLET_RECENTS,
}));

/** Les onglets du bas : les récents, puis une famille par onglet. */
export const ONGLETS = [
  { cle: ONGLET_RECENTS, id: null },
  ...GROUPES.flatMap((g) => (g.onglet ? [{ cle: g.onglet, id: g.id }] : [])),
];

let chargement: Promise<EmojiLigne[]> | null = null;

/** Les emojis, chargés une fois pour toute la session. */
export function chargerEmojis(): Promise<EmojiLigne[]> {
  chargement ??= import("./emojis.json").then((m) => (m.default as unknown as { e: EmojiLigne[] }).e);
  return chargement;
}

/** « Cœur », « coeur », « COEUR » : la même chose. */
export function normaliser(s: string): string {
  return s
    .toLowerCase()
    .replace(/œ/g, "oe")
    .replace(/æ/g, "ae")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .trim();
}

/** Les plus employés dans une messagerie, du plus au moins courant. */
const COURANTS = [
  "❤️", "👍", "😂", "🙏", "🔥", "👀", "🙌", "✅", "😍", "🥰", "😊", "😭", "🥹", "🤣", "💯", "🎉",
  "👏", "💪", "😘", "✨", "😅", "🤔", "👌", "😉", "🥳", "😎", "💕", "🫶", "👎", "😢",
];

/**
 * Les emojis dont un mot commence par chacun des mots cherchés (« coeur
 * rouge », « thumbs »). Le nom d'abord, les mots-clés ensuite ; à égalité,
 * les emojis courants en tête : « feu » donne 🔥 avant ❤️‍🔥, « coeur » donne ❤️
 * avant 🫀, « pouce » donne 👍 avant 👎.
 */
export function chercher(emojis: readonly EmojiLigne[], q: string): EmojiLigne[] {
  const mots = normaliser(q).split(/\s+/).filter(Boolean);
  if (mots.length === 0) return [];
  const phrase = mots.join(" ");
  const trouves: { e: EmojiLigne; score: number; courant: number; rang: number }[] = [];
  emojis.forEach((e, rang) => {
    const noms = [normaliser(e[2]), normaliser(e[3])];
    const cles = ` ${e[4]}`;
    if (!mots.every((m) => cles.includes(` ${m}`))) return;
    const nomMots = noms.flatMap((n) => n.split(/[\s:,]+/));
    let score: number;
    if (noms.some((n) => n.startsWith(phrase))) score = 1;
    else if (mots.every((m) => nomMots.includes(m))) score = 2;
    else if (mots.every((m) => nomMots.some((w) => w.startsWith(m)))) score = 3;
    else score = 4;
    const i = COURANTS.indexOf(e[0]);
    trouves.push({ e, score, courant: i === -1 ? COURANTS.length : i, rang });
  });
  return trouves.sort((x, y) => x.score - y.score || x.courant - y.courant || x.rang - y.rang).map((x) => x.e);
}

const CLE_RECENTS = "jv-emojis-recents";
export const RECENTS_MAX = 8;

/** Les emojis utilisés en dernier sur ce navigateur. */
export function lireRecents(): string[] {
  try {
    const brut = JSON.parse(localStorage.getItem(CLE_RECENTS) ?? "null") as unknown;
    if (Array.isArray(brut) && brut.every((x) => typeof x === "string") && brut.length > 0) {
      return brut.slice(0, RECENTS_MAX);
    }
  } catch {
    // Stockage indisponible ou abîmé : les récents par défaut.
  }
  return [...RECENTS_PAR_DEFAUT];
}

/** `emoji` passe en tête des récents. */
export function noterRecent(emoji: string): void {
  try {
    const suite = [emoji, ...lireRecents().filter((e) => e !== emoji)].slice(0, RECENTS_MAX);
    localStorage.setItem(CLE_RECENTS, JSON.stringify(suite));
  } catch {
    // Navigation privée stricte : rien à retenir.
  }
}
