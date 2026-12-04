"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useCreatorProject } from "@/components/portal/CreatorProjectProvider";
import {
  useArgentObservable,
  useMyAssignments,
  useMyPayments,
  useMyTerms,
  useMyViewsPulse,
  useProjectLeaderboard,
} from "@/components/portal/creator-data";
import { usePortalBase } from "@/components/portal/ViewAsContext";
import { AnimatedNumber } from "@/components/portal/AnimatedNumber";
import { Skeleton } from "@/components/ui/skeleton";
import { fixeProgress } from "@/lib/creator-gains";
import { weekStrip, type WeekDayState } from "@/lib/creator-week";
import { leaderboardWindow } from "@/lib/leaderboard-window";
import { onTimeStreak } from "@/lib/on-time-streak";
import { formatMoney, formatViews } from "@/lib/format-rate";
import { portalHref } from "@/lib/view-as";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { cn } from "@/lib/utils";
import { useTranslations } from "next-intl";

/**
 * LA COLONNE DE DROITE DE L'ACCUEIL, SUR ORDINATEUR (axe 7 de l'audit du 04/12,
 * choix A) — trois cartes, chacune une question :
 *
 *   1. CE CYCLE : combien, la barre du fixe, la date du versement ;
 *   2. TA SEMAINE : du lundi au dimanche, un point par jour (`lib/creator-week`) ;
 *   3. CLASSEMENT : sa place, les vues d'hier, sa série à l'heure.
 *
 * Mêmes sources que l'écran Gains et les anciennes cartes (rien de recalculé).
 * L'argent (cycle, place) reste derrière le droit « Paiements » en observation ;
 * la semaine, les vues et la série n'en sont pas.
 */
export function HomeAside() {
  const argent = useArgentObservable();
  return (
    <aside className="min-w-0 space-y-6">
      {argent && <CycleCard />}
      <WeekCard />
      <RankCard argent={argent} />
    </aside>
  );
}

const CARD = "rounded-[20px] border border-[#e7e7ea] bg-white p-6";
const LABEL = "text-[13px] font-semibold tracking-wide text-slate-500 uppercase";

/** CE CYCLE (maquette A) : le montant, la barre du fixe, « 12 vidéos … · versé le … ». */
function CycleCard() {
  const t = useTranslations("portal");
  const loc = useIntlLocale();
  const { current } = useCreatorProject();
  const base = usePortalBase();
  const payments = useMyPayments(current.projectId);
  const terms = useMyTerms(current.projectId)?.pricing ?? null;
  const [now] = useState(() => Date.now());
  if (payments === undefined) return <Skeleton className="h-44 w-full rounded-[20px]" />;

  const cycle =
    payments.find((p) => now >= p.cycleStart && now < p.cycleEnd) ?? payments[0] ?? null;
  const due = cycle?.totalDue ?? 0;
  const currency = cycle?.currency ?? current.payCurrency;
  const cancelled = cycle?.status === "cancelled";
  const fixe = cancelled ? null : fixeProgress(cycle?.pricingBreakdown?.perPricing ?? [], terms);
  const payout =
    cycle && !cancelled
      ? t(due > 0 ? "home.desk.paidOn" : "home.desk.nextPayout", {
          date: new Date(cycle.cycleEnd).toLocaleDateString(loc, { day: "numeric", month: "long" }),
        })
      : null;
  const line = [
    fixe && fixe.target > 0 ? t("gains.fixeVideos", { done: fixe.done, target: fixe.target }) : null,
    payout,
  ].filter((x): x is string => x !== null);

  return (
    <section data-testid="cycle-gains-card" className={CARD}>
      {/* Toute la carte mène à Gains, où le cycle est détaillé. */}
      <Link href={portalHref(base, "/gains")} prefetch={false} className="block space-y-4">
        <div className="space-y-2">
          <p className={LABEL}>{t("home.gainsTitle")}</p>
          <AnimatedNumber
            testId="dashboard-due"
            value={due}
            format={(n) => formatMoney(n, currency, loc)}
            className="block text-5xl leading-none font-extrabold tracking-[-0.04em] tabular-nums text-slate-900"
          />
        </div>
        {fixe && fixe.target > 0 && (
          <div aria-hidden className="h-1.5 overflow-hidden rounded-full bg-[#ececef]">
            <div
              className="h-full rounded-full bg-primary"
              style={{ width: `${Math.min(100, Math.round((fixe.done / fixe.target) * 100))}%` }}
            />
          </div>
        )}
        {line.length > 0 && <p className="text-[15px] text-slate-700">{line.join(" · ")}</p>}
      </Link>
    </section>
  );
}

const DOT: Record<WeekDayState, string> = {
  done: "bg-[#067647]",
  missed: "bg-red-700",
  today: "bg-primary",
  planned: "border-[1.5px] border-slate-400",
  none: "",
};

