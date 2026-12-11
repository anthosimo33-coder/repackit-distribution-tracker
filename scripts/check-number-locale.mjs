#!/usr/bin/env node
/**
 * GARDE — un nombre affiché suit la langue de l'écran.
 *
 * POURQUOI. Les formateurs de `lib/` (`formatNumber`, `formatMoney`,
 * `formatPercent`…) prennent la langue en DERNIER paramètre, avec `fr-FR` par
 * défaut : un appelant qui l'oublie ne casse rien, ne déclenche aucune erreur,
 * et rend un nombre français. Relevé le 11/12/2026 sur l'admin passé en anglais :
 * « 1 165 » au lieu de « 1,165 », « 11,06 M », « 12 % ». 246 appels de
 * `formatNumber` sans langue dans 21 fichiers, une centaine de `formatMoney`, et
 * des `toLocaleString("fr-FR")` écrits en dur. Rien ne le voyait : en français,
 * tout est juste.
 *
 * CE QUE LA GARDE REFUSE, dans les écrans (clôtures d'imports des routes
 * d'équipe ET créateur, lues dans `scripts/i18n-*-scope.json`) :
 *
 *  1. un formateur de nombre appelé SANS sa langue — ou avec `"fr-FR"` /
 *     `FORMAT_LOCALE_DEFAULT` écrits à la place. Le formateur est reconnu par
 *     son IMPORT (module + nom exporté, alias compris), pas par son nom : un
 *     helper local qui s'appellerait aussi `formatNumber` n'est pas visé ;
 *  2. un formateur passé EN VALEUR (`tickFormatter={formatNumber}`) : l'appelant
 *     ne passe jamais la langue, et le second argument reçu (un index) prendrait
 *     sa place ;
 *  3. `toLocaleString(…)` et `Intl.NumberFormat(…)` sur un nombre, avec
 *     `"fr-FR"` en dur ou sans langue (celle du NAVIGATEUR, pas celle de
 *     l'écran). Les DATES ne sont pas visées : `toLocaleDateString`,
 *     `Intl.DateTimeFormat`, `new Date(…).toLocaleString(…)`, ou des options de
 *     date (`day`, `month`, `hour`…) ;
 *  4. la virgule décimale en dur : `x.toFixed(2).replace(".", ",")` ;
 *  5. le signe « % » collé derrière une interpolation avec une espace en dur
 *     (`${n} %`, `{n} %` en JSX, `n + " %"`) : le français l'espace, l'anglais
 *     non. `pct()` / `percentSuffix()` de `lib/` le font selon la langue.
 *
 * HORS PÉRIMÈTRE, volontairement : `convex/` (le serveur et le MCP répondent en
 * français), les exports (CSV), et les dates.
 *
 * DÉROGATION : `// nombres-locale-exempt: <raison>` exempte la ligne SUIVANTE.
 * La raison est obligatoire.
 *
 * Lancé par `pnpm lint`. Testé par scripts/check-number-locale.test.mjs.
 */
import ts from "typescript";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/**
 * Formateurs de NOMBRE : module (chemin depuis la racine, sans extension) →
 * nom exporté → index du paramètre de langue.
 */
export const FORMATTERS = {
  "lib/format": { formatNumber: 1, formatPercent: 2 },
  "lib/format-rate": {
    formatViews: 1,
    formatMoney: 2,
    formatMoneyWhole: 2,
    rateSummary: 2,
  },
  "convex/moneyFormat": { formatMoney: 2, formatMoneyWhole: 2 },
  "lib/percent": { pct: 1, pctFromFraction: 1 },
  "lib/currency": { currencySymbol: 1 },
  "lib/currency-display": { convertedValue: 1, conversionNote: 1, rateNote: 1 },
  "lib/outlier": { formatOutlierRatio: 1 },
  "lib/pricing-shape": { formatSeuil: 1 },
  "lib/snytch-drive": { formatBytes: 1 },
  "components/challenges/challenge-format": { formatViews: 1 },
  // `dash(valeur, langue | formateur)` : le second argument porte la langue.
  "components/analytics/hub/HubPrimitives": { dash: 1 },
};

