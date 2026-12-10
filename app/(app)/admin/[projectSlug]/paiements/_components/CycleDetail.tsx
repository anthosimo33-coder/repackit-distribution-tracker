"use client";

import { useTranslations } from "next-intl";
import { CancellationJournal } from "@/components/admin/CancelDue";
import { formatMoney } from "@/lib/format-rate";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { cn } from "@/lib/utils";
import { round2, type Payment } from "./model";

const NS = "admin.money.Paiements";

/** Teinte d'une ligne de paie par nature : violet pour la paie, ambre pour les paliers, gris pour l'héritage. */
const KIND_TAG: Record<string, string> = {
  base: "jv-argent-k0",
  bonus: "v",
  fixed: "v",
  cpm: "v",
  bonus_tier: "a",
  challenge: "a",
  video_bonus: "v",
};

/**
 * « 3 vidéos de ce cycle ont moins de 30 jours ; leur bonus se règlera au cycle
 * suivant. » — les vidéos dont le bonus par vidéo peut encore monter. Payer
 * maintenant ne leur fait rien perdre : la suite est reportée au cycle suivant.
 */
export function VideoBonusOpenSentence({ count }: { count: number }) {
  const t = useTranslations(NS);
  return <>{t("bonusOuvertPhrase", { count })}</>;
}

function Line({
  label,
  amount,
  currency,
  className,
}: {
  label: React.ReactNode;
  amount: React.ReactNode;
  currency?: string | null;
  className?: string;
}) {
  const loc = useIntlLocale();
  return (
    <li className={cn("jv-argent-li", className)}>
      <span>{label}</span>
      <b>{typeof amount === "number" ? formatMoney(amount, currency, loc) : amount}</b>
    </li>
  );
}

const sommeBonus = (l: { montant: number }[]) => round2(l.reduce((s, b) => s + b.montant, 0));

/**
 * Le DÉTAIL d'un cycle : ventilation du barème, lignes de paie, acomptes et
 * journal des effacements. Identique pour un cycle ouvert et un cycle réglé —
 * c'est la même donnée.
 */
export function CycleDetail({ p, currency }: { p: Payment; currency?: string | null }) {
  const t = useTranslations(NS);
  const tc = useTranslations("admin.money.CancelDue");
  const loc = useIntlLocale();
  // Le bonus des vidéos DU cycle, et à part celui REPORTÉ de vidéos d'un cycle
  // déjà payé (cf convex/videoBonusCarry).
  const bonusPropres = p.pricingBreakdown.videoBonuses.filter((b) => !b.carriedOver);
  const bonusReportes = p.pricingBreakdown.videoBonuses.filter((b) => b.carriedOver);
  const kindLabel = (k: string) =>
    k === "cpm"
      ? tc("compoCpm")
      : t(`kind.${k in KIND_TAG ? k : "base"}` as "kind.base");

  return (
    <div className="jv-argent-detail">
      {p.pricingBreakdown.total > 0 && (
        <ul className="jv-argent-lines">
          <Line label={t("detail.fixe")} amount={p.pricingBreakdown.fixedTotal} currency={currency} />
          <Line label={t("detail.cpm")} amount={p.pricingBreakdown.cpmTotal} currency={currency} />
          {p.pricingBreakdown.bonusTierCashTotal > 0 && (
            <Line
              label={t("detail.paliers")}
              amount={p.pricingBreakdown.bonusTierCashTotal}
              currency={currency}
            />
          )}
          {bonusPropres.length > 0 && (
            <Line
              label={t("detail.bonusVideo", { count: bonusPropres.length })}
              amount={sommeBonus(bonusPropres)}
              currency={currency}
            />
          )}
          {bonusReportes.length > 0 && (
            <Line
              label={t("detail.bonusReporte", { count: bonusReportes.length })}
              amount={sommeBonus(bonusReportes)}
              currency={currency}
            />
          )}
        </ul>
      )}
      {p.lineItems.length > 0 && (
        <ul className="jv-argent-lines">
          {p.lineItems.map((li, i) => (
            <Line
              key={i}
              label={
                <span className="jv-argent-lab">
                  <span className={cn("tg", KIND_TAG[li.kind] ?? KIND_TAG.base)}>{kindLabel(li.kind)}</span>
                  <span className="jv-argent-ell">{li.label}</span>
                </span>
              }
              amount={li.amount}
              currency={currency}
            />
          ))}
        </ul>
      )}
      {p.advances.length > 0 && (
        <ul className="jv-argent-lines jv-argent-sep">
          {p.advances.map((a, i) => (
            <Line
              key={i}
              className="jv-argent-adv"
              label={t("detail.acompteVerse", { date: new Date(a.at).toLocaleDateString(loc) })}
              amount={`− ${formatMoney(a.amount, currency, loc)}`}
            />
          ))}
        </ul>
      )}
      {p.lineItems.length === 0 && p.pricingBreakdown.total <= 0 && (
        <p className="mut3">{t("detail.aucuneLigne")}</p>
      )}
      {/* Un cycle rétabli dit qu'il a été effacé, par qui, et pourquoi. */}
      <CancellationJournal entries={p.cancellationLog} currency={currency} />
    </div>
  );
}
