"use client";

import { useState } from "react";
import {
  useProjectMutation,
  useProjectQuery,
} from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SimpleMarkdown } from "@/components/ui/SimpleMarkdown";
import { toast } from "sonner";
import { Loader2Icon } from "lucide-react";
import { assembleScript, KIND_LABEL_KEYS } from "@/lib/scriptAssembly";
import {
  editableSlots,
  type EditableSlot,
} from "@/lib/script-combo-edit";
import { useTranslations } from "next-intl";
import { useConvexError } from "@/lib/use-convex-error";

/**
 * Édite le TEXTE d'UNE brique (hook | flux | cta) d'un assignment → FORKE une
 * nouvelle variante en bibliothèque (même kind + tier) et l'applique au combo.
 * UNE SEULE FOIS, avant publication (verrou partagé avec « Modifier le combo »).
 * Textarea pré-rempli avec le texte ACTUEL ; aperçu du script re-figé.
 */
export function EditBrickTextDialog({
  open,
  onOpenChange,
  assignmentId,
  campaignId,
  combo,
  creatorName,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  assignmentId: Id<"assignments">;
  campaignId: Id<"scriptCampaigns">;
  combo: {
    hookBrickId: Id<"scriptBricks">;
    fluxBrickId: Id<"scriptBricks">;
    ctaBrickId: Id<"scriptBricks">;
    /** Notif de la vidéo (absente = pas de notif : l'option n'est pas offerte). */
    notifBrickId?: Id<"scriptBricks">;
  };
  creatorName: string;
}) {
  const showError = useConvexError();
  const tr = useTranslations("admin.assignments.EditBrickTextDialog");
  const tKind = useTranslations("admin.scripts.brickKind");
  const campaign = useProjectQuery(
    api.scripts.getCampaign,
    open ? { id: campaignId } : "skip",
  );
  const edit = useProjectMutation(api.scripts.editScriptBrickText);
  const [slot, setSlot] = useState<EditableSlot>("hook");
  const slots = editableSlots(combo.notifBrickId !== undefined);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [seedKey, setSeedKey] = useState<string | null>(null);

  const bricks = campaign?.bricks ?? [];
  const currentIdForSlot: Record<EditableSlot, Id<"scriptBricks"> | undefined> = {
    hook: combo.hookBrickId,
    flux: combo.fluxBrickId,
    cta: combo.ctaBrickId,
    notif: combo.notifBrickId,
  };
  const contentOf = (id: Id<"scriptBricks"> | undefined) =>
    bricks.find((b) => b._id === id)?.content ?? "";

  // Reset à l'ouverture.
  const [lastOpen, setLastOpen] = useState(false);
  if (open !== lastOpen) {
    setLastOpen(open);
    if (open) {
      setSlot("hook");
      setSeedKey(null);
    }
  }
  // Pré-remplit le textarea avec le texte ACTUEL du slot (quand la campagne est
  // chargée, et à chaque changement de slot). Pattern de sync en rendu.
  const wantSeedKey = `${open}:${slot}`;
  if (open && campaign !== undefined && seedKey !== wantSeedKey) {
    setSeedKey(wantSeedKey);
    setText(contentOf(currentIdForSlot[slot]));
  }

  // Aperçu du script re-figé (rendu créateur, labels OFF) avec le texte édité.
  const previewContents = {
    hook: slot === "hook" ? text : contentOf(combo.hookBrickId),
    flux: slot === "flux" ? text : contentOf(combo.fluxBrickId),
    cta: slot === "cta" ? text : contentOf(combo.ctaBrickId),
  };
  // La notif est HORS script : la corriger ne change pas le texte monté, il
  // n'y a donc pas d'aperçu du script à montrer.
  const preview =
    text.trim() && slot !== "notif"
      ? assembleScript(previewContents, { labels: false })
      : "";

  async function onConfirm() {
    if (text.trim().length === 0) {
      toast.error(tr("leTexteEstRequis"));
      return;
    }
    setBusy(true);
    try {
      await edit({ id: assignmentId, slot, newText: text });
      toast.success(tr("texteEditeNouvelleVarianteCreee"));
      onOpenChange(false);
    } catch (e) {
      toast.error(showError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="jv gap-5 rounded-[28px] p-6 max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-[22px] leading-tight font-medium tracking-[-0.02em]">{tr("editerLeTexte", { creatorName: creatorName })}</DialogTitle>
          <DialogDescription className="text-[14.5px] leading-normal text-[var(--jv-tx2)]">
            {tr("modifieLeTexteDUne")}
          </DialogDescription>
        </DialogHeader>

        {campaign === undefined ? (
          <Skeleton className="h-48 w-full" />
        ) : (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="brick-slot">{tr("briqueAEditer")}</Label>
              <Select
                value={slot}
                onValueChange={(v) => v && setSlot(v as EditableSlot)}
              >
                <SelectTrigger id="brick-slot" className="w-40">
                  <SelectValue>{tKind(KIND_LABEL_KEYS[slot])}</SelectValue>
                </SelectTrigger>
                <SelectContent className="jv rounded-[18px] p-1.5">
                  {slots.map((s) => (
                    <SelectItem key={s} value={s}>
                      {tKind(KIND_LABEL_KEYS[s])}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="brick-text">{tr("texte")}</Label>
              <Textarea
                id="brick-text"
                value={text}
                onChange={(e) => setText(e.target.value)}
                rows={5}
              />
            </div>

            {preview && (
              <div className="space-y-1.5">
                <Label>{tr("apercuDuScriptModifie")}</Label>
                <div
                  className="max-h-48 overflow-y-auto rounded-2xl border border-[var(--jv-line)] bg-[var(--jv-sub)] p-3"
                  data-testid="edit-text-preview"
                >
                  <SimpleMarkdown content={preview} />
                </div>
              </div>
            )}
          </div>
        )}

        <DialogFooter className="mx-0 mb-0 rounded-none border-0 bg-transparent p-0 pt-1">
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={busy}
          >
            {tr("annuler")}
          </Button>
          <Button onClick={onConfirm} disabled={busy || text.trim().length === 0}>
            {busy && <Loader2Icon className="mr-2 size-4 animate-spin" />}
            {tr("creerLaVariante")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
