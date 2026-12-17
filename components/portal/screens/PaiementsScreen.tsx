"use client";

import { useState } from "react";
import Link from "next/link";
import { api } from "@/convex/_generated/api";
import { useCreatorProject } from "@/components/portal/CreatorProjectProvider";
import { PaymentInfoNudge } from "@/components/portal/PaymentInfoNudge";
import { useMyPayments, useMyBonusStatus } from "@/components/portal/creator-data";
import { usePortalBase } from "@/components/portal/ViewAsContext";
import { portalHref } from "@/lib/view-as";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { formatMoney } from "@/lib/format-rate";
import { formatMoneyDate } from "@/lib/format";
import { formatCycleRange } from "@/lib/pay-cycle";
import { PAY_WINDOW_EFFECTIVE_AT } from "@/convex/payWindow";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { publishedAgo } from "@/lib/video-tracking";
import {
  PLATFORM_STYLE,
  PLATFORM_STYLE_FALLBACK,
} from "@/components/portal/platform-style";
import { PlatformLogo } from "@/components/PlatformLogo";
import { ArrowRightIcon, ChevronRightIcon, ExternalLinkIcon } from "lucide-react";
import type { FunctionReturnType } from "convex/server";
import type { Id } from "@/convex/_generated/dataModel";
import { useTranslations } from "next-intl";

/**
 * « Mes paiements / gains » — écran RÉUTILISÉ par le portail créateur normal ET
 * le mode admin « voir l'espace d'un créateur ». Écran PUREMENT en lecture
 * (aucune mutation) → identique dans les deux modes, seules les données sont
 * scopées (useMyPayments / useMyBonusStatus : getMy* en normal, queries admin
 * scopées projet en view-as).
 */

type Payment = FunctionReturnType<typeof api.payments.getMyPayments>[number];
type BonusVideo = Payment["bonusVideos"][number];

const DAY_MS = 86_400_000;
const fmtViews = (n: number, locale: string) => n.toLocaleString(locale);

/**
 * Paliers de bonus (cumul de vues À VIE) — motivant : cumul, jauge vers le
 * prochain palier, et mur des récompenses débloquées (cash + nature).
 */
function BonusTierPanel({
  projectId,
  currency,
}: {
  projectId: Id<"projects">;
  currency?: string | null;
}) {
  const t = useTranslations("portal");
  const loc = useIntlLocale();
  const status = useMyBonusStatus(projectId);
  const base = usePortalBase();
  if (!status || (status.tiers.length === 0 && status.natureUnlocked.length === 0))
    return null;
  const next = status.nextTier;
  const prevSeuil = [...status.crossed]
    .map((t) => t.seuilVues)
    .sort((a, b) => b - a)[0] ?? 0;
  const span = next ? next.seuilVues - prevSeuil : 1;
  const done = next ? status.cumulViews - prevSeuil : 1;
  const pct = next ? Math.max(0, Math.min(100, Math.round((done / span) * 100))) : 100;
  return (
    <Card className="border-amber-200 bg-amber-50/40">
      <CardContent className="space-y-3 py-5">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-sm font-semibold text-amber-900">
            {t("paiements.tiersTitle")}
          </span>
          <span
            className="text-sm font-medium tabular-nums text-amber-800"
            data-testid="cumul-views"
          >
            {t("paiements.cumulViews", {
              views: fmtViews(status.cumulViews, loc),
            })}
          </span>
        </div>
        {next ? (
          <div className="space-y-1">
            <div className="h-2 w-full overflow-hidden rounded-full bg-amber-100">
              <div
                className="h-full rounded-full bg-amber-400"
                style={{ width: `${pct}%` }}
              />
            </div>
            <p className="text-xs text-amber-800">
              {t("paiements.viewsBefore", {
                count: status.viewsToNext ?? 0,
                views: fmtViews(status.viewsToNext ?? 0, loc),
                reward:
                  next.rewardType === "cash"
                    ? formatMoney(next.montant ?? 0, currency, loc)
                    : (next.libelle ?? t("paiements.rewardFallback")),
              })}
            </p>
          </div>
        ) : (
          <p className="text-xs text-amber-800">
            {t("progression.allUnlocked")}
          </p>
        )}
        {(status.cashUnlockedTotal > 0 || status.natureUnlocked.length > 0) && (
          <div className="flex flex-wrap gap-1.5 pt-1">
            {status.cashUnlockedTotal > 0 && (
              <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-700">
                {t("progression.cashUnlocked", {
                  amount: formatMoney(status.cashUnlockedTotal, currency, loc),
                })}
              </span>
            )}
            {status.natureUnlocked.map((r, i) => (
              <span
                key={i}
                className="rounded-full bg-violet-100 px-2.5 py-0.5 text-xs font-semibold text-violet-700"
              >
                🎁 {r.libelle}
              </span>
            ))}
          </div>
        )}
        <Link
          href={portalHref(base, "/gains")}
          className="inline-flex items-center gap-1 pt-1 text-sm font-medium text-amber-900 underline underline-offset-4 hover:text-amber-700"
        >{t("paiements.seeProgress")}<ArrowRightIcon className="size-3.5" />
        </Link>
      </CardContent>
    </Card>
  );
}

