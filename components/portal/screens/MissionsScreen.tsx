"use client";

import { useMemo, useState } from "react";
import { useCreatorProjectId } from "@/components/portal/use-creator-project";
import { useMyAssignments } from "@/components/portal/creator-data";
import { usePortalBase } from "@/components/portal/ViewAsContext";
import { MissionAgenda, type AgendaGroup } from "@/components/portal/MissionAgenda";
import { ExtraVideoFlow } from "@/components/portal/ExtraVideoFlow";
import {
  startOfDayUtcFromLocal,
  groupBySchedule,
  plannedDayStart,
} from "@/lib/creator-schedule";
import { completedPostedAt, representativePostedAt } from "@/lib/calendar-status";
import type { AssignmentStatus } from "@/lib/assignment-status";
import { belongsToTodo } from "@/lib/creator-mission-step";
import { Card, CardContent } from "@/components/ui/card";
import { MissionsSkeleton } from "@/components/portal/skeletons";
import { CircleCheckIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";

/**
 * « MES MISSIONS » — la liste EXHAUSTIVE de ce que la créatrice a encore à faire.
 *
 * POURQUOI CET ÉCRAN EXISTE. Le dashboard plafonne chaque bloc à 5 lignes, et le
 * portail n'avait aucune autre liste de missions : au-delà de 5, les suivantes
 * n'étaient joignables que par le bandeau « à rattraper » (donc seulement une
 * fois en retard) ou par le calendrier (2 pastilles par jour, le reste muet).
 * Relevé en prod le 28/08/2026 : 16 missions actionnables pour une créatrice,
 * 9 hors des blocs ; une autre avec 4 missions le même jour, dont 2 sans aucun
 * chemin d'accès. Ici, RIEN n'est plafonné.
 *
 * LECTURE PAR JOUR, EN AGENDA (cf MissionAgenda). Le regroupement vient de
 * `lib/creator-schedule.groupBySchedule`, qui réutilise `isToCatchUp` — le MÊME
 * prédicat que le bandeau rouge du dashboard. Deux définitions du retard
 * placeraient une mission dans le bandeau et pas dans la liste, ou l'inverse.
 *
 * « À FAIRE » GARDE LA VIDÉO ENVOYÉE (cf lib/creator-mission-step.belongsToTodo) :
 * en validation, elle reste à son jour avec la pastille « En validation ». Avant,
 * elle n'était ni dans « À faire » ni dans « Terminées ».
 *
 * Écran RÉUTILISÉ par le portail créateur ET par le mode admin « voir l'espace »
 * (lecture seule) : données via le hook d'indirection, liens préfixés par
 * usePortalBase().
 */
export default function MissionsScreen() {
  const t = useTranslations("portal");
  const loc = useIntlLocale();
  const projectId = useCreatorProjectId();
  const base = usePortalBase();
  const assignments = useMyAssignments(projectId);
  // Ancre temporelle stable au montage (impure au render sinon, cf le dashboard).
  const [nowMs] = useState(() => Date.now());
  const todayStart = startOfDayUtcFromLocal(nowMs);

  const list = useMemo(() => assignments ?? [], [assignments]);
  // « À faire » : ce qu'elle a à faire, plus la vidéo envoyée qui attend l'équipe.
  const mine = useMemo(
    () =>
      list.filter(
        (a) =>
          !a.managedByAdmin && belongsToTodo(a.status as AssignmentStatus),
      ),
    [list],
  );
  // Ses VIDÉOS EN PLUS en cours (envoyées, à refaire, à publier) : un groupe à
  // part, en tête. Sans jour prévu, elles tomberaient sinon dans « Sans date ».
  const extras = useMemo(
    () => mine.filter((a) => a.initiative === "creator").sort((x, y) => y.createdAt - x.createdAt),
    [mine],
  );
  const managed = useMemo(() => list.filter((a) => a.managedByAdmin), [list]);
  // « Terminées » : publiées ou payées, la plus récente en tête. C'est l'autre
  // moitié de la question « où en suis-je ? » — sans elle, une mission publiée
  // disparaissait du portail sauf à passer par les vidéos.
  const [vue, setVue] = useState<"todo" | "done">("todo");
  const done = useMemo(
    () =>
      list
        .filter((a) => !a.managedByAdmin && (a.status === "published" || a.status === "paid"))
        .sort((x, y) => (representativePostedAt(y) ?? 0) - (representativePostedAt(x) ?? 0)),
    [list],
  );

  // `dayStart` est minuit UTC de l'ÉTIQUETTE du jour prévu (cf groupBySchedule) :
  // il se lit et se compare en UTC, jamais avec l'horloge du lecteur — sinon le
  // libellé recule d'un jour pour toute créatrice à l'ouest de Paris.
  const dayLabel = useMemo(
    () => (dayStart: number) => {
      const diff = Math.round((dayStart - todayStart) / 86_400_000);
      if (diff === 0) return t("missions.group.today");
      if (diff === 1) return t("missions.group.tomorrow");
      // `numeric` et non `2-digit` : « mardi 1 septembre », pas « mardi 01 ».
      return new Date(dayStart).toLocaleDateString(loc, {
        weekday: "long",
        day: "numeric",
        month: "long",
        timeZone: "UTC",
      });
    },
    [t, loc, todayStart],
  );

  const todoGroups = useMemo((): AgendaGroup[] => {
    const g = groupBySchedule(
      mine.filter((a) => a.initiative !== "creator").map((a) => ({
        row: a,
        postDate: a.postDate,
        postWindow: a.postWindow,
        publishedAt: completedPostedAt(a),
      })),
      nowMs,
    );
    const dayOf = (postDate: number | null | undefined) =>
      postDate == null ? null : plannedDayStart(postDate);
    return [
      {
        testId: "missions-group-extra",
        label: t("extra.group"),
        // Le jour où il l'a envoyée, lu à SON heure (un instant réel).
        rows: extras.map((a) => ({ a, day: startOfDayUtcFromLocal(a.createdAt) })),
      },
      {
        testId: "missions-group-catchup",
        label: t("missions.group.catchup"),
        late: true,
        rows: g.catchup.map((x) => ({ a: x.row, day: dayOf(x.postDate) })),
      },
      ...g.days.map((d) => ({
        testId: `missions-group-day-${d.dayStart}`,
        label: dayLabel(d.dayStart),
        rows: d.items.map((x) => ({ a: x.row, day: d.dayStart })),
      })),
      {
        testId: "missions-group-later",
        label: t("missions.group.later"),
        rows: g.later.map((x) => ({ a: x.row, day: dayOf(x.postDate) })),
      },
      {
        testId: "missions-group-undated",
        label: t("missions.group.undated"),
        rows: g.undated.map((x) => ({ a: x.row, day: null })),
      },
    ];
  }, [mine, extras, nowMs, t, dayLabel]);

  const managedGroups = useMemo(
    (): AgendaGroup[] => [
      {
        testId: "missions-group-managed",
        label: t("missions.group.managed"),
        managed: true,
        rows: managed.map((a) => ({
          a,
          day: a.postDate == null ? null : plannedDayStart(a.postDate),
        })),
      },
    ],
    [managed, t],
  );

  // Terminées : le jour où elle a publié, lu à SON heure (un instant réel, pas
  // une étiquette), dans le même repère UTC que les jours prévus.
  const doneGroups = useMemo(
    (): AgendaGroup[] => [
      {
        testId: "missions-group-done",
        label: t("missions.view.done"),
        rows: done.map((a) => {
          const at = representativePostedAt(a);
          return {
            a,
            day:
              at != null
                ? startOfDayUtcFromLocal(at)
                : a.postDate != null
                  ? plannedDayStart(a.postDate)
                  : null,
          };
        }),
      },
    ],
    [done, t],
  );

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-[34px] leading-tight font-bold tracking-tight text-slate-900">
          {t("missions.title")}
        </h1>
        <ExtraVideoFlow projectId={projectId} />
      </div>

      <div
        role="group"
        aria-label={t("missions.title")}
        className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1"
      >
        {(["todo", "done"] as const).map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={vue === k}
            data-testid={`missions-view-${k}`}
            onClick={() => setVue(k)}
            className={
              vue === k
                ? "h-10 rounded-lg bg-white text-sm font-semibold text-slate-900 shadow-sm"
                : "h-10 rounded-lg text-sm font-medium text-slate-500 hover:text-slate-900"
            }
          >
            {k === "todo"
              ? `${t("missions.view.todo")} · ${mine.length}`
              : `${t("missions.view.done")} · ${done.length}`}
          </button>
        ))}
      </div>

      {vue === "done" && assignments !== undefined ? (
        done.length === 0 ? (
          <Card data-testid="missions-done-empty">
            <CardContent className="p-6 text-sm text-slate-500">
              {t("missions.doneEmpty")}
            </CardContent>
          </Card>
        ) : (
          <MissionAgenda
            testId="missions-done-list"
            groups={doneGroups}
            base={base}
            todayStart={todayStart}
          />
        )
      ) : assignments === undefined ? (
        <MissionsSkeleton />
      ) : mine.length === 0 && managed.length === 0 ? (
        <Card data-testid="missions-empty">
          <CardContent className="flex items-center gap-3 p-6 text-sm">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600">
              <CircleCheckIcon className="size-5" />
            </span>
            <p className="text-slate-600">{t("missions.empty")}</p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-6">
          {mine.length > 0 && (
            <MissionAgenda
              testId="missions-list"
              groups={todoGroups}
              base={base}
              todayStart={todayStart}
            />
          )}
          {managed.length > 0 && (
            <section className="space-y-2">
              <h2 className="text-sm font-semibold text-slate-900">
                {t("missions.group.managed")}
              </h2>
              <MissionAgenda
                testId="missions-managed-list"
                groups={managedGroups}
                base={base}
                todayStart={todayStart}
              />
            </section>
          )}
        </div>
      )}
    </div>
  );
}
