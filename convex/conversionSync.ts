import {
  internalAction,
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import {
  permissionQuery,
  type ProjectQueryCtx,
} from "./functions";
import { internal } from "./_generated/api";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { runHogQL, type PosthogTarget } from "./posthogApi";
import {
  internalAccountsFor,
  isInternalWhopMembership,
  notInternalClause,
  type InternalAccountsConfig,
} from "./internalAccounts";
import { parisDayKey, parisMidnightUtc } from "./viewsDaily";
import { parisHour } from "./calendarStatus";
import {
  collectProjectWhopPayments,
  readWhopSyncMarker,
} from "./whopPaymentsAccess";
import { lastWhopSyncMs } from "./changedFields";
import { whopNetContribution } from "./whopRevenue";
import {
  mergeDayRows,
  normalizeRef,
  refConflicts,
  shapeConversionDay,
  type DayRefRow,
  type PosthogDayResult,
  type WhopDayResult,
} from "./conversionAttribution";

/**
 * COLLECTE de l'attribution de conversion par créatrice — cron quotidien.
 *
 * ── Les deux sources, et leur asymétrie ──────────────────────────────────────
 *  - VISITEURS/SIGNUPS : API PostHog (HogQL), la ref est une propriété de
 *    PERSONNE posée par snytch.co/<ref>. UNE seule requête par run, agrégée par
 *    jour Paris — même transport, même clé d'env et même exclusion des comptes
 *    internes que le hub Analytics (posthogSync).
 *  - VENTES/REVENU : AUCUN appel externe — nos tables locales suffisent. La ref
 *    voyage dans metadata du membership (même canal que abVariant, déjà
 *    ingérée par le sync horaire whopSync) ; les paiements `paid` s'y joignent
 *    par membershipId. Renouvellements COMPRIS : l'attribution est une lecture
 *    « valeur à vie » de la ref, pas une lecture d'acquisition.
 *
 * ── Robustesse par source ────────────────────────────────────────────────────
 * Chaque source rend un résultat `ok: boolean` ; la fusion (mergeDayRows,
 * testée en vitest) est champ par champ : si Whop répond et pas PostHog, on
 * stocke les ventes et les visiteurs déjà connus restent intacts. Un re-run du
 * même jour écrase proprement, ne double jamais.
 *
 * ── Fenêtre ──────────────────────────────────────────────────────────────────
 * Cron HORAIRE gardé sur l'heure de PARIS (23 h, juste après le relevé de vues
 * de 23h30 — cf convex/crons.ts) : on collecte LA VEILLE, jour Paris complet.
 * Premier run d'un projet (aucune ligne) → BACKFILL des 30 derniers jours, en
 * une seule requête PostHog (agrégée par jour) et une passe locale Whop.
 */

const DAY_MS = 86_400_000;
const BACKFILL_DAYS = 30;

/** Bornes UTC d'un jour calendaire Paris "YYYY-MM-DD". */
function parisDayBounds(key: string): { start: number; end: number } {
  const [y, m, d] = key.split("-").map(Number);
  return { start: parisMidnightUtc(y, m, d), end: parisMidnightUtc(y, m, d + 1) };
}

/** Clé du jour Paris PRÉCÉDANT `key` (arithmétique calendaire, DST comprise). */
function previousParisDay(key: string): string {
  return parisDayKey(parisDayBounds(key).start - 12 * 3_600_000);
}

/** Les `n` jours Paris se terminant par `last` (ordre chronologique). */
function lastParisDays(last: string, n: number): string[] {
  const out = [last];
  while (out.length < n) out.unshift(previousParisDay(out[0]));
  return out;
}

// ─── Projets à collecter ─────────────────────────────────────────────────────

export const listConversionProjects = internalQuery({
  args: {},
  handler: async (ctx) => {
    const projects = await ctx.db.query("projects").collect();
    const out = [];
    for (const p of projects) {
      const hasPosthog = p.posthog !== undefined;
      const hasWhop = p.whop !== undefined;
      if (!hasPosthog && !hasWhop) continue;
      // Backfill au PREMIER run : aucune ligne d'agrégat pour ce projet.
      const any = await ctx.db
        .query("creatorConversions")
        .withIndex("by_project_date", (q) => q.eq("projectId", p._id))
        .first();
      out.push({
        projectId: p._id,
        slug: p.slug,
        posthog: hasPosthog
          ? {
              posthogProjectId: p.posthog!.posthogProjectId,
              host: p.posthog!.host,
              apiKeyEnvVar: p.posthog!.apiKeyEnvVar,
            }
          : null,
        hasWhop,
        needsBackfill: any === null,
      });
    }
    return out;
  },
});

// ─── Source Whop (tables locales, zéro appel externe) ────────────────────────

/**
 * Ventes/revenu par ref et par jour Paris sur [fromMs, toMs) — paiements
 * `paid`, joints membershipId → metadata.ref. Un paiement sans membership ou
 * dont le membership n'a pas de ref va dans « sans source ».
 */
export const gatherWhopDays = internalQuery({
  args: {
    projectId: v.id("projects"),
    fromMs: v.number(),
    toMs: v.number(),
  },
  handler: async (ctx, { projectId, fromMs, toMs }) => {
    const memberships = await ctx.db
      .query("whopMemberships")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .collect();
    const refByMembership = new Map<string, string | null>();
    for (const m of memberships) {
      refByMembership.set(m.whopMembershipId, normalizeRef(m.ref ?? null));
    }

    const payments = await ctx.db
      .query("whopPayments")
      .withIndex("by_project_paidAt", (q) =>
        q.eq("projectId", projectId).gte("paidAt", fromMs).lt("paidAt", toMs),
      )
      .collect();

    const byDay = new Map<
      string,
      {
        byRef: Record<string, { sales: number; revenue: number; currency?: string }>;
        unattributed: { sales: number; revenue: number; currency?: string };
      }
    >();
    for (const p of payments) {
      if (p.status !== "paid") continue;
      const day = parisDayKey(p.paidAt);
      const slot = byDay.get(day) ?? {
        byRef: {},
        unattributed: { sales: 0, revenue: 0 },
      };
      const ref = p.membershipId
        ? (refByMembership.get(p.membershipId) ?? null)
        : null;
      const bucket =
        ref === null
          ? slot.unattributed
          : (slot.byRef[ref] ??= { sales: 0, revenue: 0 });
      bucket.sales += 1;
      bucket.revenue += p.netAmount;
      bucket.currency ??= p.currency;
      byDay.set(day, slot);
    }
    return [...byDay.entries()].map(([date, slot]) => ({ date, ...slot }));
  },
});

// ─── Écriture idempotente d'un jour ──────────────────────────────────────────

const countersValidator = v.object({
  visitors: v.number(),
  signups: v.number(),
});
const whopCountersValidator = v.object({
  sales: v.number(),
  revenue: v.number(),
  currency: v.optional(v.string()),
});

/**
 * Fusionne et écrit UN jour. La sémantique (autorité d'une source qui répond,
 * intangibilité d'une source en échec, idempotence du re-run) vit dans
 * mergeDayRows — testée en vitest ; ici on ne fait que réconcilier le résultat
 * avec les rows existantes : patch ce qui change, insère le nouveau, supprime
 * ce qui est retombé à néant. Re-jouer le même jour ne double jamais.
 */
export const upsertConversionDay = internalMutation({
  args: {
    projectId: v.id("projects"),
    date: v.string(),
    posthog: v.object({
      ok: v.boolean(),
      byRef: v.record(v.string(), countersValidator),
      unattributed: countersValidator,
    }),
    whop: v.object({
      ok: v.boolean(),
      byRef: v.record(v.string(), whopCountersValidator),
      unattributed: whopCountersValidator,
    }),
  },
  handler: async (ctx, { projectId, date, posthog, whop }) => {
    const existing = await ctx.db
      .query("creatorConversions")
      .withIndex("by_project_date", (q) =>
        q.eq("projectId", projectId).eq("date", date),
      )
      .collect();

    const merged = mergeDayRows(
      existing.map((r) => ({
        ref: r.ref,
        visitors: r.visitors,
        signups: r.signups,
        sales: r.sales,
        revenue: r.revenue,
        currency: r.currency,
      })),
      posthog as PosthogDayResult,
      whop as WhopDayResult,
    );

    const keyOf = (ref: string | undefined) => ref ?? " ";
    const mergedByKey = new Map<string, DayRefRow>(
      merged.map((r) => [keyOf(r.ref), r]),
    );
    const now = Date.now();
    const seen = new Set<string>();
    // Le jour tel qu'il RESTE écrit, pour les totaux all-time.
    const apres: LigneCc[] = [];
    for (const row of existing) {
      const k = keyOf(row.ref);
      // Doublon de clé (ne devrait pas exister) : on le résorbe au passage.
      const m = seen.has(k) ? undefined : mergedByKey.get(k);
      seen.add(k);
      if (m === undefined) {
        await ctx.db.delete(row._id);
        continue;
      }
      await ctx.db.patch(row._id, {
        visitors: m.visitors,
        signups: m.signups,
        sales: m.sales,
        revenue: m.revenue,
        currency: m.currency,
        updatedAt: now,
      });
      apres.push({ ref: row.ref, visitors: m.visitors, signups: m.signups });
    }
    for (const m of merged) {
      if (seen.has(keyOf(m.ref))) continue;
      apres.push({ ref: m.ref, visitors: m.visitors, signups: m.signups });
      await ctx.db.insert("creatorConversions", {
        projectId,
        date,
        ref: m.ref,
        visitors: m.visitors,
        signups: m.signups,
        sales: m.sales,
        revenue: m.revenue,
        currency: m.currency,
        updatedAt: now,
      });
    }
    await majTotauxJour(ctx, projectId, date, existing, apres);
    return { rows: merged.length };
  },
});

// ─── Le cron ─────────────────────────────────────────────────────────────────

export interface ConversionSyncSummary {
  ran: boolean;
  reason?: string;
  projects: number;
  days: number;
  posthogErrors: number;
}

/**
 * Point d'entrée du cron HORAIRE (minuteUTC:50). No-op hors de 23 h Paris —
 * même garde que le relevé de vues (l'heure UTC fixe glisserait au changement
 * d'heure). `force` court-circuite la garde (run manuel / test).
 */
export const runConversionSync = internalAction({
  args: {
    force: v.optional(v.boolean()),
    /**
     * Rejoue les N derniers jours au lieu de la seule veille — un rattrapage
     * MANUEL après un défaut de source (ex. la requête PostHog invalide du
     * 17/08, qui avait laissé 30 jours à visiteurs=null). Idempotent par
     * construction (mergeDayRows) : rejouer n'écrase que la source qui répond
     * et ne double jamais. Implique `force`.
     */
    backfillDays: v.optional(v.number()),
  },
  handler: async (ctx, { force, backfillDays }): Promise<ConversionSyncSummary> => {
    const now = Date.now();
    const heure = parisHour(now);
    if (force !== true && backfillDays === undefined) {
      if (heure === null) {
        console.error(
          "[conversion] heure de Paris incalculable — collecte NON lancée.",
        );
        return { ran: false, reason: "paris-hour-unavailable", projects: 0, days: 0, posthogErrors: 0 };
      }
      if (heure !== 23) {
        return { ran: false, reason: "not-the-hour", projects: 0, days: 0, posthogErrors: 0 };
      }
    }

    const hier = previousParisDay(parisDayKey(now));
    const projects = await ctx.runQuery(
      internal.conversionSync.listConversionProjects,
      {},
    );
    let days = 0;
    let posthogErrors = 0;

    for (const proj of projects) {
      const daysToCollect =
        backfillDays !== undefined && backfillDays > 0
          ? lastParisDays(hier, Math.min(backfillDays, 90))
          : proj.needsBackfill
            ? lastParisDays(hier, BACKFILL_DAYS)
            : [hier];
      const from = parisDayBounds(daysToCollect[0]).start;
      const to = parisDayBounds(daysToCollect[daysToCollect.length - 1]).end;

      // ── PostHog : UNE requête pour tout l'intervalle, par jour et par ref ──
      // ⚠️ `LIMIT` explicite : sans lui PostHog tronque SILENCIEUSEMENT à 100
      // lignes. Le run nominal n'en produit que ~8 (un jour), mais le rattrapage
      // en collecte 30 au premier run et jusqu'à 90 en manuel — à 8 refs/jour, un
      // backfill de 30 jours dépasse déjà le plafond. Et sans `ORDER BY`, le
      // sous-ensemble perdu aurait été ARBITRAIRE : pire que la perte prévisible
      // des jours récents constatée sur `subsByMembership`. Tenu par
      // lib/posthog-person-counters.test.ts, qui scanne désormais tout le dépôt.
      // `properties.creator_ref` AU NIVEAU EVENT : c'est là que snytch.co pose
      // la ref du chemin court (mapping confirmé le 18/08 par le dev du site).
      // Elle ne remonte sur la personne que pour une minorité de visiteurs —
      // la lire sur `person.properties` en perdait plus de la moitié. Le jour
      // Paris se calcule avec toStartOfDay(ts, tz) : HogQL refuse le fuseau en
      // 2e argument de toDate() (« expects 1 argument ») — la requête d'origine
      // échouait à CHAQUE run et la fusion par source laissait PostHog à null.
      // L'anonyme (ref vide) alimente la ligne « sans source ». Comptes
      // internes exclus, comme partout dans le hub.
      const phByDay = new Map<string, PosthogDayResult>();
      let posthogOk = false;
      if (proj.posthog !== null) {
        const apiKey = process.env[proj.posthog.apiKeyEnvVar];
        if (!apiKey) {
          console.warn(
            `[conversion] ${proj.slug}: env ${proj.posthog.apiKeyEnvVar} absente — visiteurs sautés.`,
          );
        } else {
          const target: PosthogTarget = {
            posthogProjectId: proj.posthog.posthogProjectId,
            host: proj.posthog.host,
          };
          const query = `
SELECT formatDateTime(toStartOfDay(timestamp, 'Europe/Paris'), '%Y-%m-%d') AS d,
       coalesce(properties.creator_ref, '') AS ref,
       uniqIf(person_id, event = '$pageview') AS visitors,
       uniqIf(person_id, event = 'signup_completed') AS signups
FROM events
WHERE event IN ('$pageview', 'signup_completed')
  AND timestamp >= toDateTime('${daysToCollect[0]} 00:00:00', 'Europe/Paris')
  AND timestamp < toDateTime('${parisDayKey(to)} 00:00:00', 'Europe/Paris')${notInternalClause(internalAccountsFor(proj.slug))}
GROUP BY d, ref
ORDER BY d
LIMIT 10000`;
          const res = await runHogQL(apiKey, target, query);
          if (res.error !== null) {
            posthogErrors += 1;
            console.error(`[conversion] ${proj.slug}: PostHog en échec — ${res.error}`);
          } else {
            posthogOk = true;
            for (const row of res.rows) {
              const [d, ref, visitors, signups] = row as [
                string,
                string,
                number,
                number,
              ];
              const slot = phByDay.get(d) ?? {
                ok: true,
                byRef: {},
                unattributed: { visitors: 0, signups: 0 },
              };
              const norm = normalizeRef(ref);
              if (norm === null) {
                slot.unattributed.visitors += visitors;
                slot.unattributed.signups += signups;
              } else {
                slot.byRef[norm] = { visitors, signups };
              }
              phByDay.set(d, slot);
            }
          }
        }
      }

      // ── Whop : tables locales sur le même intervalle ───────────────────────
      const whopDays = proj.hasWhop
        ? await ctx.runQuery(internal.conversionSync.gatherWhopDays, {
            projectId: proj.projectId,
            fromMs: from,
            toMs: to,
          })
        : [];
      const whByDay = new Map(whopDays.map((d) => [d.date, d]));

      for (const day of daysToCollect) {
        const ph = posthogOk
          ? (phByDay.get(day) ?? {
              ok: true,
              byRef: {},
              unattributed: { visitors: 0, signups: 0 },
            })
          : { ok: false, byRef: {}, unattributed: { visitors: 0, signups: 0 } };
        const whSlot = whByDay.get(day);
        const wh = proj.hasWhop
          ? {
              ok: true,
              byRef: whSlot?.byRef ?? {},
              unattributed: whSlot?.unattributed ?? { sales: 0, revenue: 0 },
            }
          : { ok: false, byRef: {}, unattributed: { sales: 0, revenue: 0 } };
        await ctx.runMutation(internal.conversionSync.upsertConversionDay, {
          projectId: proj.projectId,
          date: day,
          posthog: ph,
          whop: wh,
        });
        days += 1;
      }
    }

    console.info(
      `[conversion] collecte terminée — ${projects.length} projet(s), ${days} jour(s), ${posthogErrors} erreur(s) PostHog.`,
    );
    return { ran: true, projects: projects.length, days, posthogErrors };
  },
});

// ─── Lecture écran ───────────────────────────────────────────────────────────

/**
 * Le bloc « Ce que ça a rapporté » en ALL-TIME : tout l'historique agrégé par
 * ref, et non plus une seule journée.
 *
 * La fenêtre n'a JAMAIS vécu dans la collecte : `creatorConversions` stocke déjà
 * une ligne par (projet, jour Paris, ref) pour tous les jours. Passer en
 * all-time est donc une agrégation en lecture — aucune requête HogQL n'est
 * touchée.
 *
 * `collectedDays` est ce qui donne son sens au VIDE : c'est le nombre de jours
 * pour lesquels au moins une ligne existe, donc des jours où les sources ont
 * répondu. Une ref sans ligne sur ces jours-là n'est pas une donnée manquante,
 * c'est un zéro mesuré (cf shapeConversionDay).
 *
 * Chaque ref porte SA plage réelle (`firstDate`/`lastDate`) : en all-time, « 146
 * visiteurs » ne veut pas dire la même chose sur 2 jours et sur 41.
 */
/** Arrondi au centime — une somme de montants flottants traîne sinon. */
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export const readConversionAllTime = permissionQuery("business.read")({
  args: {},
  handler: async (ctx) => readConversionAllTimeCore(ctx),
});

/** Le calcul de l'écran — appelé par la query ci-dessus ET par l'outil MCP `acquisition`. */
export async function readConversionAllTimeCore(ctx: ProjectQueryCtx) {
  const project = await ctx.db.get(ctx.projectId);
  // Les totaux tenus à l'écriture quand ils sont prêts, l'ancien calcul (qui
  // relit tout l'historique) sinon. Les deux rendent la MÊME base — prouvé par
  // lib/lectures-conversion-totaux.test.ts.
  const base =
    (await lireDepuisTotaux(ctx, ctx.projectId, project)) ??
    (await accumulerDirect(ctx, ctx.projectId, project));
  return mettreEnForme(ctx, ctx.projectId, project, base);
}

/** Une clé de l'écran (une ref, ou "" = sans source), sommée sur tout l'historique. */
type AccConversion = {
  ref?: string;
  visitors?: number;
  signups?: number;
  sales?: number;
  revenue?: number;
  currency?: string;
  firstDate: string;
  lastDate: string;
};

/** Ce que rendent les deux chemins de lecture — la mise en forme est commune. */
type BaseConversion = {
  /** Dans l'ordre de PREMIÈRE APPARITION : c'est l'ordre des lignes rendues. */
  byRef: Map<string, AccConversion>;
  collectedDays: number;
  visitorsThroughDate: string | null;
  salesSyncMs: number | null;
};

/** L'ancien calcul : tout l'historique relu et sommé. Repli tant que les totaux ne sont pas prêts. */
async function accumulerDirect(
  ctx: QueryCtx,
  projectId: Id<"projects">,
  project: Doc<"projects"> | null,
): Promise<BaseConversion> {
    const all = await ctx.db
      .query("creatorConversions")
      .withIndex("by_project_date", (q) => q.eq("projectId", projectId))
      .collect();

    // ── VISITEURS / INSCRITS : l'agrégat quotidien (source PostHog) ─────────
    // Un champ reste ABSENT tant qu'aucun jour ne le porte — c'est ce qui
    // distingue « jamais collecté » d'un « zéro mesuré », et la distinction doit
    // survivre à la somme.
    const byRef = new Map<string, AccConversion>();
    const days = new Set<string>();
    const touch = (
      key: string,
      ref: string | undefined,
      date: string,
    ): AccConversion => {
      const cur = byRef.get(key) ?? { ref, firstDate: date, lastDate: date };
      if (date < cur.firstDate) cur.firstDate = date;
      if (date > cur.lastDate) cur.lastDate = date;
      byRef.set(key, cur);
      return cur;
    };
    for (const r of all) {
      days.add(r.date);
      const cur = touch(r.ref ?? "", r.ref, r.date);
      if (r.visitors !== undefined) cur.visitors = (cur.visitors ?? 0) + r.visitors;
      if (r.signups !== undefined) cur.signups = (cur.signups ?? 0) + r.signups;
      // `sales`/`revenue` de la table ne sont PLUS LUS : ils viennent désormais
      // en direct de Whop (ci-dessous). Ils restent ÉCRITS — c'est un instantané
      // quotidien figé de l'attribution Whop, que le calcul en direct ne peut
      // pas reproduire si `whopMemberships.ref` change (re-synchro, ref
      // réaffectée). Ce n'est en revanche PAS une trace de ce que PostHog a vu
      // sur les ventes : la requête de collecte ne demande que `$pageview` et
      // `signup_completed`, jamais `subscription_completed`.
    }

    // ── VENTES / REVENU : lus EN DIRECT, sans passer par l'agrégat ──────────
    // Ils n'ont jamais eu besoin de PostHog : `whopPayments` et
    // `whopMemberships.ref` sont déjà en Convex, rafraîchis toutes les heures
    // par whop-revenue-sync. Les faire transiter par la collecte quotidienne
    // leur imposait le retard de CELLE-CI : le cron conversion est un no-op hors
    // de 23 h Paris et collecte la veille, soit jusqu'à 47 h. Symptôme vécu :
    // `paredes` affichée à 0 alors qu'elle avait 3 ventes encaissées (27,81 €)
    // les 29 et 30/08.
    //
    // Même lecture que le reste du hub : point de passage A4 (internes exclus —
    // `gatherWhopDays` ne les excluait pas, ils gonflaient la ligne « sans
    // source ») et `whopNetContribution`, qui retire les remboursements
    // partiels au lieu de compter le net brut.
    const { payments } = await collectProjectWhopPayments(
      ctx,
      projectId,
      project?.slug ?? "",
    );
    const memberships = await ctx.db
      .query("whopMemberships")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .collect();
    const refOfMembership = new Map<string, string | null>(
      memberships.map((m) => [m.whopMembershipId, normalizeRef(m.ref ?? null)]),
    );
    // Fraîcheur des ventes : dernier passage marqué de la synchro (une ligne
    // inchangée n'est plus réécrite, cf lastWhopSyncMs).
    const salesSyncMs = lastWhopSyncMs(
      await readWhopSyncMarker(ctx, projectId),
      payments,
    );
    for (const p of payments) {
      if (p.status !== "paid") continue;
      const net = whopNetContribution(p);
      const ref = p.membershipId
        ? (refOfMembership.get(p.membershipId) ?? null)
        : null;
      const day = parisDayKey(p.paidAt);
      const cur = touch(ref ?? "", ref ?? undefined, day);
      cur.sales = (cur.sales ?? 0) + 1;
      cur.revenue = round2((cur.revenue ?? 0) + net);
      if (p.currency) cur.currency ??= p.currency;
    }
    // La source des ventes est COMPLÈTE : une absence y vaut zéro, pas
    // « inconnu ». Sans ça une ref sans vente afficherait « — » alors qu'on
    // sait, à l'heure près, qu'elle n'en a aucune.
    for (const acc of byRef.values()) {
      acc.sales ??= 0;
      acc.revenue ??= 0;
    }

    const collectedSorted = [...days].sort();
    return {
      byRef,
      collectedDays: days.size,
      visitorsThroughDate: collectedSorted[collectedSorted.length - 1] ?? null,
      salesSyncMs,
    };
}

/** La mise en forme de l'écran, commune aux deux chemins (totaux, ancien calcul). */
async function mettreEnForme(
  ctx: QueryCtx,
  projectId: Id<"projects">,
  project: Doc<"projects"> | null,
  base: BaseConversion,
) {
    const { byRef } = base;
    const creators = await ctx.db
      .query("creators")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .collect();

    // Rien nulle part ⇒ pas de bloc. Le contrôle est fait APRÈS les deux sources :
    // un projet avec des ventes Whop mais dont la collecte PostHog n'a pas encore
    // tourné affichait « pas encore de données » alors que l'argent était là —
    // le même défaut que celui qu'on vient de corriger pour `paredes`, un cran
    // plus tôt.
    if (byRef.size === 0) return null;

    // Borne BASSE de la plage de données, sur les deux sources réunies : un jour
    // de vente est une donnée au même titre qu'un jour de trafic. (La borne
    // haute n'est plus calculée : elle n'était affichée nulle part — l'écran
    // date la fraîcheur par `visitorsThroughDate` et `salesSyncMs`, pas par la
    // fin de la plage.)
    const accs = [...byRef.values()];
    const firstDate = accs.reduce(
      (a, r) => (r.firstDate < a ? r.firstDate : a),
      accs[0].firstDate,
    );

    // ── MISE EN FORME CÔTÉ SERVEUR ─────────────────────────────────────────
    // Elle vivait dans le composant : le navigateur recevait les lignes BRUTES
    // par ref, la liste des créatrices et celle des influenceuses, puis dérivait
    // l'affichage. Trois listes traversaient le réseau pour en rendre une, et
    // toute ref non affichée partait quand même. Le calcul est INCHANGÉ — mêmes
    // fonctions pures (`shapeConversionDay`, `refConflicts`), mêmes entrées,
    // même ordre — seul son LIEU d'exécution change.
    const rows = [...byRef.values()].map((a) => ({
      ref: a.ref,
      visitors: a.visitors,
      signups: a.signups,
      sales: a.sales,
      revenue:
        a.revenue === undefined ? undefined : Math.round(a.revenue * 100) / 100,
      currency: a.currency,
      firstDate: a.firstDate,
      lastDate: a.lastDate,
    }));
    // PLUS DE FILTRE `churned` (TD-027). Il écartait les fiches parties, donc
    // tout leur travail retombait sous le slug nu et leur revenu sortait du
    // « Total attribué » : en all-time, chaque départ réécrivait le passé.
    // Simulé sur l'export de prod — le Total attribué tombait de 92,67 € à
    // 37,08 € au départ de Kelly. Le tri de ce qui reste listé se fait
    // désormais à l'affichage, sur la présence de DONNÉES (shapeConversionDay),
    // pas sur le statut à la source.
    //
    // Effet de bord souhaitable : le bandeau de conflits de refs voit enfin
    // les fiches parties. Le refus à l'écriture, lui, les couvrait déjà —
    // `assertRefSlugFree` interroge toutes les fiches sans filtre de statut.
    const creatorRefs = creators.map((c) => ({
      creatorId: c._id as string,
      name: c.name,
      refSlug: c.refSlug ?? null,
      status: c.status,
      // Pour signaler une attribution DOUTEUSE : des données de conversion
      // antérieures à l'existence même de la créatrice ne peuvent pas être
      // les siennes (ref réaffectée, ou reprise d'un slug déjà utilisé).
      // C'est le seul repère disponible — la DATE DE POSE du refSlug n'est
      // stockée nulle part, donc une ref configurée tardivement sur une
      // créatrice ancienne ne déclenchera PAS l'avertissement. Le contrôle
      // ne crie jamais à tort ; il ne voit simplement pas tout.
      createdAt: c.createdAt,
    }));
    // Refs d'influenceuses — nommées, sans fiche créatrice (cf schema).
    const influencers = project?.influencerRefs ?? [];

    // Plage réelle PAR REF : en all-time, « 146 visiteurs » ne veut pas dire la
    // même chose sur 2 jours et sur 41.
    const spans: Record<string, { first: string; last: string }> = {};
    for (const r of rows) {
      if (r.ref !== undefined) {
        spans[r.ref] = { first: r.firstDate, last: r.lastDate };
      }
    }
    // Attribution DOUTEUSE : des conversions antérieures à l'existence de la
    // créatrice ne peuvent pas être les siennes. Le refSlug est résolu au READ
    // et sa date de pose n'est stockée nulle part — ce contrôle ne voit donc
    // pas tout, mais il ne crie jamais à tort.
    const createdAtByRef = new Map(
      creatorRefs
        .filter((c) => c.refSlug)
        .map((c) => [c.refSlug as string, c.createdAt]),
    );
    const suspectRefs = Object.entries(spans)
      .filter(([ref, span]) => {
        const createdAt = createdAtByRef.get(ref);
        if (createdAt === undefined) return false;
        return span.first < new Date(createdAt).toISOString().slice(0, 10);
      })
      .map(([ref]) => ref);

    return {
      firstDate,
      collectedDays: base.collectedDays,
      /** Dernier jour COLLECTÉ côté PostHog — fraîcheur des colonnes visiteurs
       *  et inscrits, arrêtées à ce jour-là. */
      visitorsThroughDate: base.visitorsThroughDate,
      /** Dernière synchro Whop — fraîcheur des colonnes ventes et revenu, lues
       *  en direct. Les deux cadences diffèrent, l'écran doit le dire. */
      salesSyncMs: base.salesSyncMs,
      /** Les lignes RENDUES, et elles seules : `shapeConversionDay` a déjà
       *  décidé qui s'affiche, sous quel libellé et avec quels totaux. */
      display: shapeConversionDay(rows, creatorRefs, {
        collectedDays: base.collectedDays,
        influencers,
      }),
      /** Une ref ne peut appartenir qu'à UNE personne — bandeau d'alerte. */
      conflicts: refConflicts(creatorRefs, influencers),
      spans,
      suspectRefs,
    };
}

// ─── Totaux all-time, tenus à l'écriture ────────────────────────────────────
//
// `readConversionAllTime` sommait à CHAQUE LECTURE tout `creatorConversions`,
// tous les `whopPayments` et tous les `whopMemberships` du projet. Les mêmes
// sommes sont désormais tenues à l'écriture, par clé de l'écran
// (`conversionTotauxRef`), et la lecture ne lit plus qu'elles.
//
// LA SORTIE EST LA MÊME, au bit près :
// - visiteurs / inscrits : sommes d'ENTIERS, exactes dans n'importe quel ordre.
//   Une ligne que cette somme ne sait pas tenir (valeur non entière, ref "")
//   est comptée à part (`ccAnomalies`) et renvoie la lecture à l'ancien calcul ;
// - revenu : en CENTIMES entiers. L'ancien calcul arrondissait au centime à
//   chaque ajout (`round2`), sur des montants déjà arrondis au centime : tant
//   que le total reste sous 2^43 centimes, l'écart de chaque pas reste sous
//   0,004 centime, l'arrondi le résorbe, et la chaîne vaut exactement
//   `centimes / 100`. Au-delà, ou pour un montant hors norme : repli ;
// - ordre des lignes : celui de PREMIÈRE APPARITION dans l'ancien parcours —
//   d'abord les clés vues dans `creatorConversions` (premier jour, puis
//   `_creationTime`), puis celles qui n'ont que des ventes (premier paiement) ;
// - devise : celle du premier paiement encaissé qui en porte une.
//
// Les ventes sont tenues par PANIER (`conversionTotauxPanier`) : tous les
// paiements d'un abonnement, recomptés EN ENTIER à chaque écriture qui en
// touche un. Un recompte est absolu, donc idempotent : le remplissage et les
// écritures peuvent se croiser sans rien compter deux fois. Les lignes de
// conversion, elles, sont comptées en delta : le remplissage avance jour par
// jour (`curseurJour`), et une écriture ne compte que les jours déjà passés.
//
// Tant que le remplissage n'est pas fini (`pret`), ou si les comptes internes
// (A4) ont changé depuis, la lecture refait l'ancien calcul. Le remplissage
// démarre seul (première écriture, ou cron quotidien `totaux-conversion`) et
// s'enchaîne par lots tant qu'il reste à faire.
//
// SEULES ÉCRITURES des tables sources : `upsertConversionDay` (ci-dessus), et
// dans convex/whopSync `upsertWhopPaymentsCore`, `upsertWhopMemberships` et
// leurs semeurs e2e. Tout nouveau chemin d'écriture doit appeler
// `majTotauxJour` / `majTotauxWhop` — ou, en dernier recours, faire repartir
// les totaux de zéro avec `reinitialiserTotaux`.

/** Au-delà, la chaîne d'arrondis de l'ancien calcul pourrait s'écarter de la somme exacte. */
const CENTIMES_MAX = 2 ** 43;
/** Lectures par passage du remplissage — loin des limites d'une mutation. */
const BUDGET_REMPLISSAGE = 2000;
/** Paiements sans abonnement relus par lot. */
const LOT_PAIEMENTS = 200;
/** Lignes de totaux effacées par lot pendant la purge. */
const LOT_PURGE = 500;
/** Une chaîne de remplissage restée sans nouvelles depuis : le cron la relance. */
const CHAINE_MORTE_MS = 60 * 60 * 1000;

/** Ligne de `creatorConversions`, réduite à ce que les totaux en tirent. */
export type LigneCc = { ref?: string; visitors?: number; signups?: number };

type EtatTotaux = Doc<"conversionTotauxEtat">;
type TotauxRef = Omit<Doc<"conversionTotauxRef">, "_id" | "_creationTime">;
type TotauxPanier = Omit<Doc<"conversionTotauxPanier">, "_id" | "_creationTime">;

function entierNaturel(n: number): boolean {
  return Number.isSafeInteger(n) && n >= 0;
}

function cleCc(r: LigneCc): string {
  return r.ref ?? "";
}

/** Les comptes internes A4 du projet, sous une forme comparable. */
export function signatureTotaux(cfg: InternalAccountsConfig): string {
  return JSON.stringify([...cfg.whopMembershipIds].sort());
}

/** Le panier d'un paiement : son abonnement, ou lui seul s'il n'en a pas. */
export function panierWhop(
  paymentId: Id<"whopPayments">,
  membershipId: string | undefined,
): string {
  return membershipId ? `m:${membershipId}` : `p:${paymentId}`;
}

/** Ce qu'une écriture change aux totaux d'une clé. */
type Delta = {
  ccLignes: number;
  visiteurs: number;
  visiteursN: number;
  inscrits: number;
  inscritsN: number;
  ccAnomalies: number;
  ventes: number;
  centimes: number;
  whopAnomalies: number;
  /** Premier / dernier jour côté conversions à relire. */
  cc: boolean;
  /** Bornes côté ventes (jours, premier paiement, devise) à relire. */
  whop: boolean;
};
type Deltas = Map<string, Delta>;

function deltaDe(deltas: Deltas, cle: string): Delta {
  let d = deltas.get(cle);
  if (d === undefined) {
    d = {
      ccLignes: 0,
      visiteurs: 0,
      visiteursN: 0,
      inscrits: 0,
      inscritsN: 0,
      ccAnomalies: 0,
      ventes: 0,
      centimes: 0,
      whopAnomalies: 0,
      cc: false,
      whop: false,
    };
    deltas.set(cle, d);
  }
  return d;
}

/** Ajoute (signe 1) ou retire (signe −1) une ligne de conversion. */
function compterLigne(deltas: Deltas, r: LigneCc, signe: 1 | -1): void {
  const d = deltaDe(deltas, cleCc(r));
  const exacte =
    r.ref !== "" &&
    (r.visitors === undefined || entierNaturel(r.visitors)) &&
    (r.signups === undefined || entierNaturel(r.signups));
  if (!exacte) {
    d.ccAnomalies += signe;
    return;
  }
  d.ccLignes += signe;
  if (r.visitors !== undefined) {
    d.visiteurs += signe * r.visitors;
    d.visiteursN += signe;
  }
  if (r.signups !== undefined) {
    d.inscrits += signe * r.signups;
    d.inscritsN += signe;
  }
}

function champsRef(t: TotauxRef): TotauxRef {
  return {
    projectId: t.projectId,
    cle: t.cle,
    ccLignes: t.ccLignes,
    visiteurs: t.visiteurs,
    visiteursN: t.visiteursN,
    inscrits: t.inscrits,
    inscritsN: t.inscritsN,
    ccAnomalies: t.ccAnomalies,
    ccPremier: t.ccPremier,
    ccPremierCt: t.ccPremierCt,
    ccDernier: t.ccDernier,
    ventes: t.ventes,
    centimes: t.centimes,
    whopAnomalies: t.whopAnomalies,
    jourMin: t.jourMin,
    jourMax: t.jourMax,
    premierCt: t.premierCt,
    devise: t.devise,
  };
}

function champsPanier(t: TotauxPanier): TotauxPanier {
  return {
    projectId: t.projectId,
    panier: t.panier,
    cle: t.cle,
    ventes: t.ventes,
    centimes: t.centimes,
    anomalies: t.anomalies,
    jourMin: t.jourMin,
    jourMax: t.jourMax,
    premierCt: t.premierCt,
    deviseCt: t.deviseCt,
    devise: t.devise,
    maxMaj: t.maxMaj,
  };
}

/** Deux lignes sans champs système diffèrent-elles ? (absent ≡ undefined) */
function differe(a: object, b: object): boolean {
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) {
    if (x[k] !== y[k]) return true;
  }
  return false;
}