const KIND_TAG = {
  base: { labelKey: "paiements.kind.base", className: "bg-slate-200 text-slate-600" },
  bonus: { labelKey: "paiements.kind.bonus", className: "bg-indigo-50 text-indigo-600" },
  fixed: { labelKey: "paiements.kind.fixed", className: "bg-emerald-50 text-emerald-600" },
  cpm: { labelKey: "paiements.kind.cpm", className: "bg-sky-50 text-sky-600" },
  bonus_tier: { labelKey: "paiements.kind.bonus_tier", className: "bg-amber-50 text-amber-600" },
  // Chantier pricing talent/clippeur — quatre modèles, quatre étiquettes.
  clip: { labelKey: "paiements.kind.clip", className: "bg-violet-50 text-violet-600" },
  retainer: { labelKey: "paiements.kind.retainer", className: "bg-teal-50 text-teal-600" },
  // Prime de défi — une COULEUR À ELLE. Reprendre l'ambre des paliers ferait
  // lire deux natures de gain comme une seule dans le relevé.
  challenge: { labelKey: "paiements.kind.challenge", className: "bg-rose-50 text-rose-600" },
  // Bonus PAR VIDÉO — distinct du palier (cumul) : une autre couleur, pour que
  // « cette vidéo a franchi son seuil » ne se lise pas comme un palier de cumul.
  video_bonus: { labelKey: "paiements.kind.video_bonus", className: "bg-orange-50 text-orange-700" },
} as const;

function KindTag({
  kind,
}: {
  kind:
    | "base"
    | "bonus"
    | "fixed"
    | "cpm"
    | "bonus_tier"
    | "clip"
    | "retainer"
    | "challenge"
    | "video_bonus";
}) {
  const tag = KIND_TAG[kind] ?? KIND_TAG.base;
  const tt = useTranslations("portal");
  return (
    <span
      className={cn(
        "inline-flex shrink-0 rounded px-1.5 py-0.5 text-[0.65rem] font-semibold uppercase",
        tag.className,
      )}
    >
      {tt(tag.labelKey)}
    </span>
  );
}

/**
 * La VIDÉO qui a rapporté un bonus, sous sa ligne : son nom (celui de « Mes
 * vidéos »), sa date, et un lien vers chaque post. Sans elle, cinq lignes
 * « Bonus vidéo — N vues » ne disaient pas laquelle était laquelle.
 */
