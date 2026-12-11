import { describe, expect, it } from "vitest";
import fr from "../messages/fr.json";
import en from "../messages/en.json";
import es from "../messages/es.json";
import pt from "../messages/pt.json";
import { PAID_VIDEO_CUES, PAID_VIDEO_IDS, cueIndexAt, cueTexts } from "./paid-videos";

const CATALOGS = { fr, en, es, pt };

describe("cueIndexAt", () => {
  const cues = PAID_VIDEO_CUES.kelly;

  it("donne la phrase en cours, bornes comprises au début", () => {
    expect(cueIndexAt(cues, 0)).toBe(0);
    expect(cueIndexAt(cues, 2.29)).toBe(0);
    expect(cueIndexAt(cues, 2.3)).toBe(1);
    expect(cueIndexAt(cues, 11.6)).toBe(6);
  });

  it("ne donne rien après la dernière phrase", () => {
    expect(cueIndexAt(cues, 15.2)).toBe(-1);
    expect(cueIndexAt(cues, 42)).toBe(-1);
  });

  it("les repères se suivent sans trou ni chevauchement", () => {
    for (const id of PAID_VIDEO_IDS) {
      const list = PAID_VIDEO_CUES[id];
      expect(list[0][0]).toBe(0);
      for (let i = 1; i < list.length; i++) expect(list[i][0]).toBe(list[i - 1][1]);
    }
  });
});

describe("sous-titres : un texte par repère, dans chaque langue", () => {
  for (const [lang, catalog] of Object.entries(CATALOGS)) {
    for (const id of PAID_VIDEO_IDS) {
      it(`${lang} · ${id}`, () => {
        const texts = cueTexts(catalog.home.paid.videos[id].cues as Record<string, string>);
        expect(texts).toHaveLength(PAID_VIDEO_CUES[id].length);
        for (const text of texts) expect(text.trim().length).toBeGreaterThan(0);
        // Une langue qui recopierait le français ne sous-titrerait rien.
        if (lang !== "fr") {
          const source = cueTexts(fr.home.paid.videos[id].cues as Record<string, string>);
          expect(texts.filter((text, i) => text === source[i])).toEqual([]);
        }
      });
    }
  }
});

describe("cueTexts", () => {
  it("range les clés dans l'ordre numérique, 10 après 9", () => {
    expect(cueTexts({ "10": "j", "2": "b", "1": "a", "9": "i" })).toEqual(["a", "b", "i", "j"]);
  });
});
