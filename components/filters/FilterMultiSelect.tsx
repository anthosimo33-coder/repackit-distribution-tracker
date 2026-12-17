"use client";

import { useMemo, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CheckIcon,
  SearchIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { normaliser } from "@/lib/search-match";
import { useTranslations } from "next-intl";

export type FilterMultiSelectOption = {
  value: string;
  label: string;
  /**
   * Effectif derrière l'option, rendu en suffixe « (46) ». Évite de cocher une
   * entrée pour découvrir qu'elle ne contient qu'une ligne. Absent = rien affiché.
   */
  count?: number;
  /**
   * Regroupement optionnel. Deux options consécutives de sections différentes
   * font apparaître un intertitre — l'ORDRE reste entièrement décidé par
   * l'appelant (aucun tri interne), ce qui permet p.ex. un classement par
   * effectif décroissant à l'intérieur de chaque section.
   */
  section?: string;
  /** Rendu atténué (option encore sélectionnable mais secondaire, ex. archivée). */
  muted?: boolean;
  /**
   * Visuel posé devant le libellé (ex. logo de plateforme), dans la liste ET
   * dans le déclencheur pour les options cochées.
   */
  icon?: ReactNode;
};

/**
 * Multi-select filtre catégoriel. Sémantique : un Set vide = "tous"
 * (aucun filtre actif), Set non vide = matching = selectedSet.has(value).
 *
 * Distinct de <FilterSelect> (binaire vs catégoriel) : pas fusionnable sans
 * complexifier le contrat — séparation gardée volontairement.
 *
 * Trigger : "allLabel" si Set vide, "X sélectionnés" si > 1, valeur unique si 1.
 * Le Popover reste ouvert après chaque toggle (le user en sélectionne plusieurs).
 */
export function FilterMultiSelect({
  label,
  selectedValues,
  onChange,
  options,
  allLabel = "Tous",
  width,
  sectionLabels,
  triggerLabel: triggerLabelOverride,
  searchable = false,
  folded,
}: {
  label: string;
  selectedValues: Set<string>;
  onChange: (next: Set<string>) => void;
  options: FilterMultiSelectOption[];
  allLabel?: string;
  width?: string;
  /** Intertitre affiché par clé de section (clé absente = pas d'intertitre). */
  sectionLabels?: Record<string, string>;
  /**
   * Remplace le libellé du déclencheur. Sans lui, le comportement historique est
   * conservé (nom unique, sinon « N sélectionnés »).
   */
  triggerLabel?: string;
  /**
   * Champ de recherche en tête du menu — pour les listes de noms, où l'on sait
   * ce qu'on cherche. Filtre les libellés par SOUS-CHAÎNE, accents ignorés.
   */
  searchable?: boolean;
  /**
   * Section REPLIÉE par défaut (ex. créatrices sorties du parc) : ses options
   * ne s'affichent qu'après un clic sur le bouton de dépli, en fin de liste.
   * Trois exceptions, pour ne jamais rien rendre introuvable : une option
   * COCHÉE reste visible (un lien profond peut en sélectionner une), une
   * RECHERCHE en cours les parcourt aussi, et le bouton dit combien il en cache.
   */
  folded?: {
    section: string;
    /** Libellé du bouton de dépli, effectif compris (« Inactives (15) »). */
    showLabel: string;
    hideLabel: string;
  };
}) {
  const tr = useTranslations("admin.common.FilterMultiSelect");
  const [open, setOpen] = useState(false);
  const [recherche, setRecherche] = useState("");
  const [deplie, setDeplie] = useState(false);
  const q = normaliser(recherche);

  // Ce que le menu MONTRE. « Tout sélectionner » et son compteur portent sur
  // cette liste-là : cocher « tout » pendant une recherche ne doit pas cocher
  // ce qu'on ne voit pas.
  const visibles = useMemo(
    () =>
      options.filter((o) => {
        if (q !== "") return normaliser(o.label).includes(q);
        if (folded && o.section === folded.section && !deplie)
          return selectedValues.has(o.value);
        return true;
      }),
    [options, q, folded, deplie, selectedValues],
  );
  const nbReplies = folded
    ? options.filter((o) => o.section === folded.section).length
    : 0;

  const triggerLabel = useMemo(() => {
    if (triggerLabelOverride !== undefined) return triggerLabelOverride;
    if (selectedValues.size === 0) return allLabel;
    if (selectedValues.size === 1) {
      const only = Array.from(selectedValues)[0];
      return options.find((o) => o.value === only)?.label ?? only;
    }
    return tr("selectionnes", { size: selectedValues.size });
  }, [selectedValues, options, allLabel, triggerLabelOverride]);

  // Les visuels des options cochées, repris dans le déclencheur (« [logo] TikTok »,
  // « [logo][logo] 2 sélectionnés ») — seulement si TOUTES en ont un.
  const triggerIcons = useMemo(() => {
    if (triggerLabelOverride !== undefined || selectedValues.size === 0) return null;
    const coches = options.filter((o) => selectedValues.has(o.value));
    if (coches.length !== selectedValues.size || coches.some((o) => o.icon === undefined))
      return null;
    return coches.map((o) => <span key={o.value} className="inline-flex">{o.icon}</span>);
  }, [options, selectedValues, triggerLabelOverride]);

  const allSelected =
    visibles.length > 0 && visibles.every((o) => selectedValues.has(o.value));

  function toggle(value: string) {
    const next = new Set(selectedValues);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    onChange(next);
  }

  function selectAll() {
    onChange(new Set([...selectedValues, ...visibles.map((o) => o.value)]));
  }

  function deselectAll() {
    const next = new Set(selectedValues);
    for (const o of visibles) next.delete(o.value);
    onChange(next);
  }

  return (
    <div className="flex flex-col gap-1.5 admin:gap-[7px]">
      {/* App interne (`admin:`) : capitales grises des en-têtes de la maquette.
          Hors admin (pages publiques, portail), rendu inchangé. */}
      <label className="text-xs font-medium text-slate-600 admin:pl-1 admin:leading-tight admin:tracking-[.07em] admin:text-[var(--jv-tx3)] admin:uppercase">{label}</label>
      <Popover
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          // Une recherche oubliée ne doit pas amputer la liste à la réouverture.
          if (!o) setRecherche("");
        }}
      >
        <PopoverTrigger
          render={
            <Button
              variant="outline"
              role="combobox"
              aria-expanded={open}
              size="sm"
              className={cn(
                "h-9 justify-between gap-2 px-3 font-normal",
                // Pilule `.dd` de la maquette (40 px, fond de contrôle).
                "admin:h-10 admin:rounded-full admin:border-transparent admin:bg-[var(--jv-ctl)] admin:pr-3 admin:pl-4 admin:text-[14.5px] admin:font-medium admin:text-[var(--jv-ctl-tx)] admin:shadow-[inset_0_0_0_1px_var(--jv-ctl-bd)] admin:hover:bg-[var(--jv-ctl)] admin:hover:shadow-[inset_0_0_0_1px_var(--jv-ol-bd)]",
                selectedValues.size === 0 && "text-slate-500 admin:text-[var(--jv-tx2)]",
                width,
              )}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                {triggerIcons && (
                  <span className="flex shrink-0 items-center gap-0.5">{triggerIcons}</span>
                )}
                <span className="truncate">{triggerLabel}</span>
              </span>
              <ChevronDownIcon className="size-3.5 shrink-0 opacity-60 admin:size-4" />
            </Button>
          }
        />
        <PopoverContent
          // Largeur ADAPTÉE au contenu, bornée. À 220 px fixes, deux campagnes
          // dont les noms ne divergent qu'après 20 caractères se rendaient
          // identiques (« Format 3 - POV Dem… ») — on ne pouvait plus les
          // distinguer pour cocher la bonne.
          // Le plafond est BORNÉ PAR L'ÉCRAN : à 420 px fixes sur un téléphone
          // de 375 px, la liste débordait hors du viewport et les noms de
          // campagne repartaient sous le bord droit.
          className="w-max min-w-[220px] max-w-[min(420px,calc(100vw-2rem))] p-1 admin:rounded-[18px] admin:p-1.5"
          align="start"
        >
          {searchable && (
            <div className="relative px-1 pb-1.5">
              <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-[60%] text-slate-400 admin:left-4 admin:text-[var(--jv-tx3)]" />
              <input
                type="search"
                value={recherche}
                onChange={(e) => setRecherche(e.target.value)}
                placeholder={tr("rechercher")}
                aria-label={tr("rechercherDans", { label })}
                className="h-8 w-full rounded-md border border-slate-200 bg-white pr-2 pl-7 text-sm outline-none placeholder:text-slate-400 focus:border-slate-300 admin:h-9 admin:rounded-full admin:border-transparent admin:bg-[var(--jv-ctl)] admin:pl-8 admin:shadow-[inset_0_0_0_1px_var(--jv-ctl-bd)] admin:placeholder:text-[var(--jv-tx3)] admin:focus:shadow-[inset_0_0_0_1px_var(--jv-ol-bd)]"
              />
            </div>
          )}
          <div className="flex items-center justify-between border-b border-slate-100 px-2 pb-1.5 admin:border-[var(--jv-line)] admin:px-2.5 admin:pt-1 admin:pb-2">
            <button
              type="button"
              onClick={allSelected ? deselectAll : selectAll}
              className="text-xs font-medium text-slate-600 hover:text-slate-900 admin:text-[13px] admin:font-semibold admin:text-[var(--jv-v-tx)] admin:hover:text-[var(--jv-v-tx)]"
            >
              {allSelected ? tr("toutDeselectionner") : tr("toutSelectionner")}
            </button>
            {selectedValues.size > 0 && q === "" && (
              <span className="text-xs text-slate-400">
                {selectedValues.size}/{options.length}
              </span>
            )}
          </div>
          {/* Ancre de test : les `<select>` natifs d'un écran exposent EUX AUSSI
              des `role="option"` (« Grouper par », « Trier par »…). Un
              `getByRole("option")` non scopé les ramasse et une spec croit le
              popover ouvert alors qu'il ne l'est pas. */}
          {/* Hauteur BORNÉE : à 27 créatrices, le menu descendait sous le bas
              de l'écran et masquait toute la page. */}
          <ul
            data-testid="filtre-options"
            className="max-h-[min(22rem,60vh)] space-y-0.5 overflow-y-auto pt-1"
          >
            {visibles.length === 0 && q !== "" && (
              <li className="px-2 py-2 text-sm text-slate-400">
                {tr("aucunResultat")}
              </li>
            )}
            {visibles.map((o, i) => {
              const checked = selectedValues.has(o.value);
              // Intertitre au CHANGEMENT de section (l'ordre vient de l'appelant).
              const prev = i > 0 ? visibles[i - 1].section : undefined;
              const heading =
                o.section !== undefined && o.section !== prev
                  ? sectionLabels?.[o.section]
                  : undefined;
              return (
                <li key={o.value}>
                  {heading !== undefined && (
                    <div className="px-2 pt-2 pb-1 text-[11px] font-medium uppercase tracking-wider text-slate-400 admin:px-2.5 admin:pt-2.5 admin:text-xs admin:tracking-[.07em] admin:text-[var(--jv-tx3)]">
                      {heading}
                    </div>
                  )}
                  <button
                    type="button"
                    role="option"
                    aria-selected={checked}
                    onClick={() => toggle(o.value)}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm",
                      "admin:min-h-9 admin:gap-2.5 admin:rounded-xl admin:px-2.5 admin:text-[14px]",
                      checked
                        ? "bg-slate-100 text-slate-900 admin:bg-[var(--jv-row-hov)] admin:text-[var(--jv-tx)]"
                        : "text-slate-700 hover:bg-slate-50 admin:text-[var(--jv-tx2)] admin:hover:bg-[var(--jv-row-hov)] admin:hover:text-[var(--jv-tx)]",
                    )}
                  >
                    <span
                      className={cn(
                        "flex size-4 shrink-0 items-center justify-center rounded border border-slate-300 admin:rounded-[5px] admin:border-[var(--jv-ol-bd)]",
                        checked && "border-primary bg-primary text-primary-foreground",
                      )}
                    >
                      <CheckIcon
                        className={cn("size-3", !checked && "opacity-0")}
                      />
                    </span>
                    {o.icon !== undefined && (
                      <span className="inline-flex shrink-0">{o.icon}</span>
                    )}
                    <span
                      className={cn(
                        "flex-1 truncate",
                        o.muted && !checked && "text-slate-500 italic",
                      )}
                    >
                      {o.label}
                    </span>
                    {o.count !== undefined && (
                      <span className="shrink-0 text-xs tabular-nums text-slate-400">
                        {o.count}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
            {folded && nbReplies > 0 && q === "" && (
              <li>
                <button
                  type="button"
                  onClick={() => setDeplie((d) => !d)}
                  aria-expanded={deplie}
                  className="mt-1 flex w-full items-center gap-1.5 rounded-md border-t border-slate-100 px-2 pt-2 pb-1.5 text-left text-xs font-medium text-slate-500 hover:text-slate-800"
                >
                  <ChevronRightIcon
                    className={cn("size-3.5 transition-transform", deplie && "rotate-90")}
                  />
                  {deplie ? folded.hideLabel : folded.showLabel}
                </button>
              </li>
            )}
          </ul>
        </PopoverContent>
      </Popover>
    </div>
  );
}
