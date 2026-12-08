import { describe, expect, it } from "vitest";
import {
  agregatsFenetre,
  computeDelta,
  coutOuvertJusquau,
  ecartDashboardWhop,
  fenetreUnitaire,
  revenuParOrigine,
  serieCoutAcquisition,
  valeurClient,
  type CohorteFenetre,
  type EntreesEconomieUnitaire,
} from "../convex/unitEconomics";
import { whopWithoutAppAccess } from "../convex/analyticsHubMath";

// Forme de la prod Snytch : revenu en euros, paie en dollars, taux 0,86 sur le projet.
const FX = { payCurrency: "usd", revenueCurrency: "eur", fxRateToRevenue: 0.86 };
const W = { from: "2026-09-01", to: "2026-09-30" };

function ligne(day: string, cost: number | null, promo = true, promoViews = 12_347) {
  return {
    day,
    creatorId: "c1",
    creatorName: "Inès Moreau",
    promoViews: promo ? promoViews : 0,
    payableViews: promoViews,
    hasPromoPost: promo,
    cost,
    promoCost: promo ? cost : 0,
  };
}

const base: EntreesEconomieUnitaire = {
  dailyPaidClients: [
    { day: "2026-08-31", clients: 4 }, // hors fenêtre
    { day: "2026-09-03", clients: 2 },
    { day: "2026-09-17", clients: 1 },
  ],
  revenu: {
    configured: true,
    mixedCurrency: false,
    dailyNet: [
      { day: "2026-08-31", net: 73.48 }, // hors fenêtre
      { day: "2026-09-03", net: 36.74 },
      { day: "2026-09-12", net: 7.24 },
      { day: "2026-09-17", net: 18.37 },
    ],
  },
  attributionRows: [
    ligne("2026-09-02", 41.27),
    ligne("2026-09-10", 23.45, false), // warmup : coût complet, pas d'acquisition
    ligne("2026-10-01", 99), // hors fenêtre
  ],
  promoBonusByDay: [{ day: "2026-09-15", amount: 15 }],
  fx: FX,
  suspendu: false,
};

describe("agregatsFenetre — la Vue d'ensemble", () => {
  it("revenu, coût converti, marge, puis tout ÷ les clients acquis de la fenêtre", () => {
    const a = agregatsFenetre(base, W);
    expect(a.clients).toBe(3);
    expect(a.net).toBeCloseTo(62.35, 10);
    // (41,27 + 23,45 + 15) $ × 0,86 = 68,56 €
    expect(a.costAll).toMatchObject({ value: 68.56, currency: "eur", converted: true, sourceValue: 79.72 });
    expect(a.marge).toBe(-6.21);
    // (41,27 + 15) / 3 = 18,76 $ → 16,13 €
    expect(a.acquisition).toMatchObject({ value: 16.13, sourceValue: 18.76 });
    // 41,27 + 15 = 56,27 $ → 48,39 €
    expect(a.acquisitionTotal).toMatchObject({ value: 48.39, sourceValue: 56.27, converted: true });
    // (41,27 + 23,45 + 15) / 3 = 26,57 $ → 22,85 €
    expect(a.fullEngine).toMatchObject({ value: 22.85, sourceValue: 26.57 });
    expect(a.viewsPer).toBe(4116); // 12 347 vues promo / 3
  });

  it("garde-fou en écart : aucune division, les totaux restent", () => {
    const a = agregatsFenetre({ ...base, suspendu: true }, W);
    expect(a.marge).toBe(-6.21);
    expect(a.canDivide).toBe(false);
    expect([a.acquisition, a.fullEngine, a.viewsPer]).toEqual([null, null, null]);
  });

  it("sans taux de change : coût en dollars, et aucune différence entre deux monnaies", () => {
    const a = agregatsFenetre({ ...base, fx: { ...FX, fxRateToRevenue: null } }, W);
    expect(a.costAll).toMatchObject({ value: 79.72, currency: "usd", converted: false, rate: null });
    expect(a.acquisition?.currency).toBe("usd");
    expect(a.marge).toBeNull();
  });

  it("même devise des deux côtés : rien à convertir, tout se soustrait", () => {
    const a = agregatsFenetre(
      { ...base, fx: { payCurrency: "eur", revenueCurrency: "EUR", fxRateToRevenue: null } },
      W,
    );
    expect(a.costAll).toMatchObject({ value: 79.72, converted: false, rate: 1 });
    expect(a.marge).toBe(-17.37);
  });

  it("un coût par vidéo inconnu : aucun total (jamais une somme autour du trou)", () => {
    const a = agregatsFenetre({ ...base, attributionRows: [...base.attributionRows, ligne("2026-09-20", null)] }, W);
    expect(a.costAll).toBeNull();
    expect(a.marge).toBeNull();
    expect(a.acquisition).toBeNull();
  });

  it("multi-devise non convertible : pas de revenu, donc pas de marge", () => {
    const a = agregatsFenetre({ ...base, revenu: { ...base.revenu!, mixedCurrency: true } }, W);
    expect([a.net, a.marge]).toEqual([null, null]);
  });

  it("aucun client sur la fenêtre : rien n'est divisé", () => {
    const a = agregatsFenetre(base, { from: "2026-09-04", to: "2026-09-16" });
    expect(a.clients).toBe(0);
    expect(a.canDivide).toBe(false);
  });
});

