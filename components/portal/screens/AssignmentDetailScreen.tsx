"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import type { Id } from "@/convex/_generated/dataModel";
import { useCreatorProjectId } from "@/components/portal/use-creator-project";
import { useCreatorProject } from "@/components/portal/CreatorProjectProvider";
import {
  useArgentObservable,
  useMyAssignment,
  useMyMissionResult,
  useMyMissionThread,
} from "@/components/portal/creator-data";
import { useReadOnly, usePortalBase } from "@/components/portal/ViewAsContext";
import { MissionDetailSkeleton } from "@/components/portal/skeletons";
import type { OpenPlatform } from "@/components/portal/CopyAndOpenButton";
import { Card, CardContent } from "@/components/ui/card";
import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, ClipboardListIcon } from "lucide-react";
import { AssetDownloadButton } from "@/components/portal/AssetDownloadButton";
import { ModelVideoEmbed } from "@/components/portal/ModelVideoEmbed";
import { FormatBriefPreview } from "@/components/formats/FormatBriefPreview";
import { EarningsCalculator } from "@/components/portal/EarningsCalculator";
import { PricingEstimator } from "@/components/portal/PricingEstimator";
import { AssignmentActions, MyVideoPreview } from "@/components/portal/AssignmentActions";
import { MissionThreadBlock } from "@/components/portal/MissionThread";
import { MissionResult } from "@/components/portal/MissionResult";
import { useMissionTitle } from "@/components/portal/MissionTitle";
import { HookLibreBlock, ScriptText } from "@/components/scripts/HookLibreBlock";
import { ScriptNotifCard } from "@/components/scripts/ScriptNotifCard";
import { MissionScenarioCard } from "@/components/portal/MissionScenarioCard";
import {
  BlockInstruction,
  ScriptDestinationZones,
  ScriptInstructionList,
} from "@/components/scripts/ScriptDestinationZones";
import { ScriptSection, ScriptSheet } from "@/components/scripts/ScriptSheet";
import { formatPlannedDay } from "@/lib/calendar-status";
import { formatMissionDate } from "@/components/portal/MissionListItem";
import { MissionPayFold, MissionPayPill } from "@/components/portal/MissionPay";
import { CREATOR_STEP_PILL, creatorStep } from "@/lib/creator-mission-step";
import type { AssignmentStatus } from "@/lib/assignment-status";
import { portalHref } from "@/lib/view-as";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { cn } from "@/lib/utils";
import { useTranslations } from "next-intl";

/**
 * Fiche détail d'une mission — écran RÉUTILISÉ par le portail créateur normal ET
 * le mode admin « voir l'espace d'un créateur » (lecture seule).
 *
 * ── LA MISE EN PAGE (axe 4, maquettes A1 et A3) ─────────────────────────────
 * Dans l'ordre de l'étape : l'étape, le jour et le hook en titre ; puis, À
 * TOURNER, le script (« Ton script » : hook, corps, fin), le texte
 * à l'écran, la consigne et la vidéo modèle, avec UN bouton fixé en bas,
 * « J'ai tourné — envoyer ma vidéo » (SendVideo). Une fois PUBLIÉE, la fiche
 * s'ouvre sur les vues et les gains de la vidéo (MissionResult) et le script se
 * replie sous « Revoir le script ».
 *
 * À REFAIRE (axe 6, maquette A1), la fiche s'ouvre sur le fil avec l'équipe —
 * le motif du refus en premier message, les réponses rapides, le champ — puis
 * deux lignes, « Ton script » et « Ta vidéo refusée », qui se déplient. Aux
 * autres étapes, le fil (ou le seul champ « Écrire à l'équipe ») ferme la fiche.
 *
 * Sur ordinateur, les actions, la vidéo modèle et la paie restent dans une
 * colonne de droite (la vraie mise en page ordinateur est l'axe 7).
 *
 * ⚠️ Deux colonnes, UNE seule instance de chaque bloc : les colonnes sont en
 * `display: contents` sur téléphone, et l'ordre y est posé par `order-*`. Rendre
 * `AssignmentActions` deux fois (une par breakpoint) doublerait son état et ses
 * envois.
 *
 * Données via useMyAssignment (getMyAssignment en normal, getAssignmentDetailAsAdmin
 * scopé serveur en view-as). En lecture seule, AssignmentActions ne montre que
 * l'ÉTAT du workflow.
 */