function BonusVideoRef({ video }: { video: BonusVideo | undefined }) {
  const t = useTranslations("portal");
  const [now] = useState(() => Date.now());
  if (!video) return null;
  return (
    <div
      data-testid="bonus-video-ref"
      className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500"
    >
      <span className="min-w-0 font-medium text-slate-700">{video.title}</span>
      <span>{t("videos.publishedAgo", publishedAgo(video.publishedAt, now))}</span>
      {video.posts.map((p) => (
        <a
          key={`${p.platform}:${p.url}`}
          href={p.url}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={t("assignment.seePostOn", { platform: p.platform })}
          className={cn(
            "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[0.65rem] font-semibold uppercase tracking-wide hover:opacity-80",
            PLATFORM_STYLE[p.platform] ?? PLATFORM_STYLE_FALLBACK,
          )}
        >
          <PlatformLogo plateforme={p.platform} />
          {p.platform}
          <ExternalLinkIcon className="size-3" />
        </a>
      ))}
    </div>
  );
}

/** Les vidéos d'un barème restées sous le minimum de vues par vidéo. */
function UnderMinimumList({
  count,
  min,
  rows,
  videos,
}: {
  count: number;
  min: number;
  rows: { assignmentId: string; totalViews: number }[];
  videos: BonusVideo[];
}) {
  const t = useTranslations("portal");
  const loc = useIntlLocale();
  const titleOf = new Map(videos.map((v) => [v.assignmentId, v.title]));
  return (
    <div className="mt-1 space-y-1.5 rounded-md bg-amber-50 px-3 py-2" data-testid="fixe-under-min">
      <p className="text-xs font-semibold text-amber-900">
        {t("paiements.fixeMin.title", { count, views: fmtViews(min, loc) })}
      </p>
      {rows.map((r) => (
        <div key={r.assignmentId} className="flex justify-between gap-3 text-xs">
          <span className="min-w-0 truncate text-slate-700">
            {titleOf.get(r.assignmentId) ?? ""}
          </span>
          <span className="shrink-0 font-semibold tabular-nums text-amber-900">
            {t("paiements.fixeMin.views", { views: fmtViews(r.totalViews, loc) })}
          </span>
        </div>
      ))}
      <p className="text-[11px] leading-relaxed text-amber-900/80">
        {t("paiements.fixeMin.rule", { views: fmtViews(min, loc) })}
      </p>
    </div>
  );
}

/** Sous les bonus vidéo : la grille qui les a produits (« Mon contrat »). */
function SeeGridLink() {
  const t = useTranslations("portal");
  const base = usePortalBase();
  return (
    <Link
      href={portalHref(base, "/contrat")}
      data-testid="see-grid"
      className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 underline underline-offset-4 hover:text-slate-700"
    >
      {t("paiements.seeGrid")}
      <ArrowRightIcon className="size-3" />
    </Link>
  );
}

/**
 * Aperçu PRICING temps réel d'une période non payée : fixe acquis (X/cible
 * vidéos → Y$ sur montantFixe), CPM accumulé (sur les vues), bonus, total.
 */
