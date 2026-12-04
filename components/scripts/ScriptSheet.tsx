"use client";

import { useId, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { CopyButton } from "@/components/ui/CopyButton";
import { SimpleMarkdown } from "@/components/ui/SimpleMarkdown";
import { brickModeDisplay, type BrickMode } from "@/lib/script-mode";
import { useLabel } from "@/lib/use-label";
import { cn } from "@/lib/utils";

/**
 * « TON SCRIPT » (axe 4, maquette A1) — le script tel qu'on le lit avant de
 * tourner : un titre et « Copier », puis chaque partie sous son étiquette, le
 * hook en très gros, le reste en texte de lecture. Pas de carte autour : sur la
 * fiche, le script EST la page.
 *
 * Partagé par la fiche créatrice (hook / corps / fin, ou les zones Snytch) et
 * l'aperçu admin « ce que verra la créatrice ».
 */
export function ScriptSheet({
  copyText,
  children,
  className,
}: {
  /** Ce que « Copier » met dans le presse-papier : le texte à dire, tel quel. */
  copyText: string;
  children: ReactNode;
  className?: string;
}) {
  const t = useTranslations("portal.script");
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      data-testid="script-sheet"
      className={cn("flex flex-col gap-[22px]", className)}
    >
      <div className="flex items-center justify-between gap-3">
        <h2 id={titleId} className="text-[17px] font-bold text-slate-900">
          {t("sheetTitle")}
        </h2>
        <CopyButton
          text={copyText}
          className="h-9 rounded-[10px] border-slate-300 px-3 text-sm font-semibold"
        />
      </div>
      {children}
    </section>
  );
}

/**
 * Une partie du script : son étiquette (orange pour le hook), son mode quand le
 * projet le précise (à dire, à afficher, les deux), le texte, et la consigne
 * éventuelle dessous.
 */
export function ScriptSection({
  label,
  hook = false,
  mode,
  text,
  children,
  after,
}: {
  /** Absente : un script d'un seul tenant, sans parties à nommer. */
  label?: string;
  /** Le hook : étiquette orange et texte en très gros. */
  hook?: boolean;
  mode?: BrickMode;
  /** Texte markdown du bloc ; `children` le remplace (hook libre). */
  text?: string;
  children?: ReactNode;
  /** Sous le texte : consigne, boutons de copie. */
  after?: ReactNode;
}) {
  const tLabel = useLabel();
  const d = mode ? brickModeDisplay(mode) : null;
  return (
    <div className="flex flex-col gap-2" data-testid="script-section">
      {(label || d) && (
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          {label && (
            <p
              className={cn(
                "text-xs font-bold tracking-[0.06em] uppercase",
                hook ? "text-orange-700" : "text-slate-500",
              )}
            >
              {label}
            </p>
          )}
          {d && (
            <p
              className="flex items-center gap-1.5 text-sm font-medium text-slate-600"
              data-mode={mode}
            >
              <span aria-hidden>{d.icon}</span>
              {tLabel(d.labelKey)}
            </p>
          )}
        </div>
      )}
      {children ??
        (text !== undefined && (
          <SimpleMarkdown
            content={text}
            className={cn(
              "space-y-3 text-slate-900 [&_li]:text-slate-900 [&_p]:text-slate-900",
              hook
                ? "text-[26px] leading-[1.25] font-bold tracking-[-0.01em]"
                : "text-lg leading-[1.5]",
            )}
          />
        ))}
      {after}
    </div>
  );
}
