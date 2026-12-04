import { describe, expect, it } from "vitest";
import {
  closestNextTier,
  currentCycle,
  cycleBonus,
  cycleCounts,
  fixeProgress,
  onlineVideos,
  videoEarned,
  videoPayNotes,
} from "./creator-gains";

const group = (o: Partial<Parameters<typeof fixeProgress>[0][number]> = {}) => ({
  montantFixe: 150,
  nbVideosCible: 30,
  videoCount: 12,
  fixed: 60,
  seuilVuesFixe: 0,
  groupViews: 0,
  fixeBloque: false,
  ...o,
});

describe("currentCycle", () => {
  const a = { cycleStart: 0, cycleEnd: 10 };
  const b = { cycleStart: 10, cycleEnd: 20 };
  it("prend le cycle qui contient maintenant", () => {
    expect(currentCycle([b, a], 5)).toBe(a);
  });
  it("sinon le plus récent (le premier de la liste)", () => {
    expect(currentCycle([b, a], 25)).toBe(b);
  });
  it("rien sans cycle", () => {
    expect(currentCycle([], 5)).toBeNull();
  });
});

describe("fixeProgress", () => {
  it("lit les vidéos publiées et l'objectif du groupe", () => {
    expect(fixeProgress([group()], null)).toMatchObject({ done: 12, target: 30, fixeBloque: false });
  });
  it("écarte un barème sans fixe (défis)", () => {
    expect(fixeProgress([group({ montantFixe: 0, fixed: 0, nbVideosCible: 0 })], null)).toBeNull();
  });
  it("additionne deux groupes", () => {
    const p = fixeProgress([group(), group({ videoCount: 3, nbVideosCible: 10, fixeBloque: true })], null);
    expect(p).toMatchObject({ done: 15, target: 40, fixeBloque: true });
  });
  it("sans vidéo encore, part du contrat à zéro", () => {
    expect(
      fixeProgress([], { montantFixe: 150, nbVideosCible: 30, seuilVuesFixe: 5000, minVuesParVideo: 200 }),
    ).toEqual({
      done: 0,
      target: 30,
      seuil: 5000,
      groupViews: 0,
      fixeBloque: true,
      sousMinimum: 0,
      minVues: 200,
      extrasRemplacantes: 0,
    });
  });
  it("compte les vidéos en plus entrées dans le fixe, groupes additionnés", () => {
    const p = fixeProgress(
      [group({ videosSousMinimum: 2, extrasRemplacantes: 1 }), group({ extrasRemplacantes: 1 }), group()],
      null,
    );
    expect(p).toMatchObject({ sousMinimum: 2, extrasRemplacantes: 2 });
  });
  it("sans fixe au contrat, rien", () => {
    expect(fixeProgress([], { montantFixe: 0, nbVideosCible: 0, seuilVuesFixe: 0, minVuesParVideo: 0 })).toBeNull();
  });
});

describe("cycleBonus", () => {
  it("additionne bonus vidéo, paliers de cumul et défis, au centime", () => {
    expect(cycleBonus({ videoBonusTotal: 10.1, bonusTierCashTotal: 0.2, challengeTotal: 5 })).toBe(15.3);
  });
});

describe("closestNextTier", () => {
  const v = (id: string, next: { views: number; adds: number; progress: number } | null) => ({
    id,
    bonus: { next },
  });
  it("prend la vidéo la plus avancée en proportion", () => {
    const best = closestNextTier([
      v("a", { views: 50_000, adds: 25, progress: 18_400 }),
      v("b", { views: 10_000, adds: 10, progress: 8_900 }),
      v("c", null),
    ]);
    expect(best?.id).toBe("b");
  });
  it("à égalité, celle qui rapporte le plus", () => {
    const best = closestNextTier([
      v("a", { views: 10_000, adds: 10, progress: 5_000 }),
      v("b", { views: 50_000, adds: 25, progress: 25_000 }),
    ]);
    expect(best?.id).toBe("b");
  });
  it("rien quand aucun palier ne peut tomber", () => {
    expect(closestNextTier([v("a", null)])).toBeNull();
  });
});

describe("onlineVideos", () => {
  it("garde les vidéos en ligne, la plus récente d'abord", () => {
    const list = onlineVideos([
      { id: "a", status: "published", publishedAt: 1 },
      { id: "b", status: "video_submitted", publishedAt: null },
      { id: "c", status: "paid", publishedAt: 3 },
      { id: "d", status: "to_publish", publishedAt: null },
    ]);
    expect(list.map((x) => x.id)).toEqual(["c", "a"]);
  });
});

describe("videoEarned", () => {
  it("base + bonus", () => {
    expect(videoEarned({ gain: 5, bonus: { amount: 10 } })).toBe(15);
  });
  it("rien de mesuré : null", () => {
    expect(videoEarned({ gain: null, bonus: { amount: 0 } })).toBeNull();
  });
});

describe("cycleCounts", () => {
  it("cycle en cours : vidéos des groupes, un palier par bonus vidéo", () => {
    expect(
      cycleCounts({
        pricingBreakdown: { perPricing: [{ videoCount: 12 }, { videoCount: 2 }], videoBonuses: [1, 2] },
        lineItems: [],
      }),
    ).toEqual({ videos: 14, tiers: 2 });
  });
  it("cycle payé (gelé) : vidéos relues sur les lignes de fixe", () => {
    expect(
      cycleCounts({
        pricingBreakdown: { perPricing: [], videoBonuses: [1, 2, 3, 4] },
        lineItems: [
          { kind: "fixed", detail: { videoCount: 28 } },
          { kind: "video_bonus" },
        ],
      }),
    ).toEqual({ videos: 28, tiers: 4 });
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
