"use client";

import { FolderIcon, PlusIcon, SlidersHorizontalIcon } from "lucide-react";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import { ViewToggle } from "./ViewToggle";
import { useTranslations } from "next-intl";

/**
 * Batch F → G → H — en-tête de la page /inspirations (refonte : `.top` de la
 * maquette via AdminPageHeader). À droite, après la recherche : « Dossiers »
 * (navigue vers ?view=folders) et l'action principale, en pilule.
 *
 * La bascule grille / liste et le bouton Filtres vivent dans la tête de la
 * carte de la bibliothèque (`InspirationsToolbar`) : ils agissent sur elle.
 */
export function InspirationsHeader({
  onCreate,
  onOpenFolders,
}: {
  onCreate: () => void;
  onOpenFolders: () => void;
}) {
  const tr = useTranslations("admin.library.InspirationsHeader");
  return (
    <AdminPageHeader
      title={tr("inspirations")}
      subtitle={tr("bibliothequeDeVideosEtComptes")}
      actions={
        <>
          <button type="button" className="dd px-4" onClick={onOpenFolders}>
            <FolderIcon className="size-[18px]" />
            {tr("dossiers")}
          </button>
          <button type="button" className="wp pp h-11 px-5" onClick={onCreate}>
            <PlusIcon className="size-[18px]" />
            {tr("nouvelleInspiration")}
          </button>
        </>
      }
    />
  );
}

/**
 * Tête de la carte bibliothèque : pilule « Filtres » (avec le nombre de
 * filtres actifs) et bascule grille / liste.
 */
export function InspirationsToolbar({
  onToggleFilters,
  filtersOpen,
  activeFilterCount,
  view,
  onViewChange,
}: {
  onToggleFilters: () => void;
  filtersOpen: boolean;
  activeFilterCount: number;
  view: "grid" | "list";
  onViewChange: (next: "grid" | "list") => void;
}) {
  const tr = useTranslations("admin.library.InspirationsHeader");
  return (
    <>
      <button
        type="button"
        className="sp dd2 jv-bibliotheque-fbtn"
        onClick={onToggleFilters}
        aria-expanded={filtersOpen}
      >
        <SlidersHorizontalIcon />
        {tr("filtres")}
        {activeFilterCount > 0 && <b>{activeFilterCount}</b>}
      </button>
      <ViewToggle value={view} onChange={onViewChange} />
    </>
  );
}
