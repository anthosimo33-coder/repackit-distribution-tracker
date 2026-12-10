import { describe, expect, it } from "vitest";
import { tranches } from "../convex/trackerCourbe";

describe("tranches de la courbe du Tracker", () => {
  it("couvre [de, a[ sans trou ni chevauchement, la dernière jusqu'à « Au »", () => {
    const t = tranches(1_000, 9_000, 5_000);
    expect(t).toHaveLength(8);
    expect(t[0][0]).toBe(1_000);
    for (let i = 1; i < t.length; i++) expect(t[i][0]).toBe(t[i - 1][1]);
    expect(t.at(-1)?.[1]).toBe(9_000);
  });

  it("laisse la dernière ouverte quand « Au » ne l'est pas", () => {
    const t = tranches(0, Number.MAX_SAFE_INTEGER, 80_000);
    expect(t[6][1]).toBe(70_000);
    expect(t.at(-1)).toEqual([70_000, Number.MAX_SAFE_INTEGER]);
  });

  it("une seule tranche quand la fenêtre est trop courte ou à venir", () => {
    expect(tranches(100, 104, 1_000)).toEqual([[100, 104]]);
    expect(tranches(5_000, Number.MAX_SAFE_INTEGER, 1_000)).toEqual([[5_000, Number.MAX_SAFE_INTEGER]]);
  });
});