/** Écrit les deltas accumulés, et relit les bornes des clés qui le demandent. */
async function ecrireTotaux(
  ctx: MutationCtx,
  projectId: Id<"projects">,
  deltas: Deltas,
): Promise<void> {
  for (const [cle, d] of deltas) {
    const inchange =
      !d.cc &&
      !d.whop &&
      d.ccLignes === 0 &&
      d.visiteurs === 0 &&
      d.visiteursN === 0 &&
      d.inscrits === 0 &&
      d.inscritsN === 0 &&
      d.ccAnomalies === 0 &&
      d.ventes === 0 &&
      d.centimes === 0 &&
      d.whopAnomalies === 0;
    if (inchange) continue;
    const ex = await ctx.db
      .query("conversionTotauxRef")
      .withIndex("by_project_cle", (q) =>
        q.eq("projectId", projectId).eq("cle", cle),
      )
      .first();
    const t: TotauxRef = ex
      ? champsRef(ex)
      : {
          projectId,
          cle,
          ccLignes: 0,
          visiteurs: 0,
          visiteursN: 0,
          inscrits: 0,
          inscritsN: 0,
          ccAnomalies: 0,
          ventes: 0,
          centimes: 0,
          whopAnomalies: 0,
        };
    t.ccLignes += d.ccLignes;
    t.visiteurs += d.visiteurs;
    t.visiteursN += d.visiteursN;
    t.inscrits += d.inscrits;
    t.inscritsN += d.inscritsN;
    t.ccAnomalies += d.ccAnomalies;
    t.ventes += d.ventes;
    t.centimes += d.centimes;
    t.whopAnomalies += d.whopAnomalies;
    if (d.cc) {
      // Premier et dernier jour de la ref, une ligne lue à chaque bout. Le rang
      // (`_creationTime`) départage deux refs apparues le même jour.
      const ref = cle === "" ? undefined : cle;
      const premier = await ctx.db
        .query("creatorConversions")
        .withIndex("by_project_ref_date", (q) =>
          q.eq("projectId", projectId).eq("ref", ref),
        )
        .first();
      const dernier = await ctx.db
        .query("creatorConversions")
        .withIndex("by_project_ref_date", (q) =>
          q.eq("projectId", projectId).eq("ref", ref),
        )
        .order("desc")
        .first();
      t.ccPremier = premier?.date;
      t.ccPremierCt = premier?._creationTime;
      t.ccDernier = dernier?.date;
    }
    if (d.whop) {
      // Bornes des paniers de la clé — un panier sans vente n'en porte aucune
      // (champ absent, que le `gte` écarte).
      const min = await ctx.db
        .query("conversionTotauxPanier")
        .withIndex("by_project_cle_jourMin", (q) =>
          q.eq("projectId", projectId).eq("cle", cle).gte("jourMin", ""),
        )
        .first();
      const max = await ctx.db
        .query("conversionTotauxPanier")
        .withIndex("by_project_cle_jourMax", (q) =>
          q.eq("projectId", projectId).eq("cle", cle).gte("jourMax", ""),
        )
        .order("desc")
        .first();
      const premier = await ctx.db
        .query("conversionTotauxPanier")
        .withIndex("by_project_cle_premierCt", (q) =>
          q.eq("projectId", projectId).eq("cle", cle).gte("premierCt", 0),
        )
        .first();
      const devise = await ctx.db
        .query("conversionTotauxPanier")
        .withIndex("by_project_cle_deviseCt", (q) =>
          q.eq("projectId", projectId).eq("cle", cle).gte("deviseCt", 0),
        )
        .first();
      t.jourMin = min?.jourMin;
      t.jourMax = max?.jourMax;
      t.premierCt = premier?.premierCt;
      t.devise = devise?.devise;
    }
    const vide =
      t.ccLignes === 0 &&
      t.visiteurs === 0 &&
      t.visiteursN === 0 &&
      t.inscrits === 0 &&
      t.inscritsN === 0 &&
      t.ccAnomalies === 0 &&
      t.ventes === 0 &&
      t.centimes === 0 &&
      t.whopAnomalies === 0 &&
      t.ccPremier === undefined &&
      t.ccPremierCt === undefined &&
      t.ccDernier === undefined &&
      t.jourMin === undefined &&
      t.jourMax === undefined &&
      t.premierCt === undefined &&
      t.devise === undefined;
    if (vide) {
      if (ex) await ctx.db.delete(ex._id);
    } else if (!ex) {
      await ctx.db.insert("conversionTotauxRef", t);
    } else if (differe(champsRef(ex), t)) {
      // N'écrire que ce qui change : une écriture relance l'écran abonné.
      await ctx.db.replace(ex._id, t);
    }
  }
}

