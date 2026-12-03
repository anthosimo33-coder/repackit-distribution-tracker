import { describe, it, expect } from "vitest";
import { normalizeWhopPayment } from "../convex/whopApi";
import * as srv from "../convex/whopRevenue";
import { summarizeWhopRevenue, type WhopPaymentLike } from "./whop-revenue";

/**
 * La TVA n'est pas un frais Whop. Whop, marchand de référence, prélève la taxe
 * de vente comprise dans un prix TTC et la reverse à l'État. Premier paiement
 * Kopycat (03/12/2026), relu tel quel sur l'API : 29,99 € TTC, `tax_amount`
 * 5,00 €, `tax_behavior: "inclusive"`, `amount_after_fees` 22,85 €. Le reçu
 * Whop dit « Taxe de vente reversée par Whop −5,00 € · Frais −2,14 € ». Jarvia
 * affichait « Frais Whop −7,14 € », soit 23,8 % au lieu de 7,1 %.
 */
const money = (amount: string) => ({ amount, currency: "eur", decimals: 2, display_decimals: 2 });

const KOPYCAT_PAYMENT = {
  id: "pay_kopycat1",
  status: "paid",
  substatus: "succeeded",
  billing_reason: "subscription_create",
  currency: "eur",
  total: money("29.99"),
  subtotal: money("29.99"),
  tax_amount: money("5.00"),
  tax_behavior: "inclusive",
  tax_refunded_amount: money("0.00"),
  amount_after_fees: money("22.85"),
  refunded_amount: money("0.00"),
  paid_at: "2026-12-03T19:49:00Z",
  variant_id: "plan_kopycat_mensuel",
};

describe("TVA d'un paiement Whop : lue à part des frais", () => {
  it("lit la TVA et ne la compte pas dans les frais", () => {
    const p = normalizeWhopPayment(KOPYCAT_PAYMENT)!;
    expect(p.grossAmount).toBe(29.99);
    expect(p.taxAmount).toBe(5);
    expect(p.feeAmount).toBe(2.14);
    expect(p.netAmount).toBe(22.85);
  });

  it("sans taxe (ou compte qui ne la fournit pas), aucun champ n'est posé", () => {
    const sansTaxe = normalizeWhopPayment({ ...KOPYCAT_PAYMENT, tax_amount: money("0.00") })!;
    expect(sansTaxe.taxAmount).toBeUndefined();
    expect(sansTaxe.feeAmount).toBe(7.14);
    const ancien: Record<string, unknown> = { ...KOPYCAT_PAYMENT };
    delete ancien.tax_amount;
    expect(normalizeWhopPayment(ancien)!.taxAmount).toBeUndefined();
  });
});

function paye(over: Partial<WhopPaymentLike>): WhopPaymentLike {
  return {
    status: "paid",
    grossAmount: 29.99,
    feeAmount: 2.14,
    netAmount: 22.85,
    refundedAmount: 0,
    currency: "eur",
    taxAmount: 5,
    ...over,
  };
}

describe("summarizeWhopRevenue : la TVA sort des frais", () => {
  it("brut 29,99 € = TVA 5,00 € + frais 2,14 € + net 22,85 €", () => {
    const s = summarizeWhopRevenue([paye({})]);
    expect(s.gross).toBe(29.99);
    expect(s.tax).toBe(5);
    expect(s.fees).toBe(2.14);
    expect(s.feeRate).toBe(0.0714);
    // Le net ne bouge pas : il a toujours été juste.
    expect(s.net).toBe(22.85);
  });

  it("sans TVA, les frais restent brut − net (Snytch inchangé)", () => {
    const s = summarizeWhopRevenue([
      paye({ grossAmount: 9.99, netAmount: 9.49, taxAmount: undefined }),
    ]);
    expect(s.tax).toBe(0);
    expect(s.fees).toBe(0.5);
  });

  it("en deux devises converties, le taux de frais exclut aussi la TVA", () => {
    const fx = [{ from: "usd", rate: 0.9 }];
    const s = summarizeWhopRevenue(
      [paye({}), paye({ currency: "usd", grossAmount: 29.99, netAmount: 27.85, taxAmount: 0 })],
      fx,
    );
    // Brut 29,99 + 26,99 = 56,98 ; TVA 5 ; net 22,85 + 25,07 = 47,92 → frais 4,06.
    expect(s.tax).toBe(5);
    expect(s.feeRate).toBe(0.07);
  });

  it("la réplique convex donne EXACTEMENT le même résultat", () => {
    const lot = [paye({}), paye({ grossAmount: 9.99, netAmount: 9.49, taxAmount: undefined })];
    expect(srv.summarizeWhopRevenue(lot)).toEqual(summarizeWhopRevenue(lot));
  });
});
