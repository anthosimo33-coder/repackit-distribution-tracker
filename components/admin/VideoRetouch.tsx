"use client";

import { useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import {
  CheckIcon,
  DownloadIcon,
  FastForwardIcon,
  Loader2Icon,
  ScissorsIcon,
  TriangleAlertIcon,
  WandSparklesIcon,
} from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useProjectId } from "@/components/project/ProjectProvider";
import { useProjectMutation } from "@/components/project/use-project-convex";
import { useVideoDownload } from "@/components/admin/use-video-download";
import { useConvexError } from "@/lib/use-convex-error";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { pct as formatPct } from "@/lib/percent";
import { cn } from "@/lib/utils";
import {
  RETOUCH_MODES,
  RETOUCH_STALE_MS,
  secondsSaved,
  type RetouchEvent,
  type RetouchMode,
} from "@/convex/videoRetouchPlan";

/**
 * RETOUCHE dans la carte Validation — maquettes « Autocut » du 15/12/2026.
 *
 *  - carte normale : sous le lecteur, trois choix (Couper les blancs /
 *    Accélérer ×1,25 / Couper et accélérer), puis « Télécharger la vidéo » ;
 *  - dès qu'un choix est lancé, la carte s'élargit : l'originale à côté de la
 *    version en calcul (pourcentage), puis des deux versions à comparer. Le
 *    contrôle Couper / Accélérer / Les deux relance un calcul, et « Valider »
 *    dit quelle version part chez le créateur.
 *
 * Le calcul tourne sur la route /api/video-retouch ; l'avancement n'est connu
 * que de l'onglet qui l'a lancé. Ailleurs, la carte montre « en cours » sans
 * pourcentage, et la réactivité Convex fait apparaître la version prête.
 */

export type RetouchRow = {
  mode: RetouchMode | null;
  status: "processing" | "ready" | "failed" | "applied" | null;
  startedAt: number | null;
  url: string | null;
  sourceSec: number | null;
  outputSec: number | null;
  blanksRemoved: number | null;
  noBlanks: boolean;
};

export type VideoRetouchState = ReturnType<typeof useVideoRetouch>;

/** L'état de la retouche d'une carte, et de quoi en lancer une. */
export function useVideoRetouch(id: Id<"assignments">, r: RetouchRow, now: number) {
  const t = useTranslations("admin.validation.VideoRetouch");
  const projectId = useProjectId();
  const start = useProjectMutation(api.videoRetouch.startVideoRetouch);
  const fail = useProjectMutation(api.videoRetouch.failVideoRetouch);
  const showError = useConvexError();
  const [launching, setLaunching] = useState<RetouchMode | null>(null);
  const [progress, setProgress] = useState<number | null>(null);

  // Un calcul « en cours » depuis plus que la route ne peut vivre est perdu
  // (onglet fermé, fonction coupée) : on le montre comme un échec.
  const stale =
    r.status === "processing" && r.startedAt !== null && now - r.startedAt > RETOUCH_STALE_MS;
  const running = launching !== null || (r.status === "processing" && !stale);
  const ready = !running && r.status === "ready" && r.url !== null;
  const failed = !running && (r.status === "failed" || stale);
  const mode: RetouchMode = launching ?? r.mode ?? "both";

  async function run(next: RetouchMode) {
    if (running) return;
    setLaunching(next);
    setProgress(0);
    let startedAt: number | null = null;
    try {
      startedAt = (await start({ id, mode: next })).startedAt;
      const res = await fetch("/api/video-retouch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, id, startedAt }),
      });
      if (!res.ok || !res.body) {
        // La route n'a pas démarré : rien ne marquera l'échec à sa place.
        await fail({ id, startedAt, noBlanks: false }).catch(() => {});
        toast.error(t("laRetoucheAEchoue"));
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let pending = "";
      let end: RetouchEvent | null = null;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        pending += decoder.decode(value, { stream: true });
        const lines = pending.split("\n");
        pending = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          const e = JSON.parse(line) as RetouchEvent;
          if (e.type === "progress") setProgress(e.value);
          else end = e;
        }
      }
      if (end?.type === "nothing") toast(t("aucunBlancACouperDansCette"));
      else if (end?.type === "error") toast.error(t("laRetoucheAEchoue"));
    } catch (e) {
      toast.error(showError(e, t("laRetoucheAEchoue")));
    } finally {
      setLaunching(null);
      setProgress(null);
    }
  }

  return { running, ready, failed, mode, progress, noBlanks: r.noBlanks, run, row: r };
}

