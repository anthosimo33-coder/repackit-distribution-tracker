import { describe, expect, it } from "vitest";
import { computeMonthlyPayout, type PayoutItem, type PricingSnapshot } from "./pricing-engine";
import { formatCpmRate, pricingDetailLines, type DetailGroup } from "./pay-cycle-detail";

/**
 * Le détail du calcul de l'écran Paiements, lu sur la VRAIE sortie du moteur :
 * un test qui fabriquerait `perPricing` à la main ne dirait rien de ce que
 * l'écran recevra.
 */
const snap = (p: Partial<PricingSnapshot> & { pricingId: string }): PricingSnapshot => ({
  montantFixe: 0,
  nbVideosCible: 1,
  tauxCPM: 0,
  seuilBonusVues: 0,
  montantBonus: 0,
  ...p,
});
const videos = (n: number, views: number, s: PricingSnapshot, prefix: string, extra?: true): PayoutItem[] =>
  Array.from({ length: n }, (_, i) => ({
    assignmentId: `${prefix}${i}`,
    snapshot: s,
    totalViews: views,
    ...(extra ? { extra } : {}),
  }));

const FR_CPM = snap({ pricingId: "p-fr", montantFixe: 500, nbVideosCible: 30, tauxCPM: 1.65 });
const NOMS = [
  { pricingId: "p-fr", name: "Créatrice FR · CPM" },
  { pricingId: "p-fixe", name: "Créatrice FR · fixe" },
  { pricingId: "p-cpm", name: "Créatrice FR · CPM seul" },
  { pricingId: "p-new", name: "Créatrice FR · CPM 2027" },
];

function detailOf(items: PayoutItem[]) {
  const payout = computeMonthlyPayout(items);
  const d = pricingDetailLines(payout.perPricing, NOMS);
  expect(d).not.toBeNull();
  // L'addition des lignes retombe TOUJOURS sur le total du moteur : l'écran ne
  // montre pas un calcul à côté de la paie, il montre la paie.
  const somme = [...d!.fixe, ...d!.cpm].reduce((s, l) => s + l.amount, 0);
  expect(Math.round(somme * 100) / 100).toBe(payout.total);
  return { payout, d: d! };
}

describe("pricingDetailLines — fixe et CPM", () => {
  it("fixe + CPM : vidéos × fixe par vidéo, nom du barème sur le fixe, vues × taux sur le CPM", () => {
    const { d } = detailOf(videos(10, 31_223, FR_CPM, "a"));
    expect(d.fixe).toHaveLength(1);
    expect(d.fixe[0]).toMatchObject({
      amount: 166.67,
      count: 10,
      perVideo: 16.67,
      pricingName: "Créatrice FR · CPM",
      forfaitPlein: null,
      bloque: null,
      sousMinimum: null,
    });
    expect(d.cpm).toHaveLength(1);
    // Le nom n'est dit qu'une fois quand le cycle n'a qu'un barème.
    expect(d.cpm[0]).toMatchObject({ views: 312_230, taux: 1.65, pricingName: null, plafond: null });
  });

  it("fixe seul : aucune ligne CPM à 0", () => {
    const { d } = detailOf(videos(8, 900, snap({ pricingId: "p-fixe", montantFixe: 500, nbVideosCible: 30 }), "a"));
    expect(d.cpm).toHaveLength(0);
    expect(d.fixe[0]).toMatchObject({ count: 8, perVideo: 16.67, amount: 133.33, pricingName: "Créatrice FR · fixe" });
  });

  it("CPM seul : aucune ligne Fixe, et le nom du barème passe sur le CPM", () => {
    const { d } = detailOf(videos(3, 6_230, snap({ pricingId: "p-cpm", tauxCPM: 1.1 }), "a"));
    expect(d.fixe).toHaveLength(0);
    // 20,55 et non 18 690 × 1,10 / 1 000 = 20,56 : le moteur arrondit vidéo par
    // vidéo (3 × 6,85). L'écran affiche le montant du moteur, jamais le produit.
    expect(d.cpm[0]).toMatchObject({ views: 18_690, taux: 1.1, amount: 20.55, pricingName: "Créatrice FR · CPM seul" });
  });
});

