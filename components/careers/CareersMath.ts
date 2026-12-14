import type { PulseChangeDay, PulseViewDay } from "@/convex/showcasePulseMath";
import type { CareerRole } from "./roles";

/**
 * PAGE `/careers` — les calculs, faits côté serveur au rendu (la page est
 * prérendue, revalidée toutes les heures) : graphique des vues, calendrier des
 * changements, courbe « récit », carte en points. Rien ici n'écrit de texte en
 * dur sauf les mots de la maquette validée ; chaque chiffre vient d'une source.
 *
 * Langue : anglais, `en-US` passé à chaque formateur (les pages carrières sont
 * hors du périmètre i18n créateur, et en anglais pour les quatre pays).
 */

const LOCALE = "en-US";

const integer = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 });
const oneDecimal = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 });
const compact = new Intl.NumberFormat(LOCALE, {
  notation: "compact",
  compactDisplay: "short",
  maximumFractionDigits: 1,
});

/** « 16.6M » — le cumul des vues, comme le dit la maquette. */
export function formatCompactViews(views: number): string {
  return compact.format(views);
}

/** « €0.71 » — un montant dans la devise du revenu de la vitrine. */
export function formatMoney(amount: number, currency: string): string {
  return new Intl.NumberFormat(LOCALE, { style: "currency", currency }).format(amount);
}

/** « Germany, Italy, Spain and the United States » — sans virgule d'Oxford, comme la maquette. */
export function countriesSentence(roles: readonly CareerRole[]): string {
  const names = roles.map((r) => r.countryPhrase);
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** Un jour `YYYY-MM-DD` lu en UTC : le libellé ne dépend pas du fuseau du serveur. */
function utcDay(iso: string): Date {
  return new Date(`${iso}T00:00:00Z`);
}

const longDay = new Intl.DateTimeFormat(LOCALE, {
  weekday: "long",
  month: "long",
  day: "numeric",
  timeZone: "UTC",
});
const shortDate = new Intl.DateTimeFormat(LOCALE, { month: "short", day: "numeric", timeZone: "UTC" });
const longDate = new Intl.DateTimeFormat(LOCALE, { month: "long", day: "numeric", timeZone: "UTC" });

/* ─── Les vues par jour ─────────────────────────────────────────────────── */

export type ViewsBar = {
  key: string;
  /** Hauteur de la barre, en % du plafond de l'axe. */
  height: number;
  /** Part estimée de la barre (hachures), en % de la barre. */
  estimated: number;
  tone: "dim" | "hi" | "sel";
  /** Jour du mois, sous la barre. */
  label: string;
};

export type ViewsChart = {
  bars: ViewsBar[];
  ticks: { label: string; bottom: number }[];
  /** La barre mise en avant : le jour le plus haut. */
  sel: number;
  tooltip: { title: string; views: string; estimated: string | null };
};

/** Un pas « rond » (1, 2, 2,5, 5 × 10ⁿ) qui couvre le maximum en 5 intervalles au plus. */
function niceStep(max: number): number {
  const raw = max / 5;
  const pow = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 2.5, 5]) if (m * pow >= raw) return m * pow;
  return 10 * pow;
}

function tickLabel(t: number): string {
  if (t === 0) return "0";
  if (t >= 1_000_000) return `${oneDecimal.format(t / 1_000_000)}M`;
  if (t >= 1_000) return `${oneDecimal.format(t / 1_000)}k`;
  return integer.format(t);
}

/**
 * Les barres de la carte « Every view is counted. » : la plus haute en blanc
 * (et son infobulle), les jours au-dessus de la moyenne en violet brillant, les
 * autres en sourdine ; la part estimée en hachures. Axe : un plafond rond
 * au-dessus du maximum (217 141 → 250k, pas de 50k).
 */