/**
 * Ce que l'écran tire des paiements d'UN panier, rangés par `_creationTime`
 * croissant (l'ordre de l'ancien parcours). `null` : aucun paiement non interne.
 */
export function resumerPanier(
  projectId: Id<"projects">,
  panier: string,
  cle: string,
  paiements: readonly Doc<"whopPayments">[],
  cfg: InternalAccountsConfig,
): TotauxPanier | null {
  let gardes = 0;
  let ventes = 0;
  let centimes = 0;
  let anomalies = 0;
  let maxMaj = -Infinity;
  let jourMin: string | undefined;
  let jourMax: string | undefined;
  let premierCt: number | undefined;
  let deviseCt: number | undefined;
  let devise: string | undefined;
  for (const p of paiements) {
    // A4 : mêmes exclusions que `collectProjectWhopPayments`.
    if (isInternalWhopMembership(p.membershipId, cfg)) continue;
    gardes += 1;
    // Fraîcheur : tous statuts, comme `lastWhopSyncMs` sur les paiements gardés.
    if (Number.isFinite(p.updatedAt)) maxMaj = Math.max(maxMaj, p.updatedAt);
    else anomalies += 1;
    if (p.status !== "paid") continue;
    ventes += 1;
    const n = Math.round(whopNetContribution(p) * 100);
    if (entierNaturel(n) && n <= CENTIMES_MAX) centimes += n;
    else anomalies += 1;
    const jour = parisDayKey(p.paidAt);
    if (jourMin === undefined || jour < jourMin) jourMin = jour;
    if (jourMax === undefined || jour > jourMax) jourMax = jour;
    premierCt ??= p._creationTime;
    if (p.currency && devise === undefined) {
      devise = p.currency;
      deviseCt = p._creationTime;
    }
  }
  if (gardes === 0) return null;
  return {
    projectId,
    panier,
    cle,
    ventes,
    centimes,
    anomalies,
    jourMin,
    jourMax,
    premierCt,
    deviseCt,
    devise,
    maxMaj: maxMaj === -Infinity ? 0 : maxMaj,
  };
}

