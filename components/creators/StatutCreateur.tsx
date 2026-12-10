"use client";

import { useTranslations } from "next-intl";
import { creatorStatusBadge, type CreatorStatus } from "@/lib/creator-status";
import { cn } from "@/lib/utils";

/**
 * Teinte de chaque statut dans la liste Créateurs (maquette du 10/12) : la
 * pilule de statut, l'anneau autour du visage et la barre « L'équipe en un
 * coup d'œil » parlent la MÊME couleur.
 *
 *   ok → actif (vert) · i → onboarding (bleu) · w → invité (ambre)
 *   n  → en pause (gris) · r → parti (rouge)
 */
export const TEINTE_STATUT: Record<CreatorStatus, "ok" | "i" | "w" | "n" | "r"> = {
  active: "ok",
  onboarding: "i",
  invited: "w",
  paused: "n",
  churned: "r",
};

/**
 * Statut d'une fiche créateur : pilule teintée (`.pl` de la maquette, portée
 * dans app/refonte/createurs.css sous `jv-createurs-statut`), un point puis le
 * libellé.
 *
 * Admin uniquement : les classes n'agissent que sous `.jv`.
 */
export function StatutCreateur({ status }: { status: CreatorStatus }) {
  const tStatus = useTranslations("admin.creators.status");
  return (
    <span className={cn("jv-createurs-statut", TEINTE_STATUT[status] ?? "n")}>
      <i aria-hidden />
      {tStatus(creatorStatusBadge(status).key)}
    </span>
  );
}
