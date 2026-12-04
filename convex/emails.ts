import {
  internalAction,
  internalMutation,
  internalQuery,
} from "./_generated/server";
import { internal } from "./_generated/api";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import {
  EMAIL_ENV_HINT,
  emailConfig,
  escapeHtml,
  isNonNotifiableRecipient,
  p,
  renderEmail,
  sendEmail,
  type EmailConfig,
} from "./emailApi";
import {
  inviteEmailCopy,
  passwordResetEmailCopy,
  approvedEmailCopy,
  rejectedEmailCopy,
  paidEmailCopy,
  revertedEmailCopy,
  assignedEmailCopy,
  nudgeEmailCopy,
  cancelledEmailCopy,
  reminderEmailCopy,
  publishDayEmailCopy,
  emailDate,
  emailAmount,
  teamMessageCopy,
  missionReplyEmailCopy,
} from "./emailMessages";
import { messageVersHtml } from "./messageEquipe";
import {
  buildReminderEmail,
  groupRemindersByRecipient,
} from "./reminderGrouping";
import {
  buildPublishReminderEmail,
  FALLBACK_ZONE,
  groupPublishReminders,
  localHour,
  reminderKindAt,
  type PublishReminderKind,
} from "./publishReminders";
import { creatorZoneOnly } from "./creatorTimezone";
import { isPlannedToday } from "./calendarStatus";
import { missionLabelFor } from "./missionLabel";
import { resolveCreatorKind } from "./roles";

/**
 * Notifications EMAIL (Resend) — 5 événements : invitation créateur, vidéo
 * validée, vidéo refusée, paiement effectué, rappel de deadline.
 *
 * ARCHITECTURE — pourquoi des actions planifiées :
 * une mutation Convex est transactionnelle et ne peut pas faire d'I/O réseau.
 * Chaque événement métier fait donc `ctx.scheduler.runAfter(0, internal.emails.X)`.
 * Conséquence directe et voulue : la transaction métier (validation, refus,
 * paiement) est DÉJÀ committée quand l'email part — un Resend en panne ne peut
 * structurellement pas casser le workflow. Les actions ne jettent jamais : elles
 * loggent et retournent un statut.
 *
 * Corollaire pour le paiement en masse (chantier A) : chaque cycle planifie SON
 * action indépendamment → les envois sont parallèles et hors transaction, ils ne
 * ralentissent ni ne font échouer la boucle de marquage.
 *
 * DÉSACTIVATION : sans les 3 variables d'env (cf emailApi.emailConfig), tout est
 * no-op. Les destinataires de test/seed sont filtrés en plus (isNonNotifiableRecipient).
 */

/**
 * Statuts où la balle est dans le camp du CRÉATEUR (donc relançables).
 * SOURCE UNIQUE : utilisée par le cron de rappel ET par la relance manuelle
 * (assignments.nudgeAssignment) — ne pas la dupliquer.
 */
export const UNFINISHED_STATUSES = [
  "todo",
  "in_progress",
  "video_rejected",
] as const;

/** Fenêtre de rappel : on relance une mission qui échoit dans <= 48 h. */
const REMINDER_WINDOW_MS = 2 * 24 * 60 * 60 * 1000;

/** Sécurité : borne le nombre d'emails d'un seul run de cron. */
const REMINDER_MAX_PER_RUN = 200;

type Outcome =
  | { ok: true }
  | { ok: false; reason: "disabled" | "not-found" | "test-recipient" | "send-failed" };

const DISABLED: Outcome = { ok: false, reason: "disabled" };

/** Log unique quand le canal n'est pas configuré (même esprit que snytchDrive). */
function warnDisabled(event: string): Outcome {
  console.info(
    `[emails] canal désactivé (RESEND_API_KEY / RESEND_FROM / APP_BASE_URL absents) — ` +
      `« ${event} » non envoyé. Pour activer : ${EMAIL_ENV_HINT}`,
  );
  return DISABLED;
}

// Date et montant vivent dans convex/emailMessages.ts (emailDate / emailAmount) :
// leur MISE EN FORME dépend de la langue du destinataire, comme la copie. Les
// versions locales, figées en français, ont été retirées avec le câblage des
// six e-mails restants.

/** Envoie + logge l'échec sans jamais jeter. */
async function deliver(
  cfg: EmailConfig,
  event: string,
  to: string,
  subject: string,
  html: string,
): Promise<Outcome> {
  const res = await sendEmail(cfg, { to, subject, html });
  if (!res.ok) {
    console.error(`[emails] échec d'envoi « ${event} » → ${to} : ${res.error}`);
    return { ok: false, reason: "send-failed" };
  }
  return { ok: true };
}

