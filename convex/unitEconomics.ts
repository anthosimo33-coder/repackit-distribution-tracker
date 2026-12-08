/**
 * ÉCONOMIE UNITAIRE de la Vue d'ensemble (hub Analytics) — logique PURE.
 *
 * Marge nette, revenu net, coût créateurs sur une fenêtre ; puis, sur 4 semaines
 * au moins, ce que rapporte un client : valeur de la cohorte − coût
 * d'acquisition = marge par client, et le retour sur acquisition. Ce calcul vivait DANS le composant (`aggregatesFor`
 * d'OverviewTab) : il vit ici pour que l'outil MCP `economie_unitaire` rende les
 * MÊMES nombres que l'écran — le runtime Convex n'importe rien de lib/ ni de
 * components/ (règle A6). L'écran appelle ces fonctions ; il n'en garde que
 * l'affichage.
 *
 * Deux devises, jamais additionnées sans taux : le REVENU (Whop, euros) et la
 * PAIE (créatrices, dollars). Tout montant de paie passe par `toDisplayAmount`,
 * qui le ramène dans la devise du revenu quand le projet a un taux — sinon il
 * reste en dollars et la marge n'existe pas.
 */

import {
  shiftDay,
  sumInWindow,
  windowLengthDays,
  type AnalyticsWindow,
  type DataRange,
} from "./analyticsDates";
import { windowCosts, type AttributionRowLike } from "./attributionWindow";
import { MIN_RESOLVED_DUE } from "./churn";
import { toDisplayAmount, type CurrencyContext, type DisplayAmount } from "./currencyRate";
import { PAY_WINDOW_DAYS } from "./payWindow";

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Un montant de paie est-il SOUSTRACTIBLE du revenu ? Seulement s'il est dans la
 * devise du revenu (même devise, ou converti au taux du projet). Sans taux, il
 * reste en dollars : le soustraire d'euros produirait un nombre faux — la marge,
 * la marge par client et le retour sur acquisition valent alors `null` (« — »),
 * jamais une différence entre deux monnaies.
 */
function soustractible(d: DisplayAmount | null): d is DisplayAmount {
  return d !== null && d.rate !== null;
}
const roundPct = (n: number) => Math.round(n * 10) / 10;

// ─── Évolution vs période précédente ─────────────────────────────────────────

export interface Delta {
  abs: number;
  /** Variation en %. null si la base précédente est nulle (pas de % depuis 0). */
  pct: number | null;
  direction: "up" | "down" | "flat";
}

/**
 * Évolution d'un KPI vs la période précédente. Une base précédente à 0 ne donne
 * PAS +100 % (division par zéro maquillée) mais `pct: null` → l'UI affiche la
 * variation absolue et « — » en relatif.
 */
export function computeDelta(current: number, previous: number): Delta {
  const abs = round2(current - previous);
  return {
    abs,
    pct: previous > 0 ? roundPct((abs / previous) * 100) : null,
    // i18n-exempt: identifiants de direction (up/down/flat) lus par le code, jamais affichés
    direction: abs > 0 ? "up" : abs < 0 ? "down" : "flat",
  };
}

// ─── Garde-fou « clients dashboard vs Whop » ─────────────────────────────────

/** Écart relatif toléré (points de %) entre clients dashboard et Whop. */
export const DASHBOARD_WHOP_TOLERANCE_PCT = 5;
/** Écart ABSOLU toléré (clients). Le masquage exige de franchir % ET absolu. */
export const DASHBOARD_WHOP_TOLERANCE_ABS = 5;

export interface EntreesEcartDashboardWhop {
  /**
   * PostHog : personnes ayant émis un subscription_completed HORS
   * renouvellement sur la fenêtre (QUERIES.newSubscribers). Absent ou null =
   * pas encore mesuré → rien à comparer.
   */
  posthogNewClients?: number | null;
  whopClients: number | null;
  windowReconciliation?: {
    ghostClients: number;
    missingEvents: number;
    unlinkedBeforeBreak: number;
    unlinkedAfterBreak: number;
  };
}

export interface EcartDashboardWhop {
  /** Nouveaux abonnés PostHog (personnes, hors renouvellements). */
  posthogClients: number;
  whopClients: number;
  /** Écart SIGNÉ PostHog − Whop, en personnes. */
  signed: number;
  /** Ce que la décomposition prédit (fantômes − paiements sans event). */
  predicted: number;
  unexplained: number;
  /** Bande d'incertitude (events sans membership_id antérieurs à la rupture). */
  band: number;
  diff: number;
  pct: number;
  /** Events sans membership_id APRÈS la rupture : régression d'instrumentation. */
  regression: boolean;
  /** true = les chiffres par client sont SUSPENDUS. */
  masks: boolean;
}

