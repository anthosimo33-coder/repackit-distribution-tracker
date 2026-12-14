import {
  adminViewAsMoneyQuery,
  creatorQuery,
  e2eMutation,
  permissionMutation,
  permissionQuery,
  type ProjectQueryCtx,
  creatorScopeFor,
  requireCreatorInScope,
} from "./functions";
import { isInCreatorScope } from "./creatorScope";
import { internal } from "./_generated/api";
import {
  computeLivePricingBreakdown,
  computeCyclePricingBreakdown,
  loadCreatorPayrollSources,
  loadProjectPublications,
  newViewsCache,
  type AssignmentViewsCache,
  assignmentPublishedAt,
  syncBonusUnlocks,
  MAX_PAY_PER_VIDEO_EUR,
  type PricingBreakdown,
} from "./pricing";
import {
  calcCycle,
  cycleWindow,
  cyclePeriodKey,
  cycleIndexOf,
  CYCLE_LENGTH_MS,
  payAnchorOf,
} from "./payCycle";
import { paidBeforePayWindow } from "./payWindow";
import {
  invalidatePayCaches,
  readDashboardCache,
  readPayEpoch,
  readPaymentRows,
  writeDashboardCacheIfChanged,
} from "./dashboardCache";
import { resolveCreatorKind } from "./roles";
import { missionLabelFor } from "./missionLabel";
import {
  monthLabelFr,
  monthsDue,
  retainerAmountFor,
} from "./talentRetainer";
import { ConvexError, v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { ERR, err } from "./errorCodes";
import type { Plateforme } from "./platforms";
import { creatorPayCurrency } from "./creatorPayCurrency";
import { payCurrencyFactor, resolvePayCurrency } from "./payCurrency";
import { boardForCreator } from "./leaderboardView";

/**
 * P8 — Paiements (accrual). LOGIQUE D'ARGENT : chaque montant crédité est
 * calculé SERVEUR (jamais un montant fourni par le client) et l'accrual est
 * IDEMPOTENT (revalider / recalculer ne crédite jamais deux fois).
 *
 * Ce module porte : le calcul de période, la réplique serveur de
 * computeEarnings (règle A6 — un module convex/ ne peut pas importer lib/, cf
 * isFormatAllowedOnPlatform / normalizeSourceId / warmup), et les helpers
 * d'upsert de lineItems (base + bonus) appelés par assignments.validate /
 * assignments.computeViewBonus.
 */

type LineItem = {
  // Optionnel : un palier bonus cumulé (bonus_tier) n'a pas d'assignment.
  assignmentId?: Id<"assignments">;
  /** Phrase FIGÉE au paiement (français). Repli d'affichage, jamais réécrite. */
  label: string;
  /** Données structurées — le libellé est recomposé à l'affichage (cf schema). */
  detail?: {
    videoCount?: number;
    views?: number;
    cycleIndex?: number;
    challengeName?: string;
    carriedOver?: boolean;
  };
  amount: number;
  // base/bonus = LEGACY ; fixed/cpm + bonus_tier = pricing GELÉ au paiement ;
  // clip = montant fixe par clip (clippeur) ; retainer = forfait de cycle
  // (talent) ; challenge = prime d'une victoire de défi, UNE LIGNE PAR VICTOIRE ;
  // video_bonus = bonus PAR VIDÉO (seuils de vues d'une vidéo), UNE LIGNE PAR
  // VIDÉO. Cf schema.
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
  // Chantier C — plateforme du post pour les lineItems "base" (paiement PAR
  // POST : N bases/assignment, 1 par cible). Absent sur les bonus (1/assignment)
  // et les bases legacy (mono-compte).
  platform?: Plateforme;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Période d'accrual "YYYY-MM" (UTC, déterministe — aligné sur todayKey/warmup). */
export function periodOf(now: number): string {
  const d = new Date(now);
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  return `${d.getUTCFullYear()}-${m}`;
}

// ─── Réplique serveur de lib/earnings.computeEarnings (règle A6) ──────────────
// DOIT rester identique à lib/earnings.ts (testé Vitest là-bas). Modèle :
//   base = basePerPost ; viewBonus = (viewBonusPer1k ?? 0) × vues / 1000 ;
//   bounty = somme des primes dont le seuil est atteint ; total = base+viewBonus+bounty.
export type RateSnapshot = {
  basePerPost: number;
  viewBonusPer1k?: number;
  bounties?: Array<{ thresholdViews: number; amount: number }>;
};

export interface Earnings {
  base: number;
  viewBonus: number;
  bounty: number;
  total: number;
}

export function computeEarnings(rate: RateSnapshot, views: number): Earnings {
  const v = Math.max(0, views);
  const base = round2(rate.basePerPost);
  const viewBonus = round2(((rate.viewBonusPer1k ?? 0) * v) / 1000);
  const bounty = round2(
    (rate.bounties ?? [])
      .filter((b) => v >= b.thresholdViews)
      .reduce((sum, b) => sum + b.amount, 0),
  );
  const rawTotal = round2(base + viewBonus + bounty);
  // Plafond 150 $/vidéo (RÉPLIQUE lib/earnings, A6) : cape le bonus (viewBonus
  // puis primes) → l'accrual (assignments.computeViewBonus = viewBonus+bounty)
  // est capé À LA SOURCE, base + bonus ≤ 150.
  if (rawTotal <= MAX_PAY_PER_VIDEO_EUR) {
    return { base, viewBonus, bounty, total: rawTotal };
  }
  const room = Math.max(0, round2(MAX_PAY_PER_VIDEO_EUR - base));
  const cappedViewBonus = Math.min(viewBonus, room);
  const cappedBounty = Math.min(bounty, round2(room - cappedViewBonus));
  return {
    base,
    viewBonus: cappedViewBonus,
    bounty: cappedBounty,
    total: round2(base + cappedViewBonus + cappedBounty),
  };
}

const recomputeTotal = (lineItems: LineItem[]): number =>
  round2(lineItems.reduce((s, li) => s + li.amount, 0));

/** Le paiement (projectId, creatorId, period) — créé s'il n'existe pas. */
export async function getOrCreatePayment(
  ctx: MutationCtx,
  args: {
    projectId: Id<"projects">;
    creatorId: Id<"creators">;
    period: string;
    now: number;
  },
): Promise<Doc<"payments">> {
  const existing = (
    await ctx.db
      .query("payments")
      .withIndex("by_creator", (q) => q.eq("creatorId", args.creatorId))
      .collect()
  ).find((p) => p.projectId === args.projectId && p.period === args.period);
  if (existing) return existing;
  const id = await ctx.db.insert("payments", {
    projectId: args.projectId,
    creatorId: args.creatorId,
    period: args.period,
    lineItems: [],
    totalDue: 0,
    status: "accruing",
    createdAt: args.now,
  });
  return (await ctx.db.get(id))!;
}

/**
 * Crédite la lineItem de BASE d'un assignment validé sur le paiement de la
 * période courante. IDEMPOTENT : si une lineItem "base" existe déjà pour cet
 * assignmentId, no-op (revalider ne crédite jamais deux fois).
 */
export async function accrueBaseLineItem(
  ctx: MutationCtx,
  args: {
    projectId: Id<"projects">;
    creatorId: Id<"creators">;
    assignmentId: Id<"assignments">;
    label: string;
    amount: number;
    now: number;
    // Chantier C — PAR POST : 1 base par (assignment, plateforme). Omis = base
    // unique legacy (idempotence par assignment seul).
    platform?: Plateforme;
  },
): Promise<void> {
  // Guard C — un assignment à pricingSnapshot relève du NOUVEAU modèle (paie
  // calculée à la lecture + gelée au paiement) : JAMAIS de lineItem legacy, même
  // si un futur appelant nous invoque par erreur (anti double paiement).
  const a = await ctx.db.get(args.assignmentId);
  if (a?.pricingSnapshot !== undefined) return;
  // Guard D — SYMÉTRIQUE de Guard C, pour le 3e modèle. Un assignment à
  // `clipRateSnapshot` est payé au CLIP (accrueClipLineItem) : lui écrire une
  // base legacy en plus produirait une ligne à 0 $ dans le grand livre, qui se
  // lirait « ce clip vaut zéro » à côté de sa vraie ligne, et que n'importe
  // quelle agrégation future ramasserait. Avec ce guard, les trois modèles sont
  // mutuellement exclusifs PAR CONSTRUCTION au lieu de se superposer.
  if (a?.clipRateSnapshot !== undefined) return;
  const period = periodOf(args.now);
  const payment = await getOrCreatePayment(ctx, {
    projectId: args.projectId,
    creatorId: args.creatorId,
    period,
    now: args.now,
  });
  // Idempotence PAR POST : une base déjà présente pour ce (assignment, plateforme)
  // → no-op. Plateformes distinctes → N bases distinctes (N × base).
  const alreadyBilled = payment.lineItems.some(
    (li) =>
      li.assignmentId === args.assignmentId &&
      li.kind === "base" &&
      li.platform === args.platform,
  );
  if (alreadyBilled) return;
  const lineItems: LineItem[] = [
    ...payment.lineItems,
    {
      assignmentId: args.assignmentId,
      label: args.label,
      amount: round2(args.amount),
      kind: "base",
      platform: args.platform,
    },
  ];
  await ctx.db.patch(payment._id, {
    lineItems,
    totalDue: recomputeTotal(lineItems),
  });
}

/**
 * Crédite la ligne d'un CLIP publié — le 3e modèle de rémunération.
 *
 * UNE LIGNE PAR CLIP, PAS PAR CIBLE. L'accrual partenaire est clé par
 * (assignment, plateforme) parce qu'il paie chaque post ; le clippeur est payé
 * au clip monté, qu'il sorte sur une ou deux plateformes. L'idempotence porte
 * donc sur `assignmentId` SEUL, et la ligne ne porte pas de `platform`.
 *
 * ⚠️ `MAX_PAY_PER_VIDEO_EUR` NE S'APPLIQUE PAS ICI, et c'est délibéré : ce
 * plafond protège d'une dérive du CPM (un montant calculé sur des vues). Le
 * tarif d'un clip est un montant unitaire fixe réglé par l'admin — le caper
 * amputerait silencieusement un tarif volontaire. Câblé explicitement plutôt que
 * laissé à l'héritage : le montant passe tel quel, quel qu'il soit.
 */
export async function accrueClipLineItem(
  ctx: MutationCtx,
  args: {
    projectId: Id<"projects">;
    creatorId: Id<"creators">;
    assignmentId: Id<"assignments">;
    label: string;
    amount: number;
    now: number;
  },
): Promise<void> {
  // Défense en profondeur : un assignment qui porterait AUSSI un pricingSnapshot
  // serait le chemin du double paiement clip + CPM. Impossible par construction
  // (assignScriptToRush n'en pose jamais, et une spec le prouve) — on refuse
  // quand même plutôt que de payer deux fois.
  const a = await ctx.db.get(args.assignmentId);
  if (a?.pricingSnapshot !== undefined) return;
  const payment = await getOrCreatePayment(ctx, {
    projectId: args.projectId,
    creatorId: args.creatorId,
    period: periodOf(args.now),
    now: args.now,
  });
  const already = payment.lineItems.some(
    (li) => li.assignmentId === args.assignmentId && li.kind === "clip",
  );
  if (already) return;
  const lineItems: LineItem[] = [
    ...payment.lineItems,
    {
      assignmentId: args.assignmentId,
      label: args.label,
      amount: round2(args.amount),
      kind: "clip",
    },
  ];
  await ctx.db.patch(payment._id, {
    lineItems,
    totalDue: recomputeTotal(lineItems),
  });
}

/**
 * FORFAIT MENSUEL d'un talent — la ligne due pour UN mois, ou `null`.
 *
 * SOURCE UNIQUE lue par l'écran (mois « dus ») ET par le gel
 * (`markTalentMonthPaid`). Si les deux la calculaient séparément, l'admin
 * finirait par payer un montant différent de celui qu'il a lu — la divergence
 * que `convex/clipQuota.ts` a été créé pour empêcher côté quota.
 *
 * AUCUNE CONDITION DE LIVRAISON. Le mois est dû parce qu'il a couru, pas parce
 * qu'un nombre de rushes a été atteint : l'écran affiche le compte de rushes à
 * côté du montant, et c'est l'admin qui décide de payer ou non. Un mois sans
 * aucun rush porte donc quand même sa ligne — c'est précisément le cas où
 * l'admin doit voir « 0 rush » avant de poser son geste.
 *
 * ⚠️ Le libellé porte le MOIS, pas un numéro de cycle : c'est ce que la personne
 * payée lit sur son récap, et « cycle 3 » ne veut rien dire pour elle.
 */
export function retainerLineFor(
  creator: Doc<"creators">,
  period: string,
): LineItem | null {
  const montant = retainerAmountFor(creator);
  if (montant === null) return null;
  return {
    label: `Forfait — ${monthLabelFr(period)}`,
    amount: montant,
    kind: "retainer",
  };
}

/**
 * Crédite/MET À JOUR la lineItem de BONUS d'un assignment. UN seul bonus par
 * assignment : recalcul = REMPLACEMENT de la ligne (jamais d'ajout). Attaché au
 * paiement portant déjà la base de cet assignment (base + bonus regroupés même
 * si le bonus est calculé un mois plus tard), sinon à la période courante.
 */
export async function upsertBonusLineItem(
  ctx: MutationCtx,
  args: {
    projectId: Id<"projects">;
    creatorId: Id<"creators">;
    assignmentId: Id<"assignments">;
    label: string;
    amount: number;
    now: number;
  },
): Promise<void> {
  // Guard C (cf accrueBaseLineItem) — pricingSnapshot ⇒ bonus dérivé du moteur.
  const a = await ctx.db.get(args.assignmentId);
  if (a?.pricingSnapshot !== undefined) return;
  const creatorPayments = (
    await ctx.db
      .query("payments")
      .withIndex("by_creator", (q) => q.eq("creatorId", args.creatorId))
      .collect()
  ).filter((p) => p.projectId === args.projectId);
  const payment =
    creatorPayments.find((p) =>
      p.lineItems.some(
        (li) => li.assignmentId === args.assignmentId && li.kind === "base",
      ),
    ) ??
    (await getOrCreatePayment(ctx, {
      projectId: args.projectId,
      creatorId: args.creatorId,
      period: periodOf(args.now),
      now: args.now,
    }));
  // Remplacement : on retire l'éventuel bonus existant de cet assignment.
  const others = payment.lineItems.filter(
    (li) => !(li.assignmentId === args.assignmentId && li.kind === "bonus"),
  );
  const lineItems: LineItem[] = [
    ...others,
    {
      assignmentId: args.assignmentId,
      label: args.label,
      amount: round2(args.amount),
      kind: "bonus",
    },
  ];
  await ctx.db.patch(payment._id, {
    lineItems,
    totalDue: recomputeTotal(lineItems),
  });
}

// ─── Modèle PRICING — gel au paiement + enrichissement à la lecture ──────────

/** assignmentIds déjà couverts par des lineItems LEGACY (Guard B — disjonction). */
function legacyAssignmentIds(p: Doc<"payments">): Set<string> {
  return new Set(
    p.lineItems
      .filter(
        (li) =>
          (li.kind === "base" || li.kind === "bonus") &&
          li.assignmentId !== undefined,
      )
      .map((li) => li.assignmentId as string),
  );
}

/**
 * Construit les lineItems PRICING GELÉES (fixed/cpm + bonus_tier cash) à partir
 * de la paie live de la période. Utilisé au paiement (markPaid) → fige le
 * montant pricing dans la row (lecture verbatim ensuite, jamais recalculée).
 * Le bonus de PALIER (cumul) est gelé en `bonus_tier` (DISJOINT du `bonus`
 * legacy par vidéo).
 */
async function frozenPricingLineItems(
  ctx: MutationCtx,
  p: Doc<"payments">,
): Promise<{ items: LineItem[]; currency: string | null }> {
  const breakdown = await computeLivePricingBreakdown(
    ctx,
    p.projectId,
    p.creatorId,
    p.period,
    legacyAssignmentIds(p),
  );
  // UNE devise par row gelée : un mois qui en mélange plusieurs ne se paie
  // pas, il se régularise (cf convex/creatorPayCurrency).
  if (breakdown.mixedCurrency) {
    throw err(
      ERR.PAYMENT_MIXED_CURRENCY,
      "Ce cycle mélange plusieurs devises : il ne peut pas être payé tel quel.",
    );
  }
  const out: LineItem[] = [];
  for (const g of breakdown.perPricing) {
    if (g.fixed <= 0) continue;
    const rep = breakdown.perAssignment.find((a) => a.pricingId === g.pricingId);
    out.push({
      assignmentId: rep?.assignmentId as Id<"assignments"> | undefined,
      label: `Fixe — ${g.videoCount} vidéo${g.videoCount > 1 ? "s" : ""} publiée${g.videoCount > 1 ? "s" : ""}`,
      detail: { videoCount: g.videoCount },
      amount: g.fixed,
      kind: "fixed",
    });
  }
  for (const a of breakdown.perAssignment) {
    if (a.cpm > 0) {
      out.push({
        assignmentId: a.assignmentId as Id<"assignments">,
        label: `CPM — ${a.totalViews} vues`,
        detail: { views: a.totalViews },
        amount: a.cpm,
        kind: "cpm",
      });
    }
  }
  // Bonus de paliers CASH attribués à cette période (1 lineItem agrégée).
  if (breakdown.bonusTierCashTotal > 0) {
    out.push({
      label: "Bonus paliers (cumul de vues)",
      amount: breakdown.bonusTierCashTotal,
      kind: "bonus_tier",
    });
  }
  out.push(...videoBonusLineItems(breakdown));
  out.push(...challengeLineItems(breakdown));
  return { items: out, currency: breakdown.currency };
}

/**
 * Lignes de BONUS PAR VIDÉO — UNE PAR VIDÉO, jamais agrégées.
 *
 * Même parti que `challengeLineItems` et pour la même raison : une ligne unique
 * rendrait irrécupérable « quelle vidéo a touché quoi », et c'est exactement la
 * question qu'on pose six mois plus tard. `detail.views` fige l'assiette jugée ;
 * `label` reste la phrase française de repli (convention du dépôt).
 */
function videoBonusLineItems(breakdown: PricingBreakdown): LineItem[] {
  return breakdown.videoBonuses
    .filter((b) => b.montant > 0)
    .map((b) => ({
      assignmentId: b.assignmentId as Id<"assignments">,
      // REPORTÉ = complément d'une vidéo d'un cycle déjà payé (cf
      // convex/videoBonusCarry). Même kind, même assignmentId : la somme des
      // lignes d'une vidéo dit toujours ce qu'elle a touché, tous cycles
      // confondus — c'est cette somme que le report suivant déduit.
      label: b.carriedOver
        ? `Bonus vidéo reporté — ${b.views} vues`
        : `Bonus vidéo — ${b.views} vues`,
      detail: b.carriedOver ? { views: b.views, carriedOver: true } : { views: b.views },
      amount: b.montant,
      kind: "video_bonus" as const,
    }));
}

/**
 * Lignes de PRIME DE DÉFI — UNE PAR VICTOIRE, jamais une ligne agrégée.
 *
 * C'est l'écart délibéré avec `bonus_tier` juste au-dessus : sa ligne unique a
 * rendu le détail par palier irrécupérable, ce qui oblige `unlockIsFrozen` à
 * deviner par fenêtre si un palier est déjà payé. Ici la ligne nomme son défi,
 * si bien que le grand livre reste lisible et l'annulation vérifiable — la
 * garde de `cancelChallengeWin` peut s'appuyer sur un fait, pas sur un
 * intervalle.
 *
 * ⚠️ Le NOM est figé dans `detail.challengeName` : renommer un défi ensuite ne
 * réécrit pas une feuille de paie émise. `label` reste la phrase française de
 * repli (convention du dépôt), le libellé traduit se recompose autour de
 * `detail` dans la langue de la lectrice.
 */
function challengeLineItems(breakdown: PricingBreakdown): LineItem[] {
  return breakdown.challengeWins
    .filter((w) => w.montant > 0)
    .map((w) => ({
      label: `Prime de défi — ${w.challengeName}`,
      detail: { challengeName: w.challengeName },
      amount: w.montant,
      kind: "challenge" as const,
    }));
}

/**
 * Breakdown pricing dérivé de lineItems GELÉES (période payée). `currency` = la
 * devise RÉSOLUE de la row (la sienne, sinon celle du projet) : une row ne porte
 * qu'une devise, ses lignes n'en ont pas chacune.
 */
function frozenBreakdownOf(
  p: Doc<"payments">,
  currency: string | null,
): PricingBreakdown {
  const sumKind = (k: LineItem["kind"]) =>
    round2(
      p.lineItems.filter((li) => li.kind === k).reduce((s, li) => s + li.amount, 0),
    );
  const fixedTotal = sumKind("fixed");
  const cpmTotal = sumKind("cpm");
  // bonus_tier = bonus de PALIER cash (v2), DISJOINT du "bonus" legacy par vidéo.
  const bonusTierCashTotal = sumKind("bonus_tier");
  const challengeTotal = sumKind("challenge");
  const videoBonusTotal = sumKind("video_bonus");
  // Une ligne par vidéo au gel : le détail se reconstitue à l'identique.
  const videoBonuses: PricingBreakdown["videoBonuses"] = p.lineItems
    .filter((li) => li.kind === "video_bonus")
    .map((li) => {
      const out: PricingBreakdown["videoBonuses"][number] = {
        assignmentId: (li.assignmentId as string | undefined) ?? "",
        views: li.detail?.views ?? 0,
        montant: li.amount,
      };
      if (li.detail?.carriedOver === true) out.carriedOver = true;
      return out;
    });
  // Gelé, mais PAS PERDU : chaque prime a sa propre ligne, on reconstitue donc
  // le détail à l'identique — contrairement aux paliers, dont la ligne agrégée
  // ne se décompose plus. `winId` n'est pas dans la ligne gelée (il n'y sert à
  // rien : la prime est versée, plus rien ne s'y rattache) ; le NOM, si, parce
  // que c'est lui qu'on lit.
  const challengeWins = p.lineItems
    .filter((li) => li.kind === "challenge")
    .map((li) => ({
      winId: "",
      challengeName: li.detail?.challengeName ?? li.label,
      montant: li.amount,
      currency,
    }));
  return {
    fixedTotal,
    cpmTotal,
    bonusTierCashTotal,
    // Gelé : lineItem bonus_tier AGRÉGÉE → pas de détail par palier récupérable.
    // La vue retombe sur la ligne agrégée (bonusTierCashTotal).
    bonusTierCashUnlocks: [],
    challengeTotal,
    challengeWins,
    videoBonusTotal,
    videoBonuses,
    // Gelé : le statut de collecte du moment n'est pas dans les lignes payées,
    // et un cycle déjà payé ne se rediscute pas. 0 = « rien à signaler ICI »,
    // pas « tout était mesuré » — l'avertissement n'a de sens qu'AVANT de payer.
    unmeasuredPayablePosts: 0,
    // Même raison : les missions non payées se disent AVANT de payer.
    blockedMissions: 0,
    // Même raison : « leur bonus se règlera au cycle suivant » se dit avant.
    videoBonusStillOpen: 0,
    total: round2(
      fixedTotal + cpmTotal + bonusTierCashTotal + challengeTotal + videoBonusTotal,
    ),
    perPricing: [],
    perAssignment: [],
    currency,
    mixedCurrency: false,
  };
}

// ─── Cycle J+30 GLISSANT — lecture re-fenêtrée par créateur ───────────────────

/**
 * Un CYCLE de paie d'un créateur (fenêtre de 30 j perso). Shape compatible avec
 * l'ancienne row (period/status/lineItems/totalDue/pricingBreakdown) + champs de
 * cycle. `key` = clé React (un cycle NON payé n'a pas de row Convex → pas de _id).
 */
export type CyclePayment = {
  key: string;
  cycleIndex: number;
  cycleStart: number;
  cycleEnd: number;
  /** Clé stable = date de début ISO "YYYY-MM-DD" (cf cyclePeriodKey). */
  period: string;
  /**
   * `cancelled` = DÛ EFFACÉ (cf `cancelCycleDue`) : rien n'est versé, rien
   * n'est marqué payé, le cycle vaut 0 et ne suit plus les vues. Pas un statut
   * de la row (elle reste `accruing`) : un statut de LECTURE, posé ici.
   */
  status: "accruing" | "paid" | "cancelled";
  /**
   * Le dû effacé — motif, auteur, montant, détail. `null` sur tout cycle qui ne
   * l'est pas. L'espace créatrice n'en reçoit que la date (cf `pourLaCreatrice`).
   */
  cancellation: CycleCancellation | null;
  /** Journal des effacements et rétablissements du cycle (admin seulement). */
  cancellationLog: CycleCancellationLogEntry[];
  paidAt: number | null;
  lineItems: LineItem[];
  totalDue: number;
  pricingBreakdown: PricingBreakdown;
  /**
   * Nombre de rushes DÉPOSÉS sur la fenêtre de ce cycle — talents uniquement,
   * `null` pour toute autre population.
   *
   * ⚠️ N'ENTRE DANS AUCUN CALCUL. Le forfait est dû parce que le cycle a couru ;
   * ce compte est là pour que l'admin voie « 12 rushes » — ou « 0 rush » — avant
   * de poser un geste qui reste le sien. Le lier au montant transformerait
   * `markCyclePaid` en règle automatique, ce que personne n'a demandé.
   */
  rushCount: number | null;
  /**
   * Cycle PAYÉ sous l'ANCIENNE règle : son montant a été gelé avant l'entrée en
   * vigueur du plafond J+30 (cf convex/payWindow.PAY_WINDOW_EFFECTIVE_AT), et il
   * comporte au moins une ligne assise sur des vues.
   *
   * Sert UNIQUEMENT à afficher une mention datée. Sans elle, une créatrice qui
   * compare deux cycles voit deux logiques de calcul et rien ne le lui dit —
   * exactement le genre d'écart silencieux que ce chantier existe pour éviter.
   * `false` sur tout cycle en cours, et sur un cycle payé que le plafond
   * n'aurait de toute façon pas déplacé.
   */
  computedBeforePayWindow: boolean;
  /**
   * ID de la row Convex — `null` pour un cycle qui n'a pas encore de row (il est
   * calculé live). Les gestes qui portent sur la ROW (annulation) en ont besoin.
   */
  paymentId: Id<"payments"> | null;
  /**
   * ACOMPTES déjà versés sur ce cycle, du plus ancien au plus récent. Un cycle
   * sans acompte rend `[]` — l'écran ne montre alors rien de plus qu'avant.
   */
  advances: { amount: number; at: number; note?: string }[];
  /**
   * Ce qu'il RESTE à verser : `totalDue − acomptes`, jamais négatif. Sur un
   * cycle payé, il vaut 0. C'est ce nombre que l'écran additionne — `totalDue`
   * reste « ce que vaut le cycle », et les deux ne se confondent pas.
   */
  remainingDue: number;
  /**
   * L'annulation est-elle encore disponible ? Elle l'est UNE fois, tant que le
   * reçu posé au paiement n'a pas été consommé. `false` sur un cycle non payé,
   * sur un cycle déjà annulé une fois, et sur les paiements antérieurs au reçu.
   */
  canRevert: boolean;
  /**
   * DEVISE du cycle — celle de TOUS ses montants (dû, reste, acomptes, lignes).
   * Payé : celle gelée sur la row (absente ⇒ projet). En cours : celle de ses
   * barèmes, sinon celle de la créatrice. `null` seulement si le projet n'a
   * aucune devise réglée (montant affiché sans symbole, jamais inventé).
   */
  currency: string | null;
  /**
   * Le cycle MÉLANGE des devises — interdit par construction, signalé si une
   * donnée y échappait. L'écran l'affiche sans symbole et le paiement refuse.
   */
  mixedCurrency: boolean;
};

/** Un dû EFFACÉ, tel que l'écran Paiements le lit. */
export type CycleCancellation = {
  at: number;
  reason: string;
  /** Qui l'a effacé — son nom, sinon son e-mail ; `null` si introuvable. */
  byName: string | null;
  /** Ce que valait le cycle à l'effacement (acomptes non déduits). */
  amount: number;
  /** Ce qui restait à verser à l'effacement : l'argent qui ne sera pas versé. */
  remaining: number;
  /** Le détail effacé, gelé à l'effacement. */
  lineItems: LineItem[];
};

/** Une ligne du journal d'effacement d'un cycle. */
export type CycleCancellationLogEntry = {
  kind: "cancel" | "restore";
  at: number;
  byName: string | null;
  reason: string | null;
  amount: number | null;
};

/** Noms des auteurs d'effacement, lus une fois par appel (un auteur efface souvent plusieurs cycles). */
type UserNames = Map<string, string | null>;

async function userNameOf(
  ctx: QueryCtx,
  id: Id<"users"> | undefined,
  names: UserNames,
): Promise<string | null> {
  if (id === undefined) return null;
  const known = names.get(id);
  if (known !== undefined) return known;
  const u = await ctx.db.get(id);
  const name = u?.name?.trim() || u?.email || null;
  names.set(id, name);
  return name;
}

/** Le dû effacé et le journal d'une row, prêts pour l'écran. */
async function cancellationViewOf(
  ctx: QueryCtx,
  row: Doc<"payments"> | undefined,
  names: UserNames,
): Promise<{
  cancellation: CycleCancellation | null;
  cancellationLog: CycleCancellationLogEntry[];
}> {
  const c = row?.cancellation;
  const cancellationLog: CycleCancellationLogEntry[] = [];
  for (const e of row?.cancellationLog ?? []) {
    cancellationLog.push({
      kind: e.kind,
      at: e.at,
      byName: await userNameOf(ctx, e.by, names),
      reason: e.reason ?? null,
      amount: e.amount ?? null,
    });
  }
  return {
    cancellation:
      c === undefined
        ? null
        : {
            at: c.at,
            reason: c.reason,
            byName: await userNameOf(ctx, c.by, names),
            amount: c.amount,
            remaining: c.remaining,
            lineItems: c.lineItems,
          },
    cancellationLog,
  };
}

/** Acomptes d'une row, prêts pour l'écran (sans l'auteur, qui ne s'affiche pas). */
function advancesOf(
  row: Doc<"payments"> | undefined,
): { amount: number; at: number; note?: string }[] {
  return (row?.advances ?? []).map((a) => ({
    amount: a.amount,
    at: a.at,
    ...(a.note !== undefined ? { note: a.note } : {}),
  }));
}

/** Somme des acomptes versés sur une row (0 si aucune, ou aucun acompte). */
function advancedTotalOf(row: Doc<"payments"> | undefined): number {
  return round2((row?.advances ?? []).reduce((s, a) => s + a.amount, 0));
}

/** LineItems GELÉES (fixed/cpm + bonus_tier cash) construites depuis un breakdown. */
function frozenLineItemsFromBreakdown(b: PricingBreakdown): LineItem[] {
  const out: LineItem[] = [];
  for (const g of b.perPricing) {
    if (g.fixed <= 0) continue;
    out.push({
      // Représentant pris DANS le groupe. Chercher par pricingId seul renvoyait
      // le même assignment pour deux groupes distincts depuis qu'un pricing
      // édité en place peut laisser deux générations de snapshot sous un id
      // unique — la ligne « Fixe » de l'un aurait pointé une vidéo de l'autre.
      assignmentId: g.firstAssignmentId as Id<"assignments"> | undefined,
      label: `Fixe — ${g.videoCount} vidéo${g.videoCount > 1 ? "s" : ""} publiée${g.videoCount > 1 ? "s" : ""}`,
      detail: { videoCount: g.videoCount },
      amount: g.fixed,
      kind: "fixed",
    });
  }
  for (const a of b.perAssignment) {
    if (a.cpm > 0) {
      out.push({
        assignmentId: a.assignmentId as Id<"assignments">,
        label: `CPM — ${a.totalViews} vues`,
        detail: { views: a.totalViews },
        amount: a.cpm,
        kind: "cpm",
      });
    }
  }
  if (b.bonusTierCashTotal > 0) {
    out.push({
      label: "Bonus paliers (cumul de vues)",
      amount: b.bonusTierCashTotal,
      kind: "bonus_tier",
    });
  }
  out.push(...videoBonusLineItems(b));
  out.push(...challengeLineItems(b));
  return out;
}

/**
 * DEVISE d'un cycle EN COURS — et s'il en mélange plusieurs.
 *
 * Toutes les sources d'argent du cycle doivent parler la même : son breakdown
 * (barèmes, paliers, primes), ses lignes legacy (devise du projet), et la row
 * ouverte si un acompte y a déjà fixé une devise. Un cycle sans aucun montant
 * prend celle de la créatrice. PARTAGÉE par la lecture et par le paiement, pour
 * que l'écran ne propose jamais de payer un cycle que le serveur refusera.
 */
export function cycleCurrencyOf(input: {
  breakdown: Pick<PricingBreakdown, "currency" | "mixedCurrency">;
  hasLegacyItems: boolean;
  rowCurrency: string | null | undefined;
  projectPay: string | null;
  creatorCurrency: string | null;
}): { currency: string | null; mixedCurrency: boolean } {
  if (input.breakdown.mixedCurrency) return { currency: null, mixedCurrency: true };
  const seen = new Set<string | null>();
  if (input.breakdown.currency !== null) seen.add(input.breakdown.currency);
  if (input.hasLegacyItems) seen.add(input.projectPay);
  if (input.rowCurrency !== undefined && input.rowCurrency !== null) {
    seen.add(resolvePayCurrency(input.rowCurrency, input.projectPay));
  }
  if (seen.size > 1) return { currency: null, mixedCurrency: true };
  return {
    currency: seen.size === 1 ? [...seen][0] : input.creatorCurrency,
    mixedCurrency: false,
  };
}

/**
 * Paiements d'un créateur RE-FENÊTRÉS par ses cycles J+30 (ancre firstPostAt).
 * TOUS ses gains (existants accumulés + futurs) sont regroupés par sa fenêtre de
 * 30 j perso — MÊME moteur de montant (computeMonthlyPayout, cap 150$/vidéo) : seul
 * le REGROUPEMENT change → le TOTAL dû est INVARIANT. Cycles du plus récent au plus
 * ancien ; on garde ceux avec gains + TOUJOURS le cycle courant (« prochaine paie »
 * = son cycleEnd). firstPostAt absent (aucun post) → aucun cycle (liste vide).
 */
// EXPORTÉ pour convex/notifications.ts (section « cycles dus » du digest
// quotidien) : le digest doit compter EXACTEMENT les mêmes cycles que l'écran
// Paiements, donc il lit la même source plutôt qu'un second calcul.
export async function cyclePaymentsForCreator(
  ctx: QueryCtx,
  projectId: Id<"projects">,
  creatorId: Id<"creators">,
  now: number,
  /**
   * Cache de vues d'UNE query (cf convex/pricing AssignmentViewsCache).
   *
   * Un appelant qui boucle sur TOUTES les créatrices — `getReliability`,
   * `listPayments` — recalcule sinon les mêmes vues cycle après cycle. C'est
   * `getReliability` qui a fini par ÉCHOUER en prod le 2026-09-06 (« too many
   * system operations »). Absent = comportement d'avant, à l'identique.
   */
  viewsCache?: AssignmentViewsCache,
  /**
   * Ne calculer QUE ce cycle-là.
   *
   * Deux appelants ne veulent qu'un seul cycle et jetaient tous les autres : le
   * CLASSEMENT (le cycle en cours de chaque créatrice) et l'en-tête de la fiche
   * créatrice. Or la boucle ci-dessous descend de `currentCycle` à 0 et fait un
   * breakdown complet à chaque tour — sur une créatrice active depuis cinq
   * cycles, c'était cinq fois le travail pour une ligne de classement.
   *
   * Absent = tous les cycles, comportement d'avant à l'identique (c'est ce dont
   * l'écran Paiements a besoin : il les affiche tous).
   */
  onlyCycle?: number,
  /**
   * Ses assignations du projet, quand l'appelant a déjà lu celles de tout le
   * projet (index `by_project`, même ordre de création) — `getReliability` les
   * lisait deux fois. Absent = lecture par créatrice, comme avant.
   */
  knownAssignments?: Doc<"assignments">[],
): Promise<CyclePayment[]> {
  const creator = await ctx.db.get(creatorId);
  // Ancre = payStartAt (talent) ?? firstPostAt (partenaire/clippeur). Pour un
  // partenaire, l'expression vaut exactement firstPostAt — cf payAnchorOf.
  const firstPostAt = creator ? payAnchorOf(creator) : undefined;
  if (!creator || firstPostAt === undefined) return [];
  const currentCycle = calcCycle(firstPostAt, now).cycleIndex;
  const project = await ctx.db.get(projectId);
  const projectPay = resolvePayCurrency(null, project?.payCurrency);
  const creatorCurrency = creatorPayCurrency(creator, project);

  const rows = (
    await ctx.db
      .query("payments")
      .withIndex("by_creator", (q) => q.eq("creatorId", creatorId))
      .collect()
  ).filter((p) => p.projectId === projectId);
  // Rows GELÉES (payées) indexées par clé de cycle (date de début ISO).
  const paidByPeriod = new Map(
    rows.filter((p) => p.status === "paid").map((p) => [p.period, p]),
  );

  // lineItems LEGACY (modèle RepackIt, base/bonus) des rows NON payées, re-fenêtrés
  // par le cycle de PUBLI de leur assignment (assignmentPublishedAt → cycle).
  const assignments =
    knownAssignments ??
    (
      await ctx.db
        .query("assignments")
        .withIndex("by_creator", (q) => q.eq("creatorId", creatorId))
        .collect()
    ).filter((a) => a.projectId === projectId);
  const cycleOfAssignment = new Map(
    assignments.map((a) => [
      a._id,
      cycleIndexOf(firstPostAt, assignmentPublishedAt(a)),
    ]),
  );
  // Les lectures qui ne dépendent PAS du cycle, faites UNE fois pour la boucle
  // ci-dessous. `computeCyclePricingBreakdown` re-collectait sinon, à CHAQUE
  // cycle, ces mêmes assignations, les paliers débloqués et les victoires de
  // défi de la créatrice — cinq cycles = cinq fois la même lecture, multipliée
  // encore par les appelants qui bouclent sur toutes les créatrices. Les
  // assignations déjà lues ci-dessus sont réinjectées telles quelles.
  const payrollSources = await loadCreatorPayrollSources(
    ctx,
    projectId,
    creatorId,
    assignments,
  );
  // Rushes du talent, chargés UNE fois pour tous ses cycles (index by_talent).
  // Population non-talent → aucune lecture supplémentaire.
  const estTalent = resolveCreatorKind(creator.kind) === "talent";
  const rushDates = estTalent
    ? (
        await ctx.db
          .query("rushes")
          .withIndex("by_talent", (q) => q.eq("talentId", creatorId))
          .collect()
      )
        .filter((r) => r.projectId === projectId)
        .map((r) => r.depositedAt)
    : [];

  // Auteurs des effacements (journal compris), lus une fois pour tous ses cycles.
  const userNames: UserNames = new Map();
  const legacyByCycle = new Map<number, LineItem[]>();
  for (const p of rows) {
    if (p.status === "paid") continue;
    for (const li of p.lineItems) {
      const cyc = li.assignmentId
        ? cycleOfAssignment.get(li.assignmentId)
        : undefined;
      const k = cyc ?? currentCycle; // 0 est valide (nullish uniquement)
      const arr = legacyByCycle.get(k);
      if (arr) arr.push(li);
      else legacyByCycle.set(k, [li]);
    }
  }

  const out: CyclePayment[] = [];
  // Un cycle demandé HORS de l'histoire de la créatrice ne rend rien : mieux
  // vaut une liste vide qu'un cycle fabriqué sur une ancre qui n'existe pas.
  const premier = onlyCycle ?? currentCycle;
  const dernier = onlyCycle ?? 0;
  if (onlyCycle !== undefined && (onlyCycle < 0 || onlyCycle > currentCycle)) {
    return [];
  }
  for (let k = premier; k >= dernier; k--) {
    const w = cycleWindow(firstPostAt, k);
    const period = cyclePeriodKey(w.cycleStart);
    const paid = paidByPeriod.get(period);
    if (paid) {
      out.push({
        key: `paid:${paid._id}`,
        cycleIndex: k,
        cycleStart: w.cycleStart,
        cycleEnd: w.cycleEnd,
        period,
        status: "paid",
        paidAt: paid.paidAt ?? null,
        lineItems: paid.lineItems,
        totalDue: paid.totalDue,
        pricingBreakdown: frozenBreakdownOf(
          paid,
          resolvePayCurrency(paid.currency, projectPay),
        ),
        rushCount: estTalent
          ? rushDates.filter((d) => d >= w.cycleStart && d < w.cycleEnd).length
          : null,
        computedBeforePayWindow: paidBeforePayWindow({
          paidAt: paid.paidAt,
          lineItemKinds: paid.lineItems.map((li) => li.kind),
        }),
        paymentId: paid._id,
        advances: advancesOf(paid),
        // Un cycle payé ne reste rien : le solde a été versé, quels qu'aient
        // été les acomptes qui l'ont précédé.
        remainingDue: 0,
        // L'annulation ne dépend PAS du reçu : sans lui, elle se reconstruit
        // (cf revertCyclePayment). Elle dépend de ne pas avoir déjà servi.
        canRevert: paid.revertedAt === undefined,
        currency: resolvePayCurrency(paid.currency, projectPay),
        mixedCurrency: false,
        ...(await cancellationViewOf(ctx, paid, userNames)),
        // Un cycle payé n'est pas effacé : son journal reste lisible, son dû non.
        cancellation: null,
      });
      continue;
    }
    const openRow = rows.find(
      (r) => r.period === period && r.status !== "paid",
    );
    // ─── DÛ EFFACÉ ───────────────────────────────────────────────────────────
    // Le cycle vaut 0 et ne suit plus les vues : aucun calcul live, ce qui a
    // été effacé se relit dans `cancellation`. Tout ce qui appartient à ce
    // cycle (lignes legacy rangées ici par leur publication comprises) est
    // effacé avec lui. Les acomptes, eux, ont été versés : ils restent lisibles.
    if (openRow?.cancellation !== undefined) {
      const effaceeEn = resolvePayCurrency(
        openRow.cancellation.currency ?? openRow.currency,
        projectPay,
      );
      out.push({
        key: `${creatorId}:${k}`,
        cycleIndex: k,
        cycleStart: w.cycleStart,
        cycleEnd: w.cycleEnd,
        period,
        status: "cancelled",
        paidAt: null,
        lineItems: [],
        totalDue: 0,
        pricingBreakdown: frozenBreakdownOf({ ...openRow, lineItems: [] }, effaceeEn),
        rushCount: estTalent
          ? rushDates.filter((d) => d >= w.cycleStart && d < w.cycleEnd).length
          : null,
        computedBeforePayWindow: false,
        paymentId: openRow._id,
        advances: advancesOf(openRow),
        remainingDue: 0,
        canRevert: false,
        currency: effaceeEn,
        mixedCurrency: false,
        ...(await cancellationViewOf(ctx, openRow, userNames)),
      });
      continue;
    }
    const legacyItems = legacyByCycle.get(k) ?? [];
    const legacyIds = new Set(
      legacyItems
        .filter((li) => li.assignmentId !== undefined)
        .map((li) => li.assignmentId as string),
    );
    const breakdown = await computeCyclePricingBreakdown(
      ctx,
      projectId,
      creatorId,
      firstPostAt,
      k,
      legacyIds,
      viewsCache,
      payrollSources,
      // Les compléments de bonus par vidéo des cycles déjà payés (cf
      // convex/videoBonusCarry) : le cycle qui les porte se lit ici.
      rows,
    );
    // ⚠️ AUCUN forfait de talent ici. Le forfait est au MOIS CALENDAIRE
    // (arbitrage B3) et vit dans `convex/talentPay.ts` — le second chemin de
    // lecture. Un talent n'a aucun cycle J+30 : il ne publie jamais, donc pas de
    // `firstPostAt`, donc `cyclePaymentsForCreator` rend `[]` pour lui.
    const items = legacyItems;
    const legacyTotal = recomputeTotal(items);
    // Les lignes LEGACY (base/bonus accrues à la publication) sont dans la
    // devise du projet, la seule qui existait alors.
    const cycleCurrency = cycleCurrencyOf({
      breakdown,
      hasLegacyItems: items.length > 0,
      rowCurrency: openRow?.currency,
      projectPay,
      creatorCurrency,
    });
    out.push({
      key: `${creatorId}:${k}`,
      cycleIndex: k,
      cycleStart: w.cycleStart,
      cycleEnd: w.cycleEnd,
      period,
      status: "accruing",
      paidAt: null,
      lineItems: items,
      totalDue: round2(legacyTotal + breakdown.total),
      pricingBreakdown: breakdown,
      rushCount: estTalent
        ? rushDates.filter((d) => d >= w.cycleStart && d < w.cycleEnd).length
        : null,
      // Cycle EN COURS : il se calcule live, donc sous la règle actuelle.
      computedBeforePayWindow: false,
      paymentId: openRow?._id ?? null,
      advances: advancesOf(openRow),
      // « Dû du jour − déjà versé » : le montant continue de suivre les vues,
      // donc le reste bouge avec lui. Jamais négatif — un acompte plus gros que
      // le dû (vues retombées, correction de lien) laisse un cycle à 0, pas une
      // créance de l'admin sur la créatrice.
      remainingDue: Math.max(
        0,
        round2(round2(legacyTotal + breakdown.total) - advancedTotalOf(openRow)),
      ),
      canRevert: false,
      ...cycleCurrency,
      // Un cycle rétabli garde son journal : « effacé le…, rétabli le… ».
      ...(await cancellationViewOf(ctx, openRow, userNames)),
    });
  }
  // Le filtre existe pour ne pas noyer l'écran Paiements sous des cycles vides.
  // Quand UN cycle a été demandé nommément, l'appelant sait ce qu'il veut : le
  // lui retirer parce qu'il est à zéro rendrait la fonction menteuse.
  if (onlyCycle !== undefined) return out;
  // Un dû effacé vaut 0 mais reste une LIGNE : c'est la trace du geste et de
  // son motif, et le seul endroit d'où le rétablir.
  return out.filter(
    (c) =>
      c.cycleIndex === currentCycle ||
      c.totalDue > 0 ||
      c.lineItems.length > 0 ||
      c.status === "cancelled",
  );
}

/**
 * Le cycle tel que l'ESPACE CRÉATRICE le reçoit : un dû effacé s'y lit
 * « Annulé », sans le motif, sans l'auteur, sans le montant effacé, et sans le
 * journal (arbitrage du 25/11/2026). Les queries de l'écran admin, elles,
 * reçoivent tout.
 */
function pourLaCreatrice<T extends CyclePayment>(
  c: T,
): Omit<T, "cancellation" | "cancellationLog"> & {
  cancellation: { at: number } | null;
} {
  const { cancellation, cancellationLog: _journal, ...reste } = c;
  void _journal;
  return {
    ...reste,
    cancellation: cancellation === null ? null : { at: cancellation.at },
  };
}

// ─── Queries (P9) ────────────────────────────────────────────────────────────

/**
 * Paiements du projet (tous créateurs), re-fenêtrés par cycle J+30 perso + infos
 * créateur (nom/email/méthode, export CSV). Triés cycle (date de début) desc.
 * NB : n'itère que les créateurs VIVANTS (une fiche supprimée avec des cycles
 * payés — inexistant tant que rien n'est versé — ne remonterait pas ici).
 */
export async function collectProjectPaymentRows(
  ctx: QueryCtx,
  projectId: Id<"projects">,
) {
  return (await projectPaymentPass(ctx, projectId, Date.now())).rows;
}

/**
 * LE passage de paie d'un projet : les lignes de l'écran Paiements, et ce
 * qu'il a lu pour les produire (fiches, projet). Le cron de l'accueil en tire
 * le total dû ET le classement du portail — un seul passage au lieu de deux
 * qui relisaient chacun toutes les publications et toutes les assignations du
 * projet (5,6 Mo chacun sur Snytch le 2026-11-20, 48 fois par jour).
 */
async function projectPaymentPass(
  ctx: QueryCtx,
  projectId: Id<"projects">,
  now: number,
) {
  const creators = await ctx.db
    .query("creators")
    .withIndex("by_project", (q) => q.eq("projectId", projectId))
    .collect();
  const liveIds = new Set(creators.map((c) => c._id));
  const project = await ctx.db.get(projectId);
  const out = [];
  // Cache PARTAGÉ par toute la boucle : une créatrice = plusieurs cycles, et
  // chacun recalculait les vues de ses vidéos. Cf AssignmentViewsCache.
  const viewsCache = newViewsCache(await loadProjectPublications(ctx, projectId));
  // NOM des barèmes, pour le détail du calcul de l'écran (« 10 vidéos × 16,67 €
  // · Créatrice FR »). Les chiffres viennent du snapshot figé de chaque vidéo,
  // qui ne porte pas de nom : c'est le nom ACTUEL du barème qui a payé. Admin
  // seulement : ce passage ne sert ni le portail ni le classement.
  const pricingNameOf = new Map(
    (
      await ctx.db
        .query("pricings")
        .withIndex("by_project", (q) => q.eq("projectId", projectId))
        .collect()
    ).map((p) => [p._id as string, p.name]),
  );
  const pricingNamesOf = (b: PricingBreakdown): { pricingId: string; name: string }[] =>
    [...new Set(b.perPricing.map((g) => g.pricingId))].flatMap((id) => {
      const name = pricingNameOf.get(id);
      return name === undefined ? [] : [{ pricingId: id, name }];
    });
  for (const c of creators) {
    const cycles = await cyclePaymentsForCreator(
      ctx,
      projectId,
      c._id,
      now,
      viewsCache,
    );
    for (const cy of cycles) {
      out.push({
        ...cy,
        // Taux de la devise du cycle vers celle du projet — l'écran ordonne
        // ses créatrices dessus, il n'additionne jamais deux devises.
        rate: payCurrencyFactor(cy.currency, project) ?? 1,
        creatorId: c._id,
        creatorName: c.name,
        creatorEmail: c.email,
        creatorPaymentMethod: c.paymentMethod ?? null,
        creatorPaymentDetails: c.paymentDetails ?? null,
        pricingNames: pricingNamesOf(cy.pricingBreakdown),
      });
    }
  }
  // Approche C — paiements ORPHELINS (fiche créateur supprimée : plus de
  // firstPostAt donc AUCUN cycle calculé) : on surface la row STOCKÉE telle
  // quelle (snapshot financier figé), lisible via creatorNameSnapshot. Sans ça,
  // l'historique d'un créateur supprimé disparaîtrait de la vue admin.
  const orphanRows = (
    await ctx.db
      .query("payments")
      .withIndex("by_project_period", (q) => q.eq("projectId", projectId))
      .collect()
  ).filter((p) => !liveIds.has(p.creatorId));
  const projectPay = resolvePayCurrency(null, project?.payCurrency);
  const orphanNames: UserNames = new Map();
  for (const p of orphanRows) {
    const orphanCurrency = resolvePayCurrency(p.currency, projectPay);
    // Une row orpheline peut porter un dû effacé : elle se lit alors comme
    // celle d'une créatrice vivante (0, hors « À payer »).
    const effacee = p.status !== "paid" && p.cancellation !== undefined;
    out.push({
      // Fenêtre synthétique (ancre perdue avec la fiche) : juste pour l'affichage.
      key: `orphan:${p._id}`,
      cycleIndex: 0,
      cycleStart: p.createdAt,
      cycleEnd: p.createdAt + CYCLE_LENGTH_MS,
      period: p.period,
      status: (p.status === "paid" ? "paid" : effacee ? "cancelled" : "accruing") as
        | "paid"
        | "accruing"
        | "cancelled",
      paidAt: p.paidAt ?? null,
      lineItems: effacee ? [] : p.lineItems,
      totalDue: effacee ? 0 : p.totalDue,
      pricingBreakdown: frozenBreakdownOf(effacee ? { ...p, lineItems: [] } : p, orphanCurrency),
      // Row ORPHELINE (fiche supprimée) : on ne sait plus si c'était un talent,
      // et ses rushes ont disparu avec la fiche. `null` = rien à afficher.
      rushCount: null as number | null,
      // Mêmes champs que les cycles vivants — une row orpheline reste une LIGNE
      // de cet écran, et un champ absent y devient `undefined` à l'affichage.
      computedBeforePayWindow: paidBeforePayWindow({
        paidAt: p.paidAt ?? null,
        lineItemKinds: p.lineItems.map((li) => li.kind),
      }),
      paymentId: p._id,
      advances: advancesOf(p),
      remainingDue:
        p.status === "paid" || effacee
          ? 0
          : Math.max(0, round2(p.totalDue - advancedTotalOf(p))),
      canRevert: p.status === "paid" && p.revertedAt === undefined,
      currency: orphanCurrency,
      mixedCurrency: false,
      ...(await cancellationViewOf(ctx, p, orphanNames)),
      rate: payCurrencyFactor(orphanCurrency, project) ?? 1,
      creatorId: p.creatorId,
      creatorName: p.creatorNameSnapshot ?? "—",
      creatorEmail: "",
      creatorPaymentMethod: null as
        | "sepa"
        | "paypal"
        | "usdt"
        | "autre"
        | null,
      creatorPaymentDetails: null as string | null,
      // Row gelée : aucun groupe de barème à nommer (cf frozenBreakdownOf).
      pricingNames: [] as { pricingId: string; name: string }[],
    });
  }
  const rows = out.sort(
    (a, b) =>
      b.cycleStart - a.cycleStart ||
      a.creatorName.localeCompare(b.creatorName, "fr"),
  );
  return { rows, creators, project };
}

/**
 * L'écran Paiements. LU DANS LE CACHE (convex/dashboardCache, rangé par le
 * passage de paie toutes les 3 h, supprimé par chaque mutation d'argent qui
 * planifie aussitôt un recalcul) : la query déroulait tous les cycles de toutes
 * les créatrices — 5,6 Mo sur Snytch le 2026-11-20 — à chaque écriture d'une
 * publication ou d'une assignation tant que l'écran était ouvert. Décision du
 * fondateur le 2026-11-20 : cache + garde. La garde est dans `markCyclePaid` :
 * un montant vu qui n'est plus le montant dû ne se paie pas.
 * Sans cache (invalidé, projet neuf) : calcul direct, la même fonction.
 */
export const listPayments = permissionQuery("payments.manage")({
  args: {},
  handler: async (ctx): Promise<PaymentRow[]> => {
    const cached = await readPaymentRows(ctx, ctx.projectId);
    if (cached !== null) return cached as PaymentRow[];
    return collectProjectPaymentRows(ctx, ctx.projectId);
  },
});

/** Une ligne de l'écran Paiements. */
export type PaymentRow = Awaited<ReturnType<typeof collectProjectPaymentRows>>[number];

/** Taille maximale d'une part, en octets UTF-8 — sous le 1 Mo d'un document Convex. */
const PAYMENT_ROWS_PART_BYTES = 700_000;

/**
 * Les lignes de l'écran en parts JSON, dans l'ordre : chaque part est un
 * tableau, leur concaténation redonne la liste triée telle quelle. Une liste
 * vide fait une part `[]` — « aucun paiement » est aussi un résultat.
 */
function paymentRowsParts(rows: readonly PaymentRow[]): string[] {
  const enc = new TextEncoder();
  const parts: string[] = [];
  let courante: string[] = [];
  let octets = 2;
  for (const r of rows) {
    const j = JSON.stringify(r);
    const n = enc.encode(j).length + 1;
    if (courante.length > 0 && octets + n > PAYMENT_ROWS_PART_BYTES) {
      parts.push(`[${courante.join(",")}]`);
      courante = [];
      octets = 2;
    }
    courante.push(j);
    octets += n;
  }
  parts.push(`[${courante.join(",")}]`);
  return parts;
}

/**
 * TOTAL DÛ du projet — la carte 3 du dashboard, et RIEN d'autre.
 *
 * POURQUOI CETTE QUERY EXISTE. Le dashboard calculait ce total côté client, en
 * lisant `listPayments` : le navigateur recevait donc l'INTÉGRALITÉ des cycles
 * de paie (montants par créatrice, lignes de paie, ventilation du barème et
 * jusqu'aux coordonnées bancaires servies pour l'export CSV) pour n'afficher
 * qu'un nombre. Masquer la carte n'y changeait rien : la donnée était déjà
 * partie. Ici, seul le nombre traverse le réseau.
 *
 * MÊME ENSEMBLE, MÊME ORDRE, MÊME ARITHMÉTIQUE que la page Paiements : les deux
 * passent par `collectProjectPaymentRows`, la somme est faite sur le tableau
 * DÉJÀ TRIÉ et sans arrondi — exactement le `reduce` que faisait le client.
 * Un total de dashboard qui diverge du total de la page Paiements serait pire
 * que pas de total du tout, et l'addition de flottants n'est pas commutative.
 */
/** Reste à verser, ventilé PAR DEVISE (montants jamais additionnés entre eux). */
export type DueByCurrency = { currency: string | null; amount: number }[];

/**
 * RESTE à verser, acomptes déduits : le nombre que l'admin doit sortir de sa
 * banque. Sommer `totalDue` re-compterait l'argent déjà viré.
 *
 * `byCurrency` est CE QUI S'AFFICHE : une ligne par devise, parce qu'on ne vire
 * pas des euros et des dollars du même compte. `dueTotal` reste le total dans la
 * devise de paie du PROJET (autres devises converties au taux réglé) : un
 * indicateur, jamais un montant à virer — identique à avant tant que tout le
 * monde est payé dans la devise du projet.
 */
export async function computeDueTotal(
  ctx: QueryCtx,
  projectId: Id<"projects">,
): Promise<{ dueTotal: number; byCurrency: DueByCurrency }> {
  const rows = await collectProjectPaymentRows(ctx, projectId);
  const project = await ctx.db.get(projectId);
  return dueTotalOfRows(rows, project);
}

/** Le total dû des lignes de l'écran Paiements — la même addition, dans le même ordre. */
function dueTotalOfRows(
  rows: readonly { status: string; currency: string | null; remainingDue: number }[],
  project: Doc<"projects"> | null,
): { dueTotal: number; byCurrency: DueByCurrency } {
  const parDevise = new Map<string | null, number>();
  let dueTotal = 0;
  for (const p of rows) {
    // Payé ou effacé : plus rien à verser (un effacé vaut 0, mais compterait
    // sinon une devise à « 0 » dans le détail).
    if (p.status !== "accruing") continue;
    parDevise.set(p.currency, round2((parDevise.get(p.currency) ?? 0) + p.remainingDue));
    dueTotal += p.remainingDue * (payCurrencyFactor(p.currency, project) ?? 1);
  }
  return {
    dueTotal: round2(dueTotal),
    byCurrency: [...parDevise.entries()]
      .map(([currency, amount]) => ({ currency, amount }))
      .sort((a, b) => b.amount - a.amount),
  };
}

/**
 * LU DANS LE CACHE (convex/dashboardCache.ts, recalculé toutes les 3 h) :
 * cette query est montée sur l'ACCUEIL admin, elle déroule tous les cycles de
 * toutes les créatrices (~2 MB) et se relançait à chaque écriture de la
 * journée — 504 MB le 2026-09-19. L'écran de paie, lui, reste en direct.
 * Sans row en cache (projet neuf), calcul en direct.
 */
export const getDueTotal = permissionQuery("payments.manage")({
  args: {},
  handler: async (ctx): Promise<{ dueTotal: number; byCurrency: DueByCurrency }> =>
    getDueTotalCore(ctx),
});

/** Le calcul de l'écran — appelé par la query ci-dessus ET par l'outil MCP `dashboard`. */
export async function getDueTotalCore(
  ctx: ProjectQueryCtx,
): Promise<{ dueTotal: number; byCurrency: DueByCurrency }> {
  const cached = await readDashboardCache(ctx, ctx.projectId, "dueTotal");
  if (cached !== null) {
    const parsed = JSON.parse(cached) as { dueTotal: number; byCurrency?: DueByCurrency };
    if (parsed.byCurrency) return { dueTotal: parsed.dueTotal, byCurrency: parsed.byCurrency };
    // Cache écrit AVANT les devises par barème : tout y était alors dans la
    // devise du projet, la seule qui existait. Le prochain recalcul le remplace.
    const project = await ctx.db.get(ctx.projectId);
    const currency = resolvePayCurrency(null, project?.payCurrency);
    return {
      dueTotal: parsed.dueTotal,
      byCurrency: parsed.dueTotal > 0 ? [{ currency, amount: parsed.dueTotal }] : [],
    };
  }
  return computeDueTotal(ctx, ctx.projectId);
}

/**
 * La VIDÉO derrière une ligne de bonus vidéo — de quoi la reconnaître et aller
 * la voir : le MÊME libellé que la mission et « Mes vidéos » (missionLabelFor),
 * sa date de publication, et le lien de chaque post.
 */
export type BonusVideoRef = {
  assignmentId: string;
  title: string;
  publishedAt: number;
  posts: { platform: Plateforme; url: string }[];
};

/** Liens des posts d'une vidéo : cibles, sinon le lien legacy. http(s) seulement. */
function postLinksOf(a: Doc<"assignments">): BonusVideoRef["posts"] {
  const isHttp = (u: string) => /^https?:\/\//i.test(u);
  const fromTargets = (a.targets ?? []).flatMap((t) =>
    t.publishedUrl && isHttp(t.publishedUrl)
      ? [{ platform: t.platform, url: t.publishedUrl }]
      : [],
  );
  if (fromTargets.length > 0) return fromTargets;
  return a.publishedUrl && a.submittedPlatform && isHttp(a.publishedUrl)
    ? [{ platform: a.submittedPlatform, url: a.publishedUrl }]
    : [];
}

/**
 * Cycles de l'ÉCRAN « Mes paiements » : chacun reçoit `bonusVideos`, la vidéo de
 * chacune de ses lignes de bonus vidéo — live comme gelées, les deux portent
 * l'assignmentId. Sans ça, « Bonus vidéo — 65 478 vues » ne disait pas laquelle.
 *
 * Branché sur les DEUX queries de l'écran seulement, pas dans
 * cyclePaymentsForCreator : le classement et le digest déroulent les cycles de
 * toutes les créatrices et n'affichent aucune vidéo.
 *
 * Ce qui sort : le nom de mission qu'elle voit déjà sur la mission et dans
 * « Mes vidéos », et les liens qu'elle a elle-même collés. Rien du combo.
 */
async function withBonusVideos(
  ctx: QueryCtx,
  creatorId: Id<"creators">,
  cycles: CyclePayment[],
): Promise<(CyclePayment & { bonusVideos: BonusVideoRef[] })[]> {
  const refs = new Map<string, BonusVideoRef | null>();
  const refOf = async (id: string): Promise<BonusVideoRef | null> => {
    const known = refs.get(id);
    if (known !== undefined) return known;
    const aid = ctx.db.normalizeId("assignments", id);
    const a = aid ? await ctx.db.get(aid) : null;
    const ref =
      a && a.creatorId === creatorId
        ? {
            assignmentId: id,
            title: (await missionLabelFor(ctx, a)).formatName,
            publishedAt: assignmentPublishedAt(a),
            posts: postLinksOf(a),
          }
        : null;
    refs.set(id, ref);
    return ref;
  };
  const out = [];
  for (const c of cycles) {
    const ids = new Set<string>([
      ...c.pricingBreakdown.videoBonuses.map((b) => b.assignmentId),
      // Vidéos sous le minimum de vues : l'écran dit LESQUELLES n'ont pas touché
      // leur fixe, sinon « 2 vidéos sous 200 vues » ne se vérifie pas.
      ...(c.pricingBreakdown.perAssignment ?? []).flatMap((a) =>
        a.sousMinimum === true ? [a.assignmentId] : [],
      ),
      ...c.lineItems.flatMap((li) =>
        li.kind === "video_bonus" && li.assignmentId ? [li.assignmentId] : [],
      ),
    ]);
    const bonusVideos: BonusVideoRef[] = [];
    for (const id of ids) {
      const ref = await refOf(id);
      if (ref) bonusVideos.push(ref);
    }
    out.push({ ...c, bonusVideos });
  }
  return out;
}

export const getMyPayments = creatorQuery({
  args: {},
  handler: async (ctx) =>
    (
      await withBonusVideos(
        ctx,
        ctx.creatorId,
        await cyclePaymentsForCreator(ctx, ctx.projectId, ctx.creatorId, Date.now()),
      )
    ).map(pourLaCreatrice),
});

/**
 * ADMIN view-as — cycles/gains du créateur ciblé (lecture seule, scopé projet).
 * Ce qu'ELLE voit, donc filtré comme pour elle : un dû effacé n'y montre pas
 * son motif.
 */
export const getPaymentsAsAdmin = adminViewAsMoneyQuery({
  args: {},
  handler: async (ctx) =>
    (
      await withBonusVideos(
        ctx,
        ctx.creatorId,
        await cyclePaymentsForCreator(ctx, ctx.projectId, ctx.creatorId, Date.now()),
      )
    ).map(pourLaCreatrice),
});

/**
 * Classement d'un projet sur les gains du cycle J+30 EN COURS de chaque créateur.
 * Logique PARTAGÉE entre la query admin `leaderboard` et la creatorQuery
 * `projectLeaderboard` (portail créateur) — 0 duplication. Métrique = `totalDue`
 * du cycle courant (fixe/CPM + bonus paliers cash = le vrai « à payer »). Réutilise
 * `cyclePaymentsForCreator` (le cycle courant y est TOUJOURS présent, même à 0 $)
 * et n'en garde QUE ce cycle. Créateur sans firstPostAt (aucun post) → pas de cycle
 * → exclu. Créateurs vivants uniquement (pas d'orphelins). Trié gains desc,
 * départage par nom → `rank` (1-based). `isMe` marque la fiche de l'appelant
 * (`meCreatorId` absent côté admin → tout false). Cycles désynchronisés (chacun
 * ancré sur son 1er post) → chaque ligne porte SA fenêtre (cycleStart/cycleEnd).
 */
export async function computeProjectLeaderboard(
  ctx: QueryCtx,
  projectId: Id<"projects">,
  now: number,
  meCreatorId?: Id<"creators">,
): Promise<
  Array<{
    creatorId: Id<"creators">;
    name: string;
    rank: number;
    totalDue: number;
    /** Devise de `totalDue` — celle du cycle de la créatrice. */
    currency: string | null;
    /** 1 unité de `currency` = `rate` unités de la devise du projet (classement, écarts). */
    rate: number;
    cycleStart: number;
    cycleEnd: number;
    isMe: boolean;
  }>
> {
  const creators = await ctx.db
    .query("creators")
    .withIndex("by_project", (q) => q.eq("projectId", projectId))
    .collect();
  const project = await ctx.db.get(projectId);
  // Publications du projet en UNE lecture, partagées par toutes les créatrices
  // (cf AssignmentViewsCache) : sans ça, chaque vidéo relisait sa publication.
  const viewsCache = newViewsCache(await loadProjectPublications(ctx, projectId));
  const rows: LeaderboardLine[] = [];
  for (const c of creators) {
    // CLASSEMENT RÉSERVÉ AUX PARTENAIRES. Un talent en est exclu de fait (il ne
    // publie jamais, donc pas de firstPostAt) mais un CLIPPEUR publie, et il y
    // apparaîtrait au milieu des partenaires. Or un classement compare des
    // performances : le clippeur monte les rushes d'un talent, il n'a pas produit
    // ce qu'il publie, et son modèle de paie (montant fixe par clip) n'a rien à
    // voir avec des gains de cycle au CPM. Comparer les deux ne mesure rien.
    // Un classement SÉPARÉ par population aurait peut-être du sens un jour ; il
    // n'est pas construit ici, et l'écrire coûterait moins que de laisser croire
    // que celui-ci le remplace.
    if (resolveCreatorKind(c.kind) !== "partner") continue;
    if (c.firstPostAt === undefined) continue; // aucun post → pas de cycle
    const currentIndex = calcCycle(c.firstPostAt, now).cycleIndex;
    // SEUL le cycle en cours est demandé : c'est la seule ligne qu'on affiche.
    const cycles = await cyclePaymentsForCreator(
      ctx,
      projectId,
      c._id,
      now,
      viewsCache,
      currentIndex,
    );
    const current = cycles.find((cy) => cy.cycleIndex === currentIndex);
    if (!current) continue; // garde défensive (toujours présent en théorie)
    rows.push({
      creatorId: c._id,
      name: c.name,
      totalDue: current.totalDue,
      currency: current.currency,
      cycleStart: current.cycleStart,
      cycleEnd: current.cycleEnd,
    });
  }
  return rankLeaderboard(rows, project, meCreatorId);
}

/** Une ligne du classement avant son rang : le cycle EN COURS d'une partenaire. */
type LeaderboardLine = {
  creatorId: Id<"creators">;
  name: string;
  totalDue: number;
  currency: string | null;
  cycleStart: number;
  cycleEnd: number;
};

function rankLeaderboard(
  rows: LeaderboardLine[],
  project: Doc<"projects"> | null,
  meCreatorId?: Id<"creators">,
) {
  // Le RANG compare des gains dans des devises différentes : il se calcule sur
  // la valeur ramenée dans la devise du projet (taux réglé). Chaque ligne garde
  // son montant dans SA devise — c'est lui qu'on affiche.
  const comparable = (r: { totalDue: number; currency: string | null }) =>
    r.totalDue * (payCurrencyFactor(r.currency, project) ?? 1);
  rows.sort(
    (a, b) =>
      comparable(b) - comparable(a) || a.name.localeCompare(b.name, "fr"),
  );
  return rows.map((r, i) => ({
    ...r,
    rank: i + 1,
    rate: payCurrencyFactor(r.currency, project) ?? 1,
    isMe: meCreatorId !== undefined && r.creatorId === meCreatorId,
  }));
}

/**
 * Le classement tiré d'un passage de paie déjà fait — les MÊMES lignes que
 * `computeProjectLeaderboard`, sans relire le projet.
 *
 * Le passage calcule TOUS les cycles de chaque créatrice et garde toujours le
 * cycle en cours (cf le filtre de `cyclePaymentsForCreator`) ; le classement
 * n'en demande qu'un, avec la même ancre (`payAnchorOf` = `firstPostAt`). Même
 * population (partenaires ayant publié), même ordre de parcours (celui des
 * fiches), même tri. L'égalité est rejouée sur l'export prod et tenue par
 * lib/lectures-points-chauds.test.ts.
 */
function leaderboardOfPass(
  pass: Awaited<ReturnType<typeof projectPaymentPass>>,
  now: number,
) {
  const rows: LeaderboardLine[] = [];
  for (const c of pass.creators) {
    if (resolveCreatorKind(c.kind) !== "partner") continue;
    if (c.firstPostAt === undefined) continue;
    const currentIndex = calcCycle(c.firstPostAt, now).cycleIndex;
    const current = pass.rows.find(
      (r) => r.creatorId === c._id && r.cycleIndex === currentIndex,
    );
    if (!current) continue;
    rows.push({
      creatorId: c._id,
      name: c.name,
      totalDue: current.totalDue,
      currency: current.currency,
      cycleStart: current.cycleStart,
      cycleEnd: current.cycleEnd,
    });
  }
  return rankLeaderboard(rows, pass.project);
}

/**
 * CYCLE EN COURS d'UNE créatrice — l'en-tête de sa fiche.
 *
 * Pourquoi pas `leaderboard` filtré côté écran : le classement calcule les
 * cycles de TOUTES les créatrices du projet pour n'en garder qu'un. Sur une
 * fiche, c'est un balayage entier du projet pour un seul nombre.
 *
 * Rend `null` quand la personne n'a AUCUN cycle — un talent jamais activé, une
 * partenaire qui n'a jamais publié. Un zéro dirait « elle a gagné zéro ce
 * cycle-ci » alors qu'il n'y a pas de cycle du tout.
 */
export const getCreatorCurrentCycle = permissionQuery("payments.manage")({
  args: { creatorId: v.id("creators") },
  handler: async (ctx, { creatorId }) => {
    const creator = await ctx.db.get(creatorId);
    if (!creator || creator.projectId !== ctx.projectId) return null;
    const scope = await creatorScopeFor(ctx, ctx.userId, ctx.projectId);
    if (!isInCreatorScope(scope, creatorId)) return null;
    const anchor = payAnchorOf(creator);
    if (anchor === undefined) return null;
    const now = Date.now();
    const index = calcCycle(anchor, now).cycleIndex;
    // Idem : un seul cycle demandé, un seul calculé.
    const cycles = await cyclePaymentsForCreator(
      ctx,
      ctx.projectId,
      creatorId,
      now,
      undefined,
      index,
    );
    const courant = cycles.find((c) => c.cycleIndex === index);
    if (!courant) return null;
    return {
      totalDue: courant.totalDue,
      currency: courant.currency,
      cycleStart: courant.cycleStart,
      cycleEnd: courant.cycleEnd,
      cycleIndex: courant.cycleIndex,
    };
  },
});

/**
 * Le classement RANGÉ par le passage de paie (`leaderboardCache`, toutes les
 * 3 h et 20 s après une mutation d'argent — cf convex/dashboardCache), dans la
 * forme de `computeProjectLeaderboard`. `null` sans row en cache (projet neuf,
 * juste après un déploiement) : à l'appelant de calculer en direct.
 */
async function cachedProjectLeaderboard(
  ctx: QueryCtx,
  projectId: Id<"projects">,
  meCreatorId?: Id<"creators">,
): Promise<Awaited<ReturnType<typeof computeProjectLeaderboard>> | null> {
  const cached = await ctx.db
    .query("leaderboardCache")
    .withIndex("by_project", (q) => q.eq("projectId", projectId))
    .first();
  if (!cached) return null;
  // Une row en cache écrite AVANT les devises par barème n'en porte pas :
  // tout y était dans la devise du projet. Le cron la remplace au passage suivant.
  const projectPay = resolvePayCurrency(
    null,
    (await ctx.db.get(projectId))?.payCurrency,
  );
  return cached.rows.map((r) => ({
    creatorId: r.creatorId,
    name: r.name,
    rank: r.rank,
    totalDue: r.totalDue,
    currency: r.currency !== undefined ? r.currency : projectPay,
    rate: r.rate ?? 1,
    cycleStart: r.cycleStart,
    cycleEnd: r.cycleEnd,
    isMe: meCreatorId !== undefined && r.creatorId === meCreatorId,
  }));
}

/**
 * Leaderboard ADMIN du projet (cf computeProjectLeaderboard). isMe tout false.
 *
 * LU DANS LE CACHE depuis le 14/12/2026, comme le portail : le recalculer
 * relisait tout le projet (~7 Mo par appel en prod, 0,14 Gio par jour) pour
 * l'annuaire des créateurs et la carte du classement. Même retard que le
 * portail et que l'écran Paiements (3 h au plus, 20 s après une mutation
 * d'argent), accepté par le fondateur le 14/12. Sans row : calcul direct.
 */
export const leaderboard = permissionQuery("payments.manage")({
  args: {},
  handler: async (ctx) =>
    (await cachedProjectLeaderboard(ctx, ctx.projectId)) ??
    computeProjectLeaderboard(ctx, ctx.projectId, Date.now()),
});

/**
 * Leaderboard PORTAIL créateur — MÊME classement que la vue admin, mais la
 * créatrice n'en reçoit que le TOP 5, sa propre ligne, sa place et l'écart avec
 * la place du dessus (`boardForCreator`, règle du 04/12/2026 : jamais tout le
 * classement). Le wrapper `creatorQuery` VÉRIFIE que l'appelant est bien
 * créateur de `projectId` (requireCreator → rejet cross-projet, aucune fuite
 * d'un projet où elle n'est pas) et injecte `ctx.creatorId` → `isMe` marque sa
 * propre ligne.
 *
 * LU DANS LE CACHE (`leaderboardCache`, recalculé toutes les 3 h — cf
 * convex/leaderboardCache.ts), pas recalculé : cette query est montée dans le
 * layout du portail, et la recalculer coûtait 45 % de la facture Convex. Sans
 * row en cache (projet neuf, juste après le déploiement), calcul en direct.
 */
export const projectLeaderboard = creatorQuery({
  args: {},
  handler: async (ctx) =>
    boardForCreator(
      (await cachedProjectLeaderboard(ctx, ctx.projectId, ctx.creatorId)) ??
        (await computeProjectLeaderboard(ctx, ctx.projectId, Date.now(), ctx.creatorId)),
    ),
});

// ─── Mutations admin — marquer payé (idempotent) ─────────────────────────────

/**
 * Marque UN CYCLE J+30 d'un créateur comme payé (modèle glissant). GÈLE le
 * breakdown du cycle (fixe/CPM + bonus paliers cash) dans une row keyée par
 * (créateur, cyclePeriodKey) → lecture verbatim ensuite. On passe `cycleIndex`
 * (pas la clé date, lossy si firstPostAt n'est pas à minuit) → la fenêtre + la
 * clé sont recalculées serveur. Idempotent : un cycle déjà payé → no-op.
 */
export const markCyclePaid = permissionMutation("payments.manage")({
  args: {
    creatorId: v.id("creators"),
    cycleIndex: v.number(),
    /**
     * Le montant que l'écran a MONTRÉ pour ce cycle (`totalDue`). L'écran lit un
     * pré-calcul qui peut avoir jusqu'à une heure de retard : si le montant à geler
     * n'est plus celui-là, rien n'est payé et la mutation renvoie les deux
     * montants — on ne gèle jamais un chiffre que personne n'a vu. Absent =
     * comportement d'avant (appelant qui ne montre pas de montant).
     */
    expectedTotalDue: v.optional(v.number()),
  },
  handler: async (ctx, { creatorId, cycleIndex, expectedTotalDue }) => {
    // L'accueil admin lit un pré-calcul : cette écriture le rend faux, on
    // l'invalide ici (cf convex/dashboardCache.ts).
    await invalidatePayCaches(ctx, ctx.projectId);
    const creator = await ctx.db.get(creatorId);
    if (!creator || creator.projectId !== ctx.projectId) {
      throw err(ERR.CREATOR_NOT_FOUND, "Créateur introuvable.");
    }
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, creator._id);
    // MÊME ancre que l'écran. Sans cette bascule, un talent s'affichait payable
    // et `markCyclePaid` jetait « n'a pas encore publié » — payable à l'écran,
    // impayable en pratique.
    const anchor = payAnchorOf(creator);
    if (anchor === undefined) {
      throw err(ERR.NO_PAY_CYCLE, "Aucun cycle : ce créateur n'a ni publication ni date d'activation.");
    }
    if (!Number.isInteger(cycleIndex) || cycleIndex < 0) {
      throw err(ERR.CYCLE_INVALID, "Cycle invalide.");
    }
    const w = cycleWindow(anchor, cycleIndex);
    const period = cyclePeriodKey(w.cycleStart);
    const rows = (
      await ctx.db
        .query("payments")
        .withIndex("by_creator", (q) => q.eq("creatorId", creatorId))
        .collect()
    ).filter((p) => p.projectId === ctx.projectId);
    const existingRows = rows.filter((p) => p.period === period);
    if (existingRows.some((p) => p.status === "paid")) {
      return { ok: true, alreadyPaid: true };
    }
    // Un dû EFFACÉ ne se paie pas : le rétablir d'abord, c'est un geste à part
    // (cf cancelCycleDue / restoreCycleDue).
    if (existingRows.some((p) => p.cancellation !== undefined)) {
      throw err(
        ERR.PAYMENT_DUE_CANCELLED,
        "Ce dû a été effacé : rétablis-le avant de le payer ou d'y verser un acompte.",
      );
    }
    // Matérialise les paliers franchis AVANT le gel (Guard A intra-cycle).
    await syncBonusUnlocks(ctx, ctx.projectId, creatorId);
    // MÊMES rows que l'écran : le complément affiché est celui qu'on gèle.
    const breakdown = await computeCyclePricingBreakdown(
      ctx,
      ctx.projectId,
      creatorId,
      anchor,
      cycleIndex,
      new Set(),
      undefined,
      undefined,
      rows,
    );
    // lineItems LEGACY (modèle RepackIt) appartenant à CE cycle (via le cycle de
    // publi de leur assignment) : CAPTURÉES dans la row gelée + RETIRÉES de leur
    // row source (accruing) → pas de double compte, le total du cycle est exact.
    const assignments = (
      await ctx.db
        .query("assignments")
        .withIndex("by_creator", (q) => q.eq("creatorId", creatorId))
        .collect()
    ).filter((a) => a.projectId === ctx.projectId);
    const cycleOfAssignment = new Map(
      assignments.map((a) => [
        a._id,
        cycleIndexOf(anchor, assignmentPublishedAt(a)),
      ]),
    );
    const legacyOfCycle: LineItem[] = [];
    // D'OÙ viennent les lignes déplacées : sans ça, l'annulation les rendrait à
    // personne et le total de la row source resterait amputé.
    const movedFrom: { paymentId: Id<"payments">; lineItems: LineItem[] }[] = [];
    // Le partage est calculé AVANT toute écriture : la garde du montant vu
    // (plus bas) doit pouvoir refuser sans avoir rien déplacé.
    const sourcesAllegees: { id: Id<"payments">; keep: LineItem[] }[] = [];
    for (const r of rows) {
      if (r.status === "paid" || r.period === period) continue;
      const keep: LineItem[] = [];
      const taken: LineItem[] = [];
      for (const li of r.lineItems) {
        const cyc =
          li.assignmentId !== undefined
            ? cycleOfAssignment.get(li.assignmentId)
            : undefined;
        if (li.assignmentId !== undefined && cyc === cycleIndex) {
          legacyOfCycle.push(li);
          taken.push(li);
        } else {
          keep.push(li);
        }
      }
      if (taken.length > 0) {
        movedFrom.push({ paymentId: r._id, lineItems: taken });
        sourcesAllegees.push({ id: r._id, keep });
      }
    }
    // Pas de forfait talent ici non plus : son gel passe par
    // `markTalentMonthPaid`, qui travaille au mois et non au cycle.
    const frozen = [
      ...legacyOfCycle,
      ...frozenLineItemsFromBreakdown(breakdown),
    ];
    const now = Date.now();
    const target = existingRows[0];
    // ─── LE MONTANT VU EST LE MONTANT GELÉ, OU RIEN ───────────────────────
    // Le total que la row portera, quelle que soit la branche plus bas. Si
    // l'écran en montrait un autre (pré-calcul d'avant un relevé, d'avant un
    // barème), on ne paie pas : l'invalidation faite en tête de mutation est
    // gardée, l'écran repasse sur le calcul direct et montre le bon montant.
    const totalAGeler = recomputeTotal([...(target?.lineItems ?? []), ...frozen]);
    if (expectedTotalDue !== undefined && round2(expectedTotalDue) !== totalAGeler) {
      return {
        ok: false,
        alreadyPaid: false,
        amountChanged: { seen: round2(expectedTotalDue), current: totalAGeler },
      };
    }
    for (const src of sourcesAllegees) {
      await ctx.db.patch(src.id, {
        lineItems: src.keep,
        totalDue: recomputeTotal(src.keep),
      });
    }
    // ─── UNE DEVISE PAR ROW GELÉE ─────────────────────────────────────────
    // Même règle que l'écran (cycleCurrencyOf). Un cycle qui mélange des
    // devises ne se paie pas : additionner des euros et des dollars dans un
    // `totalDue` ferait un chiffre faux, gelé pour toujours.
    const project = await ctx.db.get(ctx.projectId);
    const { currency: paidCurrency, mixedCurrency } = cycleCurrencyOf({
      breakdown,
      hasLegacyItems: legacyOfCycle.length > 0 || (target?.lineItems.length ?? 0) > 0,
      rowCurrency: target?.currency,
      projectPay: resolvePayCurrency(null, project?.payCurrency),
      creatorCurrency: creatorPayCurrency(creator, project),
    });
    if (mixedCurrency) {
      throw err(
        ERR.PAYMENT_MIXED_CURRENCY,
        "Ce cycle mélange plusieurs devises : il ne peut pas être payé tel quel.",
      );
    }
    let paidTotal: number;
    if (target) {
      const lineItems = [...target.lineItems, ...frozen];
      paidTotal = recomputeTotal(lineItems);
      await ctx.db.patch(target._id, {
        status: "paid",
        paidAt: now,
        lineItems,
        totalDue: paidTotal,
        ...(paidCurrency !== null ? { currency: paidCurrency } : {}),
        // Reçu d'ANNULATION — l'état exact d'avant, y compris ce qui a été
        // déplacé depuis d'autres rows.
        //
        // UNE SEULE ANNULATION PAR CYCLE, et c'est ici que la règle tient : un
        // cycle déjà annulé une fois ne reçoit PLUS de reçu, même re-payé.
        // Sans cette ligne, « annuler / re-payer » rendrait l'annulation à
        // l'infini — et la limite promise à l'écran serait fausse.
        undo:
          target.revertedAt === undefined
            ? {
                previousStatus: (target.status === "scheduled"
                  ? "scheduled"
                  : "accruing") as "scheduled" | "accruing",
                previousLineItems: target.lineItems,
                previousTotalDue: target.totalDue,
                movedFrom,
                paidAt: now,
                paidTotal,
              }
            : undefined,
      });
    } else {
      paidTotal = recomputeTotal(frozen);
      await ctx.db.insert("payments", {
        projectId: ctx.projectId,
        creatorId,
        period,
        lineItems: frozen,
        totalDue: paidTotal,
        ...(paidCurrency !== null ? { currency: paidCurrency } : {}),
        status: "paid",
        paidAt: now,
        // La row n'existait pas : l'état d'avant est une row VIDE en accrual —
        // exactement ce que `getOrCreatePayment` aurait produit.
        undo: {
          previousStatus: "accruing",
          previousLineItems: [],
          previousTotalDue: 0,
          movedFrom,
          paidAt: now,
          paidTotal,
        },
        createdAt: now,
      });
    }
    // Notification créateur — hors transaction. En marquage EN MASSE (chantier A),
    // chaque cycle planifie SON action : envois parallèles, la boucle n'est ni
    // ralentie ni mise en échec par Resend. Non atteint sur le retour idempotent
    // « déjà payé » plus haut → jamais de second mail pour un même cycle.
    await ctx.scheduler.runAfter(0, internal.emails.sendPaymentPaid, {
      creatorId,
      amount: paidTotal,
      currency: paidCurrency ?? undefined,
      cycleStart: w.cycleStart,
      cycleEnd: w.cycleEnd,
    });
    return { ok: true, alreadyPaid: false };
  },
});

/**
 * Les kinds de ligne CALCULÉS AU PAIEMENT (gelés depuis le barème) — par
 * opposition à ceux ACCRUS À LA PUBLICATION (`base`, `bonus` legacy, `clip`),
 * qui existaient DÉJÀ sur la row avant qu'on la marque payée.
 *
 * C'est la frontière qui rend une annulation possible SANS reçu : on retire ce
 * que le paiement a posé, on garde ce qui était là avant. Toute nouvelle
 * lineItem gelée au paiement doit être ajoutée ici, sinon elle survivrait à
 * l'annulation et le cycle compterait double.
 */
const FROZEN_AT_PAYMENT: ReadonlySet<LineItem["kind"]> = new Set([
  "fixed",
  "cpm",
  "bonus_tier",
  "retainer",
  "challenge",
  "video_bonus",
]);

/**
 * ANNULER un paiement posé par erreur — UNE fois, et une seule.
 *
 * Ce n'est pas un « repasser en dû » : le marquage payé GÈLE des lignes (fixe,
 * CPM, paliers, forfait) et en DÉPLACE d'autres depuis les rows d'autres
 * périodes. Repasser le statut sans défaire tout ça laisserait des lignes gelées
 * dans un cycle qui se recalcule live — donc un montant compté deux fois — et
 * des rows sources amputées. L'annulation restaure donc le REÇU posé au
 * paiement : lignes d'avant, total d'avant, statut d'avant, et rend à chaque row
 * source ce qui lui avait été pris.
 *
 * UNE SEULE FOIS, parce que le reçu est CONSOMMÉ : après annulation, il n'y a
 * plus d'état d'avant à restaurer, et un second passage inventerait le sien.
 * `revertedAt` garde la trace du geste pour l'écran.
 *
 * La créatrice a déjà reçu l'e-mail « tu as été payée » : un e-mail de
 * CORRECTION part (hors transaction, comme celui du paiement).
 */
export const revertCyclePayment = permissionMutation("payments.manage")({
  args: { id: v.id("payments") },
  handler: async (ctx, { id }) => {
    // L'accueil admin lit un pré-calcul : cette écriture le rend faux, on
    // l'invalide ici (cf convex/dashboardCache.ts).
    await invalidatePayCaches(ctx, ctx.projectId);
    const p = await ctx.db.get(id);
    if (!p || p.projectId !== ctx.projectId) {
      throw err(ERR.PAYMENT_NOT_FOUND, "Paiement introuvable.");
    }
    if (p.status !== "paid") {
      throw err(ERR.PAYMENT_NOT_PAID, "Ce cycle n'est pas marqué payé.");
    }
    if (p.revertedAt !== undefined) {
      throw err(
        ERR.PAYMENT_REVERT_USED,
        "Ce cycle a déjà été annulé une fois : la seconde annulation n'existe pas.",
      );
    }
    const undo = p.undo;
    const montantVerse = undo?.paidTotal ?? p.totalDue;

    if (undo) {
      // ── CHEMIN EXACT — un reçu a été posé au paiement ─────────────────────
      // 1. Rendre à chaque row source les lignes qui lui avaient été PRISES.
      for (const m of undo.movedFrom) {
        const src = await ctx.db.get(m.paymentId);
        if (!src || src.projectId !== ctx.projectId) continue;
        const lineItems = [...src.lineItems, ...m.lineItems];
        await ctx.db.patch(m.paymentId, {
          lineItems,
          totalDue: recomputeTotal(lineItems),
        });
      }
      // 2. Restaurer la row elle-même, et CONSOMMER le reçu.
      await ctx.db.patch(id, {
        status: undo.previousStatus,
        lineItems: undo.previousLineItems,
        totalDue: undo.previousTotalDue,
        paidAt: undefined,
        undo: undefined,
        revertedAt: Date.now(),
      });
    } else {
      // ── CHEMIN RECONSTRUIT — paiement ANTÉRIEUR au reçu ───────────────────
      // Tous les cycles payés avant la mise en place du reçu n'en ont pas, et
      // ce sont précisément ceux qu'on découvre payés par erreur. Refuser
      // rendrait la fonction inutile là où elle sert le plus.
      //
      // La reconstruction est bornée par une frontière NETTE : on retire les
      // lignes CALCULÉES AU PAIEMENT (elles seront recalculées live) et on
      // garde celles ACCRUES À LA PUBLICATION, qui étaient là avant.
      //
      // Ce qu'elle ne sait PAS faire, et qu'il faut assumer : rendre à une
      // autre période les lignes legacy que le paiement lui avait prises. Elles
      // restent sur CE cycle — celui auquel leur date de publication les
      // rattache, donc l'endroit où le calcul live les attend de toute façon.
      const gardees = p.lineItems.filter((li) => !FROZEN_AT_PAYMENT.has(li.kind));
      await ctx.db.patch(id, {
        status: "accruing",
        lineItems: gardees,
        totalDue: recomputeTotal(gardees),
        paidAt: undefined,
        revertedAt: Date.now(),
      });
    }

    // Prévenir la créatrice — l'e-mail de paiement, lui, est déjà parti.
    const w = await cycleWindowOfPayment(ctx, p);
    await ctx.scheduler.runAfter(0, internal.emails.sendPaymentReverted, {
      creatorId: p.creatorId,
      amount: montantVerse,
      currency: p.currency,
      cycleStart: w.cycleStart,
      cycleEnd: w.cycleEnd,
    });

    const restauree = await ctx.db.get(id);
    return { ok: true as const, restoredTotal: restauree?.totalDue ?? 0 };
  },
});

/**
 * Fenêtre de cycle d'une row de paiement, pour les libellés d'e-mail. La row
 * porte sa `period` (= début de cycle) ; on retombe sur `createdAt` quand la
 * fiche créatrice n'a plus d'ancre — un e-mail avec une période approximative
 * vaut mieux qu'une annulation qui échoue.
 */
async function cycleWindowOfPayment(
  ctx: MutationCtx,
  p: Doc<"payments">,
): Promise<{ cycleStart: number; cycleEnd: number }> {
  const creator = await ctx.db.get(p.creatorId);
  const anchor = creator ? payAnchorOf(creator) : undefined;
  if (anchor !== undefined) {
    const parsed = Date.parse(p.period);
    if (!Number.isNaN(parsed)) {
      return { cycleStart: parsed, cycleEnd: parsed + CYCLE_LENGTH_MS };
    }
  }
  return { cycleStart: p.createdAt, cycleEnd: p.createdAt + CYCLE_LENGTH_MS };
}

// ─── EFFACER LE DÛ D'UN CYCLE (et le rétablir) ───────────────────────────────

/** Motif d'effacement : au plus ce nombre de caractères (le reste est coupé). */
const CANCEL_REASON_MAX = 1000;

/**
 * Ce que vaut un cycle OUVERT à cet instant, calculé comme l'écran le calcule
 * (`cyclePaymentsForCreator`, branche « en cours ») : lignes legacy rangées
 * dans ce cycle par leur publication + barème live. Rend aussi le détail, prêt
 * à être gelé. Ne lit pas `cancellation` : sur un cycle effacé, c'est ce qu'il
 * vaudrait s'il était rétabli.
 */
async function cycleDueNow(
  ctx: QueryCtx,
  projectId: Id<"projects">,
  creator: Doc<"creators">,
  anchor: number,
  cycleIndex: number,
  rows: Doc<"payments">[],
  now: number,
): Promise<{ totalDue: number; lineItems: LineItem[]; currency: string | null }> {
  const currentCycle = calcCycle(anchor, now).cycleIndex;
  const assignments = (
    await ctx.db
      .query("assignments")
      .withIndex("by_creator", (q) => q.eq("creatorId", creator._id))
      .collect()
  ).filter((a) => a.projectId === projectId);
  const cycleOfAssignment = new Map(
    assignments.map((a) => [a._id, cycleIndexOf(anchor, assignmentPublishedAt(a))]),
  );
  const legacy: LineItem[] = [];
  for (const r of rows) {
    if (r.status === "paid") continue;
    for (const li of r.lineItems) {
      const cyc = li.assignmentId ? cycleOfAssignment.get(li.assignmentId) : undefined;
      if ((cyc ?? currentCycle) === cycleIndex) legacy.push(li);
    }
  }
  const legacyIds = new Set(
    legacy
      .filter((li) => li.assignmentId !== undefined)
      .map((li) => li.assignmentId as string),
  );
  const breakdown = await computeCyclePricingBreakdown(
    ctx,
    projectId,
    creator._id,
    anchor,
    cycleIndex,
    legacyIds,
    undefined,
    undefined,
    rows,
  );
  const project = await ctx.db.get(projectId);
  const period = cyclePeriodKey(cycleWindow(anchor, cycleIndex).cycleStart);
  const openRow = rows.find((r) => r.period === period && r.status !== "paid");
  const { currency } = cycleCurrencyOf({
    breakdown,
    hasLegacyItems: legacy.length > 0,
    rowCurrency: openRow?.currency,
    projectPay: resolvePayCurrency(null, project?.payCurrency),
    creatorCurrency: creatorPayCurrency(creator, project),
  });
  return {
    totalDue: round2(recomputeTotal(legacy) + breakdown.total),
    lineItems: [...legacy, ...frozenLineItemsFromBreakdown(breakdown)],
    currency,
  };
}

/** La créatrice, son ancre et ses rows du projet — refuse ce qui n'est pas un cycle à elle. */
async function cycleTarget(
  ctx: QueryCtx & { projectId: Id<"projects">; userId: Id<"users"> },
  creatorId: Id<"creators">,
  cycleIndex: number,
  now: number,
) {
  const creator = await ctx.db.get(creatorId);
  if (!creator || creator.projectId !== ctx.projectId) {
    throw err(ERR.CREATOR_NOT_FOUND, "Créateur introuvable.");
  }
  await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, creator._id);
  const anchor = payAnchorOf(creator);
  if (anchor === undefined) {
    throw err(ERR.NO_PAY_CYCLE, "Aucun cycle : ce créateur n'a ni publication ni date d'activation.");
  }
  // Un cycle À VENIR n'a encore rien à effacer : on efface ce qui a couru.
  if (
    !Number.isInteger(cycleIndex) ||
    cycleIndex < 0 ||
    cycleIndex > calcCycle(anchor, now).cycleIndex
  ) {
    throw err(ERR.CYCLE_INVALID, "Cycle invalide.");
  }
  const period = cyclePeriodKey(cycleWindow(anchor, cycleIndex).cycleStart);
  const rows = (
    await ctx.db
      .query("payments")
      .withIndex("by_creator", (q) => q.eq("creatorId", creatorId))
      .collect()
  ).filter((p) => p.projectId === ctx.projectId);
  return { creator, anchor, period, rows };
}

