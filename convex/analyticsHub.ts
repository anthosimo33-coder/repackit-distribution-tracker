import {
  permissionQuery,
  type ProjectQueryCtx,
} from "./functions";
import { internalMutation } from "./_generated/server";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import {
  assignmentPublishedAt,
  assignmentViewsAndMetrics,
  computeLivePricingBreakdown,
  loadCreatorPayrollSources,
  loadProjectPublications,
  newViewsCache,
  type CreatorPayrollSources,
  creatorCumulViews,
  effectiveBonusPricing,
  challengeNatureRewardsDue,
  natureRewardsDue,
  assignmentCostFromBreakdown,
  videoCostsOfMonth,
  type PricingBreakdown,
  type VideoCost,
} from "./pricing";
import { loadSettledResolvers, type SettledResolvers } from "./settledCyclesRead";
import { roundVideoCostsToCents } from "./marketCost";
import {
  cyclePaymentsForCreator,
  type CyclePayment,
  type PaymentRow,
} from "./payments";
import { readPaymentRows } from "./dashboardCache";
// Une seule définition de la cadence, partagée avec l'écran (ex-réplique serveur).
import { intervalToDays } from "./churn";
// TOUT mois calendaire de ce module est en Europe/Paris, comme ses jours
// (`parisDay`) et comme Whop. `periodOf` (UTC) n'y a plus aucun appelant : il ne
// sert qu'aux clés PERSISTÉES de la paie legacy (cf convex/payments.ts).
import { dayKeyParis, monthKeyParis, parisMonthEndMs } from "./dateFr";
import {
  summarizeWhopRevenue,
  whopNetContribution,
  whopNetInSummaryCurrency,
  projectFx,
  whopCollectedAmount,
  splitRevenueByOrigin,
  renewalsByPlan,
  computeRenewalStats,
  whopBillingOrigin,
  type WhopConversion,
  type WhopFx,
} from "./whopRevenue";
import {
  POSTHOG_CACHE_KEYS,
  type OverviewPayload,
  type FunnelPayload,
  type InstrumentationPayload,
  type InternalExcludedPayload,
  type AbPersonArmsPayload,
  type AbArmsPayload,
  type AbFlippersPayload,
  type SubsByMembershipPayload,
  type NewSubscribersPayload,
} from "./posthogSync";
import { type ArmLookup } from "./abAttribution";
import { abRevenueOf, EMPTY_AB_REVENUE, type AbRevenue } from "./abRevenue";
// `internalAccountsFor` n'est plus appelé ici : la config A4 arrive désormais
// par collectProjectWhopPayments (point de passage unique).
import { isInternalWhopMembership } from "./internalAccounts";
import {
  collectProjectWhopPayments,
  readWhopSyncMarker,
} from "./whopPaymentsAccess";
import { lastWhopSyncMs } from "./changedFields";
import { countPersons, dailyNewPersons } from "./whopClients";
import { normalizeRef } from "./conversionAttribution";
import { dayDetailOf } from "./dayDetail";
import { membershipEconomicsOf, NO_PLAN_ID } from "./planEconomics";
import { payCurrencyFactor } from "./payCurrency";
import {
  computeViewCounters,
  VIEW_COUNTER_USAGE,
} from "./viewCounters";
import {
  computeSoloDays,
  computeCreatorEfficiency,
  type PromoVideo,
  type DailyBehavior,
  type SoloDay,
  type CreatorEfficiency,
} from "./soloDays";
import { isOnPublicationCalendar } from "./calendarStatus";
import { billingCountriesOf, type BillingCountries } from "./billingCountries";
import { syncStatus, type SyncStatus } from "./posthogSyncStatus";

/**
 * Croisement Jarvia × PostHog × Whop du hub Analytics.
 *
 * Jarvia (posts/vues/coûts) est TOUJOURS disponible : ces queries ne sont
 * gatées ni par PostHog ni par Whop. Seules les colonnes d'attribution
 * (inscrits/abonnés) dépendent du cache PostHog, et seul le volet revenu dépend
 * de Whop — chacun tombe indépendamment sur `null` (= inconnu), jamais sur 0.
 *
 * ⚠️ COÛT — le moteur de paie ne produit PAS de coût par POST : le fixe est
 * mutualisé sur un groupe de pricing et le CPM se calcule sur les vues d'une
 * VIDÉO (un assignment = 1 à 3 posts multi-plateformes). L'unité de la table
 * d'attribution est donc la VIDÉO. Le coût d'une vidéo = fixe/vidéo de son
 * pricing + son CPM, lus tels quels dans computeLivePricingBreakdown (aucun
 * recalcul). Le bonus paliers est CRÉATEUR-niveau (pas rattachable à une vidéo)
 * → exclu de la ligne vidéo, inclus dans l'agrégat par créatrice.
 *
 * ⚠️ ATTRIBUTION — la fenêtre 24 h est SUPPRIMÉE (règle A3) : sans lien tracké,
 * elle dupliquait chaque inscription sur TOUTES les créatrices publiant le même
 * jour (coût par client faussé ×~13). On ne garde que les JOURS SOLO (une seule
 * créatrice a publié en promo) — attribution CERTAINE ce jour-là, « non
 * attribuable » sinon (jamais un chiffre inventé). Cf convex/soloDays. Le jour
 * de référence est le jour EUROPE/PARIS (postDate à minuit UTC+1 ⇄ série PostHog
 * bucketisée Paris), pour que publication et inscriptions tombent le même jour.
 */

/** Jour « métier » Europe/Paris d'un timestamp (ms) → "YYYY-MM-DD". */
function parisDay(ms: number): string {
  return dayKeyParis(ms);
}

/**
 * LUNDI (Europe/Paris) de la semaine d'un ts → "YYYY-MM-DD". Clé des cohortes
 * d'acquisition : même fuseau que le reste du hub, sinon une cohorte changerait
 * de semaine selon l'heure de la journée.
 */
function parisWeek(ms: number): string {
  const day = parisDay(ms); // "YYYY-MM-DD" en Europe/Paris
  const d = new Date(`${day}T00:00:00Z`);
  // getUTCDay : 0 = dimanche → on ramène au lundi précédent.
  const shift = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - shift);
  return d.toISOString().slice(0, 10);
}

/** Arrondi au centime (partagé). */
const round2 = (n: number): number => Math.round(n * 100) / 100;

/** Statuts d'assignment porteurs de coût (même porte que le moteur de paie). */
function isCostBearing(a: Doc<"assignments">): boolean {
  return a.status === "published" || a.status === "paid";
}

/**
 * Prix affiché d'une offre = brut le PLUS FRÉQUENT de ses paiements (et sa
 * devise). L'ID Whop `plan_22OfkN5xAE13m` ne dit rien ; « 7,99 € » oui. Robuste
 * à un montant aberrant isolé. null si aucun paiement chiffré.
 */
function modalPrice(
  payments: { grossAmount: number; currency: string }[],
): { price: number | null; currency: string | null } {
  const counts = new Map<string, { n: number; price: number; currency: string }>();
  for (const p of payments) {
    if (!(p.grossAmount > 0)) continue;
    const key = `${p.grossAmount}|${p.currency}`;
    const cur = counts.get(key) ?? { n: 0, price: p.grossAmount, currency: p.currency };
    cur.n += 1;
    counts.set(key, cur);
  }
  let best: { n: number; price: number; currency: string } | null = null;
  for (const c of counts.values()) {
    if (best === null || c.n > best.n) best = c;
  }
  return best
    ? { price: best.price, currency: best.currency }
    : { price: null, currency: null };
}

export interface AttributionRow {
  assignmentId: string;
  creatorId: string;
  creatorName: string;
  formatName: string | null;
  langue: string | null;
  platforms: string[];
  postCount: number;
  publishedAt: number;
  /** Jour de publication Europe/Paris "YYYY-MM-DD" (clé des jours solo). */
  day: string;
  period: string;
  /** Vues de TOUS les posts de la vidéo (warmup inclus) — affichage. */
  totalViews: number;
  /** Vues payables (posts rémunérés) — base du CPM. */
  payableViews: number;
  /** Vues promo (posts non-warmup) — base des taux de conversion (jamais additionnée). */
  promoViews: number;
  /** Vidéo entièrement warmup (exclue de la paie). */
  isWarmupOnly: boolean;
  /** Au moins un post en phase promo (compte pour la détection des jours solo). */
  hasPromoPost: boolean;
  /** Coût réel de la vidéo (fixe/vidéo + CPM). null = hors moteur v2 (legacy). */
  cost: number | null;
  /**
   * Part de ce coût engagée pour les posts PROMO : fixe entier + la seule part du
   * CPM gagnée sur des vues promo. Égal à `cost` sauf sur une vidéo MIXTE (post
   * promo + post warmup rémunéré) — voir promoVideoCost. Base des indicateurs
   * divisés par des vues promo, pour que numérateur et dénominateur portent sur
   * le même périmètre. null aux mêmes conditions que `cost`.
   */
  promoCost: number | null;
}

export interface AttributionResult {
  /** Une ligne par VIDÉO (coût & vues) — SANS attribution inventée par vidéo. */
  rows: AttributionRow[];
  /** Attribution CERTAINE des jours où une seule créatrice a publié en promo (A3). */
  soloDays: SoloDay[];
  /** Efficacité promo par créatrice (médiane, hits, vues promo). */
  creators: CreatorEfficiency[];
  /** true si la série quotidienne PostHog (overview) est exploitable. */
  attributionAvailable: boolean;
  posthogConfigured: boolean;
  computedAt: number | null;
  /** Devise de la PAIE créatrices (dollars) — le coût/CAC est dans cette devise. */
  payCurrency: string | null;
  /** Taux paie→revenu pour la marge (croise coût $ et revenu €). null → non calculée. */
  fxRateToRevenue: number | null;
  /**
   * Coûts créateurs (paie, en devise $), pour les deux cartes d'éco unitaire :
   *  - `total` = coût COMPLET du moteur (fixe + CPM + 100 % du bonus cash + les
   *    récompenses en NATURE déjà DUES), tous posts payables, warmup rémunéré
   *    INCLUS (sans warmup aucun compte ne publie de promo). Les récompenses en
   *    nature NON franchies n'y sont PAS : un palier pas atteint est un
   *    engagement, pas une dépense (elles vivent dans `getNatureRewards`) ;
   *  - `promo` = fixe + CPM des publications PROMO (non-warmup), sommés depuis la
   *    paie RÉELLE de ces vidéos, jamais un ratio de vues ;
   *  - `promoBonus` = le bonus paliers EN ENTIER (100 %), plus aucun prorata.
   *    Depuis le 2026-08-07 (commit 2b7a1e6) un palier ne se gagne QUE sur des vues
   *    rémunérées ET promo (`bonusTierViews`, cf pricing.creatorCumulViews) : chaque
   *    vue qui a servi à débloquer un palier est une vue promo, donc la totalité du
   *    bonus est un coût promo. Ce n'est plus une estimation mais une mesure.
   *    Le coût d'acquisition = promo + promoBonus.
   * `promo`/`promoBonus` sont `null` seulement si un coût PAR VIDÉO manque (legacy
   * sans pricingSnapshot) → tiret, jamais une paie inventée.
   */
  costs: {
    total: number;
    promo: number | null;
    promoBonus: number | null;
    /**
     * Part des vues PAYABLES qui sont promo (0–1) — DIAGNOSTIC seulement. Ce fut la
     * clé de répartition du bonus jusqu'au 2026-08-07 ; elle ne l'est PLUS (voir
     * `promoBonus`). Reste exposée parce qu'elle chiffre le poids du warmup
     * rémunéré dans le CPM payé (≈ 0,25 en prod : les trois quarts du CPM portent
     * sur des vues hors promo).
     */
    promoViewShare: number;
    /** Bonus paliers cash TOTAL (niveau créatrice) — 100 % dans `total`. */
    bonusTotal: number;
    /**
     * Primes CASH de victoire de DÉFI attribuées — dans `total` ET dans
     * `promoBonus`. Un défi impose un barème à fixe NUL : la prime EST le coût de
     * l'opération, l'omettre rendait un défi gratuit à l'écran.
     */
    challengeTotal: number;
    /**
     * Bonus de paliers + primes de défi, DATÉS (jour Europe/Paris). Σ =
     * `promoBonus`. Sert au FENÊTRAGE du coût d'acquisition : un total ne se
     * découpe pas, une série datée oui.
     */
    promoBonusByDay: { day: string; amount: number }[];
    /**
     * Récompenses en NATURE déjà DUES (paliers franchis), valorisées à leur coût
     * réel figé. Incluses dans `total`, JAMAIS dans `promo`/`promoBonus` : un
     * iPhone ou une voiture n'est pas un coût par client, c'est un engagement
     * pris sur le volume.
     */
    natureDue: number;
    /**
     * Nb de récompenses en nature DUES dont le coût réel n'est pas renseigné —
     * elles sont donc ABSENTES de `natureDue` et de `total`. > 0 ⇒ l'UI doit dire
     * que le coût complet est sous-estimé, plutôt que de le présenter comme entier.
     */
    natureDueMissingCost: number;
  };
}

/**
 * Table d'attribution — une ligne par VIDÉO (coût & vues, toujours dispo via
 * Jarvia) + les JOURS SOLO (attribution certaine, A3) + l'efficacité par
 * créatrice. Plus AUCUNE attribution par fenêtre 24 h (supprimée) : le seul
 * rapprochement honnête sans lien tracké est le jour solo.
 */
export const getAttribution = permissionQuery("business.read")({
  args: {},
  handler: (ctx) => getAttributionCore(ctx),
});

