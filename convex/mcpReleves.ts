/**
 * OUTIL MCP D'ÉCRITURE — les RELEVÉS DE VUES du projet, sous l'interrupteur
 * « Publications », droit `project.settings`.
 *
 *  - `regler_releves` : arrête ou rallume les relevés d'un projet
 *    (`projects.viewReadingsStoppedAt`). Sans « actifs », l'état sans rien
 *    écrire.
 *
 * Arrêter ne supprime aucun relevé : la paie garde les vues du dernier (cf
 * convex/payWindow). Journalisé avec le projet avant/après ; `defaire` remet
 * l'état d'avant tant qu'il montre encore celui écrit.
 */

import { v } from "convex/values";
import type { ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { mcpPermissionQuery, mcpWriteMutation } from "./functions";
import { ERR, err } from "./errorCodes";
import { ToolError, type McpTool, type ToolResult } from "./mcpProtocol";
import { parisDayKey } from "./comptaMath";
import {
  ARG_PROJET,
  ECRIT,
  ecrire,
  etatsApres,
  journaliser,
  photographier,
  resultatEcriture,
  type CibleEcriture,
} from "./mcpWriteCommon";

// ─── Logique pure (testée en vitest : lib/view-readings-stop.test.ts) ────────

/**
 * L'état après la demande, et s'il change. Arrêter un projet déjà arrêté garde
 * sa date d'origine : c'est elle qui dit depuis quand les vues sont figées.
 */
export function basculerReleves(
  arretesLe: number | undefined,
  actifs: boolean,
  now: number,
): { apres: number | undefined; change: boolean } {
  if (actifs) return { apres: undefined, change: arretesLe !== undefined };
  return arretesLe !== undefined ? { apres: arretesLe, change: false } : { apres: now, change: true };
}

export function etatDesReleves(arretesLe: number | undefined): string {
  return arretesLe === undefined
    ? "en marche"
    : `arrêtés depuis le ${parisDayKey(arretesLe)} : les vues et la paie restent à leur dernier relevé`;
}

// ─── L'outil ────────────────────────────────────────────────────────────────

export const OUTIL_REGLER_RELEVES: McpTool = {
  name: "regler_releves",
  title: "Arrêter ou rallumer les relevés de vues du projet",
  description:
    "MODIFIE les relevés de vues du projet ENTIER. « actifs: false » les arrête sur toutes les plateformes : plus de relevé de nuit, plus de relevé rapide des premières 36 h, et le bouton « Synchroniser » ne relève plus rien. À réserver à un projet fermé : les vues ne montent plus, et la PAIE des créateurs se fige aux vues du dernier relevé (aucun relevé n'est supprimé). « actifs: true » les rallume : le relevé suivant reprend les vidéos de moins de 90 jours, mais les jours sans relevé ne se rattrapent pas. Sans « actifs » : l'état, sans rien écrire. Les autres projets ne sont pas touchés. Aucun email. Journalisé ; `defaire` remet l'état d'avant.",
  inputSchema: {
    type: "object",
    properties: {
      projet: ARG_PROJET,
      actifs: { type: "boolean", description: "false = arrêter, true = rallumer. Absent : l'état, sans rien écrire." },
    },
    additionalProperties: false,
  },
  annotations: ECRIT,
};

export const lireReleves = mcpPermissionQuery("project.settings")({
  args: {},
  handler: async (ctx) => {
    const project = await ctx.db.get(ctx.projectId);
    if (!project) throw err(ERR.PROJECT_NOT_FOUND, "Projet introuvable.");
    return { releves: etatDesReleves(project.viewReadingsStoppedAt) };
  },
});

export const ecrireReleves = mcpWriteMutation("project.settings", "publications")({
  args: { actifs: v.boolean() },
  handler: async (ctx, { actifs }) => {
    const project = await ctx.db.get(ctx.projectId);
    if (!project) throw err(ERR.PROJECT_NOT_FOUND, "Projet introuvable.");
    const avant = project.viewReadingsStoppedAt;
    const { apres, change } = basculerReleves(avant, actifs, Date.now());
    if (!change) {
      return { summary: `Relevés de vues déjà ${etatDesReleves(avant)} — rien n'a changé.`, inchange: true };
    }
    const photos = await photographier(ctx, "projects", [ctx.projectId]);
    await ctx.db.patch(ctx.projectId, { viewReadingsStoppedAt: apres });
    const summary = actifs ? "Relevés de vues rallumés" : "Relevés de vues arrêtés : vues et paie figées au dernier relevé";
    await journaliser(ctx, {
      tool: "regler_releves",
      summary,
      section: "tracker",
      path: "dashboard",
      annulation: { type: "relevesProjet", avant: avant ?? null, apres: apres ?? null },
      etats: await etatsApres(ctx, photos),
    });
    return { summary, inchange: false };
  },
});

export async function appelerReglerReleves(
  ctx: ActionCtx,
  args: Record<string, unknown>,
  cible: CibleEcriture,
  projet: string,
): Promise<ToolResult> {
  const lire = () =>
    ecrire(() => ctx.runQuery(internal.mcpReleves.lireReleves, { userId: cible.userId, projectId: cible.projectId }));
  if (args.actifs === undefined) {
    return resultatEcriture(projet, "État des relevés : rien n'a été écrit.", "Rien à défaire.", await lire());
  }
  if (typeof args.actifs !== "boolean") throw new ToolError("« actifs » : false pour arrêter, true pour rallumer.");
  const actifs = args.actifs;
  const r = await ecrire(() => ctx.runMutation(internal.mcpReleves.ecrireReleves, { ...cible, actifs }));
  return resultatEcriture(
    projet,
    r.summary,
    r.inchange ? "Rien à défaire." : "`defaire`, ou rappelle regler_releves avec l'état inverse.",
    await lire(),
  );
}
