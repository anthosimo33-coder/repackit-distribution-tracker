"use client";

import { useState } from "react";
import Link from "next/link";
import { useProjectQueryEnVeille } from "@/components/project/use-project-convex";
import { useProjectPath } from "@/components/project/ProjectProvider";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Skeleton } from "@/components/ui/skeleton";
import { PlatformIcon } from "@/components/portal/PlatformGlyph";
import { StatutCompte } from "@/components/comptes/StatutCompte";
import { UsersIcon, PlusIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { getEffectiveStatus } from "@/lib/compte-status";
import { warmupProgress } from "@/lib/warmup";
import CompteDialog, { type Compte } from "@/components/comptes/CompteDialog";
import { CompteAdminActions } from "@/components/comptes/CompteAdminActions";
import { ManagedCompteDialog } from "@/components/comptes/ManagedCompteDialog";
import { ComptesAutreProjetDialog } from "@/components/comptes/ComptesAutreProjetDialog";
import { countryLabel } from "@/lib/countries";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";

/**
 * P5 — section « Comptes » de la fiche créateur (admin). Alimentée depuis
 * listComptes filtré par creatorId. Chantier D : actions admin par compte
 * (Modifier — plateforme incl. si vierge —, Réassigner, Archiver/Réactiver,
 * Supprimer si vierge). Réassigner un compte le fait SORTIR de cette liste (il
 * change de propriétaire). Comptes archivés grisés.
 */
export function CreatorComptesSection({
  creatorId,
}: {
  creatorId: Id<"creators">;
}) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.creators.CreatorComptesSection");
  const comptes = useProjectQueryEnVeille(api.comptes.listComptes, {});
  const projectPath = useProjectPath();
  const mine = (comptes ?? []).filter((c) => c.creatorId === creatorId);
  const [editTarget, setEditTarget] = useState<Compte | null>(null);
  const [managedOpen, setManagedOpen] = useState(false);
  // Ses comptes sur les autres projets, pas encore ici. Vide ⇒ pas de bouton.
  const ailleurs = useProjectQueryEnVeille(
    api.comptesAutreProjet.listComptesAutresProjets,
    { creatorId },
  );
  const [repriseOpen, setRepriseOpen] = useState(false);

  return (
    <section className="card">
      <div className="ch">
        <h2 className="cti">
          {tr("comptes")}
          {mine.length > 0 && (
            <span className="text-[15px] font-normal text-[var(--jv-tx3)]">
              {mine.length}
            </span>
          )}
        </h2>
        <div className="ca">
          {ailleurs !== undefined && ailleurs.length > 0 && (
            <button
              type="button"
              className="ol"
              onClick={() => setRepriseOpen(true)}
              data-testid="reprendre-comptes"
            >
              <PlusIcon aria-hidden />
              {tr("depuisUnAutreProjet")}
            </button>
          )}
          {/* Créer un compte GÉRÉ par l'équipe (rattaché à cette créatrice) :
              l'équipe le tient, elle ne fait que suivre. */}
          <button
            type="button"
            className="ol"
            onClick={() => setManagedOpen(true)}
            data-testid="create-managed-compte"
          >
            <PlusIcon aria-hidden />
            {tr("compteGere")}
          </button>
        </div>
      </div>
      {comptes === undefined ? (
        <Skeleton className="h-20 w-full rounded-[18px]" />
      ) : mine.length === 0 ? (
        <p className="text-[14.5px] text-[var(--jv-tx3)]">
          {tr("aucunCompteDeclareParCe")}
        </p>
      ) : (
        <ul className="lst">
          {mine.map((c) => {
            const status = getEffectiveStatus(c);
            const isWarmup = status === "warmup";
            const progress =
              isWarmup && c.warmupStartedAt !== undefined
                ? warmupProgress(
                    c.warmupProtocol?.dailyChecks?.length ?? 0,
                    c.targetDays,
                  )
                : null;
            return (
              <li
                key={c._id}
                className={cn("tx flex-wrap", status === "archived" && "opacity-55")}
              >
                <span className="jv-createurs-ic">
                  <PlatformIcon plateforme={c.plateforme} />
                </span>
                <div className="txm">
                  <Link
                    href={projectPath(`/comptes/${c._id}`)}
                    prefetch={false}
                    className="n jv-createurs-name"
                  >
                    {c.handle}
                  </Link>
                  <span className="s flex flex-wrap items-center gap-1.5">
                    {c.plateforme}
                    {progress && (
                      <>
                        <span aria-hidden>·</span>
                        {tr("jour", { day: progress.day, targetDays: progress.targetDays })}
                      </>
                    )}
                  </span>
                </div>
                <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
                  {c.managedByAdmin && (
                    <span
                      className="tg jv-createurs-tn inline-flex items-center gap-1"
                      title={tr("compteGereParLEquipe")}
                    >
                      <UsersIcon className="size-3.5" aria-hidden />
                      {tr("gere")}
                    </span>
                  )}
                  {/* Pays ciblé (label informatif #110) — masqué si non défini. */}
                  {c.targetCountry && (
                    <span className="tg jv-createurs-tn" title={tr("paysCible")}>
                      {countryLabel(c.targetCountry, loc)}
                    </span>
                  )}
                  <StatutCompte compte={c} />
                  <CompteAdminActions
                    compte={c}
                    onEdit={() => setEditTarget(c)}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <CompteDialog
        open={editTarget !== null}
        onOpenChange={(o) => !o && setEditTarget(null)}
        mode="edit"
        compte={editTarget ?? undefined}
      />

      <ManagedCompteDialog
        open={managedOpen}
        onOpenChange={setManagedOpen}
        creatorId={creatorId}
      />

      <ComptesAutreProjetDialog
        open={repriseOpen}
        onOpenChange={setRepriseOpen}
        creatorId={creatorId}
        projets={ailleurs ?? []}
      />
    </section>
  );
}
