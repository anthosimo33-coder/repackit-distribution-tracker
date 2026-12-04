"use client";

import { ArrowUpRightIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import type { FunctionReturnType } from "convex/server";
import type { api } from "@/convex/_generated/api";
import { Skeleton } from "@/components/ui/skeleton";
import { formatMoney, formatViews } from "@/lib/format-rate";
import { useIntlLocale } from "@/lib/use-intl-locale";

/**
 * UNE VIDÉO PUBLIÉE (axe 4, maquette A3) — ce qu'elle a fait et ce qu'elle a
 * rapporté, en tête de sa fiche : les vues en très gros, le gain, le palier
 * suivant avec sa barre, puis le détail (base, paliers franchis, chaque post et
 * son lien).
 *
 * Les montants viennent de `convex/missionResult` (moteur de paie, rien de
 * recalculé ici). `undefined` = chargement ; `null` = rien à montrer (pas
 * encore en ligne, ou observateur sans le droit « Paiements »).
 */
type Result = NonNullable<FunctionReturnType<typeof api.missionResult.getMyMissionResult>>;

export function MissionResult({
  result,
  currency,
}: {
  result: Result | null | undefined;
  currency: string | null;
}) {
  const t = useTranslations("portal.missionResult");
  const loc = useIntlLocale();
  if (result === undefined) return <Skeleton className="h-56 w-full rounded-2xl" />;
  if (result === null) return null;

  const cur = result.currency ?? currency;
  const money = (n: number) => formatMoney(n, cur, loc);
  const count = (n: number) => new Intl.NumberFormat(loc).format(n);
  const gained = result.base + result.bonus;
  const next = result.next;
  const pct = next ? Math.min(100, Math.round((next.progress / next.views) * 100)) : 0;

  return (
    <div className="space-y-6" data-testid="mission-result">
      <section aria-label={t("aria")}>
        <p
          className="text-[64px] leading-none font-extrabold tracking-tighter tabular-nums text-slate-900"
          data-testid="mission-result-views"
        >
          {result.views === null ? "—" : count(result.views)}
        </p>
        <p className="mt-2 text-[17px] font-medium text-slate-700">
          {result.views === null ? (
            t("viewsPending")
          ) : (
            <>
              {t("viewsWord")} ·{" "}
              <strong className="font-bold text-slate-900">{t("earned", { gain: money(gained) })}</strong>
            </>
          )}
        </p>
      </section>

      {next && (
        <section
          className="space-y-3 rounded-[20px] border border-slate-200 bg-white p-[18px] pb-5"
          data-testid="mission-result-next"
        >
          <div className="flex items-baseline justify-between gap-3">
            <p className="text-base font-bold text-slate-900">
              {t("nextTier", { views: formatViews(next.views, loc) })}
            </p>
            <p className="text-lg font-extrabold tabular-nums text-orange-700">+{money(next.adds)}</p>
          </div>
          <div
            role="progressbar"
            aria-valuenow={pct}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={t("toward", { views: count(next.views) })}
            className="h-2.5 overflow-hidden rounded-full bg-slate-100"
          >
            <div className="h-full rounded-full bg-primary" style={{ width: `${pct}%` }} />
          </div>
          <p className="text-[15px] text-slate-700">
            {t("toGo", { views: count(Math.max(0, next.views - next.progress)) })}
          </p>
        </section>
      )}

      <section aria-label={t("detail")} className="text-base">
        <Row label={t("base")} value={money(result.base)} />
        {result.tiers.map((tier) => (
          <Row
            key={tier.views}
            label={t("tierReached", { views: formatViews(tier.views, loc) })}
            value={`+${money(tier.amount)}`}
          />
        ))}
        {result.posts.map((p, i) => {
          const label =
            p.views === null
              ? t("postPending", { platform: p.platform })
              : t("post", { platform: p.platform, views: count(p.views) });
          const last = i === result.posts.length - 1;
          return p.url ? (
            <a
              key={p.platform}
              href={p.url}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="mission-result-post"
              className={`flex items-center justify-between gap-3 border-t border-slate-200 py-3.5 text-slate-900 hover:bg-slate-50 ${last ? "border-b" : ""}`}
            >
              <span className="min-w-0 truncate">{label}</span>
              <span className="inline-flex shrink-0 items-center gap-1 font-semibold text-orange-700">
                {t("see")}
                <ArrowUpRightIcon className="size-4" />
              </span>
            </a>
          ) : (
            <Row key={p.platform} label={label} value="" last={last} />
          );
        })}
        {(result.capped || result.payWindowClosed) && (
          <p className="pt-3 text-[15px] text-slate-600" data-testid="mission-result-limit">
            {result.capped
              ? t("capped")
              : t("windowClosed", { views: count(result.viewsOutsideWindow) })}
          </p>
        )}
      </section>
    </div>
  );
}

function Row({
  label,
  value,
  last = false,
}: {
  label: string;
  value: string;
  last?: boolean;
}) {
  return (
    <div
      className={`flex items-center justify-between gap-3 border-t border-slate-200 py-3.5 ${last ? "border-b" : ""}`}
    >
      <span className="min-w-0">{label}</span>
      <span className="shrink-0 font-semibold tabular-nums text-slate-900">
        {value}
      </span>
    </div>
  );
}
