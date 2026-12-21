import { creatorQuery, creatorMutation, adminViewAsQuery } from "./functions";
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { targetInputValidator } from "./assignments";
import {
  challengeAssignments,
  challengeWinsOf,
  computeChallengeRanking,
  createChallengeAssignment,
  requireChallenge,
} from "./challenges";
import {
  challengeEndedAt,
  challengeIsOver,
  challengeStillVisible,
  progressRatio,
  viewsToTarget,
  winnerSlots,
  type WinnerRule,
} from "./challengeScore";
import { NIGHTLY_HOUR_PARIS, NIGHTLY_MINUTE_PARIS } from "./syncScope";
import { ERR, err, type ErrParams } from "./errorCodes";
import {
  creatorsTodayByScript,
  effectiveScripts,
  offeredScripts,
  scriptFullFor,
} from "./challengeScriptRules";

/**
 * DÉFIS — la face CRÉATRICE : ce qu'elle voit, et ce qu'elle peut faire.
 *
 * ⚠️ Tout ce qui sort d'ici est lu par une créatrice. Deux règles qui ne se
 * voient pas au typage :
 *
 *  1. AUCUN texte d'interface n'est composé ici. Le serveur rend des FAITS
 *     (score, rang, vues, instants) ; les phrases vivent dans
 *     `messages/{fr,en}.json` et se composent côté client, dans SA langue. Le
 *     runtime Convex n'a ni requête ni `Accept-Language` : une phrase écrite ici
 *     angliciserait une créatrice francophone, ou l'inverse.
 *  2. Le `coutReel` d'une récompense en nature n'est JAMAIS exposé — c'est ce
 *     que l'objet nous coûte, pas ce qu'il vaut pour elle. Même règle que
 *     `bonusUnlocks`, où l'oubli aurait été tout aussi invisible.
 *
 * Le classement est NOMINATIF (transparence assumée, comme le classement de
 * gains déjà en place) mais ne rend QUE des noms et des scores : jamais un
 * handle de compte, jamais une URL de post d'une autre créatrice.
 */

const DAY_MS = 86_400_000;

/** Récompense telle qu'une créatrice a le droit de la lire. */
type PublicReward = {
  type: "cash" | "nature";
  amount?: number;
  libelle?: string;
};

/**
 * Allowlist EXPLICITE de la récompense (et non `{...reward}` moins un champ) :
 * la denylist est le mécanisme qui a produit deux fuites de suite côté
 * assignations (#167, #169). On repart de rien.
 */
function publicReward(reward: Doc<"challenges">["reward"]): PublicReward {
  return reward.type === "cash"
    ? { type: "cash", amount: reward.amount }
    : { type: "nature", libelle: reward.libelle };
}

/**
 * Instant du PROCHAIN relevé nocturne, en partant de `now`.
 *
 * ⚠️ Le relevé est à 23h30 EUROPE/PARIS, et le runtime Convex tourne en UTC. On
 * ne peut donc pas ajouter « 23h30 » à un minuit UTC : selon la saison, ça
 * tomberait à 22h30 ou 00h30 heure de Paris. On balaie donc les heures UTC
 * candidates et on retient la première dont l'heure PARISIENNE vaut
 * NIGHTLY_HOUR_PARIS — le même remède que le cron lui-même, qui est horaire et
 * gardé sur l'heure de Paris (cf convex/crons.ts).
 *
 * Rendu au client pour qu'il affiche « prochain relevé dans X h » sans jamais
 * recalculer un fuseau côté navigateur.
 */
