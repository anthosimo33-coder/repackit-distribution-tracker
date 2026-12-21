import {
  adminViewAsMoneyQuery,
  creatorQuery,
  e2eMutation,
  permissionMutation,
  permissionQuery,
  creatorScopeFor,
  requireCreatorInScope,
  type ProjectMutationCtx,
} from "./functions";
import { isInCreatorScope } from "./creatorScope";
import { missionDay, summarizePricingUsage } from "./pricingUsage";
import { collectAvailability } from "./collectAvailability";
import { ConvexError, v } from "convex/values";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { periodOf } from "./payments";
import { cycleIndexOf, cyclePeriodKey, cycleWindow } from "./payCycle";
import {
  videoBonusCarrier,
  videoBonusIsSettled,
  videoBonusCostOf,
  videoBonusLedger,
  type CarryRow,
} from "./videoBonusCarry";
import { isRemunerated, payFlagsOfPublication, type RemunerationFlags } from "./remunerate";
import { isBonusTierPost, isPromoPost } from "./viewCounters";
import { postPayBlock, payBlockNeedsAccount, type MissionPayBlock } from "./missionPayBlock";
import {
  aggregatePayWindow,
  payBaseIsFrozen,
  payCutoffAt,
  payCutoffReached,
  retainedViews,
  type RetainedViews,
} from "./payWindow";
import { ERR, err } from "./errorCodes";
import { resolveCreatorKind } from "./roles";
import { matchCompteByHandle } from "./creatorAvatar";
import {
  normalizeCurrency,
  PAY_CURRENCY_CHOICES,
  payCurrencyFactor,
  resolvePayCurrency,
  type PayFxProject,
} from "./payCurrency";
import {
  admitPricingCurrency,
  adoptablePayCurrencies,
  creatorPayCurrency,
  ensureCreatorPayCurrency,
  payCurrencyConflict,
  pricingPayCurrency,
} from "./creatorPayCurrency";

/**
 * Pricing v2 — barèmes + MOTEUR de paie (réplique serveur).
 *
 * ⚠️ ARGENT. computeMonthlyPayout / assignmentCpm / tiersOf / evaluateBonusTiers
 * DOIVENT rester IDENTIQUES à lib/pricing-engine.ts (testé Vitest ; règle A6 —
 * un module convex/ ne peut pas importer lib/). Toute évolution = des DEUX côtés.
 *
 * v2 : le bonus PAR VIDÉO de v1 est RETIRÉ du moteur ; le bonus est désormais à
 * PALIERS sur le cumul de vues du créateur (cf bonusUnlocks + computeLive…).
 *
 * ⚠️ TS7022 — computeLivePricingBreakdown / syncBonusUnlocks sont annotés.
 */

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Plafond DUR de rémunération PAR VIDÉO — GLOBAL tous projets. RÉPLIQUE de
 * lib/pricing-engine.MAX_PAY_PER_VIDEO_EUR (A6 — convex/ ne peut pas importer
 * lib/). DOIT rester identique. Cf computeMonthlyPayout (ici) + computeEarnings
 * (convex/payments) qui l'importe.
 */
export const MAX_PAY_PER_VIDEO_EUR = 150;

export type PricingSnapshot = {
  pricingId: Id<"pricings">;
  /** Devise figée du barème — réplique de lib/pricing-engine (A6). */
  currency?: string;
  montantFixe: number;
  nbVideosCible: number;
  tauxCPM: number;
  /**
   * SEUIL DE VUES QUI CONDITIONNE LE FIXE — 0 ou absent = aucune condition.
   * Réplique de lib/pricing-engine (règle A6) : le commentaire de fond y vit.
   * ABSOLU, jamais pro-raté, et il ne touche QUE le fixe.
   */
  seuilVuesFixe?: number;
  /**
   * MINIMUM DE VUES PAR VIDÉO — 0 ou absent = aucun. Réplique de
   * lib/pricing-engine (A6) : sous la barre, la vidéo ne touche pas son fixe et
   * ne consomme rien du budget ; le CPM reste dû. Une vidéo non mesurée n'est
   * pas jugée.
   */
  minVuesParVideo?: number;
  // legacy v1 (ignorés par le moteur v2 ; conservés sur les snapshots existants).
  seuilBonusVues: number;
  montantBonus: number;
};

type PayoutItem = {
  assignmentId: string;
  snapshot: PricingSnapshot;
  totalViews: number;
  /**
   * VUES DE LA PÉRIODE (fin de période, sans la fenêtre J+30) — SEUL le seuil du
   * fixe les lit ; le CPM garde `totalViews`. Réplique A6 : le raisonnement vit
   * dans lib/pricing-engine.
   */
  periodViews?: number;
  /**
   * Un post rémunéré de la vidéo sans mesure ⇒ le minimum par vidéo ne la juge
   * pas (réplique A6, cf lib/pricing-engine.PayoutItem.viewsUnmeasured).
   */
  viewsUnmeasured?: boolean;
  /**
   * Vidéo EN PLUS, à l'initiative du créateur (réplique A6, cf
   * lib/pricing-engine.PayoutItem.extra) : une place du fixe seulement en
   * remplacement d'une mission du groupe restée sous le minimum.
   */
  extra?: boolean;
};

export type PerPricing = {
  pricingId: string;
  /** Un assignment RÉEL de ce groupe (représentant de la ligne « Fixe » gelée). */
  firstAssignmentId: string;
  videoCount: number;
  nbVideosCible: number;
  montantFixe: number;
  fixePerVideo: number;
  fixed: number;
  cpm: number;
  /** Seuil conditionnant le fixe (0 = aucun). */
  seuilVuesFixe: number;
  /** Vues CUMULÉES du groupe — l'assiette comparée au seuil. */
  groupViews: number;
  /**
   * Le fixe est-il ANNULÉ par la condition ? `true` ⇒ `fixed` vaut 0 alors que
   * `montantFixe` annonce toujours le contrat : l'écran doit pouvoir dire
   * « 0 sur 700 — seuil non atteint », pas afficher un contrat à zéro.
   */
  fixeBloque: boolean;
  /** Minimum de vues par vidéo (0 = aucun). */
  minVuesParVideo: number;
  /** Missions du groupe sous le minimum (comptées dans `videoCount`). */
  videosSousMinimum: number;
  /** Vidéos en plus du groupe (absent s'il n'y en a aucune ; hors `videoCount`). */
  extras?: number;
  /** Parmi elles, celles qui ont pris la place d'une mission sous le minimum. */
  extrasRemplacantes?: number;
  // ─── AFFICHAGE SEUL — le détail du calcul sur l'écran Paiements ─────────
  // Aucun montant n'en dépend : `fixed` et `cpm` restent la paie. Lus sur le
  // snapshot figé du groupe, jamais sur le barème courant.
  /** Taux CPM figé du groupe (identique pour tous ses membres, cf payoutGroupKey). */
  tauxCPM: number;
  /** Vues payables du groupe, missions ET vidéos en plus : l'assiette du CPM, avant plafond. */
  cpmViews: number;
  /** Ce que le plafond par vidéo a retiré du CPM du groupe (déjà déduit de `cpm`). */
  cpmRogne: number;
  /** Vidéos du groupe dont la paie a touché le plafond par vidéo. */
  videosPlafonnees: number;
  /** Vidéos qui ont reçu une part du fixe (missions, et vidéos en plus remplaçantes). */
  videosAuFixe: number;
  /** Missions qui passaient le minimum mais n'ont rien reçu : le forfait était déjà plein. */
  videosHorsForfait: number;
};

export interface MonthlyPayout {
  fixedTotal: number;
  cpmTotal: number;
  total: number;
  perPricing: PerPricing[];
  perAssignment: {
    assignmentId: string;
    pricingId: string;
    /** Assiette AVANT plafond (vues payables retenues). */
    totalViews: number;
    cpm: number;
    /** Part fixe APRÈS plafond — cf lib/pricing-engine.PerAssignment. */
    fixed: number;
    /** Vues réellement FACTURÉES — cf lib/pricing-engine.PerAssignment. */
    billedViews: number;
    /** Sous le minimum de vues par vidéo : fixe non dû. */
    sousMinimum: boolean;
    /** Vidéo en plus (absent pour une mission). */
    extra?: true;
    /** Mission sous le minimum dont cette vidéo en plus a pris la place. */
    remplace?: string;
  }[];
}

export function assignmentCpm(snapshot: PricingSnapshot, totalViews: number): number {
  const v = Math.max(0, totalViews);
  return round2((v / 1000) * snapshot.tauxCPM);
}

function fixePerVideo(snapshot: PricingSnapshot): number {
  if (!(snapshot.nbVideosCible > 0)) return 0;
  return snapshot.montantFixe / snapshot.nbVideosCible;
}

/** RÉPLIQUE de lib/pricing-engine.isUnderVideoMinimum (A6, DOIT rester identique). */
export function isUnderVideoMinimum(
  snapshot: Pick<PricingSnapshot, "minVuesParVideo">,
  views: number,
  viewsUnmeasured = false,
): boolean {
  const min = Math.max(0, snapshot.minVuesParVideo ?? 0);
  return min > 0 && !viewsUnmeasured && min > Math.max(0, views);
}

// ─── Warmup — RÉPLIQUE de lib/pricing-engine.payableAssignmentViews (A6) ──────

type PublicationViews = RemunerationFlags & { views: number; blocksMissionPay?: boolean };

/**
 * Vues PAYABLES d'une vidéo = Σ des vues des posts RÉMUNÉRÉS (isRemunerated) —
 * exclus du CPM ET du cumul de paliers sinon. `hasPayablePost` pilote le FIXE
 * (false = aucune vidéo rémunérée → exclue du fixe). RÉPLIQUE EXACTE de
 * lib/pricing-engine.payableAssignmentViews (testée Vitest là-bas). Tant que
 * `remunere` est absent : isRemunerated = !isWarmup → INCHANGÉ.
 */
export function payableAssignmentViews(pubs: PublicationViews[]): {
  payableViews: number;
  hasPayablePost: boolean;
} {
  if (pubs.some((p) => p.blocksMissionPay === true)) {
    return { payableViews: 0, hasPayablePost: false };
  }
  let payableViews = 0;
  let remuneratedCount = 0;
  for (const p of pubs) {
    if (!isRemunerated(p)) continue;
    remuneratedCount += 1;
    payableViews += Math.max(0, p.views);
  }
  return {
    payableViews,
    hasPayablePost: pubs.length === 0 || remuneratedCount > 0,
  };
}

/**
 * Part de la paie d'UNE vidéo engagée pour ses posts PROMO : fixe entier (il est
 * par VIDÉO) + la seule part du CPM gagnée sur des vues promo. Le CPM est payé sur
 * les vues PAYABLES, qui incluent un post warmup RÉMUNÉRÉ (exception historique) :
 * sans ce prorata, une vidéo mixte ferait entrer sa paie de warmup dans un coût
 * ensuite divisé par les seules vues promo. RÉPLIQUE EXACTE de
 * lib/pricing-engine.promoVideoCost (testée Vitest là-bas).
 */
export function promoVideoCost(
  fixed: number,
  cpm: number,
  payableViews: number,
  promoPaidViews: number,
): number {
  const payable = Math.max(0, payableViews);
  const promo = Math.min(Math.max(0, promoPaidViews), payable);
  const share = payable > 0 ? promo / payable : 0;
  return round2(Math.max(0, fixed) + Math.max(0, cpm) * share);
}

/**
 * Clé de GROUPE — RÉPLIQUE de lib/pricing-engine.payoutGroupKey. Le pricingId NE
 * SUFFIT PAS : un pricing édité EN PLACE laisse deux générations de snapshot sous
 * le MÊME id, et lire les termes de groupe sur `groupItems[0]` rendait la part
 * fixe dépendante de l'ORDRE DES DOCUMENTS (constaté en prod : 69,50 $ ou
 * 37,83 $ pour le même cycle). La clé inclut donc tous les termes lus au niveau
 * du groupe. Cf lib/pricing-engine.ts pour le raisonnement complet.
 */
function payoutGroupKey(s: PricingSnapshot): string {
  // ⚠️ LE SEUIL EN FAIT PARTIE. Sans lui, deux générations de snapshot qui ne
  // diffèrent QUE par la condition tomberaient dans le même groupe, donc dans le
  // même budget fixe — et la condition de l'une déciderait pour l'autre.
  // ⚠️ LA DEVISE AUSSI. Le budget fixe se lit au niveau du groupe : 465 et 400
  // ne se comparent pas s'ils ne sont pas dans la même monnaie. Absente sur les
  // snapshots d'avant ⇒ segment vide, regroupement strictement inchangé.
  return [
    s.pricingId,
    s.montantFixe,
    s.nbVideosCible,
    s.tauxCPM,
    s.seuilVuesFixe ?? 0,
    s.currency ?? "",
    // Le minimum par vidéo décide qui puise dans le budget du groupe (A6).
    s.minVuesParVideo ?? 0,
  ].join("|");
}

/** RÉPLIQUE de lib/pricing-engine.computeMonthlyPayout (DOIT rester identique). */
export function computeMonthlyPayout(items: PayoutItem[]): MonthlyPayout {
  const groups = new Map<string, PayoutItem[]>();
  for (const it of items) {
    const key = payoutGroupKey(it.snapshot);
    const arr = groups.get(key);
    if (arr) arr.push(it);
    else groups.set(key, [it]);
  }
  const perPricing: MonthlyPayout["perPricing"] = [];
  const perAssignment: MonthlyPayout["perAssignment"] = [];
  let fixedTotal = 0;
  let cpmTotal = 0;
  for (const groupItems of groups.values()) {
    // Seul le BUDGET fixe reste lu au niveau du groupe, et il est identique pour
    // tous ses membres par construction (cf payoutGroupKey) → indépendant de
    // l'ordre. Le reste se lit par ITEM, sur SON snapshot, comme le CPM.
    // Vidéos en plus APRÈS les missions, tri stable (réplique A6).
    const missions = groupItems.filter((it) => !it.extra);
    const extras = groupItems.filter((it) => it.extra);
    const ordered = extras.length === 0 ? groupItems : [...missions, ...extras];
    const groupSnapshot = ordered[0].snapshot;
    const videoCount = missions.length;

    // ─── CONDITION DE VUES SUR LE FIXE ─────────────────────────────────────
    // L'assiette est la somme des vues du groupe — LES MÊMES vues que celles qui
    // paient le CPM (`payableViews` côté serveur). Un second sens du mot
    // « vues » rendrait la jauge de la créatrice incompréhensible : elle lirait
    // un total ici et un autre sur sa vidéo.
    //
    // Le seuil est ABSOLU. Le pro rata a été écarté : à 30 vidéos sur 60 il
    // ramènerait la barre à 50 000, et un forfait qui s'adapte à la
    // sous-livraison n'est plus une condition.
    //
    // Non atteint ⇒ le BUDGET tombe à zéro, et tout le reste en découle sans
    // autre exception : parts fixes nulles, plafond 150 $ appliqué au seul CPM,
    // aucune vue « achetée » sur un barème au fixe seul. Une branche ajoutée
    // plus bas aurait dû répéter chacune de ces conséquences.
    const seuilVuesFixe = Math.max(0, groupSnapshot.seuilVuesFixe ?? 0);
    // Les vues DE LA PÉRIODE (cf PayoutItem.periodViews), pas l'assiette du CPM.
    // Celles des MISSIONS seulement (réplique A6).
    const groupViews = missions.reduce(
      (s, it) => s + Math.max(0, it.periodViews ?? it.totalViews),
      0,
    );
    // Écrit `seuil > vues` et non `vues < seuil` : le détecteur i18n prend le
    // `<` pour une ouverture de balise et signale un faux littéral en dur.
    const fixeBloque = seuilVuesFixe > 0 && seuilVuesFixe > groupViews;
    const budgetFixe = fixeBloque ? 0 : groupSnapshot.montantFixe;
    // Plafond 150 $/vidéo (RÉPLIQUE lib/pricing-engine) : dépassement rogné sur le
    // CPM d'abord, puis la part fixe (pathologique). Sans dépassement = inchangé.
    let remainingFixe = budgetFixe;
    let fixedRaw = 0;
    let groupCpm = 0;
    let fixedOverflow = 0;
    let videosSousMinimum = 0;
    let extrasRemplacantes = 0;
    let cpmViews = 0;
    let cpmRogne = 0;
    let videosPlafonnees = 0;
    let videosAuFixe = 0;
    let videosHorsForfait = 0;
    const placesARemplacer: string[] = [];
    for (const it of ordered) {
      // Minimum de vues par vidéo (RÉPLIQUE lib/pricing-engine) : sous la barre,
      // part fixe nulle AVANT le budget — la vidéo ne prend pas de place.
      const sousMinimum = isUnderVideoMinimum(it.snapshot, it.totalViews, it.viewsUnmeasured);
      if (sousMinimum && !it.extra) {
        videosSousMinimum += 1;
        placesARemplacer.push(it.assignmentId);
      }
      let perVideo = sousMinimum ? 0 : fixePerVideo(it.snapshot);
      // Vidéo en plus : place du fixe SEULEMENT en remplacement (réplique A6).
      let remplace: string | undefined;
      if (it.extra) {
        if (perVideo > 0 && placesARemplacer.length > 0 && remainingFixe >= 0.005) {
          remplace = placesARemplacer.shift();
          extrasRemplacantes += 1;
        } else {
          perVideo = 0;
        }
      }
      const fixedShare = Math.min(perVideo, Math.max(0, remainingFixe));
      remainingFixe -= fixedShare;
      fixedRaw += fixedShare;
      const cpm = assignmentCpm(it.snapshot, it.totalViews);
      const excess = Math.max(0, fixedShare + cpm - MAX_PAY_PER_VIDEO_EUR);
      const cpmOverflow = Math.min(cpm, excess);
      fixedOverflow += excess - cpmOverflow;
      const cappedCpm = round2(cpm - cpmOverflow);
      groupCpm = round2(groupCpm + cappedCpm);
      const views = Math.max(0, it.totalViews);
      // Affichage seul (cf PerPricing.tauxCPM). Le demi-centime écarte le bruit
      // flottant : 200/30 laisse un reliquat après la 30ᵉ vidéo.
      cpmViews += views;
      cpmRogne += cpmOverflow;
      if (excess >= 0.005) videosPlafonnees += 1;
      if (fixedShare >= 0.005) videosAuFixe += 1;
      else if (!it.extra && perVideo > 0 && budgetFixe > 0) videosHorsForfait += 1;
      // CPM : vues en deçà du seuil de plafond. FIXE SEUL : achat forfaitaire, donc
      // toutes les vues (sauf budget fixe épuisé → aucune). Cf lib/pricing-engine.
      const billableViews =
        it.snapshot.tauxCPM > 0
          ? Math.max(0, (MAX_PAY_PER_VIDEO_EUR - fixedShare) / it.snapshot.tauxCPM) * 1000
          : fixedShare > 0
            ? views
            : 0;
      perAssignment.push({
        assignmentId: it.assignmentId,
        pricingId: it.snapshot.pricingId,
        totalViews: views,
        cpm: cappedCpm,
        // Réplique A6. NON ARRONDIE, délibérément : le moteur arrondit le fixe au niveau du
        // GROUPE (cf `fixed` plus bas). Arrondir ici aussi ferait dériver la
        // somme des vidéos du total du groupe — mesuré à 10 centimes sur 30
        // vidéos à 1,666…. L'appelant arrondit quand il agrège.
        fixed: fixedShare - (excess - cpmOverflow),
        billedViews: Math.round(Math.min(views, billableViews)),
        sousMinimum,
        ...(it.extra ? { extra: true as const } : {}),
        ...(remplace !== undefined ? { remplace } : {}),
      });
    }
    const fixed = round2(round2(fixedRaw) - fixedOverflow);
    perPricing.push({
      pricingId: groupSnapshot.pricingId,
      // Un membre RÉEL de CE groupe : depuis que deux générations de snapshot
      // peuvent partager un pricingId, chercher un représentant par pricingId
      // seul renverrait le même assignment pour les deux groupes (ligne « Fixe »
      // gelée attribuée à la mauvaise vidéo).
      firstAssignmentId: ordered[0].assignmentId,
      videoCount,
      nbVideosCible: groupSnapshot.nbVideosCible,
      // Le CONTRAT, pas le budget effectif : bloqué, l'écran doit lire
      // « 0 sur 700 », jamais « 0 sur 0 ».
      montantFixe: groupSnapshot.montantFixe,
      fixePerVideo: round2(fixePerVideo(groupSnapshot)),
      fixed,
      cpm: groupCpm,
      seuilVuesFixe,
      groupViews,
      fixeBloque,
      minVuesParVideo: Math.max(0, groupSnapshot.minVuesParVideo ?? 0),
      videosSousMinimum,
      ...(extras.length > 0 ? { extras: extras.length, extrasRemplacantes } : {}),
      tauxCPM: groupSnapshot.tauxCPM,
      cpmViews,
      cpmRogne: round2(cpmRogne),
      videosPlafonnees,
      videosAuFixe,
      videosHorsForfait,
    });
    fixedTotal = round2(fixedTotal + fixed);
    cpmTotal = round2(cpmTotal + groupCpm);
  }
  return {
    fixedTotal,
    cpmTotal,
    total: round2(fixedTotal + cpmTotal),
    perPricing,
    perAssignment,
  };
}

// ─── Paliers de bonus (RÉPLIQUE de lib/pricing-engine — DOIT rester identique) ─

export type BonusTier = {
  seuilVues: number;
  rewardType: "cash" | "nature";
  montant?: number;
  libelle?: string;
  /**
   * NATURE uniquement — ce que l'objet nous COÛTE réellement, jamais son prix
   * public. RÉPLIQUE de lib/pricing-engine.BonusTier (A6). Absent ⇒ tiret.
   */
  coutReel?: number;
};

export function tiersOf(pricing: {
  bonusTiers?: BonusTier[];
  seuilBonusVues?: number;
  montantBonus?: number;
}): BonusTier[] {
  if (pricing.bonusTiers && pricing.bonusTiers.length > 0) {
    return pricing.bonusTiers;
  }
  if ((pricing.seuilBonusVues ?? 0) > 0 && (pricing.montantBonus ?? 0) > 0) {
    return [
      {
        seuilVues: pricing.seuilBonusVues!,
        rewardType: "cash",
        montant: pricing.montantBonus!,
      },
    ];
  }
  return [];
}

export interface BonusTierEvaluation {
  crossed: BonusTier[];
  cashCrossedTotal: number;
  natureCrossed: BonusTier[];
  nextTier: BonusTier | null;
  viewsToNext: number | null;
}

