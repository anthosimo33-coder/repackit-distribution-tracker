"use client";

import { useState, type ReactNode } from "react";
import { useProjectQuery, useProjectMutation } from "@/components/project/use-project-convex";
import { useProject } from "@/components/project/ProjectProvider";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  ArrowUpRightIcon,
  CheckIcon,
  ClockIcon,
  FilmIcon,
  HistoryIcon,
  InboxIcon,
  XIcon,
} from "lucide-react";
import { toast } from "sonner";
import { ConvexError } from "convex/values";
import { formatBytes } from "@/lib/snytch-drive";
import { formatDate } from "@/lib/format";
import type { RushStatus } from "@/convex/rushStatus";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import { AssignScriptToRushDialog } from "@/components/rushes/AssignScriptToRushDialog";
import { TalentSettingsCard } from "@/components/rushes/TalentSettingsCard";
import { usePermissions } from "@/components/project/use-permissions";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";

/**
 * REVUE DES RUSHES (admin) — décider de chaque prise déposée par un talent :
 * la monter (assigner un script) ou l'écarter (avec un motif).
 *
 * Refonte noir/blanc : la file « À traiter » est une carte de rangées sous
 * filets (miniature, fichier, talent, statut `.st`, actions en pilules), à côté
 * des réglages de l'espace talent ; l'historique « Traitées » en dessous.
 * Desktop d'abord, comme le reste de l'admin (la revue de rushes se fait au
 * bureau), mais rien ne déborde sur un téléphone.
 *
 * PREVIEW — `thumbnailLink` / `webViewLink` de Drive, déjà stockés au dépôt
 * (D4 phase 1). Pas de lecteur inline : Cloudflare Stream en upload direct est
 * une phase 2, conditionnée à une vérification du jeton. La miniature suffit à
 * reconnaître une prise ; le lien Drive s'ouvre pour la regarder.
 */

/**
 * Pastille de statut — les couleurs de la maquette (colonne Statut des
 * Paiements) : ambre = à décider, violet = en cours, vert = abouti, rouge =
 * écarté, gris = sorti du circuit.
 */
const STATUS_STYLE: Record<RushStatus, { className: string; icon: ReactNode }> = {
  deposited: { className: "st w", icon: <ClockIcon className="i" aria-hidden /> },
  assigned: { className: "st v", icon: <CheckIcon className="i" aria-hidden /> },
  published: { className: "st ok", icon: <i aria-hidden /> },
  rejected: { className: "st r", icon: <XIcon className="i" aria-hidden /> },
  expired: { className: "st n", icon: <i aria-hidden /> },
};

/**
 * Vocabulaire ADMIN — distinct de celui du talent, qui lit « Validé ».
 * Clés du catalogue : `admin.validation.rushStatus.<statut>`.
 */
const ADMIN_STATUS_KEYS = {
  deposited: "deposited",
  assigned: "assigned",
  published: "published",
  rejected: "rejected",
  expired: "expired",
} as const satisfies Record<RushStatus, string>;

type RushRow = {
  id: Id<"rushes">;
  fileName: string;
  sizeBytes: number;
  status: RushStatus;
  depositedAt: number;
  webViewLink: string | null;
  thumbnailLink: string | null;
  rejectionReason: string | null;
  talentName: string;
  clipperId: Id<"creators"> | null;
  clipperName: string | null;
};

