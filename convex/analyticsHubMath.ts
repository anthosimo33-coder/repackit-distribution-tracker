/**
 * Math PURE du hub Analytics — funnel, deltas, conversions, rétention, éco
 * unitaire, et LE garde-fou statistique commun.
 *
 * Ce module ne connaît ni Convex ni React : il transforme des agrégats déjà
 * calculés (cache PostHog + queries Jarvia) en chiffres d'affichage.
 *
 * Déplacé de `lib/analytics-hub.ts` (qui le ré-exporte, rien ne change pour
 * l'écran) pour que les outils MCP (convex/mcpTools.ts) composent les MÊMES
 * contrôles et les mêmes taux que les onglets : le runtime Convex n'importe
 * rien hors de `convex/` (règle A6). Un seul exemplaire, donc aucune réplique.
 *
 * Convention de null : `null` = « non calculable » (effectif nul, division par
 * zéro, event pas encore émis). L'UI doit afficher « — », JAMAIS 0 — un zéro
 * inventé se lit comme une mesure et ment.
 */

import { ecartDashboardWhop } from "./unitEconomics";

/**
 * Effectif minimal sous lequel une comparaison n'est PAS concluante. À faible
 * volume une différence est du bruit : sous ce seuil l'UI grise la barre et
 * affiche un badge d'avertissement (garde-fou non négociable du chantier).
 */
export const MIN_SAMPLE_SIZE = 30;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Arrondi d'un pourcentage à 1 décimale (les taux du hub sont en %). */
function roundPct(n: number): number {
  return Math.round(n * 10) / 10;
}

/** true si l'effectif autorise une lecture ; false = à signaler non concluant. */
export function isConclusive(n: number): boolean {
  return n >= MIN_SAMPLE_SIZE;
}

// ─── Jour « métier » Europe/Paris (source unique courbe ⇄ tableau) ───────────

/**
 * Le hub raisonne en jours EUROPE/PARIS : la série PostHog est bucketisée Paris
 * (toStartOfDay …, 'Europe/Paris') et le net Whop est joint par jour Paris. Toute
 * étiquette de date DOIT donc ancrer le fuseau explicitement — sinon un même
 * timestamp de bucket tombe la VEILLE lu dans le fuseau du navigateur (l'instant
 * « minuit Paris » est encore la veille en UTC/aux Amériques). C'est le bug qui
 * décalait la courbe d'un jour par rapport au tableau : la courbe formatait en
 * fuseau LOCAL, le tableau en Paris. Ces deux fonctions sont la SOURCE UNIQUE
 * partagée par la courbe (HubTrendChart) et le tableau « Détail par jour ».
 */

/** Jour Europe/Paris d'un ts (ms) → "YYYY-MM-DD" (clé de jointure, tri). */
import { parisDayKey } from "./viewsDaily";
export { parisDayKey };

/**
 * Étiquette d'axe/infobulle : jour Europe/Paris d'un ts → "28 juil.". Ancrée
 * Europe/Paris (jamais le fuseau du navigateur) pour coïncider AU JOUR PRÈS avec
 * le tableau, quel que soit le fuseau du lecteur.
 */
export function parisShortDate(ts: number): string {
  return new Date(ts).toLocaleDateString("fr-FR", {
    day: "numeric",
    month: "short",
    timeZone: "Europe/Paris",
  });
}

/** Déplacé dans convex/analyticsDates.ts (partagé avec les outils MCP). */
export { daysUntil } from "./analyticsDates";

// ─── Funnel ──────────────────────────────────────────────────────────────────

export interface FunnelStepInput {
  key: string;
  label: string;
  /** Effectif ARRIVÉ à cette étape. */
  count: number;
}

export interface FunnelStep extends FunnelStepInput {
  /** % des entrants (étape 1) encore présents ici. null si étape 1 vide. */
  shareOfStart: number | null;
  /** % PERDU depuis l'étape précédente. null à l'étape 1. */
  dropPct: number | null;
  /** Effectif perdu depuis l'étape précédente. null à l'étape 1. */
  droppedCount: number | null;
  /** Effectif suffisant pour conclure sur CETTE étape. */
  conclusive: boolean;
}

/**
 * Décore les étapes d'un funnel : part des entrants, perte vs étape précédente,
 * verdict d'effectif. Les counts ne sont PAS re-triés ni forcés décroissants —
 * un funnel non monotone (données incohérentes) doit rester visible tel quel
 * plutôt que d'être maquillé.
 */
export function buildFunnel(steps: FunnelStepInput[]): FunnelStep[] {
  const start = steps[0]?.count ?? 0;
  return steps.map((s, i) => {
    const prev = i === 0 ? null : steps[i - 1].count;
    const dropped = prev === null ? null : Math.max(0, prev - s.count);
    return {
      ...s,
      shareOfStart: start > 0 ? roundPct((s.count / start) * 100) : null,
      droppedCount: dropped,
      dropPct:
        prev === null || prev <= 0 || dropped === null
          ? null
          : roundPct((dropped / prev) * 100),
      conclusive: isConclusive(s.count),
    };
  });
}

// ─── Cohérence des funnels (garde A6, sans FORCER la monotonie) ───────────────

export interface MonotonicityReport {
  monotone: boolean;
  /** Étapes dont le compte DÉPASSE l'étape précédente (rupture de monotonie). */
  breaks: {
    key: string;
    count: number;
    prevKey: string;
    prevCount: number;
    excess: number;
  }[];
}

/**
 * Repère les ruptures de monotonie d'un funnel (étape > étape précédente). Deux
 * usages OPPOSÉS — on ne force JAMAIS la monotonie, on la CONTRÔLE :
 *  - tunnel SÉQUENTIEL : `monotone` DOIT être true (sinon bug de calcul) ;
 *  - atteinte BRUTE : les ruptures sont ATTENDUES et porteuses de sens (ex.
 *    paywall > inscription = visiteurs anonymes voyant l'offre) → info, jamais
 *    masquée sous un compte raboté.
 */
export function checkMonotonicity(steps: FunnelStepInput[]): MonotonicityReport {
  const breaks: MonotonicityReport["breaks"] = [];
  for (let i = 1; i < steps.length; i++) {
    const prev = steps[i - 1];
    const cur = steps[i];
    if (cur.count > prev.count) {
      breaks.push({
        key: cur.key,
        count: cur.count,
        prevKey: prev.key,
        prevCount: prev.count,
        excess: cur.count - prev.count,
      });
    }
  }
  return { monotone: breaks.length === 0, breaks };
}

export type CoherenceStatus = "ok" | "info" | "violation";

/** Un contrôle de cohérence (spine réutilisée par la carte Fiabilité, phase C). */
export interface CoherenceCheck {
  key: string;
  label: string;
  status: CoherenceStatus;
  /** Détail chiffré, ou "" si rien à signaler. */
  detail: string;
}

function describeBreaks(r: MonotonicityReport): string {
  return r.breaks
    .map((b) => `${b.key} dépasse ${b.prevKey} de ${b.excess}`)
    .join(" ; ");
}

/**
 * Contrôles de cohérence des DEUX vues de funnel. Le séquentiel monotone est une
 * garantie (violation = bug) ; la non-monotonie de l'atteinte brute est signalée
 * en info (elle documente les anonymes), pas corrigée.
 */
export function funnelCoherenceChecks(
  sequential: FunnelStepInput[],
  reach: FunnelStepInput[],
): CoherenceCheck[] {
  const checks: CoherenceCheck[] = [];
  const seq = checkMonotonicity(sequential);
  checks.push({
    key: "funnel_sequential_monotone",
    label: "Tunnel séquentiel monotone",
    status: seq.monotone ? "ok" : "violation",
    detail: seq.monotone ? "" : describeBreaks(seq),
  });
  const reachReport = checkMonotonicity(reach);
  if (reachReport.breaks.length > 0) {
    checks.push({
      key: "funnel_reach_nonmonotone",
      label: "Atteinte brute non monotone (attendu)",
      status: "info",
      detail: describeBreaks(reachReport),
    });
  }
  return checks;
}

