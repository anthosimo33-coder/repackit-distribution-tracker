"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import type { CreatorAssignment } from "@/components/portal/MissionListItem";
import { portalHref } from "@/lib/view-as";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { cn } from "@/lib/utils";
import {
  CREATOR_STEP_PILL,
  creatorStep,
} from "@/lib/creator-mission-step";
import type { AssignmentStatus } from "@/lib/assignment-status";
import { useMissionTitle } from "@/components/portal/MissionTitle";
import { PlatformIcon } from "@/components/portal/PlatformGlyph";
import { PlusIcon } from "lucide-react";

/**
 * LISTE DES MISSIONS EN AGENDA — le jour prévu dans la marge, la mission et son
 * étape à droite.
 *
 * POURQUOI. La liste d'avant affichait l'ÉCHÉANCE de production (« Échéance
 * 11 déc. ») sur chaque ligne et cachait l'étape sur téléphone (`hidden
 * sm:inline`) : on lisait la même date partout, et rien ne disait si c'était à
 * tourner, à publier ou à refaire. Ici le seul repère de temps est le JOUR PRÉVU
 * de publication, et l'étape est toujours visible.
 *
 * Une SECTION par jour (son nom complet en `aria-label` : « Aujourd'hui »,
 * « jeudi 10 décembre »), sans titre visible : le bloc de date en marge suffit à
 * l'œil, et n'est écrit qu'une fois par jour. Les missions en retard portent
 * chacune leur jour, en rouge, suivi de « En retard ».
 *
 * LE TITRE EST LE HOOK (cf MissionTitle) : toutes les missions d'une campagne
 * portaient le même nom. Sous lui l'étape, et pour une vidéo à publier les
 * logos des comptes où elle part. (« Parlé » / « Muet » est réservé à l'admin.)
 */

export type AgendaRow = {
  a: CreatorAssignment;
  /** Minuit UTC de l'ÉTIQUETTE du jour (cf plannedDayStart), ou null = sans date. */
  day: number | null;
};

export type AgendaGroup = {
  testId: string;
  /** Nom du groupe, lu par les lecteurs d'écran. */
  label: string;
  rows: AgendaRow[];
  /** En retard : jour en rouge et mention « En retard » sur chaque ligne. */
  late?: boolean;
  /** Missions publiées par l'équipe : pastille « Géré par l'équipe ». */
  managed?: boolean;
};

