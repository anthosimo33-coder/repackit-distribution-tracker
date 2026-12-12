"use client";

import { useTranslations } from "next-intl";
import { CancellationJournal } from "@/components/admin/CancelDue";
import { formatNumber } from "@/lib/format";
import { formatMoney } from "@/lib/format-rate";
import { MAX_PAY_PER_VIDEO_EUR } from "@/lib/pricing-engine";
import { formatCpmRate, pricingDetailLines, type CpmLine, type FixeLine } from "@/lib/pay-cycle-detail";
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

/**
 * Une ligne du détail, en trois colonnes : ce que c'est, comment le montant se
 * calcule, le montant. La colonne du milieu revient à la ligne plutôt que de
 * pousser le montant hors du panneau.
 */
function Line({
  label,
  calc,
  amount,
  currency,
  className,
  testId,
}: {
  label: React.ReactNode;
  calc?: React.ReactNode;
  amount: React.ReactNode;
  currency?: string | null;
  className?: string;
  testId?: string;
}) {
  const loc = useIntlLocale();
  return (
    <li className={cn("jv-argent-dl", className)} data-testid={testId}>
      <span className="jv-argent-lk">{label}</span>
      <span className="jv-argent-lc">{calc}</span>
      <b className="tabular-nums">{typeof amount === "number" ? formatMoney(amount, currency, loc) : amount}</b>
    </li>
  );
}

/** Le nom du barème : coupé par des points de suspension, jamais au-delà du panneau. */
function PricingTag({ name }: { name: string | null }) {
  if (name === null) return null;
  return (
    <span className="tg jv-argent-k0 jv-argent-bar" title={name}>
      {name}
    </span>
  );
}

/** Le « × » et le « → » du calcul, en retrait de couleur comme sur la maquette. */
const Op = ({ children }: { children: React.ReactNode }) => (
  <span className="jv-argent-op" aria-hidden="true">
    {children}
  </span>
);

function FixeCalc({ l, currency }: { l: FixeLine; currency?: string | null }) {
  const t = useTranslations(NS);
  const loc = useIntlLocale();
  const perVideo = formatMoney(l.perVideo, currency, loc);
  return (
    <>
      <span>
        {l.forfaitPlein ? (
          <>
            {t("detail.calc.forfaitPlein", { count: l.forfaitPlein.eligible })} {formatNumber(l.count, loc)}{" "}
            <Op>×</Op> {perVideo}
          </>
        ) : (
          <>
            {t("detail.calc.videos", { count: l.count })} <Op>×</Op> {perVideo}
          </>
        )}
      </span>
      <PricingTag name={l.pricingName} />
      {l.bloque && (
        <span className="jv-argent-w">
          {t("detail.calc.bloque", {
            views: formatNumber(l.bloque.views, loc),
            seuil: formatNumber(l.bloque.seuil, loc),
          })}
        </span>
      )}
      {l.sousMinimum && (
        <span className="jv-argent-w">
          {t("detail.calc.sousMinimum", {
            count: l.sousMinimum.count,
            min: formatNumber(l.sousMinimum.min, loc),
          })}
        </span>
      )}
      {l.extrasRemplacantes > 0 && (
        <span className="mut3">{t("detail.calc.extrasRemplacantes", { count: l.extrasRemplacantes })}</span>
      )}
      {l.extrasSansFixe > 0 && (
        <span className="mut3">{t("detail.calc.extrasSansFixe", { count: l.extrasSansFixe })}</span>
      )}
    </>
  );
}

function CpmCalc({ l, currency }: { l: CpmLine; currency?: string | null }) {
  const t = useTranslations(NS);
  const loc = useIntlLocale();
  return (
    <>
      <span>
        {t("detail.calc.vues", { count: l.views, views: formatNumber(l.views, loc) })} <Op>×</Op>{" "}
        {t("detail.calc.taux", { rate: formatCpmRate(l.taux, currency, loc), mille: formatNumber(1000, loc) })}
      </span>
      <PricingTag name={l.pricingName} />
      {l.plafond && (
        <span className="jv-argent-w">
          {t("detail.calc.plafond", {
            videos: l.plafond.videos,
            cap: formatMoney(MAX_PAY_PER_VIDEO_EUR, currency, loc),
            rogne: formatMoney(l.plafond.rogne, currency, loc),
          })}
        </span>
      )}
    </>
  );
}

/**
 * « 18 400 vues → 10,00 € · 11 250 vues → 10,00 € » : chaque vidéo qui touche un
 * bonus. Le « · » ferme l'élément au lieu d'ouvrir le suivant : quand la liste
 * passe à la ligne, aucune ligne ne commence par un séparateur.
 */
function VideoBonusCalc({
  bonuses,
  currency,
}: {
  bonuses: { views: number; montant: number }[];
  currency?: string | null;
}) {
  const t = useTranslations(NS);
  const loc = useIntlLocale();
  return (
    <>
      {bonuses.map((b, i) => (
        <span key={i} className="jv-argent-vb">
          <span>
            {t("detail.calc.vues", { count: b.views, views: formatNumber(b.views, loc) })} <Op>→</Op>{" "}
            {formatMoney(b.montant, currency, loc)}
          </span>
          {i < bonuses.length - 1 && <Op>·</Op>}
        </span>
      ))}
    </>
  );
}

