"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQuery } from "convex/react";
import { Loader2Icon, TriangleAlertIcon } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { deletionConfirmed } from "@/convex/projectLifecycleRules";
import { projectPath } from "@/lib/project-path";
import { useProject } from "@/components/project/ProjectProvider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { formatNumber } from "@/lib/format";
import { useConvexError } from "@/lib/use-convex-error";

type Compteur = { n: number; plus: boolean };

/*
 * Fenêtre à la maquette. Des UTILITAIRES : seuls à passer devant ceux du
 * composant partagé (couche `utilities` > couche `components`).
 */
const FEN =
  "jv gap-[18px] rounded-[28px] p-[26px] text-[15px] sm:max-w-[30rem] [&>[data-slot=dialog-close]]:top-[18px] [&>[data-slot=dialog-close]]:right-[18px]";
const FEN_TITRE = "pr-10 text-[22px] leading-[1.2] font-semibold tracking-[-0.025em]";
const FEN_DESC = "text-[14.5px] leading-relaxed text-[var(--jv-tx2)]";
const FEN_PIED =
  "-mx-[26px] -mb-[26px] mt-1 gap-2.5 border-[var(--jv-line)] bg-transparent px-[26px] pt-[18px] pb-[22px]";
const BTN = "h-10 rounded-full px-[18px] text-[14.5px] font-semibold";
const CHAMP = "h-10 px-4 text-[15px] md:text-[14.5px]";

/**
 * SUPPRIMER LE PROJET COURANT (superadmin) — irréversible.
 *
 * Deux freins, parce qu'un clic de trop effacerait des mois de paie : l'écran
 * DIT ce qui part (créatrices, publications, paiements…), et le bouton ne
 * s'active qu'une fois le nom du projet retapé à l'identique. Le serveur refait
 * la même comparaison (`deletionConfirmed`) : l'écran ne fait que la montrer.
 */
export function DeleteProjectDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={FEN}>
        {open && <Confirmation onClose={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function Confirmation({ onClose }: { onClose: () => void }) {
  const tr = useTranslations("admin.common.DeleteProjectDialog");
  const loc = useIntlLocale();
  const showError = useConvexError();
  const router = useRouter();
  const { project } = useProject();
  const impact = useQuery(api.projectLifecycle.getProjectDeletionImpact, {
    projectId: project._id,
  });
  const projets = useQuery(api.projects.listMyProjects, {});
  const deleteProject = useMutation(api.projectLifecycle.deleteProject);
  const [saisie, setSaisie] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const confirme = deletionConfirmed(project.name, saisie);
  const nombre = (c: Compteur) =>
    c.plus ? `${formatNumber(c.n, loc)}+` : formatNumber(c.n, loc);

  async function supprimer() {
    setError(null);
    setSubmitting(true);
    // Où aller ensuite : un autre projet, choisi AVANT que celui-ci disparaisse
    // de la liste.
    const suivant = projets?.find((p) => p._id !== project._id);
    try {
      await deleteProject({ projectId: project._id, confirmation: saisie });
      toast.success(tr("projetSupprime", { name: project.name }));
      onClose();
      router.replace(suivant ? projectPath(suivant.slug, "/dashboard") : "/");
    } catch (err) {
      setError(showError(err, tr("suppressionImpossible")));
      setSubmitting(false);
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle className={`flex items-center gap-2.5 ${FEN_TITRE}`}>
          <TriangleAlertIcon className="size-5 shrink-0 text-[var(--jv-neg)]" aria-hidden />
          {tr("supprimerLeProjet", { name: project.name })}
        </DialogTitle>
        <DialogDescription className={FEN_DESC}>{tr("irreversible")}</DialogDescription>
      </DialogHeader>

      <div className="jv-reglages-form">
        {impact === undefined ? (
          <Skeleton className="h-28 w-full rounded-[18px]" />
        ) : impact === null ? null : impact.protege ? (
          <p role="alert" className="jv-reglages-note">
            {tr("projetProtege", { name: impact.name })}
          </p>
        ) : (
          <>
            <div className="jv-reglages-note r px-4 py-3.5">
              <p className="font-semibold">{tr("serontEffaces")}</p>
              <ul
                data-testid="impact-suppression"
                className="jv-reglages-impact"
              >
                <li>{tr("creatrices", { n: nombre(impact.compteurs.creatrices) })}</li>
                <li>{tr("comptes", { n: nombre(impact.compteurs.comptes) })}</li>
                <li>{tr("assignations", { n: nombre(impact.compteurs.assignations) })}</li>
                <li>{tr("publications", { n: nombre(impact.compteurs.publications) })}</li>
                <li>{tr("paiements", { n: nombre(impact.compteurs.paiements) })}</li>
                <li>{tr("membres", { n: nombre(impact.compteurs.membres) })}</li>
              </ul>
              <p className="mt-2.5 text-[13px] leading-normal text-[var(--jv-tx2)]">
                {tr("etLeReste")}
              </p>
            </div>

            <div className="jv-reglages-field">
              <Label htmlFor="delete-project-confirm">
                {tr("tapeLeNom", { name: project.name })}
              </Label>
              <Input
                id="delete-project-confirm"
                value={saisie}
                onChange={(e) => setSaisie(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                className={CHAMP}
              />
            </div>
          </>
        )}

        {error && (
          <p role="alert" className="jv-reglages-note r">
            {error}
          </p>
        )}
      </div>

      <DialogFooter className={FEN_PIED}>
        <Button type="button" variant="outline" onClick={onClose} className={BTN}>
          {tr("annuler")}
        </Button>
        {impact && !impact.protege && (
          <Button
            type="button"
            variant="destructive"
            disabled={!confirme || submitting}
            onClick={supprimer}
            className={BTN}
          >
            {submitting && <Loader2Icon className="size-4 animate-spin" />}
            {tr("supprimerDefinitivement")}
          </Button>
        )}
      </DialogFooter>
    </>
  );
}