/**
 * EFFACER LE DÛ d'un cycle — on ne le paiera pas, et il n'est pas marqué payé.
 *
 * Né d'une séparation (25/11/2026) : une créatrice manque à une clause de son
 * contrat, on ne la paie pas. « Marquer payé » à 0 mentirait (un e-mail « tu as
 * été payée » partirait, la Compta croirait l'argent sorti). Arbitrages du
 * fondateur : CYCLE PAR CYCLE, MOTIF OBLIGATOIRE, RÉTABLIR À TOUT MOMENT,
 * rentabilité INCHANGÉE (le coût reste ce qu'elle a gagné), AUCUN E-MAIL.
 *
 * Ce que fait le geste : la row de la période reçoit `cancellation` (motif,
 * auteur, montant, détail gelé) et une ligne de journal. Le cycle vaut 0, sort
 * de « À payer », du total dû et de la trésorerie de la Compta. Un cycle EN
 * COURS est effacé tout entier : ce que ses vidéos rapporteraient ensuite est
 * effacé avec lui. Les acomptes déjà versés restent versés.
 *
 * MÊME garde que `markCyclePaid` : si l'écran montrait un autre montant que
 * celui du moment, rien n'est effacé et les deux montants sont rendus.
 */
export const cancelCycleDue = permissionMutation("payments.manage")({
  args: {
    creatorId: v.id("creators"),
    cycleIndex: v.number(),
    reason: v.string(),
    /** Le montant que l'écran a MONTRÉ (`totalDue`) — cf markCyclePaid. */
    expectedTotalDue: v.optional(v.number()),
  },
  handler: async (ctx, { creatorId, cycleIndex, reason, expectedTotalDue }) => {
    // L'accueil admin lit un pré-calcul : cette écriture le rend faux, on
    // l'invalide ici (cf convex/dashboardCache.ts).
    await invalidatePayCaches(ctx, ctx.projectId);
    const motif = reason.trim().slice(0, CANCEL_REASON_MAX);
    if (motif.length === 0) {
      throw err(ERR.CANCEL_REASON_REQUIRED, "Un motif est obligatoire pour effacer un dû.");
    }
    const now = Date.now();
    const { creator, anchor, period, rows } = await cycleTarget(
      ctx,
      creatorId,
      cycleIndex,
      now,
    );
    const existingRows = rows.filter((p) => p.period === period);
    if (existingRows.some((p) => p.status === "paid")) {
      throw err(
        ERR.PAYMENT_ALREADY_PAID,
        "Ce cycle est déjà payé : s'il n'a pas été versé, annule d'abord le paiement.",
      );
    }
    if (existingRows.some((p) => p.cancellation !== undefined)) {
      return { ok: true as const, alreadyCancelled: true };
    }
    const due = await cycleDueNow(ctx, ctx.projectId, creator, anchor, cycleIndex, rows, now);
    if (expectedTotalDue !== undefined && round2(expectedTotalDue) !== due.totalDue) {
      return {
        ok: false as const,
        alreadyCancelled: false,
        amountChanged: { seen: round2(expectedTotalDue), current: due.totalDue },
      };
    }
    const row = await getOrCreatePayment(ctx, {
      projectId: ctx.projectId,
      creatorId,
      period,
      now,
    });
    const remaining = Math.max(0, round2(due.totalDue - advancedTotalOf(row)));
    await ctx.db.patch(row._id, {
      cancellation: {
        at: now,
        by: ctx.userId,
        reason: motif,
        amount: due.totalDue,
        remaining,
        ...(due.currency !== null ? { currency: due.currency } : {}),
        lineItems: due.lineItems,
      },
      cancellationLog: [
        ...(row.cancellationLog ?? []),
        { kind: "cancel" as const, at: now, by: ctx.userId, reason: motif, amount: due.totalDue },
      ],
    });
    return {
      ok: true as const,
      alreadyCancelled: false,
      amount: due.totalDue,
      remaining,
    };
  },
});