export function evaluateBonusTiers(
  cumulViews: number,
  tiers: BonusTier[],
): BonusTierEvaluation {
  const cumul = Math.max(0, cumulViews);
  const sorted = [...tiers].sort((a, b) => a.seuilVues - b.seuilVues);
  const crossed = sorted.filter((t) => cumul >= t.seuilVues);
  const cashCrossedTotal = round2(
    crossed
      .filter((t) => t.rewardType === "cash")
      .reduce((s, t) => s + (t.montant ?? 0), 0),
  );
  const natureCrossed = crossed.filter((t) => t.rewardType === "nature");
  const nextTier = sorted.find((t) => cumul < t.seuilVues) ?? null;
  return {
    crossed,
    cashCrossedTotal,
    natureCrossed,
    nextTier,
    viewsToNext: nextTier ? Math.max(0, nextTier.seuilVues - cumul) : null,
  };
}

// ─── Bonus PAR VIDÉO (RÉPLIQUE de lib/pricing-engine — DOIT rester identique) ─
// Le raisonnement (assiette promo rémunérée, hors plafond 150 $, grille lue en
// direct) vit dans lib/pricing-engine.

export type VideoBonusTier = { seuilVues: number; montant: number };

export type VideoBonusGrid = {
  tiers: VideoBonusTier[];
  cumulative: boolean;
};

export interface VideoBonusEvaluation {
  crossed: VideoBonusTier[];
  amount: number;
  nextTier: VideoBonusTier | null;
  viewsToNext: number | null;
}

export function evaluateVideoBonus(
  views: number,
  grid: VideoBonusGrid | null | undefined,
): VideoBonusEvaluation {
  const v = Math.max(0, views);
  const sorted = [...(grid?.tiers ?? [])].sort((a, b) => a.seuilVues - b.seuilVues);
  const crossed = sorted.filter((t) => v >= t.seuilVues);
  const nextTier = sorted.find((t) => v < t.seuilVues) ?? null;
  const amount =
    crossed.length === 0
      ? 0
      : grid?.cumulative
        ? round2(crossed.reduce((s, t) => s + Math.max(0, t.montant), 0))
        : round2(Math.max(0, crossed[crossed.length - 1].montant));
  return {
    crossed,
    amount,
    nextTier,
    viewsToNext: nextTier ? Math.max(0, nextTier.seuilVues - v) : null,
  };
}

export function videoBonusAmount(
  grid: VideoBonusGrid | null | undefined,
  views: number,
): number {
  return evaluateVideoBonus(views, grid).amount;
}

/**
 * Ce qu'une vidéo est encore DUE au titre de son bonus : ce qu'elle vaut
 * aujourd'hui moins ce qui lui a déjà été versé (lignes `video_bonus` gelées),
 * jamais négatif — un montant payé ne se reprend pas, même si la grille baisse
 * ou si des vues sont retirées. C'est le COMPLÉMENT qu'un cycle suivant porte
 * quand le cycle de la vidéo a été payé avant qu'elle franchisse son palier
 * (cf convex/videoBonusCarry). Sans rien de versé, c'est le bonus entier.
 */
export function videoBonusComplement(
  grid: VideoBonusGrid | null | undefined,
  views: number,
  alreadyPaid: number,
): number {
  return Math.max(0, round2(videoBonusAmount(grid, views) - Math.max(0, alreadyPaid)));
}

// ─── Vues + période d'un assignment ──────────────────────────────────────────

/** Date de publication d'un assignment = la PLUS PRÉCOCE de ses cibles (toutes
 *  publiées le même jour par confirmPublication), fallback legacy/createdAt.
 *  Exporté : réutilisé par le suivi vidéos créatrice (convex/creatorVideos). */
export function assignmentPublishedAt(a: Doc<"assignments">): number {
  const ts = (a.targets ?? [])
    .map((t) => t.publishedAt)
    .filter((x): x is number => typeof x === "number");
  if (ts.length > 0) return Math.min(...ts);
  return a.publishedAt ?? a.createdAt;
}

/**
 * Vues d'un assignment ET présence de métriques (au moins un snapshot déjà
 * relevé, via latestSnapshotAt), en UN SEUL passage sur les publications. SOURCE
 * UNIQUE des vues d'une vidéo, réutilisée par le CPM/cumul (paie) ET par le suivi
 * vidéos créatrice → aucune divergence de vues.
 *
 *  - `totalViews` : Σ de TOUTES les vues MESURÉES (warmup INCLUS) →
 *    AFFICHAGE/suivi (un post warmup reste tracké normalement, ses vues restent
 *    visibles). JAMAIS plafonné : on garde la mesure.
 *  - `payableViews` : Σ des vues RETENUES des posts RÉMUNÉRÉS (isRemunerated) →
 *    fixe + CPM. PLAFONNÉ à J+30 (cf convex/payWindow).
 *  - `bonusTierViews` : Σ des vues RETENUES des posts RÉMUNÉRÉS **et** en PROMO
 *    (isBonusTierPost) → cumul des PALIERS de bonus, et RIEN d'autre.
 *    Sous-ensemble de payableViews : un post warmup rémunéré (cas Kelly) est payé
 *    au fixe/CPM mais ne fait pas avancer les paliers. Cf convex/viewCounters
 *    (point de décision unique). PLAFONNÉ, comme toute assiette d'argent.
 *  - `promoViews` : Σ des vues MESURÉES des posts en promo → taux de conversion.
 *    JAMAIS plafonné : un taux de conversion mesure la réalité, pas la paie.
 *  - `hasPayablePost` : la vidéo compte-t-elle pour le FIXE (false = tout-warmup).
 *    INDÉPENDANT des vues → une vidéo plafonnée garde sa part fixe, elle ne
 *    devient JAMAIS une vidéo à zéro.
 *  - `hasMetrics` : suivi actif vs en cours de calcul (côté créatrice).
 *  - `payWindowClosed` / `viewsOutsideWindow` : de quoi DIRE le plafond à
 *    l'écran (cf convex/creatorVideos → portail « Mes vidéos »). Une baisse
 *    silencieuse serait illisible.
 *
 * ⚠️ UNE LECTURE D'INDEX EN PLUS PAR POST (`by_publication_and_capturedAt`,
 * bornée, `.first()`) : le relevé de fenêtre n'est PAS dénormalisé sur la
 * publication. C'est délibéré — une valeur dénormalisée de plus à maintenir
 * (comme `vuesLatest`) dériverait au premier re-run de sync, et le plafond doit
 * être RÉTROACTIF sur tout l'historique sans migration.
 *
 * Sans aucun post warmup et fenêtres ouvertes, payableViews === bonusTierViews
 * === totalViews et hasPayablePost === true → la paie est INCHANGÉE. Cf
 * lib/pricing-engine.payableAssignmentViews (A6).
 */
/**
 * Cache des vues d'un assignment, PARTAGÉ à l'échelle d'UNE query.
 *
 * `assignmentViewsAndMetrics` fait DEUX opérations Convex par publication (un
 * `db.get` + une requête indexée sur `metricSnapshots`), et les mêmes vidéos sont
 * traversées plusieurs fois dans la même query : une fois pour la ligne affichée,
 * une fois dans le breakdown de paie de sa (créatrice, mois). Sur la prod du
 * 2026-09-06, `getAttribution` et `getReliability` ont commencé à ÉCHOUER —
 * « Your request timed out performing too many system operations » — parce que ce
 * coût croît linéairement avec le nombre de publications (~20 de plus par jour).
 *
 * Le cache ne change AUCUN résultat : la clé est l'assignment, et `now` n'entre
 * dans aucun montant (cf. la signature). Il est volontairement passé de l'appelant
 * plutôt que global : une query le crée, l'utilise, le jette — jamais d'état qui
 * survit à une transaction.
 */
/** Vues et métriques d'UN assignment — cf assignmentViewsAndMetrics. */
export interface AssignmentViews {
  totalViews: number;
  payableViews: number;
  /** Vues RÉMUNÉRÉES et en PROMO — SEULE base du cumul de paliers. */
  bonusTierViews: number;
  /** Vues des posts en phase PROMO (non-warmup) — base des taux de conversion. */
  promoViews: number;
  hasPayablePost: boolean;
  /**
   * Posts FAUTIFS de la vidéo (doublon, autre compte, privé, supprimé — cf
   * convex/missionPayBlock). Non vide ⇒ la vidéo n'est pas payée :
   * `hasPayablePost` false, `payableViews` et `bonusTierViews` à 0.
   */
  payBlocks: MissionPayBlock[];
  /** Au moins un post en phase promo (détection des jours solo, même à 0 vue). */
  hasPromoPost: boolean;
  hasMetrics: boolean;
  /**
   * Posts RÉMUNÉRÉS dont AUCUNE vue n'a pu être mesurée.
   *
   * SIGNALÉ, JAMAIS BLOQUANT — arbitrage produit : une vidéo non mesurée ne
   * retient pas le cycle de paie, elle se signale pour que qui valide le sache.
   * Ce compteur ne modifie donc aucun montant ; il rend visible ce qui est payé
   * sur une ignorance plutôt que sur une mesure.
   */
  unmeasuredPayablePosts: number;
  /** Au moins un post RÉMUNÉRÉ dont la fenêtre de paie est close (et mesurée). */
  payWindowClosed: boolean;
  /**
   * L'assiette de la vidéo ne peut PLUS bouger : tous ses posts rémunérés sont
   * arrêtés (fenêtre close sur un relevé, ou gel spark ad). Cf payBaseIsFrozen —
   * `unmeasured` n'en fait PAS partie. Sert au cadenas « mois figé ».
   */
  payBaseFrozen: boolean;
  /** Σ des vues RÉMUNÉRÉES acquises hors fenêtre (mesurées − retenues). */
  viewsOutsideWindow: number;
  /**
   * Premier instant où l'assiette de la vidéo NE PEUT PLUS bouger : la plus
   * tardive des bornes (J+31 ou spark ad, cf payCutoffAt) de ses posts
   * RÉMUNÉRÉS. `null` = aucun post rémunéré. Une DATE, pas un état : c'est elle
   * qu'on compare à l'instant d'un paiement pour savoir si le bonus de la vidéo
   * était encore ouvert quand on l'a gelé (cf convex/videoBonusCarry).
   */
  payBaseCutoffAt: number | null;
}

/**
 * Mémoire de calcul d'UNE query de paie.
 *
 * `views` évite de recalculer deux fois la même assignation (une créatrice a
 * plusieurs cycles, chacun rejouait ses vidéos).
 *
 * `pubs` répond à un coût distinct, et plus lourd : `assignmentViewsAndMetrics`
 * faisait un `db.get` PAR PUBLICATION. Sur un projet à ~450 publications
 * publiées, c'est ~450 lectures unitaires là où l'index `by_project` en ramène
 * l'intégralité en UNE. Le budget qui saute n'est pas celui des octets (0,8 Mo
 * en prod) mais celui du NOMBRE d'opérations — c'est lui que Convex refuse
 * (« too many system operations »). Absent = on relit une par une, comme avant.
 */
export type AssignmentViewsCache = {
  views: Map<string, AssignmentViews>;
  pubs?: Map<string, Doc<"publications">>;
  /**
   * Fiche de compte archivée ? (cf missionPayBlock — un post vu public avant
   * l'archivage de son compte n'est pas fautif). Rempli à la demande : seuls les
   * posts relevés PUIS déclarés privés ou supprimés le lisent.
   */
  archivedAccounts?: Map<string, boolean>;
};

/** Cache vide, éventuellement pré-chargé des publications du projet. */
export function newViewsCache(
  pubs?: Map<string, Doc<"publications">>,
): AssignmentViewsCache {
  return { views: new Map(), pubs };
}

/**
 * Toutes les publications d'un projet, indexées par id, en UNE lecture.
 *
 * À réserver aux appelants qui parcourent tout le projet (paie, analytics) :
 * pour une seule assignation, un `db.get` reste moins cher.
 */
export async function loadProjectPublications(
  ctx: QueryCtx | MutationCtx,
  projectId: Id<"projects">,
): Promise<Map<string, Doc<"publications">>> {
  const rows = await ctx.db
    .query("publications")
    .withIndex("by_project", (q) => q.eq("projectId", projectId))
    .collect();
  return new Map(rows.map((p) => [p._id as string, p]));
}

/** La fiche de ce compte est-elle archivée ? Mémorisé dans le cache de la query. */
async function accountIsArchived(
  ctx: QueryCtx | MutationCtx,
  accountId: Id<"comptes">,
  cache?: AssignmentViewsCache,
): Promise<boolean> {
  const known = cache?.archivedAccounts?.get(accountId as string);
  if (known !== undefined) return known;
  const archived = (await ctx.db.get(accountId))?.status === "archived";
  if (cache) (cache.archivedAccounts ??= new Map()).set(accountId as string, archived);
  return archived;
}

export async function assignmentViewsAndMetrics(
  ctx: QueryCtx | MutationCtx,
  a: Doc<"assignments">,
  /** Instant de référence — ne change AUCUN montant, seulement l'état affiché. */
  now: number = Date.now(),
  /** Cache d'UNE query (cf AssignmentViewsCache). Absent = comportement d'avant. */
  cache?: AssignmentViewsCache,
): Promise<AssignmentViews> {
  const cached = cache?.views.get(a._id as string);
  if (cached) return cached;
  const pubIds = [
    ...(a.targets ?? []).map((t) => t.publicationId),
    a.publicationId,
  ].filter((p): p is Id<"publications"> => p !== undefined);
  /** Vues MESURÉES (suivi) et RETENUES (paie) — jamais confondues. */
  const pubs: (RemunerationFlags & { measured: number; retained: number })[] = [];
  /** Un item par post, pour l'AFFICHAGE du plafond (cf aggregatePayWindow). */
  const windows: { retained: RetainedViews; isPaid: boolean }[] = [];
  let payBaseCutoffAt: number | null = null;
  let hasMetrics = false;
  let unmeasuredPayable = 0;
  const payBlocks: MissionPayBlock[] = [];
  /** Compte visé par chaque post (pour l'exception « compte archivé »). */
  const accountOfPub = new Map<string, Id<"comptes"> | undefined>(
    (a.targets ?? []).flatMap((t) =>
      t.publicationId ? [[t.publicationId as string, t.accountId] as const] : [],
    ),
  );
  const seen = new Set<string>();
  for (const pid of pubIds) {
    if (seen.has(pid)) continue;
    seen.add(pid);
    // Publication préchargée si l'appelant a fourni la table du projet ; sinon
    // lecture unitaire, exactement comme avant.
    const pub = cache?.pubs?.get(pid as string) ?? (await ctx.db.get(pid));
    if (!pub) continue;
    // UN MAUVAIS POST ET LA MISSION N'EST PAS PAYÉE (cf convex/missionPayBlock).
    // La fiche du compte n'est lue que pour un post relevé PUIS déclaré privé ou
    // supprimé — le cas d'un compte banni.
    const accountId = accountOfPub.get(pid as string);
    const block = postPayBlock(
      pub,
      payBlockNeedsAccount(pub) && accountId !== undefined
        ? await accountIsArchived(ctx, accountId, cache)
        : false,
    );
    if (block !== null) payBlocks.push(block);
    const measured = pub.vuesLatest ?? 0;
    // DERNIER relevé de la fenêtre de paie. La borne est un instant, donc elle
    // se lit directement dans l'index sur capturedAt — inutile de charger la
    // série pour filtrer sur daysSincePublication (cf payWindowEndsAt).
    //
    // ⚠️ INTERROGÉ SEULEMENT SI LA FENÊTRE EST CLOSE. `retainedViews` rend la
    // main AVANT de regarder ce relevé quand la fenêtre est encore ouverte :
    // l'assiette vaut alors les vues mesurées, quel que soit le relevé. On
    // payait donc une lecture indexée PAR PUBLICATION pour un résultat jeté —
    // et sur Snytch au 08/09/2026, 384 publications sur 449 (86 %) sont dans ce
    // cas. Le `now` est le MÊME que celui passé à `retainedViews` juste après :
    // les deux doivent lire la même fenêtre, sinon on se met à sauter des
    // lectures dont le calcul, lui, aurait besoin.
    //
    // La borne est J+31 OU le lancement d'une spark ad, le plus tôt des deux
    // (cf payCutoffAt) — la MÊME valeur est passée à `retainedViews`.
    const adLaunchedAt = pub.sparkAdLaunchedAt ?? null;
    const windowSnapshot = payCutoffReached(pub.datePubli, adLaunchedAt, now)
      ? await ctx.db
          .query("metricSnapshots")
          .withIndex("by_publication_and_capturedAt", (q) =>
            q
              .eq("publicationId", pid)
              .lt("capturedAt", payCutoffAt(pub.datePubli, adLaunchedAt)),
          )
          .order("desc")
          .first()
      : null;
    const retained = retainedViews({
      datePubli: pub.datePubli,
      measuredViews: measured,
      windowSnapshot,
      now,
      adLaunchedAt,
    });
    // Doublon de lien compris (payFlagsOfPublication) : il ne paie plus rien.
    const flags = payFlagsOfPublication(pub);
    // Non mesuré ET rémunéré = payé sur une ignorance. On le compte pour le
    // dire ; le montant, lui, ne bouge pas (cf `unmeasuredPayablePosts`).
    if (isRemunerated(flags) && collectAvailability(pub) !== "measured") {
      unmeasuredPayable += 1;
    }
    pubs.push({ ...flags, measured, retained: retained.views });
    windows.push({ retained, isPaid: isRemunerated(flags) });
    payBaseCutoffAt = laterCutoff(payBaseCutoffAt, pub, flags);
    // Un snapshot a été relevé (Apify/YouTube/manuel) ⇒ suivi actif.
    if (pub.latestSnapshotAt !== undefined) hasMetrics = true;
  }
  // AFFICHAGE : vues MESURÉES, jamais plafonnées (le suivi continue).
  const totalViews = pubs.reduce((s, p) => s + p.measured, 0);
  // promo = non-warmup (isPromoPost, point unique) — DISTINCT de payable : un post
  // warmup rémunéré (cas Kelly) est payable mais HORS promo. MESURÉES aussi : un
  // taux de conversion se calcule sur les vues réelles, pas sur l'assiette.
  const promoViews = pubs.reduce(
    (s, p) => s + (isPromoPost(p) ? Math.max(0, p.measured) : 0),
    0,
  );
  const hasPromoPost = pubs.some((p) => isPromoPost(p));
  // Mission non payée (un post fautif) : ses vues n'avancent pas les paliers.
  const blocked = payBlocks.length > 0;
  // Paliers : rémunéré ET promo (isBonusTierPost, point de décision unique).
  // ARGENT ⇒ vues RETENUES.
  const bonusTierViews = blocked
    ? 0
    : pubs.reduce((s, p) => s + (isBonusTierPost(p) ? Math.max(0, p.retained) : 0), 0);
  const { payableViews, hasPayablePost } = payableAssignmentViews(
    pubs.map((p) => ({ ...p, views: p.retained, ...(blocked ? { blocksMissionPay: true } : {}) })),
  );
  const payWindow = aggregatePayWindow(windows);
  const out = {
    totalViews,
    payableViews,
    bonusTierViews,
    promoViews,
    hasPayablePost,
    payBlocks,
    hasPromoPost,
    hasMetrics,
    // Une vidéo non payée n'est pas « payée sans mesure ».
    unmeasuredPayablePosts: blocked ? 0 : unmeasuredPayable,
    payWindowClosed: payWindow.closed,
    payBaseFrozen: payBaseIsFrozen(windows),
    viewsOutsideWindow: payWindow.viewsOutsideWindow,
    payBaseCutoffAt,
  };
  cache?.views.set(a._id as string, out);
  return out;
}

/** La borne d'assiette la plus tardive, ce post compris s'il est rémunéré. */
function laterCutoff(
  acc: number | null,
  pub: Pick<Doc<"publications">, "datePubli" | "sparkAdLaunchedAt">,
  flags: RemunerationFlags,
): number | null {
  if (!isRemunerated(flags)) return acc;
  const cutoff = payCutoffAt(pub.datePubli, pub.sparkAdLaunchedAt ?? null);
  return acc === null ? cutoff : Math.max(acc, cutoff);
}

/**
 * `payBaseCutoffAt` d'une vidéo SANS relever ses vues — la seule lecture de ses
 * publications (préchargées si le cache les porte). Sert au tri des vidéos des
 * cycles payés : la plupart sont réglées pour de bon, et leur épargner la
 * lecture des relevés (une par post à fenêtre close) est tout l'intérêt.
 */
async function payBaseCutoffOf(
  ctx: QueryCtx | MutationCtx,
  a: Doc<"assignments">,
  cache?: AssignmentViewsCache,
): Promise<number | null> {
  const known = cache?.views.get(a._id as string);
  if (known) return known.payBaseCutoffAt;
  let out: number | null = null;
  const seen = new Set<string>();
  for (const pid of [...(a.targets ?? []).map((t) => t.publicationId), a.publicationId]) {
    if (pid === undefined || seen.has(pid)) continue;
    seen.add(pid);
    const pub = cache?.pubs?.get(pid as string) ?? (await ctx.db.get(pid));
    if (!pub) continue;
    out = laterCutoff(out, pub, { isWarmup: pub.isWarmup === true, remunere: pub.remunere });
  }
  return out;
}

/**
 * VUES PAYABLES D'UNE ASSIGNATION À UN INSTANT DONNÉ — l'assiette du SEUIL.
 *
 * ⚠️ CE N'EST PAS `payableViews`. Celle-là applique la fenêtre de paie J+30 :
 * une vidéo publiée l'avant-veille de la clôture continue d'y gagner des vues
 * pendant un mois. Pour une CONDITION portant sur ce que le mois a produit,
 * c'est faux — un mois clos basculerait des semaines plus tard.
 *
 * Ici, une seule borne : le dernier relevé pris AVANT `asOfMs`. Aucun relevé
 * avant cette borne ⇒ zéro pour ce post, et c'est juste : à la fin du mois, une
 * vidéo qu'on n'avait pas encore mesurée n'avait pas encore de vues à porter au
 * crédit du mois.
 *
 * Le filtre PAYABLE, lui, est le MÊME (`payableAssignmentViews`) : deux
 * définitions du mot « payable » finiraient par diverger, et c'est de l'argent.
 *
 * ⚠️ HORS DU CACHE d'`assignmentViewsAndMetrics`, volontairement : son résultat
 * dépend de `asOfMs`, et une même assignation est évaluée sur plusieurs périodes
 * dans la même query (rentabilité par mois). Un cache par assignation seule
 * rendrait la valeur d'un autre mois.
 */
