"use client";

import { Fragment, useState, type ReactNode } from "react";
import { Input } from "@/components/ui/input";
import {
  POST_WINDOW_PRESETS,
  formatPostWindow,
} from "@/convex/postWindow";
import type { FunctionReturnType } from "convex/server";
import {
  BanIcon,
  CalendarIcon,
  CheckCircle2Icon,
  ClipboardListIcon,
  ExternalLinkIcon,
  FileTextIcon,
  Loader2Icon,
  LockIcon,
  PencilIcon,
  PlusIcon,
  RepeatIcon,
  RotateCcwIcon,
  SendIcon,
  Trash2Icon,
  TypeIcon,
} from "lucide-react";
import { toast } from "sonner";
import {
  useProjectMutation,
  useProjectQuery,
} from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { Id } from "@/convex/_generated/dataModel";
import { SimpleMarkdown } from "@/components/ui/SimpleMarkdown";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import {
  calendarStatus,
  isOnPublicationCalendar,
  type CalendarStatus,
} from "@/lib/calendar-status";
import { CALENDAR_STATUS_META } from "@/components/calendar/calendar-status-meta";
import { type AssignmentStatus } from "@/lib/assignment-status";
import { AdminPublishForm } from "@/components/admin/AdminPublishForm";
import { AddPublishedTargetDialog } from "@/components/admin/AddPublishedTargetDialog";
import { AssignmentAttachments } from "@/components/admin/AssignmentAttachments";
import { ReplayScriptLauncher } from "@/components/admin/ReplayScriptLauncher";
import { EditBrickTextDialog } from "@/components/admin/EditBrickTextDialog";
import { AssignmentNotifPicker } from "@/components/admin/AssignmentNotifPicker";
import { AssignmentConversationPicker } from "@/components/admin/AssignmentConversationPicker";
import { AssignmentInstructionsDialog } from "@/components/admin/AssignmentInstructionsDialog";
import { ImposedComboBadge } from "@/components/admin/ImposedComboBadge";
import { MissionStatus } from "@/components/admin/AssignmentMobileList";
import { CreatorAvatarDe } from "@/components/creators/VisageAv";
import { dayStartMs } from "@/components/admin/AssignmentPlanningCalendar";
import { format as formatDay } from "date-fns";
import { parisDayOf } from "@/convex/managerCpm";
import { countryFlag } from "@/lib/countries";
import { PlatformLabel, PlatformLogo } from "@/components/PlatformLogo";
import { canCancelAssignment, canDeleteAssignment } from "@/lib/assignment-delete";
import {
  AbandonMissionDialog,
  AssignmentStatusHistory,
  useRestoreAssignment,
} from "@/components/admin/AbandonMissionDialog";
import { DELETED_VIDEO_RETENTION_DAYS, hasSubmittedVideo } from "@/lib/assignment-video";
import { canEditScriptCombo } from "@/lib/script-combo-edit";
import { useLabel } from "@/lib/use-label";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { dateFnsLocale } from "@/lib/date-fns-locale";
import { useConvexError } from "@/lib/use-convex-error";
import { usePostLinkResolver } from "@/lib/use-post-link-resolver";
import type { Plateforme } from "@/convex/platforms";

/** Row LIVE de listAssignments (dérivée côté page → réactive : statut/pub à jour). */
type AssignmentRow =
  FunctionReturnType<typeof api.assignments.listAssignmentsPilotage>[number];

const formatDate = (ts: number, locale: string = "fr-FR") =>
  new Date(ts).toLocaleDateString(locale);

/**
 * Panneau de DÉTAIL d'une assignation, ouvert au clic sur un post du calendrier de
 * pilotage (page Assignments). Montre le SCRIPT (même donnée que la page Validation
 * / le brief créateur), le contexte (créatrice, compte/plateforme, date de post,
 * statut calendrier, échéance de prod), et — pour un COMPTE GÉRÉ prêt à publier —
 * la saisie du lien + « Publier » via la MÊME mutation que la page Validation
 * (AdminPublishForm → confirmPublicationAsAdmin). La date de post reste éditable.
 *
 * Aucune logique de statut/paie ici : on LIT postDate/postedAt et on affiche le
 * statut calendrier PUR (lib/calendar-status). La `row` étant re-dérivée live côté
 * page, publier ou replanifier recalcule la pastille SANS rechargement manuel.
 *
 * Compte de CRÉATRICE : la publication reste son geste (depuis son espace) — le
 * panneau montre alors l'état en lecture seule (pas de chemin de publication admin
 * inventé, cf. décision cadrée).
 */
