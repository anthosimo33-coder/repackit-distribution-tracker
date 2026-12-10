"use client";

import { useState } from "react";
import { useProjectMutation } from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import type { Compte } from "@/components/comptes/CompteDialog";
import { CheckCircle2Icon, Loader2Icon, UsersIcon } from "lucide-react";
import { toast } from "sonner";
import {
  getEffectiveStatus,
  getEffectiveWarmupDuration,
  isWarmupCompleteForCompte,
  type Plateforme,
} from "@/lib/compte-status";
import { warmupProgress, checkedToday } from "@/lib/warmup";
import { useTranslations } from "next-intl";
import { useConvexError } from "@/lib/use-convex-error";

/**
 * Panneau ADMIN d'un compte GÉRÉ par l'équipe (fiche compte). L'équipe tient le
 * compte : elle coche le warmup ELLE-MÊME (markWarmupCheckAsAdmin), puis active
 * le compte (updateCompte status:"actif") — le gate strict #98 reste le vrai
 * passage warmup → disponible. Une fois actif, le compte est ciblable par un
 * assignment (qui partira DIRECT en to_publish, publié via la file « Comptes
 * gérés » de la page Validation).
 */
export function ManagedAccountAdminPanel({ compte }: { compte: Compte }) {
  const showError = useConvexError();
  const tr = useTranslations("admin.accounts.ManagedAccountAdminPanel");
  const markCheckAsAdmin = useProjectMutation(
    api.comptes.markWarmupCheckAsAdmin,
  );
  const updateCompte = useProjectMutation(api.comptes.updateCompte);
  const [busy, setBusy] = useState(false);

  // Instant figé au montage : `Date.now()` en plein rendu est impur.
  const [now] = useState(() => Date.now());
  const status = getEffectiveStatus(compte);
  const isWarmup = status === "warmup";
  const dailyChecks = compte.warmupProtocol?.dailyChecks ?? [];
  // Durée SERVIE par le serveur (barème du projet + surcharge du compte).
  // Aucun recalcul côté écran : ce serait une seconde source de vérité.
  const targetDays = compte.targetDays;
  const progress = isWarmup ? warmupProgress(dailyChecks.length, targetDays) : null;
  // Fuseau de la CRÉATRICE rattachée, servi par listComptes. L'admin coche pour
  // elle : c'est son horloge à elle qui décide de « aujourd'hui », pas celle du
  // navigateur de l'équipe (c'est ce que fait aussi markWarmupCheckAsAdmin).
  const doneToday = checkedToday(dailyChecks, now, compte.creatorTimezone);
  const warmupDone = isWarmupCompleteForCompte(compte);

  async function handleCheck() {
    setBusy(true);
    try {
      await markCheckAsAdmin({ id: compte._id });
      toast.success(tr("checkDuJourValideEquipe"));
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    } finally {
      setBusy(false);
    }
  }

  async function handleActivate() {
    setBusy(true);
    try {
      await updateCompte({
        id: compte._id,
        status: "actif",
        warmupStartedAt: null,
      });
      toast.success(tr("passeEnActif", { handle: compte.handle }));
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card">
      <div className="ch">
        <h2 className="cti">
          <UsersIcon className="i" aria-hidden />
          {tr("compteGereParLEquipe")}
        </h2>
      </div>
      <p className="jv-createurs-desc">{tr("lEquipeTientCeCompte")}</p>

      {isWarmup ? (
        <div className="flex flex-col gap-4">
          {progress && (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[15px] font-semibold text-[var(--jv-tx)]">
                  {tr("jour", { day: progress.day, targetDays: progress.targetDays })}
                </span>
                {warmupDone ? (
                  <span className="st v">{tr("warmupTermineActiveLeCompte")}</span>
                ) : doneToday ? (
                  <span className="st ok">
                    <i />
                    {tr("faitAujourdHui")}
                  </span>
                ) : (
                  <span className="st w">{tr("aCocherAujourdHui")}</span>
                )}
              </div>
              <div className="pg">
                <i
                  style={{
                    width: `${Math.round(
                      (Math.min(dailyChecks.length, progress.targetDays) /
                        progress.targetDays) *
                        100,
                    )}%`,
                  }}
                />
              </div>
            </div>
          )}

          <div className="flex flex-col gap-2 sm:flex-row">
            {!warmupDone && (
              <button
                type="button"
                onClick={handleCheck}
                disabled={busy || doneToday}
                className="wp pp jv-createurs-h44 max-sm:w-full"
                data-testid="admin-warmup-check"
              >
                {busy ? (
                  <Loader2Icon className="animate-spin" aria-hidden />
                ) : (
                  <CheckCircle2Icon aria-hidden />
                )}
                {doneToday ? tr("warmupDuJourFait") : tr("cocherLeWarmupDuJour")}
              </button>
            )}
            {warmupDone && (
              <button
                type="button"
                onClick={handleActivate}
                disabled={busy}
                className="wp pp jv-createurs-h44 max-sm:w-full"
                data-testid="admin-activate-managed"
              >
                {busy && <Loader2Icon className="animate-spin" aria-hidden />}
                {tr("activerLeCompte")}
              </button>
            )}
          </div>
        </div>
      ) : status === "actif" ? (
        <p className="text-[15px] font-medium text-[var(--jv-pos)]">
          {tr("compteActifPretARecevoir")}
        </p>
      ) : (
        <p className="text-[14.5px] text-[var(--jv-tx2)]">
          {tr("compteAucunWarmupACocher", { status: status })}
        </p>
      )}
    </section>
  );
}