// ─── Ce que rapporte un client ───────────────────────────────────────────────

/**
 * Relevé Snytch du 2026-12-08, fenêtre du 11/11 au 08/12 (4 semaines) : 2 546,08 €
 * payés aux créateurs pour les vidéos promo publiées, 128 nouveaux clients
 * (personnes), 190 abonnements pris (anciens clients revenus compris), 2 516,46 €
 * encaissés à ce jour par ces abonnements, 14,99 € projetés par abonnement à 32 %
 * de renouvellement. Paie et revenu en euros pour isoler le calcul du change.
 */
const SNYTCH_0812: EntreesEconomieUnitaire = {
  dailyPaidClients: [{ day: "2026-11-20", clients: 128 }],
  revenu: {
    configured: true,
    mixedCurrency: false,
    // Encaissé DANS la fenêtre, renouvellements de clients plus anciens compris :
    // c'est ce que l'ancienne équation divisait par les nouveaux clients.
    dailyNet: [{ day: "2026-11-20", net: 5_374.4 }],
  },
  attributionRows: [ligne("2026-11-20", 2_546.08, true, 1_680_256)],
  promoBonusByDay: [],
  fx: { payCurrency: "eur", revenueCurrency: "eur", fxRateToRevenue: null },
  suspendu: false,
};
const W_0812 = { from: "2026-11-11", to: "2026-12-08" };
const COHORTE_0812: CohorteFenetre = {
  payingMembers: 190,
  securedMembers: 190,
  netTotal: 2_516.46,
  projectedPerClientResolved: 14.99,
  renewalRateResolved: 0.32,
  resolvedDueCount: 61,
  securedCurrencies: ["eur"],
  atRiskOnlyMembers: 0,
};

describe("fenetreUnitaire — 4 semaines au moins", () => {
  it("une semaine choisie : les 4 semaines qui finissent avec elle", () => {
    expect(fenetreUnitaire({ from: "2026-12-02", to: "2026-12-08" }, { first: "2026-07-23", last: "2026-12-08" })).toEqual(
      W_0812,
    );
  });

  it("4 semaines ou plus : la période choisie, telle quelle", () => {
    const w = { from: "2026-09-10", to: "2026-12-08" };
    expect(fenetreUnitaire(w, { first: "2026-07-23", last: "2026-12-08" })).toEqual(w);
    expect(fenetreUnitaire(W_0812, null)).toEqual(W_0812);
  });

  it("jamais avant le 1er jour de données", () => {
    expect(fenetreUnitaire({ from: "2026-07-28", to: "2026-07-30" }, { first: "2026-07-23", last: "2026-12-08" })).toEqual({
      from: "2026-07-23",
      to: "2026-07-30",
    });
  });
});

describe("coutOuvertJusquau — le coût d'une fenêtre court jusqu'à J+30", () => {
  it("vidéos du 08/12 : CPM et bonus courent jusqu'au 07/01", () => {
    expect(coutOuvertJusquau(W_0812, "2026-12-08")).toBe("2027-01-07");
  });

  it("passé J+30 : le coût est figé, rien à dire", () => {
    expect(coutOuvertJusquau(W_0812, "2027-01-07")).toBeNull();
    expect(coutOuvertJusquau(null, "2026-12-08")).toBeNull();
  });
});

