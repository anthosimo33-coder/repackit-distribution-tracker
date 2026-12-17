"use client";

import { Fragment, useState } from "react";
import { useRouter } from "next/navigation";
import type { FunctionReturnType } from "convex/server";
import {
  ArchiveRestoreIcon,
  ClockIcon,
  DownloadIcon,
  FilmIcon,
  Link2Icon,
  Loader2Icon,
  TrashIcon,
} from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useProjectMutation, useProjectQuery } from "@/components/project/use-project-convex";
import { useProjectPath } from "@/components/project/ProjectProvider";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import { PlatformLogo } from "@/components/PlatformLogo";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { StreamPlayer } from "@/components/formats/StreamPlayer";
import { VideoExample } from "@/components/formats/VideoExample";
import { useVideoDownload } from "@/components/admin/use-video-download";
import { ASSIGNMENT_STATUS, type AssignmentStatus } from "@/lib/assignment-status";
import { DELETED_VIDEO_RETENTION_DAYS, joursAvantEffacement } from "@/lib/assignment-video";
import { submittedVideoFilename } from "@/lib/video-download";
import { useLabel } from "@/lib/use-label";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useConvexError } from "@/lib/use-convex-error";
import { cn } from "@/lib/utils";

type DeletedVideo = FunctionReturnType<typeof api.deletedVideos.listDeletedVideos>[number];

/** Effacement imminent : la carte le signale en ambre. */
const JOURS_ALERTE = 3;

/**
 * ÉCRAN « VIDÉOS SUPPRIMÉES » (Production) — les vidéos des missions supprimées,
 * gardées DELETED_VIDEO_RETENTION_DAYS jours (convex/deletedVideos). Pour
 * chacune : télécharger, ou la RATTACHER à une mission de la même créatrice qui
 * n'a encore rien envoyé — elle reprend alors le circuit normal (Validation).
 *
 * Refonte noir/blanc : une carte « À récupérer » dont chaque vidéo est un
 * sous-bloc, comme la file de Validation (lecteur vertical à gauche, fiche et
 * actions à droite) ; le compte à rebours de l'effacement en pastille `.st`.
 *
 * Réservé à qui peut supprimer une mission (bloc `assignments.manage`, garde de
 * la page + du serveur), dans son périmètre de créatrices.
 */
export function DeletedVideosScreen() {
  const tr = useTranslations("admin.assignments.DeletedVideosPage");
  const trc = useTranslations("admin.validation.DeletedVideosScreen");
  const rows = useProjectQuery(api.deletedVideos.listDeletedVideos, {});
  const [now] = useState(() => Date.now());
  const [attach, setAttach] = useState<DeletedVideo | null>(null);

  return (
    <div className="main jv-validation-page">
      <AdminPageHeader
        title={tr("titre")}
        subtitle={
          <span className="block max-w-[680px]">
            {tr("intro", { jours: DELETED_VIDEO_RETENTION_DAYS })}
          </span>
        }
      />

      <section className="card">
        <div className="ch">
          <h2 className="cti">
            <ArchiveRestoreIcon aria-hidden />
            {trc("aRecuperer")}
          </h2>
          {rows !== undefined && rows.length > 0 && (
            <span className="mut">{trc("nVideos", { count: rows.length })}</span>
          )}
        </div>
        {rows === undefined ? (
          <div className="jv-validation-grid">
            <Skeleton className="h-96 w-full rounded-[20px]" />
            <Skeleton className="h-96 w-full rounded-[20px]" />
          </div>
        ) : rows.length === 0 ? (
          <div className="jv-validation-empty" data-testid="deleted-videos-empty">
            <span className="jv-validation-ic">
              <TrashIcon aria-hidden />
            </span>
            <p>{tr("aucune", { jours: DELETED_VIDEO_RETENTION_DAYS })}</p>
          </div>
        ) : (
          <div className="jv-validation-grid">
            {rows.map((r) => (
              <DeletedVideoCard key={r._id} row={r} now={now} onAttach={() => setAttach(r)} />
            ))}
          </div>
        )}
      </section>

      <AttachVideoDialog row={attach} onClose={() => setAttach(null)} />
    </div>
  );
}

