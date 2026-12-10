"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { BookOpenCheckIcon, Loader2Icon, PlusIcon } from "lucide-react";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useProjectMutation, useProjectQuery } from "@/components/project/use-project-convex";
import { useProjectPath } from "@/components/project/ProjectProvider";
import { usePermissions } from "@/components/project/use-permissions";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { StatutFiche } from "@/components/playbook/StatutFiche";
import { ADocumenter } from "@/components/playbook/ADocumenter";
import { useConvexError } from "@/lib/use-convex-error";
import { formatDate, formatNumber } from "@/lib/format";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { MAX_TITRE, STATUTS_FICHE, titreValide } from "@/convex/playbookFiche";

/**
 * PLAYBOOK — une fiche par format qui a gagné, rangées par statut : ce qui est
 * prouvé d'abord, puis ce qui se teste, les idées, ce qui s'use, ce qui est
 * retiré. Le détail (recette, preuves, règles, posts relus en direct, journal)
 * est sur la fiche.
 */
export default function PlaybookPage() {
  const tr = useTranslations("admin.scripts.PlaybookPage");
  const tStatutAide = useTranslations("admin.scripts.playbookStatutAide");
  const tStatut = useTranslations("admin.scripts.playbookStatut");
  const projectPath = useProjectPath();
  const { has, chargement } = usePermissions();
  const loc = useIntlLocale();
  const fiches = useProjectQuery(api.playbook.listFiches, has("scripts.manage") ? {} : "skip");
  const [creation, setCreation] = useState(false);

  const parStatut = useMemo(
    () =>
      STATUTS_FICHE.map((s) => [s, (fiches ?? []).filter((f) => f.statut === s)] as const).filter(
        ([, liste]) => liste.length > 0,
      ),
    [fiches],
  );

  if (chargement) return <Skeleton className="h-96 w-full rounded-[28px]" />;
  if (!has("scripts.manage")) {
    return (
      <div className="main">
        <AdminPageHeader className="jv-contenu-top" title={tr("titre")} />
        <section className="card">
          <p className="jv-contenu-empty">{tr("accesRefuse")}</p>
        </section>
      </div>
    );
  }

  return (
    <div className="main">
      <AdminPageHeader className="jv-contenu-top"
        title={tr("titre")}
        subtitle={<span className="jv-contenu-st">{tr("sousTitre")}</span>}
        actions={
          <button
            type="button"
            className="wp pp jv-contenu-b jv-contenu-h"
            onClick={() => setCreation(true)}
            data-testid="playbook-nouvelle"
          >
            <PlusIcon className="size-[18px]" aria-hidden />
            {tr("nouvelle")}
          </button>
        }
      />

      <ADocumenter />

      {fiches === undefined ? (
        <Skeleton className="h-64 w-full rounded-[28px]" />
      ) : fiches.length === 0 ? (
        <section className="card">
          <div className="jv-contenu-empty">
            <span className="ic">
              <BookOpenCheckIcon className="size-6" aria-hidden />
            </span>
            <p className="max-w-md">{tr("aucune")}</p>
          </div>
        </section>
      ) : (
        parStatut.map(([statut, liste]) => (
          // Un statut = une carte : prouvé d'abord, puis en test, hypothèse, en usure, retiré.
          <section key={statut} className="card" data-testid="playbook-groupe">
            <div className="ch">
              <h2 className="cti">{tStatut(statut)}</h2>
              <span className="gp m-0">
                {liste.length} · {tStatutAide(statut)}
              </span>
            </div>
            <div className="jv-contenu-rows">
              {liste.map((f) => (
                <Link
                  key={f._id}
                  href={projectPath(`/playbook/${f._id}`)}
                  prefetch={false}
                  className="jv-contenu-row flex-wrap sm:flex-nowrap"
                  data-testid="playbook-ligne"
                >
                  <span className="flex min-w-0 flex-[1_1_100%] flex-col gap-[3px] sm:flex-1">
                    <span className="n">{f.titre}</span>
                    {f.recette && <span className="s">{f.recette}</span>}
                  </span>
                  <span className="flex shrink-0 items-center gap-5">
                    <span className="m">
                      <b>{tr("posts", { n: f.posts })}</b>
                    </span>
                    {f.meilleuresVues !== null && (
                      <span className="m">{tr("meilleur", { vues: formatNumber(f.meilleuresVues, loc) })}</span>
                    )}
                    <span className="m jv-contenu-hide-sm hidden text-[var(--jv-tx3)] md:inline">
                      {tr("modifiee", { date: formatDate(f.updatedAt, loc) })}
                    </span>
                    <span className="flex w-[92px] justify-end">
                      <StatutFiche statut={f.statut} />
                    </span>
                  </span>
                </Link>
              ))}
            </div>
          </section>
        ))
      )}

      <CreationDialog open={creation} onClose={() => setCreation(false)} />
    </div>
  );
}

function CreationDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const tr = useTranslations("admin.scripts.PlaybookPage");
  const showError = useConvexError();
  const router = useRouter();
  const projectPath = useProjectPath();
  const creer = useProjectMutation(api.playbook.creerFiche);
  const [titre, setTitre] = useState("");
  const [busy, setBusy] = useState(false);
  const pret = titreValide(titre) !== null;

  async function valider() {
    if (!pret) return;
    setBusy(true);
    try {
      const id: Id<"playbookFiches"> = await creer({ titre });
      toast.success(tr("creee"));
      onClose();
      setTitre("");
      router.push(projectPath(`/playbook/${id}`));
    } catch (e) {
      toast.error(showError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{tr("nouvelleTitre")}</DialogTitle>
          <DialogDescription>{tr("nouvelleAide")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="playbook-titre">{tr("titreFiche")}</Label>
          <Input
            id="playbook-titre"
            value={titre}
            maxLength={MAX_TITRE}
            onChange={(e) => setTitre(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && void valider()}
            placeholder={tr("titreExemple")}
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {tr("annuler")}
          </Button>
          <Button onClick={valider} disabled={!pret || busy}>
            {busy && <Loader2Icon className="mr-2 size-4 animate-spin" />}
            {tr("creer")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