/**
 * Recompte UN panier depuis les tables sources et note l'écart dans `deltas`.
 * Absolu : le rejouer ne change rien. Rend le nombre de documents lus.
 */
async function rafraichirPanier(
  ctx: MutationCtx,
  projectId: Id<"projects">,
  panier: string,
  cfg: InternalAccountsConfig,
  deltas: Deltas,
): Promise<number> {
  let lus = 1;
  let paiements: Doc<"whopPayments">[] = [];
  let cle = "";
  if (panier.startsWith("m:")) {
    const mid = panier.slice(2);
    paiements = await ctx.db
      .query("whopPayments")
      .withIndex("by_project_membership", (q) =>
        q.eq("projectId", projectId).eq("membershipId", mid),
      )
      .collect();
    lus += paiements.length;
    if (paiements.length > 0) {
      const abonnements = await ctx.db
        .query("whopMemberships")
        .withIndex("by_whopMembershipId", (q) => q.eq("whopMembershipId", mid))
        .collect();
      lus += 1 + abonnements.length;
      // Même règle que l'ancien calcul : le DERNIER abonnement du projet
      // porteur de cet id l'emporte, et pas d'abonnement ⇒ sans source.
      let ref: string | null = null;
      for (const m of abonnements) {
        if (m.projectId === projectId) ref = normalizeRef(m.ref ?? null);
      }
      cle = ref ?? "";
    }
  } else {
    const id = ctx.db.normalizeId("whopPayments", panier.slice(2));
    const p = id === null ? null : await ctx.db.get(id);
    if (p !== null && p.projectId === projectId && !p.membershipId) {
      paiements = [p];
    }
  }

  const nouveau = resumerPanier(projectId, panier, cle, paiements, cfg);
  const ancien = await ctx.db
    .query("conversionTotauxPanier")
    .withIndex("by_project_panier", (q) =>
      q.eq("projectId", projectId).eq("panier", panier),
    )
    .first();
  lus += 1;
  if (ancien === null && nouveau === null) return lus;
  if (ancien !== null && nouveau !== null && !differe(champsPanier(ancien), nouveau)) {
    return lus;
  }
  // La fraîcheur (`maxMaj`) bouge à chaque écriture d'un paiement ; elle ne
  // touche pas aux totaux de la clé.
  const memesTotaux =
    ancien !== null &&
    nouveau !== null &&
    ancien.cle === nouveau.cle &&
    ancien.ventes === nouveau.ventes &&
    ancien.centimes === nouveau.centimes &&
    ancien.anomalies === nouveau.anomalies &&
    ancien.jourMin === nouveau.jourMin &&
    ancien.jourMax === nouveau.jourMax &&
    ancien.premierCt === nouveau.premierCt &&
    ancien.deviseCt === nouveau.deviseCt &&
    ancien.devise === nouveau.devise;
  if (!memesTotaux) {
    if (ancien !== null) {
      const d = deltaDe(deltas, ancien.cle);
      d.ventes -= ancien.ventes;
      d.centimes -= ancien.centimes;
      d.whopAnomalies -= ancien.anomalies;
      d.whop = true;
    }
    if (nouveau !== null) {
      const d = deltaDe(deltas, nouveau.cle);
      d.ventes += nouveau.ventes;
      d.centimes += nouveau.centimes;
      d.whopAnomalies += nouveau.anomalies;
      d.whop = true;
    }
  }
  if (ancien !== null && nouveau !== null) await ctx.db.replace(ancien._id, nouveau);
  else if (ancien !== null) await ctx.db.delete(ancien._id);
  else if (nouveau !== null) await ctx.db.insert("conversionTotauxPanier", nouveau);
  return lus;
}

