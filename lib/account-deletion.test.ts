import { describe, it, expect } from "vitest";
import {
  DELETION_GRACE_MS,
  canCancelDeletion,
  deleteByOf,
  isReadyToErase,
  lastPayoutAt,
} from "../convex/accountDeletionRules";

const DAY = 86_400_000;
const CYCLE = 30 * DAY;
const T0 = Date.UTC(2026, 11, 1);

describe("lastPayoutAt — date du dernier paiement", () => {
  it("jamais publié : aucun paiement à attendre", () => {
    expect(lastPayoutAt([], T0)).toBeNull();
    expect(lastPayoutAt([undefined, undefined], T0)).toBeNull();
  });

  it("fin du cycle en cours, pas du premier", () => {
    // Premier post 45 jours plus tôt : on est dans le 2e cycle.
    const anchor = T0 - 45 * DAY;
    expect(lastPayoutAt([anchor], T0)).toBe(anchor + 2 * CYCLE);
  });

  it("plusieurs projets : le cycle qui finit le plus tard", () => {
    const tot = T0 - 25 * DAY; // finit dans 5 jours
    const tard = T0 - 2 * DAY; // finit dans 28 jours
    expect(lastPayoutAt([tot, undefined, tard], T0)).toBe(tard + CYCLE);
  });

  it("le jour exact de fin de cycle ouvre le cycle suivant", () => {
    const anchor = T0 - CYCLE;
    expect(lastPayoutAt([anchor], T0)).toBe(T0 + CYCLE);
  });
});

describe("deleteByOf — effacement au plus tard", () => {
  it("7 jours après le dernier paiement", () => {
    expect(DELETION_GRACE_MS).toBe(7 * DAY);
    expect(deleteByOf(T0)).toBe(T0 + 7 * DAY);
  });
});

describe("canCancelDeletion — changer d'avis", () => {
  const pending = { status: "pending" as const, payoutAt: T0 };
  it("possible jusqu'au dernier paiement, pas au-delà", () => {
    expect(canCancelDeletion(pending, T0 - 1)).toBe(true);
    expect(canCancelDeletion(pending, T0)).toBe(false);
  });
  it("une demande annulée ou exécutée ne s'annule plus", () => {
    expect(canCancelDeletion({ status: "cancelled", payoutAt: T0 }, T0 - DAY)).toBe(false);
    expect(canCancelDeletion({ status: "done", payoutAt: T0 }, T0 - DAY)).toBe(false);
  });
});

describe("isReadyToErase — on paie d'abord, on efface ensuite", () => {
  const pending = { status: "pending" as const, payoutAt: T0 };
  it("avant la date du dernier paiement : jamais", () => {
    expect(isReadyToErase(pending, [], T0 - 1)).toBe(false);
  });
  it("après la date, tout versé : oui", () => {
    expect(isReadyToErase(pending, [], T0)).toBe(true);
    expect(isReadyToErase(pending, [{ amount: 0 }], T0 + DAY)).toBe(true);
  });
  it("un centime encore dû, dans n'importe quelle devise : non", () => {
    expect(isReadyToErase(pending, [{ amount: 0 }, { amount: 0.01 }], T0 + 30 * DAY)).toBe(false);
  });
  it("demande annulée : non", () => {
    expect(isReadyToErase({ status: "cancelled", payoutAt: T0 }, [], T0 + DAY)).toBe(false);
  });
});