// ─── Lectures internes (les actions n'accèdent pas à la DB directement) ───────

export const getCreatorContact = internalQuery({
  args: { creatorId: v.id("creators") },
  handler: async (ctx, { creatorId }) => {
    const c = await ctx.db.get(creatorId);
    if (!c) return null;
    // LANGUE DU DESTINATAIRE — cf localeOrDefault côté rendu. Absente ⇒ français.
    return { email: c.email, name: c.name, locale: c.locale ?? null };
  },
});

/**
 * Destinataire d'un lien de reset : l'email EXACT du compte de connexion (pas
 * celui d'une fiche, qu'un admin a pu modifier depuis), le prénom de sa fiche
 * créatrice s'il en a une, et la langue du compte (`users.locale`, puis fiche).
 */
export const getPasswordResetContact = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const user = await ctx.db.get(userId);
    if (!user) return null;
    const account = await ctx.db
      .query("authAccounts")
      .withIndex("userIdAndProvider", (q) =>
        q.eq("userId", userId).eq("provider", "password"),
      )
      .first();
    if (!account) return null;
    const fiches = await ctx.db
      .query("creators")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    const locale =
      user.locale && user.locale.trim() !== ""
        ? user.locale
        : (fiches.find((f) => f.locale && f.locale.trim() !== "")?.locale ?? null);
    return {
      email: account.providerAccountId,
      name: fiches[0]?.name ?? null,
      locale,
    };
  },
});

/** Contact + libellé de mission pour les mails liés à un assignment. */
export const getAssignmentNotifyData = internalQuery({
  args: { assignmentId: v.id("assignments") },
  handler: async (ctx, { assignmentId }) => {
    const a = await ctx.db.get(assignmentId);
    if (!a) return null;
    const c = await ctx.db.get(a.creatorId);
    if (!c) return null;
    const format = a.formatId ? await ctx.db.get(a.formatId) : null;
    return {
      email: c.email,
      name: c.name,
      // LANGUE DU DESTINATAIRE — un e-mail part TOUJOURS dans sa langue, jamais
      // dans celle de l'expéditeur ni du serveur. Absente ⇒ le rendu retombe sur
      // le français (localeOrDefault) : ici on ne décide rien, on transporte.
      locale: c.locale ?? null,
      // null = aucun format nommé rattaché. Chaque template formule sa phrase
      // en conséquence (pas de repli « ta mission » qui donnait « ta vidéo pour
      // ta mission »).
      missionLabel: format?.name ?? null,
      dueDate: a.dueDate,
      feedback: a.videoReviewFeedback ?? null,
      // Permet à la relance manuelle d'adapter son message (refus à corriger vs
      // vidéo attendue).
      status: a.status,
    };
  },
});

/**
 * Missions à relancer : échéance dans <= windowMs (les retards inclus) ET pas
 * encore relancées. Requête index-backed (by_project_status) par projet et par
 * statut « balle au créateur » — pas de scan global de la table.
 */
export const listDeadlineReminderTargets = internalQuery({
  args: { dueBefore: v.number() },
  handler: async (ctx, { dueBefore }) => {
    const projects = await ctx.db.query("projects").collect();
    const out: {
      assignmentId: Id<"assignments">;
      email: string;
      name: string;
      /** Langue du destinataire (null ⇒ français). */
      locale: string | null;
      /** null = pas de format nommé (cf getAssignmentNotifyData). */
      missionLabel: string | null;
      dueDate: number;
    }[] = [];
    const creatorCache = new Map<string, Doc<"creators"> | null>();
    for (const project of projects) {
      for (const status of UNFINISHED_STATUSES) {
        const rows = await ctx.db
          .query("assignments")
          .withIndex("by_project_status", (q) =>
            q.eq("projectId", project._id).eq("status", status),
          )
          .collect();
        for (const a of rows) {
          if (a.dueDate > dueBefore) continue;
          // Anti-spam : UN rappel par mission, jamais de boucle.
          if (a.deadlineReminderSentAt !== undefined) continue;
          const key = a.creatorId as string;
          if (!creatorCache.has(key)) {
            creatorCache.set(key, await ctx.db.get(a.creatorId));
          }
          const c = creatorCache.get(key);
          if (!c) continue;
          const format = a.formatId ? await ctx.db.get(a.formatId) : null;
          out.push({
            assignmentId: a._id,
            email: c.email,
            name: c.name,
            locale: c.locale ?? null,
            missionLabel: format?.name ?? null,
            dueDate: a.dueDate,
          });
        }
      }
    }
    return out.sort((x, y) => x.dueDate - y.dueDate);
  },
});

