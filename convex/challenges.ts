import {
  e2eMutation,
  permissionMutation,
  permissionQuery,
  creatorScopeFor,
  requireCreatorInScope,
  type ProjectQueryCtx,
} from "./functions";
import { isInCreatorScope } from "./creatorScope";
import { buildPricingSnapshotFor } from "./pricing";
import { payCurrencyConflict, pricingPayCurrency } from "./creatorPayCurrency";
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import {
  buildModelVideoItemsServer,
  normalizeInstructions,
  resolveManagedTargets,
  targetInputValidator,
  validateProjectFolderIds,
  validateTargets,
  DELETABLE_STATUSES,
  archiveAndDeleteAssignment,
} from "./assignments";
import { assembleNoLabels } from "./scripts";
import {
  challengeIsOver,
  newWinnersAt,
  rankParticipants,
  winnerSlots,
  type ChallengeMode,
  type ChallengeVideo,
  type Participant,
  type RankedParticipant,
  type WinnerRule,
} from "./challengeScore";
import { resolveCreatorKind } from "./roles";
import { initialMissionState } from "./videoReviewSkip";
import { ERR, err } from "./errorCodes";
import {
  creatorsTodayByScript,
  effectiveScripts,
  normalizeDailyLimit,
  offeredScripts,
  scriptFullFor,
  CHALLENGE_DAILY_LIMIT_MAX,
} from "./challengeScriptRules";
import type { Plateforme } from "./platforms";
import { assertAcceptsNewMissions } from "./accountDeletionGuard";
import { insererMission } from "./creatorActivity";

/**
 * DÉFIS — administration : création, matériel, ciblage nominatif, lecture.
 *
 * Ce module ne DÉCIDE rien du score ni des gagnantes : tout cela vit dans le
 * module pur `convex/challengeScore.ts`. Ici on collecte les faits (vidéos du
 * défi, participantes, victoires actées) et on applique ce qu'il rend. La
 * séparation n'est pas cosmétique : c'est ce qui permet de tester la règle en
 * vitest sans backend, et d'avoir la MÊME règle côté écran créatrice.
 *
 * ⚠️ AUCUNE écriture de paie ici. La prime d'une victoire est un chantier à
 * part (lot paie) ; ce module acte des victoires, il ne crédite personne.
 */

// ─── Validateurs partagés ────────────────────────────────────────────────────

const modeValidator = v.union(v.literal("cumulative"), v.literal("single"));

const winnerRuleValidator = v.union(
  v.object({ kind: v.literal("first") }),
  v.object({ kind: v.literal("topN"), n: v.number() }),
  v.object({ kind: v.literal("all") }),
);

const rewardValidator = v.object({
  type: v.union(v.literal("cash"), v.literal("nature")),
  amount: v.optional(v.number()),
  libelle: v.optional(v.string()),
  coutReel: v.optional(v.number()),
});


/**
 * Longueur MAXIMALE du script d'un défi.
 *
 * Généreuse à dessein : un script de défi est un texte complet (accroche, corps,
 * appel à l'action), parfois en deux langues. La borne n'est pas une politique
 * éditoriale, c'est un garde-fou contre un collage accidentel de mégaoctets.
 */
export const CHALLENGE_SCRIPT_MAX = 20_000;

export const CHALLENGE_NAME_MAX = 120;
export const CHALLENGE_DESCRIPTION_MAX = 1000;
/** Un défi ne peut pas admettre plus de gagnantes que le projet n'a de fiches. */
export const CHALLENGE_MAX_WINNERS = 100;

type RewardInput = {
  type: "cash" | "nature";
  amount?: number;
  libelle?: string;
  coutReel?: number;
};

/**
 * Valide une récompense. Deux formes, deux jeux de champs obligatoires, et on
 * NE STOCKE PAS les champs de l'autre forme : un `amount` traînant sur une
 * récompense en nature finirait un jour par être additionné quelque part.
 *
 * `coutReel` reste FACULTATIF sur une récompense en nature — absent, la valeur
 * s'affiche en tiret et jamais 0 (un 0 se lirait « gratuit »). Copie exacte du
 * précédent `bonusUnlocks`.
 */
function validateReward(reward: RewardInput): RewardInput {
  if (reward.type === "cash") {
    const amount = reward.amount;
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) {
      throw err(ERR.REWARD_CASH_INVALID, "Récompense monétaire : un montant strictement positif est requis.");
    }
    return { type: "cash", amount };
  }
  const libelle = (reward.libelle ?? "").trim();
  if (libelle.length === 0) {
    throw err(ERR.REWARD_KIND_INVALID, "Récompense en nature : décris ce qui est offert (ex. « iPhone 16 »).");
  }
  const coutReel = reward.coutReel;
  if (
    coutReel !== undefined &&
    (!Number.isFinite(coutReel) || coutReel < 0)
  ) {
    throw err(ERR.REWARD_REAL_COST_INVALID, "Coût réel invalide (nombre positif ou vide).");
  }
  return { type: "nature", libelle, coutReel };
}

function validateWinnerRule(rule: WinnerRule): WinnerRule {
  if (rule.kind !== "topN") return rule;
  if (!Number.isInteger(rule.n) || rule.n < 1 || rule.n > CHALLENGE_MAX_WINNERS) {
    throw err(ERR.WINNER_COUNT_INVALID, `Nombre de gagnants invalide (entier entre 1 et ${CHALLENGE_MAX_WINNERS}).`, { p1: CHALLENGE_MAX_WINNERS });
  }
  // `topN` avec n = 1 est EXACTEMENT « la première ». On normalise plutôt que de
  // laisser deux représentations du même défi cohabiter : l'écran afficherait
  // deux libellés différents pour une règle identique.
  return rule.n === 1 ? { kind: "first" } : rule;
}

function validateName(raw: string): string {
  const name = raw.trim();
  if (name.length === 0) throw err(ERR.CHALLENGE_NAME_REQUIRED, "Le défi a besoin d'un nom.");
  if (name.length > CHALLENGE_NAME_MAX) {
    throw err(ERR.CHALLENGE_NAME_TOO_LONG, `Nom trop long (max ${CHALLENGE_NAME_MAX}).`, { p1: CHALLENGE_NAME_MAX });
  }
  return name;
}

function validateDescription(raw: string | undefined): string | undefined {
  if (typeof raw !== "string") return undefined;
  const t = raw.trim();
  if (t.length === 0) return undefined;
  return t.length > CHALLENGE_DESCRIPTION_MAX
    ? t.slice(0, CHALLENGE_DESCRIPTION_MAX)
    : t;
}

function validateTargetViews(targetViews: number): number {
  // VALEUR LIBRE : aucun palier, aucun « chiffre rond » traité à part. Le seul
  // contrôle est > 0 — une barre à 0 serait franchie à l'ouverture par tout le
  // monde, y compris par qui n'a rien publié.
  if (!Number.isInteger(targetViews) || targetViews <= 0) {
    throw err(ERR.TARGET_VIEWS_INVALID, "Objectif de vues invalide : un entier strictement positif.");
  }
  return targetViews;
}

function validateDeadline(deadline: number, now: number): number {
  if (!Number.isFinite(deadline)) {
    throw err(ERR.DEADLINE_INVALID, "Deadline invalide.");
  }
  if (deadline <= now) {
    throw err(ERR.DEADLINE_IN_PAST, "La deadline doit être dans le futur.");
  }
  return deadline;
}