/**
 * La DÉCISION du contrôle « Clients dashboard vs Whop » — lib/analytics-hub
 * (`buildCoherenceChecks`) en tire son libellé, l'écran et l'outil MCP en tirent
 * la suspension des chiffres par client. `null` = PostHog et/ou Whop absent :
 * rien à comparer, donc rien à suspendre.
 *
 * Même unité des deux côtés (des PERSONNES), même population (de NOUVEAUX
 * clients : hors renouvellements côté PostHog, 1er paiement côté Whop), et
 * masquage seulement si les DEUX seuils sont franchis — sur petits nombres, ±1-2
 * clients ne suspendent rien.
 *
 * Le côté PostHog était l'atteinte brute du funnel, renouvellements compris. La
 * fenêtre de 90 jours glissant, les clients acquis avant son début sortaient du
 * compte Whop mais leurs renouvellements restaient dans celui de PostHog :
 * l'écart grossissait chaque jour sans que rien ne dérive. Relevé du
 * 2026-12-03 : 1 064 contre 940, « inexpliqué 118 », chiffres par client
 * suspendus — pour 955 nouveaux abonnés PostHog, soit 15 d'écart (1,6 %).
 */
export function ecartDashboardWhop(i: EntreesEcartDashboardWhop): EcartDashboardWhop | null {
  const posthogClients = i.posthogNewClients ?? null;
  if (posthogClients === null || i.whopClients === null) return null;
  const rec = i.windowReconciliation;
  // Écart SIGNÉ : les deux termes de la décomposition tirent en sens opposés,
  // les confondre en valeur absolue effacerait justement l'information.
  const signed = posthogClients - i.whopClients;
  // Ce que la décomposition PRÉDIT : les fantômes gonflent, les paiements
  // sans event creusent. Ce qui reste est inexpliqué.
  const predicted = rec ? rec.ghostClients - rec.missingEvents : 0;
  const unexplained = rec ? Math.abs(signed - predicted) : Math.abs(signed);
  // Hors bande = ce que les events non liés de juillet ne peuvent PAS couvrir.
  const band = rec ? rec.unlinkedBeforeBreak : 0;
  const diff = Math.max(0, unexplained - band);
  const pct = Math.round((diff / Math.max(1, i.whopClients)) * 1000) / 10;
  const regression = rec !== undefined && rec.unlinkedAfterBreak > 0;
  const masks =
    regression ||
    (pct > DASHBOARD_WHOP_TOLERANCE_PCT && diff > DASHBOARD_WHOP_TOLERANCE_ABS);
  return {
    posthogClients,
    whopClients: i.whopClients,
    signed,
    predicted,
    unexplained,
    band,
    diff,
    pct,
    regression,
    masks,
  };
}

// ─── Agrégats d'une fenêtre ──────────────────────────────────────────────────

export interface EntreesEconomieUnitaire<T extends AttributionRowLike = AttributionRowLike> {
  /** Nouveaux clients payants par jour Paris (Whop, en PERSONNES). */
  dailyPaidClients: readonly { day: string; clients: number }[];
  revenu:
    | {
        configured: boolean;
        mixedCurrency: boolean;
        dailyNet: readonly { day: string; net: number }[];
      }
    | null
    | undefined;
  attributionRows: readonly T[];
  promoBonusByDay: readonly { day: string; amount: number }[];
  fx: CurrencyContext;
  /** Garde-fou dashboard/Whop en écart : aucune division par client. */
  suspendu: boolean;
}

export interface AgregatsFenetre {
  /** Clients acquis dans la fenêtre (personnes) — le dénominateur. */
  clients: number | null;
  /** Revenu net Whop de la fenêtre (devise du revenu). */
  net: number | null;
  /** Coût créateurs complet (fixe + CPM + bonus + défis), converti. */
  costAll: DisplayAmount | null;
  /** Revenu net − coût converti. */
  marge: number | null;
  promoViews: number;
  canDivide: boolean;
  /** Coût d'acquisition TOTAL de la fenêtre : promo (fixe + CPM) + bonus, converti. */
  acquisitionTotal: DisplayAmount | null;
  /** Coût d'acquisition par client : (promo + bonus) ÷ clients, converti. */
  acquisition: DisplayAmount | null;
  /** Coût complet du moteur par client (warmup inclus), converti. */
  fullEngine: DisplayAmount | null;
  viewsPer: number | null;
}

