import { describe, expect, it } from "vitest";
import { HOOK_MAX, hookDuTexte } from "../convex/missionHook";
import { assembleNoLabels } from "../convex/scripts";
import { missionLabelFor } from "../convex/missionLabel";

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

/**
 * « Parlé » / « Muet » est une donnée de PILOTAGE (l'étage `funnelStage` de la
 * campagne) : réservée à l'admin (04/12/2026). Le libellé de mission servi à la
 * créatrice ne la porte plus, même quand la campagne est classée.
 */
describe("missionLabelFor — rien de « Parlé » / « Muet » côté créatrice", () => {
  const campagne = {
    _id: "k57campagnetofu0000000000000000a",
    name: "Format 3 - POV Demo",
    displayName: "Vidéo lifestyle",
    funnelStage: "tofu",
  };
  const ctx = { db: { get: async () => campagne } } as unknown as Parameters<typeof missionLabelFor>[0];

  for (const stage of ["tofu", "bofu"] as const) {
    it(`campagne classée ${stage} : ni « speech » ni l'étage dans le libellé`, async () => {
      campagne.funnelStage = stage;
      const label = await missionLabelFor(ctx, {
        _id: "k17missionxxxxxxxxxxxxxxxxxxxxxx",
        scriptCombo: { campaignId: campagne._id },
        scriptHook: "Il like ses photos à 2 h du matin",
      } as unknown as Parameters<typeof missionLabelFor>[1]);
      expect(Object.keys(label).sort()).toEqual(["formatName", "formatType", "hook", "origin"]);
      expect(JSON.stringify(label)).not.toMatch(/tofu|bofu|spoken|silent/);
      expect(label.formatName).toBe("Vidéo lifestyle");
    });
  }
});
