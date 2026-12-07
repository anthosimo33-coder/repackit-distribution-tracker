import { describe, it, expect } from "vitest";
import { extraPayKeys, extraPayRule } from "./extra-video-rule";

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