/**
 * RÉTABLIR un dû effacé — à tout moment, autant de fois qu'il le faut, chaque
 * geste au journal. Le cycle redevient dû et se RECALCULE en direct : il revient
 * au montant qu'il vaut maintenant (vues gagnées entre-temps comprises), pas à
 * celui de l'effacement. Aucun e-mail, comme pour l'effacement.
 */
export const restoreCycleDue = permissionMutation("payments.manage")({
  args: { id: v.id("payments") },
  handler: async (ctx, { id }) => {
    await invalidatePayCaches(ctx, ctx.projectId);
    const p = await ctx.db.get(id);
    if (!p || p.projectId !== ctx.projectId) {
      throw err(ERR.PAYMENT_NOT_FOUND, "Paiement introuvable.");
    }
    if (p.cancellation === undefined) {
      throw err(ERR.PAYMENT_NOT_CANCELLED, "Ce cycle n'a pas de dû effacé à rétablir.");
    }
    // Une fiche supprimée n'a plus de portée de créatrices : seul le projet garde.
    if ((await ctx.db.get(p.creatorId)) !== null) {
      await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, p.creatorId);
    }
    const now = Date.now();
    await ctx.db.patch(id, {
      cancellation: undefined,
      cancellationLog: [
        ...(p.cancellationLog ?? []),
        { kind: "restore" as const, at: now, by: ctx.userId, amount: p.cancellation.amount },
      ],
    });
    return { ok: true as const };
  },
});