export default function AssignmentDetailScreen({
  assignmentId,
}: {
  assignmentId: Id<"assignments">;
}) {
  const ta = useTranslations("portal.assignmentDetail");
  const tm = useTranslations("portal.mission");
  const tStep = useTranslations("portal.missions.step");
  const tsc = useTranslations("portal.script");
  const missionTitle = useMissionTitle();
  const loc = useIntlLocale();
  const projectId = useCreatorProjectId();
  const payCurrency = useCreatorProject().current.payCurrency;
  const argent = useArgentObservable();
  const readOnly = useReadOnly();
  const base = usePortalBase();
  const data = useMyAssignment(projectId, assignmentId);
  const status = data?.assignment.status;
  const online = status === "published" || status === "paid";
  const result = useMyMissionResult(projectId, assignmentId, online);
  const thread = useMyMissionThread(projectId, assignmentId);
  const tt = useTranslations("portal.thread");

  return (
    <div className="mx-auto max-w-5xl">
      <Link
        href={portalHref(base, "/missions")}
        className="inline-flex items-center gap-0.5 text-[15px] font-semibold text-slate-700 hover:text-slate-900"
      >
        <ChevronLeftIcon className="size-5" />
        {ta("back")}
      </Link>

      {data === undefined ? (
        <div className="mt-4">
          <MissionDetailSkeleton />
        </div>
      ) : data === null ? (
        <Card className="mt-4">
          <CardContent className="py-12 text-center text-sm text-slate-500">{ta("notFound")}</CardContent>
        </Card>
      ) : (
        (() => {
          const a = data.assignment;
          // Une vidéo publiée montre ce qu'elle a VRAIMENT rapporté
          // (MissionResult) : plus d'estimation à côté.
          const earned = online && result != null;
          // Ce que paie la mission : pastille en tête + pli détaillé en bas.
          // Masqué à l'observateur sans le droit « Paiements ».
          const pay = argent && a.pricingSnapshot && !earned ? a.pricingSnapshot : null;
          const step = creatorStep(a.status as AssignmentStatus);
          const linked = data.targets.filter((x) => x.publishedUrl).length;
          const stepLabel =
            step === "publish" && linked > 0 && data.targets.length > 1
              ? `${linked}/${data.targets.length} ${tStep("published")}`
              : step
                ? tStep(step)
                : null;
          const plannedDay =
            a.postDate != null
              ? formatPlannedDay(a.postDate, loc, {
                  weekday: "short",
                  day: "numeric",
                  month: "short",
                })
              : null;
          const day = plannedDay
            ? plannedDay.charAt(0).toLocaleUpperCase(loc) + plannedDay.slice(1)
            : online
              ? null
              : tm("dueBefore", { date: formatMissionDate(a.dueDate, loc) });
          const meta = day ?? "";
          // Le bouton d'envoi est fixé au-dessus des onglets sur téléphone : la
          // fiche lui réserve la place en bas pour que rien ne passe dessous.
          const sending =
            !readOnly &&
            a.managedByAdmin !== true &&
            (a.status === "todo" || a.status === "in_progress" || a.status === "video_rejected");
          // VIDÉO EN PLUS : ni script ni format, son hook est le titre. Rien à
          // montrer ici — surtout pas « le brief n'existe plus ».
          const isExtra = a.initiative === "creator";
          const script = isExtra ? null : data.assembledScript ? (
            data.scriptZones ? (
              <ScriptDestinationZones
                variant="sheet"
                videoBlocks={data.scriptZones.videoBlocks}
                descriptionScript={data.scriptZones.descriptionScript}
                instructions={data.scriptInstructions}
                hookLibre={data.scriptHookLibre}
                openOn={
                  a.status === "to_publish" && !readOnly && !a.managedByAdmin
                    ? (data.targets.map((t) => t.platform) as OpenPlatform[])
                    : []
                }
              />
            ) : data.scriptSections ? (
              <ScriptSheet copyText={data.assembledScript}>
                {(
                  [
                    ["hook", data.scriptSections.hook.text, tsc("hookLabel")],
                    ["flux", data.scriptSections.body.text, tsc("bodyLabel")],
                    ["cta", data.scriptSections.end, tsc("endLabel")],
                  ] as const
                )
                  .filter(([, text]) => text.length > 0)
                  .map(([slot, text, label]) => (
                    <ScriptSection
                      key={slot}
                      label={label}
                      hook={slot === "hook"}
                      text={slot === "hook" && data.scriptHookLibre ? undefined : text}
                      after={
                        <BlockInstruction
                          text={data.scriptInstructions.find((i) => i.slot === slot)?.text ?? null}
                          label={tsc("instruction")}
                        />
                      }
                    >
                      {slot === "hook" && data.scriptHookLibre ? (
                        <HookLibreBlock hook={data.scriptHookLibre} />
                      ) : undefined}
                    </ScriptSection>
                  ))}
              </ScriptSheet>
            ) : (
              <ScriptSheet copyText={data.assembledScript}>
                <ScriptSection>
                  <div className="text-lg leading-[1.5] text-slate-900 [&_p]:text-slate-900">
                    <ScriptText text={data.assembledScript} hookLibre={data.scriptHookLibre} />
                  </div>
                </ScriptSection>
                <ScriptInstructionList items={data.scriptInstructions} />
              </ScriptSheet>
            )
          ) : data.format ? (
            <FormatBriefPreview format={data.format} showRate={false} currency={payCurrency} />
          ) : (
            <Card>
              <CardContent className="py-8 text-center text-sm text-slate-500">{ta("briefGone")}</CardContent>
            </Card>
          );

          // CE QUI SERT À TOURNER, autour du script : le texte à l'écran, la
          // notif, la consigne, la vidéo modèle, les assets. À tourner, chacun
          // à sa place ; une fois publiée, tout se replie avec le script.
          const overlay = a.overlayText ? (
            <section className="flex items-center gap-[18px]" data-testid="mission-overlay">
              <div
                aria-hidden
                className="relative h-[164px] w-[92px] shrink-0 overflow-hidden rounded-[14px] bg-slate-900"
              >
                <p className="absolute inset-x-2 top-[18px] line-clamp-3 rounded-md bg-white px-1 py-[5px] text-center text-[11px] leading-[1.2] font-extrabold break-words text-slate-900">
                  {a.overlayText}
                </p>
                <span className="absolute bottom-[22px] left-1/2 -ml-[18px] size-9 rounded-full border-2 border-white/50" />
              </div>
              <div className="min-w-0 space-y-1.5">
                <h2 className="text-xs font-bold tracking-[0.06em] text-slate-500 uppercase">
                  {ta("onScreen.label")}
                </h2>
                <p className="text-xl font-bold break-words text-slate-900">
                  {tm("quoted", { hook: a.overlayText })}
                </p>
                <p className="text-[15px] leading-[1.45] text-slate-700">{ta("onScreen.hint")}</p>
              </div>
            </section>
          ) : null;
          // NOTIF à afficher à l'écran — brique optionnelle de la campagne,
          // recopiée mot pour mot (c'est elle qu'on mesure).
          const notif = data.scriptNotif ? (
            <ScriptNotifCard text={data.scriptNotif.text} instruction={data.scriptNotif.instruction} />
          ) : null;
          // CONSIGNE de l'équipe POUR la créatrice — tournage/montage.
          const consigne = a.instructions ? (
            <section
              aria-label={ta("instructions")}
              className="flex items-start gap-3.5"
              data-testid="mission-instructions"
            >
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700">
                <ClipboardListIcon className="size-5" />
              </span>
              <p className="pt-2 text-base leading-[1.45] whitespace-pre-wrap break-words text-slate-900">
                {a.instructions}
              </p>
            </section>
          ) : null;
          // Vidéos à reproduire (liens modèles attachés par l'équipe).
          const models =
            a.modelVideos && a.modelVideos.length > 0 ? (
              <section className="space-y-4" aria-label={ta("modelVideos")}>
                {a.modelVideos.map((mv) => (
                  <ModelVideoEmbed
                    key={mv.id}
                    compact
                    video={{ url: mv.url, title: mv.title, note: mv.note }}
                  />
                ))}
              </section>
            ) : null;
          // Assets de TOUS les dossiers liés (groupés si plusieurs).
          const assets =
            data.assets && data.assets.folders.length > 0 ? (
              <section className="space-y-4">
                <h2 className="text-[17px] font-bold text-slate-900">{ta("assets")}</h2>
                {data.assets.folders.map((folder) => (
                  <div key={folder.folderId} className="space-y-2">
                    {data.assets!.folders.length > 1 && (
                      <p className="text-xs font-semibold tracking-wide text-slate-500 uppercase">
                        {folder.name}
                      </p>
                    )}
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                      {folder.items.map((asset) => (
                        <div key={asset.id} className="space-y-1.5">
                          <div className="aspect-square overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
                            {asset.url &&
                              (asset.contentType.startsWith("video/") ? (
                                <video
                                  src={asset.url}
                                  controls
                                  preload="metadata"
                                  className="size-full object-cover"
                                />
                              ) : (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                  src={asset.url}
                                  alt={asset.fileName}
                                  className="size-full object-cover"
                                />
                              ))}
                          </div>
                          {asset.url && (
                            <AssetDownloadButton
                              url={asset.url}
                              fileName={asset.fileName}
                              contentType={asset.contentType}
                            />
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </section>
            ) : null;
          const hasAround = !!(overlay || notif || consigne || models);
          // À REFAIRE : le fil d'abord, le script et la vidéo refusée repliés.
          const redo = step === "redo";
          const threadBlock = thread ? (
            <MissionThreadBlock
              thread={thread}
              projectId={projectId}
              assignmentId={assignmentId}
              redo={redo}
              readOnly={readOnly}
              threadHref={portalHref(base, `/assignments/${assignmentId}/fil`)}
            />
          ) : null;
          const hasRefusedVideo = !!(a.submittedVideoStreamUid || a.submittedVideoStorageId);

          return (
            <div className="mt-4 flex flex-col gap-8 lg:grid lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] lg:items-start lg:gap-10">
              {/* ── Colonne gauche : ce qu'il faut tourner. ── */}
              <div className="contents lg:block lg:space-y-8">
                <header className="order-1 space-y-2.5">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
                    {stepLabel && step && (
                      <span
                        data-testid="mission-step"
                        data-step={step}
                        className={cn(
                          "inline-flex h-[26px] items-center rounded-full px-2.5 text-[13px] font-semibold whitespace-nowrap",
                          CREATOR_STEP_PILL[step],
                        )}
                      >
                        {stepLabel}
                      </span>
                    )}
                    {meta && (
                      <span className="text-sm font-medium text-slate-500" data-testid="mission-meta">
                        {meta}
                      </span>
                    )}
                    {pay && (
                      <span className="ml-auto">
                        <MissionPayPill
                          snapshot={pay}
                          videoBonus={data.videoBonus}
                          currency={pay.currency ?? payCurrency}
                        />
                      </span>
                    )}
                  </div>
                  {/* Le titre est celui de la ligne qui a ouvert la fiche : le
                      HOOK (cf MissionTitle), sinon le NOM DE CAMPAGNE. Pour un
                      FORMAT, nom + type sont déjà en tête du brief
                      (FormatBriefPreview) : pas de doublon. */}
                  {(data.origin === "script" || data.hook) && (
                    <h1
                      data-testid="mission-title"
                      className={cn(
                        "leading-[1.2] font-bold tracking-[-0.02em] text-slate-900",
                        online ? "text-[22px] sm:text-2xl" : "text-[26px] sm:text-3xl",
                      )}
                    >
                      {missionTitle(data)}
                    </h1>
                  )}
                </header>

                {/* PUBLIÉE : ses vues et ce qu'elle a rapporté, avant tout. */}
                {online && (
                  <div className="order-2">
                    <MissionResult result={result} currency={payCurrency} />
                  </div>
                )}

                {/* CONVERSATION à importer à l'écran — option de la campagne,
                    AVANT le script : on récupère la conv (1), puis on filme (2). */}
                {data.scriptConversation && (
                  <MissionScenarioCard
                    className="order-4"
                    mission={{ projectId, assignmentId }}
                    fiche={data.scriptConversation.fiche}
                    tournage={data.scriptConversation.tournage}
                  />
                )}

                {redo && threadBlock && <div className="order-2">{threadBlock}</div>}

                {redo ? (
                  <section aria-label={tt("redoAria")} className="order-5" data-testid="redo-rows">
                    {!isExtra && (
                      <RedoRow testId="redo-script" icon={<ScriptGlyph />} label={tt("yourScript")}>
                        {script}
                        {overlay}
                        {notif}
                        {consigne}
                        {models}
                        {assets}
                      </RedoRow>
                    )}
                    {hasRefusedVideo && (
                      <RedoRow testId="redo-video" icon={<VideoGlyph />} label={tt("refusedVideo")}>
                        <MyVideoPreview
                          assignment={a}
                          submittedVideoUrl={data.submittedVideoUrl}
                          submittedVideoMimeType={data.submittedVideoMimeType}
                        />
                      </RedoRow>
                    )}
                  </section>
                ) : isExtra ? null : online ? (
                  <details className="group order-5 max-md:-mt-6 lg:!mt-2">
                    <summary className="flex h-12 cursor-pointer list-none items-center justify-between text-base font-semibold text-slate-900 [&::-webkit-details-marker]:hidden">
                      {tsc("review")}
                      <ChevronDownIcon className="size-5 text-slate-500 transition-transform group-open:rotate-180" />
                    </summary>
                    <div className="space-y-8 pt-5">
                      {script}
                      {overlay}
                      {notif}
                      {consigne}
                      {models}
                      {assets}
                    </div>
                  </details>
                ) : (
                  <>
                    <div className="order-5">{script}</div>
                    {hasAround && <hr className="order-6 border-slate-200" />}
                    {overlay && <div className="order-6">{overlay}</div>}
                    {notif && <div className="order-7">{notif}</div>}
                    {consigne && <div className="order-8">{consigne}</div>}
                    {assets && <div className="order-10">{assets}</div>}
                  </>
                )}

                {/* Aux autres étapes, le fil (ou le champ seul) ferme la fiche. */}
                {!redo && threadBlock && <div className="order-11">{threadBlock}</div>}
              </div>

              {/* ── Colonne droite : quoi faire, l'exemple, la paie. ── */}
              <div className="contents lg:sticky lg:top-6 lg:block lg:space-y-8">
                {/* Téléphone : le bouton d'envoi est fixé en bas, le bloc ne
                    garde aucune hauteur — on reprend l'écart qu'il ouvrirait. */}
                <div className={cn("order-3 empty:hidden", sending && "max-md:-mt-8")}>
                  <AssignmentActions
                    assignment={a}
                    targets={data.targets}
                    projectId={projectId}
                    submittedVideoUrl={data.submittedVideoUrl}
                    submittedVideoMimeType={data.submittedVideoMimeType}
                    readOnly={readOnly}
                    resultShown={result !== null}
                  />
                </div>

                {!online && !redo && models && <div className="order-9">{models}</div>}

                {/* Ce que paie la mission, en détail : le pli « Comment c'est
                    calculé » et le calculateur. Masqués à l'observateur sans le
                    droit « Paiements » (une seule frontière argent). */}
                {argent && !earned && (
                  <section className="order-12 space-y-4">
                    <h2 className="text-[17px] font-bold text-slate-900">{ta("pay")}</h2>
                    {pay && (
                      <MissionPayFold
                        snapshot={pay}
                        videoBonus={data.videoBonus}
                        currency={pay.currency ?? payCurrency}
                      />
                    )}
                    {a.pricingSnapshot ? (
                      <PricingEstimator snapshot={a.pricingSnapshot} currency={payCurrency} />
                    ) : (
                      <EarningsCalculator rate={a.rateSnapshot} currency={payCurrency} />
                    )}
                  </section>
                )}
              </div>

              {sending && <div aria-hidden className="order-13 h-16 md:hidden" />}
            </div>
          );
        })()
      )}
    </div>
  );
}

/** Une ligne de la fiche à refaire (A1) : icône, libellé, chevron ; se déplie. */
function RedoRow({
  testId,
  icon,
  label,
  children,
}: {
  testId: string;
  icon: ReactNode;
  label: string;
  children: ReactNode;
}) {
  return (
    <details className="group border-t border-[#e7e7ea] last:border-b" data-testid={testId}>
      <summary className="flex h-[52px] cursor-pointer list-none items-center gap-3 text-base font-semibold text-slate-900 [&::-webkit-details-marker]:hidden">
        {icon}
        <span className="flex-1">{label}</span>
        <ChevronRightIcon className="size-5 text-[#a1a1aa] transition-transform group-open:rotate-90" />
      </summary>
      <div className="space-y-8 pt-2 pb-6">{children}</div>
    </details>
  );
}

/** Les icônes des deux lignes, telles que dessinées sur la maquette A1. */
function ScriptGlyph() {
  return (
    <svg aria-hidden width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#3F3F46" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M7 9h10M7 13h6" />
    </svg>
  );
}

function VideoGlyph() {
  return (
    <svg aria-hidden width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#3F3F46" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <rect x="6" y="3" width="12" height="18" rx="2" />
      <path d="m11 10 3 2-3 2z" />
    </svg>
  );
}