export async function payableViewsAsOf(
  ctx: QueryCtx | MutationCtx,
  a: Doc<"assignments">,
  asOfMs: number,
  cache?: AssignmentViewsCache,
): Promise<number> {
  const pubIds = [
    ...(a.targets ?? []).map((t) => t.publicationId),
    a.publicationId,
  ].filter((p): p is Id<"publications"> => p !== undefined);
  const pubs: (RemunerationFlags & { views: number })[] = [];
  const seen = new Set<string>();
  for (const pid of pubIds) {
    if (seen.has(pid)) continue;
    seen.add(pid);
    const pub = cache?.pubs?.get(pid as string) ?? (await ctx.db.get(pid));
    if (!pub) continue;
    // Post poussé en pub : rien de ce qui suit le lancement ne compte, même
    // pour un mois clos après (cf payCutoffAt).
    const bound =
      pub.sparkAdLaunchedAt !== undefined
        ? Math.min(asOfMs + 1, pub.sparkAdLaunchedAt)
        : asOfMs + 1;
    const snap = await ctx.db
      .query("metricSnapshots")
      .withIndex("by_publication_and_capturedAt", (q) =>
        q.eq("publicationId", pid).lt("capturedAt", bound),
      )
      .order("desc")
      .first();
    pubs.push({
      ...payFlagsOfPublication(pub),
      views: Math.max(0, snap?.vues ?? 0),
    });
  }
  return payableAssignmentViews(pubs).payableViews;
}

/** "YYYY-MM" → mois suivant ("YYYY-MM"), UTC (rollover Guard A). */
function nextPeriod(period: string): string {
  const [y, m] = period.split("-").map(Number);
  const d = new Date(Date.UTC(y, m, 1)); // m (1-based) → mois suivant (0-based+1)
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  return `${d.getUTCFullYear()}-${mm}`;
}

/**
 * CUMUL TOTAL À VIE des vues du créateur sur le projet (Guard D) : somme des
 * `bonusTierViews` (RÉMUNÉRÉES **et** en promo) de TOUTES ses vidéos
 * publiées/payées à pricingSnapshot, SANS filtre de période (≠ du fixe/CPM qui
 * sont mensuels).
 *
 * ⚠️ BASE DISTINCTE DU CPM depuis le chantier « bonus sur vues rémunérées ». Un
 * post warmup RÉMUNÉRÉ (cas Kelly) est payé au fixe/CPM mais ne fait PAS avancer
 * les paliers → `cumul ≤ Σ payableViews`. C'est voulu : un bonus de vues ne se
 * gagne que sur des vues de promo. SEUL point d'entrée du cumul de paliers,
 * partagé par la PAIE (syncBonusUnlocks), la JAUGE (bonusStatusFor) et la
 * PROGRESSION → jamais un palier affiché mais non payé, ni l'inverse.
 */
export async function creatorCumulViews(
  ctx: QueryCtx | MutationCtx,
  projectId: Id<"projects">,
  creatorId: Id<"creators">,
  /**
   * Cache de vues d'UNE query (cf AssignmentViewsCache). Un appelant qui boucle
   * sur TOUTES les créatrices — `getNatureRewards` — relisait sinon, pour chaque
   * assignation, ses publications ET son dernier relevé de fenêtre. C'est cette
   * query qui a fini par ÉCHOUER en prod le 2026-09-08 (« too many system
   * operations »). Absent = comportement d'avant, à l'identique.
   */
  viewsCache?: AssignmentViewsCache,
  /**
   * TOUTES les assignations de la créatrice (index `by_creator`, sans filtre),
   * déjà lues par l'appelant — la progression les compte aussi (14/12/2026) :
   * les relire ici doublait la plus grosse lecture de `getMyProgression`.
   * Absent = lues ici, comme avant.
   */
  assignmentsDuCreateur?: readonly Doc<"assignments">[],
): Promise<number> {
  const assignments = (
    assignmentsDuCreateur ??
    (await ctx.db
      .query("assignments")
      .withIndex("by_creator", (q) => q.eq("creatorId", creatorId))
      .collect())
  ).filter(
    (a) =>
      a.projectId === projectId &&
      a.pricingSnapshot !== undefined &&
      (a.status === "published" || a.status === "paid"),
  );
  // Les vidéos d'un lot sont lues ENSEMBLE (cf CUMUL_VUES_LOT). La somme ne
  // dépend pas de l'ordre : des vues entières, additionnées exactement.
  const now = Date.now();
  let cumul = 0;
  for (let i = 0; i < assignments.length; i += CUMUL_VUES_LOT) {
    const lot = await Promise.all(
      assignments
        .slice(i, i + CUMUL_VUES_LOT)
        .map((a) => assignmentViewsAndMetrics(ctx, a, now, viewsCache)),
    );
    for (const v of lot) cumul += v.bonusTierViews;
  }
  return cumul;
}

/**
 * Vidéos lues EN MÊME TEMPS par `creatorCumulViews` (18/11/2026). Une par une,
 * la créatrice aux 569 publications enchaînait ~1 100 lectures l'une après
 * l'autre (une publication, puis son relevé de fin de fenêtre) : 13 à 15,8 s de
 * query, et `getMyProgression` tombait vers 15,5 s (« too many system
 * operations ») — or l'overlay de célébration la lit sur TOUS les écrans de
 * l'espace créatrice. Par lots, l'attente suit le nombre de lots, plus le nombre
 * de vidéos. Borné : une vidéo = jusqu'à trois publications et autant de relevés,
 * donc un lot reste à quelques centaines de lectures en vol.
 */
const CUMUL_VUES_LOT = 100;

/**
 * Grille de bonus EFFECTIVE d'un créateur : sa grille PERSO (bonusPricingId) si
 * posée, SINON la grille par DÉFAUT du projet (projects.defaultBonusPricingId).
 * Source UNIQUE partagée par l'AFFICHAGE (progression, bonusStatusFor) ET la PAIE
 * (syncBonusUnlocks) → échelle et déblocages TOUJOURS cohérents (jamais de palier
 * affiché mais non payé). La grille perso PRIME sur le défaut. null = aucune
 * grille (ni perso ni défaut). `pricingId` = grille réellement utilisée (clé des
 * unlocks). Lecture LIVE du doc pricing (aucun snapshot).
 */
export async function effectiveBonusPricing(
  ctx: QueryCtx | MutationCtx,
  creator: Doc<"creators">,
): Promise<{
  pricingId: Id<"pricings">;
  tiers: BonusTier[];
  /** Devise PROPRE de la grille (absente ⇒ projet) — figée sur les unlocks. */
  currency: string | null;
} | null> {
  if (creator.bonusPricingId) {
    const pricing = await ctx.db.get(creator.bonusPricingId);
    if (!pricing || pricing.projectId !== creator.projectId) return null;
    return {
      pricingId: pricing._id,
      tiers: tiersOf(pricing),
      currency: normalizeCurrency(pricing.currency),
    };
  }
  const project = await ctx.db.get(creator.projectId);
  const pricingId = project?.defaultBonusPricingId;
  if (!pricingId) return null;
  const pricing = await ctx.db.get(pricingId);
  if (!pricing || pricing.projectId !== creator.projectId) return null;
  // ─── LE DÉFAUT DU PROJET NE PAIE QUE DANS SA DEVISE ──────────────────────
  // Une grille par défaut en euros ne peut pas verser ses paliers à une
  // créatrice payée en dollars : ses montants n'ont pas de sens dans sa monnaie,
  // et ils entreraient dans un cycle en dollars. Elle ne s'applique donc qu'aux
  // créatrices de SA devise ; les autres n'ont pas de grille tant qu'on ne leur
  // en donne pas une (la grille perso, elle, est gardée à l'écriture).
  if (pricingPayCurrency(pricing, project) !== creatorPayCurrency(creator, project)) {
    return null;
  }
  return {
    pricingId,
    tiers: tiersOf(pricing),
    currency: normalizeCurrency(pricing.currency),
  };
}

/** Grille de paliers du créateur (perso, sinon défaut projet) — [] si aucune. */
export async function creatorBonusTiers(
  ctx: QueryCtx | MutationCtx,
  creator: Doc<"creators">,
): Promise<BonusTier[]> {
  const eff = await effectiveBonusPricing(ctx, creator);
  return eff?.tiers ?? [];
}

/** Une récompense en NATURE déjà DUE (palier franchi), avec son coût réel figé. */
export interface NatureDueEntry {
  creatorId: Id<"creators">;
  seuilVues: number;
  libelle: string | null;
  /** Coût réel FIGÉ au déblocage. null = jamais renseigné → hors du total. */
  coutReel: number | null;
  /** Devise de `coutReel` — figée au déblocage (`null` ⇒ devise du projet). */
  currency: string | null;
  unlockedAt: number;
}

/**
 * Récompenses en NATURE déjà DUES d'un projet (un palier nature franchi = un
 * objet qu'on doit livrer). SOURCE UNIQUE partagée par le coût complet du moteur
 * (getAttribution) et la carte de détail (getNatureRewards) → les deux ne peuvent
 * pas diverger.
 *
 * Une récompense sans `coutReel` renseigné est renvoyée avec `null` : elle est
 * DUE mais non chiffrable. L'appelant l'exclut du total ET le signale — un coût
 * manquant qui disparaîtrait en silence ferait lire le total comme complet.
 */
/**
 * Récompenses en NATURE dues au titre d'une VICTOIRE DE DÉFI.
 *
 * Même contrat que `natureRewardsDue` (paliers) : une prime en nature ne crédite
 * AUCUN euro à la créatrice — elle ne passe pas par `totalDue` — mais elle nous
 * COÛTE, et ce coût doit entrer dans le coût complet du moteur. Sans ça, un défi
 * récompensé par un iPhone serait une dépense réelle invisible du calcul de
 * marge.
 *
 * Une victoire ANNULÉE ne coûte plus rien : l'objet n'est pas dû. Une prime sans
 * `coutReel` renseigné est rendue avec `null` — DUE mais non chiffrable ;
 * l'appelant l'exclut du total ET le signale, exactement comme pour les paliers.
 * Un 0 se lirait « gratuit ».
 */
export async function challengeNatureRewardsDue(
  ctx: QueryCtx | MutationCtx,
  projectId: Id<"projects">,
): Promise<NatureDueEntry[]> {
  const wins = await ctx.db
    .query("challengeWins")
    .withIndex("by_project", (q) => q.eq("projectId", projectId))
    .collect();
  return wins
    .filter((w) => w.reward.type === "nature" && w.cancelledAt === undefined)
    .map((w) => ({
      creatorId: w.creatorId,
      // `seuilVues` n'a pas de sens pour un défi : on porte le score AU MOMENT
      // de la victoire, qui joue le même rôle (« gagné à tant de vues »).
      seuilVues: w.scoreAtWin,
      libelle: w.reward.libelle ?? null,
      coutReel:
        typeof w.reward.coutReel === "number" ? w.reward.coutReel : null,
      currency: normalizeCurrency(w.currency),
      unlockedAt: w.wonAt,
    }));
}

export async function natureRewardsDue(
  ctx: QueryCtx | MutationCtx,
  projectId: Id<"projects">,
): Promise<NatureDueEntry[]> {
  const unlocks = await ctx.db
    .query("bonusUnlocks")
    .withIndex("by_project", (q) => q.eq("projectId", projectId))
    .collect();
  return unlocks
    .filter((u) => u.rewardType === "nature")
    .map((u) => ({
      creatorId: u.creatorId,
      seuilVues: u.seuilVues,
      libelle: u.libelle ?? null,
      coutReel: typeof u.coutReel === "number" ? u.coutReel : null,
      currency: normalizeCurrency(u.currency),
      unlockedAt: u.unlockedAt,
    }));
}

/**
 * Le $ de cet unlock est-il DÉJÀ GELÉ dans un paiement payé ? Le gel écrit une
 * lineItem `bonus_tier` AGRÉGÉE (aucun détail par palier récupérable), donc on
 * raisonne par FENÊTRE, et sur les DEUX modes de paie possibles :
 *  - mensuel : `attributionPeriod` correspond à une row payée ;
 *  - cycles J+30 : le cycle de `unlockedAt` correspond à une row payée
 *    (computeCyclePricingBreakdown fenêtre les unlocks par unlockedAt).
 * Vrai ⇒ intouchable : l'argent est parti, on ne le reprend pas en base.
 */
async function unlockIsFrozen(
  ctx: MutationCtx,
  u: Doc<"bonusUnlocks">,
  creator: Doc<"creators">,
): Promise<boolean> {
  const paid = (
    await ctx.db
      .query("payments")
      .withIndex("by_creator", (q) => q.eq("creatorId", u.creatorId))
      .collect()
  ).filter((p) => p.projectId === u.projectId && p.status === "paid");
  if (paid.length === 0) return false;
  if (paid.some((p) => p.period === u.attributionPeriod)) return true;
  if (creator.firstPostAt !== undefined) {
    const k = cycleIndexOf(creator.firstPostAt, u.unlockedAt);
    const key = cyclePeriodKey(cycleWindow(creator.firstPostAt, k).cycleStart);
    if (paid.some((p) => p.period === key)) return true;
  }
  return false;
}

/**
 * SYNC IDEMPOTENTE des paliers débloqués d'un créateur, dans LES DEUX SENS.
 *
 * MONTÉE — pour chaque palier franchi SANS row d'unlock existante (clé
 * (creatorId, pricingId, seuilVues)), INSÈRE un unlock : récompense FIGÉE +
 * `attributionPeriod` (Guard A : période courante ; rollover si déjà payée →
 * période ouverte courante, jamais perdu).
 *
 * DESCENTE — RÉVOQUE les unlocks de la grille EFFECTIVE dont le seuil n'est plus
 * atteint par le cumul. Guard E (immuabilité) est ainsi LEVÉ : il rendait le
 * changement « bonus sur vues rémunérées » inopérant, puisqu'un post basculé en
 * warmup après coup faisait tomber le cumul sans jamais reprendre le palier.
 * Deux garde-fous :
 *  - un unlock déjà GELÉ dans un paiement payé n'est JAMAIS révoqué
 *    (`unlockIsFrozen`) — on ne reprend pas de l'argent déjà versé ;
 *  - seuls les unlocks de la grille COURANTE (`pricingId`) sont candidats : un
 *    unlock gagné sous une grille précédente reste acquis.
 * Conséquence assumée : un palier révoqué puis re-franchi est ré-inséré avec un
 * `unlockedAt` neuf (nouvelle `attributionPeriod`, célébration rejouée).
 */
export async function syncBonusUnlocks(
  ctx: MutationCtx,
  projectId: Id<"projects">,
  creatorId: Id<"creators">,
): Promise<{ unlocked: number; revoked: number }> {
  const creator = await ctx.db.get(creatorId);
  if (!creator || creator.projectId !== projectId) {
    return { unlocked: 0, revoked: 0 };
  }
  // Grille EFFECTIVE (perso ou défaut projet) → mêmes paliers que l'affichage,
  // et `pricingId` de la grille réellement utilisée (clé d'idempotence).
  const eff = await effectiveBonusPricing(ctx, creator);
  if (!eff || eff.tiers.length === 0) return { unlocked: 0, revoked: 0 };
  const { pricingId, tiers, currency } = eff;
  const cumul = await creatorCumulViews(ctx, projectId, creatorId);
  const now = Date.now();
  let unlocked = 0;
  let revoked = 0;

  // DESCENTE d'abord : un palier qui n'est plus tenu sort avant qu'on réévalue
  // les montées (une même passe ne doit jamais insérer ET révoquer le même seuil).
  const existingUnlocks = (
    await ctx.db
      .query("bonusUnlocks")
      .withIndex("by_creator", (q) => q.eq("creatorId", creatorId))
      .collect()
  ).filter((u) => u.projectId === projectId && u.pricingId === pricingId);
  for (const u of existingUnlocks) {
    if (cumul >= u.seuilVues) continue;
    if (await unlockIsFrozen(ctx, u, creator)) continue;
    await ctx.db.delete(u._id);
    revoked += 1;
  }

  for (const tier of tiers) {
    if (cumul < tier.seuilVues) continue;
    const existing = await ctx.db
      .query("bonusUnlocks")
      .withIndex("by_creator_pricing_seuil", (q) =>
        q
          .eq("creatorId", creatorId)
          .eq("pricingId", pricingId)
          .eq("seuilVues", tier.seuilVues),
      )
      .first();
    if (existing) continue; // Déjà débloqué sous cette grille — pas de doublon.
    // Guard A — attribution : période du déblocage ; si DÉJÀ payée pour ce
    // créateur, on roule au mois suivant (période ouverte) → cash jamais perdu.
    let attributionPeriod = periodOf(now);
    const paidNow = (
      await ctx.db
        .query("payments")
        .withIndex("by_project_period", (q) =>
          q.eq("projectId", projectId).eq("period", attributionPeriod),
        )
        .collect()
    ).find((p) => p.creatorId === creatorId && p.status === "paid");
    if (paidNow) attributionPeriod = nextPeriod(attributionPeriod);
    await ctx.db.insert("bonusUnlocks", {
      projectId,
      creatorId,
      pricingId,
      seuilVues: tier.seuilVues,
      rewardType: tier.rewardType,
      montant: tier.montant,
      libelle: tier.libelle,
      // La devise de la grille, figée avec le montant (absente ⇒ projet).
      ...(currency !== null ? { currency } : {}),
      // Figé comme le reste : le coût de CET objet-là, au moment où il devient dû.
      coutReel: tier.coutReel,
      unlockedAt: now,
      cumulAtUnlock: cumul,
      attributionPeriod,
    });
    unlocked += 1;
  }
  return { unlocked, revoked };
}

/**
 * Sync des paliers du créateur PROPRIÉTAIRE d'une publication (après mise à jour
 * de ses vues). Résout l'assignment (`publicationOwnerAssignment`) → creatorId
 * → syncBonusUnlocks. No-op si non trouvé. Appelé par les écritures UNITAIRES
 * de snapshots (saisie manuelle, YouTube, e2e) ; les relevés en masse diffèrent
 * la synchro à la fin de leur passage (cf convex/bonusSync.ts).
 */
export async function syncBonusForPublication(
  ctx: MutationCtx,
  publicationId: Id<"publications">,
): Promise<void> {
  const pub = await ctx.db.get(publicationId);
  if (!pub) return;
  const a = await publicationOwnerAssignment(ctx, pub);
  if (!a) return;
  await syncBonusUnlocks(ctx, pub.projectId, a.creatorId);
}

/**
 * Lectures partagées par les résolutions d'UNE même transaction. Un relevé
 * touche des centaines de publications des mêmes comptes : sans ce cache, la
 * résolution de chacune relirait les comptes de la plateforme, les assignations
 * de la créatrice et, pour une publication orpheline, celles de tout le projet.
 */
export interface OwnerLookupCache {
  comptes: Map<string, Doc<"comptes">[]>;
  byCreator: Map<string, Doc<"assignments">[]>;
  byProject: Map<string, Doc<"assignments">[]>;
}

export function newOwnerLookupCache(): OwnerLookupCache {
  return { comptes: new Map(), byCreator: new Map(), byProject: new Map() };
}

/**
 * L'assignation PROPRIÉTAIRE d'une publication — celle dont la créatrice voit
 * ses paliers bouger quand les vues du post bougent. Chemin rapide par le
 * compte (`assignmentOfPublicationViaCompte`), sinon scan de toutes les
 * assignations du projet. `null` = aucune assignation ne cible le post.
 *
 * SOURCE UNIQUE de la résolution : la synchro unitaire
 * (`syncBonusForPublication`) et la synchro de fin de relevé
 * (`bonusSync.bonusOwnersOfPublications`) passent toutes deux par ici, pour
 * qu'un palier ne puisse pas revenir à une créatrice différente selon le chemin.
 */
export async function publicationOwnerAssignment(
  ctx: QueryCtx | MutationCtx,
  pub: Doc<"publications">,
  cache: OwnerLookupCache = newOwnerLookupCache(),
): Promise<Doc<"assignments"> | null> {
  const viaCompte = await assignmentOfPublicationViaCompte(ctx, pub, cache);
  if (viaCompte) return viaCompte;
  const projectKey = pub.projectId as string;
  let duProjet = cache.byProject.get(projectKey);
  if (duProjet === undefined) {
    duProjet = await ctx.db
      .query("assignments")
      .withIndex("by_project", (q) => q.eq("projectId", pub.projectId))
      .collect();
    cache.byProject.set(projectKey, duProjet);
  }
  return duProjet.find((x) => targetsPublication(x, pub._id)) ?? null;
}

function targetsPublication(
  a: Doc<"assignments">,
  publicationId: Id<"publications">,
): boolean {
  return (
    (a.targets ?? []).some((t) => t.publicationId === publicationId) ||
    a.publicationId === publicationId
  );
}

/**
 * CHEMIN RAPIDE — l'assignation d'une publication, cherchée d'abord chez la
 * propriétaire ACTUELLE de son compte.
 *
 * Le chemin complet relit TOUTES les assignations du projet (~1,4 MB en prod le
 * 2026-09-16) et tourne à CHAQUE relevé : ~360 fois par nuit, 7 GB sur 9 jours
 * de facture. Les comptes du projet sur la plateforme (~30 KB) puis les
 * assignations d'UNE créatrice (médiane 10) suffisent presque toujours.
 *
 * Ce n'est qu'un raccourci : il rend l'assignation qui cible VRAIMENT la
 * publication, sinon `null` et l'appelant retombe sur le chemin complet. Le cas
 * qui l'y renvoie : un compte réassigné depuis (la réassignation est
 * prospective, l'assignation historique reste à l'ancienne propriétaire).
 * Même résultat que le chemin complet tant qu'une publication n'est ciblée que
 * par une assignation — 0 exception sur 735 publications en prod le 2026-09-16.
 */
async function assignmentOfPublicationViaCompte(
  ctx: QueryCtx | MutationCtx,
  pub: Doc<"publications">,
  cache: OwnerLookupCache,
): Promise<Doc<"assignments"> | null> {
  const comptesKey = `${pub.projectId}|${pub.plateforme}`;
  let comptes = cache.comptes.get(comptesKey);
  if (comptes === undefined) {
    comptes = await ctx.db
      .query("comptes")
      .withIndex("by_project_plateforme", (q) =>
        q.eq("projectId", pub.projectId).eq("plateforme", pub.plateforme),
      )
      .collect();
    cache.comptes.set(comptesKey, comptes);
  }
  const compte = matchCompteByHandle(comptes, pub.compte, pub.plateforme);
  if (!compte?.creatorId) return null;
  const creatorId = compte.creatorId;
  let siennes = cache.byCreator.get(creatorId as string);
  if (siennes === undefined) {
    siennes = await ctx.db
      .query("assignments")
      .withIndex("by_creator", (q) => q.eq("creatorId", creatorId))
      .collect();
    cache.byCreator.set(creatorId as string, siennes);
  }
  return (
    siennes.find(
      (x) => x.projectId === pub.projectId && targetsPublication(x, pub._id),
    ) ?? null
  );
}

