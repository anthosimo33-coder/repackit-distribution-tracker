"use client";

import { useTranslations } from "next-intl";
import { InfoTip } from "@/components/InfoTip";
import { VAT_THRESHOLDS_EUR } from "@/convex/comptaMath";
import { buildComptaRecap } from "@/lib/compta-recap";
import { cn } from "@/lib/utils";
import { useComptaFormat } from "./compta-format";
import type { ComptaOverview } from "./ComptaPage";

/**
 * CA BRUT CUMULÉ de l'exercice face aux deux seuils (franchise TVA, services).
 * Jauge de 0 à max(45 000 €, projection) : l'encaissé en plein, la projection
 * au 31 déc. hachurée, la zone entre les seuils en ambre, au-delà en rouge.
 * Les seuils sont en euros : sans référence en euros, seul le cumul s'affiche.
 */
export function ComptaThresholdCard({ data }: { data: ComptaOverview }) {
  const t = useTranslations("admin.money.Compta.threshold");
  const f = useComptaFormat();
  const v = data.thresholds;
  const cur = data.currency;

  if (v === null) {
    return (
      <article className="card jv-argent-c-main">
        <div className="ch">
          <h2 className="cti">{t("cumulOnly")}</h2>
        </div>
        <div className="big">{f.money(data.totals.gross, cur)}</div>
        <p className="foot">{t("notEur")}</p>
      </article>
    );
  }

  const { base, majored } = VAT_THRESHOLDS_EUR;
  const scaleMax = Math.max(45_000, (v.endOfYear ?? 0) * 1.05, v.cumul * 1.05);
  const pos = (x: number) => `${(Math.min(Math.max(x, 0), scaleMax) / scaleMax) * 100}%`;
  const statusTone = v.status === "below" ? "g" : v.status === "between" ? "a" : "r";
  const statusLabel =
    v.status === "below" ? t("statusBelow") : v.status === "between" ? t("statusBetween") : t("statusAbove");
  const isCurrentYear = data.today.startsWith(String(data.year));
  // « aujourd'hui » sous la jauge seulement s'il ne chevauche ni 0 ni les seuils.
  const cumulShare = v.cumul / scaleMax;
  const showToday = isCurrentYear && cumulShare > 0.06 && 0.7 > cumulShare;

  const thresholdHint = (th: typeof v.base) =>
    th.reached
      ? t("crossedOn", { date: f.dayMonth(th.reachedOn!) })
      : th.reachedOn
        ? t("reachedOn", { date: f.dayMonth(th.reachedOn) })
        : isCurrentYear && v.dailyRate !== null && v.dailyRate > 0
          ? t("notThisYear")
          : "—";

  return (
    <article className="card jv-argent-c-main" data-testid="compta-threshold-card">
      <div className="ch">
        <h2 className="cti">
          {t("title", { year: data.year })}
          <InfoTip label={t("infoLabel")}>
            {t("info", { base: f.whole(base, cur), majored: f.whole(majored, cur) })}
          </InfoTip>
        </h2>
        <div className="ca">
          <span className={cn("tg", statusTone)}>{statusLabel}</span>
        </div>
      </div>

      <div className="kl">
        <div className="big" data-testid="compta-gross-cumul">
          {f.money(v.cumul, cur)}
        </div>
        <span className="mut">
          {isCurrentYear
            ? t("sub", { date: f.dayMonth(data.today), pct: f.pct(v.cumul / base) })
            : t("subClosed", { year: data.year, pct: f.pct(v.cumul / base) })}
        </span>
      </div>

      <div>
        <div className="jv-argent-c-gauge">
          <span className="jv-argent-c-gz a" style={{ left: pos(base), width: `calc(${pos(majored)} - ${pos(base)})` }} />
          <span className="jv-argent-c-gz r" style={{ left: pos(majored), right: 0 }} />
          {v.endOfYear !== null && v.endOfYear > v.cumul && (
            <span className="jv-argent-c-gproj" style={{ width: pos(v.endOfYear) }} />
          )}
          <span className="jv-argent-c-gfill" style={{ width: pos(v.cumul) }} />
          {[base, majored].map((th, i) => (
            <span key={th} className={cn("jv-argent-c-gmk", i === 0 ? "a" : "r")} style={{ left: pos(th) }} />
          ))}
        </div>
        <div className="jv-argent-c-gax">
          <span className="left-0">{f.whole(0, cur)}</span>
          {showToday && (
            <span className="jv-argent-c-gtoday -translate-x-1/2" style={{ left: pos(v.cumul) }}>
              {t("today")}
            </span>
          )}
          <span className="jv-argent-c-ga -translate-x-full pr-1.5" style={{ left: pos(base) }}>
            {f.whole(base, cur)}
          </span>
          {/* Près du bord droit, l'étiquette s'aligne sur la fin de la jauge :
              posée à droite du repère, elle sortait de la carte sur téléphone. */}
          <span
            className={cn("jv-argent-c-gr", majored / scaleMax > 0.8 ? "right-0" : "pl-1.5")}
            style={majored / scaleMax > 0.8 ? undefined : { left: pos(majored) }}
          >
            {f.whole(majored, cur)}
          </span>
        </div>
      </div>

      <div className="lg jv-argent-c-lg">
        <span>
          <i className="q jv-argent-c-kfill" />
          {t("legendCashed")}
        </span>
        {v.endOfYear !== null && (
          <span>
            <i className="q jv-argent-c-khatch" />
            {t("legendProjection")}
          </span>
        )}
        <span>
          <i className="q jv-argent-c-kwarn" />
          {t("legendBetween")}
        </span>
        <span>
          <i className="q jv-argent-c-kneg" />
          {t("legendAbove")}
        </span>
      </div>

      <div className="tiles">
        <Stat
          label={t("remaining", { threshold: f.whole(base, cur) })}
          value={f.money(v.base.remaining, cur)}
          hint={thresholdHint(v.base)}
          tone="amber"
        />
        <Stat
          label={t("remaining", { threshold: f.whole(majored, cur) })}
          value={f.money(v.majored.remaining, cur)}
          hint={thresholdHint(v.majored)}
          tone="red"
        />
        <Stat
          label={t("rate")}
          value={v.dailyRate === null ? "—" : t("perDay", { amount: f.money(v.dailyRate, cur) })}
          hint={
            v.endOfYear === null
              ? "—"
              : v.dailyRate === 0
                ? t("noRate")
                : t("endOfYear", { amount: f.whole(Math.round(v.endOfYear / 100) * 100, cur) })
          }
        />
      </div>
      {isCurrentYear && <p className="foot">{t("footnote")}</p>}
    </article>
  );
}

