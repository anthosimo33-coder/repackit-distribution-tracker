"use client";

import { useRouter } from "next/navigation";
import type { Doc } from "@/convex/_generated/dataModel";
import { VerdictBadge, PlatformBadge } from "@/components/VerdictBadge";
import {
  getTopHooks,
  getTopHooksShorts,
  getTopHooksScreenRecorder,
} from "@/lib/dashboard-stats";
import { formatNumber, formatPercent } from "@/lib/format";
import { FORMAT_CONFIGS, type FormatKey } from "@/lib/format-config";
import { useProjectPath } from "@/components/project/ProjectProvider";
import { isPublished } from "@/lib/publication-status";
import { useIntlLocale } from "@/lib/use-intl-locale";

type Publication = Doc<"publications">;

/**
 * TopHooksTable — top N hooks performers, colonnes spécifiques au format.
 *
 * Tri par défaut :
 *  - carousel : saveRate desc (winners → folds)
 *  - short / screenrecorder : subsGained desc
 *
 * Click row → navigate vers /[route]?carouselId=X (deeplink filter dans la
 * page format).
 */
export function TopHooksTable({
  publications,
  mediaType,
  n = 10,
}: {
  publications: Publication[];
  mediaType: FormatKey;
  n?: number;
}) {
  const router = useRouter();
  const projectPath = useProjectPath();
  const config = FORMAT_CONFIGS[mediaType];
  const published = publications.filter(isPublished);

  if (published.length === 0) return null;

  function go(carouselId: string) {
    router.push(projectPath(`${config.route}?carouselId=${carouselId}`));
  }

  return (
    <section className="card">
      <div className="ch">
        <h3 className="cti">Top hooks performers</h3>
      </div>
      <div className="tw">
          {mediaType === "carousel" ? (
            <CarouselTable
              rows={getTopHooks(published, n)}
              onRowClick={go}
            />
          ) : mediaType === "short" ? (
            <ShortTable
              rows={getTopHooksShorts(published, n)}
              onRowClick={go}
            />
          ) : (
            <ScreenRecorderTable
              rows={getTopHooksScreenRecorder(published, n)}
              fullPubs={published}
              onRowClick={go}
            />
          )}
      </div>
    </section>
  );
}