/**
 * Ce que vaudrait un cycle effacé s'il était rétabli maintenant — la ligne
 * « Vaut aujourd'hui » de la fenêtre « Rétablir ». Lue à l'ouverture de la
 * fenêtre seulement (un seul cycle calculé).
 */
export const restoreCycleDuePreview = permissionQuery("payments.manage")({
  args: { creatorId: v.id("creators"), cycleIndex: v.number() },
  handler: async (ctx, { creatorId, cycleIndex }) => {
    const now = Date.now();
    const { creator, anchor, rows } = await cycleTarget(ctx, creatorId, cycleIndex, now);
    const due = await cycleDueNow(ctx, ctx.projectId, creator, anchor, cycleIndex, rows, now);
    return { totalDue: due.totalDue, currency: due.currency };
  },
});

/**
 * ACOMPTE — enregistre un versement PARTIEL sur un cycle encore ouvert.
 *
 * Le cycle NE se ferme PAS et son montant continue de suivre les vues : le reste
 * dû est recalculé à chaque lecture (« dû du jour − déjà versé »). C'est
 * l'arbitrage produit — un reste ferme exigerait de geler le cycle au premier
 * versement, donc de payer d'avance des vues pas encore faites.
 *
 * Un acompte n'est PAS une ligne de paie : les `lineItems` disent ce qui est
 * GAGNÉ, les `advances` ce qui est VERSÉ. Les mélanger ferait baisser le montant
 * gagné du cycle à chaque virement — et le grand livre deviendrait illisible.
 */