/** Entrées des contrôles de cohérence globaux (spine Fiabilité, phase C). */
export interface CoherenceInputs {
  sequentialSteps: FunnelStepInput[];
  reachSteps: FunnelStepInput[];
  /** Nb de devises encaissées (>1 ⇒ jamais sommées). */
  currencyCount: number;
  /** Nouveaux abonnés au bout du tunnel séquentiel. */
  dashboardClients: number | null;
  /**
   * Nouveaux abonnés PostHog (personnes, HORS renouvellements) : le côté PostHog
   * du contrôle « Clients dashboard vs Whop ». Absent ⇒ contrôle en attente.
   */
  posthogNewClients?: number | null;
  /**
   * Ce qui sépare la Σ des nouveaux clients/jour (`dailyClientsSum`) de
   * `posthogNewClients` : une personne compte une fois PAR JOUR où elle émet.
   * Σ attendue = posthogNewClients + extraDays. Absent ⇒ comparaison au total.
   */
  posthogNewClientsDays?: {
    extraDays: number;
    multiDayPersons: number;
    /** Personnes vues plusieurs jours sur UN SEUL abonnement (membership_id). */
    multiDayOneMembership: number;
  };
  /**
   * Membres payants Whop COMPARABLES : ancrés sur la MÊME fenêtre que le cache
   * PostHog (paiement ≤ dernière synchro) et hors memberships antérieurs à
   * l'instrumentation → un écart n'est plus de la latence de cron ni un artefact.
   *
   * C'est un compte d'ABONNEMENTS. Il n'est JAMAIS comparé à PostHog (voir
   * `whopClients`) : il ne sert qu'à dire, dans le détail, combien d'abonnements
   * portent les personnes comparées.
   */
  whopMembers: number | null;
  /**
   * Le MÊME ensemble que `whopMembers`, compté en PERSONNES (`whopUserId`
   * distincts). C'est L'UNITÉ DE RÉFÉRENCE du hub, et la seule que PostHog
   * sache produire : PostHog ne compte que des `person_id`, jamais des
   * abonnements.
   *
   * Mesuré en prod le 2026-08-29 : 153 abonnements pour 144 personnes. Comparer
   * les 144 personnes de PostHog aux 153 abonnements de Whop affichait « écart
   * 9, 5,9 % » et suspendait « Clients payants » en permanence, alors que
   * l'écart réel était NUL — les 9 étaient les 9 abonnements en double (8
   * personnes en ont 2, une en a 3).
   */
  whopClients: number | null;
  /**
   * Clients acquis (PERSONNES), sans borne de fenêtre : la référence des cartes
   * d'éco unitaire. `whopClients` sert au recoupement avec PostHog, celui-ci
   * sert à diviser des coûts — deux usages, deux fenêtres, une seule unité.
   */
  whopClientsTotal?: number | null;
  /** Les abonnements correspondants (contexte du dénominateur, jamais diviseur). */
  whopMembersTotal?: number | null;
  /**
   * Décomposition de l'écart PostHog↔Whop sur TOUTE la fenêtre — ce qui permet
   * d'alerter sur l'INEXPLIQUÉ plutôt que sur l'écart brut.
   *
   * Absent (cache pas encore alimenté) ⇒ on retombe sur l'écart brut : le
   * contrôle ne se tait jamais faute de données, il explique quand il peut.
   */
  windowReconciliation?: {
    /** Personnes ayant émis l'event sans jamais encaisser (remboursé, en
     *  attente). Côté PostHog seulement → poussent l'écart vers le HAUT. */
    ghostClients: number;
    /** Personnes ayant encaissé sans jamais émettre d'event. Côté Whop
     *  seulement → poussent vers le BAS. */
    missingEvents: number;
    /**
     * Events sans `membership_id` ANTÉRIEURS à la rupture de série. Ces
     * personnes peuvent avoir payé ou non : inclassables. Ce n'est donc PAS un
     * terme de l'écart mais une BANDE D'INCERTITUDE — et un bucket CLOS, qui
     * sortira tout seul de la fenêtre de 90 jours. Le contrôle se resserre donc
     * avec le temps au lieu de devenir bruyant.
     */
    unlinkedBeforeBreak: number;
    /**
     * Le même défaut APRÈS la rupture. Zéro au moment où ce contrôle est écrit :
     * toute apparition est une RÉGRESSION D'INSTRUMENTATION et alerte seule,
     * quel que soit le reste. C'est le vrai apport du calibrage.
     */
    unlinkedAfterBreak: number;
    /** Date de la rupture, écrite dans le détail (ex. « 28/07/2026 01:09 UTC »). */
    breakLabel: string;
  };
  /**
   * Dénominateur RÉELLEMENT passé aux trois cartes (coût d'acquisition, coût
   * complet du moteur, revenu net par client). On ne recalcule pas ce que
   * l'écran devrait afficher : on lui demande ce qu'il affiche, et on le
   * compare. C'est la seule façon d'attraper un écran qui divise par autre
   * chose que la référence — le défaut vécu : « Clients payants » suspendu par
   * le garde-fou pendant que les trois cartes juste au-dessus divisaient
   * toujours par 154. null ⇒ rien n'est divisé (aucun coût disponible).
   */
  unitCostDenominator?: number | null;
  /** Memberships exclus car antérieurs à l'instrumentation (cause explicable). */
  whopExcludedPre?: number;
  /** Memberships exclus car postérieurs au dernier cron (latence, pas incohérence). */
  whopExcludedAfter?: number;
  /** Σ des clients quotidiens (uniq/jour) — contrôle « ne dépasse pas le total ». */
  dailyClientsSum?: number | null;
  /** Σ des inscrits quotidiens (uniq/jour). */
  dailySignupsSum?: number | null;
  /** subs PostHog par jour Paris — contrôle CROISÉ avec Whop (par jour, pas Σ). */
  dailySubs?: { day: string; subs: number }[];
  /** subs PostHog par (jour Paris, membership_id) — réconciliation fine. Absent
   *  (cache pas encore alimenté) → le contrôle retombe sur le brut. */
  subsByMembership?: { day: string; membershipId: string; persons: number }[];
  /** Jour Paris du 1er paiement encaissé par membership Whop. */
  /** `offer` : libellé de l'offre achetée — sert à NOMMER la cause d'un
   *  paiement sans event (cf DailyReconciliation.missingOffers). */
  whopFirstPaidDay?: { membershipId: string; day: string; offer?: string }[];
  /** Nouveaux clients payants Whop par jour Paris — l'autre côté du contrôle croisé. */
  dailyPaidClients?: { day: string; clients: number }[];
  /**
   * Nouveaux ABONNEMENTS par jour. C'est CETTE série que le contrôle croisé
   * doit lire : PostHog émet un `subscription_completed` par ABONNEMENT, et
   * `dailyPaidClients` compte des PERSONNES depuis que le dénominateur du hub a
   * été replié. Comparer les deux faisait sonner l'alerte sur l'écart d'unité —
   * le 2026-09-05, « PostHog 23 vs Whop 19 » était 23 abonnements contre 19
   * personnes, pas une incohérence de données.
   */
  dailyNewMemberships?: { day: string; memberships: number }[];
  // NB : les renouvellements Whop par jour ne sont PLUS une entrée des contrôles.
  // Ils restent dans le payload `coherence` (colonne jumelle de « Nouveaux
  // clients » à l'écran), mais les deux séries croisées ne comptent désormais que
  // des premiers paiements — cf `pushDailyCrossCheck`.
  /** Jour Paris courant — exclu du contrôle croisé (partiel des deux côtés). */
  todayParis?: string;
  /**
   * MONTANT DÛ — total affiché vs somme de ses parts (fixe + CPM + paliers +
   * lignes legacy), sur les mêmes cycles non payés.
   */
  payDue?: {
    displayedTotal: number;
    recomputedTotal: number;
    cycles: number;
    creators: number;
  };
}

// Seuils et DÉCISION du contrôle « Clients dashboard vs Whop » : dans
// convex/unitEconomics.ts, partagés avec l'outil MCP `economie_unitaire` (qui
// doit suspendre les chiffres par client exactement quand l'écran les suspend).
export {
  DASHBOARD_WHOP_TOLERANCE_ABS,
  DASHBOARD_WHOP_TOLERANCE_PCT,
} from "./unitEconomics";

/**
 * Assemble TOUS les contrôles de cohérence du hub. Un écart ne « corrige » rien :
 * il est signalé (info/violation) pour que la carte remplace le chiffre par son
 * état plutôt que d'afficher un nombre douteux.
 */
export function buildCoherenceChecks(i: CoherenceInputs): CoherenceCheck[] {
  const checks = funnelCoherenceChecks(i.sequentialSteps, i.reachSteps);

  // Somme attribuée ≤ total réel : les jours solo forment un sous-ensemble
  // DISJOINT des jours réels → l'attribution ne peut pas dépasser le total.
  checks.push({
    key: "attributed_le_total",
    label: "Somme attribuée ≤ total réel",
    status: "ok",
    detail: "jours solo = sous-ensemble des jours réels (garanti par construction)",
  });

  // Compteurs de vues : payables et promo sont calculés comme SOUS-ENSEMBLES de
  // totales (computeViewCounters) → ne peuvent pas la dépasser. Documenté ici pour
  // que la couverture soit visible.
  checks.push({
    key: "view_counters_subset",
    label: "Vues payables & promo ≤ totales",
    status: "ok",
    detail: "sous-ensembles de totales (garanti par construction)",
  });

  // Montant dû : le total affiché doit égaler la somme de ses parts. Le cas qui
  // motive ce contrôle : un moteur de paie qui dérive de son propre détail
  // (barème édité en place, part fixe lue au mauvais endroit) produit un total
  // que rien ne recoupe. Tolérance au CENTIME — au-delà, c'est un écart de calcul,
  // pas un arrondi.
  if (i.payDue) {
    const { displayedTotal, recomputedTotal, cycles, creators } = i.payDue;
    const diff = Math.round((displayedTotal - recomputedTotal) * 100) / 100;
    const perimetre = `${cycles} cycle${cycles > 1 ? "s" : ""} ouvert${cycles > 1 ? "s" : ""} · ${creators} créatrice${creators > 1 ? "s" : ""}`;
    checks.push({
      key: "pay_due_matches_parts",
      label: "Montant dû = somme des cycles calculés",
      status: Math.abs(diff) > 0.01 ? "violation" : "ok",
      detail:
        Math.abs(diff) > 0.01
          ? `écart de ${diff.toFixed(2)} entre le total affiché (${displayedTotal.toFixed(2)}) et la somme de ses parts (${recomputedTotal.toFixed(2)}) — ${perimetre}`
          : `${displayedTotal.toFixed(2)} recoupé part par part — ${perimetre}`,
    });
  }

  // Aucune addition inter-devises (on ne somme jamais ; info si multi-devise).
  checks.push({
    key: "no_cross_currency",
    label: "Aucune addition inter-devises",
    status: i.currencyCount > 1 ? "info" : "ok",
    detail:
      i.currencyCount > 1
        ? `${i.currencyCount} devises — affichées séparément, jamais sommées`
        : "",
  });

  // Clients dashboard vs Whop, sur une base COMPARABLE (même fenêtre, memberships
  // pré-instrumentation exclus) et surtout DANS LA MÊME UNITÉ : des PERSONNES
  // des deux côtés. PostHog ne sait compter que des `person_id` ; lui opposer un
  // compte d'ABONNEMENTS transforme chaque personne à deux abonnements en faux
  // écart, et l'écart ne peut alors que croître avec le volume.
  //
  // Côté PostHog : les personnes ayant émis un subscription_completed HORS
  // renouvellement (`posthogNewClients`), pas une étape du funnel. L'atteinte
  // brute comme le séquentiel comptent les renouvellements, dont ceux de
  // clients acquis avant la fenêtre que Whop, lui, exclut — l'écart grossissait
  // alors d'un cycle de facturation à l'autre sans que rien ne dérive.
  //
  // Masquage SEULEMENT si les DEUX seuils sont franchis (% ET absolu) : sur
  // petits nombres, ±1-2 clients ne suspend rien.
  // Le calcul (écart, bande, seuils) : `ecartDashboardWhop`, la fonction que
  // l'outil MCP lit aussi. Ici, seulement ce qui se DIT.
  const ecart = ecartDashboardWhop(i);
  if (ecart !== null) {
    const rec = i.windowReconciliation;
    const {
      posthogClients,
      signed,
      unexplained,
      band,
      diff,
      pct,
      regression,
      masks,
    } = ecart;
    const causes: string[] = [];
    if (rec) {
      if (rec.ghostClients > 0) {
        causes.push(`${rec.ghostClients} sans encaissement`);
      }
      if (rec.missingEvents > 0) {
        causes.push(`${rec.missingEvents} paiement(s) sans event`);
      }
      causes.push(`inexpliqué ${unexplained}`);
      if (band > 0) {
        causes.push(
          `bande ±${band} (events sans membership_id antérieurs au ${rec.breakLabel}, bucket clos)`,
        );
      }
      if (regression) {
        causes.push(
          `RÉGRESSION : ${rec.unlinkedAfterBreak} event(s) sans membership_id APRÈS le ${rec.breakLabel}`,
        );
      }
    }
    if (i.whopMembers !== null && i.whopMembers !== i.whopClients) {
      causes.push(
        `${i.whopMembers} abonnements pour ${i.whopClients} personnes`,
      );
    }
    if (i.whopExcludedPre && i.whopExcludedPre > 0) {
      causes.push(`${i.whopExcludedPre} antérieur(s) à l'instrumentation exclu(s)`);
    }
    if (i.whopExcludedAfter && i.whopExcludedAfter > 0) {
      causes.push(`${i.whopExcludedAfter} après le dernier cron (latence)`);
    }
    const base =
      signed === 0
        ? `écart 0 — ${posthogClients} nouveaux clients (personnes) des deux côtés`
        : `${posthogClients} nouveaux clients (personnes) vs ${i.whopClients} (écart ${Math.abs(signed)}${
            rec ? "" : `, ${pct} %`
          })`;
    checks.push({
      key: "dashboard_vs_whop",
      label: "Clients dashboard vs Whop",
      status: masks ? "violation" : diff === 0 && signed === 0 ? "ok" : "info",
      detail: causes.length > 0 ? `${base} · ${causes.join(" · ")}` : base,
    });
  } else {
    checks.push({
      key: "dashboard_vs_whop",
      label: "Clients dashboard vs Whop",
      status: "info",
      detail: "en attente (PostHog et/ou Whop)",
    });
  }

  // Le DÉNOMINATEUR des trois cartes d'éco unitaire. Il n'avait aucun contrôle :
  // le hub affichait 144 (PostHog), 153 et 154 (Whop) sur le même écran, et
  // divisait par le troisième — celui que rien ne recoupait. On vérifie donc que
  // l'écran divise par la RÉFÉRENCE (clients acquis, en personnes) et pas par un
  // compte d'abonnements qui lui ressemble.
  if (i.whopClientsTotal !== null && i.whopClientsTotal !== undefined) {
    const denom = i.unitCostDenominator;
    const contexte =
      i.whopMembersTotal != null && i.whopMembersTotal !== i.whopClientsTotal
        ? ` (${i.whopMembersTotal} abonnements)`
        : "";
    if (denom === null || denom === undefined) {
      // Cet écran ne divise rien (onglet Fiabilité) : on affiche la RÉFÉRENCE,
      // sans prétendre vérifier un diviseur qu'on n'a pas sous les yeux.
      checks.push({
        key: "unit_cost_denominator",
        label: "Dénominateur des coûts unitaires",
        status: "info",
        detail: `référence : ${i.whopClientsTotal} clients acquis${contexte} — recoupé sur la Vue d'ensemble, où les cartes divisent`,
      });
    } else {
      const aligned = denom === i.whopClientsTotal;
      checks.push({
        key: "unit_cost_denominator",
        label: "Dénominateur des coûts unitaires = clients acquis",
        status: aligned ? "ok" : "violation",
        detail: aligned
          ? `÷ ${denom} clients acquis${contexte}`
          : `les cartes divisent par ${denom}, la référence est ${i.whopClientsTotal} clients acquis${contexte}`,
      });
    }
  }

  // Nouveaux clients PostHog absents du tunnel séquentiel : une étape amont
  // (visite, inscription, paywall, checkout) manque sur la fenêtre. Ce contrôle
  // s'intitulait « subscription_completed compté en double » et opposait
  // l'atteinte brute au séquentiel en accusant la double émission client +
  // serveur — or ce sont des PERSONNES distinctes : une double émission ne peut
  // pas en ajouter une. Relevé du 03/12, brut 1 063 vs séquentiel 865 : 108
  // personnes n'avaient fait que RENOUVELER, 90 nouveaux clients n'avaient pas
  // tout leur parcours tracké (65 sans inscription, 44 sans checkout, 31 sans
  // paywall, 15 sans visite), et la double émission n'y était pour rien.
  const reachClients = stepBy(i.reachSteps, "subscription_completed");
  const seqClients = stepBy(i.sequentialSteps, "subscription_completed");
  const newClients = i.posthogNewClients ?? null;
  if (newClients !== null && seqClients !== null && newClients > seqClients) {
    // Nul depuis que les funnels excluent les renouvellements (03/12) ; reste
    // vrai pour un cache de funnel écrit avant.
    const renewalOnly =
      reachClients !== null && reachClients > newClients ? reachClients - newClients : 0;
    checks.push({
      key: "new_clients_without_full_path",
      label: "Nouveaux clients sans parcours complet",
      status: "info",
      detail:
        `${newClients} nouveaux clients PostHog, ${seqClients} au bout du tunnel séquentiel : ` +
        `${newClients - seqClients} sans parcours complet sur la fenêtre (visite, inscription, paywall ou checkout absent)` +
        (renewalOnly > 0
          ? ` · l'atteinte brute (${reachClients}) compte en plus ${renewalOnly} personne(s) qui n'ont fait que renouveler`
          : ""),
    });
  }

  // Σ des nouveaux clients/jour : la série compte une personne UNE FOIS PAR
  // JOUR où elle émet. Elle se comparait à l'atteinte brute, renouvellements
  // compris — une autre population. Elle se compare désormais à ce qu'elle
  // doit valoir ; au-delà, c'est un double comptage (le défaut qui gonflait 25
  // en 54).
  pushNewClientsDaySumCheck(checks, i.dailyClientsSum, newClients, i.posthogNewClientsDays);
  pushSumCheck(checks, "sum_daily_signups_le_total", "Σ inscrits/jour ≤ total", i.dailySignupsSum, stepBy(i.reachSteps, "signup_completed"));

  // Cohérence CROISÉE PAR JOUR entre deux CARTES qui montrent la même notion
  // (nouveaux abonnés/jour) depuis deux sources : PostHog subs vs Whop clients.
  // Le contrôle par TOTAUX ne voit PAS un écart d'un seul jour (la Σ peut concorder).
  pushDailyCrossCheck(
    checks,
    i.dailySubs,
    // En ABONNEMENTS : même unité que les events PostHog. Repli sur les personnes
    // si la série n'est pas encore servie (déploiement en cours).
    i.dailyNewMemberships
      ? i.dailyNewMemberships.map((d) => ({ day: d.day, clients: d.memberships }))
      : i.dailyPaidClients,
    i.todayParis,
    i.subsByMembership && i.whopFirstPaidDay
      ? reconcileDailyClients(i.subsByMembership, i.whopFirstPaidDay)
      : undefined,
  );

  return checks;
}

