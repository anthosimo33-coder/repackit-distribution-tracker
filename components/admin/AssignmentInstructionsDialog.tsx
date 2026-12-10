"use client";

import { useState } from "react";
import { useProjectMutation } from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Loader2Icon } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { useConvexError } from "@/lib/use-convex-error";

// Aligné sur INSTRUCTIONS_MAX_LENGTH (convex/assignments.ts) — le serveur tronque
// de toute façon ; ici on borne la saisie et on affiche le compteur.
const INSTRUCTIONS_MAX = 1000;

/**
 * Édition des INSTRUCTIONS libres d'un assignment existant (ajout / modif /
 * effacement). Consigne PROPRE À CETTE assignation (deux créatrices d'un même
 * script peuvent en recevoir de différentes). Vide → efface (aucun bloc côté
 * créatrice). Même patron que AssignmentOverlayDialog, mais multi-ligne.
 */
export function AssignmentInstructionsDialog({
  open,
  onOpenChange,
  assignmentId,
  creatorName,
  currentInstructions,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  assignmentId: Id<"assignments">;
  creatorName: string;
  currentInstructions: string | undefined;
}) {
  const showError = useConvexError();
  const tr = useTranslations("admin.assignments.AssignmentInstructionsDialog");
  const setInstructions = useProjectMutation(
    api.assignments.setAssignmentInstructions,
  );
  const [text, setText] = useState(currentInstructions ?? "");
  const [submitting, setSubmitting] = useState(false);

  async function handleSave() {
    setSubmitting(true);
    try {
      await setInstructions({
        id: assignmentId,
        instructions: text.trim() || undefined,
      });
      toast.success(text.trim() ? tr("instructionsEnregistrees") : tr("instructionsRetirees"));
      onOpenChange(false);
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="jv gap-5 rounded-[28px] p-6 sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="text-[22px] leading-tight font-medium tracking-[-0.02em]">{tr("instructionsPour", { creatorName: creatorName })}</DialogTitle>
          <DialogDescription className="text-[14.5px] leading-normal text-[var(--jv-tx2)]">
            {tr("consigneLibreAfficheeDansLe", { creatorName: creatorName })}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-1.5">
          <Label htmlFor="instructions-edit">{tr("instructionsOptionnel")}</Label>
          <Textarea
            id="instructions-edit"
            autoFocus
            rows={5}
            maxLength={INSTRUCTIONS_MAX}
            placeholder={tr("exReprendsLaVideoModele")}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <p className="text-xs text-[var(--jv-tx3)]">
            {tr("visibleParLaCreatriceDans", { count: text.trim().length, INSTRUCTIONS_MAX: INSTRUCTIONS_MAX })}
          </p>
        </div>

        <DialogFooter className="mx-0 mb-0 rounded-none border-0 bg-transparent p-0 pt-1">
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
