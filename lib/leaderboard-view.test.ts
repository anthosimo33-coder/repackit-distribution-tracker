import { describe, expect, it } from "vitest";
import { boardForCreator, TOP_VISIBLE, type RankedEntry } from "../convex/leaderboardView";

/** Classement à la forme de la prod : noms complets, montants au centime. */
function board(meRank: number | null, n = 8): RankedEntry[] {
  const dues = [500, 360, 276.67, 165.9, 142.1, 128.35, 96.0, 40.5];
  const names = [
    "Maëlys Robert",
    "Sofia Benali",
    "Chloé Dubois-Martin",
    "Kelly Moreau",
    "Inès Petrović",
    "Léa Garnier",
    "Nour El Amrani",
    "Camille Roux",
  ];
  return Array.from({ length: n }, (_, i) => ({
    creatorId: `k57${i}fq2wm0c8vj3tpd1rehxz6ynb45s9`,
    name: names[i],
    rank: i + 1,
    totalDue: dues[i],
    isMe: meRank === i + 1,
  }));
}

describe("boardForCreator — jamais tout le classement (règle du 04/12/2026)", () => {
  it("ne garde que les 5 premières, quelle que soit la longueur du classement", () => {
    const b = boardForCreator(board(2));
    expect(TOP_VISIBLE).toBe(5);
    expect(b.top.map((r) => r.rank)).toEqual([1, 2, 3, 4, 5]);
    expect(b.total).toBe(8);
  });

  it("dans le top 5 : sa ligne y est, sa place et l'écart avec celle du dessus", () => {
    const b = boardForCreator(board(4));
    expect(b.top.filter((r) => r.isMe).map((r) => r.rank)).toEqual([4]);
    expect(b.me?.rank).toBe(4);
    expect(b.me?.name).toBe("Kelly Moreau");
    // 276.67 - 165.9 : l'arrondi au centime évite 110.77000000000001.
    expect(b.me?.gapToAhead).toBe(110.77);
  });

  it("hors du top 5 : sa place et l'écart, mais aucune autre ligne que les cinq premières", () => {
    const b = boardForCreator(board(7));
    expect(b.me?.rank).toBe(7);
    expect(b.me?.gapToAhead).toBe(32.35);
    expect(b.top.some((r) => r.isMe)).toBe(false);
    // Ni la 6e (sa voisine du dessus), ni la 8e : seulement le top 5 et elle.
    const noms = [...b.top, b.me].map((r) => r?.name);
    expect(noms).not.toContain("Léa Garnier");
    expect(noms).not.toContain("Camille Roux");
    expect(noms).toEqual([
      "Maëlys Robert",
      "Sofia Benali",
      "Chloé Dubois-Martin",
      "Kelly Moreau",
      "Inès Petrović",
      "Nour El Amrani",
    ]);
  });

  it("première : pas d'écart", () => {
    expect(boardForCreator(board(1)).me?.gapToAhead).toBeNull();
  });

  it("moins de cinq classées : tout le monde", () => {
    expect(boardForCreator(board(2, 3)).top.map((r) => r.rank)).toEqual([1, 2, 3]);
  });

  it("égalité : l'écart vaut 0, jamais un négatif", () => {
    const entries = board(3);
    entries[2].totalDue = entries[1].totalDue;
    expect(boardForCreator(entries).me?.gapToAhead).toBe(0);
  });

  it("pas classée : aucune place inventée, le top 5 seul", () => {
    const b = boardForCreator(board(null));
    expect(b.me).toBeNull();
    expect(b.top).toHaveLength(5);
    // Présence appariée : la même liste avec elle dedans lui rend sa place.
    expect(boardForCreator(board(6)).me?.rank).toBe(6);
  });
});
