"use client";

import { TrophyIcon } from "lucide-react";
import { useCreatorProject } from "@/components/portal/CreatorProjectProvider";
import {
  useArgentObservable,
  useProjectLeaderboard,
} from "@/components/portal/creator-data";
import { Skeleton } from "@/components/ui/skeleton";
import { formatMoney } from "@/lib/format-rate";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { cn } from "@/lib/utils";
import { useTranslations } from "next-intl";

/**
 * CLASSEMENT DU CYCLE (Gains) — le top 5, jamais plus (règle du 04/12/2026).
 *
 * Dans le top 5, sa ligne y est surlignée. Hors du top 5, elle lit sa place dans
 * la pastille (« 12e sur 32 ») et sa propre ligne sous les cinq premières (après
 * un « … » s'il en cache) : aucune autre ligne, ni ses voisines. Le serveur ne lui envoie de
 * toute façon que ça (`boardForCreator`, convex/leaderboardView).
 *
 * Masquée à l'observateur sans le droit « Paiements » : il y lirait les gains de
 * toute l'équipe — et la query view-as n'est de toute façon pas lancée.
 */
function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].charAt(0).toUpperCase();
  return (parts[0].charAt(0) + parts[parts.length - 1].charAt(0)).toUpperCase();
}

export function RankCard() {
  const t = useTranslations("portal");
  const tlb = useTranslations("leaderboard");
  const loc = useIntlLocale();
  const { current } = useCreatorProject();
  const argent = useArgentObservable();
  const board = useProjectLeaderboard(current.projectId);

  if (!argent) return null;
  if (board === undefined) return <Skeleton className="h-56 w-full rounded-xl" />;
  if (board.total === 0) return null;

  const { me } = board;
  // Hors du top 5 : sa ligne seule, sous les cinq premières.
  const meApart = me !== null && !board.top.some((e) => e.isMe) ? me : null;
  const row = (e: (typeof board.top)[number]) => (
    <li
      key={e.creatorId}
      data-testid="rank-row"
      data-me={e.isMe ? "true" : undefined}
      className={cn(
        "flex h-11 items-center gap-2.5 rounded-lg px-2",
        e.isMe && "bg-primary/5 ring-1 ring-inset ring-primary/20",
      )}
    >
      <span
        className={cn(
          "min-w-5 text-sm font-bold tabular-nums",
          e.rank <= 3 ? "text-slate-900" : "text-slate-400",
        )}
      >
        {e.rank}
      </span>
      <span
        aria-hidden
        className={cn(
          "flex size-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold",
          e.isMe ? "bg-primary text-primary-foreground" : "bg-slate-100 text-slate-600",
        )}
      >
        {initialsOf(e.name)}
      </span>
      <span
        className={cn(
          "min-w-0 flex-1 truncate text-sm",
          e.isMe ? "font-semibold text-slate-900" : "font-medium text-slate-700",
        )}
      >
        {e.isMe ? tlb("me") : e.name}
      </span>
      <span
        className={cn(
          "shrink-0 text-sm font-semibold tabular-nums",
          e.isMe ? "text-primary" : "text-slate-900",
        )}
      >
        {formatMoney(e.totalDue, e.currency ?? current.payCurrency, loc)}
      </span>
    </li>
  );

  return (
    <section
      data-testid="rank-card"
      className="rounded-xl border border-slate-200 bg-white p-4"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
          <TrophyIcon className="size-[18px] text-primary" />
          {t("gains.rankingTitle")}
        </h2>
        {me && (
          <span
            data-testid="rank-place"
            className="shrink-0 rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-semibold text-primary"
          >
            {t("home.rank.place", { rank: me.rank, total: board.total })}
          </span>
        )}
      </div>

      {me ? (
        <p className="mt-2 text-sm text-slate-600">
          {me.gapToAhead === null
            ? t("home.rank.first")
            : t("home.rank.gap", {
                amount: formatMoney(me.gapToAhead, current.payCurrency, loc),
              })}
        </p>
      ) : (
        // Pas encore classée : aucune place inventée, une invitation à publier.
        <p className="mt-2 text-sm text-slate-600">{tlb("publishFirst")}</p>
      )}

      <ul className="-mx-2 mt-3 space-y-0.5">
        {board.top.map(row)}
        {meApart && (
          <>
            {/* « … » seulement s'il cache quelqu'un : 6e, elle suit la 5e. */}
            {meApart.rank > board.top.length + 1 && (
              <li aria-hidden data-testid="rank-gap" className="px-2 text-sm leading-6 text-slate-400">
                …
              </li>
            )}
            {row(meApart)}
          </>
        )}
      </ul>
    </section>
  );
}
