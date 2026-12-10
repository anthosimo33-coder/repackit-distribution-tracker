"use client";

import { useMemo } from "react";
import { BarChart3Icon } from "lucide-react";
import { formatNumber } from "@/lib/format";
import { getMediaType } from "@/lib/media-type";
import { passesWarmupMode } from "@/lib/warmup-mode";
import type { FormatKey } from "@/lib/format-config";
import type { PublicationWithImage } from "@/components/PublicationDetailDialog";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useFormatLabels } from "@/lib/use-format-labels";

const FORMAT_ORDER: FormatKey[] = ["carousel", "short", "screenrecorder"];

/**
 * 4 KPI cross-format pour un compte. Pilotées par la période globale via les
 * displayMetrics déjà résolus serveur (les Vues/Likes suivent le
 * SnapshotAgeSelector du header). Total = nombre de rows (cohérent avec le
 * mental model du tracker : 1 row = 1 plateforme).
 */
export function CompteStatsGrid({
  publications,
}: {
  publications: PublicationWithImage[];
}) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.accounts.CompteStatsGrid");
  const fmt = useFormatLabels();
  const stats = useMemo(() => {
    const byFormat: Record<FormatKey, number> = {
      carousel: 0,
      short: 0,
      screenrecorder: 0,
    };
    let vues = 0;
    let likes = 0;
    for (const p of publications) {
      // COUNT (total, byFormat) = tous les posts du compte (cohérent avec la
      // liste co-localisée, warmup badgé). Les VUES/LIKES de perf excluent le
      // warmup (TD-019, cohérent avec le leaderboard buildPerfMap).
      byFormat[getMediaType(p) as FormatKey] += 1;
      if (passesWarmupMode(p.isWarmup === true, "exclude")) {
        vues += p.displayMetrics?.vues ?? 0;
        likes += p.displayMetrics?.likes ?? 0;
      }
    }
    return { total: publications.length, byFormat, vues, likes };
  }, [publications]);

  return (
    <section className="card">
      <div className="ch">
        <h2 className="cti">
          <BarChart3Icon className="i" aria-hidden />
          {tr("publications")}
        </h2>
      </div>
      <div className="flex flex-wrap items-end gap-x-10 gap-y-4">
        <span className="big">{formatNumber(stats.total, loc)}</span>
        <ul className="flex w-full max-w-[320px] flex-col gap-1.5 pb-1.5">
          {FORMAT_ORDER.map((key) => (
            <li
              key={key}
              className="flex items-center justify-between gap-2 text-[14.5px]"
            >
              <span className="text-[var(--jv-tx2)]">{fmt.plural(key)}</span>
              <span className="font-semibold tabular-nums">
                {stats.byFormat[key]}
              </span>
            </li>
          ))}
          <li className="text-[13.5px] text-[var(--jv-tx3)]">
            {tr("detailParFormat")}
          </li>
        </ul>
      </div>
      <div className="tiles jv-createurs-t2">
        <StatCard label={tr("vuesTotales")} value={formatNumber(stats.vues, loc)} />
        <StatCard label={tr("likesTotaux")} value={formatNumber(stats.likes, loc)} />
      </div>
    </section>
  );
}

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="tile">
      <span className="tl">{label}</span>
      <span className="tv">{value}</span>
    </div>
  );
}
