import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  findNumberLocaleIssues,
  screenFiles,
  withReexports,
} from "./check-number-locale.mjs";

/**
 * Une garde qui ne sait pas dire NON ne garde rien : chaque cas décrit d'abord
 * ce qui doit ÊTRE SIGNALÉ, puis ce qui doit passer. Les sources d'exemple ont
 * la forme du dépôt (imports `@/lib/…`, alias, réexport de `HubPrimitives`).
 */
const rules = (file, src, registry) =>
  findNumberLocaleIssues(file, src, registry).map((h) => h.rule);

describe("check-number-locale — ce qui doit être signalé", () => {
  it("un formatNumber importé, appelé sans langue", () => {
    const src = `
      import { formatNumber } from "@/lib/format";
      export function Kpi({ n }) {
        return <b>{formatNumber(n)}</b>;
      }
    `;
    const hits = findNumberLocaleIssues("components/a/Kpi.tsx", src);
    expect(hits).toHaveLength(1);
    expect(hits[0].rule).toBe("formateur sans langue");
    expect(hits[0].line).toBe(4);
  });

  it("suit l'alias et le chemin relatif de l'import", () => {
    const src = `
      import { formatNumber as nombre } from "../../lib/format";
      const s = nombre(1165);
    `;
    expect(rules("components/a/B.tsx", src)).toEqual(["formateur sans langue"]);
  });

  it("compte la langue à SA place : formatMoney(n, devise) n'en a pas", () => {
    const src = `
      import { formatMoney } from "@/lib/format-rate";
      import { formatPercent } from "@/lib/format";
      const a = formatMoney(12, currency);
      const b = formatPercent(0.12, 2);
      const c = formatMoney(12, currency, undefined);
    `;
    expect(rules("a.tsx", src)).toEqual([
      "formateur sans langue",
      "formateur sans langue",
      "formateur sans langue",
    ]);
  });

  it("refuse le français écrit à la place de la langue de l'écran", () => {
    const src = `
      import { formatNumber, formatPercent } from "@/lib/format";
      const a = formatNumber(n, "fr-FR");
      const b = formatPercent(n, 1, FORMAT_LOCALE_DEFAULT);
    `;
    expect(rules("a.tsx", src)).toEqual([
      "formateur en français écrit en dur",
      "formateur en français écrit en dur",
    ]);
  });

  it("refuse un formateur passé en valeur (l'index du callback prendrait la place de la langue)", () => {
    const src = `
      import { formatNumber } from "@/lib/format";
      export const C = () => <Axis tickFormatter={formatNumber} />;
      const n = formatNumber;
    `;
    expect(rules("a.tsx", src)).toEqual([
      "formateur passé en valeur (la langue ne lui parvient pas)",
      "formateur passé en valeur (la langue ne lui parvient pas)",
    ]);
  });

  it("refuse toLocaleString et Intl.NumberFormat sans la langue de l'écran", () => {
    const src = `
      const a = m.clients.toLocaleString("fr-FR");
      const b = total.toLocaleString();
      const c = new Intl.NumberFormat("fr-FR").format(n);
      const d = Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(n);
    `;
    expect(rules("a.ts", src)).toEqual([
      "toLocaleString sans la langue de l'écran",
      "toLocaleString sans la langue de l'écran",
      "Intl.NumberFormat sans la langue de l'écran",
      "Intl.NumberFormat sans la langue de l'écran",
    ]);
  });

  it("refuse la virgule décimale en dur", () => {
    const src = `const v = p.amount.toFixed(2).replace(".", ",");`;
    expect(rules("a.ts", src)).toEqual(["virgule décimale écrite en dur"]);
  });

  it("refuse « % » espacé en dur derrière une interpolation (template, JSX, concaténation)", () => {
    const src = `
      const a = \`\${Math.round(r * 100)} %\`;
      const b = <span>{pct} %</span>;
      const c = n + " %";
    `;
    expect(rules("a.tsx", src)).toEqual([
      "« % » espacé en dur",
      "« % » espacé en dur",
      "« % » espacé en dur",
    ]);
  });

  it("suit un RÉEXPORT : pct importé depuis HubPrimitives reste pct", () => {
    const files = {
      "components/analytics/hub/HubPrimitives.tsx": `export { pct, pctFromFraction } from "@/lib/percent";`,
      "components/analytics/hub/Tab.tsx": `
        import { pct } from "./HubPrimitives";
        const a = pct(54.2);
      `,
    };
    const registry = withReexports(Object.keys(files), (f) => files[f]);
    expect(
      rules("components/analytics/hub/Tab.tsx", files["components/analytics/hub/Tab.tsx"], registry),
    ).toEqual(["formateur sans langue"]);
  });

  it("suit aussi le réexport d'un nom importé (`import { x } …; export { x }`)", () => {
    const files = {
      "lib/verdict.ts": `import { formatNumber } from "./format";\nexport { formatNumber };`,
      "components/V.tsx": `import { formatNumber } from "@/lib/verdict";\nconst a = formatNumber(3);`,
    };
    const registry = withReexports(Object.keys(files), (f) => files[f]);
    expect(rules("components/V.tsx", files["components/V.tsx"], registry)).toEqual([
      "formateur sans langue",
    ]);
  });

  it("une dérogation SANS raison n'exempte rien", () => {
    const src = `// nombres-locale-exempt:\nconst v = n.toLocaleString("fr-FR");`;
    expect(rules("a.ts", src)).toHaveLength(1);
  });
});