export function MissionAgenda({
  groups,
  base,
  todayStart,
  testId,
}: {
  groups: AgendaGroup[];
  base: string;
  /** Minuit UTC d'aujourd'hui (même repère que `day`). */
  todayStart: number;
  testId: string;
}) {
  return (
    <div
      data-testid={testId}
      className="overflow-hidden rounded-2xl border border-slate-200 bg-white"
    >
      {groups
        .filter((g) => g.rows.length > 0)
        .map((g, gi) => (
          <section
            key={g.testId}
            data-testid={g.testId}
            data-count={g.rows.length}
            aria-label={g.label}
            className={cn(gi > 0 && "border-t border-slate-200")}
          >
            <ul>
              {g.rows.map((r, i) => {
                const prev = i > 0 ? g.rows[i - 1] : null;
                // Le jour ne s'écrit qu'une fois par jour : une 2e mission du
                // même jour laisse la marge vide et un trait en retrait.
                const sameDay = prev !== null && prev.day === r.day && !g.late;
                return (
                  <li key={r.a._id}>
                    {i > 0 && (
                      <div
                        aria-hidden
                        className={cn("h-px bg-slate-200", sameDay && "ml-[72px]")}
                      />
                    )}
                    <AgendaLine
                      row={r}
                      base={base}
                      showDay={!sameDay}
                      late={g.late === true}
                      managed={g.managed === true}
                      today={r.day === todayStart}
                    />
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
    </div>
  );
}

function AgendaLine({
  row: { a, day },
  base,
  showDay,
  late,
  managed,
  today,
}: {
  row: AgendaRow;
  base: string;
  showDay: boolean;
  late: boolean;
  managed: boolean;
  today: boolean;
}) {
  const t = useTranslations("portal");
  const loc = useIntlLocale();
  const title = useMissionTitle();
  const step = creatorStep(a.status as AssignmentStatus);
  // Une vidéo EN VALIDATION n'est pas en retard de son fait : elle attend
  // l'équipe. Elle reste à son jour, sans rouge ni « En retard ».
  const isLate = late && step !== "review";
  // `day` est un minuit UTC d'étiquette : il se lit en UTC, jamais à l'heure du
  // lecteur, sinon le jour recule d'un cran à l'ouest de Paris.
  const weekday =
    day === null
      ? null
      : new Date(day)
          .toLocaleDateString(loc, { weekday: "short", timeZone: "UTC" })
          .replace(/\.$/, "")
          .toUpperCase();
  const dayNum =
    day === null
      ? null
      : new Date(day).toLocaleDateString(loc, { day: "numeric", timeZone: "UTC" });
  const fullDay =
    day === null
      ? null
      : new Date(day).toLocaleDateString(loc, {
          weekday: "long",
          day: "numeric",
          month: "long",
          timeZone: "UTC",
        });

  return (
    <Link
      href={portalHref(base, `/assignments/${a._id}`)}
      prefetch={false}
      data-step={step ?? undefined}
      className="flex items-start gap-4 p-4 transition-colors hover:bg-slate-50"
    >
      <span className="flex w-10 shrink-0 flex-col items-center">
        {showDay && weekday !== null && dayNum !== null && (
          <>
            <span
              aria-hidden
              className={cn(
                "text-[11px] font-bold tracking-wide",
                isLate ? "text-red-700" : today ? "text-orange-700" : "text-slate-500",
              )}
            >
              {weekday}
            </span>
            <span
              aria-hidden
              className={cn(
                "text-[22px] leading-tight font-bold tabular-nums",
                isLate ? "text-red-700" : today ? "text-primary" : "text-slate-900",
              )}
            >
              {dayNum}
            </span>
            <span className="sr-only">{fullDay}</span>
          </>
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-2.5">
        <span
          data-testid="mission-title"
          className="text-base leading-snug font-semibold text-slate-900"
        >
          {title(a)}
        </span>
        <span className="flex flex-wrap items-center gap-2">
          {managed ? (
            <span className="inline-flex h-[26px] items-center rounded-full bg-slate-100 px-2.5 text-[13px] font-semibold text-slate-700">
              {t("dashboard.managedBadge")}
            </span>
          ) : (
            step !== null && (
              <span
                className={cn(
                  "inline-flex h-[26px] items-center rounded-full px-2.5 text-[13px] font-semibold whitespace-nowrap",
                  CREATOR_STEP_PILL[step],
                )}
              >
                {t(`missions.step.${step}`)}
              </span>
            )
          )}
          {a.initiative === "creator" && (
            <span
              data-testid="mission-extra-pill"
              className="inline-flex h-[26px] items-center gap-1 rounded-full border border-slate-200 bg-white px-2.5 text-[13px] font-semibold whitespace-nowrap text-slate-700"
            >
              <PlusIcon className="size-3.5 text-primary" strokeWidth={2.6} aria-hidden />
              {t("extra.pill")}
            </span>
          )}
          {isLate && (
            <span className="text-[13px] font-semibold text-red-700">
              {t("missions.late")}
            </span>
          )}
          {step === "publish" && !managed && a.targets.length > 0 && (
            <span
              data-testid="mission-platforms"
              className="ml-auto flex items-center gap-2 text-slate-500"
            >
              {a.targets.map((x) => (
                <PlatformIcon key={x.platform} plateforme={x.platform} />
              ))}
              <span className="sr-only">{a.targets.map((x) => x.platform).join(", ")}</span>
            </span>
          )}
        </span>
      </span>
    </Link>
  );
}