// Sous sm (640 px), chaque tableau ne garde que rang, hook et ses deux mesures
// clés : identifiant, plateforme, verdict et mesure secondaire s'effacent
// (`hidden sm:table-cell`), et le tableau tient sans défiler.
function CarouselTable({
  rows,
  onRowClick,
}: {
  rows: ReturnType<typeof getTopHooks>;
  onRowClick: (carouselId: string) => void;
}) {
  const loc = useIntlLocale();
  return (
    <table className="tb">
      <thead>
        <tr>
          <th scope="col" className="w-12">#</th>
          <th scope="col">Hook</th>
          <th scope="col" className="hidden sm:table-cell">Carousel</th>
          <th scope="col" className="hidden sm:table-cell">Plateforme</th>
          <th scope="col" className="nu">Vues</th>
          <th scope="col" className="nu">Save rate</th>
          <th scope="col" className="hidden sm:table-cell">Verdict</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((h, i) => (
          <tr
            key={`${h.carouselId}-${h.plateforme}`}
            className="jv-analytics-click"
            onClick={() => onRowClick(h.carouselId)}
          >
            <td className="dim2 font-mono text-[13px]">
              #{i + 1}
            </td>
            <td
              className="max-w-[9rem] truncate sm:max-w-[280px]"
              title={h.hookText}
            >
              {h.hookText.length > 60
                ? h.hookText.slice(0, 60) + "…"
                : h.hookText}
            </td>
            <td className="hidden font-mono text-[13px] text-[var(--jv-tx2)] sm:table-cell">{h.carouselId}</td>
            <td className="hidden sm:table-cell">
              <PlatformBadge plateforme={h.plateforme} />
            </td>
            <td className="nu">
              {formatNumber(h.vues, loc)}
            </td>
            <td className="nu font-semibold">
              {formatPercent(h.saveRate, undefined, loc)}
            </td>
            <td className="hidden sm:table-cell">
              <VerdictBadge verdict={h.verdict} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ShortTable({
  rows,
  onRowClick,
}: {
  rows: ReturnType<typeof getTopHooksShorts>;
  onRowClick: (carouselId: string) => void;
}) {
  const loc = useIntlLocale();
  return (
    <table className="tb">
      <thead>
        <tr>
          <th scope="col" className="w-12">#</th>
          <th scope="col">Hook</th>
          <th scope="col" className="hidden sm:table-cell">Carousel</th>
          <th scope="col" className="hidden sm:table-cell">Plateforme</th>
          <th scope="col" className="nu">Vues</th>
          <th scope="col" className="hidden sm:table-cell nu">Likes</th>
          <th scope="col" className="nu">Subs gagnés</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((h, i) => (
          <tr
            key={`${h.carouselId}-${h.plateforme}`}
            className="jv-analytics-click"
            onClick={() => onRowClick(h.carouselId)}
          >
            <td className="dim2 font-mono text-[13px]">
              #{i + 1}
            </td>
            <td
              className="max-w-[9rem] truncate sm:max-w-[280px]"
              title={h.hookText}
            >
              {h.hookText.length > 60
                ? h.hookText.slice(0, 60) + "…"
                : h.hookText}
            </td>
            <td className="hidden font-mono text-[13px] text-[var(--jv-tx2)] sm:table-cell">{h.carouselId}</td>
            <td className="hidden sm:table-cell">
              <PlatformBadge plateforme={h.plateforme} />
            </td>
            <td className="nu">
              {formatNumber(h.vues, loc)}
            </td>
            <td className="nu hidden sm:table-cell">
              {formatNumber(h.likes, loc)}
            </td>
            <td className="nu font-semibold">
              {formatNumber(h.subsGained, loc)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ScreenRecorderTable({
  rows,
  fullPubs,
  onRowClick,
}: {
  rows: ReturnType<typeof getTopHooksScreenRecorder>;
  fullPubs: Publication[];
  onRowClick: (carouselId: string) => void;
}) {
  // ScreenRecorder a une colonne Titre (pas dans rows simplifié — on doit
  // remonter la pub originale via carouselId+plateforme pour récupérer le
  // titre). Map locale au mount.
  const loc = useIntlLocale();
  const titreByKey = new Map<string, string>();
  for (const p of fullPubs) {
    if (p.titre) titreByKey.set(`${p.carouselId}-${p.plateforme}`, p.titre);
  }

  return (
    <table className="tb">
      <thead>
        <tr>
          <th scope="col" className="w-12">#</th>
          <th scope="col">Hook</th>
          <th scope="col" className="hidden sm:table-cell">Titre</th>
          <th scope="col" className="hidden sm:table-cell">Plateforme</th>
          <th scope="col" className="nu">Vues</th>
          <th scope="col" className="hidden sm:table-cell nu">Likes</th>
          <th scope="col" className="nu">Subs gagnés</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((h, i) => {
          const titre =
            titreByKey.get(`${h.carouselId}-${h.plateforme}`) ?? "—";
          return (
            <tr
              key={`${h.carouselId}-${h.plateforme}`}
              className="jv-analytics-click"
              onClick={() => onRowClick(h.carouselId)}
            >
              <td className="dim2 font-mono text-[13px]">
                #{i + 1}
              </td>
              <td
                className="max-w-[9rem] truncate sm:max-w-[260px]"
                title={h.hookText}
              >
                {h.hookText.length > 60
                  ? h.hookText.slice(0, 60) + "…"
                  : h.hookText}
              </td>
              <td
                className="hidden max-w-[200px] truncate font-medium sm:table-cell"
                title={titre}
              >
                {titre}
              </td>
              <td className="hidden sm:table-cell">
                <PlatformBadge plateforme={h.plateforme} />
              </td>
              <td className="nu">
                {formatNumber(h.vues, loc)}
              </td>
              <td className="nu hidden sm:table-cell">
                {formatNumber(h.likes, loc)}
              </td>
              <td className="nu font-semibold">
                {formatNumber(h.subsGained, loc)}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
