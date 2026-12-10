"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { formatMoney, formatMoneyWhole } from "@/lib/format-rate";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { cn } from "@/lib/utils";
import { firstName, niceAxis, type Parts } from "./model";

const NS = "admin.money.Paiements";
/** Écart entre barres : 14 px (maquette), 6 px sur téléphone — cf `.jv-argent-chart` dans argent.css. */
const G = "var(--jv-argent-g)";

export type DueBar = {
  id: string;
  name: string;
  parts: Parts & { total: number };
  /** Reste à verser (acomptes déduits) — la hauteur de la barre. */
  remaining: number;
  advances: number;
  /** « 10/11 → 10/12 » pour un cycle, sinon le nombre de cycles ouverts. */
  range: string | null;
  cycles: number;
  /** Fin du cycle ouvert le plus proche : la barre choisie d'office est la prochaine à payer. */
  nextEnd: number;
};

/** Code ISO d'une devise de paie, pour le sélecteur ICU (« eur », « usd »…). */
const code = (c: string | null | undefined) => (c ?? "").toLowerCase() || "other";

/**
 * « DÛ PAR CRÉATEUR » — les plus gros restes à verser dans la devise principale,
 * empilés fixe / CPM / bonus. La barre choisie (la prochaine à se clore, ou
 * celle qu'on survole) porte la bulle de détail. Les créateurs payés dans une
 * autre devise ne se mélangent pas aux barres : le pied dit où ils sont.
 */
