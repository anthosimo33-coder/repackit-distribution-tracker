"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import { RotateCcwIcon, SearchIcon, StarIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { FilterMultiSelect } from "@/components/filters/FilterMultiSelect";
import { platformFilterOptions } from "@/components/PlatformLogo";
import {
  type InspirationFilters,
  isDefaultFilters,
  DEFAULT_FILTERS,
} from "@/lib/inspiration-filters";
import {
  INSPIRATION_PLATFORMS,
  type InspirationType,
  type Plateforme,
} from "@/lib/inspiration-url";
import { useTranslations } from "next-intl";

// Libellés : `admin.library.inspirationType.<type>`.
const TYPE_VALUES = ["video", "account"] as const;

const PLATFORM_OPTIONS = platformFilterOptions(INSPIRATION_PLATFORMS);

/**
 * Batch G — panneau de filtres /inspirations. Tous les Sets vides = "tous"
 * (cohérent FilterMultiSelect). Search avec debounce 300ms via ref + setTimeout
 * (évite trigger Convex à chaque keystroke). Reset = bouton qui ramène
 * DEFAULT_FILTERS.
 *
 * Tags : options agrégées dynamiquement depuis les inspirations courantes
 * (reflective facet — limite la pollution si beaucoup de tags). useMemo
 * dérive la liste unique triée alpha.
 *
 * Refonte : rendu DANS la carte de la bibliothèque, sous un filet (pas de
 * boîte de plus). Recherche en pilule (`.srch` de la maquette), « Favoris
 * seulement » en puce `.fc` à bascule (role="switch"), Réinitialiser en lien.
 */
export function InspirationsFilters({
  filters,
  onFiltersChange,
  folders,
  inspirations,
}: {
  filters: InspirationFilters;
  onFiltersChange: (next: InspirationFilters) => void;
  folders: Doc<"folders">[];
  inspirations: Doc<"inspirations">[];
}) {
  const tr = useTranslations("admin.library.InspirationsFilters");
  const tType = useTranslations("admin.library.inspirationType");
  const [searchInput, setSearchInput] = useState(filters.search);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Track la dernière valeur committée par nous (debounce) pour distinguer
  // les changements externes (URL deeplink, reset programmatique) de
  // l'écho de notre propre commit. Permet de sync l'input local quand
  // filters.search change externalement sans casser le debounce typing.
  const lastCommittedRef = useRef(filters.search);

  useEffect(() => {
    if (filters.search === lastCommittedRef.current) return;
    lastCommittedRef.current = filters.search;
    setSearchInput(filters.search);
  }, [filters.search]);

  function commitSearch(value: string) {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      lastCommittedRef.current = value;
      onFiltersChange({ ...filters, search: value });
    }, 300);
  }

  function handleSearchChange(value: string) {
    setSearchInput(value);
    commitSearch(value);
  }

  function reset() {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    lastCommittedRef.current = "";
    setSearchInput("");
    onFiltersChange(DEFAULT_FILTERS);
  }

  const folderOptions = useMemo(
    () => folders.map((f) => ({ value: f._id, label: f.name })),
    [folders],
  );

  const tagOptions = useMemo(() => {
    const all = new Set<string>();
    for (const i of inspirations) {
      for (const t of i.tags) all.add(t);
    }
    return Array.from(all)
      .sort((a, b) =>
        a.localeCompare(b, "fr", { sensitivity: "base" }),
      )
      .map((t) => ({ value: t, label: t }));
  }, [inspirations]);

  const isDefault = isDefaultFilters(filters);

  return (
    <div className="jv-bibliotheque-filters">
      <div className="jv-bibliotheque-fgrid">
        <div className="jv-bibliotheque-field">
          <label htmlFor="inspirations-search" className="jv-bibliotheque-flabel">
            {tr("recherche")}
          </label>
          <div className="jv-bibliotheque-search">
            <SearchIcon aria-hidden />
            <input
              id="inspirations-search"
              type="search"
              placeholder={tr("titreNotesUrl")}
              value={searchInput}
              onChange={(e) => handleSearchChange(e.target.value)}
            />
          </div>
        </div>
        <FilterMultiSelect
          label={tr("dossier")}
          selectedValues={filters.folderIds as Set<string>}
          onChange={(next) =>
            onFiltersChange({
              ...filters,
              folderIds: next as Set<Id<"folders">>,
            })
          }
          options={folderOptions}
        />
        <FilterMultiSelect
          label={tr("plateforme")}
          selectedValues={filters.plateformes as Set<string>}
          onChange={(next) =>
            onFiltersChange({
              ...filters,
              plateformes: next as Set<Plateforme>,
            })
          }
          options={PLATFORM_OPTIONS}
        />
        <FilterMultiSelect
          label={tr("type")}
          selectedValues={filters.types as Set<string>}
          onChange={(next) =>
            onFiltersChange({
              ...filters,
              types: next as Set<InspirationType>,
            })
          }
          options={TYPE_VALUES.map((v) => ({ value: v, label: tType(v) }))}
        />
        <FilterMultiSelect
          label={tr("tags")}
          selectedValues={filters.tags}
          onChange={(next) => onFiltersChange({ ...filters, tags: next })}
          options={tagOptions}
          allLabel={tagOptions.length === 0 ? tr("aucunTag") : tr("tous")}
        />
      </div>
      <div className="jv-bibliotheque-fbar">
        <button
          type="button"
          role="switch"
          aria-checked={filters.isFavorite}
          className={cn("fc", filters.isFavorite && "on")}
          onClick={() =>
            onFiltersChange({ ...filters, isFavorite: !filters.isFavorite })
          }
        >
          <StarIcon className={cn(filters.isFavorite && "fill-current")} />
          {tr("favorisSeulement")}
        </button>
        {!isDefault && (
          <button type="button" className="lnk" onClick={reset}>
            <RotateCcwIcon className="size-4" />
            {tr("reinitialiser")}
          </button>
        )}
      </div>
    </div>
  );
}