export function AssignmentDetailSheet({
  open,
  onOpenChange,
  row,
  now,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  row: AssignmentRow;
  now: number;
}) {
  const showError = useConvexError();
  const loc = useIntlLocale();
  const tr = useTranslations("admin.assignments.AssignmentDetailSheet");
  const tLabel = useLabel();
  const setPostDate = useProjectMutation(api.assignments.setAssignmentPostDate);
  const setPostWindow = useProjectMutation(
    api.assignments.setAssignmentPostWindow,
  );
  const setDueDate = useProjectMutation(api.assignments.setAssignmentDueDate);
  const deleteAssignment = useProjectMutation(
    api.assignments.deleteAssignment,
  );
  const [dateOpen, setDateOpen] = useState(false);
  const [savingDate, setSavingDate] = useState(false);
  const [savingWindow, setSavingWindow] = useState(false);
  const [dueOpen, setDueOpen] = useState(false);
  const [savingDue, setSavingDue] = useState(false);
  // « Rejouer ce script » : ouvre la modale d'assignation pré-remplie depuis CETTE
  // assignation (lignage replayedFrom = row._id). Réservé aux assignations script.
  const [replayOpen, setReplayOpen] = useState(false);
  // Éditer le TEXTE du script (réutilise EditBrickTextDialog, comme la vue liste).
  const [editTextOpen, setEditTextOpen] = useState(false);
  // Instructions libres pour la créatrice (réutilise setAssignmentInstructions).
  const [instructionsOpen, setInstructionsOpen] = useState(false);
  // Suppression (hard-delete) — confirmation obligatoire. Réutilise le garde-fou
  // serveur deleteAssignment + la réplique pure canDeleteAssignment pour l'UI.
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // Abandon (la ligne reste, statut « Abandonné ») et « Rétablir » — le même
  // cœur serveur que l'outil `annuler_mission`.
  const [abandonOpen, setAbandonOpen] = useState(false);
  const { restore, restoringId } = useRestoreAssignment();

  const label = row.scriptCampaignName ?? row.formatName ?? "—";
  const platforms = row.targets.map((t) => t.platform);
  const status = calendarStatus({
    postDate: row.postDate,
    postedAt: row.postedAt,
    now,
    // Même règle que le calendrier : la journée se termine chez elle.
    timeZone: row.creatorTimezone,
  });
  // COMBO de briques (sans texte) demandé à l'ouverture, comme le texte : la
  // liste ne le porte plus (cf listAssignmentsPilotage). Tant qu'il n'est pas
  // arrivé, les gestes qui en dépendent (éditer le texte, notif) attendent.
  const combo =
    useProjectQuery(
      api.assignments.getAssignmentCombo,
      open && row.origin === "script" ? { id: row._id } : "skip",
    ) ?? null;
  // TEXTE du script demandé À L'OUVERTURE du panneau : la liste ne le porte plus
  // (240 Kio sur 478 lignes, cf convex/assignments getAssignmentScript). Le
  // panneau n'existe que quand il est ouvert, donc la requête ne part que là.
  const scriptDoc = useProjectQuery(
    api.assignments.getAssignmentScript,
    open && row.origin === "script" && row.hasAssembledScript
      ? { id: row._id }
      : "skip",
  );
  // Comptes PROPOSABLES par cible (sélecteur « Compte ») — même règle que la
  // mutation, calculée serveur. Demandés seulement panneau ouvert.
  const accountOptions = useProjectQuery(
    api.assignments.listTargetAccountOptions,
    open ? { id: row._id } : "skip",
  );
  /** Y a-t-il un script à montrer ? (connu SANS attendre le texte) */
  const hasScript = row.origin === "script" && row.hasAssembledScript;
  const script = scriptDoc?.assembledScript ?? null;
  // « Éditer le texte » : dispo TANT QUE le post n'est pas publié (même garde que
  // la vue liste — le seul verrou est le lien de publication, cf row.postedAt).
  const canEditText =
    row.origin === "script" &&
    combo != null &&
    canEditScriptCombo({ postedAt: row.postedAt });
  // Script présent mais verrouillé (déjà publié) → on l'explicite au lieu de
  // masquer le bouton sans un mot (« plus jamais d'absence silencieuse »).
  const scriptLockedPublished = hasScript && !canEditText;
  // Suppressible ? réplique pure du garde-fou serveur (published/paid bloqués).
  const deletable = canDeleteAssignment(row.status as AssignmentStatus);
  // Une vidéo envoyée est-elle jointe (fichier, quel que soit le statut — « à
  // publier » compris) ? → la confirmation le dit : elle est gardée 30 jours.
  const hasVideo = hasSubmittedVideo(row);
  // Abandonnable : les statuts pré-publication (pas déjà abandonnée).
  const cancellable = canCancelAssignment(row.status as AssignmentStatus);

  async function handleDelete() {
    setDeleting(true);
    try {
      await deleteAssignment({ id: row._id });
      toast.success(
        row.status === "cancelled"
          ? tr("missionAbandonneeSupprimee")
          : tr("assignationSupprimeeLeComboEst"),
      );
      setConfirmDelete(false);
      onOpenChange(false);
    } catch (e) {
      toast.error(showError(e));
    } finally {
      setDeleting(false);
    }
  }

  async function saveWindow(next: { startMin: number; endMin: number } | undefined) {
    setSavingWindow(true);
    try {
      await setPostWindow({ id: row._id, postWindow: next });
      toast.success(next ? tr("creneauMisAJour") : tr("creneauRetire"));
    } catch (e) {
      toast.error(showError(e, tr("echecDeLaMiseA")));
    } finally {
      setSavingWindow(false);
    }
  }

  /** Échéance = fin de ce jour à Paris, calculée par le serveur. */
  async function saveDue(dueDay: string) {
    setSavingDue(true);
    try {
      await setDueDate({ id: row._id, dueDay });
      toast.success(tr("echeanceMiseAJour"));
      setDueOpen(false);
    } catch (e) {
      toast.error(showError(e));
    } finally {
      setSavingDue(false);
    }
  }

  async function saveDate(next: number | undefined) {
    setSavingDate(true);
    try {
      await setPostDate({ id: row._id, postDate: next });
      toast.success(
        next
          ? tr("dateDePublicationMiseA")
          : tr("dateDePublicationRetiree"),
      );
      setDateOpen(false);
    } catch (e) {
      toast.error(showError(e));
    } finally {
      setSavingDate(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        // Téléphone : pleine largeur (le 3/4 par défaut d'un Sheet laissait
        // 270 px à un panneau dense).
        // Racine `jv` : le panneau vit dans <body>, hors du conteneur de la page.
        className="jv jv-missions-dlg w-full gap-0 p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-[560px]"
        data-testid="assignment-detail-sheet"
      >
        <SheetHeader className="gap-4 border-b border-[var(--jv-line)] px-6 pt-6 pb-5">
          <div className="flex min-w-0 items-center gap-3.5 pr-9">
            <CreatorAvatarDe
              jv
              creatorId={row.creatorId}
              name={row.creatorName}
              className="size-12"
              textClassName="text-base"
            />
            <div className="min-w-0">
              <SheetTitle className="break-words pr-0 text-[22px] leading-tight font-semibold tracking-[-0.025em]">
                {row.creatorName}
              </SheetTitle>
              <SheetDescription className="mt-1 text-[14px] text-[var(--jv-tx2)]">
                {label}
                {platforms.length > 0 && " · "}
                {platforms.map((p, i) => (
                  <Fragment key={p}>
                    {i > 0 && ", "}
                    <PlatformLogo plateforme={p} className="mr-[0.4em]" />
                    {p}
                  </Fragment>
                ))}
              </SheetDescription>
            </div>
          </div>
          {(row.comboImposed || row.origin === "script") && (
            <div className="flex flex-wrap items-center gap-2">
              {row.comboImposed && <ImposedComboBadge />}
              {row.origin === "script" && (
                <button
                  type="button"
                  className="sp inline-flex items-center gap-1.5 pr-3.5 pl-3"
                  onClick={() => setReplayOpen(true)}
                >
                  <RepeatIcon className="size-3.5" />
                  {tr("rejouerCeScript")}
                </button>
              )}
            </div>
          )}
        </SheetHeader>

        {/* « Rejouer ce script » — résout le combo de CETTE assignation et ouvre
            la modale d'assignation pré-remplie (par-dessus le panneau). */}
        <ReplayScriptLauncher
          source={replayOpen ? { assignmentId: row._id } : null}
          onClose={() => setReplayOpen(false)}
        />

        {/* Éditer le TEXTE du script — MÊME dialog que la vue liste (aucun second
            chemin d'édition). Monté seulement pour une assignation script. */}
        {combo && (
          <EditBrickTextDialog
            open={editTextOpen}
            onOpenChange={setEditTextOpen}
            assignmentId={row._id}
            campaignId={combo.campaignId}
            combo={{
              hookBrickId: combo.hookBrickId,
              fluxBrickId: combo.fluxBrickId,
              ctaBrickId: combo.ctaBrickId,
              notifBrickId: combo.notifBrickId,
            }}
            creatorName={row.creatorName}
          />
        )}

        {/* Instructions libres pour la créatrice (par assignation). */}
        <AssignmentInstructionsDialog
          open={instructionsOpen}
          onOpenChange={setInstructionsOpen}
          assignmentId={row._id}
          creatorName={row.creatorName}
          currentInstructions={row.instructions}
        />

        {/* Confirmation de suppression — mentionne créatrice, format et date de
            post, et signale une vidéo déjà soumise qui serait écartée. */}
        <AlertDialog
          open={confirmDelete}
          onOpenChange={(o) => {
            if (!o && !deleting) setConfirmDelete(false);
          }}
        >
          <AlertDialogContent className="jv rounded-[28px] p-6">
            <AlertDialogHeader>
              <AlertDialogTitle className="text-[22px] leading-tight font-medium tracking-[-0.02em]">{tr("supprimerCetteAssignation")}</AlertDialogTitle>
              <AlertDialogDescription className="text-[14.5px] leading-normal text-[var(--jv-tx2)]">
                <span className="font-medium text-[var(--jv-tx)]">
                  {row.creatorName}
                </span>{" "}
                — {label}
                {row.postDate
                  ? ` ${tr("postPrevuLe", { date: formatDate(row.postDate, loc) })}`
                  : ""}
                .{" "}
                {hasVideo ? (
                  <span className="font-medium text-[var(--jv-warn)]" data-testid="delete-video-warning">
                    {tr("videoJointeConservee", { jours: DELETED_VIDEO_RETENTION_DAYS })}{" "}
                  </span>
                ) : null}
                {row.status === "cancelled"
                  ? tr("missionAbandonneeDisparaitra")
                  : tr("leComboSeraLibereEt")}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter className="mx-0 mb-0 rounded-none border-0 bg-transparent p-0 pt-1">
              <AlertDialogCancel disabled={deleting}>{tr("annuler")}</AlertDialogCancel>
              {/* L'option SÛRE : la mission reste, et « Rétablir » la reprend. */}
              {cancellable && (
                <Button
                  variant="outline"
                  disabled={deleting}
                  onClick={() => {
                    setConfirmDelete(false);
                    setAbandonOpen(true);
                  }}
                  data-testid="assignment-detail-abandon-instead"
                >
                  <BanIcon className="size-4" />
                  {tr("abandonnerPlutot")}
                </Button>
              )}
              <AlertDialogAction
                variant="destructive"
                onClick={(e) => {
                  // Fermeture gérée à la main (succès) → état de chargement visible.
                  e.preventDefault();
                  void handleDelete();
                }}
                disabled={deleting}
                data-testid="assignment-detail-delete-confirm"
              >
                {deleting && <Loader2Icon className="mr-2 size-4 animate-spin" />}
                {tr("supprimer")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        <AbandonMissionDialog
          target={
            abandonOpen
              ? {
                  _id: row._id,
                  creatorName: row.creatorName,
                  label,
                  postDate: row.postDate,
                  status: row.status,
                  hasVideo,
                }
              : null
          }
          onClose={() => setAbandonOpen(false)}
        />

        <div className="jv-missions-sb">
          {/* Contexte : lignes libellé / valeur séparées d'un filet. */}
          <dl className="jv-missions-dl">
            <DetailRow label={tr("compte")}>
              <div className="jv-missions-tgts">
                {row.targets.length === 0 ? (
                  <span className="text-[var(--jv-tx3)]">—</span>
                ) : (
                  <>
                    {row.targets.map((t) => {
                      const flag = countryFlag(t.country);
                      const choice = accountOptions?.targets.find(
                        (o) => o.platform === t.platform,
                      );
                      return (
                        <div key={t.platform} className="jv-missions-tgt">
                          <em>
                            <PlatformLabel plateforme={t.platform} />
                          </em>
                          {/* Changeable tant que le post n'est pas publié. En
                              chargement ou verrouillé : lecture seule, comme avant. */}
                          {choice && !choice.locked && choice.currentAccountId ? (
                            <TargetAccountSelect
                              assignmentId={row._id}
                              platform={t.platform}
                              currentAccountId={choice.currentAccountId}
                              currentHandle={t.accountHandle}
                              currentFlag={flag}
                              options={choice.options}
                              assignmentManaged={row.managedByAdmin === true}
                            />
                          ) : (
                            <>
                              {flag && <span aria-hidden>{flag}</span>}
                              <b>{t.accountHandle ?? "—"}</b>
                            </>
                          )}
                        </div>
                      );
                    })}
                  </>
                )}
                {/* Une plateforme de plus (compte oublié à l'assignation) —
                    avant la sortie, ou après avec le lien de son post. */}
                {accountOptions?.add.allowed && (
                  <AddTargetMenu
                    assignmentId={row._id}
                    options={accountOptions.add.options}
                    assignmentManaged={row.managedByAdmin === true}
                    published={accountOptions.add.published}
                  />
                )}
              </div>
            </DetailRow>

            {/* Abandonnée : elle garde son jour prévu, mais ne sortira pas —
                ni « prévue », ni « manquée » (cf isOnPublicationCalendar). */}
            <DetailRow label={tr("statutCalendrier")}>
              {isOnPublicationCalendar(row) ? (
                <CalendarStatusPill status={status} />
              ) : (
                <span className="text-[var(--jv-tx2)]" data-testid="detail-calendar-abandoned">
                  {tr("abandonneeHorsCalendrier")}
                </span>
              )}
            </DetailRow>

            <DetailRow label={tr("dateDePost")}>
              <PostDatePopover
                open={dateOpen}
                onOpenChange={setDateOpen}
                postDate={row.postDate}
                saving={savingDate}
                onSelect={(d) => void saveDate(dayStartMs(d))}
                onClear={() => void saveDate(undefined)}
              />
            </DetailRow>

            {/* CRÉNEAU — sous la date de post, éditable ici : une assignation
                planifiée avant #56 n'a pas de créneau, l'admin doit pouvoir en
                poser un après coup sans replanifier la date. Sans créneau, la
                ligne n'affiche aucun placeholder — juste les presets. */}
            <DetailRow label={tr("creneau")}>
              <div className="jv-missions-wins">
                {formatPostWindow(row.postWindow) !== null && (
                  <span className="cur">
                    {formatPostWindow(row.postWindow)!.replace("-", "–")}
                  </span>
                )}
                {POST_WINDOW_PRESETS.map((p) => {
                  const actif =
                    row.postWindow?.startMin === p.window.startMin &&
                    row.postWindow?.endMin === p.window.endMin;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      disabled={savingWindow}
                      aria-pressed={actif}
                      className={cn("fc", actif && "on")}
                      onClick={() =>
                        void saveWindow(actif ? undefined : p.window)
                      }
                    >
                      {tLabel(p.shortKey)}
                    </button>
                  );
                })}
                <Input
                  type="time"
                  aria-label={tr("heureDeDebutDuCreneau")}
                  disabled={savingWindow}
                  className="h-8 w-[108px] rounded-full px-3 text-[13px]"
                  value={
                    row.postWindow
                      ? `${String(Math.floor(row.postWindow.startMin / 60)).padStart(2, "0")}:${String(row.postWindow.startMin % 60).padStart(2, "0")}`
                      : ""
                  }
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
                    const [h, m] = e.target.value.split(":").map(Number);
                    if (Number.isNaN(h)) return;
                    const startMin = h * 60 + (m || 0);
                    const endMin =
                      row.postWindow && row.postWindow.endMin > startMin
                        ? row.postWindow.endMin
                        : Math.min(startMin + 120, 1440);
                    void saveWindow({ startMin, endMin });
                  }}
                />
                {row.postWindow && (
                  <button
                    type="button"
                    disabled={savingWindow}
                    className="rm"
                    onClick={() => void saveWindow(undefined)}
                  >
                    {tr("retirer")}
                  </button>
                )}
              </div>
            </DetailRow>

            {/* ÉCHÉANCE DE PRODUCTION — éditable tant que la mission n'est ni
                publiée ni abandonnée (même verrou que le serveur). */}
            <DetailRow label={tr("echeanceProd")}>
              {row.status === "cancelled" || row.postedAt != null ? (
                <span>{formatDate(row.dueDate, loc)}</span>
              ) : (
                <DueDatePopover
                  open={dueOpen}
                  onOpenChange={setDueOpen}
                  dueDate={row.dueDate}
                  postDate={row.postDate}
                  saving={savingDue}
                  onSelectDay={(day) => void saveDue(day)}
                />
              )}
            </DetailRow>

            <DetailRow label={tr("production")}>
              <MissionStatus status={row.status as AssignmentStatus} />
            </DetailRow>
          </dl>

          {/* Script à publier (même donnée que Validation / brief créateur).
              La SECTION est décidée par `hasScript`, connu dès l'ouverture ;
              seul le TEXTE arrive ensuite. Gater la section sur le texte
              afficherait « Pas de script monté » pendant le chargement — une
              phrase fausse, et la pire des deux. */}
          {hasScript ? (
            <section className="jv-missions-sec">
              <div className="hd">
                <h3>
                  <FileTextIcon />
                  {tr("scriptAPublier")}
                </h3>
                {/* Éditer le TEXTE — MÊME chemin que la vue liste (fork d'une
                    brique). Autorisé tant que le post n'est pas publié ; sinon,
                    on AFFICHE la raison (jamais une absence silencieuse). */}
                {canEditText ? (
                  <button
                    type="button"
                    className="sp inline-flex items-center gap-1.5 pr-3.5 pl-3"
                    onClick={() => setEditTextOpen(true)}
                    data-testid="assignment-detail-edit-text"
                  >
                    <TypeIcon className="size-3.5" />
                    {tr("editerLeTexte")}
                  </button>
                ) : scriptLockedPublished ? (
                  <span
                    className="flex items-center gap-1.5 text-[13px] text-[var(--jv-tx3)]"
                    data-testid="assignment-detail-edit-locked"
                  >
                    <LockIcon className="size-3.5 shrink-0" />
                    {tr("verrouillePostDejaPublie")}
                  </span>
                ) : null}
              </div>
              <div
                className="jv-missions-box text-[14.5px] leading-relaxed"
                data-testid="assignment-detail-script"
              >
                {script === null ? (
                  <Skeleton className="h-32 w-full rounded-[14px]" />
                ) : (
                  <SimpleMarkdown content={script} />
                )}
              </div>
              {/* NOTIF de la vidéo (brique optionnelle, hors script) — texte
                  FIGÉ, celui que la créatrice recopie ; ajoutable ou
                  changeable tant que le post n'est pas publié. */}
              {combo && (
                <AssignmentNotifPicker
                  assignmentId={row._id}
                  campaignId={combo.campaignId}
                  notifBrickId={combo.notifBrickId}
                  notifText={combo.notifText}
                  editable={canEditText}
                />
              )}
              {/* CONVERSATION de la vidéo (option de campagne, hors script) —
                  son scénario, changeable tant que le post n'est pas publié. */}
              {combo && (
                <AssignmentConversationPicker
                  assignmentId={row._id}
                  editable={canEditText}
                />
              )}
            </section>
          ) : (
            <p className="text-[14px] text-[var(--jv-tx3)]">
              {tr("pasDeScriptMontePour")}
            </p>
          )}

          {/* Instructions libres pour la créatrice — consigne (pas le script),
              propre à CETTE assignation, visible telle quelle dans son brief.
              Toujours présente (éditable même quand vide). */}
          <section className="jv-missions-sec">
            <div className="hd">
              <h3>
                <ClipboardListIcon />
                {tr("instructions")}
              </h3>
              <button
                type="button"
                className="sp inline-flex items-center gap-1.5 pr-3.5 pl-3"
                onClick={() => setInstructionsOpen(true)}
                data-testid="assignment-detail-instructions-edit"
              >
                <PencilIcon className="size-3.5" />
                {row.instructions ? tr("modifier") : tr("ajouter")}
              </button>
            </div>
            {row.instructions ? (
              // Consigne posée : le sous-bloc prend la teinte d'accent, comme
              // la pastille « Brief » de la liste.
              <div
                className="jv-missions-box border-transparent bg-[var(--jv-v-bg)]"
                data-testid="assignment-detail-instructions"
              >
                <p className="whitespace-pre-wrap break-words text-[14.5px] leading-relaxed text-[var(--jv-tx)]">
                  {row.instructions}
                </p>
              </div>
            ) : (
              <p className="text-[14px] text-[var(--jv-tx3)]">
                {tr("aucuneInstructionPourLaCreatrice")}
              </p>
            )}
          </section>

          {/* Assets + vidéos modèles rattachés (mêmes données que le brief
              créateur). Rendu UNIQUEMENT s'il y en a (aucun bloc vide). */}
          <AssignmentAttachments
            assetFolderNames={row.assetFolderNames}
            assetFolderCount={row.assetFolderCount}
            modelVideos={row.modelVideos ?? []}
            variant="panel"
          />

          {/* Publication */}
          <section className="jv-missions-sec">
            <div className="hd">
              <h3>
                <SendIcon />
                {tr("publication")}
              </h3>
            </div>
            <PublicationSection row={row} />
          </section>

          {/* Trace : qui a abandonné ou rétabli la mission, et quand. */}
          <AssignmentStatusHistory assignmentId={row._id} />

          {/* Abandonner / Rétablir, puis suppression — hard-delete borné aux
              statuts SÛRS (garde serveur deleteAssignment + réplique
              canDeleteAssignment). Publié/payé : indisponible avec message
              clair (historique financier conservé). */}
          <section className="jv-missions-ft">
            {cancellable && (
              <button
                type="button"
                className="ol"
                onClick={() => setAbandonOpen(true)}
                data-testid="assignment-detail-abandon"
              >
                <BanIcon className="size-4" />
                {tr("abandonnerLaMission")}
              </button>
            )}
            {row.status === "cancelled" && (
              <button
                type="button"
                className="ol"
                disabled={restoringId === row._id}
                onClick={() => void restore(row._id)}
                data-testid="assignment-detail-restore"
              >
                {restoringId === row._id ? (
                  <Loader2Icon className="size-4 animate-spin" />
                ) : (
                  <RotateCcwIcon className="size-4" />
                )}
                {tr("retablirLaMission")}
              </button>
            )}
            {deletable ? (
              <button
                type="button"
                className="ol neg"
                onClick={() => setConfirmDelete(true)}
                data-testid="assignment-detail-delete"
              >
                <Trash2Icon className="size-4" />
                {tr("supprimerLAssignation")}
              </button>
            ) : (
              <p
                className="flex items-start gap-2 text-[13px] text-[var(--jv-tx3)]"
                data-testid="assignment-detail-delete-blocked"
              >
                <Trash2Icon className="size-3.5 shrink-0 translate-y-0.5" />
                {tr("assignationPublieeOuPayeeSuppression")}
              </p>
            )}
          </section>
        </div>
      </SheetContent>
    </Sheet>
  );
}