/** Marqueur anti-spam. Posé APRÈS l'envoi (un échec pourra être re-tenté). */
export const markDeadlineReminderSent = internalMutation({
  args: { assignmentId: v.id("assignments"), at: v.number() },
  handler: async (ctx, { assignmentId, at }) => {
    const a = await ctx.db.get(assignmentId);
    if (!a) return;
    await ctx.db.patch(assignmentId, { deadlineReminderSentAt: at });
  },
});

// ─── 1. Invitation créateur ──────────────────────────────────────────────────

export const sendCreatorInvite = internalAction({
  args: { creatorId: v.id("creators"), token: v.string() },
  handler: async (ctx, { creatorId, token }): Promise<Outcome> => {
    const cfg = emailConfig();
    if (!cfg) return warnDisabled("invitation créateur");
    const c = await ctx.runQuery(internal.emails.getCreatorContact, {
      creatorId,
    });
    if (!c) return { ok: false, reason: "not-found" };
    if (isNonNotifiableRecipient(c.email, c.name)) {
      return { ok: false, reason: "test-recipient" };
    }
    const url = `${cfg.appBaseUrl}/join/${token}`;
    // Langue du DESTINATAIRE (creators.locale), pas celle du serveur. Absente ⇒
    // français : inviteEmailCopy applique le défaut, il n'y a ni cookie ni
    // Accept-Language de ce côté.
    const copy = inviteEmailCopy(c.locale);
    const subject = copy.subject;
    const html = renderEmail({
      title: subject,
      bodyHtml:
        p(copy.greeting(escapeHtml(c.name))) +
        p(copy.intro) +
        p(copy.linkHint),
      cta: { label: copy.ctaLabel, url },
      footerNote: copy.footerNote,
    });
    return deliver(cfg, "invitation créateur", c.email, subject, html);
  },
});

// ─── 1 bis. Mot de passe oublié ──────────────────────────────────────────────

export const sendPasswordReset = internalAction({
  args: { userId: v.id("users"), token: v.string() },
  handler: async (ctx, { userId, token }): Promise<Outcome> => {
    const cfg = emailConfig();
    if (!cfg) return warnDisabled("mot de passe oublié");
    const c = await ctx.runQuery(internal.emails.getPasswordResetContact, {
      userId,
    });
    if (!c) return { ok: false, reason: "not-found" };
    if (isNonNotifiableRecipient(c.email, c.name ?? undefined)) {
      return { ok: false, reason: "test-recipient" };
    }
    const copy = passwordResetEmailCopy(c.locale);
    const html = renderEmail({
      title: copy.subject,
      bodyHtml:
        p(copy.greeting(c.name === null ? null : escapeHtml(c.name))) +
        p(copy.intro),
      cta: { label: copy.ctaLabel, url: `${cfg.appBaseUrl}/reset-password/${token}` },
      footerNote: copy.footerNote,
    });
    return deliver(cfg, "mot de passe oublié", c.email, copy.subject, html);
  },
});

// ─── 2. Vidéo validée ────────────────────────────────────────────────────────

export const sendVideoApproved = internalAction({
  args: { assignmentId: v.id("assignments") },
  handler: async (ctx, { assignmentId }): Promise<Outcome> => {
    const cfg = emailConfig();
    if (!cfg) return warnDisabled("vidéo validée");
    const d = await ctx.runQuery(internal.emails.getAssignmentNotifyData, {
      assignmentId,
    });
    if (!d) return { ok: false, reason: "not-found" };
    if (isNonNotifiableRecipient(d.email, d.name)) {
      return { ok: false, reason: "test-recipient" };
    }
    const url = `${cfg.appBaseUrl}/app/assignments/${assignmentId}`;
    const copy = approvedEmailCopy(d.locale);
    const subject = copy.subject;
    // Sans format nommé, on supprime le complément plutôt que d'écrire
    // « C'est bon pour ta mission » (cf missionLabel null).
    const missionStrong =
      d.missionLabel === null
        ? null
        : `<strong>${escapeHtml(d.missionLabel)}</strong>`;
    const html = renderEmail({
      title: subject,
      bodyHtml:
        p(copy.greeting(escapeHtml(d.name))) + p(copy.body(missionStrong)),
      cta: { label: copy.ctaLabel, url },
    });
    return deliver(cfg, "vidéo validée", d.email, subject, html);
  },
});

// ─── 3. Vidéo refusée (réutilise le feedback admin déjà obligatoire) ─────────

