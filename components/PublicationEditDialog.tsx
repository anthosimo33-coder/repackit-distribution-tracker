"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { useProjectQuery, useProjectMutation } from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Calendar } from "@/components/ui/calendar";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { getMediaType } from "@/lib/media-type";
import { IcpCombobox } from "@/components/icps/IcpCombobox";
import { SourceIdCombobox } from "@/components/shorts/SourceIdCombobox";
import { formatDate, formatNumber } from "@/lib/format";
import {
  CalendarIcon,
  Loader2Icon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { dateFnsLocale } from "@/lib/date-fns-locale";
import { useConvexError } from "@/lib/use-convex-error";

const DAY_MS = 24 * 60 * 60 * 1000;

const SNAPSHOT_PRESETS: (number | "today")[] = [1, 3, 7, 14, 30, 60, 90, "today"];

function parseNumOrNull(s: string): number | null {
  if (s.trim() === "") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function toStr(n: number | null | undefined): string {
  return n === null || n === undefined ? "" : String(n);
}

export function PublicationEditDialog({
  publication,
  open,
  onOpenChange,
}: {
  publication: Doc<"publications">;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const showError = useConvexError();
  const loc = useIntlLocale();
  const tr = useTranslations("admin.common.PublicationEditDialog");
  const mediaType = getMediaType(publication);
  const isShort = mediaType === "short";
  const isScreenRecorder = mediaType === "screenrecorder";
  const isVideoFormat = isShort || isScreenRecorder;
  const isInstagram = publication.plateforme === "Instagram";

  const snapshots = useProjectQuery(api.metricSnapshots.listSnapshotsByPublication, {
    publicationId: publication._id,
  });

  // Champs publication-level (hors modèle snapshot) — postUrl, commentsAudit
  // (Instagram), profileVisits, ICP (Short), notes. Sauvés via updateMetrics.
  const [postUrl, setPostUrl] = useState(publication.postUrl ?? "");
  const [commentsAudit, setCommentsAudit] = useState(
    toStr(publication.commentsAudit),
  );
  const [profileVisits, setProfileVisits] = useState(
    toStr(publication.profileVisits),
  );
  const [notes, setNotes] = useState(publication.notes ?? "");
  const [icpId, setIcpId] = useState<Id<"icps"> | null>(
    publication.icpId ?? null,
  );
  // Anti-shadowban — sourceId éditable a posteriori (backfill S007/S008).
  const [sourceId, setSourceId] = useState(publication.sourceId ?? "");
  const [savingInfos, setSavingInfos] = useState(false);

  const updateMetrics = useProjectMutation(api.publications.updateMetrics);
  const deleteSnapshot = useProjectMutation(api.metricSnapshots.deleteSnapshot);

  const [formOpen, setFormOpen] = useState(false);
  const [editingSnapshot, setEditingSnapshot] =
    useState<Doc<"metricSnapshots"> | null>(null);
  const [deletingSnapshot, setDeletingSnapshot] =
    useState<Doc<"metricSnapshots"> | null>(null);

  async function handleSaveInfos() {
    if (isShort && icpId === null) {
      toast.error(tr("icpRequisPourLeShort"));
      return;
    }
    if (isShort && !sourceId.trim()) {
      toast.error(tr("sourceRequisePourLeShort"));
      return;
    }
    setSavingInfos(true);
    try {
      await updateMetrics({
        id: publication._id,
        commentsAudit: isInstagram ? parseNumOrNull(commentsAudit) : null,
        profileVisits: parseNumOrNull(profileVisits),
        notes,
        icpId: isShort ? icpId : undefined,
        sourceId: isShort ? sourceId.trim() : undefined,
        postUrl: postUrl.trim(),
      });
      toast.success(tr("infosPublicationMisesAJour"));
      onOpenChange(false);
    } catch (e) {
      toast.error(
        showError(e, tr("erreurLorsDeLaMise")),
      );
    } finally {
      setSavingInfos(false);
    }
  }

  async function confirmDeleteSnapshot() {
    if (!deletingSnapshot) return;
    try {
      await deleteSnapshot({ id: deletingSnapshot._id });
      toast.success(tr("snapshotSupprime"));
      setDeletingSnapshot(null);
    } catch (e) {
      toast.error(showError(e, tr("erreurLorsDeLaSuppression")));
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {tr("mettreAJour", { carouselId: publication.carouselId, plateforme: publication.plateforme })}
          </DialogTitle>
          <DialogDescription className="italic">
            {publication.hookText}
          </DialogDescription>
        </DialogHeader>

        {/* ─── Snapshots de métriques ─── */}
        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[color:var(--jv-tx)]">
              {tr("snapshotsDeMetriques")}
            </h3>
            <Button
              size="sm"
              variant="outline"
              className="gap-1.5"
              onClick={() => {
                setEditingSnapshot(null);
                setFormOpen(true);
              }}
            >
              <PlusIcon className="size-4" />
              {tr("ajouterUnSnapshot")}
            </Button>
          </div>

          {snapshots === undefined ? (
            <div className="space-y-2">
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
          ) : snapshots.length === 0 ? (
            <p className="rounded-md border border-dashed border-[color:var(--jv-line)] px-3 py-6 text-center text-sm text-[color:var(--jv-tx3)]">
              {tr("aucunSnapshotAjouteLaPremiere")}
            </p>
          ) : (
            <ul className="space-y-1.5">
              {snapshots.map((s) => (
                <li
                  key={s._id}
                  className="flex items-center gap-3 rounded-md border border-[color:var(--jv-line)] bg-[color:var(--jv-card-solid)] px-3 py-2 text-sm"
                >
                  <Badge variant="outline" className="shrink-0 font-mono">
                    J+{s.daysSincePublication}
                  </Badge>
                  <span className="shrink-0 text-xs text-[color:var(--jv-tx3)]">
                    {formatDate(s.capturedAt, loc)}
                  </span>
                  <span className="flex-1 truncate text-xs text-[color:var(--jv-tx2)]">
                    {tr("vuesLikes", { count: formatNumber(s.vues, loc), count2: formatNumber(s.likes, loc) })}
                    {s.saves != null && ` ${tr("saves", { count: formatNumber(s.saves, loc) })}`}
                    {s.subsGained != null &&
                      ` ${tr("subs", { count: formatNumber(s.subsGained, loc) })}`}
                    {s.comments != null &&
                      ` ${tr("comm", { count: formatNumber(s.comments, loc) })}`}
                  </span>
                  <button
                    type="button"
                    aria-label={tr("editerLeSnapshot")}
                    className="rounded p-1 text-[color:var(--jv-tx3)] hover:bg-[color:var(--jv-sub)] hover:text-[color:var(--jv-tx2)]"
                    onClick={() => {
                      setEditingSnapshot(s);
                      setFormOpen(true);
                    }}
                  >
                    <PencilIcon className="size-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label={tr("supprimerLeSnapshot")}
                    className="rounded p-1 text-[color:var(--jv-tx3)] hover:bg-[color:var(--jv-neg-bg)] hover:text-[color:var(--jv-neg)]"
                    onClick={() => setDeletingSnapshot(s)}
                  >
                    <Trash2Icon className="size-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <div className="border-t border-[color:var(--jv-line)]" />

        {/* ─── Infos publication (hors snapshots) ─── */}
        <section className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="post-url">{tr("lienDePublication")}</Label>
            <Input
              id="post-url"
              type="url"
              placeholder={tr("postUrlPlaceholder")}
              value={postUrl}
              onChange={(e) => setPostUrl(e.target.value)}
            />
            <p className="text-xs text-[color:var(--jv-tx3)]">
              {tr("viderLeLienRepasseLa")}
            </p>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="comments-audit">{tr("commentsAudit")}</Label>
              <Input
                id="comments-audit"
                type="number"
                inputMode="numeric"
                placeholder={isInstagram ? "—" : "n/a"}
                disabled={!isInstagram}
                value={isInstagram ? commentsAudit : ""}
                onChange={(e) => setCommentsAudit(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="profile-visits">{tr("profileVisits")}</Label>
              <Input
                id="profile-visits"
                type="number"
                inputMode="numeric"
                placeholder="—"
                value={profileVisits}
                onChange={(e) => setProfileVisits(e.target.value)}
              />
            </div>
          </div>

          {isShort && (
            <div className="space-y-1.5">
              <Label>{tr("sourceNomDeFichierDrive")}</Label>
              <SourceIdCombobox
                value={sourceId}
                onChange={setSourceId}
                required
              />
            </div>
          )}

          {isShort && (
            <div className="space-y-1.5">
              <Label>{tr("icpCible")}</Label>
              <IcpCombobox value={icpId} onChange={setIcpId} required />
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="edit-notes">{tr("notes")}</Label>
            <Textarea
              id="edit-notes"
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={tr("optionnel")}
            />
          </div>
        </section>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={savingInfos}
          >
            {tr("fermer")}
          </Button>
          <Button onClick={handleSaveInfos} disabled={savingInfos}>
            {savingInfos && <Loader2Icon className="mr-2 size-4 animate-spin" />}
            {tr("enregistrerLesInfos")}
          </Button>
        </DialogFooter>

        {formOpen && (
          <SnapshotFormDialog
            key={editingSnapshot?._id ?? "new"}
            publication={publication}
            editing={editingSnapshot}
            isCarousel={!isVideoFormat}
            isVideo={isVideoFormat}
            onClose={() => {
              setFormOpen(false);
              setEditingSnapshot(null);
            }}
          />
        )}

        <AlertDialog
          open={!!deletingSnapshot}
          onOpenChange={(o) => !o && setDeletingSnapshot(null)}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{tr("supprimerCeSnapshot")}</AlertDialogTitle>
              <AlertDialogDescription>
                {deletingSnapshot
                  ? tr("snapshotJDuCetteAction", { daysSincePublication: deletingSnapshot.daysSincePublication, date: formatDate(deletingSnapshot.capturedAt, loc) })
                  : ""}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{tr("annuler")}</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                onClick={confirmDeleteSnapshot}
              >
                {tr("supprimer")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}

function SnapshotFormDialog({
  publication,
  editing,
  isCarousel,
  isVideo,
  onClose,
}: {
  publication: Doc<"publications">;
  editing: Doc<"metricSnapshots"> | null;
  isCarousel: boolean;
  isVideo: boolean;
  onClose: () => void;
}) {
  const showError = useConvexError();
  const loc = useIntlLocale();
  const tr = useTranslations("admin.common.SnapshotFormDialog");
  const createSnapshot = useProjectMutation(api.metricSnapshots.createSnapshot);
  const updateSnapshot = useProjectMutation(api.metricSnapshots.updateSnapshot);

  const [capturedAt, setCapturedAt] = useState<Date>(
    editing ? new Date(editing.capturedAt) : new Date(),
  );
  const [vues, setVues] = useState(editing ? toStr(editing.vues) : "");
  const [likes, setLikes] = useState(editing ? toStr(editing.likes) : "");
  const [saves, setSaves] = useState(editing ? toStr(editing.saves) : "");
  const [subsGained, setSubsGained] = useState(
    editing ? toStr(editing.subsGained) : "",
  );
  const [comments, setComments] = useState(
    editing ? toStr(editing.comments) : "",
  );
  const [submitting, setSubmitting] = useState(false);

  const daysSince = Math.floor(
    (capturedAt.getTime() - publication.datePubli) / DAY_MS,
  );

  function applyPreset(days: number | "today") {
    if (days === "today") setCapturedAt(new Date());
    else setCapturedAt(new Date(publication.datePubli + days * DAY_MS));
  }

  async function handleSave() {
    const v = parseNumOrNull(vues);
    if (v === null || v < 0) {
      toast.error(tr("vuesRequises0"));
      return;
    }
    if (capturedAt.getTime() < publication.datePubli) {
      toast.error(tr("dateDeCaptureAnterieureA"));
      return;
    }
    const payload = {
      vues: v,
      likes: parseNumOrNull(likes) ?? 0,
      saves: isCarousel ? parseNumOrNull(saves) ?? undefined : undefined,
      subsGained: isVideo ? parseNumOrNull(subsGained) ?? undefined : undefined,
      comments: parseNumOrNull(comments) ?? undefined,
    };
    setSubmitting(true);
    try {
      if (editing) {
        await updateSnapshot({
          id: editing._id,
          capturedAt: capturedAt.getTime(),
          ...payload,
        });
        toast.success(tr("snapshotModifie"));
      } else {
        await createSnapshot({
          publicationId: publication._id,
          capturedAt: capturedAt.getTime(),
          source: "manual",
          ...payload,
        });
        toast.success(tr("snapshotAjoute"));
      }
      onClose();
    } catch (e) {
      toast.error(showError(e, tr("erreurLorsDeLEnregistrement")));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {editing ? tr("modifierLeSnapshot") : tr("nouveauSnapshot")}
          </DialogTitle>
          <DialogDescription>
            {tr("captureAJ", { carouselId: publication.carouselId, plateforme: publication.plateforme, value: Math.max(0, daysSince) })}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-1.5">
          <Label>{tr("dateDeCaptureRapide")}</Label>
          <div className="flex flex-wrap gap-1.5">
            {SNAPSHOT_PRESETS.map((days) => (
              <Button
                key={days}
                type="button"
                variant="outline"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => applyPreset(days)}
              >
                {days === "today" ? tr("presetToday") : tr("presetDay", { days })}
              </Button>
            ))}
          </div>
        </div>

        <div className="space-y-1.5">
          <Label>{tr("dateDeCapture")}</Label>
          <Popover>
            <PopoverTrigger
              render={
                <Button
                  variant="outline"
                  className="w-full justify-start text-left font-normal"
                >
                  <CalendarIcon className="mr-2 size-4" />
                  {capturedAt.toLocaleDateString(loc, {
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
                selected={capturedAt}
                onSelect={(d) => d && setCapturedAt(d)}
                locale={dateFnsLocale(loc)}
                weekStartsOn={1}
              />
            </PopoverContent>
          </Popover>
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor="snap-vues">{tr("vues")}</Label>
            <Input
              id="snap-vues"
              type="number"
              inputMode="numeric"
              placeholder="—"
              value={vues}
              onChange={(e) => setVues(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="snap-likes">{tr("likes")}</Label>
            <Input
              id="snap-likes"
              type="number"
              inputMode="numeric"
              placeholder="—"
              value={likes}
              onChange={(e) => setLikes(e.target.value)}
            />
          </div>
          {isCarousel && (
            <div className="space-y-1.5">
              <Label htmlFor="snap-saves">{tr("saves")}</Label>
              <Input
                id="snap-saves"
                type="number"
                inputMode="numeric"
                placeholder="—"
                value={saves}
                onChange={(e) => setSaves(e.target.value)}
              />
            </div>
          )}
          {isVideo && (
            <div className="space-y-1.5">
              <Label htmlFor="snap-subs">{tr("subsGagnes")}</Label>
              <Input
                id="snap-subs"
                type="number"
                inputMode="numeric"
                placeholder="—"
                value={subsGained}
                onChange={(e) => setSubsGained(e.target.value)}
              />
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="snap-comments">{tr("comments")}</Label>
            <Input
              id="snap-comments"
              type="number"
              inputMode="numeric"
              placeholder="—"
              value={comments}
              onChange={(e) => setComments(e.target.value)}
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={submitting}>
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
