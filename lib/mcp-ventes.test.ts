/**
 * OUTIL MCP `ventes` — le pouls des ventes (convex/mcpVentesMath).
 *
 * Les cas testés sont ceux qui, mal traités, donneraient sur le widget un
 * écart FAUX ET CRÉDIBLE : une vente d'hier soir comptée « à la même heure »,
 * un renouvellement compté comme vente, un échec ou un litige compté comme de
 * l'argent, un paiement de 23 h 30 rangé le lendemain, des dollars additionnés
 * à des euros.
 */
import { describe, it, expect } from "vitest";
import {
  debutLecture,
  estNouvelleVente,
  heureParis,
  minuitParis,
  poulsDesVentes,
  type PaiementRecent,
} from "../convex/mcpVentesMath";

/** Un instant donné en heure de Paris (décembre : UTC+1). */
const paris = (s: string) => Date.parse(`${s}+01:00`);

const MAINTENANT = paris("2026-12-14T20:30:00");

function paiement(quand: string, o: Partial<PaiementRecent> = {}): PaiementRecent {
  return {
    paidAt: paris(quand),
    status: "paid",
    grossAmount: 9.99,
    feeAmount: 0.47,
    netAmount: 9.52,
    refundedAmount: 0,
    currency: "eur",
    billingReason: "subscription_create",
    ...o,
  };
}

describe("poulsDesVentes — hier à la même heure", () => {
  it("ne compte d'hier que ce qui est tombé avant la même heure", () => {
    const p = poulsDesVentes(
      [
        paiement("2026-12-13T10:00:00"),
        paiement("2026-12-13T20:00:00", { billingReason: "subscription_cycle" }),
        paiement("2026-12-13T21:00:00"),
        paiement("2026-12-14T08:00:00"),
      ],
      null,
      MAINTENANT,
    );
    expect(p.hier).toMatchObject({ jour: "2026-12-13", net: 28.56, ventes: 2, paiements: 3 });
    expect(p.hier.aLaMemeHeure).toMatchObject({ net: 19.04, ventes: 1, paiements: 2 });
    expect(heureParis(p.hier.aLaMemeHeure.jusqua)).toBe("20:30");
    expect(p.aujourdhui).toMatchObject({ jour: "2026-12-14", net: 9.52, ventes: 1, paiements: 1 });
  });

  it("compte une vente tombée à la minute même d'hier", () => {
    const p = poulsDesVentes([paiement("2026-12-13T20:30:00")], null, MAINTENANT);
    expect(p.hier.aLaMemeHeure.ventes).toBe(1);
  });
});

describe("poulsDesVentes — argent et ventes", () => {
  it("un renouvellement est de l'argent, pas une vente ; un achat unique est une vente", () => {
    const p = poulsDesVentes(
      [
        paiement("2026-12-14T09:00:00", { billingReason: "subscription_cycle" }),
        paiement("2026-12-14T10:00:00", { billingReason: "one_time", netAmount: 12.29 }),
      ],
      null,
      MAINTENANT,
    );
    expect(p.aujourdhui).toMatchObject({ net: 21.81, ventes: 1, paiements: 2 });
  });

  it("un échec ou un remboursement ne rapporte rien ; un litige en cours est une vente sans argent", () => {
    const p = poulsDesVentes(
      [
        paiement("2026-12-14T09:00:00", { status: "failed" }),
        paiement("2026-12-14T09:10:00", { status: "refunded", refundedAmount: 9.99 }),
        paiement("2026-12-14T09:20:00", { status: "disputed" }),
        paiement("2026-12-14T09:30:00", { billingReason: "subscription_cycle", refundedAmount: 2 }),
      ],
      null,
      MAINTENANT,
    );
    expect(p.aujourdhui).toMatchObject({ net: 7.52, ventes: 1, paiements: 1 });
  });

  it("ne compte pas un paiement daté après maintenant", () => {
    const p = poulsDesVentes([paiement("2026-12-14T21:00:00")], null, MAINTENANT);
    expect(p.aujourdhui).toMatchObject({ net: 0, ventes: 0, dernierPaiement: null });
  });

  it("donne l'heure du dernier paiement encaissé du jour", () => {
    const p = poulsDesVentes(
      [
        paiement("2026-12-14T08:00:00"),
        paiement("2026-12-14T19:19:00", { billingReason: "subscription_cycle" }),
        paiement("2026-12-14T20:00:00", { status: "failed" }),
      ],
      null,
      MAINTENANT,
    );
    expect(heureParis(p.aujourdhui.dernierPaiement ?? 0)).toBe("19:19");
  });
});

describe("poulsDesVentes — jours de Paris", () => {
  it("range 23 h 30 la veille, et les 7 jours sont les 7 jours complets avant aujourd'hui", () => {
    const p = poulsDesVentes(
      [
        paiement("2026-12-06T23:50:00"), // avant la fenêtre
        paiement("2026-12-07T00:10:00"),
        paiement("2026-12-13T23:30:00"),
        paiement("2026-12-14T00:05:00"),
      ],
      null,
      MAINTENANT,
    );
    expect(p.septJours).toMatchObject({ du: "2026-12-07", au: "2026-12-13", net: 19.04, ventes: 2 });
    expect(p.septJours.parJour.map((j) => j.jour)).toEqual([
      "2026-12-07",
      "2026-12-08",
      "2026-12-09",
      "2026-12-10",
      "2026-12-11",
      "2026-12-12",
      "2026-12-13",
    ]);
    expect(p.septJours.parJour[0].ventes).toBe(1);
    expect(p.hier.ventes).toBe(1);
    expect(p.aujourdhui.ventes).toBe(1);
  });

  it("lit depuis le minuit de Paris d'il y a 7 jours", () => {
    expect(debutLecture(MAINTENANT)).toBe(paris("2026-12-07T00:00:00"));
    expect(minuitParis("2026-12-14", -1)).toBe(paris("2026-12-13T00:00:00"));
  });
});

describe("poulsDesVentes — devises", () => {
  it("convertit au taux du projet, comme revenus", () => {
    const p = poulsDesVentes(
      [
        paiement("2026-12-14T09:00:00", { currency: "usd", netAmount: 10 }),
        paiement("2026-12-14T10:00:00", { netAmount: 5 }),
      ],
      [{ from: "usd", rate: 0.92 }],
      MAINTENANT,
    );
    expect(p.devise).toBe("eur");
    expect(p.aujourdhui.net).toBe(14.2);
  });

  it("n'additionne jamais deux devises sans taux", () => {
    const p = poulsDesVentes(
      [
        paiement("2026-12-14T09:00:00", { currency: "usd", netAmount: 10 }),
        paiement("2026-12-14T10:00:00", { netAmount: 5 }),
      ],
      null,
      MAINTENANT,
    );
    expect(p.aujourdhui.net).toBeNull();
    expect(p.septJours.net).toBeNull();
    expect(p.aujourdhui.ventes).toBe(2);
  });
});

describe("estNouvelleVente", () => {
  it("premier paiement et achat unique oui, renouvellement et changement d'offre non", () => {
    expect(estNouvelleVente("subscription_create")).toBe(true);
    expect(estNouvelleVente("one_time")).toBe(true);
    expect(estNouvelleVente("subscription_cycle")).toBe(false);
    expect(estNouvelleVente("subscription_update")).toBe(false);
    expect(estNouvelleVente(undefined)).toBe(false);
  });
});
