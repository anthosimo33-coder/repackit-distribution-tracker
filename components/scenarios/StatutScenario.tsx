"use client";

import { useTranslations } from "next-intl";
import { TYPES_SCENARIO, type TypeScenario } from "@/convex/scenarioBible";

/** Ce qu'enregistre la base ; « brouillon » est un ancien statut, montré et tiré comme « actif ». */
export type Statut = "brouillon" | "actif" | "archive";
/** Les deux états qu'on choisit : tiré à l'assignation, ou archivé. */
export type StatutAffiche = "actif" | "archive";

export const statutAffiche = (s: Statut): StatutAffiche => (s === "archive" ? "archive" : "actif");

/** Le statut au format `.st` de la maquette : point vert pour « actif », gris pour « archivé ». */
const CLASSE: Record<StatutAffiche, string> = {
  actif: "st ok",
  archive: "st n",
};

/** Le statut d'un scénario : actif (tiré quand une assignation choisit son thème) ou archivé. */
export function StatutScenario({ statut }: { statut: Statut }) {
  const t = useTranslations("admin.scripts.scenarioStatut");
  const s = statutAffiche(statut);
  return (
    <span className={CLASSE[s]} data-testid="scenario-statut">
      <i aria-hidden />
      {t(s)}
    </span>
  );
}

/** Le libellé d'un type de relation (couple, talking stage…) ; un type inconnu s'affiche tel quel. */
export function useTypeScenario(): (type: string) => string {
  const t = useTranslations("admin.scripts.scenarioType");
  return (type) =>
    (TYPES_SCENARIO as readonly string[]).includes(type) ? t(type as TypeScenario) : type;
}
