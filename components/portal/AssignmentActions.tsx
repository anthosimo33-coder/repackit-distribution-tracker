"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { VideoUploader, type UploadedVideo } from "@/components/VideoUploader";
import { VideoExample } from "@/components/formats/VideoExample";
import { StreamPlayer } from "@/components/formats/StreamPlayer";
import {
  Loader2Icon,
  PlayIcon,
  UploadIcon,
  ClockIcon,
  ExternalLinkIcon,
  UsersIcon,
} from "lucide-react";
import { toast } from "sonner";
import { useConvexError } from "@/lib/use-convex-error";
import { useTranslations } from "next-intl";
import { PublishTargets, type PublishTarget } from "@/components/portal/PublishTargets";
import { PublishDone } from "@/components/portal/PublishDone";

/**
 * Workflow EN DEUX TEMPS côté créateur :
 *   todo → « Je commence » → in_progress
 *   → « Soumettre ma vidéo » (upload MP4 modal) → video_submitted (en revue)
 *   → [refus] video_rejected (feedback) → re-upload → video_submitted
 *   → [validée] to_publish → colle le lien de CHAQUE plateforme, une à la fois
 *     (PublishTargets → publishOneTarget) → au dernier lien, published (PublishDone).
 * Créatrice de confiance : la mission NAÎT en to_publish (`reviewSkippedFrom`),
 * elle colle directement ses liens (cf convex/videoReviewSkip).
 * La vidéo compte pour la PAIE au dernier lien seulement (règle serveur).
 */

type Target = PublishTarget;

/** Bouton d'action TACTILE : pleine largeur + 44px sur mobile, normal en desktop. */
const ACTION_BTN = "h-11 w-full text-base sm:h-9 sm:w-auto sm:text-sm";


