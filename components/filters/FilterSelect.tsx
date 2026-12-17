"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export const FILTER_ALL = "all";

/**
 * Single-select filtre catégoriel partagé entre tracker / hooks / dashboard.
 * Extrait de l'inline tracker pour pouvoir évoluer en parallèle de
 * <FilterMultiSelect> sans toucher chaque page. Le sentinel "all" représente
 * "aucun filtre" — il est volontairement séparé du domaine des valeurs.
 */
export function FilterSelect({
  label,
  value,
  onChange,
  options,
  allLabel,
  width,
  icon,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: string[];
  allLabel: string;
  width?: string;
  /** Visuel devant une valeur (ex. logo de plateforme), dans la liste et le déclencheur. */
  icon?: (value: string) => ReactNode;
}) {
  const libelle = (o: string) =>
    icon ? (
      <span className="inline-flex min-w-0 items-center gap-2">
        {icon(o)}
        <span className="truncate">{o}</span>
      </span>
    ) : (
      o
    );
  return (
    <div className="flex flex-col gap-1.5 admin:gap-[7px]">
      {/* App interne (`admin:`) : mêmes capitales et même pilule que
          FilterMultiSelect. Hors admin, rendu inchangé. */}
      <label className="text-xs font-medium text-slate-600 admin:pl-1 admin:leading-tight admin:tracking-[.07em] admin:text-[var(--jv-tx3)] admin:uppercase">{label}</label>
      <Select value={value} onValueChange={(v) => v !== null && onChange(v)}>
        <SelectTrigger
          className={cn(
            "admin:h-10 admin:data-[size=default]:h-10 admin:rounded-full admin:border-transparent admin:pr-3 admin:pl-4 admin:text-[14.5px] admin:font-medium admin:shadow-[inset_0_0_0_1px_var(--jv-ctl-bd)]",
            width,
          )}
        >
          <SelectValue>{value === FILTER_ALL ? allLabel : libelle(value)}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={FILTER_ALL}>{allLabel}</SelectItem>
          {options.map((o) => (
            <SelectItem key={o} value={o}>
              {libelle(o)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