export interface PricingBreakdown extends MonthlyPayout {
  /** Bonus cash des paliers débloqués ATTRIBUÉS à cette période (persistés). */
  bonusTierCashTotal: number;
  /** DÉTAIL par palier des unlocks cash de la période (AFFICHAGE seulement — la
   *  somme = bonusTierCashTotal, `total` inchangé). Vide sur un breakdown gelé
   *  (lineItems agrégées) → la vue retombe sur la ligne agrégée. */
  bonusTierCashUnlocks: { seuilVues: number; montant: number }[];
  /** Primes CASH des victoires de défi attribuées à cette période (persistées). */
  challengeTotal: number;
  /**
   * DÉTAIL par victoire — UNE ENTRÉE PAR PRIME, jamais agrégée.
   *
   * C'est la différence délibérée avec `bonusTierCashUnlocks`, dont la ligne
   * gelée est agrégée et dont le commentaire d'origine reconnaît qu'« aucun
   * détail par palier n'est récupérable » : `unlockIsFrozen` doit alors
   * raisonner par FENÊTRE pour deviner si un palier est déjà payé. Ici chaque
   * prime porte son défi et son id de victoire, donc l'annulation reste
   * vérifiable ligne à ligne.
   */
  challengeWins: {
    winId: string;
    challengeName: string;
    montant: number;
    /** Devise résolue de la prime (absente sur la victoire ⇒ projet). */
    currency: string | null;
  }[];
  /**
   * BONUS PAR VIDÉO de la période (grille `pricings.videoBonus`, lue en direct)
   * — Σ de `videoBonuses`. S'AJOUTE à `total` : fixe et CPM (`base.total`) sont
   * intouchés, et le plafond 150 $/vidéo ne le rogne pas.
   */
  videoBonusTotal: number;
  /**
   * DÉTAIL, UNE ENTRÉE PAR VIDÉO qui touche un bonus (montant > 0). `views` =
   * l'assiette jugée (vues rémunérées ET promo, retenues). Gelé au paiement en
   * une ligne `video_bonus` par vidéo : le détail survit au gel, à la différence
   * de `bonusTierCashUnlocks`.
   *
   * `carriedOver` — COMPLÉMENT d'une vidéo d'un cycle DÉJÀ PAYÉ : son palier a
   * été franchi après ce paiement, ce cycle-ci (le premier non payé qui suit le
   * sien) en porte l'écart, `montant` = ce qui reste dû, jamais le bonus entier
   * (cf convex/videoBonusCarry). Absent sur les vidéos du cycle lui-même.
   */
  videoBonuses: {
    assignmentId: string;
    views: number;
    montant: number;
    carriedOver?: true;
  }[];
  /**
   * Vidéos DE CETTE PÉRIODE dont le bonus par vidéo peut encore monter : grille
   * au barème, palier suivant à franchir, et fenêtre de paie J+30 pas close.
   * Payer maintenant gèle leur bonus d'aujourd'hui ; ce qu'elles gagneront
   * ensuite sera reporté au cycle suivant. SIGNALÉ à « Marquer payé », jamais
   * bloquant — même parti que `unmeasuredPayablePosts`. 0 sur un breakdown gelé.
   */
  videoBonusStillOpen: number;
  /**
   * Vidéos RÉMUNÉRÉES de la période dont aucune vue n'a pu être mesurée.
   *
   * SIGNALÉ, JAMAIS BLOQUANT (arbitrage produit) : le cycle se paie
   * normalement, `total` est intouché. Ce compteur sert uniquement à ce que
   * l'écran de paiement puisse dire « N vidéo(s) payée(s) sans mesure » avant
   * qu'on valide, au lieu de laisser croire qu'elles ont fait zéro vue.
   *
   * Vaut 0 sur un breakdown GELÉ (lineItems agrégées d'un cycle déjà payé) :
   * l'information n'y est pas récupérable, et un cycle payé ne se rediscute pas.
   */
  unmeasuredPayablePosts: number;
  /**
   * Vidéos publiées de la période NON PAYÉES parce qu'un de leurs posts est
   * fautif (doublon, autre compte, privé, supprimé — cf convex/missionPayBlock).
   * Hors du total : c'est l'écran de paiement qui le DIT avant qu'on valide.
   * 0 sur un breakdown gelé, comme `unmeasuredPayablePosts`.
   */
  blockedMissions: number;
  /**
   * L'assiette de TOUTES les vidéos retenues de la période est-elle arrêtée —
   * par un cycle payé (cf convex/settledCycles) ou par la fenêtre de paie (cf
   * payBaseIsFrozen) ? `true` ⇒ ni le coût ni les vues facturées de cette
   * période ne peuvent plus bouger.
   *
   * Optionnel, et `undefined` PARTOUT AILLEURS : seul l'appelant qui fournit
   * `settledViewsOf` pose la question, et un breakdown qui ne l'a pas posée ne doit
   * pas répondre « non » — ce serait affirmer qu'une période bouge encore alors
   * qu'on n'a rien regardé. Une période SANS vidéo retenue rend `false` : il n'y
   * a rien à figer, donc rien à annoncer comme figé.
   */
  allSettled?: boolean;
  /**
   * DEVISE de TOUS les montants de ce breakdown (code ISO minuscule).
   *
   * `null` dans deux cas, que `mixedCurrency` distingue :
   *  - la période ne porte AUCUN montant (rien de publié, rien de débloqué) :
   *    l'appelant retombe sur la devise de la créatrice ;
   *  - elle en MÉLANGE plusieurs (`mixedCurrency: true`). La règle « une devise
   *    par créatrice » l'interdit (convex/creatorPayCurrency) ; si une donnée
   *    écrite hors de ses gardes y parvenait quand même, le total n'aurait pas
   *    de sens, et le paiement le REFUSE plutôt que d'additionner.
   *
   * Converti pour un écran d'analyse (`toReference`), c'est la devise de paie
   * du projet et `mixedCurrency` vaut toujours `false`.
   */
  currency: string | null;
  mixedCurrency: boolean;
}

/**
 * Primes CASH des victoires de défi d'un créateur, fenêtrées par un prédicat
 * fourni (mois calendaire OU cycle J+30 — les deux modes de paie coexistent).
 *
 * ── Guard B, repris tel quel de `bonusUnlocks` ──────────────────────────────
 * Le cash d'une période vient UNIQUEMENT des victoires PERSISTÉES : on ne
 * réévalue JAMAIS un score au moment de payer. Le score a pu bouger depuis (une
 * vidéo retirée du défi, une autre créatrice passée devant) ; la prime, elle,
 * est due sur ce qui a été acté. C'est la même raison qui a fait écarter la
 * ré-évaluation live des paliers.
 *
 * ── Les victoires ANNULÉES sortent, sans disparaître ────────────────────────
 * `cancelledAt` défini ⇒ la prime n'est plus due, donc plus sommée ici. La row
 * reste en base avec son motif : le grand livre garde la trace de ce qui a été
 * annulé et pourquoi. Une suppression aurait effacé la question.
 */
/**
 * Les lectures PAR CRÉATRICE que TOUS ses cycles partagent.
 *
 * POURQUOI CE TYPE EXISTE. `computeCyclePricingBreakdown` est appelée une fois
 * PAR CYCLE, et elle re-collectait à chaque appel les MÊMES trois ensembles :
 * toutes les assignations de la créatrice, tous ses paliers débloqués, toutes
 * ses victoires de défi — puis un `db.get` par victoire pour le nom du défi.
 * Rien de tout cela ne dépend du cycle : le fenêtrage se fait ENSUITE, en
 * mémoire. Une créatrice à cinq cycles payait donc cinq fois la même lecture,
 * et un appelant qui boucle sur toutes les créatrices multipliait encore.
 *
 * Coût mesuré en prod le 2026-09-08 : `analyticsHub:getReliability` lisait
 * 4 371 documents en 16,5 s et ÉCHOUAIT (« Your request timed out performing
 * too many system operations ») ; `payments:getDueTotal` 2 173 documents en
 * 14 s ; `payments:projectLeaderboard` 12,8 s. Ces trois-là passent par ce
 * chemin.
 *
 * Même idiome que `AssignmentViewsCache` : optionnel, préparé par l'appelant,
 * absent = comportement d'avant à l'identique.
 */
export type CreatorPayrollSources = {
  assignments: Doc<"assignments">[];
  bonusUnlocks: Doc<"bonusUnlocks">[];
  challengeWins: Doc<"challengeWins">[];
  /** Nom du défi par id — résolu une fois, pas une fois par victoire ET par cycle. */
  challengeNames: Map<string, string>;
  /**
   * Grille de BONUS PAR VIDÉO par pricingId (null = le barème n'en porte pas).
   * Lue EN DIRECT sur le barème, une fois par barème distinct. Optionnelle : un
   * appelant qui fabrique ses sources sans elle retombe sur une lecture par
   * breakdown, au même résultat.
   */
  videoBonusGrids?: Map<string, VideoBonusGrid | null>;
  /**
   * Devise de paie du PROJET — celle d'un snapshot, d'un palier ou d'une prime
   * qui n'en porte pas (convex/payCurrency). Lue une fois avec le reste.
   * Absente = relue par breakdown, au même résultat.
   */
  projectPayCurrency?: string | null;
};

/**
 * Grilles de BONUS PAR VIDÉO des barèmes d'un lot d'assignations — UNE lecture
 * par barème distinct, jamais une par vidéo. Un barème d'un autre projet ou
 * disparu rend `null` (aucun bonus), jamais une erreur : l'assignation garde son
 * snapshot et reste payée au fixe/CPM.
 */
export async function loadVideoBonusGrids(
  ctx: QueryCtx | MutationCtx,
  projectId: Id<"projects">,
  assignments: readonly Doc<"assignments">[],
  known?: Map<string, VideoBonusGrid | null>,
): Promise<Map<string, VideoBonusGrid | null>> {
  const out = new Map<string, VideoBonusGrid | null>(known ?? []);
  for (const a of assignments) {
    const id = a.pricingSnapshot?.pricingId;
    if (!id || out.has(id)) continue;
    const pricing = await ctx.db.get(id);
    out.set(
      id,
      pricing && pricing.projectId === projectId && pricing.videoBonus
        ? pricing.videoBonus
        : null,
    );
  }
  return out;
}

/**
 * Charge les sources d'UNE créatrice. `knownAssignments` évite une relecture à
 * l'appelant qui les a déjà (cf `cyclePaymentsForCreator`, qui les collecte
 * pour re-fenêtrer ses lineItems legacy).
 */
export async function loadCreatorPayrollSources(
  ctx: QueryCtx | MutationCtx,
  projectId: Id<"projects">,
  creatorId: Id<"creators">,
  knownAssignments?: Doc<"assignments">[],
): Promise<CreatorPayrollSources> {
  const assignments =
    knownAssignments ??
    (
      await ctx.db
        .query("assignments")
        .withIndex("by_creator", (q) => q.eq("creatorId", creatorId))
        .collect()
    ).filter((a) => a.projectId === projectId);
  const bonusUnlocks = (
    await ctx.db
      .query("bonusUnlocks")
      .withIndex("by_creator", (q) => q.eq("creatorId", creatorId))
      .collect()
  ).filter((u) => u.projectId === projectId);
  const challengeWins = (
    await ctx.db
      .query("challengeWins")
      .withIndex("by_creator", (q) => q.eq("creatorId", creatorId))
      .collect()
  ).filter((w) => w.projectId === projectId);
  // Un `get` par DÉFI distinct, pas par victoire : deux primes du même défi ne
  // valent pas deux lectures, et surtout pas deux lectures par cycle.
  const challengeNames = new Map<string, string>();
  for (const id of new Set(challengeWins.map((w) => w.challengeId))) {
    const challenge = await ctx.db.get(id);
    if (challenge) challengeNames.set(id as string, challenge.name);
  }
  const videoBonusGrids = await loadVideoBonusGrids(ctx, projectId, assignments);
  const projectPayCurrency = normalizeCurrency(
    (await ctx.db.get(projectId))?.payCurrency,
  );
  return {
    assignments,
    bonusUnlocks,
    challengeWins,
    challengeNames,
    videoBonusGrids,
    projectPayCurrency,
  };
}

/** Devise de paie du projet, prise dans les sources si elles l'ont déjà lue. */
async function projectPayCurrencyOf(
  ctx: QueryCtx | MutationCtx,
  projectId: Id<"projects">,
  sources?: CreatorPayrollSources,
): Promise<string | null> {
  if (sources?.projectPayCurrency !== undefined) return sources.projectPayCurrency;
  return normalizeCurrency((await ctx.db.get(projectId))?.payCurrency);
}

async function challengeCashWins(
  ctx: QueryCtx | MutationCtx,
  projectId: Id<"projects">,
  creatorId: Id<"creators">,
  inWindow: (win: Doc<"challengeWins">) => boolean,
  sources?: CreatorPayrollSources,
): Promise<PricingBreakdown["challengeWins"]> {
  const all =
    sources?.challengeWins ??
    (
      await ctx.db
        .query("challengeWins")
        .withIndex("by_creator", (q) => q.eq("creatorId", creatorId))
        .collect()
    ).filter((w) => w.projectId === projectId);
  const wins = all.filter(
    (w) =>
      w.projectId === projectId &&
      w.reward.type === "cash" &&
      w.cancelledAt === undefined &&
      inWindow(w),
  );
  const out: PricingBreakdown["challengeWins"] = [];
  for (const w of wins) {
    // Nom LU au moment du calcul et FIGÉ au gel : renommer un défi ensuite ne
    // réécrit pas une feuille de paie déjà émise.
    const name = sources
      ? sources.challengeNames.get(w.challengeId as string)
      : (await ctx.db.get(w.challengeId))?.name;
    out.push({
      winId: w._id,
      challengeName: name ?? "Défi",
      montant: w.reward.amount ?? 0,
      // Résolue plus tard (assembleBreakdown), là où la devise du projet est
      // connue : ici on ne porte que ce que la victoire a figé.
      currency: normalizeCurrency(w.currency),
    });
  }
  return out.sort((a, b) => a.challengeName.localeCompare(b.challengeName, "fr"));
}

// ─── DEVISES d'un breakdown ─────────────────────────────────────────────────

/**
 * Un MonthlyPayout exprimé dans une autre devise : chaque MONTANT est multiplié
 * par `f`, jamais une vue. `f === 1` rend l'objet tel quel, à l'octet près.
 * Le fixe par vidéo reste non arrondi, comme le moteur le rend (cf PerAssignment).
 */
function scalePayout(p: MonthlyPayout, f: number): MonthlyPayout {
  if (f === 1) return p;
  const fixedTotal = round2(p.fixedTotal * f);
  const cpmTotal = round2(p.cpmTotal * f);
  return {
    fixedTotal,
    cpmTotal,
    total: round2(fixedTotal + cpmTotal),
    perPricing: p.perPricing.map((g) => ({
      ...g,
      montantFixe: round2(g.montantFixe * f),
      fixePerVideo: round2(g.fixePerVideo * f),
      fixed: round2(g.fixed * f),
      cpm: round2(g.cpm * f),
      // Le taux est un montant pour 1 000 vues : il change de devise avec le reste.
      tauxCPM: g.tauxCPM * f,
      cpmRogne: round2(g.cpmRogne * f),
    })),
    perAssignment: p.perAssignment.map((a) => ({
      ...a,
      cpm: round2(a.cpm * f),
      fixed: a.fixed * f,
    })),
  };
}

/**
 * La fin COMMUNE des deux breakdowns (mois calendaire, cycle J+30) : le moteur,
 * les paliers, les primes, le bonus par vidéo — et la devise.
 *
 * DEUX CHEMINS, et la paie n'en prend qu'un :
 *  - `toReference` ABSENT (paie, portail, fiche) : AUCUNE conversion. Le moteur
 *    tourne sur toutes les vidéos comme avant, et le breakdown dit sa devise —
 *    ou qu'il en mélange plusieurs, ce que le paiement refuse.
 *  - `toReference` FOURNI (analyse : marge, coûts, marchés) : chaque montant est
 *    ramené dans la devise de paie du projet avec ses taux. Le moteur tourne
 *    alors UNE FOIS PAR DEVISE, pour que le plafond par vidéo s'applique dans la
 *    devise du barème (150 €, pas 150 $), puis les montants sont convertis.
 *    Tout dans la devise du projet ⇒ chemin identique au premier.
 *
 * Un facteur introuvable (`null`) est impossible par construction : un barème
 * dans une devise non convertible est refusé à l'écriture
 * (admitPricingCurrency), et les taux ne se retirent pas sous un barème
 * qui en dépend (convex/projects). On garde alors le montant tel quel.
 */
// Exportée pour les tests (lib/pay-currency.test.ts) : pure, aucun ctx.
export function assembleBreakdown(input: {
  items: PayoutItem[];
  /**
   * `snapshotCurrency` : devise figée du barème d'un COMPLÉMENT reporté — sa
   * vidéo n'est pas dans `items` (elle appartient à un cycle payé), sa devise
   * ne peut donc pas s'y lire. Jamais renvoyée.
   */
  videoBonuses: (PricingBreakdown["videoBonuses"][number] & {
    snapshotCurrency?: string;
  })[];
  cashUnlocks: Doc<"bonusUnlocks">[];
  challengeWins: PricingBreakdown["challengeWins"];
  unmeasuredPayablePosts: number;
  blockedMissions: number;
  videoBonusStillOpen?: number;
  projectPayCurrency: string | null;
  toReference?: PayFxProject;
}): Omit<PricingBreakdown, "allSettled"> {
  const pay = input.projectPayCurrency;
  const curOfItem = new Map(
    input.items.map((it) => [
      it.assignmentId,
      resolvePayCurrency(it.snapshot.currency, pay),
    ]),
  );
  const curOfUnlock = (u: Doc<"bonusUnlocks">) => resolvePayCurrency(u.currency, pay);
  // Un complément reporté n'a pas sa vidéo dans `items` : sa devise vient du
  // barème figé qu'il apporte avec lui. Elle entre dans le contrôle « une devise
  // par cycle » comme n'importe quel autre montant.
  const curOfBonus = (b: (typeof input.videoBonuses)[number]) =>
    curOfItem.get(b.assignmentId) ?? resolvePayCurrency(b.snapshotCurrency, pay);
  const wins = input.challengeWins.map((w) => ({
    ...w,
    currency: resolvePayCurrency(w.currency, pay),
  }));
  const currencies = new Set<string | null>([
    ...curOfItem.values(),
    ...input.cashUnlocks.map(curOfUnlock),
    ...wins.map((w) => w.currency),
    ...input.videoBonuses.filter((b) => b.carriedOver).map(curOfBonus),
  ]);

  const convert = input.toReference !== undefined;
  const factorOf = (c: string | null): number =>
    convert ? (payCurrencyFactor(c, input.toReference) ?? 1) : 1;
  const scaled = (m: number, c: string | null) => {
    const f = factorOf(c);
    return f === 1 ? m : round2(m * f);
  };

  let base: MonthlyPayout;
  if (![...currencies].some((c) => factorOf(c) !== 1)) {
    base = computeMonthlyPayout(input.items);
  } else {
    const parts = new Map<string | null, PayoutItem[]>();
    for (const it of input.items) {
      const c = curOfItem.get(it.assignmentId) ?? null;
      const arr = parts.get(c);
      if (arr) arr.push(it);
      else parts.set(c, [it]);
    }
    const merged: MonthlyPayout = {
      fixedTotal: 0,
      cpmTotal: 0,
      total: 0,
      perPricing: [],
      perAssignment: [],
    };
    for (const [c, part] of parts) {
      const raw = computeMonthlyPayout(part);
      const p = scalePayout(raw, factorOf(c));
      merged.fixedTotal = round2(merged.fixedTotal + p.fixedTotal);
      merged.cpmTotal = round2(merged.cpmTotal + p.cpmTotal);
      merged.perPricing.push(...p.perPricing);
      merged.perAssignment.push(...p.perAssignment);
    }
    merged.total = round2(merged.fixedTotal + merged.cpmTotal);
    base = merged;
  }

  const videoBonuses: PricingBreakdown["videoBonuses"] = input.videoBonuses.map((b) => {
    const out: PricingBreakdown["videoBonuses"][number] = {
      assignmentId: b.assignmentId,
      views: b.views,
      montant: scaled(b.montant, curOfBonus(b)),
    };
    if (b.carriedOver) out.carriedOver = true;
    return out;
  });
  const videoBonusTotal = round2(videoBonuses.reduce((s, b) => s + b.montant, 0));
  const bonusTierCashTotal = round2(
    input.cashUnlocks.reduce(
      (s, u) => s + scaled(u.montant ?? 0, curOfUnlock(u)),
      0,
    ),
  );
  // Détail par palier (AFFICHAGE) — même liste `cashUnlocks` déjà sommée
  // ci-dessus : la somme des montants = bonusTierCashTotal, `total` inchangé.
  const bonusTierCashUnlocks = input.cashUnlocks
    .map((u) => ({
      seuilVues: u.seuilVues,
      montant: scaled(u.montant ?? 0, curOfUnlock(u)),
    }))
    .sort((a, b) => a.seuilVues - b.seuilVues);
  const challengeWins = wins.map((w) => ({
    ...w,
    montant: scaled(w.montant, w.currency),
    currency: convert ? normalizeCurrency(input.toReference?.payCurrency) : w.currency,
  }));
  const challengeTotal = round2(challengeWins.reduce((s, w) => s + w.montant, 0));

  const distinct = [...currencies];
  return {
    ...base,
    bonusTierCashTotal,
    bonusTierCashUnlocks,
    challengeTotal,
    challengeWins,
    videoBonusTotal,
    videoBonuses,
    videoBonusStillOpen: input.videoBonusStillOpen ?? 0,
    unmeasuredPayablePosts: input.unmeasuredPayablePosts,
    blockedMissions: input.blockedMissions,
    // ⚠️ La prime S'AJOUTE, elle ne remplace rien : `base.total` (fixe + CPM)
    // est intouché. C'est ce que garantit le barème dédié à fixe nul — les
    // vidéos de défi forment leur propre groupe de paie. Le bonus par vidéo
    // s'ajoute de la même façon, hors plafond par vidéo.
    total: round2(base.total + bonusTierCashTotal + challengeTotal + videoBonusTotal),
    currency: convert
      ? normalizeCurrency(input.toReference?.payCurrency)
      : distinct.length === 1
        ? distinct[0]
        : null,
    mixedCurrency: !convert && distinct.length > 1,
  };
}

/**
 * Part PROMO du coût qu'une vidéo porte — SOURCE UNIQUE de la Vue d'ensemble
 * (assignmentCostFromBreakdown) et de l'onglet Pays (marketPromo.promoCostOfVideo).
 * Deux copies de la même fraction avaient divergé : l'onglet Pays rendait 0 pour
 * une vidéo sans fixe ni CPM, et perdait son bonus par vidéo, que la Vue
 * d'ensemble gardait.
 *
 *  - Le BONUS PAR VIDÉO est 100 % promo par construction (il ne se gagne que sur
 *    des vues rémunérées ET promo) : il entre en entier.
 *  - Le reste (fixe + CPM) prend la part promo du couple, appliquée au coût RÉEL
 *    de la vidéo (réparti par videoCostsOfMonth) et non recalculée.
 *  - Sans fixe ni CPM au moteur (`brut` nul), ce qui reste du coût est réparti à
 *    parts égales (cf videoCostsOfMonth) : un fixe est par VIDÉO, il est promo
 *    en entier.
 */