export function nextNightlySyncAt(now: number): number {
  // ⚠️ `formatToParts` et NON `format`. En français, `format` rend « 23 h » —
  // avec l'espace et le « h ». `Number("23 h")` vaut NaN, la comparaison échoue
  // TOUJOURS, et la fonction retombait sur son filet `now + 24 h` : chaque
  // créatrice se voyait annoncer un relevé à l'heure qu'il était, et une échéance
  // de « 23 h » assez plausible pour ne réveiller personne. Constaté à l'aperçu
  // visuel, pas au typage ni à la relecture.
  const parisHourOf = (ts: number): number => {
    const part = new Intl.DateTimeFormat("fr-FR", {
      hour: "2-digit",
      hour12: false,
      timeZone: "Europe/Paris",
    })
      .formatToParts(new Date(ts))
      .find((p) => p.type === "hour");
    return part ? Number(part.value) : Number.NaN;
  };
  // On part de l'heure pleine suivante et on avance heure par heure. 48 essais
  // couvrent deux jours — largement au-delà de tout décalage saisonnier.
  const HOUR = 3_600_000;
  const base = Math.floor(now / HOUR) * HOUR;
  for (let i = 0; i <= 48; i++) {
    const candidate = base + i * HOUR + NIGHTLY_MINUTE_PARIS * 60_000;
    if (candidate <= now) continue;
    if (parisHourOf(candidate) === NIGHTLY_HOUR_PARIS) return candidate;
  }
  // Filet : ne jamais rendre une date absurde si l'Intl se comportait autrement.
  return now + DAY_MS;
}

/** Le défi tel qu'une participante le lit. */
export type CreatorChallengeDTO = {
  _id: Id<"challenges">;
  name: string;
  description: string | null;
  targetViews: number;
  mode: "cumulative" | "single";
  reward: PublicReward;
  winnerRule: WinnerRule;
  /** Nombre de places, `null` pour « toutes » (pas de plafond). */
  slots: number | null;
  deadline: number;
  /** Son score, ses vidéos comptées, sa progression. */
  myScore: number;
  myVideoCount: number;
  myProgress: number;
  myViewsToTarget: number;
  /** A-t-elle gagné ? Sa récompense est alors acquise. */
  iWon: boolean;
  /** Classement NOMINATIF complet (nom + score), soi marquée. */
  ranking: {
    creatorId: string;
    name: string;
    score: number;
    rank: number;
    crossed: boolean;
    won: boolean;
    isMe: boolean;
  }[];
  /** Places déjà prises — « il reste 2 places » se dit avec ça. */
  winnersCount: number;
  /** Terminé de fait (deadline passée, places prises, ou clos par l'admin). */
  over: boolean;
  /** Le classement affiché est-il le classement d'ARRIVÉE (figé) ? */
  rankingIsFinal: boolean;
  /** Horodatage du dernier relevé qui a nourri ces chiffres. `null` si aucun. */
  lastSyncAt: number | null;
  /** Prochain relevé — « prochain relevé dans X h ». */
  nextSyncAt: number;
  /**
   * Les scripts qu'elle peut prendre, dans l'ordre de l'admin (retirés exclus).
   * `fullToday` : la limite par jour est atteinte pour ce script, et elle n'y
   * est pas encore comptée — il revient demain.
   */
  scripts: {
    id: string;
    name: string;
    text: string;
    overlayText: string | null;
    modelVideo: { url: string; views: number | null; handle: string | null } | null;
    fullToday: boolean;
  }[];
  /** Habillage du défi (`null` = aucun). */
  theme: "noel" | null;
};

/**
 * Défis VISIBLES d'une créatrice : ceux où elle est nommément inscrite ET qui
 * sont ouverts. Un brouillon n'existe pas pour elle ; un défi clos disparaît de
 * son espace (son historique reste côté admin).
 *
 * ⚠️ UN DÉFI TERMINÉ RESTE VISIBLE 7 JOURS. Le masquer à la seconde où il se
 * termine escamote précisément le moment qui compte : celui où l'on découvre qui
 * a gagné. L'émulation se joue là, pas pendant la course. Passé une semaine,
 * l'écran se libère.
 *
 * La fenêtre part de la fin RÉELLE — le premier des deux entre la deadline et la
 * clôture manuelle (`challengeEndedAt`) — et non de la seule deadline : un défi
 * clos d'avance traînerait sinon des mois.
 *
 * Un `draft` reste invisible : il n'existe pas encore pour elle.
 */