async function lireEtat(
  ctx: { db: QueryCtx["db"] },
  projectId: Id<"projects">,
): Promise<EtatTotaux | null> {
  return await ctx.db
    .query("conversionTotauxEtat")
    .withIndex("by_project", (q) => q.eq("projectId", projectId))
    .first();
}

/** Premier contact : les totaux partent de zéro (purge comprise, au cas où). */
async function creerEtat(
  ctx: MutationCtx,
  projectId: Id<"projects">,
): Promise<void> {
  await ctx.db.insert("conversionTotauxEtat", {
    projectId,
    pret: false,
    phase: "purge",
    joursCollectes: 0,
    majAt: Date.now(),
  });
  await ctx.scheduler.runAfter(0, internal.conversionSync.remplirTotaux, {
    projectId,
  });
}

/**
 * Comptes internes (A4) changés depuis le dernier passage Whop : ses paniers
 * sont faux, la partie Whop est refaite. La lecture repasse par l'ancien calcul
 * en attendant (cf `lireDepuisTotaux`).
 */
async function suivreConfig(
  ctx: MutationCtx,
  etat: EtatTotaux,
  sig: string,
): Promise<void> {
  const repartir = {
    phase: "membres" as const,
    curseurMembre: undefined,
    curseurCt: undefined,
    sigEnCours: sig,
    majAt: Date.now(),
  };
  if (etat.pret) {
    if (etat.sig === sig) return;
    await ctx.db.patch(etat._id, { ...repartir, pret: false });
    await ctx.scheduler.runAfter(0, internal.conversionSync.remplirTotaux, {
      projectId: etat.projectId,
    });
    return;
  }
  // Remplissage en cours : sa chaîne relira l'état à son prochain passage.
  const passageWhop =
    etat.phase === "membres" ||
    etat.phase === "sansMembre" ||
    etat.phase === "membreVide";
  if (passageWhop && etat.sigEnCours !== sig) {
    await ctx.db.patch(etat._id, repartir);
  }
}

