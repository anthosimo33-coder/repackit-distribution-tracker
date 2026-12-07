"use client";

import { useIsMobile } from "@/components/layout/use-is-mobile";
import { Suspense, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  useProjectQuery,
  useProjectMutation,
} from "@/components/project/use-project-convex";
import { useProject } from "@/components/project/ProjectProvider";
import { api } from "@/convex/_generated/api";
import { Card, CardContent } from "@/components/ui/card";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { submittedVideoFilename } from "@/lib/video-download";
import { useVideoDownload } from "@/components/admin/use-video-download";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { VideoExample } from "@/components/formats/VideoExample";
import { ReviewDelayCard, useFormatDuree } from "@/components/admin/ReviewDelayCard";
import { VideoSendFailures } from "@/components/admin/VideoSendFailures";
import { StreamPlayer } from "@/components/formats/StreamPlayer";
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
  CheckIcon,
  XIcon,
  Loader2Icon,
  ExternalLinkIcon,
  TrendingUpIcon,
  InboxIcon,
  DownloadIcon,
  FilmIcon,
  FileTextIcon,
  ChevronDownIcon,
  CalendarClockIcon,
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
 *  2. « Envois ratés » : les vidéos qu'un créateur n'a pas réussi à envoyer
 *     (components/admin/VideoSendFailures).
 *  3. « Publiées récemment » : assignments passés en published (URL).
 *  4. « Bonus de vues » : assignments publiés avec snapshots → calcul du bonus.
 *
 * PAS de file « comptes gérés » ici. Coller le lien d'un post publié à la place
 * d'une créatrice reste possible — mais depuis le PANNEAU DE L'ASSIGNATION
 * (calendrier), là où l'on voit de quelle mission il s'agit. Une seconde file
 * sur cet écran doublonnait ce geste sans rien montrer de plus.
 */

const formatDate = (ts: number, locale: string = "fr-FR") =>
  new Date(ts).toLocaleDateString(locale);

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
 */
const SLOT_META: Record<
  ReviewSlot,
  { className: string }
> = {
  overdue: { className: "border-rose-300 bg-rose-50 text-rose-700" },
  today: { className: "border-orange-300 bg-orange-50 text-orange-700" },
  tomorrow: { className: "border-amber-300 bg-amber-50 text-amber-800" },
  upcoming: { className: "border-slate-200 bg-slate-50 text-slate-600" },
  undated: { className: "border-slate-200 bg-white text-slate-400" },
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
  const meta = SLOT_META[slot];
  // Libellé du slot — le texte vit dans `slot.<clé>`, la date dans la langue du lecteur.
  const label =
    slot === "overdue" || slot === "upcoming"
      ? tr(`slot.${slot}`, { date: formatDate(postDate!, loc) })
      : tr(`slot.${slot}`);
  // La plage n'est rendue que si elle existe : sans elle, la pastille reste
  // exactement ce qu'elle serait sans le champ (aucun tiret orphelin).
  const plage = formatPostWindow(postWindow ?? undefined);
  return (
    <span
      data-testid="publication-slot"
      data-slot={slot}
      className={cn(
        "inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-semibold",
        meta.className,
      )}
    >
      <CalendarClockIcon className="size-3" />
      {label}
      {plage !== null && <span className="font-normal">· {plage}</span>}
    </span>
  );
}

/**
 * Wrapper Suspense pour useSearchParams (Next 16 le suspend) — cf le même
 * découpage dans app/admin/[projectSlug]/inspirations/page.tsx.
 */
export default function ValidationPage() {
  return (
    <Suspense fallback={<Skeleton className="h-96 w-full" />}>
      <ValidationPageInner />
    </Suspense>
  );
}