/** Le calcul de l'écran — appelé par la query ci-dessus ET par les outils MCP. */
export async function getAttributionCore(ctx: ProjectQueryCtx): Promise<AttributionResult> {
    const project = await ctx.db.get(ctx.projectId);

    const projectAssignments = await ctx.db
      .query("assignments")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    const assignments = projectAssignments.filter(isCostBearing);
    // Les assignations de CHAQUE créatrice, prises dans la lecture du projet :
    // ses sources de paie (plus bas) les relisaient par créatrice — le même
    // ensemble, dans le même ordre de création, 2,6 Mo de plus par appel sur
    // Snytch le 2026-11-20.
    const assignmentsOf = new Map<string, Doc<"assignments">[]>();
    for (const a of projectAssignments) {
      const arr = assignmentsOf.get(a.creatorId as string);
      if (arr) arr.push(a);
      else assignmentsOf.set(a.creatorId as string, [a]);
    }

    const [creators, formats] = await Promise.all([
      ctx.db
        .query("creators")
        .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
        .collect(),
      ctx.db
        .query("formats")
        .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
        .collect(),
    ]);
    const creatorMap = new Map(creators.map((c) => [c._id as string, c]));
    const formatMap = new Map(formats.map((f) => [f._id as string, f.name]));

    // Série QUOTIDIENNE PostHog (overview, internes exclus, bucket Europe/Paris)
    // — support des jours solo. Absente ⇒ jours solo sans compteurs (null).
    // `subs` ne compte QUE les nouveaux abonnés (renouvellements filtrés par
    // `is_renewal`, cf QUERIES.overview) : un réabonnement n'est pas attribuable à
    // la vidéo publiée ce jour-là, il ne doit donc pas entrer dans un jour solo.
    const cacheRow = await ctx.db
      .query("posthogCache")
      .withIndex("by_project_key", (q) =>
        q.eq("projectId", ctx.projectId).eq("key", POSTHOG_CACHE_KEYS.overview),
      )
      .first();
    const daily: DailyBehavior[] = [];
    if (cacheRow && cacheRow.json !== "") {
      try {
        const payload = JSON.parse(cacheRow.json) as OverviewPayload;
        for (const d of payload.daily ?? []) {
          daily.push({
            day: parisDay(d.ts),
            visitors: d.visitors,
            signups: d.signups,
            clients: d.subs,
          });
        }
      } catch {
        // cache illisible → aucune attribution (jours solo à compteurs null).
      }
    }

    const projectPubs = await loadProjectPublications(ctx, ctx.projectId);
    const viewsCache = newViewsCache(projectPubs);
    // Lectures PAR CRÉATRICE (assignations, paliers, victoires de défi, et ses
    // rows `payments` pour l'assiette gelée) : elles ne dépendent pas du mois,
    // donc une seule fois par créatrice pour TOUS ses mois — sans ça,
    // `computeLivePricingBreakdown` les relisait à chaque (créatrice, mois).
    // Cf CreatorPayrollSources.
    const inputsByCreator = new Map<
      string,
      { sources: CreatorPayrollSources } & SettledResolvers
    >();
    const inputsFor = async (creatorId: Id<"creators">) => {
      const cached = inputsByCreator.get(creatorId as string);
      if (cached) return cached;
      const [sources, { settledViewsOf, settledVideoBonusOf }] = await Promise.all([
        loadCreatorPayrollSources(
          ctx,
          ctx.projectId,
          creatorId,
          assignmentsOf.get(creatorId as string) ?? [],
        ),
        // ─── CE QUI EST DÉJÀ PAYÉ NE BOUGE PLUS ───────────────────────────────
        // Une vidéo dont le cycle est réglé coûte ce qu'on a versé, pas ce que
        // ses vues du jour vaudraient : la MÊME assiette gelée que la
        // Rentabilité et l'onglet Pays (cf convex/settledCyclesRead). Sans elle,
        // septembre 2026 coûtait ici 41,93 $ de plus pour Kelly, octobre
        // 46,51 $ de plus pour Juliette (prod du 2026-10-15) — des vues venues
        // après le versement, que personne ne paiera.
        loadSettledResolvers(
          ctx,
          ctx.projectId,
          creatorId,
          creatorMap.get(creatorId as string),
        ),
      ]);
      const loaded = { sources, settledViewsOf, settledVideoBonusOf };
      inputsByCreator.set(creatorId as string, loaded);
      return loaded;
    };
    // Coût : un breakdown par (créatrice, mois EUROPE/PARIS), mémoïsé — le moteur
    // est la SEULE source du chiffre (aucun recalcul ici).
    const breakdowns = new Map<string, PricingBreakdown>();
    const breakdownFor = async (
      creatorId: Id<"creators">,
      period: string,
    ): Promise<PricingBreakdown> => {
      const key = `${creatorId}:${period}`;
      const cached = breakdowns.get(key);
      if (cached) return cached;
      const { sources, settledViewsOf, settledVideoBonusOf } =
        await inputsFor(creatorId);
      const b = await computeLivePricingBreakdown(
        ctx,
        ctx.projectId,
        creatorId,
        period,
        new Set(),
        // Même clé de mois que le reste du hub (jours en Paris, revenu en Paris) :
        // sans ça, une vidéo publiée le 1er à 00:03 Paris met son coût dans le mois
        // précédent, sous une ligne dont les vues et le revenu sont, eux, du mois
        // courant. Aucun argent en jeu ici : ce breakdown ne sert QU'À afficher,
        // jamais à payer (le paiement passe par markCyclePaid → cycles J+30).
        monthKeyParis,
        viewsCache,
        sources,
        // Borne du seuil de vues du fixe — la même fin de mois Paris que la clé
        // ci-dessus, sinon la condition se jugerait sur une autre fenêtre que
        // celle qui range les vidéos.
        parisMonthEndMs(period),
        // Vidéo d'un cycle déjà réglé ⇒ l'assiette qu'on a payée, et le bonus
        // par vidéo qu'on lui a versé.
        settledViewsOf,
        settledVideoBonusOf,
        // Chaque coût dans la devise de paie du PROJET : une créatrice payée en
        // euros et une autre en dollars s'additionnent ici (cf convex/payCurrency).
        project ?? undefined,
      );
      breakdowns.set(key, b);
      return b;
    };
    // Le coût que la PAIE impute à chaque vidéo d'un (créatrice, mois) — la même
    // source que la carte Rentabilité et l'onglet Pays (cf videoCostsOfMonth),
    // AU CENTIME recollé sur le total du moteur (cf roundVideoCostsToCents) :
    // arrondies une à une, les vidéos de septembre 2026 faisaient 0,12 $ de
    // moins que la paie. Mémoïsé avec son breakdown : le recollement porte sur
    // le mois entier, il ne se refait pas vidéo par vidéo.
    const videoCosts = new Map<string, Map<string, VideoCost>>();
    const videoCostsFor = async (
      creatorId: Id<"creators">,
      period: string,
    ): Promise<Map<string, VideoCost>> => {
      const key = `${creatorId}:${period}`;
      const cached = videoCosts.get(key);
      if (cached) return cached;
      const costs = roundVideoCostsToCents(
        videoCostsOfMonth(await breakdownFor(creatorId, period)),
      );
      videoCosts.set(key, costs);
      return costs;
    };

    // ── Budget d'opérations Convex ────────────────────────────────────────────
    // Cette query ÉCHOUAIT en prod le 2026-09-06 (« too many system operations »),
    // et avec elle l'écran entier — toutes les cartes à « — ». Deux redondances
    // pures, aucune n'ayant d'effet sur un chiffre :
    //   1. chaque publication était lue DEUX fois par `ctx.db.get` — une fois dans
    //      assignmentViewsAndMetrics, une fois ici pour ses métadonnées. Un seul
    //      `collect` indexé par projet remplace les N lectures unitaires.
    //   2. les vues d'un assignment étaient calculées DEUX fois — pour sa ligne,
    //      puis à nouveau dans le breakdown de paie de sa (créatrice, mois). Le
    //      cache ci-dessous les partage sur toute la durée de la query.
    // Le coût croît avec le nombre de publications (~20/jour) : sans ça, l'écran
    // se recasse tout seul dans quelques jours.
    // Les publications déjà lues pour le cache de vues : les relire coûtait
    // 3,1 Mo de plus par appel sur Snytch (2026-11-20).
    const pubById = projectPubs;

    const rows: AttributionRow[] = [];
    for (const a of assignments) {
      const publishedAt = assignmentPublishedAt(a);
      const period = monthKeyParis(publishedAt);
      const views = await assignmentViewsAndMetrics(ctx, a, Date.now(), viewsCache);

      // Métadonnées des posts de la vidéo (langue/plateformes/nombre).
      const pubIds = [
        ...(a.targets ?? []).map((t) => t.publicationId),
        a.publicationId,
      ].filter((p): p is Id<"publications"> => p !== undefined);
      const seen = new Set<string>();
      const platforms: string[] = [];
      let langue: string | null = null;
      let postCount = 0;
      for (const pid of pubIds) {
        if (seen.has(pid)) continue;
        seen.add(pid);
        const pub = pubById.get(pid as string);
        if (!pub) continue;
        postCount += 1;
        if (!platforms.includes(pub.plateforme)) platforms.push(pub.plateforme);
        if (langue === null) langue = pub.langue;
      }

      // Coût réel de la vidéo : fixe/vidéo de son pricing + son CPM. Le « on sait
      // / on ne sait pas » est tranché par assignmentCostFromBreakdown (pure,
      // testée) : une vidéo retirée de la paie à la main coûte ZÉRO, elle n'est
      // pas de coût inconnu — la confondre avec le cas legacy éteignait trois
      // cartes de la Vue d'ensemble d'un coup.
      let cost: number | null = null;
      let promoCost: number | null = null;
      if (a.pricingSnapshot) {
        const video =
          (await videoCostsFor(a.creatorId, period)).get(a._id as string) ?? null;
        ({ cost, promoCost } = assignmentCostFromBreakdown({
          hasPricingSnapshot: true,
          video,
          hasPayablePost: views.hasPayablePost,
          payableViews: views.payableViews,
          promoPaidViews: views.bonusTierViews,
        }));
      }

      rows.push({
        assignmentId: a._id,
        creatorId: a.creatorId,
        creatorName:
          creatorMap.get(a.creatorId as string)?.name ??
          a.creatorNameSnapshot ??
          "—",
        formatName: a.formatId
          ? (formatMap.get(a.formatId as string) ?? null)
          : null,
        langue,
        platforms,
        postCount,
        publishedAt,
        day: parisDay(publishedAt),
        period,
        totalViews: views.totalViews,
        payableViews: views.payableViews,
        promoViews: views.promoViews,
        isWarmupOnly: !views.hasPayablePost,
        hasPromoPost: views.hasPromoPost,
        cost,
        promoCost,
      });
    }

    // Tri par vues PROMO décroissantes (performance promo) — l'attribution n'est
    // plus par ligne mais au jour solo.
    rows.sort((x, y) => y.promoViews - x.promoViews || y.publishedAt - x.publishedAt);

    // Jours solo + efficacité créatrice, sur les vidéos ayant AU MOINS un post
    // promo (même à 0 vue : la présence compte pour le « solo »).
    const promoVideos: PromoVideo[] = rows
      .filter((r) => r.hasPromoPost)
      .map((r) => ({
        day: r.day,
        creatorId: r.creatorId,
        creatorName: r.creatorName,
        promoViews: r.promoViews,
      }));
    const soloDays = computeSoloDays(promoVideos, daily);
    const creatorEfficiency = computeCreatorEfficiency(promoVideos);

    // ── Coûts créateurs (paie $) — deux cartes d'éco unitaire ────────────────
    // Le bonus paliers est CRÉATEUR-niveau (Σ des breakdowns mémoïsés). Décision
    // produit : un bonus débloqué est une DÉPENSE réelle, il ENTRE dans le coût
    // d'acquisition — réparti au prorata de la part de vues payables qui sont promo
    // (hypothèse assumée, affichée). Le coût COMPLET, lui, prend 100 % du bonus.
    let bonusTotal = 0;
    // Primes de DÉFI — comptées à part parce qu'elles ne se répartissent pas comme
    // un palier, mais comptées. Elles étaient jusqu'ici ABSENTES de toutes ces
    // cartes : ni du coût d'acquisition, ni du coût complet du moteur. Un défi
    // impose un barème à fixe NUL (cf chantier DÉFIS), donc la vidéo ne coûte rien
    // par le fixe/CPM — la prime EST le coût, et l'omettre rendait une opération
    // nominative littéralement gratuite à l'écran. Zéro victoire en prod le
    // 2026-09-06, donc aucun chiffre ne bouge aujourd'hui ; le trou se refermait
    // silencieusement au premier défi payé.
    let challengeTotal = 0;
    // Paliers et victoires du projet — lus ICI une seule fois : ils complètent
    // les breakdowns juste dessous, puis datent le bonus plus bas.
    const unlocksDuProjet = await ctx.db
      .query("bonusUnlocks")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    const victoiresDuProjet = await ctx.db
      .query("challengeWins")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    // Une prime peut être rattachée à un mois SANS publication de sa créatrice
    // (rollover d'une période payée, palier franchi par les vues tardives de
    // vidéos plus anciennes). Les breakdowns ne couvraient que les mois qui ont
    // des lignes : la prime sortait du total, donc du coût d'acquisition et du
    // RPM coût. Même règle que la Rentabilité (mois actifs ∪ attributionPeriod).
    // Mémoïsé : un mois déjà calculé ne coûte rien de plus.
    const createursDesLignes = new Set(rows.map((r) => r.creatorId as string));
    for (const p of [
      ...unlocksDuProjet.filter((u) => u.rewardType === "cash"),
      ...victoiresDuProjet.filter(
        (w) => w.cancelledAt === undefined && w.reward.type === "cash",
      ),
    ]) {
      if (createursDesLignes.has(p.creatorId as string)) {
        await breakdownFor(p.creatorId, p.attributionPeriod);
      }
    }
    for (const b of breakdowns.values()) {
      bonusTotal = round2(bonusTotal + b.bonusTierCashTotal);
      challengeTotal = round2(challengeTotal + b.challengeTotal);
    }
    const payableCost = rows.reduce((s, r) => s + (r.cost ?? 0), 0);
    const promoRows = rows.filter((r) => r.hasPromoPost);
    const promoNullCost = promoRows.some((r) => r.promoCost === null);
    // `promoCost` et non `cost` : sur une vidéo MIXTE (post promo + post warmup
    // RÉMUNÉRÉ), le CPM payé sur les vues de warmup ne doit pas entrer dans un
    // coût que l'on divise ensuite par les seules vues promo. Aucune vidéo mixte
    // en prod au 07/08/2026 (les 10 posts warmup rémunérés sont sur des vidéos
    // 100 % warmup, déjà hors promoRows) : le total est donc inchangé aujourd'hui,
    // et le reste si le cas apparaît.
    const promoFixeCpm = round2(promoRows.reduce((s, r) => s + (r.promoCost ?? 0), 0));
    // Part des vues PAYABLES qui sont PROMO (bornée [0,1]) — DIAGNOSTIC seulement,
    // ce n'est PLUS la clé de répartition du bonus (voir juste en dessous).
    const totalPayableViews = rows.reduce((s, r) => s + r.payableViews, 0);
    const totalPromoViews = rows.reduce((s, r) => s + r.promoViews, 0);
    const promoViewShare =
      totalPayableViews > 0
        ? Math.min(1, totalPromoViews / totalPayableViews)
        : 0;
    // Bonus promo = 100 % du bonus, plus aucun prorata. Depuis le 2026-08-07
    // (commit 2b7a1e6) le cumul qui débloque un palier ne compte QUE les vues
    // rémunérées ET promo (`bonusTierViews`) : une vue de warmup ne fait plus
    // avancer un palier, donc tout bonus débloqué l'a été par du promo et sa
    // totalité est un coût promo. Le prorata précédent (× promoViewShare ≈ 0,25 en
    // prod) sous-comptait le bonus d'environ 75 % dans le coût d'acquisition.
    //
    // AUCUN régime transitoire n'est nécessaire : vérifié sur l'export prod du
    // 2026-08-07, la table `bonusUnlocks` est VIDE (le resync rétroactif du même
    // jour a révoqué le seul palier existant) et les 10 paiements sont tous
    // `accruing`, lineItems vides — aucun bonus n'a donc jamais été débloqué, a
    // fortiori aucun sur des vues warmup. Rien à conserver sous l'ancienne clé.
    // Le bonus promo porte AUSSI les primes de défi : une victoire se gagne sur des
    // vidéos de promo, sa prime est donc un coût d'acquisition au même titre.
    const promoBonus = round2(bonusTotal + challengeTotal);

    // ── Bonus et primes DATÉS — pour que le coût d'acquisition soit fenêtrable ──
    // `bonusTotal`/`challengeTotal` sont des TOTAUX : sur une fenêtre de 7 jours,
    // ils feraient entrer au numérateur une dépense de juillet. Un total ne se
    // découpe pas, une série datée oui. Deux `collect` indexés par projet (1 ligne
    // en prod) — pas de lecture par créatrice : le budget d'opérations de cette
    // query vient d'être ramené sous la limite, on n'y remet rien de linéaire.
    const bonusByDay = new Map<string, number>();
    const addBonus = (at: number, amount: number) => {
      if (!(amount > 0)) return;
      const d = parisDay(at);
      bonusByDay.set(d, round2((bonusByDay.get(d) ?? 0) + amount));
    };
    for (const u of unlocksDuProjet) {
      // Ramené dans la devise du projet, comme les breakdowns ci-dessus.
      if (u.rewardType === "cash") {
        addBonus(u.unlockedAt, (u.montant ?? 0) * (payCurrencyFactor(u.currency, project) ?? 1));
      }
    }
    for (const w of victoiresDuProjet) {
      // Une victoire ANNULÉE n'est plus due : elle ne doit pas peser sur une
      // fenêtre alors qu'elle est déjà hors du total.
      if (w.cancelledAt !== undefined) continue;
      if (w.reward.type === "cash") {
        addBonus(w.wonAt, (w.reward.amount ?? 0) * (payCurrencyFactor(w.currency, project) ?? 1));
      }
    }
    const promoBonusByDay = [...bonusByDay.entries()]
      .map(([day, amount]) => ({ day, amount }))
      .sort((a, b) => (a.day < b.day ? -1 : 1));

    // Récompenses en NATURE déjà dues (iPhone, MacBook, voiture…) : une dépense
    // réelle, invisible jusqu'ici parce que `bonusTierCashTotal` ne somme que le
    // cash. Elles entrent dans le coût COMPLET du moteur et nulle part ailleurs —
    // ce n'est pas un coût par client. Sans coût réel renseigné, une récompense
    // est comptée comme MANQUANTE plutôt qu'à 0 (un 0 se lirait « gratuit »).
    // Les primes de DÉFI en nature s'ajoutent aux paliers en nature : même
    // nature de dépense (un objet qu'on doit livrer), même traitement. Les
    // séparer en deux compteurs ferait deux fois le même raisonnement, et le
    // coût complet doit être complet.
    const natureEntries = [
      ...(await natureRewardsDue(ctx, ctx.projectId)),
      ...(await challengeNatureRewardsDue(ctx, ctx.projectId)),
    ];
    const natureDue = round2(
      natureEntries.reduce(
        (s, n) => s + (n.coutReel ?? 0) * (payCurrencyFactor(n.currency, project) ?? 1),
        0,
      ),
    );
    const natureDueMissingCost = natureEntries.filter(
      (n) => n.coutReel === null,
    ).length;

    return {
      rows,
      soloDays,
      creators: creatorEfficiency,
      attributionAvailable: daily.length > 0,
      posthogConfigured: project?.posthog !== undefined,
      computedAt: cacheRow?.computedAt ?? null,
      payCurrency: project?.payCurrency ?? null,
      fxRateToRevenue: project?.fxRateToRevenue ?? null,
      costs: {
        total: round2(payableCost + bonusTotal + challengeTotal + natureDue),
        promo: promoNullCost ? null : promoFixeCpm,
        promoBonus: promoNullCost ? null : promoBonus,
        promoViewShare: Math.round(promoViewShare * 1000) / 1000,
        bonusTotal,
        challengeTotal,
        promoBonusByDay,
        natureDue,
        natureDueMissingCost,
      },
    };
}

