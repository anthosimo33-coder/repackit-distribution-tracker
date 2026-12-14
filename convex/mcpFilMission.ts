/**
 * LE FIL DES MISSIONS PAR CLAUDE — comment l'équipe lit et répond aux messages
 * que les créatrices écrivent sur leurs missions (axe 6, convex/missionThread).
 *
 *  - `fils_missions` (lecture, droit `creators.read`) : les fils récents du
 *    périmètre de la personne, ceux qui attendent une réponse d'abord, chacun
 *    avec la mission, la langue de la créatrice et de quoi désigner la mission
 *    pour lui répondre ;
 *  - `repondre_mission` (interrupteur « Messages », droit `creators.manage`) :
 *    écrit sur le fil d'UNE mission. La créatrice le lit sur sa mission et le
 *    reçoit par email. Un message ne se reprend pas.
 *
 * L'alerte d'un nouveau message arrive dans le groupe Telegram du projet
 * (événement « Message d'une créatrice ») ; aucune page de l'admin n'en dépend.
 */

import { v } from "convex/values";
import type { ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { creatorScopeFor, mcpPermissionQuery, mcpWriteMutation } from "./functions";
import { filterByCreatorScope } from "./creatorScope";
import { ERR, err } from "./errorCodes";
import { textResult, ToolError, type McpTool, type ToolResult } from "./mcpProtocol";
import {
  AJOUTE,
  ARG_PROJET,
  designerOuRefuser,
  ecrire,
  etatsCrees,
  journaliser,
  resultatEcriture,
  texteArg,
  type CibleEcriture,
} from "./mcpWriteCommon";
import { designationDepuis, designationValidator, STATUTS, trouverMission } from "./mcpWritesMissions";
import { plannedDayKey } from "./calendarStatus";
import { addTeamReply, MISSION_MESSAGE_MAX, teamFirstName, teamThreadMessages } from "./missionThread";
import { etatDuFil } from "./inboxModel";
import { roleForKind } from "./roles";

const LANGUES: Record<string, string> = { fr: "français", en: "anglais", es: "espagnol", pt: "portugais" };
const DAY = 86_400_000;
/** Fenêtre lue par défaut, et plafond. */
const JOURS_DEFAUT = 14;
const JOURS_MAX = 90;
const FILS_MAX = 30;
const MESSAGES_PAR_FIL = 20;

// ─── Déclaration des outils ─────────────────────────────────────────────────

export const OUTIL_FILS: McpTool = {
  name: "fils_missions",
  title: "Fils des missions",
  description:
    "Les messages que les créateurs écrivent sur leurs missions (le fil de la mission, où le motif d'un refus arrive aussi comme premier message de l'équipe). Par défaut, seulement les fils qui ATTENDENT une réponse (un message de lui n'a eu ni réponse ni réaction emoji de l'équipe), des 14 derniers jours, le plus récent d'abord. Chaque fil donne la mission (jour prévu, campagne, hook, statut), SA LANGUE (réponds dans cette langue), les messages (le plus ancien d'abord, heure de Paris, avec les réactions emoji de l'équipe) et `pourRepondre` : les arguments à passer à `repondre_mission`.",
  inputSchema: {
    type: "object",
    properties: {
      projet: ARG_PROJET,
      createatrice: { type: "string", description: "Seulement ses fils (nom, comme dans `createatrices`)." },
      tous: { type: "boolean", description: "true = aussi les fils où l'équipe a répondu (message ou réaction emoji)." },
      jours: { type: "number", description: `Fenêtre en jours (défaut ${JOURS_DEFAUT}, ${JOURS_MAX} au plus).` },
    },
    additionalProperties: false,
  },
};

export const OUTIL_REPONDRE: McpTool = {
  name: "repondre_mission",
  title: "Répondre sur une mission",
  description: `ÉCRIT sur le fil d'UNE mission, au nom de l'équipe : le créateur le lit sur sa mission et le REÇOIT PAR EMAIL. Désigne la mission comme \`fils_missions\` le donne (\`pourRepondre\`). Écris dans SA langue, en le tutoyant, court et concret, sans signature, sans promettre d'argent ni parler d'un autre créateur. ${MISSION_MESSAGE_MAX} caractères au plus. Un message ne se reprend pas — montre-le et attends l'accord avant d'appeler.`,
  inputSchema: {
    type: "object",
    properties: {
      projet: ARG_PROJET,
      createatrice: { type: "string", description: "Nom du créateur, comme dans `fils_missions`." },
      jour: { type: "string", description: "Jour PRÉVU de la mission, AAAA-MM-JJ (Paris) ; ou « sans date »." },
      compte: { type: "string", description: "Handle du compte visé, s'il a plusieurs missions ce jour-là." },
      campagne: { type: "string", description: "Nom de la campagne, pour départager." },
      script: { type: "string", description: "Un morceau du texte du script, pour départager." },
      message: { type: "string", description: "Le message, dans sa langue." },
    },
    required: ["createatrice", "jour", "message"],
    additionalProperties: false,
  },
  annotations: AJOUTE,
};

// ─── Lire ───────────────────────────────────────────────────────────────────

const heureParis = new Intl.DateTimeFormat("fr-FR", {
  timeZone: "Europe/Paris",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});
/** « 2026-12-05 18:40 » (Paris). */
function quandParis(ms: number): string {
  const p = Object.fromEntries(heureParis.formatToParts(ms).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

export const lireFils = mcpPermissionQuery("creators.read")({
  args: { createatrice: v.optional(v.string()), tous: v.boolean(), jours: v.number() },
  handler: async (ctx, a) => {
    const maintenant = Date.now();
    const creatrices = filterByCreatorScope(
      await ctx.db
        .query("creators")
        .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
        .collect(),
      (c) => c._id,
      await creatorScopeFor(ctx, ctx.userId, ctx.projectId),
    );
    const seule =
      a.createatrice === undefined
        ? null
        : designerOuRefuser(creatrices, (c) => c.name, a.createatrice, "créateurs");
    const parId = new Map<string, Doc<"creators">>(creatrices.map((c) => [c._id, c]));

    const recents = await ctx.db
      .query("missionMessages")
      .withIndex("by_project_at", (q) =>
        q.eq("projectId", ctx.projectId).gt("at", maintenant - a.jours * DAY),
      )
      .collect();
    const missions = new Set<Id<"assignments">>();
    for (const m of recents) {
      if (!parId.has(m.creatorId)) continue;
      if (seule && m.creatorId !== seule._id) continue;
      missions.add(m.assignmentId);
    }

    const fils = [];
    for (const id of missions) {
      const mission = await ctx.db.get(id);
      if (!mission) continue;
      const c = parId.get(mission.creatorId)!;
      const messages = await teamThreadMessages(ctx, mission);
      const etat = etatDuFil(messages);
      if (etat.dernierLe === null) continue;
      // La règle de la messagerie de l'admin : une réaction de l'équipe compte
      // comme une réponse.
      const aRepondre = etat.aRepondre;
      if (!aRepondre && !a.tous) continue;
      const campagne = mission.scriptCombo
        ? ((await ctx.db.get(mission.scriptCombo.campaignId))?.name ?? null)
        : mission.formatId
          ? ((await ctx.db.get(mission.formatId))?.name ?? null)
          : null;
      const jour = mission.postDate == null ? null : plannedDayKey(mission.postDate);
      const montres = messages.slice(-MESSAGES_PAR_FIL);
      const reactionsDe = new Map<string, string[]>();
      for (const m of montres) {
        if (m.reactions.length === 0) continue;
        const lignes = [];
        for (const r of m.reactions) {
          const prenom = teamFirstName((await ctx.db.get(r.userId))?.name);
          lignes.push(prenom ? `${r.emoji} (${prenom})` : r.emoji);
        }
        reactionsDe.set(m.id, lignes);
      }
      fils.push({
        dernierLe: etat.dernierLe,
        fil: {
          createatrice: c.name,
          langue: LANGUES[c.locale ?? "fr"] ?? "français",
          aRepondre,
          mission: {
            jour: jour ?? "sans date",
            campagne,
            hook: mission.scriptHook ?? null,
            statut: STATUTS[mission.status] ?? mission.status,
          },
          messages: montres.map((m) => ({
            de:
              m.from === "creator"
                ? "lui"
                : m.kind === "rejection"
                  ? `équipe${m.author ? ` (${m.author})` : ""} — motif du refus`
                  : `équipe${m.author ? ` (${m.author})` : ""}`,
            le: quandParis(m.at),
            texte: m.text,
            ...(reactionsDe.has(m.id) ? { reactionsEquipe: reactionsDe.get(m.id) } : {}),
          })),
          pourRepondre: {
            createatrice: c.name,
            jour: jour ?? "sans date",
            ...(campagne ? { campagne } : {}),
          },
        },
      });
    }
    fils.sort((x, y) => y.dernierLe - x.dernierLe);
    return {
      total: fils.length,
      fils: fils.slice(0, FILS_MAX).map((f) => f.fil),
    };
  },
});

export async function appelerFils(
  ctx: ActionCtx,
  args: Record<string, unknown>,
  ids: { userId: Id<"users">; projectId: Id<"projects"> },
  projet: string,
  lire: <T>(f: () => Promise<T>) => Promise<T>,
): Promise<ToolResult> {
  const createatrice = texteArg(args, "createatrice");
  const brut = args.jours;
  if (brut !== undefined && (typeof brut !== "number" || !Number.isInteger(brut) || brut < 1 || brut > JOURS_MAX)) {
    throw new ToolError(`« jours » : un nombre entier de 1 à ${JOURS_MAX}.`);
  }
  const jours = typeof brut === "number" ? brut : JOURS_DEFAUT;
  const tous = args.tous === true;
  const r = await lire(() =>
    ctx.runQuery(internal.mcpFilMission.lireFils, {
      ...ids,
      ...(createatrice ? { createatrice } : {}),
      tous,
      jours,
    }),
  );
  return textResult(
    JSON.stringify(
      {
        projet,
        fenetre: `${jours} derniers jours`,
        ...r,
        lecture: [
          tous
            ? "Tous les fils de la fenêtre, le plus récent d'abord."
            : "Seulement les fils qui attendent une réponse (un message de lui sans réponse ni réaction de l'équipe).",
          "Pour répondre : `repondre_mission` avec les arguments de `pourRepondre` et le message, dans SA langue. Il part aussi par email : montre-le et attends l'accord.",
        ],
      },
      null,
      1,
    ),
  );
}

export const NOMS_FILS = new Set([OUTIL_FILS.name]);

// ─── Écrire ─────────────────────────────────────────────────────────────────

export const ecrireReponse = mcpWriteMutation("creators.manage", "messages")({
  args: { ...designationValidator, message: v.string() },
  handler: async (ctx, a) => {
    const m = await trouverMission(ctx, a, (x) => (x.status === "cancelled" ? "abandonnée" : null));
    const creatrice = await ctx.db.get(m.a.creatorId);
    if (roleForKind(creatrice?.kind) !== "creator") {
      throw err(ERR.MCP_DESIGNATION, `${m.createatrice} n'a pas d'espace créateur : le fil n'existe que là.`);
    }
    const id = await addTeamReply(ctx, m.a, a.message, { userId: ctx.userId, via: "claude" });
    const extrait = a.message.trim().replace(/\s+/g, " ");
    const summary = `${m.libelle} : « ${extrait.length > 90 ? `${extrait.slice(0, 87)}…` : extrait} »`;
    await journaliser(ctx, {
      tool: "repondre_mission",
      summary,
      section: "messages",
      path: "assignments",
      etats: await etatsCrees(ctx, "missionMessages", [id]),
    });
    return { summary };
  },
});

export async function appelerReponse(
  ctx: ActionCtx,
  args: Record<string, unknown>,
  cible: CibleEcriture,
  projet: string,
): Promise<ToolResult> {
  const d = designationDepuis(args);
  const message = typeof args.message === "string" ? args.message : "";
  if (message.trim() === "") throw new ToolError("« message » : le texte de la réponse, dans sa langue.");
  const r = await ecrire(() =>
    ctx.runMutation(internal.mcpFilMission.ecrireReponse, { ...cible, ...d, message }),
  );
  return resultatEcriture(projet, r.summary, "Un message envoyé ne se reprend pas. Pour corriger, écris-lui un nouveau message sur le même fil.", {
    email: "Parti au créateur (sauf destinataire de test, ou email non configuré sur ce déploiement).",
  });
}
