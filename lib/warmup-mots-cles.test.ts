import { describe, it, expect } from "vitest";
import {
  cleanWarmupKeywordLists,
  cleanWarmupKeywords,
  effectiveWarmupKeywords,
  paysLesPlusChoisis,
  paysPrerempli,
  warmupListFor,
} from "../convex/warmup";

/**
 * MOTS-CLÉS DE WARMUP PAR PAYS — décisions du 2026-12-10 : une liste par pays
 * visé ; un compte reçoit celle du pays qu'il vise dès sa déclaration ; ses
 * mots-clés propres la REMPLACENT (ils ne s'y ajoutent pas) ; pas de liste par
 * défaut — sans pays, ou pays sans liste, rien.
 */
const LISTES = [
  { country: "FR", keywords: ["ex", "séparation", "goumin"] },
  { country: "US", keywords: ["ex", "breakup", "heartbreak"] },
];

describe("effectiveWarmupKeywords", () => {
  it("un compte sans mots-clés reçoit la liste du pays qu'il vise", () => {
    expect(effectiveWarmupKeywords([], "US", LISTES)).toEqual({
      keywords: ["ex", "breakup", "heartbreak"],
      source: "pays",
    });
    expect(effectiveWarmupKeywords(undefined, "FR", LISTES)).toEqual({
      keywords: ["ex", "séparation", "goumin"],
      source: "pays",
    });
  });

  it("les mots-clés du compte remplacent la liste de son pays, sans s'y ajouter", () => {
    expect(effectiveWarmupKeywords(["tinder"], "FR", LISTES)).toEqual({ keywords: ["tinder"], source: "compte" });
    // … et valent aussi sans pays.
    expect(effectiveWarmupKeywords(["tinder"], undefined, LISTES)).toEqual({ keywords: ["tinder"], source: "compte" });
  });

  it("sans pays : rien, même si d'autres pays ont leur liste (pas de liste par défaut)", () => {
    expect(effectiveWarmupKeywords([], undefined, LISTES)).toEqual({ keywords: [], source: "sans-pays" });
  });

  it("un pays sans liste, ou à liste vide : rien", () => {
    expect(effectiveWarmupKeywords([], "MX", LISTES)).toEqual({ keywords: [], source: "pays-sans-liste" });
    expect(effectiveWarmupKeywords([], "MX", [{ country: "MX", keywords: [] }])).toEqual({
      keywords: [],
      source: "pays-sans-liste",
    });
    expect(effectiveWarmupKeywords([], "FR", undefined)).toEqual({ keywords: [], source: "pays-sans-liste" });
  });

  it("renvoie une copie : la liste du pays ne peut pas être modifiée par l'appelant", () => {
    const r = effectiveWarmupKeywords([], "FR", LISTES);
    r.keywords.push("x");
    expect(warmupListFor(LISTES, "FR")).toEqual(["ex", "séparation", "goumin"]);
  });
});

describe("cleanWarmupKeywordLists", () => {
  it("nettoie chaque liste, écarte les vides, garde l'ordre, et un seul exemplaire par pays (le 1er)", () => {
    expect(
      cleanWarmupKeywordLists([
        { country: "US", keywords: [" ex ", "EX", "breakup"] },
        { country: "MX", keywords: ["  ", ""] },
        { country: "FR", keywords: ["ex"] },
        { country: "US", keywords: ["autre"] },
      ]),
    ).toEqual([
      { country: "US", keywords: ["ex", "breakup"] },
      { country: "FR", keywords: ["ex"] },
    ]);
  });
});

describe("paysPrerempli", () => {
  it("le pays de l'autre compte le plus récent qui en a un", () => {
    expect(
      paysPrerempli([
        { targetCountry: "FR", _creationTime: 1 },
        { targetCountry: "US", _creationTime: 3 },
        { _creationTime: 5 },
      ]),
    ).toBe("US");
  });

  it("premier compte, ou aucun compte avec un pays : rien (le champ reste vide)", () => {
    expect(paysPrerempli([])).toBeNull();
    expect(paysPrerempli([{ _creationTime: 2 }])).toBeNull();
  });
});

describe("paysLesPlusChoisis", () => {
  it("les pays des comptes du projet, du plus fréquent au moins fréquent, sans les comptes sans pays", () => {
    const comptes = [
      { targetCountry: "FR" },
      ...Array.from({ length: 3 }, () => ({ targetCountry: "US" })),
      ...Array.from({ length: 2 }, () => ({ targetCountry: "MX" })),
      {},
      {},
      {},
      {},
    ];
    // Ni l'ordre alphabétique, ni celui d'arrivée : la fréquence.
    expect(paysLesPlusChoisis(comptes)).toEqual(["US", "MX", "FR"]);
  });

  it("à égalité, par code ; et pas plus que le plafond", () => {
    expect(paysLesPlusChoisis([{ targetCountry: "ES" }, { targetCountry: "BR" }, { targetCountry: "DE" }], 2)).toEqual([
      "BR",
      "DE",
    ]);
  });
});

describe("cleanWarmupKeywords", () => {
  it("retire les espaces et les vides, dédoublonne sans casse en gardant la 1re forme", () => {
    expect(cleanWarmupKeywords(["  Rupture ", "", "   ", "rupture", "Mon ex", "MON EX", "couple"])).toEqual([
      "Rupture",
      "Mon ex",
      "couple",
    ]);
  });

  it("garde l'ordre d'écriture", () => {
    expect(cleanWarmupKeywords(["b", "a", "c"])).toEqual(["b", "a", "c"]);
  });
});
