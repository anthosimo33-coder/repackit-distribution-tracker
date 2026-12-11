"use client";

import { Fragment, useMemo, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Loader2Icon } from "lucide-react";
import type { FunctionReturnType } from "convex/server";
import type { api } from "@/convex/_generated/api";
import { cn } from "@/lib/utils";
import { formatNumber } from "@/lib/format";
import { pct } from "@/lib/percent";
import { formatMoney, formatViews } from "@/lib/format-rate";
import { coherenceInputsFrom } from "@/lib/coherence-inputs";
import {
  buildCoherenceChecks,
  parisDayKey,
  parisShortDate,
  computeDelta,
} from "@/lib/analytics-hub";
import {
  ColLabel,
  DeltaBadge,
  HubCard,
  HubCardHeader,
  HubNoticeStack,
  webhookFixItem,
  posthogOutageItem,
  disputeDeadlineLabel,
  dash,
} from "./HubPrimitives";
import { EXPLAIN } from "./explanations";
import { PromoRpmCard } from "./PromoRpmCard";
import {
  EfficacitePromoCard,
  RecitRevenuCard,
  RevenuNetCard,
  VuesGagneesCard,
  VuesParPaysCard,
} from "./OverviewMaquette";
import type { VuesGagneesState } from "./useVuesGagnees";
import { buildDayDetail } from "@/lib/day-detail";
import {
  previousWindow,
  rowsInWindow,
  sumInWindow,
  windowLengthDays,
  type AnalyticsWindow,
  type DataRange,
} from "@/lib/analytics-window";
import {
  agregatsFenetre,
  coutOuvertJusquau,
  revenuParOrigine,
  serieCoutAcquisition,
  valeurClient,
  type CohorteFenetre,
  type PointCout,
} from "@/convex/unitEconomics";
import { MIN_RESOLVED_DUE } from "@/convex/churn";
import {
  convertedValue,
  conversionNote,
  rateNote,
  type CurrencyContext,
} from "@/lib/currency-display";
import { PayCurrencyWarning } from "@/components/PayCurrencyWarning";
import { MixedCurrencyNotice } from "@/components/MixedCurrencyNotice";
import type {
  ProductAnalyticsData,
  RevenueData,
  ReliabilityData,
  AttributionData,
  ViewCountersData,
  DayDetailData,
} from "./types";
import { useIntlLocale } from "@/lib/use-intl-locale";

/**
 * Onglet VUE D'ENSEMBLE — les KPI de pilotage, un bandeau d'alerte tiré des
 * contrôles de cohérence, et le garde-fou C2 : si l'écart dashboard/Whop dépasse
 * 5 %, un bandeau REMPLACE les chiffres (un chiffre faux est pire qu'absent).
 *
 * Les KPI de conversion (visiteurs / inscrits / clients) suivent la période
 * choisie (série quotidienne PostHog, ancrée sur la date d'événement) et portent
 * une courbe LISIBLE (survol daté). La table « Détail par jour » donne la lecture
 * du matin : une ligne par jour, les chiffres clés côte à côte.
 */

/** Assemble un hint en sautant les morceaux vides — jamais un « · » orphelin. */
function joinHint(parts: (string | null | undefined | false)[]): string {
  return parts.filter((p): p is string => typeof p === "string" && p !== "").join(" · ");
}

// Jour Europe/Paris (`parisDayKey`) et étiquette (`parisShortDate`) : SOURCE
// UNIQUE partagée avec la courbe (HubTrendChart). La série PostHog est bucketisée
// Paris et le net Whop joint par jour Paris — voir lib/analytics-hub.

/** "2026-12-01" → « 1er déc. » ; "2026-12-08" → « 8 déc. ». La clé est déjà un
 *  jour civil de Paris : on la formate en UTC pour ne pas la décaler. */
function jourCourt(day: string): string {
  const d = new Date(`${day}T12:00:00Z`);
  const s = d.toLocaleDateString("fr-FR", { day: "numeric", month: "short", timeZone: "UTC" });
  return d.getUTCDate() === 1 ? s.replace(/^1 /, "1er ") : s;
}

/** Termine une phrase sur une date : « 7 janv. » garde son point, « 7 mai » en prend un. */
function finDePhrase(s: string): string {
  return s.endsWith(".") ? s : `${s}.`;
}

/** « 11 nov. → 8 déc. », « 4 → 10 nov. » quand les deux bornes sont dans le même mois. */
function plageCourte(w: AnalyticsWindow): string {
  if (w.from.slice(0, 7) === w.to.slice(0, 7)) {
    const j = Number(w.from.slice(8, 10));
    return `${j === 1 ? "1er" : j} → ${jourCourt(w.to)}`;
  }
  return `${jourCourt(w.from)} → ${jourCourt(w.to)}`;
}

/** « 1,12× » ; « — » sans ratio. */
function fois(n: number | null, loc: string): string {
  return n === null ? "—" : `${formatNumber(n, loc)}×`;
}

/** Un terme de l'équation « valeur − coût = marge » : une tuile de la maquette. */
function Terme({
  label,
  value,
  hint,
  accent = false,
  negatif = false,
  enLecture = false,
}: {
  label: ReactNode;
  value: string;
  hint?: string | null;
  accent?: boolean;
  negatif?: boolean;
  /** La cohorte n'est pas encore lue : silhouette à la place du chiffre. */
  enLecture?: boolean;
}) {
  return (
    <div
      className="tile flex-1"
      style={accent ? { background: "var(--jv-v-bg)", borderColor: "transparent" } : undefined}
    >
      <span className="tl jv-analytics-wrap">{label}</span>
      {enLecture ? (
        <span className="jv-analytics-sk block h-7 w-28" aria-hidden="true" />
      ) : (
        <span
          className={cn(
            "tv",
            negatif ? "neg" : accent ? "text-[var(--jv-v-tx)]" : undefined,
          )}
        >
          {value}
        </span>
      )}
      {hint ? <span className="jv-analytics-hint">{hint}</span> : null}
    </div>
  );
}

/** L'opérateur entre deux termes : il porte le sens de lecture de la ligne. */
function Op({ children }: { children: ReactNode }) {
  return (
    <div aria-hidden className="hidden items-center text-xl text-[var(--jv-tx3)] sm:flex">
      {children}
    </div>
  );
}

/**
 * Le coût d'acquisition sur fenêtres glissantes, contre la valeur d'un client
 * (ligne pointillée). Tant que la courbe reste sous la ligne, chaque client
 * rapporte plus qu'il n'a coûté ; l'écart qui se referme se voit avant que la
 * marge ne passe sous zéro.
 */
