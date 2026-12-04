import { describe, it, expect } from "vitest";
import {
  computeMonthlyPayout,
  assignmentCpm,
  estimateMissionEarnings,
  tiersOf,
  evaluateBonusTiers,
  payableAssignmentViews,
  promoVideoCost,
  evaluateVideoBonus,
  videoBonusAmount,
  isUnderVideoMinimum,
  missionFixedPrice,
  type VideoBonusGrid,
  type PricingSnapshot,
  type PayoutItem,
  type PublicationViews,
  type BonusTier,
  MAX_PAY_PER_VIDEO_EUR,
} from "./pricing-engine";
// Réplique serveur (A6) — le moteur de paie est dupliqué côté convex ; la parité
// n'était couverte par aucun test alors qu'elle porte sur de l'argent.
import * as convexPricing from "../convex/pricing";

/** Pricing de référence : fixe 100$/60 vidéos, CPM 2$/1000. */
const P: PricingSnapshot = {
  pricingId: "p1",
  montantFixe: 100,
  nbVideosCible: 60,
  tauxCPM: 2,
  // legacy v1 (ignoré par le moteur v2) :
  seuilBonusVues: 100_000,
  montantBonus: 50,
};

const round2 = (n: number) => Math.round(n * 100) / 100;

function items(n: number, views: number, snapshot = P, prefix = "a"): PayoutItem[] {
  return Array.from({ length: n }, (_, i) => ({
    assignmentId: `${prefix}${i}`,
    snapshot,
    totalViews: views,
  }));
}

describe("computeMonthlyPayout — FIXE + CPM (v2, sans bonus par vidéo)", () => {
  it("fixe : 30/60 → 50$, 60 → 100$, 75 → 100$ (plafond)", () => {
    expect(computeMonthlyPayout(items(30, 0)).fixedTotal).toBe(50);
    expect(computeMonthlyPayout(items(60, 0)).fixedTotal).toBe(100);
    expect(computeMonthlyPayout(items(75, 0)).fixedTotal).toBe(100);
  });

  it("CPM 3000+2000 = 5000 vues @2$/1000 → 10$", () => {
    expect(assignmentCpm(P, 5000)).toBe(10);
    expect(computeMonthlyPayout(items(1, 5000)).cpmTotal).toBe(10);
  });

  it("RÉGRESSION : une vidéo à 1M vues ne déclenche PLUS de bonus par vidéo", () => {
    const r = computeMonthlyPayout(items(1, 1_000_000)); // ex-seuil v1 = 100k
    // fixe (1/60≈1,67) + CPM (1000×2=2000) — AUCUN bonus ; CPM rogné par le
    // plafond 150 $/vidéo (2001,67 → 150 ; cf describe « plafond »).
    expect(r.fixedTotal).toBe(1.67);
    expect(r.cpmTotal).toBe(148.33);
    expect(r.total).toBe(150);
    expect("bonusTotal" in r).toBe(false);
  });

  it("total = fixe + CPM (round2), pas vide", () => {
    const r = computeMonthlyPayout(items(1, 120_000));
    expect(r.total).toBe(round(r.fixedTotal + r.cpmTotal));
  });
});

/**
 * FIXE CONDITIONNÉ À UN VOLUME DE VUES — « 700 $ pour 60 vidéos, à condition de
 * 100 000 vues cumulées sur le mois ».
 *
 * Jeu d'essai à la FORME du contrat réel : 700 $ / 60 vidéos, seuil 100 000, et
 * un barème SANS CPM — c'est le cas de production (les huit barèmes du projet
 * sont « fixe seul » ou « CPM pur », jamais les deux).
 */
describe("seuil de vues conditionnant le FIXE", () => {
  const CONTRAT: PricingSnapshot = {
    pricingId: "p-contrat",
    montantFixe: 700,
    nbVideosCible: 60,
    tauxCPM: 0,
    seuilVuesFixe: 100_000,
    seuilBonusVues: 0,
    montantBonus: 0,
  };

  it("seuil ATTEINT : le fixe est dû, au pro rata des vidéos livrées", () => {
    // 60 vidéos × 1 700 vues = 102 000 ≥ 100 000.
    const r = computeMonthlyPayout(items(60, 1_700, CONTRAT));
    expect(r.fixedTotal).toBe(700);
    expect(r.perPricing[0].fixeBloque).toBe(false);
    expect(r.perPricing[0].groupViews).toBe(102_000);
  });

  it("seuil MANQUÉ de peu : le fixe tombe à ZÉRO, pas au prorata", () => {
    // 60 vidéos × 1 600 vues = 96 000 < 100 000. Tout le travail est livré, et
    // pourtant rien n'est dû : c'est le sens du contrat, et c'est le cas qu'il
    // faut voir écrit noir sur blanc.
    const r = computeMonthlyPayout(items(60, 1_600, CONTRAT));
    expect(r.fixedTotal).toBe(0);
    expect(r.total).toBe(0);
    const g = r.perPricing[0];
    expect(g.fixeBloque).toBe(true);
    expect(g.groupViews).toBe(96_000);
    // Le CONTRAT reste annoncé : l'écran doit lire « 0 sur 700 », jamais
    // « 0 sur 0 ». Sans ça, un barème bloqué ressemble à un barème vide.
    expect(g.montantFixe).toBe(700);
    expect(g.videoCount).toBe(60);
  });

  it("le seuil est ABSOLU : sous-livrer ne l'abaisse PAS", () => {
    // 30 vidéos sur 60, 2 000 vues chacune = 60 000. Au pro rata (50 000) le
    // seuil serait franchi et 350 $ seraient dus ; en absolu, rien.
    const r = computeMonthlyPayout(items(30, 2_000, CONTRAT));
    expect(r.perPricing[0].groupViews).toBe(60_000);
    expect(r.fixedTotal).toBe(0);
    // Présence en regard : les mêmes 30 vidéos, seuil franchi, paient bien 350 $.
    expect(
      computeMonthlyPayout(items(30, 4_000, CONTRAT)).fixedTotal,
    ).toBe(350);
  });

  it("le seuil ne touche QUE le fixe — le CPM est payé quoi qu'il arrive", () => {
    const AVEC_CPM: PricingSnapshot = { ...CONTRAT, tauxCPM: 2 };
    // 10 vidéos × 1 000 vues = 10 000 : très loin des 100 000.
    const r = computeMonthlyPayout(items(10, 1_000, AVEC_CPM));
    expect(r.fixedTotal).toBe(0);
    // 10 vidéos × 1 000 vues × 2 $/1000 = 20 $, intégralement dus.
    expect(r.cpmTotal).toBe(20);
    expect(r.total).toBe(20);
  });

  it("aucun seuil : STRICTEMENT le comportement d'avant", () => {
    // La contre-épreuve qui protège les huit barèmes existants.
    const SANS: PricingSnapshot = { ...CONTRAT, seuilVuesFixe: undefined };
    const r = computeMonthlyPayout(items(60, 1, SANS));
    expect(r.fixedTotal).toBe(700);
    expect(r.perPricing[0].fixeBloque).toBe(false);
    expect(r.perPricing[0].seuilVuesFixe).toBe(0);
    // Un seuil à ZÉRO est le même état que l'absence — jamais une barre à
    // franchir avec 0 vue.
    const ZERO: PricingSnapshot = { ...CONTRAT, seuilVuesFixe: 0 };
    expect(computeMonthlyPayout(items(60, 0, ZERO)).fixedTotal).toBe(700);
  });

  it("bloqué, un barème au FIXE SEUL n'achète AUCUNE vue", () => {
    // `billedViews` sert au RPM : compter des vues achetées alors que rien n'a
    // été versé écraserait le coût par vue à zéro.
    const r = computeMonthlyPayout(items(3, 1_000, CONTRAT));
    expect(r.fixedTotal).toBe(0);
    expect(r.perAssignment.every((a) => a.billedViews === 0)).toBe(true);
    // Présence : seuil franchi, les vues sont bien achetées.
    const ok = computeMonthlyPayout(items(60, 2_000, CONTRAT));
    expect(ok.perAssignment.every((a) => a.billedViews === 2_000)).toBe(true);
  });

  it("le seuil se juge sur les vues DE LA PÉRIODE, pas sur l'assiette du CPM", () => {
    // Le cas de production : une vidéo publiée en fin de mois continue de gagner
    // des vues payables pendant trente jours. Si la condition les comptait, un
    // mois clos à 40 000 vues basculerait des semaines plus tard.
    const items = [
      {
        assignmentId: "a0",
        snapshot: CONTRAT,
        totalViews: 150_000, // assiette du CPM, J+30 (elle a monté depuis)
        periodViews: 40_000, // ce que le MOIS avait produit à sa clôture
      },
    ];
    const r = computeMonthlyPayout(items);
    expect(r.perPricing[0].groupViews).toBe(40_000);
    expect(r.fixedTotal).toBe(0);
    // Présence en regard : les mêmes vues de période au-dessus du seuil paient.
    const ok = computeMonthlyPayout([
      { ...items[0], periodViews: 120_000 },
    ]);
    expect(ok.perPricing[0].groupViews).toBe(120_000);
    expect(ok.fixedTotal).toBe(11.67);
  });

  it("sans vues de période, on retombe sur l'assiette du CPM", () => {
    // Les appelants qui n'ont pas de borne (migrations, écrans d'affichage)
    // gardent exactement le comportement d'avant.
    const r = computeMonthlyPayout([
      { assignmentId: "a0", snapshot: CONTRAT, totalViews: 150_000 },
    ]);
    expect(r.perPricing[0].groupViews).toBe(150_000);
    expect(r.fixedTotal).toBe(11.67);
  });

  it("le CPM, lui, reste sur l'assiette J+30", () => {
    // Les deux nombres coexistent et ne se contaminent pas : la condition
    // regarde le mois, le CPM regarde les trente jours de la vidéo.
    const AVEC_CPM = { ...CONTRAT, tauxCPM: 2 };
    const r = computeMonthlyPayout([
      {
        assignmentId: "a0",
        snapshot: AVEC_CPM,
        totalViews: 50_000,
        periodViews: 10_000,
      },
    ]);
    expect(r.fixedTotal).toBe(0); // 10 000 < 100 000
    expect(r.cpmTotal).toBe(100); // 50 000 × 2 $/1000, intact
  });

  it("deux générations de snapshot : chaque groupe juge AVEC SON seuil", () => {
    // Le piège de la clé de regroupement : sans le seuil dedans, les 40 vidéos
    // partageraient un budget et la condition de l'une déciderait pour l'autre.
    const DUR: PricingSnapshot = { ...CONTRAT, seuilVuesFixe: 100_000 };
    const SOUPLE: PricingSnapshot = { ...CONTRAT, seuilVuesFixe: 10_000 };
    const r = computeMonthlyPayout([
      ...items(20, 1_000, DUR, "dur"),
      ...items(20, 1_000, SOUPLE, "souple"),
    ]);
    const dur = r.perPricing.find((g) => g.seuilVuesFixe === 100_000)!;
    const souple = r.perPricing.find((g) => g.seuilVuesFixe === 10_000)!;
    // 20 000 vues chacun : le dur est bloqué, le souple est payé.
    expect(dur.fixeBloque).toBe(true);
    expect(dur.fixed).toBe(0);
    expect(souple.fixeBloque).toBe(false);
    expect(souple.fixed).toBe(233.33);
  });
});

