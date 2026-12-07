"use client";

import { useRef, useState } from "react";
import { useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Loader2Icon, UploadIcon } from "lucide-react";
import { toast } from "sonner";
import { useConvexError } from "@/lib/use-convex-error";
import { cn } from "@/lib/utils";
import { useTranslations } from "next-intl";
import { ACCEPTED_VIDEO_TYPES, postVideo, refuseVideoFile } from "@/lib/video-upload";
import type { VideoSendFailureKind } from "@/convex/videoSendFailureRules";
import { sendFailureKind, useUploadErrorText } from "@/components/portal/use-report-send-failure";

export type UploadedVideo = {
  storageId: Id<"_storage">;
  mimeType: string;
  title: string;
  /** Le fichier envoyé — pour remonter un refus de l'étape suivante. */
  file: File;
};

/** Un envoi raté, avec le texte affiché (cf useReportSendFailure). */
export type VideoUploadFailure = {
  kind: VideoSendFailureKind;
  message: string;
  file: File;
  error?: unknown;
};

/**
 * P6 — VideoUploader : upload navigateur → Convex storage (jamais via une route
 * API Next ; les fonctions Vercel plafonnent ~4,5 Mo de body). Modèle
 * d'ImageUploader, MAIS :
 *  - POST en XMLHttpRequest (fetch n'expose pas la progression d'upload) →
 *    barre de progression réelle ;
 *  - types vidéo et plafond de lib/video-upload (1 Go, côté client) ;
 *  - un échec est rendu à `onFailure` quand l'appelant veut le remonter.
 * Le blob n'est lié au format que côté serveur (updateFormat) ; sa suppression
 * (retrait d'exemple) supprime le blob via le diff serveur.
 */
export function VideoUploader({
  onUploaded,
  onFailure,
  disabled,
  title,
}: {
  onUploaded: (v: UploadedVideo) => void;
  /** Appelé après le message d'erreur, avec ce qu'il faut pour le remonter. */
  onFailure?: (f: VideoUploadFailure) => void;
  disabled?: boolean;
  /** Intitulé de la zone de dépôt (admin = « exemple », créateur = « ta vidéo »). */
  title?: string;
}) {
  const showError = useConvexError();
  const tu = useTranslations("uploader");
  // Le défaut ne peut pas vivre dans la signature : `tu` est un hook, il n'est
  // appelable que dans le corps du composant.
  const dropTitle = title ?? tu("dropExample");
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const generateUploadUrl = useMutation(api.storage.generateUploadUrl);

  const uploadErrorText = useUploadErrorText();

  async function handleFile(file: File) {
    const refus = refuseVideoFile(file);
    if (refus !== null) {
      const message = refus === "format" ? tu("badFormat") : tu("tooHeavy");
      toast.error(message);
      onFailure?.({ kind: refus, message, file });
      return;
    }
    setUploading(true);
    setProgress(0);
    try {
      const uploadUrl = await generateUploadUrl();
      const storageId = await postVideo(uploadUrl, file, {
        onProgress: (loaded) => setProgress(Math.round((loaded / file.size) * 100)),
      });
      const title = file.name.replace(/\.[^.]+$/, "");
      onUploaded({ storageId: storageId as Id<"_storage">, mimeType: file.type, title, file });
      toast.success(tu("added"));
    } catch (e) {
      const message = uploadErrorText(e) ?? showError(e, tu("uploadError"));
      toast.error(message);
      onFailure?.({ kind: sendFailureKind(e), message, file, error: e });
    } finally {
      setUploading(false);
      setProgress(0);
    }
  }

  function handleInputChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) handleFile(file);
    e.target.value = "";
  }

  function handleDrop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragOver(false);
    if (disabled || uploading) return;
    const file = e.dataTransfer.files?.[0];
    if (file) handleFile(file);
  }

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        if (!disabled && !uploading) setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
      className={cn(
        "flex flex-col items-center justify-center gap-2 rounded-md border-2 border-dashed p-6 text-center transition-colors",
        dragOver
          ? "border-slate-900 bg-slate-50"
          : "border-slate-300 bg-white hover:border-slate-400",
        (disabled || uploading) && "cursor-not-allowed opacity-60",
      )}
    >
      {uploading ? (
        <div className="w-full max-w-xs space-y-2">
          <div className="flex items-center justify-center gap-2 text-sm text-slate-500">
            <Loader2Icon className="size-4 animate-spin" />
            {tu("progress", { percent: progress })}
          </div>
          <div
            className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100"
            role="progressbar"
            aria-valuenow={progress}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div
              className="h-full rounded-full bg-primary transition-[width]"
              style={{ width: `${progress}%` }}
            />
          </div>
        </div>
      ) : (
        <>
          <UploadIcon className="size-6 text-slate-400" />
          <div>
            <p className="text-sm font-medium text-slate-700">{dropTitle}</p>
            <p className="text-xs text-slate-500">{tu("constraints")}</p>
          </div>
          <Button
            type="button"
            variant="outline"
            disabled={disabled}
            onClick={() => inputRef.current?.click()}
            className="h-11 w-full text-base sm:h-8 sm:w-auto sm:text-sm"
          >{tu("browse")}</Button>
        </>
      )}
      <input
        ref={inputRef}
        type="file"
        accept={ACCEPTED_VIDEO_TYPES.join(",")}
        className="hidden"
        onChange={handleInputChange}
        disabled={disabled || uploading}
        aria-label={tu("selectVideo")}
      />
    </div>
  );
}