describe("valeurClient — la cohorte, pas l'encaissé de la période", () => {
  it("Snytch 08/12 : 22,25 € − 19,89 € = 2,36 € par client, 1,12× projeté, 0,99× encaissé", () => {
    const unit = agregatsFenetre(SNYTCH_0812, W_0812);
    expect(unit.clients).toBe(128);
    expect(unit.acquisition).toMatchObject({ value: 19.89, currency: "eur" });
    expect(unit.acquisitionTotal).toMatchObject({ value: 2_546.08 });
    expect(unit.viewsPer).toBe(13_127);
    expect(valeurClient(unit, COHORTE_0812)).toEqual({
      abonnements: 190,
      encaisse: 2_516.46,
      projete: 2_848.1, // 14,99 × 190
      tauxRenouvellement: 0.32,
      valeurEncaissee: 19.66,
      valeurProjetee: 22.25,
      valeur: 22.25,
      projetee: true,
      margeParClient: 2.36,
      retourProjete: 1.12,
      retourEncaisse: 0.99,
    });
  });

  it("le revenu encaissé DANS la période n'entre pas dans la valeur", () => {
    // 5 374,40 € encaissés dans la fenêtre ÷ 128 = 41,99 € : l'ancien calcul
    // en tirait un retour de 2,1×. La valeur ne bouge pas quand il change.
    const unit = agregatsFenetre(SNYTCH_0812, W_0812);
    expect(unit.net).toBe(5_374.4);
    const autre = agregatsFenetre(
      { ...SNYTCH_0812, revenu: { ...SNYTCH_0812.revenu!, dailyNet: [{ day: "2026-11-20", net: 100 }] } },
      W_0812,
    );
    expect(valeurClient(autre, COHORTE_0812)).toEqual(valeurClient(unit, COHORTE_0812));
  });

  it("moins de 10 échéances tranchées : aucune projection, la valeur est l'encaissé", () => {
    const unit = agregatsFenetre(SNYTCH_0812, W_0812);
    const v = valeurClient(unit, { ...COHORTE_0812, resolvedDueCount: 9 });
    expect(v).toMatchObject({
      projete: null,
      tauxRenouvellement: null,
      valeurProjetee: null,
      valeur: 19.66,
      projetee: false,
      margeParClient: -0.23,
      retourProjete: null,
      retourEncaisse: 0.99,
    });
  });

  it("la projection ne descend jamais sous ce qui est déjà encaissé", () => {
    const unit = agregatsFenetre(SNYTCH_0812, W_0812);
    // 12 € × 190 = 2 280 € < 2 516,46 € déjà encaissés.
    const v = valeurClient(unit, { ...COHORTE_0812, projectedPerClientResolved: 12 });
    expect(v).toMatchObject({ projete: 2_516.46, valeurProjetee: 19.66, valeur: 19.66 });
  });

  it("garde-fou en écart : rien n'est divisé, les totaux de la cohorte restent", () => {
    const unit = agregatsFenetre({ ...SNYTCH_0812, suspendu: true }, W_0812);
    expect(valeurClient(unit, COHORTE_0812)).toMatchObject({
      encaisse: 2_516.46,
      projete: 2_848.1,
      valeur: null,
      margeParClient: null,
      retourProjete: null,
      retourEncaisse: null,
    });
  });

  it("devises mélangées dans la cohorte : aucun montant (A5)", () => {
    const unit = agregatsFenetre(SNYTCH_0812, W_0812);
    expect(valeurClient(unit, { ...COHORTE_0812, securedCurrencies: ["eur", "brl"] })).toMatchObject({
      encaisse: null,
      projete: null,
      valeur: null,
    });
  });

  it("cohorte pas encore lue : la valeur attend, le coût reste", () => {
    const unit = agregatsFenetre(SNYTCH_0812, W_0812);
    expect(valeurClient(unit, undefined)).toMatchObject({ abonnements: null, valeur: null, margeParClient: null });
    expect(unit.acquisition).toMatchObject({ value: 19.89 });
  });

  it("sans taux de change : ni marge par client ni retour, jamais des dollars ôtés à des euros", () => {
    const unit = agregatsFenetre({ ...SNYTCH_0812, fx: { ...FX, fxRateToRevenue: null } }, W_0812);
    expect(unit.acquisition).toMatchObject({ currency: "usd", rate: null });
    expect(valeurClient(unit, COHORTE_0812)).toMatchObject({
      valeur: 22.25,
      margeParClient: null,
      retourProjete: null,
      retourEncaisse: null,
    });
  });
});

