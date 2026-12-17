"use client";

import { useState } from "react";
import {
  useProjectMutation,
  useProjectQuery,
} from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import { detectInspirationType } from "@/lib/inspiration-url";
import { PlatformLabel } from "@/components/PlatformLogo";
import type { ModelVideo } from "@/lib/model-videos";
import type { FunctionReturnType } from "convex/server";
import {
  ExternalLinkIcon,
  Loader2Icon,
  PlusIcon,
  Trash2Icon,
  VideoIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useConvexError } from "@/lib/use-convex-error";

type VideoInspiration = FunctionReturnType<
  typeof api.inspirations.listInspirations
>[number];

/**
 * Gère les VIDÉOS MODÈLES (liens à reproduire) d'un assignment, à chaud APRÈS
 * l'assignation. Ce sont des LIENS, pas des fichiers.
 */
export function AssignmentModelVideosDialog({
  open,
  onOpenChange,
  assignmentId,
  creatorName,
  modelVideos,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  assignmentId: Id<"assignments">;
  creatorName: string;
  /** Sans `addedAt` : la liste ne le sert pas, la modale ne l'affiche pas. */
  modelVideos: Omit<ModelVideo, "addedAt">[];
}) {
  const tr = useTranslations("admin.assignments.AssignmentModelVideosDialog");
  const add = useProjectMutation(api.assignments.addModelVideoToAssignment);
  const remove = useProjectMutation(
    api.assignments.removeModelVideoFromAssignment,
  );
  return (
    <ModelVideosDialog
      open={open}
      onOpenChange={onOpenChange}
      heading={tr("videosModeles", { creatorName: creatorName })}
      description={tr("desLiensVersDesVideos")}
      emptyText={tr("aucuneVideoModelePourL")}
      modelVideos={modelVideos}
      addVideo={(input) => add({ id: assignmentId, ...input })}
      removeVideo={(videoId) => remove({ id: assignmentId, videoId })}
    />
  );
}

/**
 * La modale des VIDÉOS MODÈLES, quel que soit leur porteur — une mission
 * (ci-dessus) ou une campagne de scripts (components/scripts/CampaignModelVideos) :
 * liste (plateforme dérivée de l'URL + titre + note + lien + suppression),
 * formulaire d'ajout (URL requise, titre/note optionnels) et choix depuis les
 * inspirations vidéo. Le porteur fournit l'écriture ; `children` s'affiche sous
 * la liste (le rattrapage d'une campagne).
 */