/**
 * Écart SIGNIFICATIF entre deux comptes d'un même jour : ≥ 3 en absolu, OU ≥ 2
 * avec forte proportion (petits jours). Un ±2 sur ~13 (bruit
 * checkout↔encaissement) n'alerte pas.
 */
/**
 * PANNE D'INGESTION POSTHOG — 07/09/2026 19:00 UTC → 08/09 09:53 UTC.
 *
 * ⚠️ CES BORNES VIVENT ICI, et l'affichage (HubPrimitives) les importe. Elles
 * étaient d'abord côté composant : le CONTRÔLE DE COHÉRENCE ne pouvait donc pas
 * les connaître, et il criait chaque jour sur un écart dont la cause est
 * documentée dans le bandeau juste au-dessus de lui. Deux blocs de l'écran
 * disaient deux choses de la même journée.
 *
 * Le détail minute par minute (l'îlot de trafic du 08/09 00:00–01:30, la reprise
 * en deux temps) est dans le commentaire de `PosthogOutageNotice`, là où il est
 * rendu.
 */
export const POSTHOG_OUTAGE_START_MS = Date.UTC(2026, 8, 7, 19, 0, 0);
export const POSTHOG_OUTAGE_END_MS = Date.UTC(2026, 8, 8, 9, 53, 0);

/**
 * Les JOURS PARIS que la panne traverse. Le contrôle croisé raisonne en jours
 * Paris ; la panne, elle, est bornée à la minute UTC. On convertit une fois,
 * ici, plutôt que de recopier deux dates en dur — un décalage d'un fuseau aurait
 * excusé le mauvais jour.
 */
export function posthogOutageDays(): ReadonlySet<string> {
  const jours = new Set<string>();
  const UNE_HEURE = 3_600_000;
  for (let t = POSTHOG_OUTAGE_START_MS; t <= POSTHOG_OUTAGE_END_MS; t += UNE_HEURE) {
    jours.add(parisDayKey(t));
  }
  jours.add(parisDayKey(POSTHOG_OUTAGE_END_MS));
  return jours;
}

function significantGap(a: number, b: number): boolean {
  const diff = Math.abs(a - b);
  const rel = Math.max(a, b) > 0 ? diff / Math.max(a, b) : 0;
  return diff >= 2 && (diff >= 3 || rel >= 0.5);
}

/**
 * Décomposition d'UN jour du contrôle croisé — ce que valent les subs PostHog
 * du jour une fois appariées à Whop par `membership_id`.
 *
 * `matched`  : sub dont le membership a son 1er paiement encaissé LE MÊME jour ;
 * `replayed` : sub dont le membership a été encaissé UN AUTRE jour — event
 *              rejoué (retry serveur, rattrapage d'instrumentation) ; il est
 *              déjà compté côté Whop à sa vraie date, ce n'est pas un client de
 *              plus ;
 * `unpaid`   : sub dont le membership n'a AUCUN paiement encaissé (remboursé,
 *              échoué après l'event client) — un « fantôme » ;
 * `unlinked` : sub SANS membership_id (event antérieur à la bascule du 28/07)
 *              — inappariable, reste dans le brut ;
 * `missing`  : 1er paiement Whop du jour SANS aucun sub PostHog pour ce
 *              membership — trou d'instrumentation côté event.
 */
export interface DailyReconciliation {
  day: string;
  matched: number;
  replayed: number;
  unpaid: number;
  unlinked: number;
  missing: number;
  /**
   * OFFRES des paiements sans event, la plus fréquente d'abord.
   *
   * Sans elle, l'alerte disait « 11 paiement(s) Whop sans event » et s'arrêtait
   * là : un avertissement qu'on relit tous les jours sans savoir quoi en faire.
   * Or la cause est presque toujours une OFFRE dont le tunnel n'émet pas
   * l'event — cas de production du 2026-09-08, où 13 des 27 nouveaux clients
   * venaient d'un plan à 16,90 € apparu la veille, pour un écart de 12.
   * Nommer l'offre, c'est la différence entre subir l'alerte et savoir quoi
   * demander au développeur.
   *
   * Vide quand l'appelant ne fournit pas l'offre : le contrôle continue de
   * fonctionner, il est seulement moins bavard.
   */
  missingOffers: { offer: string; count: number }[];
}

/**
 * Réconcilie subs PostHog et 1ers paiements Whop PAR MEMBERSHIP, jour par jour.
 *
 * Le contrôle brut comparait deux agrégats que rien ne relie ; depuis que
 * l'event porte `membership_id`, on peut classer chaque sub. Le résultat sert à
 * transformer un « écart 3 » opaque en « 3 retries du 27 + 1 sans paiement −
 * 1 event manquant », et à ne faire sonner l'alerte que sur l'INEXPLIQUÉ.
 *
 * Whop fait foi pour la DATE (jour du 1er encaissement) : un sub rejoué un
 * autre jour est rangé au jour de son event (là où il gonfle le brut) mais
 * classé `replayed`, jamais compté comme client de ce jour.
 */
