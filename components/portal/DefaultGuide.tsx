"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import type { Id } from "@/convex/_generated/dataModel";
import { useArgentObservable, useMyTerms } from "@/components/portal/creator-data";
import { usePortalBase } from "@/components/portal/ViewAsContext";
import { formatMoney, formatMoneyWhole } from "@/lib/format-rate";
import { portalHref } from "@/lib/view-as";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { cn } from "@/lib/utils";

/**
 * LE GUIDE PAR DÉFAUT — quatre étapes, puis comment elle est payée.
 *
 * POURQUOI. Un projet qui n'a rien rédigé servait un texte d'avant la refonte
 * (« À produire », « resoumettre une URL », « Mes paiements ») : il décrivait
 * des écrans qui n'existent plus. Ici les étapes sont celles du parcours actuel,
 * traduites, et la paie se lit sur SON barème (useMyTerms) : les vrais chiffres,
 * pas « un tarif de base, parfois un bonus ». Le détail reste au contrat.
 *
 * Rendu seulement quand le projet n'a NI module publié NI guide rédigé (cf
 * GuideScreen) : un guide écrit par l'équipe passe toujours devant.
 */
const STEPS = ["receive", "shoot", "review", "publish"] as const;

function money(n: number, currency: string | null, loc: string): string {
  return Number.isInteger(n) ? formatMoneyWhole(n, currency, loc) : formatMoney(n, currency, loc);
}

export function DefaultGuide({ projectId }: { projectId: Id<"projects"> }) {
  const t = useTranslations("portal.guide.default");
  return (
    <div className="space-y-6">
      <ol className="space-y-5" data-testid="default-guide-steps">
        {STEPS.map((k, i) => (
          <li key={k} className="flex gap-4">
            <span
              aria-hidden
              className={cn(
                "flex size-8 shrink-0 items-center justify-center rounded-full text-[15px] font-bold text-white",
                i === STEPS.length - 1 ? "bg-primary" : "bg-slate-900",
              )}
            >
              {i + 1}
            </span>
            <div className="space-y-1 pt-0.5">
              <p className="text-[17px] font-semibold text-slate-900">{t(`steps.${k}.title`)}</p>
              <p className="text-[15px] leading-relaxed text-slate-600">{t(`steps.${k}.body`)}</p>
            </div>
          </li>
        ))}
      </ol>
      <PaySummary projectId={projectId} />
    </div>
  );
}

function PaySummary({ projectId }: { projectId: Id<"projects"> }) {
  const t = useTranslations("portal.guide.default");
  const loc = useIntlLocale();
  const base = usePortalBase();
  const argent = useArgentObservable();
  const terms = useMyTerms(projectId);
  const p = terms?.pricing;
  if (!argent || !p) return null;

  const fixed = p.nbVideosCible > 0 ? p.montantFixe / p.nbVideosCible : 0;
  const views = (n: number) =>
    new Intl.NumberFormat(loc, { notation: "compact", maximumFractionDigits: 1 }).format(n);
  const cells: { value: string; label: string }[] = [];
  if (fixed > 0) {
    cells.push({
      value: money(fixed, p.currency, loc),
      label:
        p.minVuesParVideo > 0
          ? t("pay.perVideoMin", { views: views(p.minVuesParVideo) })
          : t("pay.perVideo"),
    });
  }
  if (p.tauxCPM > 0) {
    cells.push({ value: `+${money(p.tauxCPM, p.currency, loc)}`, label: t("pay.cpm") });
  }
  for (const tier of p.videoBonus?.tiers ?? []) {
    cells.push({
      value: `+${money(tier.montant, p.currency, loc)}`,
      label: t("pay.tier", { views: views(tier.seuilVues) }),
    });
  }
  if (cells.length === 0) return null;

  return (
    <section
      data-testid="default-guide-pay"
      className="space-y-4 border-t border-slate-200 pt-5"
    >
      <h2 className="text-[19px] font-bold text-slate-900">{t("pay.title")}</h2>
      {/* Trois chiffres au plus : le reste (paliers suivants, plafond) est au
          contrat, à un tap. */}
      <dl className="grid grid-cols-3 gap-3">
        {cells.slice(0, 3).map((c) => (
          <div key={c.label} className="flex flex-col-reverse gap-0.5">
            <dt className="text-sm text-slate-600">{c.label}</dt>
            <dd className="text-2xl font-extrabold tracking-tight text-slate-900 tabular-nums">
              {c.value}
            </dd>
          </div>
        ))}
      </dl>
      <Link
        href={portalHref(base, "/gains#contrat")}
        className="inline-flex h-11 items-center text-[15px] font-semibold text-primary hover:underline"
      >
        {t("pay.contract")}
      </Link>
    </section>
  );
}
