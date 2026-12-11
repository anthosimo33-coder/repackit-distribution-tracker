"use client";

import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { formatNumber } from "@/lib/format";
import { formatMoney } from "@/lib/format-rate";
import { pctFromFraction } from "@/lib/percent";
import { isoCountryLabel } from "@/lib/country-name";
import { countryFlag } from "@/lib/countries";
import { convertedValue, toDisplayAmount, type CurrencyContext } from "@/lib/currency-display";
import type { MarketDerived } from "@/lib/market-aggregate";
import { classeDrapeau } from "./marketVerdictUi";
import { useIntlLocale } from "@/lib/use-intl-locale";

/** Un ratio — « 1,71 » (« 1.71 » en anglais), comme les montants de la même carte. */
const ratio = (n: number, loc: string, d = 2) =>
  n.toLocaleString(loc, { minimumFractionDigits: d, maximumFractionDigits: d });

/**
 * LE DÉTAIL D'UN MARCHÉ — tout ce que les onze colonnes ne peuvent pas tenir.
 *
 * Ouvert au clic d'une bulle, d'une barre ou d'une ligne. Il répond à la
 * question suivante : « celui-là, pourquoi ? » — la rétention explique une
 * valeur qui décroche, le mix de plans explique un panier bas, les créatrices
 * expliquent un coût.
 *
 * ⚠️ DEUX POPULATIONS DANS LE MÊME PANNEAU, et il le dit en toutes lettres.
 * Visiteurs et conversion viennent du pays de CONNEXION ; tout le reste, du pays
 * de FACTURATION. Le panneau les met côte à côte parce que c'est la même
 * décision, jamais parce que ce sont les mêmes gens — et aucune ligne ne divise
 * l'une par l'autre.
 */
