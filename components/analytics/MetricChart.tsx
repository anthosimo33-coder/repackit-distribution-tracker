"use client";

import { useId, useMemo, useState, type CSSProperties } from "react";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  useProjectQuery,
  useProjectQueryEnVeille,
} from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ChartPeriodToggle } from "./ChartPeriodToggle";
import {
  FORMAT_CONFIGS,
  METRIC_LABELS,
  type ChartMetric,
  type FormatKey,
} from "@/lib/format-config";
import {
  getPeriodStart,
  getSinglePublicationTimeseries,
  type ChartMetricKey,
  type Granularity,
  type Period,
} from "@/lib/analytics-stats";
import { cn } from "@/lib/utils";
import { formatNumber } from "@/lib/format";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useTranslations } from "next-intl";

/** Infobulle de la maquette (`.tip`) — jetons du thème, lisibles hors `.jv`. */
const TIP: CSSProperties = {
  borderRadius: 16,
  border: "none",
  background: "var(--jv-tip-bg)",
  color: "var(--jv-tip-tx)",
  fontSize: 13.5,
  padding: "10px 14px",
  boxShadow: "0 18px 40px -12px rgba(0,0,0,.45)",
};
const TIP_LABEL: CSSProperties = { fontWeight: 600, marginBottom: 4 };
const TICK = { fontSize: 12.5, fill: "var(--jv-tx3)" };

const ALL_METRICS: readonly ChartMetric[] = [
  "views",
  "likes",
  "saves",
  "subsGained",
  "comments",
];

/** ChartMetric ("views") → clé snapshot ("vues"). Les autres sont identiques. */
function toMetricKey(m: ChartMetric): ChartMetricKey {
  return m === "views" ? "vues" : m;
}

/**
 * Graphe "Évolution" — 2 modes :
 *  - "aggregate" : axe X = date calendaire (capturedAt bucketé), somme de la
 *    métrique cross-publication. Pilote : ChartPeriodToggle (fenêtre) +
 *    granularité. Source : query aggregateTimeseries.
 *  - "single_publication" : axe X = âge (J+X), valeur du snapshot d'UNE
 *    publication. Source : listSnapshotsByPublication.
 *
 * Une seule métrique à la fois (sélecteur), tracée au violet de la maquette.
 */
