"use client";

import { useState } from "react";

import {
  useProjectMutation,
  useProjectQueryEnVeille,
} from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import { MixedCurrencyNotice } from "@/components/MixedCurrencyNotice";
import { Skeleton } from "@/components/ui/skeleton";
import { formatMoney } from "@/lib/format-rate";
import { toast } from "sonner";
import { convexErrorMessage } from "@/lib/convex-error";
import {
  ChevronDownIcon,
  InfoIcon,
  Loader2Icon,
  RefreshCwIcon,
  WalletIcon,
} from "lucide-react";
import { useIntlLocale } from "@/lib/use-intl-locale";

/**
 * "2026-07" → "juillet 2026" (fr-FR). La clé vient du serveur, déjà découpée en
 * mois EUROPE/PARIS (convex/dateFr `monthKeyParis`) : ici on ne fait que rendre
 * une clé lisible, l'UTC de `Date.UTC`/`timeZone` ne sert qu'à neutraliser le
 * fuseau du navigateur sur un 1er du mois — il ne redécoupe rien.
 */
function formatMonth(period: string): string {
  const [y, m] = period.split("-").map(Number);
  if (!y || !m) return period;
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("fr-FR", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

/**
 * Revenu Whop NET (après frais Whop) du projet — carte affichée en tête des
 * Paiements (rentabilité P2). Le NET est le chiffre de pilotage, clairement
 * libellé « net (après frais Whop) » ; brut + frais + remboursements accessibles.
 * Rendue UNIQUEMENT si le projet a un mapping Whop (getWhopRevenue.configured).
 */
export function WhopRevenueCard() {
  const loc = useIntlLocale();
  const data = useProjectQueryEnVeille(api.whopSync.getWhopRevenue, {});
  const requestSync = useProjectMutation(api.whopSync.requestWhopSync);
  const [syncing, setSyncing] = useState(false);
  const [showHistory, setShowHistory] = useState(false);

  if (data === undefined) return <Skeleton className="h-40 w-full rounded-[28px]" />;
  // Projet sans mapping Whop → on n'affiche rien (pas de bruit sur les autres projets).
  if (!data.configured) return null;

  const current = data.months.find(
    (m) => m.period === data.currentPeriod,
  )?.summary;
  const net = current?.net ?? 0;
  const gross = current?.gross ?? 0;
  const fees = current?.fees ?? 0;
  // TVA que Whop prélève et reverse à l'État (prix TTC) : ni un frais, ni un
  // revenu. Montrée à part, et seulement quand il y en a.
  const tax = current?.tax ?? 0;
  const refunded = current?.refunded ?? 0;
  const count = current?.paymentCount ?? 0;
  // Revenu Whop : la devise vient de la donnée (jamais un défaut). Mois multi-devise
  // → currency null → montants sans symbole (jamais mélanger).
  const currency = current?.currency ?? null;
  // A5 — le drapeau du mois courant et celui du projet entier : un mois peut
  // être mono-devise dans un projet qui, lui, ne l'est pas.
  const mixedCurrency = current?.mixedCurrency ?? data.total.mixedCurrency;
  const mixedPresent = data.total.mixedCurrencyPresent;
  const history = data.months
    .filter((m) => m.period !== data.currentPeriod)
    .slice(0, 6);

  async function onSync() {
    setSyncing(true);
    try {
      const r = await requestSync({});
      toast.success(
        r.scheduled
          ? "Synchronisation Whop lancée — les montants se mettent à jour."
          : "Whop n'est pas configuré pour ce projet.",
      );
    } catch (e) {
      toast.error(convexErrorMessage(e, "Échec de la synchronisation Whop."));
    } finally {
      setSyncing(false);
    }
  }

  return (
    <article className="card">
      <MixedCurrencyNotice
        mixed={mixedCurrency}
        present={mixedPresent}
        conversions={(current ?? data.total).conversions}
        currency={(current ?? data.total).currency}
        currencies={data.total.currenciesPresent}
      />
      <div className="ch">
        <span className="cti">
          <WalletIcon className="i l" aria-hidden />
          Revenu Whop — {formatMonth(data.currentPeriod)}
        </span>
        <div className="ca">
          <button type="button" className="sp jv-argent-sp" onClick={onSync} disabled={syncing}>
            {syncing ? (
              <Loader2Icon className="size-4 animate-spin" />
            ) : (
              <RefreshCwIcon className="size-4" />
            )}
            Synchroniser
          </button>
        </div>
      </div>

      <div className="jv-argent-whop">
        <div className="kl">
          <span className="big m tabular-nums">{formatMoney(net, currency, loc)}</span>
          <span className="mut inline-flex items-center gap-1.5">
            <InfoIcon className="size-4 shrink-0" />
            {tax > 0 ? "Net — après TVA et frais Whop" : "Net — après frais Whop"}
            {count > 0 && ` · ${count} paiement${count > 1 ? "s" : ""}`}
          </span>
        </div>
        <div className="tiles">
          <div className="tile">
            <span className="tl">Brut</span>
            <span className="tv tabular-nums">{formatMoney(gross, currency, loc)}</span>
          </div>
          {tax > 0 && (
            <div className="tile">
              <span className="tl">TVA</span>
              <span className="tv tabular-nums">−{formatMoney(tax, currency, loc)}</span>
            </div>
          )}
          <div className="tile">
            <span className="tl">Frais Whop</span>
            <span className="tv tabular-nums">−{formatMoney(fees, currency, loc)}</span>
          </div>
          {refunded > 0 && (
            <div className="tile">
              <span className="tl">Remboursements</span>
              <span className="tv tabular-nums">−{formatMoney(refunded, currency, loc)}</span>
            </div>
          )}
        </div>
      </div>

      {count === 0 && (
        <p className="mut3 text-[14px]">
          Aucun paiement Whop importé ce mois-ci. L&apos;ingestion tourne chaque
          heure.
        </p>
      )}

      {history.length > 0 && (
        <div className="flex flex-col gap-3">
          <button
            type="button"
            onClick={() => setShowHistory((v) => !v)}
            aria-expanded={showHistory}
            className="more self-start"
          >
            {showHistory ? "Masquer" : "Voir"} l&apos;historique ({history.length}{" "}
            mois)
            <ChevronDownIcon className={showHistory ? "size-4 rotate-180" : "size-4"} aria-hidden />
          </button>
          {showHistory && (
            <div className="tw">
              <table className="tb">
                <tbody>
                  {history.map((m) => (
                    <tr key={m.period}>
                      <td>{formatMonth(m.period)}</td>
                      <td className="nu tabular-nums">
                        <b>{formatMoney(m.summary.net, m.summary.currency, loc)}</b>
                        <span className="mut3">
                          {" "}
                          net · brut {formatMoney(m.summary.gross, m.summary.currency, loc)}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </article>
  );
}