export const recordAdvance = permissionMutation("payments.manage")({
  args: {
    creatorId: v.id("creators"),
    cycleIndex: v.number(),
    amount: v.number(),
    note: v.optional(v.string()),
  },
  handler: async (ctx, { creatorId, cycleIndex, amount, note }) => {
    // L'accueil admin lit un pré-calcul : cette écriture le rend faux, on
    // l'invalide ici (cf convex/dashboardCache.ts).
    await invalidatePayCaches(ctx, ctx.projectId);
    if (!(amount > 0)) {
      throw err(ERR.ADVANCE_INVALID, "Le montant d'un acompte doit être positif.");
    }
    const creator = await ctx.db.get(creatorId);
    if (!creator || creator.projectId !== ctx.projectId) {
      throw err(ERR.CREATOR_NOT_FOUND, "Créateur introuvable.");
    }
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, creator._id);
    const anchor = payAnchorOf(creator);
    if (anchor === undefined) {
      throw err(ERR.NO_PAY_CYCLE, "Aucun cycle : ce créateur n'a ni publication ni date d'activation.");
    }
    if (!Number.isInteger(cycleIndex) || cycleIndex < 0) {
      throw err(ERR.CYCLE_INVALID, "Cycle invalide.");
    }
    const w = cycleWindow(anchor, cycleIndex);
    const period = cyclePeriodKey(w.cycleStart);
    const now = Date.now();
    const row = await getOrCreatePayment(ctx, {
      projectId: ctx.projectId,
      creatorId,
      period,
      now,
    });
    if (row.status === "paid") {
      throw err(
        ERR.PAYMENT_ALREADY_PAID,
        "Ce cycle est déjà soldé : un acompte n'a plus d'objet.",
      );
    }
    if (row.cancellation !== undefined) {
      throw err(
        ERR.PAYMENT_DUE_CANCELLED,
        "Ce dû a été effacé : rétablis-le avant de le payer ou d'y verser un acompte.",
      );
    }
    // L'acompte est versé dans la devise de la CRÉATRICE, et la row la retient :
    // un acompte en euros ne se déduit jamais d'un dû en dollars (le paiement
    // compare cette devise à celle du cycle, cf cycleCurrencyOf).
    const project = await ctx.db.get(ctx.projectId);
    const advanceCurrency = creatorPayCurrency(creator, project);
    if (
      row.currency !== undefined &&
      resolvePayCurrency(row.currency, project?.payCurrency) !== advanceCurrency
    ) {
      throw err(
        ERR.PAYMENT_MIXED_CURRENCY,
        "Ce cycle mélange plusieurs devises : il ne peut pas être payé tel quel.",
      );
    }
    const advances = [
      ...(row.advances ?? []),
      {
        amount: round2(amount),
        at: now,
        actorUserId: ctx.userId,
        ...(note?.trim() ? { note: note.trim() } : {}),
      },
    ];
    await ctx.db.patch(row._id, {
      advances,
      ...(advanceCurrency !== null && row.currency === undefined
        ? { currency: advanceCurrency }
        : {}),
    });
    return {
      ok: true as const,
      advancedTotal: round2(advances.reduce((s, a) => s + a.amount, 0)),
    };
  },
});