function DetailRow({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </>
  );
}

type AccountOptions = NonNullable<
  FunctionReturnType<typeof api.assignments.listTargetAccountOptions>
>;
type TargetAccountOption = AccountOptions["targets"][number]["options"][number];
type AddTargetOption = AccountOptions["add"]["options"][number];

/**
 * AJOUTER un compte sur une plateforme pas encore visée — la créatrice a un
 * compte Snapchat disponible qu'on n'avait pas coché à l'assignation. Même
 * principe que le sélecteur : les comptes refusés restent listés, grisés, avec
 * leur raison ; le serveur (addAssignmentTarget) refait tous les contrôles.
 *
 * Vidéo déjà SORTIE (`published`) : elle l'a aussi postée sur ce compte. Le
 * choix ouvre la saisie du lien de ce post (AddPublishedTargetDialog) au lieu
 * d'ajouter une consigne.
 */
function AddTargetMenu({
  assignmentId,
  options,
  assignmentManaged,
  published,
}: {
  assignmentId: Id<"assignments">;
  options: AddTargetOption[];
  assignmentManaged: boolean;
  published: boolean;
}) {
  const showError = useConvexError();
  const tr = useTranslations("admin.assignments.AddTargetMenu");
  const addTarget = useProjectMutation(api.assignments.addAssignmentTarget);
  const [saving, setSaving] = useState(false);
  const [publishedPick, setPublishedPick] = useState<AddTargetOption | null>(null);

  async function pick(o: AddTargetOption) {
    if (published) {
      setPublishedPick(o);
      return;
    }
    setSaving(true);
    try {
      await addTarget({ id: assignmentId, accountId: o._id });
      toast.success(tr("compteAjoute", { platform: o.platform, handle: o.handle }));
    } catch (e) {
      toast.error(showError(e, tr("echecDeLAjout")));
    } finally {
      setSaving(false);
    }
  }

  function refusalLabel(o: AddTargetOption): string | null {
    switch (o.refusal) {
      case "unavailable":
        return tr("indisponible");
      case "managedMismatch":
        return assignmentManaged ? tr("compteDeLaCreatrice") : tr("gereParLEquipe");
      case "formatIncompatible":
        return tr("formatIncompatible");
      default:
        return null;
    }
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <button
              type="button"
              className="jv-missions-add"
              disabled={saving}
              data-testid={
                published
                  ? "assignment-detail-add-published-target"
                  : "assignment-detail-add-target"
              }
            >
              {saving ? (
                <Loader2Icon className="animate-spin" />
              ) : (
                <PlusIcon />
              )}
              {published ? tr("ajouterUnComptePublie") : tr("ajouterUnCompte")}
            </button>
          }
        />
        <DropdownMenuContent className="jv w-auto min-w-64 max-w-[min(28rem,calc(100vw-2rem))] rounded-[18px] p-1.5">
          {options.length === 0 ? (
            <p className="px-2 py-1.5 text-[13px] text-[var(--jv-tx3)]">
              {tr("aucunCompteSurUneAutrePlateforme")}
            </p>
          ) : (
            options.map((o) => {
              const flag = countryFlag(o.country);
              const raison = refusalLabel(o);
              return (
                <DropdownMenuItem
                  key={o._id}
                  disabled={raison !== null}
                  onClick={() => void pick(o)}
                >
                  <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
                    <PlatformLabel plateforme={o.platform} size={14}>
                      <span className="text-[11px] font-medium tracking-[.07em] text-[var(--jv-tx3)] uppercase">{o.platform}</span>
                    </PlatformLabel>
                    {flag && <span aria-hidden>{flag}</span>}
                    <span className="break-all font-medium">{o.handle}</span>
                    {raison && (
                      <span className="text-[12.5px] text-[var(--jv-tx3)]">{raison}</span>
                    )}
                  </span>
                </DropdownMenuItem>
              );
            })
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <AddPublishedTargetDialog
        assignmentId={assignmentId}
        account={publishedPick}
        onClose={() => setPublishedPick(null)}
      />
    </>
  );
}

/**
 * Sélecteur du COMPTE d'une cible (même plateforme) — la créatrice a plusieurs
 * comptes et la vidéo doit partir sur un autre. Les comptes non choisissables
 * restent LISTÉS, grisés, avec leur raison : on ne cherche pas en vain un
 * compte masqué. Le serveur (setAssignmentTargetAccount) refait tous les
 * contrôles — ce grisé n'est qu'un reflet de sa règle.
 */
function TargetAccountSelect({
  assignmentId,
  platform,
  currentAccountId,
  currentHandle,
  currentFlag,
  options,
  assignmentManaged,
}: {
  assignmentId: Id<"assignments">;
  platform: Plateforme;
  currentAccountId: Id<"comptes">;
  currentHandle: string | null;
  currentFlag: string | null;
  options: TargetAccountOption[];
  assignmentManaged: boolean;
}) {
  const showError = useConvexError();
  const tr = useTranslations("admin.assignments.TargetAccountSelect");
  const setAccount = useProjectMutation(
    api.assignments.setAssignmentTargetAccount,
  );
  const [saving, setSaving] = useState(false);
  const autres = options.filter((o) => o._id !== currentAccountId);

  async function change(accountId: Id<"comptes">) {
    setSaving(true);
    try {
      const r = await setAccount({ id: assignmentId, platform, accountId });
      if (r.changed) {
        const handle = options.find((o) => o._id === accountId)?.handle ?? "";
        toast.success(tr("compteChange", { platform, handle }));
      }
    } catch (e) {
      toast.error(showError(e, tr("echecDuChangement")));
    } finally {
      setSaving(false);
    }
  }

  function refusalLabel(o: TargetAccountOption): string | null {
    if (o.refusal === "unavailable") return tr("indisponible");
    if (o.refusal === "managedMismatch") {
      return assignmentManaged ? tr("compteDeLaCreatrice") : tr("gereParLEquipe");
    }
    return null;
  }

  return (
    <Select
      value={currentAccountId}
      items={Object.fromEntries(options.map((o) => [o._id, o.handle]))}
      onValueChange={(v) => {
        if (v && v !== currentAccountId) void change(v as Id<"comptes">);
      }}
      disabled={saving}
    >
      <SelectTrigger
        size="sm"
        className="h-8 min-w-0 rounded-full border-transparent pr-2.5 pl-3 text-[14px] font-medium shadow-[inset_0_0_0_1px_var(--jv-ctl-bd)] data-[size=sm]:h-8 data-[size=sm]:rounded-full"
        aria-label={tr("compteDePublication", { platform })}
        data-testid={`assignment-detail-account-${platform}`}
      >
        <SelectValue>
          {currentFlag && <span aria-hidden>{currentFlag}</span>}
          <span className="min-w-0 truncate">{currentHandle ?? "—"}</span>
          {saving && <Loader2Icon className="size-3.5 animate-spin" />}
        </SelectValue>
      </SelectTrigger>
      <SelectContent className="jv rounded-[18px] p-1.5">
        {options.map((o) => {
          const flag = countryFlag(o.country);
          const raison = refusalLabel(o);
          return (
            <SelectItem key={o._id} value={o._id} disabled={raison !== null}>
              <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
                {flag && <span aria-hidden>{flag}</span>}
                <span className="break-all font-medium">{o.handle}</span>
                {raison && (
                  <span className="text-[12.5px] text-[var(--jv-tx3)]">{raison}</span>
                )}
              </span>
            </SelectItem>
          );
        })}
        {autres.length === 0 && (
          <p className="px-2 py-1.5 text-[13px] text-[var(--jv-tx3)]">
            {tr("aucunAutreCompte", { platform })}
          </p>
        )}
      </SelectContent>
    </Select>
  );
}

function CalendarStatusPill({ status }: { status: CalendarStatus }) {
  const tr = useTranslations("admin.assignments.CalendarStatusPill");
  const tLabel = useLabel();
  if (status === "none") {
    return <span className="text-[var(--jv-tx3)]">{tr("nonPlanifie")}</span>;
  }
  // Statut `.st` de la maquette (mêmes teintes que la grille du calendrier).
  const meta = CALENDAR_STATUS_META[status];
  return (
    <span className={meta.chip}>
      <meta.Icon className="size-3.5 shrink-0" strokeWidth={2.2} />
      {tLabel(meta.labelKey)}
    </span>
  );
}

function PostDatePopover({
  open,
  onOpenChange,
  postDate,
  saving,
  onSelect,
  onClear,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  postDate?: number;
  saving: boolean;
  onSelect: (d: Date) => void;
  onClear: () => void;
}) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.assignments.PostDatePopover");
  const selected = postDate ? new Date(postDate) : undefined;
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        render={
          <button
            type="button"
            className={cn("jv-missions-pd", !postDate && "empty")}
            aria-label={tr("modifierLaDateDePublication")}
          >
            <CalendarIcon />
            {postDate ? formatDate(postDate, loc) : tr("planifier")}
          </button>
        }
      />
      <PopoverContent align="start" className="jv w-auto gap-0 rounded-[20px] p-0">
        <Calendar
          mode="single"
          selected={selected}
          onSelect={(d) => d && onSelect(d)}
          locale={dateFnsLocale(loc)}
          weekStartsOn={1}
          defaultMonth={selected}
        />
        <div className="border-t border-[var(--jv-line)] p-2">
          <Button
            variant="ghost"
            size="sm"
            className="w-full rounded-full text-[var(--jv-tx2)]"
            onClick={onClear}
            disabled={saving || postDate === undefined}
          >
            {saving && <Loader2Icon className="mr-2 size-4 animate-spin" />}
            {tr("retirerLaDate")}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/**
 * ÉCHÉANCE DE PRODUCTION d'une mission existante. Le jour choisi part en
 * « AAAA-MM-JJ » : c'est le serveur qui en fait la fin du jour de Paris, comme à
 * l'assignation. Raccourci « jour de publication » : le cas courant (« l'échéance
 * = la date de post »), qui sinon demande de recompter la date dans le calendrier.
 */
function DueDatePopover({
  open,
  onOpenChange,
  dueDate,
  postDate,
  saving,
  onSelectDay,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  dueDate: number;
  postDate?: number;
  saving: boolean;
  onSelectDay: (day: string) => void;
}) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.assignments.DueDatePopover");
  const selected = new Date(dueDate);
  const postDay = postDate !== undefined ? parisDayOf(postDate) : null;
  const alreadyOnPostDay = postDay !== null && parisDayOf(dueDate) === postDay;
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        render={
          <button
            type="button"
            className="jv-missions-pd"
            aria-label={tr("modifierLEcheance")}
            data-testid="assignment-detail-due-date"
          >
            <CalendarIcon />
            {formatDate(dueDate, loc)}
          </button>
        }
      />
      <PopoverContent align="start" className="jv w-auto gap-0 rounded-[20px] p-0">
        <Calendar
          mode="single"
          selected={selected}
          onSelect={(d) => d && onSelectDay(formatDay(d, "yyyy-MM-dd"))}
          locale={dateFnsLocale(loc)}
          weekStartsOn={1}
          defaultMonth={selected}
        />
        <div className="border-t border-[var(--jv-line)] p-2">
          <Button
            variant="ghost"
            size="sm"
            className="w-full rounded-full text-[var(--jv-tx2)]"
            onClick={() => postDay && onSelectDay(postDay)}
            disabled={saving || postDay === null || alreadyOnPostDay}
          >
            {saving && <Loader2Icon className="mr-2 size-4 animate-spin" />}
            {tr("calerSurLeJourDePublication")}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/**
 * Bloc PUBLICATION du panneau. DEUX cas seulement :
 *  - déjà publié (géré OU créatrice, statut published/paid) → liens en lecture seule ;
 *  - TOUT le reste (non publié, quel que soit le statut de production, géré OU
 *    créatrice) → saisie du lien via AdminPublishForm. Si le statut n'est pas
 *    `to_publish`, le formulaire AVERTIT que la saisie passe direct en publiée —
 *    jamais un blocage : l'admin colle le lien en secours quand le process n'a pas
 *    été suivi (post publié hors app, statut resté « À faire »).
 */
function PublicationSection({ row }: { row: AssignmentRow }) {
  const tr = useTranslations("admin.assignments.PublicationSection");
  const managed = row.managedByAdmin === true;
  const isPublished = row.status === "published" || row.status === "paid";
  const publishedTargets = row.targets.filter((t) => t.publishedUrl);
  // « Lien d'un autre compte » : posé par le relevé quand Apify attribue le
  // reel à quelqu'un d'autre. Demandé seulement pour un post publié — c'est le
  // seul cas où le panneau montre « Corriger le lien ».
  const linkFlags = useProjectQuery(
    api.assignments.getPublishedLinkFlags,
    isPublished ? { id: row._id } : "skip",
  );
  const foreignOwnerOf = (platform: Plateforme): string | null =>
    linkFlags?.find((f) => f.platform === platform)?.foreignOwner ?? null;
  // « Lien en double » : la vidéo est déjà le post d'une autre mission.
  const duplicateOfFor = (platform: Plateforme) =>
    linkFlags?.find((f) => f.platform === platform)?.duplicateOf ?? null;
  // « Post privé / supprimé » : la plateforme ne le montre plus, la mission
  // n'est pas payée (cf convex/missionPayBlock).
  const unavailableFor = (platform: Plateforme) =>
    linkFlags?.find((f) => f.platform === platform)?.unavailable ?? null;

  if (isPublished) {
    return (
      <div className="jv-missions-pubs" data-testid="detail-publication-published">
        <div className="jv-missions-okb">
          <CheckCircle2Icon />
          {row.status === "paid" ? tr("publieEtPaye") : tr("publie")}
        </div>
        {publishedTargets.map((t) => (
          <div key={t.platform} className="jv-missions-pub">
            <a
              href={t.publishedUrl ?? undefined}
              target="_blank"
              rel="noopener noreferrer"
            >
              {tr("voirLePost", { platform: t.platform })}
              <ExternalLinkIcon />
            </a>
            {/* « Elle s'est trompée de vidéo » — le seul geste qui répare un
                suivi accroché au mauvais post. Refusé côté serveur si le cycle
                de paie est déjà payé. */}
            <CorrectUrlButton
              assignmentId={row._id}
              platform={t.platform}
              currentUrl={t.publishedUrl ?? ""}
            />
            {foreignOwnerOf(t.platform) !== null && (
              <ForeignOwnerNote
                platform={t.platform}
                handle={foreignOwnerOf(t.platform) as string}
              />
            )}
            {duplicateOfFor(t.platform) !== null && (
              <DuplicateLinkNote
                platform={t.platform}
                creatorName={duplicateOfFor(t.platform)?.creatorName ?? null}
              />
            )}
            {unavailableFor(t.platform) !== null && (
              <UnavailablePostNote
                platform={t.platform}
                kind={unavailableFor(t.platform) as "privee" | "supprimee"}
              />
            )}
          </div>
        ))}
        <PublishedByLine publishedBy={row.publishedBy} at={row.postedAt} />
      </div>
    );
  }

  // TOUTE assignation NON encore publiée → saisie du lien disponible (le SEUL cas
  // masqué, « déjà publiée », est traité au-dessus), QUEL QUE SOIT le statut de
  // production — compte géré comme compte de créatrice. Le cas d'usage EST que le
  // process n'a pas été suivi (post publié hors app, statut resté « À faire »).
  // AdminPublishForm affiche un AVERTISSEMENT quand le statut n'est pas `to_publish`
  // (la saisie passe direct en publiée) ; jamais un blocage, l'admin décide.
  return (
    <AdminPublishForm
      assignmentId={row._id}
      targets={row.targets}
      managed={managed}
      notReady={row.status !== "to_publish"}
      buttonTestId={`detail-${managed ? "managed" : "creator-backup"}-publish-${row._id}`}
    />
  );
}

/**
 * « Lien d'un autre compte (@x) » — le post collé n'est pas à elle : le relevé
 * n'en écrit aucune vue (cf convex/postOwner.ts). Posé sous le lien, à
 * côté de « Corriger le lien », le seul geste qui le répare.
 */
function ForeignOwnerNote({ platform, handle }: { platform: Plateforme; handle: string }) {
  const tr = useTranslations("admin.assignments.PublicationSection");
  return (
    <p
      className="w-full rounded-[14px] bg-[var(--jv-neg-bg)] px-3 py-2.5 text-[13px] font-medium text-[var(--jv-neg)]"
      data-testid={`detail-foreign-owner-${platform}`}
    >
      {tr("lienDUnAutreCompte", { handle })}
      <span className="mt-0.5 block font-normal opacity-90">
        {tr("lienDUnAutreCompteAide", { handle, platform })}
      </span>
    </p>
  );
}

/**
 * « Lien déjà rattaché à une autre mission » — la vidéo de ce lien est le post
 * d'une autre publication (cf convex/postDuplicates) : ni vues ni paie ici
 * tant que « Corriger le lien » n'y a pas mis le post de CETTE vidéo.
 */
function DuplicateLinkNote({
  platform,
  creatorName,
}: {
  platform: Plateforme;
  creatorName: string | null;
}) {
  const tr = useTranslations("admin.assignments.PublicationSection");
  return (
    <p
      className="w-full rounded-[14px] bg-[var(--jv-neg-bg)] px-3 py-2.5 text-[13px] font-medium text-[var(--jv-neg)]"
      data-testid={`detail-duplicate-link-${platform}`}
    >
      {creatorName !== null
        ? tr("lienEnDoubleDe", { creator: creatorName })
        : tr("lienEnDouble")}
      <span className="mt-0.5 block font-normal opacity-90">
        {tr("lienEnDoubleAide", { platform })}
      </span>
    </p>
  );
}

/**
 * « Post privé » / « Post supprimé ou introuvable » — la plateforme ne montre
 * plus ce post : la mission entière n'est pas payée tant qu'il ne redevient pas
 * public (cf convex/missionPayBlock). Même place et même ton que le doublon.
 */
function UnavailablePostNote({
  platform,
  kind,
}: {
  platform: Plateforme;
  kind: "privee" | "supprimee";
}) {
  const tr = useTranslations("admin.assignments.PublicationSection");
  return (
    <p
      className="w-full rounded-[14px] bg-[var(--jv-neg-bg)] px-3 py-2.5 text-[13px] font-medium text-[var(--jv-neg)]"
      data-testid={`detail-unavailable-post-${platform}`}
    >
      {kind === "privee" ? tr("postPrive", { platform }) : tr("postSupprime", { platform })}
      <span className="mt-0.5 block font-normal opacity-90">{tr("postIndisponibleAide")}</span>
    </p>
  );
}

/**
 * Corriger le LIEN DE SUIVI d'un post déjà publié.
 *
 * La modale dit ce que le geste détruit AVANT de le faire : les relevés de vues
 * accumulés sur l'ancienne vidéo sont effacés. Ce n'est pas une précaution de
 * style — sans ce texte, l'admin voit les vues du post s'effondrer le lendemain
 * et croit à une panne de synchro.
 */
function CorrectUrlButton({
  assignmentId,
  platform,
  currentUrl,
}: {
  assignmentId: Id<"assignments">;
  platform: Plateforme;
  currentUrl: string;
}) {
  const showError = useConvexError();
  const tr = useTranslations("admin.assignments.CorrectUrlButton");
  const correct = useProjectMutation(api.assignments.correctPublishedUrl);
  const resolveLinks = usePostLinkResolver();
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState(currentUrl);
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    try {
      const r = await correct({
        id: assignmentId,
        platform,
        url: await resolveLinks.url(url),
      });
      toast.success(
        !r.changed
          ? tr("lienInchange")
          : r.deletedSnapshots > 0
            ? tr("lienCorrigeReleveDeL", { deletedSnapshots: r.deletedSnapshots })
            : tr("lienCorrige"),
      );
      setOpen(false);
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className="jv-missions-add ml-0 text-[var(--jv-tx2)] hover:bg-[var(--jv-row-hov)] hover:text-[var(--jv-tx)]"
        onClick={() => {
          setUrl(currentUrl);
          setOpen(true);
        }}
        data-testid={`correct-url-${platform}`}
      >
        <PencilIcon />
        {tr("corrigerLeLien")}
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="jv gap-5 rounded-[28px] p-6 sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-[22px] leading-tight font-medium tracking-[-0.02em]">{tr("corrigerLeLien2", { platform: platform })}</DialogTitle>
            <DialogDescription className="text-[14.5px] leading-normal text-[var(--jv-tx2)]">
              {tr("aUtiliserQuandLaCreatrice")}
            </DialogDescription>
          </DialogHeader>
          <div className="jv-missions-sub">
            <p className="t">{tr("lienActuellementSuivi")}</p>
            <p className="break-all text-[13px] text-[var(--jv-tx2)]">
              {currentUrl}
            </p>
          </div>
          <Input
            className="h-10 rounded-full px-4"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder={tr("nouveauLien", { platform: platform })}
            aria-label={tr("nouveauLien", { platform: platform })}
          />
          <DialogFooter className="mx-0 mb-0 rounded-none border-0 bg-transparent p-0 pt-1">
            <Button variant="outline" onClick={() => setOpen(false)} disabled={busy}>
              {tr("annuler")}
            </Button>
            <Button onClick={submit} disabled={busy || url.trim().length === 0}>
              {busy && <Loader2Icon className="mr-2 size-4 animate-spin" />}
              {tr("corriger")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * Traçabilité de la saisie du lien : « la créatrice » / « l'admin » / inconnu (—).
 * ABSENT sur tout l'historique d'avant `publishedBy` → tiret, JAMAIS « créatrice »
 * par défaut (inventerait une info). La date (postedAt) peut exister même quand
 * l'auteur est inconnu — on l'affiche alors avec le tiret.
 */
function PublishedByLine({
  publishedBy,
  at,
}: {
  publishedBy?: "creator" | "admin";
  at: number | null;
}) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.assignments.PublishedByLine");
  const who =
    publishedBy === "creator"
      ? tr("laCreatrice")
      : publishedBy === "admin"
        ? "l'admin"
        : null;
  const date =
    at != null
      ? new Date(at).toLocaleDateString(loc, {
          day: "2-digit",
          month: "2-digit",
        })
      : null;
  return (
    <p className="text-[13px] text-[var(--jv-tx3)]" data-testid="detail-published-by">
      {tr("lienSaisiPar")}{" "}
      <span className={who ? "font-semibold text-[var(--jv-tx2)]" : "text-[var(--jv-tx3)]"}>
        {who ?? "—"}
      </span>
      {date ? ` ${tr("le", { date: date })}` : ""}.
    </p>
  );
}