export function promoPartOfVideoCost(input: {
  cost: number;
  fixed: number;
  cpm: number;
  bonus: number;
  payableViews: number;
  promoPaidViews: number;
}): number {
  const bonus = Math.min(Math.max(0, input.bonus), Math.max(0, input.cost));
  const fixeCpm = Math.max(0, input.cost - bonus);
  const brut = Math.max(0, input.fixed) + Math.max(0, input.cpm);
  const share =
    brut > 0
      ? Math.min(
          1,
          promoVideoCost(input.fixed, input.cpm, input.payableViews, input.promoPaidViews) /
            brut,
        )
      : 1;
  return round2(fixeCpm * share + bonus);
}

/**
 * Coût d'UNE vidéo lu depuis un breakdown de paie — POINT DE DÉCISION UNIQUE du
 * « on sait / on ne sait pas ».
 *
 * Le hub d'analytics cherche la vidéo dans le breakdown de sa (créatrice, mois).
 * Trois situations s'y confondaient, et la troisième éteignait des cartes :
 *
 *  1. `hasPricingSnapshot = false` — assignation LEGACY, sans barème figé. Le coût
 *     est réellement INCONNU → `null`. (Aucune en prod le 2026-09-05, mais le cas
 *     reste possible sur l'historique.)
 *  2. la vidéo est DANS le breakdown → son coût est celui que la paie lui
 *     impute (videoCostsOfMonth). Avant le 2026-09-19 il suffisait que son GROUPE
 *     y soit, et on lui facturait le fixe du contrat : une vidéo 100 % warmup
 *     coûtait 1,67 $ sans qu'on lui paie rien.
 *  3. barème figé, mais la vidéo est ABSENTE du breakdown parce qu'elle n'a AUCUN
 *     post rémunéré (`hasPayablePost = false`). Elle en a été retirée par DÉCISION
 *     — `remunere = false` posé à la main. Son coût n'est pas inconnu : il vaut
 *     ZÉRO. Elle ne consomme pas non plus de budget fixe, puisque le moteur ne la
 *     compte pas dans son groupe.
 *
 * Le cas 3 rendait `null` et contaminait tout : `getAttribution` pose
 * `costs.promo = null` dès qu'UNE vidéo promo manque, ce qui éteint « Coût
 * d'acquisition », « RPM coût » et « Écart » d'un coup. Constaté en prod le
 * 2026-09-05 : deux vidéos de Veljko (02 et 03/09, 4 posts promo passés à
 * `remunere = false` entre le 03 et le 05) suffisaient à vider les trois cartes.
 *
 * Reste `null` le cas vraiment anormal : barème figé, posts rémunérés, et pourtant
 * absente du breakdown. Là, on ne sait effectivement pas — et il faut le voir.
 */
export function assignmentCostFromBreakdown(input: {
  /** Un barème est-il FIGÉ sur l'assignation ? false = legacy. */
  hasPricingSnapshot: boolean;
  /** La vidéo telle que la PAIE la compte (cf videoCostsOfMonth) ; `null` si
   *  elle est absente du breakdown. */
  video: VideoCost | null;
  /** La vidéo a-t-elle au moins un post RÉMUNÉRÉ ? */
  hasPayablePost: boolean;
  /** Vues des posts rémunérés (assiette du CPM). */
  payableViews: number;
  /** Vues rémunérées ET en promo (cf viewCounters.paliers). */
  promoPaidViews: number;
}): { cost: number | null; promoCost: number | null } {
  if (!input.hasPricingSnapshot) return { cost: null, promoCost: null };
  if (input.video !== null) {
    const { cost, fixed, cpm } = input.video;
    return {
      cost: round2(cost),
      promoCost: promoPartOfVideoCost({
        cost,
        fixed,
        cpm,
        bonus: input.video.bonus ?? 0,
        payableViews: input.payableViews,
        promoPaidViews: input.promoPaidViews,
      }),
    };
  }
  // Retirée de la paie par décision : coût CONNU, et il vaut zéro.
  if (!input.hasPayablePost) return { cost: 0, promoCost: 0 };
  return { cost: null, promoCost: null };
}

/** Une vidéo telle que la paie la compte. `fixed`/`cpm` = sa part APRÈS budget
 *  du contrat et plafond ; `bonus` = son bonus par vidéo (hors plafond) ;
 *  `cost` = sa part du coût du mois, bonus compris (cf videoCostsOfMonth). */
export type VideoCost = { cost: number; fixed: number; cpm: number; bonus?: number };

/**
 * Coût de CHAQUE vidéo d'un (créatrice, mois), tel que la PAIE le compte —
 * SOURCE UNIQUE des écrans qui détaillent le coût par vidéo (Vue d'ensemble,
 * onglet Pays). Sans elle, chacun le reconstruisait à sa façon, et ils
 * divergeaient de la carte Rentabilité :
 *
 *  - la Vue d'ensemble facturait `fixePerVideo` (le taux du CONTRAT) à chaque
 *    vidéo, y compris au-delà du budget fixe : une créatrice qui publie 76 vidéos
 *    de plus que son contrat n'est pas payée 76 fixes de plus. Mesuré sur la prod
 *    du 2026-09-19 : +140,28 $ en août (Kelly, Sarah) ;
 *  - elle facturait aussi ce fixe aux vidéos 100 % warmup, que le moteur ne paie
 *    pas, dès qu'une vidéo sœur tenait le groupe ouvert : +61,79 $.
 *
 * BASE du mois = fixe + CPM (jamais `total`, qui ajoute bonus et défis — des
 * primes CRÉATRICE-niveau, sans vidéo à qui les imputer). Mois en cours compris :
 * le DÛ à l'instant T, comme la Rentabilité (un fixe sous son seuil de vues n'y
 * coûte rien tant que le seuil n'est pas franchi). La base est répartie au
 * prorata de ce que le moteur a calculé pour chaque vidéo, pour que la somme des
 * vidéos RECOLLE exactement au total ; sans poids, à parts égales.
 */
export function videoCostsOfMonth(
  bd: Pick<MonthlyPayout, "fixedTotal" | "cpmTotal" | "perAssignment"> & {
    /**
     * BONUS PAR VIDÉO — celui-là A une vidéo à qui l'imputer (≠ paliers et
     * défis, créatrice-niveau). Ajouté EN PLUS de la base, à sa vidéo et à elle
     * seule : Σ vidéos = base + Σ bonus. Absent ⇒ comportement d'avant.
     */
    videoBonuses?: { assignmentId: string; montant: number }[];
  },
): Map<string, VideoCost> {
  const base = round2(bd.fixedTotal + bd.cpmTotal);
  const poids = bd.perAssignment.map((pa) => Math.max(0, pa.fixed + pa.cpm));
  const totalPoids = poids.reduce((s, w) => s + w, 0);
  const n = bd.perAssignment.length;
  const bonusOf = new Map<string, number>();
  for (const b of bd.videoBonuses ?? []) {
    bonusOf.set(b.assignmentId, (bonusOf.get(b.assignmentId) ?? 0) + b.montant);
  }
  const out = new Map<string, VideoCost>();
  bd.perAssignment.forEach((pa, i) => {
    const bonus = bonusOf.get(pa.assignmentId) ?? 0;
    const cost =
      (totalPoids > 0 ? (base * poids[i]) / totalPoids : n > 0 ? base / n : 0) +
      bonus;
    out.set(pa.assignmentId, {
      cost,
      fixed: pa.fixed,
      cpm: pa.cpm,
      ...(bonus > 0 ? { bonus } : {}),
    });
  });
  return out;
}

/**
 * Paie PRICING (live) d'un (créateur, projet, mois) — SOURCE UNIQUE consommée
 * par la lecture (getMyPayments/listPayments) ET le gel au paiement. FIXE/CPM :
 * assignments publiés/payés à pricingSnapshot dont le mois de publication =
 * `period`. BONUS CASH : Σ des bonusUnlocks CASH PERSISTÉS dont
 * `attributionPeriod === period` (Guard B — JAMAIS ré-évalué live ; le $
 * d'une période vient uniquement des unlocks persistés). Guard B (legacy) :
 * exclut les assignments déjà couverts par une lineItem legacy.
 *
 * `periodKeyOf` — comment un instant est ramené à un mois. Défaut `periodOf`
 * (UTC), qui est la période de PAIE et la seule valeur PERSISTÉE : tous les
 * appels de la paie gardent donc EXACTEMENT le comportement d'avant. Le seul
 * appelant qui l'écrase est la carte Rentabilité (convex/profitability.ts), qui
 * lit un mois CALENDAIRE Europe/Paris — il faut alors que la fenêtre du coût soit
 * la même que celle du revenu Whop et des vues, sinon une vidéo publiée le 1er à
 * 00:03 Paris se retrouve avec ses vues d'un côté et son coût de l'autre.
 * ⚠️ NE JAMAIS passer autre chose que `periodOf` depuis un chemin qui ÉCRIT
 * (accrual, gel au paiement) : la clé y sert de jointure avec `payments.period`.
 */
/**
 * Le bonus par vidéo de cette vidéo peut-il ENCORE monter ? Grille au barème,
 * un palier au-dessus de ses vues, et sa fenêtre de paie pas close. Cf
 * `PricingBreakdown.videoBonusStillOpen`.
 */
function videoBonusCanStillRise(
  grid: VideoBonusGrid | null,
  bonusTierViews: number,
  payBaseCutoffAt: number | null,
  now: number,
): boolean {
  if (!grid || payBaseCutoffAt === null || payBaseCutoffAt <= now) return false;
  return evaluateVideoBonus(bonusTierViews, grid).nextTier !== null;
}

export async function computeLivePricingBreakdown(
  ctx: QueryCtx | MutationCtx,
  projectId: Id<"projects">,
  creatorId: Id<"creators">,
  period: string,
  legacyAssignmentIds: Set<string>,
  periodKeyOf: (ts: number) => string = periodOf,
  /** Cache de vues d'UNE query — cf AssignmentViewsCache. */
  viewsCache?: AssignmentViewsCache,
  /**
   * Lectures par créatrice partagées par TOUTES ses périodes (cf
   * CreatorPayrollSources). Absent = on relit, comme avant.
   */
  sources?: CreatorPayrollSources,
  /**
   * FIN DE LA PÉRIODE (ms) — sert UNIQUEMENT au seuil de vues du fixe, et n'est
   * lue que si un barème de la période en porte un. Absente ⇒ le seuil retombe
   * sur l'assiette du CPM, c'est-à-dire le comportement d'avant la condition.
   */
  periodEndMs?: number,
  /**
   * ASSIETTE DÉJÀ PAYÉE d'une vidéo, prise dans la row gelée (null = pas encore
   * réglée, calcul live comme avant). Fournie, elle remplace les vues du jour :
   * le coût ET les vues facturées de cette vidéo cessent de bouger, puisque les
   * deux sortent du même calcul. Cf convex/settledCycles pour le « pourquoi », et
   * convex/profitability pour le seul appelant qui s'en sert — l'écran Paiements,
   * lui, relit la row gelée en entier et ne passe jamais par ici.
   */
  settledViewsOf?: (a: Doc<"assignments">) => number | null,
  /**
   * BONUS PAR VIDÉO DÉJÀ PAYÉ, pris dans les rows gelées — `null` = cycle de la
   * vidéo pas encore payé (calcul live). Même raison que `settledViewsOf` : une
   * vidéo réglée ne doit plus ajouter de bonus au mois de sa publication. Ici on
   * reprend le MONTANT (`paid`, Σ de ses lignes `video_bonus`, 0 si aucune) : un
   * bonus par vidéo n'a pas de budget de groupe à re-répartir, il appartient à
   * sa seule vidéo.
   *
   * `open` — son bonus peut encore donner lieu à un COMPLÉMENT au cycle suivant
   * (cf convex/videoBonusCarry) : le coût de la vidéo est alors ce qu'elle vaut
   * aujourd'hui, `max(payé, live)` — ce qui sera versé, compté UNE fois, sur SA
   * vidéo et dans le mois de SA publication, jamais une seconde fois ailleurs.
   * `payBaseCutoffAt` : la fin de la fenêtre de paie de la vidéo, qui en décide.
   */
  settledVideoBonusOf?: (
    a: Doc<"assignments">,
    payBaseCutoffAt: number | null,
  ) => { paid: number; open: boolean } | null,
  /**
   * ÉCRANS D'ANALYSE SEULEMENT — le projet (sa devise de paie et ses taux) vers
   * lequel ramener chaque montant. Absent ⇒ aucune conversion, et c'est le seul
   * cas autorisé sur un chemin de PAIE : un dû se paie dans sa devise. Cf
   * assembleBreakdown.
   */
  toReference?: PayFxProject,
): Promise<PricingBreakdown> {
  const allAssignments =
    sources?.assignments ??
    (
      await ctx.db
        .query("assignments")
        .withIndex("by_creator", (q) => q.eq("creatorId", creatorId))
        .collect()
    ).filter((a) => a.projectId === projectId);
  const assignments = allAssignments.filter(
    (a) =>
      a.projectId === projectId &&
      a.pricingSnapshot !== undefined &&
      (a.status === "published" || a.status === "paid") &&
      periodKeyOf(assignmentPublishedAt(a)) === period &&
      !legacyAssignmentIds.has(a._id),
  );
  // Le seuil coûte une lecture indexée PAR PUBLICATION : on ne la paie que si un
  // barème de la période en porte un. Aucun des barèmes existants n'en a, donc
  // aucune lecture de plus pour eux.
  const seuilPresent =
    periodEndMs !== undefined &&
    assignments.some((a) => (a.pricingSnapshot?.seuilVuesFixe ?? 0) > 0);
  const items: PayoutItem[] = [];
  let unmeasuredPayablePosts = 0;
  let blockedMissions = 0;
  /** Combien de vidéos retenues ont vu leur assiette figée par un règlement. */
  let settledCount = 0;
  let videoBonusStillOpen = 0;
  const grids = await loadVideoBonusGrids(
    ctx,
    projectId,
    assignments,
    sources?.videoBonusGrids,
  );
  const videoBonuses: PricingBreakdown["videoBonuses"] = [];
  for (const a of assignments) {
    const {
      payableViews,
      bonusTierViews,
      hasPayablePost,
      payBlocks,
      payBaseFrozen,
      payBaseCutoffAt,
      unmeasuredPayablePosts: nonMesures,
    } = await assignmentViewsAndMetrics(ctx, a, Date.now(), viewsCache);
    // Un post fautif : la vidéo n'est pas payée, et on le compte pour le dire.
    if (payBlocks.length > 0) blockedMissions += 1;
    // Vidéo ENTIÈREMENT warmup → exclue (ni fixe compté, ni CPM). Partiellement
    // warmup → CPM sur les seules vues payables ; compte une fois pour le fixe.
    if (!hasPayablePost) continue;
    // Comptées seulement sur les vidéos RETENUES pour la paie : signaler une
    // vidéo warmup non mesurée n'aurait aucun sens, elle n'est pas payée.
    unmeasuredPayablePosts += nonMesures;
    // Vidéo d'un cycle déjà payé : l'assiette sur laquelle le chèque a été fait.
    // `null` (cycle ouvert, ou ligne CPM absente) ⇒ on garde le live, on ne
    // fabrique pas de zéro.
    const settledViews = settledViewsOf?.(a) ?? null;
    // DEUX façons de ne plus bouger, et le cadenas a besoin des deux : réglée
    // (assiette reprise du grand livre) OU hors fenêtre (assiette figée par
    // J+30 / spark ad). Ne compter que la première laissait le cadenas
    // inatteignable : sur la prod du 22/09/2026, 14 vidéos payées d'un cycle
    // sans ligne CPM chiffrée — toutes hors fenêtre depuis des semaines, donc
    // parfaitement immobiles — suffisaient à tenir juillet ET août ouverts pour
    // toujours.
    const settledBonus = settledVideoBonusOf?.(a, payBaseCutoffAt) ?? null;
    // Un bonus encore OUVERT (complément possible) sur une vidéo dont les vues
    // bougent encore : la période n'est pas figée, même réglée au fixe et au CPM.
    const bonusEncoreOuvert = settledBonus?.open === true && !payBaseFrozen;
    if ((settledViews !== null || payBaseFrozen) && !bonusEncoreOuvert) settledCount += 1;
    items.push({
      assignmentId: a._id,
      snapshot: a.pricingSnapshot!,
      totalViews: settledViews ?? payableViews,
      ...(nonMesures > 0 ? { viewsUnmeasured: true } : {}),
      // Vidéo en plus : le fixe seulement en remplacement (option B, A6).
      ...(a.initiative === "creator" ? { extra: true } : {}),
      ...(seuilPresent
        ? {
            periodViews: await payableViewsAsOf(ctx, a, periodEndMs!, viewsCache),
          }
        : {}),
    });
    const live = videoBonusAmount(
      grids.get(a.pricingSnapshot!.pricingId) ?? null,
      bonusTierViews,
    );
    const montant = videoBonusCostOf(live, settledBonus);
    if (montant > 0) {
      videoBonuses.push({ assignmentId: a._id, views: bonusTierViews, montant });
    }
    if (
      videoBonusCanStillRise(
        grids.get(a.pricingSnapshot!.pricingId) ?? null,
        bonusTierViews,
        payBaseCutoffAt,
        Date.now(),
      )
    ) {
      videoBonusStillOpen += 1;
    }
  }
  const allUnlocks =
    sources?.bonusUnlocks ??
    (
      await ctx.db
        .query("bonusUnlocks")
        .withIndex("by_creator", (q) => q.eq("creatorId", creatorId))
        .collect()
    ).filter((u) => u.projectId === projectId);
  const cashUnlocks = allUnlocks.filter(
    (u) =>
      u.projectId === projectId &&
      u.rewardType === "cash" &&
      u.attributionPeriod === period,
  );
  // PRIMES DE DÉFI — fenêtrées sur `attributionPeriod`, comme les paliers.
  const challengeWins = await challengeCashWins(
    ctx,
    projectId,
    creatorId,
    (w) => w.attributionPeriod === period,
    sources,
  );
  return {
    ...assembleBreakdown({
      items,
      videoBonuses,
      cashUnlocks,
      challengeWins,
      unmeasuredPayablePosts,
      blockedMissions,
      videoBonusStillOpen,
      projectPayCurrency: await projectPayCurrencyOf(ctx, projectId, sources),
      toReference,
    }),
    ...(settledViewsOf === undefined
      ? {}
      : { allSettled: items.length > 0 && settledCount === items.length }),
  };
}

/**
 * Paie PRICING (live) d'un (créateur, projet) pour UN CYCLE J+30 GLISSANT.
 * IDENTIQUE à computeLivePricingBreakdown mais le fenêtrage est PERSO au créateur
 * (cycleIndexOf(firstPostAt, …)) au lieu du mois calendaire. Le MONTANT est
 * inchangé : MÊME moteur `computeMonthlyPayout` (fixe/CPM, cap 150$/vidéo) — seul
 * le prédicat de fenêtre change. FIXE/CPM : assignments publiés/payés à
 * pricingSnapshot dont le CYCLE de publication = `cycleIndex`. BONUS CASH : unlocks
 * cash dont le CYCLE de déblocage (unlockedAt) = `cycleIndex` (≠ attributionPeriod
 * calendaire, obsolète sous cycles). Exclut les assignments couverts par une
 * lineItem legacy (Guard B).
 */