/**
 * MINIMUM DE VUES PAR VIDÉO — « une vidéo doit faire au moins 200 vues pour
 * être payée à son prix ».
 *
 * Jeu à la FORME de la production : barème FR au fixe seul, 240 € pour 30
 * vidéos (8 €/vidéo), minimum 200 ; vues irrégulières (143, 87, 12 431…), et un
 * barème mixte à CPM décimal (1,1) pour le CPM qui reste dû.
 */
describe("minimum de vues PAR VIDÉO sur le fixe", () => {
  const FR: PricingSnapshot = {
    pricingId: "p-fr-8",
    currency: "eur",
    montantFixe: 240,
    nbVideosCible: 30,
    tauxCPM: 0,
    minVuesParVideo: 200,
    seuilBonusVues: 0,
    montantBonus: 0,
  };
  const vid = (
    id: string,
    totalViews: number,
    snapshot: PricingSnapshot = FR,
    extra: Partial<PayoutItem> = {},
  ): PayoutItem => ({ assignmentId: id, snapshot, totalViews, ...extra });

  it("une vidéo SOUS le minimum ne touche pas son fixe ; les autres, si", () => {
    const r = computeMonthlyPayout([
      vid("ok-1", 12_431),
      vid("sous-143", 143),
      vid("ok-2", 2_870),
      vid("sous-87", 87),
    ]);
    expect(r.fixedTotal).toBe(16); // 2 × 8 €, pas 4 × 8 €
    const par = new Map(r.perAssignment.map((a) => [a.assignmentId, a]));
    expect(par.get("sous-143")!.fixed).toBe(0);
    expect(par.get("sous-143")!.sousMinimum).toBe(true);
    expect(par.get("sous-87")!.fixed).toBe(0);
    // Présence : les vidéos au-dessus portent bien leur fixe et ne sont pas marquées.
    expect(par.get("ok-1")!.fixed).toBe(8);
    expect(par.get("ok-1")!.sousMinimum).toBe(false);
    expect(r.perPricing[0].videosSousMinimum).toBe(2);
    expect(r.perPricing[0].videoCount).toBe(4); // publiées : toutes
    expect(r.perPricing[0].minVuesParVideo).toBe(200);
  });

  it("la frontière : 199 vues = sous le minimum, 200 vues = fixe dû", () => {
    const r = computeMonthlyPayout([vid("a199", 199), vid("a200", 200)]);
    const par = new Map(r.perAssignment.map((a) => [a.assignmentId, a]));
    expect(par.get("a199")!.fixed).toBe(0);
    expect(par.get("a200")!.fixed).toBe(8);
  });

  it("une vidéo sous le minimum NE PREND PAS de place dans le forfait", () => {
    // 32 vidéos pour un contrat de 30 : les 2 premières (dans l'ordre des
    // documents) sont sous le minimum. Les 30 autres doivent être payées — si
    // les vidéos sous le minimum consommaient le budget, les 2 dernières
    // tomberaient à zéro et le total resterait 240 € mais sur les mauvaises vidéos.
    const jeu = [
      vid("sous-1", 143),
      vid("sous-2", 0),
      ...Array.from({ length: 30 }, (_, i) => vid(`ok-${i}`, 1_000 + i * 37)),
    ];
    const r = computeMonthlyPayout(jeu);
    expect(r.fixedTotal).toBe(240);
    const derniere = r.perAssignment.find((a) => a.assignmentId === "ok-29")!;
    expect(derniere.fixed).toBe(8);
  });

  it("le minimum ne touche QUE le fixe — le CPM reste dû sur les vues", () => {
    const MIXTE: PricingSnapshot = { ...FR, montantFixe: 150, tauxCPM: 1.1 };
    const r = computeMonthlyPayout([vid("sous", 143, MIXTE)]);
    expect(r.fixedTotal).toBe(0);
    expect(r.cpmTotal).toBe(0.16); // 143 × 1,1 / 1000
  });

  it("sous le minimum, un barème au FIXE SEUL n'achète aucune vue", () => {
    const r = computeMonthlyPayout([vid("sous", 143)]);
    expect(r.perAssignment[0].billedViews).toBe(0);
    // Présence : au-dessus, la vidéo forfaitaire achète toutes ses vues.
    expect(computeMonthlyPayout([vid("ok", 2_870)]).perAssignment[0].billedViews).toBe(2_870);
  });

  it("une vidéo NON MESURÉE n'est pas jugée : elle touche son fixe", () => {
    const r = computeMonthlyPayout([vid("pas-relevee", 0, FR, { viewsUnmeasured: true })]);
    expect(r.fixedTotal).toBe(8);
    expect(r.perAssignment[0].sousMinimum).toBe(false);
    // La même vidéo, mesurée à 0 vue, est bien sous le minimum.
    expect(computeMonthlyPayout([vid("mesuree", 0)]).fixedTotal).toBe(0);
  });

  it("aucun minimum (absent ou 0) : STRICTEMENT le comportement d'avant", () => {
    const jeu = [vid("a", 143), vid("b", 87), vid("c", 12_431)];
    const sans = { ...FR, minVuesParVideo: undefined };
    const zero = { ...FR, minVuesParVideo: 0 };
    for (const snap of [sans, zero]) {
      const r = computeMonthlyPayout(jeu.map((it) => ({ ...it, snapshot: snap })));
      expect(r.fixedTotal).toBe(24);
      expect(r.perPricing[0].videosSousMinimum).toBe(0);
      expect(r.perAssignment.every((a) => !a.sousMinimum)).toBe(true);
    }
  });

  it("deux générations qui ne diffèrent QUE par le minimum : deux budgets", () => {
    const AVANT: PricingSnapshot = { ...FR, minVuesParVideo: undefined };
    const r = computeMonthlyPayout([
      ...Array.from({ length: 3 }, (_, i) => vid(`avant-${i}`, 150, AVANT)),
      ...Array.from({ length: 3 }, (_, i) => vid(`apres-${i}`, 150)),
    ]);
    expect(r.perPricing).toHaveLength(2);
    // Les vidéos d'avant le minimum gardent leur fixe ; celles d'après non.
    expect(r.fixedTotal).toBe(24);
    const apres = r.perPricing.find((g) => g.minVuesParVideo === 200)!;
    expect(apres.fixed).toBe(0);
    expect(apres.videosSousMinimum).toBe(3);
  });

  it("estimation de mission : 0 € de fixe sous le minimum, 8 € à partir de 200", () => {
    expect(estimateMissionEarnings(FR, 150).fixed).toBe(0);
    expect(estimateMissionEarnings(FR, 200).fixed).toBe(8);
    // Le PRIX de la mission, lui, reste 8 € — c'est ce que la fiche annonce.
    expect(missionFixedPrice(FR)).toBe(8);
  });

  it("isUnderVideoMinimum : seul point de décision, identique côté convex (A6)", () => {
    const cas: [number, boolean][] = [[0, false], [143, false], [199, false], [200, false], [0, true]];
    for (const [views, unmeasured] of cas) {
      expect(convexPricing.isUnderVideoMinimum(FR, views, unmeasured)).toBe(
        isUnderVideoMinimum(FR, views, unmeasured),
      );
    }
    expect(isUnderVideoMinimum(FR, 199)).toBe(true);
    expect(isUnderVideoMinimum(FR, 200)).toBe(false);
    expect(isUnderVideoMinimum({ minVuesParVideo: undefined }, 0)).toBe(false);
  });

  it("coût ENGAGÉ : le minimum est neutralisé comme le seuil du mois", () => {
    const jeu = [vid("sous", 143), vid("ok", 2_870)];
    const base = computeMonthlyPayout(jeu);
    expect(base.total).toBe(8);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const eng = convexPricing.engageOf(jeu as any, base as any);
    expect(eng.total).toBe(16);
  });
});