export function reconcileDailyClients(
  subsByMembership: readonly { day: string; membershipId: string; persons: number }[],
  /** `offer` : libellé de l'offre achetée, facultatif (cf `missingOffers`). */
  whopFirstPaidDay: readonly {
    membershipId: string;
    day: string;
    offer?: string;
  }[],
): DailyReconciliation[] {
  const whopDay = new Map(whopFirstPaidDay.map((w) => [w.membershipId, w.day]));
  const byDay = new Map<string, DailyReconciliation>();
  const touch = (day: string): DailyReconciliation => {
    const cur = byDay.get(day) ?? {
      day,
      matched: 0,
      replayed: 0,
      unpaid: 0,
      unlinked: 0,
      missing: 0,
      missingOffers: [],
    };
    byDay.set(day, cur);
    return cur;
  };

  const seenMemberships = new Set<string>();
  for (const s of subsByMembership) {
    const r = touch(s.day);
    if (s.membershipId === "") {
      r.unlinked += s.persons;
      continue;
    }
    // Un membership peut apparaître plusieurs jours (retry) : on ne le compte
    // en `matched` qu'à SON jour Whop, `replayed` ailleurs.
    seenMemberships.add(s.membershipId);
    const paidDay = whopDay.get(s.membershipId);
    if (paidDay === undefined) r.unpaid += 1;
    else if (paidDay === s.day) r.matched += 1;
    else r.replayed += 1;
  }
  // Les offres sont accumulées à part puis ordonnées : la plus fréquente en
  // tête, c'est elle qu'on va faire réparer.
  const offersByDay = new Map<string, Map<string, number>>();
  for (const w of whopFirstPaidDay) {
    if (seenMemberships.has(w.membershipId)) continue;
    touch(w.day).missing += 1;
    if (w.offer === undefined || w.offer === "") continue;
    const m = offersByDay.get(w.day) ?? new Map<string, number>();
    m.set(w.offer, (m.get(w.offer) ?? 0) + 1);
    offersByDay.set(w.day, m);
  }
  for (const [day, m] of offersByDay) {
    const r = byDay.get(day);
    if (!r) continue;
    r.missingOffers = [...m.entries()]
      .map(([offer, count]) => ({ offer, count }))
      .sort((a, b) => b.count - a.count || a.offer.localeCompare(b.offer));
  }
  return [...byDay.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
}

/**
 * « — dont 13 sur Offre 16,90 € » : ce qui transforme une alerte subie en une
 * demande précise. On ne nomme que les deux offres principales — au-delà, c'est
 * une liste, pas un diagnostic.
 */
function offersSuffix(rec: DailyReconciliation): string {
  if (rec.missingOffers.length === 0) return "";
  const top = rec.missingOffers
    .slice(0, 2)
    .map((o) => `${o.count} sur ${o.offer}`)
    .join(", ");
  return ` — dont ${top}`;
}

/** Un jour divergent du contrôle croisé. */
interface DailyMismatch {
  day: string;
  subs: number;
  clients: number;
  diff: number;
  /** Écart INEXPLIQUÉ après réconciliation (= diff si pas de réconciliation). */
  unexplained: number;
  reconciliation?: DailyReconciliation;
}

/**
 * Contrôle CROISÉ PAR JOUR — PostHog `subs` vs Whop nouveaux clients payants, jour
 * Paris par jour Paris. Les deux mesurent « nouveaux abonnés/jour » ; on exclut
 * le jour COURANT (partiel des deux côtés).
 *
 * LES DEUX CÔTÉS COMPTENT DES PREMIERS PAIEMENTS : `QUERIES.overview` filtre
 * `is_renewal` côté PostHog (propriété émise depuis le 28/07 01:09 UTC), et
 * `dailyPaidClients` ne retient que le 1er paiement encaissé d'un membership
 * côté Whop.
 *
 * RÈGLE DE LECTURE (diagnostic du 28/07/2026, 11 vs 8) : WHOP FAIT FOI pour les
 * ventes. Un écart brut se DÉCOMPOSE par `membership_id` quand la réconciliation
 * est disponible — retries rejoués un autre jour, subs sans paiement encaissé,
 * paiements sans event — et l'alerte ne sonne que sur ce qui reste INEXPLIQUÉ.
 * Sans réconciliation (cache pas encore alimenté, events pré-28/07 sans
 * membership_id), on retombe sur l'écart brut : le contrôle ne se tait jamais
 * faute de données, il explique quand il peut.
 */
function pushDailyCrossCheck(
  checks: CoherenceCheck[],
  dailySubs: { day: string; subs: number }[] | undefined,
  dailyClients: { day: string; clients: number }[] | undefined,
  today: string | undefined,
  reconciliation?: DailyReconciliation[],
): void {
  if (!dailySubs || !dailyClients) return;
  const subsBy = new Map(dailySubs.map((d) => [d.day, d.subs]));
  const cliBy = new Map(dailyClients.map((d) => [d.day, d.clients]));
  const recBy = new Map((reconciliation ?? []).map((r) => [r.day, r]));
  const days = [...new Set([...subsBy.keys(), ...cliBy.keys()])];
  const mismatches: DailyMismatch[] = [];
  /** Jours dont l'écart brut est ENTIÈREMENT décomposé — affichés, pas comptés. */
  const reconciled: DailyMismatch[] = [];
  /**
   * Jours que la PANNE D'INGESTION traverse. Leur écart est réel et il ne se
   * décompose pas — les events n'existent pas, ils ne sont ni rejoués ni
   * fantômes. Mais sa cause est connue, datée, et écrite dans le bandeau au-
   * dessus : le compter comme une divergence, c'était faire crier l'écran sur
   * un incident déjà expliqué deux blocs plus haut.
   */
  const pannes: DailyMismatch[] = [];
  const joursDePanne = posthogOutageDays();
  let explainedDays = 0;
  for (const day of days) {
    if (today && day >= today) continue; // jour courant/futur = partiel → ignoré
    const subs = subsBy.get(day) ?? 0;
    const clients = cliBy.get(day) ?? 0;
    const diff = Math.abs(subs - clients);
    const rec = recBy.get(day);
    // Inexpliqué = ce que la réconciliation ne range dans AUCUNE case connue.
    // Sans réconciliation pour ce jour, tout l'écart est inexpliqué (brut).
    // `unlinked` reste inexpliqué : un sub sans membership_id n'est pas
    // classable, on ne l'excuse pas.
    const unexplained =
      rec === undefined
        ? diff
        : Math.abs(rec.matched + rec.unlinked - clients) ;
    if (!significantGap(subs, clients)) {
      if (rec !== undefined && diff > 0 && unexplained < diff) explainedDays += 1;
      continue;
    }
    // DIVERGENT vs RÉCONCILIÉ. Un jour dont l'écart brut est ENTIÈREMENT
    // décomposé (rejeux d'un autre jour, fantômes) se recoupe : l'appeler
    // « divergent » était trompeur — cas de prod du 25/08, 4 subs pour 2 clients
    // dont 2 rejeux, qui gonflait le compte sans rien signaler. Il reste
    // AFFICHÉ, avec sa décomposition : c'est l'information, pas le mot.
    const row = { day, subs, clients, diff, unexplained, reconciliation: rec };
    if (joursDePanne.has(day)) {
      pannes.push(row);
    } else if (rec !== undefined && !significantGap(rec.matched + rec.unlinked, clients)) {
      reconciled.push(row);
    } else {
      mismatches.push(row);
    }
  }
  const bySeverity = (a: DailyMismatch, b: DailyMismatch) =>
    b.unexplained - a.unexplained || b.diff - a.diff;
  mismatches.sort(bySeverity);
  reconciled.sort(bySeverity);
  pannes.sort(bySeverity);

  const key = "daily_clients_posthog_vs_whop";
  const label = "Clients/jour PostHog vs Whop";
  if (mismatches.length === 0 && reconciled.length === 0 && pannes.length === 0) {
    checks.push({
      key,
      label,
      status: "ok",
      detail:
        explainedDays > 0
          ? `concordent jour par jour (${explainedDays} jour(s) réconcilié(s) par membership_id)`
          : "concordent jour par jour",
    });
    return;
  }
  const worst = mismatches[0] ?? reconciled[0] ?? pannes[0];
  const rec = worst.reconciliation;
  const decomposition =
    rec === undefined
      ? ""
      : ` = ${rec.matched} apparié(s)` +
        (rec.replayed > 0 ? ` + ${rec.replayed} rejoué(s) d'un autre jour` : "") +
        (rec.unpaid > 0 ? ` + ${rec.unpaid} sans paiement abouti` : "") +
        (rec.unlinked > 0 ? ` + ${rec.unlinked} sans membership_id` : "") +
        (rec.missing > 0
          ? ` ; ${rec.missing} paiement(s) Whop sans event${offersSuffix(rec)}`
          : "");
  // Sévérité sur l'INEXPLIQUÉ, avec la même échelle qu'avant : ≥3 = violation,
  // ≥2 « significatif » = info. Un écart brut entièrement décomposé (retries,
  // fantômes) retombe sous le seuil et n'est qu'une information.
  const inexplique = rec ? Math.abs(rec.matched + rec.unlinked - worst.clients) : worst.diff;
  // Le mot « divergent » est RÉSERVÉ aux jours qui gardent un résidu inexpliqué.
  // Les jours entièrement décomposés sont annoncés comme réconciliés — mais avec
  // la même décomposition, parce que c'est elle qui apprend quelque chose.
  const suffixePanne =
    pannes.length > 0
      ? ` · ${pannes.length} jour(s) traversé(s) par la panne d'ingestion`
      : "";
  const entete =
    mismatches.length > 0
      ? `${mismatches.length} jour(s) divergent(s)${
          reconciled.length > 0 ? ` · ${reconciled.length} réconcilié(s)` : ""
        }${suffixePanne} — pire : `
      : reconciled.length > 0
        ? `${reconciled.length} jour(s) réconcilié(s)${suffixePanne}, aucun divergent — dont : `
        : `${pannes.length} jour(s) traversé(s) par la panne d'ingestion PostHog du 07-08/09, aucun divergent — dont : `;
  // INCIDENT CLOS — un écart qui ne s'est pas reproduit depuis assez longtemps
  // n'est plus un problème EN COURS, et le dire change ce qu'on en fait.
  const clos = incidentClos(mismatches, days, today);
  checks.push({
    key,
    label,
    // Un jour de PANNE ne rend jamais le contrôle « en écart » : son écart est
    // expliqué. Sans ce cas, l'alerte rouge du 08/09 aurait sonné jusqu'à sa
    // sortie de la fenêtre d'analyse — sept semaines en période « Tout ».
    status:
      mismatches.length === 0
        ? "info"
        : clos !== null
          ? "info"
          : inexplique >= 3
            ? "violation"
            : "info",
    detail:
      `${entete}${worst.day} PostHog ${worst.subs} vs Whop ${worst.clients}` +
      (rec ? ` (PostHog ${worst.subs}${decomposition} ; inexpliqué ${worst.unexplained})` : ` (écart ${worst.diff})`) +
      (joursDePanne.has(worst.day)
        ? " — journée traversée par la PANNE D'INGESTION PostHog du 07-08/09 :" +
          " ces events n'ont jamais été émis, l'écart est expliqué"
        : "") +
      (clos !== null
        ? ` — INCIDENT CLOS : rien depuis ${clos} jour(s)`
        : "") +
      " — Whop fait foi pour les ventes",
  });
}

/**
 * Jours PROPRES écoulés depuis le dernier jour divergent, ou `null` si l'écart
 * est encore récent (donc potentiellement en cours).
 *
 * POURQUOI. Le contrôle porte sur toute la fenêtre analysée — 49 jours en
 * période « Tout ». Une seule mauvaise journée y reste donc affichée des
 * semaines, avec le même rouge que si ça cassait à l'instant. Rien ne
 * distinguait « ça casse maintenant » de « ça a cassé un matin il y a un
 * mois », et c'est exactement ce qui use une alerte : celui qui la lit finit
 * par ne plus la lire.
 *
 * Cas de production : la nuit du 07 au 08/09/2026, PostHog a coupé l'ingestion
 * du compte pour dépassement de quota. Sur `subscription_completed`, le dernier
 * event date du 07/09 17:55:59 UTC et le suivant du 08/09 09:54:29 : les 20
 * paiements encaissés entre les deux n'ont laissé aucune trace. Repartie seule
 * au renouvellement de la période de facturation, jamais reproduite — et
 * pourtant l'alerte sonnait encore chaque jour.
 *
 * SEUIL À SEPT JOURS, volontairement long : un incident hebdomadaire (une tâche
 * du dimanche, un lot de facturation) doit pouvoir se reproduire une fois avant
 * qu'on le déclare clos. Un incident réellement clos passe donc en `info` avec
 * son âge ; il reste AFFICHÉ, jamais masqué — c'est le ton qui change, pas
 * l'information.
 */
const JOURS_AVANT_CLOTURE = 7;

function incidentClos(
  mismatches: readonly DailyMismatch[],
  days: readonly string[],
  today: string | undefined,
): number | null {
  // La garde sur `today` est EXPLICITE, et redondante avec la comparaison plus
  // bas (`d < undefined` est toujours faux). Aucune mutation ne peut donc la
  // distinguer — elle est là pour que l'intention se lise, pas pour corriger un
  // comportement : sans date du jour on ne sait rien du temps écoulé, et
  // s'appuyer sur le résultat d'une comparaison avec `undefined` serait un
  // raisonnement qu'un lecteur devrait refaire.
  if (mismatches.length === 0 || today === undefined) return null;
  // `mismatches` est trié par sévérité, pas par date : on cherche le PLUS
  // RÉCENT, sans quoi un vieil incident grave masquerait un écart d'hier.
  let dernier = mismatches[0].day;
  for (const m of mismatches) if (m.day > dernier) dernier = m.day;
  // Jours réellement observés depuis, jour courant exclu (il est partiel, et le
  // contrôle l'ignore déjà). Compter des jours calendaires ferait déclarer clos
  // un incident que rien n'a encore eu l'occasion de contredire.
  const depuis = days.filter((d) => d > dernier && d < today).length;
  return depuis >= JOURS_AVANT_CLOTURE ? depuis : null;
}

/** Compte d'une étape par clé (null si absente). */
function stepBy(steps: FunnelStepInput[], key: string): number | null {
  return steps.find((s) => s.key === key)?.count ?? null;
}

// ─── Garde-fou de la carte Test A/B ──────────────────────────────────────────

/**
 * Une ligne du tableau par bras, avec les valeurs RÉELLEMENT AFFICHÉES. Le
 * contrôle compare l'affiché au recalculé : c'est la seule façon d'attraper une
 * erreur d'UNITÉ. Cas vécu : la complétion passait un ratio (0,5) à un
 * formateur attendant des points de % → « 0,5 % » à l'écran pour 50 % réels.
 * Un contrôle qui recalcule sans comparer à l'affiché ne l'aurait jamais vu.
 */
export interface AbArmRateInput {
  variant: string;
  /** Assignés au bras (unité de randomisation). */
  exposed: number;
  /** Sous-ensemble ayant vu un paywall. */
  paywallViewers: number;
  /** Personnes ayant ouvert un checkout. */
  checkouts: number;
  /** NOUVEAUX clients (renouvellements exclus). */
  paid: number;
  /** Nouveaux clients sans checkout_started (numérateur hors dénominateur). */
  paidWithoutCheckout: number;
  /** Cibles ajoutées par les clients APRÈS paiement. */
  clientTargets: number;
  /** Cibles ajoutées par tout le bras (0 ⇒ non instrumenté ici). */
  armTargets: number;
  /** Complétion telle qu'affichée, en POINTS DE % (null = tiret). */
  shownCompletionPct: number | null;
  /** Cibles par client telles qu'affichées (null = tiret). */
  shownTargetsPerClient: number | null;
}

/** Écart toléré entre un taux affiché et son recalcul (arrondis d'affichage). */
const RATE_MATCH_EPSILON = 0.05;

/**
 * Contrôles de la carte Test A/B, un jeu par bras. Chaque taux doit (a) avoir un
 * numérateur inclus dans son dénominateur, (b) porter sur la colonne annoncée.
 * Une complétion > 100 % ou différente du ratio réel est une VIOLATION : le
 * chiffre doit être remplacé par son état, pas montré faux.
 */
export function abArmCoherenceChecks(rows: AbArmRateInput[]): CoherenceCheck[] {
  const checks: CoherenceCheck[] = [];
  if (rows.length === 0) return checks;

  // (a) Numérateur ⊆ dénominateur : payer sans checkout_started rend la
  // « complétion » ininterprétable, même quand le total reste sous 100 %.
  const overflow = rows.filter((r) => r.paid > r.checkouts);
  const outside = rows.filter((r) => r.paidWithoutCheckout > 0);
  checks.push({
    key: "ab_completion_subset",
    label: "Complétion : payés ⊆ checkouts",
    status: overflow.length > 0 ? "violation" : outside.length > 0 ? "info" : "ok",
    detail:
      overflow.length > 0
        ? overflow
            .map((r) => `${r.variant} : ${r.paid} payé(s) pour ${r.checkouts} checkout(s) — taux > 100 %`)
            .join(" ; ")
        : outside.length > 0
          ? outside
              .map((r) => `${r.variant} : ${r.paidWithoutCheckout} client(s) sans checkout_started`)
              .join(" ; ")
          : "chaque payé a ouvert un checkout",
  });

  // (b) Le taux affiché porte bien sur la colonne annoncée (payés / checkouts).
  const mismatched = rows
    .map((r) => ({ r, expected: rateOf(r.paid, r.checkouts) }))
    .filter(({ r, expected }) => !sameRate(r.shownCompletionPct, expected));
  checks.push({
    key: "ab_completion_matches_columns",
    label: "Complétion = payés ÷ checkouts",
    status: mismatched.length > 0 ? "violation" : "ok",
    detail:
      mismatched.length > 0
        ? mismatched
            .map(({ r, expected }) => {
              const shown = r.shownCompletionPct;
              const unit =
                shown !== null && expected !== null && sameRate(shown * 100, expected)
                  ? " (ratio affiché à la place d'un pourcentage : ×100 manquant)"
                  : "";
              return `${r.variant} : ${shown === null ? "—" : shown} % affiché pour ${
                expected === null ? "—" : expected
              } % réel (${r.paid}/${r.checkouts})${unit}`;
            })
            .join(" ; ")
        : "affiché = recalculé sur toutes les lignes",
  });

  // Monotonie des colonnes : checkouts ⊆ ayant vu le paywall ⊆ assignés.
  const breaks = rows.flatMap((r) => {
    const b: string[] = [];
    if (r.paywallViewers > r.exposed) {
      b.push(`${r.variant} : ${r.paywallViewers} ont vu le paywall pour ${r.exposed} assignés`);
    }
    if (r.checkouts > r.paywallViewers) {
      b.push(`${r.variant} : ${r.checkouts} checkouts pour ${r.paywallViewers} ayant vu le paywall`);
    }
    return b;
  });
  checks.push({
    key: "ab_columns_monotone",
    label: "Colonnes emboîtées (checkouts ≤ paywall ≤ assignés)",
    status: breaks.length > 0 ? "violation" : "ok",
    detail: breaks.length > 0 ? breaks.join(" ; ") : "",
  });

  // Cibles par client : numérateur = cibles DES CLIENTS, donc ≤ cibles du bras ;
  // et un bras sans aucun target_added ne vaut pas « 0 cible » mais « pas mesuré ».
  const targetIssues = rows.flatMap((r) => {
    const b: string[] = [];
    if (r.clientTargets > r.armTargets) {
      b.push(`${r.variant} : ${r.clientTargets} cibles clients pour ${r.armTargets} sur le bras`);
    }
    if (r.armTargets === 0 && r.shownTargetsPerClient !== null) {
      b.push(`${r.variant} : ratio affiché alors qu'aucun target_added n'est émis`);
    }
    const expected = r.paid > 0 && r.armTargets > 0 ? round2(r.clientTargets / r.paid) : null;
    if (!sameRate(r.shownTargetsPerClient, expected)) {
      b.push(
        `${r.variant} : ${r.shownTargetsPerClient ?? "—"} affiché pour ${expected ?? "—"} recalculé`,
      );
    }
    return b;
  });
  checks.push({
    key: "ab_targets_per_client",
    label: "Cibles / client = cibles des clients ÷ clients",
    status: targetIssues.length > 0 ? "violation" : "ok",
    detail: targetIssues.length > 0 ? targetIssues.join(" ; ") : "",
  });

  return checks;
}

/** Taux en points de %, null si le dénominateur est nul. */
function rateOf(num: number, den: number): number | null {
  return den > 0 ? roundPct((num / den) * 100) : null;
}

/** Deux valeurs affichables égales à l'arrondi près (null compris). */
function sameRate(shown: number | null, expected: number | null): boolean {
  if (shown === null || expected === null) return shown === expected;
  return Math.abs(shown - expected) <= RATE_MATCH_EPSILON;
}

/** Contrôle « Σ jours ≤ total » : ratio > 1,5 = violation, > 1,05 = info, sinon ok. */
function pushSumCheck(
  checks: CoherenceCheck[],
  key: string,
  label: string,
  sum: number | null | undefined,
  total: number | null,
): void {
  if (sum == null || total == null) return;
  const ratio = total > 0 ? sum / total : sum > 0 ? Infinity : 1;
  checks.push({
    key,
    label,
    status: ratio > 1.5 ? "violation" : ratio > 1.05 ? "info" : "ok",
    detail:
      sum > total
        ? `Σ jours ${sum} > total ${total} (double comptage inter-jours)`
        : `Σ jours ${sum} ≤ total ${total}`,
  });
}

/**
 * « Σ nouveaux clients/jour » contre ce qu'elle DOIT valoir : les nouveaux
 * clients de la fenêtre, plus un jour par jour supplémentaire où une même
 * personne réémet (deuxième abonnement, ou même abonnement revu un autre jour).
 * Relevé du 03/12 : Σ 1 221 = 955 + 266, portés par 181 personnes (93 à
 * plusieurs abonnements, 88 à un seul) — exact. Écart dans un sens ou dans
 * l'autre jugé avec les seuils de `pushSumCheck` : au-dessus, double comptage ;
 * en dessous, une série quotidienne qui perd des jours (troncature).
 *
 * Sans la décomposition (cache d'avant son ajout) : comparaison au seul total.
 */
function pushNewClientsDaySumCheck(
  checks: CoherenceCheck[],
  sum: number | null | undefined,
  persons: number | null,
  days: CoherenceInputs["posthogNewClientsDays"],
): void {
  const key = "sum_daily_clients_le_total";
  const label = "Σ nouveaux clients/jour";
  if (sum == null || persons === null) return;
  if (!days) {
    pushSumCheck(checks, key, label, sum, persons);
    return;
  }
  const expected = persons + days.extraDays;
  const ratio = expected > 0 ? sum / expected : sum > 0 ? Infinity : 1;
  const ecart = Math.max(ratio, ratio > 0 ? 1 / ratio : Infinity);
  const repartition =
    days.multiDayPersons > 0
      ? `${persons} nouveaux clients + ${days.extraDays} jour(s) de plus pour ${days.multiDayPersons} personne(s) vue(s) plusieurs jours, dont ${days.multiDayOneMembership} sur un seul abonnement`
      : `${persons} nouveaux clients, chacun un seul jour`;
  const status = ecart > 1.5 ? "violation" : ecart > 1.05 ? "info" : "ok";
  // Les deux agrégats sortent de deux requêtes du même cron, à quelques
  // secondes d'écart : ±quelques jours-personnes sont du décalage, pas un
  // défaut. Le diagnostic ne s'écrit qu'au-delà des seuils.
  const diagnostic =
    status === "ok"
      ? ""
      : sum > expected
        ? " — double comptage"
        : " — la série quotidienne perd des jours";
  checks.push({
    key,
    label,
    status,
    detail:
      sum === expected
        ? `Σ jours ${sum} = ${repartition}`
        : `Σ jours ${sum} pour ${expected} attendus (${repartition})${diagnostic}`,
  });
}

// ─── Évolution vs période précédente ─────────────────────────────────────────

// Défini dans convex/unitEconomics.ts (partagé avec les outils MCP).
export { computeDelta } from "./unitEconomics";
export type { Delta } from "./unitEconomics";

// ─── Taux de conversion par segment (paywalls, sources, formats, prédicteurs) ─

export interface ConversionInput {
  key: string;
  label: string;
  /** Effectif exposé (dénominateur). */
  n: number;
  /** Effectif converti (numérateur). */
  converted: number;
}

export interface ConversionStat extends ConversionInput {
  /** Taux en %. null si n = 0. */
  rate: number | null;
  conclusive: boolean;
}

/** Décore des lignes de conversion (taux + verdict d'effectif). Ordre conservé. */
export function computeConversion(rows: ConversionInput[]): ConversionStat[] {
  return rows.map((r) => ({
    ...r,
    rate: r.n > 0 ? roundPct((r.converted / r.n) * 100) : null,
    conclusive: isConclusive(r.n),
  }));
}

/**
 * Facteur de conversion d'un segment VS une référence (× la moyenne). 1 = pile
 * la moyenne, 2 = convertit deux fois mieux. null si l'un des deux taux manque
 * ou si la référence est nulle. NB : c'est une CORRÉLATION — l'UI doit le dire.
 */
export function conversionLift(
  rate: number | null,
  baseline: number | null,
): number | null {
  if (rate === null || baseline === null || baseline <= 0) return null;
  return round2(rate / baseline);
}

/** Taux de conversion global d'un ensemble de lignes (référence des lifts). */
export function overallRate(rows: ConversionInput[]): number | null {
  const n = rows.reduce((s, r) => s + r.n, 0);
  const c = rows.reduce((s, r) => s + r.converted, 0);
  return n > 0 ? roundPct((c / n) * 100) : null;
}

// ─── Time-to-value ───────────────────────────────────────────────────────────

export type DelayStatus = "ok" | "warn" | "alert" | "unknown";

/**
 * Statut d'un délai médian face à un budget attendu. C'est l'insight que le
 * funnel ne donne pas : une étape peut convertir et pourtant traîner.
 * `> budget` → warn, `> 2× budget` → alert. Délai inconnu → "unknown" (event
 * pas encore émis) et non "ok" — l'absence de mesure n'est pas une réussite.
 */
export function delayStatus(
  medianMs: number | null,
  budgetMs: number,
): DelayStatus {
  if (medianMs === null || budgetMs <= 0) return "unknown";
  if (medianMs > budgetMs * 2) return "alert";
  if (medianMs > budgetMs) return "warn";
  return "ok";
}

/**
 * Queue longue : le p90 décroche de la médiane (une minorité met beaucoup plus
 * longtemps). Signalé à part du statut médian — les deux problèmes sont distincts.
 */
export function hasLongTail(
  medianMs: number | null,
  p90Ms: number | null,
): boolean {
  if (medianMs === null || p90Ms === null || medianMs <= 0) return false;
  return p90Ms > medianMs * 4;
}

// ─── Rétention par cohorte ───────────────────────────────────────────────────

export interface CohortInput {
  /** Libellé de la cohorte d'inscription (ex. "2026-W28"). */
  cohort: string;
  /** Effectif de la cohorte à S+0. */
  size: number;
  /** Effectif encore actif à S+0, S+1, … (index = n° de semaine). */
  retainedByWeek: number[];
}

export interface RetentionCell {
  week: number;
  retained: number;
  /** % de la cohorte. null si la cohorte est vide. */
  pct: number | null;
}

export interface RetentionRow {
  cohort: string;
  size: number;
  conclusive: boolean;
  cells: RetentionCell[];
}

/**
 * Grille de rétention (une ligne par cohorte). `weeks` borne la largeur pour que
 * toutes les lignes s'alignent, même les cohortes récentes qui n'ont pas encore
 * de S+n : les semaines non encore atteintes sont ABSENTES (cells plus courtes),
 * pas remplies de 0 — un 0 se lirait comme « tout le monde est parti ».
 */
export function buildRetentionGrid(
  cohorts: CohortInput[],
  weeks: number,
): RetentionRow[] {
  return cohorts.map((c) => ({
    cohort: c.cohort,
    size: c.size,
    conclusive: isConclusive(c.size),
    cells: c.retainedByWeek.slice(0, weeks).map((retained, week) => ({
      week,
      retained,
      pct: c.size > 0 ? roundPct((retained / c.size) * 100) : null,
    })),
  }));
}

/**
 * Intensité 0→1 d'une cellule de heatmap (pilote l'opacité de l'accent projet).
 * Bornée à [0,1] ; null → 0 (cellule neutre).
 */
export function retentionIntensity(pct: number | null): number {
  if (pct === null || !Number.isFinite(pct)) return 0;
  return Math.min(1, Math.max(0, pct / 100));
}

// ─── Attribution / éco unitaire ──────────────────────────────────────────────

/**
 * Coût d'acquisition unitaire (coût / nb acquis). null si aucun acquis — un
 * « ∞ » ou un 0 seraient tous deux faux. Sert au coût par abonné (post,
 * créatrice) ET au CAC projet.
 */
export function costPerAcquisition(
  cost: number,
  count: number,
): number | null {
  if (!(count > 0)) return null;
  return round2(cost / count);
}

/** Effectif ramené à 1 000 vues (abonnés/1k vues d'un format). null si 0 vue. */
export function per1kViews(count: number, views: number): number | null {
  if (!(views > 0)) return null;
  return round2((count / views) * 1000);
}

export interface UnitEconomicsInput {
  /** Coût créateurs RÉEL de la période (moteur de paie, warmup exclu). */
  creatorCost: number;
  /** Abonnés attribués sur la période (fenêtre 24 h). */
  attributedSubs: number;
  /** Revenu net moyen cumulé par abonné (LTV réalisée). */
  ltv: number | null;
  /** Revenu net moyen par abonné et par mois (pour le délai de récupération). */
  monthlyArpu: number | null;
}

export interface UnitEconomics {
  /** Coût d'acquisition d'un abonné. null si aucun abonné attribué. */
  cac: number | null;
  ltv: number | null;
  /** LTV / CAC. null si l'un des deux manque. */
  ltvCacRatio: number | null;
  /** Mois pour rembourser le CAC. null si ARPU mensuel inconnu ou nul. */
  paybackMonths: number | null;
}

/**
 * Éco unitaire du projet. Chaque sortie est indépendamment nullable : le CAC
 * peut exister (coût Jarvia + abonnés attribués) alors que la LTV attend encore
 * les events d'abonnement — la carte affiche alors le CAC seul.
 */
export function computeUnitEconomics(i: UnitEconomicsInput): UnitEconomics {
  const cac = costPerAcquisition(i.creatorCost, i.attributedSubs);
  const ltv = i.ltv !== null && Number.isFinite(i.ltv) ? round2(i.ltv) : null;
  return {
    cac,
    ltv,
    ltvCacRatio: cac !== null && cac > 0 && ltv !== null ? round2(ltv / cac) : null,
    paybackMonths:
      cac !== null && i.monthlyArpu !== null && i.monthlyArpu > 0
        ? round2(cac / i.monthlyArpu)
        : null,
  };
}

// ─── RPM promo (revenu, coût, écart) ─────────────────────────────────────────

export interface PromoRpmInput {
  /** Revenu Whop NET cumulé, devise du REVENU (€). null = Whop non configuré. */
  revenueNet: number | null;
  /**
   * Paie PROMO cumulée, devise de la PAIE ($) — cf `promoCostWithPrimes` : fixe,
   * CPM et bonus par vidéo des publications promo, plus les paliers et les
   * primes de défi. MÊME PÉRIMÈTRE que `promoViews` ci-dessous, c'est ce qui rend
   * l'écart lisible. Le warmup en est absent des DEUX côtés : il n'est pas
   * rémunéré, hors exception historique (champ `remunere`) dont la paie est
   * retirée en amont, puisque ses vues sont hors promo.
   */
  creatorCost: number | null;
  /** Vues PROMO cumulées (hors warmup) — dénominateur COMMUN aux trois valeurs. */
  promoViews: number | null;
  /** Taux paie→revenu EFFECTIF (1 si même devise, null si non reliées). */
  fxRateToRevenue: number | null;
}

export interface PromoRpm {
  /** Revenu net pour 1 000 vues promo, devise du REVENU. null si aucune vue promo. */
  revenue: number | null;
  /** Coût créatrices pour 1 000 vues promo, devise de la PAIE. null si aucune vue. */
  cost: number | null;
  /** Le MÊME coût converti dans la devise du revenu. null sans taux de change. */
  costConverted: number | null;
  /** Écart = marge par millier de vues promo, devise du revenu. null si l'un manque. */
  margin: number | null;
  /** Vues promo retenues (0 ⇒ tout est null, jamais un RPM infini). */
  promoViews: number;
}

/**
 * Paie PROMO complète : ce que les vidéos promo coûtent (`promo` : fixe, CPM,
 * bonus par vidéo) PLUS les paliers débloqués et les primes de défi
 * (`promoBonus`). Un palier ne se gagne que sur des vues promo, une victoire sur
 * des vidéos promo : ce sont des coûts promo en entier — la Vue d'ensemble les
 * mettait déjà dans le coût d'acquisition, mais pas dans le RPM coût, qui
 * paraissait moins cher que ce qu'on paie. `null` dès qu'une moitié manque :
 * une somme partielle se lirait comme un coût complet.
 */
export function promoCostWithPrimes(
  costs: { promo: number | null; promoBonus: number | null } | null | undefined,
): number | null {
  if (!costs || costs.promo === null || costs.promoBonus === null) return null;
  return round2(costs.promo + costs.promoBonus);
}

/**
 * RPM promo — les trois chiffres qui disent si le moteur UGC gagne de l'argent :
 * ce que mille vues promo RAPPORTENT, ce qu'elles COÛTENT, et l'écart entre les
 * deux. Dénominateur commun aux trois : les vues PROMO (hors warmup), les seules
 * vidéos qui mentionnent l'app.
 *
 * Deux devises : le revenu est en euros, la paie en dollars. L'écart n'existe donc
 * que si le taux du projet les relie — sans lui `margin` est `null` (on ne
 * soustrait jamais deux devises sans conversion), les deux RPM restant chacun
 * lisible dans sa propre devise.
 *
 * L'écart est calculé sur les valeurs AFFICHÉES (déjà arrondies) : à l'écran,
 * revenu − coût donne exactement l'écart montré.
 */
export function computePromoRpm(i: PromoRpmInput): PromoRpm {
  const views = i.promoViews !== null && i.promoViews > 0 ? i.promoViews : 0;
  const per1k = (amount: number | null): number | null =>
    amount !== null && Number.isFinite(amount) && views > 0
      ? round2(amount / (views / 1000))
      : null;
  const revenue = per1k(i.revenueNet);
  const cost = per1k(i.creatorCost);
  const fx = i.fxRateToRevenue;
  const costConverted =
    cost !== null && fx !== null && fx > 0 ? round2(cost * fx) : null;
  return {
    revenue,
    cost,
    costConverted,
    margin:
      revenue !== null && costConverted !== null
        ? round2(revenue - costConverted)
        : null,
    promoViews: views,
  };
}

// ─── Onglet FIABILITÉ : ce qui se lit AVEC les chiffres ──────────────────────
// Ruptures de série datées, ce qui n'est pas mesurable (et pourquoi), seuil de
// fraîcheur des sources. Ici et non dans le composant pour que l'écran et
// l'outil MCP `fiabilite` lisent la MÊME liste : une rupture ajoutée apparaît
// des deux côtés, jamais d'un seul.

const HEURE_MS = 60 * 60 * 1000;

/**
 * Au-delà de ce délai, une source est signalée périmée — selon SA cadence, pas
 * un seuil commun. PostHog et Whop se synchronisent plusieurs fois par jour :
 * 12 h sans nouvelle, c'est une panne. Les vues, elles, ne sont relevées QU'UNE
 * fois par nuit (23 h 30 Paris, `nightly-views-sync` ; le relevé rapide des
 * posts de moins de 36 h écrit ailleurs, pas dans `latestSnapshotAt`) : avec
 * 12 h, la source passait « périmée » chaque jour de midi à 23 h 30 alors que
 * tout allait bien (constaté le 30/09/2026). 30 h = une nuit sautée, signalée
 * dès le lendemain matin.
 */
export const FRESHNESS_STALE_MS = {
  posthog: 12 * HEURE_MS,
  whop: 12 * HEURE_MS,
  scraping: 30 * HEURE_MS,
} as const satisfies Record<string, number>;

/** Seuil d'une source inconnue : le plus strict. */
const FRESHNESS_STALE_DEFAULT_MS = 12 * HEURE_MS;

/** Seuil de péremption d'une source, en heures (pour le dire à l'écran). */
export function freshnessStaleHours(source: string): number {
  return (
    ((FRESHNESS_STALE_MS as Record<string, number>)[source] ?? FRESHNESS_STALE_DEFAULT_MS) /
    HEURE_MS
  );
}

/** Libellé de chaque source de la carte « Fraîcheur des données ». */
export const FRESHNESS_SOURCE_LABELS: Record<string, string> = {
  posthog: "PostHog",
  whop: "Whop",
  scraping: "Vues (scraping)",
};

/** Une source sans synchro connue, ou trop ancienne POUR SA CADENCE, est périmée. */
export function isFreshnessStale(
  source: string,
  lastSyncMs: number | null,
  now: number,
): boolean {
  return lastSyncMs === null || now - lastSyncMs > freshnessStaleHours(source) * HEURE_MS;
}

/**
 * RUPTURES DE SÉRIE connues et datées — à lire avant de comparer deux périodes
 * qui traversent l'une de ces dates. Documentées, PAS corrigées : la date est
 * connue, le biais est borné à une seule transition, et un rétro-calcul serait
 * plus fragile que la note. Même logique que la rupture J+X du 17/08.
 */
export const SERIES_BREAKS: readonly { since: string; what: string; effect: string }[] = [
  {
    since: "17/08/2026",
    what: "Relevé de vues passé à 23h30 Paris (au lieu de 07h/08h UTC)",
    effect:
      "les colonnes J+X portent depuis ~47,5 h de vues au lieu de ~34 h : une comparaison J+1 qui traverse cette date compare deux choses différentes.",
  },
  {
    since: "17/08/2026 23h32",
    what: "Premier relevé d'abonnés par compte (delta d'abonnés du dashboard)",
    effect:
      "aucun historique avant : le delta n'existe qu'à partir de la 2e nuit (18/08), et sa fenêtre s'élargit d'un jour par nuit jusqu'à 4 jours (le 21/08) avant de se stabiliser. Un « +N abonnés » lu entre le 18 et le 21/08 couvre donc 1 à 3 jours, pas 4. Pas de rétro-calcul.",
  },
];

/** Ce qui n'est pas mesurable, avec la raison. Curé — un trou caché fait décider sur du vide. */
export const NOT_MEASURABLE: readonly { what: string; why: string }[] = [
  { what: "Détail des échecs de paiement", why: "propriété cause absente sur payment_failed" },
  { what: "Latence de recherche", why: "pas de durée émise sur handle_search_result" },
  { what: "Bloqués par le paywall (mesuré)", why: "déduit pour l'instant, en attente du result « paywalled »" },
];

// ─── Onglet PARCOURS : ce que les cartes déduisent des agrégats ──────────────
// Ici et non dans le composant pour que l'onglet et l'outil MCP `parcours`
// rendent les MÊMES pertes, le même délai, la même activation : une règle de
// comptage changée d'un côté l'est de l'autre.

/** Libellés du chemin de monétisation (mockup). */
export const PARCOURS_FUNNEL_LABELS: Record<string, string> = {
  visit: "Ont ouvert le site",
  signup_completed: "Se sont inscrits",
  paywall_viewed: "Ont vu l'offre",
  checkout_started: "Ont ouvert le checkout",
  subscription_completed: "Ont payé",
};

/**
 * Libellés de l'ATTEINTE BRUTE : la dernière étape est renommée « Paiements
 * déclenchés » (elle compte des ÉVÉNEMENTS, double-émis client + serveur), pour ne
 * pas la confondre avec « Clients payants » (Whop, la vérité comptable). Un seul
 * chiffre du dashboard porte le nom « clients ».
 */
export const PARCOURS_REACH_LABELS: Record<string, string> = {
  ...PARCOURS_FUNNEL_LABELS,
  subscription_completed: "Paiements déclenchés",
};

/** Seuil de timeout de confirmation de l'app (hypothèse produit, ancien réglage). */
export const APP_TIMEOUT_MS = 60_000;

export const DEVICE_LABELS: Record<string, string> = {
  natif: "Navigateur natif",
  webview: "Webview in-app",
  inconnu: "Inconnu (is_webview absent)",
};

/** Libellés + ordre des segments d'activation (l'anonyme 'hors_inscription' est écarté). */
export const ACTIVATION_SEGMENT_LABELS: Record<string, string> = {
  payant: "Payant",
  gratuit: "Gratuit",
  sans_acces: "Inscrits sans accès",
  autre: "Inscrits sans accès", // cache antérieur à la restriction aux inscrits
};
const ACTIVATION_SEGMENT_ORDER = ["payant", "gratuit", "sans_acces", "autre"];

/** Une ligne de l'agrégat `checkoutReliability` (par appareil). */
export interface CheckoutDeviceRow {
  device: string;
  checkouts: number;
  paid: number;
  divertedFree: number;
  failedPayment?: number;
  disappeared: number;
  medPayMs: number | null;
  p90PayMs: number | null;
}

/** Conversion checkout → paiement par appareil. */
export function checkoutByDevice(rows: readonly CheckoutDeviceRow[]): ConversionStat[] {
  return computeConversion(
    rows.map((r) => ({
      key: r.device,
      label: DEVICE_LABELS[r.device] ?? r.device,
      n: r.checkouts,
      converted: r.paid,
    })),
  );
}

/** Part des checkouts dont l'appareil est connu, en % (1 décimale) ; null sans checkout. */
export function deviceCoveragePct(rows: readonly CheckoutDeviceRow[]): number | null {
  const total = rows.reduce((s, r) => s + r.checkouts, 0);
  const known = rows
    .filter((r) => r.device !== "inconnu")
    .reduce((s, r) => s + r.checkouts, 0);
  return total > 0 ? Math.round((known / total) * 1000) / 10 : null;
}

/**
 * « Où se perdent les checkouts » — ventilation MUTUELLEMENT EXCLUSIVE des NON
 * payeurs (total = non payeurs). L'échec de paiement est une sous-part des
 * disparus, pas une 4e ligne additionnelle (l'ancienne carte double-comptait :
 * 78 + 28 + 20 = 126 = tous les checkouts, alors que les non payeurs sont 106).
 */
export function checkoutLoss(rows: readonly CheckoutDeviceRow[]): {
  disappeared: number;
  divertedFree: number;
  failedPayment: number;
  total: number;
} {
  const disappeared = rows.reduce((s, r) => s + r.disappeared, 0);
  const divertedFree = rows.reduce((s, r) => s + r.divertedFree, 0);
  const failedPayment = rows.reduce((s, r) => s + (r.failedPayment ?? 0), 0);
  const total = disappeared + divertedFree + failedPayment;
  return { disappeared, divertedFree, failedPayment, total };
}

/** Délai médian/p90 jusqu'au paiement, tous appareils (le plus grand échantillon). */
export function payDelay(rows: readonly CheckoutDeviceRow[]): {
  medMs: number | null;
  p90Ms: number | null;
} {
  const withPaid = rows.filter((r) => r.paid > 0 && r.medPayMs !== null);
  if (withPaid.length === 0) return { medMs: null, p90Ms: null };
  const top = [...withPaid].sort((a, b) => b.paid - a.paid)[0];
  return { medMs: top.medPayMs, p90Ms: top.p90PayMs };
}

/**
 * « Paiements Whop sans abonnement applicatif » — en PERSONNES des deux côtés.
 * Cette carte affichait `whopMembers - dashboardClients`, soit des ABONNEMENTS
 * moins des PERSONNES : au relevé du 2026-08-29 elle annonçait 9 paiements
 * orphelins en rouge, qui étaient les 9 abonnements en double de clients
 * existants (8 personnes en ont 2, une en a 3). Aucun paiement orphelin.
 *
 * Côté applicatif : les NOUVEAUX abonnés (subscription_completed hors
 * renouvellement), la population que compte Whop. L'atteinte brute du funnel,
 * lue ici jusqu'au 2026-12-03, comptait aussi les renouvellements de clients
 * acquis avant la fenêtre : 1 064 « abonnés app » pour 940 clients Whop, un
 * écart négatif qui pouvait masquer de vrais paiements orphelins.
 */
export function whopWithoutAppAccess(
  c:
    | {
        whopClients: number | null;
        posthogNewClients?: number | null;
      }
    | undefined,
): { whop: number; app: number; gap: number } | null {
  if (!c || c.whopClients === null) return null;
  const app = c.posthogNewClients ?? null;
  if (app === null) return null;
  return { whop: c.whopClients, app, gap: c.whopClients - app };
}

export interface ActivationRow {
  segment: string;
  persons: number;
  targetAdded: number;
  firstAlert: number;
  usernameEntered: number;
}

/** Activation agrégée par segment, « tous » ou « depuis le 28/07 » (recent=1). */
export function aggregateActivation(
  rows: readonly {
    segment: string;
    recent: number;
    persons: number;
    targetAdded: number;
    firstAlert: number;
    usernameEntered: number;
  }[],
  recentOnly: boolean,
): ActivationRow[] {
  const bySeg = new Map<string, ActivationRow>();
  for (const r of rows) {
    if (r.segment === "hors_inscription") continue;
    if (recentOnly && r.recent !== 1) continue;
    const cur =
      bySeg.get(r.segment) ??
      { segment: r.segment, persons: 0, targetAdded: 0, firstAlert: 0, usernameEntered: 0 };
    cur.persons += r.persons;
    cur.targetAdded += r.targetAdded;
    cur.firstAlert += r.firstAlert;
    cur.usernameEntered += r.usernameEntered;
    bySeg.set(r.segment, cur);
  }
  return [...bySeg.values()].sort(
    (a, b) =>
      ACTIVATION_SEGMENT_ORDER.indexOf(a.segment) -
      ACTIVATION_SEGMENT_ORDER.indexOf(b.segment),
  );
}

// ─── Onglet OFFRES & TESTS : les taux et le verdict du test A/B ──────────────
// Ici et non dans le composant pour que l'onglet et l'outil MCP `offres`
// calculent la même complétion, les mêmes cibles par client, le même seuil.

/**
 * `soft`/`hard` sont les valeurs ÉMISES depuis le 08/08 : les renommer casserait
 * l'appariement avec l'historique. Mais les mots ne décrivent plus rien — le
 * 06/09 le bras « souple » a perdu son palier gratuit et est devenu bloquant lui
 * aussi. L'écran ne nomme donc plus le TRAITEMENT (qui change), il nomme ce qui
 * ne change pas : le nombre de cibles. Ce que le bras vend est lu dans la donnée.
 */
export const AB_ARM_LABELS: Record<string, string> = {
  soft: "A — 1 cible",
  hard: "B — 3 cibles",
};

/** Les deux TYPES de paywall (pas des variantes de test). */
export const PAYWALL_TYPE_LABELS: Record<string, string> = {
  gate: "Bloquant (gate)",
  upsell: "Appoint (upsell)",
  "(sans variante)": "Type inconnu",
  "(inconnu)": "Type inconnu",
};

/** Type de scan (coût d'infrastructure) → libellé. */
export const SCAN_KIND_LABELS: Record<string, string> = {
  light: "Scan léger (cible gratuite)",
  full: "Scan complet (détecte les désabonnements)",
  "(autre)": "Autre",
};

/** Sous ce nombre d'exposés PAR BRAS, aucune comparaison n'a de sens. */
export const AB_THRESHOLD = 330;

/**
 * MARQUEUR DE RUPTURE — correctif SERVEUR du tirage de bras. Vérifié en prod le
 * 09/08 : dernière bascule à l'identification le 07/08 22:02:46.735 UTC,
 * première identification propre le 08/08 10:24:45.484 UTC. Non datable par
 * `app_version` : la même build client (20260806-1724) est des deux côtés de la
 * rupture. Écrit en dur, comme AB_THRESHOLD : c'est un fait d'observation daté,
 * pas une donnée que le cache saurait recalculer.
 */
export const AB_BREAK_LABEL = "8 août 2026, 10 h 24 UTC";

/** Ratio en % (1 décimale) tolérant au 0. */
export function ratePct(num: number, den: number): number | null {
  return den > 0 ? Math.round((num / den) * 1000) / 10 : null;
}

/** Types de paywall : complétion (payés ÷ checkouts) et cibles par client. */
export function paywallTypeRows<
  T extends { exposed: number; checkouts: number; paid: number; clientTargets: number },
>(rows: readonly T[]): (T & { completion: number | null; targetsPerClient: number | null })[] {
  return rows.map((v) => ({
    ...v,
    completion: ratePct(v.paid, v.checkouts),
    targetsPerClient: v.paid > 0 ? Math.round((v.clientTargets / v.paid) * 10) / 10 : null,
  }));
}

/**
 * Bras du test : complétion et cibles PAYANTES par client. Chaque taux est
 * calculé UNE fois ici, puis passé au garde-fou avec la valeur affichée (cf
 * `abArmChecks`) : seule façon d'attraper une erreur d'unité.
 */
export function abArmRows<
  T extends { checkouts: number; paid: number; clientTargets: number; armTargets: number },
>(rows: readonly T[]): (T & { completion: number | null; targetsPerClient: number | null })[] {
  return rows.map((a) => ({
    ...a,
    completion: ratePct(a.paid, a.checkouts),
    // Cibles PAYANTES par client : cibles ajoutées par les clients APRÈS
    // leur paiement ÷ clients. Un bras qui n'émet AUCUN target_added n'a pas
    // « 0 cible par client », il n'est pas mesuré → tiret.
    targetsPerClient:
      a.paid > 0 && a.armTargets > 0
        ? Math.round((a.clientTargets / a.paid) * 100) / 100
        : null,
  }));
}

/** Le garde-fou du tableau des bras : l'affiché contre le recalculé. */
export function abArmChecks(
  arms: readonly {
    variant: string;
    exposed: number;
    paywallViewers: number;
    checkouts: number;
    paid: number;
    paidWithoutCheckout: number;
    clientTargets: number;
    armTargets: number;
    completion: number | null;
    targetsPerClient: number | null;
  }[],
): CoherenceCheck[] {
  return abArmCoherenceChecks(
    arms.map((a) => ({
      variant: a.variant,
      exposed: a.exposed,
      paywallViewers: a.paywallViewers,
      checkouts: a.checkouts,
      paid: a.paid,
      paidWithoutCheckout: a.paidWithoutCheckout,
      clientTargets: a.clientTargets,
      armTargets: a.armTargets,
      shownCompletionPct: a.completion,
      shownTargetsPerClient: a.targetsPerClient,
    })),
  );
}

/**
 * Où en est le test : effectif du plus petit bras, concluant ou non (seuil par
 * bras), recrues manquantes, personnes écartées faute de bras stable.
 *
 * Les écartées se ventilent : un bras qui diverge entre DEUX `$device_id` est une
 * fusion d'identités PostHog (attendu, non actionnable) ; sur un SEUL appareil,
 * l'app a re-tiré le bras d'une personne déjà assignée — le seul sous-total sur
 * lequel le produit peut agir.
 */
export function abArmSummary(
  arms: readonly {
    exposed: number;
    excludedFlippers: number;
    excludedFlippersMultiDevice: number;
    excludedFlippersSameDevice: number;
  }[],
): {
  minExposed: number;
  concluant: boolean;
  remaining: number;
  excluded: number;
  excludedMultiDevice: number;
  excludedSameDevice: number;
} {
  const minExposed = arms.length > 0 ? Math.min(...arms.map((a) => a.exposed)) : 0;
  return {
    minExposed,
    concluant: arms.length >= 2 && minExposed >= AB_THRESHOLD,
    // Personnes restantes à recruter, tous bras confondus, pour atteindre le seuil.
    remaining: arms.reduce(
      (sum, a) => sum + Math.max(0, AB_THRESHOLD - a.exposed),
      arms.length < 2 ? AB_THRESHOLD : 0,
    ),
    excluded: arms.reduce((sum, a) => sum + a.excludedFlippers, 0),
    excludedMultiDevice: arms.reduce((sum, a) => sum + a.excludedFlippersMultiDevice, 0),
    excludedSameDevice: arms.reduce((sum, a) => sum + a.excludedFlippersSameDevice, 0),
  };
}

/**
 * Net par ASSIGNÉ : le dénominateur est l'assignation, pas la vue du paywall —
 * la comparaison en intention de traiter, la seule que la randomisation garantit
 * non biaisée. `null` sans assigné.
 */
export function netPerAssigned(net: number, assigned: number): number | null {
  return assigned > 0 ? Math.round((net / assigned) * 100) / 100 : null;
}

/** Coût des scans, léger puis complet ; chiffré seulement si cost_usd est émis. */
export function scanCostRows<T extends { kind: string; runs: number; withCost: number }>(
  rows: readonly T[],
): { rows: T[]; anyRuns: boolean; anyCost: boolean } {
  const order = ["light", "full", "(autre)"];
  return {
    rows: [...rows].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind)),
    anyRuns: rows.some((r) => r.runs > 0),
    anyCost: rows.some((r) => r.withCost > 0),
  };
}