/**
 * CA BRUT D'UN MOIS — la carte qui remplace la jauge quand l'écran regarde un
 * seul mois : l'encaissé du mois, ce que Whop en a retenu, la comparaison au
 * mois d'avant, et où en était le cumul de l'exercice à la fin du mois.
 */
export function ComptaMonthRevenueCard({ data, month }: { data: ComptaOverview; month: string }) {
  const t = useTranslations("admin.money.Compta.threshold");
  const f = useComptaFormat();
  const cur = data.currency;
  const recap = buildComptaRecap(data.rows, month, month);
  const r = data.rows.find((x) => x.month === month);
  if (!r) return null;
  const { gross } = r.ledger;
  const share = (n: number) => (gross > 0 ? t("monthShare", { pct: f.pct(Math.abs(n) / gross) }) : "—");
  const cumul = data.rows.filter((x) => x.month <= month).reduce((s, x) => s + x.ledger.gross, 0);
  const change = recap.grossChange;
  const changeLabel =
    // i18n-exempt: signe d'une variation (+ / −), pas un texte d'interface
    change === null ? null : `${change > 0 ? "+" : change < 0 ? "−" : ""}${f.pct(Math.abs(change) / 100)}`;

  return (
    <article className="card jv-argent-c-main" data-testid="compta-month-revenue">
      <div className="ch">
        <h2 className="cti">
          {t("monthTitle", { month: f.month(month) })}
          <InfoTip label={t("monthInfoLabel")}>{t("monthInfo")}</InfoTip>
        </h2>
        {r.inProgress && (
          <div className="ca">
            <span className="tg a">{t("monthInProgress")}</span>
          </div>
        )}
      </div>

      <div className="kl">
        <div className="big">{f.money(gross, cur)}</div>
        <span className="mut">
          {recap.previous && changeLabel !== null
            ? t("monthChange", {
                change: changeLabel,
                month: f.month(recap.previous.from),
                amount: f.money(recap.previous.gross, cur),
              })
            : t("monthNoPrevious")}
        </span>
      </div>

      <div className="tiles jv-argent-c-t4">
        <Stat label={t("monthNet")} value={f.signed(r.ledger.net, cur)} hint={share(r.ledger.net)} />
        <Stat label={t("monthRefunds")} value={f.signed(r.ledger.refunds, cur)} hint={share(r.ledger.refunds)} />
        <Stat label={t("monthDisputes")} value={f.signed(r.ledger.disputes, cur)} hint={share(r.ledger.disputes)} />
        <Stat label={t("monthFees")} value={f.signed(r.ledger.fees, cur)} hint={share(r.ledger.fees)} />
      </div>

      <p className="foot mt-auto">
        {data.thresholds === null
          ? t("monthCumulNoThreshold", { month: f.month(month), amount: f.money(cumul, cur) })
          : t("monthCumul", {
              month: f.month(month),
              amount: f.money(cumul, cur),
              pct: f.pct(cumul / VAT_THRESHOLDS_EUR.base),
              threshold: f.whole(VAT_THRESHOLDS_EUR.base, cur),
            })}
      </p>
    </article>
  );
}

function Stat({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: string;
  hint: string;
  tone?: "amber" | "red";
}) {
  return (
    <div className="tile">
      <span className="tl">{label}</span>
      <span className="tv">{value}</span>
      <span className={cn("jv-argent-c-hint", tone === "amber" ? "a" : tone === "red" ? "r" : null)}>{hint}</span>
    </div>
  );
}
