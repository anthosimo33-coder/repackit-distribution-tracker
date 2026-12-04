"use client";

import { useState } from "react";
import { RotateCcwIcon, Loader2Icon } from "lucide-react";
import {
  useProjectMutation,
  useProjectQuery,
} from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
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
import type { Plateforme } from "@/lib/compte-status";
import { defaultTargetDays } from "@/lib/warmup";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { useConvexError } from "@/lib/use-convex-error";

/**
 * Bouton admin « Relancer le warmup » + confirmation (AlertDialog). Remet le
 * compte en échauffement pour la durée du PROJET sur sa plateforme via
 * api.comptes.restartWarmup — compteur de checks remis à zéro. Pas destructif
 * (aucune publication/assignment supprimé) mais ça change l'état publiable du
 * compte (warmup-gated) → confirmation justifiée.
 *
 * Le N annoncé AVANT est le barème du projet (getProjectWarmupDays), celui que
 * restartWarmup fige — jamais le repli de l'app. Le N du message de succès est
 * celui que le serveur RENVOIE, donc celui qu'il a réellement posé.
 */
export function RestartWarmupButton({
  compteId,
  plateforme,
}: {
  compteId: Id<"comptes">;
  plateforme: Plateforme;
}) {
  const showError = useConvexError();
  const tr = useTranslations("admin.accounts.RestartWarmupButton");
  const restart = useProjectMutation(api.comptes.restartWarmup);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  // Lu seulement confirmation ouverte : le bouton vit sur chaque fiche compte.
  const projectWarmupDays = useProjectQuery(
    api.comptes.getProjectWarmupDays,
    open ? {} : "skip",
  );
  const days = projectWarmupDays
    ? defaultTargetDays(plateforme, projectWarmupDays)
    : null;

  async function onConfirm() {
    setBusy(true);
    try {
      const { targetDays } = await restart({ id: compteId });
      toast.success(
        tr("warmupRelanceEchauffementRepartiPour", { days: targetDays }),
      );
      setOpen(false);
    } catch (e) {
      toast.error(showError(e, tr("echecDeLaRelanceDu")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        <RotateCcwIcon className="mr-2 size-4" />
        {tr("relancerLeWarmup")}
      </Button>
      <AlertDialog open={open} onOpenChange={(o) => !busy && setOpen(o)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {tr("relancerLeWarmupDeCe")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {days != null ? (
                tr("ilRepasseraEnEchauffementPour", { days })
              ) : (
                // Barème pas encore arrivé : rien plutôt qu'un chiffre faux.
                <Loader2Icon className="size-4 animate-spin" />
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{tr("annuler")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                void onConfirm();
              }}
              disabled={busy}
            >
              {busy && <Loader2Icon className="mr-1.5 size-3.5 animate-spin" />}
              {tr("confirmer")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
