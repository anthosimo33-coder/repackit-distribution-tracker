import { describe, expect, it } from "vitest";
import type { DisplayAmount } from "../convex/currencyRate";
import {
  parseShowcaseResults,
  showcaseResultsOf,
  type ShowcaseCpmInput,
} from "../convex/showcaseResultsMath";

/**
 * Les deux chiffres de la section « Les résultats » de l'accueil public : ce
 * qui s'affiche, et surtout ce qui ne s'affiche PAS (jamais un zéro, jamais un
 * montant dans la mauvaise devise).
 */

// Paie en dollars, revenu en euros (valeurs fictives).
const cpmInput: ShowcaseCpmInput = {
  fxRate: 0.9,
  creatorCost: 10_000,
  views: 12_000_000,
  currency: "eur",
};

const euros = (value: number, currency = "eur"): DisplayAmount => ({
  value,
  currency,
  converted: true,
  sourceValue: value / 0.9,
  sourceCurrency: "usd",
  rate: 0.9,
});

describe("showcaseResultsOf", () => {
  it("CPM converti en devise du revenu, coût d'acquisition repris tel quel", () => {
    // 10 000 $ × 0,9 = 9 000 € pour 12 000 000 vues → 0,75 € les 1 000.
    expect(showcaseResultsOf(cpmInput, { canDivide: true, acquisition: euros(7.64) })).toEqual({
      cpm: 0.75,
      cac: 7.64,
      currency: "EUR",
      views: 12_000_000,
    });
  });

  it("sans taux de change : rien (le coût resterait en dollars)", () => {
    expect(
      showcaseResultsOf({ ...cpmInput, fxRate: null }, { canDivide: true, acquisition: euros(7.64) }),
    ).toBeNull();
  });

  it("garde-fou PostHog/Whop déclenché : rien, même si un montant traîne", () => {
    expect(showcaseResultsOf(cpmInput, { canDivide: false, acquisition: euros(7.64) })).toBeNull();
  });

  it("coût d'acquisition resté en devise de paie : rien à côté d'un CPM en euros", () => {
    expect(
      showcaseResultsOf(cpmInput, { canDivide: true, acquisition: euros(8.27, "usd") }),
    ).toBeNull();
  });

  it("aucune vue ou aucun coût : jamais un CPM à zéro", () => {
    const cac = { canDivide: true, acquisition: euros(7.64) };
    expect(showcaseResultsOf({ ...cpmInput, views: 0 }, cac)).toBeNull();
    expect(showcaseResultsOf({ ...cpmInput, creatorCost: 0 }, cac)).toBeNull();
  });
});

describe("parseShowcaseResults", () => {
  it("relit ce que le cron range", () => {
    const r = { cpm: 0.71, cac: 7.64, currency: "EUR", views: 16_580_000 };
    expect(parseShowcaseResults(JSON.stringify(r))).toEqual(r);
  });

  it("une ligne illisible ou incomplète masque la section", () => {
    expect(parseShowcaseResults("{")).toBeNull();
    expect(parseShowcaseResults(JSON.stringify({ cpm: 0, cac: 7.64, currency: "EUR", views: 1 }))).toBeNull();
    expect(parseShowcaseResults(JSON.stringify({ cpm: 0.71, cac: 7.64, currency: "euro", views: 1 }))).toBeNull();
    expect(parseShowcaseResults(JSON.stringify({ cpm: 0.71, currency: "EUR", views: 1 }))).toBeNull();
  });
});
