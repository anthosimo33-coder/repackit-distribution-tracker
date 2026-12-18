import {
  internalAction,
  internalMutation,
  internalQuery,
} from "./_generated/server";
import {
  e2eMutation,
  permissionMutation,
  permissionQuery,
} from "./functions";
import { collectProjectWhopPayments } from "./whopPaymentsAccess";
import { internal } from "./_generated/api";
import { v, type Infer } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import {
  fetchWhopPayments,
  fetchWhopPlans,
  fetchWhopMemberships,
} from "./whopApi";
import { projectFx,
  summarizeWhopRevenue } from "./whopRevenue";
import { monthKeyParis } from "./dateFr";
import { changedFields } from "./changedFields";
import { majTotauxWhop, panierWhop } from "./conversionSync";
import {
  shouldNotifyDispute,
  shouldNotifyRenewalFailure,
} from "./whopNotifyTriggers";

/**
 * Ingestion du REVENU WHOP par projet (rentabilité P2). Un cron horaire
 * (convex/crons.ts) interroge l'API Whop du compte rattaché à CHAQUE projet
 * (projects.whop) et stocke ses paiements (brut/frais/net + statut) dans
 * whopPayments, DÉDUPLIQUÉS par whopId (idempotent). Le NET (après frais Whop)
 * est le chiffre de pilotage (prompt 3 = marge).
 *
 * 🔐 La clé API n'est JAMAIS en base : projects.whop.apiKeyEnvVar NOMME la
 * variable d'env (Convex) qui la porte ; l'action la lit via process.env et la
 * passe à whopApi (en-tête Authorization uniquement, jamais loguée).
 *
 * ⚠️ TS7022 — runHourlySync appelle ctx.runQuery/runMutation(internal.*) et est
 * référencée par le scheduler : son type de retour est ANNOTÉ (WhopSyncSummary).
 */

const UPSERT_CHUNK = 100;

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

// ─── Validateur du paiement normalisé (aligné sur NormalizedWhopPayment + schéma) ─
const whopStatusValidator = v.union(
  v.literal("paid"),
  v.literal("refunded"),
  v.literal("failed"),
  v.literal("pending"),
  v.literal("disputed"),
  v.literal("other"),
);

const whopPaymentArg = v.object({
  whopId: v.string(),
  status: whopStatusValidator,
  rawStatus: v.string(),
  currency: v.string(),
  grossAmount: v.number(),
  feeAmount: v.number(),
  netAmount: v.number(),
  refundedAmount: v.number(),
  taxAmount: v.optional(v.number()),
  paidAt: v.number(),
  planId: v.optional(v.string()),
  membershipId: v.optional(v.string()),
  billingReason: v.optional(v.string()),
  failureMessage: v.optional(v.string()),
  retryable: v.optional(v.boolean()),
  /** Pays de FACTURATION (brut, cf whopApi) — jamais celui de la connexion. */
  billingCountry: v.optional(v.string()),
  memberName: v.optional(v.string()),
  disputeDueAt: v.optional(v.number()),
  disputeReason: v.optional(v.string()),
});

// ─── Config projet ↔ Whop (opérateur, via `npx convex run`) ──────────────────

/**
 * Configure (ou retire) le mapping projet → compte Whop. La CLÉ n'est PAS passée
 * ici (secret env) : seulement le NOM de sa variable d'env (`apiKeyEnvVar`,
 * défaut dérivé du slug), la company et d'éventuels plans. Exemple Snytch :
 *   1. npx convex env set WHOP_API_KEY_SNYTCH <clé>   (--prod pour la prod)
 *   2. npx convex run whopSync:setWhopConfigBySlug '{"slug":"snytch","companyId":"biz_e1zcXWKzcgHgt9"}'
 * Retirer : '{"slug":"snytch","clear":true}'.
 */
