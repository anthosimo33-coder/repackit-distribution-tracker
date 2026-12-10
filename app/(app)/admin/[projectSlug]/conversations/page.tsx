"use client";

import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import { usePermissions } from "@/components/project/use-permissions";
import { Skeleton } from "@/components/ui/skeleton";

// Sans rendu serveur : l'éditeur lit son brouillon dans le stockage local dès
// son premier rendu, et la mise en page de l'écran se mesure dans le DOM.
const ConvStudio = dynamic(
  () => import("@/components/admin/insta-conv/ConvStudio").then((m) => m.ConvStudio),
  { ssr: false, loading: () => <Skeleton className="h-[672px] w-full rounded-[28px]" /> },
);

/**
 * CONVERSATIONS — reproduit une capture de DM Instagram, ou du chat de l'app
 * BLUSH (askblush.com), pour les carrousels.
 * Bloc `conversations.use` (décoché pour un manager) : les fonctions de la
 * bibliothèque le vérifient côté serveur ; ce gate évite seulement un écran
 * qui échouerait.
 */
export default function ConversationsPage() {
  const tr = useTranslations("admin.ops.ConvStudio");
  const { has, chargement } = usePermissions();

  if (chargement) return <Skeleton className="h-96 w-full rounded-[28px]" />;
  if (!has("conversations.use")) {
    return (
      <div className="main">
        <AdminPageHeader className="jv-contenu-top" title={tr("titre")} />
        <section className="card">
          <div className="jv-contenu-empty">
            <b>{tr("accesRefuse")}</b>
            <p className="max-w-md">{tr("reserveAdmins")}</p>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="main">
      <AdminPageHeader className="jv-contenu-top" title={tr("titre")} subtitle={<span className="jv-contenu-st">{tr("sousTitre")}</span>} />
      <ConvStudio />
    </div>
  );
}
