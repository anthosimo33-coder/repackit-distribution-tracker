"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { ChevronDownIcon, ChevronRightIcon, FileTextIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCreatorProject } from "@/components/portal/CreatorProjectProvider";
import {
  useMyContracts,
  useMyPayments,
  useMyProgression,
  useMyPublishedVideos,
  useMyTerms,
} from "@/components/portal/creator-data";
import { usePortalBase } from "@/components/portal/ViewAsContext";
import { PaymentInfoNudge } from "@/components/portal/PaymentInfoNudge";
import { RankCard } from "@/components/portal/RankCard";
import { AnimatedNumber } from "@/components/portal/AnimatedNumber";
import { ViewsPulseCard } from "@/components/portal/ViewsPulseCard";
import { VictoriesRow } from "@/components/portal/VictoriesRow";
import {
  LineItems,
  PricingBreakdown,
  type Payment,
} from "@/components/portal/gains/CycleStatement";
import { Skeleton } from "@/components/ui/skeleton";
import { buildProgression, type ProgressionReward } from "@/lib/progression";
import { formatMoney, formatMoneyWhole, formatViews } from "@/lib/format-rate";
import { fixePerVideo, termsPosition, termsRules, type Terms } from "@/lib/creator-terms";
import {
  closestNextTier,
  currentCycle,
  cycleBonus,
  cycleCounts,
  fixeProgress,
  onlineVideos,
  videoEarned,
  videoPayNotes,
} from "@/lib/creator-gains";
import { extraOutsidePay, extraPayKeys, extraPayRule } from "@/lib/extra-video-rule";
import { formatMoneyDate } from "@/lib/format";
import { formatCycleRange } from "@/lib/pay-cycle";
import { PAY_WINDOW_EFFECTIVE_AT } from "@/convex/payWindow";
import { portalHref } from "@/lib/view-as";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useLabel } from "@/lib/use-label";
import { cn } from "@/lib/utils";

/**
 * « GAINS » — UNE page pour l'argent (axe 5, maquettes A1/A2). Elle remplace
 * Gains, Mes paiements, Ma progression, Mon contrat et Mes vidéos, dont les
 * adresses renvoient ici.
 *
 * Le cycle d'abord : ce qu'il vaut aujourd'hui et quand il est versé, le fixe et
 * sa barre, le bonus ; puis le palier le plus proche, les vidéos (ce que chacune
 * a rapporté, vers sa fiche), le contrat replié, les versements passés. Le
 * relevé ligne à ligne de l'ancien « Mes paiements » est replié sous « Comment
 * c'est calculé » et sous chaque versement.
 *
 * Gardés hors maquette (aucun n'avait d'autre place) : le rappel des
 * coordonnées de paiement, les victoires (choix B5 C), les paliers de cumul, le
 * classement et les vues d'hier.
 *
 * Aucun chiffre n'est calculé ici : montants, répartition, bonus et paliers
 * viennent du moteur de paie (convex/payments, convex/creatorVideos). Écran
 * RÉUTILISÉ en observation (« voir son espace ») : la coque refuse l'URL sans le
 * droit « Paiements » (cf `MONEY_SUBS`).
 */

/** Un montant sans centimes quand il est rond (« 80 € », « 11,67 € »). */
function useMoney() {
  const loc = useIntlLocale();
  return (n: number, currency: string | null | undefined) =>
    Number.isInteger(n) ? formatMoneyWhole(n, currency ?? null, loc) : formatMoney(n, currency, loc);
}

function useDates() {
  const loc = useIntlLocale();
  const cap = (s: string) => s.charAt(0).toLocaleUpperCase(loc) + s.slice(1);
  return {
    /** « 3 janvier » */
    dayMonth: (ts: number) => new Date(ts).toLocaleDateString(loc, { day: "numeric", month: "long" }),
    /** « 2 déc. » */
    short: (ts: number) => new Date(ts).toLocaleDateString(loc, { day: "numeric", month: "short" }),
    /** « Mer. 2 déc. » */
    row: (ts: number) =>
      cap(new Date(ts).toLocaleDateString(loc, { weekday: "short", day: "numeric", month: "short" })),
  };
}