// ─── Matériel ────────────────────────────────────────────────────────────────

type MaterialInput = {
  campaignId: Id<"scriptCampaigns">;
  hookBrickIds: Id<"scriptBricks">[];
  fluxBrickId: Id<"scriptBricks">;
  ctaBrickId: Id<"scriptBricks">;
};

/**
 * Valide le matériel : les briques existent, appartiennent à la campagne, et
 * portent le bon `kind`. Rejette une liste de hooks vide ou dupliquée.
 *
 * ⚠️ On ne vérifie PAS que les briques sont `active`. Un défi impose son
 * matériel — c'est le sens de « toutes reçoivent le même script » — et le
 * désactiver en bibliothèque ne doit pas casser un défi en cours. C'est le même
 * arbitrage que `validateImposedCombo` côté scripts.
 */

/**
 * Normalise et borne le script libre. Une chaîne VIDE vaut « pas de script » —
 * effacer le champ doit pouvoir se faire, et un texte de zéro caractère n'est
 * pas un script.
 */
function validateScript(script: string): string | undefined {
  const t = script.trim();
  if (t === "") return undefined;
  if (t.length > CHALLENGE_SCRIPT_MAX) {
    throw err(ERR.CHALLENGE_SCRIPT_TOO_LONG, `Script trop long (${t.length} caractères, maximum ${CHALLENGE_SCRIPT_MAX}).`, { length: t.length, p2: CHALLENGE_SCRIPT_MAX });
  }
  return t;
}

/**
 * Combo servi à la n-ième soumission d'un défi : les hooks tournent, le flux et
 * le cta ne bougent pas.
 *
 * ROTATION et non tirage aléatoire : le défi doit être reproductible et
 * explicable (« ta 3ᵉ vidéo reprend le 1er hook »), et deux participantes au
 * même rang de soumission doivent recevoir le même script — c'est ce que
 * « toutes reçoivent le même matériel » veut dire. L'index est celui de la
 * soumission DE CETTE CRÉATRICE, pas un compteur global : sinon son 2ᵉ script
 * dépendrait de ce que les autres ont fait entre-temps.
 */
export function hookForSubmission(
  hookBrickIds: readonly Id<"scriptBricks">[],
  submissionIndex: number,
): Id<"scriptBricks"> {
  const i = Math.max(0, Math.floor(submissionIndex));
  return hookBrickIds[i % hookBrickIds.length];
}

/** Le script MONTÉ d'un combo de défi (labels OFF, comme partout ailleurs). */
export async function assembleChallengeScript(
  ctx: QueryCtx | MutationCtx,
  material: MaterialInput,
  hookBrickId: Id<"scriptBricks">,
): Promise<string> {
  const [hook, flux, cta] = await Promise.all([
    ctx.db.get(hookBrickId),
    ctx.db.get(material.fluxBrickId),
    ctx.db.get(material.ctaBrickId),
  ]);
  if (!hook || !flux || !cta) {
    throw err(ERR.CHALLENGE_BRICK_NOT_FOUND, "Brique du script du défi introuvable.");
  }
  return assembleNoLabels({
    hook: hook.content,
    flux: flux.content,
    cta: cta.content,
  });
}

// ─── Lecture partagée ────────────────────────────────────────────────────────

/** Le défi du projet courant, ou rejet. */
export async function requireChallenge(
  ctx: QueryCtx | MutationCtx,
  id: Id<"challenges">,
  projectId: Id<"projects">,
): Promise<Doc<"challenges">> {
  const c = await ctx.db.get(id);
  if (!c || c.projectId !== projectId) {
    throw err(ERR.CHALLENGE_NOT_FOUND, "Défi introuvable dans le projet.");
  }
  return c;
}

/**
 * Vues TOTALES d'une assignation de défi — somme de ses cibles publiées.
 *
 * Réplique délibérément COURTE de `assignmentViewsAndMetrics` (convex/pricing) :
 * on ne veut ici que `totalViews`, et importer le calcul de paie pour obtenir un
 * total de vues lierait le score du défi à l'assiette de rémunération. Les deux
 * doivent pouvoir diverger sans se casser — c'est le sens de la décision
 * « le score compte ce que la créatrice voit ».
 */
async function challengeVideoOf(
  ctx: QueryCtx,
  a: Doc<"assignments">,
): Promise<ChallengeVideo> {
  const pubIds = [
    ...(a.targets ?? []).map((t) => t.publicationId),
    a.publicationId,
  ].filter((p): p is Id<"publications"> => p !== undefined);
  let views = 0;
  const seen = new Set<string>();
  for (const pid of pubIds) {
    if (seen.has(pid)) continue;
    seen.add(pid);
    const pub = await ctx.db.get(pid);
    if (!pub) continue;
    const measured = pub.vuesLatest ?? 0;
    // Post poussé en pub : le score s'arrête au dernier relevé AVANT le
    // lancement, sinon on classerait la pub, pas la créatrice. Pas de plafond
    // J+30 ici (décision « le score compte ce que la créatrice voit »).
    if (pub.sparkAdLaunchedAt !== undefined && Date.now() >= pub.sparkAdLaunchedAt) {
      const before = await ctx.db
        .query("metricSnapshots")
        .withIndex("by_publication_and_capturedAt", (q) =>
          q.eq("publicationId", pid).lt("capturedAt", pub.sparkAdLaunchedAt!),
        )
        .order("desc")
        .first();
      views += Math.min(measured, Math.max(0, before?.vues ?? 0));
    } else {
      views += measured;
    }
  }
  return {
    views,
    published: a.status === "published" || a.status === "paid",
    removed: a.challengeRemovedAt !== undefined,
  };
}

/** Toutes les assignations rattachées à ce défi (toutes créatrices). */
export async function challengeAssignments(
  ctx: QueryCtx,
  challengeId: Id<"challenges">,
): Promise<Doc<"assignments">[]> {
  return ctx.db
    .query("assignments")
    .withIndex("by_challenge", (q) => q.eq("challengeId", challengeId))
    .collect();
}

/** Victoires actées d'un défi (annulées comprises — l'appelant filtre). */
export async function challengeWinsOf(
  ctx: QueryCtx,
  challengeId: Id<"challenges">,
): Promise<Doc<"challengeWins">[]> {
  return ctx.db
    .query("challengeWins")
    .withIndex("by_challenge", (q) => q.eq("challengeId", challengeId))
    .collect();
}

/**
 * Le CLASSEMENT d'un défi — la lecture centrale, partagée par l'écran admin,
 * l'écran créatrice et l'évaluation nocturne.
 *
 * UNE seule implémentation, et c'est le point : un classement recalculé
 * différemment côté créatrice afficherait un rang qui ne correspondrait pas à
 * celui qui décide des victoires.
 *
 * Les participantes SANS aucune vidéo y figurent (score 0) : un défi doit se
 * lire dès son ouverture, et une liste vide ne dirait pas qui a été invitée.
 */
