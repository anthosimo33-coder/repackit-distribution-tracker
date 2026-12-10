/**
 * REFONTE DU DASHBOARD (décembre 2026) — lectures que la maquette demande et
 * qu'aucune query existante ne servait. LECTURE SEULE.
 *
 * La carte « À verser aux créateurs » de la maquette montre, sous le total dû
 * (toujours servi par `payments.getDueTotal`), combien de créateurs et de cycles
 * il recouvre, combien de ces cycles sont CLOS, le plus vieux et le plus gros.
 * `getDueTotal` ne rend qu'un total par devise : ces chiffres sortaient des
 * lignes de l'écran Paiements, que l'accueil ne doit pas recevoir (montants
 * par créateur, lignes de paie, coordonnées bancaires — cf
 * convex/payments.getDueTotal). Ici, seuls les quelques nombres et deux noms
 * traversent le réseau.
 *
 * MÊME ENSEMBLE que le total : les lignes de l'écran Paiements (cache rangé par
 * le passage de paie, sinon calcul direct — exactement comme `listPayments`),
 * filtrées sur ce que `dueTotalOfRows` additionne (cycle non payé, non effacé)
 * avec un reste à verser.
 */
import { permissionQuery } from "./functions";
import { readPaymentRows } from "./dashboardCache";
import { collectProjectPaymentRows, type PaymentRow } from "./payments";

export type PayoutSummary = {
  /** Créateurs distincts qui ont au moins un cycle à verser. */
  creators: number;
  /** Fenêtres des cycles à verser — l'écran dit lesquels sont clos à SON heure. */
  cycles: { start: number; end: number }[];
  /** Le cycle à verser le plus ancien (début de fenêtre). */
  oldest: { creatorName: string; cycleStart: number } | null;
  /** Le plus gros reste à verser d'un cycle, dans SA devise. */
  biggest: { creatorName: string; amount: number; currency: string | null } | null;
};

export const payoutSummary = permissionQuery("payments.manage")({
  args: {},
  handler: async (ctx): Promise<PayoutSummary> => {
    const cached = await readPaymentRows(ctx, ctx.projectId);
    const rows = (cached ??
      (await collectProjectPaymentRows(ctx, ctx.projectId))) as PaymentRow[];
    const dus = rows.filter((r) => r.status === "accruing" && r.remainingDue > 0);
    let oldest: PayoutSummary["oldest"] = null;
    let biggest: (PayoutSummary["biggest"] & { converted: number }) | null = null;
    for (const r of dus) {
      if (oldest === null || r.cycleStart < oldest.cycleStart) {
        oldest = { creatorName: r.creatorName, cycleStart: r.cycleStart };
      }
      // Comparés dans la devise du projet (taux de la ligne), affichés dans la leur.
      const converted = r.remainingDue * (r.rate ?? 1);
      if (biggest === null || converted > biggest.converted) {
        biggest = {
          creatorName: r.creatorName,
          amount: r.remainingDue,
          currency: r.currency ?? null,
          converted,
        };
      }
    }
    return {
      creators: new Set(dus.map((r) => String(r.creatorId))).size,
      cycles: dus
        .map((r) => ({ start: r.cycleStart, end: r.cycleEnd }))
        .sort((a, b) => a.start - b.start),
      oldest,
      biggest:
        biggest === null
          ? null
          : {
              creatorName: biggest.creatorName,
              amount: biggest.amount,
              currency: biggest.currency,
            },
    };
  },
});
