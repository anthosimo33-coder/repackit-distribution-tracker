"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { useProjectQuery, useProjectMutation } from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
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
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { FolderEditDialog } from "./FolderEditDialog";
import {
  ArrowLeftIcon,
  FolderIcon,
  Loader2Icon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
  PaletteIcon,
  CheckIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  FOLDER_COLORS,
  type FolderColorKey,
  getFolderColor,
} from "@/lib/folder-colors";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { useConvexError } from "@/lib/use-convex-error";

/**
 * Batch G — page admin folders (?view=folders). CRUD complet : créer,
 * renommer, changer couleur, supprimer (avec cascade unset).
 *
 * Layout : liste verticale (pas grid de cards — plus dense, plus lisible
 * pour < 50 folders attendus). Chaque ligne : dot color + nom +
 * description + count + 3 actions (rename / change-color / delete).
 *
 * Color picker : Popover inline pour le quick-change (pas le full Dialog
 * d'édition, qui requiert plus de friction).
 *
 * Refonte : en-tête de page commun, puis une carte avec la liste `.lst` de la
 * maquette — pastille ronde à la couleur du dossier (comme un avatar), nom et
 * description, compte en pilule, actions en boutons ronds `.ib.sm`.
 */
export function FolderManagerSection({ onBack }: { onBack: () => void }) {
  const showError = useConvexError();
  const tr = useTranslations("admin.library.FolderManagerSection");
  const folders = useProjectQuery(api.folders.listFolders, {});
  const updateFolder = useProjectMutation(api.folders.updateFolder);
  const deleteFolder = useProjectMutation(api.folders.deleteFolder);

  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [editMode, setEditMode] = useState<"create" | "edit">("create");
  const [editingId, setEditingId] = useState<Id<"folders"> | null>(null);
  const [editDialogKey, setEditDialogKey] = useState(0);

  const [deleteTarget, setDeleteTarget] = useState<{
    id: Id<"folders">;
    name: string;
    count: number;
  } | null>(null);
  const [deleting, setDeleting] = useState(false);

  function openCreate() {
    setEditMode("create");
    setEditingId(null);
    setEditDialogKey((k) => k + 1);
    setEditDialogOpen(true);
  }

  function openEdit(id: Id<"folders">) {
    setEditMode("edit");
    setEditingId(id);
    setEditDialogKey((k) => k + 1);
    setEditDialogOpen(true);
  }

  async function handleColorChange(id: Id<"folders">, color: FolderColorKey) {
    try {
      await updateFolder({ id, color });
      toast.success(tr("couleurMiseAJour"));
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    }
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const result = await deleteFolder({ id: deleteTarget.id });
      const moved = result?.unsetCount ?? 0;
      toast.success(
        moved > 0
          ? tr("dossierSupprimeInspirationSDeplacee", { moved: moved })
          : tr("dossierSupprime"),
      );
      setDeleteTarget(null);
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    } finally {
      setDeleting(false);
    }
  }

  const totalCount =
    folders?.reduce((n, f) => n + f.inspirationCount, 0) ?? 0;

  return (
    <div className="main">
      <AdminPageHeader
        title={tr("dossiers")}
        subtitle={tr("organiseTesInspirationsEnCollections")}
        actions={
          <>
            <button type="button" className="dd px-4" onClick={onBack}>
              <ArrowLeftIcon className="size-[18px]" />
              {tr("retourAuxInspirations")}
            </button>
            <button type="button" className="wp pp h-11 px-5" onClick={openCreate}>
              <PlusIcon className="size-[18px]" />
              {tr("nouveauDossier")}
            </button>
          </>
        }
      />

      <section className="card">
        <div className="ch">
          <span className="cti">{tr("tousLesDossiers")}</span>
          {folders !== undefined && folders.length > 0 && (
            <span className="mut">
              {tr("resume", { count: folders.length, items: totalCount })}
            </span>
          )}
        </div>

        {folders === undefined ? (
          <div className="lst">
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="tx">
                <Skeleton className="size-10 rounded-full bg-[var(--jv-sub)]" />
                <Skeleton className="h-4 w-48 rounded-full bg-[var(--jv-sub)]" />
              </div>
            ))}
          </div>
        ) : folders.length === 0 ? (
          <div className="jv-bibliotheque-empty">
            <span className="jv-bibliotheque-eic">
              <FolderIcon />
            </span>
            <h2>{tr("aucunDossier")}</h2>
            <p>{tr("creeTonPremierDossierPour")}</p>
            <button
              type="button"
              className="wp pp mt-1 h-11 px-5"
              onClick={openCreate}
            >
              <PlusIcon className="size-[18px]" />
              {tr("nouveauDossier")}
            </button>
          </div>
        ) : (
          <ul className="lst jv-bibliotheque-lst">
            {folders.map((f) => {
              const folderColor = getFolderColor(f.color);
              return (
                <li key={f._id}>
                  <div className="tx">
                    <span
                      className={cn("av", folderColor.dotClass)}
                      aria-hidden
                    >
                      <FolderIcon className="size-[18px]" />
                    </span>
                    <span className="txm">
                      <span className="n">{f.name}</span>
                      {f.description && (
                        <span className="s">
                          <span className="min-w-0 truncate">{f.description}</span>
                        </span>
                      )}
                    </span>
                    <span className="jv-bibliotheque-count">
                      {f.inspirationCount}
                    </span>
                    <div className="jv-bibliotheque-ibs">
                      <Popover>
                        <PopoverTrigger
                          render={
                            <button
                              type="button"
                              className="ib sm"
                              aria-label={tr("changerLaCouleurDe", { name: f.name })}
                            >
                              <PaletteIcon className="size-4" />
                            </button>
                          }
                        />
                        <PopoverContent align="end" className="w-auto p-2">
                          <div className="grid grid-cols-4 gap-1.5">
                            {FOLDER_COLORS.map((c) => (
                              <button
                                key={c.key}
                                type="button"
                                onClick={() => handleColorChange(f._id, c.key)}
                                aria-label={tr("couleur", { label: c.label })}
                                className="relative flex size-9 items-center justify-center rounded-full transition-colors hover:bg-[var(--jv-sub)]"
                              >
                                <span className={cn("size-6 rounded-full", c.dotClass)} />
                                {f.color === c.key && (
                                  <CheckIcon className="absolute size-3.5 text-white drop-shadow" />
                                )}
                              </button>
                            ))}
                          </div>
                        </PopoverContent>
                      </Popover>
                      <button
                        type="button"
                        className="ib sm"
                        aria-label={tr("renommer", { name: f.name })}
                        onClick={() => openEdit(f._id)}
                      >
                        <PencilIcon className="size-4" />
                      </button>
                      <button
                        type="button"
                        className="ib sm jv-bibliotheque-del"
                        aria-label={tr("supprimer3", { name: f.name })}
                        onClick={() =>
                          setDeleteTarget({
                            id: f._id,
                            name: f.name,
                            count: f.inspirationCount,
                          })
                        }
                      >
                        <Trash2Icon className="size-4" />
                      </button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <FolderEditDialog
        key={editDialogKey}
        open={editDialogOpen}
        onOpenChange={setEditDialogOpen}
        mode={editMode}
        folderId={editingId ?? undefined}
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
              {tr("supprimer", { name: deleteTarget?.name ?? "" })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget && deleteTarget.count > 0
                ? tr("inspirationsDeplacees", { count: deleteTarget.count })
                : tr("actionIrreversibleLeDossierSera")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>{tr("annuler")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={handleDelete}
              disabled={deleting}
            >
              {deleting && (
                <Loader2Icon className="mr-2 size-4 animate-spin" />
              )}
              {tr("supprimer2")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
