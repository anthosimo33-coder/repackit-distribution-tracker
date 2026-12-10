import { describe, it, expect } from "vitest";
import { cleanWarmupKeywords, effectiveWarmupKeywords } from "../convex/warmup";

/**
 * MOTS-CLÉS DE WARMUP — décision du 2026-12-10 : une liste par projet, vue par
 * le créateur dès la déclaration de son compte ; les mots-clés propres à un
 * compte REMPLACENT cette liste pour lui (ils ne s'y ajoutent pas).
 */
describe("effectiveWarmupKeywords", () => {
  const projet = ["infidélité", "red flag", "rupture"];

  it("un compte sans mots-clés suit la liste du projet", () => {
    expect(effectiveWarmupKeywords([], projet)).toEqual({ keywords: projet, source: "projet" });
    expect(effectiveWarmupKeywords(undefined, projet)).toEqual({ keywords: projet, source: "projet" });
  });

  it("les mots-clés du compte remplacent la liste du projet, sans s'y ajouter", () => {
    expect(effectiveWarmupKeywords(["tinder"], projet)).toEqual({ keywords: ["tinder"], source: "compte" });
  });

  it("ni compte ni projet : aucune liste", () => {
    expect(effectiveWarmupKeywords([], undefined)).toEqual({ keywords: [], source: "aucune" });
    expect(effectiveWarmupKeywords(undefined, [])).toEqual({ keywords: [], source: "aucune" });
  });

  it("renvoie une copie : la liste du projet ne peut pas être modifiée par l'appelant", () => {
    const r = effectiveWarmupKeywords([], projet);
    r.keywords.push("x");
    expect(projet).toEqual(["infidélité", "red flag", "rupture"]);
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
