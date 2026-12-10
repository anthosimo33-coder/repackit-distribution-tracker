"use client";

import { useEffect, useMemo, useState } from "react";
import {
  addMonths,
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  format,
  isSameMonth,
  isToday,
  startOfMonth,
  startOfWeek,
  subMonths,
} from "date-fns";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { getMediaType, type MediaType } from "@/lib/media-type";
import { FORMAT_CONFIGS } from "@/lib/format-config";
import { isLate, isPublished } from "@/lib/publication-status";
import { cn } from "@/lib/utils";
import type { PublicationWithImage } from "@/components/PublicationDetailDialog";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { dateFnsLocale, WEEKDAY_KEYS } from "@/lib/date-fns-locale";


// Identité couleur par format (l'icône reste le marqueur principal). Le statut
// module le rendu : publié = solide, à venir = pâle, en retard = rose pâle.
/** Une couleur par format : l'accent pour les carrousels, le neutre pour le
 * reste — l'icône du format dit lequel. */
const FORMAT_BADGE: Record<MediaType, string> = {
  carousel: "bg-[var(--jv-v-bg)] text-[var(--jv-v-tx)]",
  short: "bg-[var(--jv-ctl)] text-[var(--jv-tx)] ring-1 ring-inset ring-[var(--jv-ctl-bd)]",
  screenrecorder: "bg-[var(--jv-ctl)] text-[var(--jv-tx2)] ring-1 ring-inset ring-[var(--jv-ctl-bd)]",
};

/**
 * Calendrier mensuel custom (date-fns + Tailwind, pas de lib lourde). Place
 * chaque publication par datePubli (futures + passées). Navigation mois
 * précédent/suivant (boutons + flèches clavier ←/→). Click sur un badge →
 * onView (ouvre le PublicationDetailDialog porté par CompteDetailView).
 */
export function CompteCalendar({
  publications,
  onView,
}: {
  publications: PublicationWithImage[];
  onView: (p: PublicationWithImage) => void;
}) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.accounts.CompteCalendar");
  const twd = useTranslations("calendar.weekday");
  const [currentMonth, setCurrentMonth] = useState(() => new Date());

  const days = useMemo(() => {
    const gridStart = startOfWeek(startOfMonth(currentMonth), {
      weekStartsOn: 1,
    });
    const gridEnd = endOfWeek(endOfMonth(currentMonth), { weekStartsOn: 1 });
    return eachDayOfInterval({ start: gridStart, end: gridEnd });
  }, [currentMonth]);

  const byDay = useMemo(() => {
    const map = new Map<string, PublicationWithImage[]>();
    for (const p of publications) {
      const key = format(new Date(p.datePubli), "yyyy-MM-dd");
      const arr = map.get(key);
      if (arr) arr.push(p);
      else map.set(key, [p]);
    }
    return map;
  }, [publications]);

  const monthCount = useMemo(
    () =>
      publications.filter((p) =>
        isSameMonth(new Date(p.datePubli), currentMonth),
      ).length,
    [publications, currentMonth],
  );

  // Navigation clavier ←/→ (alternative aux boutons). Ignorée quand un champ
  // est focus ou qu'un dialog est ouvert, pour ne pas hijacker la saisie.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement;
      if (
        el &&
        (el.tagName === "INPUT" ||
          el.tagName === "TEXTAREA" ||
          el.getAttribute("contenteditable") === "true")
      ) {
        return;
      }
      if (document.querySelector('[role="dialog"]')) return;
      if (e.key === "ArrowLeft") setCurrentMonth((m) => subMonths(m, 1));
      else if (e.key === "ArrowRight") setCurrentMonth((m) => addMonths(m, 1));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <section className="card">
      <div className="ch">
        <h2 className="cti capitalize">
          {/* i18n-exempt: « MMMM yyyy » est un MASQUE date-fns, pas du texte — la langue du rendu vient de la locale passée à format(), jamais de cette chaîne. */}
          {format(currentMonth, "MMMM yyyy", { locale: dateFnsLocale(loc) })}
        </h2>
        <div className="ca">
          <button
            type="button"
            className="ib sm"
            aria-label={tr("moisPrecedent")}
            onClick={() => setCurrentMonth((m) => subMonths(m, 1))}
          >
            <ChevronLeftIcon className="size-4" aria-hidden />
          </button>
          <button
            type="button"
            className="ib sm"
            aria-label={tr("moisSuivant")}
            onClick={() => setCurrentMonth((m) => addMonths(m, 1))}
          >
            <ChevronRightIcon className="size-4" aria-hidden />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-7 gap-1">
        {WEEKDAY_KEYS.map((w) => (
          <div
            key={w}
            className="pb-1 text-center text-[12px] font-medium uppercase tracking-[.07em] text-[var(--jv-tx3)]"
          >
            {twd(w)}
          </div>
        ))}
        {days.map((day) => {
          const key = format(day, "yyyy-MM-dd");
          const pubs = byDay.get(key) ?? [];
          const inMonth = isSameMonth(day, currentMonth);
          const today = isToday(day);
          return (
            <div
              key={key}
              className={cn(
                "min-h-20 min-w-0 rounded-[12px] p-1 sm:min-h-24",
                inMonth ? "bg-[var(--jv-sub)]" : "opacity-50",
                today && "ring-1 ring-inset ring-[var(--jv-tx)]",
              )}
            >
              <div
                className={cn(
                  "mb-1 px-1 text-right text-xs tabular-nums",
                  inMonth ? "text-[var(--jv-tx2)]" : "text-[var(--jv-tx3)]",
                  today && "font-bold text-[var(--jv-tx)]",
                )}
              >
                {format(day, "d")}
              </div>
              <div className="space-y-0.5">
                {pubs.slice(0, 3).map((p) => (
                  <CalendarBadge key={p._id} pub={p} onView={onView} />
                ))}
                {pubs.length > 3 && (
                  <div className="px-1 text-[10px] font-medium text-[var(--jv-tx3)]">
                    +{pubs.length - 3}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <p className="text-[14px] text-[var(--jv-tx3)]">
        {tr("publicationCeMoisCi", { monthCount: monthCount })}
      </p>
    </section>
  );
}

function CalendarBadge({
  pub,
  onView,
}: {
  pub: PublicationWithImage;
  onView: (p: PublicationWithImage) => void;
}) {
  const tr = useTranslations("admin.accounts.CalendarBadge");
  const mediaType = getMediaType(pub);
  const Icon = FORMAT_CONFIGS[mediaType].icon;
  const published = isPublished(pub);
  const late = isLate(pub);
  const label = pub.titre?.trim() || pub.hookText || pub.carouselId;
  const time = format(new Date(pub.datePubli), "HH:mm");

  return (
    <button
      type="button"
      onClick={() => onView(pub)}
      title={`${label} · ${time} · ${pub.plateforme}${
        late ? ` ${tr("enRetard2")}` : ""
      }`}
      className={cn(
        "flex w-full items-center gap-1 rounded-[6px] px-1 py-0.5 text-left text-[10px] font-medium leading-tight transition-opacity hover:opacity-80",
        late
          ? "bg-[var(--jv-neg-bg)] text-[var(--jv-neg)]"
          : published
            ? FORMAT_BADGE[mediaType]
            : cn(FORMAT_BADGE[mediaType], "opacity-50"),
      )}
    >
      <Icon className="size-3 shrink-0" />
      <span className="hidden truncate sm:inline">
        {late ? tr("enRetard") : pub.carouselId}
      </span>
    </button>
  );
}
