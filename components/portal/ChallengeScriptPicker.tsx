"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  ArrowLeftIcon,
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  ExternalLinkIcon,
  Loader2Icon,
  PlayIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { SnowCap, NOEL_RED_GRADIENT } from "@/components/challenges/SnowCap";
import type { FunctionReturnType } from "convex/server";
import type { api } from "@/convex/_generated/api";

// Typé par la query et non par `import type` du module serveur : un import de
// `convex/challengePortal` tirerait ce module dans le périmètre i18n créateur.
type Script = FunctionReturnType<
  typeof api.challengePortal.getMyChallenges
>[number]["scripts"][number];

/**
 * LE CHOIX DU SCRIPT — ouvert par « Je fais une vidéo ».
 *
 * Téléphone : la liste, puis le script en entier (retour « Scripts »).
 * Ordinateur : les deux côte à côte, le premier script ouvert d'office.
 * Un défi à UN script s'ouvre directement sur lui : il n'y a rien à choisir.
 *
 * Un script complet pour la journée reste dans la liste, grisé : le cacher
 * ferait croire qu'il a disparu, alors qu'il revient demain.
 */
export function ChallengeScriptPicker({
  open,
  onOpenChange,
  challengeName,
  scripts,
  noel,
  busy,
  onTake,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  challengeName: string;
  scripts: Script[];
  noel: boolean;
  busy: boolean;
  onTake: (scriptId: string) => void;
}) {
  const t = useTranslations("portal.challenge");
  const loc = useIntlLocale();
  const compact = new Intl.NumberFormat(loc, {
    notation: "compact",
    maximumFractionDigits: 1,
  });
  const firstOpen = scripts.find((s) => !s.fullToday)?.id ?? null;
  const single = scripts.length === 1;
  // Téléphone : `null` = la liste. Ordinateur : le panneau de droite montre
  // `selected ?? firstOpen`.
  // Tous complets : on montre quand même le premier, son bouton dit pourquoi
  // il est fermé — une fenêtre vide ne dirait rien.
  const fallback = firstOpen ?? scripts[0]?.id ?? null;
  const [selected, setSelected] = useState<string | null>(single ? fallback : null);
  const shownId = selected ?? fallback;
  const shown = scripts.find((s) => s.id === shownId) ?? null;
  const nameOf = (s: Script) =>
    s.name.trim() !== ""
      ? s.name
      : t("scriptN", { n: scripts.indexOf(s) + 1 });

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        onOpenChange(o);
        if (!o) setSelected(single ? fallback : null);
      }}
    >
      <DialogContent
        className={cn(
          // `overflow-visible` : la neige déborde du bord du haut. Ce sont la
          // liste et le texte qui défilent, chacun dans sa colonne.
          "grid-rows-[minmax(0,1fr)] gap-0 overflow-visible p-0",
          // Téléphone : une feuille qui monte du bas.
          "max-sm:top-auto max-sm:bottom-0 max-sm:h-[88dvh] max-sm:max-w-full max-sm:translate-y-0 max-sm:rounded-t-3xl max-sm:rounded-b-none",
          "sm:h-[min(680px,90dvh)] sm:max-w-[640px] sm:rounded-3xl",
          !single && "md:max-w-[1040px] md:grid-cols-[380px_minmax(0,1fr)]",
          // Noël : la croix tombe sur l'en-tête rouge du script — blanche là,
          // et seulement là (sur la liste, téléphone, elle reste sombre).
          noel &&
            (single || selected !== null
              ? "[&>[data-slot=dialog-close]]:text-white"
              : "md:[&>[data-slot=dialog-close]]:text-white"),
        )}
        data-testid="challenge-script-picker"
      >
        {noel && <SnowCap segments={3} />}
        {single && <DialogTitle className="sr-only">{challengeName}</DialogTitle>}
        {/* LA LISTE */}
        {!single && (
          <div
            className={cn(
              "min-h-0 flex-col gap-3 overflow-y-auto p-5 md:flex md:border-r md:border-slate-200",
              selected === null ? "flex" : "hidden",
              noel && "pt-8",
            )}
          >
            <DialogTitle className="pr-10 text-xl font-semibold text-slate-900">
              {t("chooseTitle")}
            </DialogTitle>
            <div className="flex flex-col gap-2.5" role="list">
              {scripts.map((s, i) => {
                const on = shownId === s.id;
                return (
                  <button
                    key={s.id}
                    type="button"
                    role="listitem"
                    disabled={s.fullToday}
                    onClick={() => setSelected(s.id)}
                    data-testid="challenge-script-option"
                    className={cn(
                      "grid grid-cols-[28px_minmax(0,1fr)_16px] items-start gap-3 rounded-2xl border bg-white p-3.5 text-left transition-colors",
                      s.fullToday
                        ? "cursor-default border-slate-200 opacity-50"
                        : on
                          ? cn("border-slate-200 md:border-2", noel ? "md:border-[#c8102e]" : "md:border-slate-900")
                          : "border-slate-200 hover:border-slate-300",
                    )}
                  >
                    <span
                      className={cn(
                        "grid size-7 place-items-center rounded-full text-[13px] font-semibold",
                        noel ? "bg-[#fde3e7] text-[#a50f23]" : "bg-slate-100 text-slate-700",
                      )}
                    >
                      {i + 1}
                    </span>
                    <span className="flex min-w-0 flex-col gap-1">
                      <span className="text-[15px] font-semibold text-slate-900">
                        {nameOf(s)}
                      </span>
                      <span className="line-clamp-2 text-[13px] leading-snug text-slate-500">
                        {s.text}
                      </span>
                      {s.fullToday ? (
                        <span className="text-xs font-semibold text-slate-500">
                          {t("fullToday")}
                        </span>
                      ) : s.modelVideo?.views != null ? (
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-800">
                          <PlayIcon className={cn("size-3 fill-current", noel ? "text-[#c8102e]" : "text-slate-500")} />
                          {t("modelViews", { views: compact.format(s.modelVideo.views) })}
                        </span>
                      ) : null}
                    </span>
                    <ChevronRightIcon className="mt-1 size-4 text-slate-400 md:hidden" />
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* LE SCRIPT */}
        <div
          className={cn(
            "min-h-0 flex-col md:flex",
            single || selected !== null ? "flex" : "hidden",
          )}
        >
          {shown === null ? null : (
            <ScriptDetail
              key={shown.id}
              script={shown}
              name={nameOf(shown)}
              challengeName={challengeName}
              noel={noel}
              busy={busy}
              showBack={!single}
              single={single}
              onBack={() => setSelected(null)}
              onTake={() => onTake(shown.id)}
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ScriptDetail({
  script,
  name,
  challengeName,
  noel,
  busy,
  showBack,
  single,
  onBack,
  onTake,
}: {
  script: Script;
  name: string;
  challengeName: string;
  noel: boolean;
  busy: boolean;
  showBack: boolean;
  single: boolean;
  onBack: () => void;
  onTake: () => void;
}) {
  const t = useTranslations("portal.challenge");
  const loc = useIntlLocale();
  const [copied, setCopied] = useState(false);
  const compact = new Intl.NumberFormat(loc, {
    notation: "compact",
    maximumFractionDigits: 1,
  });

  async function copyOverlay() {
    if (script.overlayText === null) return;
    try {
      await navigator.clipboard.writeText(script.overlayText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Presse-papiers refusé : le texte reste sélectionnable à l'écran.
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        className={cn(
          "shrink-0 px-5 pt-5 pb-4",
          noel
            ? cn("rounded-t-3xl pt-9 pb-7 text-white", !single && "md:rounded-tl-none")
            : "border-b border-slate-200",
        )}
        style={noel ? { background: NOEL_RED_GRADIENT } : undefined}
      >
        {showBack && (
          <button
            type="button"
            onClick={onBack}
            className={cn(
              "mb-2 inline-flex items-center gap-1.5 text-sm font-medium md:hidden",
              noel ? "text-white/85" : "text-slate-500",
            )}
          >
            <ArrowLeftIcon className="size-4" />
            {t("back")}
          </button>
        )}
        <p className={cn("text-xs font-medium", noel ? "text-white/75" : "text-slate-500")}>
          {challengeName}
        </p>
        <h3
          className={cn(
            "pr-10 text-2xl font-semibold tracking-tight",
            noel ? "text-white" : "text-slate-900",
          )}
          data-testid="challenge-script-title"
        >
          {name}
        </h3>
      </div>

      <div
        className={cn(
          "flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-5 py-5",
          noel && "relative -mt-3 rounded-t-[18px] bg-white",
        )}
      >
        {(script.modelVideo !== null || script.overlayText !== null) && (
          <div className="grid gap-3 md:grid-cols-2">
            {script.modelVideo !== null && (
              <a
                href={script.modelVideo.url}
                target="_blank"
                rel="noreferrer"
                className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-white p-3"
              >
                <span
                  className="grid h-12 w-9 shrink-0 place-items-center rounded-lg text-white"
                  style={{ background: noel ? "#8e0b1e" : "#0f172a" }}
                >
                  <PlayIcon className="size-3.5 fill-current" />
                </span>
                <span className="flex min-w-0 flex-col">
                  <span className="text-sm font-semibold text-slate-900">{t("videoToCopy")}</span>
                  <span className="truncate text-xs text-slate-500">
                    {[
                      script.modelVideo.handle,
                      script.modelVideo.views !== null
                        ? t("viewsCount", { views: compact.format(script.modelVideo.views) })
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
                <ExternalLinkIcon className="ml-auto size-4 shrink-0 text-slate-400" />
              </a>
            )}
            {script.overlayText !== null && (
              <div className="flex flex-col gap-1.5">
                <span className="text-[11px] font-semibold tracking-wider text-slate-500 uppercase">
                  {t("overlayLabel")}
                </span>
                <div className="flex items-start gap-3 rounded-2xl border border-slate-200 bg-white p-3">
                  <span className="text-sm font-semibold text-slate-900 select-all">
                    {script.overlayText}
                  </span>
                  <button
                    type="button"
                    onClick={copyOverlay}
                    aria-label={t("copyOverlay")}
                    className={cn(
                      "ml-auto grid size-8 shrink-0 place-items-center rounded-lg",
                      noel ? "bg-[#fde3e7] text-[#a50f23]" : "bg-slate-100 text-slate-700",
                    )}
                  >
                    {copied ? <CheckIcon className="size-4" /> : <CopyIcon className="size-4" />}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
        <div className="flex flex-col gap-1.5">
          <span className="text-[11px] font-semibold tracking-wider text-slate-500 uppercase">
            {t("scriptLabel")}
          </span>
          <p className="text-[15px] leading-relaxed whitespace-pre-line text-slate-800 md:text-base">
            {script.text}
          </p>
        </div>
      </div>

      <div
        className={cn(
          "shrink-0 border-t border-slate-200 bg-white p-4 max-sm:pb-[max(16px,env(safe-area-inset-bottom))] sm:rounded-b-3xl",
          !single && "md:rounded-bl-none",
        )}
      >
        <Button
          onClick={onTake}
          disabled={busy || script.fullToday}
          className={cn(
            "h-12 w-full rounded-xl text-[15px] font-semibold md:ml-auto md:flex md:w-auto md:px-6",
            noel && "bg-[#c8102e] text-white hover:bg-[#a50f23]",
          )}
          data-testid="challenge-script-take"
        >
          {busy && <Loader2Icon className="mr-2 size-4 animate-spin" />}
          {script.fullToday ? t("fullToday") : t("takeScript")}
        </Button>
      </div>
    </div>
  );
}