export function ModelVideosDialog({
  open,
  onOpenChange,
  heading,
  description,
  emptyText,
  modelVideos,
  addVideo,
  removeVideo,
  children,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  heading: string;
  description: string;
  emptyText: string;
  modelVideos: Omit<ModelVideo, "addedAt">[];
  addVideo: (input: {
    url: string;
    title?: string;
    note?: string;
  }) => Promise<{ duplicate: boolean }>;
  removeVideo: (videoId: string) => Promise<unknown>;
  children?: React.ReactNode;
}) {
  const showError = useConvexError();
  const tr = useTranslations("admin.assignments.AssignmentModelVideosDialog");
  // Inspirations VIDÉO du projet (scopées projet côté serveur) — 2e voie d'ajout.
  const inspirations = useProjectQuery(
    api.inspirations.listInspirations,
    open ? { types: ["video"] } : "skip",
  );
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  // Masque les inspirations déjà attachées (dédoublonnage par URL côté serveur).
  const addedUrls = new Set(modelVideos.map((mv) => mv.url));
  const pickableInspirations = (inspirations ?? []).filter(
    (i) => !addedUrls.has(i.url),
  );

  async function onAdd() {
    if (url.trim().length === 0) {
      toast.error(tr("lUrlEstRequise"));
      return;
    }
    setBusy(true);
    try {
      const res = await addVideo({
        url,
        title: title.trim() || undefined,
        note: note.trim() || undefined,
      });
      setUrl("");
      setTitle("");
      setNote("");
      toast.success(
        res.duplicate ? tr("dejaDansLesModeles") : tr("videoModeleAjoutee"),
      );
    } catch (e) {
      toast.error(showError(e));
    } finally {
      setBusy(false);
    }
  }

  async function onAddFromInspiration(insp: VideoInspiration) {
    setBusy(true);
    try {
      const res = await addVideo({
        url: insp.url,
        title: insp.titre || undefined,
      });
      toast.success(
        res.duplicate ? tr("dejaDansLesModeles") : tr("videoModeleAjoutee"),
      );
    } catch (e) {
      toast.error(showError(e));
    } finally {
      setBusy(false);
    }
  }

  async function onRemove(videoId: string) {
    try {
      await removeVideo(videoId);
      toast.success(tr("videoModeleRetiree"));
    } catch (e) {
      toast.error(showError(e));
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="jv gap-5 rounded-[28px] p-6 max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        {/* min-w-0 sur les items de la grille (DialogContent est un `grid`) :
            sinon un enfant intrinsèquement large — ici le Textarea
            `field-sizing-content` — gonfle la piste de la grille au-delà de la
            carte (débordement horizontal, texte tronqué, bouton hors cadre). */}
        <DialogHeader className="min-w-0">
          <DialogTitle className="text-[22px] leading-tight font-medium tracking-[-0.02em] break-words">{heading}</DialogTitle>
          <DialogDescription className="text-[14.5px] leading-normal text-[var(--jv-tx2)]">{description}</DialogDescription>
        </DialogHeader>

        <div className="min-w-0 space-y-4">
          {/* Liste */}
          {modelVideos.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-[var(--jv-line)] py-6 text-center text-sm text-[var(--jv-tx3)]">
              {emptyText}
            </p>
          ) : (
            <ul className="space-y-2">
              {modelVideos.map((mv) => {
                const detectee = detectInspirationType(mv.url)?.plateforme;
                const platform = detectee ?? "Lien";
                return (
                  <li
                    key={mv.id}
                    className="flex items-start gap-2 rounded-2xl border border-[var(--jv-line)] p-2.5"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="shrink-0 rounded bg-[var(--jv-sub)] px-1.5 py-0.5 text-xs font-medium text-[var(--jv-tx2)]">
                          {detectee ? <PlatformLabel plateforme={detectee} /> : platform}
                        </span>
                        <a
                          href={mv.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex min-w-0 items-center gap-1 text-sm font-medium text-primary hover:underline"
                        >
                          <span className="truncate">{mv.title ?? mv.url}</span>
                          <ExternalLinkIcon className="size-3.5 shrink-0" />
                        </a>
                      </div>
                      {mv.note && (
                        <p className="break-words text-xs text-[var(--jv-tx3)]">
                          {mv.note}
                        </p>
                      )}
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="size-8 shrink-0 p-0 text-[var(--jv-neg)] hover:text-[var(--jv-neg)]"
                      onClick={() => onRemove(mv.id)}
                      aria-label={tr("retirer")}
                    >
                      <Trash2Icon className="size-4" />
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}

          {children}

          {/* Ajout */}
          <div className="space-y-2.5 border-t border-[var(--jv-line)] pt-4">
            <div className="space-y-1.5">
              <Label htmlFor="mv-url">{tr("urlDeLaVideoModele")}</Label>
              <Input
                id="mv-url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://www.tiktok.com/@…/video/…"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="mv-title">{tr("titreOptionnel")}</Label>
              <Input
                id="mv-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={tr("exLeHookQuiMarche")}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="mv-note">{tr("aReproduireOptionnel")}</Label>
              <Textarea
                id="mv-note"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={tr("ceQuIlFautReproduire")}
                rows={2}
              />
            </div>
            <Button onClick={onAdd} disabled={busy} className="w-full">
              {busy ? (
                <Loader2Icon className="mr-2 size-4 animate-spin" />
              ) : (
                <PlusIcon className="mr-2 size-4" />
              )}
              {tr("ajouterLaVideoModele")}
            </Button>
          </div>

          {/* 2e voie : piocher une inspiration existante (scopée projet). */}
          <div className="space-y-2 border-t border-[var(--jv-line)] pt-4">
            <Label>{tr("ouChoisirDepuisMesInspirations")}</Label>
            {inspirations === undefined ? (
              <Skeleton className="h-24 w-full" />
            ) : pickableInspirations.length === 0 ? (
              <p className="text-sm text-[var(--jv-tx3)]">
                {tr("aucuneInspirationVideoDisponible")}
              </p>
            ) : (
              <div className="max-h-52 space-y-1.5 overflow-y-auto">
                {pickableInspirations.map((insp) => (
                  <button
                    key={insp._id}
                    type="button"
                    onClick={() => onAddFromInspiration(insp)}
                    disabled={busy}
                    className="flex w-full items-center gap-2 rounded-2xl border border-[var(--jv-line)] p-2 text-left transition-colors hover:bg-[var(--jv-row-hov)] disabled:opacity-50"
                  >
                    {insp.thumbnailUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={insp.thumbnailUrl}
                        alt=""
                        className="size-10 shrink-0 rounded object-cover"
                      />
                    ) : (
                      <div className="grid size-10 shrink-0 place-items-center rounded bg-[var(--jv-sub)]">
                        <VideoIcon className="size-4 text-[var(--jv-tx3)]" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-[var(--jv-tx)]">
                        {insp.titre ?? insp.url}
                      </p>
                      <p className="text-xs text-[var(--jv-tx3)]">
                        <PlatformLabel plateforme={insp.plateforme} />
                      </p>
                    </div>
                    <PlusIcon className="size-4 shrink-0 text-[var(--jv-tx3)]" />
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
