"use client";

import { useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { useProjectQuery, useProjectMutation } from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import { ImageUploader } from "@/components/ImageUploader";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Calendar } from "@/components/ui/calendar";
import { VerdictBadge, PlatformBadge } from "@/components/VerdictBadge";
import { PlatformLabel } from "@/components/PlatformLogo";
import {
  calculateAuditConversion,
  calculateSaveRate,
  calculateVerdict,
  formatNumber,
  formatPercent,
} from "@/lib/verdict";
import { isPublished } from "@/lib/publication-status";
import { getMediaType } from "@/lib/media-type";
import { MetricChart } from "@/components/analytics/MetricChart";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDate } from "@/lib/format";
import type { DisplayMetrics } from "@/convex/metricsDisplay";
import {
  RECORDING_DEVICES,
  RECORDING_DEVICE_ICONS,
  RECORDING_DEVICE_LABELS,
  getPublicationIdLabel,
  type RecordingDevice,
} from "@/lib/format-config";
import { IcpCombobox } from "@/components/icps/IcpCombobox";
import { SourceIdCombobox } from "@/components/shorts/SourceIdCombobox";
import { cn } from "@/lib/utils";
import {
  CalendarIcon,
  CoinsIcon,
  ExternalLinkIcon,
  FlameIcon,
  Loader2Icon,
  PencilIcon,
  MegaphoneIcon,
  RefreshCwIcon,
  RepeatIcon,
} from "lucide-react";
import { ReplayScriptLauncher } from "@/components/admin/ReplayScriptLauncher";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { PostWarmupBadge } from "@/components/PostWarmupBadge";

// Refinement SR — helper local pour afficher un badge Appareil avec
// icône Lucide. Couleurs neutres (info ≠ verdict). Réutilisé par
// PublishedView et DraftEditView.
function RecordingDeviceInlineBadge({ device }: { device: RecordingDevice }) {
  const Icon = RECORDING_DEVICE_ICONS[device];
  return (
    <Badge variant="outline" className="gap-1 text-[color:var(--jv-tx2)]">
      <Icon className="size-3" />
      {RECORDING_DEVICE_LABELS[device]}
    </Badge>
  );
}

// Batch C — adresse TD-008 : la const PLATEFORMES locale est remplacée par
// ALL_PLATFORMS de lib/format-config.ts (single source of truth).
// La validation du couple plateforme/mediaType (carrousel → pas YouTube) est
// appliquée côté serveur dans updateDraft — defense in depth, pas de
// filtrage UI ici (le draft autorise n'importe quelle des 3 plateformes,
// le serveur reject si incohérent avec le mediaType existant).
import { ALL_PLATFORMS, type Platform as Plateforme } from "@/lib/format-config";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { dateFnsLocale } from "@/lib/date-fns-locale";
import { useConvexError } from "@/lib/use-convex-error";

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="min-w-0 space-y-0.5">
      <div className="text-xs font-medium text-[color:var(--jv-tx3)]">{label}</div>
      <div className="text-sm text-[color:var(--jv-tx)]">{children}</div>
    </div>
  );
}

/**
 * Aiguille entre vue lecture seule (publié) et formulaire d'édition (draft).
 * Choix UX : sur un draft on ouvre directement en mode édition (pas de bouton
 * « Modifier » intermédiaire) parce que la valeur ajoutée du dialog sur un
 * brouillon est de pouvoir le modifier — la lecture seule serait redondante
 * avec ce que la table montre déjà. Sur un publié, l'inverse : on protège
 * l'historique et l'édition des stats passe par un dialog dédié.
 */
// Batch D — type étendu : la query listPublications enrichit chaque row
// avec imageUrl résolu (cf convex/publications.ts). Les composants qui
// consomment ces rows doivent typer avec l'augmentation. Doc<"publications">
// reste la source de vérité pour les champs persistés.
export type PublicationWithImage = Doc<"publications"> & {
  imageUrl?: string | null;
  // Refinement Shorts — listPublications enrichit avec l'ICP résolu.
  icp?: { nom: string; color: string | null } | null;
  // Refactor multi-snapshots — métriques résolues pour la période globale.
  // Optional : Doc<"publications"> brut (sans enrichissement) reste assignable.
  displayMetrics?: DisplayMetrics;
};

export function PublicationDetailDialog({
  publication,
  open,
  onOpenChange,
  onEdit,
}: {
  publication: PublicationWithImage;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onEdit: () => void;
}) {
  if (!isPublished(publication)) {
    return (
      <DraftEditView
        publication={publication}
        open={open}
        onOpenChange={onOpenChange}
      />
    );
  }
  return (
    <PublishedView
      publication={publication}
      open={open}
      onOpenChange={onOpenChange}
      onEdit={onEdit}
    />
  );
}

/** Date courte (UTC) — cohérente avec le message de verrou côté serveur ; MM/JJ en anglais US. */
function frDate(ms: number, locale: string): string {
  const d = new Date(ms);
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  return locale.startsWith("en") ? `${mm}/${dd}/${d.getUTCFullYear()}` : `${dd}/${mm}/${d.getUTCFullYear()}`;
}

/**
 * Contrôles ADMIN d'un post publié — DEUX réglages INDÉPENDANTS (séparation
 * LOT 2), et c'est tout l'objet de ce composant de le rendre évident :
 *
 *   • WARMUP        (éditorial)  → gouverne les VUES PROMO ;
 *   • RÉMUNÉRATION  (financier)  → gouverne la PAIE (fixe + CPM).
 *
 * Le cumul des PALIERS exige les deux (rémunéré ET en promo).
 *
 * L'écran précédent n'affichait que le warmup en annonçant « exclu de la
 * rémunération » — faux dès que `remunere` porte une valeur explicite, puisque
 * celle-ci prime. On basculait un réglage en croyant en changer un autre. D'où
 * l'état EFFECTIF affiché en tête, et une mention par bascule de ce qu'elle
 * change réellement.
 *
 * Les deux partagent le même verrou : figés dès que le cycle du post est payé
 * (garde AUSSI côté serveur, cf setPublicationWarmup / setPublicationRemuneration).
 * Admin-only par construction (surface admin + adminMutation).
 */