function RejectDialog({
  rush,
  open,
  onOpenChange,
}: {
  rush: RushRow;
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const tr = useTranslations("admin.validation.RejectDialog");
  const reject = useProjectMutation(api.rushes.rejectRush);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (reason.trim().length === 0) return;
    setBusy(true);
    try {
      await reject({ rushId: rush.id, reason });
      toast.success(tr("rushRefuseLeTalentVoit"));
      onOpenChange(false);
      setReason("");
    } catch (e) {
      toast.error(
        e instanceof ConvexError && typeof e.data === "string"
          ? e.data
          : tr("refusImpossible"),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{tr("refuserCettePrise")}</DialogTitle>
          <DialogDescription>
            {rush.talentName} — {rush.fileName}
          </DialogDescription>
        </DialogHeader>
        <div className="min-w-0 space-y-2">
          <Label htmlFor="rush-reject-reason">{tr("motifDuRefus")}</Label>
          <Textarea
            id="rush-reject-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={500}
            rows={4}
            placeholder={tr("exCadrageTropSerreOn")}
          />
          {/*
            LE POINT DE CET ÉCRAN. Le motif franchit une frontière de rôle : il
            est écrit ici et lu tel quel dans l'espace du talent. Sans cette
            phrase, l'admin écrit une note interne sans le savoir.
          */}
          <p className="text-xs font-medium text-[var(--jv-warn)]">
            {tr("visibleParLeTalentEcris", { talentName: rush.talentName })}
          </p>
          <p className="text-xs text-[var(--jv-tx3)]">
            {tr("n500LeFichierSeraSupprime", { count: reason.trim().length })}
          </p>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {tr("annuler")}
          </Button>
          <Button
            variant="destructive"
            onClick={() => void submit()}
            disabled={busy || reason.trim().length === 0}
          >
            {tr("refuser")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RushCard({ rush }: { rush: RushRow }) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.validation.RushCard");
  const trStatus = useTranslations("admin.validation.rushStatus");
  const [rejectOpen, setRejectOpen] = useState(false);
  const [assignOpen, setAssignOpen] = useState(false);
  const actionable = rush.status === "deposited";
  const statut = STATUS_STYLE[rush.status];

  return (
    <div className="jv-validation-rush">
      {/* Miniature Drive — reconnaître la prise sans la télécharger. */}
      <div className="jv-validation-thumb">
        {rush.thumbnailLink ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={rush.thumbnailLink} alt="" />
        ) : (
          <FilmIcon aria-hidden />
        )}
      </div>

      <div className="txm">
        <span className="n">{rush.fileName}</span>
        <span className="s">
          {rush.talentName} · {formatDate(rush.depositedAt, loc)} ·{" "}
          {formatBytes(rush.sizeBytes, loc)}
        </span>
        <span className="s text-[var(--jv-tx3)]">
          {rush.clipperName
            ? tr("clippeur", { clipperName: rush.clipperName })
            : tr("aucunClippeurApparieACe")}
        </span>
        {rush.rejectionReason && <p className="why">{rush.rejectionReason}</p>}
      </div>

      <div className="acts">
        <span className={statut.className}>
          {statut.icon}
          {trStatus(ADMIN_STATUS_KEYS[rush.status])}
        </span>
        {rush.webViewLink && (
          <a
            href={rush.webViewLink}
            target="_blank"
            rel="noopener noreferrer"
            className="sp"
          >
            <ArrowUpRightIcon aria-hidden />
            {tr("voir")}
          </a>
        )}
        {actionable && (
          <>
            <button
              type="button"
              className="sp go"
              onClick={() => setAssignOpen(true)}
              disabled={rush.clipperId === null}
              title={
                rush.clipperId === null
                  ? tr("apparieDAbordCeTalent")
                  : undefined
              }
            >
              {tr("monterUnScript")}
            </button>
            <button
              type="button"
              className="sp"
              onClick={() => setRejectOpen(true)}
            >
              {tr("refuser")}
            </button>
          </>
        )}
      </div>

      <RejectDialog
        rush={rush}
        open={rejectOpen}
        onOpenChange={setRejectOpen}
      />
      {rush.clipperId && (
        <AssignScriptToRushDialog
          rushId={rush.id}
          talentName={rush.talentName}
          clipperId={rush.clipperId}
          clipperName={rush.clipperName ?? ""}
          open={assignOpen}
          onOpenChange={setAssignOpen}
        />
      )}
    </div>
  );
}

export default function RushesPage() {
  const tr = useTranslations("admin.validation.RushesPage");
  const { project } = useProject();
  const droitsNav = usePermissions();
  const rushes = useProjectQuery(api.rushes.listRushesForReview, {});
  const waiting = (rushes ?? []).filter((r) => r.status === "deposited");
  const treated = (rushes ?? []).filter((r) => r.status !== "deposited");

  return (
    <div className="main jv-validation-page">
      <AdminPageHeader
        title={tr("rushes")}
        subtitle={
          <>
            {project.name}
            {" · "}
            {rushes === undefined
              ? tr("chargement")
              : tr("priseEnAttenteDeDecision", { count: waiting.length })}
          </>
        }
      />

      <div className="row">
        <section className="card" style={{ flex: "7 1 560px" }}>
          <div className="ch">
            <h2 className="cti">
              <InboxIcon aria-hidden />
              {tr("aTraiter")}
            </h2>
          </div>
          {rushes === undefined ? (
            <Skeleton className="h-32 w-full rounded-[20px]" />
          ) : waiting.length === 0 ? (
            <div className="jv-validation-empty">
              <span className="jv-validation-ic">
                <InboxIcon aria-hidden />
              </span>
              <p>{tr("aucunePriseEnAttenteLes")}</p>
            </div>
          ) : (
            <div className="jv-validation-rushes">
              {waiting.map((r) => (
                <RushCard key={r.id} rush={r as RushRow} />
              ))}
            </div>
          )}
        </section>

        {/* Réglages de l'espace TALENT = réglage de PROJET. Le manager trie les
            Rushes sans décider de la configuration de l'espace. */}
        {droitsNav.has("project.settings") && <TalentSettingsCard />}
      </div>

      {treated.length > 0 && (
        <section className="card">
          <div className="ch">
            <h2 className="cti">
              <HistoryIcon aria-hidden />
              {tr("traitees")}
            </h2>
          </div>
          <div className="jv-validation-rushes">
            {treated.map((r) => (
              <RushCard key={r.id} rush={r as RushRow} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