export function DueChart({
  bars,
  currency,
  otherCurrencyCreators,
  otherCurrency,
}: {
  bars: DueBar[];
  currency: string | null | undefined;
  otherCurrencyCreators: number;
  /** La devise des autres, si elle est unique ; `null` s'il y en a plusieurs. */
  otherCurrency: string | null;
}) {
  const t = useTranslations(NS);
  const tc = useTranslations("admin.money.CancelDue");
  const loc = useIntlLocale();
  const n = bars.length;
  const defaut = n === 0 ? 0 : bars.reduce((best, b, i) => (b.nextEnd < bars[best].nextEnd ? i : best), 0);
  const [choisi, setChoisi] = useState<string | null>(null);
  const selIdx = Math.max(0, bars.findIndex((b) => b.id === choisi));
  const sel = choisi !== null && bars.some((b) => b.id === choisi) ? selIdx : defaut;

  const max = Math.max(0, ...bars.map((b) => b.remaining));
  const axe = niceAxis(max);
  const top = axe[axe.length - 1] || 1;
  const pct = (v: number) => (Math.min(v, top) / top) * 100;
  const devise = t("graphe.devise", { currency: code(currency), code: (currency ?? "").toUpperCase() });

  const b = bars[sel];
  // La bulle se pose à droite de la barre choisie ; sur les dernières barres
  // elle bascule à gauche pour ne pas sortir de la carte.
  const aGauche = n > 0 && sel >= n - 3 && sel >= 2;
  const h = b ? pct(b.remaining) : 0;
  const tipStyle: React.CSSProperties = b
    ? {
        left: aGauche
          ? `calc((100% - ${n - 1} * ${G}) * ${(sel / n).toFixed(4)} + ${sel} * ${G} - 16px)`
          : `calc((100% - ${n - 1} * ${G}) * ${((sel + 1) / n).toFixed(4)} + ${sel} * ${G} + 16px)`,
        bottom: `clamp(0px, calc(${h.toFixed(1)}% - 70px), calc(100% - 170px))`,
        transform: aGauche ? "translateX(-100%)" : undefined,
      }
    : {};

  const ligne = (label: string, v: number) => (
    <span className="r" key={label}>
      {label}
      <b>{formatMoney(v, currency, loc)}</b>
    </span>
  );

  return (
    <article className="card jv-argent-chart" style={{ flex: "7 1 520px" }}>
      <div className="ch jv-argent-ch44">
        <span className="cti">{t("graphe.titre")}</span>
        <span className="mut">{t("graphe.sous", { n, devise })}</span>
      </div>
      {n === 0 ? (
        <p className="mut jv-argent-vide">{t("graphe.vide", { devise })}</p>
      ) : (
        <>
          <div className="plot jv-argent-plot">
            <div className="yax" aria-hidden>
              {axe.map((y) => (
                <span key={y} style={{ bottom: `${(y / top) * 100}%` }}>
                  {formatMoneyWhole(y, currency, loc)}
                </span>
              ))}
            </div>
            <div
              className="bars"
              style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))`, gap: G }}
            >
              {bars.map((bar, i) => {
                const segs = (
                  [
                    ["f", bar.parts.fixe],
                    ["c", bar.parts.cpm],
                    ["b", bar.parts.bonus],
                  ] as const
                ).filter(([, v]) => v > 0);
                return (
                  <button
                    key={bar.id}
                    type="button"
                    className="jv-argent-col"
                    aria-pressed={i === sel}
                    aria-label={t("graphe.barre", {
                      name: bar.name,
                      amount: formatMoney(bar.remaining, currency, loc),
                    })}
                    onClick={() => setChoisi(bar.id)}
                    onMouseEnter={() => setChoisi(bar.id)}
                    onFocus={() => setChoisi(bar.id)}
                  >
                    <span className={cn("stk", i === sel && "on")} style={{ height: `${pct(bar.remaining)}%` }}>
                      {segs.map(([k, v]) => (
                        <span key={k} className={cn("sg", k)} style={{ flexGrow: v }} />
                      ))}
                    </span>
                  </button>
                );
              })}
              {b && (
                <div className="tip2" style={tipStyle} aria-live="polite">
                  <span className="h">
                    <i />
                    {b.range
                      ? t("graphe.tipCycle", { name: firstName(b.name), range: b.range })
                      : t("graphe.tipCycles", { name: firstName(b.name), count: b.cycles })}
                  </span>
                  {ligne(t("graphe.total"), b.parts.total)}
                  {ligne(t("graphe.fixe"), b.parts.fixe)}
                  {ligne(tc("compoCpm"), b.parts.cpm)}
                  {b.parts.bonusVideo > 0 && ligne(t("graphe.bonusVideo"), b.parts.bonusVideo)}
                  {b.parts.paliers > 0 && ligne(t("graphe.paliers"), b.parts.paliers)}
                  {b.parts.defis > 0 && ligne(t("graphe.defis"), b.parts.defis)}
                  {(() => {
                    const autres = Math.max(
                      0,
                      Math.round((b.parts.bonus - b.parts.bonusVideo - b.parts.paliers - b.parts.defis) * 100) / 100,
                    );
                    return autres > 0 ? ligne(t("graphe.autres"), autres) : null;
                  })()}
                  {b.parts.bonus === 0 && ligne(t("graphe.bonusVideo"), 0)}
                  {b.advances > 0 && ligne(t("graphe.acomptes"), -b.advances)}
                </div>
              )}
            </div>
          </div>
          <div className="who48" style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))`, gap: G }}>
            {bars.map((bar, i) => (
              <span key={bar.id} className={cn("jv-argent-who", i === sel && "on")}>
                {firstName(bar.name)}
              </span>
            ))}
          </div>
        </>
      )}
      <div className="foot">
        <span className="lg">
          <span>
            <i className="q k-f" />
            {t("graphe.fixe")}
          </span>
          <span>
            <i className="q k-c" />
            {tc("compoCpm")}
          </span>
          <span>
            <i className="q k-b" />
            {t("graphe.bonus")}
          </span>
        </span>
        {otherCurrencyCreators > 0 && (
          <span>
            {t("graphe.autresDevises", {
              count: otherCurrencyCreators,
              devise:
                otherCurrency !== null
                  ? t("graphe.devise", { currency: code(otherCurrency), code: otherCurrency.toUpperCase() })
                  : t("graphe.autreDevise"),
            })}
          </span>
        )}
      </div>
    </article>
  );
}