function PayFlagsControl({ publication }: { publication: PublicationWithImage }) {
  const showError = useConvexError();
  const tr = useTranslations("admin.common.PayFlagsControl");
  const state = useProjectQuery(api.publications.getPublicationPayFlags, {
    publicationId: publication._id,
  });
  const setWarmup = useProjectMutation(api.publications.setPublicationWarmup);
  const setRemuneration = useProjectMutation(
    api.publications.setPublicationRemuneration,
  );
  const setSparkAd = useProjectMutation(api.publications.setPublicationSparkAd);
  const [saving, setSaving] = useState(false);

  async function run(action: () => Promise<unknown>, ok: string, ko: string) {
    setSaving(true);
    try {
      await action();
      toast.success(ok);
    } catch (e) {
      toast.error(showError(e, ko));
    } finally {
      setSaving(false);
    }
  }

  // Le doc porte déjà isWarmup (affichage immédiat) ; l'état serveur affine le
  // reste (rémunération effective, verrou, rattachement paie) dès qu'il arrive.
  const isWarmup = state?.isWarmup ?? publication.isWarmup === true;
  return (
    <PayFlagsControlView
      isWarmup={isWarmup}
      isRemunerated={state?.isRemunerated ?? !isWarmup}
      diverges={state?.diverges ?? false}
      sparkAd={state?.sparkAd ?? null}
      locked={state?.locked ?? false}
      payLinked={state?.payLinked ?? true}
      cycleStart={state?.cycleStart ?? null}
      cycleEnd={state?.cycleEnd ?? null}
      paidAt={state?.paidAt ?? null}
      pending={state === undefined || saving}
      onWarmupChange={(next) =>
        run(
          () => setWarmup({ publicationId: publication._id, isWarmup: next }),
          next
            ? tr("warmupPosePostRetireDes")
            : tr("warmupRetirePostRecompteEn"),
          tr("impossibleDeModifierLeWarmup"),
        )
      }
      onRemunerationChange={(next) =>
        run(
          () =>
            setRemuneration({ publicationId: publication._id, remunere: next }),
          next
            ? tr("postRemunereRecompteDansLa")
            : tr("remunerationRetireePostSortiDe"),
          tr("impossibleDeModifierLaRemuneration"),
        )
      }
      onSparkAdChange={(day) =>
        run(
          () => setSparkAd({ publicationId: publication._id, day }),
          day === null ? tr("sparkAdRetiree") : tr("sparkAdPosee"),
          tr("impossibleDeModifierLaSparkAd"),
        )
      }
    />
  );
}

/** État « poussé en pub » servi par getPublicationPayFlags (null = organique). */
export interface SparkAdView {
  day: string;
  effect: "frozen" | "pending" | "none";
  frozenViews: number;
  measuredViews: number;
  viewsAfterLaunch: number;
  snapshotAt: number | null;
  postAgeDays: number;
}

export interface PayFlagsView {
  isWarmup: boolean;
  isRemunerated: boolean;
  diverges: boolean;
  sparkAd: SparkAdView | null;
  locked: boolean;
  payLinked: boolean;
  cycleStart: number | null;
  cycleEnd: number | null;
  paidAt: number | null;
  pending: boolean;
  onWarmupChange: (next: boolean) => void;
  onRemunerationChange: (next: boolean) => void;
  /** "YYYY-MM-DD" (heure de Paris) pour poser/déplacer, `null` pour retirer. */
  onSparkAdChange: (day: string | null) => void;
}

/**
 * PRÉSENTATION pure des deux réglages — aucun accès données. Séparée du câblage
 * pour pouvoir en rendre les états (défaut / écart manuel / cycle verrouillé)
 * hors session, et vérifier de visu que l'écran dit bien ce que chaque bascule
 * change (c'était tout le grief : on basculait un réglage en croyant en changer
 * un autre).
 */
export function PayFlagsControlView({
  isWarmup,
  isRemunerated,
  diverges,
  sparkAd,
  locked,
  payLinked,
  cycleStart,
  cycleEnd,
  paidAt,
  pending,
  onWarmupChange,
  onRemunerationChange,
  onSparkAdChange,
}: PayFlagsView) {
  const tr = useTranslations("admin.common.PayFlagsControlView");
  const loc = useIntlLocale();
  const state = { cycleStart, cycleEnd, paidAt };
  return (
    <div className="space-y-2 rounded-md border border-[color:var(--jv-line)] bg-[color:var(--jv-sub)] p-3">
      {/* ── État EFFECTIF en tête : la conclusion, pas les ingrédients ───── */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-[color:var(--jv-tx)]">
          {tr("etatDeCePost")}
        </span>
        <Badge variant={isRemunerated ? "default" : "outline"}>
          {isRemunerated ? tr("paye") : tr("nonPaye")}
        </Badge>
        <Badge variant={isWarmup ? "outline" : "secondary"}>
          {isWarmup ? tr("horsPromoWarmup") : tr("compteEnPromo")}
        </Badge>
        {sparkAd && (
          <Badge
            variant="outline"
            data-testid="spark-ad-badge"
            className="border-[color:color-mix(in_srgb,var(--jv-v-tx)_30%,transparent)] bg-[color:var(--jv-v-bg)] text-[color:var(--jv-v-tx)]"
          >
            <MegaphoneIcon className="size-3" />
            {tr("sparkAdDepuis", { date: dayLabel(sparkAd.day, loc) })}
          </Badge>
        )}
      </div>

      {diverges && (
        <p className="rounded bg-[color:var(--jv-warn-bg)] px-2 py-1.5 text-xs text-[color:var(--jv-warn)]">
          {tr("reglageManuelCePostS")}
        </p>
      )}

      {locked && (
        <p className="rounded bg-[color:var(--jv-sub)] px-2 py-1.5 text-xs font-medium text-[color:var(--jv-tx2)]">
          {tr("cycleDePaie")}
          {state?.cycleStart != null && state?.cycleEnd != null
            ? ` ${tr("cycleRange", { start: frDate(state.cycleStart, loc), end: frDate(state.cycleEnd, loc) })}`
            : ""}{" "}{tr("clos")}
          {state?.paidAt != null ? tr("payeLe", { date: frDate(state.paidAt, loc) }) : ""}{" "}{tr("lesDeuxReglagesSontFiges")}
        </p>
      )}

      {!locked && !payLinked && (
        <p className="text-xs text-[color:var(--jv-tx3)]">
          {tr("postNonRattacheAUne")}
        </p>
      )}

      {/* ── Bascule 1 : WARMUP (éditorial → vues promo) ───────────────────── */}
      <div className="flex items-start justify-between gap-3 border-t border-[color:var(--jv-line)] pt-2">
        <div className="space-y-0.5">
          <div className="flex items-center gap-1.5 text-sm font-medium text-[color:var(--jv-tx)]">
            <FlameIcon className="size-4 text-[color:var(--jv-warn)]" />
            {tr("warmup")}
          </div>
          <p className="text-xs text-[color:var(--jv-tx3)]">
            {tr("leContenuNeMentionnePas")}{" "}
            <strong>{tr("vuesPromo")}</strong>{" "}{tr("etDuCumulDesPaliers")}{" "}
            {diverges ? (
              // La mise en garde ne vaut QUE si un écart manuel a été posé —
              // l'afficher toujours ferait croire que le warmup ne touche jamais
              // la paie, ce qui est faux dans le cas courant.
              <>
                {tr("laRemunerationEtantRegleeA")}{" "}<strong>{tr("pas")}</strong>{" "}{tr("laPaie")}
              </>
            ) : (
              <>{tr("sansReglageManuelCiDessous")}</>
            )}
          </p>
        </div>
        <Switch
          checked={isWarmup}
          disabled={locked || pending}
          onCheckedChange={onWarmupChange}
          aria-label={tr("marquerCePostCommeWarmup")}
        />
      </div>

      {/* ── Bascule 2 : RÉMUNÉRATION (financier → paie) ───────────────────── */}
      <div className="flex items-start justify-between gap-3 border-t border-[color:var(--jv-line)] pt-2">
        <div className="space-y-0.5">
          <div className="flex items-center gap-1.5 text-sm font-medium text-[color:var(--jv-tx)]">
            <CoinsIcon className="size-4 text-[color:var(--jv-pos)]" />
            {tr("remunere")}
          </div>
          <p className="text-xs text-[color:var(--jv-tx3)]">
            {tr("cePostCompteDansLa")}{" "}<strong>{tr("paie")}</strong>{" "}{tr("deLaCreatriceFixeEt")}
          </p>
        </div>
        <Switch
          checked={isRemunerated}
          disabled={locked || pending}
          onCheckedChange={onRemunerationChange}
          aria-label={tr("marquerCePostCommeRemunere")}
        />
      </div>

      {/* ── Réglage 3 : POUSSÉ EN PUB (spark ad → gel de l'assiette) ──────── */}
      <SparkAdRow
        sparkAd={sparkAd}
        disabled={locked || pending}
        onChange={onSparkAdChange}
      />
    </div>
  );
}

/** "YYYY-MM-DD" → JJ/MM/AAAA (MM/JJ en anglais US), sans passer par un fuseau. */
function dayLabel(day: string, locale: string): string {
  const [y, m, d] = day.split("-");
  return locale.startsWith("en") ? `${m}/${d}/${y}` : `${d}/${m}/${y}`;
}

/** Aujourd'hui à Paris, forme "YYYY-MM-DD" (défaut du sélecteur de date). */
function parisToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(new Date());
}

