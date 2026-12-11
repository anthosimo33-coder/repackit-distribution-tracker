import type { MarketVerdict } from "@/lib/market-decision";

/**
 * Présentation d'un verdict — libellé et couleurs SÉMANTIQUES (jamais l'accent
 * du projet : une couleur de marque ne doit pas se lire « bon » ou « mauvais »).
 *
 * Refonte : les couleurs passent par les jetons de la maquette (`--jv-pos`,
 * `--jv-warn`, `--jv-neg`, gris `--jv-tx*`), donc suivent les thèmes noir et
 * blanc. Vert, ambre et rouge gardent leur sens ; ce qui n'est ni bon ni
 * mauvais (surveiller, trop tôt, sans dépense) reste gris.
 *  - `pill` : classes de l'étiquette `.tg` ;
 *  - `text` : classe de texte d'un chiffre ;
 *  - `dot`  : fond d'une pastille ;
 *  - `stroke` : couleur CSS (jeton) d'un tracé SVG, à poser en `style`.
 */
export const VERDICT_UI: Record<
  MarketVerdict,
  { label: string; pill: string; text: string; dot: string; stroke: string }
> = {
  accelerer: {
    label: "Accélérer",
    pill: "tg g",
    text: "pos",
    dot: "bg-[var(--jv-pos)]",
    stroke: "var(--jv-pos)",
  },
  reparer: {
    label: "Réparer",
    pill: "tg a",
    text: "text-[var(--jv-warn)]",
    dot: "bg-[var(--jv-warn)]",
    stroke: "var(--jv-warn)",
  },
  surveiller: {
    label: "Surveiller",
    pill: "tg jv-analytics-n",
    text: "text-[var(--jv-tx)]",
    dot: "bg-[var(--jv-tx2)]",
    stroke: "var(--jv-tx2)",
  },
  couper: {
    label: "Couper",
    pill: "tg r",
    text: "neg",
    dot: "bg-[var(--jv-neg)]",
    stroke: "var(--jv-neg)",
  },
  trop_tot: {
    label: "Trop tôt",
    pill: "tg jv-analytics-n",
    text: "text-[var(--jv-tx2)]",
    dot: "bg-[var(--jv-tx3)]",
    stroke: "var(--jv-tx3)",
  },
  sans_depense: {
    label: "Sans dépense",
    pill: "tg jv-analytics-n",
    text: "dim2",
    dot: "bg-[var(--jv-tx3)] opacity-50",
    stroke: "var(--jv-tx3)",
  },
  inconnu: {
    label: "—",
    pill: "tg jv-analytics-n",
    text: "dim2",
    dot: "bg-[var(--jv-tx3)] opacity-50",
    stroke: "var(--jv-tx3)",
  },
};

/**
 * Drapeaux DESSINÉS de la maquette (`.fl.f-xx`, app/admin-jarvia.css et
 * app/refonte/analytics.css). Un pays hors de cette liste garde son drapeau
 * emoji : on ne dessine pas un drapeau approximatif.
 */
const DRAPEAUX_DESSINES = new Set([
  "FR", "ES", "MX", "BR", "BE", "DE", "IT", "IE", "NL", "AT", "PL", "RO", "RS",
  "HR", "CO", "AR", "PE", "CA", "CI", "SN", "ML", "PT", "DZ", "MA", "TN", "CH",
  "GB", "US", "CL",
]);

/** Classe `.fl` du drapeau dessiné d'un pays, ou null s'il n'y en a pas. */
export function classeDrapeau(code: string | null | undefined): string | null {
  if (!code) return null;
  const cc = code.trim().toUpperCase();
  return DRAPEAUX_DESSINES.has(cc) ? `fl f-${cc.toLowerCase()}` : null;
}

/**
 * « 412 k », « 9,5 k », « 830 » — des vues lisibles d'un coup d'œil, dans la
 * langue de l'écran : « 412k », « 9.5k » en anglais (sans espace, comme
 * `formatViews`).
 */
export function compactViews(n: number, loc: string): string {
  if (n < 1000) return n.toLocaleString(loc);
  const k = (n / 1000).toLocaleString(loc, {
    maximumFractionDigits: n >= 100_000 ? 0 : 1,
  });
  return loc.startsWith("en") ? `${k}k` : `${k} k`;
}

/** « ×3,52 » (« ×3.52 » en anglais) — un retour. */
export function returnLabel(n: number | null, loc: string): string {
  if (n === null) return "—";
  return `×${n.toLocaleString(loc, { maximumFractionDigits: 2 })}`;
}