describe("plafond 150 $/vidéo — computeMonthlyPayout (global tous projets)", () => {
  // Part fixe RONDE (120/60 = 2 $/vidéo) → totaux nets pour les assertions.
  const P2: PricingSnapshot = {
    ...P,
    montantFixe: 120,
    nbVideosCible: 60,
    tauxCPM: 2,
  };

  it("une vidéo dont le calcul dépasse 150 $ → capée à 150 $", () => {
    // fixe 2 + CPM (1000×2=2000) = 2002 → 150.
    expect(computeMonthlyPayout(items(1, 1_000_000, P2)).total).toBe(150);
  });

  it("122M vues → 150 $ (exemple fondateur)", () => {
    expect(computeMonthlyPayout(items(1, 122_000_000, P2)).total).toBe(150);
  });

  it("une vidéo SOUS 150 $ → calcul inchangé (CPM normal)", () => {
    // fixe 2 + CPM (5×2=10) = 12.
    expect(computeMonthlyPayout(items(1, 5000, P2)).total).toBe(12);
  });

  it("total = SOMME des vidéos DÉJÀ capées (cap PAR vidéo, pas sur le total)", () => {
    // 3 vidéos > 150 chacune → 450, JAMAIS capé à 150 globalement.
    expect(computeMonthlyPayout(items(3, 1_000_000, P2)).total).toBe(450);
  });

  it("mix : une vidéo capée (150) + une sous le plafond (fixe 2) → 152", () => {
    const mix = [
      ...items(1, 1_000_000, P2, "hi"),
      ...items(1, 0, P2, "lo"),
    ];
    expect(computeMonthlyPayout(mix).total).toBe(152);
  });
});

describe("tiersOf — grille + fallback legacy", () => {
  it("bonusTiers présent → renvoyé tel quel", () => {
    const tiers: BonusTier[] = [
      { seuilVues: 2_000_000, rewardType: "nature", libelle: "iPhone" },
      { seuilVues: 5_000_000, rewardType: "cash", montant: 500 },
    ];
    expect(tiersOf({ bonusTiers: tiers })).toEqual(tiers);
  });

  it("legacy (seuilBonusVues+montantBonus, pas de bonusTiers) → 1 palier cash", () => {
    expect(tiersOf({ seuilBonusVues: 100_000, montantBonus: 50 })).toEqual([
      { seuilVues: 100_000, rewardType: "cash", montant: 50 },
    ]);
  });

  it("ni tiers ni legacy → []", () => {
    expect(tiersOf({})).toEqual([]);
    expect(tiersOf({ seuilBonusVues: 0, montantBonus: 0 })).toEqual([]);
  });
});

describe("evaluateBonusTiers — cumul créateur", () => {
  const TIERS: BonusTier[] = [
    { seuilVues: 2_000_000, rewardType: "nature", libelle: "iPhone" },
    { seuilVues: 5_000_000, rewardType: "cash", montant: 500 },
    { seuilVues: 10_000_000, rewardType: "nature", libelle: "MacBook" },
  ];

  it("cumul sous tous les paliers → rien franchi, jauge vers le 1er", () => {
    const r = evaluateBonusTiers(1_500_000, TIERS);
    expect(r.crossed).toEqual([]);
    expect(r.cashCrossedTotal).toBe(0);
    expect(r.nextTier?.libelle).toBe("iPhone");
    expect(r.viewsToNext).toBe(500_000);
  });

  it("cas chiffré 2,3M : iPhone franchi (nature, HORS total $), 5M non atteint", () => {
    const r = evaluateBonusTiers(2_300_000, TIERS);
    expect(r.crossed).toHaveLength(1);
    expect(r.natureCrossed.map((t) => t.libelle)).toEqual(["iPhone"]);
    expect(r.cashCrossedTotal).toBe(0); // l'iPhone ne compte pas en $
    expect(r.nextTier?.montant).toBe(500);
    expect(r.viewsToNext).toBe(2_700_000);
  });

  it("cas chiffré 5,1M : iPhone + 500$ franchis → cash 500$, MacBook prochain", () => {
    const r = evaluateBonusTiers(5_100_000, TIERS);
    expect(r.crossed).toHaveLength(2);
    expect(r.cashCrossedTotal).toBe(500);
    expect(r.natureCrossed.map((t) => t.libelle)).toEqual(["iPhone"]);
    expect(r.nextTier?.libelle).toBe("MacBook");
  });

  it("cumul == seuil exact → franchi (>=)", () => {
    expect(evaluateBonusTiers(2_000_000, TIERS).crossed).toHaveLength(1);
  });

  it("paliers non triés en entrée → évaluation triée déterministe", () => {
    const unsorted: BonusTier[] = [
      { seuilVues: 5_000_000, rewardType: "cash", montant: 500 },
      { seuilVues: 2_000_000, rewardType: "nature", libelle: "iPhone" },
    ];
    const r = evaluateBonusTiers(2_300_000, unsorted);
    expect(r.crossed).toHaveLength(1);
    expect(r.crossed[0].libelle).toBe("iPhone");
    expect(r.nextTier?.montant).toBe(500);
  });

  it("aucun palier → tout vide", () => {
    const r = evaluateBonusTiers(9_999_999, []);
    expect(r).toMatchObject({
      crossed: [],
      cashCrossedTotal: 0,
      natureCrossed: [],
      nextTier: null,
      viewsToNext: null,
    });
  });

  it("palier cash sans montant (malformé) → 0, pas de NaN", () => {
    const r = evaluateBonusTiers(3_000_000, [
      { seuilVues: 2_000_000, rewardType: "cash" },
    ]);
    expect(r.cashCrossedTotal).toBe(0);
    expect(Number.isNaN(r.cashCrossedTotal)).toBe(false);
  });
});

const round = (n: number) => Math.round(n * 100) / 100;

describe("estimateMissionEarnings — fiche mission (fixe/vidéo + CPM, sans bonus)", () => {
  // Pricing réel « Deal Créateur Face cam » (prod) : fixe 100$/60 vidéos, CPM 1,1.
  const DEAL: PricingSnapshot = {
    pricingId: "deal",
    montantFixe: 100,
    nbVideosCible: 60,
    tauxCPM: 1.1,
    seuilBonusVues: 0,
    montantBonus: 0,
  };

  it("fixe/vidéo + CPM ; ex. Marielle à 10k vues ≈ 12,67$ (et non 0$)", () => {
    const e = estimateMissionEarnings(DEAL, 10_000);
    expect(e.fixed).toBe(1.67); // 100 / 60
    expect(e.cpm).toBe(11); // 10 × 1,1
    expect(e.total).toBe(12.67);
  });

  it("le slider (vues) pilote la part CPM → l'estimation varie", () => {
    const at0 = estimateMissionEarnings(DEAL, 0);
    const at50k = estimateMissionEarnings(DEAL, 50_000);
    // À 0 vue : pas de CPM, total = fixe seul.
    expect(at0.cpm).toBe(0);
    expect(at0.total).toBe(at0.fixed);
    // Plus de vues → plus de CPM → total strictement supérieur.
    expect(at50k.cpm).toBe(55); // 50 × 1,1
    expect(at50k.total).toBeGreaterThan(at0.total);
    expect(at50k.cpm).toBe(assignmentCpm(DEAL, 50_000));
  });

  it("garde anti /0 : nbVideosCible invalide → fixe 0 (CPM seul)", () => {
    const bad: PricingSnapshot = { ...DEAL, nbVideosCible: 0 };
    const e = estimateMissionEarnings(bad, 10_000);
    expect(e.fixed).toBe(0);
    expect(e.total).toBe(11);
  });

  it("plafond 150 $/vidéo : estimation > 150 → capée (fixe gardé, CPM rogné)", () => {
    // CPM 1,1 × 1M/1000 = 1100 + fixe 1,67 → 1101,67 → 150.
    const e = estimateMissionEarnings(DEAL, 1_000_000);
    expect(e.total).toBe(150);
    expect(e.fixed).toBe(1.67);
    expect(e.cpm).toBe(148.33);
  });
});

describe("payableAssignmentViews — exclusion warmup (par POST)", () => {
  it("vidéo tout-warmup : payableViews 0, hasPayablePost false (exclue du fixe)", () => {
    const r = payableAssignmentViews([{ views: 100_000, isWarmup: true }]);
    expect(r).toEqual({ payableViews: 0, hasPayablePost: false });
  });

  it("aucun warmup : payableViews == Σ vues, hasPayablePost true → INCHANGÉ", () => {
    const r = payableAssignmentViews([
      { views: 5_000, isWarmup: false },
      { views: 3_000, isWarmup: false },
    ]);
    expect(r).toEqual({ payableViews: 8_000, hasPayablePost: true });
  });

  it("partiel : seules les vues NON-warmup comptent, la vidéo reste payable", () => {
    const r = payableAssignmentViews([
      { views: 5_000, isWarmup: false },
      { views: 100_000, isWarmup: true },
    ]);
    expect(r).toEqual({ payableViews: 5_000, hasPayablePost: true });
  });

  it("vidéo sans post (edge legacy) : compte pour le fixe (historique préservé)", () => {
    expect(payableAssignmentViews([])).toEqual({
      payableViews: 0,
      hasPayablePost: true,
    });
  });
});

/**
 * UN MAUVAIS POST ET LA MISSION N'EST PAS PAYÉE (arbitrage du 01/12/2026, cf
 * convex/missionPayBlock). Cas réel (export du 01/12) : mission du 10/11, Instagram à
 * 1 010 vues, TikTok « supprimé » jamais vu public — elle touchait le fixe.
 */
