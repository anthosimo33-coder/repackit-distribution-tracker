"use client";

import { useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ArrowLeftIcon, Loader2Icon, Trash2Icon } from "lucide-react";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useProjectMutation, useProjectQuery } from "@/components/project/use-project-convex";
import { useProjectPath } from "@/components/project/ProjectProvider";
import { usePermissions } from "@/components/project/use-permissions";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { JournalFiche } from "@/components/playbook/JournalFiche";
import { PostsFiche } from "@/components/playbook/PostsFiche";
import { StatutFiche } from "@/components/playbook/StatutFiche";
import { useConvexError } from "@/lib/use-convex-error";
import {
  CHAMPS_TEXTE,
  MAX_MOTIF,
  MAX_TITRE,
  STATUTS_FICHE,
  titreValide,
  type ChampTexte,
  type ContenuFiche,
  type StatutFiche as Statut,
} from "@/convex/playbookFiche";

/**
 * Une FICHE de playbook : le format, son statut, ce qu'on refait, la preuve, ce
 * qui contredit, les règles et la prochaine question ; à côté, les posts de
 * preuve relus en direct et le journal. Un enregistrement porte un MOTIF (« A/B
 * tour 2 lu à J+7 »), gardé au journal avec le changement.
 */
export default function PlaybookFichePage() {
  const params = useParams<{ id: string }>();
  const id = params.id as Id<"playbookFiches">;
  const tr = useTranslations("admin.scripts.PlaybookFichePage");
  const projectPath = useProjectPath();
  const { has, chargement } = usePermissions();
  const fiche = useProjectQuery(api.playbook.getFiche, has("scripts.manage") ? { id } : "skip");

  if (chargement || fiche === undefined) return <Skeleton className="h-96 w-full rounded-[28px]" />;
  const retour = (
    <Link href={projectPath("/playbook")} prefetch={false} className="jv-contenu-back">
      <ArrowLeftIcon aria-hidden />
      {tr("retour")}
    </Link>
  );
  if (fiche === null) {
    return (
      <div className="main">
        <AdminPageHeader className="jv-contenu-top" title={tr("retour")} subtitle={retour} />
        <section className="card">
          <p className="jv-contenu-empty">{tr("introuvable")}</p>
        </section>
      </div>
    );
  }
  return (
    <div className="main">
      <AdminPageHeader className="jv-contenu-top"
        title={fiche.titre}
        subtitle={
          <span className="jv-contenu-meta">
            {retour}
            <span className="dot" aria-hidden />
            <StatutFiche statut={fiche.statut} />
          </span>
        }
      />
      <div className="row items-start">
        {/* Après un enregistrement, la base REJOINT la saisie : rien à remonter.
            Remonter à chaque version perdrait une saisie en cours dès qu'un post
            est ajouté. */}
        <Editeur key={fiche._id} fiche={fiche} />
        <div className="flex min-w-[min(100%,360px)] flex-[1_1_0%] flex-col gap-4 lg:sticky lg:top-4">
          <PostsFiche ficheId={fiche._id} posts={fiche.posts} />
          <JournalFiche lignes={fiche.journal} />
        </div>
      </div>
    </div>
  );
}

type Fiche = ContenuFiche & { _id: Id<"playbookFiches"> };

const AIDE: Record<ChampTexte, "recetteAide" | "preuvesAide" | "contrePreuveAide" | "reglesAide" | "aTesterAide"> = {
  recette: "recetteAide",
  preuves: "preuvesAide",
  contrePreuve: "contrePreuveAide",
  regles: "reglesAide",
  aTester: "aTesterAide",
};

