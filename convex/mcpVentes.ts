/**
 * OUTIL MCP `ventes` — le pouls des ventes en UN appel léger (lecture seule).
 *
 * Né pour le widget iPhone « Ventes Snytch » : un widget se recharge souvent,
 * et la seule comparaison juste d'une journée en cours est hier À LA MÊME
 * HEURE, que ni `revenus` (net par jour) ni `marches` (un appel par jour) ne
 * donnent. Le calcul vit dans convex/mcpVentesMath (pur, testé).
 */
import { v } from "convex/values";
import type { ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { mcpPermissionQuery } from "./functions";
import { textResult, type McpTool, type ToolResult } from "./mcpProtocol";
import { excludeInternalWhop, internalAccountsFor } from "./internalAccounts";
import { projectFx } from "./whopRevenue";
import { debutLecture, heureParis, poulsDesVentes, type Tranche } from "./mcpVentesMath";

export const OUTILS_VENTES_LECTURE: readonly McpTool[] = [
  {
    name: "ventes",
    title: "Ventes du jour, contre hier à la même heure",
    description:
      "Le pouls des ventes en un appel léger : ce qui est encaissé AUJOURD'HUI jusqu'à maintenant, comparé à HIER À LA MÊME HEURE (la seule comparaison juste d'une journée en cours), hier sur la journée et les 7 derniers jours complets jour par jour. Net Whop comme `revenus` (frais et TVA déduits, remboursements déduits, litiges en cours exclus), renouvellements COMPRIS ; « ventes » = nouveaux abonnements encaissés (premier paiement ou achat unique). Jours et heures de Paris. Ne lit que les paiements des 8 derniers jours : fait pour un widget rechargé souvent.",
    inputSchema: {
      type: "object",
      properties: {
        projet: {
          type: "string",
          description:
            "Slug ou nom du projet (ex. « snytch »). Facultatif si la clé n'ouvre qu'un seul projet ; sinon, appelle d'abord `projets`.",
        },
      },
      additionalProperties: false,
    },
  },
];

export const NOMS_VENTES_LECTURE = new Set(OUTILS_VENTES_LECTURE.map((t) => t.name));

/** Les paiements du projet depuis `depuis`, comptes internes retirés (règle A4). */
export const lireVentesMcp = mcpPermissionQuery("business.read")({
  args: { depuis: v.number() },
  handler: async (ctx, { depuis }) => {
    const project = await ctx.db.get(ctx.projectId);
    if (!project?.whop) return { configure: false as const };
    const rows = await ctx.db
      .query("whopPayments")
      .withIndex("by_project_paidAt", (q) =>
        q.eq("projectId", ctx.projectId).gte("paidAt", depuis),
      )
      .collect();
    const { kept } = excludeInternalWhop(rows, internalAccountsFor(project.slug));
    return {
      configure: true as const,
      fx: projectFx(project),
      paiements: kept.map((p) => ({
        paidAt: p.paidAt,
        status: p.status,
        grossAmount: p.grossAmount,
        feeAmount: p.feeAmount,
        netAmount: p.netAmount,
        refundedAmount: p.refundedAmount,
        currency: p.currency,
        taxAmount: p.taxAmount,
        billingReason: p.billingReason,
      })),
    };
  },
});

const sansTotal = ({ net, ventes, paiements }: Tranche) => ({ net, ventes, paiements });

export async function appelerVentes(
  ctx: ActionCtx,
  ids: { userId: Id<"users">; projectId: Id<"projects"> },
  projet: string,
  lire: <T>(f: () => Promise<T>) => Promise<T>,
): Promise<ToolResult> {
  const maintenant = Date.now();
  const r = await lire(() =>
    ctx.runQuery(internal.mcpVentes.lireVentesMcp, { ...ids, depuis: debutLecture(maintenant) }),
  );
  if (!r.configure) {
    return textResult(
      JSON.stringify({
        projet,
        configure: false,
        message: "Ventes indisponibles : aucun compte Whop n'est relié à ce projet.",
      }),
    );
  }
  const p = poulsDesVentes(r.paiements, r.fx, maintenant);
  const ecart = (a: number | null, b: number | null) =>
    a === null || b === null ? null : Math.round((a - b) * 100) / 100;
  const avertissements: string[] = [];
  if (p.aujourdhui.net === null) {
    avertissements.push(
      "Paiements encaissés dans plusieurs devises sans taux de change réglé sur le projet : les montants valent null, jamais une somme de devises différentes.",
    );
  }
  if (p.conversions.length > 0) {
    avertissements.push(
      `Une partie du revenu a été convertie au taux du projet (${p.conversions
        .map((c) => `${c.from} × ${c.rate}`)
        .join(", ")}) : un taux posé à la main n'est pas une comptabilité.`,
    );
  }
  return textResult(
    JSON.stringify(
      {
        projet,
        devise: p.devise,
        a: heureParis(maintenant),
        aujourdhui: {
          jour: p.aujourdhui.jour,
          ...sansTotal(p.aujourdhui),
          dernierPaiement:
            p.aujourdhui.dernierPaiement === null ? null : heureParis(p.aujourdhui.dernierPaiement),
        },
        hier: {
          jour: p.hier.jour,
          ...sansTotal(p.hier),
          aLaMemeHeure: { jusqua: heureParis(p.hier.aLaMemeHeure.jusqua), ...sansTotal(p.hier.aLaMemeHeure) },
        },
        ecartALaMemeHeure: {
          net: ecart(p.aujourdhui.net, p.hier.aLaMemeHeure.net),
          ventes: p.aujourdhui.ventes - p.hier.aLaMemeHeure.ventes,
        },
        septJours: {
          du: p.septJours.du,
          au: p.septJours.au,
          ...sansTotal(p.septJours),
          parJour: p.septJours.parJour.map((j) => ({ jour: j.jour, ...sansTotal(j) })),
        },
        lecture: [
          "net = revenu NET Whop, le même que `revenus` (frais et TVA déduits, remboursements déduits, litiges en cours exclus), renouvellements COMPRIS : tout l'argent encaissé.",
          "ventes = nouveaux abonnements encaissés (premier paiement `subscription_create` ou achat unique `one_time`) : des ABONNEMENTS, comme `marches` et `revenus`, pas des personnes.",
          "Hier à la même heure = hier jusqu'au même temps écoulé depuis minuit (Paris). Les 7 jours sont les 7 jours COMPLETS avant aujourd'hui.",
        ],
        ...(avertissements.length > 0 ? { avertissements } : {}),
      },
      null,
      1,
    ),
  );
}