describe("serieCoutAcquisition — glissant contre hebdomadaire", () => {
  // Une semaine sur deux, 100 € de vidéos publiées le lundi ; le client qu'elles
  // amènent paie le lundi SUIVANT. Mesuré à la semaine, une semaine coûte sans
  // client (rien à diviser) et la suivante a un client qui n'a rien coûté (0 €) ;
  // sur 4 semaines, 100 € par client, stable.
  const lundis = ["2026-11-02", "2026-11-09", "2026-11-16", "2026-11-23", "2026-11-30", "2026-12-07"];
  const e: EntreesEconomieUnitaire = {
    ...SNYTCH_0812,
    dailyPaidClients: lundis.filter((_, i) => i % 2 === 1).map((day) => ({ day, clients: 1 })),
    attributionRows: lundis.filter((_, i) => i % 2 === 0).map((day) => ligne(day, 100)),
  };

  it("à la semaine : le coût d'acquisition saute sans que rien ne change", () => {
    const s = serieCoutAcquisition(e, { fin: "2026-12-13", longueur: 7, n: 6, pas: 7, donnees: null });
    expect(s.map((p) => p.from)).toEqual([
      "2026-11-02",
      "2026-11-09",
      "2026-11-16",
      "2026-11-23",
      "2026-11-30",
      "2026-12-07",
    ]);
    expect(s.map((p) => p.clients)).toEqual([0, 1, 0, 1, 0, 1]);
    // Sans client, rien à diviser ; avec un client et aucune vidéo, 0 €.
    expect(s.map((p) => p.acquisition?.value ?? null)).toEqual([null, 0, null, 0, null, 0]);
  });

  it("sur 4 semaines glissantes : stable, et la dernière est la fenêtre elle-même", () => {
    const s = serieCoutAcquisition(e, { fin: "2026-12-13", longueur: 28, n: 2, pas: 7, donnees: null });
    expect(s.map((p) => [p.from, p.to])).toEqual([
      ["2026-11-09", "2026-12-06"],
      ["2026-11-16", "2026-12-13"],
    ]);
    expect(s.map((p) => p.acquisition?.value)).toEqual([100, 100]);
    expect(s[1].acquisition).toEqual(agregatsFenetre(e, { from: "2026-11-16", to: "2026-12-13" }).acquisition);
  });

  it("une fenêtre qui commence avant les données est écartée, pas tronquée", () => {
    const s = serieCoutAcquisition(e, {
      fin: "2026-12-13",
      longueur: 28,
      n: 5,
      pas: 7,
      donnees: { first: "2026-11-02", last: "2026-12-13" },
    });
    expect(s.map((p) => p.from)).toEqual(["2026-11-02", "2026-11-09", "2026-11-16"]);
  });
});

describe("revenuParOrigine — d'où vient le revenu net", () => {
  it("Snytch 02→08/12 : deux tiers de renouvellements", () => {
    const rows = [
      { day: "2026-12-01", newNet: 99, renewalNet: 99, unknownNet: 0 }, // hors fenêtre
      { day: "2026-12-02", newNet: 300.5, renewalNet: 600.27, unknownNet: 24.88 },
      { day: "2026-12-08", newNet: 233.25, renewalNet: 398.5, unknownNet: 0 },
    ];
    expect(revenuParOrigine(rows, { from: "2026-12-02", to: "2026-12-08" })).toEqual({
      nouveaux: 533.75,
      renouvellements: 998.77,
      nonRattaches: 24.88,
    });
  });

  it("sans série ou sans fenêtre : rien, jamais des zéros", () => {
    expect(revenuParOrigine(undefined, W_0812)).toBeNull();
    expect(revenuParOrigine([], null)).toBeNull();
  });
});

describe("computeDelta", () => {
  it("écart absolu et relatif ; base nulle → pas de pourcentage", () => {
    expect(computeDelta(43.98, 7.24)).toEqual({ abs: 36.74, pct: 507.5, direction: "up" });
    expect(computeDelta(-85.02, 7.24)).toEqual({ abs: -92.26, pct: -1274.3, direction: "down" });
    expect(computeDelta(12.5, 0)).toEqual({ abs: 12.5, pct: null, direction: "up" });
  });
});

