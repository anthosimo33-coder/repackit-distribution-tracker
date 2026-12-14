"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useQuery } from "convex/react";
import {
  useProjectMutation,
  useProjectQueryEnVeille,
} from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import { ArrowLeftIcon, FilmIcon, SearchIcon } from "lucide-react";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import { ShortSourcesTable } from "@/components/shorts/sources/ShortSourcesTable";
import { ShortSourcesSkeleton } from "@/components/shorts/sources/ShortSourcesSkeleton";
import { useProjectPath } from "@/components/project/ProjectProvider";
import { formatNumber } from "@/lib/format";
import { useIntlLocale } from "@/lib/use-intl-locale";

/**
 * Bibliothèque sources (/shorts/sources) — matrice sourceId × plateforme.
 *
 * Sous-route de /shorts (sidebar reste sur "Shorts" via startsWith). Pattern
 * index calqué sur /biblio-hooks : header + barre filtres + table.
 *
 * Filtre couverture : Tous / Partiels (1-2 plateformes) / Complets (3). Note :
 * un sourceId n'apparaît qu'une fois posté quelque part, donc total ∈ {1,2,3}
 * (jamais 0) — pas de segment "Disponibles" (vide par construction).
 */
type CoverageFilter = "all" | "partial" | "complete";
const FILTERS: { key: CoverageFilter; label: string }[] = [
  { key: "all", label: "Tous" },
  { key: "partial", label: "Partiels" },
  { key: "complete", label: "Complets" },
];

export default function ShortSourcesPage() {
  const loc = useIntlLocale();
  const projectPath = useProjectPath();
  const sources = useProjectQueryEnVeille(api.publications.listSources, {});
  const [search, setSearch] = useState("");
  const [coverageFilter, setCoverageFilter] = useState<CoverageFilter>("all");

  const filtered = useMemo(() => {
    if (!sources) return [];
    const q = search.trim().toLowerCase();
    return sources.filter((s) => {
      if (
        coverageFilter === "partial" &&
        !(s.coverage.total === 1 || s.coverage.total === 2)
      ) {
        return false;
      }
      if (coverageFilter === "complete" && s.coverage.total !== 3) {
        return false;
      }
      if (q && !s.sourceId.includes(q)) return false;
      return true;
    });
  }, [sources, search, coverageFilter]);

  return (
    <div className="main">
      <AdminPageHeader
        title="Bibliothèque sources"
        subtitle={
          <Link href={projectPath("/shorts")} className="jv-scripts-back">
            <ArrowLeftIcon />
            Retour aux Shorts
          </Link>
        }
      />

      <section className="card">
        <div className="jv-scripts-filters">
          <div className="flex min-w-[220px] flex-1 flex-col gap-[7px]">
            <label htmlFor="source-search" className="jv-scripts-cap pl-1 leading-tight">
              Recherche
            </label>
            <div className="jv-scripts-srch">
              <SearchIcon aria-hidden />
              <input
                id="source-search"
                placeholder="Nom de source…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
          </div>
          <div className="flex flex-col gap-[7px]">
            <span className="jv-scripts-cap pl-1 leading-tight">Couverture</span>
            <div className="seg jv-scripts-seg">
              {FILTERS.map((f) => (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => setCoverageFilter(f.key)}
                  aria-pressed={coverageFilter === f.key}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>
          <p className="gp ml-auto self-end !mt-0 pb-3">
            {sources === undefined
              ? "Chargement…"
              : `${formatNumber(filtered.length, loc)} source${
                  filtered.length > 1 ? "s" : ""
                }${
                  filtered.length !== sources.length
                    ? ` sur ${formatNumber(sources.length, loc)}`
                    : ""
                }`}
          </p>
        </div>

        {sources === undefined ? (
          <ShortSourcesSkeleton />
        ) : filtered.length === 0 ? (
          <EmptyState hasAny={sources.length > 0} />
        ) : (
          <ShortSourcesTable sources={filtered} />
        )}
      </section>
    </div>
  );
}

function EmptyState({ hasAny }: { hasAny: boolean }) {
  return (
    <div className="jv-scripts-empty">
      <FilmIcon />
      <p>
        {hasAny
          ? "Aucune source ne correspond à ces filtres."
          : "Aucune source de Short pour l'instant."}
      </p>
      {!hasAny && <p>Les sourceId saisis sur les Shorts apparaîtront ici.</p>}
    </div>
  );
}