describe("payableAssignmentViews — un post fautif fait tomber la vidéo entière", () => {
  const MISSION_10_11: PublicationViews[] = [
    { views: 1_010, isWarmup: false }, // Instagram, bon
    { views: 0, isWarmup: false }, // TikTok, supprimé
  ];

  it("sans post fautif : payée au fixe, CPM sur les vues du bon post", () => {
    expect(payableAssignmentViews(MISSION_10_11)).toEqual({ payableViews: 1_010, hasPayablePost: true });
  });

  it("un post fautif : ni fixe ni CPM, même sur les vues du BON post", () => {
    const fautive = MISSION_10_11.map((p) => ({ ...p, blocksMissionPay: true }));
    expect(payableAssignmentViews(fautive)).toEqual({ payableViews: 0, hasPayablePost: false });
    // Un seul post marqué suffit (l'appelant les marque tous, la règle n'en exige qu'un).
    expect(
      payableAssignmentViews([{ ...MISSION_10_11[0] }, { ...MISSION_10_11[1], blocksMissionPay: true }]),
    ).toEqual({ payableViews: 0, hasPayablePost: false });
  });

  it("parité avec la réplique serveur (convex/pricing), qui paie réellement", () => {
    const cas: PublicationViews[][] = [
      [],
      MISSION_10_11,
      MISSION_10_11.map((p) => ({ ...p, blocksMissionPay: true })),
      [{ views: 25_800, isWarmup: false }, { views: 0, isWarmup: false, remunere: false }],
      [{ views: 4_376, isWarmup: true, remunere: true }, { views: 1_548, isWarmup: false }],
      [{ views: 100_000, isWarmup: true }],
      [{ views: 2_252, isWarmup: false, blocksMissionPay: true }, { views: 2_253, isWarmup: false }],
    ];
    for (const c of cas) {
      expect(convexPricing.payableAssignmentViews(c), JSON.stringify(c)).toEqual(payableAssignmentViews(c));
    }
  });
});

/**
 * Le CPM est payé sur les vues PAYABLES, qui incluent un post warmup RÉMUNÉRÉ
 * (exception historique). Rapporté aux seules vues PROMO, ce CPM-là gonflerait le
 * chiffre : numérateur et dénominateur doivent porter sur le même périmètre.
 */
describe("promoVideoCost — la paie warmup ne remonte jamais dans un coût promo", () => {
  it("aucun warmup rémunéré : fixe + CPM entier (cas courant, INCHANGÉ)", () => {
    expect(promoVideoCost(10, 40, 100_000, 100_000)).toBe(50);
  });

  it("vidéo MIXTE : seule la part du CPM gagnée en promo est retenue", () => {
    // 100k vues payées dont 25k promo → 25 % du CPM ; le fixe reste entier.
    expect(promoVideoCost(10, 40, 100_000, 25_000)).toBe(20);
  });

  it("le fixe est par VIDÉO : une vidéo promo le porte en entier", () => {
    expect(promoVideoCost(12, 0, 100_000, 1)).toBe(12);
  });

  it("vidéo publiée pas encore mesurée : rien à répartir, il reste le fixe", () => {
    expect(promoVideoCost(10, 40, 0, 0)).toBe(10);
  });

  it("vues promo bornées aux vues payées : jamais plus de 100 % du CPM", () => {
    expect(promoVideoCost(10, 40, 50_000, 999_999)).toBe(50);
  });

  it("aucune vue promo payée : le CPM tombe, le fixe subsiste", () => {
    expect(promoVideoCost(10, 40, 100_000, 0)).toBe(10);
  });
});

describe("warmup — un post warmup n'ajoute NI fixe, NI CPM, NI cumul palier", () => {
  const TIERS: BonusTier[] = [
    { seuilVues: 2_000_000, rewardType: "nature", libelle: "iPhone" },
    { seuilVues: 5_000_000, rewardType: "cash", montant: 500 },
  ];

  /**
   * Réplique la composition SERVEUR (convex/pricing) : chaque vidéo → vues
   * payables ; une vidéo tout-warmup est EXCLUE des items (donc du fixe) ; le
   * cumul de paliers = Σ des vues payables. C'est ce pipeline que le warmup doit
   * neutraliser.
   */
  function buildPay(
    videos: { snapshot: PricingSnapshot; pubs: PublicationViews[] }[],
  ): { payout: ReturnType<typeof computeMonthlyPayout>; cumul: number } {
    const payoutItems: PayoutItem[] = [];
    let cumul = 0;
    videos.forEach((vd, i) => {
      const { payableViews, hasPayablePost } = payableAssignmentViews(vd.pubs);
      cumul += payableViews;
      if (hasPayablePost) {
        payoutItems.push({
          assignmentId: `a${i}`,
          snapshot: vd.snapshot,
          totalViews: payableViews,
        });
      }
    });
    return { payout: computeMonthlyPayout(payoutItems), cumul };
  }

  it("vidéo entièrement warmup : 0 fixe, 0 CPM, 0 cumul, aucun palier franchi", () => {
    const { payout, cumul } = buildPay([
      { snapshot: P, pubs: [{ views: 3_000_000, isWarmup: true }] },
    ]);
    expect(payout.fixedTotal).toBe(0);
    expect(payout.cpmTotal).toBe(0);
    expect(payout.total).toBe(0);
    expect(cumul).toBe(0);
    // Même 3M de vues warmup ne débloquent AUCUN palier.
    expect(evaluateBonusTiers(cumul, TIERS).crossed).toHaveLength(0);
  });

  it("preuve a contrario : la MÊME vidéo NON-warmup paie et cumule bien", () => {
    const { payout, cumul } = buildPay([
      { snapshot: P, pubs: [{ views: 3_000_000, isWarmup: false }] },
    ]);
    expect(payout.fixedTotal).toBeGreaterThan(0);
    expect(payout.cpmTotal).toBeGreaterThan(0);
    expect(cumul).toBe(3_000_000);
    // 3M franchit le palier iPhone (2M) — que le warmup ci-dessus supprimait.
    expect(evaluateBonusTiers(cumul, TIERS).crossed).toHaveLength(1);
  });

  it("partiel : fixe compté UNE fois, CPM sur les seules vues payables (5000)", () => {
    const { payout, cumul } = buildPay([
      {
        snapshot: P,
        pubs: [
          { views: 5_000, isWarmup: false },
          { views: 100_000, isWarmup: true },
        ],
      },
    ]);
    // fixe = 1 vidéo × 100/60 = 1,67 (la vidéo reste payante).
    expect(payout.fixedTotal).toBe(1.67);
    // CPM sur 5000 vues (@2€/1000) = 10 — les 100k warmup sont EXCLUES.
    expect(payout.cpmTotal).toBe(10);
    // Cumul de paliers = 5000 (warmup exclu), pas 105 000.
    expect(cumul).toBe(5_000);
  });

  it("cumul multi-vidéos : les vues warmup ne franchissent pas le palier", () => {
    // 1,5M payable + 1,5M warmup. Sans warmup on serait à 3M (> 2M = iPhone) ;
    // avec, le cumul reste 1,5M → aucun palier.
    const { cumul } = buildPay([
      { snapshot: P, pubs: [{ views: 1_500_000, isWarmup: false }] },
      { snapshot: P, pubs: [{ views: 1_500_000, isWarmup: true }] },
    ]);
    expect(cumul).toBe(1_500_000);
    expect(evaluateBonusTiers(cumul, TIERS).crossed).toHaveLength(0);
  });
});

// ─── Cycle MIXTE : deux générations de snapshot sous le MÊME pricingId ───────
//
// Un pricing peut être ÉDITÉ EN PLACE (Snytch : 100 $/60 + 1,1 → 0 $/60 + 1,0).
// Les assignations déjà attribuées gardent leur snapshot FIGÉ, donc un même
// cycle mélange deux barèmes portant le même `pricingId`.
//
// L'implémentation précédente groupait sur ce seul id et lisait les termes de
// groupe sur `groupItems[0].snapshot` : la part fixe dépendait alors de l'ORDRE
// DES DOCUMENTS. Constaté en prod sur le cycle 1 de Kelly (7 anciennes +
// 12 nouvelles) : 69,50 $ ou 37,83 $ pour exactement les mêmes données.
//
// C'est le test qui aurait attrapé le bug, et celui qui l'empêche de revenir.

/** Ancien barème : 100 $ pour 60 vidéos (1,6667/vidéo), CPM 1,1. */
const ANCIEN: PricingSnapshot = {
  pricingId: "meme-id",
  montantFixe: 100,
  nbVideosCible: 60,
  tauxCPM: 1.1,
  seuilBonusVues: 0,
  montantBonus: 0,
};
/** Nouveau barème, MÊME pricingId : 0 $ de fixe, CPM 1,0. */
const NOUVEAU: PricingSnapshot = {
  ...ANCIEN,
  montantFixe: 0,
  tauxCPM: 1,
};

