"use client";

import { useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { ArrowRightIcon, CheckIcon } from "lucide-react";
import type { Id } from "@/convex/_generated/dataModel";
import { useMyAssignments } from "@/components/portal/creator-data";
import { useCreatorProject } from "@/components/portal/CreatorProjectProvider";
import { usePortalBase } from "@/components/portal/ViewAsContext";
import { useLinkedWhen, type PublishTarget } from "@/components/portal/PublishTargets";
import { useMissionTitle } from "@/components/portal/MissionTitle";
import { isPlannedToday } from "@/lib/calendar-status";
import { belongsToTodo, creatorStep, CREATOR_STEP_PILL } from "@/lib/creator-mission-step";
import type { AssignmentStatus } from "@/lib/assignment-status";
import { formatMoney, formatMoneyWhole } from "@/lib/format-rate";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { portalHref } from "@/lib/view-as";
import { cn } from "@/lib/utils";

/**
 * PUBLIÉE PARTOUT — l'écran de fin de mission (maquette A4).
 *
 * Toujours : le check, « Publiée partout », l'heure de chaque lien (chacun mène
 * à son post). Seulement JUSTE APRÈS le dernier lien, dans cette session :
 *  - « +5 € · ton cycle passe à 85 € » — l'écart RÉEL du dû du cycle entre
 *    avant et après le lien (`gain`), jamais un montant supposé : une vidéo
 *    sous le minimum de vues n'ajoute rien, et la pastille ne l'invente pas ;
 *  - « Ensuite » : la prochaine mission de sa liste « À faire ».
 * Revenir plus tard sur une mission publiée ne rejoue pas la fête.
 */
export function PublishDone({
  assignmentId,
  status,
  targets,
  projectId,
  justPublished,
  gain,
}: {
  assignmentId: Id<"assignments">;
  status: string;
  targets: PublishTarget[];
  projectId: Id<"projects">;
  justPublished: boolean;
  gain: { added: number; total: number } | null;
}) {
  const t = useTranslations("portal.publish.done");
  const when = useLinkedWhen();
  const [now] = useState(() => Date.now());
  const loc = useIntlLocale();
  const { current } = useCreatorProject();
  const money = (n: number) =>
    Number.isInteger(n)
      ? formatMoneyWhole(n, current.payCurrency, loc)
      : formatMoney(n, current.payCurrency, loc);
  const linked = targets.filter((x) => x.publishedUrl);

  return (
    <div data-testid="publish-done" className="space-y-8">
      <section className="flex flex-col items-center gap-3 text-center">
        <span className="flex size-20 items-center justify-center rounded-full bg-emerald-50">
          <CheckIcon aria-hidden className="size-10 text-emerald-700" strokeWidth={2.4} />
        </span>
        <h2 className="mt-1 text-[28px] leading-tight font-bold tracking-tight text-slate-900">
          {t("title", { count: targets.length })}
        </h2>
        <p className="text-base leading-relaxed text-slate-700">
          {linked.map((x, i) => {
            const w = x.publishedAt !== null ? when(x.publishedAt, now) : null;
            return (
              <span key={x.platform}>
                {i > 0 && " · "}
                <a
                  href={x.publishedUrl!}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline-offset-2 hover:underline"
                >
                  {w === null
                    ? x.platform
                    : w.date
                      ? t("on", { platform: x.platform, date: w.date, time: w.time })
                      : t("at", { platform: x.platform, time: w.time })}
                </a>
              </span>
            );
          })}
        </p>
        {status === "paid" ? (
          <span className="inline-flex h-[34px] items-center rounded-full bg-emerald-50 px-3.5 text-[15px] font-bold text-emerald-700">
            {t("paid")}
          </span>
        ) : justPublished && gain !== null && gain.added > 0 ? (
          <span
            data-testid="publish-gain"
            className="inline-flex h-[34px] items-center rounded-full bg-orange-50 px-3.5 text-[15px] font-bold text-orange-700"
          >
            {t("gain", { added: money(gain.added), total: money(gain.total) })}
          </span>
        ) : null}
      </section>
      {justPublished && <NextMission projectId={projectId} currentId={assignmentId} now={now} />}
    </div>
  );
}

function NextMission({
  projectId,
  currentId,
  now,
}: {
  projectId: Id<"projects">;
  currentId: Id<"assignments">;
  now: number;
}) {
  const t = useTranslations("portal");
  const title = useMissionTitle();
  const base = usePortalBase();
  const list = useMyAssignments(projectId);
  if (!list) return null;
  // La prochaine de « À faire » : la plus tôt prévue, puis l'échéance.
  const next = list
    .filter((a) => a._id !== currentId && belongsToTodo(a.status as AssignmentStatus))
    .sort(
      (a, b) =>
        (a.postDate ?? Number.MAX_SAFE_INTEGER) - (b.postDate ?? Number.MAX_SAFE_INTEGER) ||
        a.dueDate - b.dueDate,
    )[0];
  if (!next) return null;
  const step = creatorStep(next.status as AssignmentStatus);
  const today =
    next.postDate != null &&
    isPlannedToday(next.postDate, now, Intl.DateTimeFormat().resolvedOptions().timeZone);
  return (
    <section
      data-testid="publish-next"
      className="space-y-3 border-t border-slate-200 pt-6"
    >
      <h3 className="text-[15px] font-semibold text-slate-700">
        {today ? t("publish.done.nextToday") : t("publish.done.next")}
      </h3>
      <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5">
        {step && (
          <span
            className={cn(
              "inline-flex h-[26px] items-center rounded-full px-2.5 text-[13px] font-semibold",
              CREATOR_STEP_PILL[step],
            )}
          >
            {t(`missions.step.${step}`)}
          </span>
        )}
        <p className="text-xl leading-snug font-bold tracking-tight text-slate-900">
          {title(next)}
        </p>
        <Link
          href={portalHref(base, `/assignments/${next._id}`)}
          prefetch={false}
          className="flex h-14 items-center justify-center gap-2.5 rounded-2xl bg-primary text-[18px] font-bold text-primary-foreground transition-colors hover:bg-primary/90"
        >
          {t("publish.done.seeMission")}
          <ArrowRightIcon aria-hidden className="size-5" />
        </Link>
      </div>
    </section>
  );
}