function DeletedVideoCard({ row, now, onAttach }: { row: DeletedVideo; now: number; onAttach: () => void }) {
  const tr = useTranslations("admin.assignments.DeletedVideosPage");
  const tLabel = useLabel();
  const loc = useIntlLocale();
  const [unreadable, setUnreadable] = useState(false);
  const jours = joursAvantEffacement(row.purgeAfter, now);
  const creatorName = row.creatorName ?? tr("createatriceInconnue");
  const filename = submittedVideoFilename({
    creatorName,
    label: row.campaignName ?? "",
    mimeType: row.mimeType,
  });
  const { downloading, onDownload } = useVideoDownload(row.url, filename, tr("telechargementOuvertDansOnglet"));
  const statut = tLabel(
    (ASSIGNMENT_STATUS[row.statusAtDeletion as AssignmentStatus] ?? ASSIGNMENT_STATUS.todo).labelKey,
  );
  const quand = new Date(row.deletedAt).toLocaleString(loc, {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  const lecteurStream =
    row.streamUid !== null && (row.streamStatus === "ready" || row.streamStatus === "processing");
  const lecteurFichier = !lecteurStream && Boolean(row.url && row.storageId);

  return (
    <article className="jv-validation-item" data-testid={`deleted-video-${row.assignmentId}`}>
      <div className="jv-validation-side">
        <div className={cn("jv-validation-player", !lecteurStream && !lecteurFichier && "off")}>
          {lecteurStream ? (
            <StreamPlayer uid={row.streamUid!} status={row.streamStatus as "ready" | "processing"} />
          ) : lecteurFichier ? (
            <VideoExample
              example={{ kind: "file", storageId: row.storageId!, title: "", mimeType: row.mimeType ?? "video/mp4", url: row.url }}
              onUnreadable={() => setUnreadable(true)}
            />
          ) : (
            tr("apercuIndisponible")
          )}
        </div>
      </div>

      <div className="jv-validation-body">
        <div className="jv-validation-tags">
          <span
            className={cn("st", jours <= JOURS_ALERTE ? "w" : "n")}
            data-testid="deleted-video-days-left"
          >
            <ClockIcon className="i" aria-hidden />
            {jours === 0 ? tr("effaceeAujourdhui") : tr("joursRestants", { count: jours })}
          </span>
        </div>

        <dl className="jv-validation-dl">
          <dt>{tr("createatrice")}</dt>
          <dd className="font-medium">{creatorName}</dd>
          <dt>{tr("compte")}</dt>
          <dd className="text-[var(--jv-tx2)]">
            {row.comptes.length === 0
              ? "—"
              : row.comptes.map((c, i) => (
                  <Fragment key={`${c.platform}-${c.handle}`}>
                    {i > 0 && ", "}
                    {c.handle} (
                    <PlatformLogo plateforme={c.platform} className="mr-[0.4em]" />
                    {c.platform})
                  </Fragment>
                ))}
          </dd>
          <dt>{tr("campagne")}</dt>
          <dd>{row.campaignName ?? "—"}</dd>
          <dt>{tr("supprimeeLe")}</dt>
          <dd data-testid="deleted-video-when">
            {quand}
            <span className="s">
              {tr("par", { qui: row.deletedByName ?? tr("auteurInconnu") })} · {tr("statutAlors", { statut })}
            </span>
          </dd>
        </dl>

        {unreadable && (
          <p className="jv-validation-warn">
            <FilmIcon aria-hidden />
            {tr("illisibleIci")}
          </p>
        )}

        <div className="jv-validation-act">
          <button type="button" className="wp pp" onClick={onAttach} data-testid="deleted-video-attach">
            <Link2Icon className="i s" aria-hidden />
            {tr("rattacher")}
          </button>
          {row.url ? (
            <a
              href={row.url}
              download={filename}
              onClick={onDownload}
              aria-disabled={downloading}
              data-testid="deleted-video-download"
              className="ol"
            >
              {downloading ? <Loader2Icon className="animate-spin" aria-hidden /> : <DownloadIcon aria-hidden />}
              {tr("telecharger")}
            </a>
          ) : null}
        </div>
      </div>
    </article>
  );
}

/**
 * RATTACHER À UNE MISSION — les missions de la même créatrice qui n'ont encore
 * rien envoyé. S'il n'y en a pas, la fenêtre dit pourquoi (fichier d'origine
 * absent, créatrice supprimée, missions toutes déjà envoyées ou terminées).
 */
function AttachVideoDialog({ row, onClose }: { row: DeletedVideo | null; onClose: () => void }) {
  const tr = useTranslations("admin.assignments.DeletedVideosPage");
  const tLabel = useLabel();
  const loc = useIntlLocale();
  const showError = useConvexError();
  const router = useRouter();
  const projectPath = useProjectPath();
  const options = useProjectQuery(api.deletedVideos.attachOptions, row ? { id: row._id } : "skip");
  const attachToMission = useProjectMutation(api.deletedVideos.attachToMission);
  const [choix, setChoix] = useState<Id<"assignments"> | null>(null);
  const [busy, setBusy] = useState(false);

  function fermer() {
    setChoix(null);
    onClose();
  }

  async function confirmer() {
    if (!row || !choix) return;
    setBusy(true);
    try {
      await attachToMission({ id: row._id, assignmentId: choix });
      toast.success(tr("rattachee"), {
        action: { label: tr("ouvrirValidation"), onClick: () => router.push(projectPath("/validation")) },
      });
      fermer();
    } catch (e) {
      toast.error(showError(e));
    } finally {
      setBusy(false);
    }
  }

  const jour = (ms: number) => new Date(ms).toLocaleDateString(loc, { weekday: "short", day: "2-digit", month: "2-digit" });

  return (
    <Dialog
      open={row !== null}
      onOpenChange={(o) => {
        if (!o && !busy) fermer();
      }}
    >
      <DialogContent className="sm:max-w-lg" data-testid="attach-dialog">
        <DialogHeader>
          <DialogTitle>{tr("rattacherTitre")}</DialogTitle>
          <DialogDescription>
            {tr("rattacherIntro", { createatrice: row?.creatorName ?? tr("createatriceInconnue") })}
          </DialogDescription>
        </DialogHeader>

        {options === undefined ? (
          <Skeleton className="h-24 w-full rounded-[16px]" />
        ) : options.blocage !== null || options.missions.length === 0 ? (
          <p
            className="rounded-[16px] bg-[var(--jv-warn-bg)] px-3.5 py-3 text-sm leading-relaxed text-[var(--jv-warn)]"
            data-testid="attach-impossible"
          >
            {options.blocage === "fichier_absent"
              ? tr("impossibleFichierAbsent")
              : options.blocage === "createatrice_absente"
                ? tr("impossibleCreatriceSupprimee")
                : tr("impossibleAucuneMission", { envoyees: options.dejaUneVideo, terminees: options.terminees })}
          </p>
        ) : (
          <fieldset className="max-h-80 space-y-2 overflow-y-auto">
            <legend className="sr-only">{tr("choisirUneMission")}</legend>
            {options.missions.map((m) => {
              const statut = tLabel((ASSIGNMENT_STATUS[m.status as AssignmentStatus] ?? ASSIGNMENT_STATUS.todo).labelKey);
              return (
                <label
                  key={m._id}
                  className={cn(
                    "flex min-h-11 cursor-pointer items-start gap-3 rounded-[16px] border p-3 text-sm transition-colors",
                    choix === m._id
                      ? "border-[var(--jv-v-tx)] bg-[var(--jv-v-bg)]"
                      : "border-[var(--jv-line)] hover:bg-[var(--jv-row-hov)]",
                  )}
                >
                  <input
                    type="radio"
                    name="mission"
                    className="mt-1 accent-[#7C5CBF]"
                    checked={choix === m._id}
                    onChange={() => setChoix(m._id)}
                  />
                  <span className="min-w-0">
                    <span className="block break-words font-medium text-[var(--jv-tx)]">
                      {m.postDate ? tr("missionDu", { jour: jour(m.postDate) }) : tr("missionSansDate")} ·{" "}
                      {m.campaignName ?? "—"}
                    </span>
                    <span className="block text-xs text-[var(--jv-tx2)]">
                      {statut} · {tr("echeance", { jour: jour(m.dueDate) })}
                    </span>
                  </span>
                </label>
              );
            })}
          </fieldset>
        )}

        <p className="text-xs text-[var(--jv-tx2)]">{tr("rattacherSuite")}</p>

        <DialogFooter>
          <Button variant="outline" onClick={fermer} disabled={busy}>
            {tr("annuler")}
          </Button>
          <Button onClick={() => void confirmer()} disabled={busy || choix === null} data-testid="attach-confirm">
            {busy && <Loader2Icon className="size-4 animate-spin" />}
            {tr("rattacherConfirmer")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
