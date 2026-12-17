"use client";

import Link from "next/link";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { ArrowLeftIcon, ClipboardListIcon, TypeIcon } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useClipperProject } from "@/components/clip/ClipperProjectProvider";
import { useClipperBase, useMyClip } from "@/components/clip/clipper-data";
import { useReadOnly } from "@/components/portal/ViewAsContext";
import {
  ScriptDestinationZones,
  ScriptInstructionList,
} from "@/components/scripts/ScriptDestinationZones";
import { ScriptNotifCard } from "@/components/scripts/ScriptNotifCard";
import { ModelVideoEmbed } from "@/components/portal/ModelVideoEmbed";
import { PlatformLogo } from "@/components/PlatformLogo";
import { ClipPublishForm } from "@/components/clip/ClipPublishForm";
import {
  VideoUploader,
  type UploadedVideo,
  type VideoUploadFailure,
} from "@/components/VideoUploader";
import { useReportSendFailure } from "@/components/portal/use-report-send-failure";
import { ScriptText } from "@/components/scripts/HookLibreBlock";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useConvexError } from "@/lib/use-convex-error";
import { ASSIGNMENT_STATUS, type AssignmentStatus } from "@/lib/assignment-status";
import { formatDate } from "@/lib/format";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useLabel } from "@/lib/use-label";
import { useTranslations } from "next-intl";

/**
 * FICHE D'UN CLIP — le script à monter, les consignes, le dépôt du montage, et
 * (quand la vidéo est validée) la publication.
 *
 * Écran DÉDIÉ plutôt que réutilisation d'`AssignmentDetailScreen` : ce dernier
 * est câblé sur les queries créatrice et sur son allowlist. Le réutiliser
 * demanderait la couche d'indirection du mode « voir comme » pour un écran qui
 * ne montre ni rému ni estimation de gains. On réutilise les FEUILLES —
 * `ScriptDestinationZones`, `VideoExample`, `VideoUploader` — qui sont
 * exactement ce qui a de la valeur.
 */