export const sendVideoRejected = internalAction({
  args: { assignmentId: v.id("assignments") },
  handler: async (ctx, { assignmentId }): Promise<Outcome> => {
    const cfg = emailConfig();
    if (!cfg) return warnDisabled("vidéo refusée");
    const d = await ctx.runQuery(internal.emails.getAssignmentNotifyData, {
      assignmentId,
    });
    if (!d) return { ok: false, reason: "not-found" };
    if (isNonNotifiableRecipient(d.email, d.name)) {
      return { ok: false, reason: "test-recipient" };
    }
    const url = `${cfg.appBaseUrl}/app/assignments/${assignmentId}`;
    const feedbackBlock =
      d.feedback === null
        ? ""
        : `<blockquote style="margin:0 0 12px;padding:10px 14px;border-left:3px solid #cbd5e1;background:#f8fafc;color:#334155;white-space:pre-wrap">${escapeHtml(
            d.feedback,
          )}</blockquote>`;
    // Aucun emoji sur cet email (consigne explicite, tenue dans les deux langues).
    const copy = rejectedEmailCopy(d.locale);
    const subject = copy.subject;
    const missionStrong =
      d.missionLabel === null
        ? null
        : `<strong>${escapeHtml(d.missionLabel)}</strong>`;
    const html = renderEmail({
      title: subject,
      bodyHtml:
        p(copy.greeting(escapeHtml(d.name))) +
        p(copy.intro(missionStrong)) +
        feedbackBlock +
        p(copy.closing),
      cta: { label: copy.ctaLabel, url },
    });
    return deliver(cfg, "vidéo refusée", d.email, subject, html);
  },
});

// ─── 4. Paiement effectué ────────────────────────────────────────────────────

/**
 * ANNULATION d'un paiement — e-mail de correction. Jumeau exact de
 * `sendPaymentPaid` (mêmes gardes : e-mail désactivé, destinataire de test,
 * fiche introuvable), parce que c'est le MÊME événement vu à l'envers et qu'il
 * doit se comporter pareil quand rien n'est configuré.
 */
export const sendPaymentReverted = internalAction({
  args: {
    creatorId: v.id("creators"),
    amount: v.number(),
    /** Devise de la row payée (absente ⇒ dollar, cf emailAmount). */
    currency: v.optional(v.string()),
    cycleStart: v.number(),
    cycleEnd: v.number(),
  },
  handler: async (
    ctx,
    { creatorId, amount, currency, cycleStart, cycleEnd },
  ): Promise<Outcome> => {
    const cfg = emailConfig();
    if (!cfg) return warnDisabled("paiement annulé");
    const c = await ctx.runQuery(internal.emails.getCreatorContact, {
      creatorId,
    });
    if (!c) return { ok: false, reason: "not-found" };
    if (isNonNotifiableRecipient(c.email, c.name)) {
      return { ok: false, reason: "test-recipient" };
    }
    const url = `${cfg.appBaseUrl}/app/gains`;
    const copy = revertedEmailCopy(c.locale);
    const period = copy.period(
      emailDate(cycleStart, c.locale),
      emailDate(cycleEnd - 86_400_000, c.locale),
    );
    const money = emailAmount(amount, c.locale, currency);
    const html = renderEmail({
      title: copy.subject,
      bodyHtml:
        p(copy.greeting(escapeHtml(c.name))) +
        p(
          copy.body(
            `<strong>${escapeHtml(period)}</strong>`,
            `<strong>${escapeHtml(money)}</strong>`,
          ),
        ) +
        p(copy.detail),
      cta: { label: copy.ctaLabel, url },
    });
    return deliver(cfg, "paiement annulé", c.email, copy.subject, html);
  },
});

export const sendPaymentPaid = internalAction({
  args: {
    creatorId: v.id("creators"),
    amount: v.number(),
    /** Devise de la row payée (absente ⇒ dollar, cf emailAmount). */
    currency: v.optional(v.string()),
    cycleStart: v.number(),
    cycleEnd: v.number(),
  },
  handler: async (
    ctx,
    { creatorId, amount, currency, cycleStart, cycleEnd },
  ): Promise<Outcome> => {
    const cfg = emailConfig();
    if (!cfg) return warnDisabled("paiement effectué");
    const c = await ctx.runQuery(internal.emails.getCreatorContact, {
      creatorId,
    });
    if (!c) return { ok: false, reason: "not-found" };
    if (isNonNotifiableRecipient(c.email, c.name)) {
      return { ok: false, reason: "test-recipient" };
    }
    const url = `${cfg.appBaseUrl}/app/gains`;
    // cycleEnd est exclusif côté modèle → dernier jour inclus = cycleEnd - 1 j.
    // « du X au Y » plutôt qu'un tiret (aucun tiret cadratin dans les contenus).
    const copy = paidEmailCopy(c.locale);
    const period = copy.period(
      emailDate(cycleStart, c.locale),
      emailDate(cycleEnd - 86_400_000, c.locale),
    );
    const money = emailAmount(amount, c.locale, currency);
    const subject = copy.subject(money);
    const html = renderEmail({
      title: subject,
      bodyHtml:
        p(copy.greeting(escapeHtml(c.name))) +
        p(
          copy.body(
            `<strong>${escapeHtml(period)}</strong>`,
            `<strong>${escapeHtml(money)}</strong>`,
          ),
        ) +
        p(copy.detail),
      cta: { label: copy.ctaLabel, url },
    });
    return deliver(cfg, "paiement effectué", c.email, subject, html);
  },
});

