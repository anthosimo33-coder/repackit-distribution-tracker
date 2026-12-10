"use client";

import { useQuery } from "convex/react";
import { ShieldCheckIcon } from "lucide-react";
import { api } from "@/convex/_generated/api";
import {
  TeamPermissions,
  TeamPermissionsIntro,
} from "@/components/admin/TeamPermissions";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * Rôles et droits du projet — SUPERADMIN uniquement.
 *
 * Le gate ci-dessous est du CONFORT : il évite d'afficher un écran de squelettes
 * qui échouerait ensuite. La barrière est serveur — `team.*` passe par
 * `superadminQuery`/`superadminMutation`, et un admin comme un manager y sont
 * refusés même en forçant l'URL.
 *
 * `getMe` est une `authedQuery` (pas scopée projet) : c'est la seule lecture de
 * cet écran qu'un non-superadmin obtient, et elle ne dit rien d'autre que son
 * propre e-mail et son propre statut.
 */
export default function EquipePage() {
  const me = useQuery(api.projects.getMe, {});

  if (me === undefined) {
    return (
      <div className="main">
        <Skeleton className="h-96 w-full rounded-[28px]" />
      </div>
    );
  }

  if (!me.isSuperadmin) {
    return (
      <div className="main">
        <section className="card">
          <div className="jv-reglages-empty py-16">
            <ShieldCheckIcon aria-hidden />
            <p className="text-[17px] font-semibold text-[var(--jv-tx)]">
              Accès refusé
            </p>
            <p className="-mt-1.5">
              La gestion des rôles et des droits est réservée au superadmin.
            </p>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="main">
      <AdminPageHeader
        title="Rôles et droits"
        subtitle="Qui peut quoi sur ce projet. Les droits se cochent par personne, et prennent effet immédiatement."
      />
      <TeamPermissionsIntro />
      <TeamPermissions />
    </div>
  );
}