export const setWhopConfigBySlug = internalMutation({
  args: {
    slug: v.string(),
    companyId: v.optional(v.string()),
    apiKeyEnvVar: v.optional(v.string()),
    planIds: v.optional(v.array(v.string())),
    clear: v.optional(v.boolean()),
  },
  handler: async (
    ctx,
    { slug, companyId, apiKeyEnvVar, planIds, clear },
  ): Promise<{ updated: boolean; apiKeyEnvVar?: string }> => {
    const project = await ctx.db
      .query("projects")
      .withIndex("by_slug", (q) => q.eq("slug", slug))
      .first();
    if (!project) return { updated: false };
    if (clear) {
      await ctx.db.patch(project._id, { whop: undefined });
      return { updated: true };
    }
    if (!companyId || companyId.trim() === "") {
      throw new Error("companyId requis (ex. biz_e1zcXWKzcgHgt9) pour configurer Whop.");
    }
    const envVar =
      apiKeyEnvVar && apiKeyEnvVar.trim() !== ""
        ? apiKeyEnvVar.trim()
        : `WHOP_API_KEY_${slug.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;
    await ctx.db.patch(project._id, {
      whop: {
        companyId: companyId.trim(),
        apiKeyEnvVar: envVar,
        planIds: planIds && planIds.length > 0 ? planIds : undefined,
      },
    });
    return { updated: true, apiKeyEnvVar: envVar };
  },
});

// ─── Sync (cron + manuel) ────────────────────────────────────────────────────

type WhopProjectConfig = {
  _id: Id<"projects">;
  slug: string;
  companyId: string;
  planIds?: string[];
  apiKeyEnvVar: string;
};

/** Projets configurés pour Whop (config non secrète : NOM de la var d'env, jamais la clé). */
export const listWhopProjects = internalQuery({
  args: { projectId: v.optional(v.id("projects")) },
  handler: async (ctx, { projectId }): Promise<WhopProjectConfig[]> => {
    const projects = projectId
      ? [await ctx.db.get(projectId)].filter(
          (p): p is Doc<"projects"> => p !== null,
        )
      : await ctx.db.query("projects").collect();
    return projects
      .filter((p) => p.whop !== undefined)
      .map((p) => ({
        _id: p._id,
        slug: p.slug,
        companyId: p.whop!.companyId,
        planIds: p.whop!.planIds,
        apiKeyEnvVar: p.whop!.apiKeyEnvVar,
      }));
  },
});

/**
 * Upsert IDEMPOTENT des paiements d'un projet, DÉDUPLIQUÉS par whopId. Une row
 * existante est MISE À JOUR (statut/montants — ex. paid→refunded) sans dupliquer.
 * ANTI-MÉLANGE : on ne réaffecte jamais un paiement d'un autre projet (garde sur
 * projectId), un whopId reste rattaché à son projet d'import.
 */
type UpsertWhopPaymentsResult = {
  inserted: number;
  updated: number;
  unchanged: number;
  skipped: number;
};

/** Cœur de l'upsert des paiements — partagé par la synchro et son semeur e2e. */
async function upsertWhopPaymentsCore(
  ctx: MutationCtx,
  projectId: Id<"projects">,
  payments: Infer<typeof whopPaymentArg>[],
): Promise<UpsertWhopPaymentsResult> {
  let inserted = 0;
  let updated = 0;
  let unchanged = 0;
  let skipped = 0;
  const now = Date.now();
  // Paniers des totaux de conversion touchés (cf conversionSync, « Totaux ») :
  // celui d'avant ET celui d'après, l'abonnement d'un paiement peut changer.
  const paniers = new Set<string>();
  for (const p of payments) {
    const existing = await ctx.db
      .query("whopPayments")
      .withIndex("by_whopId", (q) => q.eq("whopId", p.whopId))
      .first();

    // ANTI-MÉLANGE d'abord : un paiement déjà rattaché à un AUTRE projet est
    // écarté sans rien déclencher. Sans cette garde en tête de boucle, il
    // serait vu comme une ligne neuve et pourrait notifier le mauvais projet.
    if (existing && existing.projectId !== projectId) {
      skipped += 1;
      continue;
    }

    // NOTIFICATIONS hors-app — repérées ici parce que c'est le seul endroit qui
    // voit l'AVANT et l'APRÈS. On notifie au PASSAGE dans l'état, jamais sur
    // l'état : sans ça, la re-synchro horaire ré-alerterait chaque heure tant
    // qu'un litige reste ouvert. Décision entièrement dans
    // convex/whopNotifyTriggers.ts (pur, testé) ; ici on ne fait que planifier.
    //
    // Les envois passent par ctx.scheduler : ils sont donc hors de cette
    // transaction, et un canal en panne ne peut pas faire échouer la synchro.
    const nextSnapshot = {
      status: p.status,
      billingReason: p.billingReason,
      retryable: p.retryable,
      disputeDueAt: p.disputeDueAt,
      paidAt: p.paidAt,
    };
    const prevSnapshot = existing
      ? {
          status: existing.status,
          billingReason: existing.billingReason,
          retryable: existing.retryable,
          disputeDueAt: existing.disputeDueAt,
          paidAt: existing.paidAt,
        }
      : null;
    if (shouldNotifyDispute(prevSnapshot, nextSnapshot, now)) {
      await ctx.scheduler.runAfter(
        0,
        internal.notifications.notifyWhopDispute,
        {
          projectId,
          memberName: p.memberName ?? null,
          reason: p.disputeReason ?? null,
          dueAt: p.disputeDueAt ?? null,
        },
      );
    }
    if (shouldNotifyRenewalFailure(prevSnapshot, nextSnapshot, now)) {
      await ctx.scheduler.runAfter(
        0,
        internal.notifications.notifyWhopRenewalFailed,
        {
          projectId,
          memberName: p.memberName ?? null,
          failureMessage: p.failureMessage ?? null,
        },
      );
    }

    if (existing) {
      // N'ÉCRIRE QUE CE QUI CHANGE : la synchro relit TOUS les paiements
      // chaque heure, et une réécriture à l'identique relançait les écrans
      // analytics ouverts à chaque lot (cf convex/changedFields.ts).
      // `updatedAt` n'est posé que sur un vrai changement ; la fraîcheur de
      // la synchro se lit sur `syncMarkers`.
      const diff = changedFields(existing, {
        status: p.status,
        rawStatus: p.rawStatus,
        currency: p.currency,
        grossAmount: p.grossAmount,
        feeAmount: p.feeAmount,
        netAmount: p.netAmount,
        refundedAmount: p.refundedAmount,
        taxAmount: p.taxAmount,
        paidAt: p.paidAt,
        planId: p.planId,
        membershipId: p.membershipId,
        billingReason: p.billingReason,
        failureMessage: p.failureMessage,
        retryable: p.retryable,
        billingCountry: p.billingCountry,
        memberName: p.memberName,
        // Litige résolu → l'API ne renvoie plus d'échéance : le champ se VIDE
        // (patch à undefined = suppression), le litige disparaît de la carte.
        disputeDueAt: p.disputeDueAt,
        disputeReason: p.disputeReason,
      });
      if (diff === null) {
        unchanged += 1;
        continue;
      }
      await ctx.db.patch(existing._id, { ...diff, updatedAt: now });
      paniers.add(panierWhop(existing._id, existing.membershipId));
      paniers.add(panierWhop(existing._id, p.membershipId));
      updated += 1;
    } else {
      const id = await ctx.db.insert("whopPayments", {
        projectId,
        whopId: p.whopId,
        status: p.status,
        rawStatus: p.rawStatus,
        currency: p.currency,
        grossAmount: p.grossAmount,
        feeAmount: p.feeAmount,
        netAmount: p.netAmount,
        refundedAmount: p.refundedAmount,
        taxAmount: p.taxAmount,
        paidAt: p.paidAt,
        planId: p.planId,
        membershipId: p.membershipId,
        billingReason: p.billingReason,
        failureMessage: p.failureMessage,
        retryable: p.retryable,
        billingCountry: p.billingCountry,
        memberName: p.memberName,
        disputeDueAt: p.disputeDueAt,
        disputeReason: p.disputeReason,
        importedAt: now,
        updatedAt: now,
      });
      paniers.add(panierWhop(id, p.membershipId));
      inserted += 1;
    }
  }
  await majTotauxWhop(ctx, projectId, paniers);
  return { inserted, updated, unchanged, skipped };
}

export const upsertWhopPayments = internalMutation({
  args: {
    projectId: v.id("projects"),
    payments: v.array(whopPaymentArg),
  },
  handler: async (ctx, { projectId, payments }): Promise<UpsertWhopPaymentsResult> =>
    upsertWhopPaymentsCore(ctx, projectId, payments),
});

/**
 * Upsert IDEMPOTENT des libellés d'offres (par projet + planId). Un plan absent de
 * l'appel n'est jamais supprimé (on ne perd pas un libellé sur un hoquet d'API).
 */
/**
 * SEMEUR E2E — un paiement Whop écrit directement, sans appeler l'API.
 *
 * Les paiements n'arrivent en base que par la synchro horaire, qui parle à Whop.
 * Résultat : toute la moitié ARGENT des écrans (revenu par pays, matrice plan ×
 * pays, taux de réussite du paiement) n'était couverte par AUCUN test e2e — il
 * n'y avait aucun moyen d'en fabriquer un. Ce semeur existe pour ça, et pour
 * rien d'autre : il est gaté par le secret e2e comme ses voisins.
 *
 * Il écrit la row telle quelle, sans notification ni dédup croisée : ce n'est
 * pas un chemin d'ingestion, c'est un décor de test.
 */
export const e2eSeedWhopPayment = e2eMutation({
  args: {
    // `e2eMutation` ne scope AUCUN projet (il ne consomme que le secret) : la
    // cible est donc explicite, comme dans les autres semeurs du dépôt.
    projectId: v.id("projects"),
    whopId: v.string(),
    status: v.union(
      v.literal("paid"),
      v.literal("refunded"),
      v.literal("failed"),
      v.literal("pending"),
      v.literal("disputed"),
      v.literal("other"),
    ),
    grossAmount: v.number(),
    netAmount: v.number(),
    paidAt: v.number(),
    currency: v.optional(v.string()),
    planId: v.optional(v.string()),
    membershipId: v.optional(v.string()),
    billingCountry: v.optional(v.string()),
    billingReason: v.optional(v.string()),
  },
  handler: async (ctx, a): Promise<Id<"whopPayments">> => {
    const id = await ctx.db.insert("whopPayments", {
      projectId: a.projectId,
      whopId: a.whopId,
      status: a.status,
      rawStatus: a.status,
      currency: a.currency ?? "EUR",
      grossAmount: a.grossAmount,
      feeAmount: Math.round((a.grossAmount - a.netAmount) * 100) / 100,
      netAmount: a.netAmount,
      refundedAmount: 0,
      paidAt: a.paidAt,
      planId: a.planId,
      membershipId: a.membershipId,
      billingCountry: a.billingCountry,
      billingReason: a.billingReason,
      updatedAt: Date.now(),
      importedAt: Date.now(),
    });
    await majTotauxWhop(ctx, a.projectId, [panierWhop(id, a.membershipId)]);
    return id;
  },
});

/**
 * SEMEUR E2E — un abonnement Whop, pour la SURVIE par marché.
 *
 * Même raison que son voisin : les memberships n'arrivent que par la synchro,
 * et sans eux la colonne « survie » de l'onglet Pays n'était couverte par rien.
 * Seule `accessEndsAt` tranche — c'est la règle du produit (résilié n'est pas
 * expiré), et un test qui sèmerait un statut sans date ne prouverait rien.
 */
export const e2eSeedWhopMembership = e2eMutation({
  args: {
    projectId: v.id("projects"),
    whopMembershipId: v.string(),
    status: v.optional(v.string()),
    /** Fin d'accès. Absente = l'accès court toujours. */
    accessEndsAt: v.optional(v.number()),
    createdAt: v.optional(v.number()),
    planId: v.optional(v.string()),
    /** Annulation (ms) : résilié, l'accès court jusqu'à `accessEndsAt`. */
    canceledAt: v.optional(v.number()),
    /**
     * Accès encore valide ? Par défaut « pas de fin d'accès ». À poser à true
     * pour un RÉSILIÉ (fin d'accès future, accès encore ouvert).
     */
    valid: v.optional(v.boolean()),
    /** Utilisateur Whop : plusieurs abonnements pour une même personne. */
    whopUserId: v.optional(v.string()),
    /** Bras du test A/B posé par l'app dans la metadata du membership. */
    abVariant: v.optional(v.string()),
    /** Lien de parrainage (ref snytch.co/<ref>) posé dans la metadata. */
    ref: v.optional(v.string()),
  },
  handler: async (ctx, a): Promise<Id<"whopMemberships">> => {
    const id = await ctx.db.insert("whopMemberships", {
      projectId: a.projectId,
      whopMembershipId: a.whopMembershipId,
      status: a.status ?? "active",
      valid: a.valid ?? a.accessEndsAt === undefined,
      canceledAt: a.canceledAt,
      createdAt: a.createdAt ?? Date.now(),
      accessEndsAt: a.accessEndsAt,
      planId: a.planId,
      whopUserId: a.whopUserId,
      abVariant: a.abVariant,
      ref: a.ref,
      importedAt: Date.now(),
      updatedAt: Date.now(),
    });
    await majTotauxWhop(ctx, a.projectId, [`m:${a.whopMembershipId}`]);
    return id;
  },
});

/**
 * E2E — pose (ou retire) le mapping Whop d'un projet et rend l'ancien, pour que
 * la spec le RESTAURE. La carte Rentabilité est Whop-gated : sans mapping elle
 * court-circuite avant tout calcul, et aucune spec ne pouvait donc la lire. La
 * clé API n'est jamais lue ici — seule la présence du mapping ouvre la carte.
 */
export const e2eSetProjectWhop = e2eMutation({
  args: {
    projectId: v.id("projects"),
    whop: v.optional(
      v.object({
        companyId: v.string(),
        planIds: v.optional(v.array(v.string())),
        apiKeyEnvVar: v.string(),
      }),
    ),
  },
  handler: async (ctx, { projectId, whop }) => {
    const previous = (await ctx.db.get(projectId))?.whop;
    await ctx.db.patch(projectId, { whop });
    return previous ?? null;
  },
});

/**
 * E2E — la VRAIE ingestion des paiements (pas un semeur) : c'est elle qui ne
 * doit rien réécrire quand rien n'a changé. Même cœur que la synchro horaire.
 */
export const e2eUpsertWhopPayments = e2eMutation({
  args: { projectId: v.id("projects"), payments: v.array(whopPaymentArg) },
  handler: async (ctx, { projectId, payments }): Promise<UpsertWhopPaymentsResult> =>
    upsertWhopPaymentsCore(ctx, projectId, payments),
});

/** E2E — date un passage de synchro, à l'instant choisi par la spec. */
export const e2eMarkWhopSynced = e2eMutation({
  args: { projectId: v.id("projects"), at: v.number() },
  handler: async (ctx, { projectId, at }): Promise<null> =>
    writeWhopSyncMarker(ctx, projectId, at),
});

export const upsertWhopPlans = internalMutation({
  args: {
    projectId: v.id("projects"),
    plans: v.array(
      v.object({
        planId: v.string(),
        name: v.optional(v.string()),
        price: v.optional(v.number()),
        currency: v.optional(v.string()),
        interval: v.optional(v.string()),
      }),
    ),
  },
  handler: async (ctx, { projectId, plans }): Promise<{ upserted: number }> =>
    upsertWhopPlansCore(ctx, projectId, plans),
});

/** Le catalogue d'offres, tel que la synchro l'écrit — partagé avec le semeur e2e. */
async function upsertWhopPlansCore(
  ctx: MutationCtx,
  projectId: Id<"projects">,
  plans: {
    planId: string;
    name?: string;
    price?: number;
    currency?: string;
    interval?: string;
  }[],
): Promise<{ upserted: number }> {
    const now = Date.now();
    let upserted = 0;
    for (const p of plans) {
      const existing = await ctx.db
        .query("whopPlans")
        .withIndex("by_project_planId", (q) =>
          q.eq("projectId", projectId).eq("planId", p.planId),
        )
        .first();
      const fields = {
        name: p.name,
        price: p.price,
        currency: p.currency,
        interval: p.interval,
      };
      if (existing) {
        // Même règle que les paiements : rien de changé, rien d'écrit.
        const diff = changedFields(existing, fields);
        if (diff === null) continue;
        await ctx.db.patch(existing._id, { ...diff, updatedAt: now });
      } else {
        await ctx.db.insert("whopPlans", {
          projectId,
          planId: p.planId,
          ...fields,
          updatedAt: now,
        });
      }
      upserted += 1;
    }
    return { upserted };
}

/** E2E — le catalogue d'offres Whop (prix, devise, rythme), par la même écriture que la synchro. */
export const e2eUpsertWhopPlans = e2eMutation({
  args: {
    projectId: v.id("projects"),
    plans: v.array(
      v.object({
        planId: v.string(),
        name: v.optional(v.string()),
        price: v.optional(v.number()),
        currency: v.optional(v.string()),
        interval: v.optional(v.string()),
      }),
    ),
  },
  handler: async (ctx, { projectId, plans }) => upsertWhopPlansCore(ctx, projectId, plans),
});

/**
 * Upsert IDEMPOTENT des abonnements (memberships), dédup par whopMembershipId.
 * ANTI-MÉLANGE : un membership déjà rattaché à un autre projet n'est pas déplacé.
 */
export const upsertWhopMemberships = internalMutation({
  args: {
    projectId: v.id("projects"),
    memberships: v.array(
      v.object({
        whopMembershipId: v.string(),
        whopUserId: v.optional(v.string()),
        planId: v.optional(v.string()),
        status: v.string(),
        valid: v.optional(v.boolean()),
        createdAt: v.number(),
        canceledAt: v.optional(v.number()),
        accessEndsAt: v.optional(v.number()),
        abVariant: v.optional(v.string()),
        abExperiment: v.optional(v.string()),
        abForced: v.optional(v.boolean()),
        distinctId: v.optional(v.string()),
        ref: v.optional(v.string()),
      }),
    ),
  },
  handler: async (ctx, { projectId, memberships }): Promise<{ upserted: number }> => {
    const now = Date.now();
    let upserted = 0;
    // Une `ref` posée ou changée déplace les ventes de l'abonnement d'une ligne
    // de l'écran « conversion » à l'autre (cf conversionSync, « Totaux »).
    const paniers = new Set<string>();
    for (const m of memberships) {
      const existing = await ctx.db
        .query("whopMemberships")
        .withIndex("by_whopMembershipId", (q) =>
          q.eq("whopMembershipId", m.whopMembershipId),
        )
        .first();
      if (existing && existing.projectId !== projectId) continue;
      const fields = {
        whopUserId: m.whopUserId,
        planId: m.planId,
        status: m.status,
        valid: m.valid,
        createdAt: m.createdAt,
        canceledAt: m.canceledAt,
        accessEndsAt: m.accessEndsAt,
        abVariant: m.abVariant,
        abExperiment: m.abExperiment,
        abForced: m.abForced,
        distinctId: m.distinctId,
        ref: m.ref,
      };
      if (existing) {
        // Même règle que les paiements : rien de changé, rien d'écrit.
        const diff = changedFields(existing, fields);
        if (diff === null) continue;
        await ctx.db.patch(existing._id, { ...diff, updatedAt: now });
        if ("ref" in diff) paniers.add(`m:${m.whopMembershipId}`);
      } else {
        await ctx.db.insert("whopMemberships", {
          projectId,
          whopMembershipId: m.whopMembershipId,
          ...fields,
          updatedAt: now,
          importedAt: now,
        });
        paniers.add(`m:${m.whopMembershipId}`);
      }
      upserted += 1;
    }
    await majTotauxWhop(ctx, projectId, paniers);
    return { upserted };
  },
});

/** Date le dernier passage de la synchro Whop (cf table `syncMarkers`). */
export const markWhopSynced = internalMutation({
  args: { projectId: v.id("projects"), at: v.number() },
  handler: async (ctx, { projectId, at }): Promise<null> =>
    writeWhopSyncMarker(ctx, projectId, at),
});

async function writeWhopSyncMarker(
  ctx: MutationCtx,
  projectId: Id<"projects">,
  at: number,
): Promise<null> {
  const existing = await ctx.db
    .query("syncMarkers")
    .withIndex("by_project_source", (q) =>
      q.eq("projectId", projectId).eq("source", "whop"),
    )
    .first();
  if (existing) await ctx.db.patch(existing._id, { lastSyncAt: at });
  else
    await ctx.db.insert("syncMarkers", {
      projectId,
      source: "whop",
      lastSyncAt: at,
    });
  return null;
}

export interface WhopSyncSummary {
  ok: boolean;
  /** Projets configurés effectivement synchronisés. */
  projectsSynced: number;
  /** Paiements nouvellement insérés. */
  imported: number;
  /** Paiements existants mis à jour (statut/montants). */
  updated: number;
  /** Messages d'erreur par projet (clé absente, API, 429) — non bloquants. */
  errors: string[];
}

/**
 * Cœur de l'ingestion. `projectId` absent = tous les projets configurés (cron) ;
 * présent = un seul (sync manuelle admin). Pour chaque projet : lit la clé depuis
 * process.env[apiKeyEnvVar] (log clair si absente, projet sauté), liste ses
 * paiements Whop et les upsert. Un projet en erreur n'empêche pas les autres.
 */
export const runHourlySync = internalAction({
  args: { projectId: v.optional(v.id("projects")) },
  handler: async (ctx, { projectId }): Promise<WhopSyncSummary> => {
    const projects = await ctx.runQuery(
      internal.whopSync.listWhopProjects,
      projectId ? { projectId } : {},
    );
    if (projects.length === 0) {
      console.info("[whop-sync] Aucun projet configuré pour Whop.");
      return { ok: true, projectsSynced: 0, imported: 0, updated: 0, errors: [] };
    }

    let imported = 0;
    let updated = 0;
    let projectsSynced = 0;
    const errors: string[] = [];

    for (const proj of projects) {
      const apiKey = process.env[proj.apiKeyEnvVar];
      if (!apiKey) {
        console.error(
          `[whop-sync] ${proj.slug} : clé API absente (env ${proj.apiKeyEnvVar}). ` +
            `Posez-la : npx convex env set ${proj.apiKeyEnvVar} <clé>.`,
        );
        errors.push(`${proj.slug}: missing-api-key`);
        continue;
      }

      const result = await fetchWhopPayments(apiKey, proj.companyId, {
        planIds: proj.planIds,
      });
      if (result.error) {
        // Erreur API/réseau/429 : on garde ce qui a été lu (idempotent, le
        // prochain cron reprend). Le message ne contient jamais la clé.
        console.error(`[whop-sync] ${proj.slug} : ${result.error}`);
        errors.push(`${proj.slug}: ${result.error}`);
      }
      if (result.truncated) {
        console.warn(
          `[whop-sync] ${proj.slug} : pagination coupée (borne de sécurité) — ` +
            `des paiements plus anciens n'ont pas été relus ce cycle.`,
        );
      }

      for (const part of chunk(result.payments, UPSERT_CHUNK)) {
        const r = await ctx.runMutation(internal.whopSync.upsertWhopPayments, {
          projectId: proj._id,
          payments: part,
        });
        imported += r.inserted;
        updated += r.updated;
      }
      // Le PASSAGE est daté, qu'il ait changé une ligne ou non : sans lui,
      // l'onglet Fiabilité lirait « synchro périmée » dès qu'une heure
      // n'apporte rien de neuf. Mêmes conditions que l'ancien signal
      // (`updatedAt` posé sur chaque ligne relue) : des paiements ont été lus.
      if (!result.error || result.payments.length > 0) {
        await ctx.runMutation(internal.whopSync.markWhopSynced, {
          projectId: proj._id,
          at: Date.now(),
        });
      }

      // Libellés d'offres (point 3) — un appel /plans, NON bloquant : un échec ne
      // touche ni les paiements ni le net (l'UI garde le prix dérivé des paiements).
      const plansRes = await fetchWhopPlans(apiKey, proj.companyId, {
        planIds: proj.planIds,
      });
      if (plansRes.error) {
        console.warn(`[whop-sync] ${proj.slug} : /plans ${plansRes.error} (libellés conservés).`);
      } else if (plansRes.plans.length > 0) {
        await ctx.runMutation(internal.whopSync.upsertWhopPlans, {
          projectId: proj._id,
          plans: plansRes.plans,
        });
      }

      // Abonnements (memberships) — l'état qui fait foi pour le churn. NON bloquant.
      const memRes = await fetchWhopMemberships(apiKey, proj.companyId, {
        planIds: proj.planIds,
      });
      if (memRes.error) {
        console.warn(`[whop-sync] ${proj.slug} : /memberships ${memRes.error} (churn conservé).`);
        errors.push(`${proj.slug}: memberships ${memRes.error}`);
      } else {
        for (const part of chunk(memRes.memberships, UPSERT_CHUNK)) {
          await ctx.runMutation(internal.whopSync.upsertWhopMemberships, {
            projectId: proj._id,
            memberships: part,
          });
        }
      }
      projectsSynced += 1;
      console.info(
        `[whop-sync] ${proj.slug} : ${result.payments.length} paiement(s) lus (${result.pages} page(s)).`,
      );
    }

    return { ok: errors.length === 0, projectsSynced, imported, updated, errors };
  },
});