describe("computeMonthlyPayout — indépendance à l'ordre des documents", () => {
  const mixte: PayoutItem[] = [
    ...items(7, 10_000, ANCIEN, "vieux"),
    ...items(12, 2_000, NOUVEAU, "neuf"),
  ];

  it("l'ordre inverse donne EXACTEMENT le même total", () => {
    const direct = computeMonthlyPayout(mixte);
    const inverse = computeMonthlyPayout([...mixte].reverse());
    expect(inverse.total).toBe(direct.total);
    expect(inverse.fixedTotal).toBe(direct.fixedTotal);
    expect(inverse.cpmTotal).toBe(direct.cpmTotal);
  });

  it("toutes les permutations testées donnent le même total", () => {
    // Entrelacements variés : le bug ne se révélait que si un item d'une autre
    // génération passait en tête du groupe.
    const permutations: PayoutItem[][] = [
      mixte,
      [...mixte].reverse(),
      // alternance stricte
      mixte.filter((_, i) => i % 2 === 0).concat(mixte.filter((_, i) => i % 2 === 1)),
      // un « neuf » en tête, le reste inchangé
      [mixte[mixte.length - 1], ...mixte.slice(0, -1)],
      // un « vieux » en queue
      [...mixte.slice(1), mixte[0]],
    ];
    const totaux = permutations.map((p) => computeMonthlyPayout(p).total);
    expect(new Set(totaux).size).toBe(1);
  });

  it("chaque génération paie SON fixe, jamais celui du voisin", () => {
    const r = computeMonthlyPayout(mixte);
    // 7 vidéos à 1,6667 $ = 11,67 $ ; les 12 du barème à 0 $ n'ajoutent rien —
    // et surtout ne puisent pas dans le budget de 100 $ de l'ancien.
    expect(r.fixedTotal).toBe(11.67);
    // CPM par item, chacun à SON taux : 7×10 000×1,1/1000 + 12×2 000×1,0/1000.
    expect(r.cpmTotal).toBe(101);
  });

  it("deux groupes distincts sont exposés, un par génération", () => {
    const r = computeMonthlyPayout(mixte);
    expect(r.perPricing).toHaveLength(2);
    const budgets = r.perPricing.map((g) => g.montantFixe).sort((a, b) => a - b);
    expect(budgets).toEqual([0, 100]);
    // La somme des groupes fait le total (invariant d'affichage : le détail
    // par groupe ne doit jamais contredire le sous-total).
    const sommeFixe = r.perPricing.reduce((s, g) => s + g.fixed, 0);
    expect(Math.round(sommeFixe * 100) / 100).toBe(r.fixedTotal);
  });

  it("le CPM était DÉJÀ par vidéo — il reste inchangé, quel que soit l'ordre", () => {
    const direct = computeMonthlyPayout(mixte);
    const inverse = computeMonthlyPayout([...mixte].reverse());
    const cpmOf = (r: ReturnType<typeof computeMonthlyPayout>) =>
      Object.fromEntries(r.perAssignment.map((a) => [a.assignmentId, a.cpm]));
    expect(cpmOf(inverse)).toEqual(cpmOf(direct));
  });

  it("un cycle HOMOGÈNE est strictement inchangé (non-régression)", () => {
    // Le correctif ne doit rien bouger sur le cas normal : un seul barème.
    const r = computeMonthlyPayout(items(30, 5_000, ANCIEN));
    expect(r.fixedTotal).toBe(50); // 30 × 1,6667, sous le budget de 100
    expect(r.cpmTotal).toBe(165); // 30 × 5 000 × 1,1 / 1000
    expect(r.perPricing).toHaveLength(1);
  });

  it("le budget fixe reste plafonné PAR GÉNÉRATION", () => {
    // 80 vidéos à 1,6667 dépasseraient 133 $ : le budget de 100 $ borne, et la
    // seconde génération garde le sien (0 $) sans y toucher.
    const r = computeMonthlyPayout([
      ...items(80, 0, ANCIEN, "v"),
      ...items(5, 0, NOUVEAU, "n"),
    ]);
    expect(r.fixedTotal).toBe(100);
  });
});

/**
 * PART FIXE PAR VIDÉO — la moitié du coût que `perAssignment` ne disait pas.
 *
 * Elle existe pour le coût par MARCHÉ : le pays vit sur le COMPTE, un cran
 * sous la créatrice, donc la répartition a besoin du coût de CHAQUE vidéo. Un
 * second calcul de la part fixe hors du moteur finirait par diverger de celui
 * qui paie — d'où l'exposition plutôt qu'une reconstitution.
 */
describe("perAssignment.fixed — le coût d'UNE vidéo, moteur compris", () => {
  it("recolle au total du groupe, fixe et CPM confondus", () => {
    // 30 vidéos sur un contrat de 60 : le budget fixe n'est pas épuisé, et
    // chaque vidéo porte 1,67 $ de fixe + son CPM.
    const p = computeMonthlyPayout(items(30, 12_000));
    const somme = p.perAssignment.reduce((s, a) => s + a.fixed + a.cpm, 0);
    expect(round2(somme)).toBe(p.total);
    expect(round2(p.perAssignment.reduce((s, a) => s + a.fixed, 0))).toBe(
      p.fixedTotal,
    );
  });

  it("un barème au FIXE SEUL ne rend pas une vidéo gratuite", () => {
    // Le cas « Cintia - Brazil » : 0 de CPM, et pourtant la vidéo coûte.
    const FIXE_SEUL: PricingSnapshot = { ...P, tauxCPM: 0, montantFixe: 150, nbVideosCible: 30 };
    const p = computeMonthlyPayout(items(30, 800, FIXE_SEUL));
    expect(p.perAssignment.every((a) => a.cpm === 0)).toBe(true);
    expect(p.perAssignment[0].fixed).toBe(5);
    expect(round2(p.perAssignment.reduce((s, a) => s + a.fixed, 0))).toBe(150);
  });

  it("la vidéo plafonnée ne facture pas au-delà de 150 $", () => {
    // Assiette volontairement énorme (le cas Kelly relevé en prod) : le
    // dépassement est rogné sur le CPM, la part fixe reste due.
    const p = computeMonthlyPayout(items(1, 5_000_000));
    const a = p.perAssignment[0];
    expect(round2(a.fixed + a.cpm)).toBe(150);
    expect(a.fixed).toBeGreaterThan(0);
  });

  it("budget fixe ÉPUISÉ : la 31ᵉ vidéo d'un contrat de 30 ne porte aucun fixe", () => {
    const CONTRAT30: PricingSnapshot = { ...P, montantFixe: 90, nbVideosCible: 30, tauxCPM: 0 };
    const p = computeMonthlyPayout(items(31, 500, CONTRAT30));
    expect(p.perAssignment[30].fixed).toBe(0);
    expect(round2(p.perAssignment.reduce((s, a) => s + a.fixed, 0))).toBe(90);
  });
});

// ─── Parité lib/ ↔ convex/ du MOTEUR DE PAIE (règle A6) ─────────────────────
//
// `convex/pricing.ts` réplique computeMonthlyPayout / assignmentCpm parce qu'un
// module convex ne peut pas importer lib/. Cette parité n'était vérifiée par
// AUCUN test : les deux copies pouvaient diverger sur de l'ARGENT sans que rien
// ne casse. Le correctif d'ordre ci-dessus touchant les deux, on la verrouille.

/**
 * COÛT ENGAGÉ — ce que la période coûterait si la condition était remplie.
 *
 * Il ne paie personne : il sert au PILOTAGE (marge, RPM) d'un mois EN COURS.
 * Sans lui, un mois dont le seuil n'est pas encore franchi s'affiche à coût nul
 * et paraît excellent jusqu'à la seconde où il s'effondre.
 */
describe("engageOf — le coût d'un mois en cours", () => {
  const CONTRAT2: PricingSnapshot = {
    pricingId: "p-eng",
    montantFixe: 700,
    nbVideosCible: 60,
    tauxCPM: 0,
    seuilVuesFixe: 100_000,
    seuilBonusVues: 0,
    montantBonus: 0,
  };

  it("bloqué : le dû est 0, l'engagé est ce qu'on paiera si le seuil tombe", () => {
    const jeu = items(60, 1_000, CONTRAT2); // 60 000 < 100 000
    const base = computeMonthlyPayout(jeu);
    expect(base.total).toBe(0);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const eng = convexPricing.engageOf(jeu as any, base as any);
    expect(eng.total).toBe(700);
    // Le dénominateur du RPM suit le numérateur : les vues sont « achetées »
    // dans le scénario engagé, sinon la marge et le RPM décriraient deux
    // ensembles différents.
    expect(eng.billedViews).toBe(60_000);
  });

  it("non bloqué : l'engagé EST le dû, au centime près", () => {
    const jeu = items(60, 2_000, CONTRAT2); // 120 000 ≥ 100 000
    const base = computeMonthlyPayout(jeu);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const eng = convexPricing.engageOf(jeu as any, base as any);
    expect(base.total).toBe(700);
    expect(eng.total).toBe(700);
    expect(eng.billedViews).toBe(120_000);
  });

  it("aucune condition : rien à supposer, l'engagé est le dû", () => {
    const SANS = { ...CONTRAT2, seuilVuesFixe: undefined };
    const jeu = items(30, 10, SANS);
    const base = computeMonthlyPayout(jeu);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const eng = convexPricing.engageOf(jeu as any, base as any);
    expect(eng.total).toBe(base.total);
  });
});

/**
 * VIDÉOS EN PLUS — option B, tranchée le 04/12/2026 : le fixe reste réservé à
 * nos missions. Une vidéo postée à l'initiative du créateur ne prend une place
 * du fixe QUE pour remplacer une mission du même groupe restée sous le minimum ;
 * jamais la place d'une mission qui n'a pas été faite. Sinon : CPM et bonus.
 * Contrat de référence : 240 € pour 30 vidéos (8 €/vidéo), minimum 200 vues.
 */