// ─── 6. Nouvelle mission assignée (unitaire ET masse) ────────────────────────

/**
 * Déclenché à CHAQUE appel d'assignation (assignScriptCampaign / assignFormat),
 * donc UNE fois par créateur même quand la mutation crée N vidéos, et une fois
 * par créateur en assignation de masse (le bulk boucle sur la mutation unitaire).
 * Planifié : 30 assignations d'un coup = 30 envois parallèles hors transaction.
 */
export const sendAssignmentCreated = internalAction({
  args: { assignmentId: v.id("assignments"), count: v.number() },
  handler: async (ctx, { assignmentId, count }): Promise<Outcome> => {
    const cfg = emailConfig();
    if (!cfg) return warnDisabled("nouvelle mission assignée");
    const d = await ctx.runQuery(internal.emails.getAssignmentNotifyData, {
      assignmentId,
    });
    if (!d) return { ok: false, reason: "not-found" };
    if (isNonNotifiableRecipient(d.email, d.name)) {
      return { ok: false, reason: "test-recipient" };
    }
    const url = `${cfg.appBaseUrl}/app/assignments/${assignmentId}`;
    const copy = assignedEmailCopy(d.locale);
    const subject = copy.subject(count);
    const missionStrong =
      d.missionLabel === null
        ? null
        : `<strong>${escapeHtml(d.missionLabel)}</strong>`;
    const html = renderEmail({
      title: subject,
      bodyHtml:
        p(copy.greeting(escapeHtml(d.name))) +
        p(copy.body(count, missionStrong)) +
        p(copy.schedule(escapeHtml(emailDate(d.dueDate, d.locale)))),
      cta: { label: copy.ctaLabel(count), url },
    });
    return deliver(cfg, "nouvelle mission assignée", d.email, subject, html);
  },
});

// ─── 7. Relance MANUELLE (bouton admin de la file « à traiter ») ──────────────

/**
 * Relance déclenchée à la main par l'admin. Ton encourageant, jamais
 * sanctionnant : on propose de débloquer, on ne réprimande pas. Le message
 * s'adapte au statut (retour à corriger vs vidéo attendue).
 * L'anti-spam (1 / mission / 24 h) est porté par assignments.nudgeAssignment.
 */
export const sendManualNudge = internalAction({
  args: { assignmentId: v.id("assignments") },
  handler: async (ctx, { assignmentId }): Promise<Outcome> => {
    const cfg = emailConfig();
    if (!cfg) return warnDisabled("relance manuelle");
    const d = await ctx.runQuery(internal.emails.getAssignmentNotifyData, {
      assignmentId,
    });
    if (!d) return { ok: false, reason: "not-found" };
    if (isNonNotifiableRecipient(d.email, d.name)) {
      return { ok: false, reason: "test-recipient" };
    }
    const url = `${cfg.appBaseUrl}/app/assignments/${assignmentId}`;
    const copy = nudgeEmailCopy(d.locale);
    const on =
      d.missionLabel === null
        ? copy.fallbackMission
        : `<strong>${escapeHtml(d.missionLabel)}</strong>`;
    const rejected = d.status === "video_rejected";
    const subject = copy.subject(rejected);
    const html = renderEmail({
      title: subject,
      bodyHtml: rejected
        ? p(copy.greeting(escapeHtml(d.name))) +
          p(copy.rejectedBody(on)) +
          p(copy.rejectedClosing)
        : p(copy.greeting(escapeHtml(d.name))) +
          p(
            copy.pendingBody(
              on,
              `<strong>${escapeHtml(emailDate(d.dueDate, d.locale))}</strong>`,
            ),
          ) +
          p(copy.pendingClosing),
      cta: { label: copy.ctaLabel(rejected), url },
    });
    return deliver(cfg, "relance manuelle", d.email, subject, html);
  },
});

