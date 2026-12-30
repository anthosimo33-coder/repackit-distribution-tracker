"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2Icon, UsersIcon } from "lucide-react";
import { toast } from "sonner";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useProjectMutation } from "@/components/project/use-project-convex";
import { PlatformIcon } from "@/components/portal/PlatformGlyph";
import { StatutCompte } from "@/components/comptes/StatutCompte";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { useConvexError } from "@/lib/use-convex-error";

export type ComptesParProjet = FunctionReturnType<
  typeof api.comptesAutreProjet.listComptesAutresProjets
>;

/**
 * Poser sur ce projet les comptes que le créateur a déjà sur un autre, sans
 * qu'il ait à les déclarer de nouveau (cf convex/comptesAutreProjet).
 *
 * La sélection porte sur la CLÉ du compte (@ + plateforme) : le même compte
 * présent sur deux projets se coche des deux côtés à la fois et ne s'ajoute
 * qu'une fois, depuis la ligne sur laquelle l'admin a cliqué.
 */
export function ComptesAutreProjetDialog({
  open,
  onOpenChange,
  creatorId,
  projets,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  creatorId: Id<"creators">;
  projets: ComptesParProjet;
}) {
  const showError = useConvexError();
  const tr = useTranslations("admin.creators.ComptesAutreProjetDialog");
  const reprendre = useProjectMutation(api.comptesAutreProjet.reprendreComptes);
  const [choisis, setChoisis] = useState<ReadonlyMap<string, Id<"comptes">>>(new Map());
  const [actif, setActif] = useState(true);
  const [busy, setBusy] = useState(false);

  const [lastOpen, setLastOpen] = useState(false);
  if (open !== lastOpen) {
    setLastOpen(open);
    if (open) {
      setChoisis(new Map());
      setActif(true);
    }
  }

  function cocher(comptes: readonly { cle: string; _id: Id<"comptes"> }[], oui: boolean) {
    setChoisis((prev) => {
      const next = new Map(prev);
      for (const { cle, _id } of comptes) {
        if (oui) next.set(cle, _id);
        else next.delete(cle);
      }
      return next;
    });
  }

  async function ajouter() {
    setBusy(true);
    try {
      const { ajoutes } = await reprendre({
        creatorId,
        compteIds: [...choisis.values()],
        actif,
      });
      toast.success(tr("comptesAjoutes", { n: ajoutes }));
      onOpenChange(false);
    } catch (e) {
      toast.error(showError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="jv max-h-[85vh] gap-5 overflow-y-auto rounded-[28px] p-6">
        <DialogHeader>
          <DialogTitle className="text-[22px] leading-tight font-medium tracking-[-0.02em]">
            {tr("titre")}
          </DialogTitle>
          <DialogDescription className="text-[14.5px] leading-normal text-[var(--jv-tx2)]">
            {tr("rienARessaisir")}
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[50vh] space-y-5 overflow-y-auto">
          {projets.map(({ projectId, projet, comptes }) => {
            const tout = comptes.every((c) => choisis.has(c.cle));
            return (
              <div key={projectId} role="group" aria-label={projet} className="space-y-1.5">
                <label className="flex cursor-pointer items-center gap-3 px-2.5 py-1">
                  <Checkbox
                    checked={tout}
                    onCheckedChange={() => cocher(comptes, !tout)}
                  />
                  <span className="sr-only">{tr("toutCocher")}</span>
                  <span className="text-[15px] font-medium text-[var(--jv-tx)]">{projet}</span>
                  <span className="ml-auto text-sm text-[var(--jv-tx3)]">{comptes.length}</span>
                </label>
                {comptes.map((c) => (
                  <label
                    key={c._id}
                    className="flex cursor-pointer items-center gap-3 rounded-2xl border border-[var(--jv-line)] p-2.5 hover:bg-[var(--jv-row-hov)]"
                  >
                    <Checkbox
                      checked={choisis.has(c.cle)}
                      onCheckedChange={(oui) => cocher([c], oui)}
                    />
                    <PlatformIcon plateforme={c.plateforme} />
                    <span className="sr-only">{c.plateforme}</span>
                    <span className="min-w-0 flex-1 truncate text-sm font-medium text-[var(--jv-tx)]">
                      {c.handle}
                    </span>
                    {c.managedByAdmin && (
                      <span className="tg inline-flex items-center gap-1">
                        <UsersIcon className="size-3.5" aria-hidden />
                        {tr("gere")}
                      </span>
                    )}
                    <StatutCompte compte={c} />
                  </label>
                ))}
              </div>
            );
          })}
        </div>

        <label className="flex cursor-pointer items-center justify-between gap-3 text-[14.5px] text-[var(--jv-tx)]">
          {tr("passerEnActif")}
          <Switch checked={actif} onCheckedChange={setActif} />
        </label>

        <DialogFooter className="mx-0 mb-0 rounded-none border-0 bg-transparent p-0 pt-1">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            {tr("annuler")}
          </Button>
          <Button onClick={ajouter} disabled={busy || choisis.size === 0}>
            {busy && <Loader2Icon className="mr-2 size-4 animate-spin" />}
            {tr("ajouter", { n: choisis.size })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
