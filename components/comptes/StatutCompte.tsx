"use client";

import {
  getEffectiveStatus,
  getStatusBadge,
  WARMUP_DONE_CONFIG,
  type CompteStatus,
} from "@/lib/compte-status";
import { useLabel } from "@/lib/use-label";

/**
 * Statut d'un compte dans le langage de la refonte admin (`.st` de la
 * maquette). Même décision que `getStatusBadge` (warmup J+x/N, « À valider »
 * une fois le warmup au bout) — seule la forme change :
 *   - actif : point vert ;
 *   - warmup en cours : pastille ambre (il se passe quelque chose) ;
 *   - à valider : pastille violette (l'équipe doit agir) ;
 *   - shadowban : pastille rouge (alarme) ;
 *   - archivé : point gris.
 *
 * Admin uniquement (fiche créateur, liste et fiche des comptes) : les classes
 * n'agissent que sous `.jv`.
 */
export function StatutCompte({
  compte,
}: {
  compte: {
    status?: CompteStatus;
    actif?: boolean;
    warmupStartedAt?: number;
    warmupProtocol?: { dailyChecks?: string[] } | null;
    targetDays: number;
  };
}) {
  const tLabel = useLabel();
  const badge = getStatusBadge(compte);
  const libelle = tLabel(badge.labelKey, badge.params);
  if (badge === WARMUP_DONE_CONFIG) {
    return <span className="st v">{libelle}</span>;
  }
  switch (getEffectiveStatus(compte)) {
    case "actif":
      return (
        <span className="st ok">
          <i />
          {libelle}
        </span>
      );
    case "warmup":
      return <span className="st w">{libelle}</span>;
    case "shadowban":
      return <span className="st r">{libelle}</span>;
    default:
      return (
        <span className="st n">
          <i />
          {libelle}
        </span>
      );
  }
}
