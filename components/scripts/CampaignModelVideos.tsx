"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  useProjectMutation,
  useProjectQueryEnVeille,
} from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { ModelVideosDialog } from "@/components/admin/AssignmentModelVideosDialog";
import { AssignmentAttachments } from "@/components/admin/AssignmentAttachments";
import type { ModelVideo } from "@/lib/model-videos";
import { toast } from "sonner";
import { FilmIcon, Loader2Icon } from "lucide-react";
import { InfoHint } from "@/components/scripts/InfoHint";
import { useTranslations } from "next-intl";
import { useConvexError } from "@/lib/use-convex-error";

/**
 * VIDÉOS EXEMPLES de la campagne (cf scriptCampaigns.modelVideos) : posées une
 * fois ici, recopiées sur chaque vidéo assignée — la créatrice les voit dans son
 * brief (« Vidéos à reproduire ») sans qu'on les joigne mission par mission.
 * La modale est celle des vidéos modèles d'une mission ; elle porte en plus le
 * rattrapage des vidéos déjà assignées.
 */
export function CampaignModelVideos({
  campaignId,
  campaignName,
  modelVideos,
}: {
  campaignId: Id<"scriptCampaigns">;
  campaignName: string;
  modelVideos: ModelVideo[];
}) {
  const tr = useTranslations("admin.scripts.ScriptCampaignDetailPage");
  const add = useProjectMutation(api.scripts.addCampaignModelVideo);
  const remove = useProjectMutation(api.scripts.removeCampaignModelVideo);
  const [open, setOpen] = useState(false);
  const count = modelVideos.length;

  return (
    // Une tuile de la carte « Réglages de la campagne » (page de la campagne).
    <div className="tile" data-testid="campaign-model-videos">
      <span className="tl">
        <FilmIcon className="!size-[15px] !text-[var(--jv-tx2)]" aria-hidden />
        {tr("videosExemples")}
        <InfoHint text={tr("videosExemplesHint")} />
      </span>
      <AssignmentAttachments
        variant="list"
        assetFolderNames={[]}
        assetFolderCount={0}
        modelVideos={modelVideos}
      />
      <div className="jv-scripts-sw">
        <span className="tv tabular-nums">{count}</span>
        {/* Jamais « Ajouter » : des specs de la page visent le premier bouton
            « Ajouter » — celui de la liste des briques, plus bas. */}
        <button
          type="button"
          className="sp jv-scripts-i"
          onClick={() => setOpen(true)}
        >
          {count > 0 ? tr("videosExemplesGerer") : tr("videosExemplesAjouter")}
        </button>
      </div>
      <ModelVideosDialog
        open={open}
        onOpenChange={setOpen}
        heading={tr("videosExemplesTitre", { name: campaignName })}
        description={tr("videosExemplesDescription")}
        emptyText={tr("videosExemplesVide")}
        modelVideos={modelVideos}
        addVideo={(input) => add({ campaignId, ...input })}
        removeVideo={(videoId) => remove({ campaignId, videoId })}
      >
        {count > 0 && <ModelVideosBackfill campaignId={campaignId} />}
      </ModelVideosDialog>
    </div>
  );
}

/**
 * RATTRAPAGE — joint les vidéos exemples aux vidéos de la campagne déjà
 * assignées, pas encore publiées, qui n'en ont pas toutes (cf
 * convex/scripts.backfillCampaignModelVideos). Monté dans la modale seulement :
 * le décompte relit les missions du projet, il ne tourne pas tant que la page
 * est simplement ouverte. Rien à rattraper = rien à l'écran.
 */
function ModelVideosBackfill({
  campaignId,
}: {
  campaignId: Id<"scriptCampaigns">;
}) {
  const showError = useConvexError();
  const tr = useTranslations("admin.scripts.ScriptCampaignDetailPage");
  const count = useProjectQueryEnVeille(api.scripts.modelVideosBackfillCount, {
    campaignId,
  });
  const backfill = useProjectMutation(api.scripts.backfillCampaignModelVideos);
  const [busy, setBusy] = useState(false);

  if (!count) return null;

  async function run() {
    setBusy(true);
    try {
      const { updated, full } = await backfill({ campaignId });
      toast.success(tr("videosExemplesRattrapageFait", { count: updated }));
      if (full > 0) {
        toast.warning(tr("videosExemplesRattrapagePlein", { count: full }));
      }
    } catch (e) {
      toast.error(showError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col items-start gap-3 rounded-[18px] border border-[var(--jv-sub-bd)] bg-[var(--jv-sub)] p-4">
      <p className="text-[13.5px] leading-[1.45] text-[var(--jv-tx2)]">
        {tr("videosExemplesRattrapageExplication")}
      </p>
      <Button
        size="sm"
        variant="outline"
        onClick={run}
        disabled={busy}
        data-testid="campaign-model-videos-backfill"
      >
        {busy && <Loader2Icon className="mr-2 size-4 animate-spin" />}
        {tr("videosExemplesRattrapage", { count })}
      </Button>
    </div>
  );
}
