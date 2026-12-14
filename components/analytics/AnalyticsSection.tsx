"use client";

import { useProjectQueryEnVeille } from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import type { Doc } from "@/convex/_generated/dataModel";
import { KpiGrid } from "./KpiGrid";
import { MetricChart } from "./MetricChart";
import { TopHooksTable } from "./TopHooksTable";
import {
  RECORDING_DEVICE_ICONS,
  RECORDING_DEVICE_LABELS,
  type FormatKey,
  type RecordingDevice,
} from "@/lib/format-config";
import {
  aggregateByIcp,
  aggregateByRecordingDevice,
  aggregateByRepackaging,
  type AggregateRowShort,
} from "@/lib/dashboard-stats";
import { getFolderColor } from "@/lib/folder-colors";
import { cn } from "@/lib/utils";
import { formatNumber, formatPercent } from "@/lib/format";
import { useIntlLocale } from "@/lib/use-intl-locale";

type Publication = Doc<"publications">;

/**
 * AnalyticsSection — bloc analytics rendu en bas des pages format.
 *
 * Layout : KpiGrid (6 cards) + MetricChart (chart configurable) +
 * TopHooksTable (10 rows). Pas filtrée par les filtres internes du
 * TrackerListSection — vue globale du format pour permettre le pilotage
 * stratégique. Si l'utilisateur veut zoomer, il a la liste filtrable
 * au-dessus pour ça.
 *
 * Refinement SR — pour mediaType=screenrecorder, le TopHooksTable est
 * remplacé par 2 tables compactes spécifiques SR : Performances par
 * Appareil (Phone/Desktop) + Performances par Type (Repack/Autre). Le
 * concept "top hooks" n'est pas pertinent pour SR (étape Hook skip dans
 * modal nouveau). La matrice 2x2 combinatoire (Phone+Repack /
 * Phone+Autre / Desktop+Repack / Desktop+Autre) est différée — TD-013.
 */
export function AnalyticsSection({
  publications,
  mediaType,
}: {
  publications: Publication[];
  mediaType: FormatKey;
}) {
  const isSR = mediaType === "screenrecorder";
  const isShort = mediaType === "short";
  return (
    <section className="flex flex-col gap-4">
      {/* Les KPI du format : tuiles `.tile` dans une carte de la maquette. */}
      <div className="card">
        <div className="ch">
          <h2 className="cti">Analytics</h2>
        </div>
        <KpiGrid publications={publications} mediaType={mediaType} />
      </div>
      <MetricChart mode="aggregate" mediaType={mediaType} />
      {isSR ? (
        <ScreenRecorderAnalytics publications={publications} />
      ) : isShort ? (
        // Refinement Shorts — TopHooks (simplifié, sans mécanique/niveau via
        // TopHooksTable mediaType=short) + table Performance par ICP.
        <>
          <TopHooksTable publications={publications} mediaType={mediaType} />
          <IcpAnalytics publications={publications} />
        </>
      ) : (
        <TopHooksTable publications={publications} mediaType={mediaType} />
      )}
    </section>
  );
}

/**
 * Refinement Shorts — Performance par ICP. Réutilise SimpleDimensionTable
 * (cohérent avec les tables SR). La clé de chaque row est l'icpId, résolu
 * en nom + couleur via listIcps. Les Shorts sans ICP sont exclus en amont
 * (aggregateByIcp).
 */
function IcpAnalytics({ publications }: { publications: Publication[] }) {
  const icps = useProjectQueryEnVeille(api.icps.listIcps, {});
  const rows = aggregateByIcp(publications);
  const icpMap = new Map(
    (icps ?? []).map((i) => [i._id as string, i] as const),
  );
  return (
    <div className="row">
    <SimpleDimensionTable
      title="Performance par ICP"
      rows={rows}
      renderKey={(key) => {
        const icp = icpMap.get(key);
        if (!icp) {
          return <span className="dim2">ICP supprimé</span>;
        }
        const color = getFolderColor(icp.color);
        return (
          <span className="tg jv-analytics-n inline-flex items-center gap-1.5">
            <span className={cn("size-2 rounded-full", color.dotClass)} />
            {icp.nom}
          </span>
        );
      }}
      emptyLabel="Aucun Short avec ICP assigné."
    />
    </div>
  );
}

function ScreenRecorderAnalytics({
  publications,
}: {
  publications: Publication[];
}) {
  const byDevice = aggregateByRecordingDevice(publications);
  const byType = aggregateByRepackaging(publications);
  return (
    <div className="row">
      <SimpleDimensionTable
        title="Performances par Appareil"
        rows={byDevice}
        renderKey={(key) => {
          const device = key as RecordingDevice;
          const Icon = RECORDING_DEVICE_ICONS[device];
          return (
            <span className="tg jv-analytics-n jv-analytics-d">
              <Icon aria-hidden="true" />
              {RECORDING_DEVICE_LABELS[device]}
            </span>
          );
        }}
        emptyLabel="Aucun SR avec appareil renseigné."
      />
      <SimpleDimensionTable
        title="Performances par Type"
        rows={byType}
        renderKey={(key) =>
          key === "Repackaging" ? (
            <span className="tg v">Repackaging</span>
          ) : (
            <span className="tg jv-analytics-n">Autre capture</span>
          )
        }
        emptyLabel="Aucun SR avec type renseigné."
      />
    </div>
  );
}

function SimpleDimensionTable({
  title,
  rows,
  renderKey,
  emptyLabel,
}: {
  title: string;
  rows: AggregateRowShort[];
  renderKey: (key: string) => React.ReactNode;
  emptyLabel: string;
}) {
  const loc = useIntlLocale();
  return (
    <section className="card" style={{ flex: "1 1 440px" }}>
      <div className="ch">
        <h3 className="cti">{title}</h3>
      </div>
      {rows.length === 0 ? (
        <p className="jv-analytics-foot py-6 text-center">{emptyLabel}</p>
      ) : (
        <div className="tw">
          <table className="tb">
            <thead>
              <tr>
                <th scope="col">Catégorie</th>
                <th scope="col" className="nu">Pubs</th>
                <th scope="col" className="nu">Vues</th>
                <th scope="col" className="nu">Likes</th>
                <th scope="col" className="nu">Subs</th>
                <th scope="col" className="nu">Ratio</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key}>
                  <td>{renderKey(r.key)}</td>
                  <td className="nu">{r.count}</td>
                  <td className="nu">{formatNumber(r.totalVues, loc)}</td>
                  <td className="nu">{formatNumber(r.totalLikes, loc)}</td>
                  <td className="nu">{formatNumber(r.totalSubsGained, loc)}</td>
                  <td className="nu font-semibold">
                    {formatPercent(r.avgRatioSubsViews, 2, loc)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