/** L'état des totaux d'un projet, quand une écriture doit les tenir. */
async function etatPourEcrire(
  ctx: MutationCtx,
  projectId: Id<"projects">,
): Promise<{ etat: EtatTotaux; cfg: InternalAccountsConfig } | null> {
  const project = await ctx.db.get(projectId);
  if (project === null) return null;
  const etat = await lireEtat(ctx, projectId);
  if (etat === null) {
    // Le remplissage, lancé ici, comptera aussi cette écriture.
    await creerEtat(ctx, projectId);
    return null;
  }
  // Purge en cours : tout sera recompté derrière.
  if (etat.phase === "purge") return null;
  const cfg = internalAccountsFor(project.slug);
  await suivreConfig(ctx, etat, signatureTotaux(cfg));
  return { etat, cfg };
}

/**
 * À appeler par TOUTE écriture d'un jour de `creatorConversions` : les lignes du
 * jour avant, et après. Ne compte que si le remplissage a déjà passé ce jour.
 */
export async function majTotauxJour(
  ctx: MutationCtx,
  projectId: Id<"projects">,
  date: string,
  avant: readonly LigneCc[],
  apres: readonly LigneCc[],
): Promise<void> {
  const tenu = await etatPourEcrire(ctx, projectId);
  if (tenu === null) return;
  const { etat } = tenu;
  const compte =
    etat.phase !== "jours" ||
    (etat.curseurJour !== undefined && date <= etat.curseurJour);
  const deltas: Deltas = new Map();
  if (compte) {
    for (const r of avant) compterLigne(deltas, r, -1);
    for (const r of apres) compterLigne(deltas, r, 1);
    const ecart = (apres.length > 0 ? 1 : 0) - (avant.length > 0 ? 1 : 0);
    if (ecart !== 0) {
      await ctx.db.patch(etat._id, {
        joursCollectes: etat.joursCollectes + ecart,
      });
    }
  }
  // Premier et dernier jour d'une clé ne bougent que si une de ses lignes
  // apparaît ou disparaît : un patch garde la ligne, sa date et son rang.
  const ecarts = new Map<string, number>();
  for (const r of avant) ecarts.set(cleCc(r), (ecarts.get(cleCc(r)) ?? 0) - 1);
  for (const r of apres) ecarts.set(cleCc(r), (ecarts.get(cleCc(r)) ?? 0) + 1);
  for (const [cle, e] of ecarts) if (e !== 0) deltaDe(deltas, cle).cc = true;
  await ecrireTotaux(ctx, projectId, deltas);
}