/** Les trois choix sous le lecteur (carte normale). */
export function RetouchPick({
  state,
  id,
}: {
  state: VideoRetouchState;
  id: Id<"assignments">;
}) {
  const t = useTranslations("admin.validation.VideoRetouch");
  return (
    <>
      {state.failed && (
        <span className="st r jv-retouch-failed" data-testid={`retouch-failed-${id}`}>
          <TriangleAlertIcon aria-hidden />
          {t("laRetoucheAEchoue")}
        </span>
      )}
      <div
        className="jv-retouch-pick"
        role="group"
        aria-label={t("retoucherLaVideo")}
        data-testid={`retouch-pick-${id}`}
      >
        {state.noBlanks ? (
          <button type="button" disabled>
            <CheckIcon aria-hidden />
            {t("aucunBlancACouper")}
          </button>
        ) : (
          <button type="button" onClick={() => state.run("cut")} data-testid={`retouch-cut-${id}`}>
            <ScissorsIcon aria-hidden />
            {t("couperLesBlancs")}
          </button>
        )}
        <button type="button" onClick={() => state.run("speed")} data-testid={`retouch-speed-${id}`}>
          <FastForwardIcon aria-hidden />
          {t("accelerer")}
        </button>
        <button
          type="button"
          disabled={state.noBlanks}
          onClick={() => state.run("both")}
          data-testid={`retouch-both-${id}`}
        >
          <WandSparklesIcon aria-hidden />
          {t("couperEtAccelerer")}
        </button>
      </div>
    </>
  );
}

/** Nom de la version retouchée : « Coupée », « Accélérée ×1,25 », « Coupée ×1,25 ». */
export function useRetouchLabel() {
  const t = useTranslations("admin.validation.VideoRetouch");
  return (mode: RetouchMode) =>
    mode === "cut" ? t("coupee") : mode === "speed" ? t("accelereeX125") : t("coupeeX125");
}

/**
 * Les deux versions côte à côte (carte élargie) : l'originale, et la version
 * retouchée — en calcul, puis prête. Prêtes, elles se choisissent comme des
 * boutons radio : c'est le choix qui décide de ce que « Valider » envoie.
 */
