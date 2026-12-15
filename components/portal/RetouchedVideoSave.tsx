"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { CheckIcon, DownloadIcon, PlayIcon } from "lucide-react";
import { formatClock, type RetouchMode } from "@/convex/videoRetouchPlan";

/**
 * VIDÉO RETOUCHÉE PAR L'ÉQUIPE — le créateur doit publier CE fichier, pas celui
 * de sa galerie (maquettes « Autocut », écran « à publier », 15/12/2026).
 *
 *  - téléphone : la vidéo se prépare dès l'ouverture (pourcentage dans le
 *    bouton), puis « Enregistrer la vidéo » ouvre la feuille de partage du
 *    téléphone, où « Enregistrer la vidéo » la range dans Photos. La feuille ne
 *    s'ouvre que sur un geste : le fichier doit donc être PRÊT avant le toucher,
 *    d'où la préparation à l'ouverture ;
 *  - ordinateur : « Télécharger la vidéo », puis « Télécharger à nouveau ».
 *
 * L'URL du fichier est celle du storage Convex, sur une autre origine : un
 * simple lien `download` y serait ignoré, on passe par le contenu (blob).
 */

type Phase =
  | { kind: "idle" }
  | { kind: "loading"; pct: number | null }
  | { kind: "ready"; file: File }
  | { kind: "done"; how: "photos" | "download" };

/** Téléphone qui sait recevoir un fichier vidéo par la feuille de partage. */
function canShareVideoFile(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") return false;
  if (!window.matchMedia?.("(pointer: coarse)").matches) return false;
  try {
    const probe = new File([""], "video.mp4", { type: "video/mp4" });
    return navigator.canShare?.({ files: [probe] }) === true;
  } catch {
    return false;
  }
}

const noSubscribe = () => () => {};

async function fetchWithProgress(url: string, onPct: (pct: number | null) => void): Promise<Blob> {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
  const total = Number(res.headers.get("content-length") ?? 0);
  const reader = res.body.getReader();
  const parts: BlobPart[] = [];
  let received = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    parts.push(value);
    received += value.byteLength;
    onPct(total > 0 ? Math.min(99, Math.floor((received / total) * 100)) : null);
  }
  return new Blob(parts, { type: "video/mp4" });
}

function downloadBlob(blob: Blob, filename: string) {
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(objectUrl);
}

