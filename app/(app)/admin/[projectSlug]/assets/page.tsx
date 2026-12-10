"use client";

import { useState } from "react";
import Link from "next/link";
import {
  useProjectQuery,
  useProjectMutation,
} from "@/components/project/use-project-convex";
import { useProjectPath } from "@/components/project/ProjectProvider";
import { api } from "@/convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { Button } from "@/components/ui/button";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toast } from "sonner";
import {
  FolderIcon,
  ImagesIcon,
  Loader2Icon,
  MoreHorizontalIcon,
  PlusIcon,
  SparklesIcon,
} from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { useTranslations } from "next-intl";
import { useConvexError } from "@/lib/use-convex-error";

type Folder = FunctionReturnType<typeof api.assets.listAssetFolders>[number];

export default function AssetsPage() {
  const tr = useTranslations("admin.library.AssetsPage");
  const folders = useProjectQuery(api.assets.listAssetFolders, {});
  const projectPath = useProjectPath();
  const [createOpen, setCreateOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<Folder | null>(null);

  const totalFiles = folders?.reduce((n, f) => n + f.assetCount, 0) ?? 0;

  // Refonte : en-tête commun, puis une carte « Dossiers » dont les dossiers
  // sont des sous-blocs de 20 px (pastille ronde, nom, nombre de fichiers,
  // étiquette violette « À publier »), le menu en bouton rond.
  return (
    <div className="main">
      <AdminPageHeader
        className="jv-bibliotheque-top"
        title={tr("assets")}
        subtitle={tr("bibliothequeDImagesEtVideos")}
        actions={
          <button
            type="button"
            className="wp pp h-11 px-5"
            onClick={() => setCreateOpen(true)}
          >
            <PlusIcon className="size-[18px]" />
            {tr("nouveauDossier")}
          </button>
        }
      />

      <section className="card">
        <div className="ch">
          <span className="cti">{tr("dossiers")}</span>
          {folders !== undefined && folders.length > 0 && (
            <span className="mut">
              {tr("resume", { count: folders.length, files: totalFiles })}
            </span>
          )}
        </div>

        {folders === undefined ? (
          <div className="jv-bibliotheque-tiles">
            {Array.from({ length: 6 }).map((_, i) => (
              <Skeleton
                key={i}
                className="h-[74px] rounded-[20px] bg-[var(--jv-sub)]"
              />
            ))}
          </div>
        ) : folders.length === 0 ? (
          <div className="jv-bibliotheque-empty">
            <span className="jv-bibliotheque-eic">
              <ImagesIcon />
            </span>
            <p>{tr("aucunDossierCreeUnDossier")}</p>
          </div>
        ) : (
          <div className="jv-bibliotheque-tiles">
            {folders.map((f) => (
              <div key={f._id} className="jv-bibliotheque-ft">
                <Link href={projectPath(`/assets/${f._id}`)} prefetch={false}>
                  <span className="jv-bibliotheque-fic">
                    <FolderIcon />
                  </span>
                  <span className="txm">
                    <span className="n">{f.name}</span>
                    <span className="s">
                      {tr("fichier", { assetCount: f.assetCount })}
                      {f.postprocessImages === true && (
                        <span
                          className="tg v"
                          title={tr("lesImagesDeposeesSontNettoyees")}
                        >
                          <SparklesIcon />
                          {tr("aPublier")}
                        </span>
                      )}
                    </span>
                  </span>
                </Link>
                <FolderActions
                  folder={f}
                  onRename={() => setRenameTarget(f)}
                />
              </div>
            ))}
          </div>
        )}
      </section>

      <FolderDialog open={createOpen} onOpenChange={setCreateOpen} folder={null} />
      <FolderDialog
        open={renameTarget !== null}
        onOpenChange={(o) => !o && setRenameTarget(null)}
        folder={renameTarget}
      />
    </div>
  );
}

function FolderActions({
  folder,
  onRename,
}: {
  folder: Folder;
  onRename: () => void;
}) {
  const showError = useConvexError();
  const tr = useTranslations("admin.library.FolderActions");
  const remove = useProjectMutation(api.assets.deleteAssetFolder);

  async function onDelete() {
    try {
      await remove({ id: folder._id });
      toast.success(tr("dossierSupprime"));
    } catch (e) {
      toast.error(showError(e));
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            className="ib sm shrink-0"
            aria-label={tr("actions", { name: folder.name })}
          >
            <MoreHorizontalIcon className="size-4" />
          </button>
        }
      />
      <DropdownMenuContent align="end">
        {/* « Modifier » et pas « Renommer » : le dialog porte AUSSI le réglage
            « Contenu à publier », qu'on ne penserait jamais à chercher
            derrière un intitulé de renommage. */}
        <DropdownMenuItem onClick={onRename}>{tr("modifier")}</DropdownMenuItem>
        <DropdownMenuItem onClick={onDelete} variant="destructive">
          {tr("supprimer")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function FolderDialog({
  open,
  onOpenChange,
  folder,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  folder: Folder | null;
}) {
  const showError = useConvexError();
  const tr = useTranslations("admin.library.FolderDialog");
  const create = useProjectMutation(api.assets.createAssetFolder);
  const rename = useProjectMutation(api.assets.renameAssetFolder);
  const setPostprocess = useProjectMutation(api.assets.setAssetFolderPostprocess);
  const isEdit = folder !== null;
  const [name, setName] = useState("");
  const [postprocessImages, setPostprocessImages] = useState(false);
  const [busy, setBusy] = useState(false);

  const [lastOpen, setLastOpen] = useState(false);
  if (open !== lastOpen) {
    setLastOpen(open);
    if (open) {
      setName(folder?.name ?? "");
      setPostprocessImages(folder?.postprocessImages === true);
    }
  }

  async function onSubmit() {
    if (name.trim().length === 0) {
      toast.error(tr("leNomEstRequis"));
      return;
    }
    setBusy(true);
    try {
      if (isEdit) {
        await rename({ id: folder._id, name });
        if ((folder.postprocessImages === true) !== postprocessImages) {
          await setPostprocess({ id: folder._id, postprocessImages });
        }
        toast.success(tr("dossierMisAJour"));
      } else {
        await create({ name, postprocessImages });
        toast.success(tr("dossierCree"));
      }
      onOpenChange(false);
    } catch (e) {
      toast.error(showError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {isEdit ? tr("modifierLeDossier") : tr("nouveauDossier")}
          </DialogTitle>
          <DialogDescription>
            {tr("unDossierRegroupeDesImages")}
          </DialogDescription>
        </DialogHeader>
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor="folder-name">{tr("nom")}</Label>
          <Input
            id="folder-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={tr("exLogosOverlays")}
          />
        </div>
        <label className="flex min-w-0 cursor-pointer items-start gap-3 rounded-[18px] bg-[var(--jv-sub)] p-3.5">
          <Switch
            checked={postprocessImages}
            onCheckedChange={setPostprocessImages}
            aria-label={tr("contenuAPublierNettoyerLes")}
            className="mt-0.5"
          />
          <span className="min-w-0 text-xs text-[var(--jv-tx2)]">
            <span className="block text-sm font-medium text-[var(--jv-tx)]">
              {tr("contenuAPublier")}
            </span>
            {tr("lesImagesDeposeesSerontNettoyees")}
          </span>
        </label>
        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={busy}
          >
            {tr("annuler")}
          </Button>
          <Button onClick={onSubmit} disabled={busy}>
            {busy && <Loader2Icon className="mr-2 size-4 animate-spin" />}
            {isEdit ? tr("enregistrer") : tr("creer")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