/**
 * À appeler par TOUTE écriture de `whopPayments` (panier avant ET après :
 * `panierWhop`) ou de la `ref` d'un `whopMemberships` (`m:<id>`).
 */
export async function majTotauxWhop(
  ctx: MutationCtx,
  projectId: Id<"projects">,
  paniers: Iterable<string>,
): Promise<void> {
  const liste = [...new Set(paniers)];
  if (liste.length === 0) return;
  const tenu = await etatPourEcrire(ctx, projectId);
  if (tenu === null) return;
  const deltas: Deltas = new Map();
  for (const panier of liste) {
    await rafraichirPanier(ctx, projectId, panier, tenu.cfg, deltas);
  }
  await ecrireTotaux(ctx, projectId, deltas);
}

/**
 * REMPLISSAGE — un lot, puis le suivant s'enchaîne tant qu'il reste à faire.
 * Ordre : purge des totaux → jours de conversion → paniers d'abonnement →
 * paiements sans abonnement (champ absent, puis ""). Idempotent ; une chaîne
 * morte est relancée par le cron `totaux-conversion`.
 */
export const remplirTotaux = internalMutation({
  args: {
    projectId: v.id("projects"),
    /** Lectures de CE passage (défaut `BUDGET_REMPLISSAGE`) — pour les tests. */
    budget: v.optional(v.number()),
  },
  handler: async (
    ctx,
    { projectId, budget: budgetDemande },
  ): Promise<{ pret: boolean; phase: EtatTotaux["phase"] } | null> => {
    const project = await ctx.db.get(projectId);
    if (project === null) return null;
    const etat = await lireEtat(ctx, projectId);
    if (etat === null || etat.pret) return null;
    const cfg = internalAccountsFor(project.slug);
    const sig = signatureTotaux(cfg);
    const e = {
      pret: false,
      sig: etat.sig,
      sigEnCours: etat.sigEnCours,
      phase: etat.phase,
      curseurJour: etat.curseurJour,
      curseurMembre: etat.curseurMembre,
      curseurCt: etat.curseurCt,
      joursCollectes: etat.joursCollectes,
    };
    const deltas: Deltas = new Map();
    let budget = budgetDemande ?? BUDGET_REMPLISSAGE;
    // Un lot ne dépasse pas ce qui reste du budget.
    const lot = (max: number) => Math.min(max, Math.max(1, budget));
    while (budget > 0 && !e.pret) {
      if (e.phase === "purge") {
        const refs = await ctx.db
          .query("conversionTotauxRef")
          .withIndex("by_project_cle", (q) => q.eq("projectId", projectId))
          .take(lot(LOT_PURGE));
        const paniers = await ctx.db
          .query("conversionTotauxPanier")
          .withIndex("by_project_panier", (q) => q.eq("projectId", projectId))
          .take(lot(LOT_PURGE));
        for (const r of refs) await ctx.db.delete(r._id);
        for (const p of paniers) await ctx.db.delete(p._id);
        budget -= 2 + refs.length + paniers.length;
        if (refs.length === 0 && paniers.length === 0) {
          e.phase = "jours";
          e.curseurJour = undefined;
          e.curseurMembre = undefined;
          e.curseurCt = undefined;
          e.sigEnCours = undefined;
          e.joursCollectes = 0;
        }
      } else if (e.phase === "jours") {
        const apres = e.curseurJour;
        const suivant = await ctx.db
          .query("creatorConversions")
          .withIndex("by_project_date", (q) =>
            apres === undefined
              ? q.eq("projectId", projectId)
              : q.eq("projectId", projectId).gt("date", apres),
          )
          .first();
        budget -= 1;
        if (suivant === null) {
          e.phase = "membres";
          e.curseurMembre = undefined;
          e.sigEnCours = sig;
          continue;
        }
        const lignes = await ctx.db
          .query("creatorConversions")
          .withIndex("by_project_date", (q) =>
            q.eq("projectId", projectId).eq("date", suivant.date),
          )
          .collect();
        budget -= 1 + lignes.length;
        for (const r of lignes) {
          compterLigne(deltas, r, 1);
          deltaDe(deltas, cleCc(r)).cc = true;
        }
        e.joursCollectes += 1;
        e.curseurJour = suivant.date;
      } else if (e.phase === "membres") {
        const apres = e.curseurMembre ?? "";
        const suivant = await ctx.db
          .query("whopPayments")
          .withIndex("by_project_membership", (q) =>
            q.eq("projectId", projectId).gt("membershipId", apres),
          )
          .first();
        budget -= 1;
        if (suivant === null || !suivant.membershipId) {
          e.phase = "sansMembre";
          e.curseurCt = undefined;
          continue;
        }
        budget -= await rafraichirPanier(
          ctx,
          projectId,
          `m:${suivant.membershipId}`,
          cfg,
          deltas,
        );
        e.curseurMembre = suivant.membershipId;
      } else if (e.phase === "sansMembre" || e.phase === "membreVide") {
        // Un panier par paiement : champ absent d'abord, "" ensuite.
        const valeur = e.phase === "sansMembre" ? undefined : "";
        const apres = e.curseurCt;
        const taille = lot(LOT_PAIEMENTS);
        let paiements = await ctx.db
          .query("whopPayments")
          .withIndex("by_project_membership", (q) =>
            apres === undefined
              ? q.eq("projectId", projectId).eq("membershipId", valeur)
              : q
                  .eq("projectId", projectId)
                  .eq("membershipId", valeur)
                  .gt("_creationTime", apres),
          )
          .take(taille);
        budget -= 1 + paiements.length;
        const dernierLot = paiements.length < taille;
        if (!dernierLot) {
          // Le curseur est un `_creationTime` : un lot ne coupe jamais des
          // paiements nés au même instant.
          const t = paiements[paiements.length - 1]._creationTime;
          const memeInstant = await ctx.db
            .query("whopPayments")
            .withIndex("by_project_membership", (q) =>
              q
                .eq("projectId", projectId)
                .eq("membershipId", valeur)
                .eq("_creationTime", t),
            )
            .collect();
          budget -= 1 + memeInstant.length;
          paiements = [
            ...paiements.filter((p) => p._creationTime !== t),
            ...memeInstant,
          ];
          e.curseurCt = t;
        }
        for (const p of paiements) {
          budget -= await rafraichirPanier(
            ctx,
            projectId,
            panierWhop(p._id, p.membershipId),
            cfg,
            deltas,
          );
        }
        if (dernierLot) {
          e.curseurCt = undefined;
          if (e.phase === "sansMembre") {
            e.phase = "membreVide";
          } else if (e.sigEnCours === sig) {
            e.phase = "fini";
            e.pret = true;
            e.sig = sig;
            e.curseurJour = undefined;
            e.curseurMembre = undefined;
          } else {
            // Les comptes internes ont changé pendant le passage : on le refait.
            e.phase = "membres";
            e.curseurMembre = undefined;
            e.sigEnCours = sig;
          }
        }
      } else {
        // "fini" sans `pret` : ne devrait pas arriver — refaire la partie Whop.
        e.phase = "membres";
        e.curseurMembre = undefined;
        e.curseurCt = undefined;
        e.sigEnCours = sig;
      }
    }
    await ecrireTotaux(ctx, projectId, deltas);
    await ctx.db.patch(etat._id, { ...e, majAt: Date.now() });
    if (!e.pret) {
      await ctx.scheduler.runAfter(0, internal.conversionSync.remplirTotaux, {
        projectId,
      });
    }
    return { pret: e.pret, phase: e.phase };
  },
});

