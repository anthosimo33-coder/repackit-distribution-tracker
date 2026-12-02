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

/**
 * Rendu PARTAGÉ du statut calendrier (couleur + icône + CLÉ de libellé). Source UNIQUE
 * utilisée côté pilotage admin (AssignmentsCalendar) ET côté créatrice
 * (CreatorPublicationCalendar / TodayPostBanner) → la créatrice voit EXACTEMENT
 * les mêmes statuts que l'admin. `chip` = classes d'un badge cliquable.
 */
export const CALENDAR_STATUS_META: Record<
  CalendarStatusVisual,
  { chip: string; dot: string; Icon: LucideIcon; labelKey: string }
> = {
  on_time: {
    chip: "border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100",
    dot: "bg-emerald-500",
    Icon: CheckCircle2Icon,
    labelKey: "status.calendar.on_time",
  },
  // Publié AVANT le jour prévu : hors date, mais pas un retard — teinte à part,
  // ni le vert de « à l'heure » (le taux reste strict) ni l'ambre du retard.
  early: {
    chip: "border-sky-200 bg-sky-50 text-sky-800 hover:bg-sky-100",
    dot: "bg-sky-500",
    Icon: FastForwardIcon,
    labelKey: "status.calendar.early",
  },
  late: {
    chip: "border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100",
    dot: "bg-amber-500",
    Icon: ClockIcon,
    labelKey: "status.calendar.late",
  },
  missed: {
    chip: "border-rose-200 bg-rose-50 text-rose-800 hover:bg-rose-100",
    dot: "bg-rose-500",
    Icon: AlertCircleIcon,
    labelKey: "status.calendar.missed",
  },
  scheduled: {
    chip: "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100",
    dot: "bg-slate-400",
    Icon: CalendarClockIcon,
    labelKey: "status.calendar.scheduled",
  },
};
