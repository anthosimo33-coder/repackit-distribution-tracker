/**
 * UN MAUVAIS POST ET LA MISSION N'EST PAS PAYÉE.
 *
 * Arbitrage du fondateur, 01/12/2026 : « on paye le post Insta et TikTok
 * crossposté ; si celui sur TikTok n'est pas le bon, on ne paye pas — pareil
 * vidéo en privé ou autre ». Une mission est payée pour SES posts, tous : il
 * suffit d'un post fautif pour qu'elle ne touche ni fixe, ni CPM, ni bonus par
 * vidéo, ni avancée de palier.
 *
 * Avant, la règle était « payée dès qu'UN post est rémunéré » : un TikTok
 * recollé d'une autre mission, ou passé en privé, ne coûtait rien tant que
 * l'Instagram était bon. Le doublon des deux côtés était déjà exclu (19/11).
 *
 * Fautif =
 *   - DOUBLON : le lien est celui d'une autre mission (`duplicateOf`) ;
 *   - AUTRE COMPTE : le relevé a prouvé le post à quelqu'un d'autre
 *     (`foreignOwner`) ;
 *   - PRIVÉ / SUPPRIMÉ : la plateforme le DIT, au dernier relevé
 *     (cf convex/postUnavailable). Un post qui revient public est relevé, ce
 *     qui efface l'échec : la mission redevient payée d'elle-même.
 *
 * Ce qui ne rend PAS une mission fautive :
 *   - un post jamais relevé parce que le RELEVÉ échoue (quota, réseau) : on ne
 *     sait pas, et on paie (arbitrage d'origine, cf convex/collectAvailability) ;
 *   - un post de chauffe non rémunéré : il n'était pas payé de toute façon ;
 *   - un post RELEVÉ avant que son compte soit archivé (le ban TikTok FR du
 *     12/11 : toutes les vidéos d'un compte banni se disent ensuite privées ou
 *     supprimées). Il a été vu public, la créatrice n'y est pour rien. Un post
 *     jamais vu public sur ce compte reste, lui, fautif.
 *
 * Jugé en direct jusqu'au paiement du cycle, gelé ensuite comme tout le reste.
 *
 * Pur : aucun accès base.
 */

import { isRemunerated } from "./remunerate";
import { unavailabilityOf } from "./postUnavailable";

export type MissionPayBlock = "doublon" | "autre_compte" | "privee" | "supprimee";

/** Ce que la décision lit d'une publication. */
export type PayBlockPost = {
  isWarmup?: boolean;
  remunere?: boolean;
  duplicateOf?: unknown;
  foreignOwner?: unknown;
  /** Présent dès le premier relevé réussi. */
  latestSnapshotAt?: number;
  /** Échecs consécutifs ; remis à zéro par un relevé réussi. */
  collectFailureStreak?: number;
  lastCollectFailureReason?: string;
};

/**
 * Le post empêche-t-il sa mission d'être payée ? `null` = non.
 * `accountArchived` : la fiche du compte visé par ce post est archivée.
 */
export function postPayBlock(post: PayBlockPost, accountArchived: boolean): MissionPayBlock | null {
  // Un post qui ne serait pas payé de toute façon (chauffe) ne juge rien.
  // Drapeaux BRUTS : le doublon force `remunere` à false en aval
  // (payFlagsOfPublication), il ne doit pas se cacher derrière.
  if (!isRemunerated({ isWarmup: post.isWarmup === true, remunere: post.remunere })) {
    return null;
  }
  if (post.duplicateOf !== undefined && post.duplicateOf !== null) return "doublon";
  if (post.foreignOwner !== undefined && post.foreignOwner !== null) return "autre_compte";
  if ((post.collectFailureStreak ?? 0) === 0) return null;
  const unavailable = unavailabilityOf(post.lastCollectFailureReason);
  if (unavailable === null) return null;
  // Vu public, puis tombé avec son compte : pas son fait.
  if (accountArchived && post.latestSnapshotAt !== undefined) return null;
  return unavailable;
}

/** Faut-il lire la fiche du compte pour trancher ? (évite une lecture par post) */
export function payBlockNeedsAccount(post: PayBlockPost): boolean {
  return (
    post.latestSnapshotAt !== undefined &&
    (post.collectFailureStreak ?? 0) > 0 &&
    unavailabilityOf(post.lastCollectFailureReason) !== null
  );
}
