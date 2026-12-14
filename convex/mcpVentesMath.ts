/**
 * POULS DES VENTES — logique PURE de l'outil MCP `ventes` (convex/mcpVentes.ts),
 * testée depuis `lib/mcp-ventes.test.ts`.
 *
 * Fait pour un widget rechargé souvent : ce qui est encaissé aujourd'hui
 * jusqu'à maintenant, contre hier À LA MÊME HEURE, hier sur la journée et les
 * 7 derniers jours complets. Ne lit que les paiements de ces 8 jours (index
 * `by_project_paidAt`), jamais tout l'historique : `revenus` relit toute la
 * table à chaque appel, un widget qui le rappelle toutes les demi-heures
 * paierait cette lecture 48 fois par jour.
 *
 * Le net est celui de `revenus` (convex/whopRevenue, même contribution par
 * paiement, même conversion au taux du projet), renouvellements compris.
 */
import {
  summarizeWhopRevenue,
  whopCollectedAmount,
  whopNetInSummaryCurrency,
  type WhopFx,
  type WhopPaymentLike,
} from "./whopRevenue";
import { parisDayKey, parisMidnightUtc } from "./viewsDaily";

export type PaiementRecent = WhopPaymentLike & {
  paidAt: number;
  billingReason?: string;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Minuit de Paris du jour `jour` (AAAA-MM-JJ), décalé de `decalage` jours. */
export function minuitParis(jour: string, decalage = 0): number {
  const [y, m, d] = jour.split("-").map(Number);
  return parisMidnightUtc(y, m, d + decalage);
}

/** Début de la lecture : minuit de Paris il y a 7 jours (7 jours complets + aujourd'hui). */
export function debutLecture(maintenant: number): number {
  return minuitParis(parisDayKey(maintenant), -7);
}

/** Heure de Paris d'un instant, « HH:MM ». */
export function heureParis(ts: number): string {
  return new Intl.DateTimeFormat("fr-FR", {
    timeZone: "Europe/Paris",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(ts));
}

/**
 * NOUVELLE VENTE = le premier paiement d'un abonnement (`subscription_create`)
 * ou un achat unique (`one_time`, une acquisition aussi). Lu sur le libellé
 * Whop plutôt que sur l'ordre des paiements de l'abonnement : trouver le
 * premier paiement demanderait tout l'historique, que cet outil ne lit pas.
 * Sur des paiements récents, les deux règles donnent le même compte (vérifié
 * contre `marches` le 14/12/2026 : 16, 15 et 5 nouvelles ventes les 12, 13 et
 * 14/12).
 */
export function estNouvelleVente(billingReason?: string): boolean {
  const r = (billingReason ?? "").trim().toLowerCase();
  return r === "subscription_create" || r === "one_time";
}

export type Tranche = {
  /** Net encaissé, devise du revenu ; null = devises non convertibles. */
  net: number | null;
  /** Nouvelles ventes encaissées (abonnements). */
  ventes: number;
  /** Paiements encaissés, renouvellements compris. */
  paiements: number;
};

export type PoulsVentes = {
  devise: string | null;
  conversions: { from: string; rate: number }[];
  aujourdhui: Tranche & { jour: string; dernierPaiement: number | null };
  hier: Tranche & { jour: string; aLaMemeHeure: Tranche & { jusqua: number } };
  septJours: Tranche & {
    du: string;
    au: string;
    parJour: (Tranche & { jour: string })[];
  };
};

/**
 * Le pouls des ventes à l'instant `maintenant`.
 *
 * Hier « à la même heure » = hier jusqu'au même temps écoulé depuis minuit :
 * un jour de changement d'heure, l'horloge diffère d'une heure, pas la part de
 * journée écoulée.
 */
export function poulsDesVentes(
  paiements: readonly PaiementRecent[],
  fx: WhopFx | null,
  maintenant: number,
): PoulsVentes {
  const jour = parisDayKey(maintenant);
  const minuitAuj = minuitParis(jour);
  const minuitHier = minuitParis(jour, -1);
  const debut = minuitParis(jour, -7);
  const lot = paiements.filter((p) => p.paidAt >= debut && p.paidAt <= maintenant);
  // Le référentiel de change du lot, comme le résumé de `revenus`.
  const ref = summarizeWhopRevenue(lot, fx);

  // [de, a[ : chaque paiement tombe dans une seule tranche.
  const tranche = (de: number, a: number): Tranche => {
    let net = 0;
    let ventes = 0;
    let n = 0;
    for (const p of lot) {
      if (p.paidAt < de || p.paidAt >= a) continue;
      const contribution = whopNetInSummaryCurrency(p, ref);
      if (contribution > 0) {
        net += contribution;
        n += 1;
      }
      // Encaissé (un litige en cours reste un client qui a payé), même règle
      // que « Nouveaux clients » de l'Analytics.
      if (estNouvelleVente(p.billingReason) && whopCollectedAmount(p) > 0) ventes += 1;
    }
    return { net: ref.mixedCurrency ? null : round2(net), ventes, paiements: n };
  };

  const memeHeure = minuitHier + (maintenant - minuitAuj);
  const encaissesAuj = lot.filter((p) => p.paidAt >= minuitAuj && whopCollectedAmount(p) > 0);

  const parJour: (Tranche & { jour: string })[] = [];
  for (let k = -7; k <= -1; k += 1) {
    parJour.push({
      jour: parisDayKey(minuitParis(jour, k)),
      ...tranche(minuitParis(jour, k), minuitParis(jour, k + 1)),
    });
  }
  const somme = (pick: (t: Tranche) => number | null): number | null => {
    let s = 0;
    for (const t of parJour) {
      const v = pick(t);
      if (v === null) return null;
      s += v;
    }
    return s;
  };
  const netSept = somme((t) => t.net);

  return {
    devise: ref.currency,
    conversions: ref.conversions.map((c) => ({ from: c.from, rate: c.rate })),
    aujourdhui: {
      jour,
      ...tranche(minuitAuj, maintenant + 1),
      dernierPaiement:
        encaissesAuj.length > 0 ? Math.max(...encaissesAuj.map((p) => p.paidAt)) : null,
    },
    hier: {
      jour: parisDayKey(minuitHier),
      ...tranche(minuitHier, minuitAuj),
      aLaMemeHeure: { jusqua: memeHeure, ...tranche(minuitHier, memeHeure + 1) },
    },
    septJours: {
      du: parJour[0].jour,
      au: parJour[parJour.length - 1].jour,
      net: netSept === null ? null : round2(netSept),
      ventes: somme((t) => t.ventes) ?? 0,
      paiements: somme((t) => t.paiements) ?? 0,
      parJour,
    },
  };
}