/**
 * Les RÉEXPORTS comptent : `HubPrimitives` réexporte `pct`, `lib/verdict`
 * réexporte `formatNumber`. Un écran qui importe depuis eux appelle le même
 * formateur. Le registre est donc complété en suivant, dans les fichiers
 * donnés, `export { x } from "…"` et `import { x } from "…"; export { x }`,
 * jusqu'à ce qu'il ne bouge plus.
 */
export function withReexports(files, read, base = FORMATTERS) {
  const registry = Object.fromEntries(
    Object.entries(base).map(([k, v]) => [k, { ...v }]),
  );
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of files) {
      const key = f.replace(/\.(tsx?|mjs|js)$/, "").replace(/\/index$/, "");
      const sf = ts.createSourceFile(f, read(f), ts.ScriptTarget.Latest, true);
      const imported = new Map();
      for (const st of sf.statements) {
        if (ts.isImportDeclaration(st) && st.importClause?.namedBindings) {
          const table = registry[moduleKey(st.moduleSpecifier.text, f)];
          const b = st.importClause.namedBindings;
          if (table && ts.isNamedImports(b)) {
            for (const el of b.elements) {
              const name = (el.propertyName ?? el.name).text;
              if (Object.hasOwn(table, name)) imported.set(el.name.text, table[name]);
            }
          }
        }
      }
      for (const st of sf.statements) {
        if (!ts.isExportDeclaration(st) || !st.exportClause) continue;
        if (!ts.isNamedExports(st.exportClause)) continue;
        const from = st.moduleSpecifier && registry[moduleKey(st.moduleSpecifier.text, f)];
        for (const el of st.exportClause.elements) {
          const local = (el.propertyName ?? el.name).text;
          const idx = from
            ? (Object.hasOwn(from, local) ? from[local] : undefined)
            : imported.get(local);
          if (idx === undefined) continue;
          registry[key] ??= {};
          if (registry[key][el.name.text] !== idx) {
            registry[key][el.name.text] = idx;
            grew = true;
          }
        }
      }
    }
  }
  return registry;
}

/** Options d'Intl qui ne servent qu'aux dates : leur présence dit « date ». */
const DATE_OPTIONS = new Set([
  "day",
  "month",
  "year",
  "weekday",
  "era",
  "hour",
  "minute",
  "second",
  "hour12",
  "hourCycle",
  "timeZone",
  "timeZoneName",
  "dateStyle",
  "timeStyle",
  "dayPeriod",
  "fractionalSecondDigits",
]);

const EXEMPT_MARKER = /\/\/\s*nombres-locale-exempt:\s*\S+/;

/** `@/lib/format`, `./format`, `../convex/moneyFormat` → `lib/format`… */
function moduleKey(spec, fileName) {
  let rel;
  if (spec.startsWith("@/")) rel = spec.slice(2);
  else if (spec.startsWith(".")) {
    rel = path.posix.normalize(
      path.posix.join(path.posix.dirname(fileName.split(path.sep).join("/")), spec),
    );
  } else return null;
  return rel.replace(/\.(tsx?|mjs|js)$/, "").replace(/\/index$/, "");
}

/** Le texte d'une langue écrite en dur à la place de la langue active. */
function isHardcodedLocale(node) {
  if (!node) return false;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return /^fr(-FR)?$/.test(node.text);
  }
  return ts.isIdentifier(node) && node.text === "FORMAT_LOCALE_DEFAULT";
}

function isUndefinedOrMissing(node) {
  return !node || (ts.isIdentifier(node) && node.text === "undefined");
}