export async function computeCyclePricingBreakdown(
  ctx: QueryCtx | MutationCtx,
  projectId: Id<"projects">,
  creatorId: Id<"creators">,
  firstPostAt: number,
  cycleIndex: number,
  legacyAssignmentIds: Set<string>,
  /** Cache de vues d'UNE query — cf AssignmentViewsCache. */
  viewsCache?: AssignmentViewsCache,
  /**
   * Lectures par créatrice partagées par TOUS ses cycles (cf
   * CreatorPayrollSources). Absent = on relit, comme avant.
   */
  sources?: CreatorPayrollSources,
  /**
   * Les rows `payments` de la créatrice (TOUTES, payées ou non) — ce qui permet
   * de porter les COMPLÉMENTS de bonus par vidéo (cf convex/videoBonusCarry) :
   *  - une vidéo d'un cycle PAYÉ dont le bonus a monté depuis voit l'écart
   *    porté ici, si ce cycle est le premier non payé qui suit le sien ;
   *  - une vidéo DE ce cycle ne touche que ce qui ne lui a pas déjà été versé
   *    ailleurs (0 dans le cas normal, le gel ne s'écrit qu'au paiement).
   * Absent = aucun report, comportement d'avant à l'identique. La paie
   * (`cyclePaymentsForCreator`, `markCyclePaid`) le passe TOUJOURS.
   */
  paymentRows?: readonly (CarryRow & {
    lineItems: readonly { assignmentId?: string; kind: string; amount: number }[];
  })[],
): Promise<PricingBreakdown> {
  const allAssignments =
    sources?.assignments ??
    (
      await ctx.db
        .query("assignments")
        .withIndex("by_creator", (q) => q.eq("creatorId", creatorId))
        .collect()
    ).filter((a) => a.projectId === projectId);
  const assignments = allAssignments.filter(
    (a) =>
      a.projectId === projectId &&
      a.pricingSnapshot !== undefined &&
      (a.status === "published" || a.status === "paid") &&
      cycleIndexOf(firstPostAt, assignmentPublishedAt(a)) === cycleIndex &&
      !legacyAssignmentIds.has(a._id),
  );
  const items: PayoutItem[] = [];
  let unmeasuredPayablePosts = 0;
  let blockedMissions = 0;
  // FIN DU CYCLE — la borne du seuil de vues. Elle est connue ici sans rien
  // demander à l'appelant : un cycle EST une fenêtre. Lecture payée seulement si
  // un barème du cycle porte une condition.
  const cycleEnd = cycleWindow(firstPostAt, cycleIndex).cycleEnd;
  const seuilPresent = assignments.some(
    (a) => (a.pricingSnapshot?.seuilVuesFixe ?? 0) > 0,
  );
  const grids = await loadVideoBonusGrids(
    ctx,
    projectId,
    assignments,
    sources?.videoBonusGrids,
  );
  const videoBonuses: Parameters<typeof assembleBreakdown>[0]["videoBonuses"] = [];
  const ledger =
    paymentRows === undefined ? null : videoBonusLedger(firstPostAt, paymentRows);
  const now = Date.now();
  let videoBonusStillOpen = 0;
  for (const a of assignments) {
    const {
      payableViews,
      bonusTierViews,
      hasPayablePost,
      payBlocks,
      payBaseCutoffAt,
      unmeasuredPayablePosts: nonMesures,
    } = await assignmentViewsAndMetrics(ctx, a, now, viewsCache);
    // Un post fautif : la vidéo n'est pas payée, et on le compte pour le dire.
    if (payBlocks.length > 0) blockedMissions += 1;
    // Vidéo ENTIÈREMENT warmup → exclue (ni fixe compté, ni CPM). Partiellement
    // warmup → CPM sur les seules vues payables ; compte une fois pour le fixe.
    if (!hasPayablePost) continue;
    // Comptées seulement sur les vidéos RETENUES pour la paie : signaler une
    // vidéo warmup non mesurée n'aurait aucun sens, elle n'est pas payée.
    unmeasuredPayablePosts += nonMesures;
    items.push({
      assignmentId: a._id,
      snapshot: a.pricingSnapshot!,
      totalViews: payableViews,
      ...(nonMesures > 0 ? { viewsUnmeasured: true } : {}),
      // Vidéo en plus : le fixe seulement en remplacement (option B, A6).
      ...(a.initiative === "creator" ? { extra: true } : {}),
      ...(seuilPresent
        ? { periodViews: await payableViewsAsOf(ctx, a, cycleEnd, viewsCache) }
        : {}),
    });
    // BONUS PAR VIDÉO — même assiette que les paliers (promo rémunérée), grille
    // du barème lue en direct. La vidéo le porte dans le cycle de SA publication,
    // moins ce qui lui aurait déjà été versé ailleurs (0 sauf cycle annulé après
    // le paiement d'un complément : on ne paie pas deux fois les mêmes 40 €).
    const grid = grids.get(a.pricingSnapshot!.pricingId) ?? null;
    const montant = videoBonusComplement(grid, bonusTierViews, ledger?.paidOf(a._id) ?? 0);
    if (montant > 0) {
      videoBonuses.push({ assignmentId: a._id, views: bonusTierViews, montant });
    }
    if (videoBonusCanStillRise(grid, bonusTierViews, payBaseCutoffAt, now)) {
      videoBonusStillOpen += 1;
    }
  }
  // ─── COMPLÉMENTS REPORTÉS — vidéos de cycles déjà payés ───────────────────
  // Une vidéo dont le cycle est payé n'y revient jamais (la row est gelée) : ce
  // qu'elle a gagné de bonus APRÈS ce paiement est porté par le premier cycle
  // non payé qui suit le sien. On ne relève ses vues que si c'est CE cycle, et
  // si sa fenêtre de paie n'a pas été soldée par un paiement plus tardif.
  if (ledger !== null && ledger.anyPaid) {
    const legacyAilleurs = new Set(
      paymentRows!.flatMap((r) =>
        r.lineItems.flatMap((li) =>
          (li.kind === "base" || li.kind === "bonus") && li.assignmentId !== undefined
            ? [li.assignmentId]
            : [],
        ),
      ),
    );
    const candidates = allAssignments.filter(
      (a) =>
        a.projectId === projectId &&
        a.pricingSnapshot !== undefined &&
        (a.status === "published" || a.status === "paid") &&
        !legacyAilleurs.has(a._id) &&
        videoBonusCarrier(ledger, cycleIndexOf(firstPostAt, assignmentPublishedAt(a))) ===
          cycleIndex,
    );
    const carriedGrids = await loadVideoBonusGrids(ctx, projectId, candidates, grids);
    for (const a of candidates) {
      const grid = carriedGrids.get(a.pricingSnapshot!.pricingId) ?? null;
      if (!grid) continue;
      const home = cycleIndexOf(firstPostAt, assignmentPublishedAt(a));
      if (videoBonusIsSettled(ledger, home, await payBaseCutoffOf(ctx, a, viewsCache))) {
        continue;
      }
      const { bonusTierViews, hasPayablePost } = await assignmentViewsAndMetrics(
        ctx,
        a,
        now,
        viewsCache,
      );
      if (!hasPayablePost) continue;
      const montant = videoBonusComplement(grid, bonusTierViews, ledger.paidOf(a._id));
      if (montant > 0) {
        videoBonuses.push({
          assignmentId: a._id,
          views: bonusTierViews,
          montant,
          carriedOver: true,
          ...(a.pricingSnapshot!.currency !== undefined
            ? { snapshotCurrency: a.pricingSnapshot!.currency }
            : {}),
        });
      }
    }
  }
  const allUnlocks =
    sources?.bonusUnlocks ??
    (
      await ctx.db
        .query("bonusUnlocks")
        .withIndex("by_creator", (q) => q.eq("creatorId", creatorId))
        .collect()
    ).filter((u) => u.projectId === projectId);
  const cashUnlocks = allUnlocks.filter(
    (u) =>
      u.projectId === projectId &&
      u.rewardType === "cash" &&
      cycleIndexOf(firstPostAt, u.unlockedAt) === cycleIndex,
  );
  // PRIMES DE DÉFI — fenêtrées sur le CYCLE de la VICTOIRE (`wonAt`), comme les
  // paliers le sont sur `unlockedAt`. La prime est due au moment où la victoire
  // est actée, pas à la deadline du défi : un défi qui court à cheval sur deux
  // cycles paie dans celui où la barre a été franchie, et une prime ne se perd
  // pas parce qu'un cycle s'est clos entre-temps.
  const challengeWins = await challengeCashWins(
    ctx,
    projectId,
    creatorId,
    (w) => cycleIndexOf(firstPostAt, w.wonAt) === cycleIndex,
    sources,
  );
  // Chemin de PAIE : jamais de conversion, le cycle dit sa devise.
  return assembleBreakdown({
    items,
    videoBonuses,
    cashUnlocks,
    challengeWins,
    unmeasuredPayablePosts,
    blockedMissions,
    videoBonusStillOpen,
    projectPayCurrency: await projectPayCurrencyOf(ctx, projectId, sources),
  });
}

/**
 * Charge un pricing ACTIF du projet et FIGE son snapshot (Guard A — posé une
 * seule fois à l'attribution, immuable ensuite). Utilisé par assignFormat /
 * assignScriptCampaign.
 */
export async function buildPricingSnapshot(
  ctx: QueryCtx | MutationCtx,
  projectId: Id<"projects">,
  pricingId: Id<"pricings">,
): Promise<PricingSnapshot> {
  const pricing = await ctx.db.get(pricingId);
  if (!pricing || pricing.projectId !== projectId) {
    throw err(ERR.PRICING_NOT_IN_PROJECT, "Pricing introuvable dans le projet.");
  }
  if (pricing.status !== "active") {
    throw err(ERR.PRICING_ARCHIVED, "Pricing archivé : réactive-le pour l'attribuer.");
  }
  const currency = normalizeCurrency(pricing.currency);
  return {
    pricingId: pricing._id,
    // La devise PROPRE du barème, jamais celle résolue du projet : un barème
    // d'avant (sans devise) doit continuer à produire des snapshots sans
    // devise, sinon ses vidéos se scinderaient en deux groupes de paie — deux
    // budgets fixes pour un seul contrat (cf payoutGroupKey).
    ...(currency !== null ? { currency } : {}),
    montantFixe: pricing.montantFixe,
    nbVideosCible: pricing.nbVideosCible,
    tauxCPM: pricing.tauxCPM,
    // FIGÉ comme le reste : changer la condition d'un barème ne réécrit aucune
    // vidéo déjà assignée (même règle que montantFixe et tauxCPM).
    ...(pricing.seuilVuesFixe !== undefined && pricing.seuilVuesFixe > 0
      ? { seuilVuesFixe: pricing.seuilVuesFixe }
      : {}),
    // Le minimum par vidéo aussi : c'est une condition du contrat de la vidéo.
    // Absent du snapshot quand le barème n'en a pas ⇒ snapshots identiques à
    // ceux d'avant, aucun groupe de paie scindé.
    ...(pricing.minVuesParVideo !== undefined && pricing.minVuesParVideo > 0
      ? { minVuesParVideo: pricing.minVuesParVideo }
      : {}),
    // legacy v1 sur le snapshot (ignorés par le moteur v2) — défaut 0.
    seuilBonusVues: pricing.seuilBonusVues ?? 0,
    montantBonus: pricing.montantBonus ?? 0,
  };
}

/**
 * Le snapshot d'un barème POUR UNE CRÉATRICE — celui que toute attribution doit
 * prendre. Il ajoute la garde « une devise par créatrice » : le barème doit être
 * dans sa devise (ou sa fiche vierge, et elle la prend). Cf convex/creatorPayCurrency.
 */
export async function buildPricingSnapshotFor(
  ctx: MutationCtx,
  projectId: Id<"projects">,
  pricingId: Id<"pricings">,
  creator: Doc<"creators">,
): Promise<PricingSnapshot> {
  const snapshot = await buildPricingSnapshot(ctx, projectId, pricingId);
  const project = await ctx.db.get(projectId);
  if (project) {
    await ensureCreatorPayCurrency(
      ctx,
      creator,
      project,
      resolvePayCurrency(snapshot.currency, project.payCurrency),
    );
  }
  return snapshot;
}

// ─── CRUD admin (scopé projet) ───────────────────────────────────────────────

export type PricingInput = {
  name: string;
  /** Devise du barème (code ISO). Absente ⇒ celle du projet. */
  currency?: string;
  montantFixe: number;
  nbVideosCible: number;
  tauxCPM: number;
  /** Seuil de vues conditionnant le fixe. 0 = aucune condition. */
  seuilVuesFixe?: number;
  /** Minimum de vues par vidéo pour toucher le fixe. 0 = aucun. */
  minVuesParVideo?: number;
  bonusTiers?: BonusTier[];
  bonusTemplateId?: Id<"bonusTemplates"> | null;
  /** Grille de bonus PAR VIDÉO. `null` = la retirer ; absente = ne pas y toucher. */
  videoBonus?: VideoBonusGrid | null;
  videoBonusTemplateId?: Id<"bonusTemplates"> | null;
};

/**
 * Normalise la PROVENANCE de l'échelle pour l'écriture, en distinguant trois
 * intentions que la spread écraserait en une seule :
 *   - clé absente      → ne pas toucher au champ (patch partiel) ;
 *   - clé à `null`     → couper le lien au modèle (patch avec `undefined`, ce
 *                        qui SUPPRIME le champ côté Convex) ;
 *   - clé renseignée   → poser le lien.
 * Sans cette distinction, une simple modification de nom effacerait la
 * provenance, et l'écran cesserait de signaler qu'une échelle a divergé.
 */
function pricingWriteFields(args: PricingInput) {
  const { bonusTemplateId, videoBonus, videoBonusTemplateId, ...rest } = args;
  // Même règle à trois états pour les trois champs optionnels : absent → ne pas
  // toucher, `null` → effacer (patch avec `undefined`), valeur → poser.
  return {
    ...rest,
    ...("bonusTemplateId" in args ? { bonusTemplateId: bonusTemplateId ?? undefined } : {}),
    ...("videoBonus" in args ? { videoBonus: videoBonus ?? undefined } : {}),
    ...("videoBonusTemplateId" in args
      ? { videoBonusTemplateId: videoBonusTemplateId ?? undefined }
      : {}),
  };
}

function validatePricingFields(args: PricingInput): PricingInput {
  const name = args.name.trim();
  if (name.length === 0) throw err(ERR.PRICING_NAME_REQUIRED, "Le nom du pricing est requis.");
  if (!Number.isInteger(args.nbVideosCible) || args.nbVideosCible < 1) {
    throw err(ERR.PRICING_TARGET_VIDEOS_INVALID, "nbVideosCible doit être un entier ≥ 1.");
  }
  for (const [label, val] of [
    ["montantFixe", args.montantFixe],
    ["tauxCPM", args.tauxCPM],
  ] as const) {
    if (!Number.isFinite(val) || val < 0) {
      throw err(ERR.PRICING_FIELD_INVALID, `${label} doit être un nombre ≥ 0.`, { label });
    }
  }
  // SEUIL DE VUES DU FIXE — entier ≥ 0, et 0 vaut « aucune condition ». On
  // NORMALISE le 0 en `undefined` pour qu'un barème sans condition ne porte pas
  // un champ à zéro : `seuilVuesFixe: 0` et l'absence doivent être le même état
  // en base, sinon la clé de regroupement du moteur les distinguerait un jour.
  if (args.seuilVuesFixe !== undefined) {
    if (!Number.isFinite(args.seuilVuesFixe) || args.seuilVuesFixe < 0) {
      throw err(ERR.PRICING_VIEW_THRESHOLD_INVALID, "seuilVuesFixe doit être un nombre ≥ 0.");
    }
    if (args.seuilVuesFixe > 0 && args.montantFixe <= 0) {
      throw new ConvexError(
        "Un seuil de vues ne conditionne que le FIXE : ce barème n'en a pas. " +
          "Renseigne un montant fixe, ou laisse le seuil vide.",
      );
    }
  }
  // MINIMUM DE VUES PAR VIDÉO — mêmes règles que le seuil du mois : entier ≥ 0,
  // 0 normalisé en absence, et refusé sur un barème sans fixe (il ne
  // conditionnerait rien).
  if (args.minVuesParVideo !== undefined) {
    if (!Number.isFinite(args.minVuesParVideo) || args.minVuesParVideo < 0) {
      throw err(
        ERR.PRICING_VIEW_THRESHOLD_INVALID,
        "minVuesParVideo doit être un nombre ≥ 0.",
      );
    }
    if (args.minVuesParVideo > 0 && args.montantFixe <= 0) {
      throw new ConvexError(
        "Le minimum de vues par vidéo ne conditionne que le FIXE : ce barème n'en a pas. " +
          "Renseigne un montant fixe, ou désactive le minimum.",
      );
    }
  }
  validateBonusTiers(args.bonusTiers ?? []);
  const videoBonus =
    args.videoBonus === undefined || args.videoBonus === null
      ? args.videoBonus
      : normalizeVideoBonus(args.videoBonus);
  return {
    ...args,
    ...("videoBonus" in args ? { videoBonus } : {}),
    name,
    seuilVuesFixe:
      args.seuilVuesFixe !== undefined && args.seuilVuesFixe > 0
        ? Math.round(args.seuilVuesFixe)
        : undefined,
    minVuesParVideo:
      args.minVuesParVideo !== undefined && args.minVuesParVideo > 0
        ? Math.round(args.minVuesParVideo)
        : undefined,
  };
}

/**
 * Validation d'une ÉCHELLE de paliers. Partagée par les barèmes et par les
 * MODÈLES d'échelle : un modèle est destiné à être recopié dans un barème, donc
 * il doit passer exactement les mêmes contrôles à la saisie — sinon on stocke
 * dans la bibliothèque une échelle que le barème refusera plus tard.
 */
function validateBonusTiers(tiers: BonusTier[]): void {
  for (const t of tiers) {
    if (!Number.isFinite(t.seuilVues) || t.seuilVues < 0) {
      throw err(ERR.TIER_THRESHOLD_INVALID, "Le seuil de vues d'un palier doit être ≥ 0.");
    }
    if (t.rewardType === "cash") {
      if (!Number.isFinite(t.montant ?? NaN) || (t.montant ?? -1) < 0) {
        throw err(ERR.TIER_CASH_INVALID, "Un palier cash exige un montant $ ≥ 0.");
      }
    } else {
      if (!(t.libelle ?? "").trim()) {
        throw err(ERR.TIER_KIND_LABEL_REQUIRED, "Un palier nature exige un libellé (ex. iPhone).");
      }
      // Facultatif, mais s'il est fourni il doit être un vrai montant : un coût
      // négatif ou NaN entrerait tel quel dans le coût complet du moteur.
      if (t.coutReel !== undefined && (!Number.isFinite(t.coutReel) || t.coutReel < 0)) {
        throw err(ERR.TIER_REAL_COST_INVALID, "Le coût réel d'un palier nature doit être ≥ 0.");
      }
    }
    if (t.rewardType === "cash" && t.coutReel !== undefined) {
      throw err(ERR.TIER_REAL_COST_KIND_ONLY, "Le coût réel ne concerne que les paliers nature (le cash porte déjà son montant).");
    }
  }
}

/**
 * Validation + normalisation d'une grille de BONUS PAR VIDÉO. Partagée par le
 * barème et par le modèle « par vidéo », pour la même raison que
 * `validateBonusTiers` : un modèle qui passerait ici mais pas au barème serait
 * une grille piégée.
 *
 * Seuil ≥ 1 vue : un seuil à 0 paierait CHAQUE vidéo publiée, c'est-à-dire un
 * fixe déguisé qui échapperait au budget et au plafond du fixe. Montant > 0 : un
 * palier à 0 ne paie rien et brouille la lecture (surtout non cumulable, où il
 * ferait retomber une vidéo à zéro en franchissant un seuil plus haut). Grille
 * vide ⇒ `null` : « aucun bonus » n'a qu'une forme en base.
 */
function normalizeVideoBonus(grid: VideoBonusGrid): VideoBonusGrid | null {
  if (grid.tiers.length === 0) return null;
  for (const t of grid.tiers) {
    if (
      !Number.isFinite(t.seuilVues) ||
      t.seuilVues < 1 ||
      !Number.isFinite(t.montant) ||
      t.montant <= 0
    ) {
      throw err(
        ERR.VIDEO_BONUS_TIER_INVALID,
        "Un palier de bonus par vidéo exige un seuil d'au moins 1 vue et un montant supérieur à 0.",
      );
    }
  }
  const seuils = grid.tiers.map((t) => Math.round(t.seuilVues));
  if (new Set(seuils).size !== seuils.length) {
    throw err(ERR.TEMPLATE_TIER_DUPLICATE, "Deux paliers ne peuvent pas partager le même seuil.");
  }
  return {
    tiers: grid.tiers
      .map((t) => ({ seuilVues: Math.round(t.seuilVues), montant: round2(t.montant) }))
      .sort((a, b) => a.seuilVues - b.seuilVues),
    cumulative: grid.cumulative,
  };
}

/** Le pricing est-il attribué à au moins un assignment du projet ? */
async function pricingInUse(
  ctx: QueryCtx | MutationCtx,
  projectId: Id<"projects">,
  pricingId: Id<"pricings">,
): Promise<boolean> {
  const assignments = await ctx.db
    .query("assignments")
    .withIndex("by_project", (q) => q.eq("projectId", projectId))
    .collect();
  return assignments.some((a) => a.pricingSnapshot?.pricingId === pricingId);
}

const BONUS_TIER_VALIDATOR = v.object({
  seuilVues: v.number(),
  rewardType: v.union(v.literal("cash"), v.literal("nature")),
  montant: v.optional(v.number()),
  libelle: v.optional(v.string()),
  // NATURE — coût réel pour NOUS. Facultatif : une récompense non chiffrée reste
  // visible (tiret) plutôt que d'être bloquée à la saisie ou comptée à 0.
  coutReel: v.optional(v.number()),
});

const VIDEO_BONUS_VALIDATOR = v.object({
  tiers: v.array(v.object({ seuilVues: v.number(), montant: v.number() })),
  cumulative: v.boolean(),
});

const PRICING_ARGS = {
  name: v.string(),
  // Devise du barème (cf schema). Absente ⇒ celle du projet à la création, et
  // inchangée à la modification.
  currency: v.optional(v.string()),
  montantFixe: v.number(),
  nbVideosCible: v.number(),
  tauxCPM: v.number(),
  seuilVuesFixe: v.optional(v.number()),
  minVuesParVideo: v.optional(v.number()),
  bonusTiers: v.optional(v.array(BONUS_TIER_VALIDATOR)),
  // Provenance de l'échelle — traçabilité seule (cf schema). `null` la coupe
  // explicitement : une échelle repartie de zéro ne doit pas continuer à se
  // comparer à un modèle dont elle ne descend plus.
  bonusTemplateId: v.optional(v.union(v.id("bonusTemplates"), v.null())),
  // Grille de bonus PAR VIDÉO (cf schema). `null` la retire ; absente = inchangée.
  videoBonus: v.optional(v.union(VIDEO_BONUS_VALIDATOR, v.null())),
  videoBonusTemplateId: v.optional(v.union(v.id("bonusTemplates"), v.null())),
};

/**
 * Un DÉFI n'engage de l'argent qu'à sa première vidéo (ou victoire, même
 * annulée). Avant, son barème n'a rien payé : sa devise peut encore se corriger.
 * Sans ça, un défi créé avec la devise du projet par défaut, alors que ses
 * participants sont payés dans une autre, restait bloqué pour de bon : personne
 * ne pouvait s'y inscrire, et rien ne permettait d'en changer le barème.
 */
async function challengeHasMoney(
  ctx: QueryCtx | MutationCtx,
  challengeId: Id<"challenges">,
): Promise<boolean> {
  const video = await ctx.db
    .query("assignments")
    .withIndex("by_challenge", (q) => q.eq("challengeId", challengeId))
    .first();
  if (video !== null) return true;
  const win = await ctx.db
    .query("challengeWins")
    .withIndex("by_challenge", (q) => q.eq("challengeId", challengeId))
    .first();
  return win !== null;
}

/**
 * Le participant d'un défi sur ce barème qui ne pourrait PAS être payé dans
 * `currency` (cf payCurrencyConflict), s'il y en a un. Changer la devise du
 * barème le laisserait dans l'impasse inverse : inscrit, mais refusé à sa
 * première vidéo.
 */
async function challengeParticipantOutOfCurrency(
  ctx: QueryCtx | MutationCtx,
  project: Doc<"projects">,
  pricingId: Id<"pricings">,
  currency: string,
): Promise<{ name: string; creatorCurrency: string; pricingCurrency: string } | null> {
  const challenges = await ctx.db
    .query("challenges")
    .withIndex("by_project", (q) => q.eq("projectId", project._id))
    .collect();
  for (const c of challenges) {
    if (c.pricingId !== pricingId) continue;
    const rows = await ctx.db
      .query("challengeParticipants")
      .withIndex("by_challenge", (q) => q.eq("challengeId", c._id))
      .collect();
    for (const row of rows) {
      const creator = await ctx.db.get(row.creatorId);
      if (!creator) continue;
      const conflict = await payCurrencyConflict(ctx, creator, project, currency);
      if (conflict) return { name: creator.name, ...conflict };
    }
  }
  return null;
}

/**
 * Un barème dont la devise ne peut PLUS changer : une vidéo l'a figé, une
 * créatrice l'a pour grille de paliers (ou l'hérite du défaut projet), un défi
 * qui a déjà une vidéo ou une victoire le porte, ou un palier a été débloqué
 * dessus. Changer sa devise réinterpréterait
 * en euros des montants pensés en dollars — pour ses paliers lus en direct, et
 * pour toutes les vidéos à venir des créatrices déjà payées dans l'autre devise.
 * On crée un nouveau barème à la place (même doctrine que pour le fixe et le CPM).
 */