// ─── Onglet ACQUISITION ──────────────────────────────────────────────────────

/**
 * Récompenses en nature : où en est la créatrice la plus proche d'un palier, en
 * % du seuil (1 décimale). `null` sans cumul ou sans seuil — jamais un 0 inventé.
 */
export function natureClosestPct(closestCumul: number | null, seuilVues: number): number | null {
  return closestCumul !== null && seuilVues > 0
    ? Math.round((closestCumul / seuilVues) * 1000) / 10
    : null;
}

// ─── Onglet SANTÉ PRODUIT ────────────────────────────────────────────────────
// Ici et non dans le composant pour que l'onglet et l'outil MCP `sante_produit`
// ventilent les scans, déduisent les bloqués par le paywall et jugent la
// première recherche de la même façon.

/** Résultats de recherche de compte (`handle_search_result.result`). */
export const SEARCH_RESULT_LABELS: Record<string, string> = {
  found: "Trouvé",
  private: "Compte privé",
  not_found: "Introuvable",
  error: "Erreur",
  // Émis « paywalled » à venir (dev) : la ligne devient mesurée au lieu de déduite.
  paywalled: "Bloqués par le paywall avant résultat",
};

/** Déclenchements de scan (`reason`), scheduled_full en tête (détecte les unfollows). */
const SCAN_REASON_ORDER = ["scheduled_full", "scheduled_light", "baseline", "manual_refresh"];
export const SCAN_REASON_LABELS: Record<string, string> = {
  scheduled_full: "Planifié complet",
  scheduled_light: "Planifié léger",
  baseline: "Baseline",
  manual_refresh: "Rafraîchissement manuel",
};

