import { ConvexError, v } from "convex/values";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import { internal } from "./_generated/api";
import { e2eMutation, publicMutation } from "./functions";
import {
  CAREER_ROLE_SLUGS,
  applicationErrors,
  applicationPurgeBefore,
  normalizeHandle,
  type ApplicationField,
  type ApplicationInput,
} from "./careersMath";
import { buildJobApplicationMessage } from "./notificationMessage";
import { deliver, resolveNotifyContext, type Outcome } from "./notifications";

/**
 * CANDIDATURES — le formulaire public de la page carrières
 * (`/careers/<poste>/apply`) dépose ici, sans compte.
 *
 * C'est une des rares mutations PUBLIQUES du dépôt (cf convex/functions,
 * `publicMutation`) : n'importe qui peut l'appeler avec l'URL Convex, qui est
 * dans le bundle. Ce qui la tient :
 *   - les règles du formulaire rejouées ici (`applicationErrors`, la même
 *     source que l'écran) : longueurs bornées, poste connu, consentement coché ;
 *   - un champ piège (`website`) qu'un humain ne voit pas : rempli, la réponse
 *     est la même qu'un envoi réussi et rien n'est écrit ;
 *   - un doublon (même e-mail, même poste, moins de 24 h) ne réécrit rien et ne
 *     relance pas d'alerte — le double clic, le retour arrière ;
 *   - au-delà de `MAX_PAR_EMAIL_24H` envois d'une même adresse, ou de
 *     `MAX_PAR_HEURE` candidatures en une heure toutes adresses confondues, on
 *     n'écrit plus : la table et le canal Telegram ne servent pas de déversoir.
 *
 * Données personnelles : l'alerte Telegram ne porte ni l'e-mail ni le numéro
 * (cf `buildJobApplicationMessage`) ; la candidature entière ne se lit qu'avec
 * l'outil Claude `candidatures`, réservé aux superadmins (convex/mcpCandidatures).
 */

const HEURE_MS = 60 * 60 * 1000;
const JOUR_MS = 24 * HEURE_MS;
export const MAX_PAR_EMAIL_24H = 4;
export const MAX_PAR_HEURE = 30;

/** Le pays du poste, tel que l'équipe le lit dans l'alerte. */
const PAYS_FR: Record<(typeof CAREER_ROLE_SLUGS)[number], string> = {
  germany: "Allemagne",
  italy: "Italie",
  spain: "Espagne",
  "united-states": "États-Unis",
};

export function paysDuPoste(role: string): string {
  return (PAYS_FR as Record<string, string | undefined>)[role] ?? role;
}

export const submitApplication = publicMutation({
  args: {
    role: v.string(),
    name: v.string(),
    email: v.string(),
    whatsapp: v.string(),
    livesInCountry: v.union(v.boolean(), v.null()),
    accounts: v.array(
      v.object({
        platform: v.union(v.literal("tiktok"), v.literal("instagram")),
        handle: v.string(),
      }),
    ),
    managed: v.union(v.literal("never"), v.literal("a_few"), v.literal("whole_team"), v.null()),
    managedFor: v.string(),
    firstMonth: v.union(v.literal("0_4"), v.literal("5_8"), v.literal("9_plus"), v.null()),
    exclusive: v.union(v.boolean(), v.null()),
    exclusiveWith: v.string(),
    why: v.string(),
    consent: v.boolean(),
    /** Champ piège : invisible pour un humain, rempli par un robot. */
    website: v.string(),
  },
  handler: async (ctx, { website, ...input }): Promise<{ ok: true }> => {
    if (website.trim() !== "") return { ok: true };

    const accounts = input.accounts
      .map((a) => ({ platform: a.platform, handle: normalizeHandle(a.handle) }))
      .filter((a) => a.handle.length > 0);
    const candidature: ApplicationInput = { ...input, accounts };
    const fields: ApplicationField[] = applicationErrors(candidature, undefined, CAREER_ROLE_SLUGS);
    if (fields.length > 0) throw new ConvexError({ code: "invalid" as const, fields });
    // Les `null` ont été refusés juste au-dessus : ces lectures sont sûres.
    const { livesInCountry, managed, firstMonth, exclusive } = candidature;
    if (livesInCountry === null || managed === null || firstMonth === null || exclusive === null) {
      throw new ConvexError({ code: "invalid" as const, fields });
    }

    const now = Date.now();
    const email = input.email.trim().toLowerCase();
    const memeAdresse = (
      await ctx.db
        .query("jobApplications")
        .withIndex("by_email", (q) => q.eq("email", email))
        .collect()
    ).filter((a) => a._creationTime > now - JOUR_MS);
    if (memeAdresse.some((a) => a.role === input.role)) return { ok: true };
    if (memeAdresse.length >= MAX_PAR_EMAIL_24H) return { ok: true };

    const dernieres = await ctx.db.query("jobApplications").order("desc").take(MAX_PAR_HEURE);
    if (dernieres.length === MAX_PAR_HEURE && dernieres[MAX_PAR_HEURE - 1]._creationTime > now - HEURE_MS) {
      throw new ConvexError({ code: "busy" as const });
    }

    const managedFor = input.managedFor.trim();
    const exclusiveWith = input.exclusiveWith.trim();
    const applicationId = await ctx.db.insert("jobApplications", {
      role: input.role,
      name: input.name.trim(),
      email,
      whatsapp: input.whatsapp.trim(),
      livesInCountry,
      accounts,
      managed,
      ...(managedFor !== "" && managed !== "never" ? { managedFor } : {}),
      firstMonth,
      exclusive,
      ...(exclusive && exclusiveWith !== "" ? { exclusiveWith } : {}),
      why: input.why.trim(),
      consentAt: now,
    });
    await ctx.scheduler.runAfter(0, internal.careers.notifyApplication, { applicationId });
    return { ok: true };
  },
});

