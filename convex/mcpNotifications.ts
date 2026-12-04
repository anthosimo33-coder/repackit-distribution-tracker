/**
 * OUTIL MCP D'ÉCRITURE — les NOTIFICATIONS TELEGRAM de l'équipe, sous leur
 * propre interrupteur « Notifications », droit `notifications.manage` : celui
 * de l'écran /admin/<projet>/notifications.
 *
 *  - `regler_notifications` : allume ou éteint des événements (« Vidéo
 *    soumise », « Message d'une créatrice »…), comme leurs bascules à l'écran,
 *    par le même cœur (`setNotifySettingsCore`) : la config du projet est
 *    reprise telle quelle, seule la liste des événements allumés change. Sans
 *    « evenements », montre l'état de chaque événement sans rien écrire.
 *
 * Le CANAL lui-même (groupe Telegram, variable du jeton, heure du bilan) ne se
 * règle qu'à l'écran : un projet sans canal branché est refusé.
 *
 * Journalisé avec le projet avant/après ; `defaire` remet les événements
 * basculés dans leur état d'avant, tant qu'aucun n'a rebougé.
 */

import { v } from "convex/values";
import type { ActionCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { mcpPermissionQuery, mcpWriteMutation } from "./functions";
import { ERR, err } from "./errorCodes";
import { ToolError, type McpTool, type ToolResult } from "./mcpProtocol";
import { designer } from "./mcpWriteArgs";
import {
  ARG_PROJET,
  ECRIT,
  ecrire,
  etatsApres,
  journaliser,
  photographier,
  resultatEcriture,
  type CibleEcriture,
  type DomaineEcriture,
} from "./mcpWriteCommon";
import {
  NOTIFICATION_EVENTS,
  sanitizeEnabledEvents,
  type NotificationEventDef,
  type NotificationEventKey,
} from "./notificationEvents";
import { setNotifySettingsCore } from "./notifications";

// ─── Logique pure (testée en vitest : lib/mcp-notifications.test.ts) ─────────

const GENRE: Record<NotificationEventDef["kind"], string> = {
  immediate: "immédiate",
  digest: "section du digest du matin",
  scheduled: "à heure fixe",
};

/** Apostrophes typographiques et guillemets : « Message d’une créatrice » = Message d'une créatrice. */
const net = (s: string) => s.replace(/[\u2018\u2019\u02bc`]/g, "'").replace(/[«»"]/g, " ");

/**
 * UN événement du catalogue, désigné par sa clé (`creator_message`) ou son
 * libellé d'écran (« Message d'une créatrice », un morceau suffit s'il est
 * seul à le porter) — sinon le refus qui cite les candidats. Le catalogue est
 * un paramètre pour le test ; l'outil passe celui de l'app (`evenementDe`).
 */
export function designerEvenement(
  catalogue: readonly NotificationEventDef[],
  demande: string,
): { ok: true; evenement: NotificationEventDef } | { ok: false; refus: string } {
  const cle = catalogue.find((e) => e.key === demande.trim());
  if (cle) return { ok: true, evenement: cle };
  const r = designer(catalogue, (e) => net(e.label), net(demande));
  if (r.ok) return { ok: true, evenement: r.item };
  const liste = (r.candidats.length > 1 ? r.candidats : catalogue).map((e) => `« ${e.label} »`).join(", ");
  return {
    ok: false,
    refus:
      r.candidats.length > 1
        ? `« ${demande} » désigne plusieurs événements : ${liste}. Précise.`
        : `Aucun événement ne s'appelle « ${demande} ». Événements : ${liste}.`,
  };
}

export const evenementDe = (demande: string) => designerEvenement(NOTIFICATION_EVENTS, demande);

/**
 * La liste des événements allumés après la bascule, et ceux qui ont
 * réellement changé (un événement déjà dans l'état demandé ne compte pas).
 * Une clé inconnue déjà en base est écartée, comme à l'écran.
 */
export function basculer(
  allumes: readonly string[],
  evenements: readonly NotificationEventKey[],
  allumees: boolean,
): { apres: NotificationEventKey[]; changes: NotificationEventKey[] } {
  const avant = new Set(sanitizeEnabledEvents(allumes));
  const changes = evenements.filter((k, i) => evenements.indexOf(k) === i && avant.has(k) !== allumees);
  const apres = allumees ? [...avant, ...changes] : [...avant].filter((k) => !changes.includes(k));
  return { apres: sanitizeEnabledEvents(apres), changes };
}

/** L'état de chaque événement du catalogue, dans l'ordre de l'écran. */
export function etatDesNotifications(allumes: readonly string[] | undefined) {
  return NOTIFICATION_EVENTS.map((e) => ({
    evenement: e.label,
    cle: e.key,
    genre: GENRE[e.kind],
    allumee: (allumes ?? []).includes(e.key),
  }));
}

const libelle = (k: string) => NOTIFICATION_EVENTS.find((e) => e.key === k)?.label ?? k;
const libelles = (ks: readonly string[]) => ks.map((k) => `« ${libelle(k)} »`).join(", ");

// ─── L'outil ────────────────────────────────────────────────────────────────

export const OUTIL_REGLER_NOTIFICATIONS: McpTool = {
  name: "regler_notifications",
  title: "Allumer ou éteindre des notifications Telegram de l'équipe",
  description:
    "MODIFIE les notifications Telegram de l'équipe du projet, comme les bascules de l'écran Notifications : allume ou éteint des événements (" +
    NOTIFICATION_EVENTS.map((e) => `« ${e.label} »`).join(", ") +
    "). Un événement se désigne par ce libellé (un morceau suffit s'il est seul à le porter) ou par sa clé (ex. creator_message). Sans « evenements » : l'état de chaque événement, sans rien écrire. Seule la liste des événements change : le canal (groupe Telegram, jeton, heure du bilan du soir) se règle à l'écran, et un projet sans canal branché est refusé. Rien ne part vers les créatrices. Journalisé ; `defaire` remet les événements basculés dans leur état d'avant.",
  inputSchema: {
    type: "object",
    properties: {
      projet: ARG_PROJET,
      evenements: {
        type: "array",
        items: { type: "string" },
        description: "Les événements à basculer, par libellé ou par clé. Absent : l'état, sans rien écrire.",
      },
      allumees: { type: "boolean", description: "true = allumer, false = éteindre. Requis avec « evenements »." },
    },
    additionalProperties: false,
  },
  annotations: ECRIT,
};

function canalDe(project: Doc<"projects"> | null) {
  if (!project) throw err(ERR.PROJECT_NOT_FOUND, "Projet introuvable.");
  if (!project.notify) {
    throw err(
      ERR.MCP_DESIGNATION,
      "Le canal Telegram de ce projet n'est pas branché : le groupe destinataire se renseigne d'abord dans l'écran Notifications. Rien n'a été écrit.",
    );
  }
  return project.notify;
}

export const lireNotifications = mcpPermissionQuery("notifications.manage")({
  args: {},
  handler: async (ctx) => {
    const project = await ctx.db.get(ctx.projectId);
    if (!project) throw err(ERR.PROJECT_NOT_FOUND, "Projet introuvable.");
    return {
      canal: project.notify ? "Telegram, branché" : "aucun : à brancher dans l'écran Notifications",
      evenements: etatDesNotifications(project.notify?.enabledEvents),
    };
  },
});

export const ecrireNotifications = mcpWriteMutation("notifications.manage", "notifications")({
  args: { evenements: v.array(v.string()), allumees: v.boolean() },
  handler: async (ctx, a) => {
    const project = await ctx.db.get(ctx.projectId);
    const notify = canalDe(project);
    // Tout ou rien : un seul nom qui ne désigne rien, et rien n'est écrit.
    const cles = a.evenements.map((d) => {
      const r = evenementDe(d);
      if (!r.ok) throw err(ERR.MCP_DESIGNATION, r.refus);
      return r.evenement.key;
    });
    const { apres, changes } = basculer(notify.enabledEvents, cles, a.allumees);
    const etat = a.allumees ? "allumée" : "éteinte";
    if (changes.length === 0) {
      return {
        summary: `${libelles(cles)} : déjà ${etat}${cles.length > 1 ? "s" : ""} — rien n'a changé.`,
        inchange: true,
        evenements: etatDesNotifications(notify.enabledEvents),
      };
    }
    const photos = await photographier(ctx, "projects", [ctx.projectId]);
    // Le cœur de l'écran, avec la config du projet telle quelle.
    await setNotifySettingsCore(ctx, ctx.projectId, {
      chatId: notify.chatId,
      tokenEnvVar: notify.tokenEnvVar,
      enabledEvents: apres,
      ...(notify.eveningHourParis !== undefined ? { eveningHourParis: notify.eveningHourParis } : {}),
    });
    const summary = `Notification${changes.length > 1 ? "s" : ""} ${etat}${changes.length > 1 ? "s" : ""} : ${libelles(changes)}`;
    await journaliser(ctx, {
      tool: "regler_notifications",
      summary,
      section: "notifications",
      path: "notifications",
      annulation: { type: "notificationsProjet", evenements: changes, allumees: a.allumees },
      etats: await etatsApres(ctx, photos),
    });
    return { summary, inchange: false, evenements: etatDesNotifications(apres) };
  },
});

// ─── L'appel de l'outil (action du serveur MCP) ─────────────────────────────

const OU_DEFAIRE =
  "`defaire` remet les événements basculés dans leur état d'avant (tant qu'aucun n'a rebougé) ; sinon écran Notifications.";

async function appelerReglerNotifications(
  ctx: ActionCtx,
  args: Record<string, unknown>,
  cible: CibleEcriture,
  projet: string,
): Promise<ToolResult> {
  if (args.evenements === undefined) {
    const vue = await ecrire(() =>
      ctx.runQuery(internal.mcpNotifications.lireNotifications, { userId: cible.userId, projectId: cible.projectId }),
    );
    return resultatEcriture(projet, "État des notifications : rien n'a été écrit.", "Rien à défaire.", vue);
  }
  const evenements = args.evenements;
  if (!Array.isArray(evenements) || evenements.length === 0 || evenements.some((e) => typeof e !== "string" || e.trim() === "")) {
    throw new ToolError("« evenements » : une liste non vide de libellés ou de clés (ex. [\"Message d'une créatrice\"]).");
  }
  if (typeof args.allumees !== "boolean") throw new ToolError("« allumees » : true pour allumer, false pour éteindre.");
  const r = await ecrire(() =>
    ctx.runMutation(internal.mcpNotifications.ecrireNotifications, {
      ...cible,
      evenements: evenements as string[],
      allumees: args.allumees as boolean,
    }),
  );
  return resultatEcriture(projet, r.summary, r.inchange ? "Rien à défaire." : OU_DEFAIRE, { evenements: r.evenements });
}

export const DOMAINE_NOTIFICATIONS: DomaineEcriture = {
  scope: "notifications",
  outils: [OUTIL_REGLER_NOTIFICATIONS],
  droits: { regler_notifications: "notifications.manage" },
  appeler: async (ctx, name, args, cible, projet) => {
    if (name === "regler_notifications") return appelerReglerNotifications(ctx, args, cible, projet);
    throw new ToolError(`Outil inconnu : ${name}`);
  },
};
