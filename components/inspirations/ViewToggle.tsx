"use client";

import { LayoutGridIcon, ListIcon } from "lucide-react";
import { useTranslations } from "next-intl";

/**
 * Batch H — toggle Grid/List pour /inspirations. URL param ?view=grid|list
 * est la source de vérité (decision tranchée #1). Composant 100% controlled,
 * pas de useState local.
 *
 * Refonte : contrôle segmenté de la maquette (`.seg`), en icônes, à la hauteur
 * des pilules d'une tête de carte (`jv-bibliotheque-seg`).
 */
export function ViewToggle({
  value,
  onChange,
}: {
  value: "grid" | "list";
  onChange: (next: "grid" | "list") => void;
}) {
  const tr = useTranslations("admin.library.ViewToggle");
  return (
    <div
      role="group"
      aria-label={tr("vueGrilleOuListe")}
      className="jv-bibliotheque-seg"
    >
      <button
        type="button"
        aria-label={tr("vueGrille")}
        aria-pressed={value === "grid"}
        onClick={() => onChange("grid")}
      >
        <LayoutGridIcon />
      </button>
      <button
        type="button"
        aria-label={tr("vueListe")}
        aria-pressed={value === "list"}
        onClick={() => onChange("list")}
      >
        <ListIcon />
      </button>
    </div>
  );
}