export function MetricChart({
  mode,
  publicationId,
  mediaType,
}: {
  mode: "aggregate" | "single_publication";
  publicationId?: Id<"publications">;
  mediaType?: FormatKey;
}) {
  const tr = useTranslations("admin.common.MetricChart");
  const available = mediaType
    ? FORMAT_CONFIGS[mediaType].availableMetrics
    : ALL_METRICS;
  const [metric, setMetric] = useState<ChartMetric>(available[0]);
  const [period, setPeriod] = useState<Period>("J30");
  const [granularity, setGranularity] = useState<Granularity>("day");
  // `now` figé au mount → args de query stables (sinon refetch en boucle).
  const [now] = useState(() => Date.now());

  const metricKey = toMetricKey(metric);

  const aggregateData = useProjectQueryEnVeille(
    api.metricSnapshots.aggregateTimeseries,
    mode === "aggregate"
      ? {
          metric: metricKey,
          dateFrom: getPeriodStart(period, now),
          dateTo: now,
          granularity,
          mediaType,
        }
      : "skip",
  );

  const singleSnaps = useProjectQuery(
    api.metricSnapshots.listSnapshotsByPublication,
    mode === "single_publication" && publicationId
      ? { publicationId }
      : "skip",
  );

  const data = useMemo(() => {
    if (mode === "single_publication") {
      if (!singleSnaps) return [];
      return getSinglePublicationTimeseries(singleSnaps, metricKey).map((p) => ({
        x: p.label,
        value: p.value,
      }));
    }
    return (aggregateData ?? []).map((p) => ({ x: p.date, value: p.value }));
  }, [mode, singleSnaps, aggregateData, metricKey]);

  const loading =
    mode === "aggregate"
      ? aggregateData === undefined
      : singleSnaps === undefined;
  const loc = useIntlLocale();
  // Ids SVG uniques : plusieurs graphes peuvent coexister (page + fenêtre).
  const gid = `mc${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  // Sur une page (agrégé) : une carte `.card`. Dans la fenêtre de détail d'une
  // publication (rendue dans <body>, hors `.jv`) : un sous-bloc arrondi, avec
  // `jv` posé ici pour que les classes de la maquette s'appliquent — pas de
  // carte dans une carte.
  const racine =
    mode === "aggregate"
      ? "card"
      : "jv flex flex-col gap-4 rounded-[20px] border border-[var(--jv-sub-bd)] bg-[var(--jv-sub)] p-4";
  const vide =
    "flex h-[300px] items-center justify-center rounded-[20px] bg-[var(--jv-sub)] px-6 text-center text-[14px] text-[var(--jv-tx3)]";

  return (
    <section className={racine}>
      <div className="ch">
        <h3 className="cti">{tr("evolution")}</h3>
        {mode === "aggregate" && (
          <div className="ca flex-wrap">
            <ChartPeriodToggle value={period} onChange={setPeriod} />
            <Select
              value={granularity}
              onValueChange={(v) =>
                v !== null && setGranularity(v as Granularity)
              }
            >
              <SelectTrigger className="w-[120px]">
                <SelectValue>
                  {granularity === "day" ? tr("jour") : tr("semaine")}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="day">{tr("jour")}</SelectItem>
                <SelectItem value="week">{tr("semaine")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        )}
      </div>

      {/* Une métrique à la fois : puces `.fc` de la maquette. */}
      <div className="chips">
        {available.map((m) => {
          const isOn = m === metric;
          return (
            <button
              key={m}
              type="button"
              onClick={() => setMetric(m)}
              className={cn("fc", isOn && "on")}
              aria-pressed={isOn}
            >
              {METRIC_LABELS[m]}
            </button>
          );
        })}
      </div>

      {loading ? (
        <div className={vide}>{tr("chargement")}</div>
      ) : data.length === 0 ? (
        <div className={vide}>
          {mode === "single_publication"
            ? tr("pasAssezDeDonneesPour")
            : tr("aucuneDonneeSurCettePeriode")}
        </div>
      ) : (
        <ResponsiveContainer width="100%" height={300}>
          <ComposedChart
            data={data}
            margin={{ top: 8, right: 16, left: 8, bottom: 8 }}
          >
            <defs>
              <linearGradient id={`${gid}f`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#9D7FE8" stopOpacity={0.3} />
                <stop offset="100%" stopColor="#9D7FE8" stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid
              strokeDasharray="3 3"
              stroke="var(--jv-line)"
              vertical={false}
            />
            <XAxis
              dataKey="x"
              tick={TICK}
              axisLine={{ stroke: "var(--jv-line)" }}
              tickLine={false}
              minTickGap={16}
            />
            <YAxis
              tick={TICK}
              axisLine={false}
              tickLine={false}
              width={56}
              tickFormatter={(v: number) => formatNumber(v, loc)}
            />
            <Tooltip
              contentStyle={TIP}
              labelStyle={TIP_LABEL}
              itemStyle={{ color: "var(--jv-tip-tx)", padding: 0 }}
              cursor={{ stroke: "var(--jv-line)", strokeWidth: 1.5 }}
              formatter={(v) => [formatNumber(Number(v), loc), METRIC_LABELS[metric]]}
            />
            <Area
              type="monotone"
              dataKey="value"
              stroke="none"
              fill={`url(#${gid}f)`}
              isAnimationActive={false}
              legendType="none"
              tooltipType="none"
              connectNulls
            />
            <Line
              type="monotone"
              dataKey="value"
              name={METRIC_LABELS[metric]}
              stroke="#9D7FE8"
              strokeWidth={2.4}
              dot={false}
              activeDot={{ r: 6, fill: "var(--jv-mk)", stroke: "#9D7FE8", strokeWidth: 3 }}
              connectNulls
            />
          </ComposedChart>
        </ResponsiveContainer>
      )}
    </section>
  );
}
