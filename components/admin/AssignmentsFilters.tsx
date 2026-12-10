"use client";

import { FilterXIcon } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { FilterMultiSelect } from "@/components/filters/FilterMultiSelect";
import type { FilterMultiSelectOption } from "@/components/filters/FilterMultiSelect";
import type { CalendarStatusFilter } from "@/components/calendar/calendar-status-meta";
import { cn } from "@/lib/utils";
import { useTranslations } from "next-intl";
import { STATUS_FILTER_OPTIONS } from "@/lib/assignment-status-filter";

/** Sélecteurs en pilule de 40 px (`.dd` de la maquette, au gabarit de la barre). */
const PILL =
  "h-10 data-[size=default]:h-10 rounded-full border-transparent pr-3 pl-4 text-[14.5px] font-medium shadow-[inset_0_0_0_1px_var(--jv-ctl-bd)]";
/** Menus déroulants : coins de sous-bloc, racine `jv` (ils vivent dans <body>). */
const MENU = "jv rounded-[18px] p-1.5";

// Libellés : `admin.assignments.statusFilter.<valeur>` (le statut de PRODUCTION).
export const STATUS_OPTIONS = STATUS_FILTER_OPTIONS;

/** Options du filtre de STATUT CALENDRIER (vue calendrier). Même axe que la
 *  pastille : à l'heure / en avance / en retard / manqué / prévu (≠ statut de
 *  PRODUCTION). */
export const CAL_STATUS_OPTIONS = [
  "all",
  "on_time",
  "early",
  "late",
  "missed",
  "scheduled",
] as const satisfies readonly CalendarStatusFilter[];

/** Filtre d'ORIGINE : nos missions, ou les vidéos en plus des créateurs. */
export const KIND_OPTIONS = ["all", "missions", "extra"] as const;
export type AssignmentKindFilter = (typeof KIND_OPTIONS)[number];

export type AssignmentsFiltersProps = {
  viewMode: "list" | "calendar";
  creatorIds: Set<string>;
  onCreatorIdsChange: (next: Set<string>) => void;
  creatorOptions: FilterMultiSelectOption[];
  /** Section repliée du filtre créateur (créatrices sorties du parc). */
  creatorFolded: { section: string; showLabel: string; hideLabel: string };
  countryCodes: Set<string>;
  onCountryCodesChange: (next: Set<string>) => void;
  countryOptions: FilterMultiSelectOption[];
  campaignIds: Set<string>;
  onCampaignIdsChange: (next: Set<string>) => void;
  campaignOptions: FilterMultiSelectOption[];
  campaignTriggerLabel: string;
  statusFilter: string;
  onStatusFilterChange: (next: string) => void;
  calStatusFilter: CalendarStatusFilter;
  onCalStatusFilterChange: (next: CalendarStatusFilter) => void;
  overdueOnly: boolean;
  onOverdueOnlyChange: (next: boolean) => void;
  kindFilter: AssignmentKindFilter;
  onKindFilterChange: (next: AssignmentKindFilter) => void;
  activeFilterCount: number;
  onReset: () => void;
  /**
   * `stacked` : un contrôle par ligne, pleine largeur (panneau mobile).
   * `inline` : la barre historique du desktop, contrôles à largeur fixe.
   */
  layout: "inline" | "stacked";
};

/**
 * Les CONTRÔLES de filtre de l'onglet Assignments, sans la mise en page qui les
 * entoure. Deux hôtes : la barre d'outils desktop (`inline`) et le panneau
 * mobile (`stacked`) — un seul des deux est monté à la fois (cf. useIsCompact),
 * donc aucun libellé n'existe en double dans le DOM.
 *
 * Le filtre de statut change d'AXE selon la vue (production en liste, calendrier
 * en calendrier) mais garde sa place : c'est le même geste pour l'utilisateur.
 */