/**
 * Devise à geler sur une row MENSUELLE (`markPaymentPaid`, `markPeriodPaid`) :
 * celle de son breakdown, sinon celle de la créatrice. Refuse une row dont les
 * lignes legacy (devise du projet) ou un acompte (devise déjà retenue) ne
 * parlent pas la même devise que ses barèmes.
 */
async function monthlyRowCurrency(
  ctx: MutationCtx,
  p: Doc<"payments">,
  breakdownCurrency: string | null,
): Promise<{ currency?: string }> {
  const project = await ctx.db.get(p.projectId);
  const creator = await ctx.db.get(p.creatorId);
  const { currency, mixedCurrency } = cycleCurrencyOf({
    breakdown: { currency: breakdownCurrency, mixedCurrency: false },
    hasLegacyItems: p.lineItems.length > 0,
    rowCurrency: p.currency,
    projectPay: resolvePayCurrency(null, project?.payCurrency),
    creatorCurrency: creator
      ? creatorPayCurrency(creator, project)
      : resolvePayCurrency(null, project?.payCurrency),
  });
  if (mixedCurrency) {
    throw err(
      ERR.PAYMENT_MIXED_CURRENCY,
      "Ce cycle mélange plusieurs devises : il ne peut pas être payé tel quel.",
    );
  }
  return currency !== null ? { currency } : {};
}

