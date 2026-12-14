/**
 * LES EMOJIS DU FIL D'UNE MISSION — règles pures (aucun accès base), partagées
 * par le serveur et les deux écrans (messagerie de l'admin, espace créateur).
 *
 * Maquette validée le 14/12/2026 (13 états) :
 *  - l'équipe RÉAGIT au message d'un créateur avec un emoji. La réaction compte
 *    comme une réponse (convex/inboxModel) et s'affiche sur sa mission, SANS
 *    e-mail ;
 *  - un message fait seulement d'emojis (trois au plus) s'affiche en grand.
 */

/** La barre qui s'ouvre au survol d'un message, dans l'ordre de la maquette. */
export const REACTIONS_RAPIDES = ["👍", "❤️", "😂", "🙏", "🔥", "👀"] as const;

/** Les « Récents » d'une palette jamais utilisée. */
export const RECENTS_PAR_DEFAUT = ["👍", "🙏", "🔥", "❤️", "👀", "😂", "🙌", "✅"] as const;

/**
 * UN emoji, tel qu'un clavier l'écrit :
 *  - un caractère affiché en emoji (😀), ou un pictogramme suivi du sélecteur
 *    emoji (❤️) ou d'une couleur de peau (☝🏽) ;
 *  - éventuellement une couleur de peau, des marques de drapeau (🏴󠁧󠁢󠁳󠁣󠁴󠁿) ;
 *  - éventuellement d'autres emojis collés par un ZWJ (👨‍👩‍👧, ❤️‍🔥, 🏳️‍🌈) ;
 *  - ou deux lettres régionales (🇫🇷), ou une touche (1️⃣).
 * « © » ou « ❤ » sans sélecteur s'affichent en texte : ce n'en est pas un.
 */
const PICTO = String.raw`(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}(?=️|\p{Emoji_Modifier}))️?\p{Emoji_Modifier}?(?:[\u{E0020}-\u{E007E}]+\u{E007F})?`;
const UN = String.raw`(?:[#*0-9]️?⃣|\p{Regional_Indicator}{2}|${PICTO}(?:‍(?:\p{Emoji_Presentation}|\p{Extended_Pictographic})️?\p{Emoji_Modifier}?)*)`;

const UN_SEUL = new RegExp(`^${UN}$`, "u");
const QUE_DES_EMOJIS = new RegExp(`^\\s*(?:${UN}\\s*){1,3}$`, "u");

/** Plus long qu'une famille de quatre avec couleurs de peau : pas un emoji. */
const EMOJI_MAX = 40;

/** La réaction envoyable (un seul emoji, bords nettoyés), ou `null`. */
export function cleanReaction(emoji: string): string | null {
  const e = emoji.trim();
  if (e.length === 0 || e.length > EMOJI_MAX) return null;
  return UN_SEUL.test(e) ? e : null;
}

/** Le message n'est fait que d'emojis (1 à 3) : il s'affiche en grand. */
export function emojiSeul(text: string): boolean {
  return text.length <= EMOJI_MAX * 3 && QUE_DES_EMOJIS.test(text);
}

/** Une réaction telle qu'elle est stockée sur le message. */
export type Reaction<U = string> = { userId: U; emoji: string; at: number };

/** Les réactions d'un message, groupées par emoji, dans l'ordre où elles sont arrivées. */
export function grouperReactions<U>(
  reactions: readonly Reaction<U>[],
): { emoji: string; n: number; userIds: U[] }[] {
  const groupes = new Map<string, { emoji: string; n: number; userIds: U[]; premier: number }>();
  for (const r of reactions) {
    const g = groupes.get(r.emoji);
    if (g) {
      g.n += 1;
      g.userIds.push(r.userId);
      g.premier = Math.min(g.premier, r.at);
    } else {
      groupes.set(r.emoji, { emoji: r.emoji, n: 1, userIds: [r.userId], premier: r.at });
    }
  }
  return [...groupes.values()]
    .sort((x, y) => x.premier - y.premier)
    .map(({ emoji, n, userIds }) => ({ emoji, n, userIds }));
}

/**
 * Pose, change ou retire la réaction d'UNE personne : une réaction par
 * personne et par message (en choisir une autre la remplace). `emoji: null`
 * la retire.
 */
export function avecReaction<U>(
  reactions: readonly Reaction<U>[],
  userId: U,
  emoji: string | null,
  at: number,
): Reaction<U>[] {
  const autres = reactions.filter((r) => r.userId !== userId);
  return emoji === null ? autres : [...autres, { userId, emoji, at }];
}