function CourbeCout({
  points,
  valeur,
  currency,
}: {
  points: PointCout[];
  valeur: number | null;
  currency: string | undefined;
}) {
  const loc = useIntlLocale();
  const X0 = 40;
  const X1 = 550;
  const BASE = 140;
  const HAUT = 33;
  const valeurs = points.flatMap((p) => (p.acquisition ? [p.acquisition.value] : []));
  const max = Math.max(valeur ?? 0, ...valeurs);
  if (!(max > 0)) return null;
  const x = (i: number) =>
    points.length === 1 ? X1 : X0 + (i * (X1 - X0)) / (points.length - 1);
  const y = (v: number) => BASE - (Math.max(0, v) / max) * (BASE - HAUT);
  const pts = points.flatMap((p, i) =>
    p.acquisition
      ? [{ cle: p.to, x: x(i), y: y(p.acquisition.value), d: p.acquisition }]
      : [],
  );
  const aria = `Coût d'acquisition : ${points
    .map((p) => `${convertedValue(p.acquisition, loc)} au ${jourCourt(p.to)}`)
    .join(", ")}${valeur !== null ? ` ; valeur d'un client ${formatMoney(valeur, currency, loc)}` : ""}`;
  return (
    <svg viewBox="0 0 600 170" className="h-auto w-full" role="img" aria-label={aria}>
      {valeur !== null ? (
        <>
          <line
            x1={20}
            x2={590}
            y1={y(valeur)}
            y2={y(valeur)}
            stroke="#9D7FE8"
            strokeWidth={1.5}
            strokeDasharray="5 5"
          />
          <text x={20} y={y(valeur) - 9} fontSize={12} className="fill-[var(--jv-v-tx)]">
            valeur d&apos;un client · {formatMoney(valeur, currency, loc)}
          </text>
        </>
      ) : null}
      <line x1={20} x2={590} y1={BASE} y2={BASE} className="stroke-[var(--jv-line)]" />
      {pts.length > 1 ? (
        <polyline
          points={pts.map((p) => `${p.x},${p.y}`).join(" ")}
          fill="none"
          className="stroke-[var(--jv-tx)]"
          strokeWidth={2.5}
          strokeLinejoin="round"
        />
      ) : null}
      {pts.map((p, k) => {
        const dernier = k === pts.length - 1;
        // Sous le point, sauf quand il frôle l'axe : l'étiquette passerait sur
        // les dates.
        const ty = p.y + 21 > BASE - 8 ? p.y - 10 : p.y + 21;
        return (
          <g key={p.cle}>
            <circle cx={p.x} cy={p.y} r={dernier ? 5 : 4} className="fill-[var(--jv-tx)]" />
            <text
              x={p.x}
              y={ty}
              fontSize={13}
              textAnchor="middle"
              className={dernier ? "fill-[var(--jv-tx)] font-semibold" : "fill-[var(--jv-tx2)]"}
            >
              {formatMoney(p.d.value, p.d.currency, loc)}
            </text>
          </g>
        );
      })}
      {points.map((p, i) => (
        <text
          key={p.to}
          x={x(i)}
          y={162}
          fontSize={13}
          textAnchor="middle"
          className="fill-[var(--jv-tx3)]"
        >
          {jourCourt(p.to)}
        </text>
      ))}
    </svg>
  );
}

/** Une ligne du calcul déplié : libellé à gauche, montant à droite. */
function LigneCalcul({ label, value }: { label: string; value: string }) {
  return (
    <div className="jv-analytics-kv">
      <span>{label}</span>
      <b className="tabular-nums">{value}</b>
    </div>
  );
}

type Conversions = FunctionReturnType<typeof api.conversionSync.readConversionAllTime>;
type MarketGroups = FunctionReturnType<typeof api.marketGroups.listMarketGroups>;