/** Marque UN paiement comme payé. Idempotent : re-marquer ne change pas paidAt. */
export const markPaymentPaid = permissionMutation("payments.manage")({
  args: { id: v.id("payments") },
  handler: async (ctx, { id }) => {
    // L'accueil admin lit un pré-calcul : cette écriture le rend faux, on
    // l'invalide ici (cf convex/dashboardCache.ts).
    await invalidatePayCaches(ctx, ctx.projectId);
    const p = await ctx.db.get(id);
    if (!p || p.projectId !== ctx.projectId) {
      throw new ConvexError("Paiement introuvable.");
    }
    if (p.status === "paid") return { ok: true, alreadyPaid: true };
    if (p.cancellation !== undefined) {
      throw err(
        ERR.PAYMENT_DUE_CANCELLED,
        "Ce dû a été effacé : rétablis-le avant de le payer ou d'y verser un acompte.",
      );
    }
    // Matérialise les paliers franchis AVANT le gel (Guard A intra-période :
    // un palier juste franchi de cette période est attribué puis gelé).
    await syncBonusUnlocks(ctx, p.projectId, p.creatorId);
    // GEL au paiement : fige le montant PRICING (fixe/CPM + bonus paliers cash)
    // dans la row → lecture verbatim ensuite, jamais recalculée.
    const frozen = await frozenPricingLineItems(ctx, p);
    const lineItems = [...p.lineItems, ...frozen.items];
    await ctx.db.patch(id, {
      status: "paid",
      paidAt: Date.now(),
      lineItems,
      totalDue: recomputeTotal(lineItems),
      ...(await monthlyRowCurrency(ctx, p, frozen.currency)),
    });
    return { ok: true, alreadyPaid: false };
  },
});

