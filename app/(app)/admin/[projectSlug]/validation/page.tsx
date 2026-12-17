"use client";

import { useIsMobile } from "@/components/layout/use-is-mobile";
import { Suspense, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  useProjectMutation,
  useProjectQueryEnVeille,
} from "@/components/project/use-project-convex";
import { useProject } from "@/components/project/ProjectProvider";
import { api } from "@/convex/_generated/api";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { submittedVideoFilename } from "@/lib/video-download";
import { useVideoDownload } from "@/components/admin/use-video-download";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import { VideoExample } from "@/components/formats/VideoExample";
import { PlatformLabel } from "@/components/PlatformLogo";
import {
  InitialAvatar,
  ReviewDelayCard,
  useFormatDuree,
} from "@/components/admin/ReviewDelayCard";
import { VideoSendFailures } from "@/components/admin/VideoSendFailures";
import { StreamPlayer } from "@/components/formats/StreamPlayer";
import {
  RetouchModeBar,
  RetouchPick,
  RetouchTiles,
  useRetouchApproveLabel,
  useRetouchLabel,
  useVideoRetouch,
} from "@/components/admin/VideoRetouch";
import { streamThumbnailUrl } from "@/lib/cloudflare-stream";
import { ListPager } from "@/components/admin/ListPager";
import { listPage } from "@/lib/list-page";
import { SimpleMarkdown } from "@/components/ui/SimpleMarkdown";
import { toast } from "sonner";
import { formatMoney } from "@/lib/format-rate";
import { formatNumber } from "@/lib/format";
import { countTomorrow, reviewSlot, type ReviewSlot } from "@/lib/review-queue";
import { formatPostWindow } from "@/convex/postWindow";
import type { FunctionReturnType } from "convex/server";
import {
  ArrowUpRightIcon,
  CalendarClockIcon,
  CalendarIcon,
  CheckIcon,
  ChevronDownIcon,
  ClockIcon,
  DownloadIcon,
  FileTextIcon,
  FilmIcon,
  InboxIcon,
  InfoIcon,
  Loader2Icon,
  TrendingUpIcon,
  TriangleAlertIcon,
  XIcon,
  type LucideIcon,
  SendIcon,
} from "lucide-react";
import { usePermissions } from "@/components/project/use-permissions";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useConvexError } from "@/lib/use-convex-error";

type VideoSubmittedRow =
  FunctionReturnType<typeof api.assignments.listVideoSubmitted>[number];
type PublishedRow =
  FunctionReturnType<typeof api.assignments.listPublished>[number];
type BonusRowData =
  FunctionReturnType<typeof api.assignments.listValidatedForBonus>[number];

/**
 * File de validation admin. La REVUE VIDÉO vient AVANT publication :
 *  1. « Vidéos à valider » : assignments en video_submitted, MP4 lisible in-app
 *     (controlsList nodownload). Valider → to_publish (notif créateur, AUCUN
 *     paiement ici). Refuser → feedback obligatoire → video_rejected.
 *  2. « Temps de réponse » : délai de revue (components/admin/ReviewDelayCard).
 *  3. « Envois ratés » : les vidéos qu'un créateur n'a pas réussi à envoyer
 *     (components/admin/VideoSendFailures).
 *  4. « Publiées récemment » : assignments passés en published (URL).
 *  5. « Bonus de vues » : assignments publiés avec snapshots → calcul du bonus.
 *
 * Refonte noir/blanc : chaque bloc est une carte de la maquette. La file est
 * UNE carte dont chaque vidéo est un sous-bloc (lecteur vertical à gauche,
 * créateur, échéances et actions à droite) — l'action principale « Valider »
 * est la pilule pleine, l'état de publication une pastille `.st`.
 *
 * PAS de file « comptes gérés » ici. Coller le lien d'un post publié à la place
 * d'une créatrice reste possible — mais depuis le PANNEAU DE L'ASSIGNATION
 * (calendrier), là où l'on voit de quelle mission il s'agit. Une seconde file
 * sur cet écran doublonnait ce geste sans rien montrer de plus.
 */

const formatDate = (ts: number, locale: string = "fr-FR") =>
  new Date(ts).toLocaleDateString(locale);