/**
 * Déclenchement MANUEL (admin) — « Synchroniser le revenu Whop maintenant ».
 * Planifie la sync SCOPÉE au projet courant, sans attendre le cron. Rejeté si le
 * projet n'est pas configuré. Gardée par un bloc de permission (créateur rejeté).
 */
export const requestWhopSync = permissionMutation("business.read")({
  args: {},
  handler: async (
    ctx,
  ): Promise<{ scheduled: boolean; reason?: string }> => {
    const project = await ctx.db.get(ctx.projectId);
    if (!project?.whop) return { scheduled: false, reason: "not-configured" };
    await ctx.scheduler.runAfter(0, internal.whopSync.runHourlySync, {
      projectId: ctx.projectId,
    });
    return { scheduled: true };
  },
});

// ─── Vue lecture — revenu net par projet & période ───────────────────────────

/**
 * Revenu Whop du projet, agrégé PAR MOIS EUROPE/PARIS (`monthKeyParis`), comme
 * Whop lui-même le découpe et comme le hub compte déjà ses jours. PAS `periodOf`
 * (UTC, période de PAIE persistée) : sur l'export prod du 2026-09-02, 7
 * encaissements du 31/08 22:03→23:43 UTC (85,93 € brut, 80,26 € net) tombaient en
 * août ici et en septembre sur Whop. Le NET
 * (après frais Whop ET remboursements) est le chiffre de pilotage ; brut/frais/
 * remboursements exposés pour la transparence. `configured` = false → le projet
 * n'a pas de mapping Whop (l'UI invite à le configurer). Ne lit QUE les paiements
 * du projet courant (jamais de mélange).
 */
