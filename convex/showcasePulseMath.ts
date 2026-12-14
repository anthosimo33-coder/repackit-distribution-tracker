import { shiftDay } from "./analyticsDates";
import { parisDayKey } from "./viewsDaily";

/**
 * LE POULS DU STUDIO — les deux séries vivantes de la page carrières :
 *   - les vues gagnées par jour par l'app en vitrine, sur deux semaines (la
 *     carte « Every view is counted ») ;
 *   - les changements livrés sur Jarvia, par jour, sur trente jours (la carte
 *     « We ship all the time »).
 *
 * Module PUR : le cron (convex/showcasePulse) lit les données et lui confie le
 * découpage ; la page ne lit que le résultat rangé dans `dashboardCache`.
 * Chaque série vit sa vie : une série qui ne se calcule pas ce jour-là (GitHub
 * muet, relevés absents) garde sa dernière valeur juste, jamais un zéro.
 */

export const PULSE_VIEW_DAYS = 14;
export const PULSE_CHANGE_DAYS = 30;

export type PulseViewDay = {
  /** Jour Paris « AAAA-MM-JJ ». */
  date: string;
  views: number;
  /** Part de `views` estimée au prorata (relevé manqué), ≤ `views`. */
  estimated: number;
};

export type PulseChangeDay = { date: string; count: number };

export type ShowcasePulse = {
  /** `PULSE_VIEW_DAYS` jours, du plus ancien à hier. `null` : jamais calculée. */
  views: PulseViewDay[] | null;
  /** `PULSE_CHANGE_DAYS` jours, du plus ancien à hier. `null` : jamais calculée. */
  changes: PulseChangeDay[] | null;
};

/** Les `days` jours Paris qui finissent à `lastDay` inclus, du plus ancien au plus récent. */
export function dayWindow(lastDay: string, days: number): string[] {
  return Array.from({ length: days }, (_, i) => shiftDay(lastDay, i - (days - 1)));
}

/**
 * Les vues de la fenêtre, jour par jour. `null` si un jour manque ou si la
 * fenêtre n'a aucune vue : une carte de deux semaines à trous ou à plat dirait
 * quelque chose de faux sur le studio.
 */
export function pulseViewsOf(
  parJour: readonly { jour: string; vues: number; vuesEstimees: number }[],
  lastDay: string,
): PulseViewDay[] | null {
  const byDay = new Map(parJour.map((j) => [j.jour, j]));
  const out: PulseViewDay[] = [];
  for (const date of dayWindow(lastDay, PULSE_VIEW_DAYS)) {
    const j = byDay.get(date);
    if (j === undefined || !(j.vues >= 0)) return null;
    out.push({ date, views: j.vues, estimated: Math.min(j.vues, Math.max(0, j.vuesEstimees)) });
  }
  return out.some((d) => d.views > 0) ? out : null;
}

/**
 * Les changements par jour Paris, à partir des dates des commits de la branche
 * principale (un commit par PR fusionnée : le dépôt fusionne en squash). Les
 * commits hors fenêtre sont ignorés. `null` sans aucun commit dans la fenêtre :
 * la lecture a sans doute échoué, un studio ne passe pas trente jours sans rien
 * livrer.
 */
export function pulseChangesOf(commitTimes: readonly number[], lastDay: string): PulseChangeDay[] | null {
  const days = dayWindow(lastDay, PULSE_CHANGE_DAYS);
  const counts = new Map(days.map((d) => [d, 0]));
  for (const t of commitTimes) {
    const day = parisDayKey(t);
    const c = counts.get(day);
    if (c !== undefined) counts.set(day, c + 1);
  }
  const out = days.map((date) => ({ date, count: counts.get(date) ?? 0 }));
  return out.some((d) => d.count > 0) ? out : null;
}

/** La nouvelle ligne : chaque série neuve remplace l'ancienne, une série absente garde l'ancienne. */
export function mergePulse(previous: ShowcasePulse | null, next: ShowcasePulse): ShowcasePulse {
  return {
    views: next.views ?? previous?.views ?? null,
    changes: next.changes ?? previous?.changes ?? null,
  };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const count = (x: unknown): x is number => typeof x === "number" && Number.isInteger(x) && x >= 0;

/**
 * Relit le JSON du cache. Une série illisible devient `null` (la carte se
 * montre sans son graphique), l'autre reste lisible.
 */
export function parseShowcasePulse(json: string): ShowcasePulse | null {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (raw === null || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const views =
    Array.isArray(r.views) &&
    r.views.length === PULSE_VIEW_DAYS &&
    r.views.every(
      (d: unknown) =>
        d !== null &&
        typeof d === "object" &&
        DAY.test(String((d as PulseViewDay).date)) &&
        count((d as PulseViewDay).views) &&
        count((d as PulseViewDay).estimated) &&
        (d as PulseViewDay).estimated <= (d as PulseViewDay).views,
    )
      ? (r.views as PulseViewDay[]).map(({ date, views, estimated }) => ({ date, views, estimated }))
      : null;
  const changes =
    Array.isArray(r.changes) &&
    r.changes.length === PULSE_CHANGE_DAYS &&
    r.changes.every(
      (d: unknown) =>
        d !== null &&
        typeof d === "object" &&
        DAY.test(String((d as PulseChangeDay).date)) &&
        count((d as PulseChangeDay).count),
    )
      ? (r.changes as PulseChangeDay[]).map(({ date, count: c }) => ({ date, count: c }))
      : null;
  if (views === null && changes === null) return null;
  return { views, changes };
}