describe("pricingDetailLines — les règles du barème qui ont joué", () => {
  it("forfait plein : 32 vidéos, 30 payées au fixe", () => {
    const { d } = detailOf(videos(32, 1_000, FR_CPM, "a"));
    expect(d.fixe[0]).toMatchObject({ amount: 500, count: 30, forfaitPlein: { eligible: 32 } });
  });

  it("plafond par vidéo : combien de vidéos, combien retiré du CPM", () => {
    const { payout, d } = detailOf([
      ...videos(1, 150_000, FR_CPM, "gros"),
      ...videos(1, 10_000, FR_CPM, "petit"),
    ]);
    // 150 000 vues × 1,65 = 247,50 de CPM, plus 16,67 de fixe → rogné à 150.
    expect(d.cpm[0].views).toBe(160_000);
    expect(d.cpm[0].plafond).toEqual({ videos: 1, rogne: 114.17 });
    expect(payout.cpmTotal).toBe(round2(247.5 - 114.17 + 16.5));
  });

  it("seuil de vues non atteint : le fixe tombe à 0, la ligne dit pourquoi", () => {
    const s = snap({ pricingId: "p-fixe", montantFixe: 700, nbVideosCible: 60, seuilVuesFixe: 100_000 });
    const { payout, d } = detailOf(videos(10, 6_421, s, "a"));
    expect(d.fixe[0]).toMatchObject({
      amount: 0,
      count: 10,
      perVideo: 11.67,
      bloque: { views: 64_210, seuil: 100_000 },
      // Bloqué n'est pas « plein » : aucune vidéo n'a été refusée faute de budget.
      forfaitPlein: null,
    });
    expect(payout.perPricing[0]).toMatchObject({ videosAuFixe: 0, videosHorsForfait: 0 });
  });

  it("minimum par vidéo et vidéos en plus : qui n'a pas de fixe, qui a pris une place", () => {
    const s = snap({ pricingId: "p-fixe", montantFixe: 240, nbVideosCible: 30, minVuesParVideo: 200 });
    const { d } = detailOf([
      ...videos(2, 150, s, "sous"),
      ...videos(20, 4_000, s, "ok"),
      ...videos(3, 2_500, s, "plus", true),
    ]);
    expect(d.fixe[0]).toMatchObject({
      // 20 missions au-dessus du minimum + 2 vidéos en plus à la place des 2 sous la barre.
      count: 22,
      perVideo: 8,
      amount: 176,
      sousMinimum: { count: 2, min: 200 },
      extrasRemplacantes: 2,
      extrasSansFixe: 1,
      forfaitPlein: null,
    });
  });
});

describe("pricingDetailLines — plusieurs barèmes, données absentes", () => {
  it("deux barèmes : une ligne par barème, chacune nommée, Fixe puis CPM", () => {
    const neuf = snap({ pricingId: "p-new", montantFixe: 600, nbVideosCible: 30, tauxCPM: 1.2 });
    const { d } = detailOf([...videos(4, 18_550, FR_CPM, "old"), ...videos(6, 17_833, neuf, "new")]);
    expect(d.fixe.map((l) => [l.pricingName, l.count, l.perVideo])).toEqual([
      ["Créatrice FR · CPM", 4, 16.67],
      ["Créatrice FR · CPM 2027", 6, 20],
    ]);
    expect(d.cpm.map((l) => [l.pricingName, l.views, l.taux])).toEqual([
      ["Créatrice FR · CPM", 74_200, 1.65],
      ["Créatrice FR · CPM 2027", 106_998, 1.2],
    ]);
  });

  it("deux générations d'un même barème (édité en place) : deux lignes au même nom, chacune son tarif", () => {
    const avant = snap({ pricingId: "p-fr", montantFixe: 500, nbVideosCible: 30, tauxCPM: 1.1 });
    const { d } = detailOf([...videos(2, 1_000, avant, "v"), ...videos(3, 1_000, FR_CPM, "n")]);
    expect(d.cpm.map((l) => l.taux)).toEqual([1.1, 1.65]);
    // Même pricingId : la clé de ligne distingue quand même les deux générations.
    expect(new Set(d.fixe.map((l) => l.key)).size).toBe(2);
    expect(new Set(d.cpm.map((l) => l.key)).size).toBe(2);
  });

  it("barème inconnu (supprimé) : aucune étiquette, le calcul reste", () => {
    const payout = computeMonthlyPayout(videos(2, 1_000, snap({ pricingId: "disparu", tauxCPM: 2 }), "a"));
    const d = pricingDetailLines(payout.perPricing, NOMS)!;
    expect(d.cpm[0]).toMatchObject({ pricingName: null, views: 2_000, taux: 2 });
  });

  it("cycle gelé (aucun groupe) ou ligne en cache d'avant ces champs : null, l'écran garde ses totaux", () => {
    expect(pricingDetailLines([], NOMS)).toBeNull();
    const AFFICHAGE = ["tauxCPM", "cpmViews", "cpmRogne", "videosPlafonnees", "videosAuFixe", "videosHorsForfait"];
    const ancien = computeMonthlyPayout(videos(2, 1_000, FR_CPM, "a")).perPricing.map(
      (g) => Object.fromEntries(Object.entries(g).filter(([k]) => !AFFICHAGE.includes(k))) as DetailGroup,
    );
    expect(pricingDetailLines(ancien, NOMS)).toBeNull();
  });
});

describe("formatCpmRate", () => {
  it("garde les décimales d'un taux, dans la langue de l'écran", () => {
    expect(formatCpmRate(1.65, "eur", "fr-FR")).toBe("1,65 €");
    expect(formatCpmRate(1.125, "eur", "fr-FR")).toBe("1,125 €");
    expect(formatCpmRate(1.65, "eur", "en-US")).toBe("€1.65");
    expect(formatCpmRate(2, "usd", "en-US")).toBe("$2.00");
  });
});

function round2(n: number) {
  return Math.round(n * 100) / 100;
}
