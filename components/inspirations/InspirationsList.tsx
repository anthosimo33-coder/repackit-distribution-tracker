"use client";

import { useState } from "react";
import { useProjectMutation } from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { cn } from "@/lib/utils";
import { formatDate, formatNumber } from "@/lib/format";
import { formatOutlierRatio } from "@/lib/outlier";
import { resolveOutlierRatio } from "@/lib/inspiration-stats";
import { getFolderColor } from "@/lib/folder-colors";
import type {
  FolderRef,
  InspirationCardData,
} from "./InspirationCard";
import { ArrowUpRightIcon, StarIcon } from "lucide-react";
import { ThumbnailFallback } from "./ThumbnailFallback";
import { PlatformLabel } from "@/components/PlatformLogo";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useConvexError } from "@/lib/use-convex-error";

// Libellés : `admin.library.inspirationType.<type>`.

/**
 * Vignette d'une ligne : image si dispo (onError → fallback), sinon fallback
 * propre icône-plateforme. Sous-composant pour porter l'état d'erreur par row.
 */
function ThumbnailCell({ inspiration }: { inspiration: InspirationCardData }) {
  const tr = useTranslations("admin.library.ThumbnailCell");
  const [imgError, setImgError] = useState(false);
  return (
    <span className="jv-bibliotheque-tth">
      {inspiration.thumbnailUrl && !imgError ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={inspiration.thumbnailUrl}
          alt={inspiration.titre ?? tr("inspiration")}
          loading="lazy"
          onError={() => setImgError(true)}
        />
      ) : (
        <ThumbnailFallback
          plateforme={inspiration.plateforme}
          type={inspiration.type}
          size="sm"
        />
      )}
    </span>
  );
}

function StatsCell({
  stats,
  type,
}: {
  stats: InspirationCardData["stats"];
  type: "video" | "account";
}) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.library.StatsCell");
  // Ratio outlier résolu (stocké ou fallback views/followers) — SORTI du
  // slice pour rester TOUJOURS visible s'il existe, quelles que soient les
  // autres stats. Même helper/format que la grille.
  const outlierRatio = resolveOutlierRatio(stats, type);
  // Vues + abonnés = les 2 stats CLÉS (le ratio est un badge séparé) : placées en
  // TÊTE pour toujours survivre au slice(0, 2). Ordre selon le type (un compte
  // met les abonnés d'abord, une vidéo les vues) ; likes/comm. secondaires.
  const viewsPart =
    stats?.views !== undefined ? `${formatNumber(stats.views, loc)} vues` : null;
  const followersPart =
    stats?.followers !== undefined
      ? tr("abonnes", { count: formatNumber(stats.followers, loc) })
      : null;
  const parts: string[] = (
    type === "account"
      ? [followersPart, viewsPart]
      : [viewsPart, followersPart]
  ).filter((p): p is string => p !== null);
  if (stats?.likes !== undefined) parts.push(`${formatNumber(stats.likes, loc)} likes`);
  if (stats?.comments !== undefined)
    parts.push(`${formatNumber(stats.comments, loc)} comm.`);
  if (outlierRatio === null && parts.length === 0) {
    return <span className="dim2">—</span>;
  }
  return (
    <span className="inline-flex items-center gap-2">
      {outlierRatio !== null && (
        <span className="tg v">{formatOutlierRatio(outlierRatio, loc)}</span>
      )}
      {parts.length > 0 && (
        <span className="mut">{parts.slice(0, 2).join(" · ")}</span>
      )}
    </span>
  );
}

/**
 * Batch H — vue tableau pour /inspirations?view=list. Mêmes data que le
 * grid, layout différent. Click row = ouvre Dialog edit. Toggle favori
 * inline (e.stopPropagation pour ne pas ouvrir le Dialog).
 *
 * Cellules sur une ligne (`.tb`) ; les colonnes à contenu variable (Titre,
 * Dossier) sont tronquées explicitement.
 */
export function InspirationsList({
  inspirations,
  folderMap,
  onCardClick,
}: {
  inspirations: InspirationCardData[];
  folderMap: Map<Id<"folders">, FolderRef>;
  onCardClick: (id: Id<"inspirations">) => void;
}) {
  const showError = useConvexError();
  const loc = useIntlLocale();
  const tr = useTranslations("admin.library.InspirationsList");
  const tType = useTranslations("admin.library.inspirationType");
  const updateInspiration = useProjectMutation(api.inspirations.updateInspiration);

  async function toggleFavorite(
    e: React.MouseEvent,
    id: Id<"inspirations">,
    current: boolean,
  ) {
    e.stopPropagation();
    try {
      await updateInspiration({ id, isFavorite: !current });
    } catch (err) {
      toast.error(showError(err, tr("uneErreurEstSurvenue")));
    }
  }

  // Refonte : `.tw > table.tb` de la maquette — en-têtes en petites
  // capitales, la vignette et le titre en tête de ligne (`.who`), actions en
  // boutons ronds à droite.
  return (
    <div className="tw">
      <table className="tb">
        <thead>
          <tr>
            <th scope="col">{tr("titre")}</th>
            <th scope="col">{tr("type")}</th>
            <th scope="col">{tr("plateforme")}</th>
            <th scope="col">{tr("dossier")}</th>
            <th scope="col">{tr("stats")}</th>
            <th scope="col">{tr("date")}</th>
            <th scope="col" className="nu">
              {tr("actions")}
            </th>
          </tr>
        </thead>
        <tbody>
          {inspirations.map((i) => {
            const folder = i.folderId ? folderMap.get(i.folderId) : undefined;
            const folderColor = getFolderColor(folder?.color);
            return (
              <tr
                key={i._id}
                onClick={() => onCardClick(i._id)}
                className="jv-bibliotheque-row"
              >
                <th scope="row">
                  <span className="who">
                    <ThumbnailCell inspiration={i} />
                    <span
                      className="jv-bibliotheque-tname"
                      title={i.titre || tr("sansTitre")}
                    >
                      {i.titre || (
                        <span className="mut3">{tr("sansTitre")}</span>
                      )}
                    </span>
                  </span>
                </th>
                <td className="mut">{tType(i.type)}</td>
                <td>
                  <PlatformLabel plateforme={i.plateforme} />
                </td>
                <td>
                  {folder ? (
                    <span className="inline-flex max-w-[160px] items-center gap-2">
                      <i
                        aria-hidden
                        className={cn("jv-bibliotheque-dot", folderColor.dotClass)}
                      />
                      <span className="truncate">{folder.name}</span>
                    </span>
                  ) : (
                    <span className="dim2">—</span>
                  )}
                </td>
                <td>
                  <StatsCell stats={i.stats} type={i.type} />
                </td>
                <td className="cy">{formatDate(i.createdAt, loc)}</td>
                <td className="nu">
                  <span className="jv-bibliotheque-acts">
                    {i.url.trim().length > 0 && (
                      // Lien externe isolé du click row (stopPropagation) pour
                      // ne pas ouvrir le Dialog edit.
                      <a
                        href={i.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={tr("ouvrirLaPublication")}
                        onClick={(e) => e.stopPropagation()}
                        className="ib sm"
                      >
                        <ArrowUpRightIcon className="size-4" />
                      </a>
                    )}
                    <button
                      type="button"
                      className={cn("ib sm", i.isFavorite && "on")}
                      aria-label={
                        i.isFavorite ? tr("retirerDesFavoris") : tr("ajouterAuxFavoris")
                      }
                      onClick={(e) => toggleFavorite(e, i._id, i.isFavorite)}
                    >
                      <StarIcon className="size-4" />
                    </button>
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
