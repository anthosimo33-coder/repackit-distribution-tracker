/**
 * FERMETURE DE COMPTE PAR LA CRÉATRICE, depuis Moi (exigence App Store : un
 * compte créé dans l'app doit pouvoir y être supprimé).
 *
 * Variante B, décidée : on lui paie d'abord ce qu'on lui doit, puis on efface.
 *   1. Elle demande : plus aucune nouvelle mission (accountDeletionGuard.ts).
 *      Ses missions déjà lancées restent, elle peut les finir.
 *   2. Son dernier paiement tombe à la fin de son cycle en cours (le plus
 *      tardif, si elle a plusieurs fiches). Jusque-là, elle peut annuler.
 *   3. Une tâche quotidienne efface chaque fiche créatrice dès que cette date
 *      est passée ET que plus rien ne lui est dû. Un paiement en retard retarde
 *      l'effacement, il ne le fait jamais perdre.
 *   4. Elle n'a jamais publié : rien à payer, tout est effacé à la demande.
 *
 * Périmètre : ses fiches CRÉATRICE seulement. Une fiche talent ou clippeur, un
 * rôle dans l'équipe restent : le compte de connexion n'est supprimé que s'il
 * ne sert plus à rien (même règle que la suppression par l'équipe, partagée via
 * `hardDeleteCreatorFiche`).
 *
 * Règles pures et testées : convex/accountDeletionRules.ts.
 */
import { v } from "convex/values";
import { creatorMutation, creatorQuery, e2eMutation } from "./functions";
import { internalMutation } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { resolveCreatorKind } from "./roles";
import { payAnchorOf } from "./payCycle";
import { cyclePaymentsForCreator } from "./payments";
import { sumByCurrency, type MoneyByCurrency } from "./payCurrency";
import {
  canCancelDeletion,
  deleteByOf,
  isReadyToErase,
  lastPayoutAt,
} from "./accountDeletionRules";
import { pendingDeletionOf } from "./accountDeletionGuard";
import { hardDeleteCreatorFiche } from "./creators";
import { ERR, err } from "./errorCodes";

/** Ses fiches créatrice, tous projets confondus. */
async function creatorFichesOf(
  ctx: QueryCtx,
  userId: Id<"users">,
): Promise<Doc<"creators">[]> {
  const fiches = await ctx.db
    .query("creators")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .collect();
  return fiches.filter((f) => resolveCreatorKind(f.kind) === "partner");
}

/** Ce qui lui reste dû, par devise : les cycles pas encore payés, avances déduites. */
async function owedOf(
  ctx: QueryCtx,
  fiches: Doc<"creators">[],
  now: number,
): Promise<MoneyByCurrency> {
  const items: { amount: number; currency: string | null }[] = [];
  for (const f of fiches) {
    if (payAnchorOf(f) === undefined) continue;
    const cycles = await cyclePaymentsForCreator(ctx, f.projectId, f._id, now);
    for (const c of cycles) {
      if (c.status === "accruing" && c.remainingDue > 0) {
        items.push({ amount: c.remainingDue, currency: c.currency });
      }
    }
  }
  return sumByCurrency(items).filter((o) => o.amount > 0);
}

/**
 * Sa demande en cours, sans calcul de paiement : lu sur Moi à chaque ouverture.
 * `canCancel` se décide côté écran, sur `payoutAt` (une query ne doit pas
 * dépendre de l'heure qu'il est).
 */
export const myDeletionRequest = creatorQuery({
  args: {},
  handler: async (ctx) => {
    const r = await pendingDeletionOf(ctx, ctx.userId);
    if (r === null) return null;
    return {
      requestedAt: r.requestedAt,
      payoutAt: r.payoutAt,
      deleteBy: deleteByOf(r.payoutAt),
    };
  },
});

/**
 * Ce que l'écran « Fermer ton compte » annonce : la date du dernier paiement,
 * celle de l'effacement, et le montant encore dû. Plus lourd (recalcule ses
 * cycles) : lu seulement sur cet écran et sous le bandeau d'une demande en cours.
 *
 * `payoutAt` à `null` : elle n'a jamais publié, l'effacement est immédiat.
 */
export const myDeletionPlan = creatorQuery({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const fiches = await creatorFichesOf(ctx, ctx.userId);
    const pending = await pendingDeletionOf(ctx, ctx.userId);
    const payoutAt =
      pending?.payoutAt ?? lastPayoutAt(fiches.map(payAnchorOf), now);
    return {
      payoutAt,
      deleteBy: payoutAt === null ? null : deleteByOf(payoutAt),
      owed: await owedOf(ctx, fiches, now),
    };
  },
});

