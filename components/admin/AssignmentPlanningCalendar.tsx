"use client";

import { useMemo, useState } from "react";
import {
  addMonths,
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  format,
  isSameDay,
  isSameMonth,
  isToday,
  startOfDay,
  startOfMonth,
  startOfWeek,
  subMonths,
} from "date-fns";
import { ChevronLeftIcon, ChevronRightIcon, XIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { dateFnsLocale, WEEKDAY_KEYS } from "@/lib/date-fns-locale";

// MIME custom pour le drag natif : porte l'index du slot vidéo déplacé.
const DND_MIME = "application/x-video-slot";

/** ms de MINUIT LOCAL du jour choisi — clé de stockage de postDate (jour). */
export function dayStartMs(d: Date): number {
  return startOfDay(d).getTime();
}

/**
 * Calendrier de PLANIFICATION des dates de publication (brique A). Un pool de
 * `count` vignettes « Vidéo N » que l'admin place sur les jours d'un calendrier
 * mensuel — par DRAG natif OU par clic (sélectionner une vignette puis cliquer un
 * jour). Plusieurs vidéos par jour autorisées (elles s'empilent). Une vignette
 * placée se retire (×) pour la replacer. Contrôlé : `dates[i]` = postDate (ms) de
 * la i-ème vidéo, ou null si pas encore placée ; `onChange` remonte le tableau.
 * Pas de lib DnD (drag HTML5 natif) ni de lib calendrier (date-fns + Tailwind).
 */
export function AssignmentPlanningCalendar({
  count,
  dates,
  onChange,
  disabled = false,
}: {
  count: number;
  dates: (number | null)[];
  onChange: (next: (number | null)[]) => void;
  disabled?: boolean;
}) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.common.AssignmentPlanningCalendar");
  const twd = useTranslations("calendar.weekday");
  const [currentMonth, setCurrentMonth] = useState(() => new Date());
  // Slot sélectionné pour le placement au CLIC (alternative au drag).
  const [selectedSlot, setSelectedSlot] = useState<number | null>(null);
  const [dragOverKey, setDragOverKey] = useState<string | null>(null);

  const days = useMemo(() => {
    const gridStart = startOfWeek(startOfMonth(currentMonth), {
      weekStartsOn: 1,
    });
    const gridEnd = endOfWeek(endOfMonth(currentMonth), { weekStartsOn: 1 });
    return eachDayOfInterval({ start: gridStart, end: gridEnd });
  }, [currentMonth]);

  // Slots encore dans le pool (non placés), dans l'ordre.
  const unplaced = useMemo(
    () =>
      Array.from({ length: count }, (_, i) => i).filter((i) => dates[i] == null),
    [count, dates],
  );
  const placedCount = count - unplaced.length;

  function place(slot: number, day: Date) {
    if (disabled) return;
    const next = dates.slice();
    next[slot] = dayStartMs(day);
    onChange(next);
    setSelectedSlot(null);
  }

  function unplace(slot: number) {
    if (disabled) return;
    const next = dates.slice();
    next[slot] = null;
    onChange(next);
  }

  function handleDrop(e: React.DragEvent, day: Date) {
    e.preventDefault();
    setDragOverKey(null);
    const raw = e.dataTransfer.getData(DND_MIME);
    if (!raw) return;
    const slot = Number(raw);
    if (Number.isInteger(slot) && slot >= 0 && slot < count) place(slot, day);
  }

  function handleDayClick(day: Date) {
    // Mode clic : un slot est sélectionné → on le place sur ce jour.
    if (selectedSlot !== null) place(selectedSlot, day);
  }

  return (
    <div className="min-w-0 space-y-3">
      {/* Pool des vidéos à placer + progression */}
      <div className="rounded-[18px] bg-[var(--jv-sub)] p-3 shadow-[inset_0_0_0_1px_var(--jv-sub-bd)]">
        <div className="mb-2.5 flex items-center justify-between">
          <span className="text-[13px] font-medium text-[var(--jv-tx2)]">
            {tr("videosAPlacer")}
          </span>
          <span
            className={cn(
              "text-[13px] font-semibold tabular-nums",
              placedCount === count ? "text-[var(--jv-pos)]" : "text-[var(--jv-tx3)]",
            )}
            data-testid="plan-progress"
          >
            {tr("planifiee", { placedCount: placedCount, count: count })}
          </span>
        </div>
        {unplaced.length === 0 ? (
          <p className="py-1 text-[13px] text-[var(--jv-tx3)]">
            {tr("toutesLesVideosSontPlacees")}
          </p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {unplaced.map((slot) => (
              <button
                key={slot}
                type="button"
                draggable={!disabled}
                onDragStart={(e) => {
                  e.dataTransfer.setData(DND_MIME, String(slot));
                  e.dataTransfer.effectAllowed = "move";
                }}
                onClick={() =>
                  setSelectedSlot((s) => (s === slot ? null : slot))
                }
                disabled={disabled}
                aria-label={tr("videoAPlacer", { value: slot + 1 })}
                aria-pressed={selectedSlot === slot}
                className={cn(
                  "h-8 cursor-grab rounded-full px-3 text-[13px] font-semibold transition-colors active:cursor-grabbing",
                  selectedSlot === slot
                    ? "bg-[var(--jv-sel-bg)] text-[var(--jv-sel-tx)] shadow-[var(--jv-sel-sh)]"
                    : "bg-[var(--jv-v-bg)] text-[var(--jv-v-tx)] hover:brightness-95",
                )}
              >
                {tr("video", { value: slot + 1 })}
              </button>
            ))}
          </div>
        )}
        {selectedSlot !== null && (
          <p className="mt-2 text-[12.5px] font-medium text-[var(--jv-v-tx)]">
            {tr("cliqueUnJourPourPlacer", { value: selectedSlot + 1 })}
          </p>
        )}
      </div>

      {/* Calendrier mensuel */}
      <div className="flex items-center justify-between">
        <h3 className="text-[17px] font-semibold tracking-[-0.01em] capitalize text-[var(--jv-tx)]">
          {/* i18n-exempt: « MMMM yyyy » est un MASQUE date-fns, pas du texte — la langue du rendu vient de la locale passée à format(), jamais de cette chaîne. */}
          {format(currentMonth, "MMMM yyyy", { locale: dateFnsLocale(loc) })}
        </h3>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            className="ib sm"
            aria-label={tr("moisPrecedent")}
            onClick={() => setCurrentMonth((m) => subMonths(m, 1))}
          >
            <ChevronLeftIcon className="size-4" />
          </button>
          <button
            type="button"
            className="ib sm"
            aria-label={tr("moisSuivant")}
            onClick={() => setCurrentMonth((m) => addMonths(m, 1))}
          >
            <ChevronRightIcon className="size-4" />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-7 gap-1">
        {WEEKDAY_KEYS.map((w) => (
          <div
            key={w}
            className="pb-1 text-center text-[11px] font-medium tracking-[.07em] text-[var(--jv-tx3)] uppercase"
          >
            {twd(w)}
          </div>
        ))}
        {days.map((day) => {
          const key = format(day, "yyyy-MM-dd");
          const inMonth = isSameMonth(day, currentMonth);
          const today = isToday(day);
          const slotsHere = Array.from({ length: count }, (_, i) => i).filter(
            (i) => dates[i] != null && isSameDay(new Date(dates[i]!), day),
          );
          const isDragOver = dragOverKey === key;
          const clickable = selectedSlot !== null && !disabled;
          return (
            <div
              key={key}
              onClick={() => handleDayClick(day)}
              onDragOver={(e) => {
                if (disabled) return;
                e.preventDefault();
                setDragOverKey(key);
              }}
              onDragLeave={() =>
                setDragOverKey((k) => (k === key ? null : k))
              }
              onDrop={(e) => handleDrop(e, day)}
              // i18n-exempt: « EEEE d MMMM yyyy » est un MASQUE date-fns, pas du texte
              aria-label={format(day, "EEEE d MMMM yyyy", { locale: dateFnsLocale(loc) })}
              className={cn(
                "min-h-16 rounded-[14px] p-1 transition-colors sm:min-h-20",
                inMonth ? "bg-[var(--jv-sub)]" : "bg-transparent",
                isDragOver && "ring-2 ring-[var(--jv-v-tx)]",
                clickable && "cursor-pointer hover:bg-[var(--jv-row-hov)]",
              )}
            >
              <div
                className={cn(
                  "mb-1 ml-auto grid h-5 min-w-5 w-fit place-items-center rounded-full px-1 text-[11.5px] font-medium tabular-nums",
                  inMonth ? "text-[var(--jv-tx2)]" : "text-[var(--jv-tx3)] opacity-60",
                  // Aujourd'hui : pastille pleine, comme le jour sélectionné de la maquette.
                  today && "bg-[var(--jv-sel-bg)] font-semibold text-[var(--jv-sel-tx)] opacity-100",
                )}
              >
                {format(day, "d")}
              </div>
              <div className="flex flex-wrap gap-0.5">
                {slotsHere.map((slot) => (
                  <span
                    key={slot}
                    draggable={!disabled}
                    onDragStart={(e) => {
                      e.dataTransfer.setData(DND_MIME, String(slot));
                      e.dataTransfer.effectAllowed = "move";
                    }}
                    className="inline-flex cursor-grab items-center gap-0.5 rounded-full bg-[var(--jv-v-bg)] py-0.5 pr-0.5 pl-1.5 text-[10.5px] font-semibold leading-none text-[var(--jv-v-tx)] active:cursor-grabbing"
                  >
                    V{slot + 1}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        unplace(slot);
                      }}
                      disabled={disabled}
                      aria-label={tr("retirerLaVideo", { value: slot + 1 })}
                      className="grid size-3.5 place-items-center rounded-full hover:bg-[var(--jv-row-hov)]"
                    >
                      <XIcon className="size-2.5" />
                    </button>
                  </span>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
