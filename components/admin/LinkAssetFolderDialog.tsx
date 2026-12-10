"use client";

import { useState } from "react";
import {
  useProjectMutation,
  useProjectQuery,
} from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import { Loader2Icon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useConvexError } from "@/lib/use-convex-error";

/**
 * Lie UN OU PLUSIEURS dossiers d'assets à un assignment (multi-select). Le
 * créateur pourra télécharger les fichiers de TOUS les dossiers liés dans son
 * brief. Lien simple, modifiable (cocher/décocher + enregistrer).
 */
export function LinkAssetFolderDialog({
  open,
  onOpenChange,
  assignmentId,
  currentFolderIds,
  creatorName,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  assignmentId: Id<"assignments">;
  currentFolderIds: Id<"assetFolders">[];
  creatorName: string;
}) {
  const showError = useConvexError();
  const tr = useTranslations("admin.assignments.LinkAssetFolderDialog");
  const folders = useProjectQuery(
    api.assets.listAssetFolders,
    open ? {} : "skip",
  );
  const setFolders = useProjectMutation(api.assignments.setAssetFolders);
  const [selected, setSelected] = useState<Set<string>>(
    new Set(currentFolderIds),
  );
  const [busy, setBusy] = useState(false);

  const [lastOpen, setLastOpen] = useState(false);
  if (open !== lastOpen) {
    setLastOpen(open);
    if (open) setSelected(new Set(currentFolderIds));
  }

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function onSave() {
    setBusy(true);
    try {
      await setFolders({
        id: assignmentId,
        folderIds: [...selected] as Id<"assetFolders">[],
      });
      toast.success(
        selected.size === 0
          ? tr("dossiersDelies")
          : tr("dossierLie", { size: selected.size }),
      );
      onOpenChange(false);
    } catch (e) {
      toast.error(showError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="jv gap-5 rounded-[28px] p-6 max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-[22px] leading-tight font-medium tracking-[-0.02em]">{tr("dossiersDAssets", { creatorName: creatorName })}</DialogTitle>
          <DialogDescription className="text-[14.5px] leading-normal text-[var(--jv-tx2)]">
            {tr("lieUnOuPlusieursDossiers")}
          </DialogDescription>
        </DialogHeader>

        {folders === undefined ? (
          <Skeleton className="h-32 w-full" />
        ) : folders.length === 0 ? (
          <p className="py-6 text-center text-sm text-[var(--jv-tx3)]">
            {tr("aucunDossierDAssetsCrees")}
          </p>
        ) : (
          <div className="max-h-[50vh] space-y-1.5 overflow-y-auto">
            {folders.map((f) => (
              <label
                key={f._id}
                className="flex cursor-pointer items-center gap-3 rounded-2xl border border-[var(--jv-line)] p-2.5 hover:bg-[var(--jv-row-hov)]"
              >
                <Checkbox
                  checked={selected.has(f._id)}
                  onCheckedChange={() => toggle(f._id)}
                />
                <span className="min-w-0 flex-1 truncate text-sm font-medium text-[var(--jv-tx)]">
                  {f.name}
                </span>
                <span className="shrink-0 text-xs text-[var(--jv-tx3)]">
                  {tr("fichier", { assetCount: f.assetCount })}
                </span>
              </label>
            ))}
          </div>
        )}

        <DialogFooter className="mx-0 mb-0 rounded-none border-0 bg-transparent p-0 pt-1">
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={busy}
          >
            {tr("annuler")}
          </Button>
          <Button onClick={onSave} disabled={busy}>
            {busy && <Loader2Icon className="mr-2 size-4 animate-spin" />}
            {tr("enregistrer")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