export function viewsChart(days: readonly PulseViewDay[]): ViewsChart | null {
  if (days.length === 0) return null;
  const max = Math.max(...days.map((d) => d.views));
  if (!(max > 0)) return null;
  const step = niceStep(max);
  const ceiling = step * Math.ceil(max / step);
  const avg = days.reduce((s, d) => s + d.views, 0) / days.length;
  const sel = days.findIndex((d) => d.views === max);
  const bars = days.map((d, i) => ({
    key: d.date,
    height: (d.views / ceiling) * 100,
    estimated: d.views > 0 ? Math.min(100, (d.estimated / d.views) * 100) : 0,
    tone: i === sel ? ("sel" as const) : d.views > avg ? ("hi" as const) : ("dim" as const),
    label: String(utcDay(d.date).getUTCDate()),
  }));
  const ticks: ViewsChart["ticks"] = [];
  for (let t = 0; t <= ceiling + step / 2; t += step) {
    ticks.push({ label: tickLabel(t), bottom: (t / ceiling) * 100 });
  }
  const top = days[sel];
  return {
    bars,
    ticks,
    sel,
    tooltip: {
      title: longDay.format(utcDay(top.date)),
      views: `${integer.format(top.views)} views`,
      estimated: top.estimated > 0 ? `incl. ${integer.format(top.estimated)} estimated` : null,
    },
  };
}

/* ─── Les changements de Jarvia ─────────────────────────────────────────── */

export type ChangesCalendar = {
  total: number;
  /** Une case par jour : vide, a (1-3), b (4-9), c (10 et plus). */
  levels: { key: string; level: "" | "a" | "b" | "c" }[];
  first: string;
  last: string;
  label: string;
};

export function changesCalendar(days: readonly PulseChangeDay[]): ChangesCalendar | null {
  if (days.length === 0) return null;
  const first = utcDay(days[0].date);
  const last = utcDay(days[days.length - 1].date);
  return {
    total: days.reduce((s, d) => s + d.count, 0),
    levels: days.map((d) => ({
      key: d.date,
      level: d.count === 0 ? "" : d.count < 4 ? "a" : d.count < 10 ? "b" : "c",
    })),
    first: shortDate.format(first),
    last: shortDate.format(last),
    label: `Changes to Jarvia per day, from ${longDate.format(first)} to ${longDate.format(last)}`,
  };
}

/* ─── La courbe « récit » ───────────────────────────────────────────────── */

/**
 * Une courbe qui monte, SANS valeurs : c'est une illustration (l'infobulle dit
 * « 3× », écrit dans la maquette), pas un graphique. Catmull-Rom → Bézier,
 * dans un repère 420 × 220.
 */
