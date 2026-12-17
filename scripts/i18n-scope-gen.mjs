#!/usr/bin/env node
/**
 * GÉNÉRATEUR DU PÉRIMÈTRE CRÉATEUR — `scripts/i18n-creator-scope.json`.
 *
 * POURQUOI UN GÉNÉRATEUR. Le périmètre a d'abord été une liste tenue à la main.
 * Elle a dérivé : 38 fichiers réellement atteignables par un créateur en étaient
 * absents (`components/ui/*`, les modules purs de `lib/` et `convex/`,
 * `BrandMark`), et leurs chaînes échappaient donc à la garde. Une liste écrite à
 * la main ne peut pas suivre un graphe d'imports qui bouge à chaque PR.
 *
 * CE QUI EST CALCULÉ. La CLÔTURE D'IMPORTS des routes qu'une session
 * authentifiée en rôle créateur peut atteindre — les trois portails (partenaire
 * `/app`, talent `/talent`, clippeur `/clip`) plus les écrans PRÉ-SESSION, qu'un
 * créateur voit avant même d'avoir un compte.
 *
 * ⚠️ JAMAIS DE RÈGLE PAR PRÉFIXE DE CHEMIN. `components/admin/leaderboard/
 * CreatorLeaderboard.tsx` vit sous `components/admin/` et il est rendu dans le
 * portail créateur. Une règle « components/admin/** est hors périmètre »
 * l'exclurait à tort, et personne ne le verrait — c'est exactement le genre de
 * trou qui fait qu'un écran reste en français. Le périmètre est une LISTE DE
 * FICHIERS issue du graphe, pas un motif.
 *
 * LES COMPOSANTS PARTAGÉS ADMIN ↔ CRÉATEUR SONT DEDANS, et c'est voulu : les
 * extraire est neutre pour l'admin, qui continue de lire `fr.json`.
 *
 * Ce que le graphe NE voit pas, et qui est donc traité à part :
 *   - les fonctions Convex, atteintes par l'objet `api` généré et non par un
 *     import (leurs `ConvexError` sont le lot A2) ;
 *   - les e-mails, qui partent du runtime Convex (lot A4).
 *
 * Usage :  node scripts/i18n-scope-gen.mjs [--check]
 *   sans argument : réécrit scripts/i18n-creator-scope.json
 *   --check       : échoue si le fichier est périmé (utilisé en CI)
 */