// ─── Récompenses en nature (dû vs engagé) ────────────────────────────────────

/** Une ligne de la carte : un palier NATURE d'une grille, avec son état réel. */
export interface NatureRewardRow {
  seuilVues: number;
  libelle: string | null;
  /** Coût réel unitaire. null = non renseigné → tiret, jamais 0. */
  coutReel: number | null;
  /** Créatrices ayant DÉJÀ franchi ce palier (récompense due). */
  dueCount: number;
  /** Créatrices concernées par la grille et ne l'ayant PAS encore franchi. */
  engagedCount: number;
  /** Cumul de paliers de la créatrice la PLUS PROCHE, parmi les engagées. */
  closestCumul: number | null;
  closestCreatorName: string | null;
}

export interface NatureRewardsResult {
  /** Devise de la PAIE ($) — les coûts réels sont exprimés dedans. */
  payCurrency: string | null;
  rows: NatureRewardRow[];
  /** DÉPENSE : Σ des coûts réels des récompenses déjà dues. */
  dueTotal: number;
  /** Récompenses dues dont le coût réel manque (donc hors de `dueTotal`). */
  dueMissingCost: number;
  /** ENGAGEMENT, PAS une dépense : Σ des coûts réels des paliers pas encore franchis. */
  engagedTotal: number;
  /** Engagements dont le coût réel manque (donc hors de `engagedTotal`). */
  engagedMissingCost: number;
  /** Aucun palier nature dans aucune grille ⇒ la carte ne s'affiche pas. */
  hasNatureTiers: boolean;
  /** Aucun `coutReel` renseigné nulle part ⇒ l'UI explique quoi remplir et où. */
  anyCostConfigured: boolean;
}

/**
 * Récompenses en NATURE du projet, en séparant les deux natures de chiffre :
 *  - DÛ = palier franchi, l'objet est à livrer → c'est une DÉPENSE, et elle entre
 *    dans le coût complet du moteur (cf getAttribution.costs.natureDue) ;
 *  - ENGAGÉ = palier pas encore franchi → ce n'est PAS une dépense mais un
 *    engagement pris sur le volume. Il n'entre dans AUCUN coût, et la carte le
 *    dit : promettre une voiture à 100 M de vues doit être visible sans être
 *    compté comme dépensé.
 *
 * Les deux se lisent sur la grille EFFECTIVE de chaque créatrice (perso, sinon
 * défaut projet) — la même que celle qui pilote les déblocages, donc jamais un
 * palier affiché ici et non débloqué là-bas. Un engagement est compté PAR
 * CRÉATRICE : deux créatrices sur la même grille, c'est deux objets à prévoir.
 */
export const getNatureRewards = permissionQuery("business.read")({
  args: {},
  handler: async (ctx): Promise<NatureRewardsResult> => getNatureRewardsCore(ctx),
});

/** Le calcul de l'écran — appelé par la query ci-dessus ET par l'outil MCP `acquisition`. */
export async function getNatureRewardsCore(ctx: ProjectQueryCtx): Promise<NatureRewardsResult> {
    const project = await ctx.db.get(ctx.projectId);
    const payCurrency = project?.payCurrency ?? null;
    const creators = await ctx.db
      .query("creators")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();

    const due = await natureRewardsDue(ctx, ctx.projectId);
    const dueKey = (creatorId: string, seuil: number) => `${creatorId}:${seuil}`;
    const dueSet = new Set(due.map((d) => dueKey(d.creatorId as string, d.seuilVues)));

    // Regroupement par PALIER (seuil + libellé) : trois créatrices sur « iPhone 17
    // à 10 M » forment une ligne à trois engagements, pas trois lignes.
    const byTier = new Map<string, NatureRewardRow>();
    // UN cache de vues pour toute la boucle : `creatorCumulViews` relisait sinon,
    // créatrice après créatrice, les publications et le dernier relevé de fenêtre
    // de chaque assignation. C'est ce qui faisait échouer cette query en prod.
    const viewsCache = newViewsCache(
      await loadProjectPublications(ctx, ctx.projectId),
    );
    for (const creator of creators) {
      const eff = await effectiveBonusPricing(ctx, creator);
      if (!eff) continue;
      const natureTiers = eff.tiers.filter((t) => t.rewardType === "nature");
      if (natureTiers.length === 0) continue;
      const cumul = await creatorCumulViews(
        ctx,
        ctx.projectId,
        creator._id,
        viewsCache,
      );
      // Coût de la grille ramené dans la devise du PROJET : deux grilles dans
      // deux devises se regroupent sur une même ligne (cf convex/payCurrency).
      const facteur = payCurrencyFactor(eff.currency, project) ?? 1;
      for (const t of natureTiers) {
        const key = `${t.seuilVues}|${t.libelle ?? ""}`;
        const row: NatureRewardRow = byTier.get(key) ?? {
          seuilVues: t.seuilVues,
          libelle: t.libelle ?? null,
          coutReel:
            typeof t.coutReel === "number"
              ? Math.round(t.coutReel * facteur * 100) / 100
              : null,
          dueCount: 0,
          engagedCount: 0,
          closestCumul: null,
          closestCreatorName: null,
        };
        if (dueSet.has(dueKey(creator._id as string, t.seuilVues))) {
          row.dueCount += 1;
        } else {
          row.engagedCount += 1;
          // Créatrice la plus proche du seuil : la seule progression qui rende
          // l'engagement lisible (« la voiture est-elle une hypothèse lointaine ? »).
          if (row.closestCumul === null || cumul > row.closestCumul) {
            row.closestCumul = cumul;
            row.closestCreatorName = creator.name;
          }
        }
        byTier.set(key, row);
      }
    }

    const rows = [...byTier.values()].sort((a, b) => a.seuilVues - b.seuilVues);
    // Le DÛ se somme sur les unlocks RÉELS (coût FIGÉ au déblocage), pas sur la
    // grille courante : renégocier le prix ne réécrit pas ce qui est déjà dû.
    const dueTotal = round2(
      due.reduce(
        (s, d) => s + (d.coutReel ?? 0) * (payCurrencyFactor(d.currency, project) ?? 1),
        0,
      ),
    );
    const dueMissingCost = due.filter((d) => d.coutReel === null).length;
    const engagedTotal = round2(
      rows.reduce((s, r) => s + (r.coutReel ?? 0) * r.engagedCount, 0),
    );
    const engagedMissingCost = rows
      .filter((r) => r.coutReel === null)
      .reduce((s, r) => s + r.engagedCount, 0);

    return {
      payCurrency,
      rows,
      dueTotal,
      dueMissingCost,
      engagedTotal,
      engagedMissingCost,
      hasNatureTiers: rows.length > 0,
      anyCostConfigured:
        rows.some((r) => r.coutReel !== null) ||
        due.some((d) => d.coutReel !== null),
    };
}

// ─── Quatre compteurs de vues (A2) ───────────────────────────────────────────

export interface ViewCountersResult {
  /** Σ toutes vues (warmup incl.) — usage : affichage et suivi. */
  totales: number;
  /** Σ vues des posts rémunérés — usage : fixe + CPM. */
  payables: number;
  /** Σ vues des posts non-warmup (promo) — usage : taux de conversion. */
  promo: number;
  /** Σ vues rémunérées ET en promo — usage : cumul des paliers de bonus. */
  paliers: number;
  /** Libellé d'usage de chaque compteur (la carte DÉCLARE lequel elle lit). */
  usage: {
    totales: string;
    payables: string;
    promo: string;
    paliers: string;
  };
  /** Nb de publications comptées (transparence). */
  publications: number;
}

/**
 * Les QUATRE compteurs de vues du projet (règle A2) — chacun sa base, JAMAIS
 * additionnés entre eux. La définition de la promo a une source UNIQUE
 * (convex/viewCounters.isPromoPost) : le jour où `datePromoStart` remplace
 * « non-warmup », seule cette fonction change.
 */
export const getViewCounters = permissionQuery("business.read")({
  args: {},
  handler: async (ctx): Promise<ViewCountersResult> => getViewCountersCore(ctx),
});

/** Le calcul de l'écran — appelé par la query ci-dessus ET par l'outil MCP `acquisition`. */
export async function getViewCountersCore(ctx: ProjectQueryCtx): Promise<ViewCountersResult> {
    const pubs = await ctx.db
      .query("publications")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    const counters = computeViewCounters(
      pubs.map((p) => ({
        views: p.vuesLatest ?? 0,
        isWarmup: p.isWarmup === true,
        remunere: p.remunere,
      })),
    );
    return {
      totales: counters.totales,
      payables: counters.payables,
      promo: counters.promo,
      paliers: counters.paliers,
      usage: { ...VIEW_COUNTER_USAGE },
      publications: pubs.length,
    };
}

// ─── Revenus (Whop) ──────────────────────────────────────────────────────────

export interface RevenuePeriod {
  period: string;
  net: number;
  /** Net des membres dont c'est le PREMIER paiement (nouveau revenu, approx). */
  newNet: number;
  /** Net des membres déjà vus auparavant (récurrent). */
  returningNet: number;
  /** Net non rattachable à un membre (membershipId absent) — ni nouveau ni récurrent. */
  unattributedNet: number;
  members: number;
}

export interface PlanEconomics {
  planId: string;
  /** Libellé lisible de l'offre récupéré depuis Whop (/plans). null si non fourni → l'UI affiche le prix. */
  name: string | null;
  /** Cadence lisible (« semaine », « mois »…) si Whop la fournit. */
  interval: string | null;
  /** Prix affiché de l'offre (brut le plus fréquent) — l'ID Whop ne dit rien à personne. */
  price: number | null;
  /**
   * Devise du PRIX de l'offre (le symbole vient de la donnée, jamais du code).
   * ⚠️ PAS celle des montants nets ci-dessous, ramenés à la devise du revenu
   * (`RevenueBreakdown.currency`) : une offre en dinars a un net en euros.
   */
  currency: string | null;
  /** true = offre ACTIVE (au moins un paiement encaissé) ; false = offre HISTORIQUE. */
  active: boolean;
  members: number;
  /** Net cumulé, devise du revenu. null si non additionnable (A5). */
  netTotal: number | null;
  /** LTV RÉALISÉE = net cumulé / membres encaissés (pas de projection : sans signal de
   *  churn, une LTV prédictive serait inventée). Devise du revenu. */
  ltv: number | null;
  /** B3 — Net moyen par paiement, devise du revenu. null si aucun paiement encaissé. */
  netPerPayment: number | null;
  /** B3 — taux de frais du plan (brut − net)/brut, fraction 0–1. null si mixte/nul. */
  feeRate: number | null;
  /** B3 — Net par mois-membre actif (« net/mois/client »), devise du revenu. null si aucun. */
  netPerMemberMonth: number | null;
  /** Raison si le net n'est pas calculable (offre sans paiement encaissé). null sinon. */
  netReason: string | null;
}

/**
 * Un LITIGE (chargeback) EN COURS — argent À RISQUE, EXCLU du net (cf
 * whopNetContribution). Les frais de litige dépassent souvent l'abonnement et une
 * accumulation met en péril le compte marchand : c'est l'info la plus urgente de
 * l'écran Revenus. Le délai `dueAt` (needs_response_by côté Whop) est capital.
 */
export interface DisputeEntry {
  whopId: string;
  /** Pseudo Whop du client (si connu) pour retrouver le litige côté Whop. */
  memberName: string | null;
  /** Montant à risque (net settlé − remboursé), dans la devise du paiement. */
  amount: number;
  currency: string | null;
  /** Date du paiement contesté (ms). */
  paidAt: number;
  /** Échéance de réponse (needs_response_by, ms) — null si l'API ne l'a pas donnée. */
  dueAt: number | null;
  /** Motif du litige si fourni. */
  reason: string | null;
}

export interface RevenueBreakdown {
  configured: boolean;
  currency: string | null;
  /**
   * A5 — true = revenu multi-devise NON CONVERTIBLE : les totaux ne sont pas
   * additionnés. Faux dès que le taux du projet a pu les ramener à une seule
   * devise (cf conversions).
   */
  mixedCurrency: boolean;
  /** Devise convertie vers `currency` au taux du projet, ou null. */
  conversions: { from: string; rate: number }[];
  /**
   * TOUS les taux du projet (paie comprise), appliqués ou non : de quoi convertir
   * ailleurs qu'ici (achats du test A/B) sans redemander le projet.
   */
  fxRates: { from: string; rate: number }[];
  /** Devises PRÉSENTES (tout statut) — cf whopRevenue.currenciesPresent. */
  currenciesPresent: string[];
  /** Plusieurs devises en base, même si une seule encaissée. Ne zéroïse rien. */
  mixedCurrencyPresent: boolean;
  /** A5 — taux de frais effectif (brut − TVA − net) / brut, fraction 0–1. null si mixte. */
  feeRate: number | null;
  /**
   * Part de TVA prélevée et reversée par Whop, TVA / brut, fraction 0–1. null
   * s'il n'y en a pas (ou devises mixtes) : l'écran ne parle alors que des frais.
   */
  taxRate: number | null;
  periods: RevenuePeriod[];
  plans: PlanEconomics[];
  /** Revenu net par jour Europe/Paris — colonne « Détail par jour » (Vue d'ensemble). */
  dailyNet: { day: string; net: number }[];
  /**
   * Le même net par jour, VENTILÉ par origine du paiement (billing_reason) :
   * 1er paiement d'abonnement, renouvellement, ou inconnue (import antérieur à
   * la capture). Σ des trois = `dailyNet` du jour. Sert la barre du revenu net
   * de la Vue d'ensemble : sans elle, rien ne dit que les deux tiers du revenu
   * d'une semaine viennent de clients acquis des mois plus tôt.
   */
  dailyNetByOrigin: { day: string; newNet: number; renewalNet: number; unknownNet: number }[];
  /** Montant total remboursé (déjà DÉDUIT du net). */
  refunded: number;
  /** Nombre de remboursements. */
  refundCount: number;
  /** Montant total des litiges EN COURS (À RISQUE), déjà EXCLU du net. */
  disputedTotal: number;
  /** Litiges en cours, du délai le plus court au plus long (le plus urgent d'abord). */
  disputes: DisputeEntry[];
  /** Revenu net moyen par membre et par mois actif (dénominateur du payback). Devise du revenu. */
  monthlyArpu: number | null;
  /** LTV réalisée toutes offres confondues. Devise du revenu. */
  ltv: number | null;
  /**
   * false — le churn n'est PAS dérivable de whopPayments (aucun cycle de vie
   * d'abonnement, aucune annulation, aucun intervalle de plan). Les cartes de
   * churn attendent les events PostHog `subscription_cancelled`.
   */
  churnAvailable: boolean;
  /** A4 — memberships internes exclus du revenu (compteur visible). */
  internalExcludedMembers: number;
  /** Journal des changements d'offre (horodaté, plus récent d'abord) — cohortes comparables. */
  offerChanges: { at: number; title: string; detail: string | null }[];
  /**
   * REVENU PAR BRAS du test A/B (cf convex/abRevenue) — montants dans la devise
   * du revenu, `null` si non additionnables.
   */
  abRevenue: AbRevenue;
}