/** Ce que l'alerte a le droit de lire : ni l'e-mail, ni le numéro, ni le texte libre. */
export const applicationForNotify = internalQuery({
  args: { applicationId: v.id("jobApplications") },
  handler: async (ctx, { applicationId }) => {
    const a = await ctx.db.get(applicationId);
    if (a === null) return null;
    return {
      role: a.role,
      name: a.name,
      livesInCountry: a.livesInCountry,
      managed: a.managed,
      firstMonth: a.firstMonth,
      exclusiveWith: a.exclusive ? (a.exclusiveWith ?? "?") : null,
      accounts: a.accounts,
    };
  },
});

/**
 * L'alerte Telegram d'une candidature. Elle part par le canal du projet en
 * vitrine du site (celui de la page carrières, cf convex/showcase) et suit sa
 * bascule « Candidature reçue » : éteinte, rien ne part.
 */
export const notifyApplication = internalAction({
  args: { applicationId: v.id("jobApplications") },
  handler: async (ctx, { applicationId }): Promise<Outcome> => {
    const projectId = await ctx.runQuery(internal.showcaseResults.showcaseProject, {});
    if (projectId === null) return { ok: false, reason: "not-found" };
    const a = await ctx.runQuery(internal.careers.applicationForNotify, { applicationId });
    if (a === null) return { ok: false, reason: "not-found" };
    const nctx = await resolveNotifyContext(ctx, projectId, "job_application");
    if (nctx === null) return { ok: false, reason: "event-off" };
    const text = buildJobApplicationMessage({
      country: paysDuPoste(a.role),
      name: a.name,
      livesInCountry: a.livesInCountry,
      managed: a.managed,
      firstMonth: a.firstMonth,
      exclusiveWith: a.exclusiveWith,
      accounts: a.accounts,
    });
    return deliver(ctx, nctx.cfg, "job_application", text);
  },
});

// ─── E2E ──────────────────────────────────────────────────────────────────────

/** E2E — ce que le formulaire a déposé pour une adresse (les garde-fous se lisent au nombre de lignes). */
export const e2eApplicationsByEmail = e2eMutation({
  args: { email: v.string() },
  handler: async (ctx, { email }) =>
    (
      await ctx.db
        .query("jobApplications")
        .withIndex("by_email", (q) => q.eq("email", email.trim().toLowerCase()))
        .collect()
    ).map((a) => ({
      role: a.role,
      name: a.name,
      whatsapp: a.whatsapp,
      livesInCountry: a.livesInCountry,
      accounts: a.accounts,
      managed: a.managed,
      managedFor: a.managedFor ?? null,
      firstMonth: a.firstMonth,
      exclusive: a.exclusive,
      exclusiveWith: a.exclusiveWith ?? null,
      why: a.why,
    })),
});

/** Par passage : de quoi suivre largement le rythme des candidatures. */
const PURGE_PAR_PASSAGE = 200;

/**
 * CONSERVATION — efface les candidatures de plus de deux ans
 * (`APPLICATION_RETENTION_DAYS`), comme `/privacy` le promet. Tâche
 * quotidienne ; l'index `by_creation_time` ne lit que les lignes à effacer.
 * Un passage plein se relance aussitôt pour finir le reste.
 */
export const purgeOldApplications = internalMutation({
  args: {},
  handler: async (ctx): Promise<number> => {
    const before = applicationPurgeBefore(Date.now());
    const old = await ctx.db
      .query("jobApplications")
      .withIndex("by_creation_time", (q) => q.lt("_creationTime", before))
      .take(PURGE_PAR_PASSAGE);
    for (const r of old) await ctx.db.delete(r._id);
    if (old.length === PURGE_PAR_PASSAGE) {
      await ctx.scheduler.runAfter(0, internal.careers.purgeOldApplications, {});
    }
    return old.length;
  },
});

/** E2E — vide la table : les candidatures de test ne sont rattachées à aucun projet. */
export const cleanupTestApplications = e2eMutation({
  args: {},
  handler: async (ctx): Promise<number> => {
    const rows = await ctx.db.query("jobApplications").collect();
    for (const r of rows) await ctx.db.delete(r._id);
    return rows.length;
  },
});