describe("vidéos en plus (option B)", () => {
  const FR: PricingSnapshot = {
    pricingId: "p-fr-8",
    currency: "eur",
    montantFixe: 240,
    nbVideosCible: 30,
    tauxCPM: 0,
    minVuesParVideo: 200,
    seuilBonusVues: 0,
    montantBonus: 0,
  };
  const MIXTE: PricingSnapshot = { ...FR, pricingId: "p-mixte", tauxCPM: 1.1 };
  const mission = (id: string, v: number, s: PricingSnapshot = FR): PayoutItem => ({
    assignmentId: id, snapshot: s, totalViews: v,
  });
  const enPlus = (id: string, v: number, s: PricingSnapshot = FR): PayoutItem => ({
    assignmentId: id, snapshot: s, totalViews: v, extra: true,
  });
  const par = (r: ReturnType<typeof computeMonthlyPayout>) =>
    new Map(r.perAssignment.map((a) => [a.assignmentId, a]));

  it("remplace une mission restée sous le minimum : elle prend sa place dans le fixe", () => {
    const r = computeMonthlyPayout([
      mission("m-ok", 12_300),
      mission("m-sous", 140),
      enPlus("plus", 3_100),
    ]);
    const p = par(r);
    expect(p.get("plus")!.fixed).toBe(8);
    expect(p.get("plus")!.remplace).toBe("m-sous");
    expect(p.get("plus")!.extra).toBe(true);
    expect(p.get("m-sous")!.fixed).toBe(0);
    expect(r.fixedTotal).toBe(16);
    expect(r.perPricing[0]).toMatchObject({
      videoCount: 2, // les missions seulement
      videosSousMinimum: 1,
      extras: 1,
      extrasRemplacantes: 1,
    });
  });

  it("aucune mission sous le minimum : 0 de fixe, mais le CPM reste dû", () => {
    const r = computeMonthlyPayout([
      mission("m-1", 5_000, MIXTE),
      enPlus("plus", 4_000, MIXTE),
    ]);
    const p = par(r);
    expect(p.get("plus")!.fixed).toBe(0);
    expect(p.get("plus")!.remplace).toBeUndefined();
    expect(p.get("plus")!.cpm).toBe(4.4); // 4 000 × 1,1 / 1 000
    expect(r.perPricing[0].extrasRemplacantes).toBe(0);
  });

  it("ne prend JAMAIS la place d'une mission non faite, même avec du budget libre", () => {
    // 20 missions sur 30, toutes au-dessus du minimum : 80 € de budget restent,
    // mais aucune mission n'a perdu sa place — les vidéos en plus n'ont rien.
    const r = computeMonthlyPayout([
      ...Array.from({ length: 20 }, (_, i) => mission(`m-${i}`, 1_000 + i)),
      enPlus("plus-1", 9_000),
      enPlus("plus-2", 9_000),
    ]);
    expect(r.fixedTotal).toBe(160);
    expect(par(r).get("plus-1")!.fixed).toBe(0);
    expect(par(r).get("plus-2")!.fixed).toBe(0);
  });

  it("une place par mission sous le minimum, dans l'ordre des vidéos en plus", () => {
    const r = computeMonthlyPayout([
      ...Array.from({ length: 18 }, (_, i) => mission(`m-${i}`, 1_000)),
      mission("sous-a", 143),
      mission("sous-b", 87),
      enPlus("plus-1", 2_000),
      enPlus("plus-2", 2_000),
      enPlus("plus-3", 2_000),
    ]);
    const p = par(r);
    expect(p.get("plus-1")!.remplace).toBe("sous-a");
    expect(p.get("plus-2")!.remplace).toBe("sous-b");
    expect(p.get("plus-3")!.fixed).toBe(0);
    expect(p.get("plus-3")!.remplace).toBeUndefined();
    expect(r.fixedTotal).toBe(160); // 18 + 2 remplaçantes = 20 × 8 €
  });

  it("budget épuisé par les missions : la vidéo en plus n'a rien, même avec une mission sous le minimum", () => {
    // 31 missions pour un contrat de 30, dont 1 sous le minimum : les 30 autres
    // prennent tout le budget. La place libérée a déjà été reprise.
    const r = computeMonthlyPayout([
      mission("sous", 50),
      ...Array.from({ length: 30 }, (_, i) => mission(`m-${i}`, 1_000)),
      enPlus("plus", 50_000),
    ]);
    expect(r.fixedTotal).toBe(240);
    expect(par(r).get("plus")!.fixed).toBe(0);
    expect(par(r).get("plus")!.remplace).toBeUndefined();
  });

  it("une vidéo en plus elle-même sous le minimum ne remplace rien ; la suivante, si", () => {
    const r = computeMonthlyPayout([
      mission("sous", 143),
      enPlus("plus-faible", 150),
      enPlus("plus-forte", 3_000),
    ]);
    const p = par(r);
    expect(p.get("plus-faible")!.fixed).toBe(0);
    expect(p.get("plus-faible")!.sousMinimum).toBe(true);
    expect(p.get("plus-forte")!.remplace).toBe("sous");
    // Le compte « sous le minimum » reste celui des MISSIONS.
    expect(r.perPricing[0].videosSousMinimum).toBe(1);
  });

  it("l'ordre d'arrivée ne compte pas : les missions passent toujours avant", () => {
    const avant = computeMonthlyPayout([
      enPlus("plus", 3_000),
      ...Array.from({ length: 30 }, (_, i) => mission(`m-${i}`, 1_000)),
    ]);
    expect(avant.fixedTotal).toBe(240);
    expect(par(avant).get("plus")!.fixed).toBe(0);
    expect(par(avant).get("m-29")!.fixed).toBe(8);
    // Représentant de la ligne « Fixe » : une mission, pas la vidéo en plus.
    expect(avant.perPricing[0].firstAssignmentId).toBe("m-0");
  });

  it("les vues d'une vidéo en plus ne débloquent pas le seuil du fixe des missions", () => {
    const SEUIL: PricingSnapshot = { ...FR, pricingId: "p-seuil", minVuesParVideo: 0, seuilVuesFixe: 10_000 };
    const r = computeMonthlyPayout([
      mission("m-1", 4_000, SEUIL),
      enPlus("plus", 50_000, SEUIL),
    ]);
    expect(r.perPricing[0].groupViews).toBe(4_000);
    expect(r.perPricing[0].fixeBloque).toBe(true);
    expect(r.fixedTotal).toBe(0);
  });

  it("sans vidéo en plus, la sortie reste exactement celle d'avant (aucun champ ajouté)", () => {
    const r = computeMonthlyPayout([mission("m-ok", 1_000), mission("m-sous", 10)]);
    expect("extras" in r.perPricing[0]).toBe(false);
    expect(r.perAssignment.some((a) => "extra" in a || "remplace" in a)).toBe(false);
  });
});

describe("parité lib/ ↔ convex/ du moteur de paie (règle A6)", () => {
  const JEUX: { nom: string; items: PayoutItem[] }[] = [
    { nom: "vide", items: [] },
    { nom: "une vidéo", items: items(1, 5_000) },
    { nom: "sous le budget fixe", items: items(30, 12_000) },
    { nom: "au-dessus du budget fixe", items: items(75, 12_000) },
    { nom: "plafond 150 franchi", items: items(3, 1_000_000) },
    { nom: "vues nulles", items: items(4, 0) },
    { nom: "cycle mixte (deux générations)", items: [
      ...items(7, 10_000, ANCIEN, "vieux"),
      ...items(12, 2_000, NOUVEAU, "neuf"),
    ] },
    { nom: "seuil atteint", items: items(60, 1_700, {
      pricingId: "p-c", montantFixe: 700, nbVideosCible: 60, tauxCPM: 0,
      seuilVuesFixe: 100_000, seuilBonusVues: 0, montantBonus: 0,
    }) },
    { nom: "seuil manqué", items: items(60, 1_600, {
      pricingId: "p-c", montantFixe: 700, nbVideosCible: 60, tauxCPM: 0,
      seuilVuesFixe: 100_000, seuilBonusVues: 0, montantBonus: 0,
    }) },
    { nom: "minimum par vidéo, vidéos sous et au-dessus", items: [
      ...items(3, 143, {
        pricingId: "p-min", montantFixe: 240, nbVideosCible: 30, tauxCPM: 1.1,
        minVuesParVideo: 200, seuilBonusVues: 0, montantBonus: 0,
      }, "sous"),
      ...items(31, 4_210, {
        pricingId: "p-min", montantFixe: 240, nbVideosCible: 30, tauxCPM: 1.1,
        minVuesParVideo: 200, seuilBonusVues: 0, montantBonus: 0,
      }, "ok"),
      { assignmentId: "non-mesuree", totalViews: 0, viewsUnmeasured: true, snapshot: {
        pricingId: "p-min", montantFixe: 240, nbVideosCible: 30, tauxCPM: 1.1,
        minVuesParVideo: 200, seuilBonusVues: 0, montantBonus: 0,
      } },
    ] },
    { nom: "vidéos en plus (remplacement, hors forfait, ordre mélangé)", items: [
      { assignmentId: "plus-avant", totalViews: 2_500, extra: true, snapshot: {
        pricingId: "p-min", montantFixe: 240, nbVideosCible: 30, tauxCPM: 1.1,
        minVuesParVideo: 200, seuilBonusVues: 0, montantBonus: 0,
      } },
      ...items(2, 143, {
        pricingId: "p-min", montantFixe: 240, nbVideosCible: 30, tauxCPM: 1.1,
        minVuesParVideo: 200, seuilBonusVues: 0, montantBonus: 0,
      }, "sous"),
      ...items(20, 4_210, {
        pricingId: "p-min", montantFixe: 240, nbVideosCible: 30, tauxCPM: 1.1,
        minVuesParVideo: 200, seuilBonusVues: 0, montantBonus: 0,
      }, "ok"),
      ...items(3, 9_000, {
        pricingId: "p-min", montantFixe: 240, nbVideosCible: 30, tauxCPM: 1.1,
        minVuesParVideo: 200, seuilBonusVues: 0, montantBonus: 0,
      }, "plus").map((it) => ({ ...it, extra: true })),
    ] },
    { nom: "cycle mixte inversé", items: [
      ...items(12, 2_000, NOUVEAU, "neuf"),
      ...items(7, 10_000, ANCIEN, "vieux"),
    ] },
  ];

  for (const { nom, items: jeu } of JEUX) {
    it(`résultats identiques — ${nom}`, () => {
      const a = computeMonthlyPayout(jeu);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const b = convexPricing.computeMonthlyPayout(jeu as any);
      expect(b.fixedTotal).toBe(a.fixedTotal);
      expect(b.cpmTotal).toBe(a.cpmTotal);
      expect(b.total).toBe(a.total);
      expect(b.perAssignment).toEqual(a.perAssignment);
      expect(b.perPricing).toEqual(a.perPricing);
    });
  }

  it("assignmentCpm identique, plafond MAX_PAY_PER_VIDEO_EUR identique", () => {
    for (const views of [0, 1, 999, 1_000, 123_456, 10_000_000]) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect(convexPricing.assignmentCpm(P as any, views)).toBe(
        assignmentCpm(P, views),
      );
    }
    expect(convexPricing.MAX_PAY_PER_VIDEO_EUR).toBe(MAX_PAY_PER_VIDEO_EUR);
  });
});