function narrativeCurve() {
  const r = [150, 196, 182, 240, 228, 300, 286, 352, 330, 410, 468, 452, 610, 780];
  const pts = r.map((y, i) => ({ x: 8 + (i * 392) / 13, y: 205 - (y / 820) * 185 }));
  const f = (x: number) => x.toFixed(1);
  let line = `M${f(pts[0].x)} ${f(pts[0].y)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] ?? p2;
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = p2.y - (p3.y - p1.y) / 6;
    line += ` C${f(c1x)} ${f(c1y)} ${f(c2x)} ${f(c2y)} ${f(p2.x)} ${f(p2.y)}`;
  }
  const end = pts[pts.length - 1];
  const area = `${line} L${f(end.x)} 220 L${f(pts[0].x)} 220 Z`;
  return {
    line,
    area,
    marker: { left: `${((end.x / 420) * 100).toFixed(2)}%`, top: `${((end.y / 220) * 100).toFixed(2)}%` },
    tip: { right: "6%", bottom: `${(((220 - end.y) / 220) * 100 + 8).toFixed(2)}%` },
  };
}

export const NARRATIVE = narrativeCurve();

/* ─── La carte en points ────────────────────────────────────────────────── */

/*
 * Atlantique nord, 101 colonnes × 35 rangées en quinconce, longitude -128 → 32,
 * latitude 66,5 → 18. Une terre = un nombre impair de contours qui contiennent
 * le point. Contours repris tels quels de la maquette validée.
 */
type Ring = readonly (readonly [number, number])[];

const LAND: readonly Ring[] = [
  [[-128,66.5],[-80,66.5],[-80,63.5],[-78,62.4],[-74,62.2],[-70,61],[-69.5,59],[-68,58.5],[-65.5,59.8],[-64.5,60.3],[-62.5,58],[-61,56.5],[-59,55.2],[-57.5,54],[-56,52.5],[-57,51.5],[-60,50.2],[-64,50.2],[-66.5,50],[-68.5,49],[-70.5,47.5],[-69,48],[-66.5,49.1],[-64.3,48.9],[-64.8,47.8],[-64.6,46.6],[-63.5,46],[-61,45.6],[-60,46.2],[-59.9,45.9],[-61.2,45.3],[-63.5,44.6],[-65.8,43.6],[-66.2,44.5],[-64.5,45.3],[-66.5,45.1],[-67,44.8],[-68.8,44.3],[-70.2,43.6],[-70.6,42.6],[-70,41.7],[-71.4,41.5],[-72.9,41.2],[-74,40.6],[-74,39.6],[-75,38.8],[-75.9,37.3],[-76,36.9],[-75.5,35.3],[-76.5,34.6],[-78,33.8],[-79.2,33.2],[-80.8,32],[-81.4,30.5],[-80.6,28.4],[-80,26.7],[-80.4,25.2],[-81.1,25.2],[-81.8,26.3],[-82.7,27.5],[-82.8,28.9],[-83.7,29.9],[-85,29.7],[-86.5,30.4],[-88,30.4],[-89.3,30.2],[-89.4,29],[-90.5,29.1],[-92.2,29.6],[-93.8,29.7],[-94.8,29.3],[-96.6,28.3],[-97.4,27.4],[-97.4,25.8],[-97.7,24],[-97.8,22.4],[-97.3,21],[-96.4,19.5],[-95.6,18.6],[-94.5,18.1],[-92,18.6],[-91.4,18.5],[-90.7,19.6],[-90.4,21],[-88,21.5],[-86.8,21.3],[-87.4,19.5],[-88.3,18],[-103.5,18],[-105.6,20.5],[-105.6,22.5],[-107.2,24.5],[-109.2,26.3],[-110.8,27.9],[-112.2,29.5],[-113.1,31.2],[-114.7,31.8],[-114.5,30.2],[-112.8,28.5],[-111.6,26.5],[-110.5,24.5],[-109.5,23.2],[-110.2,23.6],[-112.1,24.8],[-114,27],[-115,28.5],[-115.8,30.4],[-117.1,32.5],[-118.4,33.8],[-120.6,34.6],[-121.9,36.6],[-122.5,37.8],[-123.8,39.6],[-124.4,40.4],[-124.2,42],[-124.1,46.2],[-124.7,48.4],[-125,49.5],[-127.9,50.8],[-128,51]],
  [[-95,59.5],[-94,58],[-92.5,57],[-90,57],[-87.5,55.8],[-85,55.3],[-82.3,55],[-82.2,53],[-80,51.3],[-79,51.6],[-78.8,53.5],[-79,54.8],[-77,56],[-76.6,57.8],[-77.8,59.5],[-77.9,61],[-78.5,62.3],[-81,62.8],[-83.5,63.6],[-86.5,64],[-88.5,63.9],[-90.5,63.3],[-92.5,62],[-94,61]],
  [[-92.1,46.7],[-89.5,48],[-88.2,48.9],[-86,48.7],[-84.6,46.6],[-87,46.5],[-90.5,46.6]],
  [[-88,45.8],[-85,45.9],[-86.3,44],[-86.5,42.1],[-87.3,41.6],[-87.9,42.4],[-87.8,44.5]],
  [[-84.6,46],[-81.5,46.1],[-80,44.6],[-81.7,43],[-82.5,43],[-83.5,44],[-84,45.5]],
  [[-62,66.5],[-61.9,66],[-63.5,64.8],[-65,63.2],[-66.5,62],[-69,62.5],[-72,63.4],[-75,64.3],[-78,64.4],[-77,65.4],[-73,66.5]],
  [[-59.4,47.6],[-57,47.6],[-55.8,47],[-53,46.7],[-52.6,47.6],[-53.6,48.5],[-53.1,49.6],[-55.4,49.6],[-55.9,51.6],[-57.3,50.6],[-58.6,49]],
  [[-54,66.5],[-53.5,65.5],[-52,64],[-50.5,62.5],[-49,61.5],[-47,60.5],[-45,60],[-43,60.2],[-42.5,61.5],[-41.5,63],[-40.5,64.5],[-38.5,65.5],[-36.5,66],[-35,66.5]],
  [[-84.9,21.9],[-84,22.7],[-82,23.2],[-80,23.1],[-77.5,21.8],[-75.7,21.1],[-74.2,20.2],[-77.2,19.9],[-77.7,20.6],[-78.7,21.6],[-81,22],[-82.8,22.6],[-84,21.9]],
  [[-74.4,19.8],[-73,19.9],[-70,19.8],[-68.4,18.6],[-68.6,18.2],[-71.4,18],[-74.4,18.4]],
  [[-24.4,65.5],[-22,66.4],[-18,66.2],[-15,66.3],[-13.6,65.2],[-14.9,64.3],[-18.6,63.4],[-21.5,63.8],[-22.7,64],[-24,64.8]],
  [[-5.7,50],[-4.2,50.4],[-3,50.7],[-1.2,50.7],[1.4,51.2],[1.7,52.7],[0.3,53.5],[-0.3,54.2],[-1.6,55.6],[-2.1,56],[-1.8,57.6],[-3.3,58.6],[-5,58.6],[-6.2,57.5],[-5.6,56.3],[-5.1,55],[-3.4,54.9],[-3.4,54.2],[-3,53.5],[-4.6,53.3],[-4.4,52.8],[-4.1,52.3],[-5.2,51.7],[-3.4,51.4],[-4.5,51]],
  [[-6,52.2],[-6.1,53.4],[-6,54],[-5.5,54.6],[-6.2,55.2],[-7.4,55.3],[-8.4,54.6],[-10,54.2],[-9.9,53.4],[-10.3,52.1],[-9.4,51.5],[-8,51.7],[-6.4,52.2]],
  [[-9.3,43],[-8.8,41],[-9.5,38.8],[-8.9,37],[-7.4,37.2],[-6.3,36.8],[-5.6,36],[-4.4,36.7],[-2.1,36.7],[-0.7,37.6],[0.2,38.8],[-0.3,39.5],[0.9,41],[3.2,41.9],[3.1,43.1],[4.6,43.4],[6.2,43.1],[7.5,43.8],[8.8,44.4],[10.2,43.9],[10.5,42.9],[11.2,42.4],[12.3,41.7],[13.6,41.2],[14.3,40.6],[15.6,40],[15.7,38.9],[15.6,38],[16.1,38],[16.6,38.4],[17.2,39],[16.5,39.7],[16.9,40.4],[18.5,40.1],[18,40.7],[16.1,41.6],[15.2,41.9],[14.1,42.5],[13.6,43.5],[12.4,44.2],[12.3,45.3],[13.7,45.7],[14.6,45.2],[15.3,44.3],[16.4,43.5],[18.5,42.5],[19.4,41.8],[19.5,40.5],[20,39.5],[21.1,38.3],[21.7,36.9],[22.5,36.4],[23.1,36.8],[22.8,37.6],[23.5,38],[24,38.2],[22.9,40.5],[24.5,40.9],[26,40.8],[28.9,41.1],[28,41.9],[27.9,43],[28.6,43.4],[28.7,44.2],[29.7,45.2],[30.8,46.4],[32,46.5],[32,60],[30,59.9],[28.4,59.6],[25.5,59.5],[23.5,59.2],[23.5,58.4],[21.6,57.5],[21,56.4],[21.1,55.7],[20,54.9],[19.5,54.4],[18.6,54.6],[17,54.7],[14.2,53.9],[12.4,54.3],[11,54],[10,54.6],[10.3,55.6],[10.6,56.4],[10.6,57.7],[8.6,57.1],[8.1,56.4],[8.1,55.5],[8.6,54.9],[8.9,54],[8.6,53.9],[7,53.5],[5,53.3],[4.7,52.8],[3.6,51.4],[2.5,51.1],[1.6,50.9],[1.5,50.1],[0.2,49.6],[-1.3,49.7],[-1.6,48.7],[-3,48.8],[-4.7,48.5],[-4.3,47.8],[-2.4,47.2],[-1.2,46.2],[-1.4,44.6],[-1.8,43.4],[-3.8,43.5],[-6,43.6],[-8,43.7]],
  [[10,55.2],[10.9,55],[12.6,55.6],[12.3,56.1],[11,55.8]],
  [[4.9,60],[5,61.5],[5.3,62.3],[7,63],[8.7,63.8],[11,64.9],[12.4,65.9],[13.2,66.5],[32,66.5],[32,60.6],[28.5,60.6],[26,60.4],[23.9,60],[22.6,60.3],[21.5,61],[21.4,62.2],[22.2,63],[23.6,64],[25,64.9],[25.3,65.3],[24.1,65.8],[22.2,65.8],[21.4,65.2],[20.9,64.2],[19.5,63.4],[18,62.6],[17.3,61.6],[17.2,60.7],[18.6,60.2],[18.9,59.6],[17.8,59],[16.7,58.3],[16.5,57.2],[15.9,56.1],[14.3,55.4],[12.9,55.4],[12.6,56.2],[12,57.4],[11.2,58.9],[10.6,59.3],[10.2,59],[9.4,58.7],[8,58.1],[6.6,58.1],[5.6,58.7],[5.2,59.4]],
  [[8.6,42.6],[9.4,43],[9.6,42.1],[9.2,41.4],[8.6,41.7]],
  [[8.2,40.9],[9.2,41.2],[9.8,40.5],[9.6,39.1],[8.4,38.9]],
  [[12.4,38.1],[13.5,38.2],[15.6,38.3],[15.1,36.7],[14.3,36.8],[12.5,37.6]],
  [[-17.1,18],[-16.5,19.5],[-16.3,21.5],[-15,24.5],[-13,27.6],[-9.8,29.5],[-9.6,32.4],[-8.5,33.3],[-6.8,34.1],[-5.9,35.8],[-5.3,35.9],[-2.2,35.1],[-0.6,35.8],[1.3,36.5],[3.5,36.8],[6.5,37.1],[8.6,36.9],[9.9,37.3],[11,37.1],[10.5,36],[11.1,35.2],[10.4,34.4],[10.1,33.8],[11.4,33.2],[12.5,32.8],[15.2,32.3],[15.8,31.4],[18.5,30.4],[20,30.9],[20.1,32.2],[21.5,32.9],[23,32.6],[25.1,31.6],[27,31.4],[29,30.9],[31,31.5],[32,31.2],[32,18]],
  [[26.2,40.1],[26.7,38.9],[27.2,37.4],[28.2,36.7],[29.7,36.2],[30.6,36.8],[32,36.1],[32,42],[31.2,41.1],[29.1,41.2],[28,41],[26.6,40.3]],
];

const FRANCE: readonly Ring[] = [
  [[-5.5,48.6],[-1.8,49.9],[1.6,51.2],[2.5,51.1],[4.2,49.9],[5.8,49.5],[8.2,49],[7.6,47.6],[6.9,47.4],[6,46.3],[7,45.9],[6.6,45.1],[7.7,44.2],[7.5,43.6],[6,42.8],[3.2,42.4],[1.4,42.6],[-0.7,42.8],[-1.8,43.4],[-2,46],[-5.5,47.5]],
  [[8.3,43.2],[9.8,43.2],[9.8,41.37],[8.3,41.37]],
];

type Flag = CareerRole["flag"];

/** Le contour de chaque pays ouvert, sa capitale approximative (bout de l'arc) et la hauteur de l'arc. */
const COUNTRIES: Record<Flag, { rings: readonly Ring[]; lon: number; lat: number; lift: number }> = {
  it: {
    rings: [[[6.6,45.1],[7,45.9],[8.4,46.3],[9,46.3],[10.5,46.8],[12.4,47],[13.7,46.5],[13.7,45.6],[12.9,44.6],[14.6,42.6],[16.5,42.3],[18.7,40.4],[18.7,39.7],[16.5,37.6],[15.8,36.4],[12,36.4],[10.5,38],[7.8,38.7],[7.8,41.3],[9.9,41.3],[10.5,42.6],[9.7,44],[7.5,43.7],[7.7,44.2]]],
    lon: 12.6,
    lat: 43.2,
    lift: 34,
  },
  de: {
    rings: [[[7,53.6],[7.2,53.2],[6.7,52.2],[6,51.9],[6.1,50.8],[6.4,50.3],[6.1,49.5],[8.2,49],[7.6,47.6],[9.6,47.5],[10.5,47.5],[12.9,47.6],[13,48.3],[13.8,48.8],[12.1,50.3],[14.8,50.8],[15,51.1],[14.6,52.6],[14.3,53.3],[14.4,54.1],[13,54.9],[11,54.8],[9.9,54.8],[8.4,55.1],[8,54]]],
    lon: 10.4,
    lat: 51.3,
    lift: 40,
  },
  es: {
    rings: [[[-9.6,43.9],[-1.8,43.6],[-0.7,42.8],[1.4,42.6],[3.2,42.4],[4.5,42.5],[4.5,38.5],[0.5,37.5],[-2,36.2],[-6,35.8],[-7.4,37.2],[-7.5,38.2],[-7,39],[-7.5,39.7],[-6.9,40.2],[-6.8,41],[-6.2,41.6],[-8.2,42],[-8.9,41.9],[-9.6,42.5]]],
    lon: -3.7,
    lat: 40.3,
    lift: 34,
  },
  us: {
    rings: [[[-124.7,48.4],[-123,49],[-95.2,49],[-94.6,48.7],[-89.6,48],[-84.8,46.5],[-82.4,45.3],[-82.5,43],[-79,43.3],[-76.5,44],[-75,45],[-71.5,45],[-70.6,46],[-69.2,47.4],[-67.8,47.1],[-67,44.8],[-66,44],[-69,41],[-74,39.5],[-75,36],[-79,32],[-80.5,30],[-79.5,25],[-81.5,24.5],[-83,28],[-85,29.3],[-90,28.5],[-94,29],[-97.1,25.9],[-99.1,26.4],[-99.5,27.5],[-100.3,28.3],[-101.4,29.8],[-102.4,29.8],[-103.1,29],[-104.5,29.6],[-105,30.6],[-106.5,31.8],[-108.2,31.8],[-108.2,31.3],[-111.1,31.3],[-114.8,32.5],[-117.1,32.5],[-118.5,32.5],[-125.5,40],[-125.5,48.4]]],
    lon: -98,
    lat: 39.5,
    lift: 150,
  },
};

/** L'ordre de la maquette : l'Italie est testée avant l'Allemagne, l'Espagne et les États-Unis. */
const COUNTRY_ORDER: readonly Flag[] = ["it", "de", "es", "us"];

function inRing(x: number, y: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const COLS = 101;
const ROWS = 35;
const LON0 = -128;
const DLON = 1.6;
const LAT0 = 66.5;
const DLAT = 1.4;
export const MAP_W = 1010;
export const MAP_H = 304;
const ROW_H = MAP_H / ROWS;

/** Repère dans le viewBox 1010 × 304 : 10 unités par colonne, 304/35 par rangée. */
function pt(lon: number, lat: number) {
  return { x: ((lon - LON0) / DLON) * 10, y: ((LAT0 - lat) / DLAT) * ROW_H };
}

const n1 = (v: number) => {
  const s = v.toFixed(1);
  return s.endsWith(".0") ? s.slice(0, -2) : s;
};

export type CareersMap = {
  /** Un tracé par famille de points : chaque point est un trait de longueur nulle à bout rond. */
  land: string;
  france: string;
  countries: { flag: Flag; dots: string; arc: string }[];
  /** La France (le studio), en % de la carte : l'étiquette s'y accroche. */
  home: { left: string; top: string };
};

/**
 * La carte des postes : les points de chaque pays OUVERT (les pays fermés
 * redeviennent de la terre, et leur arc disparaît), la France allumée, et un
 * arc depuis la France vers chaque pays ouvert.
 */
export function careersMap(open: readonly Flag[]): CareersMap {
  const flags = COUNTRY_ORDER.filter((f) => open.includes(f));
  const buckets = new Map<string, string[]>([["land", []], ["fr", []]]);
  for (const f of flags) buckets.set(f, []);
  for (let r = 0; r < ROWS; r++) {
    const shift = r % 2 ? 0.5 : 0;
    const lat = LAT0 - (r + 0.5) * DLAT;
    const y = (r + 0.5) * ROW_H;
    for (let k = 0; k < COLS; k++) {
      const lon = LON0 + (k + 0.5 + shift) * DLON;
      let hits = 0;
      for (const ring of LAND) if (inRing(lon, lat, ring)) hits++;
      if (hits % 2 === 0) continue;
      const inAny = (rings: readonly Ring[]) => rings.some((ring) => inRing(lon, lat, ring));
      const key = inAny(FRANCE)
        ? "fr"
        : (flags.find((f) => inAny(COUNTRIES[f].rings)) ?? "land");
      buckets.get(key)!.push(`M${n1((k + 0.5 + shift) * 10)} ${n1(y)}h0`);
    }
  }
  const home = pt(2.4, 46.8);
  return {
    land: buckets.get("land")!.join(""),
    france: buckets.get("fr")!.join(""),
    countries: flags.map((flag) => {
      const c = COUNTRIES[flag];
      const b = pt(c.lon, c.lat);
      const mx = (home.x + b.x) / 2;
      const my = Math.min(home.y, b.y) - c.lift;
      return {
        flag,
        dots: buckets.get(flag)!.join(""),
        arc: `M${n1(home.x)} ${n1(home.y)} Q${n1(mx)} ${n1(my)} ${n1(b.x)} ${n1(b.y)}`,
      };
    }),
    home: {
      left: `${((home.x / MAP_W) * 100).toFixed(2)}%`,
      top: `${((home.y / MAP_H) * 100).toFixed(2)}%`,
    },
  };
}
