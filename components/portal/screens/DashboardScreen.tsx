"use client";

import { useState } from "react";
import Link from "next/link";
import { useCreatorProject } from "@/components/portal/CreatorProjectProvider";
import { PaymentInfoNudge } from "@/components/portal/PaymentInfoNudge";
import { ChallengeBanner } from "@/components/portal/ChallengeBanner";
import { CycleGainsCard } from "@/components/portal/CycleGainsCard";
import { RankCard } from "@/components/portal/RankCard";
import {
  useMyAssignments,
  useWarmupDue,
  useArgentObservable,
  useOnboardingState,
  useMyPayments,
  useProjectLeaderboard,
} from "@/components/portal/creator-data";
import { usePortalBase } from "@/components/portal/ViewAsContext";
import {
  formatMissionDate,
  type CreatorAssignment,
} from "@/components/portal/MissionListItem";
import { useMissionTitle } from "@/components/portal/MissionTitle";
import { portalHref } from "@/lib/view-as";
import type { AssignmentStatus } from "@/lib/assignment-status";
import { formatPlannedDay, isPlannedToday } from "@/lib/calendar-status";
import { postWindowBoundsFor } from "@/convex/postWindow";
import { nextCreatorAction, type NextAction } from "@/lib/creator-next-action";
import { homeDay, type HomeLine } from "@/lib/creator-home";
import {
  CREATOR_STEP_PILL,
  creatorStep,
  type CreatorStep,
} from "@/lib/creator-mission-step";
import {
  deriveOnboarding,
  type StepState,
  type OnboardingDerived,
} from "@/lib/onboarding";
import { leaderboardWindow } from "@/lib/leaderboard-window";
import { formatMoney } from "@/lib/format-rate";
import { HomeSkeleton } from "@/components/portal/skeletons";
import { StreakCard } from "@/components/portal/StreakCard";
import { useIsDesktop } from "@/components/portal/use-is-desktop";
import { ViewsPulseCard } from "@/components/portal/ViewsPulseCard";
import { dayPartAt } from "@/lib/day-part";
import {
  ArrowRightIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleIcon,
  ClockIcon,
  UsersIcon,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";

/**
 * « AUJOURD'HUI » — l'accueil du portail créatrice : UNE SEULE CHOSE (axe 3 de
 * l'audit du 04/12, choix A, maquettes A1 et A2).
 *
 * L'accueil d'avant empilait jusqu'à 14 blocs (compteurs, pastilles, bande des
 * gains, bandeau du jour, « Ensuite », missions gérées, classement, calendrier…)
 * et la même mission y revenait jusqu'à 4 fois. Ici :
 *   1. la grande carte : la seule chose à faire maintenant
 *      (`lib/creator-next-action`), son hook en titre, un bouton ;
 *   2. le reste de la JOURNÉE en lignes fines (`lib/creator-home`) — ou, quand
 *      tout le prévu du jour est fait, « Journée bouclée » et les missions de
 *      demain ;
 *   3. l'argent en une ligne, « Ce cycle · 80 € · 3e sur 14 », qui mène à Gains.
 * Le reste a sa place ailleurs : la liste complète dans « Missions », les gains,
 * la série et le classement dans « Gains ».
 *
 * Restent, parce qu'ils ne s'affichent que quand ils servent : la demande de
 * coordonnées de paiement (sans elles, pas de virement), le défi en cours (sa
 * seule entrée dans l'espace), la checklist d'onboarding et la note « l'équipe
 * gère tes comptes ».
 *
 * ORDINATEUR : la colonne de droite (vues d'hier, cycle, série, classement)
 * reste en attendant l'axe 7 (« deux colonnes ») ; la ligne « Ce cycle » est
 * alors en double, elle n'est montée que sur téléphone.
 *
 * Écran RÉUTILISÉ par le mode admin « voir l'espace d'un créateur » (lecture
 * seule) : données par les hooks d'indirection, liens préfixés par la base.
 */

const DAY_MS = 86_400_000;

export default function DashboardScreen() {
  const t = useTranslations("portal");
  const loc = useIntlLocale();
  const { current } = useCreatorProject();
  const projectId = current.projectId;
  const name = current.creatorName;
  const base = usePortalBase();
  const argent = useArgentObservable();
  // Deux dispositions : la colonne de droite n'existe que sur ordinateur.
  const isDesktop = useIsDesktop();

  const assignments = useMyAssignments(projectId);
  const warmupDue = useWarmupDue(projectId) ?? 0;
  const onboardingRaw = useOnboardingState(projectId);
  const onboarding = onboardingRaw ? deriveOnboarding(onboardingRaw) : null;

  // Ancre temporelle stable au montage (impure au render sinon, cf react-hooks/purity).
  const [nowMs] = useState(() => Date.now());
  const list = assignments ?? [];
  // On attend assignments ET onboarding : sinon « Tout est à jour » clignote
  // avant que l'état d'onboarding soit connu.
  const loaded = assignments !== undefined && onboarding !== null;
  const showChecklist = onboarding?.applicable === true && !onboarding.complete;
  const fullyManaged = onboarding?.fullyManaged === true;
  // Moment de la journée CHEZ ELLE : son fuseau est servi sur ses missions.
  const dayPart = dayPartAt(
    nowMs,
    list.find((a) => a.creatorTimezone)?.creatorTimezone ?? null,
  );

  const action = loaded
    ? nextCreatorAction({
        rows: list,
        now: nowMs,
        warmupDue,
        onboardingPending: showChecklist,
        dayPart,
      })
    : null;
  const heroId = action && "row" in action ? action.row._id : null;
  const day = loaded
    ? homeDay({
        rows: list,
        now: nowMs,
        heroId,
        warmupDue,
        onboardingPending: showChecklist,
      })
    : null;
  // Warmup dû mais pas sur la carte (une mission plus pressée y est) : c'est
  // une tâche du jour, elle a sa ligne.
  const warmupLine =
    warmupDue > 0 && action?.kind !== "warmup" && !showChecklist ? warmupDue : 0;

  const today = new Intl.DateTimeFormat(loc, {
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(nowMs);

  return (
    <div className="mx-auto max-w-5xl space-y-7">
      <header className="space-y-1">
        <p className="text-sm font-semibold text-slate-500 first-letter:uppercase">{today}</p>
        <h1 className="text-[30px] leading-tight font-bold tracking-tight text-slate-900">
          {name ? t("dashboard.greetingNamed", { name }) : t("dashboard.greeting")}
        </h1>
      </header>

      <PaymentInfoNudge projectId={projectId} />

      {!loaded || action === null || day === null ? (
        <HomeSkeleton />
      ) : (
        <div className="grid gap-7 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] lg:items-start">
          <div className="min-w-0 space-y-7">
            {action.kind === "onboarding" ? (
              onboarding && <OnboardingChecklist onb={onboarding} base={base} />
            ) : day.kind === "done" ? (
              <DayDone published={day.published} sent={day.sent} />
            ) : action.kind === "allClear" ? (
              <AllClear />
            ) : (
              <NextActionCard action={action} base={base} now={nowMs} />
            )}

            {fullyManaged && <ManagedByTeamNotice />}

            {day.kind === "day" ? (
              (day.lines.length > 0 || warmupLine > 0) && (
                <DayLines
                  testId="home-today"
                  title={t("missions.group.today")}
                  lines={day.lines}
                  warmup={warmupLine}
                  base={base}
                  now={nowMs}
                />
              )
            ) : (
              day.tomorrow.length > 0 && (
                <DayLines
                  testId="home-tomorrow"
                  title={t("missions.group.tomorrow")}
                  lines={day.tomorrow.map((row) => ({ row, late: false }))}
                  warmup={0}
                  base={base}
                  now={nowMs}
                />
              )
            )}

            {/* Défi : une opportunité, sous la journée — jamais au-dessus. */}
            <ChallengeBanner />

            {!isDesktop && argent && <CycleLine />}
          </div>

          {/* Vues d'hier et série ne sont pas de l'argent : visibles en
              observation. Gains et classement restent derrière le droit. */}
          {isDesktop && (
            <aside className="min-w-0 space-y-6">
              <ViewsPulseCard />
              {argent && <CycleGainsCard />}
              <StreakCard />
              {argent && <RankCard variant="window" />}
            </aside>
          )}
        </div>
      )}
    </div>
  );
}

type RowAction = Extract<NextAction<CreatorAssignment>, { row: CreatorAssignment }>;

/**
 * Le jour d'une mission, dit court et relatif À ELLE : « hier », « aujourd'hui »,
 * « demain », sinon « sam. 5 ». Le jour prévu est une étiquette Paris lue dans
 * son fuseau (cf isPlannedToday), comme la carte et la liste.
 */
function useMissionDay() {
  const t = useTranslations("portal.home.when");
  const loc = useIntlLocale();
  return (a: CreatorAssignment, now: number): string | null => {
    if (a.postDate == null) return null;
    const tz = a.creatorTimezone ?? null;
    if (isPlannedToday(a.postDate, now - DAY_MS, tz)) return t("yesterday");
    if (isPlannedToday(a.postDate, now, tz)) return t("today");
    if (isPlannedToday(a.postDate, now + DAY_MS, tz)) return t("tomorrow");
    return formatPlannedDay(a.postDate, loc, { weekday: "short", day: "numeric" });
  };
}

/** L'étape dite à la créatrice — « À tourner et publier » quand rien n'est validé. */
function useStepLabel() {
  const t = useTranslations("portal");
  return (a: CreatorAssignment): { step: CreatorStep | null; label: string } => {
    const step = creatorStep(a.status as AssignmentStatus);
    if (step === "publish" && a.reviewSkippedFrom !== undefined) {
      return { step, label: t("home.pill.shootAndPublish") };
    }
    return { step, label: step ? t(`missions.step.${step}`) : "" };
  };
}

/**
 * LA GRANDE CARTE (maquette A1) — l'étape et son moment en pastille, le hook en
 * titre, « Parlé · TikTok et Instagram », un bouton. Rien d'autre, sauf le
 * retour de l'équipe sur une vidéo à refaire : c'est ce qu'elle doit corriger.
 */
function NextActionCard({
  action,
  base,
  now,
}: {
  action: Exclude<NextAction<CreatorAssignment>, { kind: "onboarding" } | { kind: "allClear" }>;
  base: string;
  now: number;
}) {
  const t = useTranslations("portal");
  const loc = useIntlLocale();
  const title = useMissionTitle();
  const dayOf = useMissionDay();
  const stepOf = useStepLabel();

  if (action.kind === "warmup" || action.kind === "waiting") {
    const warmup = action.kind === "warmup";
    return (
      <section
        data-testid="home-next-action"
        data-kind={action.kind}
        aria-label={t("home.nowLabel")}
        className="space-y-3.5 rounded-[20px] border border-slate-200 bg-white p-5"
      >
        {!warmup && (
          <span
            className={cn(
              "inline-flex h-[26px] items-center rounded-full px-2.5 text-[13px] font-semibold",
              CREATOR_STEP_PILL.review,
            )}
          >
            {t("missions.step.review")}
          </span>
        )}
        <h2 className="text-[22px] leading-tight font-bold tracking-tight text-slate-900">
          {warmup
            ? t("home.kind.warmupTitle", { count: action.count })
            : t("home.kind.waitingTitle", { count: action.count })}
        </h2>
        <p className="text-[15px] leading-relaxed text-slate-700">
          {warmup ? t("dashboard.warmup.description") : t("home.kind.waitingHint")}
        </p>
        <Link
          href={portalHref(base, warmup ? "/comptes" : "/missions")}
          className="flex h-14 items-center justify-center gap-2.5 rounded-[14px] bg-primary text-[19px] font-bold text-primary-foreground transition-colors hover:bg-primary/90"
        >
          {warmup ? t("home.cta.warmup") : t("home.cta.missions")}
          <ArrowRightIcon aria-hidden className="size-5" />
        </Link>
      </section>
    );
  }

  const a = (action as RowAction).row;
  const { step, label } = stepOf(a);
  const dayLabel = dayOf(a, now);
  // Fin du créneau, à l'heure de SA langue (« 23h », « 11pm ») : c'est elle qui
  // presse le soir.
  const windowEnd = postWindowBoundsFor(a.postWindow, loc)?.end ?? null;
  const late = action.kind === "catchup";
  const pill = late
    ? t("home.pill.late", { step: label, day: dayLabel ?? "" })
    : action.kind === "publishToday" && windowEnd !== null
      ? t("home.pill.before", { step: label, time: windowEnd })
      : dayLabel !== null
        ? t("home.pill.planned", { step: label, day: dayLabel })
        : step === "shoot"
          ? t("home.pill.due", { step: label, date: formatMissionDate(a.dueDate, loc) })
          : label;
  const red = late || step === "redo";
  const meta = [
    a.speech ? t(`mission.speech.${a.speech}`) : null,
    a.targets.length > 0
      ? new Intl.ListFormat(loc, { type: "conjunction" }).format(a.targets.map((x) => x.platform))
      : null,
  ].filter((x): x is string => x !== null);
  const cta =
    step === "publish"
      ? t("home.cta.publish")
      : step === "shoot"
        ? t("home.cta.shoot")
        : step === "redo"
          ? t("home.cta.redo")
          : t("home.cta.open");
  const href = portalHref(base, `/assignments/${a._id}`);

  return (
    <section
      data-testid="home-next-action"
      data-kind={action.kind}
      aria-label={t("home.nowLabel")}
      className="space-y-3.5 rounded-[20px] border border-slate-200 bg-white p-5"
    >
      <span
        data-testid="home-next-pill"
        className={cn(
          "inline-flex h-[26px] items-center rounded-full px-2.5 text-[13px] font-semibold whitespace-nowrap",
          red ? "bg-red-50 text-red-700" : step ? CREATOR_STEP_PILL[step] : "bg-slate-100 text-slate-700",
        )}
      >
        {pill}
      </span>
      <h2 className="text-[22px] leading-tight font-bold tracking-tight text-slate-900">
        {/* Le titre nomme la mission : il y mène, comme une ligne de liste. */}
        <Link href={href} prefetch={false} className="hover:underline">
          {title(a)}
        </Link>
      </h2>
      {meta.length > 0 && <p className="text-[15px] text-slate-700">{meta.join(" · ")}</p>}
      {action.kind === "redo" && a.videoReviewFeedback && (
        <p className="rounded-xl border border-red-200 bg-red-50 p-3 text-[15px] leading-relaxed text-red-800">
          {a.videoReviewFeedback}
        </p>
      )}
      <Link
        href={href}
        prefetch={false}
        className="flex h-14 items-center justify-center gap-2.5 rounded-[14px] bg-primary text-[19px] font-bold text-primary-foreground transition-colors hover:bg-primary/90"
      >
        {cta}
        <ArrowRightIcon aria-hidden className="size-5" />
      </Link>
    </section>
  );
}

/** Couleur du libellé d'étape d'une ligne fine (texte seul, pas de pastille). */
const LINE_STEP_TEXT: Record<CreatorStep, string> = {
  shoot: "text-slate-700",
  review: "text-indigo-800",
  redo: "text-red-700",
  publish: "text-orange-700",
  published: "text-emerald-700",
  paid: "text-emerald-700",
};

/**
 * LE RESTE DE LA JOURNÉE (ou de demain), en lignes fines : le hook, l'étape en
 * couleur, un chevron. Un retard dit son jour, en rouge.
 */
function DayLines({
  testId,
  title,
  lines,
  warmup,
  base,
  now,
}: {
  testId: string;
  title: string;
  lines: HomeLine<CreatorAssignment>[];
  /** Checks de chauffe dus aujourd'hui hors de la carte (0 = pas de ligne). */
  warmup: number;
  base: string;
  now: number;
}) {
  const t = useTranslations("portal");
  const missionTitle = useMissionTitle();
  const dayOf = useMissionDay();
  const stepOf = useStepLabel();
  const items: { key: string; href: string; title: string; label: string; tone: string }[] = [];
  if (warmup > 0) {
    items.push({
      key: "warmup",
      href: portalHref(base, "/comptes"),
      title: t("home.kind.warmupTitle", { count: warmup }),
      label: t("home.when.today"),
      tone: "text-amber-700",
    });
  }
  for (const { row, late } of lines) {
    const { step, label } = stepOf(row);
    items.push({
      key: row._id,
      href: portalHref(base, `/assignments/${row._id}`),
      title: missionTitle(row),
      label: late ? t("home.pill.late", { step: label, day: dayOf(row, now) ?? "" }) : label,
      tone: late ? "text-red-700" : step ? LINE_STEP_TEXT[step] : "text-slate-700",
    });
  }

  return (
    <section data-testid={testId} className="space-y-2.5">
      <h2 className="text-[15px] font-semibold text-slate-700">{title}</h2>
      <ul className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
        {items.map((it, i) => (
          <li key={it.key}>
            {i > 0 && <div aria-hidden className="mx-4 h-px bg-slate-200" />}
            <Link
              href={it.href}
              prefetch={false}
              className="flex items-center gap-3 px-4 py-3.5 transition-colors hover:bg-slate-50"
            >
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate text-base font-semibold text-slate-900">{it.title}</span>
                <span className={cn("text-sm font-semibold", it.tone)}>{it.label}</span>
              </span>
              <ChevronRightIcon aria-hidden className="size-[18px] shrink-0 text-slate-500" />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * JOURNÉE BOUCLÉE (maquette A2) — tout le prévu du jour est en ligne ou chez
 * l'équipe. Le compte en toutes lettres : « Deux vidéos publiées, une envoyée à
 * l'équipe ».
 */
function DayDone({ published, sent }: { published: number; sent: number }) {
  const t = useTranslations("portal.home.done");
  return (
    <section
      data-testid="home-day-done"
      className="flex flex-col items-center gap-3 rounded-[20px] border border-slate-200 bg-white px-5 py-7 text-center"
    >
      <span className="flex size-16 items-center justify-center rounded-full bg-emerald-50">
        <CheckIcon aria-hidden className="size-8 text-emerald-700" strokeWidth={2.4} />
      </span>
      <h2 className="mt-2 text-[28px] leading-tight font-bold tracking-tight text-slate-900">
        {t("title")}
      </h2>
      <p className="text-base leading-relaxed text-slate-700">
        {published > 0 && sent > 0 ? (
          <>
            {t("published", { count: published })},
            <br />
            {t("sentAfter", { count: sent })}.
          </>
        ) : published > 0 ? (
          <>{t("published", { count: published })}.</>
        ) : (
          <>{t("sentOnly", { count: sent })}.</>
        )}
      </p>
    </section>
  );
}

/**
 * L'ARGENT EN UNE LIGNE (téléphone) — « Ce cycle · 80 € · 3e sur 14 », vers
 * Gains. Mêmes sources que la carte de l'ordinateur : le cycle J+30 en cours
 * (`useMyPayments`) et le classement du projet. Pas encore classée : le montant
 * seul, aucune place inventée.
 */
function CycleLine() {
  const t = useTranslations("portal.home");
  const loc = useIntlLocale();
  const { current } = useCreatorProject();
  const base = usePortalBase();
  const payments = useMyPayments(current.projectId);
  const board = useProjectLeaderboard(current.projectId);
  const [now] = useState(() => Date.now());
  if (payments === undefined) return null;
  const cycle =
    payments.find((p) => now >= p.cycleStart && now < p.cycleEnd) ?? payments[0] ?? null;
  const due = cycle?.totalDue ?? 0;
  const w = board ? leaderboardWindow(board, 1) : null;
  return (
    <Link
      href={portalHref(base, "/gains")}
      data-testid="cycle-gains-card"
      className="flex items-center gap-2.5 border-t border-slate-200 pt-4 text-slate-900"
    >
      <span className="flex-1 text-[15px] font-semibold text-slate-700">{t("gainsTitle")}</span>
      <span className="text-[17px] font-bold tabular-nums">
        <span data-testid="dashboard-due">{formatMoney(due, current.payCurrency, loc)}</span>
        {w && (
          <span data-testid="rank-place">
            {" · "}
            {t("rank.place", { rank: w.me.rank, total: w.total })}
          </span>
        )}
      </span>
      <ChevronRightIcon aria-hidden className="size-[18px] shrink-0 text-slate-500" />
    </Link>
  );
}

/**
 * Checklist d'ONBOARDING (Snytch) — tant que le compte n'est pas activé, c'est
 * elle, la prochaine action : on guide au lieu d'afficher un faux « à jour ».
 */
function OnboardingChecklist({
  onb,
  base,
}: {
  onb: OnboardingDerived;
  base: string;
}) {
  const t = useTranslations("portal");
  const s = onb.steps;
  const best = onb.best;
  const comptesHref = portalHref(base, "/comptes");
  return (
    <section
      data-testid="onboarding-checklist"
      className="space-y-4 rounded-xl border border-primary/25 bg-white p-4 sm:p-5"
    >
      <div className="space-y-1">
        <p className="text-xs font-semibold uppercase tracking-wider text-primary">
          {t("home.nextAction")}
        </p>
        <h2 className="text-lg font-bold tracking-tight text-slate-900 sm:text-xl">
          {t("dashboard.onboardTitle")}
        </h2>
        <p className="text-sm text-slate-600">{t("dashboard.onboardBody")}</p>
      </div>
      <div className="space-y-3">
        <ChecklistRow
          testId="step-declare"
          state={s.declare}
          title={t("dashboard.step.declare.title")}
          detail={
            onb.hasDeclaredAccount
              ? t("dashboard.step.declare.done")
              : t("dashboard.step.declare.todo")
          }
          cta={
            onb.hasDeclaredAccount
              ? undefined
              : { href: comptesHref, label: t("dashboard.step.declare.cta") }
          }
        />
        <ChecklistRow
          testId="step-warmup"
          state={s.warmup}
          title={t("dashboard.step.warmup.title")}
          detail={
            s.warmup === "done"
              ? t("dashboard.step.warmup.done")
              : best
                ? t("dashboard.step.warmup.progress", { done: best.checksDone, target: best.targetDays })
                : t("dashboard.step.warmup.locked")
          }
          cta={
            best?.dueToday
              ? { href: comptesHref, label: t("dashboard.step.warmup.cta") }
              : undefined
          }
        />
        {s.bio !== "na" && (
          <ChecklistRow
            testId="step-bio"
            state={s.bio}
            title={t("dashboard.step.bio.title")}
            detail={
              s.bio === "todo"
                ? t("dashboard.step.bio.todo")
                : t("dashboard.step.bio.done")
            }
            cta={
              s.bio === "todo"
                ? { href: comptesHref, label: t("dashboard.step.bio.cta") }
                : undefined
            }
          />
        )}
        {s.validation === "pending" ? (
          <div
            data-testid="awaiting-validation"
            className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3"
          >
            <ClockIcon className="size-5 shrink-0 text-amber-600" />
            <div className="min-w-0 space-y-0.5">
              <p className="text-sm font-medium text-amber-900">{t("dashboard.pendingTitle")}</p>
              <p className="text-sm text-amber-800">{t("dashboard.pendingBody")}</p>
            </div>
          </div>
        ) : (
          <ChecklistRow
            testId="step-validation"
            state={s.validation}
            title={t("dashboard.step.validation.title")}
            detail={
              s.validation === "done"
                ? t("dashboard.step.validation.done")
                : t("dashboard.step.validation.todo")
            }
          />
        )}
      </div>
    </section>
  );
}

const STEP_ICON: Record<StepState, { Icon: LucideIcon; className: string }> = {
  done: { Icon: CircleCheckIcon, className: "text-emerald-500" },
  in_progress: { Icon: CircleDashedIcon, className: "text-amber-500" },
  todo: { Icon: CircleDashedIcon, className: "text-primary" },
  pending: { Icon: ClockIcon, className: "text-amber-500" },
  upcoming: { Icon: CircleIcon, className: "text-slate-300" },
  na: { Icon: CircleIcon, className: "text-slate-300" },
};

/** Ligne de checklist : icône d'état + titre + détail + CTA optionnel. */
function ChecklistRow({
  testId,
  state,
  title,
  detail,
  cta,
}: {
  testId: string;
  state: StepState;
  title: string;
  detail?: string;
  cta?: { href: string; label: string };
}) {
  const { Icon, className } = STEP_ICON[state];
  const muted = state === "upcoming" || state === "na";
  return (
    <div data-testid={testId} data-state={state} className="flex items-start gap-3">
      <Icon className={cn("mt-0.5 size-5 shrink-0", className)} />
      <div className="min-w-0 flex-1 space-y-1">
        <p className={cn("text-sm font-medium", muted ? "text-slate-400" : "text-slate-900")}>
          {title}
        </p>
        {detail && (
          <p className={cn("text-xs", muted ? "text-slate-400" : "text-slate-500")}>{detail}</p>
        )}
        {cta && (
          <Link
            href={cta.href}
            className="inline-flex h-11 items-center gap-1.5 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90"
          >
            {cta.label}
            <ArrowRightIcon className="size-3.5" />
          </Link>
        )}
      </div>
    </div>
  );
}

/** Créatrice « full gérée » : rien à configurer, l'équipe tient ses comptes. */
function ManagedByTeamNotice() {
  const t = useTranslations("portal");
  return (
    <div
      data-testid="managed-by-team-notice"
      className="flex items-start gap-3 rounded-xl border border-slate-200 bg-white p-4"
    >
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-500">
        <UsersIcon className="size-5" />
      </span>
      <div className="min-w-0 space-y-0.5">
        <p className="text-sm font-semibold text-slate-900">{t("dashboard.teamManagesTitle")}</p>
        <p className="text-sm text-slate-500">{t("dashboard.teamManagesBody")}</p>
      </div>
    </div>
  );
}

/**
 * Rien à faire, dans aucune catégorie — de la même famille que « Journée
 * bouclée » (maquette A2) : un rond, un titre, une phrase.
 */
function AllClear() {
  const t = useTranslations("portal");
  return (
    <section
      data-testid="all-clear"
      className="flex flex-col items-center gap-3 rounded-[20px] border border-slate-200 bg-white px-5 py-7 text-center"
    >
      <span className="flex size-16 items-center justify-center rounded-full bg-emerald-50">
        <CheckIcon aria-hidden className="size-8 text-emerald-700" strokeWidth={2.4} />
      </span>
      <h2 className="mt-2 text-[28px] leading-tight font-bold tracking-tight text-slate-900">
        {t("dashboard.allClearTitle")}
      </h2>
      <p className="text-base leading-relaxed text-slate-700">{t("dashboard.allClearBody")}</p>
    </section>
  );
}
