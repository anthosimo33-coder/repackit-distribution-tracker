"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ConvexHttpClient } from "convex/browser";
import { api } from "@/convex/_generated/api";
import type { ShowcaseResults as Results } from "@/convex/showcaseResultsMath";
import { cn } from "@/lib/utils";
import { Reveal } from "./Reveal";
import styles from "./home.module.css";

export type ShowcaseResults = Results;

/**
 * Section « Les résultats » : le CPM et le coût d'acquisition d'un client de
 * l'app en vitrine, depuis ses débuts. Les chiffres viennent de Jarvia (cf
 * convex/showcaseResults, recalculés chaque jour) — jamais écrits dans le code.
 *
 * Même double rendu que `ShowcaseFigures` : les valeurs du prérendu partent
 * dans le HTML, puis une requête HTTP les rafraîchit après hydratation (une
 * ligne de cache lue, pas le calcul). Sans chiffres, la section n'existe pas :
 * jamais de zéro ni de tiret à la place d'un montant.
 *
 * `children` : le décor (fil, rayons), rendu par le serveur.
 */
export function ShowcaseResults({
  initial,
  children,
}: {
  initial: Results | null;
  children: React.ReactNode;
}) {
  const [results, setResults] = useState(initial);
  const t = useTranslations("home.results");
  const locale = useLocale();

  useEffect(() => {
    const url = process.env.NEXT_PUBLIC_CONVEX_URL;
    if (!url) return;
    let cancelled = false;
    new ConvexHttpClient(url)
      .query(api.showcase.getShowcaseResults, {})
      .then((fresh) => {
        if (!cancelled) setResults(fresh);
      })
      .catch(() => {
        // Les chiffres du prérendu restent affichés.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (results === null) return null;

  // « 0,71 € » / « €0.71 » : chaque langue écrit le montant à sa façon, dans
  // la devise que la donnée porte.
  const money = new Intl.NumberFormat(locale, { style: "currency", currency: results.currency });
  // « 16,6 millions », insécable : il ne se coupe pas en fin de ligne.
  const views = new Intl.NumberFormat(locale, {
    notation: "compact",
    compactDisplay: "long",
    maximumFractionDigits: 1,
  })
    .format(results.views)
    .replace(/ /g, "\u00a0");

  return (
    <section
      aria-labelledby="results-title"
      className="relative overflow-hidden px-[var(--gutter)] pt-[var(--section-y)] pb-[calc(var(--section-y)+1rem)] text-center"
    >
      {children}
      <div className="relative mx-auto flex w-full max-w-[1248px] flex-col items-center gap-14 lg:gap-24">
        <Reveal className="flex flex-col items-center gap-4 md:gap-6">
          <span className={cn(styles.mono, "text-[#b39bef]")}>{t("label")}</span>
          <h2 id="results-title" className={cn(styles.display, "m-0 text-[length:var(--step3)] leading-[.95]")}>
            <span className="block pb-[.02em]">{t("title1")}</span>
            <span className="block pb-[.08em]">{t("title2")}</span>
          </h2>
          <p className="m-0 max-w-[540px] text-[length:var(--step0)] leading-relaxed text-[#f4f4f5]/70">
            {t("body", { views })}
          </p>
        </Reveal>
        <dl className="m-0 grid w-full gap-10 lg:grid-cols-2 lg:gap-0">
          <Figure label={t("cpm.label")} value={money.format(results.cpm)} unit={t("cpm.unit")} />
          <Figure
            label={t("cac.label")}
            value={money.format(results.cac)}
            unit={t("cac.unit")}
            delay={80}
            className={styles.resultsRuled}
          />
        </dl>
      </div>
    </section>
  );
}

/** Un chiffre : étiquette, montant géant, unité. */
function Figure({
  label,
  value,
  unit,
  delay = 0,
  className,
}: {
  label: string;
  value: string;
  unit: string;
  delay?: number;
  className?: string;
}) {
  return (
    <Reveal
      delay={delay}
      className={cn("flex flex-col items-center gap-4 lg:gap-[22px] lg:px-10 lg:pb-2", className ?? "lg:pt-2")}
    >
      <dt className={cn(styles.mono, "text-[#f4f4f5]/60")}>{label}</dt>
      <dd className="m-0 flex flex-col items-center gap-4 lg:gap-[22px]">
        <span className={cn(styles.display, styles.resultsValue)}>{value}</span>
        <span className={cn(styles.display, "text-[21px] leading-[1.1] text-[#f4f4f5]/80 md:text-[26px]")}>{unit}</span>
      </dd>
    </Reveal>
  );
}
