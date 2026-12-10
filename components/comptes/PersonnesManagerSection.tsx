"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { useProjectQuery, useProjectMutation } from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { PersonneEditDialog } from "./PersonneEditDialog";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import { CreatorAvatar } from "@/components/creators/CreatorAvatar";
import {
  ArrowLeftIcon,
  Loader2Icon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
  UsersIcon,
} from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { useConvexError } from "@/lib/use-convex-error";

/**
 * Page admin des personnes (gestionnaires), accessible via
 * /comptes?view=personnes. CRUD complet : créer, renommer, supprimer
 * (avec cascade unset des comptes assignés).
 *
 * Layout calqué sur FolderManagerSection : liste verticale dense (< 50
 * personnes attendues). Chaque ligne : prénom + nom + badge compteCount +
 * actions rename / delete.
 */
export function PersonnesManagerSection({ onBack }: { onBack: () => void }) {
  const showError = useConvexError();
  const tr = useTranslations("admin.accounts.PersonnesManagerSection");
  const personnes = useProjectQuery(api.personnes.listPersonnes, {});
  const deletePersonne = useProjectMutation(api.personnes.deletePersonne);

  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [editMode, setEditMode] = useState<"create" | "edit">("create");
  const [editingId, setEditingId] = useState<Id<"personnes"> | null>(null);
  const [editDialogKey, setEditDialogKey] = useState(0);

  const [deleteTarget, setDeleteTarget] = useState<{
    id: Id<"personnes">;
    label: string;
    count: number;
  } | null>(null);
  const [deleting, setDeleting] = useState(false);

  function openCreate() {
    setEditMode("create");
    setEditingId(null);
    setEditDialogKey((k) => k + 1);
    setEditDialogOpen(true);
  }

  function openEdit(id: Id<"personnes">) {
    setEditMode("edit");
    setEditingId(id);
    setEditDialogKey((k) => k + 1);
    setEditDialogOpen(true);
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const result = await deletePersonne({ id: deleteTarget.id });
      const unset = result?.unsetCount ?? 0;
      toast.success(
        unset > 0
          ? tr("personneSupprimeeCompteDesassigne", { unset: unset })
          : tr("personneSupprimee"),
      );
      setDeleteTarget(null);
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <button type="button" onClick={onBack} className="jv-createurs-back">
        <ArrowLeftIcon aria-hidden />
        {tr("retourAuxComptes")}
      </button>
      <AdminPageHeader
        title={tr("personnes")}
        subtitle={tr("gereLesGestionnairesAssignablesA")}
        actions={
          <button
            type="button"
            className="wp pp jv-createurs-h44"
            onClick={openCreate}
          >
            <PlusIcon aria-hidden />
            {tr("nouvellePersonne")}
          </button>
        }
      />

      <section className="card">
        {personnes === undefined ? (
          <div className="flex flex-col gap-2">
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className="h-14 w-full rounded-[18px]" />
            ))}
          </div>
        ) : personnes.length === 0 ? (
          <div className="jv-createurs-empty">
            <UsersIcon aria-hidden />
            <div className="flex flex-col gap-1">
              <h2 className="text-[17px] font-semibold text-[var(--jv-tx)]">
                {tr("aucunePersonne")}
              </h2>
              <p>{tr("creeTaPremierePersonnePour")}</p>
            </div>
            <button type="button" className="wp pp" onClick={openCreate}>
              <PlusIcon aria-hidden className="size-[18px]" />
              {tr("nouvellePersonne")}
            </button>
          </div>
        ) : (
          <ul className="lst">
            {personnes.map((p) => {
              const label = `${p.prenom} ${p.nom}`;
              return (
                <li key={p._id} className="tx">
                  <CreatorAvatar name={label} avatarUrl={null} jv />
                  <div className="txm">
                    <span className="n">{label}</span>
                  </div>
                  <span className="tg jv-createurs-tn tabular-nums">
                    {tr("compte", { compteCount: p.compteCount })}
                  </span>
                  <div className="flex shrink-0 gap-1.5">
                    <button
                      type="button"
                      className="ib sm"
                      aria-label={tr("renommer", { label: label })}
                      onClick={() => openEdit(p._id)}
                    >
                      <PencilIcon aria-hidden />
                    </button>
                    <button
                      type="button"
                      className="ib sm hover:!text-[var(--jv-neg)]"
                      aria-label={tr("supprimer3", { label: label })}
                      onClick={() =>
                        setDeleteTarget({
                          id: p._id,
                          label,
                          count: p.compteCount,
                        })
                      }
                    >
                      <Trash2Icon aria-hidden />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <PersonneEditDialog
        key={editDialogKey}
        open={editDialogOpen}
        onOpenChange={setEditDialogOpen}
        mode={editMode}
        personneId={editingId ?? undefined}
      />

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(o) => {
          if (!o) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {tr("supprimer", { label: deleteTarget?.label ?? "" })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget && deleteTarget.count > 0
                ? tr("comptesDesassignes", { count: deleteTarget.count })
                : tr("actionIrreversibleLaPersonneSera")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>{tr("annuler")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={handleDelete}
              disabled={deleting}
            >
              {deleting && <Loader2Icon className="mr-2 size-4 animate-spin" />}
              {tr("supprimer2")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