export function AssignmentsFilters({
  viewMode,
  creatorIds,
  onCreatorIdsChange,
  creatorOptions,
  creatorFolded,
  countryCodes,
  onCountryCodesChange,
  countryOptions,
  campaignIds,
  onCampaignIdsChange,
  campaignOptions,
  campaignTriggerLabel,
  statusFilter,
  onStatusFilterChange,
  calStatusFilter,
  onCalStatusFilterChange,
  overdueOnly,
  onOverdueOnlyChange,
  kindFilter,
  onKindFilterChange,
  activeFilterCount,
  onReset,
  layout,
}: AssignmentsFiltersProps) {
  const tr = useTranslations("admin.assignments.AssignmentsFilters");
  const tStatus = useTranslations("admin.assignments.statusFilter");
  const tCal = useTranslations("admin.assignments.calStatusFilter");
  const stacked = layout === "stacked";
  const fieldWidth = (w: string) => (stacked ? "w-full" : w);

  return (
    <div
      className={cn(
        stacked
          ? "flex flex-col gap-4"
          : "flex flex-wrap items-end gap-3",
      )}
    >
      {/* Créateur MULTI (Set vide = tous) — partagé liste + calendrier. Les
          créatrices sorties du parc sont REPLIÉES en fin de menu : sur Snytch,
          elles faisaient 15 noms sur 27. Recherche : on vise un prénom. */}
      <FilterMultiSelect
        label={tr("createur")}
        selectedValues={creatorIds}
        onChange={onCreatorIdsChange}
        options={creatorOptions}
        sectionLabels={{ inactive: tr("inactives") }}
        folded={creatorFolded}
        searchable
        allLabel={tr("tousCreateurs")}
        width={fieldWidth("w-44")}
      />

      {/* Pays CIBLÉ MULTI — celui des comptes que vise l'assignation. */}
      <FilterMultiSelect
        label={tr("pays")}
        selectedValues={countryCodes}
        onChange={onCountryCodesChange}
        options={countryOptions}
        allLabel={tr("tousPays")}
        width={fieldWidth("w-40")}
      />

      {/* Campagne de scripts MULTI (Set vide = toutes) — partagé liste +
          calendrier. Le déclencheur NOMME la sélection au lieu d'afficher
          « N sélectionnés » : un filtre persistant doit se lire d'un coup
          d'œil au retour sur la page. */}
      <FilterMultiSelect
        label={tr("campagne")}
        selectedValues={campaignIds}
        onChange={onCampaignIdsChange}
        options={campaignOptions}
        sectionLabels={{ active: "Actives", archived: tr("archivees") }}
        allLabel={tr("toutesCampagnes")}
        triggerLabel={campaignTriggerLabel}
        width={fieldWidth("w-56")}
      />

      {/* ORIGINE : missions de l'équipe ou vidéos en plus des créateurs. */}
      <div className="jv-missions-fx">
        <span className="l">{tr("origine")}</span>
        <Select
          value={kindFilter}
          onValueChange={(v) => v && onKindFilterChange(v as AssignmentKindFilter)}
        >
          <SelectTrigger
            className={cn(PILL, fieldWidth("w-40"))}
            aria-label={tr("filtrerParOrigine")}
            data-testid="assignments-kind-filter"
          >
            <SelectValue>{tr(`kind.${kindFilter}`)}</SelectValue>
          </SelectTrigger>
          <SelectContent className={MENU}>
            {KIND_OPTIONS.map((o) => (
              <SelectItem key={o} value={o}>
                {tr(`kind.${o}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Filtre STATUT — MÊME emplacement, axe selon la vue : production en
          liste, calendrier (à l'heure/en retard/manqué/prévu) en calendrier. */}
      <div className="jv-missions-fx">
        <span className="l">{tr("statut")}</span>
        {viewMode === "calendar" ? (
          <Select
            value={calStatusFilter}
            onValueChange={(v) =>
              v && onCalStatusFilterChange(v as CalendarStatusFilter)
            }
          >
            <SelectTrigger
              className={cn(PILL, fieldWidth("w-40"))}
              aria-label={tr("filtrerParStatutCalendrier")}
            >
              <SelectValue>{tCal(calStatusFilter)}</SelectValue>
            </SelectTrigger>
            <SelectContent className={MENU}>
              {CAL_STATUS_OPTIONS.map((o) => (
                <SelectItem key={o} value={o}>
                  {tCal(o)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <Select
            value={statusFilter}
            onValueChange={(v) => v && onStatusFilterChange(v)}
          >
            <SelectTrigger
              className={cn(PILL, fieldWidth("w-40"))}
              aria-label={tr("filtrerParStatut")}
            >
              <SelectValue>{tStatus(statusFilter as (typeof STATUS_OPTIONS)[number])}</SelectValue>
            </SelectTrigger>
            <SelectContent className={MENU}>
              {STATUS_OPTIONS.map((o) => (
                <SelectItem key={o} value={o}>
                  {tStatus(o)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>

      {/* Interrupteur en pilule : elle se remplit d'encre quand il est actif.
          La case reste une vraie case (rôle `checkbox`), la pilule en est le
          libellé cliquable — 40 px de haut, une cible tactile confortable. */}
      <label
        className={cn(
          "jv-missions-tog",
          overdueOnly && "on",
          stacked && "w-full",
        )}
      >
        <Checkbox
          checked={overdueOnly}
          onCheckedChange={(c) => onOverdueOnlyChange(c === true)}
          className={cn(
            "border-[var(--jv-ol-bd)]",
            overdueOnly &&
              "data-checked:border-[var(--jv-sel-tx)] data-checked:bg-[var(--jv-sel-tx)] data-checked:text-[var(--jv-sel-bg)]",
          )}
        />
        {tr("enRetardSeulement")}
      </label>

      {/* Le filtre campagne PERSISTE d'une visite à l'autre : sans un repère
          franc, revenir trois jours plus tard sur une liste restreinte se lit
          comme « des assignations ont disparu ». Ce bouton n'apparaît QUE
          lorsqu'un filtre est actif — il est alors à la fois le signal et le
          remède. */}
      {activeFilterCount > 0 && (
        <button
          type="button"
          className={cn("jv-missions-vp", stacked && "w-full justify-center")}
          onClick={onReset}
        >
          <FilterXIcon />
          {tr("reinitialiserFiltre", { activeFilterCount: activeFilterCount })}
        </button>
      )}
    </div>
  );
}
