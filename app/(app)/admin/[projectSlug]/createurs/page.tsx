"use client";

import { useState } from "react";
import type { Id } from "@/convex/_generated/dataModel";
import { PlusIcon } from "lucide-react";
import { InviteCreatorDialog } from "@/components/creators/InviteCreatorDialog";
import { DeleteCreatorDialog } from "@/components/creators/DeleteCreatorDialog";
import { CreatorsDirectory } from "@/components/creators/CreatorsDirectory";
import { AppariementSection } from "@/components/creators/AppariementSection";
import { useTranslations } from "next-intl";

/**
 * ÉCRAN CRÉATEURS — coquille.
 *
 * La page ne porte plus que ce qui lui appartient vraiment : le titre, le bouton
 * d'invitation, et les deux modales (l'en-tête `AdminPageHeader` est rendu par
 * l'annuaire, qui connaît l'effectif). Tout ce qui relève de la LISTE (recherche,
 * filtres croisés, regroupement, sélection, colonnes) vit dans
 * `CreatorsDirectory` ; le classement du cycle est replié dans son bandeau.
 *
 * `AppariementSection` reste EN DESSOUS de la liste et ne se rend que sur un
 * projet qui a des talents ou des clippeurs : sur un projet 100 % partenaires,
 * elle n'existe pas, et l'écran commence donc par les créateurs.
 */
export default function CreateursPage() {
  const tr = useTranslations("admin.creators.CreateursPage");
  const [inviteOpen, setInviteOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{
    id: Id<"creators">;
    name: string;
  } | null>(null);

  return (
    <div className="main jv-createurs">
      {/* L'en-tête est rendu par l'annuaire : sa ligne de contexte porte
          l'effectif (« Snytch · 38 créateurs »), que seul l'annuaire connaît. */}
      <CreatorsDirectory
        title={tr("createurs")}
        actions={
          <button
            type="button"
            className="wp pp jv-createurs-h44"
            onClick={() => setInviteOpen(true)}
          >
            <PlusIcon aria-hidden />
            {tr("inviterUnCreateur")}
          </button>
        }
        onInvite={() => setInviteOpen(true)}
        onDelete={setDeleteTarget}
      />

      {/* Appariement clippeur ↔ talent. Ne s'affiche que sur un projet qui a des
          talents ou des clippeurs — invisible sur un projet 100 % partenaires. */}
      <AppariementSection />

      <InviteCreatorDialog open={inviteOpen} onOpenChange={setInviteOpen} />
      {deleteTarget && (
        <DeleteCreatorDialog
          creatorId={deleteTarget.id}
          creatorName={deleteTarget.name}
          open={deleteTarget !== null}
          onOpenChange={(o) => !o && setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
