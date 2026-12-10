"use client";

import { useTranslations } from "next-intl";
import { api } from "@/convex/_generated/api";
import { useProjectQuery } from "@/components/project/use-project-convex";
import { ManagerPayReport } from "@/components/admin/ManagerPayReport";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * « Ma rémunération » — le manager voit les vues des créatrices qu'il gère et ce
 * qu'elles lui rapportent au CPM (convex/managerCpm.ts).
 *
 * Pas de `PermissionGate` : ce n'est pas un bloc du catalogue qu'on accorde,
 * c'est la paie de la personne connectée. La query rend `null` à qui n'est pas
 * manager, et l'écran le dit au lieu de lever.
 */
export default function MaRemunerationPage() {
  const tr = useTranslations("admin.money.ManagerPayPage");
  const data = useProjectQuery(api.managerPay.getMyManagerPay, {});

  return (
    <div className="main">
      <AdminPageHeader title={tr("titre")} subtitle={tr("sousTitre")} />

      {data === undefined ? (
        <Skeleton className="h-96 w-full rounded-[28px]" />
      ) : data === null ? (
        <article className="card">
          <p className="mut jv-argent-vide">{tr("pasManager")}</p>
        </article>
      ) : data.creators.length === 0 ? (
        <article className="card">
          <p className="mut jv-argent-vide">{tr("aucunCpm")}</p>
        </article>
      ) : (
        <article className="card">
          <ManagerPayReport data={data} />
        </article>
      )}
    </div>
  );
}