const JOUR_MS = 86_400_000;

/**
 * PASTILLE « ça sort quand » de la file de validation.
 *
 * C'est l'information qui manquait : la file affichait `dueDate`, l'échéance de
 * PRODUCTION — partagée par tout un lot d'assignation. Cinq vidéos soumises
 * ensemble portaient donc cinq fois la même date, et rien ne disait laquelle
 * devait sortir le lendemain. Le créneau se lit sur `postDate`.
 *
 * Le libellé nomme le jour (« demain ») au lieu de le dater quand il est proche :
 * c'est ce qui permet de balayer la file sans lire les chiffres.
 *
 * Couleurs de la maquette (Paiements, colonne Statut) : rouge = en retard,
 * ambre = à traiter aujourd'hui, violet = l'échéance qui approche, gris sinon.
 */
const SLOT_META: Record<ReviewSlot, { className: string; Icon: LucideIcon }> = {
  overdue: { className: "st r", Icon: TriangleAlertIcon },
  today: { className: "st w", Icon: ClockIcon },
  tomorrow: { className: "st v", Icon: ClockIcon },
  upcoming: { className: "st n", Icon: CalendarClockIcon },
  undated: { className: "st n x", Icon: CalendarClockIcon },
};

function PublicationSlotBadge({
  postDate,
  postWindow,
  now,
}: {
  postDate: number | null;
  postWindow: { startMin: number; endMin: number } | null;
  now: number;
}) {
  const tr = useTranslations("admin.validation.PublicationSlotBadge");
  const loc = useIntlLocale();
  const slot = reviewSlot(postDate, now);
  const { className, Icon } = SLOT_META[slot];
  // Libellé du slot — le texte vit dans `slot.<clé>`, la date dans la langue du lecteur.
  const label =
    slot === "overdue" || slot === "upcoming"
      ? tr(`slot.${slot}`, { date: formatDate(postDate!, loc) })
      : tr(`slot.${slot}`);
  // La plage n'est rendue que si elle existe : sans elle, la pastille reste
  // exactement ce qu'elle serait sans le champ (aucun tiret orphelin).
  const plage = formatPostWindow(postWindow ?? undefined);
  return (
    <span data-testid="publication-slot" data-slot={slot} className={className}>
      <Icon className="i" aria-hidden />
      {label}
      {plage !== null && <em>· {plage}</em>}
    </span>
  );
}

/**
 * Wrapper Suspense pour useSearchParams (Next 16 le suspend) — cf le même
 * découpage dans app/admin/[projectSlug]/inspirations/page.tsx.
 */
export default function ValidationPage() {
  return (
    <Suspense
      fallback={
        <div className="main jv-validation-page">
          <Skeleton className="h-96 w-full rounded-[28px]" />
        </div>
      }
    >
      <ValidationPageInner />
    </Suspense>
  );
}