export default function GainsScreen() {
  const t = useTranslations("portal");
  const { current } = useCreatorProject();
  const payments = useMyPayments(current.projectId);
  const [now] = useState(() => Date.now());
  const cycle = payments ? currentCycle(payments, now) : null;
  const past = (payments ?? []).filter((p) => p !== cycle);

  return (
    <div className="mx-auto max-w-5xl space-y-8">
      <h1 className="sr-only">{t("gains.title")}</h1>
      <PaymentInfoNudge projectId={current.projectId} />

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] lg:items-start lg:gap-12">
        <div className="space-y-8">
          {payments === undefined ? (
            <Skeleton className="h-80 w-full rounded-2xl" />
          ) : (
            <CycleBlock cycle={cycle} />
          )}
          <NextTierCard />
          <VideosBlock payments={payments} />
        </div>
        <div className="space-y-8">
          <ContractBlock cycle={cycle} />
          <PayoutsBlock past={past} />
          <VictoriesCard />
          <TiersCard />
          <RankCard />
          <ViewsPulseCard />
        </div>
      </div>
    </div>
  );
}

/**
 * Le cycle en cours : son montant en très gros, la date du versement, puis le
 * fixe (barre « 12 vidéos publiées sur 30 »), les vues payées et le bonus.
 */
