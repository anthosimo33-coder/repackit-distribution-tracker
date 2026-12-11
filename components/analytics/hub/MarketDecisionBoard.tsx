"use client";

import { AlertTriangleIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatMoney } from "@/lib/format-rate";
import { pctFromFraction } from "@/lib/percent";
import { DECISION, type MarketVerdict } from "@/lib/market-decision";
import { VERDICT_UI, compactViews, returnLabel } from "./marketVerdictUi";
import { Fleche, HubCard, InfoDot } from "./HubPrimitives";
import { EXPLAIN } from "./explanations";

// Défini dans convex/marketDerive.ts (partagé avec l'outil MCP `marches`).
export type { DecidedMarket } from "@/convex/marketDerive";
import type { DecidedMarket } from "@/convex/marketDerive";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { pct } from "@/lib/percent";

/**
 * EN TÊTE DE L'ONGLET PAYS — le résumé, les alertes, puis la décision.
 *
 * Tout ce qui est plus bas (tableau, nuage, analyses) sert à VÉRIFIER ce bloc.
 * Les seuils de chaque colonne sont écrits sur la colonne : un verdict dont on
 * ne voit pas la règle se discute au lieu de se lire.
 */
export function MarketDecisionBoard({
  marches,
  devise,
  onOpen,
}: {
  marches: DecidedMarket[];
  devise: string | null;
  onOpen: (key: string) => void;
}) {
  const loc = useIntlLocale();
  const argent = (n: number | null) =>
    n === null ? "—" : formatMoney(n, devise ?? undefined, loc);

  // ── Résumé : des SOMMES, divisées une fois ─────────────────────────────
  const vues = marches.reduce((s, m) => s + m.promoViews, 0);
  const coutsConnus = marches.every(
    (m) => m.promoCost === 0 || m.promoCostComparable !== null,
  );
  const cout = coutsConnus
    ? marches.reduce((s, m) => s + (m.promoCostComparable ?? 0), 0)
    : null;
  const valeur = marches.reduce((s, m) => s + (m.acquisitionValue?.amount ?? 0), 0);
  const revenu = marches.reduce((s, m) => s + m.revenueNet, 0);
  const pour1000 = (n: number | null) => (n === null || vues <= 0 ? null : (n / vues) * 1000);
  const retour = cout !== null && cout > 0 ? valeur / cout : null;

  const reel = marches.filter((m) => m.key !== "");
  const parVerdict = (v: MarketVerdict) =>
    reel
      .filter((m) => m.decision.verdict === v)
      .sort((a, b) => (b.acquisitionReturn ?? 0) - (a.acquisitionReturn ?? 0));

  // Le repère des alertes : le meilleur passage checkout → client mesuré.
  const repere = reel
    .filter((m) => m.decision.checkoutToClient !== null && m.decision.verdict !== "reparer")
    .sort((a, b) => (b.decision.checkoutToClient ?? 0) - (a.decision.checkoutToClient ?? 0))[0];

  const lanes: { verdict: MarketVerdict; rule: string; empty: string }[] = [
    {
      verdict: "accelerer",
      rule: `retour ≥ ×${DECISION.goReturn} · ≥ ${DECISION.goClients} clients`,
      empty: "Aucun marché ne passe la barre.",
    },
    {
      verdict: "reparer",
      rule: `moins de ${pct(Math.round(DECISION.fixMaxCheckoutToClient * 100), loc)} des checkouts payent`,
      empty: "Aucun paiement qui casse.",
    },
    {
      verdict: "surveiller",
      rule: "rentable mais pas prouvé",
      empty: "Rien à surveiller.",
    },
    {
      verdict: "couper",
      rule: `retour < ×${String(DECISION.cutReturn).replace(".", ",")}`,
      empty: "Aucun marché à couper.",
    },
  ];
  const tropTot = parVerdict("trop_tot");

  return (
    <div className="flex flex-col gap-4">
      {/* Le résumé : quatre tuiles, le retour seul porte une couleur de sens. */}
      <HubCard>
        <div className="tiles c4">
          <Tuile
            label="Coût / 1 000 vues"
            value={argent(pour1000(cout))}
            hint={`${argent(cout)} de créateurs · ${compactViews(vues, loc)} vues promo`}
            info={EXPLAIN.paysResumeCout1000}
          />
          <Tuile
            label="RPM acquisition"
            value={argent(pour1000(valeur))}
            hint="valeur des clients gagnés, pour 1 000 vues promo"
            info={EXPLAIN.paysResumeRpmAcquisition}
          />
          <Tuile
            label="Retour"
            value={returnLabel(retour, loc)}
            tone={retour === null ? undefined : retour >= 1 ? "good" : "bad"}
            hint="valeur à 30 j des clients ÷ coût promo"
            info={EXPLAIN.paysResumeRetour}
          />
          <Tuile
            label="RPM encaissé"
            value={argent(pour1000(revenu))}
            hint="renouvellements compris, pour 1 000 vues promo"
            info={EXPLAIN.paysResumeRpmEncaisse}
          />
        </div>
      </HubCard>

      {parVerdict("reparer").map((m) => (
        <div key={m.key} className="jv-analytics-note w jv-analytics-pays-alerte" role="status">
          <AlertTriangleIcon />
          <div>
            <p>
              <strong>
                {m.label} : {m.checkouts.toLocaleString(loc)} checkouts,{" "}
                {m.trafficClients.toLocaleString(loc)} clients.
              </strong>
            </p>
            <p>
              {pctFromFraction(m.decision.checkoutToClient, loc)} des checkouts
              aboutissent
              {repere
                ? `, contre ${pctFromFraction(repere.decision.checkoutToClient, loc)} en ${repere.label}`
                : ""}
              . L&apos;audience ouvre le checkout
              {m.decision.visitToCheckout !== null
                ? ` (${pctFromFraction(m.decision.visitToCheckout, loc)} des visiteurs)`
                : ""}
              : c&apos;est le paiement qui casse, pas le marché.
            </p>
          </div>
          <button type="button" className="ol self-center" onClick={() => onOpen(m.key)}>
            Voir le marché
            <Fleche up className="s" />
          </button>
        </div>
      ))}

      <HubCard>
        <div className="ch">
          <h3 className="cti">
            Décision
            <InfoDot label="Décision">{EXPLAIN.paysDecision}</InfoDot>
          </h3>
          <p className="jv-analytics-sub">
            Retour = valeur à 30 j des clients gagnés ÷ coût promo · pas de verdict
            sous {formatMoney(DECISION.minSpend, devise ?? undefined, loc)} dépensés
          </p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {lanes.map((lane) => {
            const ui = VERDICT_UI[lane.verdict];
            const items = parVerdict(lane.verdict);
            return (
              <section
                key={lane.verdict}
                aria-label={ui.label}
                className="jv-analytics-pays-lane"
              >
                <header className="flex flex-col gap-1">
                  <h4 className="flex items-center gap-2 text-[15px] font-semibold">
                    <span className={cn("size-2.5 rounded-full", ui.dot)} />
                    {ui.label}
                  </h4>
                  <span className="text-[13px] text-[var(--jv-tx3)]">{lane.rule}</span>
                </header>
                {items.length === 0 ? (
                  <p className="py-2 text-[13.5px] text-[var(--jv-tx3)]">{lane.empty}</p>
                ) : (
                  items.map((m) => (
                    <button
                      key={m.key}
                      type="button"
                      onClick={() => onOpen(m.key)}
                      className="jv-analytics-pays-mk"
                    >
                      <span className="truncate text-[14.5px] font-semibold">
                        {m.label}
                      </span>
                      <span className={cn("text-[14.5px] font-semibold tabular-nums", ui.text)}>
                        {returnLabel(m.acquisitionReturn, loc)}
                        {m.acquisitionValue?.estimated ? (
                          <span className="ml-0.5 align-super text-[10px] font-normal text-[var(--jv-tx3)]">
                            est.
                          </span>
                        ) : null}
                      </span>
                      <span className="col-span-2 text-[13px] leading-snug text-[var(--jv-tx2)]">
                        {m.clients.toLocaleString(loc)} client
                        {m.clients > 1 ? "s" : ""} · 1 000 vues valent{" "}
                        {argent(m.rpmAcquisition)} et coûtent {argent(m.costPer1000)}
                      </span>
                    </button>
                  ))
                )}
              </section>
            );
          })}
        </div>
        {tropTot.length > 0 ? (
          <div className="chips items-center">
            <span className="text-[13.5px] text-[var(--jv-tx2)]">Trop tôt pour juger :</span>
            {tropTot.map((m) => (
              <button
                key={m.key}
                type="button"
                onClick={() => onOpen(m.key)}
                className="fc"
              >
                {m.label} · {argent(m.promoCostComparable)}
              </button>
            ))}
          </div>
        ) : null}
      </HubCard>
    </div>
  );
}

function Tuile({
  label,
  value,
  hint,
  tone,
  info,
}: {
  label: string;
  value: string;
  hint: string;
  tone?: "good" | "bad";
  /** Explication simple, ouverte au clic sur le « i ». */
  info: string;
}) {
  return (
    <div className="tile">
      <span className="tl">
        {label}
        <InfoDot label={label}>{info}</InfoDot>
      </span>
      <span
        className={cn(
          "tv",
          tone === "good" ? "pos" : tone === "bad" ? "neg" : undefined,
        )}
      >
        {value}
      </span>
      <span className="jv-analytics-hint">{hint}</span>
    </div>
  );
}