function Editeur({ fiche }: { fiche: Fiche }) {
  const tr = useTranslations("admin.scripts.PlaybookFichePage");
  const tChamp = useTranslations("admin.scripts.playbookChamp");
  const tStatut = useTranslations("admin.scripts.playbookStatut");
  const showError = useConvexError();
  const router = useRouter();
  const projectPath = useProjectPath();
  const modifier = useProjectMutation(api.playbook.modifierFiche);
  const supprimer = useProjectMutation(api.playbook.supprimerFiche);
  const [titre, setTitre] = useState(fiche.titre);
  const [statut, setStatut] = useState<Statut>(fiche.statut);
  const [textes, setTextes] = useState<Record<ChampTexte, string>>(() => ({
    recette: fiche.recette,
    preuves: fiche.preuves,
    contrePreuve: fiche.contrePreuve,
    regles: fiche.regles,
    aTester: fiche.aTester,
  }));
  const [motif, setMotif] = useState("");
  const [busy, setBusy] = useState(false);
  const [suppression, setSuppression] = useState(false);

  const changes: Partial<ContenuFiche> = {
    ...(titre.trim() !== fiche.titre ? { titre } : {}),
    ...(statut !== fiche.statut ? { statut } : {}),
    ...Object.fromEntries(CHAMPS_TEXTE.filter((c) => textes[c].trim() !== fiche[c]).map((c) => [c, textes[c]])),
  };
  const modifie = Object.keys(changes).length > 0;
  const titreOk = titreValide(titre) !== null;

  async function enregistrer() {
    if (!modifie || !titreOk) return;
    setBusy(true);
    try {
      await modifier({ id: fiche._id, ...changes, ...(motif.trim() ? { motif } : {}) });
      setMotif("");
      toast.success(tr("enregistre"));
    } catch (e) {
      toast.error(showError(e));
    } finally {
      setBusy(false);
    }
  }

  async function confirmerSuppression() {
    try {
      await supprimer({ id: fiche._id });
      toast.success(tr("supprimee"));
      router.push(projectPath("/playbook"));
    } catch (e) {
      toast.error(showError(e));
    }
  }

  return (
    <section className="card min-w-[min(100%,440px)] flex-[1.3_1_0%] gap-6" aria-label={fiche.titre}>
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto]">
        <div className="jv-contenu-field">
          <Label htmlFor="playbook-fiche-titre" className="jv-contenu-lbl">
            {tr("titre")}
          </Label>
          <Input
            id="playbook-fiche-titre"
            value={titre}
            maxLength={MAX_TITRE}
            onChange={(e) => setTitre(e.target.value)}
            className="h-12 rounded-full px-4 text-[17px] font-semibold md:text-[17px]"
            aria-invalid={!titreOk}
          />
        </div>
        <div className="jv-contenu-field">
          <Label htmlFor="playbook-fiche-statut" className="jv-contenu-lbl">
            {tr("statut")}
          </Label>
          <Select value={statut} onValueChange={(v) => v && setStatut(v as Statut)}>
            <SelectTrigger
              id="playbook-fiche-statut"
              className="h-12 w-full rounded-full px-4 text-[15px] font-medium sm:w-48"
              data-testid="playbook-statut-select"
            >
              <SelectValue>{tStatut(statut)}</SelectValue>
            </SelectTrigger>
            <SelectContent align="start">
              {STATUTS_FICHE.map((s) => (
                <SelectItem key={s} value={s}>
                  {tStatut(s)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {CHAMPS_TEXTE.map((c) => (
        <div key={c} className="flex flex-col gap-2 border-t border-[var(--jv-line)] pt-5">
          <Label htmlFor={`playbook-fiche-${c}`} className="text-[17px] font-medium tracking-[-0.015em]">
            {tChamp(c)}
          </Label>
          <p className="jv-contenu-hint -mt-1 text-[13.5px]">{tr(AIDE[c])}</p>
          <Textarea
            id={`playbook-fiche-${c}`}
            value={textes[c]}
            onChange={(e) => setTextes((t) => ({ ...t, [c]: e.target.value }))}
            className="min-h-28 rounded-[18px] p-4 text-[14.5px] leading-relaxed md:text-[14.5px]"
            data-testid={`playbook-champ-${c}`}
          />
        </div>
      ))}

      {/* Enregistrer : le motif part au journal avec le changement. */}
      <div className="jv-contenu-sub pad gap-4">
        <div className="jv-contenu-field">
          <Label htmlFor="playbook-fiche-motif" className="jv-contenu-lbl">
            {tr("motif")}
          </Label>
          <Input
            id="playbook-fiche-motif"
            value={motif}
            maxLength={MAX_MOTIF}
            onChange={(e) => setMotif(e.target.value)}
            placeholder={tr("motifExemple")}
            className="h-11 rounded-full bg-[var(--jv-card-solid)]! px-4"
          />
          <p className="jv-contenu-hint">{tr("motifAide")}</p>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            className="ol jv-contenu-b neg"
            onClick={() => setSuppression(true)}
            data-testid="playbook-supprimer"
          >
            <Trash2Icon className="size-4" aria-hidden />
            {tr("supprimer")}
          </button>
          <div className="flex flex-wrap items-center gap-3">
            {modifie && <span className="st w">{tr("nonEnregistre")}</span>}
            <button
              type="button"
              className="wp pp jv-contenu-b jv-contenu-h"
              onClick={enregistrer}
              disabled={!modifie || !titreOk || busy}
              data-testid="playbook-enregistrer"
            >
              {busy && <Loader2Icon className="size-4 animate-spin" aria-hidden />}
              {tr("enregistrer")}
            </button>
          </div>
        </div>
      </div>

      <AlertDialog open={suppression} onOpenChange={setSuppression}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{tr("supprimerTitre")}</AlertDialogTitle>
            <AlertDialogDescription>{tr("supprimerTexte")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tr("annuler")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void confirmerSuppression()} variant="destructive">
              {tr("supprimer")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