export async function computeChallengeRanking(
  ctx: QueryCtx,
  challenge: Doc<"challenges">,
): Promise<RankedParticipant[]> {
  const [participants, assignments] = await Promise.all([
    ctx.db
      .query("challengeParticipants")
      .withIndex("by_challenge", (q) => q.eq("challengeId", challenge._id))
      .collect(),
    challengeAssignments(ctx, challenge._id),
  ]);

  const byCreator = new Map<string, ChallengeVideo[]>();
  for (const a of assignments) {
    const arr = byCreator.get(a.creatorId) ?? [];
    arr.push(await challengeVideoOf(ctx, a));
    byCreator.set(a.creatorId, arr);
  }

  const rows: Participant[] = [];
  for (const p of participants) {
    const creator = await ctx.db.get(p.creatorId);
    if (!creator) continue; // fiche supprimée : elle sort du classement
    rows.push({
      creatorId: p.creatorId,
      name: creator.name,
      videos: byCreator.get(p.creatorId) ?? [],
    });
  }
  return rankParticipants(
    rows,
    challenge.mode as ChallengeMode,
    challenge.targetViews,
  );
}

// ─── CRUD admin ──────────────────────────────────────────────────────────────

export const createChallenge = permissionMutation("challenges.money")({
  args: {
    name: v.string(),
    description: v.optional(v.string()),
    targetViews: v.number(),
    mode: modeValidator,
    reward: rewardValidator,
    winnerRule: winnerRuleValidator,
    deadline: v.number(),
    pricingId: v.id("pricings"),
    script: v.optional(v.string()),
    instructions: v.optional(v.string()),
    assetFolderIds: v.optional(v.array(v.id("assetFolders"))),
    modelVideos: v.optional(
      v.array(
        v.object({
          url: v.string(),
          title: v.optional(v.string()),
          note: v.optional(v.string()),
        }),
      ),
    ),
  },
  handler: async (ctx, args): Promise<{ challengeId: Id<"challenges"> }> => {
    const now = Date.now();
    const pricing = await ctx.db.get(args.pricingId);
    if (!pricing || pricing.projectId !== ctx.projectId) {
      throw err(ERR.PRICING_NOT_IN_PROJECT, "Barème introuvable dans le projet.");
    }
    if (pricing.status !== "active") {
      throw err(ERR.PRICING_ARCHIVED, "Barème archivé : réactive-le pour l'utiliser.");
    }
    // ⚠️ Le barème d'un défi DOIT avoir un fixe à 0. C'est la décision de paie
    // du chantier : les vidéos de défi forment leur propre groupe (payoutGroupKey
    // inclut montantFixe) et ne peuvent pas consommer le budget fixe des vidéos
    // ordinaires. Un barème à fixe non nul rouvrirait exactement la dilution
    // qu'on a écartée — refusé ici plutôt que constaté sur une feuille de paie.
    if (pricing.montantFixe !== 0) {
      throw err(
        ERR.CHALLENGE_PRICING_FIXED_NOT_ZERO,
        `Le barème d'un défi doit avoir un montant fixe de 0 (« ${pricing.name} » vaut ${pricing.montantFixe}). ` +
          "Les vidéos d'un défi sont payées au CPM, plus la prime — sans quoi elles " +
          "consommeraient le budget fixe des vidéos normales.",
        { name: pricing.name, amount: pricing.montantFixe },
      );
    }

    const challengeId = await ctx.db.insert("challenges", {
      projectId: ctx.projectId,
      name: validateName(args.name),
      description: validateDescription(args.description),
      targetViews: validateTargetViews(args.targetViews),
      mode: args.mode,
      reward: validateReward(args.reward),
      winnerRule: validateWinnerRule(args.winnerRule),
      deadline: validateDeadline(args.deadline, now),
      status: "draft",
      pricingId: args.pricingId,
      script: args.script === undefined ? undefined : validateScript(args.script),
      instructions: normalizeInstructions(args.instructions),
      assetFolderIds:
        args.assetFolderIds && args.assetFolderIds.length > 0
          ? await validateProjectFolderIds(ctx, args.assetFolderIds, ctx.projectId)
          : undefined,
      modelVideos:
        args.modelVideos && args.modelVideos.length > 0
          ? buildModelVideoItemsServer(args.modelVideos)
          : undefined,
      createdAt: now,
    });
    return { challengeId };
  },
});

/**
 * Édition d'un défi. TOUT est modifiable tant qu'il est en `draft` ; une fois
 * ouvert, l'objectif, le mode, la règle de gagnants et la récompense sont
 * VERROUILLÉS.
 *
 * Pourquoi ce verrou, et pourquoi seulement ces quatre champs : ce sont les
 * termes du contrat annoncé aux participantes. Changer la barre en cours de
 * route rendrait fausses les copies d'écran qu'elles ont déjà lues, et pourrait
 * retirer une victoire acquise — précisément ce que ce chantier garantit
 * impossible. Le nom, la description, le matériel et la deadline restent
 * modifiables : corriger une faute ou prolonger un défi ne trahit personne.
 * (Prolonger, oui ; raccourcir est refusé — cf validateDeadline ci-dessous.)
 */
export const updateChallenge = permissionMutation("challenges.money")({
  args: {
    id: v.id("challenges"),
    name: v.optional(v.string()),
    description: v.optional(v.string()),
    targetViews: v.optional(v.number()),
    mode: v.optional(modeValidator),
    reward: v.optional(rewardValidator),
    winnerRule: v.optional(winnerRuleValidator),
    deadline: v.optional(v.number()),
    script: v.optional(v.string()),
    instructions: v.optional(v.string()),
    assetFolderIds: v.optional(v.array(v.id("assetFolders"))),
    modelVideos: v.optional(
      v.array(
        v.object({
          url: v.string(),
          title: v.optional(v.string()),
          note: v.optional(v.string()),
        }),
      ),
    ),
    /** Créateurs par script et par jour ; `null` = sans limite. */
    scriptDailyLimit: v.optional(v.union(v.number(), v.null())),
    /** Habillage du défi ; `null` = aucun. */
    theme: v.optional(v.union(v.literal("noel"), v.null())),
  },
  handler: async (ctx, args): Promise<{ ok: true }> => {
    const c = await requireChallenge(ctx, args.id, ctx.projectId);
    const now = Date.now();
    const locked = c.status !== "draft";
    const patch: Partial<Doc<"challenges">> = {};

    if (args.name !== undefined) patch.name = validateName(args.name);
    if (args.description !== undefined) {
      patch.description = validateDescription(args.description);
    }
    if (args.instructions !== undefined) {
      patch.instructions = normalizeInstructions(args.instructions);
    }
    if (args.script !== undefined) {
      patch.script = validateScript(args.script);
      // Écrire un script SOLDE l'ancien matériel : un défi ne peut pas porter
      // les deux, sinon la production ne saurait pas lequel servir.
      if (c.material !== undefined) patch.material = undefined;
    }
    if (args.scriptDailyLimit !== undefined) {
      const limit = normalizeDailyLimit(args.scriptDailyLimit);
      if (limit === "invalid") {
        throw err(
          ERR.CHALLENGE_DAILY_LIMIT_INVALID,
          `La limite par jour va de 1 à ${CHALLENGE_DAILY_LIMIT_MAX} créateurs.`,
          { max: CHALLENGE_DAILY_LIMIT_MAX },
        );
      }
      patch.scriptDailyLimit = limit;
    }
    if (args.theme !== undefined) {
      patch.theme = args.theme ?? undefined;
    }
    if (args.assetFolderIds !== undefined) {
      patch.assetFolderIds =
        args.assetFolderIds.length > 0
          ? await validateProjectFolderIds(ctx, args.assetFolderIds, ctx.projectId)
          : undefined;
    }
    if (args.modelVideos !== undefined) {
      patch.modelVideos =
        args.modelVideos.length > 0
          ? buildModelVideoItemsServer(args.modelVideos)
          : undefined;
    }

    const contractual =
      args.targetViews !== undefined ||
      args.mode !== undefined ||
      args.reward !== undefined ||
      args.winnerRule !== undefined;
    if (contractual && locked) {
      throw err(
        ERR.CHALLENGE_TERMS_LOCKED,
        "Défi déjà ouvert : l'objectif, le mode, la récompense et le nombre de " +
          "gagnants ne sont plus modifiables. Ce sont les termes annoncés aux " +
          "participants.",
      );
    }
    if (args.targetViews !== undefined) {
      patch.targetViews = validateTargetViews(args.targetViews);
    }
    if (args.mode !== undefined) patch.mode = args.mode;
    if (args.reward !== undefined) patch.reward = validateReward(args.reward);
    if (args.winnerRule !== undefined) {
      patch.winnerRule = validateWinnerRule(args.winnerRule);
    }
    if (args.deadline !== undefined) {
      // Prolonger : toujours permis. RACCOURCIR un défi ouvert : refusé — ce
      // serait fermer la porte à quelqu'un qui comptait sur le temps annoncé, et
      // potentiellement empêcher une victoire déjà en train de se jouer.
      const next = validateDeadline(args.deadline, now);
      if (locked && next < c.deadline) {
        throw err(ERR.DEADLINE_ONLY_EXTENDS, "Défi déjà ouvert : la deadline peut être prolongée, pas raccourcie.");
      }
      patch.deadline = next;
    }

    await ctx.db.patch(args.id, patch);
    return { ok: true };
  },
});