/**
 * Ligne « Poussé en pub ». Trois lectures possibles, et l'écran dit laquelle :
 * gel effectif (chiffres), lancement à venir, ou date SANS EFFET sur la paie
 * (post déjà au-delà de J+30) — on ne laisse jamais croire à une protection.
 */
function SparkAdRow({
  sparkAd,
  disabled,
  onChange,
}: {
  sparkAd: SparkAdView | null;
  disabled: boolean;
  onChange: (day: string | null) => void;
}) {
  const tr = useTranslations("admin.common.PayFlagsControlView");
  const loc = useIntlLocale();
  const [day, setDay] = useState<string>(sparkAd?.day ?? parisToday());
  const [editing, setEditing] = useState(false);
  const n = (v: number) => v.toLocaleString(loc);
  const showForm = sparkAd === null || editing;
  return (
    <div
      className="space-y-2 border-t border-[color:var(--jv-line)] pt-2"
      data-testid="spark-ad-row"
    >
      <div className="flex items-center gap-1.5 text-sm font-medium text-[color:var(--jv-tx)]">
        <MegaphoneIcon className="size-4 text-[color:var(--jv-v-tx)]" />
        {tr("sparkAdTitre")}
      </div>
      {sparkAd === null && (
        <p className="text-xs text-[color:var(--jv-tx3)]">{tr("sparkAdExplication")}</p>
      )}

      {sparkAd?.effect === "frozen" && (
        <>
          <p className="text-xs text-[color:var(--jv-tx3)]">
            {sparkAd.snapshotAt !== null
              ? tr("sparkAdReleveRetenu", {
                  date: new Intl.DateTimeFormat(loc, {
                    timeZone: "Europe/Paris",
                    day: "2-digit",
                    month: "2-digit",
                    hour: "2-digit",
                    minute: "2-digit",
                  }).format(new Date(sparkAd.snapshotAt)),
                })
              : tr("sparkAdAucunReleve")}
          </p>
          <div className="grid grid-cols-3 gap-2">
            {[
              [tr("sparkAdVuesPayees"), sparkAd.frozenViews, "spark-ad-frozen"],
              [tr("sparkAdVuesActuelles"), sparkAd.measuredViews, "spark-ad-measured"],
              [tr("sparkAdHorsPaie"), sparkAd.viewsAfterLaunch, "spark-ad-after"],
            ].map(([label, value, id]) => (
              <div key={id as string} className="rounded bg-[color:var(--jv-card-solid)] px-2 py-1.5">
                <p className="text-[0.7rem] text-[color:var(--jv-tx3)]">{label}</p>
                <p className="text-sm font-semibold tabular-nums text-[color:var(--jv-tx)]" data-testid={id as string}>
                  {n(value as number)}
                </p>
              </div>
            ))}
          </div>
        </>
      )}
      {sparkAd?.effect === "pending" && (
        <p className="text-xs text-[color:var(--jv-tx3)]">
          {tr("sparkAdAVenir", { date: dayLabel(sparkAd.day, loc) })}
        </p>
      )}
      {sparkAd?.effect === "none" && (
        <p
          className="rounded bg-[color:var(--jv-sub)] px-2 py-1.5 text-xs text-[color:var(--jv-tx2)]"
          data-testid="spark-ad-no-effect"
        >
          {tr("sparkAdSansEffet", { jours: sparkAd.postAgeDays })}
        </p>
      )}

      {showForm ? (
        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="date"
            value={day}
            onChange={(e) => setDay(e.target.value)}
            className="h-8 w-40"
            aria-label={tr("sparkAdDateLabel")}
            disabled={disabled}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={disabled || day === ""}
            onClick={() => {
              onChange(day);
              setEditing(false);
            }}
          >
            {tr("sparkAdGeler")}
          </Button>
          {editing && (
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
              {tr("sparkAdAnnuler")}
            </Button>
          )}
        </div>
      ) : (
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => {
              setDay(sparkAd!.day);
              setEditing(true);
            }}
          >
            {tr("sparkAdChangerDate")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled}
            onClick={() => onChange(null)}
          >
            {tr("sparkAdRetirer")}
          </Button>
        </div>
      )}
    </div>
  );
}

// ─── Mode publié : lecture seule (comportement existant) ───────────────────