/** `{ day: …, month: … }` : des options de DATE. */
function hasDateOptions(node) {
  if (!node || !ts.isObjectLiteralExpression(node)) return false;
  return node.properties.some(
    (p) => p.name && DATE_OPTIONS.has(p.name.getText().replace(/["']/g, "")),
  );
}

/** Le receveur est-il manifestement une date (`new Date(…)`) ? */
function isDateReceiver(expr) {
  let e = expr;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  return ts.isNewExpression(e) && e.expression.getText() === "Date";
}

const PERCENT_AFTER_SPACE = /^[   ]%/;

/**
 * Les infractions d'UN fichier.
 * @returns {{file: string, line: number, rule: string, text: string}[]}
 */
export function findNumberLocaleIssues(fileName, source, registry = FORMATTERS) {
  const sf = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const lines = source.split("\n");
  const lineOf = (node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const exempt = (line) => line >= 2 && EXEMPT_MARKER.test(lines[line - 2]);
  const hits = [];
  const push = (node, rule) => {
    const line = lineOf(node);
    if (exempt(line)) return;
    hits.push({
      file: fileName,
      line,
      rule,
      text: node.getText(sf).replace(/\s+/g, " ").slice(0, 100),
    });
  };

  // Formateurs importés : nom local → index de la langue ; espaces de noms.
  const named = new Map();
  const namespaces = new Map();
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !st.importClause) continue;
    if (st.importClause.isTypeOnly) continue;
    const key = moduleKey(st.moduleSpecifier.text, fileName);
    const table = key && registry[key];
    if (!table) continue;
    const bindings = st.importClause.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) {
      namespaces.set(bindings.name.text, table);
    } else if (bindings && ts.isNamedImports(bindings)) {
      for (const el of bindings.elements) {
        if (el.isTypeOnly) continue;
        const exported = (el.propertyName ?? el.name).text;
        if (Object.hasOwn(table, exported)) named.set(el.name.text, table[exported]);
      }
    }
  }

  /** Index de la langue si `expr` désigne un formateur importé, sinon null. */
  const formatterIndex = (expr) => {
    if (ts.isIdentifier(expr) && named.has(expr.text)) return named.get(expr.text);
    if (
      ts.isPropertyAccessExpression(expr) &&
      ts.isIdentifier(expr.expression) &&
      namespaces.has(expr.expression.text)
    ) {
      const table = namespaces.get(expr.expression.text);
      const name = expr.name.text;
      return Object.hasOwn(table, name) ? table[name] : null;
    }
    return null;
  };

  const visit = (node) => {
    // 1. Formateur sans langue (ou avec la langue française en dur).
    if (ts.isCallExpression(node)) {
      const idx = formatterIndex(node.expression);
      if (idx !== null) {
        const arg = node.arguments[idx];
        if (isUndefinedOrMissing(arg)) push(node, "formateur sans langue");
        else if (isHardcodedLocale(arg)) push(node, "formateur en français écrit en dur");
      }
    }

    // 2. Formateur passé en valeur (callback) : la langue ne peut pas suivre.
    if (
      (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) &&
      formatterIndex(node) !== null &&
      !(ts.isCallExpression(node.parent) && node.parent.expression === node) &&
      !ts.isImportSpecifier(node.parent) &&
      !ts.isExportSpecifier(node.parent) &&
      !ts.isPropertyAccessExpression(node.parent)
    ) {
      push(node, "formateur passé en valeur (la langue ne lui parvient pas)");
    }

    // 3. toLocaleString / Intl.NumberFormat sur un nombre.
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const name = node.expression.name.text;
      const [locArg, opts] = node.arguments;
      if (
        name === "toLocaleString" &&
        !isDateReceiver(node.expression.expression) &&
        !hasDateOptions(opts) &&
        (isUndefinedOrMissing(locArg) || isHardcodedLocale(locArg))
      ) {
        push(node, "toLocaleString sans la langue de l'écran");
      }
    }
    if (
      (ts.isCallExpression(node) || ts.isNewExpression(node)) &&
      node.expression.getText(sf).replace(/\s/g, "") === "Intl.NumberFormat"
    ) {
      const locArg = node.arguments?.[0];
      if (isUndefinedOrMissing(locArg) || isHardcodedLocale(locArg)) {
        push(node, "Intl.NumberFormat sans la langue de l'écran");
      }
    }

    // 4. Virgule décimale en dur.
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "replace" &&
      ts.isCallExpression(node.expression.expression) &&
      ts.isPropertyAccessExpression(node.expression.expression.expression) &&
      node.expression.expression.expression.name.text === "toFixed" &&
      node.arguments.length === 2 &&
      ts.isStringLiteral(node.arguments[0]) &&
      node.arguments[0].text === "." &&
      ts.isStringLiteral(node.arguments[1]) &&
      node.arguments[1].text === ","
    ) {
      push(node, "virgule décimale écrite en dur");
    }

    // 5. « % » espacé en dur derrière une valeur interpolée.
    if (ts.isTemplateSpan(node) && PERCENT_AFTER_SPACE.test(node.literal.text)) {
      push(node, "« % » espacé en dur");
    }
    if (ts.isJsxExpression(node) && node.expression && node.parent) {
      const kids = ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent)
        ? node.parent.children
        : null;
      if (kids) {
        const next = kids[kids.indexOf(node) + 1];
        if (next && ts.isJsxText(next) && PERCENT_AFTER_SPACE.test(next.text)) {
          push(node, "« % » espacé en dur");
        }
      }
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.PlusToken &&
      (ts.isStringLiteral(node.right) || ts.isNoSubstitutionTemplateLiteral(node.right)) &&
      PERCENT_AFTER_SPACE.test(node.right.text)
    ) {
      push(node, "« % » espacé en dur");
    }

    ts.forEachChild(node, visit);
  };

  visit(sf);
  return hits;
}

