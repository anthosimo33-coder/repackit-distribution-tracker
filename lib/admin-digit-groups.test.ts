import { describe, it, expect } from "vitest";
import { widenDigitGroups } from "./admin-digit-groups";
import { formatMoney, formatMoneyWhole } from "./format-rate";
import { formatNumber } from "./format";
import { formatMoneyByCurrency } from "./money-by-currency";

/**
 * Les entrées sont les SORTIES RÉELLES des formateurs de l'admin, pas des
 * chaînes écrites à la main : c'est leur forme (espace fine entre les
 * milliers, espace insécable avant le symbole) que l'écran reçoit.
 */
const NARROW = "\u202F";
const NBSP = "\u00A0";

describe("widenDigitGroups — séparateur de milliers lisible en Switzer", () => {
  it("un montant en euros : l'espace fine des milliers devient insécable ordinaire", () => {
    const brut = formatMoney(1834.2, "eur");
    expect(brut).toContain(`1${NARROW}834`); // la forme qu'Intl donne vraiment
    expect(widenDigitGroups(brut)).toBe(`1${NBSP}834,20${NBSP}€`);
  });

  it("tous les groupes d'un grand nombre, pas seulement le premier", () => {
    expect(widenDigitGroups(formatNumber(1834567))).toBe(`1${NBSP}834${NBSP}567`);
    expect(widenDigitGroups(formatMoneyWhole(-12345678, "usd"))).toBe(
      `-12${NBSP}345${NBSP}678${NBSP}$`,
    );
  });

  it("les totaux par devise : chaque montant, et le « · » qui les sépare reste", () => {
    const total = formatMoneyByCurrency([
      { currency: "eur", amount: 1200 },
      { currency: "usd", amount: 3400 },
    ]);
    const élargi = widenDigitGroups(total);
    expect(élargi).not.toContain(NARROW);
    expect(élargi).toBe(`1${NBSP}200,00${NBSP}€ · 3${NBSP}400,00${NBSP}$`);
  });

  it("l'espace fine qui n'est PAS entre deux chiffres reste telle quelle", () => {
    // Heure anglaise d'Intl (« 6:30 PM ») et ponctuation française.
    expect(widenDigitGroups(`6:30${NARROW}PM`)).toBe(`6:30${NARROW}PM`);
    expect(widenDigitGroups(`Total${NARROW}: 12`)).toBe(`Total${NARROW}: 12`);
    expect(widenDigitGroups(`1${NARROW}834${NARROW}€`)).toBe(`1${NBSP}834${NARROW}€`);
  });

  it("un texte sans espace fine revient inchangé, et rien d'autre ne bouge", () => {
    const anglais = formatMoney(1834.2, "eur", "en-US");
    expect(widenDigitGroups(anglais)).toBe(anglais);
    expect(widenDigitGroups("Paiements")).toBe("Paiements");
    expect(widenDigitGroups(formatMoney(4.99, "eur"))).toBe(formatMoney(4.99, "eur"));
  });
});