/**
 * REVENU PAR BRAS du test A/B — le numérateur de « net par assigné ».
 *
 * `acquisition` (ms, bornes INCLUSES, cf windowToMs) : ne garde que les
 * abonnements créés dans la période. Sans elle, tout le test. Le DÉNOMINATEUR
 * (les assignés) suit la période choisie à l'écran ; le numérateur doit porter
 * sur la même population, sinon « net par assigné » divise le revenu du test
 * entier par les assignés d'une semaine.
 */
async function abRevenueCore(
  ctx: ProjectQueryCtx,
  payments: Awaited<ReturnType<typeof collectProjectWhopPayments>>["payments"],
  internalCfg: Awaited<ReturnType<typeof collectProjectWhopPayments>>["cfg"],
  acquisition: { from: number; to: number } | null,
  fx: WhopFx | null,
): Promise<AbRevenue> {
  // Voie PRIMAIRE : metadata.abVariant du membership Whop (posée au checkout,
  // insensible au dénouement du paiement). Voie de REPLI : distinctId →
  // personne PostHog. Une DIVERGENCE entre les deux est SIGNALÉE plutôt que
  // tranchée en silence : un rattachement faux est pire qu'un rattachement absent.
  // Fenêtre restreinte au TEST : les abonnements antérieurs n'ont pas de bras
  // parce que le test n'existait pas — les ranger en « inconnu » serait faux.
  const abMemberships = await ctx.db
    .query("whopMemberships")
    .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
    .collect();
  // Repli : table distinct_id → bras, lue dans le cache PostHog.
  const armsRow = await ctx.db
    .query("posthogCache")
    .withIndex("by_project_key", (q) =>
      q.eq("projectId", ctx.projectId).eq("key", POSTHOG_CACHE_KEYS.abPersonArms),
    )
    .first();
  let armsPayload: AbPersonArmsPayload = { rows: [] };
  if (armsRow && armsRow.json !== "") {
    try {
      armsPayload = JSON.parse(armsRow.json) as AbPersonArmsPayload;
    } catch {
      armsPayload = { rows: [] };
    }
  }
  const personArms = new Map(
    armsPayload.rows.map((r) => [r.distinctId, r.variant] as const),
  );
  // Une table tronquée laisse des abonnements sans bras SANS erreur : on le
  // porte jusqu'à l'écran (cf AB_LOOKUP_LIMIT).
  let lookupTruncated = armsPayload.truncated === true;
  // Garde anti-flipper EXPLICITE (test positif). Sans elle, la seule
  // matérialisation de la garde était l'ABSENCE de la ligne ci-dessus : elle
  // ne mordait donc que sur le repli, et `abVariant ?? repli` la
  // court-circuitait dès qu'une metadata Whop existait.
  const flippersRow = await ctx.db
    .query("posthogCache")
    .withIndex("by_project_key", (q) =>
      q.eq("projectId", ctx.projectId).eq("key", POSTHOG_CACHE_KEYS.abFlippers),
    )
    .first();
  let flipperDistinctIds = new Set<string>();
  // Bras que la RÈGLE FLIPPER donne aux personnes à bras instable qu'elle sait
  // rattacher (cf abAttribution.attributeFlipper) — la même décision que les
  // colonnes PostHog, au niveau personne. Absent d'un cache d'avant le
  // 24/10/2026 : `undefined`, donc tous les flippers restent écartés.
  let flipperArms: Map<string, string> | undefined;
  if (flippersRow && flippersRow.json !== "") {
    try {
      const payload = JSON.parse(flippersRow.json) as AbFlippersPayload;
      flipperDistinctIds = new Set(payload.distinctIds);
      if (payload.truncated === true) lookupTruncated = true;
      if (Array.isArray(payload.resolved)) {
        flipperArms = new Map(payload.resolved.map((r) => [r.distinctId, r.variant] as const));
      }
    } catch {
      flipperDistinctIds = new Set();
      flipperArms = undefined;
    }
  }
  const armLookup: ArmLookup = { personArms, flipperDistinctIds, flipperArms };
  // Début du test = celui du CACHE POSTHOG (1re émission d'experiment_variant),
  // la même borne que le tableau par bras. Le déduire du 1er membership portant
  // un abVariant datait le test de sa 1re VENTE : tout abonnement conclu entre
  // le lancement et cette vente tombait « hors fenêtre » et perdait son revenu.
  // Repli sur les memberships tant que le cache PostHog n'a pas tourné.
  const abArmsRow = await ctx.db
    .query("posthogCache")
    .withIndex("by_project_key", (q) =>
      q.eq("projectId", ctx.projectId).eq("key", POSTHOG_CACHE_KEYS.abArms),
    )
    .first();
  let abArmsStartMs: number | null = null;
  if (abArmsRow && abArmsRow.json !== "") {
    try {
      abArmsStartMs = (JSON.parse(abArmsRow.json) as AbArmsPayload).startMs;
    } catch {
      abArmsStartMs = null;
    }
  }
  const abStartMs =
    abArmsStartMs ??
    abMemberships.reduce<number | null>(
      (min, m) =>
        m.abVariant ? (min === null || m.createdAt < min ? m.createdAt : min) : min,
      null,
    );
  return abRevenueOf({
    payments,
    memberships: abMemberships,
    lookup: armLookup,
    startMs: abStartMs,
    acquisition,
    internalCfg,
    fx,
    nowMs: Date.now(),
    lookupTruncated,
  });
}

/**
 * Revenu par bras des abonnements ACQUIS dans une période — ce que l'onglet
 * Offres & tests (et l'outil MCP `offres`) divisent par les assignés de CETTE
 * période. Même calcul que `getRevenueBreakdown`, borné.
 */
export const getAbRevenueForPeriod = permissionQuery("business.read")({
  args: { from: v.number(), to: v.number() },
  handler: async (ctx, args) => getAbRevenueForPeriodCore(ctx, args),
});

/** Le calcul de l'écran — appelé par la query ci-dessus ET par l'outil MCP `offres`. */
export async function getAbRevenueForPeriodCore(
  ctx: ProjectQueryCtx,
  { from, to }: { from: number; to: number },
): Promise<AbRevenue | null> {
  const project = await ctx.db.get(ctx.projectId);
  if (!project?.whop) return null;
  const { payments, cfg } = await collectProjectWhopPayments(ctx, ctx.projectId, project.slug);
  return abRevenueCore(ctx, payments, cfg, { from, to }, projectFx(project));
}

/**
 * Décomposition du revenu à partir du NET Whop DÉJÀ INGÉRÉ (aucune nouvelle
 * source). Le partage nouveau/récurrent s'appuie sur le premier paiement observé
 * par `membershipId` — approximation assumée et bornée à l'historique importé.
 */
export const getRevenueBreakdown = permissionQuery("business.read")({
  args: {},
  handler: (ctx) => getRevenueBreakdownCore(ctx),
});

/**
 * Le calcul de l'écran — appelé par la query ci-dessus ET par l'outil MCP
 * `revenus` (convex/mcpTools.ts), sous le même bloc `business.read`.
 */
export async function getRevenueBreakdownCore(
  ctx: ProjectQueryCtx,
): Promise<RevenueBreakdown> {
    const project = await ctx.db.get(ctx.projectId);
    // Journal des changements d'offre — toujours renvoyé (Whop-indépendant).
    const offerChanges = (
      await ctx.db
        .query("offerChanges")
        .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
        .collect()
    )
      .sort((a, b) => b.at - a.at)
      .map((o) => ({ at: o.at, title: o.title, detail: o.detail ?? null }));
    if (!project?.whop) {
      return {
        configured: false,
        currency: null,
        mixedCurrency: false,
        conversions: [],
        fxRates: [],
        currenciesPresent: [],
        mixedCurrencyPresent: false,
        feeRate: null,
        taxRate: null,
        periods: [],
        plans: [],
        dailyNet: [],
        dailyNetByOrigin: [],
        refunded: 0,
        refundCount: 0,
        disputedTotal: 0,
        disputes: [],
        monthlyArpu: null,
        ltv: null,
        churnAvailable: false,
        internalExcludedMembers: 0,
        offerChanges,
        abRevenue: EMPTY_AB_REVENUE,
      };
    }

    // A4 — écarte les abonnements internes (par membershipId, cf internalAccounts)
    // AVANT toute agrégation ; on en tient le compte pour l'afficher. Le filtre
    // passe par le point de passage unique (convex/whopPaymentsAccess).
    const {
      payments,
      internalMemberIds: internalMembers,
      cfg: internalCfg,
    } = await collectProjectWhopPayments(ctx, ctx.projectId, project.slug);

    // Premier paiement ENCAISSÉ par membre → sépare nouveau vs récurrent.
    const firstSeen = new Map<string, number>();
    for (const p of payments) {
      if (!p.membershipId || whopNetContribution(p) <= 0) continue;
      const prev = firstSeen.get(p.membershipId);
      if (prev === undefined || p.paidAt < prev) {
        firstSeen.set(p.membershipId, p.paidAt);
      }
    }

    const byPeriod = new Map<string, Doc<"whopPayments">[]>();
    for (const p of payments) {
      const k = monthKeyParis(p.paidAt);
      const list = byPeriod.get(k) ?? [];
      list.push(p);
      byPeriod.set(k, list);
    }

    // Le taux du projet : il rend le total BI-DEVISE additionnable. Sans lui,
    // TOUS les montants de cet écran retombent à zéro — c'est ce qui s'est
    // produit en prod le 06/09, revenu, marge et RPM compris.
    const fx = projectFx(project);

    const periods: RevenuePeriod[] = [...byPeriod.entries()]
      .map(([period, list]) => {
        // Le résumé du MOIS, calculé une fois : il porte la conversion, donc la
        // devise dans laquelle les trois sous-totaux ci-dessous sont exprimés.
        // Les sommer en net BRUT pendant que `net` est converti aurait fait un
        // mois dont les parts ne font pas le tout.
        const sPeriod = summarizeWhopRevenue(list, fx);
        let newNet = 0;
        let returningNet = 0;
        let unattributedNet = 0;
        const members = new Set<string>();
        for (const p of list) {
          // Encaissé ou non : décidé sur le net BRUT — 0,50 RSD converti
          // s'arrondit à 0,00 € mais a bien été encaissé.
          if (whopNetContribution(p) <= 0) continue;
          const net = whopNetInSummaryCurrency(p, sPeriod);
          if (!p.membershipId) {
            unattributedNet += net;
            continue;
          }
          members.add(p.membershipId);
          if (firstSeen.get(p.membershipId) === p.paidAt) newNet += net;
          else returningNet += net;
        }
        const round2 = (n: number) => Math.round(n * 100) / 100;
        return {
          period,
          net: sPeriod.net,
          newNet: round2(newNet),
          returningNet: round2(returningNet),
          unattributedNet: round2(unattributedNet),
          members: members.size,
        };
      })
      .sort((a, b) => (a.period < b.period ? 1 : -1));

    // Le taux du projet rend le total BI-DEVISE additionnable (cf projectFx).
    // Sans lui, tous les montants de cet écran retombent à zéro. C'est aussi le
    // RÉFÉRENTIEL des agrégats ci-dessous qui somment les paiements un par un.
    const summary = summarizeWhopRevenue(payments, fx);

    // LTV réalisée, revenu mensuel par client et net par offre : chaque net
    // ramené à la devise du revenu (cf convex/planEconomics — Snytch additionnait
    // des dinars à des euros jusqu'au 08/10/2026).
    const economics = membershipEconomicsOf(payments, summary);

    // Éco par offre : frais (brut − net) par plan, via le même moteur
    // devise-sûr (C6) sur le sous-ensemble de paiements du plan.
    const paymentsByPlan = new Map<string, typeof payments>();
    for (const p of payments) {
      const k = p.planId ?? NO_PLAN_ID;
      const list = paymentsByPlan.get(k) ?? [];
      list.push(p);
      paymentsByPlan.set(k, list);
    }
    // Libellés d'offres Whop (point 3) — récupérés au cron whopSync. Absents ⇒
    // l'UI retombe sur le prix (dérivé des paiements). Aucune fabrication.
    const planLabels = new Map(
      (
        await ctx.db
          .query("whopPlans")
          .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
          .collect()
      ).map((p) => [p.planId, p]),
    );

    const round2 = (n: number) => Math.round(n * 100) / 100;
    const plans: PlanEconomics[] = [...economics.plans.entries()]
      .map(([planId, x]) => {
        const list = paymentsByPlan.get(planId) ?? [];
        const s = summarizeWhopRevenue(list, fx);
        const { price, currency } = modalPrice(list);
        const active = s.paymentCount > 0;
        const label = planLabels.get(planId);
        return {
          planId,
          name: label?.name ?? null,
          interval: label?.interval ?? null,
          // Prix : celui des paiements (fiable) en priorité, sinon celui de /plans.
          price: price ?? label?.price ?? null,
          currency: currency ?? label?.currency ?? null,
          active,
          members: x.members,
          // Devise du revenu, null si non additionnable — comme le total.
          netTotal: x.netTotal,
          ltv: x.ltv,
          netPerPayment: x.netPerPayment,
          feeRate: s.feeRate,
          netPerMemberMonth: x.netPerMemberMonth,
          // Un net non calculable a une CAUSE affichée (offre historique sans
          // encaissement) plutôt qu'un tiret muet.
          netReason: active
            ? null
            : "Aucun paiement encaissé sur cette offre, seulement des tentatives échouées. Le net n'est pas calculable.",
        };
      })
      // Offres actives d'abord (par net décroissant), offres historiques ensuite.
      .sort(
        (a, b) =>
          Number(b.active) - Number(a.active) ||
          (b.netTotal ?? 0) - (a.netTotal ?? 0),
      );

    // Revenu net par JOUR Europe/Paris (colonne « Détail par jour »). En multi-
    // devise NON convertible on ne somme pas : série vide (tiret à l'écran).
    // Convertible, on somme les nets RAMENÉS à la devise d'affichage — sommer
    // les nets bruts additionnerait des dollars à des euros.
    const netByDay = new Map<string, number>();
    // Même boucle, même filtre : la ventilation ne peut pas diverger du total.
    const originByDay = new Map<string, { newNet: number; renewalNet: number; unknownNet: number }>();
    if (!summary.mixedCurrency) {
      for (const p of payments) {
        const net = whopNetInSummaryCurrency(p, summary);
        if (net <= 0) continue;
        const day = parisDay(p.paidAt);
        netByDay.set(day, round2((netByDay.get(day) ?? 0) + net));
        const o = originByDay.get(day) ?? { newNet: 0, renewalNet: 0, unknownNet: 0 };
        const origine = whopBillingOrigin(p.billingReason);
        if (origine === "new") o.newNet = round2(o.newNet + net);
        else if (origine === "renewal") o.renewalNet = round2(o.renewalNet + net);
        else o.unknownNet = round2(o.unknownNet + net);
        originByDay.set(day, o);
      }
    }
    const dailyNet = [...netByDay.entries()]
      .map(([day, net]) => ({ day, net }))
      .sort((a, b) => (a.day < b.day ? -1 : 1));
    const dailyNetByOrigin = [...originByDay.entries()]
      .map(([day, o]) => ({
        day,
        newNet: o.newNet,
        renewalNet: o.renewalNet,
        unknownNet: o.unknownNet,
      }))
      .sort((a, b) => (a.day < b.day ? -1 : 1));

    // Litiges (chargebacks) EN COURS — argent À RISQUE, déjà EXCLU du net. Le plus
    // URGENT d'abord (échéance de réponse la plus proche ; sans échéance en dernier).
    const disputes: DisputeEntry[] = payments
      .filter((p) => p.status === "disputed")
      .map((p) => ({
        whopId: p.whopId,
        memberName: p.memberName ?? null,
        amount: round2(Math.max(0, p.netAmount - Math.max(0, p.refundedAmount))),
        currency: p.currency ?? null,
        paidAt: p.paidAt,
        dueAt: p.disputeDueAt ?? null,
        reason: p.disputeReason ?? null,
      }))
      .sort((a, b) => {
        if (a.dueAt !== null && b.dueAt !== null) return a.dueAt - b.dueAt;
        if (a.dueAt !== null) return -1; // une échéance connue passe devant
        if (b.dueAt !== null) return 1;
        return b.paidAt - a.paidAt;
      });

    const abRevenue = await abRevenueCore(ctx, payments, internalCfg, null, fx);

    return {
      configured: true,
      currency: summary.currency,
      mixedCurrency: summary.mixedCurrency,
      // Ramené à une seule devise au taux du projet : l'écran DOIT le dire.
      conversions: summary.conversions,
      fxRates: [...(projectFx(project) ?? [])],
      currenciesPresent: summary.currenciesPresent,
      mixedCurrencyPresent: summary.mixedCurrencyPresent,
      feeRate: summary.feeRate,
      taxRate:
        summary.gross > 0 && summary.tax > 0
          ? Math.round((summary.tax / summary.gross) * 10000) / 10000
          : null,
      periods,
      plans,
      dailyNet,
      dailyNetByOrigin,
      refunded: summary.refunded,
      refundCount: summary.refundCount,
      disputedTotal: summary.disputed,
      disputes,
      monthlyArpu: economics.monthlyArpu,
      ltv: economics.ltv,
      churnAvailable: false,
      internalExcludedMembers: internalMembers.size,
      offerChanges,
      abRevenue,
    };
}

