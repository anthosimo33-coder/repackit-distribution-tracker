"use client";

import { cn } from "@/lib/utils";
import { formatNumber } from "@/lib/format";
import {
  conversionLift,
  retentionIntensity,
  type ConversionStat,
  type FunnelStep,
  type RetentionRow,
} from "@/lib/analytics-hub";
import { SampleBadge, dash, factor, pct } from "./HubPrimitives";
import { useIntlLocale } from "@/lib/use-intl-locale";

/**
 * Rendus partagés du hub : funnel, table de conversion, heatmap de rétention.
 * Tous trois appliquent le MÊME garde-fou : sous le seuil d'effectif, la barre
 * est GRISÉE (elle perd l'accent projet) et un badge « non concluant » apparaît
 * — on n'invite jamais à conclure sur du bruit.
 */

// ─── Funnel ──────────────────────────────────────────────────────────────────

export function FunnelChart({
  steps,
  labels,
}: {
  steps: FunnelStep[];
  labels: Record<string, string>;
}) {
  // Barres de la maquette, couchées : violet plein quand l'effectif suffit,
  // violet pâle (`n`) sinon.
  const loc = useIntlLocale();
  return (
    <div className="flex flex-col gap-5">
      {steps.map((s, i) => (
        <div key={s.key} className="flex flex-col gap-2">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="text-[15px] font-medium">{labels[s.key] ?? s.key}</span>
            <span className="flex items-center gap-2.5">
              <span className="text-[18px] font-semibold tracking-[-0.02em] tabular-nums">
                {formatNumber(s.count, loc)}
              </span>
              <span className="tg jv-analytics-n tabular-nums">{pct(s.shareOfStart, loc)}</span>
            </span>
          </div>
          <div className="jv-analytics-par-bar">
            <i
              className={s.conclusive ? undefined : "n"}
              style={{ width: `${Math.max(0, Math.min(100, s.shareOfStart ?? 0))}%` }}
            />
          </div>
          <div className="flex items-center justify-between gap-2">
            {i > 0 && s.dropPct !== null ? (
              <span className="neg text-[13px] tabular-nums">
                −{pct(s.dropPct, loc)} ({formatNumber(s.droppedCount ?? 0, loc)}{" "}
                perdus)
              </span>
            ) : (
              <span />
            )}
            <SampleBadge n={s.count} conclusive={s.conclusive} />
          </div>
        </div>
      ))}
    </div>
  );
}

// ─── Table de conversion (paywalls, sources, formats, prédicteurs) ───────────

export function ConversionTable({
  rows,
  baseline,
  labelHeader,
  nHeader,
  convertedHeader,
  labels,
  showLift,
}: {
  rows: ConversionStat[];
  /** Taux de référence pour la colonne « facteur » (moyenne globale). */
  baseline?: number | null;
  labelHeader: string;
  nHeader: string;
  convertedHeader: string;
  /** Traduction optionnelle des clés techniques en libellés lisibles. */
  labels?: Record<string, string>;
  showLift?: boolean;
}) {
  const loc = useIntlLocale();
  return (
    <div className="tw">
      <table className="tb">
        <thead>
          <tr>
            <th scope="col">{labelHeader}</th>
            <th scope="col" className="nu">{nHeader}</th>
            <th scope="col" className="nu">{convertedHeader}</th>
            <th scope="col" className="nu">Taux</th>
            {showLift ? <th scope="col" className="nu">vs moyenne</th> : null}
            <th scope="col" className="nu">Effectif</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const lift = conversionLift(r.rate, baseline ?? null);
            return (
              <tr key={r.key} className={cn(!r.conclusive && "opacity-60")}>
                <td className="font-medium">{labels?.[r.key] ?? r.label}</td>
                <td className="nu">{formatNumber(r.n, loc)}</td>
                <td className="nu">{formatNumber(r.converted, loc)}</td>
                <td className={cn("nu font-semibold", !r.conclusive && "dim2")}>
                  {pct(r.rate, loc)}
                </td>
                {showLift ? (
                  <td
                    className={cn(
                      "nu font-medium",
                      lift === null || !r.conclusive ? "dim2" : lift >= 1 ? "pos" : "neg",
                    )}
                  >
                    {factor(lift)}
                  </td>
                ) : null}
                <td className="nu">
                  <SampleBadge n={r.n} conclusive={r.conclusive} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// ─── Heatmap de rétention ────────────────────────────────────────────────────

export function RetentionHeatmap({
  rows,
  weeks,
}: {
  rows: RetentionRow[];
  weeks: number;
}) {
  const loc = useIntlLocale();
  const headers = Array.from({ length: weeks }, (_, k) => k);
  return (
    <div className="tw">
      <table className="jv-analytics-par-heat">
        <thead>
          <tr>
            <th scope="col" className="w-32 text-left">Cohorte</th>
            <th scope="col" className="w-24 text-right">Taille</th>
            {headers.map((k) => (
              <th scope="col" key={k} className="w-12 text-center">
                S+{k}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.cohort}>
              <td className="whitespace-nowrap font-medium">{r.cohort}</td>
              <td className="text-right">
                <SampleBadge n={r.size} conclusive={r.conclusive} />
              </td>
              {headers.map((k) => {
                const cell = r.cells[k];
                if (!cell) {
                  // Semaine non encore atteinte : cellule VIDE, jamais un 0.
                  return (
                    <td key={k} className="jv-analytics-par-cell vide">
                      ·
                    </td>
                  );
                }
                const intensity = retentionIntensity(cell.pct);
                return (
                  <td
                    key={k}
                    className={cn("jv-analytics-par-cell", intensity > 0.55 && r.conclusive && "fort")}
                    title={`${r.cohort} · S+${k} : ${formatNumber(cell.retained, loc)} / ${formatNumber(r.size, loc)}`}
                  >
                    <span
                      aria-hidden="true"
                      className={cn("fond", !r.conclusive && "n")}
                      // Une cohorte non concluante perd l'accent projet.
                      style={{ opacity: 0.08 + intensity * 0.85 }}
                    />
                    <span className="relative font-medium tabular-nums">
                      {dash(cell.pct, (n) => `${Math.round(n)}`)}
                    </span>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
