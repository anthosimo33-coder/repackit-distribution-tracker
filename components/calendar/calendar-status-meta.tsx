import {
  AlertCircleIcon,
  CalendarClockIcon,
  CheckCircle2Icon,
  ClockIcon,
  FastForwardIcon,
  type LucideIcon,
} from "lucide-react";
import type { CalendarStatus } from "@/lib/calendar-status";

export type CalendarStatusVisual = Exclude<CalendarStatus, "none">;

/** Filtre « Statut » du calendrier d'Assignments : un statut, ou tous. */
export type CalendarStatusFilter = CalendarStatusVisual | "all";

/**
 * Rendu PARTAGÉ du statut calendrier (couleur + icône + CLÉ de libellé). Source UNIQUE
 * des calendriers de l'équipe (AssignmentsCalendar, fiche de détail).
 *
 * Langage de la maquette : `chip` = statut `.st` (vert = fait, violet = en
 * avance, ambre = en retard, rouge = manqué, gris = prévu) ; `dot` = pastille de
 * légende (classes `jv-missions-k-*`, jetons du thème). Le vert / l'ambre / le
 * rouge ne servent qu'au SENS ; « en avance » prend l'accent violet — ni le vert
 * de « à l'heure » (le taux reste strict) ni l'ambre du retard.
 */
export const CALENDAR_STATUS_META: Record<
  CalendarStatusVisual,
  { chip: string; dot: string; Icon: LucideIcon; labelKey: string }
> = {
  on_time: {
    chip: "st ok",
    dot: "jv-missions-k-on_time",
    Icon: CheckCircle2Icon,
    labelKey: "status.calendar.on_time",
  },
  early: {
    chip: "st v",
    dot: "jv-missions-k-early",
    Icon: FastForwardIcon,
    labelKey: "status.calendar.early",
  },
  late: {
    chip: "st w",
    dot: "jv-missions-k-late",
    Icon: ClockIcon,
    labelKey: "status.calendar.late",
  },
  missed: {
    chip: "st r",
    dot: "jv-missions-k-missed",
    Icon: AlertCircleIcon,
    labelKey: "status.calendar.missed",
  },
  scheduled: {
    chip: "st n",
    dot: "jv-missions-k-scheduled",
    Icon: CalendarClockIcon,
    labelKey: "status.calendar.scheduled",
  },
};
