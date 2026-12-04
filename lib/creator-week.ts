/**
 * TA SEMAINE (axe 7 de l'audit du 04/12, choix A, accueil sur ordinateur) — la
 * semaine en cours, du lundi au dimanche, un point par jour :
 *
 *   - vert  : tout ce qui était prévu ce jour-là est en ligne ;
 *   - rouge : un jour passé où quelque chose n'est pas sorti ;
 *   - orange : aujourd'hui ;
 *   - cercle vide : un jour à venir qui a une mission ;
 *   - rien : un jour sans mission.
 *
 * « Aujourd'hui » se lit dans le FUSEAU DE LA CRÉATRICE, le jour prévu d'une
 * mission est une étiquette de Paris (cf convex/calendarStatus) — les mêmes
 * lectures que la carte et la liste de l'accueil. Missions abandonnées et
 * comptes gérés par l'équipe : jamais comptés (elle n'y fait rien).
 *
 * Module PUR : testé en vitest (lib/creator-week.test.ts).
 */
import {
  completedPostedAt,
  isOnPublicationCalendar,
  plannedDayKey,
} from "../convex/calendarStatus";

export type WeekDayState = "done" | "missed" | "today" | "planned" | "none";

export type WeekDay = {
  /** « AAAA-MM-JJ ». */
  key: string;
  /** Le numéro du jour dans le mois. */
  day: number;
  state: WeekDayState;
  /** Missions prévues ce jour-là. */
  count: number;
};

export type WeekRow = {
  status: string;
  managedByAdmin?: boolean;
  postDate?: number | null;
  creatorTimezone?: string | null;
  publishedAt?: number | null;
  targets: { publishedAt?: number | null }[];
};

/** Le jour « AAAA-MM-JJ » d'un instant dans un fuseau (Paris par défaut). */
export function dayKeyIn(ms: number, timeZone?: string | null): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timeZone ?? "Europe/Paris",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(ms);
}

/** Arithmétique sur l'étiquette du jour (minuit UTC, sans changement d'heure). */
export function addDays(key: string, n: number): string {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** 0 = lundi … 6 = dimanche. */
function mondayIndex(key: string): number {
  const [y, m, d] = key.split("-").map(Number);
  return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
}

export function weekStrip(rows: readonly WeekRow[], now: number): WeekDay[] {
  const mine = rows.filter(
    (r) => !r.managedByAdmin && isOnPublicationCalendar(r) && r.postDate != null,
  );
  const tz = mine.find((r) => r.creatorTimezone)?.creatorTimezone ?? null;
  const today = dayKeyIn(now, tz);
  const monday = addDays(today, -mondayIndex(today));
  return Array.from({ length: 7 }, (_, i) => {
    const key = addDays(monday, i);
    const planned = mine.filter((r) => plannedDayKey(r.postDate as number) === key);
    const posted = planned.filter((r) => completedPostedAt(r) !== null).length;
    const state: WeekDayState =
      key === today
        ? "today"
        : planned.length === 0
          ? "none"
          : key < today
            ? posted === planned.length
              ? "done"
              : "missed"
            : "planned";
    return { key, day: Number(key.slice(8)), state, count: planned.length };
  });
}