/**
 * Agrégats d'UNE fenêtre. Appelée pour la fenêtre courante et pour la
 * précédente : c'est ce qui garantit qu'un delta compare deux choses calculées
 * à l'identique.
 *
 * Le dénominateur `clients` est en PERSONNES (cf convex/whopClients) : Σ des
 * jours = whopClientsTotal par construction. On ne divise PAS pendant que le
 * garde-fou suspend ce même nombre.
 */
export function agregatsFenetre<T extends AttributionRowLike>(
  e: EntreesEconomieUnitaire<T>,
  w: AnalyticsWindow | null,
): AgregatsFenetre {
  const clients = sumInWindow(e.dailyPaidClients, w, (d) => d.day, (d) => d.clients);
  const net =
    e.revenu?.configured && !e.revenu.mixedCurrency
      ? sumInWindow(e.revenu.dailyNet, w, (d) => d.day, (d) => d.net)
      : null;
  // Les coûts viennent du POINT UNIQUE (attributionWindow) : les autres onglets
  // lisent le même calcul, donc deux écrans ne peuvent pas afficher deux coûts
  // pour la même période.
  const { promo: promoCost, full: fullCost, bonus, promoViews } = windowCosts(
    e.attributionRows,
    e.promoBonusByDay,
    w,
  );
  // Coût TOTAL en devise du REVENU : c'est le seul terme soustractible du net.
  const costAll =
    fullCost !== null && bonus !== null ? toDisplayAmount(fullCost + bonus, e.fx) : null;
  const marge =
    net !== null && soustractible(costAll)
      ? Math.round((net - costAll.value) * 100) / 100
      : null;
  const canDivide = clients !== null && clients > 0 && !e.suspendu;
  const per = (n: number | null): number | null =>
    n !== null && canDivide ? Math.round((n / (clients as number)) * 100) / 100 : null;
  return {
    clients,
    net,
    costAll,
    marge,
    promoViews,
    canDivide,
    acquisitionTotal: toDisplayAmount(
      promoCost !== null && bonus !== null ? round2(promoCost + bonus) : null,
      e.fx,
    ),
    acquisition: toDisplayAmount(
      promoCost !== null && bonus !== null ? per(promoCost + bonus) : null,
      e.fx,
    ),
    // Le coût complet fenêtré n'inclut PAS les récompenses en nature : dues
    // sans date d'exigibilité exploitable. Le cumul, lui, les porte.
    fullEngine: toDisplayAmount(
      fullCost !== null && bonus !== null ? per(fullCost + bonus) : null,
      e.fx,
    ),
    viewsPer:
      canDivide && promoViews > 0 ? Math.round(promoViews / (clients as number)) : null,
  };
}

// ─── Ce que rapporte un client : la fenêtre de 4 semaines ────────────────────

/** Durée minimale de la fenêtre « Ce que rapporte un client », en jours. */
export const FENETRE_UNITAIRE_JOURS = 28;

/**
 * La fenêtre du rang 2 : la période choisie si elle couvre au moins 4 semaines,
 * sinon les 4 semaines qui finissent avec elle (jamais avant le 1er jour de
 * données).
 *
 * Pourquoi pas la période choisie telle quelle : une vidéo coûte le jour où elle
 * SORT, ses clients paient les jours SUIVANTS. Sur 7 jours, le coût d'une
 * semaine est divisé par des clients amenés en partie par les vidéos de la
 * semaine d'avant. Relevé Snytch du 2026-12-08 : le coût d'acquisition par
 * semaine valait 3,19 € du 11 au 17/11 (ban, 21 vidéos payées) puis 43,66 € du
 * 25/11 au 01/12, sans que rien ne change dans la production — et l'écran
 * affichait 17,60 € pour une moyenne de 4 semaines à 19,89 €. Sur 4 semaines, le
 * décalage pèse peu.
 */
export function fenetreUnitaire(
  w: AnalyticsWindow | null,
  donnees: DataRange | null,
): AnalyticsWindow | null {
  if (w === null) return null;
  if (windowLengthDays(w) >= FENETRE_UNITAIRE_JOURS) return w;
  const from = shiftDay(w.to, -(FENETRE_UNITAIRE_JOURS - 1));
  return {
    from: donnees !== null && from < donnees.first ? donnees.first : from,
    to: w.to,
  };
}