describe("check-number-locale — ce qui doit passer", () => {
  it("un formateur qui reçoit la langue active", () => {
    const src = `
      import { formatNumber, formatPercent } from "@/lib/format";
      import { formatMoney } from "@/lib/format-rate";
      import { pct } from "@/lib/percent";
      const a = formatNumber(n, loc);
      const b = formatPercent(r, undefined, loc);
      const c = formatMoney(12, currency, loc);
      const d = pct(54.2, loc);
      const e = (v) => formatNumber(v, loc);
    `;
    expect(rules("a.tsx", src)).toEqual([]);
  });

  it("ignore un helper LOCAL du même nom (reconnu par l'import, pas par le nom)", () => {
    const src = `
      function formatNumber(n) { return String(n); }
      const a = formatNumber(3);
    `;
    expect(rules("a.ts", src)).toEqual([]);
  });

  it("laisse les DATES tranquilles", () => {
    const src = `
      const a = new Date(ms).toLocaleString("fr-FR", { day: "numeric", month: "short" });
      const b = d.toLocaleDateString("fr-FR", { day: "numeric" });
      const c = new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris" });
      const e = new Date(at).toLocaleString("fr-FR");
      const f = at.toLocaleString("fr-FR", { hour: "2-digit", minute: "2-digit" });
    `;
    expect(rules("a.ts", src)).toEqual([]);
  });

  it("accepte toLocaleString / Intl.NumberFormat dans la langue de l'écran", () => {
    const src = `
      const a = n.toLocaleString(loc);
      const b = new Intl.NumberFormat(loc, { notation: "compact" }).format(n);
    `;
    expect(rules("a.ts", src)).toEqual([]);
  });

  it("n'appelle pas « virgule en dur » un remplacement conditionné par la langue", () => {
    const src = `
      const s = n.toFixed(2);
      const v = locale.startsWith("en") ? s : s.replace(".", ",");
    `;
    expect(rules("a.ts", src)).toEqual([]);
  });

  it("laisse « % » collé (largeur CSS) et le suffixe de la langue", () => {
    const src = `
      const w = <i style={{ width: \`\${pct}%\` }} />;
      const a = \`\${formatNumber(n, loc)}\${percentSuffix(loc)}\`;
      const b = loc.startsWith("fr") ? " %" : "%";
    `;
    expect(rules("a.tsx", src)).toEqual([]);
  });

  it("une dérogation justifiée exempte la ligne suivante, et elle seule", () => {
    const src = [
      "// nombres-locale-exempt: export comptable lu par un cabinet français",
      'const a = n.toLocaleString("fr-FR");',
      'const b = n.toLocaleString("fr-FR");',
    ].join("\n");
    const hits = findNumberLocaleIssues("a.ts", src);
    expect(hits.map((h) => h.line)).toEqual([3]);
  });
});

describe("check-number-locale — le dépôt", () => {
  // `pnpm lint` lance la garde en local ; la CI ne lance que vitest et la
  // garde i18n. Ce test la fait donc AUSSI tourner en CI.
  const root = process.cwd();
  const files = screenFiles(root);

  it("balaie bien les écrans (garde non vide)", () => {
    expect(files.length).toBeGreaterThan(300);
    expect(files).toContain("components/analytics/hub/OverviewMaquette.tsx");
  });

  // Le balayage de tout le dépôt (≈ 635 écrans) prend autour de 5 s sur la
  // machine de la CI, soit pile le délai par défaut de vitest : il tombait au
  // hasard de la charge (main le 11/12, #615 le 12/12). Délai à sa mesure.
  it("chaque nombre des écrans suit la langue", () => {
    const read = (f) => readFileSync(path.join(root, f), "utf8");
    const registry = withReexports(files, read);
    const hits = files.flatMap((f) => findNumberLocaleIssues(f, read(f), registry));
    expect(hits.map((h) => `${h.file}:${h.line} [${h.rule}] ${h.text}`)).toEqual([]);
  }, 60_000);
});