/**
 * MISSION ANNULÉE — planifié par l'abandon quand la case « Prévenir la
 * créatrice par email » est cochée (assignments.cancelAssignmentCore). La
 * mission disparaît de son espace ; si une vidéo était envoyée, l'email dit
 * qu'elle est conservée.
 */
export const sendAssignmentCancelled = internalAction({
  args: { assignmentId: v.id("assignments"), videoKept: v.boolean() },
  handler: async (ctx, { assignmentId, videoKept }): Promise<Outcome> => {
    const cfg = emailConfig();
    if (!cfg) return warnDisabled("mission annulée");
    const d = await ctx.runQuery(internal.assignments.getCancelNotifyData, { assignmentId });
    if (!d) return { ok: false, reason: "not-found" };
    if (isNonNotifiableRecipient(d.email, d.name)) {
      return { ok: false, reason: "test-recipient" };
    }
    const copy = cancelledEmailCopy(d.locale);
    const html = renderEmail({
      title: copy.subject,
      bodyHtml:
        p(copy.greeting(escapeHtml(d.name))) +
        p(
          copy.body(
            `<strong>${escapeHtml(d.missionLabel)}</strong>`,
            `<strong>${escapeHtml(emailDate(d.day, d.locale))}</strong>`,
          ),
        ) +
        (videoKept ? p(copy.videoKept) : "") +
        p(copy.closing),
      cta: { label: copy.ctaLabel, url: `${cfg.appBaseUrl}/app` },
    });
    return deliver(cfg, "mission annulée", d.email, copy.subject, html);
  },
});

// ─── Message de l'équipe à une créatrice (le coach) ─────────────────────────

export const getTeamMessage = internalQuery({
  args: { messageId: v.id("creatorMessages") },
  handler: async (ctx, { messageId }) => {
    const m = await ctx.db.get(messageId);
    if (!m) return null;
    const c = await ctx.db.get(m.creatorId);
    if (!c) return null;
    return { objet: m.objet, message: m.message, locale: m.locale, email: c.email, name: c.name };
  },
});

/**
 * Le message écrit par Claude et relu par l'équipe (convex/mcpCoach). Le texte
 * est ÉCHAPPÉ et mis en paragraphes (convex/messageEquipe) ; le gabarit signe.
 */
export const sendTeamMessage = internalAction({
  args: { messageId: v.id("creatorMessages") },
  handler: async (ctx, { messageId }): Promise<Outcome> => {
    const cfg = emailConfig();
    if (!cfg) return warnDisabled("message de l'équipe");
    const d = await ctx.runQuery(internal.emails.getTeamMessage, { messageId });
    if (!d) return { ok: false, reason: "not-found" };
    if (isNonNotifiableRecipient(d.email, d.name)) return { ok: false, reason: "test-recipient" };
    const html = renderEmail({
      title: d.objet,
      bodyHtml: messageVersHtml(d.message),
      cta: { label: teamMessageCopy(d.locale).ctaLabel, url: `${cfg.appBaseUrl}/app` },
    });
    return deliver(cfg, "message de l'équipe", d.email, d.objet, html);
  },
});

/**
 * RÉPONSE DE L'ÉQUIPE sur le fil d'une mission (axe 6) — planifiée par
 * `missionThread.addTeamReply`. Le message cité tel quel (texte brut échappé),
 * le bouton ouvre le fil de la mission. Mêmes gardes que les autres e-mails.
 */
export const sendMissionReply = internalAction({
  args: { messageId: v.id("missionMessages") },
  handler: async (ctx, { messageId }): Promise<Outcome> => {
    const cfg = emailConfig();
    if (!cfg) return warnDisabled("réponse sur une mission");
    const d = await ctx.runQuery(internal.missionThread.getMessageForNotify, { messageId });
    if (!d || !d.email) return { ok: false, reason: "not-found" };
    if (isNonNotifiableRecipient(d.email, d.creatorName)) {
      return { ok: false, reason: "test-recipient" };
    }
    const copy = missionReplyEmailCopy(d.locale);
    const subject = copy.subject(d.author);
    const hook = d.hook === null ? null : `<strong>« ${escapeHtml(d.hook)} »</strong>`;
    const html = renderEmail({
      title: subject,
      bodyHtml:
        p(copy.greeting(escapeHtml(d.creatorName))) +
        p(copy.intro(hook)) +
        `<blockquote style="margin:0 0 12px;padding:10px 14px;border-left:3px solid #cbd5e1;background:#f8fafc;color:#334155;white-space:pre-wrap">${escapeHtml(
          d.text,
        )}</blockquote>`,
      cta: {
        label: copy.ctaLabel,
        url: `${cfg.appBaseUrl}/app/assignments/${d.assignmentId}/fil`,
      },
    });
    return deliver(cfg, "réponse sur une mission", d.email, subject, html);
  },
});