/**
 * Jusqu'à quand le coût d'une fenêtre peut encore monter. Le coût est rangé au
 * jour de PUBLICATION, mais le CPM et les bonus courent jusqu'à J+30
 * (PAY_WINDOW_DAYS) : le coût des vidéos sorties le dernier jour se fige 30 jours
 * plus tard. `null` quand cette date est passée — le coût est définitif.
 */
export function coutOuvertJusquau(
  w: AnalyticsWindow | null,
  aujourdhui: string,
): string | null {
  if (w === null) return null;
  const fige = shiftDay(w.to, PAY_WINDOW_DAYS);
  return fige > aujourdhui ? fige : null;
}

/**
 * La cohorte d'abonnements acquis dans la fenêtre, telle que `getChurn` la rend
 * (`renewals`) : tous les abonnements dont le 1er encaissement tombe dedans, et
 * tout ce qu'ils ont payé DEPUIS.
 */
export interface CohorteFenetre {
  /** Abonnements de la cohorte ayant payé — anciens clients revenus compris. */
  payingMembers: number;
  /** Abonnements dont au moins un paiement compte au net (litiges exclus). */
  securedMembers: number;
  /** Net encaissé à ce jour par la cohorte, renouvellements compris. */
  netTotal: number;
  /** Net projeté par abonnement au taux de renouvellement résolu. */
  projectedPerClientResolved: number | null;
  renewalRateResolved: number | null;
  resolvedDueCount: number;
  /** > 1 devise : aucun montant additionnable (A5). */
  securedCurrencies: string[];
  /** Abonnements dont TOUT l'argent est en litige : hors de l'encaissé, nommés à part. */
  atRiskOnlyMembers: number;
}

export interface ValeurClient {
  /** Abonnements pris dans la fenêtre (retours compris). */
  abonnements: number | null;
  /** Net encaissé à ce jour par ces abonnements. */
  encaisse: number | null;
  /**
   * Net projeté pour ces abonnements. null quand le taux de renouvellement
   * n'est pas concluant (moins de MIN_RESOLVED_DUE échéances tranchées).
   */
  projete: number | null;
  /** Le taux qui porte la projection (fraction 0–1), null sans projection. */
  tauxRenouvellement: number | null;
  /** Encaissé ÷ nouveaux clients. */
  valeurEncaissee: number | null;
  /** Projeté ÷ nouveaux clients. */
  valeurProjetee: number | null;
  /** La valeur de l'équation : projetée si elle existe, sinon encaissée. */
  valeur: number | null;
  projetee: boolean;
  /** valeur − coût d'acquisition. */
  margeParClient: number | null;
  retourProjete: number | null;
  retourEncaisse: number | null;
}

const ratio2 = (a: number | null, b: number | null): number | null =>
  a !== null && b !== null && b > 0 ? Math.round((a / b) * 100) / 100 : null;

/**
 * Ce que rapporte un client acquis dans la fenêtre, contre ce qu'il a coûté.
 *
 * L'ancienne équation divisait le revenu ENCAISSÉ dans la période par les
 * nouveaux clients de la période. Ce revenu est aux deux tiers fait des
 * renouvellements de clients acquis AVANT (Snytch, 02→08/12 : 998,77 € sur
 * 1 557,40 €) : il ne doit rien aux vidéos de la période. Le « retour sur
 * acquisition » affiché (2,1×) prêtait aux vidéos de la semaine l'argent de
 * celles des mois passés ; le vrai retour de la cohorte était 0,99× encaissé,
 * 1,12× projeté.
 *
 * La valeur est donc celle de la COHORTE : tout ce que les abonnements pris dans
 * la fenêtre ont payé depuis (`encaisse`), et ce qu'ils paieront au taux de
 * renouvellement observé (`projete`).
 *
 * DÉNOMINATEUR. Valeur et coût sont divisés par le MÊME nombre : les nouveaux
 * clients (personnes jamais payantes avant, `cur.clients`). Le numérateur de la
 * valeur compte TOUS les abonnements de la fenêtre, anciens clients revenus
 * compris : leur retour a coûté les mêmes vidéos. Le retour sur acquisition
 * (valeur ÷ coût) ne dépend donc pas de l'unité — c'est l'argent de la cohorte
 * divisé par l'argent dépensé pour l'acquérir.
 *
 * La projection ne descend jamais sous l'encaissé : elle part du net moyen par
 * paiement, et une cohorte qui a déjà plus payé que ce rythme ne « perd » pas
 * d'argent en étant projetée.
 */