function PricingBreakdown({
  b,
  videos,
  currency,
}: {
  b: Payment["pricingBreakdown"];
  videos: BonusVideo[];
  currency?: string | null;
}) {
  const t = useTranslations("portal");
  const loc = useIntlLocale();
  if (b.total <= 0 && b.perPricing.length === 0) return null;
  // Un cycle peut mélanger DEUX barèmes (un pricing édité en place laisse des
  // vidéos figées sur l'ancien) : on rend alors une ligne PAR barème, sinon le
  // libellé du premier groupe décrirait un total qui en couvre deux.
  const groupes = b.perPricing;
  return (
    <div className="space-y-2 rounded-lg border border-slate-200 bg-white p-4">
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">{t("paiements.liveDetail")}</p>
      {groupes.length === 0 ? (
        <Row label={t("paiements.fixe")} amount={b.fixedTotal} currency={currency} />
      ) : (
        groupes
          // ⚠️ Un barème à budget fixe NUL — celui des DÉFIS — produirait une
          // ligne « Fixe — 3/1 vidéos publiées sur 0,00 → 0,00 » : un zéro qui
          // n'apprend rien et qui laisse croire à un manque à gagner. On ne
          // montre le fixe que là où il existe.
          .filter((g) => g.montantFixe > 0 || g.fixed > 0)
          .map((g) => (
          <div key={`${g.pricingId}:${g.montantFixe}:${g.nbVideosCible}`}>
            <Row
              label={t("paiements.line.fixedGroup", {
                done: g.videoCount,
                target: g.nbVideosCible,
              })}
              sub={t("paiements.line.outOf", {
                amount: formatMoney(g.montantFixe, currency, loc),
              })}
              amount={g.fixed}
              currency={currency}
            />
            {/* JAUGE DU SEUIL — rendue seulement quand le barème en porte un.
                Un forfait conditionnel qu'elle ne voit pas est un litige
                programmé : elle doit pouvoir lire, AVANT la fin du mois, ce
                qu'il reste à faire pour que le fixe soit dû. */}
            {g.seuilVuesFixe > 0 && (
              <div className="mt-1 space-y-1 rounded-md bg-slate-50 px-3 py-2">
                <div className="flex items-baseline justify-between gap-2 text-xs">
                  <span className="tabular-nums text-slate-700">
                    {t("paiements.fixeSeuil.gauge", {
                      done: fmtViews(g.groupViews, loc),
                      target: fmtViews(g.seuilVuesFixe, loc),
                    })}
                  </span>
                  {!g.fixeBloque && (
                    <span className="text-emerald-700">
                      {t("paiements.fixeSeuil.unlocked")}
                    </span>
                  )}
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-slate-200">
                  <div
                    className={
                      g.fixeBloque ? "h-full bg-amber-500" : "h-full bg-emerald-500"
                    }
                    style={{
                      width: `${Math.min(100, Math.round((g.groupViews / Math.max(1, g.seuilVuesFixe)) * 100))}%`,
                    }}
                  />
                </div>
                {g.fixeBloque && (
                  <p className="text-[11px] leading-relaxed text-slate-500">
                    {t("paiements.fixeSeuil.locked", {
                      target: fmtViews(g.seuilVuesFixe, loc),
                    })}
                  </p>
                )}
              </div>
            )}
            {/* MINIMUM DE VUES PAR VIDÉO — les vidéos qui n'ont pas touché leur
                fixe, nommées : un fixe manquant sans la vidéo qui l'explique
                serait invérifiable. */}
            {(g.videosSousMinimum ?? 0) > 0 && (
              <UnderMinimumList
                count={g.videosSousMinimum ?? 0}
                min={g.minVuesParVideo ?? 0}
                rows={b.perAssignment.filter(
                  (a) => a.pricingId === g.pricingId && a.sousMinimum === true && !a.extra,
                )}
                videos={videos}
              />
            )}
          </div>
        ))
      )}
      <Row label={t("paiements.cpmAccum")} amount={b.cpmTotal} currency={currency} />
      {b.bonusTierCashTotal > 0 &&
        (b.bonusTierCashUnlocks.length > 0 ? (
          // Une ligne par palier cash débloqué sur ce cycle (cohérent avec la
          // paie : Σ montants = bonusTierCashTotal, sous-total inchangé).
          b.bonusTierCashUnlocks.map((u, i) => (
            <Row
              key={i}
              label={t("paiements.line.tierBonus", {
                views: fmtViews(u.seuilVues, loc),
              })}
              amount={u.montant}
              currency={currency}
            />
          ))
        ) : (
          // Cycle gelé (payé) → détail par palier indisponible : ligne agrégée.
          <Row
            label={t("paiements.bonusTiers")}
            amount={b.bonusTierCashTotal}
            currency={currency}
          />
        ))}
      {/* ⚠️ LA PRIME DE DÉFI, une ligne PAR VICTOIRE. Sans elle, le sous-total
          contenait la prime sans qu'aucune ligne ne la nomme : la créatrice
          voyait « 195,08 de CPM » puis « 395,08 de sous-total » et l'addition
          ne tombait pas juste. Constaté à l'œil sur une capture, pas au
          typage. */}
      {b.challengeWins.map((w, i) => (
        <Row
          key={`${w.winId}:${i}`}
          label={t("paiements.line.challengeWin", { name: w.challengeName })}
          amount={w.montant}
          currency={currency}
        />
      ))}
      {/* Bonus PAR VIDÉO — une ligne par vidéo qui a franchi un seuil, pour que
          le sous-total s'additionne à l'œil (même leçon que la prime de défi),
          et sous chacune, LA vidéo qui l'a rapporté. */}
      {b.videoBonuses.map((vb, i) => (
        <div key={`${vb.assignmentId}:${i}`}>
          <Row
            label={t(
              vb.carriedOver ? "paiements.line.videoBonusCarried" : "paiements.line.videoBonus",
              { views: fmtViews(vb.views, loc) },
            )}
            amount={vb.montant}
            currency={currency}
          />
          <BonusVideoRef
            video={videos.find((v) => v.assignmentId === vb.assignmentId)}
          />
          {/* REPORTÉ : une vidéo d'un cycle déjà payé, dont le palier est tombé
              après ce paiement. Sans la phrase, elle se demanderait pourquoi une
              vidéo du mois dernier apparaît sur ce cycle. */}
          {vb.carriedOver && (
            <p className="mt-0.5 text-[11px] leading-relaxed text-slate-500">
              {t("paiements.videoBonusCarriedHint")}
            </p>
          )}
        </div>
      ))}
      {b.videoBonuses.length > 0 && <SeeGridLink />}
      <div className="flex items-center justify-between border-t border-slate-100 pt-2 text-sm font-semibold">
        <span>{t("paiements.subtotal")}</span>
        <span className="tabular-nums" data-testid="pricing-total">
          {formatMoney(b.total, currency, loc)}
        </span>
      </div>
    </div>
  );
}

