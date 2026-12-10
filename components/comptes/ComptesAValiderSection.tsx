"use client";

import { useState } from "react";
import { api } from "@/convex/_generated/api";
import {
  useProjectMutation,
  useProjectQuery,
} from "@/components/project/use-project-convex";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertTriangleIcon,
  ExternalLinkIcon,
  Loader2Icon,
  ShieldCheckIcon,
} from "lucide-react";
import { PdpCompte, usePhotosComptes } from "@/components/comptes/PdpCompte";
import { toast } from "sonner";
import { formatDate } from "@/lib/format";
import { handleWarning } from "@/convex/handleHygiene";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useConvexError } from "@/lib/use-convex-error";

/**
 * FILE DE VALIDATION des comptes déclarés par un clippeur.
 *
 * L'admin valide (le compte passe actif, ce qui POSE l'ancre de phase et démarre
 * son compteur de jours) ou refuse avec un motif.
 *
 * L'audit de pseudo est rendu en AVERTISSEMENT, jamais en blocage : « snytchfan »
 * n'est pas « snytch_officiel », et c'est un jugement humain. Rien dans cet écran
 * n'empêche de valider un compte signalé.
 *
 * La section disparaît quand la file est vide — un bloc « aucun compte à valider »
 * permanent en tête d'écran serait du bruit sur la page la plus consultée.
 */
export function ComptesAValiderSection() {
  const showError = useConvexError();
  const loc = useIntlLocale();
  const tr = useTranslations("admin.accounts.ComptesAValiderSection");
  const tWarn = useTranslations("admin.accounts.handleWarning");
  const file = useProjectQuery(api.comptes.listComptesAValider, {});
  const photos = usePhotosComptes();
  const updateCompte = useProjectMutation(api.comptes.updateCompte);
  const refuseCompte = useProjectMutation(api.comptes.refuseCompte);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [refusing, setRefusing] = useState<{
    id: Id<"comptes">;
    handle: string;
  } | null>(null);
  const [motif, setMotif] = useState("");

  if (file === undefined || file.length === 0) return null;

  async function valider(id: Id<"comptes">, handle: string) {
    setBusyId(id);
    try {
      // Réutilise la mutation existante : c'est ELLE qui pose l'ancre de phase
      // au premier passage en actif. La file n'invente aucune écriture.
      await updateCompte({ id, status: "actif" });
      toast.success(tr("valideSonCompteurDePhase", { handle: handle }));
    } catch (e) {
      toast.error(showError(e, tr("validationImpossible")));
    } finally {
      setBusyId(null);
    }
  }

  async function confirmerRefus() {
    if (!refusing) return;
    setBusyId(refusing.id);
    try {
      await refuseCompte({ id: refusing.id, reason: motif });
      toast.success(tr("refuse", { handle: refusing.handle }));
      setRefusing(null);
      setMotif("");
    } catch (e) {
      toast.error(showError(e, tr("refusImpossible")));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="card">
      <div className="ch">
        <h2 className="cti">
          <ShieldCheckIcon className="i" aria-hidden />
          {tr("comptesAValider")}
        </h2>
        <span className="tg v">{file.length}</span>
      </div>
      <ul className="lst">
        {file.map((c) => {
          const avertissement = handleWarning(c.audit);
          return (
            <li key={c._id} className="tx flex-wrap py-2.5">
              <PdpCompte
                handle={c.handle}
                plateforme={c.plateforme}
                url={photos.get(c._id)}
                taille={40}
              />
              <div className="txm min-w-[220px]">
                <span className="n">{c.handle}</span>
                <span className="s flex-wrap">
                  {c.plateforme}
                  <span aria-hidden>·</span>
                  {tr("declareLe", { clipperName: c.clipperName, date: formatDate(c.declaredAt, loc) })}
                  {c.url && (
                    <a
                      href={c.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="lnk inline-flex items-center gap-1"
                    >
                      <ExternalLinkIcon className="size-3.5" aria-hidden />
                      {tr("voirLeCompte")}
                    </a>
                  )}
                </span>
                {avertissement !== null && (
                  <span className="st w mt-1 self-start whitespace-normal">
                    <AlertTriangleIcon className="i shrink-0" aria-hidden />
                    {tWarn(avertissement.key, { mot: avertissement.mot })}
                  </span>
                )}
              </div>
              <div className="ml-auto flex shrink-0 gap-2">
                <button
                  type="button"
                  className="sp go"
                  disabled={busyId === c._id}
                  onClick={() => valider(c._id, c.handle)}
                >
                  {busyId === c._id && (
                    <Loader2Icon className="animate-spin" aria-hidden />
                  )}
                  {tr("valider")}
                </button>
                <button
                  type="button"
                  className="sp"
                  disabled={busyId === c._id}
                  onClick={() => {
                    setRefusing({ id: c._id, handle: c.handle });
                    setMotif("");
                  }}
                >
                  {tr("refuser")}
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      <Dialog
        open={refusing !== null}
        onOpenChange={(o) => !o && setRefusing(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{tr("refuser2", { handle: refusing?.handle ?? "" })}</DialogTitle>
            <DialogDescription>
              {tr("leCompteEstArchiveEt")}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="motif-refus">{tr("motif")}</Label>
            <Textarea
              id="motif-refus"
              value={motif}
              onChange={(e) => setMotif(e.target.value)}
              placeholder={tr("lePseudoAnnonceLaMarque")}
              rows={3}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRefusing(null)}>
              {tr("annuler")}
            </Button>
            <Button
              onClick={confirmerRefus}
              disabled={motif.trim().length === 0 || busyId !== null}
            >
              {tr("refuserLeCompte")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
