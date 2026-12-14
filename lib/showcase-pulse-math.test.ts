import { describe, expect, it } from "vitest";
import {
  PULSE_CHANGE_DAYS,
  PULSE_VIEW_DAYS,
  dayWindow,
  mergePulse,
  parseShowcasePulse,
  pulseChangesOf,
  pulseViewsOf,
} from "../convex/showcasePulseMath";

/**
 * Le pouls du studio (page carrières) : deux séries par jour de Paris, chacune
 * gardée telle quelle tant que la passe du jour ne sait pas la refaire.
 */

const LAST = "2026-12-13";

describe("dayWindow", () => {
  it("les N jours qui finissent au jour donné, du plus ancien au plus récent", () => {
    expect(dayWindow("2026-12-02", 3)).toEqual(["2026-11-30", "2026-12-01", "2026-12-02"]);
  });
});

describe("pulseViewsOf", () => {
  const complet = dayWindow(LAST, PULSE_VIEW_DAYS).map((jour, i) => ({
    jour,
    vues: 1000 * (i + 1),
    vuesEstimees: i === 3 ? 250 : 0,
  }));

  it("deux semaines jour par jour, part estimée comprise", () => {
    const v = pulseViewsOf(complet, LAST);
    expect(v).toHaveLength(PULSE_VIEW_DAYS);
    expect(v?.[0]).toEqual({ date: "2026-11-30", views: 1000, estimated: 0 });
    expect(v?.[3]).toEqual({ date: "2026-12-03", views: 4000, estimated: 250 });
    expect(v?.at(-1)?.date).toBe(LAST);
  });

  it("un jour manquant → rien : une carte à trous dirait quelque chose de faux", () => {
    expect(pulseViewsOf(complet.slice(1), LAST)).toBeNull();
  });

  it("deux semaines à zéro → rien", () => {
    expect(pulseViewsOf(complet.map((j) => ({ ...j, vues: 0, vuesEstimees: 0 })), LAST)).toBeNull();
  });

  it("la part estimée ne dépasse jamais les vues du jour", () => {
    const trop = complet.map((j) => ({ ...j, vuesEstimees: j.vues + 10 }));
    expect(pulseViewsOf(trop, LAST)?.every((d) => d.estimated === d.views)).toBe(true);
  });
});

describe("pulseChangesOf", () => {
  it("compte par jour de PARIS : 23 h 30 UTC le 1er décembre, c'est le 2 à Paris", () => {
    const c = pulseChangesOf(
      [Date.parse("2026-12-01T23:30:00Z"), Date.parse("2026-12-01T10:00:00Z"), Date.parse("2026-12-02T08:00:00Z")],
      LAST,
    );
    expect(c).toHaveLength(PULSE_CHANGE_DAYS);
    expect(c?.find((d) => d.date === "2026-12-01")?.count).toBe(1);
    expect(c?.find((d) => d.date === "2026-12-02")?.count).toBe(2);
  });

  it("hors fenêtre (avant, ou aujourd'hui) : ignoré", () => {
    const c = pulseChangesOf(
      [Date.parse("2026-10-01T10:00:00Z"), Date.parse("2026-12-14T10:00:00Z"), Date.parse("2026-12-13T10:00:00Z")],
      LAST,
    );
    expect(c?.reduce((s, d) => s + d.count, 0)).toBe(1);
  });

  it("aucun commit en trente jours → rien (la lecture a échoué, le studio n'a pas dormi)", () => {
    expect(pulseChangesOf([], LAST)).toBeNull();
  });
});

describe("mergePulse", () => {
  const ancien = { views: [{ date: "2026-12-01", views: 1, estimated: 0 }], changes: [{ date: "2026-12-01", count: 2 }] };

  it("une série absente aujourd'hui garde sa dernière valeur juste", () => {
    expect(mergePulse(ancien, { views: null, changes: [{ date: "2026-12-02", count: 5 }] })).toEqual({
      views: ancien.views,
      changes: [{ date: "2026-12-02", count: 5 }],
    });
  });

  it("sans ancienne ligne, une série absente reste absente", () => {
    expect(mergePulse(null, { views: null, changes: null })).toEqual({ views: null, changes: null });
  });
});

describe("parseShowcasePulse", () => {
  const views = dayWindow(LAST, PULSE_VIEW_DAYS).map((date) => ({ date, views: 10, estimated: 1 }));
  const changes = dayWindow(LAST, PULSE_CHANGE_DAYS).map((date) => ({ date, count: 1 }));

  it("relit ce que le cron range", () => {
    expect(parseShowcasePulse(JSON.stringify({ views, changes }))).toEqual({ views, changes });
  });

  it("une série illisible devient null, l'autre reste", () => {
    expect(parseShowcasePulse(JSON.stringify({ views: views.slice(1), changes }))).toEqual({ views: null, changes });
    expect(
      parseShowcasePulse(JSON.stringify({ views: views.map((d) => ({ ...d, estimated: 99 })), changes })),
    ).toEqual({ views: null, changes });
  });

  it("rien de lisible → null", () => {
    expect(parseShowcasePulse("{")).toBeNull();
    expect(parseShowcasePulse(JSON.stringify({ views: null, changes: null }))).toBeNull();
  });
});
