/**
 * LA JOURNÉE SUR L'ACCUEIL — ce qui entoure la grande carte (axe 3, choix A
 * « Une seule chose »).
 *
 * La carte reste décidée par `nextCreatorAction` : UNE action, la plus pressée.
 * Ce module décide du reste, et seulement du reste :
 *
 *  - « day »  (maquette A1) : la carte, puis ce qui reste à faire AUJOURD'HUI,
 *    en lignes fines — les retards d'abord (le plus ancien en tête), puis les
 *    missions prévues ce jour-là, sans celle de la carte. Rien d'autre : une
 *    mission de jeudi n'a rien à faire sur l'accueil de lundi, elle est dans
 *    « Missions ».
 *  - « done » (maquette A2) : tout ce qui était prévu aujourd'hui est publié ou
 *    envoyé à l'équipe, et rien n'est en retard ni à chauffer → « Journée
 *    bouclée », le compte de la journée, et les missions de DEMAIN.
 *
 * « Journée bouclée » passe AVANT une action qui n'est pas du jour (une vidéo à
 * refaire pour demain, une à tourner pour samedi) : c'est l'état qu'elle a
 * gagné, et demain s'affiche juste dessous. Elle n'apparaît que si quelque
 * chose était prévu aujourd'hui : un jour sans mission garde la carte (la
 * prochaine chose à faire, ou « Tout est à jour »).
 *
 * « Aujourd'hui » se lit dans le FUSEAU DE LA CRÉATRICE (`creatorTimezone`),
 * comme la carte — deux lectures du jour mettraient une mission dans la carte
 * et pas dans la liste. Comptes GÉRÉS par l'équipe : jamais là (elle n'y fait
 * rien).
 *
 * Module PUR : testé en vitest (lib/creator-home.test.ts).
 */
import { completedPostedAt, isPlannedToday, plannedDayKey } from "../convex/calendarStatus";
import type { NextActionRow } from "./creator-next-action";
import { isToCatchUp, sortBySchedule } from "./creator-schedule";
import { dayKeyIn } from "./creator-week";

const ACTIONABLE = new Set(["todo", "in_progress", "video_rejected", "rejected", "to_publish"]);
const WAITING = new Set(["video_submitted", "submitted"]);
const DAY_MS = 86_400_000;

export type HomeLine<T> = { row: T; late: boolean };

export type HomeDay<T> =
  | { kind: "day"; lines: HomeLine<T>[] }
  | { kind: "done"; published: number; sent: number; tomorrow: T[] };

function isLate(r: NextActionRow, now: number): boolean {
  return isToCatchUp(
    { postDate: r.postDate, postWindow: r.postWindow, publishedAt: completedPostedAt(r) },
    now,
  );
}

function plannedOn(r: NextActionRow, at: number): boolean {
  return r.postDate != null && isPlannedToday(r.postDate, at, r.creatorTimezone);
}

function inScheduleOrder<T extends NextActionRow>(rows: T[], now: number): T[] {
  return sortBySchedule(
    rows.map((row) => ({
      row,
      postDate: row.postDate,
      postWindow: row.postWindow,
      publishedAt: completedPostedAt(row),
    })),
    now,
  ).map((x) => x.row);
}

export function homeDay<T extends NextActionRow>(input: {
  rows: readonly T[];
  now: number;
  /** La mission de la grande carte : elle n'est pas répétée en ligne. */
  heroId: string | null;
  warmupDue: number;
  onboardingPending: boolean;
}): HomeDay<T> {
  const { now, heroId } = input;
  const mine = input.rows.filter((r) => !r.managedByAdmin && r.status !== "cancelled");

  // Ce qui reste à faire aujourd'hui : en retard, ou prévu aujourd'hui et pas
  // encore en ligne partout.
  const left = mine.filter(
    (r) =>
      ACTIONABLE.has(r.status) &&
      (isLate(r, now) || (plannedOn(r, now) && completedPostedAt(r) === null)),
  );

  const planned = mine.filter((r) => plannedOn(r, now));
  if (
    left.length === 0 &&
    planned.length > 0 &&
    input.warmupDue === 0 &&
    !input.onboardingPending
  ) {
    return {
      kind: "done",
      published: planned.filter((r) => completedPostedAt(r) !== null).length,
      sent: planned.filter((r) => WAITING.has(r.status)).length,
      tomorrow: inScheduleOrder(
        mine.filter((r) => ACTIONABLE.has(r.status) && plannedOn(r, now + DAY_MS)),
        now,
      ),
    };
  }

  return {
    kind: "day",
    lines: inScheduleOrder(
      left.filter((r) => r._id !== heroId),
      now,
    ).map((row) => ({ row, late: isLate(row, now) })),
  };
}

/**
 * ENSUITE (accueil sur ordinateur, axe 7, maquette A) : les prochaines missions
 * APRÈS aujourd'hui — à tourner, à refaire, à publier ou chez l'équipe —, dans
 * l'ordre du calendrier, sans celles déjà à l'écran (la carte, la journée).
 * Une mission sans jour prévu n'y est pas : elle n'a pas de place dans le
 * calendrier, elle est dans « Missions ».
 */
export function homeNext<T extends NextActionRow>(input: {
  rows: readonly T[];
  now: number;
  /** Les missions déjà à l'écran (la carte, les lignes du jour). */
  exclude: ReadonlySet<string>;
  max?: number;
}): T[] {
  const { now, exclude, max = 3 } = input;
  const next = input.rows.filter((r) => {
    if (r.managedByAdmin || r.postDate == null || exclude.has(r._id)) return false;
    if (!ACTIONABLE.has(r.status) && !WAITING.has(r.status)) return false;
    return plannedDayKey(r.postDate) > dayKeyIn(now, r.creatorTimezone);
  });
  return inScheduleOrder(next, now).slice(0, max);
}