async function challengesForCreator(
  ctx: QueryCtx,
  projectId: Id<"projects">,
  creatorId: Id<"creators">,
): Promise<CreatorChallengeDTO[]> {
  const participations = await ctx.db
    .query("challengeParticipants")
    .withIndex("by_creator", (q) => q.eq("creatorId", creatorId))
    .collect();
  const now = Date.now();
  const nextSyncAt = nextNightlySyncAt(now);
  const out: CreatorChallengeDTO[] = [];

  for (const p of participations) {
    if (p.projectId !== projectId) continue;
    const c = await ctx.db.get(p.challengeId);
    if (!c || c.projectId !== projectId) continue;
    if (c.status === "draft") continue;
    // MASQUÉ — le défi existe encore côté admin (ses vidéos sont payées, ses
    // victoires dues), mais il a disparu pour elle. C'est le seul geste possible
    // quand la suppression est refusée, et il doit se voir ICI, à la lecture.
    if (c.hiddenAt !== undefined) continue;
    if (!challengeStillVisible({ deadline: c.deadline, closedAt: c.closedAt }, now)) {
      continue;
    }

    // MÊME classement que l'admin et que l'évaluation nocturne : une seule
    // implémentation, sinon le rang affiché ne serait pas celui qui décide.
    const [ranking, wins, assignments] = await Promise.all([
      computeChallengeRanking(ctx, c),
      challengeWinsOf(ctx, c._id),
      challengeAssignments(ctx, c._id),
    ]);
    const liveWins = wins.filter((w) => w.cancelledAt === undefined);
    const wonIds = new Set(liveWins.map((w) => w.creatorId as string));
    const mine = ranking.find((r) => r.creatorId === creatorId);
    const todayByScript = creatorsTodayByScript(
      assignments.map((a) => ({
        challengeScriptId: a.challengeScriptId,
        creatorId: a.creatorId,
        createdAt: a.createdAt,
        status: a.status,
      })),
      now,
    );

    // Fraîcheur : le relevé le plus récent parmi SES publications du défi. C'est
    // la date qu'on lui annonce — pas celle du run global, qui peut avoir traité
    // d'autres comptes que le sien.
    let lastSyncAt: number | null = null;
    for (const a of assignments) {
      if (a.creatorId !== creatorId) continue;
      for (const t of a.targets ?? []) {
        if (!t.publicationId) continue;
        const pub = await ctx.db.get(t.publicationId);
        const at = pub?.latestSnapshotAt;
        if (at !== undefined && (lastSyncAt === null || at > lastSyncAt)) {
          lastSyncAt = at;
        }
      }
    }

    const rule = c.winnerRule as WinnerRule;
    const slots = winnerSlots(rule);
    // CLASSEMENT D'ARRIVÉE quand il existe : après la fin, les vues montent
    // encore, et un classement recalculé changerait tout seul. Le gel est écrit
    // une fois par l'évaluation (ou la clôture) — ici on le LIT, on ne le
    // recalcule jamais.
    const finale = c.finalRanking;
    const affiche = finale
      ? finale.map((r) => ({
          creatorId: r.creatorId as string,
          name: r.name,
          score: r.score,
          videoCount: r.videoCount,
          rank: r.rank,
          crossed: r.crossed,
        }))
      : ranking;
    const mineDisplayed = affiche.find((r) => r.creatorId === creatorId);
    const overNow =
      c.status === "closed" ||
      now > challengeEndedAt({ deadline: c.deadline, closedAt: c.closedAt }) ||
      challengeIsOver({
        rule,
        existingWins: liveWins.map((w) => ({ creatorId: w.creatorId })),
        deadline: c.deadline,
        now,
      });
    out.push({
      _id: c._id,
      name: c.name,
      description: c.description ?? null,
      targetViews: c.targetViews,
      mode: c.mode as "cumulative" | "single",
      reward: publicReward(c.reward),
      winnerRule: rule,
      slots: Number.isFinite(slots) ? slots : null,
      deadline: c.deadline,
      myScore: mineDisplayed?.score ?? mine?.score ?? 0,
      myVideoCount: mineDisplayed?.videoCount ?? mine?.videoCount ?? 0,
      myProgress: progressRatio(mineDisplayed?.score ?? 0, c.targetViews),
      myViewsToTarget: viewsToTarget(mineDisplayed?.score ?? 0, c.targetViews),
      iWon: wonIds.has(creatorId),
      ranking: affiche.map((r) => ({
        creatorId: r.creatorId,
        name: r.name,
        score: r.score,
        rank: r.rank,
        crossed: r.crossed,
        won: wonIds.has(r.creatorId),
        isMe: r.creatorId === creatorId,
      })),
      winnersCount: liveWins.length,
      over: overNow,
      rankingIsFinal: finale !== undefined,
      lastSyncAt,
      nextSyncAt,
      scripts: offeredScripts(effectiveScripts(c)).map((sc) => ({
        id: sc.id,
        name: sc.name,
        text: sc.text,
        overlayText: sc.overlayText ?? null,
        modelVideo:
          sc.modelVideo !== undefined
            ? {
                url: sc.modelVideo.url,
                views: sc.modelVideo.views ?? null,
                handle: sc.modelVideo.handle ?? null,
              }
            : null,
        fullToday: scriptFullFor({
          limit: c.scriptDailyLimit,
          creatorsToday: todayByScript.get(sc.id),
          creatorId,
        }),
      })),
      theme: c.theme ?? null,
    });
  }

  // Le plus urgent d'abord — une deadline proche passe devant. Les défis
  // terminés de fait descendent : ils ne demandent plus rien.
  return out.sort(
    (a, b) => Number(a.over) - Number(b.over) || a.deadline - b.deadline,
  );
}