async function pricingCurrencyLocked(
  ctx: QueryCtx | MutationCtx,
  project: Doc<"projects">,
  pricingId: Id<"pricings">,
): Promise<boolean> {
  if (await pricingInUse(ctx, project._id, pricingId)) return true;
  if (project.defaultBonusPricingId === pricingId) return true;
  const creators = await ctx.db
    .query("creators")
    .withIndex("by_project", (q) => q.eq("projectId", project._id))
    .collect();
  if (creators.some((c) => c.bonusPricingId === pricingId)) return true;
  const unlocks = await ctx.db
    .query("bonusUnlocks")
    .withIndex("by_project", (q) => q.eq("projectId", project._id))
    .collect();
  if (unlocks.some((u) => u.pricingId === pricingId)) return true;
  const challenges = await ctx.db
    .query("challenges")
    .withIndex("by_project", (q) => q.eq("projectId", project._id))
    .collect();
  for (const c of challenges) {
    if (c.pricingId === pricingId && (await challengeHasMoney(ctx, c._id))) return true;
  }
  return false;
}

/**
 * CŒUR de « Nouveau pricing » — partagé par l'écran Barèmes et l'outil MCP
 * `creer_bareme` (convex/mcpBaremesEdition) : une seule règle d'écriture.
 */
export async function createPricingCore(
  ctx: ProjectMutationCtx,
  args: PricingInput,
): Promise<{ pricingId: Id<"pricings"> }> {
  const project = await ctx.db.get(ctx.projectId);
  if (!project) throw err(ERR.PROJECT_NOT_FOUND, "Projet introuvable.");
  // Toujours ÉCRITE à la création, même égale à celle du projet : un barème
  // neuf n'a aucun snapshot d'avant avec qui partager un groupe de paie, et
  // une devise explicite se lit sans détour.
  const currency =
    normalizeCurrency(args.currency) ?? normalizeCurrency(project.payCurrency);
  if (currency !== null) await admitPricingCurrency(ctx, project, currency);
  const fields = pricingWriteFields(validatePricingFields(args));
  const pricingId = await ctx.db.insert("pricings", {
    projectId: ctx.projectId,
    ...fields,
    currency: currency ?? undefined,
    status: "active",
    createdAt: Date.now(),
  });
  return { pricingId };
}

export const createPricing = permissionMutation("pricing.manage")({
  args: PRICING_ARGS,
  handler: async (ctx, args) => createPricingCore(ctx, args),
});

/**
 * CŒUR de la modification d'un barème — partagé par l'écran et l'outil MCP
 * `modifier_bareme`. ⚠️ `seuilVuesFixe` et `minVuesParVideo` absents valent
 * « retirés » (validatePricingFields les normalise) : un appelant qui ne veut
 * changer qu'un terme renvoie les autres tels quels.
 */
export async function updatePricingCore(
  ctx: ProjectMutationCtx,
  id: Id<"pricings">,
  args: PricingInput,
): Promise<{ ok: true }> {
    const pricing = await ctx.db.get(id);
    if (!pricing || pricing.projectId !== ctx.projectId) {
      throw new ConvexError("Pricing introuvable.");
    }
    const project = await ctx.db.get(ctx.projectId);
    if (!project) throw err(ERR.PROJECT_NOT_FOUND, "Projet introuvable.");
    const { currency: wantedRaw, ...rest } = validatePricingFields(args);
    const fields: Partial<Doc<"pricings">> = pricingWriteFields(rest);
    // ─── LA DEVISE NE S'ÉCRIT QUE SI ELLE CHANGE VRAIMENT ──────────────────
    // L'écran envoie toujours une devise. Sur un barème d'avant (sans devise
    // propre), réécrire « usd » dans un projet en dollars ne changerait rien au
    // sens… mais les nouveaux snapshots porteraient « usd » et les anciens
    // rien : deux groupes de paie, donc DEUX budgets fixes pour le même contrat
    // sur un cycle à cheval (cf payoutGroupKey). On compare donc les devises
    // RÉSOLUES, et on ne touche au champ que si elles diffèrent.
    const before = pricingPayCurrency(pricing, project);
    const wanted = normalizeCurrency(wantedRaw) ?? before;
    if (wanted !== null && wanted !== before) {
      if (await pricingCurrencyLocked(ctx, project, id)) {
        throw err(
          ERR.PRICING_CURRENCY_LOCKED,
          "Ce barème est déjà utilisé : sa devise ne change plus. Crée un nouveau barème dans la nouvelle devise.",
        );
      }
      const out = await challengeParticipantOutOfCurrency(ctx, project, id, wanted);
      if (out) {
        throw err(
          ERR.PRICING_CURRENCY_CHALLENGE_PARTICIPANT,
          `${out.name} participe à un défi sur ce barème et il est payé en ${out.creatorCurrency} : ` + // i18n-exempt: repli FR du code ERR_PRICING_CURRENCY_CHALLENGE_PARTICIPANT
            `le barème ne peut pas passer en ${out.pricingCurrency}.`, // i18n-exempt: repli FR du code ERR_PRICING_CURRENCY_CHALLENGE_PARTICIPANT
          { name: out.name, creatorCurrency: out.creatorCurrency, pricingCurrency: out.pricingCurrency },
        );
      }
      // Barème inutilisé (vérifié juste au-dessus) : s'il est le seul du projet,
      // le projet peut changer de devise avec lui.
      await admitPricingCurrency(ctx, project, wanted, id);
      fields.currency = wanted;
    }
    // Snapshot figé sur les assignments → modifier n'affecte QUE les futures
    // attributions (jamais les vidéos déjà attribuées). Les PALIERS, eux, sont
    // lus en direct : les toucher ici change bien la grille des créatrices.
    await ctx.db.patch(id, fields);
    return { ok: true };
}

export const updatePricing = permissionMutation("pricing.manage")({
  args: { id: v.id("pricings"), ...PRICING_ARGS },
  handler: async (ctx, { id, ...args }) => updatePricingCore(ctx, id, args),
});

export const archivePricing = permissionMutation("pricing.manage")({
  args: { id: v.id("pricings"), archived: v.boolean() },
  handler: async (ctx, { id, archived }) => {
    const pricing = await ctx.db.get(id);
    if (!pricing || pricing.projectId !== ctx.projectId) {
      throw new ConvexError("Pricing introuvable.");
    }
    await ctx.db.patch(id, { status: archived ? "archived" : "active" });
    return { ok: true };
  },
});

/** CŒUR de la suppression — partagé par l'écran et le `defaire` de `creer_bareme`. */
export async function deletePricingCore(
  ctx: ProjectMutationCtx,
  id: Id<"pricings">,
): Promise<{ ok: true }> {
    const pricing = await ctx.db.get(id);
    if (!pricing || pricing.projectId !== ctx.projectId) {
      throw new ConvexError("Pricing introuvable.");
    }
    if (await pricingInUse(ctx, ctx.projectId, id)) {
      throw new ConvexError(
        "Ce pricing est attribué à des vidéos — archive-le plutôt que de le supprimer.",
      );
    }
    await ctx.db.delete(id);
    return { ok: true };
}

export const deletePricing = permissionMutation("pricing.manage")({
  args: { id: v.id("pricings") },
  handler: async (ctx, { id }) => deletePricingCore(ctx, id),
});

/** Le barème est-il attribué à au moins une vidéo ? (exporté pour l'outil MCP) */
export const pricingUsedByAssignments = pricingInUse;

/**
 * Devises qu'un barème ferait ADOPTER au projet (premier barème d'un projet
 * neuf, cf admitPricingCurrency). `exceptPricingId` : le barème qu'on modifie.
 * L'écran l'annonce sous le choix de devise.
 */
export const listAdoptablePayCurrencies = permissionQuery("pricing.manage")({
  args: { exceptPricingId: v.optional(v.id("pricings")) },
  handler: async (ctx, { exceptPricingId }) => {
    const project = await ctx.db.get(ctx.projectId);
    if (!project) return [];
    return adoptablePayCurrencies(ctx, project, PAY_CURRENCY_CHOICES, exceptPricingId);
  },
});

/** Pricings du projet (admin). includeArchived=false → actifs seuls. */
/**
 * BARÈMES SÉLECTIONNABLES À L'ASSIGNATION — bloc `assignments.manage`.
 *
 * POURQUOI CETTE QUERY EXISTE. `assignScriptCampaign` EXIGE un `pricingId` : sans
 * barème, on n'assigne pas. Or lister les barèmes vivait sous `pricing.manage`,
 * un bloc que le manager n'a pas — il ne pouvait donc pas accomplir le geste
 * central de son rôle. Masquer le sélecteur n'aurait rien réglé : ça aurait rendu
 * l'échec silencieux au lieu de bruyant.
 *
 * ⚠️ ELLE NE REND QUE `_id` ET `name` — aucun montant, aucun taux, aucun palier.
 * C'est exactement ce que le sélecteur affiche, et c'est plus étroit que la
 * frontière ne l'exige : le manager CHOISIT un barème par son nom, il n'en voit
 * pas les termes, et il ne peut toujours ni en créer, ni en modifier, ni en
 * archiver — tout cela reste sous `pricing.manage`.
 *
 * Actifs seulement : proposer un barème archivé serait offrir une impasse, le
 * serveur le refuse ensuite (`buildPricingSnapshot`).
 */
export const listPricingsForAssignment = permissionQuery("assignments.manage")({
  args: {},
  handler: async (ctx) => {
    const all = await ctx.db
      .query("pricings")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    const project = await ctx.db.get(ctx.projectId);
    return all
      .filter((p) => p.status === "active")
      .sort((a, b) => a.name.localeCompare(b.name))
      // La DEVISE n'est pas un montant : le manager doit pouvoir choisir un
      // barème dans la devise de la créatrice, sans en voir les termes.
      .map((p) => ({
        _id: p._id,
        name: p.name,
        currency: pricingPayCurrency(p, project),
      }));
  },
});

/**
 * EFFECTIFS D'USAGE d'un barème — deux nombres, deux questions différentes :
 *
 *  - `assignmentCount` : vidéos dont le snapshot FIGÉ porte ce pricingId. C'est
 *    ce qui rend une suppression impossible, et l'écran l'affiche comme MOTIF de
 *    désactivation du bouton plutôt que de proposer un geste que le serveur
 *    refusera (`deletePricing`).
 *  - `bonusCreatorCount` : créatrices dont la grille de bonus EFFECTIVE est ce
 *    barème — la sienne en propre, ou par héritage du défaut projet. C'est le
 *    nombre qui compte avant de toucher aux paliers, parce que les paliers sont
 *    lus EN DIRECT (aucun snapshot ne les fige, cf effectiveBonusPricing).
 *
 * Un seul balayage des assignations et un seul des créatrices, hors de toute
 * boucle par barème.
 */
export const listPricings = permissionQuery("pricing.manage")({
  args: { includeArchived: v.optional(v.boolean()) },
  handler: async (ctx, { includeArchived }) => {
    const all = await ctx.db
      .query("pricings")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();

    const assignments = await ctx.db
      .query("assignments")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    const assignmentCounts = new Map<string, number>();
    // Vidéos qu'une grille de bonus PAR VIDÉO toucherait : toutes celles du
    // barème qui ne sont ni annulées ni payées. Approximation ASSUMÉE et
    // annoncée comme telle à l'écran : une vidéo publiée dont le cycle vient
    // d'être payé garde son statut `published`, et ce compte l'inclut.
    const openCounts = new Map<string, number>();
    for (const a of assignments) {
      const id = a.pricingSnapshot?.pricingId;
      if (id) assignmentCounts.set(id, (assignmentCounts.get(id) ?? 0) + 1);
      if (id && a.status !== "paid" && a.status !== "cancelled") {
        openCounts.set(id, (openCounts.get(id) ?? 0) + 1);
      }
    }

    const project = await ctx.db.get(ctx.projectId);
    const defaultBonusId = project?.defaultBonusPricingId ?? null;
    const creators = await ctx.db
      .query("creators")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    const bonusCounts = new Map<string, number>();
    const defaultPricing = defaultBonusId
      ? all.find((p) => p._id === defaultBonusId)
      : undefined;
    const defaultCurrency = defaultPricing
      ? pricingPayCurrency(defaultPricing, project)
      : null;
    for (const c of creators) {
      // Même résolution que effectiveBonusPricing : la grille perso PRIME, sinon
      // le défaut du projet — et le défaut ne vaut que pour les créatrices de
      // SA devise. Les compter autrement ferait mentir l'avertissement affiché
      // avant d'écrire une échelle.
      const id =
        c.bonusPricingId ??
        (defaultCurrency === creatorPayCurrency(c, project) ? defaultBonusId : null);
      if (id) bonusCounts.set(id, (bonusCounts.get(id) ?? 0) + 1);
    }

    // Le reste de ce qui fige une devise (cf pricingCurrencyLocked) : paliers
    // déjà débloqués, et défis qui ont déjà une vidéo ou une victoire. Un
    // balayage chacun ; pour les défis, deux lectures indexées de plus par défi
    // (une poignée par projet).
    const lockedByOther = new Set<string>();
    for (const u of await ctx.db
      .query("bonusUnlocks")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect()) {
      lockedByOther.add(u.pricingId);
    }
    for (const c of await ctx.db
      .query("challenges")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect()) {
      if (lockedByOther.has(c.pricingId)) continue;
      if (await challengeHasMoney(ctx, c._id)) lockedByOther.add(c.pricingId);
    }
    if (defaultBonusId) lockedByOther.add(defaultBonusId);

    const rows = includeArchived
      ? all
      : all.filter((p) => p.status === "active");
    return rows
      .sort((a, b) => a.name.localeCompare(b.name))
      // Champs ÉNUMÉRÉS, jamais `...p` : un spread ferait sortir tout champ
      // ajouté plus tard au document sans que personne l'ait décidé.
      .map((p) => ({
        _id: p._id,
        name: p.name,
        status: p.status,
        createdAt: p.createdAt,
        // RÉSOLUE (la sienne, sinon celle du projet) : l'écran affiche chaque
        // barème dans SA devise, jamais dans celle du projet par défaut.
        currency: pricingPayCurrency(p, project),
        // Peut-on encore la changer ? Non dès qu'un argent en dépend.
        currencyLocked:
          (assignmentCounts.get(p._id) ?? 0) > 0 ||
          (bonusCounts.get(p._id) ?? 0) > 0 ||
          lockedByOther.has(p._id),
        montantFixe: p.montantFixe,
        nbVideosCible: p.nbVideosCible,
        tauxCPM: p.tauxCPM,
        // 0 plutôt qu'`undefined` : l'écran teste `> 0`, et deux formes pour
        // « aucune condition » finiraient par diverger à l'affichage.
        seuilVuesFixe: p.seuilVuesFixe ?? 0,
        // Même convention : 0 = aucun minimum.
        minVuesParVideo: p.minVuesParVideo ?? 0,
        bonusTiers: p.bonusTiers,
        // legacy v1 — `tiersOf` en a besoin pour rendre le seuil unique des
        // barèmes d'avant les paliers.
        seuilBonusVues: p.seuilBonusVues,
        montantBonus: p.montantBonus,
        bonusTemplateId: p.bonusTemplateId,
        videoBonus: p.videoBonus ?? null,
        videoBonusTemplateId: p.videoBonusTemplateId,
        assignmentCount: assignmentCounts.get(p._id) ?? 0,
        openAssignmentCount: openCounts.get(p._id) ?? 0,
        bonusCreatorCount: bonusCounts.get(p._id) ?? 0,
        isDefaultBonus: p._id === defaultBonusId,
      }));
  },
});

/**
 * QUI UTILISE QUEL BARÈME — onglets « En service / Dormants / Jamais servis »,
 * pastilles de créateurs et vue « Par créateur » de l'écran Barèmes.
 *
 * À part de `listPricings` parce que ce dernier sert aussi la fiche créateur,
 * qui n'a que faire de la liste des créateurs de chaque barème. Le calcul vit
 * dans `pricingUsage.ts` (pur, testé) ; ici, seulement les lectures.
 *
 * `Date.now()` fixe la fenêtre des 30 jours au moment du calcul : le résultat
 * reste en cache jusqu'à la prochaine écriture lue (une mission qui bouge),
 * donc un barème peut basculer « dormant » avec quelques heures de retard. Sur
 * un écran qu'on ouvre pour faire le tri, c'est sans conséquence.
 *
 * Le périmètre du lecteur s'applique aux NOMS : un créateur hors périmètre fait
 * vivre un barème (l'usage reste juste) mais n'y est jamais nommé.
 */
export const listPricingUsage = permissionQuery("pricing.manage")({
  args: {},
  handler: async (ctx) => {
    const [pricings, assignments, creators, challenges] = await Promise.all([
      ctx.db
        .query("pricings")
        .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
        .collect(),
      ctx.db
        .query("assignments")
        .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
        .collect(),
      ctx.db
        .query("creators")
        .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
        .collect(),
      ctx.db
        .query("challenges")
        .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
        .collect(),
    ]);
    const scope = await creatorScopeFor(ctx, ctx.userId, ctx.projectId);
    return summarizePricingUsage({
      pricingIds: pricings.map((p) => p._id),
      assignments: assignments.map((a) => ({
        pricingId: a.pricingSnapshot?.pricingId ?? null,
        creatorId: a.creatorId,
        status: a.status,
        day: missionDay(a),
      })),
      creators: creators.map((c) => ({
        _id: c._id,
        name: c.name,
        status: c.status,
        bonusPricingId: c.bonusPricingId ?? null,
      })),
      activeChallenges: challenges
        .filter((c) => c.status === "active")
        .map((c) => ({ name: c.name, pricingId: c.pricingId })),
      now: Date.now(),
      inScope: (id) => isInCreatorScope(scope, id),
    });
  },
});

// ─── Bibliothèque de MODÈLES d'échelle de bonus ──────────────────────────────
//
// Les mêmes six paliers étaient recopiés à la main dans chaque barème. Un modèle
// se saisit une fois et se pique dans n'importe quel barème.
//
// ⚠️ LE MODÈLE NE PAIE JAMAIS. Appliquer un modèle RECOPIE ses paliers dans le
// barème ; c'est le barème qui reste la source de la paie, et la clé
// d'idempotence des unlocks (creatorId, pricingId, seuilVues) ne bouge pas d'un
// pouce. Deux conséquences assumées :
//   - modifier un modèle ne change RIEN tant qu'on ne le réapplique pas ;
//   - supprimer un modèle ne peut coûter aucun dollar à personne.
// C'est le prix payé pour ne pas toucher à la table qui décide qui a débloqué
// quel bonus.

export const listBonusTemplates = permissionQuery("pricing.manage")({
  args: {},
  handler: async (ctx) => {
    const rows = await ctx.db
      .query("bonusTemplates")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    return rows.sort((a, b) => a.name.localeCompare(b.name));
  },
});

const TEMPLATE_KIND_VALIDATOR = v.union(v.literal("cumulative"), v.literal("per_video"));

const TEMPLATE_ARGS = {
  name: v.string(),
  tiers: v.array(BONUS_TIER_VALIDATOR),
  // Absent ⇒ "cumulative" (le seul type d'avant). Figé à la création.
  kind: v.optional(TEMPLATE_KIND_VALIDATOR),
  // "per_video" uniquement : les paliers franchis s'additionnent-ils ?
  cumulative: v.optional(v.boolean()),
};

type TemplateKind = "cumulative" | "per_video";

/** Type d'un modèle stocké — absent = "cumulative" (tous les modèles d'avant). */
export function templateKindOf(t: { kind?: TemplateKind }): TemplateKind {
  return t.kind ?? "cumulative";
}

/** Grille par vidéo portée par un modèle "per_video" (ses paliers sont cash). */
function videoBonusOfTemplate(t: {
  tiers: BonusTier[];
  cumulative?: boolean;
}): VideoBonusGrid {
  return {
    tiers: t.tiers.map((x) => ({ seuilVues: x.seuilVues, montant: x.montant ?? 0 })),
    cumulative: t.cumulative === true,
  };
}

function validateTemplate(args: {
  name: string;
  tiers: BonusTier[];
  kind?: TemplateKind;
  cumulative?: boolean;
}) {
  const name = args.name.trim();
  if (name.length === 0) throw err(ERR.TEMPLATE_NAME_REQUIRED, "Le nom du modèle est requis.");
  if (args.tiers.length === 0) {
    throw err(ERR.TEMPLATE_NEEDS_TIER, "Un modèle sans palier n'a rien à recopier.");
  }
  const kind = args.kind ?? "cumulative";
  if (kind === "per_video") {
    // Un modèle par vidéo se recopie dans pricings.videoBonus : il passe
    // exactement la validation de ce champ, et rien d'autre.
    if (args.tiers.some((t) => t.rewardType !== "cash" || t.coutReel !== undefined || t.libelle !== undefined)) {
      throw err(ERR.VIDEO_BONUS_CASH_ONLY, "Le bonus par vidéo se paie uniquement en cash.");
    }
    const grid = normalizeVideoBonus(
      videoBonusOfTemplate({ tiers: args.tiers, cumulative: args.cumulative }),
    )!;
    return {
      name,
      kind,
      cumulative: grid.cumulative,
      tiers: grid.tiers.map((t) => ({
        seuilVues: t.seuilVues,
        rewardType: "cash" as const,
        montant: t.montant,
      })),
    };
  }
  // Mêmes contrôles qu'un barème : un modèle qui ne passerait pas la validation
  // d'un pricing serait une échelle piégée, refusée seulement à l'application.
  validateBonusTiers(args.tiers);
  const seuils = args.tiers.map((t) => t.seuilVues);
  if (new Set(seuils).size !== seuils.length) {
    throw err(ERR.TEMPLATE_TIER_DUPLICATE, "Deux paliers ne peuvent pas partager le même seuil.");
  }
  // Trié à l'écriture : une échelle se lit de bas en haut, et le tri retire une
  // source de fausse divergence entre deux modèles identiques mal saisis.
  // `kind` n'est posé que s'il a été demandé : un modèle cumulatif créé comme
  // avant reste un document identique à ceux d'avant.
  return {
    name,
    ...(args.kind ? { kind } : {}),
    tiers: [...args.tiers].sort((a, b) => a.seuilVues - b.seuilVues),
  };
}

export const createBonusTemplate = permissionMutation("pricing.manage")({
  args: TEMPLATE_ARGS,
  handler: async (ctx, args) => {
    const fields = validateTemplate(args);
    const templateId = await ctx.db.insert("bonusTemplates", {
      projectId: ctx.projectId,
      ...fields,
      createdAt: Date.now(),
    });
    return { templateId };
  },
});