/**
 * Ajoute une entrée au journal des changements d'offre (interne, `convex run`).
 * Horodaté : sans lui, deux cohortes ne sont pas comparables.
 *   npx convex run analyticsHub:addOfferChange '{"slug":"snytch","at":1785...,"title":"…","detail":"…"}' --prod
 */
export const addOfferChange = internalMutation({
  args: {
    slug: v.string(),
    at: v.number(),
    title: v.string(),
    detail: v.optional(v.string()),
  },
  handler: async (ctx, { slug, at, title, detail }): Promise<{ added: boolean }> => {
    const project = await ctx.db
      .query("projects")
      .withIndex("by_slug", (q) => q.eq("slug", slug))
      .first();
    if (!project) return { added: false };
    await ctx.db.insert("offerChanges", {
      projectId: project._id,
      at,
      title,
      detail,
      createdAt: Date.now(),
    });
    return { added: true };
  },
});

/**
 * Seed IDEMPOTENT des trois changements simultanés du 27/07 chez Snytch : plan
 * gratuit (16h05), nouvelle offre 4,99 € (16h45), webhook de paiement en panne.
 * Exactement l'usage prévu du journal (une bascule d'offre contamine la compa).
 *   npx convex run analyticsHub:seedSnytchOfferChanges '{}' --prod
 */
export const seedSnytchOfferChanges = internalMutation({
  args: {},
  handler: async (ctx): Promise<{ inserted: number }> => {
    const project = await ctx.db
      .query("projects")
      .withIndex("by_slug", (q) => q.eq("slug", "snytch"))
      .first();
    if (!project) return { inserted: 0 };
    const existing = await ctx.db
      .query("offerChanges")
      .withIndex("by_project", (q) => q.eq("projectId", project._id))
      .collect();
    const have = new Set(existing.map((o) => o.title));
    const SEED = [
      {
        at: Date.UTC(2026, 6, 27, 14, 5, 0), // 16h05 Paris
        title: "Plan gratuit lancé",
        detail: "Le plan gratuit (1 cible) devient disponible.",
      },
      {
        at: Date.UTC(2026, 6, 27, 14, 45, 0), // 16h45 Paris
        title: "Nouvelle offre 4,99 €/semaine",
        detail:
          "Bascule du bundle 7,99 € vers 4,99 €/semaine. Périodes successives, aucun recouvrement : dernier 7,99 € à 15h16, premier 4,99 € à 16h45.",
      },
      {
        at: Date.UTC(2026, 6, 27, 0, 0, 0),
        title: "Webhook de paiement en panne",
        detail:
          "Aucun paiement n'accordait l'accès automatiquement jusqu'à la réparation du 28/07 au soir.",
      },
    ];
    let inserted = 0;
    for (const s of SEED) {
      if (have.has(s.title)) continue;
      await ctx.db.insert("offerChanges", {
        projectId: project._id,
        ...s,
        createdAt: Date.now(),
      });
      inserted += 1;
    }
    return { inserted };
  },
});

// ─── Churn / rétention (état des memberships Whop = fait foi) ─────────────────

/** Entrée de churn — structurellement compatible avec lib/churn.MembershipInput. */
interface MembershipEntry {
  membershipId: string;
  planId: string | null;
  status: string;
  valid: boolean | null;
  accessEndsAt: number | null;
  canceledAt: number | null;
  firstPaidAt: number | null;
  paidCount: number;
  intervalDays: number | null;
}


/**
 * Données de CHURN par projet : assemble l'état des memberships Whop (qui fait foi)
 * avec les paiements (première date + nombre, pour le délai et le renouvellement) et
 * la cadence des offres. Le CALCUL (résilié vs expiré, taux, délais) est fait CÔTÉ
 * CLIENT par lib/churn.computeChurn (module pur, pas de réplique convex) : ici on ne
 * réunit que les entrées. Comptes internes exclus (A4).
 */
/**
 * RENOUVELLEMENTS — la métrique qui décide si le moteur est viable. Un client
 * acquis à un coût donné ne l'est que s'il rapporte plus que ça sur sa durée de
 * vie ; tant qu'aucun renouvellement n'était observé, la question restait ouverte.
 * Source : Whop SEUL (billing_reason + état des abonnements) — PostHog ne sait
 * rien des échéances.
 */
export interface RenewalsPayload {
  /** Revenu par jour Europe/Paris, séparé nouveau / renouvellement, avec cumuls. */
  days: {
    day: string;
    newNet: number;
    renewalNet: number;
    unknownNet: number;
    newCount: number;
    renewalCount: number;
    unknownCount: number;
    cumulativeNewNet: number;
    cumulativeRenewalNet: number;
  }[];
  newNet: number;
  renewalNet: number;
  unknownNet: number;
  newCount: number;
  renewalCount: number;
  /** Part du revenu venant du renouvellement (fraction 0–1). null si rien de classé. */
  renewalShare: number | null;
  /**
   * Paiements dont l'origine est INCONNUE : importés avant la capture de
   * `billing_reason`. Ni acquisition ni rétention — affiché pour éviter de lire
   * une part de rétention faussement basse.
   */
  unknownPayments: number;
  /** Renouvellements par offre (libellé joint côté client via planLabels). */
  byPlan: { planId: string; renewalCount: number; renewalNet: number; members: number }[];
  /** Issues des échéances : renouvelée / échouée / EN ATTENTE / pas encore due. */
  due: { renewed: number; failed: number; pending: number; notYetDue: number };
  renewalRateResolved: number | null;
  renewalRateWorstCase: number | null;
  resolvedDueCount: number;
  averageCycles: number | null;
  cycleDistribution: { cycles: number; members: number }[];
  netPerPayment: number | null;
  netTotal: number;
  revenueToDatePerClient: number | null;
  /** Dénominateur RÉEL du ratio : clients au net sécurisé (litiges exclus). */
  securedMembers: number;
  /** Clients dont tout l'argent est en litige — hors ratio, affichés à part. */
  atRiskOnlyMembers: number;
  /** Devises des paiements sécurisés : >1 ⇒ aucun ratio n'est calculable (A5). */
  securedCurrencies: string[];
  projectedPerClientResolved: number | null;
  projectedPerClientWorstCase: number | null;
  cohorts: {
    week: string;
    clients: number;
    cycles: number;
    net: number;
    netPerClient: number;
    /** Cycles comptés mais à 0 au net (litige en cours / remboursement). */
    cyclesWithoutNet: number;
  }[];
  matureShare: number | null;
  payingMembers: number;
  pendingRenewalAmount: number;
  /** Issues de renouvellement PAR OFFRE — révèle un problème de pricing. */
  byPlanOutcome: {
    planId: string;
    renewed: number;
    pending: number;
    failed: number;
    rateResolved: number | null;
    rateWorstCase: number | null;
    topFailureCause: string | null;
    pendingAmount: number;
  }[];
  /** Causes d'échec de renouvellement telles que Whop les formule. */
  failureCauses: { cause: string; count: number }[];
}

export const getChurn = permissionQuery("business.read")({
  args: {
    /**
     * COHORTE D'ACQUISITION, en jours Europe/Paris inclusifs. Absente = toute
     * la profondeur.
     *
     * ⚠️ LA RÉTENTION NE SE FENÊTRE PAS COMME UNE CONVERSION. Filtrer sur
     * l'ACTIVITÉ de la période donnerait des cartes qui ne parlent pas de la
     * même population : « taux de renouvellement » regarderait les échéances
     * tombées dedans, « revenu par client » un cumul depuis toujours, et le
     * délai avant résiliation des gens acquis n'importe quand. On retient donc
     * les CLIENTS ACQUIS dans la période, avec tout ce qui leur est arrivé
     * depuis : une seule population, une seule question — « comment se
     * comportent les clients gagnés à ce moment-là ? »
     */
    from: v.optional(v.string()),
    to: v.optional(v.string()),
  },
  handler: (ctx, args) => getChurnCore(ctx, args),
});

/** Le calcul de l'onglet Rétention — appelé par la query ci-dessus ET par l'outil MCP `retention`. */
export async function getChurnCore(
  ctx: ProjectQueryCtx,
  { from, to }: { from?: string; to?: string },
) {
    const project = await ctx.db.get(ctx.projectId);
    if (!project?.whop) {
      return {
        configured: false as const,
        computedAt: null as number | null,
        currency: null as string | null,
        netPerPayment: null as number | null,
        memberships: [] as MembershipEntry[],
        planLabels: [] as { planId: string; name: string | null }[],
        renewals: null as RenewalsPayload | null,
        conversions: [] as WhopConversion[],
        cohortFrom: null as string | null,
        cohortTo: null as string | null,
        cohortSize: null as number | null,
      };
    }
    const [members, collected, plans] = await Promise.all([
      ctx.db
        .query("whopMemberships")
        .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
        .collect(),
      collectProjectWhopPayments(ctx, ctx.projectId, project.slug),
      ctx.db
        .query("whopPlans")
        .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
        .collect(),
    ]);
    // A4 via le point de passage unique : `payments` est déjà purgé des internes.
    const { payments, cfg: internalCfg } = collected;

    // Premier paiement encaissé + nombre, par membership (internes exclus).
    const payAgg = new Map<string, { first: number; count: number }>();
    for (const p of payments) {
      if (!p.membershipId || isInternalWhopMembership(p.membershipId, internalCfg)) {
        continue;
      }
      if (whopCollectedAmount(p) <= 0) continue; // client ayant payé (litige inclus)
      const cur = payAgg.get(p.membershipId) ?? { first: p.paidAt, count: 0 };
      cur.first = Math.min(cur.first, p.paidAt);
      cur.count += 1;
      payAgg.set(p.membershipId, cur);
    }

    // ─── Cohorte d'acquisition ─────────────────────────────────────────────
    // Un abonnement appartient à la cohorte si son PREMIER encaissement tombe
    // dans la fenêtre. Les paiements retenus sont ensuite TOUS les siens, y
    // compris postérieurs à la fenêtre : c'est le propre d'une cohorte, on suit
    // les gens dans le temps. Borner aussi les paiements ferait disparaître les
    // renouvellements — donc précisément ce que cet onglet mesure.
    const cohorte =
      from !== undefined && to !== undefined
        ? new Set(
            [...payAgg.entries()]
              .filter(([, a]) => {
                const j = parisDay(a.first);
                return j >= from && j <= to;
              })
              .map(([id]) => id),
          )
        : null;
    const dansCohorte = (membershipId: string | null | undefined): boolean =>
      cohorte === null || (!!membershipId && cohorte.has(membershipId));

    const intervalByPlan = new Map(
      plans.map((pl) => [pl.planId, intervalToDays(pl.interval ?? null)]),
    );

    const memberships: MembershipEntry[] = members
      .filter((m) => !isInternalWhopMembership(m.whopMembershipId, internalCfg))
      .filter((m) => dansCohorte(m.whopMembershipId))
      .map((m) => {
        const pa = payAgg.get(m.whopMembershipId);
        return {
          membershipId: m.whopMembershipId,
          planId: m.planId ?? null,
          status: m.status,
          valid: m.valid ?? null,
          accessEndsAt: m.accessEndsAt ?? null,
          canceledAt: m.canceledAt ?? null,
          firstPaidAt: pa?.first ?? null,
          paidCount: pa?.count ?? 0,
          intervalDays: m.planId ? (intervalByPlan.get(m.planId) ?? null) : null,
        };
      });

    const nonInternalPayments = payments.filter(
      (p) =>
        !isInternalWhopMembership(p.membershipId, internalCfg) &&
        dansCohorte(p.membershipId),
    );
    const summary = summarizeWhopRevenue(nonInternalPayments, projectFx(project));
    // En multi-devise, summarizeWhopRevenue met `net` à 0 mais garde
    // `paymentCount` à sa vraie valeur (un compte est sans dimension) : la
    // division rendait « 0,00 € », un montant plausible et faux, là où la
    // grandeur n'est simplement pas calculable. On s'abstient.
    const netPerPayment =
      summary.mixedCurrency || summary.paymentCount === 0
        ? null
        : round2(summary.net / summary.paymentCount);
    const computedAt =
      members.length > 0 ? Math.max(...members.map((m) => m.updatedAt)) : null;

    // ─── Renouvellements (Whop fait foi) ───────────────────────────────────
    // Même base que le churn : paiements et abonnements NON internes. Le jour est
    // bucketisé Europe/Paris, comme le reste du hub, pour que la courbe coïncide
    // au jour près avec « Détail par jour ».
    // Montants convertis au taux du projet, COMME le résumé : `summary` est le
    // référentiel de change du lot. Sans lui, un projet bi-devise lisait 0 €
    // partout ici pendant que Revenus et Rentabilité montraient le vrai net.
    const origin = splitRevenueByOrigin(nonInternalPayments, parisDay, summary);
    const stats = computeRenewalStats(
      nonInternalPayments,
      members
        .filter(
          (m) =>
            !isInternalWhopMembership(m.whopMembershipId, internalCfg) &&
            dansCohorte(m.whopMembershipId),
        )
        .map((m) => ({
          whopMembershipId: m.whopMembershipId,
          planId: m.planId,
          accessEndsAt: m.accessEndsAt,
        })),
      { now: Date.now(), weekKeyOf: parisWeek, ref: summary },
    );
    const renewals: RenewalsPayload = {
      days: origin.days,
      newNet: origin.newNet,
      renewalNet: origin.renewalNet,
      unknownNet: origin.unknownNet,
      newCount: origin.newCount,
      renewalCount: origin.renewalCount,
      renewalShare: origin.renewalShare,
      unknownPayments: origin.unknownPayments,
      byPlan: renewalsByPlan(nonInternalPayments, summary),
      ...stats,
    };



    return {
      configured: true as const,
      computedAt,
      currency: summary.currency,
      netPerPayment,
      memberships,
      planLabels: plans.map((pl) => ({ planId: pl.planId, name: pl.name ?? null })),
      renewals,
      /** Devises ramenées à `currency` au taux du projet — l'écran DOIT le dire. */
      conversions: summary.conversions,
      /**
       * La cohorte réellement appliquée. L'écran DOIT pouvoir dire de qui il
       * parle : « 40 clients » sans préciser lesquels se lit comme un total.
       */
      cohortFrom: cohorte === null ? null : (from ?? null),
      cohortTo: cohorte === null ? null : (to ?? null),
      cohortSize: cohorte === null ? null : cohorte.size,
    };
}