export function valeurClient(
  cur: AgregatsFenetre,
  cohorte: CohorteFenetre | null | undefined,
): ValeurClient {
  const clients = cur.canDivide ? cur.clients : null;
  const melangees = cohorte != null && cohorte.securedCurrencies.length > 1;
  const encaisse = cohorte != null && !melangees ? round2(cohorte.netTotal) : null;
  const concluant =
    cohorte != null && !melangees && cohorte.resolvedDueCount >= MIN_RESOLVED_DUE;
  const projete =
    concluant && encaisse !== null && cohorte.projectedPerClientResolved !== null
      ? round2(
          Math.max(encaisse, cohorte.projectedPerClientResolved * cohorte.securedMembers),
        )
      : null;
  const par = (n: number | null) =>
    n !== null && clients !== null && clients > 0 ? round2(n / clients) : null;
  const valeurEncaissee = par(encaisse);
  const valeurProjetee = par(projete);
  const valeur = valeurProjetee ?? valeurEncaissee;
  const acquisition = soustractible(cur.acquisition) ? cur.acquisition.value : null;
  return {
    abonnements: cohorte != null ? cohorte.payingMembers : null,
    encaisse,
    projete,
    tauxRenouvellement: projete !== null ? cohorte?.renewalRateResolved ?? null : null,
    valeurEncaissee,
    valeurProjetee,
    valeur,
    projetee: valeurProjetee !== null,
    margeParClient:
      valeur !== null && acquisition !== null ? round2(valeur - acquisition) : null,
    retourProjete: ratio2(valeurProjetee, acquisition),
    retourEncaisse: ratio2(valeurEncaissee, acquisition),
  };
}

export interface PointCout {
  from: string;
  to: string;
  /** Coût d'acquisition par client sur [from, to], converti. */
  acquisition: DisplayAmount | null;
  clients: number | null;
}

/**
 * `n` fenêtres de `longueur` jours dont les fins sont espacées de `pas` jours,
 * la dernière finissant à `fin`, plus ancienne d'abord. Une fenêtre qui commence
 * avant le 1er jour de données est écartée : elle diviserait un coût incomplet
 * par des clients incomplets, sans rien pour le dire.
 *
 * Sert deux fois : la courbe du coût d'acquisition sur 4 semaines glissantes, et
 * les 6 semaines qui montrent pourquoi on ne le lit pas à la semaine.
 */
export function serieCoutAcquisition<T extends AttributionRowLike>(
  e: EntreesEconomieUnitaire<T>,
  opts: { fin: string; longueur: number; n: number; pas: number; donnees: DataRange | null },
): PointCout[] {
  const out: PointCout[] = [];
  for (let k = opts.n - 1; k >= 0; k--) {
    const to = shiftDay(opts.fin, -k * opts.pas);
    const from = shiftDay(to, -(opts.longueur - 1));
    if (opts.donnees !== null && from < opts.donnees.first) continue;
    const a = agregatsFenetre(e, { from, to });
    out.push({ from, to, acquisition: a.acquisition, clients: a.clients });
  }
  return out;
}

// ─── Revenu net par origine ──────────────────────────────────────────────────

export interface RevenuParOrigine {
  /** 1ers paiements d'abonnement (subscription_create). */
  nouveaux: number;
  /** Renouvellements et changements d'offre (subscription_cycle / _update). */
  renouvellements: number;
  /** Paiements importés avant la capture de billing_reason. */
  nonRattaches: number;
}

/**
 * Le revenu net de la fenêtre ventilé par origine. Le revenu net seul ne dit
 * pas d'où vient l'argent : deux tiers de renouvellements et un tiers de
 * nouveaux clients ne se pilotent pas comme l'inverse. null sans série.
 */
interface NetParOrigineJour {
  day: string;
  newNet: number;
  renewalNet: number;
  unknownNet: number;
}

export function revenuParOrigine(
  rows: readonly NetParOrigineJour[] | null | undefined,
  w: AnalyticsWindow | null,
): RevenuParOrigine | null {
  if (rows == null || w === null) return null;
  const somme = (f: (r: NetParOrigineJour) => number) =>
    round2(sumInWindow(rows, w, (r) => r.day, f) ?? 0);
  return {
    nouveaux: somme((r) => r.newNet),
    renouvellements: somme((r) => r.renewalNet),
    nonRattaches: somme((r) => r.unknownNet),
  };
}