export function ClipDetailScreen({ clipId }: { clipId: Id<"assignments"> }) {
  const showError = useConvexError();
  const tc = useTranslations("clip");
  const tLabel = useLabel();
  const loc = useIntlLocale();
  const { projectId } = useClipperProject();
  const readOnly = useReadOnly();
  const base = useClipperBase();
  const clip = useMyClip(projectId, clipId);
  const start = useMutation(api.assignments.startClip);
  const submit = useMutation(api.assignments.submitClipVideo);
  // Un envoi raté remonte à l'équipe (écran Validation), comme une mission.
  const report = useReportSendFailure("clipper");

  if (clip === undefined) return <Skeleton className="h-64 w-full" />;
  if (clip === null) {
    return (
      <Card>
        <CardContent className="space-y-3 py-8 text-center">
          <p className="text-sm text-slate-500">{tc("notFound")}</p>
          <Link
            href={base}
            className="inline-flex h-8 items-center rounded-md border border-slate-200 px-3 text-sm text-slate-700 hover:bg-slate-50"
          >
            {tc("backToClips")}
          </Link>
        </CardContent>
      </Card>
    );
  }

  const statut = clip.status as AssignmentStatus;
  const badge = ASSIGNMENT_STATUS[statut];
  // En OBSERVATION, aucun des trois gestes du clippeur n'est rendu (démarrer,
  // envoyer le montage, publier). Le serveur les refuse déjà à une session
  // admin ; ne pas les rendre évite d'annoncer une action qui échouerait.
  const peutDeposer =
    !readOnly &&
    (statut === "todo" ||
      statut === "in_progress" ||
      statut === "video_rejected");

  async function handleStart() {
    try {
      await start({ projectId, id: clipId });
    } catch (e) {
      toast.error(showError(e, tc("startFailed")));
    }
  }

  async function handleUploaded(v: UploadedVideo) {
    try {
      await submit({
        projectId,
        id: clipId,
        storageId: v.storageId,
        mimeType: v.mimeType,
      });
      toast.success(tc("sent"));
    } catch (e) {
      const message = showError(e, tc("sendFailed"));
      toast.error(message);
      report(projectId, "clip", clipId, { kind: "server", message, file: v.file, error: e });
    }
  }

  function handleFailure(f: VideoUploadFailure) {
    report(projectId, "clip", clipId, f);
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-2">
        <Link
          href={base}
          className="-ml-2 inline-flex items-center rounded-md px-2 py-1 text-sm text-slate-600 hover:bg-slate-100 hover:text-slate-900"
        >
          <ArrowLeftIcon className="mr-1 size-4" />
          {tc("myClips")}
        </Link>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline" className={badge?.className}>
          {badge ? tLabel(badge.labelKey) : statut}
        </Badge>
        {clip.dueDate !== undefined && (
          <span className="text-xs text-slate-500">
            {tc("dueOn", { date: formatDate(clip.dueDate, loc) })}
          </span>
        )}
      </div>

      {/* Dit UNE fois ce qui manque, plutôt que trois emplacements vides. */}
      {readOnly && (
        <p className="text-xs text-slate-500">
          {tc("roNotice")}
        </p>
      )}

      {/* Cibles. Le clip ne sort PUBLIÉ que quand TOUTES ont un lien (B5) :
          l'écran les nomme donc dès maintenant, pas seulement au moment de
          coller. */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{tc("whereItGoes")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-1">
          {clip.targets.length === 0 ? (
            <p className="text-sm text-slate-500">{tc("noTarget")}</p>
          ) : (
            clip.targets.map((t) => (
              <div
                key={`${t.platform}-${t.accountHandle ?? ""}`}
                className="flex items-center justify-between gap-2 text-sm"
              >
                {/* Un handle long passe à la ligne au lieu de pousser le lien
                    « voir le post » hors de la carte. */}
                <span className="min-w-0 break-all text-slate-600">
                  <PlatformLogo plateforme={t.platform} className="mr-[0.4em]" />
                  {t.platform}
                  {t.accountHandle ? (
                    <span className="ml-1 font-mono text-slate-400">
                      {t.accountHandle}
                    </span>
                  ) : null}
                </span>
                {t.publishedUrl ? (
                  <a
                    href={t.publishedUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="shrink-0 text-xs text-primary underline"
                  >
                    {tc("seePost")}
                  </a>
                ) : (
                  <span className="shrink-0 text-xs text-slate-400">{tc("notPublishedYet")}</span>
                )}
              </div>
            ))
          )}
        </CardContent>
      </Card>

      {/* TEXTE À INCRUSTER — distinct du script (à dire/écrire) : le confondre
          fait rater le montage. */}
      {clip.overlayText && (
        <Card className="border-amber-200 bg-amber-50/60">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base text-amber-900">
              <TypeIcon className="size-4 text-amber-500" />
              {tc("overlayText")}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="whitespace-pre-wrap text-sm text-amber-900">
              {clip.overlayText}
            </p>
          </CardContent>
        </Card>
      )}

      {/* SCRIPT MONTÉ. Le clippeur reçoit le TEXTE et les consignes de ses
          blocs, jamais la décomposition (briques, campagne) : elle sert à
          l'anti-coordination. */}
      {clip.scriptZones ? (
        <ScriptDestinationZones
          videoBlocks={clip.scriptZones.videoBlocks}
          descriptionScript={clip.scriptZones.descriptionScript}
          instructions={clip.scriptInstructions}
          hookLibre={clip.scriptHookLibre}
        />
      ) : clip.assembledScript ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{tc("scriptToEdit")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <ScriptText
              text={clip.assembledScript}
              hookLibre={clip.scriptHookLibre}
            />
            <ScriptInstructionList items={clip.scriptInstructions} />
          </CardContent>
        </Card>
      ) : null}

      {/* NOTIF à afficher à l'écran (brique optionnelle de la campagne). */}
      {clip.scriptNotif && (
        <ScriptNotifCard
          text={clip.scriptNotif.text}
          instruction={clip.scriptNotif.instruction}
        />
      )}

      {clip.instructions && (
        <Card className="border-indigo-200 bg-indigo-50/50">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base text-indigo-900">
              <ClipboardListIcon className="size-4 text-indigo-500" />
              {tc("instructions")}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="whitespace-pre-wrap text-sm text-indigo-900">
              {clip.instructions}
            </p>
          </CardContent>
        </Card>
      )}

      {clip.modelVideos && clip.modelVideos.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{tc("modelVideos")}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2">
            {clip.modelVideos.map((mv) => (
              <ModelVideoEmbed
                key={mv.id}
                video={{ url: mv.url, title: mv.title, note: mv.note }}
              />
            ))}
          </CardContent>
        </Card>
      )}

      {/* RETOUR DE REVUE — rendu EN ENTIER, c'est le seul contenu utile d'un
          refus. */}
      {statut === "video_rejected" && clip.videoReviewFeedback && (
        <Card className="border-rose-200 bg-rose-50/60">
          <CardHeader>
            <CardTitle className="text-base text-rose-900">
              {tc("redoTitle")}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="whitespace-pre-wrap text-sm text-rose-900">
              {clip.videoReviewFeedback}
            </p>
          </CardContent>
        </Card>
      )}

      {statut === "todo" && !readOnly && (
        <Button onClick={handleStart} className="w-full">
          {tc("start")}
        </Button>
      )}

      {peutDeposer && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              {statut === "video_rejected"
                ? tc("resend")
                : tc("send")}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            <VideoUploader
              onUploaded={handleUploaded}
              onFailure={handleFailure}
              title={tc("dropHere")}
            />
            <p className="text-xs text-slate-500">
              {tc("unpublishedNotice")}
            </p>
          </CardContent>
        </Card>
      )}

      {statut === "to_publish" && !readOnly && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{tc("publish")}</CardTitle>
          </CardHeader>
          <CardContent>
            <ClipPublishForm
              clipId={clipId}
              targets={clip.targets.map((t) => ({
                platform: t.platform,
                accountHandle: t.accountHandle,
              }))}
            />
          </CardContent>
        </Card>
      )}

      {statut === "video_submitted" && (
        <Card>
          <CardContent className="py-6 text-center text-sm text-slate-500">
            {tc("awaitingReview")}
          </CardContent>
        </Card>
      )}

      {clip.submittedVideoUrl && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{tc("myEdit")}</CardTitle>
          </CardHeader>
          <CardContent>
            <video
              src={clip.submittedVideoUrl}
              controls
              className="w-full rounded-md"
            />
          </CardContent>
        </Card>
      )}
    </div>
  );
}