/**
 * Les fichiers d'ÉCRAN : clôtures d'imports des routes créateur et d'équipe,
 * telles que `i18n-scope-gen.mjs` les tient à jour (vérifiées juste avant dans
 * `pnpm lint`). `convex/` en est retiré : c'est le serveur.
 */
export function screenFiles(root = ROOT) {
  const files = new Set();
  for (const name of ["i18n-creator-scope.json", "i18n-manager-scope.json"]) {
    const p = path.join(root, "scripts", name);
    if (!existsSync(p)) continue;
    for (const f of JSON.parse(readFileSync(p, "utf8")).files) {
      if (/\.tsx?$/.test(f) && !f.startsWith("convex/")) files.add(f);
    }
  }
  return [...files].sort();
}

function main() {
  const files = screenFiles();
  const read = (f) => readFileSync(path.join(ROOT, f), "utf8");
  const registry = withReexports(files, read);
  const hits = files.flatMap((f) => findNumberLocaleIssues(f, read(f), registry));

  if (hits.length === 0) {
    console.log(
      `✓ nombres : ${files.length} fichier(s) d'écran, chaque nombre suit la langue.`,
    );
    return;
  }

  console.error(`\n✗ ${hits.length} nombre(s) qui ne suivent pas la langue de l'écran :\n`);
  for (const h of hits) console.error(`  ${h.file}:${h.line}  [${h.rule}]  ${h.text}`);
  console.error(
    "\n  En anglais, ces nombres sortent au format français (« 1 165 », « 12 % »).",
    "\n  Passe la langue active : `const loc = useIntlLocale()` dans le composant,",
    "\n  puis `formatNumber(n, loc)`, `formatMoney(n, devise, loc)`, `pct(n, loc)`…",
    "\n  Les dates ne sont pas visées. Dérogation justifiée :",
    "\n  `// nombres-locale-exempt: <raison>` sur la ligne d'avant.",
  );
  process.exit(1);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
