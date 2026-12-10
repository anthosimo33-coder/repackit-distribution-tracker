/**
 * TEINTE d'une case du calendrier de publication de l'équipe (page
 * Assignments, vue Calendrier) — la couleur que l'œil lit, distincte du STATUT
 * calendrier (`convex/calendarStatus.calendarStatus`) qui, lui, reste le verdict
 * strict (à l'heure / en avance / en retard / manqué / prévu).
 *
 * Retouche du 10/12/2026, demandée par le fondateur : « quand le post a été
 * fait, il faut que ce soit en vert, le publié ». Le calendrier dessinait cinq
 * statuts en cinq nuances, dont trois pour un post PUBLIÉ (à l'heure, en avance,
 * en retard) : le publié ne se voyait pas d'un coup d'œil. Désormais :
 *   - `ok`   : publié, quel que soit le jour — TOUTE la case est verte ; un
 *              décalage de jour s'écrit à part, en étiquette (« +1 j », « −2 j ») ;
 *   - `due`  : prévu AUJOURD'HUI (chez le créateur) et pas encore publié — ambre ;
 *   - `ko`   : manqué — rouge ;
 *   - `plan` : prévu un jour à venir — neutre.
 *
 * Le taux à l'heure ne change pas : il se calcule toujours sur le statut strict.
 */
import {
  dayOffset,
  isPlannedToday,
  type CalendarStatus,
} from "../convex/calendarStatus";

export type TeinteCalendrier = "ok" | "due" | "ko" | "plan";

export interface TeinteDePost {
  teinte: TeinteCalendrier;
  /**
   * Écart SIGNÉ en jours entre la publication et le jour prévu, seulement pour
   * un post publié hors date (> 0 = en retard, < 0 = en avance). `null` sinon :
   * à l'heure, pas publié, ou écart introuvable.
   */
  decalage: number | null;
}

export function teinteDePost(input: {
  /** Statut calendrier déjà calculé (`calendarStatus`), hors « none ». */
  status: Exclude<CalendarStatus, "none">;
  postDate: number;
  postedAt: number | null | undefined;
  now: number;
  /** Fuseau du créateur — `null`/absent = Paris, comme `calendarStatus`. */
  timeZone?: string | null;
}): TeinteDePost {
  const { status, postDate, postedAt, now, timeZone } = input;
  if (status === "on_time") return { teinte: "ok", decalage: null };
  if (status === "early" || status === "late") {
    const d = dayOffset({ postDate, postedAt, timeZone });
    // Le signe vient du statut, pas seulement de l'écart : un écart nul ou de
    // signe contraire (impossible tant que les deux lisent les mêmes jours)
    // n'affiche rien plutôt qu'une étiquette fausse.
    const ok = d !== null && (status === "late" ? d > 0 : d < 0);
    return { teinte: "ok", decalage: ok ? d : null };
  }
  if (status === "missed") return { teinte: "ko", decalage: null };
  // Prévu : « à publier aujourd'hui » quand le jour prévu est SA journée en
  // cours — même lecture que le verdict (son fuseau), pas celle de Paris.
  return {
    teinte: isPlannedToday(postDate, now, timeZone) ? "due" : "plan",
    decalage: null,
  };
}
