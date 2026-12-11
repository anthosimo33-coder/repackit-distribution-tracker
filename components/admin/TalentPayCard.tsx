"use client";

import { useState } from "react";
import { toast } from "sonner";
import { CheckIcon, Loader2Icon, UsersIcon } from "lucide-react";
import { useProjectMutation, useProjectQuery } from "@/components/project/use-project-convex";
import { useProject } from "@/components/project/ProjectProvider";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { CreatorAvatar } from "@/components/creators/CreatorAvatar";
import { Skeleton } from "@/components/ui/skeleton";
import { formatMoney } from "@/lib/format-rate";
import { formatDateFr } from "@/convex/dateFr";
import { convexErrorMessage } from "@/lib/convex-error";
import { useIntlLocale } from "@/lib/use-intl-locale";

/**
 * FORFAITS DES TALENTS — le second chemin de lecture de l'écran Paiements.
 *
 * Un talent ne publie jamais, donc `cyclePaymentsForCreator` rend `[]` pour lui
 * et il est absent du tableau des cycles. C'est le « coût accepté » annoncé par
 * l'arbitrage B3, et il s'arrête à cette carte : le tableau des partenaires
 * n'est pas élargi.
 *
 * ⚠️ LE RÉCAP EST TOUJOURS AFFICHÉ, pas derrière un seuil. Un talent activé le
 * 28 et arrêté le 3 doit DEUX mois pleins pour sept jours couverts — c'est la
 * conséquence assumée de la règle « mois d'entrée et de sortie payés en
 * entier ». Le montant est rendu à côté des jours parce que c'est LUI qui fait
 * hésiter, pas le nombre de mois, et qu'il doit se lire AVANT le virement.
 */
export function TalentPayCard() {
  const recaps = useProjectQuery(api.talentPay.listTalentPay, {});
  const currency = useProject().project.payCurrency;

  if (recaps === undefined) return <Skeleton className="h-40 w-full rounded-[28px]" />;
  // Aucun talent activé : pas de carte vide. Manon (onboarding) n'apparaît pas
  // tant qu'elle n'est pas activée — une ligne à 0 € se lirait « forfait nul ».
  if (recaps.length === 0) return null;

  return (
    <article className="card">
      <div className="ch">
        <span className="cti">
          <UsersIcon className="i l" aria-hidden />
          Forfaits des talents
        </span>
        <span className="mut">
          Forfait mensuel — mois d&apos;entrée et de sortie payés en entier.
          Aucun prorata.
        </span>
      </div>
      <div className="flex flex-col gap-3">
        {recaps.map((r) => (
          <TalentRecap key={r.creatorId} recap={r} currency={r.currency ?? currency} />
        ))}
      </div>
    </article>
  );
}

type Recap = NonNullable<
  ReturnType<typeof useProjectQuery<typeof api.talentPay.listTalentPay>>
>[number];

function TalentRecap({
  recap,
  currency,
}: {
  recap: Recap;
  currency: string | null | undefined;
}) {
  const loc = useIntlLocale();
  const payer = useProjectMutation(api.payments.markTalentMonthPaid);
  const [busy, setBusy] = useState<string | null>(null);

  async function onPay(period: string) {
    setBusy(period);
    try {
      const res = await payer({
        creatorId: recap.creatorId as Id<"creators">,
        period,
      });
      toast.success(
        res.alreadyPaid
          ? "Ce mois était déjà payé."
          : `Forfait marqué payé — ${formatMoney(res.amount, currency, loc)}.`,
      );
    } catch (e) {
      toast.error(convexErrorMessage(e, "Échec du marquage"));
    } finally {
      setBusy(null);
    }
  }

  const dus = recap.months.filter((m) => m.status === "due");

  return (
    <div className="jv-argent-talent">
      <div className="tx">
        <CreatorAvatar name={recap.creatorName} avatarUrl={null} jv />
        <span className="txm">
          <span className="n">{recap.creatorName}</span>
          {/* LE RÉCAP EN TOUTES LETTRES — nombre de mois, montant, jours couverts,
              et les deux dates. C'est ce qui doit se lire avant le virement. */}
          <span className="s jv-argent-wrap" data-testid="talent-recap">
            <span>
              <strong className="tabular-nums">{dus.length} mois de forfait dus</strong>
              {dus.length > 0 && (
                <>
                  {" — "}
                  <strong className="tabular-nums">{formatMoney(recap.totalDue, currency, loc)}</strong>
                  {recap.daysCovered !== null && <> pour {recap.daysCovered} jours couverts</>}
                </>
              )}
              {recap.startAt !== null && <> — activée le {formatDateFr(recap.startAt)}</>}
              {recap.endAt !== null && <>, arrêtée le {formatDateFr(recap.endAt)}</>}
            </span>
          </span>
        </span>
        {recap.endAt !== null && <span className="tg jv-argent-k0">arrêtée</span>}
      </div>

      <div className="tw">
        <table className="tb">
          <tbody>
            {recap.months.map((m) => (
              <tr key={m.period}>
                <td>
                  <span className="inline-flex flex-wrap items-center gap-2">
                    {m.label}
                    {m.current && <span className="tg v">en cours</span>}
                  </span>
                </td>
                {/* Le compte de rushes est AFFICHÉ, jamais calculé dans le
                    montant : un mois à 0 rush est dû, et c'est précisément le cas
                    où l'admin doit le voir avant de cliquer. */}
                <td className="mut">
                  {m.rushCount} rush{m.rushCount > 1 ? "es" : ""}
                </td>
                <td className="nu tabular-nums">
                  <b>{formatMoney(m.amount, currency, loc)}</b>
                </td>
                <td className="nu">
                  {m.status === "paid" ? (
                    <span className="st ok">
                      <CheckIcon className="i" aria-hidden />
                      payé
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="sp jv-argent-sp"
                      disabled={busy !== null}
                      onClick={() => onPay(m.period)}
                    >
                      {busy === m.period && <Loader2Icon className="size-3.5 animate-spin" />}
                      Marquer payé
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