function CycleBlock({ cycle }: { cycle: Payment | null }) {
  const t = useTranslations("portal");
  const loc = useIntlLocale();
  const money = useMoney();
  const dates = useDates();
  const { current } = useCreatorProject();
  const terms = useMyTerms(current.projectId)?.pricing ?? null;
  const [how, setHow] = useState(false);

  const currency = cycle?.currency ?? current.payCurrency;
  const due = cycle?.totalDue ?? 0;
  const cancelled = cycle?.status === "cancelled";
  const b = cycle?.pricingBreakdown ?? null;
  const fixe = cancelled ? null : fixeProgress(b?.perPricing ?? [], terms);
  const bonus = b ? cycleBonus(b) : 0;
  const lowest = terms?.videoBonus?.tiers[0] ?? null;
  const showCpm = !cancelled && ((b?.cpmTotal ?? 0) > 0 || (terms?.tauxCPM ?? 0) > 0);
  const showBonus = !cancelled && (bonus > 0 || lowest !== null);
  const hasDetail =
    cycle !== null && !cancelled && (cycle.pricingBreakdown.total > 0 || cycle.lineItems.length > 0);
  const dueText = money(due, currency);
  const size =
    dueText.length <= 6 ? "text-[76px]" : dueText.length <= 9 ? "text-[60px]" : "text-5xl";

  const bonusLines: string[] = [];
  if (b && !cancelled) {
    if (b.videoBonuses.length > 0) {
      bonusLines.push(
        lowest
          ? t("gains.bonusVideos", {
              count: b.videoBonuses.length,
              views: formatViews(lowest.seuilVues, loc),
            })
          : t("gains.bonusVideosAny", { count: b.videoBonuses.length }),
      );
    }
    if (b.bonusTierCashTotal > 0) {
      if (b.bonusTierCashUnlocks.length > 0) {
        for (const u of b.bonusTierCashUnlocks) {
          bonusLines.push(t("paiements.line.tierBonus", { views: formatViews(u.seuilVues, loc) }));
        }
      } else {
        bonusLines.push(t("paiements.bonusTiers"));
      }
    }
    for (const w of b.challengeWins) {
      bonusLines.push(t("paiements.line.challengeWin", { name: w.challengeName }));
    }
  }
  if (bonusLines.length === 0 && lowest) {
    bonusLines.push(
      t("gains.bonusNone", {
        views: formatViews(lowest.seuilVues, loc),
        amount: money(lowest.montant, terms?.currency ?? currency),
      }),
    );
  }

  return (
    <section data-testid="gains-cycle" className="space-y-8">
      <div className="space-y-1.5">
        <p className="text-sm font-medium text-slate-500">{t("gains.current")}</p>
        <AnimatedNumber
          testId="gains-due"
          value={due}
          format={(n) => money(n, currency)}
          className={cn(
            "block leading-none font-extrabold tracking-[-0.045em] tabular-nums text-slate-900",
            size,
          )}
        />
        {cancelled ? (
          <p className="pt-1.5 text-base font-medium text-slate-700" data-testid="cycle-cancelled">
            {t("paiements.cancelledLabel")}
          </p>
        ) : (
          <p className="pt-1.5 text-base font-medium text-slate-700" data-testid="gains-payout-date">
            {cycle === null
              ? t("paiements.firstPayHint")
              : due > 0
                ? t("gains.paidOn", { date: dates.dayMonth(cycle.cycleEnd) })
                : t("gains.nextPayout", { date: dates.dayMonth(cycle.cycleEnd) })}
          </p>
        )}
      </div>

      {(fixe || showCpm || showBonus) && (
        <div className="divide-y divide-slate-200">
          {fixe && (
            <div className="space-y-2.5 pb-4" data-testid="gains-fixe">
              <SplitHead label={t("gains.split.fixed")} amount={money(b?.fixedTotal ?? 0, currency)} />
              {fixe.target > 0 && (
                <Bar value={fixe.done} max={fixe.target} label={t("gains.split.fixed")} />
              )}
              <p className="text-[15px] text-slate-700">
                {t("gains.fixeVideos", { done: fixe.done, target: fixe.target })}
              </p>
              {fixe.fixeBloque && fixe.seuil > 0 && (
                <p className="text-[15px] text-slate-700">
                  {t("gains.fixeLocked", {
                    done: new Intl.NumberFormat(loc).format(fixe.groupViews),
                    target: new Intl.NumberFormat(loc).format(fixe.seuil),
                  })}
                </p>
              )}
              {fixe.sousMinimum > 0 && (
                <p className="text-[15px] text-slate-700">
                  {t("gains.underMin", {
                    count: fixe.sousMinimum,
                    views: new Intl.NumberFormat(loc).format(fixe.minVues),
                  })}
                </p>
              )}
              {fixe.extrasRemplacantes > 0 && (
                <p className="text-[15px] text-slate-700" data-testid="gains-extras-counted">
                  {t("gains.extrasCounted", { count: fixe.extrasRemplacantes })}
                </p>
              )}
            </div>
          )}
          {showCpm && (
            <div className="space-y-1.5 py-4" data-testid="gains-cpm">
              <SplitHead label={t("gains.split.views")} amount={money(b?.cpmTotal ?? 0, currency)} />
              {terms && terms.tauxCPM > 0 && (
                <p className="text-[15px] text-slate-700">
                  {t("gains.cpmRate", { amount: formatMoney(terms.tauxCPM, terms.currency, loc) })}
                </p>
              )}
            </div>
          )}
          {showBonus && (
            <div className="space-y-1.5 py-4 last:pb-0" data-testid="gains-bonus">
              <SplitHead label={t("gains.split.bonus")} amount={money(bonus, currency)} />
              {bonusLines.map((line, i) => (
                <p key={i} className="text-[15px] text-slate-700">
                  {line}
                </p>
              ))}
            </div>
          )}
        </div>
      )}

      {hasDetail && cycle && (
        <div className="-mt-4">
          <button
            type="button"
            onClick={() => setHow((o) => !o)}
            aria-expanded={how}
            data-testid="gains-how"
            className="inline-flex min-h-11 items-center gap-1.5 text-[15px] font-semibold text-orange-700 hover:text-orange-800"
          >
            {t("gains.how")}
            <ChevronDownIcon className={cn("size-4 transition-transform", how && "rotate-180")} />
          </button>
          {how && (
            <div className="mt-2 space-y-2">
              <PricingBreakdown b={cycle.pricingBreakdown} videos={cycle.bonusVideos} currency={currency} />
              {cycle.lineItems.length > 0 && (
                <div className="rounded-lg border border-slate-200 bg-white">
                  <LineItems p={cycle} currency={currency} />
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function SplitHead({ label, amount }: { label: string; amount: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-base font-semibold text-slate-900">{label}</span>
      <span className="text-base font-bold tabular-nums text-slate-900">{amount}</span>
    </div>
  );
}

function Bar({ value, max, label }: { value: number; max: number; label: string }) {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return (
    <div
      role="progressbar"
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={label}
      className="h-2 overflow-hidden rounded-full bg-slate-100"
    >
      <div className="h-full rounded-full bg-primary" style={{ width: `${pct}%` }} />
    </div>
  );
}

/** La vidéo la plus proche de son palier suivant, vers sa fiche. */
function NextTierCard() {
  const t = useTranslations("portal.gains.next");
  const loc = useIntlLocale();
  const money = useMoney();
  const dates = useDates();
  const { current } = useCreatorProject();
  const base = usePortalBase();
  const videos = useMyPublishedVideos(current.projectId);
  if (!videos) return null;
  const v = closestNextTier(onlineVideos(videos));
  if (!v) return null;
  const n = v.bonus.next;
  const count = (x: number) => new Intl.NumberFormat(loc).format(x);
  return (
    <Link
      href={portalHref(base, `/assignments/${v.id}`)}
      prefetch={false}
      data-testid="gains-next-tier"
      className="block space-y-3.5 rounded-[20px] border border-slate-200 bg-white p-5 transition-colors hover:bg-slate-50"
    >
      <span className="flex items-start justify-between gap-4">
        <span className="space-y-1.5">
          <span className="block text-[13px] font-semibold tracking-[0.02em] text-orange-700 uppercase">
            {t("label")}
          </span>
          <span className="block text-[17px] leading-snug font-semibold text-slate-900">
            {t("title", { date: dates.short(v.publishedAt), views: formatViews(n.views, loc) })}
          </span>
        </span>
        <span className="shrink-0 text-[26px] font-extrabold tracking-[-0.02em] tabular-nums text-primary">
          +{money(n.adds, v.currency ?? current.payCurrency)}
        </span>
      </span>
      <Bar value={n.progress} max={n.views} label={t("label")} />
      <span className="block text-[15px] tabular-nums text-slate-700">
        {t("progress", { done: count(n.progress), target: count(n.views) })}
      </span>
    </Link>
  );
}

const VIDEOS_FOLDED = 3;

/** Les vidéos en ligne : le hook, le jour, les vues, ce qu'elle a rapporté. */
function VideosBlock({ payments }: { payments: readonly Payment[] | undefined }) {
  const t = useTranslations("portal");
  const loc = useIntlLocale();
  const money = useMoney();
  const dates = useDates();
  const { current } = useCreatorProject();
  const base = usePortalBase();
  const videos = useMyPublishedVideos(current.projectId);
  const terms = useMyTerms(current.projectId)?.pricing ?? null;
  const [all, setAll] = useState(false);
  if (videos === undefined) return <Skeleton className="h-48 w-full rounded-2xl" />;
  const online = onlineVideos(videos);
  // Ce que la paie du cycle dit de chaque vidéo : la vidéo en plus qui a pris
  // une place dans le fixe, celle restée hors forfait, la mission sous le minimum.
  const notes = videoPayNotes(payments ?? []);
  const publishedAtOf = new Map(online.map((v) => [v.id as string, v.publishedAt]));
  const outsideKey = terms
    ? extraOutsidePay({
        tauxCPM: terms.tauxCPM,
        hasBonus: terms.videoBonus !== null || terms.hasCumulTiers,
      })
    : null;
  const noteText = (v: (typeof online)[number]): string | null => {
    const n = notes.get(v.id);
    if (v.extra) {
      if (n?.kind === "replaces") {
        const at = publishedAtOf.get(n.replacedId);
        return at != null
          ? t("extra.line.replaces", { date: dates.short(at) })
          : t("extra.line.replacesAny");
      }
      if (n?.kind === "outside" && outsideKey !== null && terms !== null && terms.montantFixe > 0) {
        return t(`extra.line.outside.${outsideKey}`);
      }
      return t("extra.pill");
    }
    if (n?.kind === "underMin" && terms !== null && terms.minVuesParVideo > 0) {
      return t("extra.line.underMin", { views: count(terms.minVuesParVideo) });
    }
    return null;
  };
  const shown = all ? online : online.slice(0, VIDEOS_FOLDED);
  const count = (x: number) => new Intl.NumberFormat(loc).format(x);

  return (
    <section data-testid="gains-videos" className="space-y-3">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-xl font-bold tracking-[-0.01em] text-slate-900">{t("gains.videos.title")}</h2>
        {online.length > VIDEOS_FOLDED && (
          <button
            type="button"
            onClick={() => setAll((a) => !a)}
            aria-expanded={all}
            data-testid="gains-videos-all"
            className="text-[15px] font-semibold text-orange-700 hover:text-orange-800"
          >
            {all ? t("gains.videos.less") : t("gains.videos.all", { count: online.length })}
          </button>
        )}
      </div>
      {online.length === 0 ? (
        <p className="rounded-2xl border border-slate-200 bg-white px-4 py-5 text-[15px] text-slate-600">
          {t("gains.videos.empty")}
        </p>
      ) : (
        <ul className="divide-y divide-slate-200 overflow-hidden rounded-2xl border border-slate-200 bg-white">
          {shown.map((v) => {
            const note = notes.get(v.id);
            const base0 = videoEarned(v);
            // La part de fixe qu'elle a prise à une mission sous le minimum :
            // son gain seul (vues, bonus) ne la porte pas.
            const earned =
              note?.kind === "replaces"
                ? Math.round(((base0 ?? 0) + note.fixed) * 100) / 100
                : base0;
            const noteLine = noteText(v);
            return (
              <li key={v.id}>
                <Link
                  href={portalHref(base, `/assignments/${v.id}`)}
                  prefetch={false}
                  data-testid="gains-video"
                  className="flex items-center gap-3 px-4 py-3.5 transition-colors hover:bg-slate-50"
                >
                  <span className="min-w-0 flex-1 space-y-1">
                    <span className="block truncate text-[15px] font-semibold text-slate-900">
                      {v.hook ? t("mission.quoted", { hook: v.hook }) : v.formatName}
                    </span>
                    <span className="block text-sm tabular-nums text-slate-500">
                      {v.views === null
                        ? t("gains.videos.linePending", { date: dates.row(v.publishedAt) })
                        : t("gains.videos.line", { date: dates.row(v.publishedAt), views: count(v.views) })}
                    </span>
                    {noteLine && (
                      <span
                        data-testid={v.extra ? "gains-video-extra" : "gains-video-undermin"}
                        className="block text-sm text-slate-700"
                      >
                        {noteLine}
                      </span>
                    )}
                  </span>
                  <span
                    className="shrink-0 text-base font-bold tabular-nums text-slate-900"
                    data-testid="gains-video-amount"
                  >
                    {earned === null ? "—" : money(earned, v.currency ?? current.payCurrency)}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/**
 * « Mon contrat », replié en une ligne qui le résume ; ouvert, ce que rapporte
 * une vidéo, chaque palier, l'objectif, le versement, les règles que ce contrat
 * met en jeu, et le PDF signé. `/contrat` renvoie ici, ouvert (#contrat).
 */
function ContractBlock({ cycle }: { cycle: Payment | null }) {
  const t = useTranslations("portal");
  const loc = useIntlLocale();
  const money = useMoney();
  const { current } = useCreatorProject();
  const terms = useMyTerms(current.projectId);
  const contracts = useMyContracts(current.projectId);
  // Ouvert d'office quand on arrive par /contrat ou « Voir mon contrat »
  // (#contrat), jusqu'à ce qu'elle le replie ou le rouvre elle-même.
  const linked = useHash() === "#contrat";
  const [toggled, setToggled] = useState<boolean | null>(null);
  const open = toggled ?? linked;
  const setOpen = (o: boolean) => setToggled(o);
  const ref = useRef<HTMLElement>(null);
  const loaded = terms !== undefined;
  useEffect(() => {
    if (loaded && linked) ref.current?.scrollIntoView({ block: "start" });
  }, [loaded, linked]);

  if (terms === undefined) return <Skeleton className="h-20 w-full rounded-2xl" />;
  const p: Terms | null = terms.pricing;
  const files = contracts ?? [];
  if (!p && files.length === 0) return null;

  const cur = p?.currency ?? null;
  const tiers = p?.videoBonus?.tiers ?? [];
  const list = (xs: string[]) => new Intl.ListFormat(loc, { type: "conjunction" }).format(xs);
  const summary = p
    ? [
        p.montantFixe > 0 && p.nbVideosCible > 0
          ? t("gains.contract.perVideo", { amount: money(fixePerVideo(p), cur) })
          : null,
        p.tauxCPM > 0 ? t("gains.contract.perThousand", { amount: formatMoney(p.tauxCPM, cur, loc) }) : null,
        tiers.length > 0
          ? t("gains.contract.tiers", {
              count: tiers.length,
              list: list(tiers.map((x) => formatViews(x.seuilVues, loc))),
            })
          : null,
      ]
        .filter((s): s is string => s !== null)
        .join(" · ")
    : t("gains.contract.signed");

  const live = cycle && cycle.status === "accruing" ? cycle.pricingBreakdown : null;
  const otherTerms = p && live ? termsPosition(p, live).otherTerms : false;
  const rules = p ? termsRules(p).filter((r) => r !== "paidEvery30") : [];
  const capText = p ? money(p.plafondParVideo, cur) : "";
  const count = (x: number) => new Intl.NumberFormat(loc).format(x);
  // VIDÉOS EN PLUS : la règle, et ce qu'elles touchent sous CE contrat.
  const extraRule = p
    ? [
        t("gains.contract.rule.extraVideos"),
        ...extraPayKeys(
          extraPayRule({
            montantFixe: p.montantFixe,
            minVuesParVideo: p.minVuesParVideo,
            tauxCPM: p.tauxCPM,
            hasBonus: p.videoBonus !== null || p.hasCumulTiers,
          }),
        ).map((k) => t(`extra.pay.${k.key}`, k.values ? { views: count(k.values.views) } : undefined)),
      ].join(" ")
    : null;

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-expanded={false}
        data-testid="gains-contract"
        className="flex w-full items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4 text-left transition-colors hover:bg-slate-50"
      >
        <span className="min-w-0 flex-1 space-y-1">
          <span className="block text-base font-semibold text-slate-900">{t("gains.contract.title")}</span>
          {summary && <span className="block text-sm text-slate-500">{summary}</span>}
        </span>
        <ChevronDownIcon className="size-5 shrink-0 text-slate-400" />
      </button>
    );
  }

  return (
    <section
      ref={ref}
      id="contrat"
      data-testid="gains-contract-open"
      className="scroll-mt-20 rounded-[20px] border border-slate-200 bg-white px-5 pt-2 pb-5"
    >
      <button
        type="button"
        onClick={() => setOpen(false)}
        aria-expanded
        data-testid="gains-contract"
        className="flex w-full items-center justify-between gap-3 pt-3 pb-3.5 text-left"
      >
        <span className="text-lg font-bold text-slate-900">{t("gains.contract.title")}</span>
        <ChevronDownIcon className="size-5 rotate-180 text-slate-400" />
      </button>
      {p && (
        <dl>
          {p.montantFixe > 0 && p.nbVideosCible > 0 && (
            <ContractRow
              kind="fixed"
              label={
                p.minVuesParVideo > 0
                  ? t("gains.contract.fixedMin", { views: count(p.minVuesParVideo) })
                  : t("gains.contract.fixed")
              }
              value={money(fixePerVideo(p), cur)}
            />
          )}
          {p.tauxCPM > 0 && (
            <>
              <ContractRow kind="cpm" label={t("gains.contract.cpm")} value={formatMoney(p.tauxCPM, cur, loc)} />
              <ContractRow kind="cap" label={t("gains.contract.cap")} value={money(p.plafondParVideo, cur)} />
            </>
          )}
          {tiers.map((x) => (
            <ContractRow
              key={x.seuilVues}
              kind="tier"
              label={t("gains.contract.tier", { views: formatViews(x.seuilVues, loc) })}
              value={`+${money(x.montant, cur)}`}
            />
          ))}
          {p.montantFixe > 0 && p.nbVideosCible > 0 && (
            <ContractRow
              kind="target"
              label={t("gains.contract.target")}
              value={t("gains.contract.targetValue", { count: p.nbVideosCible })}
            />
          )}
          {p.seuilVuesFixe > 0 && (
            <ContractRow
              kind="seuil"
              label={t("gains.contract.seuil")}
              value={t("gains.contract.seuilValue", { views: count(p.seuilVuesFixe) })}
            />
          )}
          <ContractRow kind="payout" label={t("gains.contract.payout")} value={t("gains.contract.payoutValue")} />
        </dl>
      )}
      {(rules.length > 0 || extraRule) && (
        <ul className="space-y-2 border-t border-slate-200 pt-3 text-[15px] text-slate-600">
          {rules.map((r) => (
            <li key={r} data-testid="gains-contract-rule" data-rule={r}>
              {r === "capPerVideo"
                ? t("gains.contract.rule.capPerVideo", { amount: capText })
                : t(`gains.contract.rule.${r}`)}
            </li>
          ))}
          {extraRule && (
            <li data-testid="gains-contract-rule" data-rule="extraVideos">
              {extraRule}
            </li>
          )}
        </ul>
      )}
      {otherTerms && (
        <p className="mt-3 text-[15px] text-slate-600" data-testid="gains-contract-other">
          {t("gains.contract.otherTerms")}
        </p>
      )}
      {files.length > 0 && (
        <div className="mt-4 space-y-2">
          {files.map((f) =>
            f.url ? (
              <a
                key={f._id}
                href={f.url}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="gains-contract-file"
                className="flex h-[52px] items-center justify-center gap-2.5 rounded-[14px] border border-slate-300 px-4 text-base font-semibold text-slate-900 transition-colors hover:bg-slate-50"
              >
                <FileTextIcon className="size-5 shrink-0" />
                <span className="truncate">
                  {files.length === 1 ? t("gains.contract.signed") : f.fileName}
                </span>
              </a>
            ) : (
              <p key={f._id} className="text-[15px] text-slate-600">
                {t("profil.contractMissing", { fileName: f.fileName })}
              </p>
            ),
          )}
        </div>
      )}
    </section>
  );
}

/**
 * Le fragment de l'adresse, relu à chaque rendu : Next le pose APRÈS avoir rendu
 * la nouvelle page (une lecture au montage le manquerait), et la page se rend à
 * nouveau dès que ses données arrivent.
 */
function subscribeHash(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  window.addEventListener("popstate", onChange);
  return () => {
    window.removeEventListener("hashchange", onChange);
    window.removeEventListener("popstate", onChange);
  };
}

function useHash(): string {
  return useSyncExternalStore(
    subscribeHash,
    () => window.location.hash,
    () => "",
  );
}

function ContractRow({ kind, label, value }: { kind: string; label: string; value: string }) {
  return (
    <div
      data-testid="gains-contract-row"
      data-row={kind}
      className="flex items-baseline justify-between gap-4 border-t border-slate-200 py-3"
    >
      <dt className="min-w-0 text-[15px] text-slate-700">{label}</dt>
      <dd className="shrink-0 text-base font-bold tabular-nums text-slate-900">{value}</dd>
    </div>
  );
}

/** Les cycles passés : la date du versement, ce qu'il a compté, son montant. */
function PayoutsBlock({ past }: { past: Payment[] }) {
  const t = useTranslations("portal.gains");
  if (past.length === 0) return null;
  return (
    <section data-testid="gains-payouts" className="space-y-3">
      <h2 className="text-xl font-bold tracking-[-0.01em] text-slate-900">{t("payouts.title")}</h2>
      <ul className="divide-y divide-slate-200 overflow-hidden rounded-2xl border border-slate-200 bg-white">
        {past.map((p) => (
          <PayoutRow key={p.key} p={p} />
        ))}
      </ul>
    </section>
  );
}

function PayoutRow({ p }: { p: Payment }) {
  const t = useTranslations("portal");
  const loc = useIntlLocale();
  const money = useMoney();
  const dates = useDates();
  const { current } = useCreatorProject();
  const [open, setOpen] = useState(false);
  const currency = p.currency ?? current.payCurrency;
  const { videos, tiers } = cycleCounts(p);
  const sub = [
    p.status === "cancelled"
      ? t("paiements.cancelledLabel")
      : p.status !== "paid"
        ? t("paiements.pending")
        : null,
    videos > 0 ? t("gains.payouts.videos", { count: videos }) : null,
    tiers > 0 ? t("gains.payouts.tiers", { count: tiers }) : null,
  ].filter((s): s is string => s !== null);

  return (
    <li data-testid="gains-payout" data-status={p.status}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-3.5 px-4 py-3.5 text-left transition-colors hover:bg-slate-50"
      >
        <span className="min-w-0 flex-1 space-y-1">
          <span className="block text-[15px] font-semibold text-slate-900">
            {p.status === "paid"
              ? dates.dayMonth(p.paidAt ?? p.cycleEnd)
              : formatCycleRange(p.cycleStart, p.cycleEnd, loc)}
          </span>
          {sub.length > 0 && <span className="block text-sm text-slate-500">{sub.join(" · ")}</span>}
        </span>
        <span
          className="shrink-0 text-[17px] font-bold tabular-nums text-slate-900"
          data-testid="gains-payout-amount"
        >
          {money(p.totalDue, currency)}
        </span>
        <ChevronRightIcon
          className={cn("size-4 shrink-0 text-slate-400 transition-transform", open && "rotate-90")}
        />
      </button>
      {open && (
        <div className="border-t border-slate-100 bg-slate-50/60">
          {p.computedBeforePayWindow && p.paidAt !== null && (
            <p data-testid="pre-cap-notice" className="border-b border-slate-100 px-4 py-2 text-sm text-slate-500">
              {t("paiements.preCapNotice", {
                paid: formatMoneyDate(p.paidAt, loc),
                effective: formatMoneyDate(PAY_WINDOW_EFFECTIVE_AT, loc),
              })}
            </p>
          )}
          {p.lineItems.length > 0 ? (
            <LineItems p={p} currency={currency} />
          ) : (
            <div className="p-3">
              <PricingBreakdown b={p.pricingBreakdown} videos={p.bonusVideos} currency={currency} />
            </div>
          )}
        </div>
      )}
    </li>
  );
}

function RewardText({ reward, currency }: { reward: ProgressionReward; currency?: string | null }) {
  const loc = useIntlLocale();
  const tLabel = useLabel();
  return (
    <>
      {reward.kind === "cash"
        ? `+${formatMoney(reward.amount, currency, loc)}`
        : (reward.label ?? tLabel("progression.reward"))}
    </>
  );
}

/** Paliers de CUMUL de vues (barème qui en porte) : débloqués, en cours, verrouillés. */
function TiersCard() {
  const t = useTranslations("portal");
  const loc = useIntlLocale();
  const { current } = useCreatorProject();
  const raw = useMyProgression(current.projectId);
  if (raw === undefined) return <Skeleton className="h-64 w-full rounded-2xl" />;
  if (raw === null) return null;
  const p = buildProgression(raw);
  if (p.ladder.length === 0) return null;
  const nextIndex = p.ladder.findIndex((l) => !l.unlocked);

  return (
    <section data-testid="gains-tiers" className="space-y-3">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-xl font-bold tracking-[-0.01em] text-slate-900">{t("gains.tiersTitle")}</h2>
        <p className="text-sm tabular-nums text-slate-500">
          {formatViews(p.cumulViews, loc)} · {t("progression.cumulViews")}
        </p>
      </div>
      <ol className="divide-y divide-slate-200 rounded-2xl border border-slate-200 bg-white px-4">
        {p.ladder.map((l, i) => {
          const state = l.unlocked ? "done" : i === nextIndex ? "now" : "todo";
          return (
            <li key={l.threshold} data-state={state} className="space-y-2 py-3.5">
              <div className="flex items-baseline justify-between gap-3">
                <p
                  className={cn(
                    "text-[15px] font-semibold",
                    state === "todo" ? "text-slate-500" : "text-slate-900",
                  )}
                >
                  {t("progression.thresholdViews", { views: formatViews(l.threshold, loc) })}
                </p>
                <p
                  className={cn(
                    "text-base font-bold tabular-nums",
                    state === "todo" ? "text-slate-400" : "text-slate-900",
                  )}
                >
                  <RewardText reward={l.reward} currency={current.payCurrency} />
                </p>
              </div>
              {state === "now" && (
                <Bar
                  value={Math.round(p.progressToNext * 100)}
                  max={100}
                  label={t("progression.thresholdViews", { views: formatViews(l.threshold, loc) })}
                />
              )}
              <p className="text-sm text-slate-500">
                {state === "done"
                  ? l.unlockedAt
                    ? `${t("progression.unlocked")} · ${formatMoneyDate(l.unlockedAt, loc)}`
                    : t("progression.unlocked")
                  : state === "now"
                    ? t("progression.viewsToGo", {
                        count: p.remainingViews,
                        views: formatViews(p.remainingViews, loc),
                      })
                    : t("gains.toGo", {
                        views: formatViews(Math.max(0, l.threshold - p.cumulViews), loc),
                      })}
              </p>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** Les victoires en badges (choix B5 C : plus de page Progression, ses badges ici). */
function VictoriesCard() {
  const { current } = useCreatorProject();
  const raw = useMyProgression(current.projectId);
  if (raw === undefined) return <Skeleton className="h-32 w-full rounded-2xl" />;
  if (raw === null) return null;
  return <VictoriesRow victories={buildProgression(raw).victories} />;
}
