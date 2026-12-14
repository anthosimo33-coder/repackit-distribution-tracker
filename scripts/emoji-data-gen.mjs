#!/usr/bin/env node
/**
 * Génère `lib/emoji/emojis.json` : la palette d'emojis de la messagerie de
 * l'admin (réagir à un message, écrire une réponse).
 *
 * Source : `emojibase-data` (devDependency, données Unicode CLDR). On garde :
 *  - les emojis jusqu'à Emoji 15.0 : au-delà, un téléphone de deux ans affiche
 *    un carré vide chez le créateur ;
 *  - la couleur de peau par défaut (pas de variantes) ;
 *  - ni composants (couleurs de peau, cheveux seuls) ni lettres régionales.
 *
 * Chaque emoji : [caractère, groupe, libellé FR, libellé EN, mots cherchés].
 * Les mots cherchés mêlent français et anglais, sans accents ni majuscules :
 * « coeur », « cœur » et « heart » trouvent ❤️.
 *
 *   node scripts/emoji-data-gen.mjs
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const racine = join(dirname(fileURLToPath(import.meta.url)), "..");
const lire = (p) => JSON.parse(readFileSync(require.resolve(`emojibase-data/${p}`), "utf8"));

const VERSION_MAX = 15.0;
/** Groupes emojibase gardés (2 = composants). */
const GROUPES = new Set([0, 1, 3, 4, 5, 6, 7, 8, 9]);

const fr = lire("fr/compact.json");
const en = new Map(lire("en/compact.json").map((e) => [e.hexcode, e]));
const versions = lire("versions/emoji.json");
const versionDe = new Map();
for (const [v, codes] of Object.entries(versions)) for (const c of codes) versionDe.set(c, Number(v));

export const sansAccents = (s) =>
  s
    .toLowerCase()
    .replace(/œ/g, "oe")
    .replace(/æ/g, "ae")
    .normalize("NFD")
    .replace(/\p{M}/gu, "");

const e = [];
for (const x of fr) {
  if (!GROUPES.has(x.group)) continue;
  const v = versionDe.get(x.hexcode);
  if (v === undefined || v > VERSION_MAX) continue;
  const anglais = en.get(x.hexcode);
  if (!anglais) continue;
  const mots = new Set(
    [x.label, ...(x.tags ?? []), anglais.label, ...(anglais.tags ?? [])]
      .map(sansAccents)
      .flatMap((m) => m.split(/[\s:,]+/))
      .filter((m) => m.length > 1),
  );
  e.push({ ordre: x.order, ligne: [x.unicode, x.group, x.label, anglais.label, [...mots].join(" ")] });
}
e.sort((a, b) => a.ordre - b.ordre);

const sortie = join(racine, "lib/emoji/emojis.json");
mkdirSync(dirname(sortie), { recursive: true });
writeFileSync(
  sortie,
  `${JSON.stringify({
    source: `emojibase-data ${lire("package.json").version}, Emoji <= ${VERSION_MAX.toFixed(1)}`,
    e: e.map((x) => x.ligne),
  })}\n`,
);
console.log(`${e.length} emojis -> lib/emoji/emojis.json`);
