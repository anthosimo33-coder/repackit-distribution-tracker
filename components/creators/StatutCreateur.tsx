"use client";

import { ClockIcon, MailIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { creatorStatusBadge, type CreatorStatus } from "@/lib/creator-status";

/**
 * Statut d'une fiche créateur dans le langage de la refonte admin (`.st` de la
 * maquette) : un point quand tout va bien ou que la personne est sortie du
 * parc, une pastille teintée quand l'équipe attend quelque chose d'elle
 * (invitation pas encore acceptée, premiers pas en cours).
 *
 * Admin uniquement : les classes n'agissent que sous `.jv`.
 */
export function StatutCreateur({
  status,
  icone = true,
}: {
  status: CreatorStatus;
  /** Icône dans les pastilles teintées — retirée dans le tableau de
   *  l'annuaire, où chaque pixel de largeur compte. */
  icone?: boolean;
}) {
  const tStatus = useTranslations("admin.creators.status");
  const libelle = tStatus(creatorStatusBadge(status).key);
  switch (status) {
    case "active":
      return (
        <span className="st ok">
          <i />
          {libelle}
        </span>
      );
    case "invited":
      return (
        <span className="st w">
          {icone && <MailIcon className="i" aria-hidden />}
          {libelle}
        </span>
      );
    case "onboarding":
      return (
        <span className="st v">
          {icone && <ClockIcon className="i" aria-hidden />}
          {libelle}
        </span>
      );
    case "churned":
      return (
        <span className="st jv-createurs-st-out">
          <i />
          {libelle}
        </span>
      );
    default:
      return (
        <span className="st n">
          <i />
          {libelle}
        </span>
      );
  }
}