function Row({
  label,
  sub,
  amount,
  currency,
}: {
  label: string;
  sub?: string;
  amount: number;
  currency?: string | null;
}) {
  const loc = useIntlLocale();
  return (
    <div className="flex items-center justify-between gap-3 text-sm">
      <span className="min-w-0 text-slate-600">
        {label}
        {sub ? <span className="text-slate-400"> {sub}</span> : null}
      </span>
      <span className="shrink-0 tabular-nums text-slate-900">
        {formatMoney(amount, currency, loc)}
      </span>
    </div>
  );
}

/**
 * Libellé d'une ligne de paie.
 *
 * `label` est une phrase FIGÉE en base au moment du paiement, en français :
 * « Fixe — 3 vidéos publiées ». Aucune extraction ne peut la traduire — c'est
 * de la donnée, pas de l'interface. Les lignes écrites depuis A9 portent en
 * plus un `detail` STRUCTURÉ, et c'est lui qu'on rend quand il est là.
 *
 * ⚠️ REPLI SUR `label` : les paiements ANTÉRIEURS n'ont pas de `detail` et
 * restent affichés en français. C'est assumé — un créateur US nouvellement
 * onboardé n'a pas d'historique, et réécrire le passé serait falsifier un
 * grand livre. Cf I18N_STATUS.md, dette « migration des libellés de paie ».
 */
function useLineLabel() {
  const t = useTranslations("portal.paiements.line");
  return (li: Payment["lineItems"][number]) => {
    const d = li.detail;
    if (d) {
      if (li.kind === "fixed" && d.videoCount !== undefined) {
        return t("fixed", { count: d.videoCount });
      }
      if (li.kind === "cpm" && d.views !== undefined) {
        return t("cpm", { views: d.views });
      }
      if (li.kind === "retainer" && d.cycleIndex !== undefined) {
        return t("retainer", { cycle: d.cycleIndex });
      }
      // Le NOM du défi vient de la donnée gelée ; la phrase se compose dans SA
      // langue. `label` (français, figé au paiement) reste le repli des lignes
      // écrites avant ce champ.
      if (li.kind === "challenge" && d.challengeName !== undefined) {
        return t("challenge", { name: d.challengeName });
      }
      if (li.kind === "video_bonus" && d.views !== undefined) {
        return t(d.carriedOver ? "videoBonusCarried" : "videoBonus", { views: d.views });
      }
    }
    if (li.kind === "bonus_tier") return t("bonusTier");
    return li.label;
  };
}