export function AssignmentActions({
  assignment,
  targets,
  projectId,
  submittedVideoUrl,
  submittedVideoMimeType,
  readOnly = false,
}: {
  assignment: Doc<"assignments">;
  targets: Target[];
  projectId: Id<"projects">;
  submittedVideoUrl?: string | null;
  submittedVideoMimeType?: string | null;
  /** Admin view-as : aucune action ; l'état du workflow est rendu en lecture. */
  readOnly?: boolean;
}) {
  const showError = useConvexError();
  const t = useTranslations("portal");
  // Alias STABLE : les `.map((t) => …)` de ce fichier nomment leur cible `t` et
  // masquent le hook à l'intérieur. Renommer le paramètre toucherait beaucoup
  // plus de lignes qu'un alias, pour le même résultat.
  const tr = t;
  const start = useMutation(api.assignments.startAssignment);
  const submitVideo = useMutation(api.assignments.submitVideo);

  const [uploadOpen, setUploadOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  // FIN DE MISSION (maquette A4) : « +5 € · ton cycle passe à 85 € » se lit
  // comme l'écart du dû du cycle entre AVANT le dernier lien et après. Lu
  // seulement quand il peut servir (à publier, ou juste publiée) — pas sur
  // chaque fiche ouverte.
  const [justPublished, setJustPublished] = useState(false);
  const [dueBefore, setDueBefore] = useState<number | null>(null);
  const [now] = useState(() => Date.now());
  const payments = useQuery(
    api.payments.getMyPayments,
    !readOnly && (assignment.status === "to_publish" || justPublished)
      ? { projectId }
      : "skip",
  );
  const cycleDue = (() => {
    if (!payments) return null;
    const cycle =
      payments.find((p) => now >= p.cycleStart && now < p.cycleEnd) ?? payments[0] ?? null;
    return cycle?.totalDue ?? 0;
  })();

  const s = assignment.status;
  // Publie SANS VALIDATION (créatrice de confiance, cf convex/videoReviewSkip) :
  // la mission est « à publier » sans que personne ait validé de vidéo. Même
  // formulaire de liens ; seul le bandeau change — « ta vidéo est validée »
  // serait faux.
  const noReview = assignment.reviewSkippedFrom !== undefined;
  // Compte GÉRÉ par l'équipe : la créatrice ne soumet ni ne publie rien (l'admin
  // le fait). Rendu en LECTURE seule + marqueur, quel que soit readOnly.
  const managed = assignment.managedByAdmin === true;

  async function handleStart() {
    setBusy(true);
    try {
      await start({ projectId, id: assignment._id });
      toast.success(t("assignment.started"));
    } catch (e) {
      toast.error(showError(e, t("assignment.startFailed")));
    } finally {
      setBusy(false);
    }
  }

  async function handleUploaded(v: UploadedVideo) {
    setBusy(true);
    try {
      await submitVideo({
        projectId,
        id: assignment._id,
        storageId: v.storageId,
        mimeType: v.mimeType,
      });
      setUploadOpen(false);
      toast.success(t("assignment.videoSent"));
    } catch (e) {
      toast.error(showError(e, t("assignment.videoSendFailed")));
    } finally {
      setBusy(false);
    }
  }

  const streamUid = assignment.submittedVideoStreamUid;
  const streamStatus = assignment.submittedVideoStreamStatus;
  const myVideoPreview =
    streamUid && (streamStatus === "ready" || streamStatus === "processing") ? (
      // Cloudflare Stream a transcodé ta vidéo → tu la revois lisible (HEVC
      // inclus), même si ton .mov ne s'ouvrait pas dans le navigateur.
      <StreamPlayer
        uid={streamUid}
        status={streamStatus}
        title={t("assignment.myVideo")}
      />
    ) : assignment.submittedVideoStorageId && submittedVideoUrl !== undefined ? (
      <VideoExample
        example={{
          kind: "file",
          storageId: assignment.submittedVideoStorageId,
          title: t("assignment.myVideo"),
          mimeType: submittedVideoMimeType ?? "video/mp4",
          url: submittedVideoUrl ?? null,
        }}
      />
    ) : null;

  // ── Compte GÉRÉ par l'équipe (LECTURE SEULE + marqueur) ─────────────────────
  // La créatrice SUIT sa vidéo (script au-dessus, post + perfs dans « Mes
  // vidéos ») mais ne soumet ni ne publie RIEN : l'équipe s'en charge. Aucune
  // action mutatrice ; on montre le marqueur « géré par l'équipe » + les liens
  // publiés le cas échéant. Branche AVANT readOnly et le rendu normal → le
  // chemin créateur classique reste strictement inchangé.
  if (managed) {
    const publishedTargets = targets.filter((t) => t.publishedUrl);
    const isOnline = s === "published" || s === "paid";
    return (
      <div className="space-y-3" data-testid="managed-assignment-actions">
        <div className="flex items-start gap-2 rounded-md border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-600">
          <UsersIcon className="mt-0.5 size-4 shrink-0 text-slate-400" />
          <span>
            <span className="font-medium text-slate-800">{t("assignment.managedBadge2")}</span>{" "}
            {t("assignment.managedNotice")}
          </span>
        </div>
        {isOnline && publishedTargets.length > 0 && (
          <div className="space-y-1">
            {publishedTargets.map((t) => (
              <a
                key={t.platform}
                href={t.publishedUrl!}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-sm text-primary hover:underline"
              >
                {tr("assignment.seePostOn", { platform: t.platform })}
                <ExternalLinkIcon className="size-3.5" />
              </a>
            ))}
          </div>
        )}
      </div>
    );
  }

  // ── Admin view-as (LECTURE SEULE) ──────────────────────────────────────────
  // Aucune action : on montre l'ÉTAT du workflow (où en est le créateur) +, le
  // cas échéant, la vidéo soumise et les liens publiés. Les boutons/formulaires
  // mutateurs (commencer, soumettre, confirmer) sont absents. Branche placée
  // AVANT le rendu normal → le chemin créateur reste strictement inchangé.
  if (readOnly) {
    const publishedTargets = targets.filter((t) => t.publishedUrl);
    return (
      <div className="space-y-3">
        {s === "todo" && (
          <ReadOnlyState tone="slate" label={t("assignment.ro.todo")} />
        )}
        {s === "in_progress" && (
          <ReadOnlyState tone="slate" label={t("assignment.ro.inProgress")} />
        )}
        {s === "video_submitted" && (
          <>
            <ReadOnlyState tone="amber" label={t("assignment.ro.submitted")} />
            {myVideoPreview}
          </>
        )}
        {s === "video_rejected" && (
          <>
            {assignment.videoReviewFeedback && (
              <div className="rounded-md border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">
                <p className="font-semibold">{t("assignment.redoTitle")}</p>
                <p>{assignment.videoReviewFeedback}</p>
              </div>
            )}
            {myVideoPreview}
            <ReadOnlyState tone="slate" label={t("assignment.ro.resubmit")} />
          </>
        )}
        {s === "to_publish" && (
          <>
            <ReadOnlyState
              tone="emerald"
              label={
                noReview
                  ? t("assignment.ro.toPublishNoReview")
                  : t("assignment.ro.toPublish")
              }
            />
            {/* Une plateforme déjà collée (publication une à une). */}
            {publishedTargets.map((t) => (
              <a
                key={t.platform}
                href={t.publishedUrl!}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-sm text-primary hover:underline"
              >
                {tr("assignment.seePostOn", { platform: t.platform })}
                <ExternalLinkIcon className="size-3.5" />
              </a>
            ))}
          </>
        )}
        {(s === "published" || s === "paid") && (
          <>
            <ReadOnlyState
              tone="emerald"
              label={s === "paid" ? t("assignment.publishedPaid") : t("assignment.publishedOnly")}
            />
            {publishedTargets.map((t) => (
              <a
                key={t.platform}
                href={t.publishedUrl!}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-sm text-primary hover:underline"
              >
                {tr("assignment.seePostOn", { platform: t.platform })}
                <ExternalLinkIcon className="size-3.5" />
              </a>
            ))}
          </>
        )}
      </div>
    );
  }

  const uploadModal = (
    <Dialog open={uploadOpen} onOpenChange={(o) => !busy && setUploadOpen(o)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("assignment.uploadTitle")}</DialogTitle>
          <DialogDescription>
            {t("assignment.uploadHint", { count: targets.length })}
          </DialogDescription>
        </DialogHeader>
        <VideoUploader
          onUploaded={handleUploaded}
          disabled={busy}
          title={t("assignment.dropHere")}
        />
      </DialogContent>
    </Dialog>
  );

  // ── todo ───────────────────────────────────────────────────────────────────
  if (s === "todo") {
    return (
      <Button onClick={handleStart} disabled={busy} className={ACTION_BTN}>
        {busy ? (
          <Loader2Icon className="mr-2 size-4 animate-spin" />
        ) : (
          <PlayIcon className="mr-2 size-4" />
        )}
        {t("assignment.start")}
      </Button>
    );
  }

  // ── in_progress → soumettre la vidéo ───────────────────────────────────────
  if (s === "in_progress") {
    return (
      <div className="space-y-2">
        <p className="text-sm text-slate-600">{t("assignment.shootHint")}</p>
        <Button
          onClick={() => setUploadOpen(true)}
          disabled={busy}
          className={ACTION_BTN}
        >
          <UploadIcon className="mr-2 size-4" />{t("assignment.submitMine")}</Button>
        {uploadModal}
      </div>
    );
  }

  // ── video_submitted → en attente ───────────────────────────────────────────
  if (s === "video_submitted") {
    return (
      <div className="space-y-3">
        <div className="flex items-center gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-700">
          <ClockIcon className="size-4 shrink-0" />{t("assignment.sentAwaiting")}</div>
        {myVideoPreview}
      </div>
    );
  }

  // ── video_rejected → feedback + re-upload ──────────────────────────────────
  if (s === "video_rejected") {
    return (
      <div className="space-y-3">
        {assignment.videoReviewFeedback && (
          <div className="rounded-md border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">
            <p className="font-semibold">{t("assignment.redoTitle")}</p>
            <p>{assignment.videoReviewFeedback}</p>
          </div>
        )}
        {myVideoPreview}
        <Button
          onClick={() => setUploadOpen(true)}
          disabled={busy}
          className={ACTION_BTN}
        >
          <UploadIcon className="mr-2 size-4" />{t("assignment.resubmit")}</Button>
        {uploadModal}
      </div>
    );
  }

  // ── to_publish → un lien par plateforme, chacun dès qu'il est en ligne ───
  if (s === "to_publish") {
    return (
      <PublishTargets
        assignment={assignment}
        targets={targets}
        projectId={projectId}
        onBeforeLast={() => setDueBefore(cycleDue)}
        onComplete={() => setJustPublished(true)}
      />
    );
  }

  // ── published | paid ───────────────────────────────────────────────────────
  return (
    <PublishDone
      assignmentId={assignment._id}
      status={s}
      targets={targets}
      projectId={projectId}
      justPublished={justPublished}
      gain={
        dueBefore !== null && cycleDue !== null
          ? { added: cycleDue - dueBefore, total: cycleDue }
          : null
      }
    />
  );
}

const READONLY_TONE: Record<string, string> = {
  slate: "border-slate-200 bg-slate-50 text-slate-600",
  amber: "border-amber-200 bg-amber-50 text-amber-700",
  emerald: "border-emerald-200 bg-emerald-50 text-emerald-700",
};

/** Encart d'état (admin view-as) : montre où en est le créateur, sans action. */
function ReadOnlyState({
  tone,
  label,
}: {
  tone: "slate" | "amber" | "emerald";
  label: string;
}) {
  const t = useTranslations("portal.assignment");
  return (
    <div
      data-testid="assignment-readonly-state"
      className={`flex items-center gap-2 rounded-md border p-3 text-sm ${READONLY_TONE[tone]}`}
    >
      <ClockIcon className="size-4 shrink-0" />
      {label}
    </div>
  );
}
