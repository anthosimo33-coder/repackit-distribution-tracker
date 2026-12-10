import { describe, it, expect } from "vitest";
import { teinteDePost } from "./calendrier-teinte";
import { calendarStatus } from "./calendar-status";

/**
 * Heure murale PARIS en décembre (UTC+1, pas de changement d'heure dans le
 * mois) : les fixtures ne dépendent donc pas du fuseau du runner.
 */
const paris = (jour: number, h = 12, min = 0) => Date.UTC(2026, 11, jour, h - 1, min);
/** Jour prévu : l'étiquette est posée à minuit Paris. */
const prevu = (jour: number) => paris(jour, 0);
/** « Maintenant » du banc : jeudi 10 décembre 2026, 14 h 49 à Paris. */
const NOW = paris(10, 14, 49);

function teinte(p: {
  postDate: number;
  postedAt: number | null;
  now?: number;
  timeZone?: string | null;
}) {
  const now = p.now ?? NOW;
  const status = calendarStatus({ ...p, now });
  if (status === "none") throw new Error("fixture hors calendrier");
  return teinteDePost({ status, postDate: p.postDate, postedAt: p.postedAt, now, timeZone: p.timeZone });
}

describe("teinteDePost — la couleur d'une case du calendrier", () => {
  it("publié le jour prévu : vert, sans étiquette", () => {
    expect(teinte({ postDate: prevu(8), postedAt: paris(8, 18) })).toEqual({ teinte: "ok", decalage: null });
  });

  it("publié en RETARD : vert aussi, avec l'écart positif en jours", () => {
    expect(teinte({ postDate: prevu(2), postedAt: paris(3, 9) })).toEqual({ teinte: "ok", decalage: 1 });
    expect(teinte({ postDate: prevu(2), postedAt: paris(5, 23) })).toEqual({ teinte: "ok", decalage: 3 });
  });

  it("publié en AVANCE : vert aussi, avec l'écart négatif en jours", () => {
    expect(teinte({ postDate: prevu(8), postedAt: paris(7, 20) })).toEqual({ teinte: "ok", decalage: -1 });
    // Publié AVANT un jour prévu encore à venir : c'est fait, donc vert.
    expect(teinte({ postDate: prevu(14), postedAt: paris(9, 10) })).toEqual({ teinte: "ok", decalage: -5 });
  });

  it("manqué : rouge", () => {
    expect(teinte({ postDate: prevu(9), postedAt: null })).toEqual({ teinte: "ko", decalage: null });
  });

  it("prévu aujourd'hui, pas encore publié : ambre (« à publier aujourd'hui »)", () => {
    expect(teinte({ postDate: prevu(10), postedAt: null })).toEqual({ teinte: "due", decalage: null });
    // Jusqu'à la dernière minute de la journée.
    expect(teinte({ postDate: prevu(10), postedAt: null, now: paris(10, 23, 59) })).toEqual({ teinte: "due", decalage: null });
  });

  it("prévu un jour à venir : neutre", () => {
    expect(teinte({ postDate: prevu(11), postedAt: null })).toEqual({ teinte: "plan", decalage: null });
  });

  it("la journée se lit chez le créateur : à New York, le 10 est encore « aujourd'hui » à 3 h du matin à Paris le 11", () => {
    const now = paris(11, 3);
    expect(teinte({ postDate: prevu(10), postedAt: null, now, timeZone: "America/New_York" })).toEqual({ teinte: "due", decalage: null });
    // …et le 11 n'y est pas encore « aujourd'hui ».
    expect(teinte({ postDate: prevu(11), postedAt: null, now, timeZone: "America/New_York" })).toEqual({ teinte: "plan", decalage: null });
    // À Paris, le 10 est alors manqué.
    expect(teinte({ postDate: prevu(10), postedAt: null, now })).toEqual({ teinte: "ko", decalage: null });
  });
});