function ValidationPageInner() {
  const tr = useTranslations("admin.validation.ValidationPageInner");
  // Devise de la PAIE créatrices (dollars) — pour les montants de bonus affichés.
  const payCurrency = useProject().project.payCurrency;
  const isMobile = useIsMobile();
  const toReview = useProjectQuery(api.assignments.listVideoSubmitted, {});
  // Ancre temporelle FIGÉE au montage : « demain » doit être le même demain pour
  // l'en-tête et pour chaque carte. Un Date.now() par appel les ferait diverger
  // à la seconde qui change de jour (même patron que le dashboard créateur).
  const [now] = useState(() => Date.now());
  // Lien profond des notifications hors-app : `?soumission=<assignmentId>` cible
  // UNE soumission (« un lien vers l'écran de validation de CETTE soumission,
  // pas vers la liste »). Sa carte est surlignée et amenée à l'écran.
  const highlightedId = useSearchParams().get("soumission");
  const published = useProjectQuery(api.assignments.listPublished, {});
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
  const bonusRows = useProjectQuery(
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

  return (
    <div className="space-y-8">
      <header className="space-y-1">
        <h1 className="text-3xl font-semibold tracking-tight text-slate-900">
          {tr("validation")}
        </h1>
        <p className="text-sm text-slate-500">
          {toReview === undefined
            ? tr("chargement")
            : tr("videoEnAttenteDeRevue", { count: toReview.length })}
          {/* Le chiffre qui décide de l'ordre de traitement : ce qui doit sortir
              demain ne peut pas attendre la revue d'après-demain. */}
          {toReview !== undefined && countTomorrow(toReview, now) > 0 && (
            <>
              {` ${tr("dont")} `}
              <strong
                data-testid="review-tomorrow-count"
                className="font-semibold text-amber-700"
              >
                {tr("aSortirDemain", { count: countTomorrow(toReview, now) })}
              </strong>
            </>
          )}
        </p>
      </header>

      {/* ─── Temps de réponse ──────────────────────────────────────────────── */}
      <ReviewDelayCard plusLongueAttente={plusLongueAttente} />

      {/* ─── Vidéos à valider ──────────────────────────────────────────────── */}
      <section className="space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-500">
          {tr("videosAValider")}
        </h2>
        {toReview === undefined ? (
          <Skeleton className="h-48 w-full" />
        ) : toReview.length === 0 ? (
          <Card>
            <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
              <InboxIcon className="size-10 text-slate-300" strokeWidth={1.5} />
              <p className="text-sm text-slate-500">
                {tr("aucuneVideoEnAttenteLes")}
              </p>
            </CardContent>
          </Card>
        ) : (
          <div className="grid gap-4 lg:grid-cols-2">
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
            <p className="rounded-md bg-slate-50 p-3 text-sm text-slate-500">
              {tr("laSoumissionDeCeLien")}
            </p>
          )}
      </section>

      {/* ─── Envois ratés ──────────────────────────────────────────────────── */}
      {/* Ce que les créateurs n'ont pas réussi à envoyer, et ce qu'ils ont vu. */}
      <VideoSendFailures />

      {/* ─── Publiées récemment ────────────────────────────────────────────── */}
      {published !== undefined && published.length > 0 && (
        <section ref={publishedTopRef} className="scroll-mt-4 space-y-3">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-500">
            {tr("publieesRecemment")}
          </h2>
          {isMobile ? (
            <Card className="py-0">
              <ul className="divide-y divide-slate-100">
                {publishedView.items.map((p) => (
                  <PublishedTableRow key={p._id} p={p} mobile />
                ))}
              </ul>
              <ListPager view={publishedView} onPage={goToPublishedPage} />
            </Card>
          ) : (
          <Card>
            <CardContent className="overflow-x-auto p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{tr("createur")}</TableHead>
                    <TableHead>{tr("type")}</TableHead>
                    <TableHead>{tr("publieLe")}</TableHead>
                    <TableHead>{tr("posts")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {publishedView.items.map((p) => (
                    <PublishedTableRow key={p._id} p={p} />
                  ))}
                </TableBody>
              </Table>
            </CardContent>
            <ListPager view={publishedView} onPage={goToPublishedPage} />
          </Card>
          )}
        </section>
      )}

      {/* ─── Bonus de vues ─────────────────────────────────────────────────── */}
      {droits.has("payments.manage") && (
      <section className="space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-500">
          {tr("bonusDeVues")}
        </h2>
        {bonusRows === undefined ? (
          <Skeleton className="h-32 w-full" />
        ) : bonusRows.length === 0 ? (
          <Card>
            <CardContent className="py-10 text-center text-sm text-slate-500">
              {tr("aucuneVideoABonusManuel")}
            </CardContent>
          </Card>
        ) : isMobile ? (
          <Card className="py-0">
            <ul className="divide-y divide-slate-100">
              {bonusRows.map((r) => (
                <BonusRow
                  key={r.assignmentId}
                  r={r}
                  currency={payCurrency}
                  mobile
                />
              ))}
            </ul>
          </Card>
        ) : (
          <Card>
            <CardContent className="overflow-x-auto p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{tr("createur")}</TableHead>
                    <TableHead>{tr("format")}</TableHead>
                    <TableHead>{tr("posts")}</TableHead>
                    <TableHead className="text-right">{tr("vuesCumulees")}</TableHead>
                    <TableHead className="text-right">{tr("bonus")}</TableHead>
                    <TableHead className="w-40" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {bonusRows.map((r) => (
                    <BonusRow
                      key={r.assignmentId}
                      r={r}
                      currency={payCurrency}
                    />
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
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
  const duree = useFormatDuree();
  const approve = useProjectMutation(api.assignments.reviewVideoApprove);
  const reject = useProjectMutation(api.assignments.reviewVideoReject);
  const cardRef = useRef<HTMLDivElement>(null);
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

  async function onApprove() {
    setBusy(true);
    try {
      const r = await approve({ id: a._id });
      toast.success(
        r.alreadyApproved
          ? tr("dejaValidee")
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

  return (
    <Card
      ref={cardRef}
      data-testid={highlighted ? "submission-highlighted" : undefined}
      className={cn(highlighted && "ring-2 ring-primary ring-offset-2")}
    >
      <CardContent className="space-y-3 p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-0.5">
            <div className="font-medium text-slate-900">{a.creatorName}</div>
            <div className="flex flex-wrap items-center gap-2 text-sm text-slate-500">
              {a.extraHook === null && a.label}
              {/* VIDÉO EN PLUS — postée à l'initiative du créateur, sans
                  script : rien à comparer, on la juge sur elle-même. */}
              {a.extraHook !== null && (
                <Badge
                  variant="outline"
                  className="text-[10px] font-semibold"
                  data-testid="validation-extra-badge"
                >
                  {tr("videoEnPlus")}
                </Badge>
              )}
              {a.origin === "script" && (
                <Badge variant="secondary" className="text-[10px]">
                  {tr("script")}
                </Badge>
              )}
              {/* DÉFI — ce qu'on valide ici compte dans un classement en cours.
                  Sans ce badge, la vidéo arriverait sous le nom de la campagne
                  dont son script est tiré, indistinguable d'une vidéo
                  ordinaire : refuser sans le savoir coûte une place à
                  quelqu'un. */}
              {a.challengeName !== null && (
                <Badge
                  className="bg-amber-100 text-[10px] text-amber-800 hover:bg-amber-100"
                  data-testid="validation-challenge-badge"
                >
                  {tr("defi", { challengeName: a.challengeName })}
                </Badge>
              )}
            </div>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            <PublicationSlotBadge
              postDate={a.postDate}
              postWindow={a.postWindow}
              now={now}
            />
            {/* L'échéance de PRODUCTION reste lisible, mais en second : elle est
                partagée par tout un lot et ne départage rien. */}
            <span className="text-xs text-slate-400">
              {tr("echeance", { date: formatDate(a.dueDate, loc) })}
            </span>
            {/* Depuis quand elle attend — le temps de réponse en cours. Rien
                pour une vidéo envoyée avant la mesure (heure inconnue). Au-delà
                d'un jour, en ambre : la créatrice attend. */}
            {a.inReviewSince !== null && (
              <span
                data-testid={`waiting-since-${a._id}`}
                className={cn(
                  "text-xs",
                  now - a.inReviewSince > 86_400_000 ? "font-medium text-amber-700" : "text-slate-500",
                )}
              >
                {tr("envoyeeIlYa", { duree: duree(Math.max(0, now - a.inReviewSince)) })}
              </span>
            )}
          </div>
        </div>

        {/* Conteneur scopé à l'assignment (testid par id) : plusieurs cartes
            cohabitent dans la file, les assertions e2e doivent viser LA bonne. */}
        <div data-testid={`submission-media-${a._id}`}>
          {a.streamUid &&
          (a.streamStatus === "ready" || a.streamStatus === "processing") ? (
            // Cloudflare Stream a transcodé (ou transcode) la vidéo → player
            // lisible inline, HEVC inclus, sans téléchargement. Le bouton
            // télécharger (#56) reste affiché en complément ci-dessous.
            <StreamPlayer uid={a.streamUid} status={a.streamStatus} />
          ) : a.videoUrl && a.videoStorageId ? (
            // Fallback : pas de Stream (env absent, copie/transcoding en erreur,
            // ou ancienne vidéo non migrée) → <video> Convex + message HEVC + DL.
            <VideoExample
              example={{
                kind: "file",
                storageId: a.videoStorageId,
                title: "",
                mimeType: a.videoMimeType,
                url: a.videoUrl,
              }}
              onUnreadable={() => setUnreadable(true)}
            />
          ) : (
            <div className="rounded-md border border-slate-200 bg-slate-50 p-4 text-center text-sm text-slate-400">
              {tr("videoIndisponible")}
            </div>
          )}
        </div>

        {a.videoUrl && (
          <div className="space-y-2">
            {unreadable && (
              <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-800">
                <FilmIcon className="mt-0.5 size-4 shrink-0 text-amber-500" />
                <span>
                  {tr("laVideoNeSAffiche")}
                </span>
              </div>
            )}
            <a
              href={a.videoUrl}
              download={downloadName}
              onClick={onDownload}
              data-testid={`download-${a._id}`}
              aria-disabled={downloading}
              className={cn(
                buttonVariants({
                  variant: unreadable ? "default" : "outline",
                }),
                "w-full",
              )}
            >
              {downloading ? (
                <Loader2Icon className="mr-2 size-4 animate-spin" />
              ) : (
                <DownloadIcon className="mr-2 size-4" />
              )}
              {tr("telechargerLaVideo")}
            </a>
          </div>
        )}

        {a.extraHook !== null && (
          <p
            className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700"
            data-testid={`extra-hook-${a._id}`}
          >
            {tr("pasDeScriptHook", { hook: a.extraHook })}
          </p>
        )}
        {hasScript && (
          <div className="overflow-hidden rounded-md border border-slate-200 bg-slate-50">
            <button
              type="button"
              onClick={() => setScriptOpen((o) => !o)}
              aria-expanded={scriptOpen}
              data-testid={`script-toggle-${a._id}`}
              className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left"
            >
              <span className="flex min-w-0 items-center gap-2 text-sm font-medium text-slate-700">
                <FileTextIcon className="size-4 shrink-0 text-slate-400" />
                <span className="shrink-0">{tr("scriptASuivre")}</span>
                {a.hookLibre && (
                  <Badge
                    variant="outline"
                    className="shrink-0 border-sky-200 bg-sky-50 text-[10px] font-normal text-sky-700"
                    data-testid={`hook-libre-${a._id}`}
                  >
                    {tr("hookLibre")}
                  </Badge>
                )}
                {a.comboSummary && (
                  <span className="truncate text-xs font-normal text-slate-400">
                    · {a.comboSummary}
                  </span>
                )}
              </span>
              <ChevronDownIcon
                className={cn(
                  "size-4 shrink-0 text-slate-400 transition-transform",
                  scriptOpen && "rotate-180",
                )}
              />
            </button>
            {scriptOpen && (
              <div
                className="border-t border-slate-200 px-3 py-2.5"
                data-testid={`script-content-${a._id}`}
              >
                {/* HOOK LIBRE — l'accroche du texte figé n'est qu'un exemple :
                    la vidéo dit la même idée avec d'autres mots, et c'est conforme. */}
                {a.hookLibre && (
                  <p className="mb-2 text-xs text-sky-800">{tr("hookLibreAValider")}</p>
                )}
                <SimpleMarkdown content={scriptText} />
              </div>
            )}
          </div>
        )}

        <div className="flex gap-2 pt-1">
          <Button
            onClick={onApprove}
            disabled={busy}
            className="flex-1"
            data-testid={`approve-${a._id}`}
          >
            {busy ? (
              <Loader2Icon className="mr-2 size-4 animate-spin" />
            ) : (
              <CheckIcon className="mr-2 size-4" />
            )}
            {tr("validerLaVideo")}
          </Button>
          <Button
            variant="outline"
            onClick={() => setRejectOpen(true)}
            disabled={busy}
            className="flex-1"
          >
            <XIcon className="mr-2 size-4" />
            {tr("refuser")}
          </Button>
        </div>
      </CardContent>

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
    </Card>
  );
}

/**
 * Une publication récente. `mobile` : la même information en CARTE (liste
 * `<ul>`), sous 768 px — quatre colonnes n'y tiennent pas.
 */
function PublishedTableRow({ p, mobile = false }: { p: PublishedRow; mobile?: boolean }) {
  const loc = useIntlLocale();
  const date = p.publishedAt ? formatDate(p.publishedAt, loc) : "—";
  const liens =
    p.targets.length === 0 ? (
      "—"
    ) : (
      <div className="flex flex-col gap-1">
        {p.targets.map((t) =>
          t.publishedUrl ? (
            <a
              key={t.platform}
              href={t.publishedUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex max-w-full flex-wrap items-center gap-x-1.5 text-sm text-primary hover:underline"
            >
              {t.platform}
              {t.accountHandle ? (
                <span className="min-w-0 font-mono text-xs break-all text-slate-400">
                  {t.accountHandle}
                </span>
              ) : null}
              <ExternalLinkIcon className="size-3.5" />
            </a>
          ) : (
            <span key={t.platform} className="text-xs text-slate-400">
              {t.platform} —
            </span>
          ),
        )}
      </div>
    );
  if (mobile) {
    return (
      <li className="space-y-1.5 px-4 py-3">
        <div className="flex items-baseline justify-between gap-3">
          <span className="min-w-0 font-medium text-slate-900">{p.creatorName}</span>
          <span className="shrink-0 text-xs text-slate-500">{date}</span>
        </div>
        <p className="text-sm text-slate-700">{p.label}</p>
        {liens}
      </li>
    );
  }
  return (
    <TableRow>
      <TableCell className="font-medium text-slate-900">
        {p.creatorName}
      </TableCell>
      <TableCell className="text-slate-700">{p.label}</TableCell>
      <TableCell className="text-slate-500">{date}</TableCell>
      <TableCell>{liens}</TableCell>
    </TableRow>
  );
}

function BonusRow({
  r,
  currency,
  mobile = false,
}: {
  r: BonusRowData;
  /** Rendu en CARTE (`<li>`) sous 768 px, au lieu d'une ligne de tableau. */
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
    <Button
      size="sm"
      variant="outline"
      onClick={openDialog}
      disabled={!r.hasSnapshot}
      title={
        r.hasSnapshot
          ? undefined
          : tr("aucunSnapshotDeVuesPour")
      }
    >
      <TrendingUpIcon className="mr-2 size-4" />
      {r.existingBonus !== null ? tr("recalculer") : tr("calculerLeBonus")}
    </Button>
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
  const vues = (
    <>
      {r.latestViews !== null ? (
        formatNumber(r.latestViews, loc)
      ) : (
        <span className="text-xs text-slate-400">{tr("aucunSnapshot")}</span>
      )}
    </>
  );
  const bonus = r.existingBonus !== null ? formatMoney(r.existingBonus, currency, loc) : "—";

  if (mobile) {
    return (
      <li className="space-y-2 px-4 py-3">
        <div className="flex items-baseline justify-between gap-3">
          <span className="min-w-0 font-medium text-slate-900">{r.creatorName}</span>
          <span className="shrink-0 text-xs text-slate-500">
            {tr("post", { postCount: r.postCount })}
          </span>
        </div>
        <p className="text-sm text-slate-700">{r.formatName}</p>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm tabular-nums text-slate-700">
            {vues} · <span className="font-medium">{bonus}</span>
          </span>
          {bouton}
        </div>
        {dialogue}
      </li>
    );
  }

  return (
    <TableRow>
      <TableCell className="font-medium text-slate-900">
        {r.creatorName}
      </TableCell>
      <TableCell className="text-slate-700">{r.formatName}</TableCell>
      <TableCell className="text-sm text-slate-500">
        {tr("post", { postCount: r.postCount })}
      </TableCell>
      <TableCell className="text-right tabular-nums">{vues}</TableCell>
      <TableCell className="text-right tabular-nums text-slate-700">{bonus}</TableCell>
      <TableCell className="text-right">
        {bouton}
        {dialogue}
      </TableCell>
    </TableRow>
  );
}