export const updateBonusTemplate = permissionMutation("pricing.manage")({
  args: { id: v.id("bonusTemplates"), ...TEMPLATE_ARGS },
  handler: async (ctx, { id, ...args }) => {
    const tpl = await ctx.db.get(id);
    if (!tpl || tpl.projectId !== ctx.projectId) {
      throw new ConvexError("Modèle introuvable.");
    }
    // Le TYPE ne se convertit pas : les deux types se recopient dans deux champs
    // différents du barème, et un modèle converti laisserait ses barèmes avec
    // une provenance qui ne désigne plus la même chose.
    const kind = templateKindOf(tpl);
    if (args.kind !== undefined && args.kind !== kind) {
      throw err(ERR.TEMPLATE_KIND_LOCKED, "Le type d'un modèle ne se change pas : crée un nouveau modèle.");
    }
    // Aucune propagation ici, volontairement : la réapplication est un geste
    // séparé, qui annonce d'abord combien de créatrices elle touche.
    await ctx.db.patch(id, validateTemplate({ ...args, kind: tpl.kind ?? args.kind }));
    return { ok: true };
  },
});

export const deleteBonusTemplate = permissionMutation("pricing.manage")({
  args: { id: v.id("bonusTemplates") },
  handler: async (ctx, { id }) => {
    const tpl = await ctx.db.get(id);
    if (!tpl || tpl.projectId !== ctx.projectId) {
      throw new ConvexError("Modèle introuvable.");
    }
    // Pas de garde d'usage : un modèle ne paie rien. Les barèmes qui en
    // descendent gardent leurs paliers intacts — ils perdent seulement la
    // mention de provenance, que l'écran traite comme « aucun modèle ».
    await ctx.db.delete(id);
    return { ok: true };
  },
});

/**
 * APPLIQUE un modèle à des barèmes : recopie ses paliers dans chacun et note la
 * provenance.
 *
 * ⚠️ CE GESTE CHANGE LA PAIE. Les paliers sont lus EN DIRECT (aucun snapshot ne
 * les fige) : après cet appel, les créatrices dont la grille effective est l'un
 * de ces barèmes voient l'échelle du modèle, et les paliers qu'elles ont déjà
 * franchis se matérialisent immédiatement — même contrat que
 * `setDefaultBonusPricing`, à qui on emprunte la synchronisation. Les unlocks
 * passés sont IMMUABLES et figés à leur déblocage : abaisser un seuil en ajoute,
 * le relever n'en retire aucun.
 *
 * Renvoie ce qui a été touché, pour que l'écran l'affiche au lieu de le deviner.
 */
export const applyBonusTemplate = permissionMutation("pricing.manage")({
  args: {
    templateId: v.id("bonusTemplates"),
    pricingIds: v.array(v.id("pricings")),
  },
  handler: async (ctx, { templateId, pricingIds }) => {
    const tpl = await ctx.db.get(templateId);
    if (!tpl || tpl.projectId !== ctx.projectId) {
      throw new ConvexError("Modèle introuvable.");
    }
    if (pricingIds.length === 0) {
      throw new ConvexError("Choisis au moins un barème.");
    }
    // Validation d'abord, écriture ensuite : un id étranger au projet dans le
    // lot ne doit pas laisser la moitié des barèmes réécrits.
    const targets = [];
    for (const id of pricingIds) {
      const pricing = await ctx.db.get(id);
      if (!pricing || pricing.projectId !== ctx.projectId) {
        throw err(ERR.PRICING_NOT_IN_PROJECT, "Barème introuvable dans le projet.");
      }
      targets.push(pricing);
    }
    // ─── MODÈLE PAR VIDÉO — recopié dans `videoBonus` ────────────────────────
    // Aucune synchronisation à faire : le bonus par vidéo n'a pas de table
    // d'unlocks, il se recalcule à chaque lecture de la paie. Les vidéos des
    // cycles non payés le prennent donc immédiatement ; les cycles payés relisent
    // leurs lignes gelées et ne bougent pas.
    if (templateKindOf(tpl) === "per_video") {
      const grid = videoBonusOfTemplate(tpl);
      for (const pricing of targets) {
        await ctx.db.patch(pricing._id, {
          videoBonus: grid,
          videoBonusTemplateId: templateId,
        });
      }
      return { pricings: targets.length, creatorsSynced: 0 };
    }

    for (const pricing of targets) {
      await ctx.db.patch(pricing._id, {
        bonusTiers: tpl.tiers,
        bonusTemplateId: templateId,
      });
    }

    // Créatrices dont la grille EFFECTIVE est l'un des barèmes touchés : grille
    // perso pointant dessus, ou héritage du défaut projet si celui-ci en est.
    const touched = new Set<string>(targets.map((p) => p._id));
    const project = await ctx.db.get(ctx.projectId);
    const defaultIsTouched =
      project?.defaultBonusPricingId !== undefined &&
      touched.has(project.defaultBonusPricingId);
    const creators = await ctx.db
      .query("creators")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    let creatorsSynced = 0;
    for (const c of creators) {
      const concerned = c.bonusPricingId
        ? touched.has(c.bonusPricingId)
        : defaultIsTouched;
      if (!concerned) continue;
      await syncBonusUnlocks(ctx, ctx.projectId, c._id);
      creatorsSynced += 1;
    }
    return { pricings: targets.length, creatorsSynced };
  },
});

/**
 * DÉRIVE DE SNAPSHOT — assignations dont le barème FIGÉ ne correspond plus aux
 * termes actuels de leur pricing.
 *
 * Le snapshot est figé à l'attribution et jamais réécrit ; éditer un barème
 * EN PLACE n'affecte donc que les attributions futures. Rien ne le montrait :
 * sur Snytch, 56 assignations sont restées à 100 $/60 + 1,1 alors que l'écran
 * affichait 0 $/60 + 1,0, et le pricingId identique masquait l'écart.
 *
 * Renvoie, PAR pricing, les générations de snapshot divergentes avec leur
 * effectif et un échantillon d'assignations (pour le détail au clic).
 */
export const listPricingSnapshotDrift = permissionQuery("pricing.manage")({
  args: {},
  handler: async (ctx) => {
    const pricings = await ctx.db
      .query("pricings")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    const assignments = await ctx.db
      .query("assignments")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    const creators = new Map(
      (
        await ctx.db
          .query("creators")
          .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
          .collect()
      ).map((c) => [c._id, c.name]),
    );

    const project = await ctx.db.get(ctx.projectId);
    type Gen = {
      montantFixe: number;
      nbVideosCible: number;
      tauxCPM: number;
      /** Conditions de vues figées (0 = aucune) — elles changent ce que paie le fixe. */
      seuilVuesFixe: number;
      minVuesParVideo: number;
      /** Devise FIGÉE de cette génération (résolue) — 465 $ ne se lit pas 465 €. */
      currency: string | null;
      count: number;
      /** Échantillon borné — le détail au clic n'a pas à charger 500 lignes. */
      sample: {
        assignmentId: Id<"assignments">;
        creatorName: string;
        createdAt: number;
        status: string;
      }[];
    };
    const SAMPLE_MAX = 25;
    const byPricing = new Map<string, Map<string, Gen>>();

    for (const a of assignments) {
      const snap = a.pricingSnapshot;
      if (!snap) continue;
      const live = pricings.find((p) => p._id === snap.pricingId);
      if (!live) continue; // pricing supprimé : hors périmètre de la comparaison
      const snapCurrency = resolvePayCurrency(snap.currency, project?.payCurrency);
      // Les CONDITIONS de vues en font partie : ajouter un minimum par vidéo à
      // un barème déjà attribué laisse ses vidéos sans minimum, et c'est ici
      // que l'écran doit le dire (puis « Appliquer à des vidéos déjà attribuées »).
      const seuil = snap.seuilVuesFixe ?? 0;
      const min = snap.minVuesParVideo ?? 0;
      const same =
        snap.montantFixe === live.montantFixe &&
        snap.nbVideosCible === live.nbVideosCible &&
        snap.tauxCPM === live.tauxCPM &&
        seuil === (live.seuilVuesFixe ?? 0) &&
        min === (live.minVuesParVideo ?? 0) &&
        snapCurrency === pricingPayCurrency(live, project);
      if (same) continue;
      const key = `${snap.montantFixe}|${snap.nbVideosCible}|${snap.tauxCPM}|${seuil}|${min}|${snapCurrency ?? ""}`;
      let gens = byPricing.get(snap.pricingId);
      if (!gens) {
        gens = new Map();
        byPricing.set(snap.pricingId, gens);
      }
      let g = gens.get(key);
      if (!g) {
        g = {
          montantFixe: snap.montantFixe,
          nbVideosCible: snap.nbVideosCible,
          tauxCPM: snap.tauxCPM,
          seuilVuesFixe: seuil,
          minVuesParVideo: min,
          currency: snapCurrency,
          count: 0,
          sample: [],
        };
        gens.set(key, g);
      }
      g.count += 1;
      if (g.sample.length < SAMPLE_MAX) {
        g.sample.push({
          assignmentId: a._id,
          creatorName: creators.get(a.creatorId) ?? a.creatorNameSnapshot ?? "—",
          createdAt: a.createdAt,
          status: a.status,
        });
      }
    }

    return pricings
      .map((p) => {
        const gens = [...(byPricing.get(p._id)?.values() ?? [])].sort(
          (x, y) => y.count - x.count,
        );
        return {
          pricingId: p._id,
          pricingName: p.name,
          /** Termes ACTUELS, pour l'affichage « figé X vs actuel Y ». */
          current: {
            montantFixe: p.montantFixe,
            nbVideosCible: p.nbVideosCible,
            tauxCPM: p.tauxCPM,
            seuilVuesFixe: p.seuilVuesFixe ?? 0,
            minVuesParVideo: p.minVuesParVideo ?? 0,
            currency: pricingPayCurrency(p, project),
          },
          driftCount: gens.reduce((s, g) => s + g.count, 0),
          generations: gens.map((g) => ({
            ...g,
            sample: g.sample.sort((x, y) => x.createdAt - y.createdAt),
          })),
        };
      })
      .filter((r) => r.driftCount > 0);
  },
});

// ─── Statut des paliers de bonus (cumul + jauge + récompenses) ───────────────

/**
 * Statut bonus d'un créateur (cumul + grille + récompenses débloquées). Le $
 * cash DÉBLOQUÉ (lifetime) vient des unlocks PERSISTÉS ; la jauge (prochain
 * palier) est calculée live sur le cumul courant. ISOLATION par creatorId.
 */
async function bonusStatusFor(
  ctx: QueryCtx,
  projectId: Id<"projects">,
  creator: Doc<"creators">,
): Promise<{
  cumulViews: number;
  tiers: BonusTier[];
  crossed: BonusTier[];
  nextTier: BonusTier | null;
  viewsToNext: number | null;
  cashUnlockedTotal: number;
  natureUnlocked: { libelle: string; unlockedAt: number }[];
}> {
  const tiers = await creatorBonusTiers(ctx, creator);
  const cumulViews = await creatorCumulViews(ctx, projectId, creator._id);
  const ev = evaluateBonusTiers(cumulViews, tiers);
  const unlocks = (
    await ctx.db
      .query("bonusUnlocks")
      .withIndex("by_creator", (q) => q.eq("creatorId", creator._id))
      .collect()
  ).filter((u) => u.projectId === projectId);
  const cashUnlockedTotal = round2(
    unlocks
      .filter((u) => u.rewardType === "cash")
      .reduce((s, u) => s + (u.montant ?? 0), 0),
  );
  const natureUnlocked = unlocks
    .filter((u) => u.rewardType === "nature")
    .map((u) => ({ libelle: u.libelle ?? "Récompense", unlockedAt: u.unlockedAt }))
    .sort((a, b) => a.unlockedAt - b.unlockedAt);
  return {
    cumulViews,
    tiers,
    crossed: ev.crossed,
    nextTier: ev.nextTier,
    viewsToNext: ev.viewsToNext,
    cashUnlockedTotal,
    natureUnlocked,
  };
}

/** CRÉATEUR — son statut bonus sur le projet courant (jauge + récompenses). */
export const getMyBonusStatus = creatorQuery({
  args: {},
  handler: async (ctx) => {
    const creator = await ctx.db.get(ctx.creatorId);
    if (!creator) return null;
    return bonusStatusFor(ctx, ctx.projectId, creator);
  },
});

/** ADMIN — statut bonus d'UN créateur du projet (panneau récompenses). */
export const getCreatorBonusStatus = permissionQuery("pricing.manage")({
  args: { creatorId: v.id("creators") },
  handler: async (ctx, { creatorId }) => {
    const creator = await ctx.db.get(creatorId);
    if (!creator || creator.projectId !== ctx.projectId) return null;
    const scope = await creatorScopeFor(ctx, ctx.userId, ctx.projectId);
    if (!isInCreatorScope(scope, creatorId)) return null;
    return bonusStatusFor(ctx, ctx.projectId, creator);
  },
});

/**
 * OBSERVATION — statut bonus de la personne observée, sur la garde ARGENT de
 * l'observation (`payments.manage`), pas sur `pricing.manage`.
 *
 * L'espace observé affiche ce statut sur son écran « Mes paiements », lui-même
 * fermé derrière `adminViewAsMoneyQuery` depuis #226. Il lisait pourtant
 * `getCreatorBonusStatus`, gardée par `pricing.manage` : un manager qui a le
 * bloc Paiements mais pas le bloc Pricings franchissait la porte et se prenait
 * un refus DERRIÈRE elle — la query levait, et l'écran entier mourait.
 *
 * Une porte, une garde : l'écran est ouvert par `payments.manage`, tout ce qu'il
 * lit l'est aussi. Le panneau ADMIN des récompenses, lui, ne bouge pas : c'est
 * un écran de barèmes, il reste sur `pricing.manage`.
 *
 * Même helper `bonusStatusFor` que les deux autres lectures → aucune dérive
 * possible sur ce qui est rendu.
 */
export const getBonusStatusAsAdmin = adminViewAsMoneyQuery({
  args: {},
  handler: async (ctx) => {
    const creator = await ctx.db.get(ctx.creatorId);
    if (!creator) return null;
    return bonusStatusFor(ctx, ctx.projectId, creator);
  },
});

/** ADMIN — grille de bonus par DÉFAUT du projet (id ou null). */
export const getDefaultBonusPricingId = permissionQuery("pricing.manage")({
  args: {},
  handler: async (ctx): Promise<Id<"pricings"> | null> => {
    const project = await ctx.db.get(ctx.projectId);
    return project?.defaultBonusPricingId ?? null;
  },
});

/**
 * ADMIN — désigne (ou retire avec null) la grille de bonus par DÉFAUT du projet.
 * Toute créatrice SANS grille perso en hérite pour l'échelle ET la paie
 * (cf effectiveBonusPricing). Matérialise IMMÉDIATEMENT (idempotent) les paliers
 * déjà atteints par ces créatrices → leurs bonus cash entrent en paie au prochain
 * cycle ouvert. N'affecte PAS les créatrices à grille perso, ni les cycles déjà
 * payés (gel intact), ni Fixe/CPM.
 * ⚠️ Changer le défaut X→Y peut re-débloquer un même seuil sous la nouvelle
 * grille (clé d'idempotence = creatorId+pricingId+seuil) — même propriété qu'un
 * changement de grille perso ; à réserver aux (rares) reconfigurations assumées.
 */
export const setDefaultBonusPricing = permissionMutation("pricing.manage")({
  args: { pricingId: v.union(v.id("pricings"), v.null()) },
  handler: async (ctx, { pricingId }): Promise<{ synced: number }> => {
    if (pricingId !== null) {
      const pricing = await ctx.db.get(pricingId);
      if (!pricing || pricing.projectId !== ctx.projectId) {
        throw err(ERR.PRICING_NOT_IN_PROJECT, "Pricing introuvable dans le projet.");
      }
    }
    await ctx.db.patch(ctx.projectId, {
      defaultBonusPricingId: pricingId ?? undefined,
    });
    // Créatrices SANS grille perso → héritent du défaut : sync immédiat.
    const creators = await ctx.db
      .query("creators")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    let synced = 0;
    for (const c of creators) {
      if (c.bonusPricingId) continue;
      await syncBonusUnlocks(ctx, ctx.projectId, c._id);
      synced += 1;
    }
    return { synced };
  },
});

/**
 * ADMIN — QUI est sur quelle grille, vu depuis l'écran Barèmes.
 *
 * Rend TOUTES les fiches de PARTENAIRE assignables du projet, avec leur grille
 * PERSO (`bonusPricingId`, ce qui est écrit sur la fiche) ET leur grille
 * EFFECTIVE (perso sinon défaut du projet) — la distinction n'est pas cosmétique :
 * décocher une créatrice qui HÉRITE du défaut ne fait rien, décocher une
 * créatrice à grille perso la renvoie sur le défaut. Sans les deux valeurs,
 * l'écran ne peut pas dire laquelle des deux il s'apprête à faire.
 *
 * Talents et clippeurs sont ABSENTS, et c'est le même arbitrage que sur la fiche
 * (BonusGridSection) : ils sont payés au clip ou au forfait de cycle
 * (`clipRate` / `monthlyRetainer`), champs STRICTEMENT DISJOINTS du barème.
 *
 * Gardé par `creators.pay_terms` : la grille d'une créatrice est une condition de
 * rémunération, où qu'on la lise. Le nom du barème sort, jamais ses montants.
 */
export const listCreatorPricingGrids = permissionQuery("creators.pay_terms")({
  args: {},
  handler: async (ctx) => {
    const project = await ctx.db.get(ctx.projectId);
    const defaultId = project?.defaultBonusPricingId ?? null;
    const pricings = await ctx.db
      .query("pricings")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    const nameOf = new Map(pricings.map((p) => [p._id, p.name]));
    const creators = await ctx.db
      .query("creators")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    return creators
      .filter(
        (c) =>
          resolveCreatorKind(c.kind) === "partner" &&
          c.status !== "churned" &&
          c.status !== "paused",
      )
      .sort((a, b) => a.name.localeCompare(b.name, "fr"))
      .map((c) => {
        const effectiveId = c.bonusPricingId ?? defaultId;
        return {
          _id: c._id,
          name: c.name,
          status: c.status,
          // Écrit sur la fiche (null = elle hérite).
          pricingId: c.bonusPricingId ?? null,
          // Ce qui s'applique réellement aujourd'hui.
          effectivePricingId: effectiveId,
          effectivePricingName: effectiveId
            ? (nameOf.get(effectiveId) ?? null)
            : null,
          inherited: c.bonusPricingId === undefined && effectiveId !== null,
        };
      });
  },
});

/**
 * ADMIN — pose la grille d'un LOT de créatrices depuis l'écran Barèmes.
 *
 * `creatorIds` est l'ENSEMBLE VOULU pour cette grille, pas un ajout : une
 * créatrice qui y était par sa grille perso et qui n'est plus dans la liste est
 * RETIRÉE (sa fiche repasse « aucune grille » et elle hérite du défaut du
 * projet). C'est ce qui permet à l'écran de rendre une case à cocher honnête —
 * un « ajout seul » afficherait des cases qu'on ne peut pas décocher.
 *
 * ⚠️ N'EFFACE JAMAIS la grille de quelqu'un qui est sur une AUTRE grille : seules
 * les fiches pointant sur `pricingId` sont candidates au retrait.
 *
 * Comme `updateCreatorPayTerms`, chaque changement rejoue `syncBonusUnlocks` :
 * les paliers déjà atteints sous la nouvelle grille sont matérialisés tout de
 * suite (idempotent), sinon ils n'apparaîtraient qu'au prochain cumul.
 */
export const setPricingCreators = permissionMutation("creators.pay_terms")({
  args: {
    pricingId: v.id("pricings"),
    creatorIds: v.array(v.id("creators")),
  },
  handler: async (
    ctx,
    { pricingId, creatorIds },
  ): Promise<{ added: number; removed: number }> => {
    const pricing = await ctx.db.get(pricingId);
    if (!pricing || pricing.projectId !== ctx.projectId) {
      throw err(ERR.PRICING_NOT_IN_PROJECT, "Barème introuvable dans le projet.");
    }
    const wanted = new Set<string>(creatorIds);
    const scope = await creatorScopeFor(ctx, ctx.userId, ctx.projectId);
    // Les cibles sont VÉRIFIÉES une à une (projet + population) avant toute
    // écriture : un id d'un autre projet doit faire échouer l'appel, pas être
    // ignoré en silence — sinon l'écran affiche « enregistré » pour une
    // créatrice qui n'a pas bougé.
    for (const id of creatorIds) {
      const c = await ctx.db.get(id);
      if (!c || c.projectId !== ctx.projectId) {
        throw err(ERR.CREATOR_NOT_IN_PROJECT, "Créateur introuvable dans le projet.");
      }
      await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, c._id);
      if (resolveCreatorKind(c.kind) !== "partner") {
        throw err(
          ERR.CREATOR_NOT_IN_PROJECT,
          `${c.name} n'est pas un créateur partenaire : sa rémunération ne passe pas par un barème.`,
          { name: c.name },
        );
      }
      if (pricing.status === "archived" && c.bonusPricingId !== pricingId) {
        throw err(
          ERR.PRICING_ARCHIVED,
          "Barème archivé : réactive-le avant d'y mettre des créateurs.",
        );
      }
    }
    const creators = await ctx.db
      .query("creators")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    const projectDoc = await ctx.db.get(ctx.projectId);
    let added = 0;
    let removed = 0;
    for (const c of creators) {
      // Hors périmètre : ni ajoutée ni RETIRÉE. Absente de l'écran d'un manager
      // restreint, elle est absente de ce qu'il soumet — ce n'est pas un retrait,
      // et le prendre pour tel changerait la paie de quelqu'un qu'il ne voit pas.
      if (!isInCreatorScope(scope, c._id)) continue;
      const surCetteGrille = c.bonusPricingId === pricingId;
      if (wanted.has(c._id)) {
        if (surCetteGrille) continue;
        // Une grille de paliers paie dans SA devise : elle doit être celle de
        // la créatrice (ou sa fiche vierge, qui la prend).
        if (projectDoc) {
          await ensureCreatorPayCurrency(
            ctx,
            c,
            projectDoc,
            pricingPayCurrency(pricing, projectDoc),
          );
        }
        await ctx.db.patch(c._id, { bonusPricingId: pricingId });
        await syncBonusUnlocks(ctx, ctx.projectId, c._id);
        added += 1;
      } else if (surCetteGrille) {
        await ctx.db.patch(c._id, { bonusPricingId: undefined });
        await syncBonusUnlocks(ctx, ctx.projectId, c._id);
        removed += 1;
      }
    }
    return { added, removed };
  },
});

/** Supprime les pricings de test ([E2E_TEST]). Gated E2E. */
export const cleanupTestPricings = e2eMutation({
  args: {},
  handler: async (ctx) => {
    const all = await ctx.db.query("pricings").collect();
    let deleted = 0;
    for (const p of all) {
      if (!p.name.startsWith("[E2E_TEST]")) continue;
      await ctx.db.delete(p._id);
      deleted++;
    }
    return { deleted };
  },
});