function PublishedView({
  publication,
  open,
  onOpenChange,
  onEdit,
}: {
  publication: PublicationWithImage;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onEdit: () => void;
}) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.common.PublishedView");
  // Batch 2 Modif 4c — coercion mediaType pour le rendu conditionnel.
  // Batch D — branche screenrecorder ajoutée : titre + image en plus.
  // Pour les métriques, ScreenRecorder partage le shape Short
  // (likes/subsGained, pas de saveRate/verdict).
  const mediaType = getMediaType(publication);
  const isShort = mediaType === "short";
  const isScreenRecorder = mediaType === "screenrecorder";
  const isVideoFormat = isShort || isScreenRecorder;
  // Modification du compte post-publication (1 seule fois) — sub-dialog
  // imbriqué (cohérent pattern FolderEditDialog/PersonneEditDialog inline).
  const [accountEditOpen, setAccountEditOpen] = useState(false);
  // Rejeu depuis le détail d'une publication (posts issus d'un script uniquement).
  const [replayOpen, setReplayOpen] = useState(false);
  // Refactor multi-snapshots — métriques affichées = displayMetrics résolu
  // pour la période globale (snapshotAge), porté par la row listPublications.
  const dm = publication.displayMetrics;
  const vues = dm?.vues ?? null;
  const saveRate = calculateSaveRate(dm?.saves ?? null, vues);
  const verdict = calculateVerdict(saveRate);
  const auditConv = calculateAuditConversion(publication.commentsAudit, vues);
  // Snapshots pour la liste + le graphe d'évolution (query dédupliquée avec
  // MetricChart single_publication ci-dessous).
  const snaps = useProjectQuery(api.metricSnapshots.listSnapshotsByPublication, {
    publicationId: publication._id,
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[80vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-3">
            <span>
              {getPublicationIdLabel(mediaType)}{" "}
              <span className="font-mono">{publication.carouselId}</span>
            </span>
            <PlatformBadge plateforme={publication.plateforme} />
            {publication.isWarmup === true && <PostWarmupBadge />}
          </DialogTitle>
          {publication.scriptCombo && (
            <Button
              variant="outline"
              size="sm"
              className="mt-1 w-fit gap-1.5"
              onClick={() => setReplayOpen(true)}
            >
              <RepeatIcon className="size-4" />
              {tr("rejouerCeScript")}
            </Button>
          )}
        </DialogHeader>

        {/* Rejeu : modale d'assignation pré-remplie avec le combo de CE post. */}
        <ReplayScriptLauncher
          source={replayOpen ? { publicationId: publication._id } : null}
          onClose={() => setReplayOpen(false)}
        />

        <div className="space-y-4">
          {/*
            Nettoyage vue publiée : le bloc Hook a été retiré (hookText est
            requis au schéma, donc toujours rendu = bruit ici). Le hook reste
            visible dans la colonne Hook du tracker et éditable sur un draft
            (DraftEditView) ; la donnée est inchangée.
          */}
          <div className="rounded-md border border-[color:color-mix(in_srgb,var(--jv-pos)_35%,transparent)] bg-[color:var(--jv-pos-bg)] p-3">
            <div className="text-xs font-medium text-[color:var(--jv-pos)]">
              {tr("lienDePublication")}
            </div>
            <a
              href={publication.postUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-1 inline-flex items-center gap-1.5 text-sm font-medium text-[color:var(--jv-pos)] underline-offset-2 hover:underline"
            >
              <span className="break-all">{publication.postUrl}</span>
              <ExternalLinkIcon className="size-3.5 shrink-0" />
            </a>
            {publication.plateforme === "YouTube" &&
              publication.lastYouTubeSyncAt !== undefined && (
                <p className="mt-2 flex items-center gap-1.5 text-xs text-[color:var(--jv-pos)]">
                  <RefreshCwIcon className="size-3 shrink-0" />
                  {tr("vuesSynchroniseesAutoDernierReleve", { date: formatDate(publication.lastYouTubeSyncAt, loc) })}
                </p>
              )}
          </div>

          <PayFlagsControl publication={publication} />

          {/* Batch D — Section ScreenRecorder : image preview large +
              titre. Affiché uniquement pour ce mediaType (carousel/short
              n'ont ni titre ni image). L'image est cliquable pour ouvrir
              la URL Convex en plein écran (target=_blank). */}
          {isScreenRecorder && publication.imageUrl && (
            <div className="space-y-2">
              <div className="text-xs font-medium text-[color:var(--jv-tx3)]">{tr("image")}</div>
              <a
                href={publication.imageUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="block max-w-md overflow-hidden rounded-md border border-[color:var(--jv-line)] hover:opacity-90"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={publication.imageUrl}
                  alt={publication.titre ?? tr("screenrecorderImage")}
                  className="aspect-video w-full object-cover"
                />
              </a>
            </div>
          )}
          {isScreenRecorder && publication.titre && (
            <div>
              <div className="text-xs font-medium text-[color:var(--jv-tx3)]">{tr("titre")}</div>
              <p className="mt-1 text-base font-semibold text-[color:var(--jv-tx)]">
                {publication.titre}
              </p>
            </div>
          )}

          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            {/*
              Carrousel → Format + Langue. SR : Appareil + Repackaging. Short :
              ICP ciblé. P10 — mécanique/niveau/angle tonal (outillage éditorial
              interne) retirés de l'affichage ; champs conservés en base.
            */}
            {!isVideoFormat && (
              <>
                <Field label={tr("format")}>{publication.format}</Field>
                <Field label={tr("langue")}>{publication.langue}</Field>
              </>
            )}
            {/* Nettoyage : Source (+ badge « ⚠ Sans source ») et ICP ciblé
                retirés — tous deux restent affichés dans les colonnes Source
                et ICP du tracker, filtrables, et éditables sur un draft. */}
            {isShort && <Field label={tr("langue")}>{publication.langue}</Field>}
            {isScreenRecorder && publication.recordingDevice && (
              <Field label={tr("appareil")}>
                <RecordingDeviceInlineBadge
                  device={publication.recordingDevice}
                />
              </Field>
            )}
            {isScreenRecorder && publication.isRepackaging !== undefined && (
              <Field label={tr("type")}>
                {publication.isRepackaging === true ? (
                  <Badge className="border-[color:color-mix(in_srgb,var(--jv-pos)_35%,transparent)] bg-[color:var(--jv-pos-bg)] text-[color:var(--jv-pos)]">
                    {tr("repackagingRepackit")}
                  </Badge>
                ) : (
                  <Badge variant="outline" className="text-[color:var(--jv-tx2)]">
                    {tr("autreCapture")}
                  </Badge>
                )}
              </Field>
            )}
            <Field label={tr("compte")}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 font-mono text-xs break-all">{publication.compte}</span>
                {publication.accountModified ? (
                  <Badge variant="outline" className="text-[color:var(--jv-tx3)]">
                    {tr("modifie")}
                  </Badge>
                ) : (
                  <Button
                    variant="ghost"
                    size="xs"
                    className="h-6 gap-1 px-1.5 text-[color:var(--jv-tx3)] hover:text-[color:var(--jv-tx)]"
                    onClick={() => setAccountEditOpen(true)}
                  >
                    <PencilIcon className="size-3" />
                    {tr("modifier")}
                  </Button>
                )}
              </div>
            </Field>
            <Field label={tr("datePubli")}>
              {new Date(publication.datePubli).toLocaleDateString(loc, {
                day: "2-digit",
                month: "long",
                year: "numeric",
              })}
            </Field>
            {/* Nb slides : CARROUSEL uniquement, et seulement s'il a une
                valeur. La notion n'existe pas pour un Short/SR (le champ
                affichait un "—" permanent) ; une publication matérialisée
                depuis un assignment (P8) n'a pas de slides non plus → masqué
                plutôt qu'un tiret. */}
            {!isVideoFormat && publication.nbSlides !== undefined && (
              <Field label={tr("nbSlides")}>{publication.nbSlides}</Field>
            )}
          </div>

          {/*
            Batch 2 Modif 4c — script (Short/SR) ou liste de slides (Carousel).
            Le script préserve les sauts de ligne via whitespace-pre-wrap.
            Nettoyage : le bloc Script n'est rendu QUE s'il y a un script — il
            affichait « (vide) » sur la plupart des posts publiés. Un script
            réellement saisi reste utile à la relecture, d'où le masquage
            conditionnel plutôt qu'une suppression.
          */}
          {isVideoFormat && publication.script && (
            <div>
              <div className="mb-2 text-xs font-medium text-[color:var(--jv-tx3)]">
                {tr("script")}
              </div>
              <div className="whitespace-pre-wrap rounded-md border border-[color:var(--jv-line)] bg-[color:var(--jv-card-solid)] p-3 text-sm text-[color:var(--jv-tx2)]">
                {publication.script}
              </div>
            </div>
          )}
          {!isVideoFormat && (
            <div>
              <div className="mb-2 text-xs font-medium text-[color:var(--jv-tx3)]">
                {tr("slides", { count: (publication.slides ?? []).length })}
              </div>
              <ol className="space-y-2">
                {(publication.slides ?? []).map((s) => (
                  <li
                    key={s.position}
                    className="flex gap-3 rounded-md border border-[color:var(--jv-line)] bg-[color:var(--jv-card-solid)] p-2 text-sm"
                  >
                    <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-[color:var(--jv-sub)] font-mono text-xs font-medium text-[color:var(--jv-tx2)]">
                      {s.position}
                    </span>
                    <span className="whitespace-pre-wrap text-[color:var(--jv-tx2)]">
                      {s.texte || (
                        <em className="text-[color:var(--jv-tx3)]">{tr("vide")}</em>
                      )}
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          )}

          <div>
            <div className="mb-2 flex flex-wrap items-center gap-2 text-xs font-medium text-[color:var(--jv-tx3)]">
              {tr("metriques")}
              {dm?.snapshotUsed ? (
                <Badge variant="outline" className="font-mono text-[10px]">
                  {tr("snapshotDay", { days: dm.snapshotUsed.daysSincePublication })}
                  {!dm.matchExact && " ≈"}
                </Badge>
              ) : (
                <span className="text-[color:var(--jv-tx3)]">{tr("aucunSnapshot")}</span>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3 rounded-md border border-[color:var(--jv-line)] bg-[color:var(--jv-card-solid)] p-3 text-sm sm:grid-cols-4">
              <Field label={tr("vues")}>{formatNumber(vues, loc)}</Field>
              {isVideoFormat ? (
                <>
                  <Field label={tr("likes")}>
                    {formatNumber(dm?.likes ?? null, loc)}
                  </Field>
                  <Field label={tr("subsGagnes")}>
                    {formatNumber(dm?.subsGained ?? null, loc)}
                  </Field>
                </>
              ) : (
                <Field label={tr("saves")}>{formatNumber(dm?.saves ?? null, loc)}</Field>
              )}
              <Field label={tr("commentsTotal")}>
                {formatNumber(dm?.comments ?? null, loc)}
              </Field>
              <Field label={tr("commentsAudit")}>
                {publication.plateforme === "Instagram" ? (
                  formatNumber(publication.commentsAudit, loc)
                ) : (
                  <span className="text-[color:var(--jv-tx3)]">n/a</span>
                )}
              </Field>
              <Field label={tr("profileVisits")}>
                {formatNumber(publication.profileVisits, loc)}
              </Field>
            </div>
          </div>

          {/* Liste des snapshots (lecture seule) — l'édition se fait via le
              dialog « Modifier les stats ». */}
          <div>
            <div className="mb-2 text-xs font-medium text-[color:var(--jv-tx3)]">
              {tr("snapshots", { value: snaps?.length ?? 0 })}
            </div>
            {snaps === undefined ? (
              <Skeleton className="h-12 w-full" />
            ) : snaps.length === 0 ? (
              <p className="rounded-md border border-dashed border-[color:var(--jv-line)] px-3 py-4 text-center text-xs text-[color:var(--jv-tx3)]">
                {tr("aucunSnapshotAjouteDesMesures")}
              </p>
            ) : (
              <ul className="space-y-1.5">
                {snaps.map((s) => (
                  <li
                    key={s._id}
                    className="flex items-center gap-3 rounded-md border border-[color:var(--jv-line)] bg-[color:var(--jv-card-solid)] px-3 py-1.5 text-xs"
                  >
                    <Badge variant="outline" className="shrink-0 font-mono">
                      J+{s.daysSincePublication}
                    </Badge>
                    <span className="shrink-0 text-[color:var(--jv-tx3)]">
                      {formatDate(s.capturedAt, loc)}
                    </span>
                    <span className="flex-1 truncate text-[color:var(--jv-tx2)]">
                      {tr("vuesLikes", { count: formatNumber(s.vues, loc), count2: formatNumber(s.likes, loc) })}
                      {s.saves != null && ` ${tr("saves2", { count: formatNumber(s.saves, loc) })}`}
                      {s.subsGained != null &&
                        ` ${tr("subs", { count: formatNumber(s.subsGained, loc) })}`}
                      {s.comments != null &&
                        ` ${tr("comm", { count: formatNumber(s.comments, loc) })}`}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Évolution (mode single_publication) — affichée dès 2 snapshots. */}
          {snaps && snaps.length >= 2 && (
            <MetricChart
              mode="single_publication"
              publicationId={publication._id}
              mediaType={mediaType}
            />
          )}

          {/*
            Batch 2 Modif 4c — Save rate et Verdict masqués en mode short
            (saveRate non calculé, verdict non applicable). Conv. AUDIT
            reste Instagram-only (peut donc apparaître pour un Reel court
            futur). Si en short toutes les sub-stats sont absentes, on ne
            rend pas la section pour éviter une boîte vide.
          */}
          {(!isVideoFormat || publication.plateforme === "Instagram") && (
            <div>
              <div className="mb-2 text-xs font-medium text-[color:var(--jv-tx3)]">
                {tr("statsCalculees")}
              </div>
              <div className="flex flex-wrap items-center gap-4 rounded-md border border-[color:var(--jv-line)] bg-[color:var(--jv-sub)] p-3 text-sm">
                {!isVideoFormat && (
                  <div>
                    <span className="text-[color:var(--jv-tx3)]">{tr("saveRate")}</span>{" "}
                    <span className="font-semibold">
                      {formatPercent(saveRate, undefined, loc)}
                    </span>
                  </div>
                )}
                {publication.plateforme === "Instagram" && (
                  <div>
                    <span className="text-[color:var(--jv-tx3)]">{tr("convAudit")}</span>{" "}
                    <span className="font-semibold">
                      {formatPercent(auditConv, 3, loc)}
                    </span>
                  </div>
                )}
                {!isVideoFormat && (
                  <div className="flex items-center gap-2">
                    <span className="text-[color:var(--jv-tx3)]">{tr("verdict")}</span>
                    <VerdictBadge verdict={verdict} />
                  </div>
                )}
              </div>
            </div>
          )}

          {publication.notes && (
            <div>
              <div className="mb-1 text-xs font-medium text-[color:var(--jv-tx3)]">
                {tr("notes")}
              </div>
              <p className="rounded-md border border-[color:var(--jv-line)] bg-[color:var(--jv-card-solid)] p-3 text-sm text-[color:var(--jv-tx2)]">
                {publication.notes}
              </p>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tr("fermer")}
          </Button>
          <Button onClick={onEdit}>{tr("modifierLesStats")}</Button>
        </DialogFooter>

        <AccountEditSubDialog
          open={accountEditOpen}
          onOpenChange={setAccountEditOpen}
          publication={publication}
        />
      </DialogContent>
    </Dialog>
  );
}

/**
 * Sub-dialog imbriqué — modification UNIQUE du compte d'une publication
 * publiée. Select compte filtré par la plateforme de la pub (le serveur
 * revalide la compatibilité). Avertissement explicite "unique et définitif".
 */
function AccountEditSubDialog({
  open,
  onOpenChange,
  publication,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  publication: PublicationWithImage;
}) {
  const showError = useConvexError();
  const tr = useTranslations("admin.common.AccountEditSubDialog");
  const [newCompte, setNewCompte] = useState(publication.compte);
  const [submitting, setSubmitting] = useState(false);
  const comptesData = useProjectQuery(api.comptes.listComptesChoix, { actifOnly: true });
  const filtered = useMemo(
    () =>
      (comptesData ?? []).filter(
        (c) => c.plateforme === publication.plateforme,
      ),
    [comptesData, publication.plateforme],
  );
  const updateAccount = useProjectMutation(api.publications.updatePublishedAccount);

  async function confirm() {
    if (newCompte === publication.compte) {
      onOpenChange(false);
      return;
    }
    setSubmitting(true);
    try {
      await updateAccount({ id: publication._id, newCompte });
      toast.success(tr("compteDePublicationModifie"));
      onOpenChange(false);
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{tr("modifierLeCompteDePublication")}</DialogTitle>
          <DialogDescription className="text-[color:var(--jv-warn)]">
            {tr("cetteModificationEstUniqueEt")}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label>{tr("compte", { plateforme: publication.plateforme })}</Label>
          {comptesData === undefined ? (
            <div className="h-9 animate-pulse rounded-md bg-[color:var(--jv-sub)]" />
          ) : filtered.length === 0 ? (
            <p className="rounded-md border border-[color:color-mix(in_srgb,var(--jv-warn)_35%,transparent)] bg-[color:var(--jv-warn-bg)] p-2 text-xs text-[color:var(--jv-warn)]">
              {tr("aucunCompteActifSur", { plateforme: publication.plateforme })}
            </p>
          ) : (
            <Select
              value={newCompte}
              onValueChange={(v) => v !== null && setNewCompte(v)}
            >
              <SelectTrigger>
                <SelectValue>{newCompte}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {filtered.map((c) => (
                  <SelectItem key={c._id} value={c.handle}>
                    <span className="font-mono">{c.handle}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={submitting}
          >
            {tr("annuler")}
          </Button>
          <Button
            onClick={confirm}
            disabled={submitting || filtered.length === 0}
          >
            {submitting && <Loader2Icon className="mr-2 size-4 animate-spin" />}
            {tr("confirmer")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Mode draft : édition au niveau carrousel ──────────────────────────────

function DraftEditView({
  publication,
  open,
  onOpenChange,
}: {
  publication: PublicationWithImage;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const showError = useConvexError();
  const loc = useIntlLocale();
  const tr = useTranslations("admin.common.DraftEditView");
  // Batch 2 Modif 4c — coercion mediaType pour brancher slides ↔ script.
  // Le mediaType d'un draft ne change pas (cf décision 8 : pas de switch
  // de format après création), donc on le calcule au mount et on garde.
  // Batch D — branche screenrecorder ajoutée : titre + image éditables.
  const mediaType = getMediaType(publication);
  const isShort = mediaType === "short";
  const isScreenRecorder = mediaType === "screenrecorder";
  const isVideoFormat = isShort || isScreenRecorder;

  // État form local — initialisé depuis publication. Le parent (tracker) passe
  // key={viewingPub._id} sur le dialog, donc le composant remonte quand on
  // ouvre une autre publication → useState ré-init naturellement, pas besoin
  // d'un useEffect de synchronisation.
  const [slides, setSlides] = useState(publication.slides ?? []);
  const [script, setScript] = useState(publication.script ?? "");
  // Refinement Shorts — ICP éditable (required pour Short à l'enregistrement).
  const [icpId, setIcpId] = useState<Id<"icps"> | null>(
    publication.icpId ?? null,
  );
  // Anti-shadowban — sourceId éditable (required pour Short, validé serveur).
  const [sourceId, setSourceId] = useState(publication.sourceId ?? "");
  const [titre, setTitre] = useState(publication.titre ?? "");
  // image: storageId (null = supprimée, undefined = non touchée).
  const [image, setImage] = useState<Id<"_storage"> | null | undefined>(
    publication.image ?? null,
  );
  // Refinement SR — recordingDevice + isRepackaging éditables au niveau
  // draft. Init depuis publication (peuvent être undefined pour SR
  // pré-Refinement créés en Batch D). Validation au save uniquement pour
  // SR ; pour carousel/short, ces states existent mais sont ignorés au
  // patch.
  const [recordingDevice, setRecordingDevice] = useState<
    RecordingDevice | undefined
  >(publication.recordingDevice);
  const [isRepackaging, setIsRepackaging] = useState<boolean | undefined>(
    publication.isRepackaging,
  );
  const [datePubli, setDatePubli] = useState<Date>(
    new Date(publication.datePubli),
  );
  const [compte, setCompte] = useState(publication.compte);
  const [plateforme, setPlateforme] = useState<Plateforme>(
    publication.plateforme,
  );
  const [postUrl, setPostUrl] = useState(publication.postUrl ?? "");
  const [submitting, setSubmitting] = useState(false);

  const comptesData = useProjectQuery(api.comptes.listComptesChoix, { actifOnly: true });
  const filteredComptes = useMemo(
    () => comptesData?.filter((c) => c.plateforme === plateforme) ?? [],
    [comptesData, plateforme],
  );

  // Reset du compte synchrone à un changement de plateforme. Pris en charge
  // dans le handler du Select pour éviter un useEffect setState (rule
  // react-hooks/set-state-in-effect).
  function handlePlateformeChange(next: Plateforme) {
    setPlateforme(next);
    if (!comptesData) return;
    const stillValid = comptesData.some(
      (c) => c.handle === compte && c.plateforme === next,
    );
    if (!stillValid) {
      const firstMatch = comptesData.find((c) => c.plateforme === next);
      setCompte(firstMatch?.handle ?? "");
    }
  }

  const updateDraft = useProjectMutation(api.publications.updateDraft);
  const updateMetrics = useProjectMutation(api.publications.updateMetrics);

  async function handleSave() {
    if (!compte) {
      toast.error(tr("compteRequis"));
      return;
    }
    // Refinement Shorts — script optionnel désormais (saisissable plus
    // tard) ; en revanche l'ICP ciblé est requis, y compris en édition
    // rétroactive d'un Short pré-existant.
    if (isShort && icpId === null) {
      toast.error(tr("icpRequisPourLeShort"));
      return;
    }
    // Anti-shadowban — sourceId requis pour un Short (y compris backfill draft).
    if (isShort && !sourceId.trim()) {
      toast.error(tr("sourceRequisePourLeShort"));
      return;
    }
    // Batch D + Refinement SR — ScreenRecorder : titre 3-200 + image +
    // recordingDevice + isRepackaging requis.
    if (isScreenRecorder) {
      const t = titre.trim();
      if (t.length < 3 || t.length > 200) {
        toast.error(tr("titreRequis3200Caracteres"));
        return;
      }
      if (image === null || image === undefined) {
        toast.error(tr("imageRequisePourScreenrecorder"));
        return;
      }
      if (recordingDevice === undefined) {
        toast.error(tr("appareilDEnregistrementRequis"));
        return;
      }
      if (isRepackaging === undefined) {
        toast.error(tr("indiqueSiCEstUn"));
        return;
      }
    }
    // Si comptesData est encore en cours de chargement (Convex query non
    // résolue), on saute la validation côté client. La validation côté serveur
    // dans updateDraft attrape toute incohérence et throw avec un message clair.
    if (comptesData !== undefined) {
      const compteValid = filteredComptes.find((c) => c.handle === compte);
      if (!compteValid) {
        toast.error(tr("leCompteNExistePas", { compte: compte, plateforme: plateforme }));
        return;
      }
    }

    setSubmitting(true);
    try {
      // 1. Champs partagés au niveau carrousel (toutes les rows du carouselId).
      // Batch 2 Modif 4c — patch slides ou script selon mediaType. Les 2
      // sont déjà des champs optionnels du patch (cf updateDraft serveur
      // étendu Batch 1). On envoie uniquement le pertinent pour minimiser
      // les patches DB.
      // Patch shape selon mediaType :
      //   - carousel : slides
      //   - short : script
      //   - screenrecorder : script + titre + image
      const patchPayload = isScreenRecorder
        ? {
            script: script.trim(),
            titre: titre.trim(),
            // image: undefined = ne pas toucher ; null = supprimer la
            // référence storage (pas de cascade sur le blob — TD-011).
            image: image === undefined ? undefined : image,
            // Refinement SR — patcher recordingDevice + isRepackaging si
            // changés. Toujours définis ici (validation au-dessus).
            recordingDevice,
            isRepackaging,
            datePubli: datePubli.getTime(),
            compte,
            plateforme,
          }
        : isShort
          ? {
              script: script.trim(),
              icpId,
              datePubli: datePubli.getTime(),
              compte,
              plateforme,
            }
          : {
              slides,
              datePubli: datePubli.getTime(),
              compte,
              plateforme,
            };
      await updateDraft({
        carouselId: publication.carouselId,
        patch: patchPayload,
        // Anti-shadowban — sourceId au niveau top (couplé à la validation
        // serveur). Short uniquement ; non touché pour carousel/SR.
        sourceId: isShort ? sourceId.trim() : undefined,
      });

      // 2. Lien de publication = per-row (chaque plateforme a son propre lien).
      // On le route via updateMetrics qui patch uniquement cette row.
      const trimmedUrl = postUrl.trim();
      if (trimmedUrl !== (publication.postUrl ?? "")) {
        await updateMetrics({
          id: publication._id,
          postUrl: trimmedUrl,
        });
      }

      toast.success(tr("brouillonEnregistre"));
      onOpenChange(false);
    } catch (e) {
      toast.error(showError(e, tr("erreurLorsDeLEdition")));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[80vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-3">
            <span className="font-mono">{publication.carouselId}</span>
            <Badge className="border-[color:color-mix(in_srgb,var(--jv-warn)_35%,transparent)] bg-[color:var(--jv-warn-bg)] text-[color:var(--jv-warn)]">
              {tr("aVenir")}
            </Badge>
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div className="rounded-md border border-[color:var(--jv-line)] bg-[color:var(--jv-sub)] p-3">
            <div className="text-xs font-medium text-[color:var(--jv-tx3)]">
              {tr("hookNonEditable")}
            </div>
            <p className="mt-1 text-sm font-medium text-[color:var(--jv-tx)]">
              {publication.hookText}
            </p>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>{tr("plateforme")}</Label>
              <Select
                value={plateforme}
                onValueChange={(v) =>
                  v !== null && handlePlateformeChange(v as Plateforme)
                }
              >
                <SelectTrigger>
                  <SelectValue>
                    <PlatformLabel plateforme={plateforme} />
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {ALL_PLATFORMS.map((p) => (
                    <SelectItem key={p} value={p}>
                      <PlatformLabel plateforme={p} />
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>{tr("compte")}</Label>
              {comptesData === undefined ? (
                <div className="h-9 animate-pulse rounded-md bg-[color:var(--jv-sub)]" />
              ) : filteredComptes.length === 0 ? (
                <p className="rounded-md border border-[color:color-mix(in_srgb,var(--jv-warn)_35%,transparent)] bg-[color:var(--jv-warn-bg)] p-2 text-xs text-[color:var(--jv-warn)]">
                  {tr("aucunCompteActifSur", { plateforme: plateforme })}
                </p>
              ) : (
                <Select
                  value={compte}
                  onValueChange={(v) => v !== null && setCompte(v)}
                >
                  <SelectTrigger>
                    <SelectValue>{compte}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {filteredComptes.map((c) => (
                      <SelectItem key={c._id} value={c.handle}>
                        <span className="font-mono">{c.handle}</span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label>{tr("dateDePublicationPrevue")}</Label>
              <Popover>
                <PopoverTrigger
                  render={
                    <Button
                      variant="outline"
                      className="w-full justify-start text-left font-normal"
                    >
                      <CalendarIcon className="mr-2 size-4" />
                      {datePubli.toLocaleDateString(loc, {
                        day: "2-digit",
                        month: "long",
                        year: "numeric",
                      })}
                    </Button>
                  }
                />
                <PopoverContent className="w-auto p-0">
                  <Calendar
                    mode="single"
                    selected={datePubli}
                    onSelect={(d) => d && setDatePubli(d)}
                    locale={dateFnsLocale(loc)}
                    weekStartsOn={1}
                  />
                </PopoverContent>
              </Popover>
            </div>
          </div>

          {/*
            Batch 2 Modif 4c — édition script (Short/SR) ou liste de slides
            (Carousel). Le script est édité dans un seul Textarea long
            (rows=12 pour donner de la place à un texte vidéo continu).
            Batch D — pour ScreenRecorder, on ajoute Titre + ImageUploader
            au-dessus du script.
          */}
          {isScreenRecorder && (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="edit-titre">{tr("titre")}</Label>
                <Input
                  id="edit-titre"
                  value={titre}
                  onChange={(e) => setTitre(e.target.value)}
                  placeholder={tr("titreDuScreenrecorder3200")}
                  maxLength={200}
                />
              </div>
              <div className="space-y-1.5">
                <Label>{tr("image")}</Label>
                <ImageUploader
                  value={image ?? null}
                  imageUrl={publication.imageUrl ?? null}
                  onChange={(storageId) => setImage(storageId)}
                />
              </div>
              {/*
                Refinement SR — édition de l'Appareil + Type. 2 grids
                radio identiques à StepContenu.tsx du modal nouveau.
              */}
              <div className="space-y-1.5">
                <Label>{tr("appareilDEnregistrement")}</Label>
                <div className="grid grid-cols-2 gap-3">
                  {RECORDING_DEVICES.map((device) => {
                    const Icon = RECORDING_DEVICE_ICONS[device];
                    const selected = recordingDevice === device;
                    return (
                      <button
                        key={device}
                        type="button"
                        onClick={() =>
                          setRecordingDevice(device as RecordingDevice)
                        }
                        className={cn(
                          "flex flex-col items-center gap-2 rounded-lg border p-3 text-sm transition-colors",
                          selected
                            ? "border-[color:var(--jv-tx)] bg-[color:var(--jv-sub)] text-[color:var(--jv-tx)]"
                            : "border-[color:var(--jv-line)] bg-[color:var(--jv-card-solid)] text-[color:var(--jv-tx2)] hover:border-[color:var(--jv-line)]",
                        )}
                        aria-pressed={selected}
                      >
                        <Icon className="size-5" />
                        <span className="font-medium">
                          {RECORDING_DEVICE_LABELS[device]}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="space-y-1.5">
                <Label>{tr("typeDeCapture")}</Label>
                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setIsRepackaging(true)}
                    className={cn(
                      "rounded-lg border p-3 text-left text-sm transition-colors",
                      isRepackaging === true
                        ? "border-[color:color-mix(in_srgb,var(--jv-pos)_35%,transparent)] bg-[color:var(--jv-pos-bg)] text-[color:var(--jv-pos)]"
                        : "border-[color:var(--jv-line)] bg-[color:var(--jv-card-solid)] text-[color:var(--jv-tx2)] hover:border-[color:var(--jv-line)]",
                    )}
                    aria-pressed={isRepackaging === true}
                  >
                    <div className="font-medium">{tr("repackagingRepackit")}</div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsRepackaging(false)}
                    className={cn(
                      "rounded-lg border p-3 text-left text-sm transition-colors",
                      isRepackaging === false
                        ? "border-[color:var(--jv-tx3)] bg-[color:var(--jv-sub)] text-[color:var(--jv-tx)]"
                        : "border-[color:var(--jv-line)] bg-[color:var(--jv-card-solid)] text-[color:var(--jv-tx2)] hover:border-[color:var(--jv-line)]",
                    )}
                    aria-pressed={isRepackaging === false}
                  >
                    <div className="font-medium">{tr("autreCapture")}</div>
                  </button>
                </div>
              </div>
            </div>
          )}
          {isShort && (
            <div className="space-y-1.5">
              <Label>{tr("sourceNomDeFichierDrive")}</Label>
              <SourceIdCombobox
                value={sourceId}
                onChange={setSourceId}
                required
              />
              <p className="text-xs text-[color:var(--jv-tx3)]">
                {tr("requisAntiDoublonParPlateforme")}
              </p>
            </div>
          )}
          {isShort && (
            <div className="space-y-1.5">
              <Label>{tr("icpCible")}</Label>
              <IcpCombobox value={icpId} onChange={setIcpId} required />
              <p className="text-xs text-[color:var(--jv-tx3)]">
                {tr("requisLAudienceViseePar")}
              </p>
            </div>
          )}
          {isVideoFormat ? (
            <div className="space-y-1.5">
              <Label htmlFor="edit-script">
                {isScreenRecorder ? tr("scriptOptionnel") : tr("scriptDeLaVideo")}
              </Label>
              <Textarea
                id="edit-script"
                rows={12}
                value={script}
                placeholder={
                  isScreenRecorder
                    ? tr("scriptDeLaNarrationOptionnel")
                    : tr("texteIntegralDuShort")
                }
                onChange={(e) => setScript(e.target.value)}
                className="whitespace-pre-wrap"
              />
              <p className="text-xs text-[color:var(--jv-tx3)]">
                {tr("texteContinuPasDeSlides")}
              </p>
            </div>
          ) : (
            <div>
              <div className="mb-2 text-xs font-medium text-[color:var(--jv-tx3)]">
                {tr("slides", { count: slides.length })}
              </div>
              <div className="space-y-2">
                {slides.map((s, i) => (
                  <div key={i} className="space-y-1">
                    <Label
                      htmlFor={`edit-slide-${i}`}
                      className="text-xs text-[color:var(--jv-tx2)]"
                    >
                      {tr("slide", { position: s.position })}
                    </Label>
                    <Textarea
                      id={`edit-slide-${i}`}
                      rows={2}
                      value={s.texte}
                      placeholder={tr("texteDeLaSlide", { position: s.position })}
                      onChange={(e) => {
                        const next = [...slides];
                        next[i] = { ...s, texte: e.target.value };
                        setSlides(next);
                      }}
                      className="whitespace-pre-wrap"
                    />
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="post-url-detail">{tr("lienDePublication")}</Label>
            <Input
              id="post-url-detail"
              type="url"
              placeholder={tr("postUrlPlaceholder")}
              value={postUrl}
              onChange={(e) => setPostUrl(e.target.value)}
            />
            <p className="text-xs text-[color:var(--jv-tx3)]">
              {tr("renseignerLeLienFaitPasser")}
            </p>
          </div>

          {publication.notes && (
            <div>
              <div className="mb-1 text-xs font-medium text-[color:var(--jv-tx3)]">
                {tr("notes")}
              </div>
              <p className="rounded-md border border-[color:var(--jv-line)] bg-[color:var(--jv-card-solid)] p-3 text-sm text-[color:var(--jv-tx2)]">
                {publication.notes}
              </p>
            </div>
          )}

          {/*
            Décision D : si un draft a des métriques pré-saisies (legacy ou
            re-passage publié→draft), on les laisse en base mais on ne les
            affiche pas ici — les métriques n'ont pas de sens tant que la
            publication n'est pas live.
          */}
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={submitting}
          >
            {tr("annuler")}
          </Button>
          <Button onClick={handleSave} disabled={submitting}>
            {submitting && <Loader2Icon className="mr-2 size-4 animate-spin" />}
            {tr("enregistrer")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
