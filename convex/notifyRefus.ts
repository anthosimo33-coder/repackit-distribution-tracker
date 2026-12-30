/**
 * ALERTE EMAIL quand Telegram REFUSE une notification.
 *
 * Fin décembre 2026, le bot de Jarvia a disparu avec le compte Telegram qui le
 * possédait : chaque envoi répondait « HTTP 401 », les actions ne jettent pas
 * (règle du canal), et la panne n'était écrite que dans les journaux de Convex.
 * L'équipe l'a découverte en ne recevant plus rien.
 *
 * Un canal muet ne peut pas annoncer lui-même qu'il est muet : l'alerte passe
 * donc par l'EMAIL (Resend, convex/emailApi.ts), vers les superadmins. Un email
 * toutes les 24 h au plus, tous projets confondus : ils partagent le même bot.
 *
 * Seul un REFUS alerte (4xx). Une coupure réseau, un délai dépassé, un 5xx ou un
 * 429 passent tout seuls : les signaler apprendrait à ignorer l'alerte.
 */

import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import { emailConfig, escapeHtml, isNonNotifiableRecipient, p, renderEmail, sendEmail } from "./emailApi";

/** Un email au plus par tranche de 24 h. */
export const DELAI_ENTRE_ALERTES_MS = 24 * 60 * 60 * 1000;

/** Telegram a-t-il dit NON (jeton, groupe, droits), plutôt que « pas maintenant » ? */
export function estUnRefus(status: number | undefined): boolean {
  if (status === undefined) return false;
  if (status === 408 || status === 429) return false;
  return status >= 400 && status < 500;
}

/** Peut-on envoyer une alerte maintenant, sachant quand est partie la dernière ? */
export function alertePermise(derniere: number | null, maintenant: number): boolean {
  return derniere === null || maintenant - derniere >= DELAI_ENTRE_ALERTES_MS;
}

/** Ce que veut dire la réponse de Telegram, et quoi faire. */
export function expliquerRefus(status: number, erreur: string): { cause: string; remede: string } {
  // 404 : l'API Bot répond « Not Found » quand le jeton n'a pas la forme d'un jeton.
  if (status === 401 || status === 404) {
    return {
      cause: "Le jeton du bot n'est plus valable : il a été changé, mal collé, ou le bot a été supprimé.",
      remede:
        "Récupère le jeton dans Telegram auprès de @BotFather (/token), puis pose-le en prod avec : npx convex env set TELEGRAM_BOT_TOKEN --prod",
    };
  }
  if (status === 403) {
    return {
      cause: "Le bot n'a plus le droit d'écrire dans le groupe : il en a été retiré.",
      remede: "Remets le bot dans le groupe Telegram de l'équipe.",
    };
  }
  if (/chat not found|upgraded to a supergroup/i.test(erreur)) {
    return {
      cause: "Telegram ne trouve plus le groupe : il a été supprimé, ou son identifiant a changé.",
      remede: "Corrige l'identifiant du groupe dans l'écran Notifications.",
    };
  }
  return {
    cause: "Telegram a refusé ce message. Les autres passent peut-être encore.",
    remede: "Envoie un test depuis l'écran Notifications pour le savoir.",
  };
}

export type Refus = {
  projet: string;
  /** Absent : le lien mène à l'accueil de l'app. */
  slug?: string;
  evenement: string;
  status: number;
  /** « HTTP 401 {…} » : statut et corps de la réponse, jamais l'URL (elle porte le jeton). */
  erreur: string;
};

export function emailDeRefus(r: Refus, appBaseUrl: string): { subject: string; html: string } {
  const { cause, remede } = expliquerRefus(r.status, r.erreur);
  return {
    subject: "Telegram refuse les notifications de Jarvia",
    html: renderEmail({
      title: "Une notification Telegram a été refusée",
      bodyHtml: [
        p(`Projet <b>${escapeHtml(r.projet)}</b>, notification « ${escapeHtml(r.evenement)} ». Elle est perdue : Jarvia ne la renverra pas.`),
        p(escapeHtml(cause)),
        p(`<b>À faire :</b> ${escapeHtml(remede)}`),
        p(`Réponse de Telegram : <code>${escapeHtml(r.erreur)}</code>`),
      ].join(""),
      cta: {
        label: "Ouvrir les notifications",
        url: r.slug === undefined ? appBaseUrl : `${appBaseUrl}/admin/${r.slug}/notifications`,
      },
      footerNote: "Un seul email par jour, même si d'autres notifications sont refusées.",
      sansSignature: true,
    }),
  };
}

/**
 * RÉSERVE l'alerte du jour : lit la dernière et écrit la nouvelle dans la MÊME
 * transaction. Dix refus simultanés ne donnent qu'un email.
 */
export const reserverAlerte = internalMutation({
  args: { maintenant: v.number() },
  handler: async (ctx, { maintenant }): Promise<boolean> => {
    const ligne = await ctx.db.query("notifyRefusAlertes").first();
    if (!alertePermise(ligne?.envoyeeLe ?? null, maintenant)) return false;
    if (ligne === null) await ctx.db.insert("notifyRefusAlertes", { envoyeeLe: maintenant });
    else await ctx.db.patch(ligne._id, { envoyeeLe: maintenant });
    return true;
  },
});

/** L'email n'est pas parti : la réservation est rendue, le prochain refus réessaie. */
export const rendreAlerte = internalMutation({
  args: { reserveeLe: v.number() },
  handler: async (ctx, { reserveeLe }): Promise<null> => {
    const ligne = await ctx.db.query("notifyRefusAlertes").first();
    if (ligne !== null && ligne.envoyeeLe === reserveeLe) await ctx.db.delete(ligne._id);
    return null;
  },
});

/** Les superadmins, à l'adresse de leur compte Jarvia. */
export const destinatairesAlerte = internalQuery({
  args: {},
  handler: async (ctx): Promise<string[]> => {
    const users = await ctx.db.query("users").collect();
    return users
      .filter((u) => u.role === "superadmin")
      .map((u) => u.email?.trim() ?? "")
      .filter((email) => !isNonNotifiableRecipient(email));
  },
});

/** Planifiée par `notifications.deliver` à chaque refus. Ne jette pas. */
export const alerterRefus = internalAction({
  args: {
    projet: v.string(),
    slug: v.optional(v.string()),
    evenement: v.string(),
    status: v.number(),
    erreur: v.string(),
  },
  handler: async (ctx, refus): Promise<{ envoyes: number }> => {
    const cfg = emailConfig();
    if (cfg === null) return { envoyes: 0 };
    const maintenant = Date.now();
    const reservee: boolean = await ctx.runMutation(internal.notifyRefus.reserverAlerte, { maintenant });
    if (!reservee) return { envoyes: 0 };

    const { subject, html } = emailDeRefus(refus, cfg.appBaseUrl);
    const adresses: string[] = await ctx.runQuery(internal.notifyRefus.destinatairesAlerte, {});
    let envoyes = 0;
    for (const to of adresses) {
      const res = await sendEmail(cfg, { to, subject, html });
      if (res.ok) envoyes += 1;
      else console.error(`[notifications] alerte email non partie : ${res.error}`);
    }
    if (envoyes === 0) await ctx.runMutation(internal.notifyRefus.rendreAlerte, { reserveeLe: maintenant });
    return { envoyes };
  },
});