// ─── 5. Rappel de deadline (cron) ────────────────────────────────────────────

export type ReminderSummary = {
  ok: boolean;
  candidates: number;
  sent: number;
  skipped: number;
  failed: number;
};

/**
 * Cron quotidien : relance les créateurs dont une mission échoit sous 48 h (les
 * retards inclus) et qui n'ont pas encore été relancés sur CETTE mission.
 *
 * Anti-spam : le marqueur `deadlineReminderSentAt` est posé après un envoi
 * réussi → une mission ne génère JAMAIS deux rappels. Un envoi échoué ne pose
 * pas le marqueur (re-tentable au run suivant).
 */
export const runDeadlineReminders = internalAction({
  args: {},
  handler: async (ctx): Promise<ReminderSummary> => {
    const cfg = emailConfig();
    if (!cfg) {
      warnDisabled("rappel de deadline");
      return { ok: false, candidates: 0, sent: 0, skipped: 0, failed: 0 };
    }
    const now = Date.now();
    const targets = await ctx.runQuery(
      internal.emails.listDeadlineReminderTargets,
      { dueBefore: now + REMINDER_WINDOW_MS },
    );
    let sent = 0;
    let skipped = 0;
    let failed = 0;
    // GROUPAGE par destinataire AVANT de borner : la borne compte des E-MAILS,
    // pas des missions. La borner sur les missions couperait un lot en deux et
    // renverrait le reste le lendemain — soit exactement le second e-mail qu'on
    // cherche à supprimer.
    const groups = groupRemindersByRecipient(targets, now).slice(
      0,
      REMINDER_MAX_PER_RUN,
    );
    for (const g of groups) {
      if (isNonNotifiableRecipient(g.email, g.name)) {
        skipped += g.items.length;
        continue;
      }
      const mail = buildReminderEmail(
        g,
        now,
        reminderEmailCopy(g.locale),
        cfg.appBaseUrl,
      );
      const subject = mail.subject;
      const html = renderEmail({
        title: subject,
        bodyHtml: mail.bodyHtml,
        cta: { label: mail.ctaLabel, url: mail.ctaUrl },
      });
      const res = await deliver(cfg, "rappel de deadline", g.email, subject, html);
      if (res.ok) {
        // Le marqueur reste PAR MISSION : c'est lui qui garantit qu'une mission
        // ne relance qu'une fois. Un envoi groupé les marque TOUTES — sinon les
        // missions non marquées repartiraient dans un second message demain.
        for (const t of g.items) {
          await ctx.runMutation(internal.emails.markDeadlineReminderSent, {
            assignmentId: t.assignmentId,
            at: now,
          });
        }
        sent += g.items.length;
      } else {
        failed += g.items.length;
      }
    }
    if (targets.length > 0) {
      console.info(
        `[emails] rappels deadline : ${groups.length} message(s) pour ${sent} mission(s) relancée(s), ` +
          `${skipped} ignorée(s), ${failed} en échec, sur ${targets.length} candidate(s).`,
      );
    }
    return {
      ok: true,
      candidates: targets.length,
      sent,
      skipped,
      failed,
    };
  },
});

// ─── 6. Jour de publication : 9 h, puis 20 h s'il manque un lien (cron) ─────

/**
 * Missions À PUBLIER prévues aujourd'hui dont la créatrice est, À CET INSTANT,
 * à 9 h ou à 20 h dans SON fuseau — et pas encore relancées pour ce moment-là.
 * Cf convex/publishReminders.ts. Requête par projet sur `to_publish` seul
 * (index by_project_status) : une poignée de lignes, lue une fois par heure.
 *
 * Écartées : les comptes gérés par l'équipe (elle ne publie pas), les talents
 * et clippeurs (autre espace, autre geste), les missions sans jour prévu.
 */
