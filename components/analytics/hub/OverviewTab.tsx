"use client";

import { Fragment, useMemo, useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { formatNumber } from "@/lib/format";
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
  HubCardHeader,
  HubNoticeStack,
  webhookFixItem,
  posthogOutageItem,
  disputeDeadlineLabel,
  dash,
} from "./HubPrimitives";
import { EXPLAIN } from "./explanations";
import { PromoRpmCard } from "./PromoRpmCard";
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
  type RevenuParOrigine,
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
function fois(n: number | null): string {
  return n === null ? "—" : `${formatNumber(n)}×`;
}

/**
 * D'où vient le revenu net : une barre et sa légende. Le total seul ne disait
 * pas que, sur Snytch du 02 au 08/12, 998,77 € des 1 557,40 € venaient de
 * renouvellements — de clients acquis des semaines plus tôt.
 */
function RevenuOrigine({
  origine,
  currency,
}: {
  origine: RevenuParOrigine;
  currency: string | undefined;
}) {
  const total = origine.nouveaux + origine.renouvellements + origine.nonRattaches;
  if (total <= 0) return null;
  const part = (n: number) => (n / total) * 100;
  const lignes = [
    // « Premiers paiements » et non « nouveaux clients » : un ancien client qui
    // reprend un abonnement paie lui aussi un premier paiement — d'abonnement.
    { cle: "nouveaux", label: "Premiers paiements", value: origine.nouveaux, dot: "bg-primary", pale: false },
    { cle: "renouvellements", label: "Renouvellements", value: origine.renouvellements, dot: "bg-slate-300", pale: false },
    { cle: "nonRattaches", label: "Non rattachés", value: origine.nonRattaches, dot: "bg-slate-200", pale: true },
  ].filter((l) => l.cle !== "nonRattaches" || l.value > 0);
  return (
    <>
      <div
        className="mt-1.5 flex h-2 overflow-hidden rounded bg-slate-100"
        role="img"
        aria-label={`${formatNumber(Math.round(part(origine.nouveaux)))} % premiers paiements, ${formatNumber(Math.round(part(origine.renouvellements)))} % renouvellements`}
      >
        <div className="bg-primary" style={{ width: `${part(origine.nouveaux)}%` }} />
        <div className="bg-slate-300" style={{ width: `${part(origine.renouvellements)}%` }} />
      </div>
      <ul className="space-y-1">
        {lignes.map((l) => (
          <li
            key={l.cle}
            className={cn(
              "flex justify-between gap-3 text-[13px] tabular-nums",
              l.pale ? "text-slate-400" : "text-slate-600",
            )}
          >
            <span className="flex items-center gap-2">
              <span className={cn("size-2 shrink-0 rounded-full", l.dot)} />
              {l.label}
            </span>
            <span>{formatMoney(l.value, currency)}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

/** Un terme de l'équation « valeur − coût = marge ». */
function Terme({
  label,
  value,
  hint,
  accent = false,
  negatif = false,
}: {
  label: React.ReactNode;
  value: string;
  hint?: string | null;
  accent?: boolean;
  negatif?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex min-w-0 flex-1 flex-col gap-1",
        accent && "col-span-2 rounded-xl bg-primary/5 px-4 py-3 sm:col-span-1 sm:-my-3",
      )}
    >
      <span className="text-sm text-slate-600">{label}</span>
      <span
        className={cn(
          "text-2xl font-semibold tabular-nums tracking-tight xl:text-[28px]",
          negatif ? "text-red-700" : accent ? "text-primary" : "text-slate-900",
        )}
      >
        {value}
      </span>
      {hint ? <span className="text-[13px] text-slate-500">{hint}</span> : null}
    </div>
  );
}

/** L'opérateur entre deux termes : il porte le sens de lecture de la ligne. */
function Op({ children }: { children: React.ReactNode }) {
  return (
    <div aria-hidden className="hidden items-center text-xl text-slate-400 sm:flex">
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
    .map((p) => `${convertedValue(p.acquisition)} au ${jourCourt(p.to)}`)
    .join(", ")}${valeur !== null ? ` ; valeur d'un client ${formatMoney(valeur, currency)}` : ""}`;
  return (
    <svg viewBox="0 0 600 170" className="h-auto w-full" role="img" aria-label={aria}>
      {valeur !== null ? (
        <>
          <line
            x1={20}
            x2={590}
            y1={y(valeur)}
            y2={y(valeur)}
            className="stroke-primary"
            strokeWidth={1.5}
            strokeDasharray="5 5"
          />
          <text x={20} y={y(valeur) - 9} fontSize={12} className="fill-primary">
            valeur d&apos;un client · {formatMoney(valeur, currency)}
          </text>
        </>
      ) : null}
      <line x1={20} x2={590} y1={BASE} y2={BASE} className="stroke-slate-200" />
      {pts.length > 1 ? (
        <polyline
          points={pts.map((p) => `${p.x},${p.y}`).join(" ")}
          fill="none"
          className="stroke-slate-900"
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
            <circle cx={p.x} cy={p.y} r={dernier ? 5 : 4} className="fill-slate-900" />
            <text
              x={p.x}
              y={ty}
              fontSize={13}
              textAnchor="middle"
              className={dernier ? "fill-slate-900 font-semibold" : "fill-slate-700"}
            >
              {formatMoney(p.d.value, p.d.currency)}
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
          className="fill-slate-500"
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
    <div className="flex justify-between gap-4 border-b border-slate-200 py-2.5 text-sm text-slate-600">
      <span>{label}</span>
      <span className="shrink-0 font-semibold tabular-nums text-slate-900">{value}</span>
    </div>
  );
}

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
}) {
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
  const money = (n: number | null) => (n === null ? "—" : formatMoney(n, currency));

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

  return (
    <div className="space-y-5">
      {/* UNE ligne repliée plutôt que cinq bandeaux. Le détail de ce choix est
          dans `HubNoticeStack` : ce qui se replie est l'EXPLICATION, jamais le
          fait qu'un avertissement s'applique. */}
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
                  ? ` — ${formatMoney(disputedTotal, currency)} à risque`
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
                <ul className="mt-1 space-y-0.5">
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

      {/* ── RANG 1 · Le verdict ────────────────────────────────────────────
          Un seul chiffre domine. Revenu et coût le flanquent en plus petit :
          ils l'EXPLIQUENT, ils ne le concurrencent pas. */}
      <Card className="overflow-hidden p-0">
        <div className="grid grid-cols-1 divide-y divide-slate-100 sm:grid-cols-2 sm:divide-x sm:divide-y-0 lg:grid-cols-3">
          <div className="flex flex-col gap-1.5 p-6 sm:col-span-2 lg:col-span-1 lg:px-8 lg:py-7">
            <div className="flex items-center gap-2 text-sm text-slate-600">
              <ColLabel label="Marge nette" info={EXPLAIN.margeNette} />
              <DeltaBadge delta={deltaOf(cur.marge, prev.marge)} />
            </div>
            <div
              className={cn(
                "text-4xl font-semibold tabular-nums tracking-tight lg:text-5xl",
                (cur.marge ?? 0) < 0 ? "text-red-700" : "text-emerald-700",
              )}
            >
              {cur.marge === null ? "—" : formatMoney(cur.marge, currency)}
            </div>
            <p className="text-sm text-slate-500">encaissé − payé aux créateurs</p>
          </div>
          <div className="flex flex-col gap-2 p-6 lg:px-8 lg:py-7">
            <div className="flex items-center gap-2 text-sm text-slate-600">
              <ColLabel label="Revenu net" info={EXPLAIN.revenuNet} />
              <DeltaBadge delta={deltaOf(cur.net, prev.net)} />
            </div>
            <div className="text-3xl font-semibold tabular-nums tracking-tight text-slate-900">
              {cur.net === null ? "—" : formatMoney(cur.net, currency)}
            </div>
            {origine ? <RevenuOrigine origine={origine} currency={currency} /> : null}
          </div>
          <div className="flex flex-col gap-1.5 p-6 lg:px-8 lg:py-7">
            <div className="flex items-center gap-2 text-sm text-slate-600">
              Coût créateurs
              {/* Un coût qui MONTE n'est pas une bonne nouvelle : on inverse le
                  sens de lecture plutôt que de peindre une hausse en vert. */}
              <DeltaBadge
                delta={deltaOf(cur.costAll?.value ?? null, prev.costAll?.value ?? null)}
                invert
              />
            </div>
            <div className="text-3xl font-semibold tabular-nums tracking-tight text-slate-900">
              {cur.costAll === null ? "—" : formatMoney(cur.costAll.value, cur.costAll.currency)}
            </div>
            <p className="text-sm text-slate-500">vidéos publiées sur la période</p>
            {/* Le coût est rangé au jour de PUBLICATION : tant que les vidéos de
                la période n'ont pas leurs 30 jours, CPM et bonus le font encore
                monter. Sans le dire, une marge provisoire se lit définitive. */}
            {coutOuvert ? (
              <span className="mt-2 self-start rounded-full bg-amber-100 px-2.5 py-1 text-[13px] text-amber-800">
                encore ouvert jusqu&apos;au {jourCourt(coutOuvert)}
              </span>
            ) : null}
          </div>
        </div>
      </Card>

      {/* ── RANG 2 · Ce que rapporte un client ─────────────────────────────
          Sur 4 semaines au moins, la cohorte et non l'encaissé de la période :
          le revenu d'une semaine est aux deux tiers fait de renouvellements de
          clients acquis avant, et le coût d'une semaine paie des clients qui
          arrivent la semaine suivante. */}
      <Card className="overflow-hidden p-0">
        <div className="flex flex-wrap items-center justify-between gap-3 px-6 pt-6 lg:px-8">
          <h2 className="text-lg font-semibold text-slate-900">
            <ColLabel label="Ce que rapporte un client" info={EXPLAIN.valeurClient} />
          </h2>
          {unitWindow ? (
            <span className="whitespace-nowrap rounded-full bg-slate-100 px-3.5 py-1.5 text-[13px] text-slate-600 sm:text-sm">
              {unitJours === 28
                ? dataRange !== null && unitWindow.to === dataRange.last
                  ? "4 dernières semaines"
                  : "4 semaines"
                : `${formatNumber(unitJours)} jours`}
              {" · "}
              {plageCourte(unitWindow)}
            </span>
          ) : null}
        </div>
        <div className="grid gap-8 px-6 py-6 lg:grid-cols-[minmax(0,4fr)_minmax(0,7fr)] lg:gap-12 lg:px-8 lg:py-7">
          <div className="flex flex-col gap-2 lg:border-r lg:border-slate-100 lg:pr-8">
            <div className="text-sm text-slate-600">
              <ColLabel
                label={
                  valeur.projetee
                    ? "Retour sur acquisition, projeté"
                    : "Retour sur acquisition, encaissé"
                }
                info={EXPLAIN.retourAcquisition}
              />
            </div>
            <div
              className={cn(
                "text-6xl font-semibold leading-none tabular-nums tracking-tight xl:text-[88px]",
                retour !== null && retour < 1 ? "text-red-700" : "text-slate-900",
              )}
            >
              {fois(retour)}
            </div>
            <p className="mt-3 text-[15px] text-slate-600">
              {valeur.projetee
                ? `${fois(valeur.retourEncaisse)} encaissé à ce jour`
                : unitCohort === undefined
                  ? "lecture de la cohorte…"
                  : unitCohort !== null && valeur.retourEncaisse !== null
                    ? `projection dès ${formatNumber(MIN_RESOLVED_DUE)} échéances tranchées (${formatNumber(unitCohort.resolvedDueCount)} à ce jour)`
                    : null}
            </p>
          </div>
          <div className="flex min-w-0 flex-col gap-6">
            <div className="grid grid-cols-2 gap-x-3 gap-y-5 sm:flex sm:items-stretch sm:gap-3">
              <Terme
                label="Valeur d'un client"
                value={money(valeur.valeur)}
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
                value={convertedValue(unit.acquisition)}
                hint={
                  unit.viewsPer !== null
                    ? `${formatNumber(unit.viewsPer)} vues promo par client`
                    : null
                }
              />
              <Op>=</Op>
              <Terme
                label="Marge par client"
                value={money(valeur.margeParClient)}
                accent
                negatif={valeur.margeParClient !== null && valeur.margeParClient < 0}
              />
            </div>
            {tendance.length > 1 ? (
              <figure className="m-0 flex flex-col gap-2">
                <figcaption className="text-sm text-slate-600">
                  Coût d&apos;acquisition sur{" "}
                  {unitJours === 28
                    ? "4 semaines glissantes"
                    : `${formatNumber(unitJours)} jours glissants`}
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
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-6 py-3.5 lg:px-8">
          {/* Garde-fou en écart : la raison des tirets est écrite LÀ où ils
              sont, à la place du diviseur qu'on n'utilise pas. */}
          <span className="text-sm text-slate-500">
            {dashboardWhopViolation
              ? "masqués : PostHog et Whop ne comptent pas les mêmes nouveaux clients"
              : unit.clients !== null
                ? joinHint([
                    `÷ ${formatNumber(unit.clients)} nouveaux clients`,
                    valeur.abonnements !== null
                      ? `${formatNumber(valeur.abonnements)} abonnements`
                      : null,
                  ])
                : null}
          </span>
          <button
            type="button"
            onClick={() => setCalculOuvert((o) => !o)}
            aria-expanded={calculOuvert}
            className="text-sm font-medium text-primary hover:text-primary/80"
          >
            {calculOuvert ? "Masquer le calcul ˄" : "Voir le calcul ›"}
          </button>
        </div>
        {calculOuvert && unitWindow ? (
          <div className="grid gap-8 border-t border-slate-100 bg-slate-50 px-6 py-7 lg:grid-cols-2 lg:gap-12 lg:px-8">
            <div className="flex flex-col">
              <h3 className="mb-3 text-[15px] font-semibold text-slate-900">
                Le calcul, {plageCourte(unitWindow)}
              </h3>
              <LigneCalcul
                label="Payé aux créateurs pour les vidéos promo publiées"
                value={convertedValue(unit.acquisitionTotal)}
              />
              <LigneCalcul
                label="Nouveaux clients, jamais payé avant"
                value={dash(unit.clients)}
              />
              <LigneCalcul
                label="Abonnements pris, anciens clients revenus compris"
                value={dash(valeur.abonnements)}
              />
              <LigneCalcul
                label="Encaissé à ce jour sur ces abonnements"
                value={money(valeur.encaisse)}
              />
              <LigneCalcul
                label={
                  valeur.tauxRenouvellement !== null
                    ? `Projeté, ${formatNumber(Math.round(valeur.tauxRenouvellement * 100))} % de renouvellement`
                    : "Projeté"
                }
                value={money(valeur.projete)}
              />
              {fullDiffere ? (
                <LigneCalcul
                  label="Coût complet par client, warmup compris"
                  value={convertedValue(unit.fullEngine)}
                />
              ) : null}
              {unitOuvert ? (
                <p className="mt-3.5 text-sm leading-relaxed text-slate-600">
                  {/* Une seule chaîne : entre une expression et le texte qui la
                      suit, le compilateur mangeait l'espace (« 11 nov.coûtent »). */}
                  {`Les vidéos publiées depuis le ${jourCourt(unitWindow.from)} coûtent encore (CPM, bonus) jusqu'à leurs 30 jours : ce coût d'acquisition se fige le ${finDePhrase(jourCourt(unitOuvert))}`}
                </p>
              ) : null}
              {(() => {
                const notes = joinHint([
                  enLitige > 0
                    ? `${formatNumber(enLitige)} abonnement(s) dont tout l'argent est en litige, hors de l'encaissé`
                    : null,
                  conversionNote(unit.acquisitionTotal),
                  rateNote(fxCtx),
                ]);
                return notes !== "" ? (
                  <p className="mt-2 text-[13px] text-slate-500">{notes}</p>
                ) : null;
              })()}
            </div>
            <div className="flex flex-col gap-2.5">
              <h3 className="text-[15px] font-semibold text-slate-900">
                {unitJours === 28
                  ? "Pourquoi 4 semaines et pas 7 jours"
                  : "Pourquoi pas semaine par semaine"}
              </h3>
              <p className="text-sm leading-relaxed text-slate-600">
                Une vidéo coûte le jour où elle sort, ses clients paient les jours
                suivants. Mesuré semaine par semaine, le coût d&apos;acquisition
                saute sans que rien ne change :
              </p>
              <div className="grid grid-cols-[8.25rem_minmax(0,1fr)_4.5rem] items-center gap-x-3 gap-y-2 text-[13px] tabular-nums text-slate-600">
                {semaines.map((w, i) => (
                  <Fragment key={w.to}>
                    <span>{plageCourte(w)}</span>
                    <div
                      className={cn(
                        "h-2.5 rounded-full",
                        i === semaines.length - 1 ? "bg-slate-400" : "bg-slate-300",
                      )}
                      style={{
                        width:
                          w.acquisition && maxSemaine > 0
                            ? `${Math.max(2, (w.acquisition.value / maxSemaine) * 100)}%`
                            : "0%",
                      }}
                    />
                    <span className="text-right">{convertedValue(w.acquisition)}</span>
                  </Fragment>
                ))}
              </div>
            </div>
          </div>
        ) : null}
      </Card>

      {/* ── RANG 3 · L'entonnoir ────────────────────────────────────────────
          Visiteurs → inscrits → checkouts → nouveaux clients est un
          ENCHAÎNEMENT : chaque taux de passage dit en un coup d'œil où ça fuit. */}
      <Card>
        <CardContent className="space-y-6 p-6">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-lg font-semibold text-slate-900">Du visiteur au client</h2>
            <p className="text-sm text-slate-500">
              {joinHint([
                cur.viewsPer !== null
                  ? `1 client pour ${formatViews(cur.viewsPer)} vues promo`
                  : null,
                "RPM détaillé plus bas",
              ])}
            </p>
          </div>
          <div className="grid grid-cols-2 gap-6 sm:grid-cols-4">
            {funnelSteps.map((st) => (
              <div key={st.key} className="flex min-w-0 flex-col gap-2.5">
                <span className="text-2xl font-semibold tabular-nums tracking-tight text-slate-900">
                  {dash(st.value)}
                  {st.rate !== null ? (
                    <span className="ml-1.5 text-[13px] font-normal text-slate-400">
                      {formatNumber(st.rate)} %
                    </span>
                  ) : null}
                </span>
                <span
                  className={cn(
                    "h-2 rounded",
                    st.key === "clients" ? "bg-emerald-600" : "bg-primary/80",
                  )}
                  style={{ width: `${st.width}%` }}
                />
                <span className="text-sm text-slate-600">
                  <ColLabel label={st.label} info={st.info} />
                  {st.key === "clients" &&
                  abonnementsWin !== null &&
                  abonnementsWin !== nouveauxClients ? (
                    <span className="whitespace-nowrap">
                      {` · ${formatNumber(abonnementsWin)} abonnements`}
                    </span>
                  ) : null}
                </span>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* RPM promo — revenu, coût et écart pour 1 000 vues promo. */}
      <PromoRpmCard
        revenue={revenue}
        attribution={attribution}
        viewCounters={viewCounters}
      />

      {/* Détail par jour — la lecture du matin. */}
      <Card>
        <CardContent className="space-y-3 p-4">
          <HubCardHeader
            title="Détail par jour"
            subtitle="Une ligne par jour, du plus récent au plus ancien. Le pic du 27/07 saute aux yeux ici."
            info={EXPLAIN.detailParJour}
          />
          {dailyRows.length === 0 ? (
            <p className="text-sm text-slate-400">
              — en attente de la synchro PostHog.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Jour</TableHead>
                    <TableHead className="text-right">Visiteurs</TableHead>
                    <TableHead className="text-right">Inscriptions</TableHead>
                    <TableHead className="text-right">Checkouts ouverts</TableHead>
                    <TableHead className="text-right">Nouveaux clients</TableHead>
                    <TableHead className="text-right">Renouvellements</TableHead>
                    <TableHead className="text-right">Échecs</TableHead>
                    <TableHead className="text-right">Revenu net</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {dailyRows.map((d) => {
                    const net = netByDay.get(parisDayKey(d.ts));
                    const failed = failedByDay.get(parisDayKey(d.ts)) ?? 0;
                    const jour = parisDayKey(d.ts);
                    const estOuvert = ouvert === jour;
                    return (
                      <Fragment key={d.ts}>
                      <TableRow
                        className="cursor-pointer hover:bg-slate-50"
                        onClick={() => setOuvert(estOuvert ? null : jour)}
                      >
                        <TableCell className="text-xs tabular-nums text-slate-600">
                          <span className="mr-1 inline-block w-3 text-slate-300">
                            {estOuvert ? "▾" : "▸"}
                          </span>
                          {parisShortDate(d.ts)}
                        </TableCell>
                        <TableCell className="text-right text-xs tabular-nums">
                          {formatNumber(d.visitors)}
                        </TableCell>
                        <TableCell className="text-right text-xs tabular-nums">
                          {formatNumber(d.signups)}
                        </TableCell>
                        <TableCell className="text-right text-xs tabular-nums">
                          {formatNumber(d.checkouts)}
                        </TableCell>
                        <TableCell className="text-right text-xs tabular-nums">
                          {formatNumber(clientsByDay.get(parisDayKey(d.ts)) ?? 0)}
                        </TableCell>
                        {/* Renouvellements : un jour peut n'avoir AUCUN nouveau client
                            et rapporter quand même — sans cette colonne, « 0 » se lit
                            comme une journée morte alors que le revenu est là. */}
                        <TableCell className="text-right text-xs tabular-nums">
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
                                  <span className="font-medium text-emerald-700">
                                    {formatNumber(ren)}
                                  </span>
                                ) : (
                                  <span className="text-slate-300">0</span>
                                )}
                                {ecart !== 0 ? (
                                  <span
                                    className="ml-1 cursor-help font-medium text-amber-700"
                                    title={`${formatNumber(abos)} nouvel(s) abonnement(s) + ${formatNumber(ren)} renouvellement(s) = ${formatNumber(abos + ren)}, pour ${formatNumber(pay as number)} paiement(s) composant le revenu net. Écart de ${formatNumber(Math.abs(ecart))} : un paiement est compté dans les deux colonnes (renouvellement qui est aussi le premier encaissement de son abonnement).${abos !== nouveaux ? ` La colonne affiche ${formatNumber(nouveaux)} client(s) : ${formatNumber(abos - nouveaux)} abonnement(s) de plus que de personnes ce jour-là.` : ""}`}
                                  >
                                    ⚠
                                  </span>
                                ) : null}
                              </>
                            );
                          })()}
                        </TableCell>
                        <TableCell className="text-right text-xs tabular-nums">
                          {failed > 0 ? (
                            <span className="font-medium text-red-600">
                              {formatNumber(failed)}
                            </span>
                          ) : (
                            <span className="text-slate-300">0</span>
                          )}
                        </TableCell>
                        <TableCell className="text-right text-xs tabular-nums font-medium">
                          {net === undefined ? "—" : formatMoney(net, currency)}
                        </TableCell>
                      </TableRow>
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
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

/** Une cellule de sous-ligne : « — » quand la valeur n'est pas mesurable. */
function SubCell({ value, format }: { value: number | null; format?: (n: number) => string }) {
  return (
    <TableCell className="text-right text-xs tabular-nums text-slate-500">
      {value === null ? (
        <span className="text-slate-300">—</span>
      ) : (
        (format ?? formatNumber)(value)
      )}
    </TableCell>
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
  if (detail === undefined) {
    return (
      <TableRow className="bg-slate-50/60">
        <TableCell colSpan={8} className="py-3 text-xs text-slate-400">
          — chargement du détail…
        </TableCell>
      </TableRow>
    );
  }
  const d = buildDayDetail({ day: jour, ...detail });
  if (d.isEmpty) {
    return (
      <TableRow className="bg-slate-50/60">
        <TableCell colSpan={8} className="py-3 text-xs text-slate-400">
          Aucune décomposition pour cette journée.
        </TableCell>
      </TableRow>
    );
  }
  // La devise vient du DÉTAIL lui-même : ses montants y sont ramenés par le
  // serveur (convex/dayDetail), au même référentiel que la colonne « Revenu net ».
  const money = (n: number) => formatMoney(n, detail.currency ?? undefined);
  const notice = d.currencyNotice;
  const groupe = (titre: string) => (
    <TableRow className="bg-slate-50/60">
      <TableCell
        colSpan={8}
        className="pb-1 pt-3 text-[10px] font-medium uppercase tracking-wide text-slate-400"
      >
        {titre}
      </TableCell>
    </TableRow>
  );
  const ligne = (r: ReturnType<typeof buildDayDetail>["countries"][number], k: string) => (
    <TableRow key={k} className="bg-slate-50/60">
      {/* `r.label` est DÉJÀ humanisé pour les groupes pays (cf lib/day-detail) :
          le rendu ne décide plus de traduire ou non. Il le décidait en reniflant
          un préfixe de clé React, ce qui est devenu faux le jour où la requête
          est passée du nom anglais au code ISO. */}
      <TableCell className="py-1.5 pl-8 text-xs text-slate-600">{r.label}</TableCell>
      <SubCell value={r.visitors} />
      <SubCell value={r.signups} />
      <SubCell value={r.checkouts} />
      <SubCell value={r.clients} />
      <SubCell value={r.renewals} />
      <SubCell value={r.failures} />
      <SubCell value={r.net} format={money} />
    </TableRow>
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
        <TableRow className="bg-slate-50/60">
          <TableCell colSpan={8} className="pb-2 pl-8 text-xs text-slate-400">
            Deux pays, deux sources, deux populations — d&apos;où deux groupes et
            non des colonnes de plus. Le <strong>pays de connexion</strong> vient
            de l&apos;adresse IP (PostHog) et ne couvre que le trafic : les étapes
            émises côté serveur en sont exclues, faute d&apos;IP visiteur. Le{" "}
            <strong>pays de facturation</strong> vient de l&apos;adresse que Whop
            collecte pour la TVA et ne couvre que l&apos;argent. Les deux lignes
            « France » ne désignent pas les mêmes personnes : leurs chiffres ne se
            divisent pas entre eux.
          </TableCell>
        </TableRow>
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
            <TableRow key={`v:${r.label}`} className="bg-slate-50/60">
              <TableCell className="py-1.5 pl-8 text-xs text-slate-600">
                {r.label}
              </TableCell>
              <TableCell colSpan={6} />
              <TableCell
                className={`text-right text-xs tabular-nums ${
                  r.net !== null && r.net < 0 ? "text-rose-600" : "text-slate-500"
                }`}
              >
                {r.net === null ? <span className="text-slate-300">—</span> : money(r.net)}
              </TableCell>
            </TableRow>
          ))}
        </>
      ) : null}
      {/* Devises de la journée : montants ramenés au taux du projet, ou non
          additionnables (tirets), ou remboursement d'une devise exclue. */}
      {notice ? (
        <TableRow className="bg-slate-50/60">
          <TableCell colSpan={8} className="space-y-1 whitespace-normal pb-1 pl-8 pt-2">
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
          </TableCell>
        </TableRow>
      ) : null}
      <TableRow className="bg-slate-50/60">
        <TableCell colSpan={8} className="pb-3 pl-8 text-xs text-slate-400">
          Visiteurs et inscriptions : relevé PostHog du {visitorsThrough} · ventes
          et revenu : Whop, synchronisé toutes les heures.
        </TableCell>
      </TableRow>
    </>
  );
}
