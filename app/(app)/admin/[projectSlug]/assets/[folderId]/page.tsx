"use client";

import { useParams } from "next/navigation";
import Link from "next/link";
import {
  useProjectQuery,
  useProjectMutation,
} from "@/components/project/use-project-convex";
import { useProjectPath } from "@/components/project/ProjectProvider";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Skeleton } from "@/components/ui/skeleton";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import { AssetUploader } from "@/components/admin/AssetUploader";
import { toast } from "sonner";
import {
  ArrowLeftIcon,
  FilmIcon,
  ImageIcon,
  ImagesIcon,
  SparklesIcon,
  Trash2Icon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useConvexError } from "@/lib/use-convex-error";

export default function AssetFolderDetailPage() {
  const showError = useConvexError();
  const tr = useTranslations("admin.library.AssetFolderDetailPage");
  const params = useParams<{ folderId: string }>();
  const folderId = params.folderId as Id<"assetFolders">;
  const projectPath = useProjectPath();
  const folders = useProjectQuery(api.assets.listAssetFolders, {});
  const assets = useProjectQuery(api.assets.listAssets, { folderId });
  const removeAsset = useProjectMutation(api.assets.deleteAsset);

  const folder = folders?.find((f) => f._id === folderId);

  async function onDelete(id: Id<"assets">) {
    try {
      await removeAsset({ id });
      toast.success(tr("fichierSupprime"));
    } catch (e) {
      toast.error(showError(e));
    }
  }

  // Refonte : en-tête commun (retour en pilule), bandeau `.ban` si le dossier
  // nettoie ses images, puis une rangée : la zone d'envoi (carte `.mesh`,
  // collante à gauche) et la carte des fichiers en vignettes carrées.
  return (
    <div className="main">
      <AdminPageHeader
        className="jv-bibliotheque-top"
        title={
          folders === undefined
            ? "…"
            : (folder?.name ?? tr("dossierIntrouvable"))
        }
        subtitle={tr("imagesJpgPngWebp10")}
        actions={
          <Link href={projectPath("/assets")} className="ol">
            <ArrowLeftIcon className="size-[18px]" />
            {tr("assets")}
          </Link>
        }
      />

      {folder?.postprocessImages === true && (
        <div className="ban" role="status">
          <span className="bic">
            <SparklesIcon className="size-3.5" />
          </span>
          <p>
            {tr("contenuAPublier")} {tr("lesImagesDeposeesIciSont")}
          </p>
        </div>
      )}

      <section className="row">
        {folder && (
          <AssetUploader
            folderId={folderId}
            postprocess={folder.postprocessImages === true}
            className="jv-bibliotheque-sticky flex-[1_1_320px]"
          />
        )}

        <article className="card flex-[3_1_560px]">
          <div className="ch">
            <span className="cti">{tr("fichiers")}</span>
            {assets !== undefined && assets.length > 0 && (
              <span className="mut">
                {tr("nFichiers", { count: assets.length })}
              </span>
            )}
          </div>

          {assets === undefined ? (
            <div className="jv-bibliotheque-grid">
              {Array.from({ length: 4 }).map((_, i) => (
                <Skeleton
                  key={i}
                  className="aspect-square rounded-[20px] bg-[var(--jv-sub)]"
                />
              ))}
            </div>
          ) : assets.length === 0 ? (
            <div className="jv-bibliotheque-empty">
              <span className="jv-bibliotheque-eic">
                <ImagesIcon />
              </span>
              <p>{tr("aucunFichierDansCeDossier")}</p>
            </div>
          ) : (
            <div className="jv-bibliotheque-grid">
              {assets.map((a) => (
                <div key={a._id} className="jv-bibliotheque-vig">
                  <div className="jv-bibliotheque-th sq">
                    {/* Sous l'image : la trame et le glyphe, visibles tant que
                        le fichier ne s'affiche pas (URL absente, chargement). */}
                    <div className="jv-bibliotheque-fb" aria-hidden>
                      <span className="jv-bibliotheque-fbi">
                        {a.contentType.startsWith("video/") ? (
                          <FilmIcon />
                        ) : (
                          <ImageIcon />
                        )}
                      </span>
                    </div>
                    {a.url &&
                      (a.contentType.startsWith("video/") ? (
                        <video src={a.url} controls preload="metadata" />
                      ) : (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={a.url}
                          alt={a.fileName}
                          onError={(e) => {
                            e.currentTarget.style.visibility = "hidden";
                          }}
                        />
                      ))}
                    {a.contentType.startsWith("video/") && (
                      <span className="jv-bibliotheque-pill corner">
                        {tr("video")}
                      </span>
                    )}
                    <button
                      type="button"
                      className="jv-bibliotheque-ov r del"
                      onClick={() => onDelete(a._id)}
                      aria-label={tr("supprimer", { fileName: a.fileName })}
                    >
                      <Trash2Icon />
                    </button>
                  </div>
                  <div className="jv-bibliotheque-vm">
                    <p className="jv-bibliotheque-vs" title={a.fileName}>
                      <span>{a.fileName}</span>
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </article>
      </section>
    </div>
  );
}
