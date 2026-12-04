"use client";

import { useEffect, useRef, useState } from "react";
import { useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { useConvexError } from "@/lib/use-convex-error";
import { useIntlLocale } from "@/lib/use-intl-locale";

const MAX_SIZE_BYTES = 300 * 1024 * 1024; // 300 Mo, comme VideoUploader
const ACCEPTED_TYPES = ["video/mp4", "video/quicktime", "video/webm"];

type Sending = {
  file: File;
  preview: string;
  /** Durée lue dans les métadonnées du fichier ; null tant qu'elle n'est pas lue. */
  seconds: number | null;
  loaded: number;
};

/**
 * « J'AI TOURNÉ — ENVOYER MA VIDÉO » (axe 4, maquettes A1 + A2) — LE bouton de la
 * fiche, fixé au-dessus des onglets sur téléphone, dans la colonne d'action sur
 * ordinateur.
 *
 * Un geste : le bouton ouvre la galerie, la vidéo part dès qu'elle est choisie,
 * et une feuille montre l'envoi (aperçu, nom, durée, poids, pourcentage) avec
 * « Annuler l'envoi ». L'ancien parcours en trois temps (« Je commence », puis
 * « Soumettre ma vidéo », puis une fenêtre de dépôt) disparaît. La mission
 * passe « en cours » au moment où la vidéo part (`startFirst`) : pendant un
 * envoi long, l'équipe la voit en cours (`submitVideo` accepterait aussi une
 * mission « à faire »), et un envoi annulé la laisse en cours.
 *
 * La galerie s'ouvre DANS le geste (iOS refuse un `input.click()` après un
 * `await`) : rien d'asynchrone avant `input.click()`.
 *
 * Même dépôt que VideoUploader (URL Convex signée, XHR pour la progression,
 * mêmes formats et même plafond), sans la zone de glisser-déposer.
 */
export function SendVideo({
  projectId,
  assignmentId,
  label,
  startFirst,
}: {
  projectId: Id<"projects">;
  assignmentId: Id<"assignments">;
  label: string;
  /** Mission encore « à faire » : la commencer juste avant l'envoi. */
  startFirst: boolean;
}) {
  const t = useTranslations("portal.assignment");
  const tu = useTranslations("uploader");
  const loc = useIntlLocale();
  const showError = useConvexError();
  const start = useMutation(api.assignments.startAssignment);
  const submitVideo = useMutation(api.assignments.submitVideo);
  const generateUploadUrl = useMutation(api.storage.generateUploadUrl);
  const inputRef = useRef<HTMLInputElement>(null);
  const xhrRef = useRef<XMLHttpRequest | null>(null);
  const [sending, setSending] = useState<Sending | null>(null);

  // L'aperçu local est une URL d'objet : la libérer quand la feuille se ferme.
  const preview = sending?.preview;
  useEffect(() => {
    if (!preview) return;
    return () => URL.revokeObjectURL(preview);
  }, [preview]);

  function upload(url: string, file: File): Promise<Id<"_storage">> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhrRef.current = xhr;
      xhr.open("POST", url);
      xhr.setRequestHeader("Content-Type", file.type);
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) {
          setSending((s) => (s ? { ...s, loaded: e.loaded } : s));
        }
      };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            resolve((JSON.parse(xhr.responseText) as { storageId: Id<"_storage"> }).storageId);
          } catch {
            reject(new Error(tu("badResponse")));
          }
        } else {
          reject(new Error(tu("httpFailed", { status: xhr.status })));
        }
      };
      xhr.onerror = () => reject(new Error(tu("interrupted")));
      xhr.onabort = () => reject(new DOMException("aborted", "AbortError"));
      xhr.send(file);
    });
  }

  async function send(file: File) {
    if (!ACCEPTED_TYPES.includes(file.type)) {
      toast.error(tu("badFormat"));
      return;
    }
    if (file.size > MAX_SIZE_BYTES) {
      toast.error(tu("tooHeavy"));
      return;
    }
    setSending({ file, preview: URL.createObjectURL(file), seconds: null, loaded: 0 });
    try {
      if (startFirst) await start({ projectId, id: assignmentId });
      const storageId = await upload(await generateUploadUrl(), file);
      await submitVideo({ projectId, id: assignmentId, storageId, mimeType: file.type });
      toast.success(t("videoSent"));
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") {
        toast(t("send.cancelled"));
      } else {
        toast.error(showError(e, t("videoSendFailed")));
      }
    } finally {
      xhrRef.current = null;
      setSending(null);
    }
  }

  const mb = (bytes: number) =>
    new Intl.NumberFormat(loc, {
      style: "unit",
      unit: "megabyte",
      maximumFractionDigits: 0,
    }).format(bytes / 1_000_000);
  const pct = sending ? Math.min(100, Math.round((sending.loaded / sending.file.size) * 100)) : 0;
  const duration =
    sending?.seconds != null
      ? `${Math.floor(sending.seconds / 60)}:${String(Math.round(sending.seconds % 60)).padStart(2, "0")}`
      : null;

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept={ACCEPTED_TYPES.join(",")}
        className="hidden"
        data-testid="send-video-input"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void send(file);
        }}
      />
      {/* Téléphone : barre fixée au-dessus des onglets (h-16 + zone sûre). La
          fiche réserve la place dessous (cf AssignmentDetailScreen). */}
      <div className="fixed inset-x-0 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-30 border-t border-slate-200 bg-white px-5 py-3 md:static md:border-0 md:bg-transparent md:p-0">
        <button
          type="button"
          data-testid="send-video"
          disabled={sending !== null}
          onClick={() => inputRef.current?.click()}
          className="flex h-14 w-full items-center justify-center rounded-2xl bg-primary px-4 text-[19px] font-bold text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-60 md:h-12 md:text-base"
        >
          {label}
        </button>
      </div>

      {sending && (
        <div className="fixed inset-0 z-50 flex items-end justify-center md:items-center">
          <div className="absolute inset-0 bg-slate-950/40" aria-hidden />
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="send-video-title"
            data-testid="send-video-sheet"
            className="relative flex w-full flex-col gap-6 rounded-t-3xl bg-white px-5 pt-2.5 pb-[calc(2rem+env(safe-area-inset-bottom))] md:max-w-md md:rounded-3xl md:p-6"
          >
            <span className="mx-auto h-1.5 w-9 rounded-full bg-slate-300 md:hidden" aria-hidden />
            <h2 id="send-video-title" className="text-[22px] font-bold tracking-tight text-slate-900">
              {t("send.title")}
            </h2>
            <div className="flex items-center gap-4">
              <video
                src={sending.preview}
                muted
                playsInline
                preload="metadata"
                onLoadedMetadata={(e) => {
                  const d = e.currentTarget.duration;
                  if (Number.isFinite(d)) setSending((s) => (s ? { ...s, seconds: d } : s));
                }}
                className="h-[106px] w-[60px] shrink-0 rounded-xl bg-slate-900 object-cover"
              />
              <div className="min-w-0 flex-1 space-y-1">
                <p className="truncate text-base font-semibold text-slate-900">{sending.file.name}</p>
                <p className="text-[15px] text-slate-600">
                  {[duration, mb(sending.file.size)].filter(Boolean).join(" · ")}
                </p>
              </div>
            </div>
            <div className="space-y-2.5">
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-[44px] font-extrabold tracking-tight tabular-nums text-slate-900">
                  {pct} %
                </span>
                <span className="text-[15px] font-medium tabular-nums text-slate-600">
                  {t("send.progress", { sent: mb(sending.loaded), total: mb(sending.file.size) })}
                </span>
              </div>
              <div
                role="progressbar"
                aria-valuenow={pct}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label={t("send.title")}
                className="h-2.5 overflow-hidden rounded-full bg-slate-100"
              >
                <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${pct}%` }} />
              </div>
            </div>
            <button
              type="button"
              disabled={pct >= 100}
              onClick={() => xhrRef.current?.abort()}
              className="h-13 rounded-2xl border border-slate-300 bg-white text-base font-semibold text-slate-900 transition-colors hover:bg-slate-50 disabled:opacity-50"
            >
              {t("send.cancel")}
            </button>
          </section>
        </div>
      )}
    </>
  );
}