export function MarketDetailSheet({
  marche,
  ctx,
  devise,
  onClose,
}: {
  marche: MarketDerived | null;
  ctx: CurrencyContext;
  devise: string | null;
  onClose: () => void;
}) {
  const loc = useIntlLocale();
  const argent = (n: number) => formatMoney(n, devise ?? undefined, loc);
  const cout = (n: number) => convertedValue(toDisplayAmount(n, ctx), loc);

  return (
    <Sheet open={marche !== null} onOpenChange={(o) => !o && onClose()}>
      {/* `jv` : le panneau est rendu dans <body>, hors du conteneur de l'admin. */}
      <SheetContent
        side="right"
        className="jv w-full gap-0 overflow-y-auto bg-[var(--jv-card-solid)] p-0 sm:max-w-md sm:rounded-l-[28px]"
        data-testid="market-detail-sheet"
      >
        {marche === null ? null : (
          <>
            <SheetHeader className="gap-2 border-b border-[var(--jv-line)] px-6 pb-5 pt-6">
              <SheetTitle className="break-words text-[24px] font-semibold tracking-[-0.03em] text-[var(--jv-tx)]">
                {marche.label}
              </SheetTitle>
              <SheetDescription className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[14px] text-[var(--jv-tx2)]">
                {marche.composed
                  ? marche.countries
                      .filter((c): c is string => c !== null)
                      .map((c, i) => {
                        const dessin = classeDrapeau(c);
                        return (
                          <span key={c} className="inline-flex items-center gap-1.5">
                            {i > 0 ? <span>+</span> : null}
                            {dessin ? (
                              <span className={dessin} aria-hidden="true" />
                            ) : (
                              <span className="jv-analytics-pays-emo" aria-hidden="true">
                                {countryFlag(c)}
                              </span>
                            )}
                            {isoCountryLabel(c)}
                          </span>
                        );
                      })
                  : "Pays seul"}
              </SheetDescription>
            </SheetHeader>

            <Section titre="Ce qu'il rend">
              <Paires
                items={[
                  ["Revenu net", argent(marche.revenueNet)],
                  ["Coût créateurs", marche.cost === 0 ? "aucun" : cout(marche.cost)],
                  ["Retour", marche.retour === null ? "—" : ratio(marche.retour, loc)],
                  [
                    "Remboursé",
                    marche.payback.state === "gratuit"
                      ? "immédiat"
                      : marche.payback.state === "jamais"
                        ? "jamais"
                        : marche.payback.day === null
                          ? "—"
                          : `J+${marche.payback.day}`,
                  ],
                ]}
              />
            </Section>

            <Section titre="Ses clients">
              <Paires
                items={[
                  ["Clients acquis", formatNumber(marche.clients, loc)],
                  [
                    "Coût par client",
                    marche.cac === null
                      ? "—"
                      : marche.cac === 0
                        ? "aucun"
                        : argent(marche.cac),
                  ],
                  ["Panier moyen", marche.basket === null ? "—" : argent(marche.basket)],
                  ["Cycles par client", marche.cycles === null ? "—" : ratio(marche.cycles, loc, 1)],
                  ...marche.value
                    .filter((v) => v.day === 30 || v.day === 90)
                    .map(
                      (v) =>
                        [
                          `Valeur à ${v.day} j`,
                          v.value === null
                            ? `— (${v.mature} mûrs)`
                            : `${argent(v.value)} · ${v.mature}`,
                        ] as [string, string],
                    ),
                ]}
              />
            </Section>

            <Section titre="Combien restent abonnés">
              <div className="flex items-end gap-3">
                {marche.survival.map((s) => (
                  <div key={s.day} className="flex flex-1 flex-col items-center gap-2">
                    {/* Barre de la maquette : la pilule violette dans sa piste. */}
                    <div className="flex h-24 w-full items-end overflow-hidden rounded-[14px] bg-[var(--jv-pg-track)]">
                      <div
                        className="bar hi w-full"
                        style={{
                          height: `${Math.max(3, (s.rate ?? 0) * 100).toFixed(0)}%`,
                          minHeight: 0,
                        }}
                      />
                    </div>
                    <span className="text-[14px] font-semibold tabular-nums">
                      {s.rate === null ? "—" : pctFromFraction(s.rate, loc)}
                    </span>
                    <span className="text-[12px] text-[var(--jv-tx3)]">J+{s.day}</span>
                  </div>
                ))}
              </div>
              <p className="jv-analytics-foot mt-3 text-[12.5px]">
                Une résiliation ne compte que le jour où l&apos;accès s&apos;arrête
                vraiment, pas le jour où elle est demandée.
              </p>
            </Section>

            <Section titre="Ce qu'ils achètent">
              {marche.plans.length === 0 ? (
                <p className="text-[13.5px] text-[var(--jv-tx3)]">
                  Aucun paiement encaissé sur ce marché.
                </p>
              ) : (
                <div className="flex flex-col gap-2.5">
                  {marche.plans.map((p) => (
                    <div
                      key={p.planId}
                      className="grid grid-cols-[5rem_1fr_3rem] items-center gap-3 text-[13.5px]"
                    >
                      <span className="tabular-nums text-[var(--jv-tx2)]">
                        {argent(p.price)}
                      </span>
                      <span className="jv-analytics-hbar">
                        <i style={{ width: `${(p.share * 100).toFixed(0)}%` }} />
                      </span>
                      <span className="text-right tabular-nums text-[var(--jv-tx2)]">
                        {pctFromFraction(p.share, loc)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </Section>

            <Section titre="Ce qu'on y met" dernier>
              <Paires
                items={[
                  ["Créateurs qui le visent", marche.creators === 0 ? "aucune" : formatNumber(marche.creators, loc)],
                  ["Vidéos publiées", formatNumber(marche.videos, loc)],
                  ["Visiteurs", formatNumber(marche.visitors, loc)],
                  [
                    "Conversion",
                    marche.conversion === null
                      ? "trop peu"
                      : pctFromFraction(marche.conversion, loc),
                  ],
                ]}
              />
              <p className="jv-analytics-foot mt-3 text-[12.5px]">
                Visiteurs et conversion viennent du pays de <strong>connexion</strong> ;
                tout le reste de ce panneau, du pays de <strong>facturation</strong>.
                Deux populations, jamais divisées l&apos;une par l&apos;autre.
              </p>
            </Section>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

function Section({
  titre,
  dernier,
  children,
}: {
  titre: string;
  dernier?: boolean;
  children: React.ReactNode;
}) {
  return (
    <section
      className={
        dernier ? "px-6 py-5" : "border-b border-[var(--jv-line)] px-6 py-5"
      }
    >
      <h3 className="jv-analytics-pays-cap mb-3">{titre}</h3>
      {children}
    </section>
  );
}

function Paires({ items }: { items: [string, string][] }) {
  return (
    <dl className="tiles c2">
      {items.map(([k, v]) => (
        <div key={k} className="tile gap-1.5 px-3.5 py-3">
          <dt className="tl jv-analytics-wrap text-[13px]">{k}</dt>
          <dd className="truncate text-[18px] font-semibold tracking-[-0.02em] tabular-nums">
            {v}
          </dd>
        </div>
      ))}
    </dl>
  );
}