export const getWhopRevenue = permissionQuery("business.read")({
  args: {},
  handler: async (ctx) => {
    const project = await ctx.db.get(ctx.projectId);
    // A4 — les abonnements internes sont exclus AVANT toute agrégation, via le
    // point de passage unique. Ce site ne filtrait pas : c'est lui qui affichait
    // un revenu supérieur à celui du hub pour le même périmètre.
    const { payments: rows } = await collectProjectWhopPayments(
      ctx,
      ctx.projectId,
      project?.slug ?? "",
    );

    // Le taux du projet rend le total bi-devise additionnable. Sans lui, la
    // carte « Revenu Whop » de l'écran Paiements affichait 0,00 sur 231
    // paiements bien réels (constaté en prod le 06/09).
    const fx = projectFx(project);

    const byMonth = new Map<string, Doc<"whopPayments">[]>();
    for (const r of rows) {
      const period = monthKeyParis(r.paidAt);
      const arr = byMonth.get(period);
      if (arr) arr.push(r);
      else byMonth.set(period, [r]);
    }
    const months = [...byMonth.entries()]
      .map(([period, list]) => ({ period, summary: summarizeWhopRevenue(list, fx) }))
      .sort((a, b) => (a.period < b.period ? 1 : -1)); // plus récent d'abord

    return {
      configured: project?.whop !== undefined,
      companyId: project?.whop?.companyId ?? null,
      currentPeriod: monthKeyParis(Date.now()),
      total: summarizeWhopRevenue(rows, fx),
      months,
    };
  },
});