export function RetouchedVideoSave({
  url,
  mode,
  sourceSec,
  outputSec,
  filename,
}: {
  url: string;
  mode: RetouchMode;
  sourceSec: number;
  outputSec: number;
  filename: string;
}) {
  const t = useTranslations("portal.retouch");
  const phone = useSyncExternalStore(noSubscribe, canShareVideoFile, () => false);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const videoRef = useRef<HTMLVideoElement>(null);

  // Téléphone : préparation dès l'ouverture, pour que le toucher ouvre la
  // feuille de partage sans attendre (elle exige un geste « frais »).
  useEffect(() => {
    if (!phone) return;
    let cancelled = false;
    fetchWithProgress(url, (pct) => !cancelled && setPhase({ kind: "loading", pct }))
      .then((blob) => {
        if (!cancelled) setPhase({ kind: "ready", file: new File([blob], filename, { type: "video/mp4" }) });
      })
      .catch(() => {
        if (!cancelled) setPhase({ kind: "idle" });
      });
    return () => {
      cancelled = true;
    };
  }, [phone, url, filename]);

  // Sur téléphone, rien n'est jamais « au repos » : tant que le fichier n'est
  // pas là, il se prépare.
  const shown: Phase = phone && phase.kind === "idle" ? { kind: "loading", pct: null } : phase;

  async function save() {
    if (shown.kind !== "ready") return;
    try {
      await navigator.share({ files: [shown.file] });
      setPhase({ kind: "done", how: "photos" });
    } catch (e) {
      // Feuille refermée sans choix : on reste prêt.
      if (e instanceof DOMException && e.name === "AbortError") return;
      downloadBlob(shown.file, filename);
      setPhase({ kind: "done", how: "download" });
    }
  }

  async function download() {
    if (shown.kind === "loading") return;
    setPhase({ kind: "loading", pct: 0 });
    try {
      const blob = await fetchWithProgress(url, (pct) => setPhase({ kind: "loading", pct }));
      downloadBlob(blob, filename);
      setPhase({ kind: "done", how: "download" });
    } catch {
      setPhase({ kind: "idle" });
      toast.error(t("preparationFailed"));
    }
  }

  function play() {
    const v = videoRef.current;
    if (!v) return;
    v.controls = true;
    v.muted = false;
    void v.play().catch(() => {});
    const iosVideo = v as HTMLVideoElement & { webkitEnterFullscreen?: () => void };
    if (v.requestFullscreen) void v.requestFullscreen().catch(() => {});
    else iosVideo.webkitEnterFullscreen?.();
  }

  const title = mode === "cut" ? t("titleCut") : mode === "speed" ? t("titleSpeed") : t("titleBoth");
  const from = formatClock(sourceSec);
  const to = formatClock(outputSec);
  const done = shown.kind === "done";

  return (
    <div className="space-y-4" data-testid="retouch-save">
      {done ? (
        <div
          className="flex items-center gap-3.5 rounded-2xl bg-emerald-50 py-3 pr-3.5 pl-3 ring-1 ring-emerald-200 ring-inset"
          data-testid="retouch-saved"
        >
          <span className="relative aspect-[9/16] w-10 shrink-0 overflow-hidden rounded-[9px] bg-slate-900">
            <video
              src={`${url}#t=0.1`}
              preload="metadata"
              muted
              playsInline
              aria-hidden
              className="absolute inset-0 size-full object-cover"
            />
          </span>
          <b className="text-[15.5px] font-semibold text-emerald-800">
            {shown.how === "photos" ? t("savedToPhotos") : t("downloaded")}
          </b>
          <span className="ml-auto grid size-7 shrink-0 place-items-center rounded-full bg-emerald-500 text-white">
            <CheckIcon className="size-4" strokeWidth={3} aria-hidden />
          </span>
        </div>
      ) : (
        <div className="grid grid-cols-[104px_minmax(0,1fr)] items-center gap-4">
          <button
            type="button"
            onClick={play}
            aria-label={t("watch")}
            className="relative aspect-[9/16] w-[104px] overflow-hidden rounded-[14px] bg-slate-900"
          >
            <video
              ref={videoRef}
              src={`${url}#t=0.1`}
              preload="metadata"
              muted
              playsInline
              className="absolute inset-0 size-full object-cover"
            />
            <span className="absolute top-1/2 left-1/2 grid size-[38px] -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-slate-900/50 ring-1 ring-white/30">
              <PlayIcon className="ml-0.5 size-3.5 fill-white text-white" aria-hidden />
            </span>
            <span className="absolute right-1.5 bottom-1.5 rounded-md bg-slate-900/70 px-1.5 text-[11.5px] font-semibold text-white">
              {to}
            </span>
          </button>
          <div className="min-w-0">
            <h3 className="text-[19px] leading-tight font-bold tracking-tight text-slate-900">{title}</h3>
            <p className="mt-2 text-[15px] leading-normal text-slate-700">
              {t(phone ? "bodyPhone" : "bodyDesktop", { from, to })}
            </p>
          </div>
        </div>
      )}

      {shown.kind === "loading" ? (
        <button
          type="button"
          disabled
          className="relative flex h-14 w-full items-center justify-center overflow-hidden rounded-2xl bg-primary/10 text-lg font-bold text-primary"
          data-testid="retouch-preparing"
        >
          <i
            className="absolute inset-y-0 left-0 bg-primary/15 transition-[width] duration-300"
            style={{ width: `${shown.pct ?? 0}%` }}
            aria-hidden
          />
          <span className="relative">
            {shown.pct === null ? t("preparingNoPct") : t("preparing", { pct: shown.pct })}
          </span>
        </button>
      ) : done ? (
        !phone && (
          <button
            type="button"
            onClick={download}
            className="flex h-[52px] w-full items-center justify-center gap-2.5 rounded-2xl bg-white text-base font-semibold text-slate-900 ring-1 ring-slate-300 ring-inset"
          >
            <DownloadIcon className="size-5" aria-hidden />
            {t("downloadAgain")}
          </button>
        )
      ) : (
        <button
          type="button"
          onClick={phone ? save : download}
          className="flex h-14 w-full items-center justify-center gap-2.5 rounded-2xl bg-primary text-lg font-bold text-primary-foreground transition-opacity hover:opacity-90"
          data-testid="retouch-save-button"
        >
          <DownloadIcon className="size-5" strokeWidth={2.4} aria-hidden />
          {phone ? t("save") : t("download")}
        </button>
      )}
    </div>
  );
}