/**
 * VUES FACTURÉES — l'assiette qui a réellement produit le CPM versé.
 *
 * Cas de prod (03/09/2026) : la vidéo `ms77fbjfaw5dev7wk84vgt2mms8dfv12` de
 * Kelly, barème montantFixe=0 / nbVideosCible=60 / tauxCPM=1, avec 379 898 vues
 * payables retenues. Le CPM brut vaut 379,90 $, plafonné à 150 $ — soit 229 898
 * vues qui ne coûtent RIEN. Elles pesaient pourtant au dénominateur du RPM :
 * +107 400 vues en 24 h avaient fait tomber le RPM d'août de 1,88 € à 1,69 €
 * pour 0 $ de dépense.
 */
describe("billedViews — vues réellement facturées", () => {
  const snap = (over: Partial<PricingSnapshot> = {}): PricingSnapshot => ({
    pricingId: "p1",
    montantFixe: 0,
    nbVideosCible: 60,
    tauxCPM: 1,
    ...over,
  });

  it("vidéo PLAFONNÉE : ne facture que les vues jusqu'au plafond", () => {
    const r = computeMonthlyPayout([
      { assignmentId: "a1", snapshot: snap(), totalViews: 379_898 },
    ]);
    expect(r.perAssignment[0].cpm).toBe(MAX_PAY_PER_VIDEO_EUR);
    // 150 $ à 1 $/1000 = 150 000 vues facturées, pas 379 898.
    expect(r.perAssignment[0].billedViews).toBe(150_000);
    // L'assiette AVANT plafond reste exposée telle quelle.
    expect(r.perAssignment[0].totalViews).toBe(379_898);
  });

  it("vidéo SOUS le plafond : facture TOUTES ses vues (assertion de présence)", () => {
    // Contre-test : une implémentation qui plafonnerait tout le monde le passerait
    // si on ne vérifiait que le cas capé.
    const r = computeMonthlyPayout([
      { assignmentId: "a1", snapshot: snap(), totalViews: 12_100 },
    ]);
    expect(r.perAssignment[0].cpm).toBe(12.1);
    expect(r.perAssignment[0].billedViews).toBe(12_100);
  });

  it("la part FIXE abaisse le seuil de facturation", () => {
    // fixe 100/60 = 1,6667 $/vidéo → il ne reste que 148,3333 $ de CPM avant le
    // plafond, soit 148 333 vues à 1 $/1000 (et non 150 000). Le SEUIL est exact,
    // il ne se déduit pas du CPM arrondi au centime (148,33 rendrait 148 330).
    const r = computeMonthlyPayout([
      { assignmentId: "a1", snapshot: snap({ montantFixe: 100 }), totalViews: 300_000 },
    ]);
    expect(r.perAssignment[0].cpm).toBe(148.33);
    expect(r.perAssignment[0].billedViews).toBe(148_333);
  });

  it("FIXE SEUL (tauxCPM nul) : la vidéo est un forfait, TOUTES ses vues comptent", () => {
    // Barème réel de « Cintia - Brazil » : 150 $ / 30 vidéos = 5 $/vidéo, 0 CPM.
    // La paie ne bouge pas d'un centime avec les vues, mais elles sont bel et bien
    // ACHETÉES par ce forfait : les exclure rendait la créatrice invisible au RPM
    // alors que son coût pesait sur la marge.
    const r = computeMonthlyPayout([
      { assignmentId: "a1", snapshot: snap({ tauxCPM: 0, montantFixe: 150, nbVideosCible: 30 }), totalViews: 500_000 },
    ]);
    expect(r.perAssignment[0].cpm).toBe(0);
    expect(r.perAssignment[0].billedViews).toBe(500_000);
  });

  it("FIXE SEUL, budget ÉPUISÉ : plus rien n'est payé, donc aucune vue achetée", () => {
    // Barème à 2 vidéos : la 3e ne touche ni fixe (budget consommé) ni CPM. Sans
    // ce cas, la règle du forfait offrirait des vues gratuites au dénominateur.
    const sn = snap({ tauxCPM: 0, montantFixe: 10, nbVideosCible: 2 });
    const r = computeMonthlyPayout([
      { assignmentId: "a1", snapshot: sn, totalViews: 1_000 },
      { assignmentId: "a2", snapshot: sn, totalViews: 1_000 },
      { assignmentId: "a3", snapshot: sn, totalViews: 1_000 },
    ]);
    expect(r.fixedTotal).toBe(10);
    expect(r.perAssignment.map((a) => a.billedViews)).toEqual([1_000, 1_000, 0]);
  });

  it("zéro vue : zéro facturée (borne basse)", () => {
    const r = computeMonthlyPayout([
      { assignmentId: "a1", snapshot: snap(), totalViews: 0 },
    ]);
    expect(r.perAssignment[0].billedViews).toBe(0);
  });

  it("billedViews <= totalViews, TOUJOURS", () => {
    for (const v of [0, 1, 999, 149_999, 150_000, 150_001, 379_898, 10_000_000]) {
      const r = computeMonthlyPayout([{ assignmentId: "a", snapshot: snap(), totalViews: v }]);
      expect(r.perAssignment[0].billedViews).toBeLessThanOrEqual(v);
    }
  });
});

/**
 * COÛT D'UNE VIDÉO LU DEPUIS LE BREAKDOWN — le « on sait / on ne sait pas ».
 *
 * Cas de prod du 2026-09-05 : deux vidéos de Veljko (barème fixe 0 / CPM 1,5),
 * dont les 4 posts promo ont été passés à `remunere = false` entre le 03 et le
 * 05/09. Sans post rémunéré, le moteur de paie les exclut ; le hub concluait
 * « coût inconnu » et posait `costs.promo = null`, ce qui éteignait d'un coup
 * « Coût d'acquisition », « RPM coût » et « Écart ».
 */
describe("assignmentCostFromBreakdown", () => {
  const base = {
    hasPricingSnapshot: true,
    video: null as convexPricing.VideoCost | null,
    hasPayablePost: true,
    payableViews: 0,
    promoPaidViews: 0,
  };

  it("vidéo RETIRÉE de la paie : coût CONNU, et il vaut zéro", () => {
    // ms74vmvhyrw9 — 75 139 vues promo, aucun post rémunéré, absente du breakdown.
    expect(
      convexPricing.assignmentCostFromBreakdown({
        ...base,
        hasPayablePost: false,
        payableViews: 0,
        promoPaidViews: 0,
      }),
    ).toEqual({ cost: 0, promoCost: 0 });
  });

  it("vidéo LEGACY (aucun barème figé) : coût réellement inconnu", () => {
    // Contre-test : le `null` doit survivre là où il est justifié, sinon on
    // remplacerait une carte éteinte par un chiffre faux.
    expect(
      convexPricing.assignmentCostFromBreakdown({ ...base, hasPricingSnapshot: false }),
    ).toEqual({ cost: null, promoCost: null });
  });

  it("anomalie : barème figé, posts rémunérés, mais absente du breakdown → inconnu", () => {
    expect(
      convexPricing.assignmentCostFromBreakdown({ ...base, hasPayablePost: true }),
    ).toEqual({ cost: null, promoCost: null });
  });

  it("vidéo PRÉSENTE dans le breakdown : son coût de paie (assertion de présence)", () => {
    // Barème 100 $/60 vidéos = 1,6667 $/vidéo, CPM 42,83 $, toutes les vues
    // payables sont promo → promoCost = cost.
    expect(
      convexPricing.assignmentCostFromBreakdown({
        ...base,
        video: { cost: 44.4967, fixed: 1.6667, cpm: 42.83 },
        payableViews: 42_829,
        promoPaidViews: 42_829,
      }),
    ).toEqual({ cost: 44.5, promoCost: 44.5 });
  });

  it("vidéo MIXTE promo + warmup rémunéré : le CPM est proratisé, le fixe non", () => {
    // La garde de promoVideoCost : seule la part promo du CPM entre au numérateur
    // d'un ratio dont le dénominateur est en vues promo.
    expect(
      convexPricing.assignmentCostFromBreakdown({
        ...base,
        video: { cost: 12, fixed: 2, cpm: 10 },
        payableViews: 1_000,
        promoPaidViews: 250,
      }),
    ).toEqual({ cost: 12, promoCost: 4.5 });
  });

  it("fixe ENGAGÉ sans poids (seuil pas franchi) : promo en entier, plus zéro", () => {
    // Mois en cours, barème à seuil : le moteur bloque tout le fixe (fixe 0,
    // CPM 0 par vidéo) et videoCostsOfMonth répartit l'engagé à parts égales,
    // 22,50 $ ici. Un fixe est par VIDÉO : la vidéo promo le porte en entier.
    expect(
      convexPricing.assignmentCostFromBreakdown({
        ...base,
        video: { cost: 22.5, fixed: 0, cpm: 0 },
        payableViews: 3_917,
        promoPaidViews: 3_917,
      }),
    ).toEqual({ cost: 22.5, promoCost: 22.5 });
  });

  it("vidéo payée par son seul bonus : le bonus entier, comme l'onglet Pays", () => {
    expect(
      convexPricing.assignmentCostFromBreakdown({
        ...base,
        video: { cost: 50, fixed: 0, cpm: 0, bonus: 50 },
        payableViews: 61_388,
        promoPaidViews: 61_388,
      }),
    ).toEqual({ cost: 50, promoCost: 50 });
  });
});