export function RetouchTiles({
  id,
  state,
  choice,
  onChoose,
  original,
  originalDownload,
  poster,
  retouchFilename,
}: {
  id: Id<"assignments">;
  state: VideoRetouchState;
  choice: "original" | "retouch";
  onChoose: (c: "original" | "retouch") => void;
  /** Le lecteur de l'original, tel que la carte normale le montre. */
  original: ReactNode;
  /** Le lien de téléchargement de l'original (icône). */
  originalDownload: ReactNode;
  /** Image de fond floutée pendant le calcul (vignette Stream), si connue. */
  poster: string | null;
  retouchFilename: string;
}) {
  const t = useTranslations("admin.validation.VideoRetouch");
  const label = useRetouchLabel();
  const { downloading, onDownload } = useVideoDownload(
    state.row.url,
    retouchFilename,
    t("telechargementDirectImpossible"),
  );
  const loc = useIntlLocale();
  const pct = state.progress === null ? null : Math.round(state.progress * 100);

  return (
    <div
      className="jv-retouch-tiles"
      role={state.ready ? "radiogroup" : undefined}
      aria-label={state.ready ? t("versionAValider") : undefined}
      data-testid={`retouch-tiles-${id}`}
    >
      <div className={cn("jv-retouch-tile", state.ready && choice === "original" && "on")}>
        {original}
        <div className="jv-retouch-tl">
          {state.ready ? (
            <button
              type="button"
              role="radio"
              aria-checked={choice === "original"}
              onClick={() => onChoose("original")}
              data-testid={`retouch-choose-original-${id}`}
            >
              <span className="rd" aria-hidden />
              {t("originale")}
            </button>
          ) : (
            <b>{t("originale")}</b>
          )}
          {originalDownload}
        </div>
      </div>

      <div className={cn("jv-retouch-tile", state.ready && choice === "retouch" && "on")}>
        {state.ready ? (
          <div className="jv-validation-player">
            <video
              src={state.row.url!}
              controls
              playsInline
              preload="metadata"
              data-testid={`retouch-video-${id}`}
            />
          </div>
        ) : (
          <div className="jv-validation-player jv-retouch-wait" data-testid={`retouch-running-${id}`}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {poster && <img src={poster} alt="" />}
            <div className="w">
              {pct === null ? (
                <Loader2Icon className="animate-spin" aria-hidden />
              ) : (
                <b>{formatPct(pct, loc)}</b>
              )}
              <span>
                {state.mode === "cut"
                  ? t("onCoupeLesBlancs")
                  : state.mode === "speed"
                    ? t("onAccelere")
                    : t("onCoupeEtOnAccelere")}
              </span>
              {pct !== null && (
                <div
                  className="bar"
                  role="progressbar"
                  aria-valuenow={pct}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <i style={{ width: `${pct}%` }} />
                </div>
              )}
            </div>
          </div>
        )}
        <div className="jv-retouch-tl">
          {state.ready ? (
            <button
              type="button"
              role="radio"
              aria-checked={choice === "retouch"}
              onClick={() => onChoose("retouch")}
              data-testid={`retouch-choose-retouch-${id}`}
            >
              <span className="rd" aria-hidden />
              {label(state.mode)}
            </button>
          ) : (
            <b>{label(state.mode)}</b>
          )}
          {state.ready && (
            <a
              href={state.row.url!}
              download={retouchFilename}
              onClick={onDownload}
              aria-label={t("telechargerLaVersion", { version: label(state.mode) })}
              aria-disabled={downloading}
              className="dl"
            >
              {downloading ? (
                <Loader2Icon className="animate-spin" aria-hidden />
              ) : (
                <DownloadIcon aria-hidden />
              )}
            </a>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Dans le corps de la carte élargie : Couper / Accélérer / Les deux (un autre
 * choix relance le calcul), puis ce que la retouche fait gagner.
 */
export function RetouchModeBar({ id, state }: { id: Id<"assignments">; state: VideoRetouchState }) {
  const t = useTranslations("admin.validation.VideoRetouch");
  const r = state.row;
  const segLabel: Record<RetouchMode, string> = {
    cut: t("couper"),
    speed: t("accelererCourt"),
    both: t("lesDeux"),
  };
  const blancs = t("blancsCoupes", { count: r.blanksRemoved ?? 0 });
  const detail =
    state.mode === "cut"
      ? blancs
      : state.mode === "speed"
        ? t("accelereeX125Min")
        : `${blancs} · ${t("accelereeX125Min")}`;
  return (
    <>
      <div className="jv-retouch-mode">
        <div className="seg" role="tablist" aria-label={t("retouche")}>
          {RETOUCH_MODES.map((m) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={m === state.mode}
              disabled={state.running || (m !== "speed" && state.noBlanks)}
              onClick={() => m !== state.mode && state.run(m)}
              data-testid={`retouch-mode-${m}-${id}`}
            >
              {segLabel[m]}
            </button>
          ))}
        </div>
      </div>
      {state.ready && r.sourceSec !== null && r.outputSec !== null && (
        <div className="jv-retouch-gain" data-testid={`retouch-gain-${id}`}>
          <b>{t("gainSecondes", { secs: secondsSaved(r.sourceSec, r.outputSec) })}</b>
          <span>{detail}</span>
        </div>
      )}
    </>
  );
}

/** « Valider la version coupée ×1,25 », « … coupée », « … accélérée ». */
export function useRetouchApproveLabel() {
  const t = useTranslations("admin.validation.VideoRetouch");
  return (mode: RetouchMode) =>
    mode === "cut"
      ? t("validerLaVersionCoupee")
      : mode === "speed"
        ? t("validerLaVersionAcceleree")
        : t("validerLaVersionCoupeeX125");
}