const sommeBonus = (l: { montant: number }[]) => round2(l.reduce((s, b) => s + b.montant, 0));

/**
 * Le DÉTAIL d'un cycle : le calcul de chaque montant (barème figé, taux, vues,
 * règles qui ont joué), les lignes de paie, les acomptes et le journal des
 * effacements. Identique pour un cycle ouvert et un cycle réglé — c'est la même
 * donnée ; un cycle réglé n'a plus de ventilation par barème (lignes gelées), il
 * garde ses deux totaux.
 */
export function CycleDetail({ p, currency }: { p: Payment; currency?: string | null }) {
  const t = useTranslations(NS);
  const tc = useTranslations("admin.money.CancelDue");
  const loc = useIntlLocale();
  const b = p.pricingBreakdown;
  const detail = pricingDetailLines(b.perPricing, p.pricingNames);
  // Le bonus des vidéos DU cycle, et à part celui REPORTÉ de vidéos d'un cycle
  // déjà payé (cf convex/videoBonusCarry).
  const bonusPropres = b.videoBonuses.filter((v) => !v.carriedOver);
  const bonusReportes = b.videoBonuses.filter((v) => v.carriedOver);
  // Les primes de défi d'un cycle payé sont déjà dans ses lignes gelées, nommées.
  const defis = p.lineItems.some((li) => li.kind === "challenge")
    ? []
    : b.challengeWins.filter((w) => w.montant > 0);
  const kindLabel = (k: string) =>
    k === "cpm" ? tc("compoCpm") : t(`kind.${k in KIND_TAG ? k : "base"}` as "kind.base");

  return (
    <div className="jv-argent-detail">
      {b.total > 0 && (
        <ul className="jv-argent-lines">
          {detail ? (
            <>
              {detail.fixe.map((l) => (
                <Line
                  key={`f:${l.key}`}
                  label={t("detail.lab.fixe")}
                  calc={<FixeCalc l={l} currency={currency} />}
                  amount={l.amount}
                  currency={currency}
                  testId={`detail-fixe-${p.key}`}
                />
              ))}
              {detail.cpm.map((l) => (
                <Line
                  key={`c:${l.key}`}
                  label={t("detail.lab.cpm")}
                  calc={<CpmCalc l={l} currency={currency} />}
                  amount={l.amount}
                  currency={currency}
                  testId={`detail-cpm-${p.key}`}
                />
              ))}
            </>
          ) : (
            <>
              <Line label={t("detail.lab.fixe")} amount={b.fixedTotal} currency={currency} />
              <Line label={t("detail.lab.cpm")} amount={b.cpmTotal} currency={currency} />
            </>
          )}
          {b.bonusTierCashTotal > 0 &&
            (b.bonusTierCashUnlocks.length > 0 ? (
              b.bonusTierCashUnlocks.map((u, i) => (
                <Line
                  key={`p:${i}`}
                  label={t("detail.lab.palier")}
                  calc={<span>{t("detail.calc.palier", { seuil: formatNumber(u.seuilVues, loc) })}</span>}
                  amount={u.montant}
                  currency={currency}
                />
              ))
            ) : (
              // Gelé : la ligne des paliers est agrégée, le détail par palier est perdu.
              <Line label={t("detail.lab.paliers")} amount={b.bonusTierCashTotal} currency={currency} />
            ))}
          {bonusPropres.length > 0 && (
            <Line
              label={t("detail.lab.bonusVideo")}
              calc={<VideoBonusCalc bonuses={bonusPropres} currency={currency} />}
              amount={sommeBonus(bonusPropres)}
              currency={currency}
              testId={`detail-bonus-video-${p.key}`}
            />
          )}
          {bonusReportes.length > 0 && (
            <Line
              label={t("detail.lab.bonusReporte")}
              calc={
                <>
                  <VideoBonusCalc bonuses={bonusReportes} currency={currency} />
                  <span className="mut3">{t("detail.calc.reporte")}</span>
                </>
              }
              amount={sommeBonus(bonusReportes)}
              currency={currency}
            />
          )}
          {defis.map((w, i) => (
            <Line
              key={`d:${i}`}
              label={t("detail.lab.defi")}
              calc={<span className="jv-argent-ell">{w.challengeName}</span>}
              amount={w.montant}
              currency={currency}
            />
          ))}
        </ul>
      )}
      {p.lineItems.length > 0 && (
        <ul className="jv-argent-lines">
          {p.lineItems.map((li, i) => (
            <Line
              key={i}
              label={<span className={cn("tg", KIND_TAG[li.kind] ?? KIND_TAG.base)}>{kindLabel(li.kind)}</span>}
              calc={<span className="jv-argent-ell">{li.label}</span>}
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
              label={t("detail.lab.acompte")}
              calc={<span>{t("detail.calc.acompte", { date: new Date(a.at).toLocaleDateString(loc) })}</span>}
              amount={`− ${formatMoney(a.amount, currency, loc)}`}
            />
          ))}
        </ul>
      )}
      {p.lineItems.length === 0 && b.total <= 0 && <p className="mut3">{t("detail.aucuneLigne")}</p>}
      {/* Un cycle rétabli dit qu'il a été effacé, par qui, et pourquoi. */}
      <CancellationJournal entries={p.cancellationLog} currency={currency} />
    </div>
  );
}