/**
 * OUVERTURE d'un défi : `draft` → `active`. Le compteur part de zéro à cet
 * instant (`openedAt`), et c'est à partir de là que les participantes le voient.
 *
 * Refuse un défi sans participante : un défi que personne ne voit n'est pas un
 * défi, et l'ouvrir vide donnerait un classement vide qu'on croirait cassé.
 */
export const openChallenge = permissionMutation("challenges.run")({
  args: { id: v.id("challenges") },
  handler: async (ctx, { id }): Promise<{ ok: true }> => {
    const c = await requireChallenge(ctx, id, ctx.projectId);
    if (c.status === "active") return { ok: true }; // idempotent
    if (c.status === "closed") {
      throw err(ERR.CHALLENGE_CLOSED_FOREVER, "Défi clos : il ne se rouvre pas.");
    }
    const participants = await ctx.db
      .query("challengeParticipants")
      .withIndex("by_challenge", (q) => q.eq("challengeId", id))
      .collect();
    if (participants.length === 0) {
      throw err(ERR.CHALLENGE_NEEDS_PARTICIPANT, "Ajoute au moins un créateur avant d'ouvrir le défi.");
    }
    if (Date.now() >= c.deadline) {
      throw err(ERR.CHALLENGE_DEADLINE_PASSED, "La deadline est déjà passée : prolonge-la avant d'ouvrir.");
    }
    await ctx.db.patch(id, { status: "active", openedAt: Date.now() });
    return { ok: true };
  },
});

/** Clôture MANUELLE. La fin « de fait » (deadline, places prises) est dérivée. */
export const closeChallenge = permissionMutation("challenges.run")({
  args: { id: v.id("challenges") },
  handler: async (ctx, { id }): Promise<{ ok: true }> => {
    const c = await requireChallenge(ctx, id, ctx.projectId);
    if (c.status === "closed") return { ok: true };
    // `closedAt` est un FAIT distinct de la deadline : la fin réelle est le
    // premier des deux, et c'est elle qui ouvre la fenêtre de 7 jours pendant
    // laquelle la créatrice voit encore le résultat.
    await ctx.db.patch(id, { status: "closed", closedAt: Date.now() });
    // Le classement d'arrivée se fige ICI aussi : clore à la main termine le
    // défi, donc arrête les compteurs. Sans ça, une clôture anticipée laisserait
    // un « classement final » qui continue de bouger.
    await freezeFinalRanking(ctx, id);
    return { ok: true };
  },
});

/**
 * CE QUE PORTE UN DÉFI — les faits qui interdisent de le supprimer.
 *
 * Une vidéo PUBLIÉE porte une publication (analytics) et souvent une ligne de
 * paie ; une victoire porte un dû. Les effacer laisserait des lignes de paie
 * sans défi et des vues sans origine. Une vidéo encore À FAIRE, elle, ne porte
 * rien : personne ne l'a vue, personne ne l'a payée.
 *
 * Les statuts supprimables sont ceux d'`assignments.DELETABLE_STATUSES`, et
 * c'est VOULU : deux règles séparées finiraient par diverger, et c'est la
 * seconde qui déciderait vraiment (celle qui s'exécute au moment d'effacer).
 */
async function challengeFacts(
  ctx: MutationCtx | QueryCtx,
  id: Id<"challenges">,
): Promise<{
  videos: number;
  published: number;
  wins: number;
  deletable: Doc<"assignments">[];
}> {
  const videos = await challengeAssignments(ctx, id);
  const wins = await ctx.db
    .query("challengeWins")
    .withIndex("by_challenge", (q) => q.eq("challengeId", id))
    .collect();
  const deletable = videos.filter((a) => DELETABLE_STATUSES.has(a.status));
  return {
    videos: videos.length,
    published: videos.length - deletable.length,
    wins: wins.filter((w) => w.cancelledAt === undefined).length,
    deletable,
  };
}

/**
 * SUPPRESSION — permise tant que le défi ne porte AUCUN fait.
 *
 * Elle ne l'était que pour un brouillon, au motif qu'un défi ouvert « peut
 * porter des vidéos et des victoires ». Le motif est juste, sa portée était trop
 * large : un défi ouvert puis clos sans qu'une seule vidéo sorte ne porte rien
 * du tout, et rien ne permettait de le faire disparaître — ni de l'écran, ni de
 * l'espace des quatorze créatrices qui l'y voyaient.
 *
 * On regarde donc ce qu'il PORTE, pas son statut. Sans fait : le défi, ses
 * participantes et ses vidéos encore à faire partent ensemble. Avec des faits :
 * REFUS, et le message les compte — c'est lui qui oriente vers « masquer », le
 * geste qui fait disparaître sans rien effacer.
 */
