/**
 * LA PALETTE D'EMOJIS — la recherche (`lib/emoji/palette.ts`). On cherche en
 * français ou en anglais, sans accents, et l'emoji attendu vient en premier.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { chercher, type EmojiLigne } from "./emoji/palette";

const emojis = (JSON.parse(readFileSync(join(__dirname, "emoji/emojis.json"), "utf8")) as { e: EmojiLigne[] }).e;
const premier = (q: string) => chercher(emojis, q)[0]?.[0];

describe("chercher — l'emoji attendu en premier", () => {
  it.each([
    ["feu", "🔥"],
    ["fire", "🔥"],
    ["pouce", "👍"],
    ["thumbs", "👍"],
    ["coeur", "❤️"],
    ["cœur rouge", "❤️"],
    ["merci", "🙏"],
    ["yeux", "👀"],
    ["france", "🇫🇷"],
  ])("« %s » → %s", (q, e) => {
    expect(premier(q)).toBe(e);
  });

  it("une recherche vide ne donne rien", () => {
    expect(chercher(emojis, "  ")).toEqual([]);
  });

  it("rien de trouvé : une liste vide", () => {
    expect(chercher(emojis, "zzzqqq")).toEqual([]);
  });
});
