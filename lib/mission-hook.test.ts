import { describe, expect, it } from "vitest";
import { HOOK_MAX, hookDuTexte } from "../convex/missionHook";
import { assembleNoLabels } from "../convex/scripts";
import { speechOfFunnelStage } from "../convex/missionLabel";

describe("hookDuTexte — le titre d'une mission", () => {
  it("le premier paragraphe d'un script monté, c'est son hook", () => {
    const texte = assembleNoLabels({
      hook: "Il like ses photos à 2 h du matin",
      flux: "Tu tapes son pseudo dans Snytch, et en dix secondes tu vois tout.\n\nMoi j'ai vu trois filles.",
      cta: "Le lien est dans ma bio.",
    });
    expect(hookDuTexte(texte)).toBe("Il like ses photos à 2 h du matin");
  });

  it("un hook sur deux lignes tient sur une ligne", () => {
    expect(hookDuTexte("Si ton copain like\nles photos de son ex\n\nregarde ça")).toBe(
      "Si ton copain like les photos de son ex",
    );
  });

  it("les blancs de tête et une ligne vide « à espaces » ne trompent pas le découpage", () => {
    expect(hookDuTexte("\n\n   \n  Mon mec dort à 23 h…  \n \t\nLa suite")).toBe("Mon mec dort à 23 h…");
  });

  it("au-delà de HOOK_MAX, coupé avec « … » et jamais plus long", () => {
    const long = "mot ".repeat(80).trim();
    const h = hookDuTexte(long)!;
    expect(h.length).toBeLessThanOrEqual(HOOK_MAX);
    expect(h.endsWith("…")).toBe(true);
    expect(long.startsWith(h.slice(0, -1))).toBe(true);
  });

  it("pas de texte → pas de hook (l'écran garde le nom de campagne)", () => {
    expect(hookDuTexte(undefined)).toBeUndefined();
    expect(hookDuTexte(null)).toBeUndefined();
    expect(hookDuTexte("")).toBeUndefined();
    expect(hookDuTexte(" \n\n \n")).toBeUndefined();
  });
});

describe("speechOfFunnelStage — Parlé ou Muet", () => {
  it("tofu = parlé, bofu = muet, hors pilote = rien", () => {
    expect(speechOfFunnelStage("tofu")).toBe("spoken");
    expect(speechOfFunnelStage("bofu")).toBe("silent");
    expect(speechOfFunnelStage(undefined)).toBeNull();
  });
});