/** Résultats de scan (success/error) — libellés lisibles pour le détail par raison. */
export const SCAN_RESULT_LABELS: Record<string, string> = {
  success: "Réussi",
  error: "Erreur",
  timeout: "Délai dépassé",
  "(sans result)": "Sans résultat émis",
};

/** Un result de scan qui n'est ni un succès ni un vide compte comme un échec. */
export function isScanFailure(result: string): boolean {
  return result !== "success" && result !== "(sans result)";
}

/**
 * Fiabilité des scans ventilée par DÉCLENCHEMENT (`reason`) : baseline /
 * scheduled_light / scheduled_full / manual_refresh (émis depuis le 28/07).
 * scheduled_full est le scan qui détecte les désabonnements → mis en évidence.
 * Le détail par result (réussi / erreur) reste sous chaque déclenchement.
 */
export function scansByReason(
  rows: readonly { reason: string | null; result: string; runs: number }[],
): {
  reason: string;
  runs: number;
  failures: number;
  /** Taux d'échec en % (1 décimale) ; null sans exécution. */
  rate: number | null;
  results: { result: string; runs: number }[];
  isUnfollowScan: boolean;
}[] {
  const byReason = new Map<
    string,
    { runs: number; failures: number; results: { result: string; runs: number }[] }
  >();
  for (const r of rows) {
    const reason = r.reason ?? "(sans reason)";
    const cur = byReason.get(reason) ?? { runs: 0, failures: 0, results: [] };
    cur.runs += r.runs;
    if (isScanFailure(r.result)) cur.failures += r.runs;
    const ex = cur.results.find((x) => x.result === r.result);
    if (ex) ex.runs += r.runs;
    else cur.results.push({ result: r.result, runs: r.runs });
    byReason.set(reason, cur);
  }
  return [...byReason.entries()]
    .map(([reason, x]) => ({
      reason,
      runs: x.runs,
      failures: x.failures,
      rate: x.runs > 0 ? Math.round((x.failures / x.runs) * 1000) / 10 : null,
      results: x.results.sort((a, b) => b.runs - a.runs),
      isUnfollowScan: reason === "scheduled_full",
    }))
    .sort((a, b) => {
      const oa = SCAN_REASON_ORDER.indexOf(a.reason);
      const ob = SCAN_REASON_ORDER.indexOf(b.reason);
      return (oa === -1 ? 99 : oa) - (ob === -1 ? 99 : ob) || b.runs - a.runs;
    });
}