/** TA SEMAINE (maquette A) : la lettre du jour, son numéro, un point. */
function WeekCard() {
  const t = useTranslations("portal.home.desk");
  const loc = useIntlLocale();
  const { current } = useCreatorProject();
  const assignments = useMyAssignments(current.projectId);
  const [now] = useState(() => Date.now());
  const days = useMemo(
    () => (assignments ? weekStrip(assignments, now) : null),
    [assignments, now],
  );
  if (!days) return null;
  // Le jour d'une étiquette « AAAA-MM-JJ », lu en UTC (cf lib/creator-week).
  const at = (key: string) => {
    const [y, m, d] = key.split("-").map(Number);
    return Date.UTC(y, m - 1, d);
  };
  const narrow = new Intl.DateTimeFormat(loc, { weekday: "narrow", timeZone: "UTC" });
  const long = new Intl.DateTimeFormat(loc, { weekday: "long", day: "numeric", timeZone: "UTC" });

  return (
    <section data-testid="home-week" className={CARD}>
      <h2 className={LABEL}>{t("week")}</h2>
      <ol className="mt-5 grid grid-cols-7 gap-1">
        {days.map((d) => (
          <li
            key={d.key}
            data-testid="week-day"
            data-state={d.state}
            aria-label={`${long.format(at(d.key))}, ${t(`weekState.${d.state}`)}`}
            className={cn(
              "flex flex-col items-center gap-1.5 rounded-xl py-2.5",
              d.state === "today" && "bg-[#fff1e8]",
            )}
          >
            <span
              aria-hidden
              className={cn(
                "text-xs font-semibold uppercase",
                d.state === "today" ? "text-primary" : "text-slate-500",
              )}
            >
              {narrow.format(at(d.key))}
            </span>
            <span
              aria-hidden
              className={cn(
                "text-[17px] font-bold tabular-nums",
                d.state === "today" ? "text-primary" : "text-slate-900",
              )}
            >
              {d.day}
            </span>
            <span aria-hidden className={cn("size-[7px] rounded-full", DOT[d.state])} />
          </li>
        ))}
      </ol>
    </section>
  );
}

/**
 * CLASSEMENT (maquette A) : la place en grand, puis deux lignes — les vues
 * d'hier et la série. La série compte des PUBLICATIONS à l'heure d'affilée
 * (`lib/on-time-streak`), montrée à partir de 2 comme la carte d'avant. Sans
 * le droit « Paiements » (observation), pas de place : les deux lignes seules.
 */
function RankCard({ argent }: { argent: boolean }) {
  const t = useTranslations("portal.home.desk");
  const loc = useIntlLocale();
  const { current } = useCreatorProject();
  const board = useProjectLeaderboard(current.projectId);
  const pulse = useMyViewsPulse(current.projectId);
  const assignments = useMyAssignments(current.projectId);
  const [now] = useState(() => Date.now());
  const streak = useMemo(
    () => (assignments ? onTimeStreak(assignments, now) : null),
    [assignments, now],
  );
  const w = argent && board && board.length > 0 ? leaderboardWindow(board, 1) : null;
  const rows: { key: string; testId: string; label: string; value: string }[] = [];
  if (pulse) {
    rows.push({
      key: "views",
      testId: "views-pulse",
      label: t("viewsYesterday"),
      value: `+${formatViews(pulse.views, loc)}`,
    });
  }
  if (streak && streak.current >= 2) {
    rows.push({
      key: "streak",
      testId: "streak-card",
      label: t("streak"),
      value: t("streakValue", { count: streak.current }),
    });
  }
  if (!w && rows.length === 0) return null;

  return (
    <section data-testid="home-rank" className={CARD}>
      {w && (
        <div className="space-y-2">
          <h2 className={LABEL}>{t("rank")}</h2>
          <p data-testid="rank-place" className="flex items-baseline gap-2">
            <span className="text-5xl leading-none font-extrabold tracking-[-0.04em] text-slate-900">
              {t("rankOrdinal", { rank: w.me.rank })}
            </span>
            <span className="text-[17px] font-semibold text-slate-700">
              {t("rankOf", { total: w.total })}
            </span>
          </p>
        </div>
      )}
      {rows.length > 0 && (
        <dl className={cn(w && "mt-5 border-t border-[#ececef]")}>
          {rows.map((r, i) => (
            <div
              key={r.key}
              data-testid={r.testId}
              className={cn(
                "flex items-center justify-between gap-3 py-3.5",
                i > 0 && "border-t border-[#ececef]",
                !w && i === 0 && "pt-0",
                i === rows.length - 1 && "pb-0",
              )}
            >
              <dt className="text-[15px] text-slate-700">{r.label}</dt>
              <dd className="text-[17px] font-bold tabular-nums text-slate-900">{r.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}
