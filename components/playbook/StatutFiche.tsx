"use client";

import { useTranslations } from "next-intl";
import type { StatutFiche as Statut } from "@/convex/playbookFiche";

/**
 * Le statut au format `.st` de la maquette : vert pour ce qui est prouvé,
 * violet pour ce qui se teste, ambre pour ce qui s'use, gris sinon.
 */
const CLASSE: Record<Statut, string> = {
  prouve: "st ok",
  en_test: "st v",
  hypothese: "st n",
  en_usure: "st w",
  retire: "st n dim2",
};

/** Le statut d'une fiche de playbook : prouvé, en test, hypothèse, en usure, retiré. */
export function StatutFiche({ statut }: { statut: Statut }) {
  const t = useTranslations("admin.scripts.playbookStatut");
  return (
    <span className={CLASSE[statut]} data-testid="playbook-statut">
      {(statut === "prouve" || statut === "hypothese" || statut === "retire") && <i aria-hidden />}
      {t(statut)}
    </span>
  );
}