// ─── Colonne vertébrale FIABILITÉ (spine phase C) ────────────────────────────

const EMPTY_INSTRUMENTATION: InstrumentationPayload = { events: [], props: [] };

/** Une étape de funnel réduite à ce dont le contrôle de cohérence a besoin. */
interface StepCount {
  key: string;
  count: number;
}

export interface ReliabilityResult {
  /** PostHog configuré (sinon instrumentation vide). */
  configured: boolean;
  /** Dernier PASSAGE de sync PostHog, réussi ou non (max computedAt du cache). */
  computedAt: number | null;
  /** Ce qui a échoué au dernier passage, pourquoi, et l'âge réel des chiffres. */
  posthogSync: SyncStatus;
  /** État de CHAQUE event du contrat (carte instrumentation). */
  instrumentation: InstrumentationPayload;
  /** Personnes internes exclues côté PostHog (compteur A4). */
  internalExcluded: InternalExcludedPayload;
  /** Memberships internes exclus côté Whop (le compte de test de l'admin). */
  whopInternalExcluded: number;
  /**
   * COUVERTURE DU CALENDRIER — assignations avec / sans date de post.
   *
   * Une assignation sans `postDate` est hors calendrier : elle ne compte NI au
   * numérateur NI au dénominateur du taux à l'heure. Sans ce contrôle, un quart
   * des livrables peut être hors mesure sans que rien ne le dise.
   * Ne dépend PAS de PostHog.
   */
  publicationCoverage: {
    total: number;
    planned: number;
    unplanned: number;
  };
  /**
   * Contrôle « N abonnements pour M personnes » — memberships payants groupés par
   * utilisateur Whop. Une personne peut en avoir plusieurs (détail des concernés).
   */
  membershipDuplicates: {
    memberships: number;
    users: number;
    duplicates: { whopUserId: string; count: number; membershipIds: string[] }[];
  };
  /**
   * ENTRÉES des contrôles de cohérence — l'écran ET l'outil MCP `fiabilite`
   * les composent par `convex/analyticsHubMath.buildCoherenceChecks` (via
   * `coherenceInputsFrom`). On ne fait ici que réunir les chiffres bruts.
   */
  coherence: {
    sequentialSteps: StepCount[];
    reachSteps: StepCount[];
    currencyCount: number;
    /** Nouveaux abonnés au bout de la chaîne SÉQUENTIELLE. */
    dashboardClients: number | null;
    /** Atteinte BRUTE de l'étape « clients » (nouveaux abonnements). */
    reachClients: number | null;
    /**
     * Côté PostHog du garde-fou « Clients dashboard vs Whop » : personnes ayant
     * émis un subscription_completed HORS renouvellement sur la fenêtre (cf
     * QUERIES.newSubscribers). null tant que le cache n'est pas alimenté : le
     * contrôle est alors « en attente », il ne retombe pas sur un compte qui
     * mêle les renouvellements.
     */
    posthogNewClients: number | null;
    /**
     * Ce qui sépare la Σ des nouveaux clients/jour de `posthogNewClients` : une
     * personne compte une fois par jour où elle émet. null = pas encore mesuré.
     */
    posthogNewClientsDays: {
      extraDays: number;
      multiDayPersons: number;
      multiDayOneMembership: number;
    } | null;
    /** Σ des nouveaux clients quotidiens (uniq/jour, hors renouvellements). */
    dailyClientsSum: number | null;
    /** Σ des inscrits quotidiens (uniq/jour). */
    dailySignupsSum: number | null;
    /**
     * Membres payants Whop COMPARABLES au dashboard : 1er paiement DANS la même
     * fenêtre que le cache PostHog (≤ dernière synchro) ET après le début de
     * l'instrumentation → base du calcul d'écart (ni latence de cron, ni artefact).
     */
    whopMembers: number | null;
    /** Total des membres payants Whop, en ABONNEMENTS. Contexte, jamais diviseur. */
    whopMembersTotal: number | null;
    /**
     * LE MÊME ensemble que `whopMembers`, en PERSONNES (`whopUserId` distincts).
     * Seule unité comparable à PostHog, qui ne compte que des `person_id`.
     */
    whopClients: number | null;
    /**
     * Clients ACQUIS (personnes), toutes fenêtres — affichage « Clients payants »
     * ET dénominateur unique des trois cartes d'éco unitaire.
     */
    whopClientsTotal: number | null;
    /**
     * Abonnements payants dont la personne n'est pas résolue (`whopUserId` pas
     * encore synchronisé). Chacun compte pour un client à part : le compte
     * SURESTIME plutôt que de perdre un client. > 0 ⇒ chiffre dégradé, à dire.
     */
    whopClientsUnresolved: number;
    /**
     * Décomposition de l'écart PostHog↔Whop sur TOUTE la fenêtre — permet
     * d'alerter sur l'inexpliqué plutôt que sur l'écart brut (cf
     * lib/analytics-hub, contrôle `dashboard_vs_whop`). null tant que le cache
     * `subsByMembership` n'est pas alimenté : le contrôle retombe alors sur
     * l'écart brut, il ne se tait jamais faute de données.
     */
    windowReconciliation: {
      ghostClients: number;
      missingEvents: number;
      unlinkedBeforeBreak: number;
      unlinkedAfterBreak: number;
      breakLabel: string;
    } | null;
    /** Exclus car antérieurs à l'instrumentation (cause explicable de l'écart). */
    whopExcludedPre: number;
    /** Exclus car postérieurs au dernier cron (latence, pas incohérence). */
    whopExcludedAfter: number;
    /** Nouveaux clients payants Whop PAR JOUR Paris (1er paiement d'un membership,
     *  internes exclus) — série « Clients payants », SOURCE DE VÉRITÉ affichée sur
     *  la courbe + la colonne (remplace PostHog subs, décalé). */
    dailyPaidClients: { day: string; clients: number }[];
    /**
     * Nouveaux ABONNEMENTS par jour — même décompte que `dailyPaidClients` mais
     * dans l'unité des PAIEMENTS. Sert au seul contrôle de cohérence du tableau
     * par jour : `nouveaux + renouvellements` s'y compare à un nombre de
     * paiements, donc il lui faut des abonnements, pas des personnes.
     */
    dailyNewMemberships: { day: string; memberships: number }[];
    /** RENOUVELLEMENTS encaissés par jour Paris — colonne jumelle de « Nouveaux
     *  clients », qui ne compte QUE les premiers paiements. Source Whop. */
    dailyRenewals: { day: string; renewals: number }[];
    /**
     * Paiements COMPOSANT le revenu net, par jour Paris (paid|disputed). Sert au
     * contrôle de ligne : « nouveaux clients + renouvellements » doit égaler ce
     * nombre. Un écart = un paiement compté deux fois (typiquement un
     * renouvellement qui est AUSSI le premier encaissement de son abonnement,
     * quand le paiement initial a été remboursé).
     */
    dailyPaymentCount: { day: string; payments: number }[];
    /**
     * Clients dont AU MOINS un paiement contribue au net SÉCURISÉ. Dénominateur
     * du revenu par client : le numérateur exclut les litiges, le dénominateur
     * doit les exclure aussi (sinon la moyenne est tirée vers le bas en silence).
     * `whopMembersTotal` reste le compte de clients ACQUIS (litiges inclus).
     */
    whopSecuredMembers: number | null;
    /** Le même sous-ensemble sécurisé, en PERSONNES — dénominateur du revenu par
     *  client, dans la même unité que « clients acquis ». */
    whopSecuredClients: number | null;
    /** Tentatives de paiement ÉCHOUÉES Whop PAR JOUR Paris (statut "failed",
     *  internes exclus) — colonne « Échecs » du Détail par jour. Une tentative
     *  échouée n'est PAS un client (0 au net) mais doit être visible. */
    dailyFailedPayments: { day: string; count: number }[];
    /** subs PostHog par jour Paris — SEULEMENT pour le contrôle croisé PostHog↔Whop
     *  (le funnel garde PostHog ; l'affichage « Clients payants » passe sur Whop). */
    dailySubs: { day: string; subs: number }[];
    /** subs PostHog par (jour Paris, membership_id) — réconciliation fine du
     *  contrôle croisé (cf lib/analytics-hub.reconcileDailyClients). */
    subsByMembership: { day: string; membershipId: string; persons: number }[];
    /** Jour Paris du 1er paiement encaissé PAR membership Whop (internes exclus)
     *  — l'autre moitié de la réconciliation. */
    whopFirstPaidDay: { membershipId: string; day: string }[];
    /** Jour Paris courant — exclu du contrôle croisé (partiel des deux côtés). */
    todayParis: string;
    /**
     * MONTANT DÛ — le total affiché doit égaler la somme de ses PARTS.
     *
     * `totalDue` d'un cycle est calculé une fois (lignes legacy + fixe + CPM +
     * bonus paliers) puis affiché tel quel ; rien ne vérifiait qu'il concordait
     * encore avec le détail présenté juste à côté. Un écart signale un moteur qui
     * a dérivé de son propre détail — c'est ce contrôle qui aurait cadré la
     * divergence du barème édité en place.
     */
    payDue: {
      /** Σ des `totalDue` des cycles NON payés (ce que le dashboard affiche). */
      displayedTotal: number;
      /** Σ des PARTS de ces mêmes cycles, recomposée depuis le détail. */
      recomputedTotal: number;
      cycles: number;
      creators: number;
    };
  };
  /** Fraîcheur par source : dernière synchro (ms). Le CLIENT juge le « périmé ». */
  freshness: { source: "posthog" | "whop" | "scraping"; lastSyncMs: number | null }[];
}

/**
 * Réunit tout ce dont l'onglet Fiabilité a besoin, en UNE query : état
 * d'instrumentation, entrées des contrôles de cohérence, compteur d'internes,
 * fraîcheur des sources. La phase C n'a plus qu'à afficher (et composer les
 * checks via le module pur côté client).
 */
/**
 * RUPTURE DE SÉRIE — jour Paris à partir duquel `subscription_completed` porte
 * `membership_id`. Avant, l'event existe mais n'est rattachable à aucun
 * abonnement : ces personnes sont inclassables, ni « fantômes » ni « appariées ».
 *
 * Mesuré en prod : 18 events non liés, tous entre le 24 et le 28/07/2026, aucun
 * après. Le bucket est CLOS — il ne grandira jamais et sortira de la fenêtre de
 * 90 jours de lui-même, ce qui resserre le contrôle avec le temps.
 *
 * ⚠️ LA BORNE EST AU 29/07, pas au 28. `subsByMembership` est bucketisé par JOUR
 * PARIS : on ne peut pas distinguer, dans la journée du 28, ce qui précède
 * 01:09 UTC (03:09 Paris) de ce qui suit. Le seul arrondi sûr range la journée
 * de transition ENTIÈRE dans le bucket clos. Sans cet arrondi, l'unique event
 * non lié du 28/07 — antérieur à la bascule selon toute vraisemblance — était
 * compté comme une régression et suspendait les chiffres EN PERMANENCE
 * (constaté en rejouant le contrôle sur l'export de prod). Le coût est un angle
 * mort d'UN jour, dans le passé, et nommé.
 */
const MEMBERSHIP_ID_BREAK_DAY = "2026-07-29";
const MEMBERSHIP_ID_BREAK_LABEL = "28/07/2026 01:09 UTC";

/**
 * DÉTAIL DÉPLIABLE PAR JOUR — les trois groupes de sous-lignes, sur 30 jours.
 *
 * Trois provenances distinctes, réunies ici et NON mélangées :
 *  - PAYS : cache PostHog `countryDaily` (trafic seul, copies serveur exclues) ;
 *  - REF  : `creatorConversions` pour le trafic + les paiements Whop LUS EN
 *    DIRECT pour l'argent — même choix qu'au bloc « Ce que ça a rapporté », où
 *    faire transiter les ventes par l'agrégat quotidien leur imposait jusqu'à
 *    47 h de retard ;
 *  - REVENU : décomposition du net du jour depuis `whopPayments`.
 *
 * Les colonnes argent des lignes PAYS ne sont pas calculées : Whop ne stocke
 * aucun pays. C'est le module pur (lib/day-detail) qui les rend `null`, pour que
 * l'écran affiche un tiret et jamais un zéro.
 */
/**
 * Étiquette de la ligne « sans source » dans le détail par ref — le trafic et
 * l'argent qu'aucune ref ne revendique. Volontairement la MÊME formulation que
 * le bloc « Ce que ça a rapporté », pour qu'un même fait ne porte pas deux noms.
 */
const SANS_SOURCE = "sans source";

/**
 * VENTES PAR PAYS DE FACTURATION — l'agrégat du second tableau de Parcours.
 *
 * ⚠️ PAYS DE FACTURATION, pas de connexion. Celui-ci vient de
 * `whopPayments.billingCountry` (adresse collectée par Whop pour la TVA) ; le
 * pays PostHog vient de l'adresse IP. Deux notions, DEUX POPULATIONS — payeurs
 * contre visiteurs — donc deux tableaux et jamais les mêmes cases : côte à côte,
 * on finirait par diviser des clients par des visiteurs.
 *
 * Le pays est porté par le PAIEMENT et non par le client. Un client est rattaché
 * au pays de son PREMIER paiement encaissé — la même ancre que « client acquis »
 * partout ailleurs dans le hub, plutôt qu'une seconde définition. Mesuré le
 * 30/08 : zéro client avec des pays divergents entre ses paiements, donc l'ancre
 * ne tranche aujourd'hui aucun cas réel.
 */
export const getBillingCountries = permissionQuery("business.read")({
  args: {},
  handler: async (ctx) => getBillingCountriesCore(ctx),
});

/** Le calcul de l'écran — appelé par la query ci-dessus ET par l'outil MCP `parcours`. */
export async function getBillingCountriesCore(
  ctx: ProjectQueryCtx,
): Promise<BillingCountries> {
    const project = await ctx.db.get(ctx.projectId);
    if (!project?.whop) {
      return billingCountriesOf([], new Map(), null);
    }
    const { payments } = await collectProjectWhopPayments(
      ctx,
      ctx.projectId,
      project.slug,
    );
    const memberships = await ctx.db
      .query("whopMemberships")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    const userOf = new Map<string, string>();
    for (const m of memberships) {
      if (m.whopUserId) userOf.set(m.whopMembershipId, m.whopUserId);
    }
    // Montants ramenés à la devise du revenu au taux du projet (cf
    // convex/billingCountries) : sans ça, des dinars se classaient devant des euros.
    return billingCountriesOf(payments, userOf, projectFx(project));
}

