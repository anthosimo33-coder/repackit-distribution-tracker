"use client";

import { ChevronDownIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { formatMoney, formatMoneyWhole } from "@/lib/format-rate";
import { maxVideoBonus } from "@/lib/creator-terms";
import { missionFixedPrice, type PricingSnapshot } from "@/lib/pricing-engine";
import { useIntlLocale } from "@/lib/use-intl-locale";

/**
 * CE QUE PAIE UNE MISSION — une pastille de montant en tête de fiche, et le
 * détail ligne par ligne dans un pli « Comment c'est calculé ».
 *
 * POURQUOI. La fiche disait « Tu gagnes 5 € par vidéo, plus un bonus selon les
 * vues » : une phrase à relire, et un « bonus » sans chiffre. Ici le montant se
 * lit d'un coup d'œil (« 5 € », « 5 € à 40 € ») et chaque ligne du pli dit d'où
 * vient chaque euro : le fixe (et son minimum de vues), le CPM, puis chaque
 * palier de la grille de bonus par vidéo.
 *
 * La grille est celle du barème de LA MISSION (cf assignments.missionVideoBonusOf)
 * — celle que la paie lui appliquera. « Jusqu'à » n'est écrit que sans CPM : avec
 * un taux aux 1 000 vues, il n'y a pas de plafond lisible à annoncer.
 *
 * Rien n'est rendu quand la mission ne paie rien de lisible (aucun fixe, CPM ni
 * bonus) ; l'appelant gère le droit « Paiements » (useArgentObservable).
 */
export type MissionVideoBonus = {
  tiers: { seuilVues: number; montant: number }[];
  cumulative: boolean;
} | null;

/** « 5 € », pas « 5,00 € » ; les centimes restent quand il y en a. */
function money(n: number, currency: string | null | undefined, loc: string): string {
  return Number.isInteger(n)
    ? formatMoneyWhole(n, currency, loc)
    : formatMoney(n, currency, loc);
}

function payOf(snapshot: PricingSnapshot, videoBonus: MissionVideoBonus) {
  const fixed = missionFixedPrice(snapshot);
  const cpm = Math.max(0, snapshot.tauxCPM);
  const bonusMax = videoBonus ? maxVideoBonus(videoBonus) : 0;
  return { fixed, cpm, bonusMax, any: fixed > 0 || cpm > 0 || bonusMax > 0 };
}

export function MissionPayPill({
  snapshot,
  videoBonus,
  currency,
}: {
  snapshot: PricingSnapshot;
  videoBonus: MissionVideoBonus;
  currency: string | null | undefined;
}) {
  const t = useTranslations("portal.mission.pay");
  const loc = useIntlLocale();
  const { fixed, cpm, bonusMax, any } = payOf(snapshot, videoBonus);
  if (!any) return null;
  const label =
    cpm > 0
      ? t("pillWithViews", { amount: money(fixed, currency, loc) })
      : bonusMax > 0
        ? t("pillRange", {
            min: money(fixed, currency, loc),
            max: money(fixed + bonusMax, currency, loc),
          })
        : money(fixed, currency, loc);
  return (
    <span
      data-testid="mission-pay-pill"
      className="inline-flex h-[30px] items-center rounded-full bg-orange-50 px-3 text-[15px] font-bold whitespace-nowrap text-orange-700"
    >
      {label}
    </span>
  );
}

export function MissionPayFold({
  snapshot,
  videoBonus,
  currency,
}: {
  snapshot: PricingSnapshot;
  videoBonus: MissionVideoBonus;
  currency: string | null | undefined;
}) {
  const t = useTranslations("portal.mission.pay");
  const loc = useIntlLocale();
  const { fixed, cpm, bonusMax, any } = payOf(snapshot, videoBonus);
  if (!any) return null;
  const minViews = Math.max(0, snapshot.minVuesParVideo ?? 0);
  const views = (n: number) => n.toLocaleString(loc);
  return (
    <details
      data-testid="mission-pay-fold"
      className="group overflow-hidden rounded-2xl border border-slate-200 bg-white"
    >
      <summary className="flex h-[52px] cursor-pointer list-none items-center justify-between px-4 text-[15px] font-semibold text-slate-900 [&::-webkit-details-marker]:hidden">
        {t("how")}
        <ChevronDownIcon
          aria-hidden
          className="size-5 text-slate-500 transition-transform group-open:rotate-180"
        />
      </summary>
      <div className="mx-4 h-px bg-slate-200" />
      <dl className="py-2">
        {fixed > 0 && (
          <Line
            label={minViews > 0 ? t("fixedMin", { views: views(minViews) }) : t("fixed")}
            value={money(fixed, currency, loc)}
          />
        )}
        {cpm > 0 && (
          <Line label={t("cpm")} value={`+${money(cpm, currency, loc)}`} />
        )}
        {videoBonus?.tiers.map((tier) => (
          <Line
            key={tier.seuilVues}
            label={t("tier", { views: views(tier.seuilVues) })}
            value={`+${money(tier.montant, currency, loc)}`}
          />
        ))}
      </dl>
      {cpm === 0 && bonusMax > 0 && (
        <>
          <div className="mx-4 h-px bg-slate-200" />
          <div className="flex items-baseline justify-between px-4 pt-3.5 pb-4">
            <span className="text-[15px] font-semibold text-slate-900">{t("upTo")}</span>
            <span className="text-xl font-extrabold text-primary">
              {money(fixed + bonusMax, currency, loc)}
            </span>
          </div>
        </>
      )}
    </details>
  );
}

function Line({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 px-4 py-2">
      <dt className="text-[15px] text-slate-600">{label}</dt>
      <dd className="text-[16px] font-bold whitespace-nowrap text-slate-900 tabular-nums">
        {value}
      </dd>
    </div>
  );
}