/**
 * CRON quotidien `totaux-conversion` — et commande de démarrage immédiat après
 * le déploiement. Lance le remplissage des projets qui n'en ont pas, relance une
 * chaîne morte, refait la partie Whop si les comptes internes ont changé. Une
 * fois tout rempli : une ligne d'état lue par projet.
 */
export const relancerTotaux = internalMutation({
  args: {},
  handler: async (ctx): Promise<{ projets: number; relances: number }> => {
    const projects = await ctx.db.query("projects").collect();
    const now = Date.now();
    let relances = 0;
    for (const project of projects) {
      const etat = await lireEtat(ctx, project._id);
      if (etat === null) {
        await creerEtat(ctx, project._id);
        relances += 1;
        continue;
      }
      if (etat.pret) {
        const sig = signatureTotaux(internalAccountsFor(project.slug));
        if (etat.sig !== sig) {
          await suivreConfig(ctx, etat, sig);
          relances += 1;
        }
        continue;
      }
      if (etat.majAt < now - CHAINE_MORTE_MS) {
        await ctx.db.patch(etat._id, { majAt: now });
        await ctx.scheduler.runAfter(0, internal.conversionSync.remplirTotaux, {
          projectId: project._id,
        });
        relances += 1;
      }
    }
    return { projets: projects.length, relances };
  },
});

/**
 * RECOURS — repart de zéro pour un projet (purge des totaux, puis remplissage).
 * Pour une écriture des tables sources faite hors des chemins tenus (import à la
 * main, correction en base). La lecture repasse par l'ancien calcul pendant ce
 * temps : la sortie ne change pas.
 */
export const reinitialiserTotaux = internalMutation({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }): Promise<null> => {
    const etat = await lireEtat(ctx, projectId);
    if (etat === null) {
      await creerEtat(ctx, projectId);
      return null;
    }
    await ctx.db.patch(etat._id, {
      pret: false,
      phase: "purge",
      curseurJour: undefined,
      curseurMembre: undefined,
      curseurCt: undefined,
      sigEnCours: undefined,
      joursCollectes: 0,
      majAt: Date.now(),
    });
    await ctx.scheduler.runAfter(0, internal.conversionSync.remplirTotaux, {
      projectId,
    });
    return null;
  },
});

/**
 * La base de l'écran depuis les totaux — `null` s'ils ne sont pas prêts, ou
 * s'ils portent un cas que la somme exacte ne sait pas tenir : la lecture
 * refait alors l'ancien calcul.
 */
async function lireDepuisTotaux(
  ctx: QueryCtx,
  projectId: Id<"projects">,
  project: Doc<"projects"> | null,
): Promise<BaseConversion | null> {
  if (project === null) return null;
  const etat = await lireEtat(ctx, projectId);
  if (etat === null || !etat.pret) return null;
  if (etat.sig !== signatureTotaux(internalAccountsFor(project.slug))) return null;
  if (!entierNaturel(etat.joursCollectes)) return null;

  const totaux = await ctx.db
    .query("conversionTotauxRef")
    .withIndex("by_project_cle", (q) => q.eq("projectId", projectId))
    .collect();
  type Present = TotauxRef & { ccPremier: string; ccPremierCt: number; ccDernier: string };
  const vusEnConversion: Present[] = [];
  const ventesSeules: (TotauxRef & { premierCt: number })[] = [];
  for (const t of totaux) {
    if (t.ccAnomalies !== 0 || t.whopAnomalies !== 0) return null;
    const exacts = [
      t.ccLignes,
      t.visiteurs,
      t.visiteursN,
      t.inscrits,
      t.inscritsN,
      t.ventes,
      t.centimes,
    ].every(entierNaturel);
    if (!exacts || t.centimes > CENTIMES_MAX) return null;
    if (t.ventes > 0 && (t.jourMin === undefined || t.jourMax === undefined)) {
      return null;
    }
    if (t.ccLignes > 0) {
      const { ccPremier, ccPremierCt, ccDernier } = t;
      if (ccPremier === undefined || ccPremierCt === undefined || ccDernier === undefined) {
        return null;
      }
      vusEnConversion.push({ ...t, ccPremier, ccPremierCt, ccDernier });
    } else if (t.ventes > 0) {
      const { premierCt } = t;
      if (premierCt === undefined) return null;
      ventesSeules.push({ ...t, premierCt });
    }
  }
  // L'ordre de première apparition de l'ancien parcours (cf en-tête).
  vusEnConversion.sort((a, b) =>
    a.ccPremier < b.ccPremier
      ? -1
      : a.ccPremier > b.ccPremier
        ? 1
        : a.ccPremierCt - b.ccPremierCt,
  );
  ventesSeules.sort((a, b) => a.premierCt - b.premierCt);

  const byRef = new Map<string, AccConversion>();
  for (const t of [...vusEnConversion, ...ventesSeules]) {
    const debuts = [t.ccPremier, t.jourMin].filter((d) => d !== undefined);
    const fins = [t.ccDernier, t.jourMax].filter((d) => d !== undefined);
    byRef.set(t.cle, {
      ref: t.cle === "" ? undefined : t.cle,
      visitors: t.visiteursN > 0 ? t.visiteurs : undefined,
      signups: t.inscritsN > 0 ? t.inscrits : undefined,
      sales: t.ventes,
      revenue: t.centimes / 100,
      currency: t.devise,
      firstDate: debuts.reduce((a, d) => (d < a ? d : a)),
      lastDate: fins.reduce((a, d) => (d > a ? d : a)),
    });
  }

  const dernierJour = await ctx.db
    .query("creatorConversions")
    .withIndex("by_project_date", (q) => q.eq("projectId", projectId))
    .order("desc")
    .first();
  const marqueur = await readWhopSyncMarker(ctx, projectId);
  const plusFrais = await ctx.db
    .query("conversionTotauxPanier")
    .withIndex("by_project_maxMaj", (q) => q.eq("projectId", projectId))
    .order("desc")
    .first();
  return {
    byRef,
    collectedDays: etat.joursCollectes,
    visitorsThroughDate: dernierJour?.date ?? null,
    // = lastWhopSyncMs(marqueur, paiements gardés) : un panier n'existe que
    // s'il porte un paiement gardé.
    salesSyncMs:
      plusFrais === null ? marqueur : Math.max(marqueur ?? 0, plusFrais.maxMaj),
  };
}