function ValidationPageInner() {
  const tr = useTranslations("admin.validation.ValidationPageInner");
  const { project } = useProject();
  // Devise de la PAIE créatrices (dollars) — pour les montants de bonus affichés.
  const payCurrency = project.payCurrency;
  const isMobile = useIsMobile();
  const toReview = useProjectQueryEnVeille(api.assignments.listVideoSubmitted, {});
  // Ancre temporelle FIGÉE au montage : « demain » doit être le même demain pour
  // l'en-tête et pour chaque carte. Un Date.now() par appel les ferait diverger
  // à la seconde qui change de jour (même patron que le dashboard créateur).
  const [now] = useState(() => Date.now());
  // Lien profond des notifications hors-app : `?soumission=<assignmentId>` cible
  // UNE soumission (« un lien vers l'écran de validation de CETTE soumission,
  // pas vers la liste »). Sa carte est surlignée et amenée à l'écran.
  const highlightedId = useSearchParams().get("soumission");
  const published = useProjectQueryEnVeille(api.assignments.listPublished, {});
  // « Publiées récemment » PAR PAGES de 100 (même découpage que la vue Liste
  // des missions) : le 05/10/2026 la section rendait les 602 publications de
  // Snytch d'un bloc depuis juillet — 9 800 nœuds pour en lire les premières.
  // Pas de filtre ici : la page ne change que par le pager (et se rabat dans
  // les bornes si la liste raccourcit).
  const [publishedPage, setPublishedPage] = useState(0);
  const publishedView = listPage(published ?? [], publishedPage);
  const publishedTopRef = useRef<HTMLElement>(null);
  function goToPublishedPage(page: number) {
    setPublishedPage(page);
    publishedTopRef.current?.scrollIntoView({ block: "start" });
  }
  // Bonus de vues = ARGENT (bloc `payments.manage`). Sans le bloc, la query
  // lèverait et emporterait la page entière : on la skippe et on ne rend pas la
  // section. Valider une vidéo, lui, reste dans `review.manage`.
  const droits = usePermissions();
  const bonusRows = useProjectQueryEnVeille(
    api.assignments.listValidatedForBonus,
    droits.skipUnless("payments.manage", {}),
  );
  // La vidéo de la file qui attend depuis le plus longtemps — seulement parmi
  // celles dont l'entrée dans la file est connue (envoyées depuis la mesure).
  const plusLongueAttente = (toReview ?? []).reduce<{ ms: number; createatrice: string } | null>(
    (pire, a) =>
      a.inReviewSince !== null && (pire === null || now - a.inReviewSince > pire.ms)
        ? { ms: now - a.inReviewSince, createatrice: a.creatorName }
        : pire,
    null,
  );
  // Le chiffre qui décide de l'ordre de traitement : ce qui doit sortir demain
  // ne peut pas attendre la revue d'après-demain.
  const demain = toReview === undefined ? 0 : countTomorrow(toReview, now);

  return (
    <div className="main jv-validation-page">
      <AdminPageHeader
        title={tr("validation")}
        subtitle={
          <>
            {project.name}
            {" · "}
            {toReview === undefined
              ? tr("chargement")
              : tr("videoEnAttenteDeRevue", { count: toReview.length })}
            {demain > 0 && (
              <>
                {` ${tr("dont")} `}
                <strong
                  data-testid="review-tomorrow-count"
                  className="font-semibold text-[var(--jv-tx)]"
                >
                  {tr("aSortirDemain", { count: demain })}
                </strong>
              </>
            )}
          </>
        }
      />

      {/* ─── Vidéos à valider ──────────────────────────────────────────────── */}
      <section className="card">
        <div className="ch">
          <h2 className="cti">
            <InboxIcon aria-hidden />
            {tr("videosAValider")}
          </h2>
        </div>
        {toReview === undefined ? (
          <Skeleton className="h-64 w-full rounded-[20px]" />
        ) : toReview.length === 0 ? (
          <div className="jv-validation-empty">
            <span className="jv-validation-ic">
              <InboxIcon aria-hidden />
            </span>
            <p>{tr("aucuneVideoEnAttenteLes")}</p>
          </div>
        ) : (
          <div className="jv-validation-grid">
            {toReview.map((a) => (
              <VideoReviewCard
                key={a._id}
                a={a}
                now={now}
                highlighted={a._id === highlightedId}
              />
            ))}
          </div>
        )}
        {/* Le lien pointait une soumission qui n'est plus dans la file (déjà
            validée, refusée, supprimée). On le DIT : sans ça, le lien semble
            simplement ne rien faire. */}
        {highlightedId !== null &&
          toReview !== undefined &&
          !toReview.some((a) => a._id === highlightedId) && (
            <p className="jv-validation-notice">
              <InfoIcon aria-hidden />
              {tr("laSoumissionDeCeLien")}
            </p>
          )}
      </section>

      {/* ─── Temps de réponse ──────────────────────────────────────────────── */}
      <ReviewDelayCard plusLongueAttente={plusLongueAttente} />

      {/* ─── Envois ratés ──────────────────────────────────────────────────── */}
      {/* Ce que les créateurs n'ont pas réussi à envoyer, et ce qu'ils ont vu. */}
      <VideoSendFailures />

      {/* ─── Publiées récemment ────────────────────────────────────────────── */}
      {published !== undefined && published.length > 0 && (
        <section ref={publishedTopRef} className="card scroll-mt-4">
          <div className="ch">
            <h2 className="cti">
              <SendIcon aria-hidden />
              {tr("publieesRecemment")}
            </h2>
          </div>
          {isMobile ? (
            <ul className="jv-validation-mlist">
              {publishedView.items.map((p) => (
                <PublishedTableRow key={p._id} p={p} mobile />
              ))}
            </ul>
          ) : (
            <div className="tw">
              <table className="tb">
                <thead>
                  <tr>
                    <th>{tr("createur")}</th>
                    <th>{tr("type")}</th>
                    <th>{tr("publieLe")}</th>
                    <th>{tr("posts")}</th>
                  </tr>
                </thead>
                <tbody>
                  {publishedView.items.map((p) => (
                    <PublishedTableRow key={p._id} p={p} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {publishedView.pageCount > 1 && (
            <div className="jv-validation-pager">
              <ListPager view={publishedView} onPage={goToPublishedPage} />
            </div>
          )}
        </section>
      )}

      {/* ─── Bonus de vues ─────────────────────────────────────────────────── */}
      {droits.has("payments.manage") && (
        <section className="card">
          <div className="ch">
            <h2 className="cti">
              <TrendingUpIcon aria-hidden />
              {tr("bonusDeVues")}
            </h2>
          </div>
          {bonusRows === undefined ? (
            <Skeleton className="h-32 w-full rounded-[20px]" />
          ) : bonusRows.length === 0 ? (
            <p className="jv-validation-text">{tr("aucuneVideoABonusManuel")}</p>
          ) : isMobile ? (
            <ul className="jv-validation-mlist">
              {bonusRows.map((r) => (
                <BonusRow
                  key={r.assignmentId}
                  r={r}
                  currency={payCurrency}
                  mobile
                />
              ))}
            </ul>
          ) : (
            <div className="tw">
              <table className="tb">
                <thead>
                  <tr>
                    <th>{tr("createur")}</th>
                    <th>{tr("format")}</th>
                    <th>{tr("posts")}</th>
                    <th className="nu">{tr("vuesCumulees")}</th>
                    <th className="nu">{tr("bonus")}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {bonusRows.map((r) => (
                    <BonusRow
                      key={r.assignmentId}
                      r={r}
                      currency={payCurrency}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

function VideoReviewCard({
  a,
  now,
  highlighted = false,
}: {
  a: VideoSubmittedRow;
  /** Ancre temporelle du rendu, figée au montage par la page (jamais Date.now()
   *  au render : deux cartes calculeraient « demain » à deux instants). */
  now: number;
  /** Cible du lien profond `?soumission=` : surlignée et amenée à l'écran. */
  highlighted?: boolean;
}) {
  const showError = useConvexError();
  const loc = useIntlLocale();
  const tr = useTranslations("admin.validation.VideoReviewCard");
  const trt = useTranslations("admin.validation.VideoRetouch");
  const duree = useFormatDuree();
  const approve = useProjectMutation(api.assignments.reviewVideoApprove);
  const reject = useProjectMutation(api.assignments.reviewVideoReject);
  const cardRef = useRef<HTMLElement>(null);
  const [busy, setBusy] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [feedback, setFeedback] = useState("");
  // Le lecteur inline signale s'il ne sait pas afficher la vidéo (HEVC iPhone) :
  // on met alors le téléchargement en avant comme seule façon de la visionner.
  const [unreadable, setUnreadable] = useState(false);

  const downloadName = submittedVideoFilename({
    creatorName: a.creatorName,
    label: a.label,
    mimeType: a.videoMimeType,
  });

  // Script monté FIGÉ à suivre (origine script uniquement). Court → déplié
  // d'emblée pour comparer vidéo ↔ script ; long → replié, dérouler à la
  // demande pour ne pas noyer la carte.
  const scriptText = a.assembledScript ?? "";
  const hasScript = a.origin === "script" && scriptText.trim().length > 0;
  const [scriptOpen, setScriptOpen] = useState(scriptText.length <= 360);

  // Télécharge le FICHIER ORIGINAL déjà stocké (cf useVideoDownload).
  const { downloading, onDownload } = useVideoDownload(
    a.videoUrl,
    downloadName,
    tr("telechargementDirectImpossibleOuvertDans"),
  );

  // RETOUCHE (couper les blancs, accélérer ×1,25, les deux) — cf VideoRetouch.
  // Dès qu'un calcul part, la carte s'élargit pour montrer les deux versions ;
  // prêtes, la version retouchée est choisie d'office.
  const retouch = useVideoRetouch(a._id, a.retouch, now);
  // Le choix vaut pour UNE retouche : une nouvelle (autre mode) revient sur
  // la version retouchée, sinon « Originale » cochée avant resterait cochée
  // sans que l'admin l'ait choisie pour celle-ci.
  const [picked, setPicked] = useState<{ at?: number | null; v: "original" | "retouch" }>({ v: "retouch" });
  const choice = picked.at === a.retouch?.startedAt ? picked.v : "retouch";
  const setChoice = (v: "original" | "retouch") => setPicked({ at: a.retouch?.startedAt, v });
  const wide = retouch.running || retouch.ready;
  const sendsRetouch = retouch.ready && choice === "retouch";
  const retouchLabel = useRetouchLabel();
  const approveLabel = useRetouchApproveLabel();

  async function onApprove() {
    setBusy(true);
    try {
      const r = await approve({
        id: a._id,
        version: sendsRetouch ? "retouch" : "original",
      });
      toast.success(
        r.alreadyApproved
          ? tr("dejaValidee")
          : sendsRetouch
            ? trt("valideePublieraLaVersion", {
                name: a.creatorName,
                version: retouchLabel(retouch.mode).toLowerCase(),
              })
            : tr("videoValideeLeCreateurPeut"),
      );
    } catch (e) {
      toast.error(showError(e, tr("echecDeLaValidationDe")));
    } finally {
      setBusy(false);
    }
  }

  async function onReject() {
    if (feedback.trim().length === 0) {
      toast.error(tr("unMotifDeRefusEst"));
      return;
    }
    setBusy(true);
    try {
      await reject({ id: a._id, feedback });
      toast.success(tr("refuseeLeCreateurPeutRe"));
      setRejectOpen(false);
      setFeedback("");
    } catch (e) {
      toast.error(showError(e, tr("echecDuRefusDeLa")));
    } finally {
      setBusy(false);
    }
  }

  // Amène la carte ciblée par le lien profond à l'écran. Effet DOM pur (aucun
  // setState) : la file peut être longue, arriver dessus sans scroller est tout
  // l'intérêt d'un lien qui vise UNE soumission.
  useEffect(() => {
    if (!highlighted) return;
    cardRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [highlighted]);

  const lecteurStream =
    a.streamUid !== null &&
    (a.streamStatus === "ready" || a.streamStatus === "processing");
  const lecteurFichier = !lecteurStream && a.videoUrl !== null && a.videoStorageId !== null;
  const attente = a.inReviewSince === null ? null : now - a.inReviewSince;

  const player = (
        // Conteneur scopé à l'assignment (testid par id) : plusieurs cartes
        // cohabitent dans la file, les assertions e2e doivent viser LA bonne.
        <div
          data-testid={`submission-media-${a._id}`}
          className={cn("jv-validation-player", !lecteurStream && !lecteurFichier && "off")}
        >
          {lecteurStream ? (
            // Cloudflare Stream a transcodé (ou transcode) la vidéo → player
            // lisible inline, HEVC inclus, sans téléchargement. Le bouton
            // télécharger (#56) reste affiché en complément ci-dessous.
            <StreamPlayer uid={a.streamUid!} status={a.streamStatus as "ready" | "processing"} />
          ) : lecteurFichier ? (
            // Fallback : pas de Stream (env absent, copie/transcoding en erreur,
            // ou ancienne vidéo non migrée) → <video> Convex + message HEVC + DL.
            <VideoExample
              example={{
                kind: "file",
                storageId: a.videoStorageId!,
                title: "",
                mimeType: a.videoMimeType,
                url: a.videoUrl,
              }}
              onUnreadable={() => setUnreadable(true)}
            />
          ) : (
            tr("videoIndisponible")
          )}
        </div>
  );

  return (
    <article
      ref={cardRef}
      data-testid={highlighted ? "submission-highlighted" : undefined}
      className={cn("jv-validation-item", highlighted && "on", wide && "wide")}
    >
      {wide ? (
        <RetouchTiles
          id={a._id}
          state={retouch}
          choice={choice}
          onChoose={setChoice}
          original={player}
          originalDownload={
            a.videoUrl && (
              <a
                href={a.videoUrl}
                download={downloadName}
                onClick={onDownload}
                data-testid={`download-${a._id}`}
                aria-label={trt("telechargerLOriginale")}
                aria-disabled={downloading}
                className="dl"
              >
                {downloading ? (
                  <Loader2Icon className="animate-spin" aria-hidden />
                ) : (
                  <DownloadIcon aria-hidden />
                )}
              </a>
            )
          }
          poster={
            a.streamUid !== null && a.streamStatus === "ready" ? streamThumbnailUrl(a.streamUid, 1) : null
          }
          retouchFilename={submittedVideoFilename({
            creatorName: a.creatorName,
            label: `${a.label} ${retouchLabel(retouch.mode)}`,
            mimeType: "video/mp4",
          })}
        />
      ) : (
      <div className="jv-validation-side">
        {player}
        {a.videoUrl && a.videoStorageId && <RetouchPick state={retouch} id={a._id} />}
        {a.videoUrl && (
          <a
            href={a.videoUrl}
            download={downloadName}
            onClick={onDownload}
            data-testid={`download-${a._id}`}
            aria-disabled={downloading}
            className={cn("sp", unreadable && "go")}
          >
            {downloading ? (
              <Loader2Icon className="animate-spin" aria-hidden />
            ) : (
              <DownloadIcon aria-hidden />
            )}
            {tr("telechargerLaVideo")}
          </a>
        )}
      </div>
      )}

      <div className="jv-validation-body">
        <div className="jv-validation-head">
          <InitialAvatar name={a.creatorName} />
          <div className="txm">
            <span className="n">{a.creatorName}</span>
            {a.extraHook === null && <span className="s">{a.label}</span>}
          </div>
        </div>

        <div className="jv-validation-tags">
          <PublicationSlotBadge
            postDate={a.postDate}
            postWindow={a.postWindow}
            now={now}
          />
          {/* VIDÉO EN PLUS — postée à l'initiative du créateur, sans script :
              rien à comparer, on la juge sur elle-même. */}
          {a.extraHook !== null && (
            <span className="tg v" data-testid="validation-extra-badge">
              {tr("videoEnPlus")}
            </span>
          )}
          {a.origin === "script" && <span className="tg v">{tr("script")}</span>}
          {/* DÉFI — ce qu'on valide ici compte dans un classement en cours.
              Sans ce badge, la vidéo arriverait sous le nom de la campagne dont
              son script est tiré, indistinguable d'une vidéo ordinaire :
              refuser sans le savoir coûte une place à quelqu'un. */}
          {a.challengeName !== null && (
            <span className="tg a" data-testid="validation-challenge-badge">
              {tr("defi", { challengeName: a.challengeName })}
            </span>
          )}
        </div>

        <div className="jv-validation-meta">
          {/* L'échéance de PRODUCTION reste lisible, mais en second : elle est
              partagée par tout un lot et ne départage rien. */}
          <span>
            <CalendarIcon aria-hidden />
            {tr("echeance", { date: formatDate(a.dueDate, loc) })}
          </span>
          {/* Depuis quand elle attend — le temps de réponse en cours. Rien pour
              une vidéo envoyée avant la mesure (heure inconnue). Au-delà d'un
              jour, en ambre : le créateur attend. */}
          {attente !== null && (
            <span
              data-testid={`waiting-since-${a._id}`}
              className={cn(attente > JOUR_MS && "w")}
            >
              <ClockIcon aria-hidden />
              {tr("envoyeeIlYa", { duree: duree(Math.max(0, attente)) })}
            </span>
          )}
        </div>

        {wide && <RetouchModeBar id={a._id} state={retouch} />}

        {unreadable && (
          <p className="jv-validation-warn">
            <FilmIcon aria-hidden />
            {tr("laVideoNeSAffiche")}
          </p>
        )}

        {a.extraHook !== null && (
          <p className="jv-validation-text" data-testid={`extra-hook-${a._id}`}>
            {tr("pasDeScriptHook", { hook: a.extraHook })}
          </p>
        )}

        {hasScript && (
          <div className="jv-validation-script">
            <button
              type="button"
              onClick={() => setScriptOpen((o) => !o)}
              aria-expanded={scriptOpen}
              data-testid={`script-toggle-${a._id}`}
            >
              <FileTextIcon aria-hidden />
              <span className="shrink-0">{tr("scriptASuivre")}</span>
              {a.hookLibre && (
                <span className="tg v shrink-0" data-testid={`hook-libre-${a._id}`}>
                  {tr("hookLibre")}
                </span>
              )}
              {a.comboSummary && <span className="sum">· {a.comboSummary}</span>}
              <ChevronDownIcon className="chev" aria-hidden />
            </button>
            {scriptOpen && (
              <div data-testid={`script-content-${a._id}`}>
                {/* HOOK LIBRE — l'accroche du texte figé n'est qu'un exemple :
                    la vidéo dit la même idée avec d'autres mots, et c'est conforme. */}
                {a.hookLibre && <p className="libre">{tr("hookLibreAValider")}</p>}
                <SimpleMarkdown content={scriptText} />
              </div>
            )}
          </div>
        )}

        <div className="jv-validation-act">
          <button
            type="button"
            className="wp pp"
            onClick={onApprove}
            // Pendant le calcul, on ne sait pas encore quelle version partira.
            disabled={busy || retouch.running}
            data-testid={`approve-${a._id}`}
          >
            {busy ? (
              <Loader2Icon className="i s animate-spin" aria-hidden />
            ) : (
              <CheckIcon className="i s" aria-hidden />
            )}
            {!retouch.ready
              ? tr("validerLaVideo")
              : choice === "retouch"
                ? approveLabel(retouch.mode)
                : trt("validerLOriginale")}
          </button>
          <button
            type="button"
            className="ol"
            onClick={() => setRejectOpen(true)}
            disabled={busy}
          >
            <XIcon aria-hidden />
            {tr("refuser")}
          </button>
        </div>
      </div>

      <Dialog open={rejectOpen} onOpenChange={setRejectOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{tr("refuser2", { creatorName: a.creatorName })}</DialogTitle>
            <DialogDescription>
              {tr("leMotifEstVisiblePar")}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="reject-feedback">{tr("motifDuRefus")}</Label>
            <Textarea
              id="reject-feedback"
              value={feedback}
              onChange={(e) => setFeedback(e.target.value)}
              placeholder={tr("exHookHorsBriefCadrage")}
              rows={4}
            />
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setRejectOpen(false)}
              disabled={busy}
            >
              {tr("annuler")}
            </Button>
            <Button variant="destructive" onClick={onReject} disabled={busy}>
              {busy && <Loader2Icon className="mr-2 size-4 animate-spin" />}
              {tr("refuser")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </article>
  );
}

/**
 * Une publication récente. `mobile` : la même information en rangée de liste
 * (`<li>`), sous 768 px — quatre colonnes n'y tiennent pas.
 */
function PublishedTableRow({ p, mobile = false }: { p: PublishedRow; mobile?: boolean }) {
  const loc = useIntlLocale();
  const date = p.publishedAt ? formatDate(p.publishedAt, loc) : "—";
  const liens =
    p.targets.length === 0 ? (
      <span className="m3">—</span>
    ) : (
      <div className="jv-validation-posts">
        {p.targets.map((t) =>
          t.publishedUrl ? (
            <a
              key={t.platform}
              href={t.publishedUrl}
              target="_blank"
              rel="noreferrer"
            >
              <PlatformLabel plateforme={t.platform} size={13} />
              {t.accountHandle ? <em>{t.accountHandle}</em> : null}
              <ArrowUpRightIcon aria-hidden />
            </a>
          ) : (
            <span key={t.platform} className="off">
              <PlatformLabel plateforme={t.platform} size={13} /> —
            </span>
          ),
        )}
      </div>
    );
  if (mobile) {
    return (
      <li>
        <div className="l1">
          <span className="who">
            <InitialAvatar name={p.creatorName} />
            <span>{p.creatorName}</span>
          </span>
          <span className="dat">{date}</span>
        </div>
        <p className="jv-validation-small">{p.label}</p>
        {liens}
      </li>
    );
  }
  return (
    <tr>
      <th>
        <span className="who">
          <InitialAvatar name={p.creatorName} />
          {p.creatorName}
        </span>
      </th>
      <td className="m2">{p.label}</td>
      <td className="m2">{date}</td>
      <td>{liens}</td>
    </tr>
  );
}

function BonusRow({
  r,
  currency,
  mobile = false,
}: {
  r: BonusRowData;
  /** Rendu en rangée de liste (`<li>`) sous 768 px, au lieu d'une ligne de tableau. */
  mobile?: boolean;
  /** Devise de la PAIE créatrices (dollars), threadée depuis ValidationPage. */
  currency?: string | null;
}) {
  const showError = useConvexError();
  const loc = useIntlLocale();
  const tr = useTranslations("admin.validation.BonusRow");
  const compute = useProjectMutation(api.assignments.computeViewBonus);
  const [open, setOpen] = useState(false);
  const [views, setViews] = useState("");
  const [busy, setBusy] = useState(false);

  function openDialog() {
    setViews(String(r.latestViews ?? 0));
    setOpen(true);
  }

  async function onCompute() {
    const v = Number(views);
    if (!Number.isFinite(v) || v < 0) {
      toast.error(tr("nombreDeVuesInvalide"));
      return;
    }
    setBusy(true);
    try {
      const res = await compute({ id: r.assignmentId, views: v });
      toast.success(tr("bonusCredite", { amount: formatMoney(res.bonus, currency, loc) }));
      setOpen(false);
    } catch (e) {
      toast.error(showError(e, tr("echecDuCalculDuBonus")));
    } finally {
      setBusy(false);
    }
  }

  const bouton = (
    <button
      type="button"
      className="sp"
      onClick={openDialog}
      disabled={!r.hasSnapshot}
      title={
        r.hasSnapshot
          ? undefined
          : tr("aucunSnapshotDeVuesPour")
      }
    >
      <TrendingUpIcon aria-hidden />
      {r.existingBonus !== null ? tr("recalculer") : tr("calculerLeBonus")}
    </button>
  );
  const dialogue = (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{tr("bonusDeVues", { creatorName: r.creatorName })}</DialogTitle>
          <DialogDescription>
            {tr("prerempliAvecLesVuesDu")}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="bonus-views">{tr("vues")}</Label>
          <Input
            id="bonus-views"
            type="number"
            min={0}
            value={views}
            onChange={(e) => setViews(e.target.value)}
          />
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => setOpen(false)}
            disabled={busy}
          >
            {tr("annuler")}
          </Button>
          <Button onClick={onCompute} disabled={busy}>
            {busy && <Loader2Icon className="mr-2 size-4 animate-spin" />}
            {r.existingBonus !== null ? tr("recalculer") : tr("calculer")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
  const vues =
    r.latestViews !== null ? (
      formatNumber(r.latestViews, loc)
    ) : (
      <span className="text-[13px] text-[var(--jv-tx3)]">{tr("aucunSnapshot")}</span>
    );
  const bonus = r.existingBonus !== null ? formatMoney(r.existingBonus, currency, loc) : "—";

  if (mobile) {
    return (
      <li>
        <div className="l1">
          <span className="who">
            <InitialAvatar name={r.creatorName} />
            <span>{r.creatorName}</span>
          </span>
          <span className="dat">{tr("post", { postCount: r.postCount })}</span>
        </div>
        <p className="jv-validation-small">{r.formatName}</p>
        <div className="l1">
          <span className="jv-validation-small">
            {vues} · <b className="font-semibold text-[var(--jv-tx)]">{bonus}</b>
          </span>
          {bouton}
        </div>
        {dialogue}
      </li>
    );
  }

  return (
    <tr>
      <th>
        <span className="who">
          <InitialAvatar name={r.creatorName} />
          {r.creatorName}
        </span>
      </th>
      <td className="m2">{r.formatName}</td>
      <td className="m2">{tr("post", { postCount: r.postCount })}</td>
      <td className="nu">{vues}</td>
      <td className="nu b">{bonus}</td>
      <td className="nu">
        {bouton}
        {dialogue}
      </td>
    </tr>
  );
}
