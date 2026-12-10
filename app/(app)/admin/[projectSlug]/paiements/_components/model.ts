/**
 * ÉCRAN PAIEMENTS — calculs d'affichage purs (refonte noir/blanc).
 *
 * Rien ici ne recalcule une paie : on lit les lignes de `listPayments` et le
 * regroupement de `convex/paymentsView` (le même que l'outil MCP `paiements`),
 * et on en tire ce que la maquette montre — parts fixe / CPM / bonus d'un dû,
 * statut d'un cycle (clos, se clôt aujourd'hui, en cours), réglés de la
 * semaine, axe du graphique.
 */
import type { FunctionReturnType } from "convex/server";
import type { api } from "@/convex/_generated/api";
import { isBulkPayable, type GroupeCreatrice } from "@/convex/paymentsView";

export type Payment = FunctionReturnType<typeof api.payments.listPayments>[number];
export type CreatorGroup = GroupeCreatrice<Payment>;

export const round2 = (n: number) => Math.round(n * 100) / 100;

/** Moyens de paiement : des noms propres, identiques dans toutes les langues. */
export const METHOD_NAMES: Record<string, string> = {
  sepa: "SEPA",
  paypal: "PayPal",
  usdt: "USDT",
};

/** Classes d'une fenêtre (rendue dans <body>, hors `.jv`) : la maquette s'y applique. */
export const FEN =
  "jv gap-[18px] rounded-[28px] p-[26px] text-[15px] sm:max-w-lg [&>[data-slot=dialog-close]]:top-[18px] [&>[data-slot=dialog-close]]:right-[18px]";
/** Titre, description, pied et boutons d'une fenêtre : mêmes mesures que les autres écrans refaits. */
export const FEN_TITRE = "pr-10 text-[22px] leading-[1.2] font-semibold tracking-[-0.025em]";
export const FEN_DESC = "text-[14.5px] leading-relaxed text-[var(--jv-tx2)]";
export const FEN_PIED =
  "-mx-[26px] -mb-[26px] mt-1 gap-2.5 border-[var(--jv-line)] bg-transparent px-[26px] pt-[18px] pb-[22px]";
export const BTN = "h-10 rounded-full px-[18px] text-[14.5px] font-semibold";

/**
 * Les parts d'un cycle : fixe, CPM, et tout le reste (bonus par vidéo, paliers,
 * défis, lignes héritées). Le reste est pris par différence avec `totalDue`, si
 * bien que les trois parts recomposent toujours le montant affiché.
 */
export type Parts = {
  fixe: number;
  cpm: number;
  bonus: number;
  /** Détail du reste, pour la bulle du graphique. */
  bonusVideo: number;
  paliers: number;
  defis: number;
};

export function partsOf(p: Payment): Parts {
  const b = p.pricingBreakdown;
  const fixe = Math.max(0, b.fixedTotal);
  const cpm = Math.max(0, b.cpmTotal);
  const bonus = Math.max(0, round2(p.totalDue - fixe - cpm));
  return {
    fixe,
    cpm,
    bonus,
    bonusVideo: Math.max(0, b.videoBonusTotal ?? 0),
    paliers: Math.max(0, b.bonusTierCashTotal ?? 0),
    defis: Math.max(0, b.challengeTotal ?? 0),
  };
}

export function sumParts(cycles: readonly Payment[]): Parts & { total: number } {
  const z = { fixe: 0, cpm: 0, bonus: 0, bonusVideo: 0, paliers: 0, defis: 0, total: 0 };
  for (const c of cycles) {
    const p = partsOf(c);
    z.fixe += p.fixe;
    z.cpm += p.cpm;
    z.bonus += p.bonus;
    z.bonusVideo += p.bonusVideo;
    z.paliers += p.paliers;
    z.defis += p.defis;
    z.total += c.totalDue;
  }
  return {
    fixe: round2(z.fixe),
    cpm: round2(z.cpm),
    bonus: round2(z.bonus),
    bonusVideo: round2(z.bonusVideo),
    paliers: round2(z.paliers),
    defis: round2(z.defis),
    total: round2(z.total),
  };
}

/** Cycle dû dont la fenêtre de 30 jours est close : il attend son virement. */
export const isClosedDue = (p: Payment, now: number) =>
  p.status === "accruing" && p.remainingDue > 0 && now >= p.cycleEnd;

export type GroupStatus =
  | { kind: "noMethod" }
  | { kind: "closed"; at: number }
  | { kind: "today"; at: number }
  | { kind: "running" };

/**
 * Le statut d'une ligne « À payer », du plus pressant au plus calme : pas de
 * moyen de paiement (on ne peut pas virer), un cycle clos (le plus ancien),
 * un cycle qui se clôt aujourd'hui, sinon en cours.
 */
export function groupStatus(g: CreatorGroup, now: number): GroupStatus {
  if (!g.paymentMethod) return { kind: "noMethod" };
  const clos = g.cycles.filter((c) => isClosedDue(c, now));
  if (clos.length > 0) return { kind: "closed", at: Math.min(...clos.map((c) => c.cycleEnd)) };
  const fin = new Date(now);
  fin.setHours(23, 59, 59, 999);
  const aujourdhui = g.cycles.filter((c) => c.cycleEnd > now && fin.getTime() >= c.cycleEnd);
  if (aujourdhui.length > 0) return { kind: "today", at: Math.min(...aujourdhui.map((c) => c.cycleEnd)) };
  return { kind: "running" };
}

export const groupHasClosed = (g: CreatorGroup, now: number) =>
  g.cycles.some((c) => isClosedDue(c, now));

/** Les cycles d'une ligne qu'on peut cocher (dus, rattachés à une fiche vivante). */
export const payablesOf = (g: CreatorGroup) => g.cycles.filter(isBulkPayable);

/** Lundi 0 h (heure de qui regarde) de la semaine de `now`. */
export function startOfWeek(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  const decalage = (d.getDay() + 6) % 7; // lundi = 0
  d.setDate(d.getDate() - decalage);
  return d.getTime();
}

/** Le 1er du mois à 0 h. */
export function startOfMonth(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(1);
  return d.getTime();
}

/** Jour (heure locale) d'un instant : clé de regroupement. */
export function dayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

/** Quand un cycle réglé l'a été : son paiement, ou l'effacement de son dû. */
export const settledAt = (p: Payment) => p.paidAt ?? p.cancellation?.at ?? 0;

/** Ce qu'un cycle réglé a coûté : versé (payé), ou acomptes gardés (dû effacé). */
export function settledAmount(p: Payment): number {
  if (p.status === "cancelled") return round2(p.advances.reduce((s, a) => s + a.amount, 0));
  return p.totalDue;
}

/**
 * Graduation de l'axe : quatre intervalles « ronds » (150, 200, 250…) qui
 * couvrent le plus haut montant. 585 € → 0 · 150 · 300 · 450 · 600.
 */
export function niceAxis(max: number, intervals = 4): number[] {
  if (!(max > 0)) return [0, 1, 2, 3, 4].slice(0, intervals + 1);
  const brut = max / intervals;
  const mag = 10 ** Math.floor(Math.log10(brut));
  const pas = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 7.5, 10].map((k) => k * mag).find((s) => s >= brut) ?? 10 * mag;
  return Array.from({ length: intervals + 1 }, (_, i) => round2(i * pas));
}

/** Prénom affiché sous une barre (« Marie Da Silva » → « Marie »). */
export const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;