export const deleteChallenge = permissionMutation("challenges.money")({
  args: { id: v.id("challenges") },
  handler: async (ctx, { id }): Promise<{ ok: true }> => {
    await requireChallenge(ctx, id, ctx.projectId);
    const faits = await challengeFacts(ctx, id);
    if (faits.published > 0 || faits.wins > 0) {
      const quoi = [
        faits.published > 0
          ? `${faits.published} vidéo(s) publiée(s)`
          : null,
        faits.wins > 0 ? `${faits.wins} victoire(s)` : null,
      ]
        .filter(Boolean)
        .join(" et ");
      throw err(
        ERR.CHALLENGE_DELETE_LOCKED,
        `Ce défi porte ${quoi} : les supprimer casserait le lien entre ces vidéos ` +
          "et leur cycle de paie. Masque-le plutôt — il disparaît de l'espace des " +
          "créateurs, ses vidéos et ses paiements restent intacts.",
        { published: faits.published, wins: faits.wins },
      );
    }
    // Une vidéo envoyée part en archive 30 jours, comme pour toute mission
    // supprimée (convex/deletedVideos) — jamais effacée avec le défi.
    for (const a of faits.deletable) await archiveAndDeleteAssignment(ctx, a);
    const participants = await ctx.db
      .query("challengeParticipants")
      .withIndex("by_challenge", (q) => q.eq("challengeId", id))
      .collect();
    for (const p of participants) await ctx.db.delete(p._id);
    await ctx.db.delete(id);
    return { ok: true };
  },
});

/**
 * MASQUER / RÉAFFICHER — la sortie pour un défi qu'on ne peut pas supprimer.
 *
 * Masquer ne touche à AUCUN fait : les vidéos restent publiées, payées et
 * comptées, les victoires restent dues. Seule la VISIBILITÉ change, et d'un seul
 * côté : la créatrice ne le voit plus. Côté admin il reste listé, marqué
 * « masqué » — un défi qui disparaîtrait des deux côtés serait indistinguable
 * d'un défi supprimé, et personne ne pourrait le rendre.
 */
export const setChallengeHidden = permissionMutation("challenges.run")({
  args: { id: v.id("challenges"), hidden: v.boolean() },
  handler: async (ctx, { id, hidden }): Promise<{ ok: true }> => {
    await requireChallenge(ctx, id, ctx.projectId);
    await ctx.db.patch(id, { hiddenAt: hidden ? Date.now() : undefined });
    return { ok: true };
  },
});

/** Ce que le défi porte — pour que l'écran l'annonce AVANT le clic. */
export const getChallengeFacts = permissionQuery("challenges.run")({
  args: { id: v.id("challenges") },
  handler: async (ctx, { id }) => {
    await requireChallenge(ctx, id, ctx.projectId);
    const f = await challengeFacts(ctx, id);
    const participants = await ctx.db
      .query("challengeParticipants")
      .withIndex("by_challenge", (q) => q.eq("challengeId", id))
      .collect();
    return {
      videos: f.videos,
      published: f.published,
      wins: f.wins,
      participants: participants.length,
      deletable: f.published === 0 && f.wins === 0,
    };
  },
});

// ─── Ciblage nominatif ───────────────────────────────────────────────────────

/**
 * Fixe la liste des participantes (remplace tout — le multi-select soumet
 * l'ensemble, même patron que `setAssetFolders`).
 *
 * RETIRER une participante qui a déjà produit ou gagné est REFUSÉ : ses vidéos
 * et sa victoire resteraient en base sans qu'elle figure au classement, et son
 * espace afficherait un défi auquel elle « ne participe pas ». Ajouter, en
 * revanche, reste possible à tout moment — arriver en cours de défi est un choix
 * d'organisation, pas une incohérence.
 */
export const setChallengeParticipants = permissionMutation("challenges.run")({
  args: { id: v.id("challenges"), creatorIds: v.array(v.id("creators")) },
  handler: async (ctx, { id, creatorIds }): Promise<{ ok: true }> => {
    const c = await requireChallenge(ctx, id, ctx.projectId);
    const wanted = new Set<string>(creatorIds);
    const scope = await creatorScopeFor(ctx, ctx.userId, ctx.projectId);

    for (const creatorId of wanted) {
      const creator = await ctx.db.get(creatorId as Id<"creators">);
      if (!creator || creator.projectId !== ctx.projectId) {
        throw err(ERR.CREATOR_NOT_IN_PROJECT, "Créateur introuvable dans le projet.");
      }
      await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, creator._id);
      // Les défis sont réservés aux PARTENAIRES : un talent ne publie jamais, un
      // clippeur publie le travail d'un autre. Les mêmes raisons que pour le
      // classement de gains (cf computeProjectLeaderboard).
      if (resolveCreatorKind(creator.kind) !== "partner") {
        throw err(ERR.CHALLENGE_PARTNER_ONLY, `${creator.name} n'est pas un créateur partenaire : les défis ne s'adressent qu'à eux.`, { name: creator.name });
      }
      if (creator.userId === undefined) {
        throw err(ERR.CHALLENGE_CREATOR_NOT_JOINED, `${creator.name} n'a pas encore rejoint : il ne verrait pas le défi.`, { name: creator.name });
      }
    }

    const existing = await ctx.db
      .query("challengeParticipants")
      .withIndex("by_challenge", (q) => q.eq("challengeId", id))
      .collect();
    const now = Date.now();

    for (const row of existing) {
      if (wanted.has(row.creatorId)) continue;
      // L'écran d'un manager restreint ne montre que SES créatrices : une
      // participante d'un autre marché est absente de ce qu'il soumet, et ce
      // n'est PAS une demande de retrait. On la garde.
      if (!isInCreatorScope(scope, row.creatorId)) continue;
      const hasVideos = (await challengeAssignments(ctx, id)).some(
        (a) => a.creatorId === row.creatorId,
      );
      const hasWin = (await challengeWinsOf(ctx, id)).some(
        (w) => w.creatorId === row.creatorId && w.cancelledAt === undefined,
      );
      if (hasVideos || hasWin) {
        const creator = await ctx.db.get(row.creatorId);
        throw err(ERR.CHALLENGE_PARTICIPANT_LOCKED, `${creator?.name ?? "Ce créateur"} a déjà participé à ce défi : il ne peut plus en être retiré.`, { name: creator?.name ?? "Ce créateur" });
      }
      await ctx.db.delete(row._id);
    }

    // UNE DEVISE PAR CRÉATEUR (cf convex/creatorPayCurrency) : un participant
    // payé dans une autre devise que le barème du défi serait refusé à sa
    // première vidéo, avec un message qu'il ne peut pas suivre. On le refuse
    // ici, à l'inscription. Seuls les AJOUTS sont contrôlés : un participant
    // déjà inscrit ne doit pas empêcher d'enregistrer la liste.
    const pricing = await ctx.db.get(c.pricingId);
    const project = await ctx.db.get(ctx.projectId);
    const challengeCurrency =
      pricing && project ? pricingPayCurrency(pricing, project) : null;

    const already = new Set(existing.map((r) => r.creatorId as string));
    for (const creatorId of wanted) {
      if (already.has(creatorId)) continue;
      const creator = (await ctx.db.get(creatorId as Id<"creators">))!;
      const conflict = project
        ? await payCurrencyConflict(ctx, creator, project, challengeCurrency)
        : null;
      if (conflict) {
        throw err(
          ERR.CHALLENGE_PARTICIPANT_CURRENCY_MISMATCH,
          `${creator.name} est payé en ${conflict.creatorCurrency} : il ne peut pas participer à un défi dont le barème est en ${conflict.pricingCurrency}.`, // i18n-exempt: repli FR du code ERR_CHALLENGE_PARTICIPANT_CURRENCY_MISMATCH
          { name: creator.name, creatorCurrency: conflict.creatorCurrency, pricingCurrency: conflict.pricingCurrency },
        );
      }
      await ctx.db.insert("challengeParticipants", {
        projectId: c.projectId,
        challengeId: id,
        creatorId: creatorId as Id<"creators">,
        addedAt: now,
      });
    }
    return { ok: true };
  },
});


