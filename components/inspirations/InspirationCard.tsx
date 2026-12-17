"use client";

import { useState } from "react";
import { useProjectMutation } from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import { ArrowUpRightIcon, EyeIcon, StarIcon, UsersIcon } from "lucide-react";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import { cn } from "@/lib/utils";
import { getFolderColor } from "@/lib/folder-colors";
import { formatNumber } from "@/lib/format";
import { formatOutlierRatio } from "@/lib/outlier";
import { resolveOutlierRatio } from "@/lib/inspiration-stats";
import { ThumbnailFallback } from "./ThumbnailFallback";
import { PlatformLabel } from "@/components/PlatformLogo";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useConvexError } from "@/lib/use-convex-error";

type InspirationCardData = Doc<"inspirations"> & {
  thumbnailUrl: string | null;
};

export type FolderRef = {
  _id: Id<"folders">;
  name: string;
  color?: string;
};

// Libellés : `admin.library.inspirationType.<type>`.

export function InspirationCard({
  inspiration,
  folder,
  onClick,
}: {
  inspiration: InspirationCardData;
  folder?: FolderRef;
  onClick: () => void;
}) {
  const showError = useConvexError();
  const loc = useIntlLocale();
  const tr = useTranslations("admin.library.InspirationCard");
  const tType = useTranslations("admin.library.inspirationType");
  const typeLabel = tType(inspiration.type);
  const folderColor = getFolderColor(folder?.color);
  // Bouton "Ouvrir" seulement si l'inspiration a une URL exploitable.
  const hasUrl = inspiration.url.trim().length > 0;
  // L'URL de vignette peut casser (lien mort) → onError bascule sur le fallback.
  const [imgError, setImgError] = useState(false);
  // Stats overlay : vues + abonnés (si saisis) + ratio outlier résolu (stocké
  // ou fallback views/followers ; null pour un compte ou données
  // insuffisantes). Tous optionnels → chacun n'apparaît que s'il existe.
  const views = inspiration.stats?.views;
  const followers = inspiration.stats?.followers;
  const outlierRatio = resolveOutlierRatio(inspiration.stats, inspiration.type);

  const updateInspiration = useProjectMutation(api.inspirations.updateInspiration);

  // Optimistic favori toggle : décision immediate (mutation directe au
  // click). Justification : signal d'intention claire de l'utilisateur,
  // latence Convex < 200ms, et le re-render via subscription Convex
  // confirme l'état correct. Pas de batching nécessaire au volume cible.
  async function handleToggleFavorite(e: React.MouseEvent | React.KeyboardEvent) {
    e.stopPropagation();
    try {
      await updateInspiration({
        id: inspiration._id,
        isFavorite: !inspiration.isFavorite,
      });
    } catch (err) {
      toast.error(showError(err, tr("uneErreurEstSurvenue")));
    }
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onClick();
    }
  }

  // Refonte : vignette en sous-bloc de 20 px sur `--jv-sub`. Sur l'image,
  // boutons ronds en verre (lien externe à gauche, favori à droite) et, en
  // bas, le ratio outlier (le héros, pastille blanche) puis vues / abonnés.
  // Sous l'image : titre, « plateforme · type · dossier », notes en gris.
  const hasStats = views != null || followers != null || outlierRatio != null;
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={handleKeyDown}
      className="jv-bibliotheque-vig click"
    >
      <div
        className={cn(
          "jv-bibliotheque-th",
          !(inspiration.thumbnailUrl && !imgError) && "fbk",
        )}
      >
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
          />
        )}
        {hasUrl && (
          // Lien externe : toujours visible (mobile sans hover) et isolé du
          // click carte (stopPropagation) pour ne pas ouvrir le Dialog edit.
          <a
            href={inspiration.url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={tr("ouvrirLaPublication")}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
            className="jv-bibliotheque-ov l"
          >
            <ArrowUpRightIcon />
          </a>
        )}
        <button
          type="button"
          aria-label={
            inspiration.isFavorite
              ? tr("retirerDesFavoris")
              : tr("ajouterAuxFavoris")
          }
          onClick={handleToggleFavorite}
          className={cn(
            "jv-bibliotheque-ov r",
            inspiration.isFavorite ? "on" : "hid",
          )}
        >
          <StarIcon />
        </button>
        {hasStats && (
          // Décoratif → pointer-events-none (CSS) pour ne pas intercepter le
          // click carte.
          <div
            className={cn(
              "jv-bibliotheque-ts",
              outlierRatio == null && "end",
            )}
          >
            {outlierRatio != null && (
              <span className="jv-bibliotheque-pill hi">
                {formatOutlierRatio(outlierRatio, loc)}
              </span>
            )}
            {(views != null || followers != null) && (
              <span className="jv-bibliotheque-tsr">
                {views != null && (
                  <span className="jv-bibliotheque-pill">
                    <EyeIcon />
                    {formatNumber(views, loc)}
                  </span>
                )}
                {followers != null && (
                  <span className="jv-bibliotheque-pill">
                    <UsersIcon />
                    {formatNumber(followers, loc)}
                  </span>
                )}
              </span>
            )}
          </div>
        )}
      </div>

      <div className="jv-bibliotheque-vm">
        <p className="jv-bibliotheque-vt" title={inspiration.titre || undefined}>
          {inspiration.titre || <span className="mut3">{tr("sansTitre")}</span>}
        </p>
        <p className="jv-bibliotheque-vs">
          <PlatformLabel plateforme={inspiration.plateforme} className="shrink-0">
            {inspiration.plateforme} · {typeLabel}
          </PlatformLabel>
          {folder && (
            <>
              <span aria-hidden className="shrink-0">
                ·
              </span>
              <i
                aria-hidden
                className={cn("jv-bibliotheque-dot", folderColor.dotClass)}
              />
              <span>{folder.name}</span>
            </>
          )}
        </p>
        {inspiration.notes && (
          <p className="jv-bibliotheque-vn">{inspiration.notes}</p>
        )}
      </div>
    </div>
  );
}

export type { InspirationCardData };
