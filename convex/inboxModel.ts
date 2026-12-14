/**
 * LA MESSAGERIE DE L'ADMIN — règles pures (aucun accès base).
 *
 * Le bouton en bas à droite de l'admin ouvre les fils des missions de TOUS les
 * projets où la personne lit les créateurs. Trois décisions du fondateur
 * (14/12/2026) :
 *  - on lit ET on répond depuis la messagerie ;
 *  - tous les projets, le projet affiché sur chaque fil ;
 *  - le compteur = les fils qui ATTENDENT une réponse : le dernier message est
 *    du créateur. Rien n'est stocké de plus (pas de « lu ») : le compteur ne
 *    s'éteint que quand l'équipe a répondu.
 *
 * C'est la règle de `fils_missions` (convex/mcpFilMission) : Claude et l'écran
 * comptent la même chose.
 */

/** Ce qu'il faut d'un message pour dater l'attente. */
export type MessageDate = { from: "creator" | "team"; at: number };

export type EtatFil = {
  /** Le dernier message est du créateur : le fil attend l'équipe. */
  aRepondre: boolean;
  /**
   * Depuis quand il attend : le PREMIER message du créateur après la dernière
   * prise de parole de l'équipe. Deux messages d'affilée (une question jeudi,
   * une relance dimanche) attendent depuis jeudi. `null` si le fil n'attend pas.
   */
  depuis: number | null;
  /** Date du dernier message, `null` pour un fil vide. */
  dernierLe: number | null;
};

/** Messages du plus ancien au plus récent (ordre de `threadMessages`). */
export function etatDuFil(messages: readonly MessageDate[]): EtatFil {
  const dernier = messages[messages.length - 1];
  if (!dernier) return { aRepondre: false, depuis: null, dernierLe: null };
  if (dernier.from !== "creator") return { aRepondre: false, depuis: null, dernierLe: dernier.at };
  let depuis = dernier.at;
  for (let i = messages.length - 1; i >= 0 && messages[i].from === "creator"; i--) {
    depuis = messages[i].at;
  }
  return { aRepondre: true, depuis, dernierLe: dernier.at };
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