/** CRÉATRICE — ses défis ouverts. */
export const getMyChallenges = creatorQuery({
  args: {},
  handler: async (ctx): Promise<CreatorChallengeDTO[]> =>
    challengesForCreator(ctx, ctx.projectId, ctx.creatorId),
});

/** ADMIN view-as (lecture seule) — les défis du créateur observé. */
export const getChallengesAsAdmin = adminViewAsQuery({
  args: {},
  handler: async (ctx): Promise<CreatorChallengeDTO[]> =>
    challengesForCreator(ctx, ctx.projectId, ctx.creatorId),
});

/**
 * SOUMISSION LIBRE — la créatrice se commande une vidéo de défi.
 *
 * SANS QUOTA, et c'est le point : rien ici ne compte ses vidéos pour la limiter.
 * Le seul décompte du cœur partagé sert à choisir quel hook servir (rotation).
 * Si un jour quelqu'un veut plafonner, ce sera une décision explicite à écrire —
 * pas un effet de bord qu'on découvre.
 *
 * Elle choisit ses cibles parmi SES comptes disponibles, exactement comme
 * l'admin le fait pour une assignation ordinaire : `validateTargets` (dans le
 * cœur) refuse un compte qui n'est pas à elle, en warmup, ou archivé.
 */
export const startChallengeVideo = creatorMutation({
  args: {
    challengeId: v.id("challenges"),
    targets: v.array(targetInputValidator),
    /** Le script choisi. Absent : le premier proposé (défi à un script). */
    scriptId: v.optional(v.string()),
  },
  handler: async (
    ctx,
    args,
  ): Promise<{ assignmentId: Id<"assignments"> }> => {
    const challenge = await requireChallenge(
      ctx,
      args.challengeId,
      ctx.projectId,
    );
    if (args.targets.length === 0) {
      throw new ConvexError("Choisis au moins un compte pour publier.");
    }
    try {
      return await createChallengeAssignment(ctx as MutationCtx & { projectId: Id<"projects"> }, {
        challenge,
        creatorId: ctx.creatorId,
        targets: args.targets,
        scriptId: args.scriptId,
      });
    } catch (e) {
      // Le cœur refuse un barème dans une autre devise que la sienne avec le
      // message de l'ADMIN (« Choisis un barème en … »). Le créateur ne choisit
      // pas le barème d'un défi : on lui dit qui peut le corriger. Le refus
      // annule la mutation entière, rien de ce que le cœur a écrit ne reste.
      const data = e instanceof ConvexError ? (e.data as { code?: unknown; params?: ErrParams }) : null;
      if (data?.code === ERR.CREATOR_PAY_CURRENCY_MISMATCH && data.params) {
        const creatorCurrency = String(data.params.creatorCurrency);
        const pricingCurrency = String(data.params.pricingCurrency);
        throw err(
          ERR.CHALLENGE_CURRENCY_ASK_TEAM,
          `Ce défi paie en ${pricingCurrency} et tu es payé en ${creatorCurrency}. ` + // i18n-exempt: repli FR du code ERR_CHALLENGE_CURRENCY_ASK_TEAM
            "Préviens l'équipe pour qu'elle corrige le défi.", // i18n-exempt: repli FR du code ERR_CHALLENGE_CURRENCY_ASK_TEAM
          { creatorCurrency, pricingCurrency },
        );
      }
      throw e;
    }
  },
});
