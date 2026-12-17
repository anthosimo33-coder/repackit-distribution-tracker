/**
 * FERMETURE DE COMPTE PAR LA CRÉATRICE — les règles, sans base de données.
 *
 * Décision (variante B) : on lui paie d'abord ce qu'on lui doit, PUIS on efface
 * tout. Concrètement :
 *   - dès la demande, plus aucune nouvelle mission ;
 *   - son DERNIER PAIEMENT tombe à la fin de son cycle en cours (le plus tardif
 *     si elle travaille sur plusieurs projets) ;
 *   - elle peut changer d'avis jusqu'à cette date ;
 *   - l'effacement suit le paiement, au plus tard 7 jours après cette date ;
 *   - rien n'est effacé tant qu'il reste un centime dû : un paiement en retard
 *     retarde l'effacement, il ne le fait jamais perdre.
 *
 * Module pur (règle A6 : le runtime Convex n'importe rien hors de `convex/`),
 * testé par lib/account-deletion.test.ts.
 */
import { calcCycle } from "./payCycle";

/** Délai annoncé entre le dernier paiement et l'effacement. */
export const DELETION_GRACE_MS = 7 * 86_400_000;

/**
 * Date du dernier paiement : la fin du cycle en cours de chaque fiche qui a un
 * cycle (premier post publié), la plus tardive. `null` si aucune n'en a : elle
 * n'a jamais publié, il n'y a rien à lui payer, l'effacement peut être immédiat.
 */
export function lastPayoutAt(
  anchors: readonly (number | undefined)[],
  now: number,
): number | null {
  let latest: number | null = null;
  for (const anchor of anchors) {
    if (anchor === undefined) continue;
    const end = calcCycle(anchor, now).cycleEnd;
    if (latest === null || end > latest) latest = end;
  }
  return latest;
}

/** Date annoncée « au plus tard » pour l'effacement. */
export function deleteByOf(payoutAt: number): number {
  return payoutAt + DELETION_GRACE_MS;
}

export type DeletionRequestStatus = "pending" | "cancelled" | "done";

/** Elle peut annuler tant que son dernier paiement n'est pas arrivé. */
export function canCancelDeletion(
  request: { status: DeletionRequestStatus; payoutAt: number },
  now: number,
): boolean {
  return request.status === "pending" && now < request.payoutAt;
}

/**
 * Feu vert pour effacer : la demande tient toujours, la date du dernier
 * paiement est passée, et plus rien ne lui est dû, dans aucune devise.
 */
export function isReadyToErase(
  request: { status: DeletionRequestStatus; payoutAt: number },
  owed: readonly { amount: number }[],
  now: number,
): boolean {
  if (request.status !== "pending") return false;
  if (now < request.payoutAt) return false;
  return owed.every((o) => o.amount <= 0);
}
