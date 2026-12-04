import { creatorQuery, adminViewAsMoneyQuery } from "./functions";
import {
  computeMonthlyPayout,
  assignmentPublishedAt,
  assignmentViewsAndMetrics,
  MAX_PAY_PER_VIDEO_EUR,
} from "./pricing";
import { computeEarnings } from "./payments";
import { missionLabelFor } from "./missionLabel";
import { missionVideoBonusOf, videoBonusNow, type VideoBonusNow } from "./missionVideoBonus";
import { calcCycle, cycleIndexOf } from "./payCycle";
import type { QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import type { Plateforme } from "./platforms";
import { resolvePayCurrency } from "./payCurrency";
import { creatorVideoStatus, type CreatorVideoStatus } from "./creatorVideoStatus";

/**
 * SNYTCH — suivi créatrice de TOUT le cycle de vie de ses vidéos depuis la
 * soumission (chantier « filtres statut Mes vidéos ») : la vidéo soumise, la
 * revue admin (attente / rejet + feedback), l'approbation, la publication et le
 * paiement. EXPOSE des données déjà existantes (assignments + publications +
 * métriques Apify/YouTube + pricing) ; ne recrée AUCUN tracking, n'ajoute AUCUN
 * champ au schéma. TOUS LES PROJETS depuis le 04/12/2026 : la page était
 * réservée à Snytch (gate slug), mais Gains y menait partout — les autres
 * projets tombaient sur « indisponible ». Une sous-page de Gains, pour toutes.
 *
 * PÉRIMÈTRE : les statuts `video_submitted` et AU-DELÀ (video_submitted,
 * video_rejected, to_publish, published, paid). `todo`/`in_progress` sont exclus
 * (pas encore de vidéo soumise → restent dans les missions à faire), tout comme
 * les littéraux legacy non migrés (submitted/validated/rejected).
 *
 * SOURCE UNIQUE du GAIN + des VUES : réservés aux vidéos EN LIGNE
 * (published/paid), calculés par le MÊME moteur cappé que « Mes paiements »
 * (computeMonthlyPayout v2 / computeEarnings legacy) → plafond 150 $/vidéo (#99,
 * MAX_PAY_PER_VIDEO_EUR) à l'identique, aucune divergence. Les vues viennent de
 * assignmentViewsAndMetrics (même source que le CPM). Avant publication
 * (submitted/rejected/to_publish), ni vues ni gain (rien n'est encore généré).
 *
 * ISOLATION : filtré serveur par ctx.creatorId — une créatrice ne voit JAMAIS
 * les vidéos d'une autre. Aucun brut inutile renvoyé.
 */

/** Statut de suivi (vidéos en ligne) : actif = des métriques sont déjà remontées ;
 *  pending = vidéo publiée mais aucune métrique encore relevée (en cours de calcul). */
export type VideoTrackingStatus = "active" | "pending";

// Statut de cycle de vie exposé à la créatrice : défini avec son classement,
// dans un module pur (testable sans runtime Convex).
export type { CreatorVideoStatus } from "./creatorVideoStatus";

export type CreatorVideo = {
  id: Id<"assignments">;
  status: CreatorVideoStatus;
  /** Plateformes matérialisées (published/paid) ; vide avant publication. */
  platforms: Plateforme[];
  /** Date de publication RÉELLE ; null tant que la vidéo n'est pas en ligne. */
  publishedAt: number | null;
  /** Suivi vues (published/paid) ; null avant publication (rien à suivre). */
  trackingStatus: VideoTrackingStatus | null;
  /** Dernier compte de vues (published/paid, si métriques) ; null sinon. */
  views: number | null;
  /** Gain de CETTE vidéo, plafonné 150 (published/paid) ; null avant publication. */
  gain: number | null;
  /**
   * Devise de `gain` — celle FIGÉE sur la vidéo (son barème), sinon celle du
   * projet. Une créatrice passée du dollar à l'euro relit ses vidéos d'avant en
   * dollars (cf convex/payCurrency).
   */
  currency: string | null;
  /** Le gain a atteint le plafond 150 $ → afficher « gain max ». */
  capped: boolean;
  /**
   * FENÊTRE DE PAIE J+30 close sur au moins un post RÉMUNÉRÉ de cette vidéo :
   * ses vues continuent de monter, son gain non. `false` sur une vidéo dont la
   * fenêtre court encore, ET sur une vidéo dont la fenêtre est close sans aucun
   * relevé dedans — on n'annonce jamais un plafond qu'on n'a pas pu mesurer.
   *
   * ⚠️ DISTINCT de `capped` (plafond 150 $/vidéo). Les deux peuvent être vrais.
   */
  payWindowClosed: boolean;
  /**
   * Vues acquises APRÈS la fenêtre, donc NON rémunérées. Sert à écrire le
   * chiffre à côté du gain : « 12 400 vues hors fenêtre ». 0 tant que la fenêtre
   * court. C'est ce nombre qui empêche le plafond d'être une baisse silencieuse.
   */
  viewsOutsideWindow: number;
  /** Feedback admin de REFUS (video_rejected), si stocké ; null sinon. */
  rejectionReason: string | null;
  /** La créatrice a bien un MP4 soumis (video_submitted..published) rattaché. */
  hasSubmittedVideo: boolean;
  /** Compte GÉRÉ par l'équipe : la créatrice suit (script + post + perfs) mais ne
   *  publie pas — l'UI affiche « géré par l'équipe » au lieu d'un CTA publier. */
  managedByAdmin: boolean;
  /** Nom de campagne (script) / format — pour distinguer ses vidéos d'un coup
   *  d'œil. MÊME libellé que la mission (missionLabelFor) : aucune décomposition. */
  formatName: string;
  /** Type de format (short/carousel…) ; null pour un script. */
  formatType: string | null;
  /** Le HOOK de la vidéo (titre de la mission, axe 2) ; null sans hook. */
  hook: string | null;
  /**
   * BONUS PAR VIDÉO (en ligne seulement) : le montant d'aujourd'hui, les
   * paliers franchis, le palier suivant s'il peut encore tomber. S'AJOUTE à
   * `gain` (fixe + vues), comme dans la paie.
   */
  bonus: VideoBonusNow;
  /**
   * VIDÉO EN PLUS (à l'initiative du créateur). Son `gain` est celui d'une
   * vidéo hors forfait (vues et bonus) : la place dans le fixe qu'elle peut
   * prendre à une mission sous le minimum se joue sur le cycle entier, et se
   * lit dans Mes paiements (`perAssignment[].remplace`).
   */
  extra: boolean;
};

/** Plateformes de la vidéo (cibles matérialisées ; fallback legacy submittedPlatform). */
function videoPlatforms(a: Doc<"assignments">): Plateforme[] {
  const fromTargets = [
    ...new Set(
      (a.targets ?? [])
        .filter((t) => t.publicationId !== undefined)
        .map((t) => t.platform),
    ),
  ];
  if (fromTargets.length > 0) return fromTargets;
  return a.submittedPlatform ? [a.submittedPlatform] : [];
}

/** Exporté : la fiche publiée (convex/missionResult) relit UNE vidéo avec le même calcul. */
export async function toCreatorVideo(
  ctx: QueryCtx,
  a: Doc<"assignments">,
  status: CreatorVideoStatus,
  projectPayCurrency: string | null,
): Promise<CreatorVideo> {
  const isOnline = status === "published" || status === "paid";

  // Vues + gain UNIQUEMENT pour les vidéos en ligne : avant publication rien
  // n'est généré (ne PAS matérialiser un gain de base fantôme sur to_publish).
  let views: number | null = null;
  let gain: number | null = null;
  let capped = false;
  let payWindowClosed = false;
  let viewsOutsideWindow = 0;
  let trackingStatus: VideoTrackingStatus | null = null;
  let publishedAt: number | null = null;
  let bonus: VideoBonusNow = { amount: 0, tiers: [], next: null };

  if (isOnline) {
    const {
      totalViews,
      payableViews,
      hasPayablePost,
      hasMetrics,
      payWindowClosed: windowClosed,
      viewsOutsideWindow: outside,
      unmeasuredPayablePosts,
      bonusTierViews,
      payBlocks,
    } = await assignmentViewsAndMetrics(ctx, a);
    // Gain par vidéo — MÊME moteur cappé que Mes paiements (plafond 150 réutilisé).
    // Warmup : posts warmup EXCLUS de la paie → gain sur les seules vues PAYABLES ;
    // une vidéo entièrement warmup (hasPayablePost false) ne génère rien.
    const g = !hasPayablePost
      ? 0
      : a.pricingSnapshot
        ? computeMonthlyPayout([
            {
              assignmentId: a._id,
              snapshot: a.pricingSnapshot,
              totalViews: payableViews,
              // Même règle que la paie : une vidéo non mesurée n'est pas jugée
              // par le minimum de vues par vidéo.
              ...(unmeasuredPayablePosts > 0 ? { viewsUnmeasured: true } : {}),
              ...(a.initiative === "creator" ? { extra: true } : {}),
            },
          ]).total
        : computeEarnings(a.rateSnapshot, payableViews).total;
    // Vues AFFICHÉES = vues réelles trackées (warmup inclus) — le suivi reste
    // normal, y compris après J+30 : seul le GAIN est plafonné.
    views = hasMetrics ? totalViews : null;
    gain = g;
    capped = g >= MAX_PAY_PER_VIDEO_EUR;
    payWindowClosed = windowClosed;
    viewsOutsideWindow = outside;
    trackingStatus = hasMetrics ? "active" : "pending";
    publishedAt = assignmentPublishedAt(a);
    // BONUS PAR VIDÉO (grille du barème de la mission) — même règle que le
    // gain : une vidéo entièrement warmup ne touche rien. Le palier suivant ne
    // s'annonce que s'il peut encore tomber.
    if (hasPayablePost) {
      bonus = videoBonusNow(
        await missionVideoBonusOf(ctx, a),
        bonusTierViews,
        !windowClosed && payBlocks.length === 0,
      );
    }
  }

  const label = await missionLabelFor(ctx, a);
  return {
    id: a._id,
    status,
    platforms: videoPlatforms(a),
    publishedAt,
    trackingStatus,
    views,
    gain,
    currency: resolvePayCurrency(a.pricingSnapshot?.currency, projectPayCurrency),
    capped,
    payWindowClosed,
    viewsOutsideWindow,
    rejectionReason:
      status === "video_rejected" ? (a.videoReviewFeedback ?? null) : null,
    hasSubmittedVideo:
      a.submittedVideoStorageId !== undefined ||
      a.submittedVideoStreamUid !== undefined,
    managedByAdmin: a.managedByAdmin === true,
    formatName: label.formatName,
    formatType: label.formatType,
    hook: label.hook,
    bonus,
    extra: a.initiative === "creator",
  };
}

/**
 * Vidéos d'UNE créatrice depuis la soumission, triées par activité
 * décroissante (publishedAt pour les vidéos en ligne, fallback createdAt sinon —
 * cf assignmentPublishedAt) : les vidéos fraîchement soumises et les publiées
 * récentes remontent en tête.
 */
async function videosForCreator(
  ctx: QueryCtx,
  projectId: Id<"projects">,
  creatorId: Id<"creators">,
): Promise<CreatorVideo[]> {
  const assignments = await ctx.db
    .query("assignments")
    .withIndex("by_creator", (q) => q.eq("creatorId", creatorId))
    .collect();
  const covered = assignments
    .map((a) => ({ a, status: creatorVideoStatus(a, projectId) }))
    .filter(
      (x): x is { a: Doc<"assignments">; status: CreatorVideoStatus } =>
        x.status !== null,
    );
  covered.sort((x, y) => assignmentPublishedAt(y.a) - assignmentPublishedAt(x.a));
  const projectPay = resolvePayCurrency(null, (await ctx.db.get(projectId))?.payCurrency);
  return Promise.all(
    covered.map(({ a, status }) => toCreatorVideo(ctx, a, status, projectPay)),
  );
}

export type VideoStats = {
  /** Vidéos EN LIGNE ce mois (période courante UTC, alignée sur les paiements). */
  onlineCount: number;
  /** Vues cumulées de ces vidéos (0 pour les vidéos encore en cours de calcul). */
  totalViews: number;
  /** Gains générés ce mois (somme des gains PAR VIDÉO déjà plafonnés à 150 $). */
  totalGain: number;
};

/**
 * Récap dashboard : 3 chiffres du mois courant. Dérivé de la MÊME liste que
 * l'onglet, RESTREINT aux vidéos en ligne (published/paid) — les vidéos en
 * attente/rejetées/à publier ne comptent NI dans « en ligne » NI dans le gain
 * (sémantique #100 préservée : seules les vidéos publiées génèrent).
 */
async function videoStatsForCreator(
  ctx: QueryCtx,
  projectId: Id<"projects">,
  creatorId: Id<"creators">,
  now: number,
): Promise<VideoStats> {
  const videos = await videosForCreator(ctx, projectId, creatorId);
  const online = videos.filter(
    (v) => v.status === "published" || v.status === "paid",
  );
  const round2 = (n: number) => Math.round(n * 100) / 100;
  // Restreint au CYCLE J+30 EN COURS (fenêtre de 30 j ancrée sur le 1er post) →
  // cohérent avec « Mes paiements » (même fenêtrage). Sans firstPostAt (aucun post
  // en ligne possible), fenêtre vide.
  const creator = await ctx.db.get(creatorId);
  const firstPostAt = creator?.firstPostAt;
  const currentCycle =
    firstPostAt !== undefined ? calcCycle(firstPostAt, now).cycleIndex : null;
  const inCycle = online.filter(
    (v) =>
      v.publishedAt !== null &&
      firstPostAt !== undefined &&
      cycleIndexOf(firstPostAt, v.publishedAt) === currentCycle,
  );
  return {
    onlineCount: inCycle.length,
    totalViews: inCycle.reduce((s, v) => s + (v.views ?? 0), 0),
    totalGain: round2(inCycle.reduce((s, v) => s + (v.gain ?? 0), 0)),
  };
}

// ─── Queries (créatrice + view-as admin) ─────────────────────────────────────

/** Mes vidéos depuis la soumission. Filtré serveur par ctx.creatorId. */
export const listMyPublishedVideos = creatorQuery({
  args: {},
  handler: async (ctx) => videosForCreator(ctx, ctx.projectId, ctx.creatorId),
});

/**
 * ADMIN view-as — vidéos du créateur ciblé (lecture seule).
 *
 * Garde ARGENT : chaque ligne porte le `gain` de la vidéo. L'écran « Mes
 * vidéos » d'un espace observé est donc un écran de gains, et il se ferme comme
 * tel à un manager sans `payments.manage` (arbitrage du 12/09/2026).
 */
export const listPublishedVideosAsAdmin = adminViewAsMoneyQuery({
  args: {},
  handler: async (ctx) => videosForCreator(ctx, ctx.projectId, ctx.creatorId),
});

/** Récap dashboard — mes 3 chiffres vidéos du mois. */
export const getMyVideoStats = creatorQuery({
  args: {},
  handler: async (ctx) =>
    videoStatsForCreator(ctx, ctx.projectId, ctx.creatorId, Date.now()),
});

/** ADMIN view-as — récap vidéos du créateur ciblé (lecture seule). */
export const getVideoStatsAsAdmin = adminViewAsMoneyQuery({
  args: {},
  handler: async (ctx) =>
    videoStatsForCreator(ctx, ctx.projectId, ctx.creatorId, Date.now()),
});
