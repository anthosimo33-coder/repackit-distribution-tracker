"use client";

import { Fragment, useMemo } from "react";
import { MixedCurrencyNotice } from "@/components/MixedCurrencyNotice";
import { useProjectQuerySafeEnVeille } from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import { windowToMs } from "@/lib/market-window";
import { cn } from "@/lib/utils";
import { formatNumber } from "@/lib/format";
import { formatMoney } from "@/lib/format-rate";
import {
  AB_ARM_LABELS,
  AB_BREAK_LABEL,
  AB_THRESHOLD,
  abArmChecks,
  abArmRows,
  abArmSummary,
  computeConversion,
  netPerAssigned,
  PAYWALL_TYPE_LABELS,
  paywallTypeRows,
  ratePct,
  SCAN_KIND_LABELS,
  scanCostRows,
} from "@/lib/analytics-hub";
import {
  armComparability,
  attributedOffers,
  excludedViewers,
} from "@/lib/ab-offers";
import { armPurchases, purchaseCoherenceIssues } from "@/lib/ab-purchases";
import {
  armProjections,
  PROJECTION_HEADLINE_DAYS,
  PROJECTION_MIN_SUBSCRIPTIONS,
  type ArmProjection,
} from "@/lib/ab-projection";
import {
  EXPECTED_ARM_PRICING,
  EXPECTED_PAYWALL_IDS,
} from "@/convex/analyticsContract";
import {
  HubCard,
  HubCardHeader,
  HubNotice,
  RecalculRetryButton,
  disputeDeadlineLabel,
  dash,
  pct,
  pctFromFraction,
  HubNoticeStack,
  paywallScopeItem,
  posthogOutageItem,
  HUB_TABLE_MOBILE,
} from "./HubPrimitives";
import { EXPLAIN } from "./explanations";
import { AlertTriangleIcon, CheckCircle2Icon, ReceiptTextIcon } from "lucide-react";
import type { WindowedAnalyticsState } from "./useWindowedAnalytics";
import type { AttributionData, ProductAnalyticsData, RevenueData } from "./types";
import { useIntlLocale } from "@/lib/use-intl-locale";

type FlipperReport = NonNullable<ProductAnalyticsData["abArms"]["flipperAttribution"]>;
type PlanFamilies = NonNullable<ProductAnalyticsData["abArms"]["planFamilies"]>;

/**
 * Onglet OFFRES & TESTS (B3) — les TYPES de paywall émis aujourd'hui (gate/upsell,
 * PAS un test A/B : renommé pour ne pas faire décider sur du vide), une carte Test
 * A/B distincte (« aucun test en cours » tant qu'aucun experiment_id n'arrive),
 * l'économie par offre avec nom et prix lisibles, et le plan gratuit.
 */

/** Cellule qui ne passe jamais à la ligne, même sous `HUB_TABLE_MOBILE`. */
const NOWRAP = { whiteSpace: "nowrap" } as const;

/**
 * Fenêtre d'une offre, EN HEURE DE PARIS. Le runtime Convex est en UTC et le
 * navigateur au fuseau du lecteur : sans l'épinglage, la bascule du 06/09 à
 * 15h39 se lirait 13h39 chez la moitié des gens (cf convex/dateFr.ts).
 */
