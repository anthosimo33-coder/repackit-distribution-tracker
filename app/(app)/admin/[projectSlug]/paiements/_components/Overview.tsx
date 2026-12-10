"use client";

import { useTranslations } from "next-intl";
import type { MoneyByCurrency } from "@/lib/money-by-currency";
import { formatMoney } from "@/lib/format-rate";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { InfoTip } from "@/components/InfoTip";
import { IcArrowRight, IcCheckCircle, IcWallet } from "./icons";

const NS = "admin.money.Paiements";

/** Le grain de la carte « mesh », tel que la maquette le pose. */
function Grain() {
  return (
    <svg className="grain" aria-hidden="true">
      <filter id="jv-argent-grain">
        <feTurbulence type="fractalNoise" baseFrequency=".85" numOctaves={3} stitchTiles="stitch" />
        <feColorMatrix type="saturate" values="0" />
      </filter>
      <rect width="100%" height="100%" filter="url(#jv-argent-grain)" />
    </svg>
  );
}

/**
 * « VERSER LE DÛ » — la question de l'ouverture : combien sortir, à combien de
 * personnes. Le montant de la devise principale en grand, les autres devises
 * en pastille (jamais additionnées : on vire des euros d'un côté, des dollars
 * de l'autre). « Tout payer » coche tout ce qui est dû et ouvre le récap chiffré.
 */
export function DueMesh({
  aVerser,
  payCurrency,
  creators,
  cycles,
  ageDays,
  showAge,
  onPayAll,
  payAllDisabled,
}: {
  aVerser: MoneyByCurrency;
  payCurrency: string | null | undefined;
  creators: number;
  cycles: number;
  ageDays: number | null;
  /** L'ancienneté n'est dite ici que si le bandeau des cycles clos ne la dit pas déjà. */
  showAge: boolean;
  onPayAll: () => void;
  payAllDisabled: boolean;
}) {
  const t = useTranslations(NS);
  const loc = useIntlLocale();
  const [principal, ...autres] = aVerser;
  return (
    <article className="mesh jv-argent-mesh" style={{ flex: "1 1 320px" }} data-testid="due-banner">
      <Grain />
      <div className="mh">
        <span className="mic">
          <IcWallet />
        </span>
        <div>
          <h2>{t("mesh.titre")}</h2>
          <p>
            {t("mesh.sous", { creators, cycles })}
            {showAge && ageDays !== null && ageDays >= 1 ? `, ${t("mesh.age", { n: ageDays })}` : null}
          </p>
        </div>
      </div>
      <div className="mb">
        <div>
          <div className="mbig tabular-nums">
            {formatMoney(principal?.amount ?? 0, principal?.currency ?? payCurrency, loc)}
          </div>
          {autres.length > 0 && (
            <span className="mchip tabular-nums">
              {autres.map((m) => `+ ${formatMoney(m.amount, m.currency, loc)}`).join("  ")}
            </span>
          )}
        </div>
        <button type="button" className="wp" onClick={onPayAll} disabled={payAllDisabled}>
          {t("mesh.toutPayer")}
        </button>
      </div>
    </article>
  );
}

/**
 * « RÉGLÉ DEPUIS LUNDI » — ce qui est sorti cette semaine, et les trois choses
 * qui empêchent de payer sereinement : pas de moyen de paiement, des bonus
 * encore ouverts, des missions sorties du total.
 */
export function SettledWeek({
  paid,
  payCurrency,
  paidCount,
  erasedCount,
  noMethodNames,
  openBonus,
  openBonusTop,
  blockedMissions,
}: {
  paid: MoneyByCurrency;
  payCurrency: string | null | undefined;
  paidCount: number;
  erasedCount: number;
  noMethodNames: string[];
  openBonus: number;
  openBonusTop: { name: string; count: number } | null;
  blockedMissions: number;
}) {
  const t = useTranslations(NS);
  const loc = useIntlLocale();
  const [principal, ...autres] = paid;
  const noms =
    noMethodNames.length <= 2
      ? noMethodNames.join(", ")
      : `${noMethodNames.slice(0, 2).join(", ")} +${noMethodNames.length - 2}`;
  return (
    <article className="card" style={{ flex: "2 1 560px" }}>
      <div className="ch jv-argent-ch44">
        <span className="cti">
          <IcCheckCircle />
          {t("semaine.titre")}
        </span>
      </div>
      <div className="kl">
        <span className="big tabular-nums">
          {formatMoney(principal?.amount ?? 0, principal?.currency ?? payCurrency, loc)}
          {autres.map((m) => (
            <span key={m.currency ?? ""} className="jv-argent-big2">
              {` + ${formatMoney(m.amount, m.currency, loc)}`}
            </span>
          ))}
        </span>
        <span className="mut">
          {t("semaine.payes", { count: paidCount })}
          {erasedCount > 0 ? <span className="jv-argent-dot">{t("semaine.effaces", { count: erasedCount })}</span> : null}
        </span>
      </div>
      <div className="tiles">
        <div className="tile">
          <span className="tl">{t("tuiles.sansMoyen")}</span>
          <span className="tv tabular-nums">
            {noMethodNames.length}
            {noMethodNames.length > 0 && <span className="tg r jv-argent-ell">{noms}</span>}
          </span>
        </div>
        <div className="tile">
          <span className="tl">
            {t("tuiles.bonusOuvert")}
            <InfoTip label={t("tuiles.bonusOuvertLabel")}>{t("tuiles.bonusOuvertInfo")}</InfoTip>
          </span>
          <span className="tv tabular-nums">
            {openBonus}
            {openBonusTop && openBonus > 0 && (
              <span className="tg v jv-argent-ell">
                {t("tuiles.dontTop", { count: openBonusTop.count, name: openBonusTop.name })}
              </span>
            )}
          </span>
        </div>
        <div className="tile">
          <span className="tl">{t("tuiles.missions")}</span>
          <span className="tv tabular-nums">
            {blockedMissions}
            {blockedMissions > 0 && <span className="tg a">{t("tuiles.horsTotal")}</span>}
          </span>
        </div>
      </div>
    </article>
  );
}

/** Bandeau des cycles clos pas encore payés — « Voir les N » filtre le tableau. */
export function ClosedBanner({
  count,
  oldest,
  onShow,
}: {
  count: number;
  oldest: number;
  onShow: () => void;
}) {
  const t = useTranslations(NS);
  const loc = useIntlLocale();
  const date = new Date(oldest).toLocaleDateString(loc, { day: "numeric", month: "long" });
  return (
    <div className="ban pay jv-argent-ban" role="status">
      <span className="bic" aria-hidden>
        !
      </span>
      <p>{t("ban.texte", { count, date })}</p>
      <button type="button" className="bcta" onClick={onShow}>
        {t("ban.voir", { count })}
        <IcArrowRight />
      </button>
    </div>
  );
}
