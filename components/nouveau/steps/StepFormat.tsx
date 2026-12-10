"use client";

import type { Dispatch } from "react";
import type { MediaType } from "@/lib/media-type";
import { FORMAT_CONFIGS, type FormatKey } from "@/lib/format-config";
import type { NouveauAction } from "../useNouveauState";
import { useTranslations } from "next-intl";
import { useFormatLabels } from "@/lib/use-format-labels";

/**
 * StepFormat — étape 1 du modal. 3 cards cliquables (Carrousel / Short /
 * ScreenRecorder). Click → SET_MEDIATYPE + auto NEXT (passe direct étape 2).
 *
 * ScreenRecorder visible mais disabled tant que Batch D n'a pas livré le
 * mediaType union étendu + Convex storage. Badge "Bientôt disponible".
 */
export function StepFormat({
  selected,
  dispatch,
  onChosen,
}: {
  selected: MediaType | undefined;
  dispatch: Dispatch<NouveauAction>;
  /** Callback fired après SET_MEDIATYPE — utilisé par NouveauModal pour
   *  trigger l'auto-next vers étape 2. Décision tranchée : pas de bouton
   *  "Suivant" en step 1. */
  onChosen: () => void;
}) {
  const tr = useTranslations("admin.common.StepFormat");
  const fmt = useFormatLabels();
  const formatKeys: FormatKey[] = ["carousel", "short", "screenrecorder"];

  return (
    <div className="flex flex-col gap-4">
      <p className="text-[14.5px] text-[var(--jv-tx2)]">
        {tr("quelFormatVeuxTuCreer")}
      </p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {formatKeys.map((key) => {
          const config = FORMAT_CONFIGS[key];
          const Icon = config.icon;
          const isSelected = selected === config.mediaType;
          const disabled = config.disabled === true;
          return (
            <button
              key={key}
              type="button"
              disabled={disabled}
              onClick={() => {
                if (disabled) return;
                dispatch({ type: "SET_MEDIATYPE", mediaType: config.mediaType });
                onChosen();
              }}
              aria-pressed={isSelected}
              className="jv-scripts-opt"
            >
              <div className="flex items-start justify-between gap-2">
                <span className="ic">
                  <Icon aria-hidden />
                </span>
                {disabled && (
                  <span className="tg jv-scripts-tg0 jv-scripts-tgs">
                    {tr("bientotDisponible")}
                  </span>
                )}
              </div>
              <div className="flex flex-col gap-1">
                <span className="t">{fmt.singular(key)}</span>
                <span className="ds">{fmt.description(key)}</span>
              </div>
              <div className="chips">
                {config.allowedPlatforms.map((p) => (
                  <span key={p} className="fc">
                    {p}
                  </span>
                ))}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
