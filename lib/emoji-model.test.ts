/**
 * LES EMOJIS DU FIL D'UNE MISSION — règles pures (`convex/emojiModel.ts`).
 *
 * Maquette du 14/12/2026 : l'équipe réagit au message d'un créateur (une
 * réaction par personne), et un message fait seulement d'emojis s'affiche en
 * grand. Le serveur n'accepte qu'UN emoji par réaction : jamais un texte.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import {
  avecReaction,
  cleanReaction,
  emojiSeul,
  grouperReactions,
  REACTIONS_RAPIDES,
  RECENTS_PAR_DEFAUT,
} from "../convex/emojiModel";

describe("cleanReaction — une réaction est UN emoji", () => {
  it.each(["👍", "❤️", "👍🏽", "☝🏽", "👨‍👩‍👧", "❤️‍🔥", "🏳️‍🌈", "🇫🇷", "1️⃣", "🏴󠁧󠁢󠁳󠁣󠁴󠁿", "🫱🏼‍🫲🏿"])("accepte %s", (e) => {
    expect(cleanReaction(e)).toBe(e);
  });

  it("nettoie les bords", () => {
    expect(cleanReaction(" 🙏 ")).toBe("🙏");
  });

  it.each(["", "ok", "a", "1", "©", "❤", "👍👍", "👍 ok", "<b>👍</b>"])("refuse %j", (e) => {
    expect(cleanReaction(e)).toBeNull();
  });

  it("chaque emoji de la palette et de la barre passe", () => {
    const palette = JSON.parse(readFileSync(join(__dirname, "emoji/emojis.json"), "utf8")) as {
      e: [string, number, string, string, string][];
    };
    expect(palette.e.length).toBeGreaterThan(1500);
    const refuses = [...palette.e.map((x) => x[0]), ...REACTIONS_RAPIDES, ...RECENTS_PAR_DEFAUT].filter(
      (e) => cleanReaction(e) === null,
    );
    expect(refuses).toEqual([]);
  });
});

describe("emojiSeul — un message fait d'emojis s'affiche en grand", () => {
  it.each(["🙏", "🙏🙏🙏", "🔥 🔥", " ❤️‍🔥 "])("en grand : %j", (m) => {
    expect(emojiSeul(m)).toBe(true);
  });

  it.each(["🙏🙏🙏🙏", "ok 🙏", "Thanks!! 🙌", "123", "©", ""])("en bulle : %j", (m) => {
    expect(emojiSeul(m)).toBe(false);
  });
});

describe("avecReaction — une réaction par personne et par message", () => {
  const leo = "leo";
  const ines = "ines";

  it("pose une réaction", () => {
    expect(avecReaction([], leo, "👍", 10)).toEqual([{ userId: leo, emoji: "👍", at: 10 }]);
  });

  it("en choisir une autre la remplace, sans toucher celle des autres", () => {
    const avant = [
      { userId: ines, emoji: "🔥", at: 5 },
      { userId: leo, emoji: "👍", at: 10 },
    ];
    expect(avecReaction(avant, leo, "🙏", 20)).toEqual([
      { userId: ines, emoji: "🔥", at: 5 },
      { userId: leo, emoji: "🙏", at: 20 },
    ]);
  });

  it("`null` retire la sienne seulement", () => {
    const avant = [
      { userId: ines, emoji: "🔥", at: 5 },
      { userId: leo, emoji: "👍", at: 10 },
    ];
    expect(avecReaction(avant, leo, null, 20)).toEqual([{ userId: ines, emoji: "🔥", at: 5 }]);
  });
});

describe("grouperReactions — une pastille par emoji", () => {
  it("compte par emoji, dans l'ordre d'arrivée", () => {
    expect(
      grouperReactions([
        { userId: "a", emoji: "🔥", at: 30 },
        { userId: "b", emoji: "👍", at: 10 },
        { userId: "c", emoji: "🔥", at: 5 },
      ]),
    ).toEqual([
      { emoji: "🔥", n: 2, userIds: ["a", "c"] },
      { emoji: "👍", n: 1, userIds: ["b"] },
    ]);
  });
});