/**
 * COÛT PAR VIDÉO = CE QUE LA PAIE IMPUTE — cas de la prod du 2026-09-19.
 *
 * La Vue d'ensemble facturait le fixe du CONTRAT à chaque vidéo : Kelly, 76
 * vidéos au-delà de son budget d'août, coûtait 126,92 $ de plus dans Analytics
 * que dans la Rentabilité, pour de l'argent qu'on ne lui verse pas.
 */
describe("videoCostsOfMonth", () => {
  const snap = (over: Partial<PricingSnapshot> = {}): PricingSnapshot => ({
    pricingId: "p-kelly",
    montantFixe: 100,
    nbVideosCible: 60,
    tauxCPM: 1.2,
    ...over,
  });
  const cost = (m: Map<string, convexPricing.VideoCost>) =>
    [...m.values()].reduce((s, v) => s + v.cost, 0);
  // Snapshot côté lib (pricingId en string) → forme convex (Id) : même objet.
  type ConvexItems = Parameters<typeof convexPricing.computeMonthlyPayout>[0];
  const asConvex = (items: unknown) => items as ConvexItems;

  it("au-delà du budget fixe, la vidéo ne coûte plus que son CPM", () => {
    // 62 vidéos sur un contrat de 60 : les deux dernières n'ont plus de fixe.
    const items = Array.from({ length: 62 }, (_, i) => ({
      assignmentId: `v${i}`,
      snapshot: snap(),
      totalViews: 3_817 + i * 211,
    }));
    const p = convexPricing.computeMonthlyPayout(asConvex(items));
    const m = convexPricing.videoCostsOfMonth({ ...p, engage: { total: p.total } }, false);
    // Présence : une vidéo DANS le budget porte bien son fixe.
    expect(m.get("v0")!.fixed).toBeCloseTo(100 / 60, 4);
    expect(m.get("v61")!.fixed).toBe(0);
    expect(m.get("v61")!.cost).toBeCloseTo((3_817 + 61 * 211) * 1.2 / 1000, 1);
    // Et la somme des vidéos recolle au total que la paie verse.
    expect(cost(m)).toBeCloseTo(p.total, 2);
    // Ce que l'ancien calcul facturait : un fixe par vidéo, budget ignoré.
    expect(62 * (100 / 60) + p.cpmTotal - p.total).toBeGreaterThan(3.3);
  });

  it("mois EN COURS : le coût engagé, même quand le seuil bloque tout le fixe", () => {
    // Barème à fixe seul conditionné à 50 000 vues, seuil pas franchi : le dû
    // vaut 0, aucune vidéo n'a de poids — l'engagé ne doit pas disparaître.
    const items = [
      { assignmentId: "j1", snapshot: snap({ tauxCPM: 0, montantFixe: 31, nbVideosCible: 2, seuilVuesFixe: 50_000 }), totalViews: 4_318 },
      { assignmentId: "j2", snapshot: snap({ tauxCPM: 0, montantFixe: 31, nbVideosCible: 2, seuilVuesFixe: 50_000 }), totalViews: 2_907 },
    ];
    const p = convexPricing.computeMonthlyPayout(asConvex(items));
    expect(p.total).toBe(0);
    const engage = convexPricing.engageOf(asConvex(items), p);
    expect(engage.total).toBe(31);
    const enCours = convexPricing.videoCostsOfMonth({ ...p, engage }, true);
    expect(cost(enCours)).toBeCloseTo(31, 2);
    // Mois clos : c'est le DÛ qui compte, et il est nul.
    expect(cost(convexPricing.videoCostsOfMonth({ ...p, engage }, false))).toBe(0);
  });
});

/**
 * BONUS PAR VIDÉO — chaque vidéo jugée SEULE sur ses vues retenues.
 *
 * Jeux à la forme de la prod : vues non rondes (relevés Apify), montants à
 * décimales, grille saisie dans le désordre. La grille de référence est celle
 * de la demande : 50 k → 10, 100 k → 20, plus un sommet à 500 k.
 */
describe("evaluateVideoBonus — bonus par vidéo", () => {
  const GRILLE = (cumulative: boolean): VideoBonusGrid => ({
    // Saisie dans le désordre, comme un admin qui ajoute un palier après coup.
    tiers: [
      { seuilVues: 100_000, montant: 20 },
      { seuilVues: 500_000, montant: 47.5 },
      { seuilVues: 50_000, montant: 10 },
    ],
    cumulative,
  });

  it("cumulables : une vidéo à 123 457 vues touche 10 + 20 = 30", () => {
    const ev = evaluateVideoBonus(123_457, GRILLE(true));
    expect(ev.amount).toBe(30);
    expect(ev.crossed.map((t) => t.seuilVues)).toEqual([50_000, 100_000]);
    expect(ev.nextTier?.seuilVues).toBe(500_000);
    expect(ev.viewsToNext).toBe(376_543);
  });

  it("non cumulables : la même vidéo ne touche que le seuil le plus haut, 20", () => {
    expect(evaluateVideoBonus(123_457, GRILLE(false)).amount).toBe(20);
  });

  it("la bascule est au seuil PILE (≥), pas une vue après", () => {
    expect(videoBonusAmount(GRILLE(false), 49_999)).toBe(0);
    expect(videoBonusAmount(GRILLE(false), 50_000)).toBe(10);
    expect(videoBonusAmount(GRILLE(true), 500_000)).toBe(77.5);
    expect(videoBonusAmount(GRILLE(false), 500_000)).toBe(47.5);
  });

  it("sous le premier seuil : 0, et le prochain palier est le premier", () => {
    const ev = evaluateVideoBonus(38_214, GRILLE(true));
    expect(ev.amount).toBe(0);
    expect(ev.crossed).toEqual([]);
    expect(ev.nextTier).toEqual({ seuilVues: 50_000, montant: 10 });
  });

  it("aucune grille (tous les barèmes d'avant) : 0 à toutes les vues", () => {
    expect(videoBonusAmount(null, 9_876_543)).toBe(0);
    expect(videoBonusAmount(undefined, 9_876_543)).toBe(0);
    expect(videoBonusAmount({ tiers: [], cumulative: true }, 9_876_543)).toBe(0);
  });

  it("vues négatives (relevé corrompu) : traitées comme 0, jamais un bonus", () => {
    expect(videoBonusAmount(GRILLE(true), -12)).toBe(0);
  });

  it("parité lib/ ↔ convex/ (règle A6) sur toute la plage", () => {
    for (const cumulative of [true, false]) {
      for (const views of [0, 1, 49_999, 50_000, 73_118, 100_000, 123_457, 499_999, 500_000, 7_654_321]) {
        const lib = evaluateVideoBonus(views, GRILLE(cumulative));
        const srv = convexPricing.evaluateVideoBonus(views, GRILLE(cumulative));
        expect(srv).toEqual(lib);
        expect(convexPricing.videoBonusAmount(GRILLE(cumulative), views)).toBe(
          videoBonusAmount(GRILLE(cumulative), views),
        );
      }
    }
  });
});

describe("coût par vidéo — le bonus par vidéo va à SA vidéo", () => {
  type ConvexItems = Parameters<typeof convexPricing.computeMonthlyPayout>[0];
  const SNAP: PricingSnapshot = {
    pricingId: "p-bv",
    montantFixe: 100,
    nbVideosCible: 60,
    tauxCPM: 1.1,
  };

  it("videoCostsOfMonth : Σ vidéos = fixe + CPM + Σ bonus, et le bonus n'est qu'à la sienne", () => {
    const items = [
      { assignmentId: "b1", snapshot: SNAP, totalViews: 123_457 },
      { assignmentId: "b2", snapshot: SNAP, totalViews: 8_312 },
    ];
    const p = convexPricing.computeMonthlyPayout(items as unknown as ConvexItems);
    const sans = convexPricing.videoCostsOfMonth({ ...p, engage: { total: p.total } }, false);
    const avec = convexPricing.videoCostsOfMonth(
      {
        ...p,
        engage: { total: p.total },
        videoBonuses: [{ assignmentId: "b1", montant: 30 }],
      },
      false,
    );
    // Présence : b1 porte bien 30 de plus, et le bonus est exposé à part.
    expect(avec.get("b1")!.cost - sans.get("b1")!.cost).toBeCloseTo(30, 6);
    expect(avec.get("b1")!.bonus).toBe(30);
    // Absence : b2 ne prend rien du bonus de sa voisine.
    expect(avec.get("b2")!.cost).toBeCloseTo(sans.get("b2")!.cost, 6);
    expect(avec.get("b2")!.bonus).toBeUndefined();
    const total = [...avec.values()].reduce((s, v) => s + v.cost, 0);
    expect(total).toBeCloseTo(p.total + 30, 2);
  });

  it("assignmentCostFromBreakdown : le bonus entre EN ENTIER au coût promo", () => {
    // Vidéo mixte : 1/4 des vues payables en promo. Le prorata s'applique au
    // fixe + CPM, jamais au bonus (gagné sur du promo par construction).
    const r = convexPricing.assignmentCostFromBreakdown({
      hasPricingSnapshot: true,
      video: { cost: 51.67, fixed: 1.67, cpm: 20, bonus: 30 },
      hasPayablePost: true,
      payableViews: 80_000,
      promoPaidViews: 20_000,
    });
    expect(r.cost).toBe(51.67);
    // fixe entier (1,67) + CPM × 1/4 (5) = 6,67 de part promo sur 21,67 ; +30.
    expect(r.promoCost).toBeCloseTo(21.67 * (6.67 / 21.67) + 30, 2);
  });
});