function offerWindowLabel(firstMs: number | null, lastMs: number | null): string {
  const day = (ms: number) =>
    new Intl.DateTimeFormat("fr-FR", {
      timeZone: "Europe/Paris",
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(ms));
  if (firstMs === null) return "—";
  return lastMs === null ? day(firstMs) : `${day(firstMs)} → ${day(lastMs)}`;
}

/**
 * Montant en dollars, décimales adaptées aux petits coûts unitaires.
 *
 * Seul endroit du hub où la devise est écrite en dur, et à raison : la source
 * est `cost_usd` sur `scan_completed` — le coût de l'appel HikerAPI, facturé en
 * dollars par le fournisseur. La devise est fixée par la DÉFINITION de la
 * donnée (le nom de la propriété la déclare), pas par la donnée : il n'existe
 * aucun champ `currency` à lire, et en fabriquer un laisserait croire que ce
 * coût pourrait un jour sortir en euros. Ne PAS remplacer par formatMoney avec
 * une devise dynamique — cf. règle des deux devises dans lib/format-rate.
 */
function usd(n: number | null, decimals = 2): string {
  // currency-hardcode-exempt: cost_usd est en dollars par nature (coût HikerAPI), aucune devise à sourcer
  return n === null ? "—" : `${n.toFixed(decimals)} $`;
}

/**
 * Une cellule « Projeté Jk / assigné ». Le n sort TOUJOURS à côté de la valeur :
 * une moyenne de douze abonnements ne se lit pas comme une de trois cents. Sous
 * le seuil, un tiret qui dit au survol pourquoi rien n'est projeté.
 */
function ProjectionCell({
  projection,
  day,
  currency,
}: {
  projection: ArmProjection | undefined;
  day: number;
  currency: string | undefined;
}) {
  const loc = useIntlLocale();
  const pt = projection?.points.find((p) => p.day === day);
  if (!projection || !pt) return <span className="dim2">—</span>;
  if (pt.perAssigned === null) {
    const why =
      projection.families.length === 0
        ? "Offre du bras inconnue : aucune famille de plan ne lui appartient dans la table apprise des personnes au bras stable."
        : pt.n >= PROJECTION_MIN_SUBSCRIPTIONS
          ? "Net non additionnable : une devise encaissée n'a pas de taux du projet."
          : `Non projeté : ${pt.n} abonnement(s) de l'offre ont vécu leur jour ${day}, il en faut ${PROJECTION_MIN_SUBSCRIPTIONS}.`;
    return (
      <span className="dim2 cursor-help" title={why}>
        {"— "}
        <span className="text-[11.5px]">{`n=${formatNumber(pt.n, loc)}`}</span>
      </span>
    );
  }
  return (
    <span
      className="cursor-help"
      title={`Conversion du bras ${pctFromFraction(projection.conversion, loc)} × ${formatMoney(pt.netPerSubscription ?? 0, currency, loc)} nets par abonnement de l'offre (${projection.families.join(", ")}) à J${day}, sur ${formatNumber(pt.n, loc)} abonnement(s) ayant vécu leur jour ${day}.`}
    >
      {formatMoney(pt.perAssigned, currency, loc)}
      <span className="ml-1 text-[11.5px] text-[var(--jv-tx3)]">{`n=${formatNumber(pt.n, loc)}`}</span>
    </span>
  );
}

/**
 * Ce que la projection lit : la courbe de chaque offre, avec ses n, et le
 * rapport des deux bras aux échéances où les deux sont projetés.
 */
function ProjectionNote({
  projections,
  currency,
  labelOf,
}: {
  projections: readonly ArmProjection[];
  currency: string | undefined;
  labelOf: (variant: string) => string;
}) {
  const loc = useIntlLocale();
  if (projections.length === 0) return null;
  const ratios: { d: number; ratio: number }[] = [];
  if (projections.length === 2) {
    for (const d of PROJECTION_HEADLINE_DAYS) {
      const [a, b] = projections.map(
        (p) => p.points.find((x) => x.day === d)?.perAssigned ?? null,
      );
      if (a !== null && b !== null && a > 0) ratios.push({ d, ratio: b / a });
    }
  }
  return (
    <div className="jv-analytics-foot flex flex-col gap-1">
      <p>
        <strong>Projeté Jk / assigné</strong>
        {" = conversion du bras (nouveaux clients ÷ assignés) × net cumulé moyen "}
        <strong>par abonnement</strong>
        {` de son offre à J28 et J42, jour 0 = premier encaissement. « Net / assigné » compte l'encaissé À DATE : une offre ponctuelle encaisse tout le jour de l'achat, un hebdo semaine après semaine, si bien que l'encaissé favorise le one-shot pendant les premières semaines. La courbe vient de TOUS les abonnements Whop de l'offre (tous bras, toutes expériences) qui ont vécu leur jour k ; rien n'est projeté sous ${PROJECTION_MIN_SUBSCRIPTIONS} abonnements.`}
      </p>
      {projections.map((p) => (
        <p key={p.variant}>
          <strong>{labelOf(p.variant)}</strong>
          {p.families.length > 0 ? ` (offre ${p.families.join(", ")}) : ` : " (offre inconnue) : "}
          {p.points
            .map(
              (pt) =>
                `J${pt.day} ${pt.netPerSubscription === null ? "—" : formatMoney(pt.netPerSubscription, currency, loc)} (n = ${formatNumber(pt.n, loc)})`,
            )
            .join(" · ")}
        </p>
      ))}
      {ratios.length > 0 ? (
        <p>
          {`Rapport ${labelOf(projections[1].variant)} ÷ ${labelOf(projections[0].variant)} : ${ratios
            .map((r) => `${formatNumber(Math.round(r.ratio * 100) / 100, loc)} à J${r.d}`)
            .join(" · ")}.`}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Bilan de la règle flipper : qui a été rattaché, par quelle preuve, et qui
 * reste écarté — chaque personne dans une case, rien de retranché en silence.
 */
function FlipperNote({
  report,
  excluded,
  excludedSameDevice,
  excludedMultiDevice,
  planFamilies,
}: {
  report: FlipperReport;
  excluded: number;
  excludedSameDevice: number;
  excludedMultiDevice: number;
  planFamilies: PlanFamilies;
}) {
  const loc = useIntlLocale();
  const reattributed = report.viaCheckout + report.viaPaywall;
  if (reattributed === 0 && excluded === 0) return null;
  // Phrases composées en chaînes : un espace après une balise ou une
  // expression JSX peut être mangé au rendu (vu ici même, « 44nouveau(x) »).
  const n = (v: number) => formatNumber(v, loc);
  return (
    <p className="jv-analytics-foot">
      <strong>{`${n(reattributed + excluded)} personne(s) ont changé de bras`}</strong>
      {" "}
      {"en cours de route (deux valeurs d'"}
      <code>experiment_variant</code>
      {"). "}
      {reattributed > 0 ? (
        <>
          <strong>{`${n(reattributed)} sont rattachées`}</strong>
          {` à l'offre qu'elles ont réellement ouverte : ${n(report.viaCheckout)} par la famille du plan ouvert au checkout, ${n(report.viaPaywall)} par le seul bras de leurs paywalls vus — dont ${n(report.buyersReattributed)} nouveau(x) client(s), comptés dans les colonnes et dans le revenu. L'étiquette du bras seule ne suffit pas : des personnes étiquetées d'un bras ont ouvert, et payé, l'offre de l'autre. `}
        </>
      ) : null}
      {excluded > 0 ? (
        <>
          <strong>{`${n(excluded)} restent écartées`}</strong>
          {` de toutes les colonnes : ${n(report.excludedBothFamilies)} ont ouvert les deux offres, ${n(report.excludedBothPaywalls)} ont vu les deux paywalls sans checkout, ${n(report.excludedNoEvidence)} n'ont vu ni paywall ni checkout${report.buyersExcluded > 0 ? ` (dont ${n(report.buyersExcluded)} client(s))` : ""}. `}
          {excludedSameDevice > 0
            ? `Dont ${n(excludedSameDevice)} sur un SEUL appareil : l'app re-tire le bras d'une personne déjà assignée, seul sous-total actionnable côté produit ; les ${n(excludedMultiDevice)} autres sont des fusions d'identités attendues. `
            : null}
        </>
      ) : null}
      {planFamilies.length > 0
        ? `Famille de plan → bras, apprise des personnes au bras stable : ${planFamilies
            .map(
              (f) =>
                `${f.family} → ${AB_ARM_LABELS[f.variant] ?? f.variant} (${n(f.persons)} / ${n(f.total)})`,
            )
            .join(", ")}.`
        : null}
    </p>
  );
}

export function OffresTab({
  analytics,
  revenue,
  attribution,
  windowed,
  now,
}: {
  analytics: ProductAnalyticsData;
  revenue: RevenueData | undefined;
  /**
   * Uniquement pour le CONTEXTE DEVISES (payCurrency + taux du projet) : depuis
   * le 06/09 un bras vend en euros ET en dollars selon la géographie, et
   * convertir sans le taux du projet inventerait un montant.
   */
  attribution: AttributionData | undefined;
  /** Agrégats RECALCULÉS sur la période (cf useWindowedAnalytics). */
  windowed: WindowedAnalyticsState;
  now: number;
}) {
  // Les sept agrégats PostHog que la période peut changer. Le revenu Whop
  // (offres, litiges, périodes) vient d'ailleurs et reste sur toute la
  // profondeur — le fenêtrer demanderait de refaire l'ingestion Whop, pas une
  // requête HogQL.
  //
  // Pendant un recalcul on garde les chiffres précédents, grisés : un écran vide
  // se lit comme « aucune donnée ».
  const loc = useIntlLocale();
  const analyticsW = useMemo(
    () =>
      windowed.data
        ? { ...analytics, ...windowed.data.offres }
        : analytics,
    [analytics, windowed.data],
  );
  const paywallTypes = useMemo(
    () => paywallTypeRows(analyticsW.abVariants.rows),
    [analyticsW.abVariants.rows],
  );
  const free = analyticsW.freePlan;

  // Coût d'infrastructure des scans, léger (cible gratuite) vs complet. Le tableau
  // ne se chiffre que si cost_usd est émis ; il sépare toujours les deux tarifs.
  const scanCost = useMemo(
    () => scanCostRows(analyticsW.scanCost.rows),
    [analyticsW.scanCost.rows],
  );

  const paywallRows = analyticsW.paywallById.rows;
  const paywallReady = paywallRows.some(
    (r) => r.key !== "(inconnu)" && r.key !== "(absent)",
  );
  const paywallConv = computeConversion(
    paywallRows.map((r) => ({ key: r.key, label: r.key, n: r.n, converted: r.converted })),
  );
  // Fenêtre RÉELLE de la carte : ancrée sur la première émission de paywall_id,
  // pas sur les 90 jours. Un taux calculé sur une autre fenêtre que celle
  // annoncée est un chiffre faux — on écrit donc la date à l'écran.
  const paywallStart =
    analyticsW.paywallById.startMs != null
      ? new Date(analyticsW.paywallById.startMs).toLocaleDateString("fr-FR", {
          day: "numeric",
          month: "long",
        })
      : null;

  // ─── Test A/B par BRAS ────────────────────────────────────────────────────
  // Sessions FORCÉES déjà exclues côté requête (notForcedExperimentClause).
  //
  // Chaque taux est calculé UNE fois ici, puis passé au garde-fou avec la valeur
  // affichée : le contrôle compare l'affiché au recalculé, seule façon d'attraper
  // une erreur d'unité (la complétion sortait un ratio dans un formateur de %).
  const arms = useMemo(
    () => abArmRows(analyticsW.abArms.rows),
    [analyticsW.abArms.rows],
  );
  const armChecks = useMemo(() => abArmChecks(arms), [arms]);
  const armAlerts = armChecks.filter((c) => c.status !== "ok");
  // Le verdict du test (seuil par bras, recrues manquantes, écartées) — le même
  // module que l'outil MCP `offres`.
  const resume = useMemo(() => abArmSummary(arms), [arms]);
  const abExcluded = resume.excluded;
  const abExcludedMultiDevice = resume.excludedMultiDevice;
  const abExcludedSameDevice = resume.excludedSameDevice;
  const abMinExposed = resume.minExposed;
  const abConcluant = resume.concluant;
  const abRemaining = resume.remaining;
  // Revenu par bras — voie primaire metadata.abVariant, repli distinctId. La carte
  // est restreinte à la fenêtre du test côté serveur : les abonnements antérieurs
  // ne sont PAS des « bras inconnus », le test n'existait pas.
  //
  // PÉRIODE CHOISIE : les assignés (dénominateur) suivent la période, le revenu
  // doit donc porter sur la MÊME population — les abonnements ACQUIS dans la
  // période, leur argent compté à ce jour. Sans ce second appel, « net par
  // assigné » divisait le revenu du test ENTIER par les assignés d'une semaine.
  // Pendant le chargement : tiret, jamais le revenu du test entier.
  const periodeMs = windowed.data
    ? windowToMs({ from: windowed.data.from, to: windowed.data.to })
    : null;
  // En veille comme les agrégats du hub : coupée quand l'onglet du navigateur
  // est caché depuis une minute.
  const abRevPeriodeQ = useProjectQuerySafeEnVeille(
    api.analyticsHub.getAbRevenueForPeriod,
    periodeMs ?? "skip",
  );
  const abRev = windowed.data
    ? (abRevPeriodeQ.data ?? undefined)
    : revenue?.abRevenue;
  const netByArm = new Map(
    (abRev?.rows ?? []).map((r) => [r.variant, r] as const),
  );
  // Devise du revenu par bras : chaque paiement y est ramené au taux du projet
  // côté serveur. Jamais celle d'une autre query — tant que `abRev` manque, les
  // montants restent au tiret.
  const abCurrency = abRev?.currency ?? undefined;
  const abStart =
    analyticsW.abArms.startMs != null
      ? new Date(analyticsW.abArms.startMs).toLocaleDateString("fr-FR", {
          day: "numeric",
          month: "long",
        })
      : null;

  // ─── Offres RÉELLEMENT servies (bras × offre) ─────────────────────────────
  // Une carte « bras A vs bras B » ment dès que le contenu d'un bras change, et
  // il a changé trois fois : les deux bras sont passés du mensuel à l'hebdo le
  // 18/08, puis le bras souple est repassé au mensuel le 06/09. Ce tableau lit
  // l'offre SERVIE au lieu de la supposer — il n'a rien à remettre à jour au
  // prochain changement, contrairement à EXPECTED_ARM_PRICING plus bas.
  // La devise de chaque offre vient du catalogue Whop (prix + rythme) :
  // `properties.price` est un nombre nu côté PostHog, et le paywall sert une
  // grille par pays (euros, dollars, dinars). `revenue` est chargé après
  // `analytics` — tant qu'il manque, les montants sortent sans symbole plutôt
  // qu'avec une devise supposée.
  const offerPlans = revenue?.plans;
  const offers = useMemo(
    () => attributedOffers(analyticsW.abOffers.rows, offerPlans ?? []),
    [analyticsW.abOffers.rows, offerPlans],
  );
  const offerComparability = useMemo(
    () => armComparability(analyticsW.abOffers.rows, offerPlans ?? []),
    [analyticsW.abOffers.rows, offerPlans],
  );
  const offerExcluded = useMemo(
    () => excludedViewers(analyticsW.abOffers.rows),
    [analyticsW.abOffers.rows],
  );

  // ─── Ce que les clients ont RÉELLEMENT acheté ─────────────────────────────
  // Le prix vient de Whop, joint par plan_id : la table de prix du dépôt a
  // dérivé deux fois en un mois sans que rien ne le signale.
  const purchases = useMemo(
    () =>
      armPurchases(analyticsW.abPurchases.rows, revenue?.plans ?? [], {
        revenueCurrency: revenue?.currency ?? null,
        payCurrency: attribution?.payCurrency ?? null,
        fxRateToRevenue: attribution?.fxRateToRevenue ?? null,
        otherRates: revenue?.fxRates ?? null,
      }),
    [
      analyticsW.abPurchases.rows,
      revenue?.plans,
      revenue?.currency,
      attribution?.payCurrency,
      attribution?.fxRateToRevenue,
      revenue?.fxRates,
    ],
  );
  const purchaseIssues = useMemo(
    () =>
      purchaseCoherenceIssues(
        purchases,
        new Map(analyticsW.abArms.rows.map((a) => [a.variant, a.paid] as const)),
      ),
    [purchases, analyticsW.abArms.rows],
  );

  // ─── Revenu PROJETÉ par assigné (J28 / J42) ───────────────────────────────
  // « Net / assigné » compte l'encaissé À DATE : une offre ponctuelle encaisse
  // tout le jour de l'achat, un hebdo semaine après semaine — pendant ~4
  // semaines, l'encaissé favorise le one-shot. La projection compare les bras à
  // la MÊME échéance : conversion du bras × net cumulé par abonnement de son
  // offre (courbe Whop, abonnements assez âgés). L'offre d'un bras se lit dans
  // la table famille → bras apprise des personnes stables ; les plans d'une
  // famille, dans les achats du test ENTIER (cache), pas de la période.
  const planFamilies = useMemo(
    () => analyticsW.abArms.planFamilies ?? [],
    [analyticsW.abArms.planFamilies],
  );
  const projections = useMemo(
    () =>
      armProjections({
        arms,
        purchases: analytics.abPurchases.rows,
        planFamilies,
        curves: abRev?.netCurves ?? [],
      }),
    [arms, analytics.abPurchases.rows, planFamilies, abRev?.netCurves],
  );
  const projectionByArm = new Map(projections.map((p) => [p.variant, p] as const));
  const flipperReport = analyticsW.abArms.flipperAttribution;

  // La carte ne se pilote plus par la présence d'`experiment_id` mais par les
  // BRAS réellement assignés : une propriété émise par un seul compte de test ne
  // suffit pas à dire qu'un test tourne (c'est ce qui l'avait allumée à tort).

  const plans = useMemo(() => revenue?.plans ?? [], [revenue]);
  const hasHistorical = plans.some((p) => !p.active);
  const currency = revenue?.currency ?? undefined;
  const offerChanges = revenue?.offerChanges ?? [];

  // Répartition HEBDO vs MENSUEL (le mensuel ne se vend pas : à faire ressortir).
  // Le net de chaque offre est DÉJÀ dans la devise du revenu (converti côté
  // serveur, paiement par paiement) : la somme est additionnable. Un net `null`
  // (devise sans taux, A5) rend le pied non calculable — tiret, jamais 0 ; les
  // COMPTES de clients restent justes.
  const byInterval = useMemo(() => {
    const acc = {
      semaine: { clients: 0, net: 0 as number | null },
      mois: { clients: 0, net: 0 as number | null },
    };
    for (const p of plans) {
      const k =
        p.interval === "semaine" ? "semaine" : p.interval === "mois" ? "mois" : null;
      if (k === null) continue;
      const cur = acc[k];
      cur.clients += p.members;
      cur.net = cur.net === null || p.netTotal === null ? null : cur.net + p.netTotal;
    }
    return acc;
  }, [plans]);

  // Litiges (chargebacks) EN COURS + remboursements — argent À RISQUE / rendu, déjà
  // DÉDUIT du revenu net. Les litiges sont triés serveur (le plus urgent d'abord).
  const disputes = revenue?.disputes ?? [];
  const disputedTotal = revenue?.disputedTotal ?? 0;
  const refunded = revenue?.refunded ?? 0;
  const refundCount = revenue?.refundCount ?? 0;
  const hasRiskOrRefunds = disputes.length > 0 || refundCount > 0;

  /** Tableau de la maquette : `.tw > table.tb`, texte qui passe à la ligne sur téléphone
   *  (sauf les cellules courtes marquées NOWRAP : un bras, une date, une période). */
  const tb = cn("tb", HUB_TABLE_MOBILE);
  const sousTitre = "text-[16px] font-medium tracking-[-0.01em]";

  return (
    <div className="jv-analytics-off flex flex-col gap-4">
      {/* Deux ruptures que ces courbes traversent : la panne d'ingestion des
          07-08/09 (paywalls creux) et l'élargissement du périmètre de
          `paywall_shown` du 09/09 (marche de volume, pas d'exposition). */}
      <HubNoticeStack items={[posthogOutageItem(now), paywallScopeItem(now)]} />
      {windowed.error !== null ? (
        <HubNotice tone="r">
          <strong>Recalcul sur la période impossible.</strong> {windowed.error}{" "}
          Les chiffres PostHog ci-dessous portent donc sur toute la profondeur.{" "}
          <RecalculRetryButton onClick={windowed.retry} />
        </HubNotice>
      ) : null}
      {/* Chiffres servis depuis le cache serveur APRÈS un refus de PostHog
          (429) : ils sont vrais, mais datés. Le dire — un chiffre périmé qu'on
          croit frais est pire qu'une erreur franche. */}
      {windowed.data?.stale === true && windowed.data.cachedAt !== null ? (
        <HubNotice tone="w">
          <strong>PostHog a refusé le recalcul</strong> (trop de requêtes). Les
          chiffres de cette période sont ceux calculés le{" "}
          {new Date(windowed.data.cachedAt).toLocaleString("fr-FR", {
            day: "2-digit",
            month: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
          })}
          .
        </HubNotice>
      ) : null}
      {/* Le REVENU WHOP (offres vendues, litiges, périodes) ne suit PAS la
          période : il vient de l'ingestion Whop, pas d'une requête HogQL. Le
          dire une fois, en tête, plutôt que de laisser croire que tout bouge. */}
      {windowed.data !== undefined ? (
        <HubNotice tone="i">
          La période choisie s&apos;applique aux mesures PostHog (test A/B,
          paywalls, plan gratuit, coût des scans). Le <strong>revenu Whop</strong>{" "}
          plus bas — offres vendues, litiges, remboursements — reste sur toute la
          profondeur.
        </HubNotice>
      ) : null}
      <div
        className={cn(
          "flex flex-col gap-4",
          windowed.loading && "opacity-50 transition-opacity",
        )}
        aria-busy={windowed.loading}
      >
      {/* A5 — les nets des offres sont ramenés à la devise du revenu et les
          pieds de tableau les additionnent : le signal doit être en tête d'onglet. */}
      <MixedCurrencyNotice
        mixed={revenue?.mixedCurrency}
        present={revenue?.mixedCurrencyPresent}
        conversions={revenue?.conversions}
        currency={revenue?.currency}
        currencies={revenue?.currenciesPresent}
      />

      {/* Litiges & remboursements — EN TÊTE : l'info la plus urgente du revenu. */}
      <HubCard>
        <HubCardHeader
          title="Litiges et remboursements"
          subtitle="Argent contesté ou rendu — déjà DÉDUIT du revenu net. Un litige coûte plus cher que l'abonnement : répondre avant l'échéance est prioritaire."
          info={EXPLAIN.litigesRemboursements}
        />
        {!revenue?.configured ? (
          <p className="jv-analytics-foot">— Whop non configuré.</p>
        ) : !hasRiskOrRefunds ? (
          <HubNotice tone="ok" icon={CheckCircle2Icon}>
            Aucun litige en cours ni remboursement. Rien n&apos;est retiré du net à
            ce titre.
          </HubNotice>
        ) : (
          <>
            <div className="tiles c2">
              <div className="tile">
                <span className="tl">
                  <AlertTriangleIcon className="size-3.5 text-[var(--jv-neg)]" aria-hidden="true" />
                  Litiges en cours
                </span>
                <span className="tv">
                  <span className={disputes.length > 0 ? "neg" : undefined}>
                    {formatNumber(disputes.length, loc)}
                  </span>
                  {disputedTotal > 0 ? (
                    <span className="text-[15px] font-medium text-[var(--jv-tx2)]">
                      · {formatMoney(disputedTotal, currency, loc)} à risque
                    </span>
                  ) : null}
                </span>
              </div>
              <div className="tile">
                <span className="tl">
                  <ReceiptTextIcon className="size-3.5 text-[var(--jv-tx3)]" aria-hidden="true" />
                  Remboursements
                </span>
                <span className="tv">
                  {formatNumber(refundCount, loc)}
                  {refunded > 0 ? (
                    <span className="text-[15px] font-medium text-[var(--jv-tx2)]">
                      · −{formatMoney(refunded, currency, loc)}
                    </span>
                  ) : null}
                </span>
              </div>
            </div>

            {disputes.length > 0 ? (
              <div className="tw">
                <table className={tb}>
                  <thead>
                    <tr>
                      <th scope="col">Client</th>
                      <th scope="col" className="nu">Montant</th>
                      <th scope="col" className="nu">Délai de réponse</th>
                      <th scope="col">Motif</th>
                    </tr>
                  </thead>
                  <tbody>
                    {disputes.map((d) => {
                      const dl = disputeDeadlineLabel(d.dueAt, now);
                      return (
                        <tr key={d.whopId}>
                          <td className="font-medium">{d.memberName ?? "client Whop"}</td>
                          <td className="nu">{formatMoney(d.amount, d.currency ?? currency, loc)}</td>
                          <td className="nu">
                            <span
                              className={
                                dl.urgent ? "neg font-semibold" : "text-[var(--jv-tx2)]"
                              }
                            >
                              {dl.label}
                            </span>
                          </td>
                          <td className="text-[var(--jv-tx2)]">{d.reason ?? "—"}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : null}

            <p className="jv-analytics-foot">
              Ces montants ne sont PAS dans le revenu net encaissé (retirés à la
              source). Un litige gagné y reviendra ; perdu, il devient un
              remboursement.
            </p>
          </>
        )}
      </HubCard>

      {/* Types de paywall émis aujourd'hui (ce ne sont PAS des variantes de test) */}
      <HubCard>
        <HubCardHeader
          title="Types de paywall"
          subtitle="Les deux paywalls que l'app affiche aujourd'hui. Le nombre de cibles par abonné est clé : le modèle par cible ne tient que si les gens en prennent plusieurs."
          info={EXPLAIN.typesPaywall}
        />
        {paywallTypes.length === 0 ? (
          <p className="jv-analytics-foot">— aucun paywall émis.</p>
        ) : (
          <>
            <div className="tw">
              <table className={tb}>
                <thead>
                  <tr>
                    <th scope="col">Type de paywall</th>
                    <th scope="col" className="nu">Exposés</th>
                    <th scope="col" className="nu">Checkouts</th>
                    <th scope="col" className="nu">Payés</th>
                    <th scope="col" className="nu">Complétion</th>
                    <th scope="col" className="nu">Cibles/abonné</th>
                  </tr>
                </thead>
                <tbody>
                  {paywallTypes.map((v) => (
                    <tr key={v.variant}>
                      <td className="font-medium">
                        {PAYWALL_TYPE_LABELS[v.variant] ?? v.variant}
                      </td>
                      <td className="nu">{formatNumber(v.exposed, loc)}</td>
                      <td className="nu">{formatNumber(v.checkouts, loc)}</td>
                      <td className="nu">{formatNumber(v.paid, loc)}</td>
                      <td className="nu">{pct(v.completion, loc)}</td>
                      <td className="nu font-semibold">{dash(v.targetsPerClient, loc)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="jv-analytics-foot">
              Le paywall <strong>bloquant</strong> empêche d&apos;accéder tant
              qu&apos;on n&apos;a pas payé ; le paywall <strong>d&apos;appoint</strong>{" "}
              propose un supplément sans bloquer. Ce sont deux modes du produit, pas
              les bras d&apos;un test.
            </p>
          </>
        )}
      </HubCard>

      {/* Test A/B — carte distincte, « aucun test en cours » par défaut */}
      <HubCard>
        <HubCardHeader
          title="Test A/B"
          subtitle="Un vrai test compare deux offres pour décider laquelle garder."
          info={EXPLAIN.testAB}
        />
        {arms.length === 0 ? (
          <HubNotice tone="i">
            Aucun bras assigné naturellement pour l&apos;instant. Les sessions à bras
            FORCÉ (<code>ab_forced</code>, override de QA) sont exclues de ce tableau :
            ce n&apos;est pas du trafic, les compter fausserait autant la répartition
            que les taux.
          </HubNotice>
        ) : (
          <div className="flex flex-col gap-4">
            {!abConcluant ? (
              <HubNotice tone="w">
                <strong>Non concluant.</strong> {formatNumber(abMinExposed, loc)} personne(s)
                exposée(s) sur le plus petit bras, seuil {AB_THRESHOLD}. Il manque{" "}
                <strong>{formatNumber(abRemaining, loc)}</strong> personne(s) à recruter, en
                cumulant les deux bras, pour que la comparaison ait un sens. Les
                chiffres ci-dessous sont affichés pour suivre le recrutement, pas pour
                décider.
              </HubNotice>
            ) : null}
            <div className="tw">
              <table className={tb}>
                <thead>
                  <tr>
                    <th scope="col">Bras</th>
                    {/* « Assignés », pas « exposés » : l'assignation est l'unité de
                        randomisation, la moitié ne verra jamais le paywall. */}
                    <th scope="col" className="nu">Assignés</th>
                    <th scope="col" className="nu">Ont vu le paywall</th>
                    <th scope="col" className="nu">Checkouts</th>
                    <th scope="col" className="nu">Nouveaux clients</th>
                    <th scope="col" className="nu">Complétion</th>
                    <th scope="col" className="nu">Cibles / client</th>
                    <th scope="col" className="nu">Net / assigné</th>
                    {PROJECTION_HEADLINE_DAYS.map((d) => (
                      <th key={d} scope="col" className="nu">
                        Projeté J{d} / assigné
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {arms.map((a) => (
                    <tr key={a.variant}>
                      <td className="font-medium">{AB_ARM_LABELS[a.variant] ?? a.variant}</td>
                      <td className="nu">{formatNumber(a.exposed, loc)}</td>
                      <td className="nu">{formatNumber(a.paywallViewers, loc)}</td>
                      <td className="nu">{formatNumber(a.checkouts, loc)}</td>
                      {/* Nouveaux clients SEULEMENT. subscription_completed est
                          réémis à chaque cycle : un renouvellement compté ici
                          gonflerait le bras d'une conversion qui n'en est pas une. */}
                      <td className="nu">
                        {formatNumber(a.paid, loc)}
                        {a.renewals > 0 ? (
                          <span
                            className="ml-1.5 cursor-help text-[13px] font-medium text-[var(--jv-tx3)]"
                            title={`${a.renewals} renouvellement(s) d'abonnés ANTÉRIEURS au test dans ce bras, exclus des nouveaux clients : leur abonnement n'a pas été décidé par ce paywall. Ils restent comptés dans les assignés.`}
                          >
                            +{formatNumber(a.renewals, loc)} renouv.
                          </span>
                        ) : null}
                      </td>
                      <td className="nu">{pct(a.completion, loc)}</td>
                      <td className="nu">
                        {dash(a.targetsPerClient, loc)}
                        {a.targetsPerClient === null && a.paid > 0 ? (
                          <span
                            className="ml-1.5 cursor-help text-[13px] text-[var(--jv-tx3)]"
                            title="Aucun target_added émis sur ce bras : le nombre de cibles par client n'est pas mesuré. Ce n'est pas « zéro cible »."
                          >
                            (non mesuré)
                          </span>
                        ) : null}
                      </td>
                      {/* Revenu par bras : rattaché par metadata.abVariant du
                          membership Whop, repli par distinctId. Un bras SANS
                          abonnement rattaché reste au tiret — 0,00 € et « aucun
                          abonnement » ne veulent pas dire la même chose. */}
                      <td className="nu font-semibold">
                        {(() => {
                          const r = netByArm.get(a.variant);
                          if (!r || r.memberships === 0) {
                            return <span className="dim2 font-normal">—</span>;
                          }
                          // Dénominateur = les ASSIGNÉS, pas ceux qui ont vu le
                          // paywall : c'est la comparaison en intention de traiter,
                          // la seule que la randomisation garantit non biaisée.
                          // Net null = devises encaissées non convertibles (A5) :
                          // tiret, jamais une somme de dinars et d'euros.
                          const perAssigned =
                            r.net === null ? null : netPerAssigned(r.net, a.exposed);
                          return (
                            <>
                              {perAssigned === null
                                ? "—"
                                : formatMoney(perAssigned, abCurrency, loc)}
                              {r.atRiskMemberships > 0 ? (
                                <span
                                  className="ml-1 cursor-help font-medium text-[var(--jv-warn)]"
                                  title={`${r.memberships} abonnement(s) rattaché(s) à ce bras, dont ${r.atRiskMemberships} dont l'argent est EN LITIGE : ${r.atRiskAmount === null ? "montant non additionnable (devises sans taux)" : formatMoney(r.atRiskAmount, abCurrency, loc)} contestés, exclus du net tant que l'issue est inconnue. Un net à 0,00 € ici signale un litige, PAS une absence de conversion.`}
                                >
                                  ⚠
                                </span>
                              ) : null}
                            </>
                          );
                        })()}
                      </td>
                      {/* Revenu PROJETÉ : conversion × courbe de l'offre à Jk. Le
                          tiret dit pourquoi au survol (offre inconnue, ou trop
                          peu d'abonnements assez âgés) — jamais un chiffre tiré
                          de trois abonnements. */}
                      {PROJECTION_HEADLINE_DAYS.map((d) => (
                        <td key={d} className="nu">
                          <ProjectionCell
                            projection={projectionByArm.get(a.variant)}
                            day={d}
                            currency={abCurrency}
                          />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {/* Le garde-fou de la carte : chaque taux doit avoir son numérateur
                inclus dans son dénominateur ET porter sur la colonne annoncée.
                Silencieux quand tout va bien, comme le contrôle de ligne du
                tableau « Détail par jour ». */}
            {armAlerts.length > 0 ? (
              <HubNotice tone="r">
                <strong>Contrôle du tableau : {formatNumber(armAlerts.length, loc)} écart(s).</strong>{" "}
                {armAlerts.map((c) => `${c.label} — ${c.detail}`).join(" · ")}. Un taux
                dont le numérateur sort de son dénominateur, ou qui ne vaut pas le
                ratio des colonnes affichées, ne se lit pas : corriger avant de
                décider quoi que ce soit sur ce test.
              </HubNotice>
            ) : null}
            {/* Rupture de comparabilité : le bras était tiré DEUX fois (client
                avant le compte, serveur à sa création) et les deux tirages
                divergeaient. Un marqueur visible vaut mieux qu'une note perdue
                ailleurs — sans lui, on compare deux périodes qui ne se comparent
                pas. */}
            <HubNotice tone="w">
              <strong>Rupture le {AB_BREAK_LABEL}.</strong> Le bras était tiré deux
              fois — une fois côté navigateur avant le compte, une fois côté serveur
              à sa création — et les deux tirages ne tombaient pas d&apos;accord.
              Avant cette date, <strong>56 % des personnes mises à l&apos;épreuve</strong>{" "}
              (10 sur 18 ayant une assignation de part et d&apos;autre de
              l&apos;inscription) changeaient de bras à l&apos;identification. Le
              correctif a éteint CE chemin-là — mais pas toute bascule : des
              personnes changent encore de bras après la rupture, par le tirage
              anonyme (colonne « écartées » ci-dessous).{" "}
              <strong>Les données d&apos;avant ne sont pas comparables à celles
              d&apos;après.</strong>
            </HubNotice>
            {/* Personnes à DEUX experiment_variant (« flippers »). Avant le
                24/10/2026 toutes étaient écartées — or ce sont surtout des
                acheteurs (18 % des nouveaux clients du test pass), et le
                retrait pesait plus d'un côté que de l'autre. Elles sont
                désormais rattachées à l'offre qu'elles ont réellement
                ouverte ; seules les indécidables restent écartées. */}
            {flipperReport ? (
              <FlipperNote
                report={flipperReport}
                excluded={abExcluded}
                excludedSameDevice={abExcludedSameDevice}
                excludedMultiDevice={abExcludedMultiDevice}
                planFamilies={planFamilies}
              />
            ) : abExcluded > 0 ? (
              <p className="jv-analytics-foot">
                <strong>
                  {formatNumber(abExcluded, loc)} personne(s) écartée(s) du tableau
                </strong>{" "}
                {" : deux valeurs d'"}
                <code>experiment_variant</code>
                {" sur la même personne. Retirées de TOUTES les colonnes, revenu compris, en attendant le prochain calcul du cache, qui les rattachera à l'offre qu'elles ont ouverte."}
              </p>
            ) : null}
            {abRev && (abRev.reattributedFlippers ?? 0) > 0 ? (
              <p className="jv-analytics-foot">
                <strong>
                  {`${formatNumber(abRev.reattributedFlippers, loc)} abonnement(s) de personnes ayant changé de bras rattaché(s) au revenu`}
                </strong>
                {` (${
                  abRev.reattributedFlippersNet === null
                    ? "montant non additionnable"
                    : formatMoney(abRev.reattributedFlippersNet, abCurrency, loc)
                }) par la même règle que les colonnes, au niveau de la personne : son argent suit le bras où elle est comptée${
                  (abRev.reattributedAgainstMetadata ?? 0) > 0
                    ? `, y compris ${formatNumber(abRev.reattributedAgainstMetadata, loc)} dont l'abonnement Whop portait l'étiquette de l'autre bras`
                    : ""
                }.`}
              </p>
            ) : null}
            {abRev && abRev.excludedFlippers > 0 ? (
              <p className="jv-analytics-foot">
                <strong>
                  {formatNumber(abRev.excludedFlippers, loc)} abonnement(s) écarté(s) du
                  revenu par bras
                </strong>{" "}
                (
                {abRev.excludedFlippersNet === null
                  ? "montant non additionnable"
                  : formatMoney(abRev.excludedFlippersNet, abCurrency, loc)}
                )
                {" : leur personne a changé de bras sans qu'on sache quelle offre elle a subie, et le tableau la retire de ses colonnes — numérateur et dénominateur portent sur la même population."}
              </p>
            ) : null}
            <p className="jv-analytics-foot">
              <strong>Complétion</strong> = nouveaux clients ÷{" "}
              <strong>checkouts ouverts</strong> (pas les assignés, pas ceux qui ont vu
              le paywall) : la part des gens qui, une fois le paiement ouvert, sont
              allés au bout. <strong>Cibles / client</strong> = cibles ajoutées par les
              nouveaux clients APRÈS leur paiement, divisées par ces clients — ni les
              cibles du plan gratuit, ni celles ajoutées avant l&apos;abonnement, ni
              celles des personnes qui n&apos;ont jamais payé.
            </p>
            {/* Revenu par bras ramené à la devise du revenu au taux du
                projet : le dire ici, c'est la seule colonne monétaire du tableau. */}
            {abRev ? (
              <MixedCurrencyNotice
                mixed={abRev.mixedCurrency}
                conversions={abRev.conversions}
                currency={abRev.currency}
                currencies={abRev.currencies}
              />
            ) : null}
            <p className="jv-analytics-foot">
              <strong>Net par assigné</strong> = revenu net sécurisé des abonnements
              rattachés au bras, divisé par les <strong>assignés</strong> : c&apos;est
              le tirage au sort qui rend les deux bras comparables, diviser par les
              seuls visiteurs du paywall rendrait la comparaison biaisée. Rattachement
              par <code>metadata.abVariant</code> du membership Whop, repli par{" "}
              <code>distinctId</code>
              {" vers la personne PostHog ; une personne qui a changé de bras suit la règle ci-dessus, pas l'étiquette posée sur son abonnement. "}
              Un bras sans aucun
              abonnement rattaché reste au tiret : <strong>0,00 € et « aucun
              abonnement » ne veulent pas dire la même chose.</strong>{" "}
              Sur une <strong>période</strong> : les abonnements ACQUIS dans la
              période (leur argent encaissé à ce jour), divisés par les assignés
              de la période — la même population des deux côtés.
            </p>
            <ProjectionNote
              projections={projections}
              currency={abCurrency}
              labelOf={(v) => AB_ARM_LABELS[v] ?? v}
            />
            {abRev && abRev.divergences.length > 0 ? (
              <HubNotice tone="r">
                <strong>
                  {formatNumber(abRev.divergences.length, loc)} rattachement(s)
                  divergent(s)
                </strong>{" "}
                : la metadata Whop et PostHog ne disent pas le même bras (
                {abRev.divergences
                  .slice(0, 3)
                  .map((d) => `${d.membershipId} : ${d.metadata} vs ${d.posthog}`)
                  .join(" · ")}
                ). Le revenu de ces abonnements suit la metadata. Un rattachement
                faux étant pire qu&apos;un rattachement absent, l&apos;écart est
                signalé plutôt que tranché en silence.
              </HubNotice>
            ) : null}
            {abRev?.lookupTruncated ? (
              <HubNotice tone="r">
                <strong>Table de rattachement tronquée.</strong>
                {" La correspondance PostHog distinct_id → bras a atteint sa borne : des abonnements peuvent rester sans bras, ou échapper au contrôle de divergence, par simple troncature. Le nombre d'abonnements non rattachés ci-dessous est alors un maximum, pas une mesure."}
              </HubNotice>
            ) : null}
            {abRev && abRev.unattached > 0 ? (
              <p className="jv-analytics-foot">
                {formatNumber(abRev.unattached, loc)} abonnement(s) de la fenêtre du test
                ne sont rattachés à aucun bras, ni par metadata ni par{" "}
                <code>distinctId</code> : leur revenu n&apos;est compté dans aucune
                ligne.
              </p>
            ) : null}
            <p className="jv-analytics-foot">
              Sessions à bras forcé exclues du tableau. Assignations naturelles
              uniquement{abStart ? `, depuis le ${abStart}` : ""}.
            </p>
          </div>
        )}
        {offers.length > 0 ? (
          <div className="flex flex-col gap-3 border-t border-[var(--jv-line)] pt-5">
            <h4 className={sousTitre}>Plan présélectionné au paywall</h4>
            <p className="jv-analytics-foot">
              Le plan PRÉ-COCHÉ à l&apos;ouverture, celui qui part au checkout
              si la personne ne touche à rien — pas l&apos;offre du bras, qui
              est un menu. Ce que les gens achètent pour de bon est dans le
              tableau suivant.
            </p>
            {!offerComparability.comparable ? (
              <HubNotice tone="r">
                <strong>Les bras ne servent plus la même chose.</strong> En ce
                moment :{" "}
                {offerComparability.current
                  .map(
                    (o) =>
                      `${AB_ARM_LABELS[o.variant] ?? o.variant} → ${o.label}`,
                  )
                  .join(" · ")}
                . Le test ne mesure donc plus un <strong>prix</strong> : il
                mélange le prix et le <strong>rythme de facturation</strong>, et
                aucune colonne ne sépare ces deux effets. Les lignes ci-dessous
                restent lisibles UNE PAR UNE ; c&apos;est leur comparaison
                d&apos;un bras à l&apos;autre qui ne conclut plus.
              </HubNotice>
            ) : null}
            <div className="tw">
              <table className={tb}>
                <thead>
                  <tr>
                    <th scope="col">Bras</th>
                    <th scope="col">Plan présélectionné</th>
                    <th scope="col">Période (Paris)</th>
                    <th scope="col" className="nu">Vu le paywall</th>
                    <th scope="col" className="nu">Checkouts</th>
                    <th scope="col" className="nu">Clients</th>
                    <th scope="col" className="nu">Conversion</th>
                    <th scope="col" className="nu">Revenu 1er cycle / 1 000 vus</th>
                  </tr>
                </thead>
                <tbody>
                  {offers.map((o) => (
                    <tr key={`${o.variant}-${o.plan}-${o.price}`}>
                      <td style={NOWRAP}>{AB_ARM_LABELS[o.variant] ?? o.variant}</td>
                      <td className="font-medium" style={NOWRAP}>{o.label}</td>
                      <td className="text-[14px] text-[var(--jv-tx2)]" style={NOWRAP}>
                        {offerWindowLabel(o.firstMs, o.lastMs)}
                      </td>
                      <td className="nu">{formatNumber(o.paywallViewers, loc)}</td>
                      <td className="nu">{formatNumber(o.checkouts, loc)}</td>
                      <td className="nu">{formatNumber(o.paid, loc)}</td>
                      <td className="nu">{pct(o.conversionPct, loc)}</td>
                      <td className="nu font-semibold">
                        {dash(o.firstCycleRevenuePer1000, (n) =>
                          formatMoney(n, o.currency, loc),
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="jv-analytics-foot">
              <strong>Revenu 1er cycle / 1 000 vus</strong> = prix de
              l&apos;offre × clients ÷ vues du paywall × 1 000. Le PREMIER cycle
              seulement : annualiser supposerait une rétention qu&apos;aucune de
              ces colonnes ne mesure. Une ligne hebdomadaire et une ligne
              mensuelle ne se comparent donc pas sur cette colonne — c&apos;est
              exactement ce que dit l&apos;avertissement quand il s&apos;allume.
            </p>
            {offerExcluded > 0 ? (
              <p className="jv-analytics-foot">
                <strong>{formatNumber(offerExcluded, loc)} personne(s) écartée(s)</strong>{" "}
                de ce tableau : elles ont vu DEUX offres (elles traversaient un
                changement de prix) ou changé de bras. Une comparaison ne tient
                que si chaque personne a subi UN traitement. Elles sont comptées
                ici plutôt que retirées en silence.
              </p>
            ) : null}
            {offers.some((o) => o.interval === null) ? (
              <p className="jv-analytics-foot">
                Une ou plusieurs lignes sont à <strong>rythme non émis</strong> :
                l&apos;app envoie <code>paywall_viewed</code> sans{" "}
                <code>plan_preselected</code>. Le prix est connu, le rythme non —
                ces vues et leurs conversions sont bien réelles, elles ne peuvent
                simplement pas être rangées avec une offre nommée.
              </p>
            ) : null}
          </div>
        ) : null}
        {purchases.length > 0 ? (
          <div className="flex flex-col gap-3 border-t border-[var(--jv-line)] pt-5">
            <h4 className={sousTitre}>Ce que les clients ont réellement acheté</h4>
            <p className="jv-analytics-foot">
              Chaque bras vend un MENU, pas un prix : lire le seul plan
              présélectionné fait croire qu&apos;un bras a un tarif unique. Le
              plan acheté vient de <code>subscription_completed</code>, son prix
              de Whop — jointure par <code>plan_id</code>, jamais par le nom du
              plan.
            </p>
            {purchaseIssues.length > 0 ? (
              <HubNotice tone="r">
                <strong>Contrôle de cohérence en écart.</strong>{" "}
                {purchaseIssues.join(" · ")}. Les deux tableaux devraient
                compter la même population : un écart veut dire que l&apos;un
                des deux agrégats a changé de définition sans l&apos;autre.
              </HubNotice>
            ) : null}
            <div className="tw">
              <table className={tb}>
                <thead>
                  <tr>
                    <th scope="col">Bras</th>
                    <th scope="col">Plan acheté</th>
                    <th scope="col" className="nu">Prix</th>
                    <th scope="col" className="nu">Clients</th>
                    <th scope="col" className="nu">Part du bras</th>
                    <th scope="col" className="nu">Revenu 1er cycle</th>
                  </tr>
                </thead>
                <tbody>
                  {purchases.map((arm) => (
                    <Fragment key={arm.variant}>
                      {arm.rows.map((r) => (
                        <tr key={`${arm.variant}-${r.whopPlanId}-${r.plan}`}>
                          <td style={NOWRAP}>{AB_ARM_LABELS[arm.variant] ?? arm.variant}</td>
                          <td className="font-medium">
                            {r.label}
                            {r.interval ? (
                              <span className="font-normal text-[var(--jv-tx3)]"> · {r.interval}</span>
                            ) : null}
                          </td>
                          <td className="nu">{dash(r.price, (n) => formatMoney(n, r.currency, loc))}</td>
                          <td className="nu">{formatNumber(r.clients, loc)}</td>
                          <td className="nu">{pct(r.sharePct, loc)}</td>
                          <td className="nu">
                            {dash(r.firstCycleRevenue, (n) => formatMoney(n, r.currency, loc))}
                          </td>
                        </tr>
                      ))}
                      <tr className="jv-analytics-off-tot">
                        <td className="font-semibold" style={NOWRAP}>
                          {AB_ARM_LABELS[arm.variant] ?? arm.variant} — total
                        </td>
                        <td className="text-[14px] text-[var(--jv-tx2)]">
                          {arm.armMultiPlan > 0
                            ? `dont ${formatNumber(arm.armMultiPlan, loc)} client(s) sur plusieurs plans`
                            : "un seul plan par client"}
                        </td>
                        <td />
                        <td className="nu font-semibold">{formatNumber(arm.armClients, loc)}</td>
                        <td />
                        <td className="nu font-semibold">
                          {/* Les sous-totaux PAR DEVISE d'abord : ils ne
                              dépendent d'aucun taux, donc ils ne vieillissent
                              pas. Le total converti vient après, marqué. */}
                          <div className="flex flex-col gap-0.5">
                            {arm.revenueByCurrency.map((b) => (
                              <div key={b.currency}>
                                {formatMoney(b.amount, b.currency, loc)}
                              </div>
                            ))}
                            {arm.converted ? (
                              <div className="text-[13px] font-normal text-[var(--jv-tx3)]">
                                {arm.firstCycleRevenue === null
                                  ? "total non converti"
                                  : `≈ ${formatMoney(arm.firstCycleRevenue, arm.currency, loc)} au total`}
                              </div>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="jv-analytics-foot">
              <strong>Clients</strong> du total = personnes DISTINCTES, pas la
              somme de la colonne : qui a acheté deux plans compte une fois au
              total et une fois par ligne. <strong>Revenu 1er cycle</strong> =
              clients × prix du plan, premier cycle seulement — annualiser
              supposerait une rétention qu&apos;aucune de ces colonnes ne mesure.
            </p>
            {purchases.some((a) => a.clientsWithoutPrice > 0) ? (
              <p className="jv-analytics-foot">
                {purchases
                  .filter((a) => a.clientsWithoutPrice > 0)
                  .map(
                    (a) =>
                      `${AB_ARM_LABELS[a.variant] ?? a.variant} : ${formatNumber(a.clientsWithoutPrice, loc)}`,
                  )
                  .join(" · ")}{" "}
                client(s) <strong>écarté(s) du total</strong> — leur plan
                n&apos;a pas de prix chez Whop (offre ponctuelle). Ils ne sont
                pas comptés à zéro, ils sont retirés du calcul.
              </p>
            ) : null}
            {purchases.some((a) => a.converted) ? (
              <p className="jv-analytics-foot">
                <strong>Deux devises, c&apos;est normal</strong> : la grille en
                euros est servie aux résidents européens, celle en dollars aux
                autres. Les sous-totaux par devise sont exacts ; le{" "}
                <strong>≈ total</strong> les ramène à la devise du revenu au
                taux du projet, posé à la main et jamais rafraîchi. C&apos;est
                un ordre de grandeur, pas une comptabilité.
              </p>
            ) : null}
            {purchases.some((a) => a.unconvertibleCurrencies.length > 0) ? (
              <HubNotice tone="w">
                <strong>Total combiné indisponible</strong> :{" "}
                {[
                  ...new Set(
                    purchases.flatMap((a) => a.unconvertibleCurrencies),
                  ),
                ]
                  .join(", ")
                  .toUpperCase()}{" "}
                n&apos;est pas couvert par le taux du projet, qui ne vaut que
                pour une seule paire de devises. Les sous-totaux restent
                justes ; appliquer ce taux à une autre devise donnerait un
                montant faux d&apos;apparence crédible.
              </HubNotice>
            ) : null}
          </div>
        ) : null}
        <div className="jv-analytics-foot flex flex-col gap-1 border-t border-[var(--jv-line)] pt-5">
          <p className="font-medium text-[var(--jv-tx2)]">
            Ce que chaque bras est censé vendre, dernière vérification humaine
            le{" "}
            {EXPECTED_ARM_PRICING.map((a) => a.asOf).sort().slice(-1)[0] ??
              "—"}{" "}
            :
          </p>
          {EXPECTED_ARM_PRICING.map((arm) => (
            <p key={arm.variant}>
              <strong>{arm.label}</strong> : {arm.offer},{" "}
              {arm.freeTier ? "avec palier gratuit" : "sans palier gratuit"},{" "}
              {arm.maxTargets} {arm.maxTargets > 1 ? "cibles" : "cible"}.
            </p>
          ))}
          <p>
            Cette ligne est écrite à la main et a déjà été fausse trois semaines
            sans que rien ne le signale. Ce qui fait foi, ce sont les deux
            tableaux au-dessus : ils lisent l&apos;offre servie et le plan
            acheté dans la donnée.
          </p>
          <p>
            Décision sur le <strong>revenu net par personne assignée</strong>, fenêtre
            de 14 jours.
          </p>
        </div>
      </HubCard>

      {/* Conversion par paywall (paywall_id) */}
      <HubCard>
        <HubCardHeader
          title="Conversion par paywall"
          subtitle={
            paywallStart === null
              ? "L'app a 7 emplacements de paywall, mais variant n'en distingue que 2 (gate/upsell)."
              : `Depuis le ${paywallStart}, première émission de paywall_id. L'historique antérieur est EXCLU : il n'a pas la propriété, l'inclure rangerait 80 % des personnes en « inconnu ».`
          }
          info={EXPLAIN.conversionParPaywall}
        />
        {!paywallReady ? (
          <div className="flex flex-col gap-4">
            <HubNotice tone="i">
              En attente de <code>paywall_id</code> : la propriété n&apos;est pas
              encore émise côté app (0 occurrence sur 90 j, demandée au dev). Les 7
              emplacements ci-dessous sont prêts et s&apos;alimenteront d&apos;eux-mêmes
              dès qu&apos;elle arrivera. Tiret plutôt qu&apos;une conversion inventée.
            </HubNotice>
            <div className="flex flex-col gap-2">
              <h4 className={sousTitre}>
                Paywalls forcés (l&apos;app bloque tant qu&apos;on n&apos;a pas payé)
              </h4>
              <div className="tw">
                <table className={tb}>
                  <thead>
                    <tr>
                      <th scope="col">Paywall</th>
                      <th scope="col" className="nu">Exposés</th>
                      <th scope="col" className="nu">Payés</th>
                      <th scope="col" className="nu">Taux</th>
                    </tr>
                  </thead>
                  <tbody>
                    {EXPECTED_PAYWALL_IDS.filter((p) => p.forced).map((p) => (
                      <tr key={p.id}>
                        <td className="font-medium">{p.label}</td>
                        <td className="nu dim2">{dash(null, loc)}</td>
                        <td className="nu dim2">{dash(null, loc)}</td>
                        <td className="nu dim2">{dash(null, loc)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
            <div className="flex flex-col gap-2">
              <h4 className={sousTitre}>
                Paywall volontaire (jamais comparé aux forcés)
              </h4>
              <div className="tw">
                <table className={tb}>
                  <thead>
                    <tr>
                      <th scope="col">Paywall</th>
                      <th scope="col" className="nu">Vus</th>
                      <th scope="col" className="nu">Payés</th>
                      <th scope="col" className="nu">Taux</th>
                    </tr>
                  </thead>
                  <tbody>
                    {EXPECTED_PAYWALL_IDS.filter((p) => !p.forced).map((p) => (
                      <tr key={p.id}>
                        <td className="font-medium">{p.label}</td>
                        <td className="nu dim2">{dash(null, loc)}</td>
                        <td className="nu dim2">{dash(null, loc)}</td>
                        <td className="nu dim2">{dash(null, loc)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="jv-analytics-foot">
                <code>menu_upsell</code> est un clic choisi depuis le menu, pas un mur
                subi. Son taux n&apos;a pas le même dénominateur, on ne le met jamais
                dans le tableau des paywalls forcés.
              </p>
            </div>
          </div>
        ) : (
          <div className="tw">
            <table className={tb}>
              <thead>
                <tr>
                  <th scope="col">Paywall</th>
                  <th scope="col" className="nu">Exposés</th>
                  <th scope="col" className="nu">Payés</th>
                  <th scope="col" className="nu">Taux</th>
                </tr>
              </thead>
              <tbody>
                {paywallConv.map((r) => (
                  <tr key={r.key}>
                    <td className="font-medium">{r.label}</td>
                    <td className="nu">{formatNumber(r.n, loc)}</td>
                    <td className="nu">{formatNumber(r.converted, loc)}</td>
                    <td className="nu font-semibold">{pct(r.rate, loc)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </HubCard>

      {/* Économie par offre — nom + prix lisibles, actives vs historiques */}
        <HubCard>
          <HubCardHeader
            title="Économie par offre"
            subtitle="Par offre (plan_name), jamais par variant. Taux de frais réel (brut − net)."
            info={EXPLAIN.economieOffre}
          />
          <HubNotice tone="i">
            Ces offres se sont <strong>succédé</strong>, ce ne sont pas des variantes
            testées en parallèle : bascule nette le 27/07 (dernier 7,99 € à 15h16,
            premier 4,99 € à 16h45, zéro recouvrement). Trois changements le même jour,
            voir le journal ci-dessous.
          </HubNotice>
          {!revenue?.configured || plans.length === 0 ? (
            <p className="jv-analytics-foot">
              — Whop non configuré ou aucun paiement encaissé.
            </p>
          ) : (
            <>
              <div className="tw">
                <table className={tb}>
                  <thead>
                    <tr>
                      <th scope="col">Offre</th>
                      <th scope="col" className="nu">Abonnés</th>
                      <th scope="col" className="nu">Net/paiement</th>
                      <th scope="col" className="nu">Frais</th>
                      <th scope="col" className="nu">Net/mois/abonné</th>
                    </tr>
                  </thead>
                  <tbody>
                    {plans.map((p) => (
                      <tr key={p.planId} className={p.active ? undefined : "opacity-60"}>
                        <td>
                          <div className="flex flex-col gap-0.5">
                            <span className="inline-flex items-center gap-2 font-medium">
                              {p.name ??
                                (p.price === null
                                  ? "Offre"
                                  : formatMoney(p.price, p.currency ?? undefined, loc))}
                              {p.active ? null : (
                                <span className="tg jv-analytics-n">historique</span>
                              )}
                            </span>
                            <span className="text-[12.5px] text-[var(--jv-tx3)]">
                              {p.name && p.price !== null
                                ? `${formatMoney(p.price, p.currency ?? undefined, loc)}${
                                    p.interval ? ` / ${p.interval}` : ""
                                  } · ${p.planId}`
                                : p.planId}
                            </span>
                          </div>
                        </td>
                        {p.netReason ? (
                          <td colSpan={4} className="nu jv-analytics-wrap text-[14px] text-[var(--jv-tx3)]">
                            {p.netReason}
                          </td>
                        ) : (
                          <>
                            <td className="nu">{formatNumber(p.members, loc)}</td>
                            {/* Nets dans la devise du REVENU (convertis côté
                                serveur) — p.currency n'est que celle du prix. */}
                            <td className="nu">
                              {dash(p.netPerPayment, (n) => formatMoney(n, currency, loc))}
                            </td>
                            <td className="nu">
                              {p.feeRate === null
                                ? "—"
                                : pct(Math.round(p.feeRate * 1000) / 10, loc)}
                            </td>
                            <td className="nu font-semibold">
                              {dash(p.netPerMemberMonth, (n) => formatMoney(n, currency, loc))}
                            </td>
                          </>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {/* Répartition hebdo vs mensuel — le mensuel ne se vend pas. */}
              <div className="flex flex-wrap items-center gap-x-6 gap-y-1 border-t border-[var(--jv-line)] pt-4 text-[14.5px] tabular-nums">
                <span className="text-[var(--jv-tx2)]">
                  <strong className="font-semibold text-[var(--jv-tx)]">Hebdomadaire</strong>{" "}
                  <span>{formatNumber(byInterval.semaine.clients, loc)}</span> clients ·{" "}
                  <span className="font-semibold text-[var(--jv-tx)]">
                    {dash(byInterval.semaine.net, (n) =>
                      formatMoney(Math.round(n * 100) / 100, currency, loc),
                    )}
                  </span>
                </span>
                <span className="text-[var(--jv-tx3)]">
                  <strong className="font-semibold">Mensuel</strong>{" "}
                  <span>{formatNumber(byInterval.mois.clients, loc)}</span> client(s) ·{" "}
                  <span>
                    {dash(byInterval.mois.net, (n) =>
                      formatMoney(Math.round(n * 100) / 100, currency, loc),
                    )}
                  </span>
                </span>
              </div>
              <p className="jv-analytics-foot">
                Le mensuel ne se vend quasiment pas ; le nouveau tarif mensuel est à
                zéro vente. {hasHistorical ? "Offres actives d'abord ; les grisées sont des restes de changements d'offre successifs, sans paiement encaissé." : ""}
              </p>
            </>
          )}
        </HubCard>

      <div className="row">
        {/* Plan gratuit */}
        <HubCard style={{ flex: "1 1 360px" }}>
          <HubCardHeader
            title="Plan gratuit"
            subtitle="Inscriptions, usage réel, passage au payant."
            info={EXPLAIN.planGratuit}
          />
          <div className="kl">
            <span className="tl">Inscriptions</span>
            <span className="big m">{formatNumber(free.signups, loc)}</span>
          </div>
          <div className="tiles c2">
            <div className="tile">
              <span className="tl jv-analytics-wrap">En ont fait usage</span>
              <span className="tv">
                {formatNumber(free.used, loc)}
                <span className="tg jv-analytics-n">
                  {pct(ratePct(free.used, free.signups), loc)}
                </span>
              </span>
              <div className="jv-analytics-hbar">
                <i
                  style={{
                    width: `${free.signups > 0 ? Math.min(100, (free.used / free.signups) * 100) : 0}%`,
                  }}
                />
              </div>
            </div>
            <div className="tile">
              <span className="tl jv-analytics-wrap">Sont passés au payant</span>
              <span className={cn("tv", free.convertedPaid === 0 && "neg")}>
                {formatNumber(free.convertedPaid, loc)}
              </span>
              <div className="jv-analytics-hbar">
                <i
                  className="g"
                  style={{
                    width: `${free.signups > 0 ? Math.min(100, (free.convertedPaid / free.signups) * 100) : 0}%`,
                  }}
                />
              </div>
            </div>
          </div>
          <p className="jv-analytics-foot">
            « Ont reçu la semaine offerte » compte un OCTROI, pas un choix :
            l&apos;event part aussi sur le chemin des payants, ~1 s avant leur
            paiement. Le délai gratuit → checkout et le compteur « avaient ouvert
            le checkout avant » ont été retirés pour cette raison — ils mesuraient
            l&apos;ordre d&apos;émission, pas une décision. Savoir si le gratuit est
            une porte de sortie ou de découverte demande un event émis au CHOIX du
            plan gratuit, pas encore émis par l&apos;app.
          </p>
        </HubCard>

      {/* Coût des cibles gratuites — léger vs complet, en dollars */}
      <HubCard style={{ flex: "1.5 1 520px" }}>
        <HubCardHeader
          title="Coût des cibles gratuites"
          subtitle="Une cible gratuite ne déclenche que des scans légers : son coût suit le tarif léger, en dollars, pas celui du scan complet."
          info={EXPLAIN.coutCibles}
        />
        {!scanCost.anyRuns ? (
          <p className="jv-analytics-foot">— en attente de scan_completed.</p>
        ) : !scanCost.anyCost ? (
          <HubNotice tone="i">
            Les scans tournent mais ne portent pas encore de coût :{" "}
            <code>cost_usd</code> n&apos;est pas émis sur <code>scan_completed</code>{" "}
            (demandé au dev). Le tableau se chiffrera de lui-même dès qu&apos;il
            arrivera. Le léger (cible gratuite) et le complet sont déjà séparés.
          </HubNotice>
        ) : (
          <>
            <div className="tw">
              <table className={tb}>
                <thead>
                  <tr>
                    <th scope="col">Type de scan</th>
                    <th scope="col" className="nu">Scans</th>
                    <th scope="col" className="nu">Coût total (90 j)</th>
                    <th scope="col" className="nu">Par scan</th>
                  </tr>
                </thead>
                <tbody>
                  {scanCost.rows.map((r) => (
                    <tr
                      key={r.kind}
                      className={r.kind === "light" ? "jv-analytics-off-hl" : undefined}
                    >
                      <td className="font-medium">{SCAN_KIND_LABELS[r.kind] ?? r.kind}</td>
                      <td className="nu">{formatNumber(r.runs, loc)}</td>
                      <td className="nu">{r.withCost > 0 ? usd(r.sumCostUsd, 2) : "—"}</td>
                      <td className="nu font-semibold">{usd(r.avgCostUsd, 4)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="jv-analytics-foot">
              <code>cost_usd</code> est en dollars. Une cible gratuite ne subit que
              la ligne « léger » : son coût n&apos;est jamais celui d&apos;un scan
              complet, ni en euros. Le total est mesuré sur la fenêtre de 90 jours.
            </p>
          </>
        )}
      </HubCard>
      </div>

      {/* Journal des changements d'offre — horodaté (saisi par l'admin) */}
      <HubCard>
        <HubCardHeader
          title="Journal des changements d'offre"
          subtitle="Horodaté. Sans lui, aucune cohorte n'est comparable à une autre."
        />
        {offerChanges.length === 0 ? (
          <HubNotice tone="i">
            Vide : aucun changement d&apos;offre saisi. Les changements ne sont pas
            des events, ils s&apos;ajoutent à la main (analyticsHub:addOfferChange).
          </HubNotice>
        ) : (
          <div className="tw">
            <table className={tb}>
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">Changement</th>
                </tr>
              </thead>
              <tbody>
                {offerChanges.map((o) => (
                  <tr key={`${o.at}-${o.title}`}>
                    <td className="tabular-nums text-[var(--jv-tx2)]" style={NOWRAP}>
                      {new Date(o.at).toLocaleString("fr-FR", {
                        day: "numeric",
                        month: "short",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </td>
                    <td className="jv-analytics-wrap">
                      <span className="font-medium">{o.title}</span>
                      {o.detail ? (
                        <span className="text-[var(--jv-tx2)]"> — {o.detail}</span>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </HubCard>
    </div>
    </div>
  );
}