/**
 * Résultats de recherche. Les gens sans accès sont BLOQUÉS par le paywall avant
 * que la recherche s'exécute : ce n'est pas un trou de mesure, c'est un choix
 * produit. Tant que le dev n'émet pas result « paywalled », on les DÉDUIT
 * (handle_submitted − handle_search_result) ; dès qu'il l'émet, la ligne est
 * MESURÉE (elle apparaît directement dans les résultats).
 */
export function searchOutcome(
  rows: readonly { result: string; persons: number }[],
  events: readonly { name: string; persons: number }[],
): { measured: boolean; deducedPaywalled: number | null } {
  const personsOf = (event: string) => events.find((e) => e.name === event)?.persons ?? null;
  const submitted = personsOf("handle_submitted");
  const withResult = personsOf("handle_search_result");
  return {
    measured: rows.some((r) => r.result === "paywalled"),
    deducedPaywalled:
      submitted !== null && withResult !== null ? Math.max(0, submitted - withResult) : null,
  };
}

/**
 * Première recherche APRÈS paiement — la demande la plus importante. Exploitable
 * = `found` (un vrai résultat) ; private / not_found / error = un mur. Le taux
 * porte sur les payants qui ont cherché : c'est l'effectif à juger.
 */
export function firstSearchVerdict(d: {
  searched: number;
  results: readonly { result: string; persons: number }[];
}): { found: number; exploitableRate: number | null; sampleSufficient: boolean } {
  const found = d.results.find((r) => r.result === "found")?.persons ?? 0;
  return {
    found,
    exploitableRate: d.searched > 0 ? Math.round((found / d.searched) * 1000) / 10 : null,
    sampleSufficient: d.searched >= MIN_SAMPLE_SIZE,
  };
}

/** La friction d'onboarding est-elle ventilée par étape (propriété émise) ? */
export function frictionStepEmitted(rows: readonly { step: string }[]): boolean {
  return rows.some((r) => r.step !== "(inconnu)" && r.step !== "(absent)");
}
