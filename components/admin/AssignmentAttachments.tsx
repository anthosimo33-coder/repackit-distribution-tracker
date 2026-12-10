"use client";

import { ClapperboardIcon, ExternalLinkIcon, ImagesIcon } from "lucide-react";
import { detectInspirationType } from "@/lib/inspiration-url";
import { ModelVideoEmbed } from "@/components/portal/ModelVideoEmbed";
import { useTranslations } from "next-intl";

/** Vidéo « à reproduire » attachée à l'assignation (assignments.modelVideos). */
type ModelVideoItem = {
  id: string;
  url: string;
  title?: string;
  note?: string;
};

/**
 * Blocs « Vidéos modèles » + « Assets » rattachés à une assignation — MÊME donnée
 * que le brief créateur (assignments.modelVideos / dossiers d'assets liés). Rendu
 * UNIQUEMENT s'il y a quelque chose (aucun bloc vide). Partagé par le panneau de
 * détail (variant "panel" : lecteurs intégrés ModelVideoEmbed + pastilles dossiers)
 * et la vue liste (variant "list" : version compacte, liens + noms de dossiers).
 *
 * Purement présentationnel (aucune mutation) : on RÉUTILISE l'existant, on ne
 * réinvente pas l'attachement (qui se fait via les modales dédiées de la liste).
 */
export function AssignmentAttachments({
  assetFolderNames,
  assetFolderCount,
  modelVideos,
  variant = "panel",
}: {
  assetFolderNames: string[];
  assetFolderCount: number;
  modelVideos: ModelVideoItem[];
  variant?: "panel" | "list";
}) {
  const tr = useTranslations("admin.assignments.AssignmentAttachments");
  const hasVideos = modelVideos.length > 0;
  const hasAssets = assetFolderNames.length > 0;
  if (!hasVideos && !hasAssets) return null;

  if (variant === "list") {
    // Compact : la liste est une table dense → pas d'embed, juste les liens des
    // vidéos modèles + les noms de dossiers d'assets (info que les colonnes
    // « Modèles »/« Assets » — de simples compteurs — ne montrent pas).
    return (
      <div className="flex flex-col gap-1.5 text-[13px] text-[var(--jv-tx3)]">
        {hasVideos && (
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <ClapperboardIcon className="size-3.5 shrink-0" />
            {modelVideos.map((mv) => {
              const platform = detectInspirationType(mv.url)?.plateforme ?? "Lien";
              return (
                <a
                  key={mv.id}
                  href={mv.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={mv.title ?? mv.url}
                  className="tg jv-missions-tgn inline-flex max-w-[12rem] items-center gap-1 hover:text-[var(--jv-tx)]"
                >
                  <span className="truncate">{mv.title ?? platform}</span>
                  <ExternalLinkIcon className="size-3 shrink-0" />
                </a>
              );
            })}
          </div>
        )}
        {hasAssets && (
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <ImagesIcon className="size-3.5 shrink-0" />
            <span className="truncate text-[var(--jv-tx2)]">
              {assetFolderNames.join(" · ")}
              {assetFolderCount > 0 && (
                <span className="text-[var(--jv-tx3)]">
                  {" "}{tr("fichier", { assetFolderCount: assetFolderCount })}
                </span>
              )}
            </span>
          </div>
        )}
      </div>
    );
  }

  // Panneau : rendu riche, aligné sur le brief créateur.
  return (
    // Sections de la fiche (`.jv-missions-sec`) : titre de 16 px, icône grise.
    <div className="flex flex-col gap-6">
      {hasVideos && (
        <section className="jv-missions-sec">
          <div className="hd">
            <h3>
              <ClapperboardIcon />
              {tr("videosModeles")}
            </h3>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            {modelVideos.map((mv) => (
              <ModelVideoEmbed
                key={mv.id}
                video={{ url: mv.url, title: mv.title, note: mv.note }}
              />
            ))}
          </div>
        </section>
      )}

      {hasAssets && (
        <section className="jv-missions-sec">
          <div className="hd">
            <h3>
              <ImagesIcon />
              {tr("assets")}
            </h3>
          </div>
          <div className="chips items-center">
            {assetFolderNames.map((name) => (
              <span key={name} className="fc">
                {name}
              </span>
            ))}
            {assetFolderCount > 0 && (
              <span className="text-[13px] text-[var(--jv-tx3)]">
                {tr("fichier2", { assetFolderCount: assetFolderCount })}
              </span>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