function LineItems({ p, currency }: { p: Payment; currency?: string | null }) {
  const lineLabel = useLineLabel();
  const t = useTranslations("portal");
  const loc = useIntlLocale();
  return (
    <ul className="divide-y divide-slate-100">
      {p.lineItems.map((li, i) => (
        <li key={i} className="px-4 py-2.5 text-sm">
          <div className="flex items-center justify-between gap-3">
            <span className="flex min-w-0 items-center gap-2">
              <KindTag kind={li.kind} />
              <span className="truncate text-slate-700">{lineLabel(li)}</span>
            </span>
            <span className="shrink-0 tabular-nums text-slate-900">
              {formatMoney(li.amount, currency, loc)}
            </span>
          </div>
          {li.kind === "video_bonus" && li.assignmentId && (
            <BonusVideoRef
              video={p.bonusVideos.find((v) => v.assignmentId === li.assignmentId)}
            />
          )}
        </li>
      ))}
      <li className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm font-semibold">
        <span>{t("paiements.total")}</span>
        <span className="tabular-nums">{formatMoney(p.totalDue, currency, loc)}</span>
      </li>
    </ul>
  );
}

function PastPeriod({ p, currency }: { p: Payment; currency?: string | null }) {
  const t = useTranslations("portal");
  const loc = useIntlLocale();
  const [open, setOpen] = useState(false);
  return (
    <Card>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
      >
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <ChevronRightIcon
            className={cn(
              "size-4 shrink-0 text-slate-400 transition-transform",
              open && "rotate-90",
            )}
          />
          <span className="font-medium text-slate-900">
            {formatCycleRange(p.cycleStart, p.cycleEnd, loc)}
          </span>
          {p.status === "cancelled" ? (
            // Dû effacé par l'équipe : « Annulé », sans motif (arbitrage du
            // 25/11/2026 — le motif reste côté admin).
            <span className="rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-600">
              {t("paiements.cancelledLabel")}
            </span>
          ) : p.status === "paid" ? (
            <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700">
              {p.paidAt
                ? t("paiements.paidOn", {
                    date: formatMoneyDate(p.paidAt, loc),
                  })
                : t("paiements.paidLabel")}
            </span>
          ) : (
            <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-700">{t("paiements.pending")}</span>
          )}
        </span>
        <span className="shrink-0 tabular-nums font-medium text-slate-900">
          {formatMoney(p.totalDue, currency, loc)}
        </span>
      </button>
      {open && (
        <div className="border-t border-slate-100">
          {/* ANCIENNE RÈGLE — mention DATÉE, jamais générique. Un cycle payé
              avant le plafond garde son montant gelé : sans cette phrase, deux
              cycles côte à côte affichent deux logiques de calcul et rien ne
              l'explique. Elle nomme les deux dates (celle du paiement, celle de
              l'entrée en vigueur) pour que la comparaison soit vérifiable. */}
          {p.computedBeforePayWindow && p.paidAt !== null && (
            <p
              data-testid="pre-cap-notice"
              className="border-b border-slate-100 bg-slate-50 px-4 py-2 text-xs text-slate-500"
            >
              {t("paiements.preCapNotice", {
                paid: formatMoneyDate(p.paidAt, loc),
                effective: formatMoneyDate(PAY_WINDOW_EFFECTIVE_AT, loc),
              })}
            </p>
          )}
          <LineItems p={p} currency={currency} />
        </div>
      )}
    </Card>
  );
}

