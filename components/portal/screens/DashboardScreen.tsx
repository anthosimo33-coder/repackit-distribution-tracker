"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { useCreatorProject } from "@/components/portal/CreatorProjectProvider";
import { PaymentInfoNudge } from "@/components/portal/PaymentInfoNudge";
import { ChallengeBanner } from "@/components/portal/ChallengeBanner";
import {
  useMyAssignments,
  useWarmupDue,
  useArgentObservable,
  useMyPayments,
  useMyProfile,
  useProjectLeaderboard,
  useWelcomeState,
} from "@/components/portal/creator-data";
import { usePortalBase, useReadOnly } from "@/components/portal/ViewAsContext";
import {
  formatMissionDate,
  type CreatorAssignment,
} from "@/components/portal/MissionListItem";
import { useMissionTitle } from "@/components/portal/MissionTitle";
import { WelcomeList, WelcomeReady } from "@/components/portal/WelcomeSteps";
import { HomeAside } from "@/components/portal/HomeAside";
import { portalHref } from "@/lib/view-as";
import type { AssignmentStatus } from "@/lib/assignment-status";
import { formatPlannedDay, isPlannedToday } from "@/lib/calendar-status";
import { postWindowBoundsFor } from "@/convex/postWindow";
import { nextCreatorAction, type NextAction } from "@/lib/creator-next-action";
import { homeDay, homeNext, type HomeLine } from "@/lib/creator-home";
import {
  CREATOR_STEP_PILL,
  creatorStep,
  type CreatorStep,
} from "@/lib/creator-mission-step";
import { needsPaymentInfo } from "@/lib/creator-payment";
import { welcomeState, type Welcome } from "@/lib/creator-welcome";
import { leaderboardWindow } from "@/lib/leaderboard-window";
import { formatMoney } from "@/lib/format-rate";
import { HomeSkeleton } from "@/components/portal/skeletons";
import { useIsDesktop } from "@/components/portal/use-is-desktop";
import { dayPartAt } from "@/lib/day-part";
import { ArrowRightIcon, CheckIcon, ChevronRightIcon, UsersIcon } from "lucide-react";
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
 *
 * PREMIERS PAS (axe 8, choix A) : sans aucune mission, l'accueil est la liste
 * de bienvenue en trois étapes (compte, coordonnées, guide), puis « Tout est
 * prêt » (`lib/creator-welcome`, `WelcomeSteps`). Avec des missions, la liste ne
 * revient qu'en régime strict, quand son compte ne peut plus en recevoir — à la
 * place de la grande carte, comme l'ancienne checklist d'onboarding.
 *
 * ORDINATEUR (axe 7, choix A) : deux colonnes. À gauche la grande carte en
 * grand (deux boutons : publier, voir la fiche) et « Ta journée » — les lignes
 * du jour, puis « Ensuite », les prochaines missions (`homeNext`). À droite le
 * cycle, la semaine et le classement (`HomeAside`). Le téléphone ne change pas.
 *
 * Restent, parce qu'ils ne s'affichent que quand ils servent : la demande de
 * coordonnées de paiement (sans elles, pas de virement), le défi en cours (sa
 * seule entrée dans l'espace) et la note « l'équipe gère tes comptes ».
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
  const readOnly = useReadOnly();
  const argent = useArgentObservable();
  // Deux dispositions : les deux colonnes n'existent que sur ordinateur.
  const isDesktop = useIsDesktop();

  const assignments = useMyAssignments(projectId);
  const warmupDue = useWarmupDue(projectId) ?? 0;
  const welcomeRaw = useWelcomeState(projectId);
  const profile = useMyProfile(projectId);

  // Ancre temporelle stable au montage (impure au render sinon, cf react-hooks/purity).
  const [nowMs] = useState(() => Date.now());
  const list = assignments ?? [];
  // On attend missions, premiers pas ET fiche : sinon « Tout est à jour » ou la
  // liste de bienvenue clignotent avant que son état soit connu.
  const loaded = assignments !== undefined && welcomeRaw !== undefined && profile !== undefined;
  const welcome: Welcome | null =
    loaded && welcomeRaw
      ? welcomeState({
          state: welcomeRaw,
          needsPayment: needsPaymentInfo(profile),
          hasMissions: list.length > 0,
        })
      : null;
  const showChecklist = welcome?.show === "list";
  const fullyManaged = welcomeRaw?.fullyManaged === true;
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
  const todayLines = day?.kind === "day" ? day.lines : [];
  // « Ensuite » (ordinateur) : les prochaines missions, sans redire la carte
  // ni les lignes du jour.
  const next =
    isDesktop && loaded
      ? homeNext({
          rows: list,
          now: nowMs,
          exclude: new Set([...(heroId ? [heroId] : []), ...todayLines.map((l) => l.row._id)]),
        })
      : [];

  // PREMIERS PAS : sans mission, la liste (ou « Tout est prêt ») EST l'accueil.
  // Le défi reste dessous : invitée à un défi avant sa première mission, c'est
  // sa seule entrée vers lui (e2e/defis-bloc-createur).
  if (welcome && welcome.show !== null && list.length === 0) {
    return (
      <div className="mx-auto max-w-5xl space-y-7 lg:space-y-9">
        {welcome.show === "ready" ? (
          <WelcomeReady welcome={welcome} projectId={projectId} />
        ) : (
          <WelcomeList
            welcome={welcome}
            name={name}
            projectId={projectId}
            base={base}
            readOnly={readOnly}
          />
        )}
        <ChallengeBanner />
      </div>
    );
  }

  const today = new Intl.DateTimeFormat(loc, {
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(nowMs);

  const hero =
    action === null || day === null ? null : action.kind === "onboarding" ? (
      welcome && (
        <WelcomeList
          welcome={welcome}
          name={name}
          projectId={projectId}
          base={base}
          readOnly={readOnly}
          variant="card"
        />
      )
    ) : day.kind === "done" ? (
      <DayDone published={day.published} sent={day.sent} />
    ) : action.kind === "allClear" ? (
      <AllClear />
    ) : (
      <NextActionCard action={action} base={base} now={nowMs} large={isDesktop} />
    );

  return (
    <div className="mx-auto max-w-5xl space-y-7 lg:space-y-9">
      <header className="space-y-1 lg:space-y-2">
        <p className="text-sm font-semibold text-slate-500 first-letter:uppercase lg:text-[15px] lg:font-medium">
          {today}
        </p>
        <h1 className="text-[30px] leading-tight font-bold tracking-tight text-slate-900 lg:text-5xl lg:leading-[1.05]">
          {name ? t("dashboard.greetingNamed", { name }) : t("dashboard.greeting")}
        </h1>
      </header>

      {/* La liste de bienvenue porte déjà l'étape « coordonnées de paiement ». */}
      {!showChecklist && <PaymentInfoNudge projectId={projectId} />}

      {!loaded || action === null || day === null ? (
        <HomeSkeleton />
      ) : isDesktop ? (
        <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)] items-start gap-6">
          <div className="min-w-0 space-y-10">
            {hero}
            {fullyManaged && <ManagedByTeamNotice />}
            <DeskDay today={todayLines} warmup={warmupLine} next={next} base={base} now={nowMs} />
            {/* Défi : une opportunité, sous la journée — jamais au-dessus. */}
            <ChallengeBanner />
          </div>
          <HomeAside />
        </div>
      ) : (
        <div className="min-w-0 space-y-7">
          {hero}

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

          {argent && <CycleLine />}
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
  large = false,
}: {
  action: Exclude<NextAction<CreatorAssignment>, { kind: "onboarding" } | { kind: "allClear" }>;
  base: string;
  now: number;
  /**
   * Ordinateur (axe 7, maquette A) : l'étape en capitales de couleur, le hook
   * en 32 px, parlé et plateformes en pastilles grises, deux boutons — publier
   * (droit aux liens, `#publier`) et voir la fiche.
   */
  large?: boolean;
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
        className="space-y-3.5 rounded-[20px] border border-slate-200 bg-white p-5 lg:space-y-4 lg:p-8"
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
        <h2 className="text-[22px] leading-tight font-bold tracking-tight text-slate-900 lg:text-[32px]">
          {warmup
            ? t("home.kind.warmupTitle", { count: action.count })
            : t("home.kind.waitingTitle", { count: action.count })}
        </h2>
        <p className="text-[15px] leading-relaxed text-slate-700">
          {warmup ? t("dashboard.warmup.description") : t("home.kind.waitingHint")}
        </p>
        <Link
          href={portalHref(base, warmup ? "/comptes" : "/missions")}
          className="flex h-14 items-center justify-center gap-2.5 rounded-[14px] bg-primary text-[19px] font-bold text-primary-foreground transition-colors hover:bg-primary/90 lg:inline-flex lg:px-8"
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

  if (large) {
    return (
      <section
        data-testid="home-next-action"
        data-kind={action.kind}
        aria-label={t("home.nowLabel")}
        className="space-y-5 rounded-[24px] border border-[#e7e7ea] bg-white p-8"
      >
        <p
          data-testid="home-next-pill"
          className={cn(
            "text-[13px] font-bold tracking-wide uppercase",
            red ? "text-red-700" : step ? LINE_STEP_TEXT[step] : "text-slate-700",
          )}
        >
          {pill}
        </p>
        <h2 className="text-[32px] leading-[1.15] font-bold tracking-tight text-slate-900">
          <Link href={href} prefetch={false} className="hover:underline">
            {title(a)}
          </Link>
        </h2>
        {(a.speech || a.targets.length > 0) && (
          <div className="flex flex-wrap gap-2">
            {a.speech && <GreyPill>{t(`mission.speech.${a.speech}`)}</GreyPill>}
            {a.targets.length > 0 && (
              <GreyPill>{a.targets.map((x) => x.platform).join(" + ")}</GreyPill>
            )}
          </div>
        )}
        {action.kind === "redo" && a.videoReviewFeedback && (
          <p className="rounded-xl border border-red-200 bg-red-50 p-4 text-base leading-relaxed text-red-800">
            {a.videoReviewFeedback}
          </p>
        )}
        <div className="flex flex-wrap gap-3 pt-1">
          <Link
            href={step === "publish" ? `${href}#publier` : href}
            prefetch={false}
            className="inline-flex h-14 items-center justify-center rounded-[14px] bg-primary px-8 text-[19px] font-bold text-primary-foreground transition-colors hover:bg-primary/90"
          >
            {cta}
          </Link>
          {/* Le bouton principal ouvre déjà la fiche, sauf pour publier. */}
          {step === "publish" && (
            <Link
              href={href}
              prefetch={false}
              className="inline-flex h-14 items-center justify-center rounded-[14px] border border-[#d4d4d8] bg-white px-6 text-[17px] font-semibold text-slate-900 transition-colors hover:bg-slate-50"
            >
              {t("home.desk.seeMission")}
            </Link>
          )}
        </div>
      </section>
    );
  }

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

function GreyPill({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex h-7 items-center rounded-full bg-[#f1f1f3] px-3 text-[13px] font-semibold text-slate-700">
      {children}
    </span>
  );
}

/**
 * TA JOURNÉE (ordinateur, axe 7, maquette A) — les lignes du jour (un retard
 * dit « Prévue hier » et porte « À rattraper »), puis « Ensuite » : les
 * prochaines missions, avec leur jour. Chaque ligne : le hook, le jour et
 * « parlé / muet », l'étape en pastille.
 */
function DeskDay({
  today,
  warmup,
  next,
  base,
  now,
}: {
  today: HomeLine<CreatorAssignment>[];
  warmup: number;
  next: CreatorAssignment[];
  base: string;
  now: number;
}) {
  const t = useTranslations("portal");
  const loc = useIntlLocale();
  const missionTitle = useMissionTitle();
  const dayOf = useMissionDay();
  const stepOf = useStepLabel();
  if (today.length === 0 && warmup === 0 && next.length === 0) return null;

  type Row = {
    key: string;
    href: string;
    title: string;
    sub: string;
    pill: { label: string; tone: string } | null;
  };
  // « Aujourd'hui · Parlé », « Sam. 5 déc. » : la majuscule est dans le texte
  // (lu tel quel par un lecteur d'écran), pas seulement à l'affichage.
  const sub = (day: string | null, a: CreatorAssignment) => {
    const s = [day, a.speech ? t(`mission.speech.${a.speech}`) : null].filter(Boolean).join(" · ");
    return s.charAt(0).toLocaleUpperCase(loc) + s.slice(1);
  };
  const pillOf = (a: CreatorAssignment, late: boolean) => {
    if (late) return { label: t("home.desk.catchUp"), tone: "bg-red-50 text-red-700" };
    const { step, label } = stepOf(a);
    return step ? { label, tone: CREATOR_STEP_PILL[step] } : null;
  };

  const todayRows: Row[] = [];
  if (warmup > 0) {
    todayRows.push({
      key: "warmup",
      href: portalHref(base, "/comptes"),
      title: t("home.kind.warmupTitle", { count: warmup }),
      sub: t("home.when.today"),
      pill: null,
    });
  }
  for (const { row, late } of today) {
    const day = dayOf(row, now);
    todayRows.push({
      key: row._id,
      href: portalHref(base, `/assignments/${row._id}`),
      title: missionTitle(row),
      sub: sub(late && day ? t("home.desk.plannedOn", { day }) : day, row),
      pill: pillOf(row, late),
    });
  }
  const nextRows: Row[] = next.map((row) => ({
    key: row._id,
    href: portalHref(base, `/assignments/${row._id}`),
    title: missionTitle(row),
    sub: sub(
      row.postDate != null
        ? formatPlannedDay(row.postDate, loc, { weekday: "short", day: "numeric", month: "short" })
        : null,
      row,
    ),
    pill: pillOf(row, false),
  }));

  const rows = (items: Row[]) =>
    items.map((it, i) => (
      <li key={it.key} className={cn(i > 0 && "border-t border-[#ececef]")}>
        <Link
          href={it.href}
          prefetch={false}
          className="flex items-center gap-4 px-6 py-4 transition-colors hover:bg-slate-50"
        >
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="truncate text-[17px] font-semibold text-slate-900">{it.title}</span>
            <span className="text-[15px] text-slate-500">{it.sub}</span>
          </span>
          {it.pill && (
            <span
              className={cn(
                "inline-flex h-7 shrink-0 items-center rounded-full px-2.5 text-[13px] font-semibold whitespace-nowrap",
                it.pill.tone,
              )}
            >
              {it.pill.label}
            </span>
          )}
        </Link>
      </li>
    ));

  return (
    <section data-testid="home-day" className="space-y-3">
      <h2 className="text-[22px] font-bold tracking-tight text-slate-900">{t("home.desk.day")}</h2>
      <div className="overflow-hidden rounded-[20px] border border-[#e7e7ea] bg-white">
        {todayRows.length > 0 && <ul data-testid="home-today">{rows(todayRows)}</ul>}
        {nextRows.length > 0 && (
          <div
            data-testid="home-next"
            className={cn(todayRows.length > 0 && "border-t border-[#ececef]")}
          >
            <p className="px-6 pt-5 pb-1 text-[13px] font-semibold tracking-wide text-slate-500 uppercase">
              {t("home.desk.next")}
            </p>
            <ul>{rows(nextRows)}</ul>
          </div>
        )}
      </div>
    </section>
  );
}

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