import { readFileSync, writeFileSync, existsSync, statSync, readdirSync } from "node:fs";
import { join, dirname, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/**
 * Points d'entrée : toute route qu'un non-admin peut atteindre.
 * Pré-session incluse — le créateur US voit ces écrans AVANT d'avoir un compte,
 * et c'est là que le parcours se gagne ou se perd.
 */
const ENTRIES = [
  // Racine et providers globaux
  // ⚠️ Deux layouts racines depuis le 21/09/2026 : `app/` n'a plus de
  // `layout.tsx`, l'application vit sous `app/(app)/` et l'accueil public
  // sous `app/(public)/` (cf. app/(app)/layout.tsx). Les chemins ci-dessous
  // portent donc le groupe de routes.
  "app/(app)/layout.tsx",
  "app/(app)/page.tsx",
  "app/(app)/not-found.tsx",
  "app/ConvexClientProvider.tsx",
  // Accueil public — lu par un visiteur AVANT tout compte, dans les quatre
  // langues : son texte est du périmètre créateur au même titre que /login.
  "app/(public)/accueil/[locale]/layout.tsx",
  "app/(public)/accueil/[locale]/page.tsx",
  // Pré-session
  "app/(app)/login/page.tsx",
  "app/(app)/[projectSlug]/login/page.tsx",
  "app/(app)/join/[token]/page.tsx",
  "app/(app)/reset-password/[token]/page.tsx",
  "app/(app)/compte-supprime/page.tsx",
  // Portail partenaire
  "app/(app)/app/layout.tsx",
  "app/(app)/app/error.tsx",
  "app/(app)/app/page.tsx",
  "app/(app)/app/gains/page.tsx",
  "app/(app)/app/moi/page.tsx",
  "app/(app)/app/missions/page.tsx",
  "app/(app)/app/comptes/page.tsx",
  "app/(app)/app/paiements/page.tsx",
  "app/(app)/app/profil/page.tsx",
  "app/(app)/app/guide/page.tsx",
  "app/(app)/app/progression/page.tsx",
  "app/(app)/app/assignments/[id]/page.tsx",
  "app/(app)/app/assignments/[id]/fil/page.tsx",
  "app/(app)/app/videos/page.tsx",
  "app/(app)/app/fichiers/page.tsx",
  "app/(app)/app/outils/page.tsx",
  // Portail clippeur
  "app/(app)/clip/layout.tsx",
  "app/(app)/clip/page.tsx",
  "app/(app)/clip/clips/[id]/page.tsx",
  // Portail talent
  "app/(app)/talent/layout.tsx",
  "app/(app)/talent/page.tsx",
];

/** `@/x` → racine ; `./x` et `../x` → relatif. Le reste est un package npm. */
function resolveSpec(spec, fromFile) {
  let base;
  if (spec.startsWith("@/")) base = join(ROOT, spec.slice(2));
  else if (spec.startsWith(".")) base = resolve(dirname(join(ROOT, fromFile)), spec);
  else return null;
  for (const c of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
    if (existsSync(c) && statSync(c).isFile()) return relative(ROOT, c);
  }
  return null;
}

// `import … from "x"`, `export … from "x"`, et l'import dynamique `import("x")`.
const IMPORT_RE =
  /(?:^|\n)\s*(?:import|export)\s[^;]*?from\s*["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']\s*\)/g;

export function computeScope(entries = ENTRIES) {
  const seen = new Set();
  const queue = [...entries];
  while (queue.length > 0) {
    const f = queue.shift();
    if (seen.has(f) || !existsSync(join(ROOT, f))) continue;
    seen.add(f);
    const src = readFileSync(join(ROOT, f), "utf8");
    IMPORT_RE.lastIndex = 0;
    let m;
    while ((m = IMPORT_RE.exec(src)) !== null) {
      const spec = m[1] || m[2];
      if (!spec) continue;
      const r = resolveSpec(spec, f);
      // `_generated` est produit par Convex : aucun texte d'interface dedans.
      if (r && !r.includes("_generated")) queue.push(r);
    }
  }
  return [...seen].sort();
}

/**
 * ESPACE D'ÉQUIPE — traduit depuis septembre 2026 : une créatrice peut être
 * manager, et son espace de manager doit parler sa langue.
 *
 * Points d'entrée : TOUT fichier de route sous `app/(app)/admin/` (pages, layouts,
 * écran d'erreur, observation), et sous `app/(app)/oauth/` — le consentement du
 * connecteur Claude, écran d'équipe qui vit hors de `/admin`. Un fichier atteint
 * par les deux graphes reste dans le périmètre CRÉATEUR : chaque fichier
 * n'appartient qu'à un périmètre.
 */
function walkRoutes(dir) {
  const out = [];
  for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    const rel = join(dir, e.name);
    if (e.isDirectory()) out.push(...walkRoutes(rel));
    else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(rel);
  }
  return out;
}

const files = computeScope();
const creatorSet = new Set(files);
const managerFiles = computeScope(
  [...walkRoutes("app/(app)/admin"), ...walkRoutes("app/(app)/oauth")].sort(),
).filter(
  (f) => !creatorSet.has(f),
);

const targets = [
  {
    path: join(ROOT, "scripts/i18n-creator-scope.json"),
    label: "périmètre créateur",
    body: {
      // Le commentaire vit DANS le fichier : quelqu'un l'ouvrira sans lire ce script.
      _: "GÉNÉRÉ par scripts/i18n-scope-gen.mjs — ne pas éditer à la main. Clôture d'imports des routes créateur (portails partenaire/talent/clippeur + pré-session).",
      files,
    },
  },
  {
    path: join(ROOT, "scripts/i18n-manager-scope.json"),
    label: "espace d'équipe",
    body: {
      _: "GÉNÉRÉ par scripts/i18n-scope-gen.mjs — ne pas éditer à la main. Clôture d'imports des routes app/admin/**, moins les fichiers déjà dans le périmètre créateur.",
      files: managerFiles,
    },
  },
];

if (process.argv.includes("--check")) {
  let stale = false;
  for (const t of targets) {
    const current = existsSync(t.path) ? readFileSync(t.path, "utf8") : "";
    if (current !== `${JSON.stringify(t.body, null, 2)}\n`) {
      stale = true;
      console.error(
        `\n✖ ${relative(ROOT, t.path)} est périmé.\n` +
          "  Le graphe d'imports a changé — régénère-le :  node scripts/i18n-scope-gen.mjs\n",
      );
    }
  }
  if (stale) process.exit(1);
  for (const t of targets) console.log(`✓ ${t.label} à jour — ${t.body.files.length} fichiers.`);
} else {
  for (const t of targets) {
    writeFileSync(t.path, `${JSON.stringify(t.body, null, 2)}\n`);
    console.log(`✓ ${relative(ROOT, t.path)} — ${t.body.files.length} fichiers.`);
  }
}