/**
 * FIGE le classement d'arrivée — une seule fois, jamais réécrit.
 *
 * ⚠️ Les vues d'un post montent encore pendant des semaines après la fin d'un
 * défi. Sans ce gel, le « classement final » changerait après coup : une
 * créatrice remonterait d'une place trois jours plus tard, et le classement
 * d'arrivée cesserait d'en être un. Le score des GAGNANTES, lui, était déjà figé
 * (`scoreAtWin`) ; c'est le reste du tableau qui manquait.
 *
 * Idempotent : un défi qui a déjà son classement ne le rejoue pas.
 */
export async function freezeFinalRanking(
  ctx: MutationCtx,
  challengeId: Id<"challenges">,
): Promise<void> {
  const c = await ctx.db.get(challengeId);
  if (!c || c.finalRanking !== undefined) return;
  const ranking = await computeChallengeRanking(ctx, c);
  await ctx.db.patch(challengeId, {
    finalRanking: ranking.map((r) => ({
      creatorId: r.creatorId as Id<"creators">,
      name: r.name,
      score: r.score,
      videoCount: r.videoCount,
      rank: r.rank,
      crossed: r.crossed,
    })),
    finalRankingAt: Date.now(),
  });
}

// ─── Créer une VIDÉO de défi — le cœur partagé ───────────────────────────────

/**
 * Crée UNE assignation rattachée à un défi.
 *
 * CŒUR PARTAGÉ : l'admin l'appelle pour amorcer ou dépanner, la créatrice
 * l'appellera depuis son espace (soumission libre, sans quota). Une seule
 * implémentation — deux chemins d'écriture divergeraient sur les points qui
 * comptent, et ce sont précisément ceux qui ne se voient pas :
 *
 *   1. `challengeId` — c'est LUI qui fait entrer la vidéo dans le score.
 *   2. le MÊME script pour toutes les participantes, autant de vidéos qu'elles
 *      veulent (script libre, sans combinaison — cf plus bas).
 *   3. le `pricingSnapshot` du barème DÉDIÉ du défi (fixe nul) — groupe de paie
 *      séparé, le budget fixe des vidéos ordinaires reste intact.
 *
 * Le hook servi tourne selon le RANG de soumission de CETTE créatrice.
 */
export async function createChallengeAssignment(
  ctx: MutationCtx & { projectId: Id<"projects"> },
  input: {
    challenge: Doc<"challenges">;
    creatorId: Id<"creators">;
    targets: { platform: Plateforme; accountId: Id<"comptes"> }[];
    /** Échéance de production. Défaut : la deadline du défi. */
    dueDate?: number;
    postDate?: number;
    /**
     * Le script CHOISI (`challenges.scripts[].id`). Absent : le premier script
     * proposé — c'est le cas d'un défi à un seul script, et des appels admin.
     */
    scriptId?: string;
  },
): Promise<{ assignmentId: Id<"assignments"> }> {
  const { challenge } = input;
  if (challenge.status !== "active") {
    throw challenge.status === "draft"
      ? err(ERR.CHALLENGE_NOT_OPEN_YET, "Ce défi n'est pas encore ouvert.")
      : err(ERR.CHALLENGE_CLOSED, "Ce défi est clos : il n'accepte plus de vidéo.");
  }
  if (Date.now() > challenge.deadline) {
    throw err(ERR.CHALLENGE_DEADLINE_OVER, "La deadline de ce défi est passée.");
  }
  const participation = await ctx.db
    .query("challengeParticipants")
    .withIndex("by_challenge_creator", (q) =>
      q.eq("challengeId", challenge._id).eq("creatorId", input.creatorId),
    )
    .first();
  if (!participation) {
    throw err(ERR.CHALLENGE_NOT_PARTICIPANT, "Ce créateur ne participe pas à ce défi.");
  }
  // LE SCRIPT — choisi par le créateur parmi ceux que le défi propose encore.
  const offered = offeredScripts(effectiveScripts(challenge));
  if (offered.length === 0) {
    throw err(
      ERR.CHALLENGE_NO_SCRIPT,
      "Ce défi n'a pas encore de script : écris-le avant d'y produire.",
    );
  }
  const chosen =
    input.scriptId === undefined
      ? offered[0]
      : offered.find((s) => s.id === input.scriptId);
  if (chosen === undefined) {
    throw err(ERR.CHALLENGE_SCRIPT_NOT_FOUND, "Ce script n'est plus proposé dans le défi.");
  }
  if (challenge.scriptDailyLimit !== undefined) {
    const today = creatorsTodayByScript(
      (await challengeAssignments(ctx, challenge._id)).map((a) => ({
        challengeScriptId: a.challengeScriptId,
        creatorId: a.creatorId,
        createdAt: a.createdAt,
        status: a.status,
      })),
      Date.now(),
    );
    if (
      scriptFullFor({
        limit: challenge.scriptDailyLimit,
        creatorsToday: today.get(chosen.id),
        creatorId: input.creatorId,
      })
    ) {
      throw err(
        ERR.CHALLENGE_SCRIPT_FULL_TODAY,
        "Ce script est complet aujourd'hui : choisis-en un autre, il revient demain.",
      );
    }
  }

  await validateTargets(ctx, ctx.projectId, input.creatorId, input.targets);
  const { managed } = await resolveManagedTargets(
    ctx,
    ctx.projectId,
    input.creatorId,
    input.targets,
  );

  // La créatrice doit être payée dans la devise du barème du défi — sa prime
  // aussi y est exprimée (cf convex/creatorPayCurrency).
  const participant = await ctx.db.get(input.creatorId);
  if (!participant || participant.projectId !== ctx.projectId) {
    throw err(ERR.CREATOR_NOT_IN_PROJECT, "Créateur introuvable dans le projet.");
  }
  await assertAcceptsNewMissions(ctx, participant);
  const pricingSnapshot = await buildPricingSnapshotFor(
    ctx,
    ctx.projectId,
    challenge.pricingId,
    participant,
  );

  const now = Date.now();
  const assignmentId = await insererMission(ctx, {
    projectId: ctx.projectId,
    creatorId: input.creatorId,
    challengeId: challenge._id,
    // LE SCRIPT EST RECOPIÉ, pas référencé : corriger celui du défi ne réécrit
    // pas le brief d'une créatrice qui a déjà commencé. Même propriété que
    // l'`assembledScript` figé d'avant.
    freeScript: chosen.text,
    challengeScriptId: chosen.id,
    ...(chosen.overlayText !== undefined ? { overlayText: chosen.overlayText } : {}),
    // NI `scriptCombo`, NI `comboKey`, NI `comboImposed` : sans combinaison, il
    // n'y a plus rien à imposer. Le tirage et le délai du projet ne lisent que
    // les combos — deux vidéos de défi d'une même créatrice ne se gênent donc
    // pas, et ce n'est pas un flag qui le permet, c'est l'absence de clé.
    targets: input.targets,
    dueDate: input.dueDate ?? challenge.deadline,
    // Compte géré, ou créatrice de confiance → direct « à publier »
    // (cf convex/videoReviewSkip).
    ...initialMissionState(managed, participant),
    // `rateSnapshot` est un placeholder neutre : Guard C (pricingSnapshot
    // présent) garantit qu'il n'est jamais lu pour la paie. Même convention que
    // `assignScriptCampaign`.
    rateSnapshot: { basePerPost: 0 },
    pricingSnapshot,
    // Le matériel du défi est recopié sur CHAQUE vidéo : la créatrice le lit
    // dans son brief, là où elle lit déjà tout le reste.
    ...(challenge.instructions !== undefined
      ? { instructions: challenge.instructions }
      : {}),
    ...(challenge.assetFolderIds && challenge.assetFolderIds.length > 0
      ? { assetFolderIds: challenge.assetFolderIds }
      : {}),
    // La vidéo à copier DU SCRIPT passe en tête, devant celles du défi.
    ...(() => {
      const models = [
        ...(chosen.modelVideo !== undefined
          ? [{ id: `script-${chosen.id}`, url: chosen.modelVideo.url, addedAt: now }]
          : []),
        ...(challenge.modelVideos ?? []),
      ];
      return models.length > 0 ? { modelVideos: models } : {};
    })(),
    ...(input.postDate !== undefined ? { postDate: input.postDate } : {}),
    createdAt: now,
  });
  return { assignmentId };
}