export const getDayDetail = permissionQuery("business.read")({
  args: {},
  handler: async (ctx) => {
    const project = await ctx.db.get(ctx.projectId);

    // ── Pays : cache PostHog ───────────────────────────────────────────────
    const cacheRow = await ctx.db
      .query("posthogCache")
      .withIndex("by_project_key", (q) =>
        q.eq("projectId", ctx.projectId).eq("key", POSTHOG_CACHE_KEYS.countryDaily),
      )
      .first();
    let countries: {
      day: string;
      country: string;
      visitors: number;
      signups: number;
      checkouts: number;
    }[] = [];
    if (cacheRow && cacheRow.json !== "") {
      try {
        countries = (JSON.parse(cacheRow.json) as { rows: typeof countries }).rows ?? [];
      } catch {
        countries = []; // cache illisible ⇒ pas de sous-lignes, jamais d'invention
      }
    }

    // ── Trafic par (jour, ref) : agrégat quotidien déjà stocké ──────────────
    const traffic = await ctx.db
      .query("creatorConversions")
      .withIndex("by_project_date", (q) => q.eq("projectId", ctx.projectId))
      .collect();

    // ── Argent par (jour, ref) et décomposition du revenu : Whop, EN DIRECT ─
    // Montants ramenés à la devise du revenu au taux du projet (cf
    // convex/dayDetail) : sans ça, des dinars s'additionnaient à des euros.
    let payments: Awaited<ReturnType<typeof collectProjectWhopPayments>>["payments"] = [];
    const refOf = new Map<string, string | null>();
    if (project?.whop) {
      ({ payments } = await collectProjectWhopPayments(ctx, ctx.projectId, project.slug));
      const memberships = await ctx.db
        .query("whopMemberships")
        .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
        .collect();
      for (const m of memberships) {
        refOf.set(m.whopMembershipId, normalizeRef(m.ref ?? null));
      }
    }

    return {
      countries,
      ...dayDetailOf({
        traffic,
        payments,
        refOf,
        sansSource: SANS_SOURCE,
        fx: projectFx(project),
      }),
    };
  },
});

/**
 * LIBELLÉ D'UNE OFFRE, pour nommer la cause d'un paiement sans event.
 *
 * Le prix d'abord : c'est ce que l'humain reconnaît (« l'offre à 16,90 € »),
 * l'identifiant ensuite, c'est ce que le développeur cherchera dans son code.
 * Mise en forme PURE, sans arrondi métier — aucun montant d'ici n'entre dans un
 * total ; il ne sert qu'à écrire une phrase.
 *
 * A6 : défini ici plutôt que dans `lib/` — un module `convex/` ne peut pas
 * importer `lib/`, et dupliquer une mise en forme dans deux jumeaux à tenir
 * synchronisés coûterait plus cher que ce que ça rapporte.
 */
function whopOfferLabel(p: {
  grossAmount?: number;
  currency?: string;
  planId?: string;
}): string {
  const plan = p.planId ?? "";
  if (p.grossAmount === undefined || !p.currency) return plan;
  const prix = new Intl.NumberFormat("fr-FR", {
    style: "currency",
    currency: p.currency.toUpperCase(),
    currencyDisplay: "narrowSymbol",
  }).format(p.grossAmount);
  return plan === "" ? prix : `${prix} · ${plan}`;
}

export const getReliability = permissionQuery("business.read")({
  args: {},
  handler: (ctx) => getReliabilityCore(ctx),
});

/** Ce que le contrôle « montant dû » lit d'un cycle — un cycle du moteur ou une ligne rangée de l'écran Paiements. */
type CyclePourControle = Pick<
  CyclePayment,
  "status" | "lineItems" | "pricingBreakdown" | "totalDue" | "currency"
>;

/**
 * Les lignes rangées de l'écran Paiements, regroupées par créatrice et dans
 * l'ordre où `cyclePaymentsForCreator` rend ses cycles (du plus récent au plus
 * ancien) : le contrôle additionne des flottants, et le même ordre donne la
 * même somme au centime près. Les lignes ORPHELINES (fiche supprimée) n'ont pas
 * de créatrice vivante : le calcul direct ne les voit pas, elles restent hors
 * du compte. `null` sans lignes rangées.
 */
export function cyclesParCreatrice(
  rows: readonly PaymentRow[] | null,
): Map<string, CyclePourControle[]> | null {
  if (rows === null) return null;
  const parCreatrice = new Map<string, PaymentRow[]>();
  for (const r of rows) {
    if (r.key.startsWith("orphan:")) continue;
    const arr = parCreatrice.get(r.creatorId as string);
    if (arr) arr.push(r);
    else parCreatrice.set(r.creatorId as string, [r]);
  }
  for (const arr of parCreatrice.values()) {
    arr.sort((a, b) => b.cycleIndex - a.cycleIndex);
  }
  return parCreatrice;
}

