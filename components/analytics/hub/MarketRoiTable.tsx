"use client";

import { Fragment } from "react";
import { ChevronRightIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatMoney } from "@/lib/format-rate";
import { pct, pctFromFraction } from "@/lib/percent";
import { DECISION } from "@/lib/market-decision";
import {
  toDisplayAmount,
  type CurrencyContext,
} from "@/lib/currency-display";
import { ColLabel, Fleche } from "./HubPrimitives";
import { EXPLAIN } from "./explanations";
import type { DecidedMarket } from "./MarketDecisionBoard";
import { VERDICT_UI, compactViews, returnLabel } from "./marketVerdictUi";
import { useIntlLocale } from "@/lib/use-intl-locale";

/**
 * LE TABLEAU DE DÉCISION — une ligne par marché, dix colonnes qui servent à
 * trancher. Ce qui décrit le marché sans servir la décision de la semaine
 * (panier, cycles, survie, remboursement) vit dans le détail, pas ici.
 *
 * Une ligne se DÉPLIE sur place : créatrices, entonnoir, plans vendus. Le
 * tiroir existant (valeur, survie) reste à un clic, pour ne pas le recopier.
 */
export function MarketRoiTable({
  marches,
  devise,
  ctx,
  ouvert,
  onToggle,
  onDetail,
}: {
  marches: DecidedMarket[];
  devise: string | null;
  ctx: CurrencyContext;
  ouvert: string | null;
  onToggle: (key: string) => void;
  onDetail: (key: string) => void;
}) {
  const loc = useIntlLocale();
  const argent = (n: number | null) =>
    n === null ? "—" : formatMoney(n, devise ?? undefined, loc);

  return (
    <div className="tw">
      <table className="tb jv-analytics-pays-roi min-w-[1000px]">
        <thead>
          <tr>
            <th className="jv-analytics-pays-stick">Marché</th>
            <th className="nu">Créateurs</th>
            <th className="nu">
              <ColLabel label="Vues promo" info={EXPLAIN.marcheVuesPromo} />
            </th>
            <th className="nu">
              {/* Espace insécable : l'en-tête se replie sans couper « 1 000 ». */}
              <ColLabel label={"Coût / 1\u00a0000 vues"} info={EXPLAIN.marcheCout1000} />
            </th>
            <th className="nu on">
              <ColLabel label="RPM acquisition" info={EXPLAIN.marcheRpmAcquisition} />
            </th>
            <th className="nu">
              <ColLabel label="RPM encaissé" info={EXPLAIN.marcheRpmEncaisse} />
            </th>
            <th className="nu">
              <ColLabel label="Retour" info={EXPLAIN.marcheRetourAcquisition} />
            </th>
            <th className="nu">
              <ColLabel label="Nouveaux clients" info={EXPLAIN.marcheClients} />
            </th>
            <th className="nu">
              <ColLabel label="Où ça casse" info={EXPLAIN.marcheOuCaCasse} />
            </th>
            <th className="nu">Verdict</th>
          </tr>
        </thead>
        <tbody>
          {marches.map((m) => {
            const ui = VERDICT_UI[m.decision.verdict];
            const estOuvert = ouvert === m.key;
            const casse =
              m.decision.checkoutToClient !== null &&
              m.decision.checkoutToClient < DECISION.fixMaxCheckoutToClient;
            return (
              <Fragment key={m.key || "(hors marché)"}>
                <tr
                  onClick={() => onToggle(m.key)}
                  aria-expanded={estOuvert}
                  className="jv-analytics-click"
                >
                  <td className="jv-analytics-pays-stick">
                    <span className="flex items-center gap-2.5">
                      <ChevronRightIcon
                        className={cn(
                          "size-4 shrink-0 text-[var(--jv-tx3)] transition-transform motion-reduce:transition-none",
                          estOuvert && "rotate-90",
                        )}
                      />
                      <span className="min-w-0 max-w-[10.5rem] whitespace-normal">
                        <span className="block font-medium leading-snug">{m.label}</span>
                        {m.composed ? (
                          <span className="block text-[12px] leading-snug tracking-wide text-[var(--jv-tx3)]">
                            {m.countries.filter((c) => c !== null).join(" ")}
                          </span>
                        ) : null}
                      </span>
                    </span>
                  </td>
                  <td className="nu">{m.creators > 0 ? m.creators : "—"}</td>
                  <td className="nu">
                    {m.promoViews > 0 ? compactViews(m.promoViews, loc) : "—"}
                  </td>
                  <td className="nu">{argent(m.costPer1000)}</td>
                  <td className="nu font-semibold">
                    {argent(m.rpmAcquisition)}
                    {m.acquisitionValue?.estimated && m.rpmAcquisition !== null ? (
                      <span
                        className="ml-0.5 align-super text-[10px] font-normal text-[var(--jv-tx3)]"
                        title="Valeur à 30 j pas encore mûre : estimée sur le panier moyen"
                      >
                        est.
                      </span>
                    ) : null}
                  </td>
                  <td className="nu">{argent(m.rpmCollected)}</td>
                  <td className={cn("nu font-semibold", ui.text)}>
                    {returnLabel(m.acquisitionReturn, loc)}
                  </td>
                  <td className="nu">
                    {m.clients > 0 ? m.clients.toLocaleString(loc) : "—"}
                    <Variation value={m.deltaClients} />
                  </td>
                  <td className="nu text-[13px]">
                    {m.decision.visitToCheckout === null ? (
                      <span className="dim2">—</span>
                    ) : (
                      <span className="inline-grid grid-cols-[auto_auto] gap-x-2 text-left">
                        <span className="text-[var(--jv-tx3)]">→ checkout</span>
                        <span className="text-right">
                          {pctFromFraction(m.decision.visitToCheckout, loc)}
                        </span>
                        <span className="text-[var(--jv-tx3)]">→ client</span>
                        <span className={cn("text-right", casse && "neg font-semibold")}>
                          {pctFromFraction(m.decision.checkoutToClient, loc)}
                        </span>
                      </span>
                    )}
                  </td>
                  <td className="nu">
                    <span className={ui.pill}>
                      {m.key === "" ? "Hors marché" : ui.label}
                    </span>
                  </td>
                </tr>
                {estOuvert ? (
                  <tr className="jv-analytics-x">
                    <td colSpan={10} className="jv-analytics-wrap p-0">
                      <MarketRowDetail
                        m={m}
                        ctx={ctx}
                        argent={argent}
                        onDetail={() => onDetail(m.key)}
                      />
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Variation({ value }: { value: number | null }) {
  if (value === null || Math.abs(value) < 0.03) return null;
  const monte = value > 0;
  return (
    <span
      className={cn("ml-1.5 text-[12px] font-medium", monte ? "pos" : "neg")}
      title="Contre la période précédente de même durée"
    >
      {monte ? "▲" : "▼"}
      {Math.abs(Math.round(value * 100))}%
    </span>
  );
}

function MarketRowDetail({
  m,
  ctx,
  argent,
  onDetail,
}: {
  m: DecidedMarket;
  ctx: CurrencyContext;
  argent: (n: number | null) => string;
  onDetail: () => void;
}) {
  // Coût / 1 000 vues d'une créatrice, converti comme celui du marché.
  const loc = useIntlLocale();
  const coutPour1000 = (cost: number, views: number) => {
    const c = toDisplayAmount(cost, ctx);
    if (c === null || c.rate === null || views <= 0) return null;
    return (c.value / views) * 1000;
  };
  const etapes = [
    { label: "Visiteurs", n: m.visitors, taux: null as number | null },
    { label: "Checkout", n: m.checkouts, taux: m.decision.visitToCheckout },
    { label: "Client", n: m.trafficClients, taux: m.decision.checkoutToClient },
  ];
  const maxEtape = Math.max(1, m.visitors);

  return (
    <div className="grid gap-6 px-4 py-5 sm:pl-11 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)]">
      <div className="flex min-w-0 flex-col gap-2.5">
        <h4 className="jv-analytics-pays-cap">Créateurs · {m.creatorsDetail.length}</h4>
        {m.creatorsDetail.length === 0 ? (
          <p className="text-[13.5px] text-[var(--jv-tx3)]">Aucune vidéo promo sur la période.</p>
        ) : (
          <table className="tb jv-analytics-pays-mini">
            <thead>
              <tr>
                <th>Créateur</th>
                <th className="nu">Vidéos</th>
                <th className="nu">Vues promo</th>
                <th className="nu">Part</th>
                <th className="nu">Coût / 1 000 vues</th>
              </tr>
            </thead>
            <tbody>
              {m.creatorsDetail.map((c) => {
                const cp = coutPour1000(c.promoCost, c.promoViews);
                // « Cher » = plus du double du marché : à réaffecter en premier.
                const cher =
                  cp !== null && m.costPer1000 !== null && cp > 2 * m.costPer1000;
                const part = m.promoViews > 0 ? c.promoViews / m.promoViews : 0;
                return (
                  <tr key={c.creatorId}>
                    <td>{c.name}</td>
                    <td className="nu">{c.videos}</td>
                    <td className="nu">{compactViews(c.promoViews, loc)}</td>
                    <td className="nu">
                      <span className="inline-flex items-center gap-2">
                        <span className="jv-analytics-hbar hidden h-1.5 w-14 sm:inline-block">
                          <i style={{ width: `${Math.round(part * 100)}%` }} />
                        </span>
                        <span>{pct(Math.round(part * 100), loc)}</span>
                      </span>
                    </td>
                    <td className="nu">
                      {argent(cp)}
                      {cher ? <span className="tg r ml-1.5">cher</span> : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <p className="jv-analytics-foot text-[12.5px]">
          Coût = toute sa paie promo : fixe, CPM, bonus par vidéo, paliers et
          primes de défi. Pas de revenu par créateur : un client n&apos;est pas
          rattaché à la vidéo qui l&apos;a amené. « cher » = plus du double du
          coût / 1 000 vues du marché.
        </p>
      </div>

      <div className="flex min-w-0 flex-col gap-2.5">
        <h4 className="jv-analytics-pays-cap">Entonnoir</h4>
        {m.visitors === 0 ? (
          <p className="text-[13.5px] text-[var(--jv-tx3)]">Aucun visiteur mesuré.</p>
        ) : (
          <div className="flex flex-col gap-2.5">
            {etapes.map((e) => {
              const faible =
                e.label === "Client" &&
                e.taux !== null &&
                e.taux < DECISION.fixMaxCheckoutToClient;
              return (
                <div
                  key={e.label}
                  className="grid grid-cols-[72px_1fr_auto] items-center gap-2 text-[13px]"
                >
                  <span className="text-[var(--jv-tx2)]">{e.label}</span>
                  <span className="jv-analytics-hbar h-2">
                    <i style={{ width: `${Math.max(2, (e.n / maxEtape) * 100)}%` }} />
                  </span>
                  <span
                    className={cn(
                      "min-w-[84px] text-right tabular-nums",
                      faible ? "neg font-semibold" : "text-[var(--jv-tx2)]",
                    )}
                  >
                    {e.n.toLocaleString(loc)}
                    {e.taux === null ? "" : ` · ${pctFromFraction(e.taux, loc)}`}
                  </span>
                </div>
              );
            })}
          </div>
        )}
        <p className="jv-analytics-foot text-[12.5px]">
          Pays de connexion (PostHog) : ces clients ne sont pas ceux de Whop.
        </p>
      </div>

      <div className="flex min-w-0 flex-col gap-2.5">
        <h4 className="jv-analytics-pays-cap">Plans vendus</h4>
        {m.plans.filter((p) => p.clients > 0).length === 0 ? (
          <p className="text-[13.5px] text-[var(--jv-tx3)]">Aucun nouveau client sur la période.</p>
        ) : (
          <ul className="flex flex-col gap-2 text-[13.5px]">
            {m.plans
              .filter((p) => p.clients > 0)
              .map((p) => (
                <li key={p.planId} className="flex items-start justify-between gap-3">
                  <span className="min-w-0">
                    <span className="block truncate">{p.label ?? p.planId}</span>
                    <span className="text-[12.5px] tabular-nums text-[var(--jv-tx3)]">
                      {p.localPrice
                        ? `${p.localPrice.amount.toLocaleString(loc)} ${p.localPrice.currency} ≈ ${argent(p.price)}`
                        : argent(p.price)}
                    </span>
                  </span>
                  <span className="font-medium tabular-nums">{p.clients}</span>
                </li>
              ))}
          </ul>
        )}
        <button type="button" className="ol mt-1 self-start" onClick={onDetail}>
          Valeur, survie, remboursement
          <Fleche up className="s" />
        </button>
      </div>
    </div>
  );
}
