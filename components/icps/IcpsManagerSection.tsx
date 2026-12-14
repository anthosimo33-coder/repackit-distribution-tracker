"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import {
  useProjectMutation,
  useProjectQueryEnVeille,
} from "@/components/project/use-project-convex";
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
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { IcpEditDialog } from "./IcpEditDialog";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import {
  ArrowLeftIcon,
  CheckIcon,
  Loader2Icon,
  PaletteIcon,
  PencilIcon,
  PlusIcon,
  TargetIcon,
  Trash2Icon,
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
 * Page admin des ICPs, accessible via /comptes?view=icps. CRUD complet :
 * créer, renommer, changer couleur, supprimer (avec cascade unset des
 * Shorts assignés). Calque FolderManagerSection.
 */
export function IcpsManagerSection({ onBack }: { onBack: () => void }) {
  const showError = useConvexError();
  const tr = useTranslations("admin.accounts.IcpsManagerSection");
  const icps = useProjectQueryEnVeille(api.icps.listIcps, {});
  const updateIcp = useProjectMutation(api.icps.updateIcp);
  const deleteIcp = useProjectMutation(api.icps.deleteIcp);

  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [editMode, setEditMode] = useState<"create" | "edit">("create");
  const [editingId, setEditingId] = useState<Id<"icps"> | null>(null);
  const [editDialogKey, setEditDialogKey] = useState(0);

  const [deleteTarget, setDeleteTarget] = useState<{
    id: Id<"icps">;
    nom: string;
    count: number;
  } | null>(null);
  const [deleting, setDeleting] = useState(false);

  function openCreate() {
    setEditMode("create");
    setEditingId(null);
    setEditDialogKey((k) => k + 1);
    setEditDialogOpen(true);
  }

  function openEdit(id: Id<"icps">) {
    setEditMode("edit");
    setEditingId(id);
    setEditDialogKey((k) => k + 1);
    setEditDialogOpen(true);
  }

  async function handleColorChange(id: Id<"icps">, color: FolderColorKey) {
    try {
      await updateIcp({ id, color });
      toast.success(tr("couleurMiseAJour"));
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    }
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const result = await deleteIcp({ id: deleteTarget.id });
      const unset = result?.unsetCount ?? 0;
      toast.success(
        unset > 0
          ? tr("icpSupprimeShortDesassigne", { unset: unset })
          : tr("icpSupprime"),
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
        title={tr("icps")}
        subtitle={tr("profilsDAudienceCibleAssignables")}
        actions={
          <button
            type="button"
            className="wp pp jv-createurs-h44"
            onClick={openCreate}
          >
            <PlusIcon aria-hidden />
            {tr("nouvelIcp")}
          </button>
        }
      />

      <section className="card">
        {icps === undefined ? (
          <div className="flex flex-col gap-2">
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className="h-14 w-full rounded-[18px]" />
            ))}
          </div>
        ) : icps.length === 0 ? (
          <div className="jv-createurs-empty">
            <TargetIcon aria-hidden />
            <div className="flex flex-col gap-1">
              <h2 className="text-[17px] font-semibold text-[var(--jv-tx)]">
                {tr("aucunIcp")}
              </h2>
              <p>{tr("creeTonPremierIcpPour")}</p>
            </div>
            <button type="button" className="wp pp" onClick={openCreate}>
              <PlusIcon aria-hidden className="size-[18px]" />
              {tr("nouvelIcp")}
            </button>
          </div>
        ) : (
          <ul className="lst">
            {icps.map((i) => {
              const color = getFolderColor(i.color);
              return (
                <li key={i._id} className="tx">
                  <span className="jv-createurs-ic" aria-hidden>
                    <span className={cn("size-3.5 rounded-full", color.dotClass)} />
                  </span>
                  <div className="txm">
                    <span className="n">{i.nom}</span>
                    {i.description && (
                      <span className="s block truncate">{i.description}</span>
                    )}
                  </div>
                  <span className="tg jv-createurs-tn tabular-nums">
                    {tr("short", { shortsCount: i.shortsCount })}
                  </span>
                  <div className="flex shrink-0 gap-1.5">
                    <Popover>
                      <PopoverTrigger
                        render={
                          <button
                            type="button"
                            className="ib sm"
                            aria-label={tr("changerLaCouleurDe", { nom: i.nom })}
                          >
                            <PaletteIcon aria-hidden />
                          </button>
                        }
                      />
                      <PopoverContent align="end" className="w-auto p-2">
                        <div className="grid grid-cols-4 gap-1.5">
                          {FOLDER_COLORS.map((c) => (
                            <button
                              key={c.key}
                              type="button"
                              onClick={() => handleColorChange(i._id, c.key)}
                              aria-label={tr("couleur", { label: c.label })}
                              className="relative flex size-8 items-center justify-center rounded-full transition-colors hover:bg-[var(--jv-row-hov)]"
                            >
                              <span
                                className={cn("size-5 rounded-full", c.dotClass)}
                              />
                              {i.color === c.key && (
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
                      aria-label={tr("renommer", { nom: i.nom })}
                      onClick={() => openEdit(i._id)}
                    >
                      <PencilIcon aria-hidden />
                    </button>
                    <button
                      type="button"
                      className="ib sm hover:!text-[var(--jv-neg)]"
                      aria-label={tr("supprimer3", { nom: i.nom })}
                      onClick={() =>
                        setDeleteTarget({
                          id: i._id,
                          nom: i.nom,
                          count: i.shortsCount,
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

      <IcpEditDialog
        key={editDialogKey}
        open={editDialogOpen}
        onOpenChange={setEditDialogOpen}
        mode={editMode}
        icpId={editingId ?? undefined}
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
              {tr("supprimer", { nom: deleteTarget?.nom ?? "" })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget && deleteTarget.count > 0
                ? tr("shortsDesassignes", { count: deleteTarget.count })
                : tr("actionIrreversibleLIcpSera")}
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