export function OverviewTab({
  analytics,
  revenue,
  reliability,
  attribution,
  viewCounters,
  dayDetail,
  window,
  unitWindow,
  unitCohort,
  dataRange,
  now,
  vues,
  creators,
  conversions,
  marketGroups,
  orbe,
  onOnglet,
}: {
  analytics: ProductAnalyticsData;
  revenue: RevenueData | undefined;
  reliability: ReliabilityData | undefined;
  attribution: AttributionData | undefined;
  viewCounters: ViewCountersData | undefined;
  dayDetail: DayDetailData | undefined;
  /** Fenêtre d'analyse (jours Paris, bornes incluses). null = aucune donnée. */
  window: AnalyticsWindow | null;
  /** Fenêtre de « Ce que rapporte un client » : 4 semaines au moins (fenetreUnitaire). */
  unitWindow: AnalyticsWindow | null;
  /**
   * La cohorte des abonnements acquis dans `unitWindow` (getChurn → renewals).
   * undefined = en lecture ; null = indisponible (pas de Whop, lecture en échec).
   */
  unitCohort: CohorteFenetre | null | undefined;
  /** Étendue réelle des données — sert à savoir si la fenêtre vaut le cumul. */
  dataRange: DataRange | null;
  now: number;
  /** Vues gagnées de la période (cartes de tête de la maquette). */
  vues: VuesGagneesState;
  /** Efficacité par créateur, FENÊTRÉE (undefined = en lecture, null = lecture en échec). */
  creators: AttributionData["creators"] | null | undefined;
  /** Liens de parrainage all-time (undefined = en lecture, null = indisponible). */
  conversions: Conversions | null | undefined;
  marketGroups: MarketGroups | undefined;
  /** La carte orbe (synchro), posée par la page — elle porte « Actualiser ». */
  orbe: ReactNode;
  /** Ouvre un autre onglet du hub (liens « Détail » des cartes). */
  onOnglet: (onglet: string) => void;
}) {
  const loc = useIntlLocale();
  const tEff = useTranslations("admin.analytics.Refonte.efficacite");
  // La série quotidienne, restreinte à la fenêtre. Toutes les tuiles en dérivent :
  // c'est la seule définition de « la période » sur cet écran.
  const daily = useMemo(() => {
    const all = [...analytics.overview.daily].sort((a, b) => a.ts - b.ts);
    return rowsInWindow(all, window, (d) => parisDayKey(d.ts));
  }, [analytics.overview.daily, window]);

  // Fenêtre couvrant TOUT : « sur la période » et « cumulé » sont alors le même
  // chiffre, on n'affiche pas deux fois la même chose.

  // Complétion sur la fenêtre : la série quotidienne porte checkouts ET subs, donc
  // le taux se recalcule sans passer par le funnel (qui, lui, n'est pas daté).
  const checkoutsWin = daily.reduce((t, d) => t + d.checkouts, 0);


  // Deux devises : le REVENU Whop (€, currency de la donnée) et la PAIE créatrices
  // ($, payCurrency). Jamais l'une pour l'autre — ici on les affiche CÔTE À CÔTE,
  // chacune dans sa devise, sans les soustraire (pas de marge combinée sur ces cartes).
  const currency = revenue?.currency ?? undefined; // revenu (€)
  const payCurrency = attribution?.payCurrency ?? undefined; // coût créateurs ($)
  // UNE SEULE devise d'affichage sur tout l'écran : celle du REVENU. Les coûts
  // créatrices sont en dollars dans la donnée et passent tous par ConvertedAmount.
  // Ils sortaient jusqu'ici en dollars, posés à côté d'un revenu par client en
  // euros comme s'ils étaient comparables — 10,62 $ face à 11,10 €, soit 9,13 €
  // convertis : l'erreur se lisait dans le MAUVAIS SENS.
  const fxCtx: CurrencyContext = {
    payCurrency,
    revenueCurrency: currency,
    fxRateToRevenue: attribution?.fxRateToRevenue,
  };

  // Écart client comparable (base du garde-fou) + libellé discret toujours visible.
  const coh = reliability?.coherence;

  // ── LE dénominateur, défini UNE fois, avant les contrôles ──────────────────
  // Clients acquis en PERSONNES (Whop fait foi). C'était `whopMembersTotal`, un
  // compte d'ABONNEMENTS : l'écran affichait trois effectifs de clients (144,
  // 153, 154) et divisait par celui que rien ne recoupait. Une re-souscription
  // du même humain n'est pas une acquisition de plus — elle ne doit pas alléger
  // un coût par client.
  //
  // Il est déclaré ici pour être PASSÉ aux contrôles : le module compare le
  // diviseur réellement utilisé à la référence. Le rebrancher un jour sur
  // `whopMembersTotal` rallumerait le contrôle au lieu de passer inaperçu.
  const clients = coh?.whopClientsTotal ?? null;

  // Garde-fou C2 : écart dashboard vs Whop.
  const checks = useMemo(() => {
    const c = reliability?.coherence;
    if (!c) return [];
    return buildCoherenceChecks(coherenceInputsFrom(c, { unitCostDenominator: clients }));
  }, [reliability, clients]);

  // « Clients payants »/jour = SOURCE WHOP (dailyPaidClients), pas PostHog subs :
  // aligné sur le revenu et le gros chiffre (Whop fait foi), sans décalage de cache.
  // La courbe et la colonne réutilisent la grille de jours PostHog (parisDay) pour
  // l'axe temporel, mais la VALEUR affichée vient de Whop.
  const clientsByDay = useMemo(
    () =>
      new Map(
        (coh?.dailyPaidClients ?? []).map((d) => [d.day, d.clients] as const),
      ),
    [coh],
  );
  // RENOUVELLEMENTS/jour (Whop, billing_reason=subscription_cycle). Colonne jumelle :
  // `dailyPaidClients` ne compte que les PREMIERS paiements, donc une journée faite
  // uniquement de renouvellements y affiche 0 à côté d'un revenu non nul.
  const membershipsByDay = useMemo(
    () =>
      new Map(
        (coh?.dailyNewMemberships ?? []).map((d) => [d.day, d.memberships] as const),
      ),
    [coh],
  );
  const renewalsByDay = useMemo(
    () =>
      new Map(
        (coh?.dailyRenewals ?? []).map((d) => [d.day, d.renewals] as const),
      ),
    [coh],
  );
  // Contrôle de LIGNE : « nouveaux clients + renouvellements » doit égaler le
  // nombre de paiements composant le net. Un écart = un paiement compté deux fois
  // — cas réel : un renouvellement qui est AUSSI le premier encaissement de son
  // abonnement (paiement initial remboursé). Sans ce contrôle, la ligne se lit
  // comme une incohérence de montant alors que c'est un doublon d'effectif.
  const payCountByDay = useMemo(
    () =>
      new Map(
        (coh?.dailyPaymentCount ?? []).map((d) => [d.day, d.payments] as const),
      ),
    [coh],
  );
  // Tentatives de paiement ÉCHOUÉES par jour (Whop) → colonne « Échecs ». Un échec
  // n'est PAS un client (0 au net) mais doit être visible à côté des réussites.
  const failedByDay = useMemo(
    () =>
      new Map(
        (coh?.dailyFailedPayments ?? []).map((d) => [d.day, d.count] as const),
      ),
    [coh],
  );

  // Litiges (chargebacks) EN COURS — argent À RISQUE, déjà retiré du net. Bandeau
  // ROUGE d'accueil : c'est ce qui compte le plus (frais de litige > abonnement).
  // Le détail (délai par litige, remboursements) vit dans « Offres & tests ».
  const openDisputes = revenue?.disputes ?? [];
  const disputedTotal = revenue?.disputedTotal ?? 0;
  const soonestDispute =
    openDisputes.length > 0
      ? disputeDeadlineLabel(openDisputes[0].dueAt, now)
      : null;

  // Écart dashboard/Whop, en PERSONNES des deux côtés. Il se comparait jusqu'ici
  // aux ABONNEMENTS Whop : PostHog compte des `person_id`, Whop des memberships,
  // et une personne à deux abonnements pesait 1 d'un côté et 2 de l'autre. Relevé
  // du 2026-08-29 : 144 personnes PostHog contre 153 abonnements → « écart 9 »,
  // au-delà des deux seuils, « Clients payants » suspendu — pour un écart réel
  // NUL (153 abonnements = 144 personnes). Ce n'était pas une dérive à
  // surveiller, c'était une unité ; l'écart ne pouvait que croître avec le volume.
  const dashboardWhopViolation = checks.some(
    (c) => c.key === "dashboard_vs_whop" && c.status === "violation",
  );
  const violations = checks.filter((c) => c.status === "violation");

  // ── Fenêtrage ─────────────────────────────────────────────────────────────
  // UNE fonction, appelée pour la fenêtre COURANTE et pour la PRÉCÉDENTE. C'est
  // ce qui garantit qu'un delta compare deux choses calculées à l'identique — le
  // badge « stable » affiché sur neuf tuiles ne comparait, lui, rien du tout.
  //
  // Le dénominateur `clients` est en PERSONNES (cf convex/whopClients) : Σ des
  // jours = whopClientsTotal par construction. On ne divise PAS pendant que le
  // garde-fou suspend ce même nombre.
  // Le calcul vit dans convex/unitEconomics.ts : l'outil MCP `economie_unitaire`
  // rend EXACTEMENT ces nombres. L'écran n'en garde que l'affichage.
  const entrees = {
    dailyPaidClients: coh?.dailyPaidClients ?? [],
    revenu: revenue,
    attributionRows: attribution?.rows ?? [],
    promoBonusByDay: attribution?.costs.promoBonusByDay ?? [],
    fx: fxCtx,
    suspendu: dashboardWhopViolation,
  };
  const cur = agregatsFenetre(entrees, window);
  const prev = agregatsFenetre(entrees, previousWindow(window, dataRange));
  /** Delta seulement si les DEUX termes existent — sinon rien, jamais « stable ». */
  const deltaOf = (a: number | null, b: number | null) =>
    a !== null && b !== null && b !== 0 ? computeDelta(a, b) : null;

  // ── Rang 1 : d'où vient le revenu, jusqu'à quand le coût peut monter ──────
  const origine =
    revenue?.configured && !revenue.mixedCurrency
      ? revenuParOrigine(revenue.dailyNetByOrigin, window)
      : null;
  const aujourdhui = parisDayKey(now);
  const coutOuvert = coutOuvertJusquau(window, aujourdhui);

  // ── Rang 2 : ce que rapporte un client, sur 4 semaines au moins ───────────
  // Ni la période choisie ni le revenu encaissé dans la période : la COHORTE des
  // abonnements acquis sur 4 semaines, contre ce que ces 4 semaines ont coûté
  // (cf valeurClient et fenetreUnitaire pour le pourquoi).
  const unit = agregatsFenetre(entrees, unitWindow);
  const valeur = valeurClient(unit, unitCohort);
  const unitJours = unitWindow ? windowLengthDays(unitWindow) : 0;
  const tendance = unitWindow
    ? serieCoutAcquisition(entrees, {
        fin: unitWindow.to,
        longueur: unitJours,
        n: 5,
        pas: 7,
        donnees: dataRange,
      })
    : [];
  const semaines = unitWindow
    ? serieCoutAcquisition(entrees, {
        fin: unitWindow.to,
        longueur: 7,
        n: 6,
        pas: 7,
        donnees: dataRange,
      })
    : [];
  const maxSemaine = Math.max(0, ...semaines.map((w) => w.acquisition?.value ?? 0));
  const unitOuvert = coutOuvertJusquau(unitWindow, aujourdhui);
  const [calculOuvert, setCalculOuvert] = useState(false);
  const retour = valeur.projetee ? valeur.retourProjete : valeur.retourEncaisse;
  const fullDiffere =
    unit.fullEngine !== null &&
    unit.acquisition !== null &&
    unit.fullEngine.value !== unit.acquisition.value;
  const enLitige = unitCohort?.atRiskOnlyMembers ?? 0;
  const money = (n: number | null) => (n === null ? "—" : formatMoney(n, currency, loc));

  // L'entonnoir : chaque étape porte son taux de passage depuis la précédente,
  // et une barre à l'échelle des VISITEURS (pas de barre normalisée par étape,
  // qui masquerait l'effondrement réel).
  const visiteurs = daily.reduce((t, d) => t + d.visitors, 0);
  const inscrits = daily.reduce((t, d) => t + d.signups, 0);
  const rate = (a: number, b: number) =>
    b > 0 ? Math.round((a / b) * 1000) / 10 : null;
  // La dernière étape compte les NOUVEAUX CLIENTS Whop (personnes, 1er
  // paiement) : le même nombre que le dénominateur du rang 2 — c'était le compte
  // PostHog des abonnés, renouvellements compris, un quatrième « client » sur
  // le même écran. Les abonnements pris sont nommés à côté quand ils diffèrent.
  const nouveauxClients = cur.clients ?? 0;
  const abonnementsWin = sumInWindow(
    coh?.dailyNewMemberships ?? [],
    window,
    (d) => d.day,
    (d) => d.memberships,
  );
  // Les explications suivent le NOMBRE, pas la tuile qui le portait : le « i »
  // de « Clients payants » vit sur l'étape finale de l'entonnoir.
  const funnelSteps = [
    {
      key: "visiteurs",
      label: "Visiteurs",
      value: visiteurs,
      rate: null as number | null,
      info: EXPLAIN.visiteurs as React.ReactNode,
    },
    {
      key: "inscrits",
      label: "Inscrits",
      value: inscrits,
      rate: rate(inscrits, visiteurs),
      info: EXPLAIN.inscrits as React.ReactNode,
    },
    {
      key: "checkouts",
      label: "Checkouts",
      value: checkoutsWin,
      rate: rate(checkoutsWin, inscrits),
      info: EXPLAIN.completionCheckout as React.ReactNode,
    },
    {
      key: "clients",
      label: "Nouveaux clients",
      value: nouveauxClients,
      rate: rate(nouveauxClients, checkoutsWin),
      info: EXPLAIN.clientsPayants as React.ReactNode,
    },
  ].map((st) => ({
    ...st,
    width: visiteurs > 0 ? Math.max(1.2, (st.value / visiteurs) * 100) : 0,
  }));

  // Net Whop joint par jour Europe/Paris — sert au tableau « Détail par jour ».
  const netByDay = useMemo(
    () => new Map((revenue?.dailyNet ?? []).map((d) => [d.day, d.net])),
    [revenue],
  );
  const dailyRows = useMemo(() => [...daily].reverse(), [daily]);
  /** Jour déplié — un seul à la fois : deux décompositions ouvertes côte à côte
   *  se comparent mal, les sous-lignes n'étant pas alignées verticalement. */
  const [ouvert, setOuvert] = useState<string | null>(null);

  const cohorteEnLecture = unitWindow !== null && unitCohort === undefined;
  const allerAuDetailParJour = () =>
    document
      .getElementById("jv-analytics-detail-jour")
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  const totalOrigine = origine
    ? origine.nouveaux + origine.renouvellements + origine.nonRattaches
    : 0;
  const partOrigine = (n: number) => (totalOrigine > 0 ? (n / totalOrigine) * 100 : 0);

  return (
    <div className="flex flex-col gap-4">
      <HubNoticeStack
        items={[
          webhookFixItem(now),
          posthogOutageItem(now),
          openDisputes.length > 0 && {
            id: "litiges",
            ton: "alerte" as const,
            court: `${openDisputes.length} litige${openDisputes.length > 1 ? "s" : ""} bancaire${openDisputes.length > 1 ? "s" : ""}`,
            titre: (
              <>
                {openDisputes.length} litige
                {openDisputes.length > 1 ? "s" : ""} bancaire
                {openDisputes.length > 1 ? "s" : ""} en cours
                {disputedTotal > 0
                  ? ` — ${formatMoney(disputedTotal, currency, loc)} à risque`
                  : ""}
                {soonestDispute ? ` · ${soonestDispute.label}` : ""}.
              </>
            ),
            corps: (
              <>
                Les frais de litige dépassent souvent l&apos;abonnement et une
                accumulation met en péril le compte marchand. Déjà retiré du
                revenu net ; détail (délai par litige, remboursements) dans
                l&apos;onglet Offres &amp; tests.
              </>
            ),
          },
          /* Contrôles en écart — la RAISON est écrite ici, pas seulement le nom
             du contrôle : une alerte dont on doit aller chercher la cause
             ailleurs finit par ne plus être lue. Les écarts à cause CONNUE (les
             renouvellements comptés comme des conversions, une journée traversée
             par la panne d'ingestion) ne sont plus des violations et ne passent
             donc plus par ici — voir buildCoherenceChecks. */
          violations.length > 0 && {
            id: "coherence",
            ton: "alerte" as const,
            court: `${violations.length} contrôle${violations.length > 1 ? "s" : ""} en écart`,
            titre: (
              <>
                {violations.length} contrôle{violations.length > 1 ? "s" : ""} de
                cohérence en écart.
              </>
            ),
            corps: (
              <>
                <ul className="mt-1 flex flex-col gap-0.5">
                  {violations.map((v) => (
                    <li key={v.key}>
                      <span className="font-medium">{v.label}</span>
                      {v.detail ? ` — ${v.detail}` : ""}
                    </li>
                  ))}
                </ul>
                <p className="mt-1">
                  Détail complet dans l&apos;onglet Fiabilité.
                </p>
              </>
            ),
          },
        ]}
      />

      {attribution ? (
        <PayCurrencyWarning payCurrency={attribution.payCurrency} />
      ) : null}

      {/* A5 — le drapeau existait côté serveur sans aucun lecteur : un projet
          bi-devise affichait « 0,00 » sans dire pourquoi. Indépendant de
          `attribution` : il porte sur le REVENU, pas sur la paie. */}
      <MixedCurrencyNotice
        mixed={revenue?.mixedCurrency}
        present={revenue?.mixedCurrencyPresent}
        conversions={revenue?.conversions}
        currency={revenue?.currency}
        currencies={revenue?.currenciesPresent}
      />

      {/* ── LA MAQUETTE · rang 1 : les vues gagnées, le revenu net ─────────── */}
      <div className="row">
        <VuesGagneesCard state={vues} style={{ flex: "2 1 600px" }} />
        <RevenuNetCard
          revenue={revenue}
          net={cur.net}
          delta={deltaOf(cur.net, prev.net)}
          ecart={
            cur.net !== null && prev.net !== null
              ? Math.round((cur.net - prev.net) * 100) / 100
              : null
          }
          jours={window ? windowLengthDays(window) : 0}
          fin={window?.to ?? null}
          onDetail={() => onOnglet("retention")}
          style={{ flex: "1 1 340px" }}
        />
      </div>

      {/* ── LA MAQUETTE · rang 2 : la synchro, les pays, le récit ─────────── */}
      <div className="row">
        {orbe}
        <VuesParPaysCard
          state={vues}
          groups={marketGroups}
          onDetail={() => onOnglet("pays")}
          style={{ flex: "1.7 1 420px" }}
        />
        <RecitRevenuCard
          revenue={revenue}
          window={window}
          aujourdhui={aujourdhui}
          onLien={allerAuDetailParJour}
          style={{ flex: "1.5 1 380px" }}
        />
      </div>

      {/* ── LA MAQUETTE · la table des créateurs ──────────────────────────── */}
      {creators === undefined ? (
        <div className="card" style={{ height: 320 }} aria-busy="true">
          <div className="jv-analytics-sk h-full w-full" />
        </div>
      ) : creators === null || creators.length === 0 ? (
        // En échec : le bandeau de la page nomme l'agrégat (Acquisition) ; ici
        // un tiret, jamais une table vide qui se lirait « aucun créateur ».
        <HubCard>
          <HubCardHeader title={tEff("titre")} />
          <p className="jv-analytics-foot">{creators === null ? "—" : tEff("vide")}</p>
        </HubCard>
      ) : (
        <EfficacitePromoCard
          creators={creators}
          conversions={conversions}
          onAcquisition={() => onOnglet("acquisition")}
        />
      )}

      {/* ── RANG 1 · Le verdict ────────────────────────────────────────────
          Un seul chiffre domine. Ce qui le compose (revenu par origine, coût)
          le flanque en tuiles : ils l'EXPLIQUENT, ils ne le concurrencent pas. */}
      <HubCard>
        <div className="ch">
          <span className="cti">
            <ColLabel label="Marge nette" info={EXPLAIN.margeNette} />
          </span>
        </div>
        <div className="grid gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,9fr)] lg:items-start lg:gap-10">
          <div className="kl">
            <span className="kr">
              <span className={cn("big m", (cur.marge ?? 0) < 0 && "neg")}>
                {cur.marge === null ? "—" : formatMoney(cur.marge, currency, loc)}
              </span>
              <DeltaBadge delta={deltaOf(cur.marge, prev.marge)} pill />
            </span>
            <span className="mut">encaissé − payé aux créateurs</span>
            {origine && totalOrigine > 0 ? (
              <div
                className="jv-analytics-hbar mt-2 flex"
                role="img"
                aria-label={`${pct(Math.round(partOrigine(origine.nouveaux)), loc)} premiers paiements, ${pct(Math.round(partOrigine(origine.renouvellements)), loc)} renouvellements`}
              >
                <i style={{ width: `${partOrigine(origine.nouveaux)}%`, borderRadius: 0 }} />
                <i className="n" style={{ width: `${partOrigine(origine.renouvellements)}%`, borderRadius: 0 }} />
              </div>
            ) : null}
          </div>
          {/* Trois tuiles sur une ligne ; quatre (non rattachés) en deux lignes
              de deux — à quatre de front, le coût et sa variation débordaient. */}
          <div
            className={cn(
              "tiles",
              (!(origine && totalOrigine > 0) || origine.nonRattaches > 0) && "c2",
            )}
          >
            {origine && totalOrigine > 0 ? (
              <>
                {/* « Premiers paiements » et non « nouveaux clients » : un ancien
                    client qui reprend un abonnement paie lui aussi un premier
                    paiement — d'abonnement. */}
                <div className="tile">
                  <span className="tl">
                    <i className="size-2.5 rounded-full bg-[var(--jv-bar-hi)]" aria-hidden="true" />
                    Premiers paiements
                  </span>
                  <span className="tv">{formatMoney(origine.nouveaux, currency, loc)}</span>
                </div>
                <div className="tile">
                  <span className="tl">
                    <i className="size-2.5 rounded-full bg-[var(--jv-bar-dim)]" aria-hidden="true" />
                    Renouvellements
                  </span>
                  <span className="tv">{formatMoney(origine.renouvellements, currency, loc)}</span>
                </div>
                {origine.nonRattaches > 0 ? (
                  <div className="tile">
                    <span className="tl">Non rattachés</span>
                    <span className="tv text-[var(--jv-tx2)]">
                      {formatMoney(origine.nonRattaches, currency, loc)}
                    </span>
                  </div>
                ) : null}
              </>
            ) : null}
            <div className="tile">
              <span className="tl">Coût créateurs</span>
              <span className="tv">
                {cur.costAll === null ? "—" : formatMoney(cur.costAll.value, cur.costAll.currency, loc)}
                {/* Un coût qui MONTE n'est pas une bonne nouvelle : on inverse le
                    sens de lecture plutôt que de peindre une hausse en vert. */}
                <DeltaBadge
                  delta={deltaOf(cur.costAll?.value ?? null, prev.costAll?.value ?? null)}
                  invert
                />
              </span>
              <span className="jv-analytics-hint">vidéos publiées sur la période</span>
              {/* Le coût est rangé au jour de PUBLICATION : tant que les vidéos de
                  la période n'ont pas leurs 30 jours, CPM et bonus le font encore
                  monter. Sans le dire, une marge provisoire se lit définitive. */}
              {coutOuvert ? (
                <span className="tg a self-start whitespace-normal">
                  encore ouvert jusqu&apos;au {jourCourt(coutOuvert)}
                </span>
              ) : null}
            </div>
          </div>
        </div>
      </HubCard>

      {/* ── RANG 3 · L'entonnoir ────────────────────────────────────────────
          Visiteurs → inscrits → checkouts → nouveaux clients est un
          ENCHAÎNEMENT : chaque taux de passage dit en un coup d'œil où ça fuit. */}
      <HubCard>
        <div className="ch">
          <span className="cti">Du visiteur au client</span>
          <span className="mut text-[14px]">
            {joinHint([
              cur.viewsPer !== null
                ? `1 client pour ${formatViews(cur.viewsPer, loc)} vues promo`
                : null,
              "RPM détaillé plus bas",
            ])}
          </span>
        </div>
        <div className="tiles c4">
          {funnelSteps.map((st) => (
            <div key={st.key} className="tile">
              <span className="tl jv-analytics-wrap">
                <ColLabel label={st.label} info={st.info} />
              </span>
              <span className="tv">
                {dash(st.value, loc)}
                {st.rate !== null ? (
                  <span className="tg jv-analytics-n">{pct(st.rate, loc)}</span>
                ) : null}
              </span>
              <div className="jv-analytics-hbar">
                <i
                  className={st.key === "clients" ? "g" : undefined}
                  style={{ width: `${st.width}%` }}
                />
              </div>
              {st.key === "clients" &&
              abonnementsWin !== null &&
              abonnementsWin !== nouveauxClients ? (
                <span className="jv-analytics-hint">
                  {`${formatNumber(abonnementsWin, loc)} abonnements`}
                </span>
              ) : null}
            </div>
          ))}
        </div>
      </HubCard>

      {/* ── RANG 2 · Ce que rapporte un client ─────────────────────────────
          Sur 4 semaines au moins, la cohorte et non l'encaissé de la période :
          le revenu d'une semaine est aux deux tiers fait de renouvellements de
          clients acquis avant, et le coût d'une semaine paie des clients qui
          arrivent la semaine suivante. */}
      <HubCard aria-busy={cohorteEnLecture || undefined}>
        <div className="ch">
          <span className="cti">
            <ColLabel label="Ce que rapporte un client" info={EXPLAIN.valeurClient} />
          </span>
          {unitWindow ? (
            <div className="ca">
              <span className="tg jv-analytics-n">
                {unitJours === 28
                  ? dataRange !== null && unitWindow.to === dataRange.last
                    ? "4 dernières semaines"
                    : "4 semaines"
                  : `${formatNumber(unitJours, loc)} jours`}
                {" · "}
                {plageCourte(unitWindow)}
              </span>
            </div>
          ) : null}
        </div>
        <div className="grid gap-6 lg:grid-cols-[minmax(0,4fr)_minmax(0,7fr)] lg:gap-10">
          <div className="kl lg:border-r lg:border-[var(--jv-line)] lg:pr-8">
            <span className="tl jv-analytics-wrap">
              <ColLabel
                label={
                  valeur.projetee
                    ? "Retour sur acquisition, projeté"
                    : "Retour sur acquisition, encaissé"
                }
                info={EXPLAIN.retourAcquisition}
              />
            </span>
            {cohorteEnLecture ? (
              <span className="jv-analytics-sk block h-14 w-44" aria-hidden="true" />
            ) : (
              <span className={cn("big", retour !== null && retour < 1 && "neg")}>
                {fois(retour, loc)}
              </span>
            )}
            {valeur.projetee ? (
              <p className="mut text-[15px]">{`${fois(valeur.retourEncaisse, loc)} encaissé à ce jour`}</p>
            ) : unitCohort === undefined ? (
              <p className="jv-analytics-wait">
                <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />
                lecture de la cohorte…
              </p>
            ) : unitCohort !== null && valeur.retourEncaisse !== null ? (
              <p className="mut text-[15px]">
                {`projection dès ${formatNumber(MIN_RESOLVED_DUE, loc)} échéances tranchées (${formatNumber(unitCohort.resolvedDueCount, loc)} à ce jour)`}
              </p>
            ) : null}
          </div>
          <div className="flex min-w-0 flex-col gap-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-stretch">
              <Terme
                label="Valeur d'un client"
                value={money(valeur.valeur)}
                enLecture={cohorteEnLecture}
                hint={
                  valeur.projetee
                    ? `projetée · ${money(valeur.valeurEncaissee)} déjà encaissés`
                    : valeur.valeur !== null
                      ? "encaissée à ce jour"
                      : null
                }
              />
              <Op>−</Op>
              <Terme
                label="Coût d'acquisition"
                value={convertedValue(unit.acquisition, loc)}
                hint={
                  unit.viewsPer !== null
                    ? `${formatNumber(unit.viewsPer, loc)} vues promo par client`
                    : null
                }
              />
              <Op>=</Op>
              <Terme
                label="Marge par client"
                value={money(valeur.margeParClient)}
                accent
                enLecture={cohorteEnLecture}
                negatif={valeur.margeParClient !== null && valeur.margeParClient < 0}
              />
            </div>
            {tendance.length > 1 ? (
              <figure className="m-0 flex flex-col gap-2">
                <figcaption className="text-[14px] text-[var(--jv-tx2)]">
                  Coût d&apos;acquisition sur{" "}
                  {unitJours === 28
                    ? "4 semaines glissantes"
                    : `${formatNumber(unitJours, loc)} jours glissants`}
                </figcaption>
                {/* Largeur minimale : sur un téléphone, les étiquettes d'un SVG
                    réduit au tiers deviennent illisibles ; on fait défiler, en
                    partant de la droite (row-reverse) — la semaine la plus
                    récente est celle qu'on vient lire. */}
                <div className="-mx-1 flex flex-row-reverse overflow-x-auto px-1">
                  <div className="min-w-[520px] flex-1">
                    <CourbeCout points={tendance} valeur={valeur.valeur} currency={currency} />
                  </div>
                </div>
              </figure>
            ) : null}
          </div>
        </div>
        <div className="foot border-t border-[var(--jv-line)] pt-4">
          {/* Garde-fou en écart : la raison des tirets est écrite LÀ où ils
              sont, à la place du diviseur qu'on n'utilise pas. */}
          <span>
            {dashboardWhopViolation
              ? "masqués : PostHog et Whop ne comptent pas les mêmes nouveaux clients"
              : unit.clients !== null
                ? joinHint([
                    `÷ ${formatNumber(unit.clients, loc)} nouveaux clients`,
                    valeur.abonnements !== null
                      ? `${formatNumber(valeur.abonnements, loc)} abonnements`
                      : null,
                  ])
                : null}
          </span>
          <button
            type="button"
            onClick={() => setCalculOuvert((o) => !o)}
            aria-expanded={calculOuvert}
            className="lnk"
          >
            {calculOuvert ? "Masquer le calcul ˄" : "Voir le calcul ›"}
          </button>
        </div>
        {calculOuvert && unitWindow ? (
          <div className="grid gap-8 rounded-[20px] border border-[var(--jv-sub-bd)] bg-[var(--jv-sub)] p-5 sm:p-6 lg:grid-cols-2 lg:gap-12">
            <div className="flex flex-col">
              <h3 className="mb-2 text-[15px] font-semibold">
                Le calcul, {plageCourte(unitWindow)}
              </h3>
              <LigneCalcul
                label="Payé aux créateurs pour les vidéos promo publiées"
                value={convertedValue(unit.acquisitionTotal, loc)}
              />
              <LigneCalcul
                label="Nouveaux clients, jamais payé avant"
                value={dash(unit.clients, loc)}
              />
              <LigneCalcul
                label="Abonnements pris, anciens clients revenus compris"
                value={dash(valeur.abonnements, loc)}
              />
              <LigneCalcul
                label="Encaissé à ce jour sur ces abonnements"
                value={money(valeur.encaisse)}
              />
              <LigneCalcul
                label={
                  valeur.tauxRenouvellement !== null
                    ? `Projeté, ${pct(Math.round(valeur.tauxRenouvellement * 100), loc)} de renouvellement`
                    : "Projeté"
                }
                value={money(valeur.projete)}
              />
              {fullDiffere ? (
                <LigneCalcul
                  label="Coût complet par client, warmup compris"
                  value={convertedValue(unit.fullEngine, loc)}
                />
              ) : null}
              {unitOuvert ? (
                <p className="mt-3.5 text-[14px] leading-relaxed text-[var(--jv-tx2)]">
                  {/* Une seule chaîne : entre une expression et le texte qui la
                      suit, le compilateur mangeait l'espace (« 11 nov.coûtent »). */}
                  {`Les vidéos publiées depuis le ${jourCourt(unitWindow.from)} coûtent encore (CPM, bonus) jusqu'à leurs 30 jours : ce coût d'acquisition se fige le ${finDePhrase(jourCourt(unitOuvert))}`}
                </p>
              ) : null}
              {(() => {
                const notes = joinHint([
                  enLitige > 0
                    ? `${formatNumber(enLitige, loc)} abonnement(s) dont tout l'argent est en litige, hors de l'encaissé`
                    : null,
                  conversionNote(unit.acquisitionTotal, loc),
                  rateNote(fxCtx, loc),
                ]);
                return notes !== "" ? (
                  <p className="jv-analytics-foot mt-2">{notes}</p>
                ) : null;
              })()}
            </div>
            <div className="flex flex-col gap-2.5">
              <h3 className="text-[15px] font-semibold">
                {unitJours === 28
                  ? "Pourquoi 4 semaines et pas 7 jours"
                  : "Pourquoi pas semaine par semaine"}
              </h3>
              <p className="text-[14px] leading-relaxed text-[var(--jv-tx2)]">
                Une vidéo coûte le jour où elle sort, ses clients paient les jours
                suivants. Mesuré semaine par semaine, le coût d&apos;acquisition
                saute sans que rien ne change :
              </p>
              <div className="grid grid-cols-[8.25rem_minmax(0,1fr)_4.5rem] items-center gap-x-3 gap-y-2 text-[13px] tabular-nums text-[var(--jv-tx2)]">
                {semaines.map((w, i) => (
                  <Fragment key={w.to}>
                    <span>{plageCourte(w)}</span>
                    <div className="jv-analytics-hbar" style={{ background: "transparent" }}>
                      <i
                        className={i === semaines.length - 1 ? undefined : "n"}
                        style={{
                          width:
                            w.acquisition && maxSemaine > 0
                              ? `${Math.max(2, (w.acquisition.value / maxSemaine) * 100)}%`
                              : "0%",
                        }}
                      />
                    </div>
                    <span className="text-right">{convertedValue(w.acquisition, loc)}</span>
                  </Fragment>
                ))}
              </div>
            </div>
          </div>
        ) : null}
      </HubCard>

      {/* RPM promo — revenu, coût et écart pour 1 000 vues promo. */}
      <PromoRpmCard
        revenue={revenue}
        attribution={attribution}
        viewCounters={viewCounters}
      />

      {/* Détail par jour — la lecture du matin. */}
      <HubCard id="jv-analytics-detail-jour" className="scroll-mt-4">
        <HubCardHeader
          title="Détail par jour"
          subtitle="Une ligne par jour, du plus récent au plus ancien. Le pic du 27/07 saute aux yeux ici."
          info={EXPLAIN.detailParJour}
        />
        {dailyRows.length === 0 ? (
          <p className="jv-analytics-foot">— en attente de la synchro PostHog.</p>
        ) : (
          <div className="tw">
            <table className="tb">
              <thead>
                <tr>
                  <th scope="col">Jour</th>
                  <th scope="col" className="nu">Visiteurs</th>
                  <th scope="col" className="nu">Inscriptions</th>
                  <th scope="col" className="nu">Checkouts ouverts</th>
                  <th scope="col" className="nu">Nouveaux clients</th>
                  <th scope="col" className="nu">Renouvellements</th>
                  <th scope="col" className="nu">Échecs</th>
                  <th scope="col" className="nu">Revenu net</th>
                </tr>
              </thead>
              <tbody>
                {dailyRows.map((d) => {
                  const net = netByDay.get(parisDayKey(d.ts));
                  const failed = failedByDay.get(parisDayKey(d.ts)) ?? 0;
                  const jour = parisDayKey(d.ts);
                  const estOuvert = ouvert === jour;
                  return (
                    <Fragment key={d.ts}>
                      <tr
                        className="jv-analytics-click"
                        onClick={() => setOuvert(estOuvert ? null : jour)}
                        aria-expanded={estOuvert}
                      >
                        <td className="tabular-nums">
                          <span className="jv-analytics-chev" aria-hidden="true">
                            {estOuvert ? "▾" : "▸"}
                          </span>
                          {parisShortDate(d.ts)}
                        </td>
                        <td className="nu">{formatNumber(d.visitors, loc)}</td>
                        <td className="nu">{formatNumber(d.signups, loc)}</td>
                        <td className="nu">{formatNumber(d.checkouts, loc)}</td>
                        <td className="nu">
                          {formatNumber(clientsByDay.get(parisDayKey(d.ts)) ?? 0, loc)}
                        </td>
                        {/* Renouvellements : un jour peut n'avoir AUCUN nouveau client
                            et rapporter quand même — sans cette colonne, « 0 » se lit
                            comme une journée morte alors que le revenu est là. */}
                        <td className="nu">
                          {(() => {
                            const k = parisDayKey(d.ts);
                            const ren = renewalsByDay.get(k) ?? 0;
                            const nouveaux = clientsByDay.get(k) ?? 0;
                            const pay = payCountByDay.get(k);
                            // Le contrôle se fait en ABONNEMENTS, pas en personnes :
                            // `pay` compte des PAIEMENTS, et la colonne affichée
                            // compte des personnes depuis que le dénominateur du hub
                            // a été replié (une personne à deux abonnements le même
                            // jour = 1 client, 2 paiements). Comparer les deux
                            // faisait sonner l'alerte sur 14 jours sur 39 pour un
                            // écart d'UNITÉ, pas pour une incohérence.
                            const abos = membershipsByDay.get(k) ?? nouveaux;
                            const ecart =
                              pay !== undefined && abos + ren !== pay
                                ? abos + ren - pay
                                : 0;
                            return (
                              <>
                                {ren > 0 ? (
                                  <span className="pos font-medium">{formatNumber(ren, loc)}</span>
                                ) : (
                                  <span className="dim2">0</span>
                                )}
                                {ecart !== 0 ? (
                                  <span
                                    className="ml-1 cursor-help font-medium text-[var(--jv-warn)]"
                                    title={`${formatNumber(abos, loc)} nouvel(s) abonnement(s) + ${formatNumber(ren, loc)} renouvellement(s) = ${formatNumber(abos + ren, loc)}, pour ${formatNumber(pay as number, loc)} paiement(s) composant le revenu net. Écart de ${formatNumber(Math.abs(ecart), loc)} : un paiement est compté dans les deux colonnes (renouvellement qui est aussi le premier encaissement de son abonnement).${abos !== nouveaux ? ` La colonne affiche ${formatNumber(nouveaux, loc)} client(s) : ${formatNumber(abos - nouveaux, loc)} abonnement(s) de plus que de personnes ce jour-là.` : ""}`}
                                  >
                                    ⚠
                                  </span>
                                ) : null}
                              </>
                            );
                          })()}
                        </td>
                        <td className="nu">
                          {failed > 0 ? (
                            <span className="neg font-medium">{formatNumber(failed, loc)}</span>
                          ) : (
                            <span className="dim2">0</span>
                          )}
                        </td>
                        <td className="nu font-semibold">
                          {net === undefined ? "—" : formatMoney(net, currency, loc)}
                        </td>
                      </tr>
                      {estOuvert ? (
                        <DayDetailRows
                          jour={jour}
                          detail={dayDetail}
                          visitorsThrough={parisShortDate(d.ts)}
                        />
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </HubCard>
    </div>
  );
}

/** Une cellule de sous-ligne : « — » quand la valeur n'est pas mesurable. */
function SubCell({ value, format }: { value: number | null; format?: (n: number) => string }) {
  const loc = useIntlLocale();
  return (
    <td className="nu">
      {value === null ? (
        <span className="dim2">—</span>
      ) : format ? (
        format(value)
      ) : (
        formatNumber(value, loc)
      )}
    </td>
  );
}

/**
 * Les sous-lignes d'une journée dépliée — mêmes colonnes que le tableau, pour
 * qu'un chiffre se lise dans la verticale de son en-tête.
 *
 * Le groupe PAYS ne remplit que le trafic, et la mention le dit UNE FOIS, en
 * toutes lettres : le pays vient de PostHog et ne couvre que les étapes émises
 * côté navigateur, Whop ne porte aucun pays donc l'argent n'est pas ventilable
 * par pays. Les cellules concernées affichent un TIRET et jamais un zéro — un
 * zéro se lirait « ce pays ne convertit pas » là où il veut dire « on ne mesure
 * pas », et l'œil retient le chiffre plutôt que la note.
 */
function DayDetailRows({
  jour,
  detail,
  visitorsThrough,
}: {
  jour: string;
  detail: DayDetailData | undefined;
  visitorsThrough: string;
}) {
  const loc = useIntlLocale();
  if (detail === undefined) {
    return (
      <tr className="jv-analytics-x">
        <td colSpan={8} className="jv-analytics-mute">
          — chargement du détail…
        </td>
      </tr>
    );
  }
  const d = buildDayDetail({ day: jour, ...detail });
  if (d.isEmpty) {
    return (
      <tr className="jv-analytics-x">
        <td colSpan={8} className="jv-analytics-mute">
          Aucune décomposition pour cette journée.
        </td>
      </tr>
    );
  }
  // La devise vient du DÉTAIL lui-même : ses montants y sont ramenés par le
  // serveur (convex/dayDetail), au même référentiel que la colonne « Revenu net ».
  const money = (n: number) => formatMoney(n, detail.currency ?? undefined, loc);
  const notice = d.currencyNotice;
  const groupe = (titre: string) => (
    <tr className="jv-analytics-x jv-analytics-xg">
      <td colSpan={8}>{titre}</td>
    </tr>
  );
  const ligne = (r: ReturnType<typeof buildDayDetail>["countries"][number], k: string) => (
    <tr key={k} className="jv-analytics-x">
      {/* `r.label` est DÉJÀ humanisé pour les groupes pays (cf lib/day-detail) :
          le rendu ne décide plus de traduire ou non. Il le décidait en reniflant
          un préfixe de clé React, ce qui est devenu faux le jour où la requête
          est passée du nom anglais au code ISO. */}
      <td className="pl-8">{r.label}</td>
      <SubCell value={r.visitors} />
      <SubCell value={r.signups} />
      <SubCell value={r.checkouts} />
      <SubCell value={r.clients} />
      <SubCell value={r.renewals} />
      <SubCell value={r.failures} />
      <SubCell value={r.net} format={money} />
    </tr>
  );
  return (
    <>
      {d.countries.length > 0 ? (
        <>
          {groupe("Par pays de connexion — trafic")}
          {d.countries.map((r) => ligne(r, `c:${r.label}`))}
        </>
      ) : null}
      {d.billingCountries.length > 0 ? (
        <>
          {groupe("Par pays de facturation — ventes")}
          {d.billingCountries.map((r) => ligne(r, `b:${r.label}`))}
        </>
      ) : null}
      {d.countries.length > 0 || d.billingCountries.length > 0 ? (
        <tr className="jv-analytics-x">
          <td colSpan={8} className="jv-analytics-wrap jv-analytics-mute pl-8 text-[13px]">
            Deux pays, deux sources, deux populations — d&apos;où deux groupes et
            non des colonnes de plus. Le <strong>pays de connexion</strong> vient
            de l&apos;adresse IP (PostHog) et ne couvre que le trafic : les étapes
            émises côté serveur en sont exclues, faute d&apos;IP visiteur. Le{" "}
            <strong>pays de facturation</strong> vient de l&apos;adresse que Whop
            collecte pour la TVA et ne couvre que l&apos;argent. Les deux lignes
            « France » ne désignent pas les mêmes personnes : leurs chiffres ne se
            divisent pas entre eux.
          </td>
        </tr>
      ) : null}
      {d.refs.length > 0 ? (
        <>
          {groupe("Par ref")}
          {d.refs.map((r) => ligne(r, `r:${r.label}`))}
        </>
      ) : null}
      {d.revenue.length > 0 ? (
        <>
          {groupe("Revenu")}
          {d.revenue.map((r) => (
            <tr key={`v:${r.label}`} className="jv-analytics-x">
              <td className="pl-8">{r.label}</td>
              <td colSpan={6} />
              <td className={cn("nu", r.net !== null && r.net < 0 && "neg")}>
                {r.net === null ? <span className="dim2">—</span> : money(r.net)}
              </td>
            </tr>
          ))}
        </>
      ) : null}
      {/* Devises de la journée : montants ramenés au taux du projet, ou non
          additionnables (tirets), ou remboursement d'une devise exclue. */}
      {notice ? (
        <tr className="jv-analytics-x">
          <td colSpan={8} className="jv-analytics-wrap pl-8">
            <div className="flex flex-col gap-1">
              <MixedCurrencyNotice
                className="max-w-3xl"
                mixed={notice.mixed}
                conversions={notice.conversions}
                currency={notice.currency}
                currencies={notice.currencies}
              />
              {notice.excludedCurrencies.length > 0 ? (
                <MixedCurrencyNotice
                  className="max-w-3xl"
                  present
                  currencies={[
                    ...(notice.currency ? [notice.currency] : []),
                    ...notice.excludedCurrencies,
                  ]}
                />
              ) : null}
            </div>
          </td>
        </tr>
      ) : null}
      <tr className="jv-analytics-x">
        <td colSpan={8} className="jv-analytics-wrap jv-analytics-mute pl-8 text-[13px]">
          Visiteurs et inscriptions : relevé PostHog du {visitorsThrough} · ventes
          et revenu : Whop, synchronisé toutes les heures.
        </td>
      </tr>
    </>
  );
}