/**
 * ADMIN — commande une vidéo de défi à une participante. Sert à amorcer (donner
 * le coup d'envoi) et à dépanner ; le chemin normal est la soumission libre
 * depuis l'espace de la créatrice, qui appelle le MÊME cœur.
 */
export const assignChallengeVideo = permissionMutation("challenges.run")({
  args: {
    challengeId: v.id("challenges"),
    creatorId: v.id("creators"),
    targets: v.array(targetInputValidator),
    postDate: v.optional(v.number()),
    scriptId: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<{ assignmentId: Id<"assignments"> }> => {
    const challenge = await requireChallenge(ctx, args.challengeId, ctx.projectId);
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, args.creatorId);
    return createChallengeAssignment(ctx, {
      challenge,
      creatorId: args.creatorId,
      targets: args.targets,
      postDate: args.postDate,
      scriptId: args.scriptId,
    });
  },
});

/**
 * ADMIN — RETIRE une vidéo du défi. Elle reste PUBLIÉE, PAYÉE et TRACKÉE : seul
 * son apport au score disparaît.
 *
 * C'est le seul levier de retrait, et il existe parce que le seul autre moyen de
 * faire baisser un score serait `deletePublication` — qui effacerait
 * l'historique, les relevés et la trace de paie. Un instrument beaucoup trop
 * lourd pour dire « celle-ci ne compte pas dans le défi ».
 *
 * ⚠️ Ne reprend AUCUNE victoire : une victoire acquise sur un score qui retombe
 * reste acquise (cf challengeScore). Pour la reprendre, il y a l'annulation
 * explicite, avec motif.
 */
export const setChallengeVideoRemoved = permissionMutation("challenges.run")({
  args: { assignmentId: v.id("assignments"), removed: v.boolean() },
  handler: async (ctx, { assignmentId, removed }): Promise<{ ok: true }> => {
    const a = await ctx.db.get(assignmentId);
    if (!a || a.projectId !== ctx.projectId) {
      throw err(ERR.ASSIGNMENT_NOT_FOUND, "Assignation introuvable.");
    }
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, a.creatorId);
    if (a.challengeId === undefined) {
      throw err(ERR.VIDEO_NOT_IN_CHALLENGE, "Cette vidéo ne relève d'aucun défi.");
    }
    await ctx.db.patch(assignmentId, {
      challengeRemovedAt: removed ? Date.now() : undefined,
    });
    return { ok: true };
  },
});

// ─── Lectures admin ──────────────────────────────────────────────────────────

/** Résumé d'un défi pour la liste admin (aucun calcul de score : c'est cher). */
export const listChallenges = permissionQuery("challenges.run")({
  args: {},
  handler: (ctx) => listChallengesCore(ctx),
});

/** Le calcul de l'écran Défis — appelé par la query ci-dessus ET par l'outil MCP `defis`. */
export async function listChallengesCore(ctx: ProjectQueryCtx) {
    const rows = await ctx.db
      .query("challenges")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    const now = Date.now();
    const project = await ctx.db.get(ctx.projectId);
    return Promise.all(
      rows
        .sort((a, b) => b.createdAt - a.createdAt)
        .map(async (c) => {
          const pricing = await ctx.db.get(c.pricingId);
          const [participants, wins] = await Promise.all([
            ctx.db
              .query("challengeParticipants")
              .withIndex("by_challenge", (q) => q.eq("challengeId", c._id))
              .collect(),
            challengeWinsOf(ctx, c._id),
          ]);
          const liveWins = wins.filter((w) => w.cancelledAt === undefined);
          return {
            _id: c._id,
            name: c.name,
            status: c.status,
            hiddenAt: c.hiddenAt ?? null,
            mode: c.mode,
            targetViews: c.targetViews,
            deadline: c.deadline,
            reward: c.reward,
            // Devise de la prime = celle du barème du défi (cf convex/payCurrency).
            currency: pricing ? pricingPayCurrency(pricing, project) : (project?.payCurrency ?? null),
            winnerRule: c.winnerRule,
            participantCount: participants.length,
            winCount: liveWins.length,
            slots: winnerSlots(c.winnerRule as WinnerRule),
            over: challengeIsOver({
              rule: c.winnerRule as WinnerRule,
              existingWins: liveWins.map((w) => ({ creatorId: w.creatorId })),
              deadline: c.deadline,
              now,
            }),
          };
        }),
    );
}

/** Détail admin : réglages, participantes, classement, victoires, vidéos. */
export const getChallenge = permissionQuery("challenges.run")({
  args: { id: v.id("challenges") },
  handler: (ctx, args) => getChallengeCore(ctx, args),
});

