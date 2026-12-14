import { describe, it, expect } from "vitest";
import { extraPayKeys, extraPayRule, videoPayNotes } from "./extra-video-rule";

describe("ce que touche une vidéo en plus, dit au créateur", () => {
  it("fixe + minimum : le remplacement d'une mission sous le minimum n'est pas écrit, seulement ses bonus", () => {
    const r = extraPayRule({ montantFixe: 200, minVuesParVideo: 200, tauxCPM: 0, hasBonus: true });
    expect(r).toEqual({ kind: "replace", minViews: 200, outside: "bonus" });
    expect(extraPayKeys(r)).toEqual([{ key: "then.bonus" }]);
  });

  it("un contrat aux vues le DIT : jamais « tes bonus » seuls quand les vues paient", () => {
    const r = extraPayRule({ montantFixe: 200, minVuesParVideo: 200, tauxCPM: 1, hasBonus: true });
    expect(extraPayKeys(r)).toEqual([{ key: "then.cpmBonus" }]);
  });

  it("aucun bonus ni CPM : on ne promet rien qui n'existe pas", () => {
    const r = extraPayRule({ montantFixe: 240, minVuesParVideo: 0, tauxCPM: 0, hasBonus: false });
    expect(extraPayKeys(r)).toEqual([{ key: "kept" }, { key: "then.none" }]);
  });

  it("pas de fixe au contrat : payée comme une mission", () => {
    expect(extraPayKeys(extraPayRule({ montantFixe: 0, minVuesParVideo: 200, tauxCPM: 1, hasBonus: false }))).toEqual([
      { key: "same" },
    ]);
  });
});

describe("videoPayNotes", () => {
  const pa = (o: { assignmentId: string; fixed?: number; sousMinimum?: boolean; extra?: true; remplace?: string }) => ({
    fixed: 0,
    sousMinimum: false,
    ...o,
  });
  it("dit quelle vidéo en plus a pris la place de quelle mission, et ce qu'elle touche du fixe", () => {
    const notes = videoPayNotes([
      {
        pricingBreakdown: {
          perAssignment: [
            pa({ assignmentId: "m1", sousMinimum: true }),
            pa({ assignmentId: "m2", fixed: 8 }),
            pa({ assignmentId: "x1", fixed: 8, extra: true, remplace: "m1" }),
            pa({ assignmentId: "x2", extra: true }),
          ],
        },
      },
    ]);
    expect(notes.get("x1")).toEqual({ kind: "replaces", replacedId: "m1", fixed: 8 });
    expect(notes.get("x2")).toEqual({ kind: "outside" });
    expect(notes.get("m1")).toEqual({ kind: "underMin" });
    expect(notes.has("m2")).toBe(false);
  });
  it("un cycle payé gelé (sans lignes) ne note rien", () => {
    expect(videoPayNotes([{ pricingBreakdown: { perAssignment: [] } }]).size).toBe(0);
  });
});
