"use client";

import { useState } from "react";
import { ActionDashboard } from "@/components/admin/ActionDashboard";
import { PropositionsClaude } from "@/components/mcp/PropositionsClaude";
import { YouTubeSyncButton } from "@/components/admin/YouTubeSyncButton";
import { ApifySyncButton } from "@/components/admin/ApifySyncButton";
import {
  TrackerDataView,
  useTrackerFilterState,
} from "@/components/tracker/TrackerDataView";
import { TrackerShareMode } from "@/components/share/TrackerShareMode";
import { usePermissions } from "@/components/project/use-permissions";
import { useProject } from "@/components/project/ProjectProvider";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import { IC, Ic } from "@/components/admin/ActionDashboardUi";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";

type DashboardView = "action" | "tracker";

/**
 * Dashboard d'accueil admin. Deux vues basculables (contrôle segmenté de
 * l'en-tête, état local — pas de paramètre d'URL) :
 *  - "action" (par DÉFAUT) : la maquette du 10/12/2026 — warmups, argent à
 *    verser, alarmes, décisions, vues et posts des 48 h (cf ActionDashboard).
 *  - "tracker" : data des posts publiés — filtres libres (dates Du/Au +
 *    créateur/compte/plateforme/format/campagne) pilotant stats globales + liste
 *    détaillée + charts (cf TrackerDataView).
 */
export default function DashboardPage() {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.dashboard.DashboardPage");
  const { project } = useProject();
  const [view, setView] = useState<DashboardView>("action");
  // Mode partage : le Tracker cède la place à son aperçu public (cf
  // TrackerShareMode). Réservé au bloc `content.share`.
  const [sharing, setSharing] = useState(false);
  // Filtres du Tracker tenus ICI : ils survivent au mode partage, qui les
  // reprend comme point de départ.
  const trackerFilters = useTrackerFilterState();
  const droits = usePermissions();
  const canShare = droits.has("content.share");

  const today = new Date().toLocaleDateString(loc, {
    day: "2-digit",
    month: "long",
    year: "numeric",
  });
  // « Jeudi 10 décembre » — la ligne de la maquette, suivie du projet.
  const jour = new Date().toLocaleDateString(loc, {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  const jourCap = jour.charAt(0).toLocaleUpperCase(loc) + jour.slice(1);

  return (
    <div className="main">
      <AdminPageHeader
        title={view === "action" ? tr("bonjour") : tr("vueTracker")}
        subtitle={
          view === "action"
            ? `${jourCap} · ${project.name}`
            : tr("dataDesPostsPublies", { today: today })
        }
        actions={
          sharing ? null : (
            <>
              {view === "tracker" && (
                <span className="jv-dashboard-sync">
                  <YouTubeSyncButton />
                  <ApifySyncButton />
                </span>
              )}
              {view === "tracker" && canShare && (
                <button type="button" className="wp pp h-11" onClick={() => setSharing(true)}>
                  <Ic d={IC.share} className="s" />
                  {tr("partager")}
                </button>
              )}
              <ViewToggle value={view} onChange={setView} />
            </>
          )
        }
      />

      {view === "action" ? (
        <>
          <PropositionsClaude />
          <ActionDashboard onOpenTracker={() => setView("tracker")} />
        </>
      ) : sharing ? (
        <TrackerShareMode
          initialFilters={trackerFilters}
          onExit={() => setSharing(false)}
        />
      ) : (
        <TrackerDataView filters={trackerFilters} />
      )}
    </div>
  );
}

/**
 * Bascule Action / Tracker — le `.seg` de la maquette. Groupe de RADIOS (et
 * non d'onglets) : les e2e la pilotent par `getByRole("radio")`.
 */
function ViewToggle({
  value,
  onChange,
}: {
  value: DashboardView;
  onChange: (v: DashboardView) => void;
}) {
  const tr = useTranslations("admin.dashboard.ViewToggle");
  const options: { value: DashboardView; label: string }[] = [
    { value: "action", label: tr("action") },
    { value: "tracker", label: tr("tracker") },
  ];
  return (
    <div role="radiogroup" aria-label={tr("vueDuDashboard")} className="seg jv-dashboard-seg">
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          role="radio"
          aria-checked={value === opt.value}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}
