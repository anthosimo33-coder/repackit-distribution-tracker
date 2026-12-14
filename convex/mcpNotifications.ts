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
 *  - `envoyer_telegram` : envoie un texte libre dans le groupe du projet (le
 *    bilan du lundi de la routine, 14/12/2026), par le même transport que les
 *    notifications (`sendNotification`) : le jeton reste dans l'env Convex.
 *    Ne se défait pas ; noté au journal une fois que Telegram l'a accepté.
 *
 * Le CANAL lui-même (groupe Telegram, variable du jeton, heure du bilan) ne se
 * règle qu'à l'écran : un projet sans canal branché est refusé.
 *
 * `regler_notifications` est journalisé avec le projet avant/après ; `defaire`
 * remet les événements basculés dans leur état d'avant, tant qu'aucun n'a rebougé.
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
  AJOUTE,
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
import { escapeTelegram, notifyConfig, sendNotification, TELEGRAM_MAX_CHARS, withProjectTag } from "./notifyApi";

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

/**
 * Une adresse email. Aucune ne part dans le groupe : c'est le verrou des
 * notifications (convex/notificationMessage), tenu ici pour un texte libre. Un
 * pseudo (« @compte_demo », « (@lea.demo) ») n'en est pas une.
 */
const EMAIL = /[^\s@<>()«»"']+@[^\s@<>()«»"']+\.[a-z]{2,}/i;

/**
 * Le texte tel qu'il part dans le groupe, ou le refus. Échappé pour le mode
 * HTML de Telegram ; seul le gras markdown `**…**` devient <b>…</b>. La longueur
 * se mesure avec le nom du projet que le transport pose en tête : un texte trop
 * long est REFUSÉ, alors que le transport le tronquerait — la fin d'un bilan
 * partirait coupée sans que personne ne le sache.
 */
export function texteTelegram(
  message: string,
  projectName: string,
): { ok: true; texte: string } | { ok: false; refus: string } {
  const brut = message.trim();
  if (brut === "") return { ok: false, refus: "« message » est vide." };
  if (EMAIL.test(brut)) {
    return { ok: false, refus: "Le message contient une adresse email : aucune ne part dans le groupe Telegram. Retire-la." };
  }
  const texte = escapeTelegram(brut).replace(/\*\*([^*\n]+?)\*\*/g, "<b>$1</b>");
  const longueur = withProjectTag(projectName, texte).length;
  if (longueur > TELEGRAM_MAX_CHARS) {
    return {
      ok: false,
      refus: `Message trop long : ${longueur} caractères une fois mis en forme, ${TELEGRAM_MAX_CHARS} au plus (limite de Telegram). Raccourcis-le.`,
    };
  }
  return { ok: true, texte };
}

/** La 1re ligne du message, pour le journal. */
export function extraitTelegram(message: string): string {
  const ligne = message.trim().split("\n")[0].replace(/\*\*/g, "").replace(/\s+/g, " ").trim();
  return ligne.length > 90 ? `${ligne.slice(0, 87)}…` : ligne;
}

// ─── Les outils ─────────────────────────────────────────────────────────────

export const OUTIL_REGLER_NOTIFICATIONS: McpTool = {
  name: "regler_notifications",
  title: "Allumer ou éteindre des notifications Telegram de l'équipe",
  description:
    "MODIFIE les notifications Telegram de l'équipe du projet, comme les bascules de l'écran Notifications : allume ou éteint des événements (" +
    NOTIFICATION_EVENTS.map((e) => `« ${e.label} »`).join(", ") +
    "). Un événement se désigne par ce libellé (un morceau suffit s'il est seul à le porter) ou par sa clé (ex. creator_message). Sans « evenements » : l'état de chaque événement, sans rien écrire. Seule la liste des événements change : le canal (groupe Telegram, jeton, heure du bilan du soir) se règle à l'écran, et un projet sans canal branché est refusé. Rien ne part vers les créateurs. Journalisé ; `defaire` remet les événements basculés dans leur état d'avant.",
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

export const OUTIL_ENVOYER_TELEGRAM: McpTool = {
  name: "envoyer_telegram",
  title: "Envoyer un message dans le groupe Telegram de l'équipe",
  description: `ENVOIE un message dans le groupe Telegram de l'équipe du projet, celui des notifications (branché dans l'écran Notifications) : un récap, un bilan, une alerte. Il part tel quel, avec le nom du projet en tête, et ne se reprend pas : sauf consigne écrite d'une routine, montre-le et attends l'accord avant d'appeler. Texte simple en lignes courtes ; **gras** permis ; pas de tableau ni de titre markdown (Telegram ne les affiche pas). ${TELEGRAM_MAX_CHARS} caractères au plus, nom du projet compris : plus long est refusé et rien ne part. Aucune adresse email. Rien ne part vers les créateurs : seulement le groupe de l'équipe.`,
  inputSchema: {
    type: "object",
    properties: {
      projet: ARG_PROJET,
      message: { type: "string", description: "Le texte du message, en lignes courtes ; **gras** permis." },
    },
    required: ["message"],
    additionalProperties: false,
  },
  annotations: AJOUTE,
};

function canalDe(project: Doc<"projects"> | null, rien = "Rien n'a été écrit.") {
  if (!project) throw err(ERR.PROJECT_NOT_FOUND, "Projet introuvable.");
  if (!project.notify) {
    throw err(
      ERR.MCP_DESIGNATION,
      `Le canal Telegram de ce projet n'est pas branché : le groupe destinataire se renseigne d'abord dans l'écran Notifications. ${rien}`,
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

/** Le groupe du projet, pour `envoyer_telegram` : le jeton, lui, n'est lu que dans l'action. */
export const lireCanalTelegram = mcpPermissionQuery("notifications.manage")({
  args: {},
  handler: async (ctx) => {
    const project = await ctx.db.get(ctx.projectId);
    const notify = canalDe(project, "Rien n'est parti.");
    return { nom: project!.name, notify: { chatId: notify.chatId, tokenEnvVar: notify.tokenEnvVar } };
  },
});

/** Note l'envoi au journal, une fois que Telegram l'a accepté. Rien n'est touché en base. */
export const journaliserEnvoiTelegram = mcpWriteMutation("notifications.manage", "notifications")({
  args: { summary: v.string() },
  handler: async (ctx, a) => {
    await journaliser(ctx, {
      tool: "envoyer_telegram",
      summary: a.summary,
      section: "notifications",
      path: "notifications",
      etats: [],
    });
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
    throw new ToolError("« evenements » : une liste non vide de libellés ou de clés (ex. [\"Message d'un créateur\"]).");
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

/**
 * Lire le groupe (droit de l'écran), mettre en forme, envoyer, puis journaliser.
 * Dans cet ordre : un refus (pas de canal, trop long, Telegram qui dit non)
 * n'envoie rien et ne note rien — le journal ne dit jamais « envoyé » à tort.
 */
async function appelerEnvoyerTelegram(
  ctx: ActionCtx,
  args: Record<string, unknown>,
  cible: CibleEcriture,
  projet: string,
): Promise<ToolResult> {
  if (typeof args.message !== "string") throw new ToolError("« message » : le texte à envoyer.");
  const message = args.message;
  const canal = await ecrire(() =>
    ctx.runQuery(internal.mcpNotifications.lireCanalTelegram, { userId: cible.userId, projectId: cible.projectId }),
  );
  const t = texteTelegram(message, canal.nom);
  if (!t.ok) throw new ToolError(`${t.refus} Rien n'est parti.`);
  const cfg = notifyConfig(canal.notify, canal.nom);
  if (cfg === null) {
    throw new ToolError("Le canal Telegram n'est pas actif sur ce déploiement (jeton du bot ou APP_BASE_URL absent) : rien n'est parti.");
  }
  const envoi = await sendNotification(cfg, t.texte);
  if (!envoi.ok) throw new ToolError(`Telegram a refusé l'envoi (${envoi.error ?? "sans détail"}) : rien n'est parti.`);
  const summary = `Message Telegram au groupe de l'équipe : « ${extraitTelegram(message)} »`;
  await ecrire(() => ctx.runMutation(internal.mcpNotifications.journaliserEnvoiTelegram, { ...cible, summary }));
  return resultatEcriture(projet, summary, "Un message Telegram ne se reprend pas par Claude : supprime-le dans le groupe s'il le faut.", {
    telegram: "Parti dans le groupe de l'équipe.",
  });
}

export const DOMAINE_NOTIFICATIONS: DomaineEcriture = {
  scope: "notifications",
  outils: [OUTIL_REGLER_NOTIFICATIONS, OUTIL_ENVOYER_TELEGRAM],
  droits: { regler_notifications: "notifications.manage", envoyer_telegram: "notifications.manage" },
  appeler: async (ctx, name, args, cible, projet) => {
    if (name === "regler_notifications") return appelerReglerNotifications(ctx, args, cible, projet);
    if (name === "envoyer_telegram") return appelerEnvoyerTelegram(ctx, args, cible, projet);
    throw new ToolError(`Outil inconnu : ${name}`);
  },
};