export default function PaiementsScreen() {
  const t = useTranslations("portal");
  const loc = useIntlLocale();
  const { current: currentProject } = useCreatorProject();
  // Devise de la paie créatrices (projects.payCurrency, $ Snytch ; null → sans
  // symbole), passée aux sous-composants (un hook ne court qu'en corps de composant).
  const payCurrency = currentProject.payCurrency;
  const payments = useMyPayments(currentProject.projectId);

  const loading = payments === undefined;
  const list = payments ?? [];
  // Ancre temporelle stable au montage (relative time déterministe au render).
  const [now] = useState(() => Date.now());
  // Cycle J+30 EN COURS = celui qui contient maintenant (sinon le plus récent).
  const current =
    list.find((p) => now >= p.cycleStart && now < p.cycleEnd) ?? list[0] ?? null;
  const past = list.filter((p) => p !== current);
  const dueNow = current?.totalDue ?? 0;
  // Chaque cycle s'affiche dans SA devise (celle gelée au paiement) : une
  // créatrice passée du dollar à l'euro relit ses anciens cycles en dollars.
  const currentCurrency = current?.currency ?? payCurrency;
  // « Prochaine paie » = FIN du cycle courant (plus de « 10 du mois »).
  const nextTs = current?.cycleEnd ?? null;
  const days =
    nextTs !== null ? Math.max(0, Math.ceil((nextTs - now) / DAY_MS)) : null;

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <h1 className="text-2xl font-semibold tracking-tight text-slate-900">{t("paiements.title")}</h1>

      {/* QW3 — coordonnées de paiement manquantes alors que des gains sont dus. */}
      <PaymentInfoNudge projectId={currentProject.projectId} />

      <BonusTierPanel projectId={currentProject.projectId} currency={payCurrency} />

      {loading ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <>
          {/* Montant dû (période en cours) + prochaine date de paie */}
          <Card>
            <CardContent className="space-y-1 py-7 text-center">
              <p className="text-sm text-slate-500">
                {current
                  ? t("paiements.dueForCycle", { range: formatCycleRange(current.cycleStart, current.cycleEnd, loc) })
                  : t("paiements.dueThisCycle")}
              </p>
              <p
                className="text-4xl font-semibold tabular-nums text-slate-900"
                data-testid="due-now"
              >
                {formatMoney(dueNow, currentCurrency, loc)}
              </p>
              {current?.status === "cancelled" ? (
                <p className="text-sm text-slate-500" data-testid="cycle-cancelled">
                  {t("paiements.cancelledLabel")}
                </p>
              ) : nextTs !== null && days !== null ? (
                <p className="text-sm text-slate-500">
                  {dueNow > 0
                    ? t("paiements.paidIn", {
                        days,
                        date: formatMoneyDate(nextTs, loc),
                      })
                    : t("paiements.nextPayout", {
                        date: formatMoneyDate(nextTs, loc),
                      })}
                </p>
              ) : (
                <p className="text-sm text-slate-500">{t("paiements.firstPayHint")}</p>
              )}
            </CardContent>
          </Card>

          {/* Détail — période en cours : aperçu pricing temps réel (nouveau
              modèle) + lineItems legacy éventuelles. */}
          <section className="space-y-2">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-400">{t("paiements.currentCycle")}</h2>
            {current?.status === "cancelled" ? (
              <Card>
                <CardContent className="py-8 text-center text-sm text-slate-500">{t("paiements.cancelledCycle")}</CardContent>
              </Card>
            ) : !current ||
            (current.lineItems.length === 0 &&
              current.pricingBreakdown.total <= 0) ? (
              <Card>
                <CardContent className="py-8 text-center text-sm text-slate-500">{t("paiements.noVideoCycle")}</CardContent>
              </Card>
            ) : (
              <div className="space-y-2">
                <PricingBreakdown
                  b={current.pricingBreakdown}
                  videos={current.bonusVideos}
                  currency={currentCurrency}
                />
                {current.lineItems.length > 0 && (
                  <Card>
                    <CardContent className="p-0">
                      <LineItems p={current} currency={currentCurrency} />
                    </CardContent>
                  </Card>
                )}
              </div>
            )}
          </section>

          {/* Historique des périodes passées (repliées) */}
          {past.length > 0 && (
            <section className="space-y-2">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-400">{t("paiements.history")}</h2>
              <div className="space-y-2">
                {past.map((p) => (
                  <PastPeriod key={p.key} p={p} currency={p.currency ?? payCurrency} />
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