export const listPublishReminderTargets = internalQuery({
  args: { now: v.number() },
  handler: async (ctx, { now }) => {
    const projects = await ctx.db.query("projects").collect();
    const out: {
      assignmentId: Id<"assignments">;
      email: string;
      name: string;
      locale: string | null;
      missionLabel: string | null;
      missing: string[];
      kind: PublishReminderKind;
    }[] = [];
    const creators = new Map<string, { c: Doc<"creators">; zone: string } | null>();
    for (const project of projects) {
      const rows = await ctx.db
        .query("assignments")
        .withIndex("by_project_status", (q) =>
          q.eq("projectId", project._id).eq("status", "to_publish"),
        )
        .collect();
      for (const a of rows) {
        if (a.managedByAdmin === true || a.postDate === undefined) continue;
        const missing = (a.targets ?? [])
          .filter((t) => t.publishedUrl === undefined && t.publicationId === undefined)
          .map((t) => t.platform);
        if (missing.length === 0) continue;
        const key = a.creatorId as string;
        if (!creators.has(key)) {
          const c = await ctx.db.get(a.creatorId);
          creators.set(
            key,
            c && resolveCreatorKind(c.kind) === "partner"
              ? { c, zone: (await creatorZoneOnly(ctx, a.creatorId)) ?? FALLBACK_ZONE }
              : null,
          );
        }
        const entry = creators.get(key);
        if (!entry) continue;
        const kind = reminderKindAt(localHour(now, entry.zone));
        if (kind === null) continue;
        if (!isPlannedToday(a.postDate, now, entry.zone)) continue;
        const sent =
          kind === "morning" ? a.publishDayReminderSentAt : a.publishEveningReminderSentAt;
        if (sent !== undefined) continue;
        const label = await missionLabelFor(ctx, a);
        // Le HOOK d'abord, comme dans ses listes : « tu publies « Il like ses
        // photos à 2 h » » se reconnaît, le nom de campagne non.
        const titre = label.hook ?? label.formatName;
        out.push({
          assignmentId: a._id,
          email: entry.c.email,
          name: entry.c.name,
          locale: entry.c.locale ?? null,
          // « — » = format introuvable : le repli « ta vidéo » se lit mieux.
          missionLabel: titre === "—" ? null : titre,
          missing,
          kind,
        });
      }
    }
    return out;
  },
});

/** Marqueur anti-spam du rappel de publication. Posé APRÈS l'envoi. */
export const markPublishReminderSent = internalMutation({
  args: {
    assignmentId: v.id("assignments"),
    kind: v.union(v.literal("morning"), v.literal("evening")),
    at: v.number(),
  },
  handler: async (ctx, { assignmentId, kind, at }) => {
    const a = await ctx.db.get(assignmentId);
    if (!a) return;
    await ctx.db.patch(
      assignmentId,
      kind === "morning" ? { publishDayReminderSentAt: at } : { publishEveningReminderSentAt: at },
    );
  },
});

/**
 * Cron HORAIRE : chaque créatrice reçoit ses rappels à SON 9 h et à SON 20 h.
 * Un message par créatrice et par moment, qui liste ses missions du jour. Un
 * envoi échoué ne pose pas le marqueur — mais l'heure suivante ne correspond
 * plus : le rappel est perdu, pas doublé (préférable à un « 20 h » reçu à 23 h).
 */
export const runPublishReminders = internalAction({
  args: {},
  handler: async (ctx): Promise<ReminderSummary> => {
    const cfg = emailConfig();
    if (!cfg) {
      warnDisabled("rappel du jour de publication");
      return { ok: false, candidates: 0, sent: 0, skipped: 0, failed: 0 };
    }
    const now = Date.now();
    const targets = await ctx.runQuery(internal.emails.listPublishReminderTargets, { now });
    let sent = 0;
    let skipped = 0;
    let failed = 0;
    const groups = groupPublishReminders(targets).slice(0, REMINDER_MAX_PER_RUN);
    for (const g of groups) {
      if (isNonNotifiableRecipient(g.email, g.name)) {
        skipped += g.items.length;
        continue;
      }
      const mail = buildPublishReminderEmail(g, publishDayEmailCopy(g.locale), cfg.appBaseUrl);
      const html = renderEmail({
        title: mail.subject,
        bodyHtml: mail.bodyHtml,
        cta: { label: mail.ctaLabel, url: mail.ctaUrl },
      });
      const res = await deliver(cfg, "rappel du jour de publication", g.email, mail.subject, html);
      if (res.ok) {
        for (const t of g.items) {
          await ctx.runMutation(internal.emails.markPublishReminderSent, {
            assignmentId: t.assignmentId,
            kind: t.kind,
            at: now,
          });
        }
        sent += g.items.length;
      } else {
        failed += g.items.length;
      }
    }
    if (targets.length > 0) {
      console.info(
        `[emails] rappels du jour de publication : ${groups.length} message(s), ` +
          `${sent} mission(s), ${skipped} ignorée(s), ${failed} en échec.`,
      );
    }
    return { ok: true, candidates: targets.length, sent, skipped, failed };
  },
});
