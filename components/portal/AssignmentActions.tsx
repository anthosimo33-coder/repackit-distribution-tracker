"use client";

import { useState } from "react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import { VideoExample } from "@/components/formats/VideoExample";
import { StreamPlayer } from "@/components/formats/StreamPlayer";
import { ClockIcon, ExternalLinkIcon, UsersIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { PublishTargets, type PublishTarget } from "@/components/portal/PublishTargets";
import { PublishDone } from "@/components/portal/PublishDone";
import { SendVideo } from "@/components/portal/SendVideo";
import { WithdrawExtraVideo } from "@/components/portal/ExtraVideoFlow";

/**
 * Workflow EN DEUX TEMPS côté créateur :
 *   todo / in_progress → « J'ai tourné — envoyer ma vidéo » (SendVideo : la
 *   galerie, l'envoi, la mission commencée au passage) → video_submitted
 *   → [refus] video_rejected (feedback) → renvoi → video_submitted
 *   → [validée] to_publish → colle le lien de CHAQUE plateforme, une à la fois
 *     (PublishTargets → publishOneTarget) → au dernier lien, published (PublishDone).
 * Créatrice de confiance : la mission NAÎT en to_publish (`reviewSkippedFrom`),
 * elle colle directement ses liens (cf convex/videoReviewSkip).
 * La vidéo compte pour la PAIE au dernier lien seulement (règle serveur).
 */

type Target = PublishTarget;

export function AssignmentActions({
  assignment,
  targets,
  projectId,
  submittedVideoUrl,
  submittedVideoMimeType,
  readOnly = false,
  resultShown = false,
}: {
  assignment: Doc<"assignments">;
  targets: Target[];
  projectId: Id<"projects">;
  submittedVideoUrl?: string | null;
  submittedVideoMimeType?: string | null;
  /** Admin view-as : aucune action ; l'état du workflow est rendu en lecture. */
  readOnly?: boolean;
  /**
   * La fiche montre déjà les vues et les gains de la vidéo publiée
   * (MissionResult) : « Publiée partout » ne se montre plus qu'à la fin du
   * dernier lien.
   */
  resultShown?: boolean;
}) {
  const t = useTranslations("portal");
  // Alias STABLE : les `.map((t) => …)` de ce fichier nomment leur cible `t` et
  // masquent le hook à l'intérieur. Renommer le paramètre toucherait beaucoup
  // plus de lignes qu'un alias, pour le même résultat.
  const tr = t;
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

  const myVideoPreview = (
    <MyVideoPreview
      assignment={assignment}
      submittedVideoUrl={submittedVideoUrl}
      submittedVideoMimeType={submittedVideoMimeType}
    />
  );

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
        {/* À refaire : le motif est dans le fil et la vidéo refusée sous sa
            ligne, sur la fiche (axe 6, A1). */}
        {s === "video_rejected" && (
          <ReadOnlyState tone="slate" label={t("assignment.ro.resubmit")} />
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

  // ── todo | in_progress → tourner, puis envoyer ─────────────────────────────
  if (s === "todo" || s === "in_progress") {
    return (
      <SendVideo
        projectId={projectId}
        assignmentId={assignment._id}
        label={t("assignment.sendShot")}
        startFirst={s === "todo"}
      />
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

  // ── video_rejected → renvoyer ──────────────────────────────────────────────
  // Le motif est le premier message du fil et la vidéo refusée a sa ligne sur
  // la fiche (axe 6, A1) : reste le bouton fixe.
  if (s === "video_rejected") {
    const resend = (
      <SendVideo
        projectId={projectId}
        assignmentId={assignment._id}
        label={t("assignment.resendShot")}
        startFirst={false}
      />
    );
    // Une vidéo EN PLUS refusée : il peut aussi y renoncer.
    if (assignment.initiative !== "creator") return resend;
    return (
      <div className="space-y-3">
        {resend}
        <WithdrawExtraVideo projectId={projectId} assignmentId={assignment._id} />
      </div>
    );
  }

  // ── to_publish → un lien par plateforme, chacun dès qu'il est en ligne ───
  // `#publier` : l'ancre du bouton « Publier maintenant » de l'accueil sur
  // ordinateur (axe 7), qui mène droit aux liens.
  if (s === "to_publish") {
    return (
      <div id="publier" className="scroll-mt-24">
        <PublishTargets
          assignment={assignment}
          targets={targets}
          projectId={projectId}
          onBeforeLast={() => setDueBefore(cycleDue)}
          onComplete={() => setJustPublished(true)}
        />
      </div>
    );
  }

  // ── published | paid ───────────────────────────────────────────────────────
  // Juste après le dernier lien : la fin de mission (gain du cycle, mission
  // suivante). Ensuite, la fiche montre ses vues et ses gains (MissionResult) ;
  // sans eux (projet sans paie suivie), « Publiée partout » et ses liens restent.
  if (!justPublished && resultShown) return null;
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

/**
 * La vidéo envoyée par la créatrice (Cloudflare Stream, sinon le fichier) — la
 * revue en attente, et « Ta vidéo refusée » sur la fiche à refaire (axe 6, A1).
 * Rien tant qu'aucune vidéo n'est lisible.
 */
export function MyVideoPreview({
  assignment,
  submittedVideoUrl,
  submittedVideoMimeType,
}: {
  assignment: Doc<"assignments">;
  submittedVideoUrl?: string | null;
  submittedVideoMimeType?: string | null;
}) {
  const t = useTranslations("portal");
  const streamUid = assignment.submittedVideoStreamUid;
  const streamStatus = assignment.submittedVideoStreamStatus;
  if (streamUid && (streamStatus === "ready" || streamStatus === "processing")) {
    return <StreamPlayer uid={streamUid} status={streamStatus} title={t("assignment.myVideo")} />;
  }
  if (assignment.submittedVideoStorageId && submittedVideoUrl !== undefined) {
    return (
      <VideoExample
        example={{
          kind: "file",
          storageId: assignment.submittedVideoStorageId,
          title: t("assignment.myVideo"),
          mimeType: submittedVideoMimeType ?? "video/mp4",
          url: submittedVideoUrl ?? null,
        }}
      />
    );
  }
  return null;
}