describe("ecartDashboardWhop — la décision qui suspend les chiffres par client", () => {
  it("petits écarts : jamais de suspension (il faut franchir 5 % ET 5 clients)", () => {
    expect(ecartDashboardWhop({ posthogNewClients: 147, whopClients: 144 })?.masks).toBe(false);
    // 6 clients mais 4 % : pas de suspension non plus.
    expect(ecartDashboardWhop({ posthogNewClients: 150, whopClients: 144 })?.masks).toBe(false);
  });

  it("au-delà des deux seuils : suspendu", () => {
    const e = ecartDashboardWhop({ posthogNewClients: 160, whopClients: 144 })!;
    expect(e).toMatchObject({ posthogClients: 160, signed: 16, diff: 16, pct: 11.1, masks: true });
  });

  it("l'écart EXPLIQUÉ (fantômes, paiements sans event, bande) ne suspend pas", () => {
    const e = ecartDashboardWhop({
      posthogNewClients: 160,
      whopClients: 144,
      windowReconciliation: { ghostClients: 14, missingEvents: 0, unlinkedBeforeBreak: 3, unlinkedAfterBreak: 0 },
    })!;
    expect(e).toMatchObject({ predicted: 14, unexplained: 2, diff: 0, masks: false });
  });

  it("régression d'instrumentation : suspendu quel que soit l'écart", () => {
    const e = ecartDashboardWhop({
      posthogNewClients: 144,
      whopClients: 144,
      windowReconciliation: { ghostClients: 0, missingEvents: 0, unlinkedBeforeBreak: 0, unlinkedAfterBreak: 1 },
    })!;
    expect(e.masks).toBe(true);
  });

  it("rien à comparer sans PostHog ou sans Whop — jamais de repli sur un autre compte", () => {
    expect(ecartDashboardWhop({ whopClients: 144 })).toBeNull();
    expect(ecartDashboardWhop({ posthogNewClients: null, whopClients: 144 })).toBeNull();
    expect(ecartDashboardWhop({ posthogNewClients: 150, whopClients: null })).toBeNull();
  });

  /**
   * Relevé de prod du 2026-12-03 (Snytch, fenêtre de 90 jours). Le contrôle
   * opposait l'atteinte brute PostHog (1 064 personnes, renouvellements compris)
   * aux 940 nouveaux clients Whop : « inexpliqué 118 », chiffres par client
   * suspendus en rouge sur la Vue d'ensemble. Hors renouvellements, PostHog
   * compte 955 personnes.
   */
  const rec0312 = { ghostClients: 15, missingEvents: 9, unlinkedBeforeBreak: 0, unlinkedAfterBreak: 0 };

  it("prod 03/12 : nouveaux clients des deux côtés → pas de suspension", () => {
    const e = ecartDashboardWhop({ posthogNewClients: 955, whopClients: 940, windowReconciliation: rec0312 })!;
    // +15 brut, 15 fantômes − 9 sans event = +6 attendus, 9 inexpliqués (1 %).
    expect(e).toMatchObject({ signed: 15, predicted: 6, unexplained: 9, diff: 9, pct: 1, masks: false });
  });

  it("prod 03/12, contre-épreuve : le compte renouvellements compris suspendait", () => {
    const e = ecartDashboardWhop({ posthogNewClients: 1064, whopClients: 940, windowReconciliation: rec0312 })!;
    expect(e).toMatchObject({ unexplained: 118, pct: 12.6, masks: true });
  });
});

describe("whopWithoutAppAccess — paiements Whop sans abonnement applicatif", () => {
  it("compare les nouveaux clients Whop aux NOUVEAUX abonnés app (prod 03/12)", () => {
    // L'atteinte brute (1 064, renouvellements compris) donnait −124, écrasé à 0 :
    // un vrai paiement orphelin y aurait disparu. Hors renouvellements : 955.
    expect(whopWithoutAppAccess({ whopClients: 940, posthogNewClients: 955 })).toEqual({
      whop: 940,
      app: 955,
      gap: -15,
    });
    expect(whopWithoutAppAccess({ whopClients: 960, posthogNewClients: 955 })?.gap).toBe(5);
  });

  it("sans le compte PostHog : en attente, pas un écart inventé", () => {
    expect(whopWithoutAppAccess({ whopClients: 940, posthogNewClients: null })).toBeNull();
    expect(whopWithoutAppAccess({ whopClients: 940 })).toBeNull();
    expect(whopWithoutAppAccess({ whopClients: null, posthogNewClients: 955 })).toBeNull();
  });
});
