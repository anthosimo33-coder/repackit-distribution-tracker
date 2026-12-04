"use client";

import { useState } from "react";
import type { api } from "@/convex/_generated/api";
import { cn } from "@/lib/utils";
import { formatMoney } from "@/lib/format-rate";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { publishedAgo } from "@/lib/video-tracking";
import {
  PLATFORM_STYLE,
  PLATFORM_STYLE_FALLBACK,
} from "@/components/portal/platform-style";
import { ExternalLinkIcon } from "lucide-react";
import type { FunctionReturnType } from "convex/server";
import { useTranslations } from "next-intl";

/**
 * LE RELEVÉ D'UN CYCLE, ligne à ligne — ce qui était « Mes paiements », replié
 * sous « Comment c'est calculé » (cycle en cours) et sous chaque versement de
 * la page Gains.
 *
 * Purement en lecture : identique pour la créatrice et en observation, seules
 * les données sont scopées (useMyPayments).
 */

export type Payment = FunctionReturnType<typeof api.payments.getMyPayments>[number];
type BonusVideo = Payment["bonusVideos"][number];

const fmtViews = (n: number, locale: string) => n.toLocaleString(locale);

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


/**
 * Aperçu PRICING temps réel d'une période non payée : fixe acquis (X/cible
 * vidéos → Y$ sur montantFixe), CPM accumulé (sur les vues), bonus, total.
 */
export function PricingBreakdown({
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
                  (a) => a.pricingId === g.pricingId && a.sousMinimum === true,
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

export function LineItems({ p, currency }: { p: Payment; currency?: string | null }) {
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