/**
 * Marque TOUTE une période comme payée (masse). Idempotent : saute les
 * paiements déjà payés (leur paidAt est préservé). Retourne le nb basculé.
 */
/**
 * PAYER UN MOIS DE FORFAIT à UN talent.
 *
 * ⚠️ SCOPÉE À UN CRÉATEUR, contrairement à `markPeriodPaid` qui marque payée
 * TOUTE ligne non payée de la période — partenaires compris. L'écran ne
 * l'utilise pas et le dit en commentaire ; la réutiliser pour un talent aurait
 * versé la paie de tout le projet d'un clic.
 *
 * ⚠️ C'EST ICI QUE LE MONTANT SE FIGE. La ligne `retainer` est ÉCRITE dans la
 * row, avec le forfait tel qu'il est à cet instant ; la lecture d'une row payée
 * la relit verbatim et ne consulte plus la fiche. Conséquence voulue : passer un
 * forfait de 300 à 400 € applique 400 € au mois courant s'il est encore dû et
 * aux suivants, et ne touche JAMAIS un mois déjà payé. Même principe que
 * `pricingSnapshot` sur les publications.
 *
 * IDEMPOTENTE : un mois déjà payé est un no-op, jamais un second versement.
 *
 * AUCUN CRON N'APPELLE CECI. Le seul geste qui verse est un clic d'admin, après
 * lecture du récap — c'est la condition posée pour le premier talent réel.
 */
export const markTalentMonthPaid = permissionMutation("payments.manage")({
  args: { creatorId: v.id("creators"), period: v.string() },
  handler: async (ctx, { creatorId, period }) => {
    // L'accueil admin lit un pré-calcul : cette écriture le rend faux, on
    // l'invalide ici (cf convex/dashboardCache.ts).
    await invalidatePayCaches(ctx, ctx.projectId);
    const creator = await ctx.db.get(creatorId);
    if (!creator || creator.projectId !== ctx.projectId) {
      throw new ConvexError("Créateur introuvable.");
    }
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, creator._id);
    if (resolveCreatorKind(creator.kind) !== "talent") {
      throw new ConvexError("Le forfait mensuel ne concerne que les talents.");
    }
    if (!/^\d{4}-\d{2}$/.test(period)) {
      throw new ConvexError("Mois invalide (attendu « YYYY-MM »).");
    }
    // Le mois doit être DÛ : ni antérieur à l'activation, ni postérieur à
    // l'arrêt. Sans ce contrôle, un mois forgé créerait une row payée que
    // l'écran n'afficherait jamais — de l'argent versé hors de toute lecture.
    const dus = monthsDue({
      startAt: creator.payStartAt ?? null,
      endAt: creator.payEndAt ?? null,
      now: Date.now(),
    });
    if (!dus.includes(period)) {
      throw new ConvexError(
        `Le mois ${monthLabelFr(period)} n'est pas dû à ce talent.`,
      );
    }
    const montant = retainerAmountFor(creator);
    if (montant === null) {
      throw new ConvexError("Aucun forfait mensuel réglé sur cette fiche.");
    }

    const existante = (
      await ctx.db
        .query("payments")
        .withIndex("by_creator", (q) => q.eq("creatorId", creatorId))
        .collect()
    ).find((p) => p.projectId === ctx.projectId && p.period === period);
    if (existante?.status === "paid") {
      return { ok: true, alreadyPaid: true, amount: existante.totalDue };
    }

    const ligne = retainerLineFor(creator, period)!;
    const now = Date.now();
    // Le forfait est dans la devise du TALENT, et la row la retient.
    const talentCurrency = creatorPayCurrency(creator, await ctx.db.get(ctx.projectId));
    const currencyField = talentCurrency !== null ? { currency: talentCurrency } : {};
    if (existante) {
      const lineItems = [...existante.lineItems, ligne];
      await ctx.db.patch(existante._id, {
        status: "paid",
        paidAt: now,
        lineItems,
        totalDue: recomputeTotal(lineItems),
        ...currencyField,
      });
    } else {
      await ctx.db.insert("payments", {
        projectId: ctx.projectId,
        creatorId,
        period,
        lineItems: [ligne],
        totalDue: ligne.amount,
        ...currencyField,
        status: "paid",
        paidAt: now,
        createdAt: now,
      });
    }
    return { ok: true, alreadyPaid: false, amount: ligne.amount };
  },
});

export const markPeriodPaid = permissionMutation("payments.manage")({
  args: { period: v.string() },
  handler: async (ctx, { period }) => {
    // L'accueil admin lit un pré-calcul : cette écriture le rend faux, on
    // l'invalide ici (cf convex/dashboardCache.ts).
    await invalidatePayCaches(ctx, ctx.projectId);
    const payments = await ctx.db
      .query("payments")
      .withIndex("by_project_period", (q) =>
        q.eq("projectId", ctx.projectId).eq("period", period),
      )
      .collect();
    const now = Date.now();
    let marked = 0;
    for (const p of payments) {
      if (p.status === "paid") continue;
      // Un dû effacé reste effacé : le marquage en masse ne le paie pas.
      if (p.cancellation !== undefined) continue;
      await syncBonusUnlocks(ctx, p.projectId, p.creatorId);
      const frozen = await frozenPricingLineItems(ctx, p);
      const lineItems = [...p.lineItems, ...frozen.items];
      await ctx.db.patch(p._id, {
        status: "paid",
        paidAt: now,
        lineItems,
        totalDue: recomputeTotal(lineItems),
        ...(await monthlyRowCurrency(ctx, p, frozen.currency)),
      });
      marked++;
    }
    return { marked };
  },
});

// ─── Backfill one-shot — ancre firstPostAt (cycle J+30) ───────────────────────

/**
 * BACKFILL idempotent de creators.firstPostAt : pour chaque créateur ayant ≥1
 * publication published/paid mais PAS encore de firstPostAt, pose firstPostAt =
 * date de sa 1re publication (min assignmentPublishedAt). FIGÉ ensuite (jamais
 * réécrit — un créateur avec firstPostAt est SKIPPÉ). Ne touche AUCUNE paie (rien
 * n'est versé) : ne fait que poser l'ancre du cycle. Créateur sans post publié →
 * skippé (pas de cycle, pas de date fantôme).
 *
 * Runnable post-merge : `npx convex run payments:backfillFirstPostAt` (dev puis --prod).
 */
export const backfillFirstPostAt = internalMutation({
  args: {},
  handler: async (ctx): Promise<{ updated: number; skipped: number }> => {
    const creators = await ctx.db.query("creators").collect();
    let updated = 0;
    let skipped = 0;
    for (const creator of creators) {
      if (creator.firstPostAt !== undefined) {
        skipped++; // ancre déjà posée → figée, jamais réécrite
        continue;
      }
      const assignments = await ctx.db
        .query("assignments")
        .withIndex("by_creator", (q) => q.eq("creatorId", creator._id))
        .collect();
      const published = assignments.filter(
        (a) => a.status === "published" || a.status === "paid",
      );
      if (published.length === 0) {
        skipped++; // aucun post publié → pas d'ancre (pas de cycle)
        continue;
      }
      const firstPostAt = Math.min(
        ...published.map((a) => assignmentPublishedAt(a)),
      );
      await ctx.db.patch(creator._id, { firstPostAt });
      updated++;
    }
    return { updated, skipped };
  },
});

// ─── Cleanup e2e (gated E2E_SECRET) ──────────────────────────────────────────

/** Supprime les paiements liés à un créateur de test ([E2E_TEST] / e2e-creator). */
/**
 * TEST — retire le reçu d'annulation d'une row payée, pour rejouer le cas des
 * paiements ANTÉRIEURS au reçu (toute la prod du 7 septembre 2026). Sans ce
 * backdoor, le chemin reconstruit ne serait jamais exercé : un test ne peut pas
 * remonter le temps avant le déploiement.
 */
export const e2eForgetUndoReceipt = e2eMutation({
  args: { id: v.id("payments") },
  handler: async (ctx, { id }) => {
    await ctx.db.patch(id, { undo: undefined });
    return { ok: true as const };
  },
});

export const cleanupTestPayments = e2eMutation({
  args: {},
  handler: async (ctx) => {
    const all = await ctx.db.query("payments").collect();
    let deleted = 0;
    for (const p of all) {
      const creator = await ctx.db.get(p.creatorId);
      const isTest =
        creator !== null &&
        (creator.name.startsWith("[E2E_TEST]") ||
          creator.email.includes("e2e-creator"));
      if (creator === null || isTest) {
        await ctx.db.delete(p._id);
        deleted++;
      }
    }
    return { deleted };
  },
});

/**
 * Ce que le cron de l'accueil range pour la paie (cf convex/dashboardCache) :
 * le total dû (JSON de `dashboardCache`) et le classement du portail (lignes de
 * `leaderboardCache`), tirés d'UN passage de paie. Ils étaient calculés par
 * deux queries qui relisaient chacune tout le projet.
 */
export const computePayrollCaches = internalQuery({
  args: { projectId: v.id("projects") },
  handler: async (
    ctx,
    { projectId },
  ): Promise<{
    dueTotalJson: string;
    /** Les lignes de l'écran Paiements, en parts JSON (cf `paymentRowsParts`). */
    rowsParts: string[];
    /** Compteur d'invalidations lu AVEC le calcul (cf dashboardCache). */
    epoch: number;
    leaderboard: {
      creatorId: Id<"creators">;
      name: string;
      rank: number;
      totalDue: number;
      currency: string | null;
      rate: number;
      cycleStart: number;
      cycleEnd: number;
    }[];
  }> => {
    const now = Date.now();
    const epoch = await readPayEpoch(ctx, projectId);
    const pass = await projectPaymentPass(ctx, projectId, now);
    return {
      dueTotalJson: JSON.stringify(dueTotalOfRows(pass.rows, pass.project)),
      rowsParts: paymentRowsParts(pass.rows),
      epoch,
      leaderboard: leaderboardOfPass(pass, now).map(
        ({ creatorId, name, rank, totalDue, currency, rate, cycleStart, cycleEnd }) => ({
          creatorId,
          name,
          rank,
          totalDue,
          currency,
          rate,
          cycleStart,
          cycleEnd,
        }),
      ),
    };
  },
});

/** E2E — recalcul immédiat du total dû, sans attendre le cron. */
export const e2eRefreshDueTotalCache = e2eMutation({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }): Promise<{ changed: boolean }> =>
    writeDashboardCacheIfChanged(
      ctx,
      projectId,
      "dueTotal",
      JSON.stringify(await computeDueTotal(ctx, projectId)),
    ),
});
