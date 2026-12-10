"use client";

import { useQuery } from "convex/react";
import { useProjectQuery, useProjectMutation } from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import { Badge } from "@/components/ui/badge";
import {
  FORMAT_CONFIGS,
  RECORDING_DEVICE_ICONS,
  RECORDING_DEVICE_LABELS,
  type FormatKey,
} from "@/lib/format-config";
import { getFolderColor } from "@/lib/folder-colors";
import { SourceStatusBadge } from "@/components/shorts/SourceStatusBadge";
import { cn } from "@/lib/utils";
import { PencilIcon } from "lucide-react";
import Image from "next/image";
import type { Dispatch } from "react";
import type { NouveauAction, NouveauData, Step } from "../useNouveauState";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useFormatLabels } from "@/lib/use-format-labels";

/**
 * StepRecap — étape 5 du modal. Récap lecture seule + boutons "Modifier"
 * par section (qui dispatch GOTO step). Le bouton "Créer" final est dans le
 * footer du NouveauModal — il appelle createPublication.
 */
export function StepRecap({
  data,
  dispatch,
}: {
  data: NouveauData;
  dispatch: Dispatch<NouveauAction>;
}) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.common.StepRecap");
  const fmt = useFormatLabels();
  const allHooks = useProjectQuery(api.hooks.listHooks, {});
  // Batch D — résolution image preview pour le récap ScreenRecorder.
  const imagePreview = useQuery(
    api.storage.getPreviewUrl,
    data.image ? { storageId: data.image } : "skip",
  );
  const selectedHook =
    data.hookMode === "biblio"
      ? allHooks?.find((h) => h._id === data.hookId) ?? null
      : null;
  const hookText =
    data.hookMode === "biblio"
      ? selectedHook?.text ?? ""
      : data.customHook.text.trim();
  // P10 — mécanique/niveau retirés du récap (outillage éditorial interne).
  const hookLangue =
    data.hookMode === "biblio"
      ? selectedHook?.langue
      : data.customHook.langue;

  const config = data.mediaType
    ? FORMAT_CONFIGS[data.mediaType as FormatKey]
    : null;

  // Section Hook masquée pour SR (étape 2 skip). Short : section Publication
  // affiche en plus le statut de la source (anti-shadowban).
  const isSR = data.mediaType === "screenrecorder";
  const isShort = data.mediaType === "short";
  const icps = useProjectQuery(api.icps.listIcps, {});
  const selectedIcp = data.icpId
    ? icps?.find((i) => i._id === data.icpId) ?? null
    : null;
  const icpColor = selectedIcp ? getFolderColor(selectedIcp.color) : null;
  const DeviceIcon =
    data.recordingDevice !== undefined
      ? RECORDING_DEVICE_ICONS[data.recordingDevice]
      : null;

  const dateLabel = new Date(data.datePubli).toLocaleDateString(loc, {
    day: "2-digit",
    month: "long",
    year: "numeric",
  });

  return (
    <div className="space-y-4">
      <Section
        title={tr("format2")}
        onEdit={() => dispatch({ type: "GOTO", step: 1 as Step })}
      >
        {config ? (
          <div className="flex items-center gap-2">
            <config.icon className="size-4 text-[var(--jv-tx)]" />
            <span className="font-medium">{fmt.singular(data.mediaType as FormatKey)}</span>
          </div>
        ) : (
          <span className="italic text-[var(--jv-tx3)]">{tr("nonSelectionne")}</span>
        )}
      </Section>

      {!isSR && (
        <Section
          title={tr("hook")}
          onEdit={() => dispatch({ type: "GOTO", step: 2 as Step })}
        >
          {hookText ? (
            <div className="space-y-2">
              <p className="text-sm text-[var(--jv-tx)]">{hookText}</p>
              <div className="flex gap-1.5">
                {hookLangue && <Badge variant="outline">{hookLangue}</Badge>}
                <Badge variant="outline" className="text-[var(--jv-tx2)]">
                  {data.hookMode === "biblio" ? tr("bibliotheque") : tr("custom")}
                </Badge>
              </div>
            </div>
          ) : (
            <span className="italic text-[var(--jv-tx3)]">{tr("nonSaisi")}</span>
          )}
        </Section>
      )}

      <Section
        title={tr("contenu")}
        onEdit={() => dispatch({ type: "GOTO", step: 3 as Step })}
      >
        <div className="space-y-2 text-sm">
          {/* P10 — angle tonal retiré du récap (outillage éditorial interne).
              Le champ reste en base mais n'est plus affiché. */}
          {data.mediaType === "carousel" && (
            <>
              <div>
                <span className="text-[var(--jv-tx2)]">{tr("format")}</span>{" "}
                <span className="font-mono font-medium">{data.format}</span>{" "}{tr("slides", { nbSlides: data.nbSlides })}
              </div>
              <div className="space-y-1">
                {data.slides.map((s, i) => (
                  <div key={i} className="text-xs text-[var(--jv-tx2)]">
                    <span className="text-[var(--jv-tx3)]">{tr("slide", { value: i + 1 })}</span>{" "}
                    {s.trim() ? (
                      s.length > 80 ? s.slice(0, 80) + "…" : s
                    ) : (
                      <span className="italic text-[var(--jv-tx3)]">{tr("vide")}</span>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
          {data.mediaType === "short" && (
            <div className="space-y-2 text-xs text-[var(--jv-tx2)]">
              <div className="flex items-center gap-2">
                <span className="text-[var(--jv-tx3)]">{tr("source")}</span>
                {data.sourceId.trim() ? (
                  <span className="font-mono text-[var(--jv-tx)]">
                    {data.sourceId}
                  </span>
                ) : (
                  <span className="italic text-[var(--jv-tx3)]">{tr("nonSaisie")}</span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[var(--jv-tx3)]">{tr("icpCible")}</span>
                {selectedIcp && icpColor ? (
                  <Badge variant="outline" className="gap-1.5">
                    <span
                      className={cn(
                        "size-2 rounded-full",
                        icpColor.dotClass,
                      )}
                    />
                    {selectedIcp.nom}
                  </Badge>
                ) : (
                  <span className="italic text-[var(--jv-tx3)]">
                    {tr("nonSelectionne")}
                  </span>
                )}
              </div>
              <div>
                <span className="text-[var(--jv-tx3)]">{tr("script")}</span>{" "}
                {data.script.trim() ? (
                  data.script.length > 200
                    ? data.script.slice(0, 200) + "…"
                    : data.script
                ) : (
                  <span className="italic text-[var(--jv-tx3)]">{tr("vide")}</span>
                )}
              </div>
            </div>
          )}
          {data.mediaType === "screenrecorder" && (
            <div className="space-y-2 text-xs text-[var(--jv-tx2)]">
              <div>
                <span className="text-[var(--jv-tx3)]">{tr("titre")}</span>{" "}
                {data.titre.trim() ? (
                  <span className="font-medium text-[var(--jv-tx)]">
                    {data.titre}
                  </span>
                ) : (
                  <span className="italic text-[var(--jv-tx3)]">{tr("vide")}</span>
                )}
              </div>
              <div>
                <span className="text-[var(--jv-tx3)]">{tr("image")}</span>{" "}
                {data.image && imagePreview ? (
                  <Image
                    src={imagePreview}
                    alt={tr("preview")}
                    width={160}
                    height={90}
                    unoptimized
                    className="mt-1 aspect-video rounded border border-[var(--jv-line)] object-cover"
                  />
                ) : (
                  <span className="italic text-[var(--jv-tx3)]">{tr("absente")}</span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[var(--jv-tx3)]">{tr("appareil")}</span>
                {data.recordingDevice && DeviceIcon ? (
                  <Badge variant="outline" className="gap-1">
                    <DeviceIcon className="size-3" />
                    {RECORDING_DEVICE_LABELS[data.recordingDevice]}
                  </Badge>
                ) : (
                  <span className="italic text-[var(--jv-tx3)]">
                    {tr("nonSelectionne")}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[var(--jv-tx3)]">{tr("type")}</span>
                {data.isRepackaging === true ? (
                  <Badge className="border-transparent bg-[var(--jv-pos-bg)] text-[var(--jv-pos)]">
                    {tr("repackagingRepackit")}
                  </Badge>
                ) : data.isRepackaging === false ? (
                  <Badge variant="outline" className="text-[var(--jv-tx2)]">
                    {tr("autreCapture")}
                  </Badge>
                ) : (
                  <span className="italic text-[var(--jv-tx3)]">{tr("nonChoisi")}</span>
                )}
              </div>
              <div>
                <span className="text-[var(--jv-tx3)]">{tr("script")}</span>{" "}
                {data.script.trim() ? (
                  data.script.length > 200
                    ? data.script.slice(0, 200) + "…"
                    : data.script
                ) : (
                  <span className="italic text-[var(--jv-tx3)]">{tr("optionnel")}</span>
                )}
              </div>
            </div>
          )}
        </div>
      </Section>

      <Section
        title={tr("publication")}
        onEdit={() => dispatch({ type: "GOTO", step: 4 as Step })}
      >
        <div className="space-y-1.5 text-sm">
          <div>
            <span className="text-[var(--jv-tx2)]">{tr("plateformes")}</span>{" "}
            {data.plateformes.length > 0 ? (
              <span className="font-medium">{data.plateformes.join(", ")}</span>
            ) : (
              <span className="italic text-[var(--jv-tx3)]">{tr("aucune")}</span>
            )}
          </div>
          <div>
            <span className="text-[var(--jv-tx2)]">{tr("compte")}</span>{" "}
            {data.compte ? (
              <span className="font-mono font-medium">{data.compte}</span>
            ) : (
              <span className="italic text-[var(--jv-tx3)]">{tr("nonSelectionne")}</span>
            )}
          </div>
          <div>
            <span className="text-[var(--jv-tx2)]">{tr("date")}</span>{" "}
            <span className="font-medium">{dateLabel}</span>
          </div>
          {data.notes.trim() && (
            <div>
              <span className="text-[var(--jv-tx2)]">{tr("notes")}</span>{" "}
              <span className="text-[var(--jv-tx)]">{data.notes}</span>
            </div>
          )}
          {isShort && data.sourceId.trim() && (
            <div className="pt-1">
              <SourceStatusBadge sourceId={data.sourceId} />
            </div>
          )}
        </div>
      </Section>
    </div>
  );
}

function Section({
  title,
  onEdit,
  children,
}: {
  title: string;
  onEdit: () => void;
  children: React.ReactNode;
}) {
  const tr = useTranslations("admin.common.Section");
  return (
    <div className="jv-scripts-sub jv-scripts-rs">
      <div className="h">
        <h3 className="jv-scripts-cap">{title}</h3>
        <button type="button" className="sp jv-scripts-i !h-8 !text-[13px]" onClick={onEdit}>
          <PencilIcon />
          {tr("modifier")}
        </button>
      </div>
      {children}
    </div>
  );
}