/** Effacement de toutes ses fiches créatrice. */
async function eraseCreatorFiches(
  ctx: MutationCtx,
  fiches: Doc<"creators">[],
  userId: Id<"users">,
): Promise<void> {
  for (const f of fiches) await hardDeleteCreatorFiche(ctx, f, userId);
}

/**
 * Elle demande la suppression. Idempotent : une demande déjà en cours est
 * rendue telle quelle (double tap, deux appareils).
 */
export const requestAccountDeletion = creatorMutation({
  args: {},
  handler: async (
    ctx,
  ): Promise<{ status: "pending"; payoutAt: number } | { status: "done" }> => {
    const existing = await pendingDeletionOf(ctx, ctx.userId);
    if (existing !== null) {
      return { status: "pending", payoutAt: existing.payoutAt };
    }
    const now = Date.now();
    const fiches = await creatorFichesOf(ctx, ctx.userId);
    const payoutAt = lastPayoutAt(fiches.map(payAnchorOf), now);
    if (payoutAt === null) {
      // Jamais publié : pas de cycle, rien à lui verser. La ligne est écrite
      // AVANT l'effacement, qui peut supprimer jusqu'au compte de connexion.
      await ctx.db.insert("accountDeletionRequests", {
        userId: ctx.userId,
        requestedAt: now,
        payoutAt: now,
        status: "done",
        doneAt: now,
      });
      await eraseCreatorFiches(ctx, fiches, ctx.userId);
      return { status: "done" };
    }
    await ctx.db.insert("accountDeletionRequests", {
      userId: ctx.userId,
      requestedAt: now,
      payoutAt,
      status: "pending",
    });
    return { status: "pending", payoutAt };
  },
});

/** Elle change d'avis, tant que la date de son dernier paiement n'est pas passée. */
export const cancelAccountDeletion = creatorMutation({
  args: {},
  handler: async (ctx) => {
    const pending = await pendingDeletionOf(ctx, ctx.userId);
    if (pending === null) return { ok: true as const };
    const now = Date.now();
    if (!canCancelDeletion(pending, now)) {
      throw err(
        ERR.ACCOUNT_DELETION_NOT_CANCELLABLE,
        "La date du dernier paiement est passée : la suppression ne peut plus être annulée.",
      );
    }
    await ctx.db.patch(pending._id, { status: "cancelled", cancelledAt: now });
    return { ok: true as const };
  },
});

/**
 * Passe sur les demandes en cours : efface celles dont la date est passée et
 * qui n'ont plus rien à recevoir. Les autres attendent le prochain passage.
 */
async function runDueDeletions(
  ctx: MutationCtx,
  now: number,
  onlyUserId?: Id<"users">,
): Promise<{ erased: number; waiting: number }> {
  const pending = await ctx.db
    .query("accountDeletionRequests")
    .withIndex("by_status", (q) => q.eq("status", "pending"))
    .collect();
  let erased = 0;
  let waiting = 0;
  for (const r of pending) {
    if (onlyUserId !== undefined && r.userId !== onlyUserId) continue;
    if (now < r.payoutAt) continue;
    const fiches = await creatorFichesOf(ctx, r.userId);
    const owed = await owedOf(ctx, fiches, now);
    if (!isReadyToErase(r, owed, now)) {
      waiting++;
      continue;
    }
    await eraseCreatorFiches(ctx, fiches, r.userId);
    await ctx.db.patch(r._id, { status: "done", doneAt: now });
    erased++;
  }
  return { erased, waiting };
}

/** Tâche quotidienne (convex/crons.ts). */
export const processDueDeletions = internalMutation({
  args: {},
  handler: async (ctx) => runDueDeletions(ctx, Date.now()),
});

/**
 * e2e : le passage quotidien, pour UNE créatrice, à une date choisie (sans quoi
 * prouver l'effacement demanderait d'attendre la fin de son cycle).
 */
export const e2eRunDueDeletions = e2eMutation({
  args: { creatorId: v.id("creators"), now: v.number() },
  handler: async (ctx, { creatorId, now }) => {
    const creator = await ctx.db.get(creatorId);
    if (creator?.userId === undefined) return { erased: 0, waiting: 0 };
    return runDueDeletions(ctx, now, creator.userId);
  },
});
