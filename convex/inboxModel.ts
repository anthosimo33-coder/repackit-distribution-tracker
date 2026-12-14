/**
 * LA MESSAGERIE DE L'ADMIN — règles pures (aucun accès base).
 *
 * Le bouton en bas à droite de l'admin ouvre les fils des missions de TOUS les
 * projets où la personne lit les créateurs. Trois décisions du fondateur
 * (14/12/2026) :
 *  - on lit ET on répond depuis la messagerie ;
 *  - tous les projets, le projet affiché sur chaque fil ;
 *  - le compteur = les fils qui ATTENDENT une réponse : un message du créateur
 *    n'a eu ni réponse ni réaction de l'équipe. Rien n'est stocké de plus (pas
 *    de « lu ») : le compteur ne s'éteint que quand l'équipe a répondu.
 *
 * Une RÉACTION compte comme une réponse (décision du 14/12/2026, maquette des
 * emojis) : un 👍 sur le message de jeudi y répond, à lui et à ceux d'avant. Un
 * message écrit APRÈS ce message-là attend de nouveau ; retirer la réaction
 * rend l'attente.
 *
 * C'est la règle de `fils_missions` (convex/mcpFilMission) : Claude et l'écran
 * comptent la même chose.
 */

/** Ce qu'il faut d'un message pour dater l'attente. */
export type MessageDate = {
  from: "creator" | "team";
  at: number;
  /** Les réactions de l'équipe, posées sur un message du créateur. */
  reactions?: readonly { at: number }[];
};

export type EtatFil = {
  /** Un message du créateur n'a eu ni réponse ni réaction : le fil attend l'équipe. */
  aRepondre: boolean;
  /**
   * Depuis quand il attend : le PREMIER message du créateur après la dernière
   * prise de parole de l'équipe. Deux messages d'affilée (une question jeudi,
   * une relance dimanche) attendent depuis jeudi. `null` si le fil n'attend pas.
   */
  depuis: number | null;
  /** Date du dernier message ou de la dernière réaction, `null` pour un fil vide. */
  dernierLe: number | null;
};

/** Messages du plus ancien au plus récent (ordre de `threadMessages`). */
export function etatDuFil(messages: readonly MessageDate[]): EtatFil {
  // Jusqu'où l'équipe a répondu : son dernier message, ou le dernier message du
  // créateur qu'elle a marqué d'une réaction.
  let couvert = -Infinity;
  let dernierLe: number | null = null;
  for (const m of messages) {
    if (m.from === "team" || (m.reactions?.length ?? 0) > 0) couvert = Math.max(couvert, m.at);
    for (const at of [m.at, ...(m.reactions ?? []).map((r) => r.at)]) {
      if (dernierLe === null || at > dernierLe) dernierLe = at;
    }
  }
  const enAttente = messages.find((m) => m.from === "creator" && m.at > couvert);
  return { aRepondre: enAttente !== undefined, depuis: enAttente?.at ?? null, dernierLe };
}

/**
 * La réaction la plus récente du fil, si elle est plus récente que le dernier
 * message : la liste l'affiche (« Toi a réagi 👍 · I re-filmed it… »).
 */
export function derniereReaction<M extends { at: number; reactions?: readonly { at: number }[] }>(
  messages: readonly M[],
): { message: M; reaction: NonNullable<M["reactions"]>[number] } | null {
  let dernierMessage = -Infinity;
  let trouve: { message: M; reaction: NonNullable<M["reactions"]>[number] } | null = null;
  for (const m of messages) {
    dernierMessage = Math.max(dernierMessage, m.at);
    for (const r of m.reactions ?? []) {
      if (trouve === null || r.at > trouve.reaction.at) trouve = { message: m, reaction: r };
    }
  }
  return trouve !== null && trouve.reaction.at > dernierMessage ? trouve : null;
}

/**
 * L'ordre de la liste :
 *  - les fils qui attendent d'abord, LE PLUS ANCIEN en tête — celui qu'on a
 *    laissé trois jours sans réponse passe avant le message d'il y a dix minutes ;
 *  - puis les autres, le plus récent d'abord.
 */
export function trierFils<T extends EtatFil>(fils: readonly T[]): T[] {
  return [...fils].sort((x, y) => {
    if (x.aRepondre !== y.aRepondre) return x.aRepondre ? -1 : 1;
    if (x.aRepondre) return (x.depuis ?? 0) - (y.depuis ?? 0);
    return (y.dernierLe ?? 0) - (x.dernierLe ?? 0);
  });
}

/** Au-delà, l'attente s'affiche en ambre. */
export const ATTENTE_LONGUE_MS = 24 * 3_600_000;

/** Fenêtre lue : les fils dont un message a moins de 60 jours. */
export const INBOX_FENETRE_MS = 60 * 86_400_000;

/** Plafond de la liste « Tous les fils » (ceux qui attendent passent toujours). */
export const INBOX_FILS_MAX = 80;

/**
 * La liste rendue : tous les fils qui attendent, puis les autres jusqu'au
 * plafond. Un fil qui attend une réponse ne doit JAMAIS disparaître parce que la
 * liste est longue.
 */
export function plafonner<T extends EtatFil>(tries: readonly T[], max = INBOX_FILS_MAX): T[] {
  const attendent = tries.filter((f) => f.aRepondre);
  const autres = tries.filter((f) => !f.aRepondre);
  return [...attendent, ...autres.slice(0, Math.max(0, max - attendent.length))];
}