/** Le calcul de l'écran — appelé par la query ci-dessus ET par les outils MCP. */
export async function getReliabilityCore(ctx: ProjectQueryCtx): Promise<ReliabilityResult> {
    const project = await ctx.db.get(ctx.projectId);
    const configured = project?.posthog !== undefined;

    const cacheRows = await ctx.db
      .query("posthogCache")
      .withIndex("by_project_key", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    const byKey = new Map(cacheRows.map((r) => [r.key, r]));
    const read = <T,>(key: string, fallback: T): T => {
      const row = byKey.get(key);
      if (!row || row.json === "") return fallback;
      try {
        return JSON.parse(row.json) as T;
      } catch {
        return fallback;
      }
    };
    const stepsOf = (payload: FunnelPayload): StepCount[] => {
      const seg = payload.segments[0];
      return seg ? seg.steps.map((s) => ({ key: s.key, count: s.count })) : [];
    };

    const instrumentation = read<InstrumentationPayload>(
      POSTHOG_CACHE_KEYS.instrumentation,
      EMPTY_INSTRUMENTATION,
    );
    const internalExcluded = read<InternalExcludedPayload>(
      POSTHOG_CACHE_KEYS.internalExcluded,
      { persons: 0, totalPersons: 0 },
    );
    const sequentialSteps = stepsOf(
      read<FunnelPayload>(POSTHOG_CACHE_KEYS.funnelSequential, { segments: [] }),
    );
    const reachSteps = stepsOf(
      read<FunnelPayload>(POSTHOG_CACHE_KEYS.funnelGlobal, { segments: [] }),
    );
    const stepCount = (steps: StepCount[], key: string): number | null =>
      steps.find((s) => s.key === key)?.count ?? null;
    // Atteinte brute et séquentiel : l'étape « clients » compte les NOUVEAUX
    // abonnements depuis le 03/12 (NEW_SUBSCRIPTION) ; un cache écrit avant
    // compte aussi les renouvellements. Le garde-fou lit donc
    // `posthogNewClients`, qui n'a jamais connu que la bonne définition.
    const reachClients = stepCount(reachSteps, "subscription_completed");
    const dashboardClients = stepCount(sequentialSteps, "subscription_completed");
    const newSubscribers = read<NewSubscribersPayload | null>(
      POSTHOG_CACHE_KEYS.newSubscribers,
      null,
    );
    const posthogNewClients = newSubscribers?.persons ?? null;
    // Ce que vaut la Σ des nouveaux clients/jour : un cache écrit avant l'ajout
    // de ces colonnes ne les porte pas → null, le contrôle se rabat sur le total.
    const posthogNewClientsDays =
      newSubscribers?.extraDays !== undefined &&
      newSubscribers.multiDayPersons !== undefined &&
      newSubscribers.multiDayOneMembership !== undefined
        ? {
            extraDays: newSubscribers.extraDays,
            multiDayPersons: newSubscribers.multiDayPersons,
            multiDayOneMembership: newSubscribers.multiDayOneMembership,
          }
        : null;
    // Somme des valeurs quotidiennes vs total sur la même période (garde-fou :
    // une somme de jours qui dépasse ce qu'elle doit valoir = double comptage).
    // Côté clients, la série quotidienne et `posthogNewClients` excluent TOUS
    // DEUX les renouvellements : même population (cf buildCoherenceChecks).
    const overview = read<OverviewPayload>(POSTHOG_CACHE_KEYS.overview, {
      daily: [],
    });
    const dailyClientsSum = overview.daily.reduce((s, d) => s + d.subs, 0);
    const dailySignupsSum = overview.daily.reduce((s, d) => s + d.signups, 0);
    // subs PostHog par jour Paris (contrôle croisé Whop) + jour courant à exclure.
    const dailySubs = overview.daily.map((d) => ({
      day: parisDay(d.ts),
      subs: d.subs,
    }));
    const todayParis = parisDay(Date.now());
    // Subs par (jour, membership_id) — la CLÉ qui rend l'écart explicable
    // (retry rejoué un autre jour, sub sans paiement encaissé, paiement sans
    // event). Cache vide avant le 1er cron post-deploy → le contrôle retombe
    // sur la comparaison brute, jamais sur une explication inventée.
    const subsByMembership = read<SubsByMembershipPayload>(
      POSTHOG_CACHE_KEYS.subsByMembership,
      { rows: [] },
    ).rows;

    // ─── Montant dû : total affiché vs somme de ses parts ───────────────────
    // On repasse par la MÊME source que l'écran Paiements (cyclePaymentsForCreator)
    // et on recompose le total depuis son détail. Les deux doivent coïncider.
    let dueDisplayed = 0;
    let dueRecomputed = 0;
    let dueCycles = 0;
    let dueCreators = 0;
    const allCreators = await ctx.db
      .query("creators")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    const fiabProject = await ctx.db.get(ctx.projectId);
    // LES CYCLES DE L'ÉCRAN PAIEMENTS, tels qu'il les montre (14/12/2026).
    // L'écran lit les lignes rangées par le passage de paie (cf
    // convex/dashboardCache, toutes les 3 h et 20 s après une mutation
    // d'argent) : le contrôle les lit aussi, au lieu de redérouler le moteur
    // de paie sur tout le projet (toutes les publications, ~2 Mo, et leurs
    // relevés de fin de fenêtre). Sans lignes rangées (cache invalidé, projet
    // neuf), calcul direct — exactement le chemin de l'écran.
    const cyclesRanges = cyclesParCreatrice(
      (await readPaymentRows(ctx, ctx.projectId)) as PaymentRow[] | null,
    );
    // Un seul cache pour TOUTE la boucle : sans lui, cette query échouait sur la
    // limite d'opérations Convex (prod du 2026-09-06). Les publications ne sont
    // lues que pour le calcul direct.
    const pubsDuCalcul =
      cyclesRanges === null
        ? await loadProjectPublications(ctx, ctx.projectId)
        : null;
    const cyclesViewsCache =
      pubsDuCalcul !== null ? newViewsCache(pubsDuCalcul) : null;
    // Les assignations du projet, lues UNE fois : les cycles de chaque
    // créatrice et la couverture du calendrier (plus bas) en ont besoin. Elles
    // étaient lues deux fois — par créatrice ici, par projet là-bas (2,1 Mo de
    // plus par appel sur Snytch le 2026-11-20).
    const projectAssignments = await ctx.db
      .query("assignments")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    const assignmentsOf = new Map<string, Doc<"assignments">[]>();
    for (const a of projectAssignments) {
      const arr = assignmentsOf.get(a.creatorId as string);
      if (arr) arr.push(a);
      else assignmentsOf.set(a.creatorId as string, [a]);
    }
    for (const cre of allCreators) {
      const cycles: CyclePourControle[] =
        cyclesRanges !== null
          ? (cyclesRanges.get(cre._id as string) ?? [])
          : await cyclePaymentsForCreator(
              ctx,
              ctx.projectId,
              cre._id,
              Date.now(),
              cyclesViewsCache ?? undefined,
              undefined,
              assignmentsOf.get(cre._id as string) ?? [],
            );
      let touched = false;
      for (const cy of cycles) {
        // Payé : gelé. Effacé : vaut 0 par décision, sans détail live à recomposer.
        if (cy.status !== "accruing") continue;
        const parts =
          cy.lineItems.reduce((s, li) => s + li.amount, 0) +
          cy.pricingBreakdown.fixedTotal +
          cy.pricingBreakdown.cpmTotal +
          cy.pricingBreakdown.bonusTierCashTotal +
          // Deux parts qui entrent dans `totalDue` (cf cyclePaymentsForCreator :
          // legacy + breakdown.total) et manquaient au recalcul — les primes de
          // défi depuis leur arrivée, le bonus par vidéo depuis la sienne.
          cy.pricingBreakdown.challengeTotal +
          cy.pricingBreakdown.videoBonusTotal;
        // Ramené dans la devise du PROJET : une créatrice payée en euros et une
        // autre en dollars s'additionnent ici. Même taux des deux côtés, donc
        // l'égalité contrôlée ne bouge pas (cf convex/payCurrency).
        const taux = payCurrencyFactor(cy.currency, fiabProject) ?? 1;
        dueDisplayed += cy.totalDue * taux;
        dueRecomputed += parts * taux;
        dueCycles += 1;
        touched = true;
      }
      if (touched) dueCreators += 1;
    }
    const payDue = {
      displayedTotal: Math.round(dueDisplayed * 100) / 100,
      recomputedTotal: Math.round(dueRecomputed * 100) / 100,
      cycles: dueCycles,
      creators: dueCreators,
    };

    const posthogSyncMs =
      cacheRows.length > 0
        ? Math.max(...cacheRows.map((r) => r.computedAt))
        : null;
    const posthogSync = syncStatus(
      cacheRows
        .filter((r) => r.error !== undefined)
        .map((r) => ({ key: r.key, message: r.error!, okAt: r.okAt ?? null })),
      cacheRows.length,
    );
    // La fraîcheur dit l'âge des CHIFFRES : un passage raté ne rajeunit rien.
    // Le 09/12, la clé révoquée laissait « PostHog : frais » sur des chiffres
    // de la veille. null = âge inconnu (lignes d'avant `okAt`) → « périmé ».
    const posthogDataMs = posthogSync.state === "ok" ? posthogSyncMs : posthogSync.oldestOkAt;

    // Début d'instrumentation = 1re émission la PLUS ANCIENNE d'un event émis.
    // Sert de borne basse d'ancrage (les memberships antérieurs sont hors compa).
    const emittedFirsts = instrumentation.events
      .filter((e) => e.persons > 0 && e.firstSeenMs !== null)
      .map((e) => e.firstSeenMs as number);
    const instrumentationStart =
      emittedFirsts.length > 0 ? Math.min(...emittedFirsts) : null;

    // Whop : devises + membres payants ANCRÉS sur la fenêtre du cache PostHog.
    let currencyCount = 0;
    let whopMembers: number | null = null;
    let whopMembersTotal: number | null = null;
    let whopExcludedPre = 0;
    let whopExcludedAfter = 0;
    let dailyPaidClients: { day: string; clients: number }[] = [];
    let dailyNewMemberships: { day: string; memberships: number }[] = [];
    let whopFirstPaidDay: {
      membershipId: string;
      day: string;
      offer?: string;
    }[] = [];
    let dailyRenewals: { day: string; renewals: number }[] = [];
    let dailyPaymentCount: { day: string; payments: number }[] = [];
    let whopSecuredMembers: number | null = null;
    // Les MÊMES ensembles, comptés en PERSONNES. C'est l'unité de référence du
    // hub : PostHog ne sait produire que des personnes, et un « client » qui
    // prend deux abonnements reste un client.
    let whopClients: number | null = null;
    let whopClientsTotal: number | null = null;
    let whopSecuredClients: number | null = null;
    let whopClientsUnresolved = 0;
    let windowReconciliation: ReliabilityResult["coherence"]["windowReconciliation"] =
      null;
    let dailyFailedPayments: { day: string; count: number }[] = [];
    let whopInternalExcluded = 0;
    let whopSyncMs: number | null = null;
    let membershipDuplicates: ReliabilityResult["membershipDuplicates"] = {
      memberships: 0,
      users: 0,
      duplicates: [],
    };
    if (project?.whop) {
      // A4 — comptes internes exclus DES DEUX CÔTÉS : ici aussi (pas seulement du
      // revenu), sinon « Clients payants » comptait le compte de test de l'admin.
      const {
        payments,
        all: allPayments,
        internalMemberIds: internalMembers,
        cfg: internalCfg,
      } = await collectProjectWhopPayments(ctx, ctx.projectId, project.slug);
      // Contrôle « Aucune addition inter-devises » : il comptait jusqu'ici les
      // devises ENCAISSÉES (summarizeWhopRevenue.currencies), donc il était
      // aveugle à une devise n'apparaissant qu'en échec, remboursement ou litige
      // — exactement les lignes qui traversent les sommes non gardées. On compte
      // désormais les devises PRÉSENTES, et sur le lot COMPLET : une devise qui
      // n'existe que sur un compte interne reste une devise présente en base.
      currencyCount = summarizeWhopRevenue(allPayments).currenciesPresent.length;
      // Fraîcheur de synchro : le dernier PASSAGE marqué, et sur TOUT le lot
      // (le cron ingère aussi les internes) pour ce qui a été écrit sans
      // marqueur. Cf lastWhopSyncMs : une ligne inchangée n'est plus réécrite.
      whopSyncMs = lastWhopSyncMs(
        await readWhopSyncMarker(ctx, ctx.projectId),
        allPayments,
      );
      // Premier paiement encaissé par membership (date de « début » du client).
      const firstPaid = new Map<string, number>();
      /**
       * OFFRE du premier paiement, par membership. Sert à NOMMER la cause quand
       * un paiement n'a pas d'event : le contrôle disait « 11 paiement(s) Whop
       * sans event » sans jamais dire d'où ils venaient. Le 2026-09-08, ils
       * venaient à 13 sur 27 d'un plan à 16,90 € apparu la veille, dont le
       * tunnel n'émettait pas `subscription_completed`.
       */
      const offerOf = new Map<string, string>();
      for (const p of payments) {
        // COMPTE clients : un litige EN COURS reste un client qui a payé →
        // whopCollectedAmount (inclut "disputed"), PAS whopNetContribution (qui
        // exclut le litige du net). Garde « Clients payants » stable et aligné
        // avec PostHog (subscription_completed a bien été émis pour ce client).
        if (!p.membershipId || whopCollectedAmount(p) <= 0) continue;
        const prev = firstPaid.get(p.membershipId);
        if (prev === undefined || p.paidAt < prev) {
          firstPaid.set(p.membershipId, p.paidAt);
          offerOf.set(p.membershipId, whopOfferLabel(p));
        }
      }
      // Compté sur TOUS les paiements internes, pas seulement ceux ayant
      // encaissé : l'ancien test était placé APRÈS la garde
      // `whopCollectedAmount <= 0`, donc un compte interne n'ayant jamais payé
      // n'était jamais compté comme exclu — le KPI sous-estimait l'exclusion.
      whopInternalExcluded = internalMembers.size;
      const comparableIds: string[] = [];
      for (const [membershipId, first] of firstPaid.entries()) {
        if (instrumentationStart !== null && first < instrumentationStart) {
          whopExcludedPre += 1; // antérieur à l'instrumentation (pas de distinctId)
        } else if (posthogSyncMs !== null && first > posthogSyncMs) {
          whopExcludedAfter += 1; // après le dernier cron → latence, pas un écart
        } else {
          comparableIds.push(membershipId);
        }
      }
      whopMembersTotal = firstPaid.size;
      whopMembers = comparableIds.length;
      whopFirstPaidDay = [...firstPaid.entries()].map(([membershipId, ms]) => ({
        membershipId,
        day: parisDay(ms),
        offer: offerOf.get(membershipId) ?? "",
      }));

      // RENOUVELLEMENTS par jour Paris — colonne jumelle de « Nouveaux clients ».
      // `dailyPaidClients` ne compte QUE le premier paiement d'un abonnement : une
      // journée entièrement faite de renouvellements y affiche 0, ce qui est juste
      // mais illisible sans cette colonne (cas du 03/08 : 0 nouveau, 5 renouvellements).
      const renewalsByDay = new Map<string, number>();
      for (const p of payments) {
        if (!p.membershipId || whopCollectedAmount(p) <= 0) continue;
        if (isInternalWhopMembership(p.membershipId, internalCfg)) continue;
        if (whopBillingOrigin(p.billingReason) !== "renewal") continue;
        const day = parisDay(p.paidAt);
        renewalsByDay.set(day, (renewalsByDay.get(day) ?? 0) + 1);
      }
      dailyRenewals = [...renewalsByDay.entries()]
        .map(([day, renewals]) => ({ day, renewals }))
        .sort((a, b) => (a.day < b.day ? -1 : 1));

      // Paiements composant le net, par jour + clients au net SÉCURISÉ.
      const payCountByDay = new Map<string, number>();
      const secured = new Set<string>();
      for (const p of payments) {
        if (!p.membershipId || whopCollectedAmount(p) <= 0) continue;
        if (isInternalWhopMembership(p.membershipId, internalCfg)) continue;
        const day = parisDay(p.paidAt);
        payCountByDay.set(day, (payCountByDay.get(day) ?? 0) + 1);
        if (whopNetContribution(p) > 0) secured.add(p.membershipId);
      }
      dailyPaymentCount = [...payCountByDay.entries()]
        .map(([day, count]) => ({ day, payments: count }))
        .sort((a, b) => (a.day < b.day ? -1 : 1));
      whopSecuredMembers = secured.size;

      // Tentatives de paiement ÉCHOUÉES par jour Paris (colonne « Échecs »).
      // On compte les LIGNES "failed" (une par tentative), internes exclus — une
      // tentative échouée n'entre pas dans le net mais doit rester visible.
      const failedByDay = new Map<string, number>();
      for (const p of payments) {
        if (p.status !== "failed") continue;
        if (isInternalWhopMembership(p.membershipId, internalCfg)) continue;
        const day = parisDay(p.paidAt);
        failedByDay.set(day, (failedByDay.get(day) ?? 0) + 1);
      }
      dailyFailedPayments = [...failedByDay.entries()]
        .map(([day, count]) => ({ day, count }))
        .sort((a, b) => (a.day < b.day ? -1 : 1));

      // ─── ABONNEMENTS → PERSONNES ────────────────────────────────────────
      // La jointure qui manquait. Le hub comparait les PERSONNES de PostHog aux
      // ABONNEMENTS de Whop : relevé du 2026-08-29, 153 abonnements pour 144
      // personnes face à 144 personnes côté PostHog — « écart 9, 5,9 % », donc
      // « Clients payants » suspendu en permanence, pour un écart réel NUL. Les
      // 9 étaient les 9 abonnements en double (8 personnes en ont 2,
      // `user_R6wC645MnVDI7` en a 3). L'écart ne pouvait que grandir avec le
      // volume : ce n'était pas une dérive à surveiller, c'était une unité.
      const memberships = await ctx.db
        .query("whopMemberships")
        .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
        .collect();
      const userOf = new Map<string, string>();
      for (const m of memberships) {
        if (m.whopUserId) userOf.set(m.whopMembershipId, m.whopUserId);
      }
      // Personnes derrière un lot d'abonnements — règle unique, cf convex/whopClients.
      const clientsOf = (ids: Iterable<string>): number => countPersons(ids, userOf);
      // Nouveaux clients payants Whop PAR JOUR Paris = série « Clients payants ».
      // Comptée en PERSONNES, comme `whopClientsTotal` et comme le dénominateur
      // des cartes de coût : les deux dérivent du MÊME repliement (convex/
      // whopClients), donc Σ des jours = whopClientsTotal par construction. La
      // série était comptée par ABONNEMENT : la sommer sur une fenêtre aurait
      // affiché « ÷ 351 personnes » sous une courbe qui somme à 375.
      dailyPaidClients = dailyNewPersons(firstPaid, userOf, parisDay);
      // Le MÊME décompte en ABONNEMENTS. Il ne sert pas aux tuiles (qui comptent
      // des personnes) mais au contrôle de cohérence du tableau « Détail par
      // jour », qui compare `nouveaux + renouvellements` à un nombre de
      // PAIEMENTS : comparer des personnes à des paiements faisait sonner
      // l'alerte sur tout jour où quelqu'un ouvre deux abonnements — 14 jours sur
      // 39 en prod, pour un écart d'unité et non une incohérence.
      const membershipsByDay = new Map<string, number>();
      for (const at of firstPaid.values()) {
        const d = parisDay(at);
        membershipsByDay.set(d, (membershipsByDay.get(d) ?? 0) + 1);
      }
      dailyNewMemberships = [...membershipsByDay.entries()]
        .map(([day, memberships]) => ({ day, memberships }))
        .sort((a, b) => (a.day < b.day ? -1 : 1));
      whopClientsTotal = clientsOf(firstPaid.keys());
      whopClients = clientsOf(comparableIds);
      whopSecuredClients = clientsOf(secured);
      for (const id of firstPaid.keys()) {
        if (!userOf.has(id)) whopClientsUnresolved += 1;
      }

      // ─── Décomposition de l'écart PostHog↔Whop sur la fenêtre ─────────────
      // Le contrôle jugeait l'écart BRUT sur des seuils fixes. Il se décompose,
      // et sa composition dit tout : des personnes qui ont émis l'event sans
      // jamais encaisser (elles gonflent), des paiements sans aucun event (ils
      // creusent), et des events sans membership_id — inclassables, donc une
      // BANDE D'INCERTITUDE et non un terme.
      //
      // La rupture du 2026-07-28 01:09 UTC est la date d'apparition de
      // `membership_id` sur subscription_completed. Avant : bucket CLOS, qui
      // sortira tout seul de la fenêtre de 90 jours. Après : zéro aujourd'hui,
      // donc toute apparition est une RÉGRESSION d'instrumentation — c'est ce
      // que le contrôle doit attraper, et il ne le pouvait pas jusqu'ici.
      const emittedMemberships = new Set(
        subsByMembership.filter((r) => r.membershipId !== "").map((r) => r.membershipId),
      );
      // Un FANTÔME est une PERSONNE absente du compte Whop, pas un abonnement
      // impayé : quelqu'un qui a un abonnement remboursé ET un autre encaissé
      // reste un client des deux côtés. Compter par abonnement gonflait le terme
      // (4 au lieu de 2, vérifié sur l'export de prod).
      const payingUsers = new Set(comparableIds.map((m) => userOf.get(m) ?? `mem:${m}`));
      const ghostUsers = new Set<string>();
      for (const m of emittedMemberships) {
        if (firstPaid.has(m)) continue;
        const u = userOf.get(m) ?? `mem:${m}`;
        if (!payingUsers.has(u)) ghostUsers.add(u);
      }
      // Symétriquement : une personne dont AUCUN abonnement n'a d'event.
      const emittedUsers = new Set(
        [...emittedMemberships].map((m) => userOf.get(m) ?? `mem:${m}`),
      );
      const missingUsers = new Set<string>();
      for (const u of payingUsers) {
        if (!emittedUsers.has(u)) missingUsers.add(u);
      }
      let unlinkedBeforeBreak = 0;
      let unlinkedAfterBreak = 0;
      for (const r of subsByMembership) {
        if (r.membershipId !== "") continue;
        if (r.day < MEMBERSHIP_ID_BREAK_DAY) unlinkedBeforeBreak += r.persons;
        else unlinkedAfterBreak += r.persons;
      }
      windowReconciliation = {
        ghostClients: ghostUsers.size,
        missingEvents: missingUsers.size,
        unlinkedBeforeBreak,
        unlinkedAfterBreak,
        breakLabel: MEMBERSHIP_ID_BREAK_LABEL,
      };

      // Contrôle « N abonnements pour M personnes ». Il ANNOTE « Clients payants »
      // et DOIT donc porter sur la MÊME population : les memberships ayant au
      // moins un paiement encaissé (`firstPaid`), pas tous les memberships non
      // brouillons. Sinon l'écran affiche deux effectifs différents côte à côte
      // pour ce qui se lit comme la même notion — vérifié en prod : 37 contre 35,
      // l'écart étant deux abonnements annulés dont l'unique paiement a été
      // intégralement remboursé (donc pas des clients payants).
      // `whopUserId` n'est peuplé qu'à partir de la re-synchro : les memberships
      // sans user sont ignorés (le contrôle s'allume quand la synchro l'a rempli).
      // Ce contrôle-ci LISTE les doublons ; `whopClients` ci-dessus les compte.
      const byUser = new Map<string, string[]>();
      let counted = 0;
      for (const m of memberships) {
        if (m.status === "drafted") continue;
        if (isInternalWhopMembership(m.whopMembershipId, internalCfg)) continue;
        if (!m.whopUserId) continue;
        if (!firstPaid.has(m.whopMembershipId)) continue;
        counted += 1;
        const arr = byUser.get(m.whopUserId) ?? [];
        arr.push(m.whopMembershipId);
        byUser.set(m.whopUserId, arr);
      }
      membershipDuplicates = {
        memberships: counted,
        users: byUser.size,
        duplicates: [...byUser.entries()]
          .filter(([, ids]) => ids.length > 1)
          .map(([whopUserId, ids]) => ({
            whopUserId,
            count: ids.length,
            membershipIds: ids,
          }))
          .sort((a, b) => b.count - a.count),
      };
    }

    // Scraping (vues Jarvia) : dernier snapshot relevé sur une publication.
    // Publications déjà lues (calcul direct) : le max, sans seconde lecture.
    // Sinon : le DERNIER de l'index (projet, latestSnapshotAt) — une publication
    // jamais relevée y est rangée en tête (champ absent), donc jamais prise ici.
    // Une lecture au lieu de toutes les publications.
    let scrapingSyncMs: number | null = null;
    if (pubsDuCalcul !== null) {
      for (const p of pubsDuCalcul.values()) {
        if (p.latestSnapshotAt !== undefined) {
          scrapingSyncMs = Math.max(scrapingSyncMs ?? 0, p.latestSnapshotAt);
        }
      }
    } else {
      const derniereRelevee = await ctx.db
        .query("publications")
        .withIndex("by_project_latestSnapshotAt", (q) =>
          q.eq("projectId", ctx.projectId),
        )
        .order("desc")
        .first();
      scrapingSyncMs = derniereRelevee?.latestSnapshotAt ?? null;
    }

    // COUVERTURE DU CALENDRIER — combien d'assignations n'ont PAS de date de
    // post. Elles sortent du taux à l'heure DES DEUX CÔTÉS de la fraction : ni
    // numérateur, ni dénominateur. Au relevé du 2026-08-14, 51 sur 202 — un quart
    // des livrables hors mesure, ce qui ne se lisait nulle part.
    //
    // ⚠️ INDÉPENDANT de PostHog : ce contrôle porte sur des données du projet, il
    // doit s'afficher même sur un projet sans PostHog configuré.
    // Les missions abandonnées ne sont pas des livrables à planifier.
    const tousAssignments = projectAssignments.filter(isOnPublicationCalendar);
    const planifies = tousAssignments.filter(
      (a) => a.postDate !== undefined,
    ).length;

    return {
      configured,
      computedAt: posthogSyncMs,
      posthogSync,
      instrumentation,
      internalExcluded,
      whopInternalExcluded,
      publicationCoverage: {
        total: tousAssignments.length,
        planned: planifies,
        unplanned: tousAssignments.length - planifies,
      },
      membershipDuplicates,
      coherence: {
        sequentialSteps,
        reachSteps,
        currencyCount,
        dashboardClients,
        reachClients,
        posthogNewClients,
        posthogNewClientsDays,
        dailyClientsSum,
        dailySignupsSum,
        whopMembers,
        whopMembersTotal,
        whopClients,
        whopClientsTotal,
        whopClientsUnresolved,
        windowReconciliation,
        whopExcludedPre,
        whopExcludedAfter,
        dailyPaidClients,
        dailyNewMemberships,
        dailyRenewals,
        dailyPaymentCount,
        whopSecuredMembers,
        whopSecuredClients,
        dailyFailedPayments,
        dailySubs,
        subsByMembership,
        whopFirstPaidDay,
        todayParis,
        payDue,
      },
      freshness: [
        { source: "posthog", lastSyncMs: posthogDataMs },
        { source: "whop", lastSyncMs: whopSyncMs },
        { source: "scraping", lastSyncMs: scrapingSyncMs },
      ],
    };
}