/** Le calcul de l'écran Défis — appelé par la query ci-dessus ET par l'outil MCP `defis`. */
export async function getChallengeCore(ctx: ProjectQueryCtx, { id }: { id: Id<"challenges"> }) {
    const c = await ctx.db.get(id);
    if (!c || c.projectId !== ctx.projectId) return null;
    const [ranking, wins, assignments, pricing] = await Promise.all([
      computeChallengeRanking(ctx, c),
      challengeWinsOf(ctx, c._id),
      challengeAssignments(ctx, c._id),
      ctx.db.get(c.pricingId),
    ]);
    const creatorName = new Map<string, string>();
    for (const r of ranking) creatorName.set(r.creatorId, r.name);

    const videos = await Promise.all(
      assignments.map(async (a) => {
        const v0 = await challengeVideoOf(ctx, a);
        const creator = await ctx.db.get(a.creatorId);
        return {
          assignmentId: a._id,
          creatorId: a.creatorId,
          creatorName:
            creator?.name ?? a.creatorNameSnapshot ?? "Créateur supprimé",
          scriptId: a.challengeScriptId ?? null,
          status: a.status,
          views: v0.views,
          counted: v0.published && v0.removed !== true,
          removedAt: a.challengeRemovedAt ?? null,
          publishedUrls: (a.targets ?? [])
            .map((t) => t.publishedUrl)
            .filter((u): u is string => typeof u === "string"),
        };
      }),
    );

    return {
      challenge: {
        _id: c._id,
        name: c.name,
        description: c.description ?? null,
        targetViews: c.targetViews,
        mode: c.mode,
        reward: c.reward,
        winnerRule: c.winnerRule,
        deadline: c.deadline,
        status: c.status,
        openedAt: c.openedAt ?? null,
        hiddenAt: c.hiddenAt ?? null,
        script: c.script ?? null,
        /**
         * Les scripts proposés (retirés compris, marqués), chacun avec ce que
         * ses vidéos ont donné. Un défi d'avant se lit comme un défi à un script.
         */
        scripts: effectiveScripts(c).map((sc) => {
          const own = videos.filter(
            (v) => v.scriptId === sc.id && v.status !== "cancelled",
          );
          const counted = own.filter((v) => v.counted);
          return {
            id: sc.id,
            name: sc.name,
            text: sc.text,
            overlayText: sc.overlayText ?? null,
            modelVideo: sc.modelVideo ?? null,
            withdrawnAt: sc.withdrawnAt ?? null,
            creatorCount: new Set(own.map((v) => v.creatorId as string)).size,
            videoCount: own.length,
            views: counted.reduce((acc, v) => acc + v.views, 0),
            bestViews: counted.reduce((acc, v) => Math.max(acc, v.views), 0),
          };
        }),
        scriptDailyLimit: c.scriptDailyLimit ?? null,
        theme: c.theme ?? null,
        /**
         * ANCIEN FORMAT — le défi porte encore des briques et pas de script.
         *
         * On ne convertit PAS en silence : 41 hooks en rotation ne se replient
         * pas sur un texte unique sans perdre quarante d'entre eux. L'écran le
         * DIT, propose le premier hook monté comme point de départ, et c'est
         * l'admin qui décide. Une conversion automatique aurait effacé du
         * travail en croyant rendre service.
         */
        legacy:
          c.material !== undefined && c.script === undefined
            ? {
                hookCount: c.material.hookBrickIds.length,
                brouillon: await assembleChallengeScript(
                  ctx,
                  c.material,
                  c.material.hookBrickIds[0],
                ).catch(() => ""),
              }
            : null,
        modelVideos: c.modelVideos ?? [],
        instructions: c.instructions ?? null,
        assetFolderIds: c.assetFolderIds ?? [],
        pricingId: c.pricingId,
        pricingName: pricing?.name ?? null,
        // Devise de la prime et des vidéos du défi = celle de son barème.
        currency: pricing
          ? pricingPayCurrency(pricing, await ctx.db.get(ctx.projectId))
          : ((await ctx.db.get(ctx.projectId))?.payCurrency ?? null),
      },
      ranking,
      wins: wins
        .sort((a, b) => a.position - b.position)
        .map((w) => ({
          _id: w._id,
          creatorId: w.creatorId,
          creatorName: creatorName.get(w.creatorId) ?? "—",
          wonAt: w.wonAt,
          scoreAtWin: w.scoreAtWin,
          position: w.position,
          reward: w.reward,
          cancelledAt: w.cancelledAt ?? null,
          cancelReason: w.cancelReason ?? null,
        })),
      videos: videos.sort((a, b) => b.views - a.views),
      participantIds: ranking.map((r) => r.creatorId),
    };
}

/**
 * Barèmes ÉLIGIBLES à un défi : actifs et à fixe nul. Sert le sélecteur de la
 * modale — proposer un barème que la création refusera ensuite serait une
 * impasse offerte à l'admin.
 */
export const listChallengePricings = permissionQuery("challenges.money")({
  args: {},
  handler: async (ctx) => {
    const project = await ctx.db.get(ctx.projectId);
    const rows = await ctx.db
      .query("pricings")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    return rows
      .filter((p) => p.status === "active" && p.montantFixe === 0)
      .sort((a, b) => a.name.localeCompare(b.name, "fr"))
      .map((p) => ({
        _id: p._id,
        name: p.name,
        tauxCPM: p.tauxCPM,
        // La prime du défi sera dans cette devise, et seules les créatrices
        // payées dedans pourront y produire.
        currency: pricingPayCurrency(p, project),
      }));
  },
});

/** Ce que l'évaluation NOCTURNE appliquera — exposé pour l'écran admin. */
export const previewChallengeWinners = permissionQuery("challenges.run")({
  args: { id: v.id("challenges") },
  handler: (ctx, args) => previewChallengeWinnersCore(ctx, args),
});

/** Le calcul de l'écran Défis — appelé par la query ci-dessus ET par l'outil MCP `defis`. */
export async function previewChallengeWinnersCore(ctx: ProjectQueryCtx, { id }: { id: Id<"challenges"> }) {
    const c = await ctx.db.get(id);
    if (!c || c.projectId !== ctx.projectId) return null;
    const [ranking, wins] = await Promise.all([
      computeChallengeRanking(ctx, c),
      challengeWinsOf(ctx, c._id),
    ]);
    const now = Date.now();
    return {
      wouldWin: newWinnersAt({
        ranked: ranking,
        rule: c.winnerRule as WinnerRule,
        existingWins: wins.map((w) => ({
          creatorId: w.creatorId,
          cancelled: w.cancelledAt !== undefined,
        })),
        at: now,
        deadline: c.deadline,
      }).map((r) => ({ creatorId: r.creatorId, name: r.name, score: r.score })),
    };
}

// ─── Nettoyage e2e ───────────────────────────────────────────────────────────

/**
 * E2E — repositionne la deadline d'un défi, y compris DANS LE PASSÉ.
 *
 * La mutation de production refuse de raccourcir la deadline d'un défi ouvert,
 * et c'est une règle qu'on tient à garder. Il faut donc un moyen de faire
 * VOYAGER LE TEMPS pour vérifier ce qui se passe une fois la deadline franchie —
 * autrement ce comportement ne serait jamais exercé.
 *
 * ⚠️ Ce raccourci ne court-circuite AUCUNE des règles testées : c'est bien
 * `newWinnersAt` qui décide, avec la vraie deadline lue en base. Le helper
 * déplace l'horloge, pas la logique.
 */
export const e2eSetChallengeDeadline = e2eMutation({
  args: { id: v.id("challenges"), deadline: v.number() },
  handler: async (ctx, { id, deadline }): Promise<{ ok: true }> => {
    await ctx.db.patch(id, { deadline });
    return { ok: true };
  },
});

export const cleanupTestChallenges = e2eMutation({
  args: {},
  handler: async (ctx): Promise<{ deleted: number }> => {
    const rows = await ctx.db.query("challenges").collect();
    let deleted = 0;
    for (const c of rows) {
      if (!c.name.startsWith("[E2E_TEST]")) continue;
      for (const p of await ctx.db
        .query("challengeParticipants")
        .withIndex("by_challenge", (q) => q.eq("challengeId", c._id))
        .collect()) {
        await ctx.db.delete(p._id);
      }
      for (const w of await ctx.db
        .query("challengeWins")
        .withIndex("by_challenge", (q) => q.eq("challengeId", c._id))
        .collect()) {
        await ctx.db.delete(w._id);
      }
      await ctx.db.delete(c._id);
      deleted += 1;
    }
    return { deleted };
  },
});
