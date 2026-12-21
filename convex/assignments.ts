import {
  adminViewAsClipperQuery,
  adminViewAsQuery,
  clipperMutation,
  clipperQuery,
  creatorMutation,
  creatorQuery,
  e2eMutation,
  permissionMutation,
  permissionQuery,
  requireCreatorInScope,
  creatorScopeFor,
  type ProjectMutationCtx,
  type ProjectQueryCtx,
} from "./functions";
import { filterByCreatorScope } from "./creatorScope";
import {
  CLIPPER_ASSIGNMENT_FIELDS,
  pickClipperAssignment,
} from "./clipperAssignmentFields";
import { withResolvedExamples } from "./formats";
import { formatDayMonthFr } from "./dateFr";
import { normalizeRemunere } from "./remunerate";
import { isValidPostWindow } from "./postWindow";
import { endOfParisDay } from "./missionOpsPlan";
import { detectPostUrlPlatform, isAccountOnlyUrl, postKeyOf } from "./postUrlShape";
import { assertPostUrlNotLinked } from "./postDuplicateGuard";
import {
  isFormatAllowedOnPlatform,
  publicationPayContext,
  lockedMessage,
  lockedParams,
  retrackPublication,
} from "./publications";
import { isScriptZonesEnabled } from "./scriptZonesSetting";
import { hookLibreDuTexte, hookLibreOf, type HookLibre } from "./hookLibre";
import { briqueRemplie, ficheCreatrice, valeursDuScenario, type FicheCreatrice } from "./scenarioScript";
import { remplirVariables, type ValeursFiche } from "./scenarioFiche";
import { scenarioDeMission } from "./scenarioMission";
import { tournageDe } from "./scenarioTournage";
import { lienDeLaMission } from "./scenarioTournageRegles";
import {
  CREATOR_ASSIGNMENT_FIELDS,
  pickCreatorAssignment,
} from "./creatorAssignmentFields";
import {
  accrueBaseLineItem,
  accrueClipLineItem,
  upsertBonusLineItem,
  computeEarnings,
  getOrCreatePayment,
  periodOf,
} from "./payments";
import {
  assignmentPublishedAt,
  assignmentViewsAndMetrics,
  buildPricingSnapshotFor,
  loadVideoBonusGrids,
  publicationOwnerAssignment,
  syncBonusUnlocks,
} from "./pricing";
import { markRushPublishedForAssignment } from "./rushes";
import { isAccountAvailable, warmupTargetDaysOf } from "./warmup";
import {
  canAddPublishedTarget,
  canAddTarget,
  isTargetAccountLocked,
  resolvePublishedTargetDate,
  targetAccountRefusal,
  targetAddRefusal,
} from "./targetAccountSwap";
import { effectiveStatus } from "./comptes";
import { isStrictAccountValidationFor } from "./projects";
import { countOnHandle, ownerIsClipper, publicationsInRange } from "./clipQuota";
import { completedPostedAt, plannedDayStart, representativePostedAt } from "./calendarStatus";
import { COMBO_FREEING_STATUSES } from "./comboFreeing";
import { statutARetablir } from "./missionAbandon";
import { hasSubmittedVideo } from "./assignmentVideo";
import { archiveSubmittedVideo } from "./deletedVideos";
import { poserVideoSoumise } from "./videoSubmission";
import { applyRetouch, clearRetouch } from "./videoRetouch";
import { enregistrerDecision, supprimerDecisionsDe } from "./videoReviews";
import { supprimerEchecsDe } from "./videoSendFailures";
import { addRejectionMessage, deleteThreadOf } from "./missionThread";
import { buildZoneMap } from "./creatorDay";
import { creatorZoneOnly } from "./creatorTimezone";
import { ERR, err } from "./errorCodes";
import {
  accountPhaseAt,
  postsPerDayAt,
  quotaRefusal,
  utcDayRange,
} from "./accountPhase";
import {
  deleteStorageBestEffort,
  purgePublicationImage,
} from "./storageCleanup";
// Statuts « balle au créateur » — source unique partagée avec le cron de rappel.
import { UNFINISHED_STATUSES } from "./emails";
import { internal } from "./_generated/api";
import { internalMutation, internalQuery } from "./_generated/server";
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import {
  lectureMemorisee,
  missionLabelFor,
  type LectureDoc,
} from "./missionLabel";
import { missionVideoBonusOf } from "./missionVideoBonus";
import { payBlockNeedsAccount, postPayBlock } from "./missionPayBlock";
import { resolveCreatorPricing } from "./creatorPricing";
import { initialMissionState } from "./videoReviewSkip";
import { PLATEFORMES, plateformeValidator, type Plateforme } from "./platforms";
import {
  remettreTexteDe,
  sortirTexteDe,
  supprimerTexteDuCombo,
  texteDeMission,
  texteDuCombo,
} from "./assignmentScriptText";
import { delierPublicationsDe } from "./publicationLinks";
import { assertAcceptsNewMissions } from "./accountDeletionGuard";
import { urlSelonType, urlVideo } from "./r2";
import { insererMission, patcherMission, supprimerMission } from "./creatorActivity";

/**
 * P7 Portail créateur — assignments. ISOLATION serveur non négociable : toutes
 * les fonctions creator (creatorQuery/creatorMutation) ne renvoient/touchent
 * QUE les rows du creator courant (ctx.creatorId). Les fonctions admin
 * (gardées par bloc) sont inaccessibles au rôle creator.
 */

/** Cible d'assignment à la création : 1 compte (du créateur) sur 1 plateforme. */
export const targetInputValidator = v.object({
  platform: plateformeValidator,
  accountId: v.id("comptes"),
});


/**
 * Chantier C — valide les CIBLES d'un assignment à la création : au moins une,
 * au plus une par plateforme (plateformes UNIQUES), chaque compte appartenant AU créateur (et au projet), de
 * la BONNE plateforme, et DISPONIBLE (isAccountAvailable = warmup terminé). Un
 * compte en warmup ne peut JAMAIS être une cible.
 */
export async function validateTargets(
  ctx: MutationCtx,
  projectId: Id<"projects">,
  creatorId: Id<"creators">,
  targets: { platform: Plateforme; accountId: Id<"comptes"> }[],
): Promise<void> {
  if (targets.length < 1 || targets.length > PLATEFORMES.length) {
    throw err(ERR.TARGETS_COUNT, "Un assignment porte au moins une cible, et une seule par plateforme.");
  }
  // Régime du PROJET (convex/accountValidation) : en strict, un compte n'est
  // ciblable que s'il est "actif" (validé admin) ; en souple, warmup terminé
  // suffit. MÊME lecture qu'à la publication (confirmPublicationCore).
  const strict = await isStrictAccountValidationFor(ctx, projectId);
  const seen = new Set<Plateforme>();
  for (const t of targets) {
    if (seen.has(t.platform)) {
      throw err(ERR.TARGET_PLATFORM_DUPLICATE, `Une seule cible par plateforme (${t.platform} en double).`, { platform: t.platform });
    }
    seen.add(t.platform);
    const compte = await ctx.db.get(t.accountId);
    if (
      !compte ||
      compte.projectId !== projectId ||
      compte.creatorId !== creatorId
    ) {
      throw err(ERR.TARGET_ACCOUNT_NOT_FOUND_FOR_CREATOR, "Compte cible introuvable pour ce créateur.");
    }
    if (compte.plateforme !== t.platform) {
      throw err(ERR.ACCOUNT_WRONG_PLATFORM, `Le compte ${compte.handle} n'est pas un compte ${t.platform}.`, { handle: compte.handle, platform: t.platform });
    }
    if (
      !isAccountAvailable(
        compte,
        warmupTargetDaysOf((await ctx.db.get(projectId)) ?? {}),
        { strict },
      )
    ) {
      throw err(
        ERR.ACCOUNT_UNAVAILABLE,
        `Le compte ${compte.handle} n'est pas disponible (warmup en cours ou compte non validé).`,
        { handle: compte.handle },
      );
    }
  }
}

/**
 * Comptes GÉRÉS PAR L'ÉQUIPE — SOURCE UNIQUE de détection des cibles gérées,
 * PARTAGÉE par assignFormat ET assignScriptCampaign. (Extraite pour tuer la
 * dérive #107 : le court-circuit géré n'avait été posé que sur le chemin format,
 * laissant le chemin script — primaire côté Snytch — insérer en dur `todo` sans
 * flag.) IMPOSE l'homogénéité : une mission ne mélange pas cibles gérées et non
 * gérées (sinon « qui publie ? » est ambigu). Appelée APRÈS validateTargets
 * (existence/appartenance/disponibilité déjà garanties) ; (projectId, creatorId)
 * re-vérifiés en défense en profondeur, MÊME rejet que validateTargets →
 * behavior-preserving. Renvoie `managed` : true ⇒ l'assignment part DIRECT en
 * to_publish + managedByAdmin (l'admin publie), false ⇒ workflow créateur normal.
 */
export async function resolveManagedTargets(
  ctx: MutationCtx,
  projectId: Id<"projects">,
  creatorId: Id<"creators">,
  targets: { platform: Plateforme; accountId: Id<"comptes"> }[],
): Promise<{ managed: boolean }> {
  const comptes = await Promise.all(targets.map((t) => ctx.db.get(t.accountId)));
  let managedCount = 0;
  for (const compte of comptes) {
    if (
      !compte ||
      compte.projectId !== projectId ||
      compte.creatorId !== creatorId
    ) {
      throw err(ERR.TARGET_ACCOUNT_NOT_FOUND_FOR_CREATOR, "Compte cible introuvable pour ce créateur.");
    }
    if (compte.managedByAdmin) managedCount++;
  }
  if (managedCount > 0 && managedCount < targets.length) {
    throw err(
      ERR.TARGETS_MIXED_OWNERSHIP,
      "Un assignment ne peut pas mélanger des comptes gérés par l'équipe et des comptes créateur.",
    );
  }
  return { managed: managedCount > 0 };
}

// ─── Admin ─────────────────────────────────────────────────────────────────

/**
 * Créateurs assignables : onboardés (userId posé) et au travail (status
 * active ou onboarding). Exclut invited (pas de compte), paused, churned.
 */
/**
 * BARÈME PRÉ-SÉLECTIONNÉ d'une créatrice — le sien (`bonusPricingId`) sinon la
 * grille par défaut du projet, EXACTEMENT la résolution de
 * `effectiveBonusPricing`. Ces deux lectures doivent rester la même : si l'écran
 * proposait un barème et que la paie en lisait un autre, personne ne verrait
 * l'écart avant le versement.
 *
 * Un barème ARCHIVÉ ne sort JAMAIS : le sélecteur d'assignation ne liste que les
 * barèmes actifs (`listPricingsForAssignment`), et pré-remplir une valeur absente
 * de la liste afficherait un choix vide au lieu d'un choix.
 *
 * Ce que ça expose au détenteur de `assignments.manage` : un id et un NOM de
 * barème — jamais un montant. Même surface que `listPricingsForAssignment`, qui
 * porte déjà ce droit.
 */
export async function pricingResolver(ctx: QueryCtx, projectId: Id<"projects">) {
  const project = await ctx.db.get(projectId);
  const defaultId = project?.defaultBonusPricingId ?? null;
  const pricings = await ctx.db
    .query("pricings")
    .withIndex("by_project", (q) => q.eq("projectId", projectId))
    .collect();
  return (creator: Doc<"creators">) =>
    resolveCreatorPricing(creator, defaultId, pricings);
}

export const listAssignableCreators = permissionQuery("assignments.manage")({
  args: {},
  handler: async (ctx) => {
    const pricingOf = await pricingResolver(ctx, ctx.projectId);
    const creators = filterByCreatorScope(
      await ctx.db
        .query("creators")
        .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
        .collect(),
      (c) => c._id,
      await creatorScopeFor(ctx, ctx.userId, ctx.projectId),
    );
    return creators
      .filter(
        (c) =>
          c.userId !== undefined &&
          (c.status === "active" || c.status === "onboarding"),
      )
      .sort((a, b) => a.name.localeCompare(b.name, "fr"))
      // Le barème part AVEC la créatrice : la modale d'assignation le
      // pré-sélectionne, au lieu de laisser le manager le retrouver de mémoire à
      // chaque script.
      .map((c) => ({ _id: c._id, name: c.name, status: c.status, ...pricingOf(c) }));
  },
});

/**
 * Assignation EN MASSE — créateurs assignables AVEC leurs comptes DISPONIBLES.
 *
 * Mêmes règles que l'existant, pas de dérive : éligibilité créateur identique à
 * listAssignableCreators (onboardé + actif/onboarding), disponibilité de compte
 * identique à listCreatorAvailableComptes (isAccountAvailable, strict pour Snytch).
 *
 * Sert au picker multi-créateurs : l'admin choisit des PLATEFORMES (et non des
 * comptes, qui sont propres à chaque créateur), et chaque créateur sélectionné est
 * assigné sur SON compte disponible de chacune de ces plateformes. Un créateur sans
 * compte disponible sur les plateformes choisies est signalé INÉLIGIBLE côté UI
 * plutôt que de le laisser échouer à l'assignation.
 */
export const listAssignableCreatorsWithAccounts = permissionQuery("assignments.manage")({
  args: {},
  handler: async (ctx) => {
    const strict = await isStrictAccountValidationFor(ctx, ctx.projectId);
    // Barème du projet, résolu une fois : la disponibilité d'un compte pour
    // publication en dépend, et c'est le gate le plus lourd de conséquence.
    const days = warmupTargetDaysOf((await ctx.db.get(ctx.projectId)) ?? {});
    const creators = filterByCreatorScope(
      await ctx.db
        .query("creators")
        .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
        .collect(),
      (c) => c._id,
      await creatorScopeFor(ctx, ctx.userId, ctx.projectId),
    );
    const assignable = creators
      .filter(
        (c) =>
          c.userId !== undefined &&
          (c.status === "active" || c.status === "onboarding"),
      )
      .sort((a, b) => a.name.localeCompare(b.name, "fr"));
    const pricingOf = await pricingResolver(ctx, ctx.projectId);
    const out = [];
    for (const c of assignable) {
      const comptes = await ctx.db
        .query("comptes")
        .withIndex("by_project_creator", (q) =>
          q.eq("projectId", ctx.projectId).eq("creatorId", c._id),
        )
        .collect();
      out.push({
        _id: c._id,
        name: c.name,
        status: c.status,
        // Idem mode unitaire : en masse, chaque créatrice garde SON barème (les
        // grilles diffèrent par pays et par deal — en imposer une seule à tout
        // un lot serait faux pour la plupart).
        ...pricingOf(c),
        accounts: comptes
          .filter((a) => isAccountAvailable(a, days, { strict }))
          .map((a) => ({
            _id: a._id,
            handle: a.handle,
            plateforme: a.plateforme,
          }))
          .sort((a, b) =>
            a.handle.localeCompare(b.handle, "fr", { sensitivity: "base" }),
          ),
      });
    }
    return out;
  },
});

/**
 * Chantier C — assignation d'un FORMAT à UN créateur, sur 1 à 3 CIBLES
 * (1 compte par plateforme, choisi parmi ses comptes DISPONIBLES). `postsPerCreator`
 * vidéos → autant de rows "todo", chacune portant les MÊMES cibles (1 vidéo →
 * N posts). rateSnapshot = copie figée du rateModel (appliqué PAR post).
 */
/** Longueur max d'une phrase d'overlay (une phrase courte à incruster). */
export const OVERLAY_MAX_LENGTH = 200;

/**
 * Normalise le texte overlay : trim, vide → undefined (pas d'overlay), tronqué à
 * OVERLAY_MAX_LENGTH. Trivial et SANS réplique lib (pas d'A6) — partagé par
 * assignFormat / assignScriptCampaign / setAssignmentOverlayText.
 */
export function normalizeOverlayText(raw: string | undefined): string | undefined {
  if (typeof raw !== "string") return undefined;
  const t = raw.trim();
  if (t.length === 0) return undefined;
  return t.length > OVERLAY_MAX_LENGTH ? t.slice(0, OVERLAY_MAX_LENGTH) : t;
}

// Instructions libres (multi-ligne) admin → créatrice : plafond plus large que
// l'overlay (une phrase) car ce sont des consignes de tournage/montage.
export const INSTRUCTIONS_MAX_LENGTH = 1000;

/**
 * Normalise les instructions : trim, vide → undefined (aucun bloc côté créatrice),
 * tronqué à INSTRUCTIONS_MAX_LENGTH. Les retours à la ligne internes sont
 * CONSERVÉS (consigne multi-ligne). Même patron que normalizeOverlayText.
 */
export function normalizeInstructions(raw: string | undefined): string | undefined {
  if (typeof raw !== "string") return undefined;
  const t = raw.trim();
  if (t.length === 0) return undefined;
  return t.length > INSTRUCTIONS_MAX_LENGTH ? t.slice(0, INSTRUCTIONS_MAX_LENGTH) : t;
}

export const assignFormat = permissionMutation("assignments.manage")({
  args: {
    formatId: v.id("formats"),
    creatorId: v.id("creators"),
    targets: v.array(targetInputValidator),
    postsPerCreator: v.number(),
    dueDate: v.number(),
    // Nouveau modèle de paie : pricing FIGÉ à l'attribution (Guard A). Optionnel
    // → absent = ancien modèle (rateSnapshot legacy), dual-mode.
    pricingId: v.optional(v.id("pricings")),
    // Texte overlay optionnel à incruster en haut de la vidéo (cf schema).
    overlayText: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const format = await ctx.db.get(args.formatId);
    if (!format || format.projectId !== ctx.projectId) {
      throw err(ERR.FORMAT_NOT_FOUND, "Format introuvable.");
    }
    if (format.status === "archived") {
      throw err(ERR.FORMAT_ARCHIVED, "Format archivé : réactive-le pour l'assigner.");
    }
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, args.creatorId);
    if (
      !Number.isInteger(args.postsPerCreator) ||
      args.postsPerCreator < 1 ||
      args.postsPerCreator > 50
    ) {
      throw err(ERR.VIDEO_COUNT_INVALID, "Nombre de vidéos invalide (1–50).");
    }
    const creator = await ctx.db.get(args.creatorId);
    if (!creator || creator.projectId !== ctx.projectId) {
      throw err(ERR.CREATOR_NOT_IN_PROJECT, "Créateur introuvable dans le projet.");
    }
    if (
      creator.userId === undefined ||
      (creator.status !== "active" && creator.status !== "onboarding")
    ) {
      throw err(ERR.CREATOR_NOT_ASSIGNABLE, `Créateur non assignable (${creator.name} : non onboardé ou inactif).`, { name: creator.name });
    }
    await assertAcceptsNewMissions(ctx, creator);
    await validateTargets(ctx, ctx.projectId, args.creatorId, args.targets);
    // Compat format/plateforme (non-custom) pour CHAQUE cible.
    if (format.type !== "custom") {
      for (const t of args.targets) {
        if (!isFormatAllowedOnPlatform(format.type, t.platform)) {
          throw err(
            ERR.FORMAT_PLATFORM_MISMATCH,
            `Le format « ${format.name} » (${format.type}) ne peut pas être publié sur ${t.platform}.`,
            { name: format.name, type: format.type, platform: t.platform },
          );
        }
      }
    }
    const targets = args.targets.map((t) => ({
      platform: t.platform,
      accountId: t.accountId,
    }));
    // ─── Comptes GÉRÉS PAR L'ÉQUIPE (D1/D2) ──────────────────────────────────
    // Cibles gérées ⇒ assignment créé DIRECT en to_publish (saut de todo/…/review
    // — l'admin publie via confirmPublicationAsAdmin) + flag DÉNORMALISÉ copié du
    // compte. Détection + homogénéité déléguées au helper PARTAGÉ (même source que
    // assignScriptCampaign — plus de dérive possible).
    const { managed } = await resolveManagedTargets(
      ctx,
      ctx.projectId,
      args.creatorId,
      args.targets,
    );
    // Le barème doit être dans la devise de la créatrice (cf
    // convex/creatorPayCurrency) — vérifié AVANT toute écriture.
    const pricingSnapshot = args.pricingId
      ? await buildPricingSnapshotFor(ctx, ctx.projectId, args.pricingId, creator)
      : undefined;
    // ─── GARDE DE PAIE — un format sans grille ne s'assigne pas ──────────────
    // `rateSnapshot` est figé ICI et jamais réécrit : ce qui est copié à cet
    // instant est ce qui sera versé. Un format dont la grille n'a JAMAIS été
    // renseignée (champ absent, cf. schema) produirait donc des missions à 0 €,
    // découvertes au moment de payer — c'est-à-dire trop tard.
    //
    // Deux cas NE sont pas bloqués, et c'est délibéré :
    //   - une grille posée EXPLICITEMENT à 0 (format volontairement gratuit) ;
    //   - un `pricingId` fourni : l'argent vient alors du `pricingSnapshot`, et
    //     `rateSnapshot` n'est qu'un placeholder neutre — même convention que
    //     `assignScriptCampaign`.
    const rateSnapshot =
      format.rateModel ??
      (pricingSnapshot !== undefined ? { basePerPost: 0 } : undefined);
    if (rateSnapshot === undefined) {
      throw err(
        ERR.FORMAT_RATE_NOT_SET,
        `La grille de rémunération du format « ${format.name} » n'a jamais été renseignée. ` +
          "Renseigne-la avant d'assigner, sinon la mission serait figée à 0.",
        { format: format.name },
      );
    }
    const overlayText = normalizeOverlayText(args.overlayText);
    const now = Date.now();
    let created = 0;
    let firstAssignmentId: Id<"assignments"> | null = null;
    for (let i = 0; i < args.postsPerCreator; i++) {
      const insertedId = await insererMission(ctx, {
        projectId: ctx.projectId,
        creatorId: args.creatorId,
        formatId: args.formatId,
        targets,
        dueDate: args.dueDate,
        // Compte géré, ou créatrice de confiance → direct « à publier »
        // (cf convex/videoReviewSkip). Rien de posé sur une mission normale.
        ...initialMissionState(managed, creator),
        rateSnapshot,
        pricingSnapshot,
        overlayText,
        createdAt: now,
      });
      if (firstAssignmentId === null) firstAssignmentId = insertedId;
      created++;
    }
    // 6e événement email — une seule notification par appel (cf assignScriptCampaign).
    // Cibles gérées par l'équipe : pas de mail (rien à produire côté créateur).
    if (firstAssignmentId !== null && !managed) {
      await ctx.scheduler.runAfter(0, internal.emails.sendAssignmentCreated, {
        assignmentId: firstAssignmentId,
        count: created,
      });
    }
    return { created };
  },
});

/**
 * Édite le texte overlay d'un assignment EXISTANT (ajout/modif/effacement).
 * Admin only, scopé projet. overlayText absent/vide → efface l'overlay (undefined).
 */
export const setAssignmentOverlayText = permissionMutation("assignments.manage")({
  args: {
    id: v.id("assignments"),
    overlayText: v.optional(v.string()),
  },
  handler: (ctx, args) => setAssignmentOverlayTextCore(ctx, args.id, args.overlayText),
});

/** Cœur — le champ « texte à incruster » de l'écran et l'outil MCP `consigne_mission`. */
export async function setAssignmentOverlayTextCore(
  ctx: ProjectMutationCtx,
  id: Id<"assignments">,
  overlayText: string | undefined,
) {
  await requireProjectAssignmentInScope(ctx, id);
  await ctx.db.patch(id, { overlayText: normalizeOverlayText(overlayText) });
  return { ok: true };
}

/**
 * Édite les INSTRUCTIONS libres (consigne créatrice) d'un assignment EXISTANT
 * (ajout / modif / effacement). Admin only, scopé projet. Propre à CETTE
 * assignation (jamais partagé entre créatrices d'un même script). instructions
 * absent/vide → efface (undefined → aucun bloc côté créatrice). Même patron que
 * setAssignmentOverlayText.
 */
export const setAssignmentInstructions = permissionMutation("assignments.manage")({
  args: {
    id: v.id("assignments"),
    instructions: v.optional(v.string()),
  },
  handler: (ctx, args) => setAssignmentInstructionsCore(ctx, args.id, args.instructions),
});

/** Cœur — la consigne de l'écran et l'outil MCP `consigne_mission`. */
export async function setAssignmentInstructionsCore(
  ctx: ProjectMutationCtx,
  id: Id<"assignments">,
  instructions: string | undefined,
) {
  await requireProjectAssignmentInScope(ctx, id);
  await ctx.db.patch(id, { instructions: normalizeInstructions(instructions) });
  return { ok: true };
}

/**
 * Assignation DU PROJET, dans le périmètre de la personne — le préambule commun
 * des éditions d'une assignation existante.
 */
async function requireProjectAssignmentInScope(
  ctx: ProjectMutationCtx,
  id: Id<"assignments">,
): Promise<Doc<"assignments">> {
  const a = await ctx.db.get(id);
  if (!a || a.projectId !== ctx.projectId) {
    throw err(ERR.ASSIGNMENT_NOT_FOUND, "Assignment introuvable.");
  }
  await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, a.creatorId);
  return a;
}

/**
 * Édite la DATE DE PUBLICATION planifiée (postDate) d'un assignment EXISTANT.
 * Admin only, scopé projet. `postDate` absent → efface la date (undefined).
 * Distincte de dueDate (production) : les deux coexistent. Permet de replanifier
 * après coup depuis la page Assignments (édition simple par ligne).
 */
export const setAssignmentPostDate = permissionMutation("assignments.manage")({
  args: {
    id: v.id("assignments"),
    postDate: v.optional(v.number()),
  },
  handler: (ctx, args) => setAssignmentPostDateCore(ctx, args.id, args.postDate),
});

/** Cœur — la replanification de l'écran et l'outil MCP `replanifier_mission`. */
export async function setAssignmentPostDateCore(
  ctx: ProjectMutationCtx,
  id: Id<"assignments">,
  postDate: number | undefined,
) {
  await requireProjectAssignmentInScope(ctx, id);
  await ctx.db.patch(id, { postDate });
  return { ok: true };
}

/**
 * Édite le CRÉNEAU horaire (postWindow) d'un assignment EXISTANT — admin only.
 *
 * Jumelle de setAssignmentPostDate : celle-ci pose le JOUR, celle-là l'HEURE. Une
 * assignation planifiée avant #56 n'a pas de créneau ; l'admin doit pouvoir en
 * poser un après coup sans replanifier la date.
 *
 * `postWindow` absent → efface le créneau (retour au comportement sans heure).
 * Valeur invalide → refus explicite : une plage inversée passerait le typage mais
 * afficherait « entre 23h et 21h » à la créatrice.
 *
 * N'affecte NI le statut calendrier NI le cooldown : les deux raisonnent au JOUR,
 * sur postDate, qui n'est pas touchée ici.
 */
export const setAssignmentPostWindow = permissionMutation("assignments.manage")({
  args: {
    id: v.id("assignments"),
    postWindow: v.optional(
      v.object({ startMin: v.number(), endMin: v.number() }),
    ),
  },
  handler: (ctx, args) => setAssignmentPostWindowCore(ctx, args.id, args.postWindow),
});

/** Cœur — le créneau de l'écran et l'outil MCP `replanifier_mission`. */
export async function setAssignmentPostWindowCore(
  ctx: ProjectMutationCtx,
  id: Id<"assignments">,
  postWindow: { startMin: number; endMin: number } | undefined,
) {
  await requireProjectAssignmentInScope(ctx, id);
  if (postWindow !== undefined && !isValidPostWindow(postWindow)) {
    throw err(ERR.TIME_WINDOW_INVALID, "Créneau invalide : l'heure de début doit précéder l'heure de fin, dans la même journée.");
  }
  await ctx.db.patch(id, { postWindow });
  return { ok: true };
}

/**
 * Édite l'ÉCHÉANCE DE PRODUCTION (dueDate) d'une mission EXISTANTE.
 *
 * L'assignation pose une échéance pour tout le lot ; on veut pouvoir la caler
 * ensuite, mission par mission — typiquement sur le jour de publication. Sans
 * cette mutation, la seule voie était d'annuler et de réassigner : un email
 * « nouvelle mission » de plus pour la créatrice.
 *
 * Le jour arrive en « AAAA-MM-JJ » et l'instant est calculé ICI, à la fin du
 * jour de Paris (23:59:59) — la forme qu'a toute échéance posée à l'assignation.
 * Ni le navigateur ni le MCP ne convertissent de fuseau : un seul endroit le fait.
 *
 * Verrou : mission publiée (lien de publication) ou abandonnée. L'échéance de
 * production n'a plus d'objet une fois la vidéo en ligne.
 */
export const setAssignmentDueDate = permissionMutation("assignments.manage")({
  args: {
    id: v.id("assignments"),
    dueDay: v.string(),
  },
  handler: (ctx, args) => setAssignmentDueDateCore(ctx, args.id, args.dueDay),
});

/** Cœur — l'échéance du panneau de détail et l'outil MCP `replanifier_mission`. */
export async function setAssignmentDueDateCore(
  ctx: ProjectMutationCtx,
  id: Id<"assignments">,
  dueDay: string,
) {
  const a = await requireProjectAssignmentInScope(ctx, id);
  if (a.status === "cancelled" || representativePostedAt(a) !== null) {
    throw err(ERR.DUE_DATE_LOCKED, "L'échéance ne se modifie plus : la mission est publiée ou abandonnée.");
  }
  const dueDate = endOfParisDay(dueDay);
  if (dueDate === null) {
    throw err(ERR.DUE_DATE_INVALID, `Échéance invalide : « ${dueDay} ».`);
  }
  await ctx.db.patch(id, { dueDate });
  return { ok: true, dueDate };
}

/**
 * Comptes PROPOSABLES pour chaque cible d'une assignation — le sélecteur
 * « Compte » du panneau de détail (calendrier de pilotage).
 *
 * Par cible : le compte actuel, le verrou (`isTargetAccountLocked`), et les
 * comptes de la créatrice sur la MÊME plateforme, chacun avec la raison pour
 * laquelle il ne peut pas être choisi (`targetAccountRefusal`, la règle même
 * de `setAssignmentTargetAccount`). Les comptes refusés sont LISTÉS et grisés
 * plutôt que masqués : l'admin voit pourquoi le compte qu'il cherche n'est pas
 * sélectionnable. Les archivés sont omis (sauf s'ils sont le compte actuel).
 *
 * Gardée par `assignments.manage`, le bloc de l'écran — et non par
 * `accounts.manage` comme `listCreatorAvailableComptes` : un manager qui a l'un
 * sans l'autre ferait tomber tout le panneau. Hors périmètre ou introuvable →
 * `null` plutôt qu'un refus, pour la même raison.
 */
export const listTargetAccountOptions = permissionQuery("assignments.manage")({
  args: { id: v.id("assignments") },
  handler: async (ctx, { id }) => {
    const a = await ctx.db.get(id);
    if (!a || a.projectId !== ctx.projectId) return null;
    const scope = await creatorScopeFor(ctx, ctx.userId, ctx.projectId);
    if (filterByCreatorScope([a], (x) => x.creatorId, scope).length === 0) {
      return null;
    }
    const strict = await isStrictAccountValidationFor(ctx, ctx.projectId);
    const days = warmupTargetDaysOf((await ctx.db.get(ctx.projectId)) ?? {});
    const comptes = await ctx.db
      .query("comptes")
      .withIndex("by_project_creator", (q) =>
        q.eq("projectId", ctx.projectId).eq("creatorId", a.creatorId),
      )
      .collect();
    const assignmentManaged = a.managedByAdmin === true;
    const targets = (a.targets ?? []).map((t) => ({
      platform: t.platform,
      currentAccountId: t.accountId ?? null,
      locked: isTargetAccountLocked(a.status, t),
      options: comptes
        .filter(
          (c) =>
            c.plateforme === t.platform &&
            (c._id === t.accountId || effectiveStatus(c) !== "archived"),
        )
        .map((c) => ({
          _id: c._id,
          handle: c.handle,
          country: c.targetCountry ?? null,
          refusal:
            c._id === t.accountId
              ? null
              : targetAccountRefusal({
                  available: isAccountAvailable(c, days, { strict }),
                  accountManaged: c.managedByAdmin === true,
                  assignmentManaged,
                }),
        }))
        // Choisissables d'abord, grisés ensuite ; alphabétique dans chaque groupe.
        .sort(
          (x, y) =>
            Number(x.refusal !== null) - Number(y.refusal !== null) ||
            x.handle.localeCompare(y.handle, "fr", { sensitivity: "base" }),
        ),
    }));

    // ── AJOUT d'une cible : les comptes des plateformes pas encore visées ──
    // Mêmes lectures que `addAssignmentTarget` : format (compatibilité). Un
    // script que la créatrice a déjà sur cette plateforme ne refuse plus rien
    // (scripts réutilisables, 11/11/2026). Vidéo sortie
    // (`published`) : le compte s'ajoute AVEC le lien de son post
    // (`addPublishedTarget`) — mêmes refus par compte.
    const published = canAddPublishedTarget(a.status);
    const allowed = canAddTarget(a.status) || published;
    const taken = new Set(targets.map((t) => t.platform));
    const format = a.formatId ? await ctx.db.get(a.formatId) : null;
    const add = {
      allowed,
      published,
      options: !allowed
        ? []
        : comptes
            .filter(
              (c) =>
                !taken.has(c.plateforme) && effectiveStatus(c) !== "archived",
            )
            .map((c) => ({
              _id: c._id,
              handle: c.handle,
              platform: c.plateforme,
              country: c.targetCountry ?? null,
              refusal: targetAddRefusal({
                available: isAccountAvailable(c, days, { strict }),
                accountManaged: c.managedByAdmin === true,
                assignmentManaged,
                formatAllowed: formatAllowsPlatform(format, c.plateforme),
              }),
            }))
            // Choisissables d'abord, puis par plateforme (ordre canonique) et
            // par handle.
            .sort(
              (x, y) =>
                Number(x.refusal !== null) - Number(y.refusal !== null) ||
                PLATEFORMES.indexOf(x.platform) -
                  PLATEFORMES.indexOf(y.platform) ||
                x.handle.localeCompare(y.handle, "fr", { sensitivity: "base" }),
            ),
    };
    return { targets, add };
  },
});

/** Compatibilité format ↔ plateforme — le contrôle d'`assignFormat`. */
function formatAllowsPlatform(
  format: Doc<"formats"> | null,
  platform: Plateforme,
): boolean {
  if (format === null || format.type === "custom") return true;
  return isFormatAllowedOnPlatform(format.type, platform);
}

/**
 * CHANGE LE COMPTE d'une cible (même plateforme) d'une assignation EXISTANTE.
 *
 * La créatrice a plusieurs comptes sur une plateforme, et la vidéo doit partir
 * sur un autre que celui choisi à l'assignation — sans supprimer/recréer
 * l'assignation (ce qui perdrait script, vidéo soumise, consignes, date).
 *
 * Trois gardes, dans cet ordre :
 *  1. la cible n'est pas publiée (`isTargetAccountLocked`) — après publication,
 *     vues et paie sont rattachées au compte ; c'est `correctPublishedUrl` qui
 *     répare un post mal accroché ;
 *  2. le nouveau compte passe `validateTargets` — EXACTEMENT les refus de la
 *     création (appartenance à la créatrice, plateforme, disponibilité) ;
 *  3. il est du même mode (géré par l'équipe / compte de la créatrice) que
 *     l'assignation, dont le `managedByAdmin` figé décide qui publie.
 *
 * Rien d'autre ne bouge : combo, cooldown (ancré sur les dates), barème,
 * statut. Idempotent : même compte → no-op.
 */
export const setAssignmentTargetAccount = permissionMutation("assignments.manage")({
  args: {
    id: v.id("assignments"),
    platform: plateformeValidator,
    accountId: v.id("comptes"),
  },
  handler: (ctx, args) => setAssignmentTargetAccountCore(ctx, args),
});

/** Cœur du changement de compte d'une cible — le panneau de détail et l'outil MCP `changer_compte_cible`. */
export async function setAssignmentTargetAccountCore(
  ctx: ProjectMutationCtx,
  { id, platform, accountId }: { id: Id<"assignments">; platform: Plateforme; accountId: Id<"comptes"> },
) {
  const a = await ctx.db.get(id);
  if (!a || a.projectId !== ctx.projectId) {
    throw err(ERR.ASSIGNMENT_NOT_FOUND, "Assignment introuvable.");
  }
  await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, a.creatorId);
  const targets = a.targets ?? [];
  const target = targets.find((t) => t.platform === platform);
  if (!target) {
    throw err(
      ERR.TARGET_NOT_ON_ASSIGNMENT,
      `Cette assignation n'a pas de cible ${platform}.`,
      { platform },
    );
  }
  if (isTargetAccountLocked(a.status, target)) {
    throw err(
      ERR.TARGET_ACCOUNT_LOCKED_PUBLISHED,
      `Le post ${platform} est déjà publié : son compte ne peut plus changer (le suivi des vues et la paie en dépendent).`,
      { platform },
    );
  }
  if (target.accountId === accountId) return { changed: false as const };
  await validateTargets(ctx, ctx.projectId, a.creatorId, [
    { platform, accountId },
  ]);
  const compte = (await ctx.db.get(accountId))!;
  if (
    targetAccountRefusal({
      available: true, // déjà garanti par validateTargets
      accountManaged: compte.managedByAdmin === true,
      assignmentManaged: a.managedByAdmin === true,
    }) === "managedMismatch"
  ) {
    throw err(
      ERR.TARGET_ACCOUNT_MANAGED_MISMATCH,
      "Un compte géré par l'équipe ne remplace pas un compte du créateur, ni l'inverse : cela changerait qui publie. Crée une nouvelle assignation.",
    );
  }
  await patcherMission(ctx, id, {
    targets: targets.map((t) =>
      t.platform === platform ? { ...t, accountId } : t,
    ),
  });
  return { changed: true as const };
}

/**
 * AJOUTE une cible (un compte sur une plateforme pas encore visée) à une
 * assignation EXISTANTE — la créatrice a un compte Snapchat disponible qu'on
 * n'avait pas coché à l'assignation.
 *
 * La plateforme est celle du compte. Gardes, dans cet ordre :
 *  1. la vidéo n'est pas sortie ni abandonnée (`canAddTarget`) — la
 *     publication exige les liens de TOUTES les cibles d'un coup ;
 *  2. le compte est à la créatrice, et la plateforme n'est pas déjà visée ;
 *  3. `validateTargets` — les refus de la création (disponibilité…) ;
 *  4. même mode géré / non géré que l'assignation ;
 *  5. format compatible avec la plateforme (assignations de format).
 * Un script déjà fait par la créatrice sur cette plateforme ne refuse plus
 * l'ajout (scripts réutilisables, 11/11/2026).
 *
 * La cible est AJOUTÉE EN FIN de liste : `targets[0]` ne bouge pas. Rien
 * d'autre ne change (combo, cooldown — calé sur la date, pas la plateforme —,
 * barème, statut) : le CPM compte les vues de toutes les cibles, comme pour une
 * assignation créée d'emblée sur ces plateformes.
 */
export const addAssignmentTarget = permissionMutation("assignments.manage")({
  args: {
    id: v.id("assignments"),
    accountId: v.id("comptes"),
  },
  handler: (ctx, args) => addAssignmentTargetCore(ctx, args),
});

/** Cœur de l'ajout d'une cible — le panneau de détail et l'outil MCP `ajouter_plateforme`. */
export async function addAssignmentTargetCore(
  ctx: ProjectMutationCtx,
  { id, accountId }: { id: Id<"assignments">; accountId: Id<"comptes"> },
) {
  const a = await ctx.db.get(id);
  if (!a || a.projectId !== ctx.projectId) {
    throw err(ERR.ASSIGNMENT_NOT_FOUND, "Assignment introuvable.");
  }
  await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, a.creatorId);
  if (!canAddTarget(a.status)) {
    throw err(
      ERR.TARGET_ADD_LOCKED,
      "Cette assignation est publiée ou abandonnée : on ne peut plus lui ajouter de compte.",
    );
  }
  const { platform } = await assertTargetAddable(ctx, a, accountId);
  await patcherMission(ctx, id, {
    targets: [...(a.targets ?? []), { platform, accountId }],
  });
  return { platform };
}

/**
 * Le compte peut-il devenir une cible de plus de `a` ? Les gardes 2 à 5 de
 * `addAssignmentTarget`, partagées avec `addPublishedTarget` : avant ou après
 * la sortie, un compte ajouté passe les mêmes refus. Rend sa plateforme et le
 * format de l'assignation (déjà lu).
 */
async function assertTargetAddable(
  ctx: ProjectMutationCtx,
  a: Doc<"assignments">,
  accountId: Id<"comptes">,
): Promise<{ platform: Plateforme; format: Doc<"formats"> | null }> {
  const compte = await ctx.db.get(accountId);
  if (
    !compte ||
    compte.projectId !== ctx.projectId ||
    compte.creatorId !== a.creatorId
  ) {
    throw err(ERR.TARGET_ACCOUNT_NOT_FOUND_FOR_CREATOR, "Compte cible introuvable pour ce créateur.");
  }
  const platform = compte.plateforme;
  if ((a.targets ?? []).some((t) => t.platform === platform)) {
    throw err(
      ERR.TARGET_PLATFORM_DUPLICATE,
      `Une seule cible par plateforme (${platform} en double).`,
      { platform },
    );
  }
  await validateTargets(ctx, ctx.projectId, a.creatorId, [
    { platform, accountId },
  ]);
  const format = a.formatId ? await ctx.db.get(a.formatId) : null;
  const refusal = targetAddRefusal({
    available: true, // déjà garanti par validateTargets
    accountManaged: compte.managedByAdmin === true,
    assignmentManaged: a.managedByAdmin === true,
    formatAllowed: formatAllowsPlatform(format, platform),
  });
  if (refusal === "managedMismatch") {
    throw err(
      ERR.TARGET_ACCOUNT_MANAGED_MISMATCH,
      "Un compte géré par l'équipe ne remplace pas un compte du créateur, ni l'inverse : cela changerait qui publie. Crée une nouvelle assignation.",
    );
  }
  if (refusal === "formatIncompatible" && format) {
    throw err(
      ERR.FORMAT_PLATFORM_MISMATCH,
      `Le format « ${format.name} » (${format.type}) ne peut pas être publié sur ${platform}.`,
      { name: format.name, type: format.type, platform },
    );
  }
  return { platform, format };
}

// ─── Vidéos modèles (liens à reproduire) — gérées par l'admin, vues créateur ──
// Liens vers des vidéos existantes que le créateur doit reproduire avec son
// script. Ajout/suppression à l'unité APRÈS l'assignation. PAS de fichiers
// (l'hébergement d'assets est un autre chantier). La plateforme est dérivée de
// l'URL CÔTÉ UI (lib/inspiration-url) — non stockée ici.

const MAX_MODEL_VIDEOS = 20;

/** Une vidéo modèle stockée — assignments.modelVideos ET scriptCampaigns.modelVideos. */
type ModelVideoItem = {
  id: string;
  url: string;
  title?: string;
  note?: string;
  addedAt: number;
};

/** Réplique de lib/model-videos.normalizeModelVideoUrl (règle A6). */
function normalizeModelVideoUrlServer(raw: string): string | null {
  const url = raw.trim();
  if (url.length === 0) return null;
  if (!/^https?:\/\/\S+/i.test(url)) return null;
  return url;
}

/**
 * Construit une liste d'items « vidéos modèles » à partir d'entrées
 * {url, title?, note?} — MÊME logique que addModelVideoToAssignment (normalisation
 * d'URL, dédoublonnage par URL, plafond MAX_MODEL_VIDEOS), mais en LOT pour
 * l'attachement à la CRÉATION (assignScriptCampaign). Chaque item reçoit un id +
 * addedAt. Throw ConvexError sur URL invalide ou dépassement. Partagé pour que
 * « attaché pendant l'assignation » et « attaché après » produisent la MÊME
 * structure (assignments.modelVideos).
 */
export function buildModelVideoItemsServer(
  inputs: { url: string; title?: string; note?: string }[],
): ModelVideoItem[] {
  const now = Date.now();
  const seen = new Set<string>();
  const items: ModelVideoItem[] = [];
  for (const input of inputs) {
    const url = normalizeModelVideoUrlServer(input.url);
    if (!url) {
      throw err(
        ERR.MODEL_VIDEO_URL_INVALID,
        "L'URL d'une vidéo modèle est invalide (lien http(s) attendu).",
      );
    }
    if (seen.has(url)) continue; // dédoublonnage par URL (idempotent)
    seen.add(url);
    if (items.length >= MAX_MODEL_VIDEOS) {
      throw err(ERR.MODEL_VIDEOS_TOO_MANY, `Trop de vidéos modèles (max ${MAX_MODEL_VIDEOS}).`, { p1: MAX_MODEL_VIDEOS });
    }
    const title = input.title?.trim();
    const note = input.note?.trim();
    items.push({
      id: crypto.randomUUID(),
      url,
      ...(title ? { title } : {}),
      ...(note ? { note } : {}),
      addedAt: now,
    });
  }
  return items;
}

/**
 * Ajoute UNE vidéo modèle à une liste existante : URL normalisée, doublon d'URL
 * = no-op idempotent (l'entrée existante est renvoyée), plafond
 * MAX_MODEL_VIDEOS. Partagé par la mission (addModelVideoToAssignment) et la
 * campagne (scripts.addCampaignModelVideo) : les deux listes ont la même forme,
 * elles refusent et dédoublonnent pareil. Throw ConvexError sur URL invalide ou
 * dépassement.
 */
export function appendModelVideoServer(
  existing: ModelVideoItem[],
  input: { url: string; title?: string; note?: string },
): { next: ModelVideoItem[]; id: string; duplicate: boolean } {
  const url = normalizeModelVideoUrlServer(input.url);
  if (!url) {
    throw err(ERR.MODEL_VIDEO_URL_INVALID, "L'URL de la vidéo modèle est invalide (lien http(s) attendu).");
  }
  // Dédoublonnage par URL (les 2 voies UI — URL libre + inspiration — peuvent
  // viser le même lien) : no-op idempotent, on renvoie l'entrée existante.
  const dup = existing.find((mv) => mv.url === url);
  if (dup) return { next: existing, id: dup.id, duplicate: true };
  if (existing.length >= MAX_MODEL_VIDEOS) {
    throw err(ERR.MODEL_VIDEOS_TOO_MANY, `Trop de vidéos modèles (max ${MAX_MODEL_VIDEOS}).`, { p1: MAX_MODEL_VIDEOS });
  }
  const title = input.title?.trim();
  const note = input.note?.trim();
  const item: ModelVideoItem = {
    id: crypto.randomUUID(),
    url,
    ...(title ? { title } : {}),
    ...(note ? { note } : {}),
    addedAt: Date.now(),
  };
  return { next: [...existing, item], id: item.id, duplicate: false };
}

/**
 * Complète une liste de vidéos modèles avec celles d'une autre (rattrapage des
 * vidéos exemples d'une campagne sur ses missions déjà assignées) : seules les
 * URL absentes sont ajoutées, dans l'ordre, AVEC LEUR id d'origine. Ne dépasse
 * jamais MAX_MODEL_VIDEOS : `null` si la liste complétée le dépasserait — la
 * mission est alors laissée telle quelle plutôt que tronquée en silence.
 * `added` = 0 → rien à écrire.
 */
export function mergeModelVideosServer(
  existing: ModelVideoItem[],
  extra: ModelVideoItem[],
): { next: ModelVideoItem[]; added: number } | null {
  const urls = new Set(existing.map((mv) => mv.url));
  const missing = extra.filter((mv) => !urls.has(mv.url));
  if (existing.length + missing.length > MAX_MODEL_VIDEOS) return null;
  return { next: [...existing, ...missing], added: missing.length };
}

/** Récupère un assignment du projet courant ou rejette (isolation projet). */
async function requireProjectAssignment(
  ctx: MutationCtx,
  id: Id<"assignments">,
  projectId: Id<"projects">,
): Promise<Doc<"assignments">> {
  const a = await ctx.db.get(id);
  if (!a || a.projectId !== projectId) {
    throw err(ERR.ASSIGNMENT_NOT_FOUND, "Assignment introuvable.");
  }
  return a;
}

/** Attache une vidéo modèle (lien) à un assignment. Admin only, scopé projet. */
export const addModelVideoToAssignment = permissionMutation("assignments.manage")({
  args: {
    id: v.id("assignments"),
    url: v.string(),
    title: v.optional(v.string()),
    note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const a = await requireProjectAssignment(ctx, args.id, ctx.projectId);
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, a.creatorId);
    const { next, id, duplicate } = appendModelVideoServer(a.modelVideos ?? [], args);
    if (!duplicate) await ctx.db.patch(args.id, { modelVideos: next });
    return { id, duplicate };
  },
});

/** Retire une vidéo modèle d'un assignment (à l'unité). Admin only, scopé projet. */
export const removeModelVideoFromAssignment = permissionMutation("assignments.manage")({
  args: { id: v.id("assignments"), videoId: v.string() },
  handler: async (ctx, args) => {
    const a = await requireProjectAssignment(ctx, args.id, ctx.projectId);
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, a.creatorId);
    const next = (a.modelVideos ?? []).filter((mv) => mv.id !== args.videoId);
    await ctx.db.patch(args.id, { modelVideos: next });
    return { ok: true };
  },
});

/**
 * Dossiers d'assets liés à un assignment — lecture DUAL (migration single→array).
 * `assetFolderIds` (nouveau, multi) prime ; sinon fallback sur le legacy
 * `assetFolderId` (single). Source UNIQUE pour toutes les lectures (admin +
 * créateur) → les liens existants restent valides avant la migration.
 * Réplique de lib/asset-folders.resolveLinkedFolderIds (règle A6 ; tests Vitest).
 */
export function effectiveAssetFolderIds(a: Doc<"assignments">): Id<"assetFolders">[] {
  if (a.assetFolderIds !== undefined) return a.assetFolderIds;
  return a.assetFolderId ? [a.assetFolderId] : [];
}

/**
 * Valide + dédoublonne une liste de dossiers d'assets pour un projet : chaque
 * dossier doit exister ET appartenir au projet, sinon ConvexError. Renvoie la
 * liste dédoublonnée (ordre d'entrée préservé). Partagé par setAssetFolders
 * (attachement manuel) et assignScriptCampaign (attachement à la création) → un
 * seul mécanisme de lien assignment ↔ dossiers d'assets.
 */
export async function validateProjectFolderIds(
  ctx: MutationCtx,
  folderIds: Id<"assetFolders">[],
  projectId: Id<"projects">,
): Promise<Id<"assetFolders">[]> {
  const seen = new Set<string>();
  const valid: Id<"assetFolders">[] = [];
  for (const fid of folderIds) {
    if (seen.has(fid)) continue;
    seen.add(fid);
    const folder = await ctx.db.get(fid);
    if (!folder || folder.projectId !== projectId) {
      throw err(ERR.ASSET_FOLDER_NOT_FOUND, "Dossier d'assets introuvable.");
    }
    valid.push(fid);
  }
  return valid;
}

/**
 * Définit l'ensemble des dossiers d'assets liés à un assignment (MULTI). Remplace
 * toute la liste (le multi-select admin soumet l'ensemble) ; [] = délié. Admin
 * only, scopé projet : chaque dossier doit appartenir au projet de l'assignment.
 * Dédoublonne et UNSET le legacy assetFolderId (la source devient assetFolderIds).
 */
export const setAssetFolders = permissionMutation("assignments.manage")({
  args: {
    id: v.id("assignments"),
    folderIds: v.array(v.id("assetFolders")),
  },
  handler: (ctx, args) => setAssetFoldersCore(ctx, args.id, args.folderIds),
});

/** Cœur — le bouton « Lier un dossier » de l'écran, l'outil MCP `lier_assets` et son `defaire`. */
export async function setAssetFoldersCore(
  ctx: ProjectMutationCtx,
  id: Id<"assignments">,
  folderIds: Id<"assetFolders">[],
) {
  const a = await requireProjectAssignment(ctx, id, ctx.projectId);
  await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, a.creatorId);
  const valid = await validateProjectFolderIds(ctx, folderIds, ctx.projectId);
  await ctx.db.patch(id, {
    assetFolderIds: valid,
    assetFolderId: undefined, // la source unique devient assetFolderIds
  });
  return { ok: true, count: valid.length };
}

/**
 * MIGRATION single→array : convertit assetFolderId (legacy) en assetFolderIds:
 * [id] + unset le legacy. IDEMPOTENTE (saute les rows déjà migrées / sans lien).
 * Tourne sur TOUS les projets. À lancer après le deploy du code dual-read :
 *   npx convex run assignments:migrateAssetFolderToArray --prod
 */
export const migrateAssetFolderToArray = internalMutation({
  args: {},
  handler: async (ctx) => {
    const all = await ctx.db.query("assignments").collect();
    let migrated = 0;
    for (const a of all) {
      if (a.assetFolderIds !== undefined) continue; // déjà migré
      if (!a.assetFolderId) continue; // aucun lien à convertir
      await ctx.db.patch(a._id, {
        assetFolderIds: [a.assetFolderId],
        assetFolderId: undefined,
      });
      migrated++;
    }
    return { migrated };
  },
});

/**
 * RÉPLIQUE serveur de lib/assignment-delete.DELETABLE_ASSIGNMENT_STATUSES (règle
 * A6 : convex/ ne peut pas importer lib/). DOIT rester alignée. Statuts
 * pré-publication (sans publication matérialisée ni lineItem de paie) → abandon
 * et hard-delete sûrs. published/paid (+ legacy validated) sont BLOQUÉS : ils
 * portent une publication (analytics) et/ou un paiement → les supprimer
 * orphelinerait l'historique financier.
 *
 * ⚠️ « En cours » ailleurs (défis, cascade de suppression d'une créatrice,
 * comptes) : n'y ajouter AUCUN statut pour élargir la suppression — c'est
 * `canHardDeleteAssignment` qui porte la règle de suppression.
 */
export const DELETABLE_STATUSES = new Set<string>([
  "todo",
  "in_progress",
  "video_submitted",
  "video_rejected",
  "to_publish",
  "submitted", // legacy
  "rejected", // legacy
]);

/**
 * ABANDON d'une assignation — le geste courant quand un post ne sortira pas.
 *
 * Ce que ça change vs « Supprimer » : la ligne RESTE en base, donc l'historique
 * reste auditable et le rattrapage reste traçable. Ce que ça change vs ne rien
 * faire : le comboKey est LIBÉRÉ (cf COMBO_FREEING_STATUSES) — l'assignation
 * n'ayant jamais été publiée, il n'y a aucun contenu vu à protéger, ni pour
 * cette créatrice ni pour les autres.
 *
 * Idempotent : ré-abandonner ne fait rien. Bornée aux mêmes statuts que le
 * hard-delete — on n'abandonne jamais un post publié ou payé.
 */
export const cancelAssignment = permissionMutation("assignments.manage")({
  args: {
    id: v.id("assignments"),
    force: v.optional(v.boolean()),
    /** Prévenir la créatrice par email (la case de la confirmation, cochée par défaut). */
    notify: v.optional(v.boolean()),
  },
  handler: (ctx, { id, force, notify }) => cancelAssignmentCore(ctx, id, { force, notify }),
});

/**
 * Cœur de l'abandon — le bouton « Abandonner » (fiche, liste) et l'outil MCP
 * `annuler_mission`.
 *
 * Une mission qui porte une VIDÉO ENVOYÉE (convex/assignmentVideo) ne
 * s'abandonne qu'avec `force` : le refus nomme le statut, l'appelant confirme.
 * L'abandon ne touche jamais au fichier — seule la suppression le met en
 * archive (deleteAssignmentCore).
 *
 * Trace (`assignmentStatusEvents`) : qui, quand, depuis quel statut — c'est ce
 * que « Rétablir » relit. `notify` planifie l'email à la créatrice (elle ne voit
 * plus la mission dans son espace) ; l'outil MCP ne prévient pas.
 */
export async function cancelAssignmentCore(
  ctx: ProjectMutationCtx,
  id: Id<"assignments">,
  opts: { force?: boolean; notify?: boolean; via?: "claude" } = {},
) {
  const a = await requireProjectAssignmentInScope(ctx, id);
  if (a.status === "cancelled") return { ok: true, alreadyCancelled: true };
  if (!DELETABLE_STATUSES.has(a.status)) {
    throw err(
      ERR.ASSIGNMENT_CANCEL_LOCKED,
      "Cette assignation est publiée ou payée : elle ne peut plus être abandonnée.",
    );
  }
  if (hasSubmittedVideo(a) && opts.force !== true) {
    throw err(
      ERR.ASSIGNMENT_HAS_VIDEO,
      `Vidéo déjà envoyée (statut ${a.status}) : abandon refusé sans confirmation explicite.`,
      { status: a.status },
    );
  }
  await ctx.db.patch(id, { status: "cancelled" });
  const notify = opts.notify === true;
  await ctx.db.insert("assignmentStatusEvents", {
    projectId: a.projectId,
    assignmentId: id,
    action: "cancelled",
    from: a.status,
    to: "cancelled",
    at: Date.now(),
    by: ctx.userId,
    ...(opts.via ? { via: opts.via } : {}),
    emailed: notify,
  });
  if (notify) {
    await ctx.scheduler.runAfter(0, internal.emails.sendAssignmentCancelled, {
      assignmentId: id,
      videoKept: hasSubmittedVideo(a),
    });
  }
  return { ok: true, alreadyCancelled: false };
}

/** Les abandons et rétablissements d'une mission, du plus ancien au plus récent. */
async function statusEventsOf(ctx: QueryCtx, id: Id<"assignments">) {
  return ctx.db
    .query("assignmentStatusEvents")
    .withIndex("by_assignment", (q) => q.eq("assignmentId", id))
    .collect();
}

/**
 * RÉTABLIR une mission abandonnée — le bouton « Rétablir » (fiche, liste) et
 * `defaire` d'un `annuler_mission`.
 */
export const restoreAssignment = permissionMutation("assignments.manage")({
  args: { id: v.id("assignments") },
  handler: (ctx, { id }) => restoreAssignmentCore(ctx, id),
});

/**
 * Remet le statut d'avant le DERNIER abandon tracé (cf
 * convex/missionAbandon.statutARetablir) — ou `opts.to`, que `defaire` lit dans
 * son journal. Sans trace (abandon ancien), le statut est déduit et le retour le
 * dit (`exact: false`).
 *
 * Refusé si la créatrice a, entre-temps, une AUTRE mission vivante sur le même
 * script : l'abandon avait libéré la combinaison, la rétablir la ferait tourner
 * deux fois.
 */
export async function restoreAssignmentCore(
  ctx: ProjectMutationCtx,
  id: Id<"assignments">,
  opts: { to?: Doc<"assignments">["status"]; via?: "claude" } = {},
): Promise<{ ok: true; status: Doc<"assignments">["status"]; exact: boolean }> {
  const a = await requireProjectAssignmentInScope(ctx, id);
  if (a.status !== "cancelled") {
    throw err(ERR.ASSIGNMENT_NOT_CANCELLED, "Cette mission n'est pas abandonnée : rien à rétablir.");
  }
  const cible = opts.to
    ? { status: opts.to as string, exact: true }
    : statutARetablir(await statusEventsOf(ctx, id), hasSubmittedVideo(a));
  const status = cible.status as Doc<"assignments">["status"];
  if (a.comboKey && !COMBO_FREEING_STATUSES.has(status)) {
    const memeScript = await ctx.db
      .query("assignments")
      .withIndex("by_creator_combo", (q) => q.eq("creatorId", a.creatorId).eq("comboKey", a.comboKey))
      .collect();
    if (memeScript.some((x) => x._id !== id && !COMBO_FREEING_STATUSES.has(x.status))) {
      throw err(
        ERR.ASSIGNMENT_RESTORE_COMBO_TAKEN,
        "Le créateur a déjà une autre mission sur ce même script : abandonne ou supprime l'autre avant de rétablir celle-ci.",
      );
    }
  }
  // Rétablie dans la file Validation : elle y ENTRE maintenant (le temps passé
  // abandonnée n'est l'attente de personne).
  await ctx.db.patch(id, {
    status,
    ...(status === "video_submitted" ? { inReviewSince: Date.now() } : {}),
  });
  await ctx.db.insert("assignmentStatusEvents", {
    projectId: a.projectId,
    assignmentId: id,
    action: "restored",
    from: "cancelled",
    to: status,
    at: Date.now(),
    by: ctx.userId,
    ...(opts.via ? { via: opts.via } : {}),
  });
  return { ok: true, status, exact: cible.exact };
}

/** La trace de la fiche : abandons et rétablissements, avec qui les a faits. */
export const getAssignmentStatusEvents = permissionQuery("assignments.manage")({
  args: { id: v.id("assignments") },
  handler: async (ctx, { id }) => {
    const a = await ctx.db.get(id);
    if (!a || a.projectId !== ctx.projectId) return [];
    const events = await statusEventsOf(ctx, id);
    return Promise.all(
      events.map(async (e) => {
        const u = e.by ? await ctx.db.get(e.by) : null;
        return {
          _id: e._id,
          action: e.action,
          from: e.from,
          to: e.to,
          at: e.at,
          byName: u?.name?.trim() || u?.email || null,
          viaClaude: e.via === "claude",
          emailed: e.emailed === true,
        };
      }),
    );
  },
});

/** Les données de l'email « mission annulée » (convex/emails.sendAssignmentCancelled). */
export const getCancelNotifyData = internalQuery({
  args: { assignmentId: v.id("assignments") },
  handler: async (ctx, { assignmentId }) => {
    const a = await ctx.db.get(assignmentId);
    if (!a) return null;
    const c = await ctx.db.get(a.creatorId);
    if (!c) return null;
    return {
      email: c.email,
      name: c.name,
      locale: c.locale ?? null,
      // Le nom qu'ELLE voit (displayName de campagne), jamais le nom interne.
      missionLabel: (await missionLabelFor(ctx, a)).formatName,
      // Le jour prévu (étiquette Paris), sinon l'échéance de production.
      day: a.postDate !== undefined ? plannedDayStart(a.postDate) : a.dueDate,
    };
  },
});

/**
 * SUPPRIME la row d'une mission en GARDANT sa vidéo envoyée : les fichiers
 * (Convex + Stream) passent en archive 30 jours (convex/deletedVideos), avec la
 * mission entière. La row partie ne compte plus dans ce que la créatrice a
 * « déjà fait » (basé sur l'existence de la row). Partagé par deleteAssignment (unitaire) et deleteCreator
 * (cascade). N'effectue AUCUNE garde de statut : l'appelant filtre.
 */
export async function archiveAndDeleteAssignment(
  ctx: MutationCtx & { userId: Id<"users"> },
  a: Doc<"assignments">,
): Promise<void> {
  await archiveSubmittedVideo(ctx, a, ctx.userId);
  // Une retouche en attente n'est pas archivée : l'original l'est, et c'est lui
  // qu'on rattache si la mission revient.
  await deleteStorageBestEffort(ctx, a.retouchStorageId);
  await supprimerTexteDuCombo(ctx, a._id);
  await deleteStatusEvents(ctx, a._id);
  // Ses posts éventuels ne sont plus cités par personne (cf convex/publicationLinks).
  await delierPublicationsDe(ctx, a);
  await supprimerMission(ctx, a._id);
}

/** Les traces de la mission partent avec elle : abandons (`assignmentStatusEvents`),
 *  décisions de la Validation (`videoReviews`), envois ratés (`videoSendFailures`)
 *  et son fil (`missionMessages`). */
async function deleteStatusEvents(ctx: MutationCtx, id: Id<"assignments">): Promise<void> {
  for (const e of await statusEventsOf(ctx, id)) await ctx.db.delete(e._id);
  await supprimerDecisionsDe(ctx, id);
  await supprimerEchecsDe(ctx, id);
  await deleteThreadOf(ctx, id);
}

/**
 * Purge SUR-LE-CHAMP la vidéo soumise (blob Convex + copie Cloudflare Stream,
 * no-op si env absent) PUIS hard-delete la row. Réservée aux effacements voulus
 * totaux : purge des données de TEST et suppression d'un PROJET. Une suppression
 * de mission passe par archiveAndDeleteAssignment (vidéo récupérable 30 jours).
 */
export async function purgeAndDeleteAssignment(
  ctx: MutationCtx,
  a: Doc<"assignments">,
): Promise<void> {
  await deleteStorageBestEffort(ctx, a.submittedVideoStorageId);
  await deleteStorageBestEffort(ctx, a.retouchStorageId);
  if (a.submittedVideoStreamUid) {
    await ctx.scheduler.runAfter(
      0,
      internal.cloudflareStream.deleteStreamAsset,
      { uid: a.submittedVideoStreamUid },
    );
  }
  await supprimerTexteDuCombo(ctx, a._id);
  await deleteStatusEvents(ctx, a._id);
  // Pas de `delierPublicationsDe` ici : la purge d'un projet efface aussi ses
  // publications, et un lien qui ne mène plus nulle part ne se vérifie pas — la
  // lecture reprend alors l'ancien chemin (cf convex/publicationLinks).
  await supprimerMission(ctx, a._id);
}

/**
 * SUPPRESSION manuelle d'un assignment (admin) — HARD-DELETE. Le comboKey ne
 * compte plus dans ce que la créatrice a « déjà fait » (plus d'assignment =
 * redevient neuf pour elle), ni dans le délai du projet. Scopé projet ; admin
 * only.
 *
 * GARDE-FOU statut : refuse published/paid (+ legacy validated) — historique
 * financier/analytics rattaché (publication, snapshots, paiement). Les statuts
 * pré-publication sont librement supprimables (cas d'usage : refaire un lot mal
 * généré).
 *
 * NETTOYAGE best-effort de la vidéo SOUMISE orpheline : blob Convex (storage.delete)
 * + copie Cloudflare Stream (scheduler deleteStreamAsset, no-op si env absent),
 * comme la purge à la re-soumission/publication. Les ASSETS liés (modelVideos =
 * liens ; assetFolderIds = dossiers PARTAGÉS réutilisables) ne sont PAS supprimés —
 * on détache seulement en supprimant l'assignment. Aucune publication n'existe à ce
 * stade (statut pré-published) → rien à cascader.
 *
 * IDEMPOTENT : id déjà supprimé / hors projet → no-op (`alreadyGone`), jamais de crash.
 */
export const deleteAssignment = permissionMutation("assignments.manage")({
  args: { id: v.id("assignments") },
  handler: (ctx, { id }) => deleteAssignmentCore(ctx, id),
});

/**
 * Hard-delete autorisé ? RÉPLIQUE serveur de lib/assignment-delete.canDeleteAssignment
 * (règle A6) : les statuts pré-publication, PLUS l'abandon. Une abandonnée n'a
 * jamais été publiée — l'abandon est borné aux statuts pré-publication — ; le
 * test de publication n'est qu'une défense, pour une ligne antérieure à ce garde.
 */
function canHardDeleteAssignment(a: Doc<"assignments">): boolean {
  // Une plateforme déjà en ligne (lien collé avant les autres, publishOneTarget)
  // porte une publication suivie : la supprimer l'orphelinerait, quel que soit
  // le statut — `to_publish` compris.
  if (representativePostedAt(a) !== null) return false;
  return DELETABLE_STATUSES.has(a.status) || a.status === "cancelled";
}

/** Cœur de la suppression d'une mission — l'écran et l'outil MCP `defaire`. */
export async function deleteAssignmentCore(ctx: ProjectMutationCtx, id: Id<"assignments">) {
  const a = await ctx.db.get(id);
  // Déjà supprimé OU hors projet (isolation) → no-op silencieux, pas de crash.
  if (!a || a.projectId !== ctx.projectId) {
    return { ok: true as const, alreadyGone: true };
  }
  await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, a.creatorId);
  if (!canHardDeleteAssignment(a)) {
    throw err(ERR.ASSIGNMENT_DELETE_LOCKED, "Un assignment publié ou payé ne peut pas être supprimé (historique financier/analytics).");
  }
  // Vidéo envoyée en archive 30 jours (jamais effacée ici) + hard-delete →
  // comboKey libéré.
  await archiveAndDeleteAssignment(ctx, a);
  return { ok: true as const, alreadyGone: false };
}

/** Table admin : tous les assignments du projet, enrichis. */
/**
 * Date de publication RÉELLE représentative d'un assignment (= CONFIRMATION,
 * décision cadrée du chantier calendrier) : la PLUS ANCIENNE date parmi ses cibles
 * (target.publishedAt, posée par confirmPublication), sinon le legacy top-level
 * a.publishedAt, sinon null (pas publié). Sert au statut CALENDRIER (brique B).
 * confirmPublication horodate TOUTES les cibles au même instant → min = max en
 * pratique ; le min ne diffère que si des cibles sont confirmées séparément.
 *
 * PLUS UNE RÉPLIQUE : la définition vit dans le module pur
 * `convex/calendarStatus.ts`, que `lib/calendar-status.ts` ré-exporte. Ré-exportée
 * ici pour ses appelants (convex/scripts.ts s'en sert comme source de vérité
 * « publié » du garde d'édition de script).
 */
export { representativePostedAt };

/**
 * Le combo d'une assignation SANS son texte monté.
 *
 * La vue liste a besoin des IDENTIFIANTS du combo (campagne + briques : les
 * modales « modifier le combo » et « éditer le texte » les consomment), pas de
 * son texte. Or `assembledScript` pesait 240 Kio sur les 860 Kio de la page
 * Assignments de Snytch — 28 % du payload, rechargé à chaque visite, pour 478
 * lignes dont on ouvre le script d'une seule.
 *
 * Le texte reste servi tel quel par `getAssignmentScript`, à la demande.
 */
function scriptComboSansTexte(combo: Doc<"assignments">["scriptCombo"]) {
  if (combo === undefined) return undefined;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- retrait par déstructuration
  const { assembledScript, ...reste } = combo;
  return reste;
}

/**
 * TEXTE MONTÉ d'une assignation, à la demande.
 *
 * Compagnon de `listAssignments`, qui ne le sert plus (cf
 * `scriptComboSansTexte`). Une seule assignation, donc une seule lecture : c'est
 * ce que coûte l'ouverture d'une modale, contre 478 textes à chaque affichage
 * de la page.
 */
export const getAssignmentScript = permissionQuery("assignments.manage")({
  args: { id: v.id("assignments") },
  handler: async (ctx, { id }): Promise<{ assembledScript: string } | null> => {
    const a = await ctx.db.get(id);
    if (!a || a.projectId !== ctx.projectId) return null;
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, a.creatorId);
    // Le premier des DEUX porteurs de texte : combo monté (production normale)
    // ou script libre (défi). Aucun écran n'a à connaître la différence.
    const texte = await texteDeMission(ctx, a);
    return texte === undefined ? null : { assembledScript: texte };
  },
});

/**
 * COMBINAISON de briques d'une assignation (sans le texte), à la demande.
 *
 * Compagnon de `listAssignmentsPilotage`, qui ne la sert plus : quatre
 * identifiants de brique par ligne (~120 Kio sur 780 lignes) que seules les
 * modales « Modifier le combo » / « Éditer le texte » et le panneau de détail
 * lisent — à leur ouverture, pour UNE assignation.
 */
export const getAssignmentCombo = permissionQuery("assignments.manage")({
  args: { id: v.id("assignments") },
  handler: async (ctx, { id }) => {
    const a = await ctx.db.get(id);
    if (!a || a.projectId !== ctx.projectId) return null;
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, a.creatorId);
    return scriptComboSansTexte(a.scriptCombo) ?? null;
  },
});

/**
 * Le SCÉNARIO de la conversation d'une mission (hors du combo, cf schema) —
 * pour que le panneau de détail le montre et le change, comme la notif.
 */
export const getAssignmentScenario = permissionQuery("assignments.manage")({
  args: { id: v.id("assignments") },
  handler: async (ctx, { id }) => {
    const a = await ctx.db.get(id);
    if (!a || a.projectId !== ctx.projectId) return null;
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, a.creatorId);
    return { scenarioId: a.scenarioId ?? null };
  },
});

/**
 * Ligne COMPLÈTE de l'écran Assignments — le connecteur (`planning`,
 * `dashboard`) et les specs e2e, qui s'en servent d'oracle de l'état serveur.
 * L'écran lit `listAssignmentsPilotage`.
 */
export const listAssignments = permissionQuery("assignments.manage")({
  args: {},
  handler: (ctx) => listAssignmentsCore(ctx),
});

/**
 * L'écran Missions (liste, calendrier, panneau de détail) — version LÉGÈRE de
 * `listAssignments`, sur le modèle de `listComptesChoix` / `listComptesSuivi`.
 *
 * Mesuré le 05/10/2026 sur Snytch : 1 443 Kio pour 780 lignes, RENVOYÉS EN
 * ENTIER à chaque écriture qui touche la query (une vidéo modèle ajoutée, une
 * mission replanifiée par le connecteur — 60 fois en 3 min). Cette projection
 * ne garde que ce que l'écran lit :
 *   - retirés car lus par AUCUN écran de pilotage : tarifs figés
 *     (`rateSnapshot`, `pricingSnapshot`, `clipRateSnapshot` — affichés
 *     seulement dans l'espace créatrice, par d'autres queries), `comboKey`,
 *     `projectId` (le même sur toutes les lignes), `_creationTime`,
 *     horodatages de relance / rappel / refus, statut et type MIME de la
 *     vidéo soumise (ses deux porteurs restent : cf `hasSubmittedVideo`) ;
 *   - servis À LA DEMANDE : le combo de briques (`getAssignmentCombo`), comme
 *     le texte du script (`getAssignmentScript`) ;
 *   - vidéos modèles sans leur date d'ajout (jamais affichée).
 *
 * Calcul et périmètre identiques : c'est `listAssignmentsCore`, projeté. Un
 * champ ajouté à `listAssignments` n'arrive ici que s'il est ajouté ci-dessous.
 */
export const listAssignmentsPilotage = permissionQuery("assignments.manage")({
  args: {},
  handler: async (ctx) => (await listAssignmentsCore(ctx)).map(lignePilotage),
});

/**
 * L'écran Missions en DEUX parts, fusionnées par le client
 * (lib/pilotage-parts.fusionnerPilotage) : les missions créées depuis `depuis`
 * (« recentes ») et les autres (« anciennes »). Mêmes lignes, même ordre que
 * `listAssignmentsPilotage`.
 *
 * Pourquoi (facture Convex, 21/11/2026) : la liste entière (3,6 Mo lus sur
 * Snytch, dont 2,6 Mo de missions) était relue à CHAQUE écriture d'une mission
 * — 497 fois ce jour-là, 1,78 Go, pendant que le connecteur plaçait des
 * calendriers (16 écritures → 37 relances en 37 min, une par onglet ouvert).
 * Une écriture ne touche presque toujours que des missions récentes : seule la
 * part récente est relue ; l'ancienne ne l'est que si une ancienne mission
 * change. `depuis` est arrondi à la semaine par le client (même argument pour
 * tous les onglets, une seule bascule par semaine).
 */
export const listAssignmentsPilotagePart = permissionQuery("assignments.manage")({
  args: { depuis: v.number(), part: v.union(v.literal("recentes"), v.literal("anciennes")) },
  handler: async (ctx, { depuis, part }) =>
    (await listAssignmentsCore(ctx, { depuis, part })).map(lignePilotage),
});

type LigneAssignments = Awaited<ReturnType<typeof listAssignmentsCore>>[number];

function lignePilotage(a: LigneAssignments) {
  return {
    _id: a._id,
    creatorId: a.creatorId,
    creatorName: a.creatorName,
    creatorStatus: a.creatorStatus,
    creatorTimezone: a.creatorTimezone,
    formatId: a.formatId,
    formatName: a.formatName,
    origin: a.origin,
    // Vidéo en plus : badge, filtre d'origine et hook en titre.
    initiative: a.initiative,
    scriptHook: a.scriptHook,
    scriptCampaignId: a.scriptCampaignId,
    scriptCampaignName: a.scriptCampaignName,
    scriptCampaignStatus: a.scriptCampaignStatus,
    comboSummary: a.comboSummary,
    comboImposed: a.comboImposed,
    hasAssembledScript: a.hasAssembledScript,
    status: a.status,
    dueDate: a.dueDate,
    postDate: a.postDate,
    postWindow: a.postWindow,
    postedAt: a.postedAt,
    managedByAdmin: a.managedByAdmin,
    submittedAt: a.submittedAt,
    // L'ordre de la liste (création, plus récente d'abord) : la fusion des
    // deux parts (listAssignmentsPilotagePart) le refait côté client.
    createdAt: a.createdAt,
    // Les deux porteurs de la vidéo envoyée : l'écran demande à
    // `hasSubmittedVideo` (convex/assignmentVideo) si une suppression ou un
    // abandon toucherait une vidéo. ~1,6 Kio sur 780 lignes.
    submittedVideoStorageId: a.submittedVideoStorageId,
    submittedVideoStreamUid: a.submittedVideoStreamUid,
    publishedBy: a.publishedBy,
    targets: a.targets,
    overlayText: a.overlayText,
    instructions: a.instructions,
    modelVideos: a.modelVideos?.map((mv) => ({
      id: mv.id,
      url: mv.url,
      title: mv.title,
      note: mv.note,
    })),
    linkedFolderIds: a.linkedFolderIds,
    assetFolderNames: a.assetFolderNames,
    assetFolderCount: a.assetFolderCount,
  };
}

/**
 * Le calcul de l'écran Assignments — appelé par les queries ci-dessus ET par
 * l'outil MCP `planning`. `plage` : une seule des deux parts de l'écran (cf
 * listAssignmentsPilotagePart), coupées sur la date de création du document.
 */
export async function listAssignmentsCore(
  ctx: ProjectQueryCtx,
  plage?: { depuis: number; part: "recentes" | "anciennes" },
) {
    // Périmètre du manager : ses créatrices. Le calendrier et la table lisent
    // cette query, ils sont donc bornés tous les deux.
    const assignments = filterByCreatorScope(
      await ctx.db
        .query("assignments")
        .withIndex("by_project", (q) =>
          plage === undefined
            ? q.eq("projectId", ctx.projectId)
            : plage.part === "recentes"
              ? q.eq("projectId", ctx.projectId).gte("_creationTime", plage.depuis)
              : q.eq("projectId", ctx.projectId).lt("_creationTime", plage.depuis),
        )
        .collect(),
      (a) => a.creatorId,
      await creatorScopeFor(ctx, ctx.userId, ctx.projectId),
    );
    // Les briques que ces missions citent, et elles seules : le résumé du combo
    // n'en lit que le libellé. Toutes celles du projet pesaient 0,82 Mo sur
    // Snytch (1 232 briques, 786 citées) — relues à chaque écriture d'une mission.
    const brickIds = new Set<Id<"scriptBricks">>();
    for (const a of assignments) {
      if (!a.scriptCombo) continue;
      brickIds.add(a.scriptCombo.hookBrickId);
      brickIds.add(a.scriptCombo.fluxBrickId);
      brickIds.add(a.scriptCombo.ctaBrickId);
    }
    const [
      creators,
      formats,
      comptes,
      campaigns,
      scriptBricks,
      assetFolders,
      assets,
    ] = await Promise.all([
        ctx.db
          .query("creators")
          .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
          .collect(),
        ctx.db
          .query("formats")
          .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
          .collect(),
        ctx.db
          .query("comptes")
          .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
          .collect(),
        ctx.db
          .query("scriptCampaigns")
          .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
          .collect(),
        Promise.all([...brickIds].map((id) => ctx.db.get(id))).then((bs) =>
          // Celles du projet seulement, comme la lecture par projet d'avant.
          bs.filter((b): b is Doc<"scriptBricks"> => b !== null && b.projectId === ctx.projectId),
        ),
        ctx.db
          .query("assetFolders")
          .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
          .collect(),
        ctx.db
          .query("assets")
          .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
          .collect(),
      ]);
    const creatorMap = new Map(creators.map((c) => [c._id, c.name]));
    // Statut par créatrice — le filtre créateur de l'écran range à part celles
    // qui sont sorties du parc. Absente de la map = créatrice supprimée (null).
    const creatorStatusMap = new Map(creators.map((c) => [c._id, c.status]));
    // FUSEAU par créatrice — c'est chez ELLE que la journée se termine, donc
    // c'est chez elle que « en retard » se décide (cf convex/calendarStatus).
    // Résolu ici en UNE passe (buildZoneMap est pur) : le faire ligne par ligne
    // coûterait un aller-retour par assignation.
    const zoneMap = buildZoneMap(creators, comptes);
    const formatMap = new Map(formats.map((f) => [f._id, f.name]));
    const compteMap = new Map(comptes.map((c) => [c._id, c.handle]));
    // Pays CIBLÉ par compte (label informatif) → drapeau FR/US par post au
    // calendrier de pilotage. Additif ; absent = pas de drapeau affiché.
    const compteCountryMap = new Map(
      comptes.map((c) => [c._id, c.targetCountry ?? null]),
    );
    const campaignMap = new Map(campaigns.map((c) => [c._id, c.name]));
    // Statut de la campagne — le filtre admin range les ARCHIVÉES à part (et
    // grisées) tout en les gardant sélectionnables : sur Snytch, 6 campagnes
    // archivées portent 23 % des assignations, les masquer rendrait ces
    // livrables introuvables.
    const campaignStatusMap = new Map(campaigns.map((c) => [c._id, c.status]));
    const brickMap = new Map(scriptBricks.map((b) => [b._id, b]));
    const assetFolderMap = new Map(assetFolders.map((f) => [f._id, f.name]));
    const assetCountByFolder = new Map<string, number>();
    for (const a of assets) {
      assetCountByFolder.set(
        a.folderId,
        (assetCountByFolder.get(a.folderId) ?? 0) + 1,
      );
    }
    return assignments
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((a) => {
        // S2 — résumé combo (ADMIN voit la décomposition ; le créateur, non).
        let scriptCampaignName: string | null = null;
        let scriptCampaignId: string | null = null;
        let scriptCampaignStatus: "active" | "archived" | null = null;
        let comboSummary: string | null = null;
        if (a.scriptCombo) {
          scriptCampaignName =
            campaignMap.get(a.scriptCombo.campaignId) ?? "—";
          scriptCampaignId = a.scriptCombo.campaignId;
          // null = campagne référencée mais absente (supprimée) : le filtre la
          // rangera avec les archivées plutôt que de la faire disparaître.
          scriptCampaignStatus =
            campaignStatusMap.get(a.scriptCombo.campaignId) ?? null;
          const hook = brickMap.get(a.scriptCombo.hookBrickId);
          const flux = brickMap.get(a.scriptCombo.fluxBrickId);
          const cta = brickMap.get(a.scriptCombo.ctaBrickId);
          comboSummary = `${hook?.label ?? "?"} · ${flux?.label ?? "?"} · ${cta?.label ?? "?"}`;
        }
        // Chantier C — cibles enrichies (handle + pays + URL par plateforme).
        const targets = (a.targets ?? []).map((t) => ({
          platform: t.platform,
          accountHandle: t.accountId
            ? (compteMap.get(t.accountId) ?? null)
            : null,
          // Pays du compte cible (drapeau FR/US par post au calendrier).
          country: t.accountId
            ? (compteCountryMap.get(t.accountId) ?? null)
            : null,
          publishedUrl: t.publishedUrl ?? null,
        }));
        const linkedAssetFolderIds = effectiveAssetFolderIds(a);
        return {
          // PROJECTION EXPLICITE — surtout PAS `...a`. Le payload est le MÊME
          // qu'avant, champ pour champ : l'objectif n'est pas de retirer une
          // donnée (`rateSnapshot` reste servi — décision assumée, le tarif
          // unitaire d'une vidéo fait partie du geste d'assignation) mais de
          // rendre CONSCIENT l'ajout du prochain champ. Avec un spread, tout
          // champ ajouté à la table `assignments` partait au navigateur sans
          // que personne ne l'ait décidé — et la table en porte déjà trois de
          // rémunération. Cf docs/CHAMPS-SENSIBLES.md.
          //
          // ⚠️ `targets` n'est PAS repris de `a` : la version enrichie
          // (handle + pays + URL par plateforme) est posée plus bas.
          _id: a._id,
          _creationTime: a._creationTime,
          projectId: a.projectId,
          creatorId: a.creatorId,
          creatorNameSnapshot: a.creatorNameSnapshot,
          formatId: a.formatId,
          // ⚠️ SANS `assembledScript` — cf `scriptCombo` ci-dessous. Le TEXTE du
          // script ne descend PAS dans la liste : il n'y est jamais affiché, et
          // il pesait 240 Kio sur les 860 Kio de la page (28 %), rechargés à
          // chaque visite pour 478 lignes dont on en ouvre une. Il se lit à la
          // demande, par `getAssignmentScript`.
          scriptCombo: scriptComboSansTexte(a.scriptCombo),
          /** Y a-t-il un script monté ? (le texte, lui, se demande à part) */
          // Sans LIRE le texte (il vit hors du document) : toute assignation
          // « script » en a un — combo et texte s'écrivent ensemble (cf
          // convex/assignmentScriptText) —, et un défi porte le sien.
          hasAssembledScript:
            a.scriptCombo !== undefined || a.freeScript !== undefined,
          comboKey: a.comboKey,
          // Scénario de la conversation tiré pour la vidéo (hors du combo, cf
          // schema) — l'id seul, comme les briques du combo.
          scenarioId: a.scenarioId,
          comboImposed: a.comboImposed,
          replayedFrom: a.replayedFrom,
          replayVerbatim: a.replayVerbatim,
          accountId: a.accountId,
          dueDate: a.dueDate,
          postDate: a.postDate,
          postWindow: a.postWindow,
          contentType: a.contentType,
          remunerated: a.remunerated,
          managedByAdmin: a.managedByAdmin,
          status: a.status,
          submittedVideoStorageId: a.submittedVideoStorageId,
          submittedVideoMimeType: a.submittedVideoMimeType,
          submittedVideoStreamUid: a.submittedVideoStreamUid,
          submittedVideoStreamStatus: a.submittedVideoStreamStatus,
          videoReviewFeedback: a.videoReviewFeedback,
          deadlineReminderSentAt: a.deadlineReminderSentAt,
          videoRejectedAt: a.videoRejectedAt,
          lastNudgeAt: a.lastNudgeAt,
          publishedUrl: a.publishedUrl,
          publishedAt: a.publishedAt,
          publishedBy: a.publishedBy,
          submittedUrl: a.submittedUrl,
          submittedAt: a.submittedAt,
          submittedPlatform: a.submittedPlatform,
          publicationId: a.publicationId,
          adminFeedback: a.adminFeedback,
          modelVideos: a.modelVideos,
          assetFolderIds: a.assetFolderIds,
          assetFolderId: a.assetFolderId,
          overlayText: a.overlayText,
          instructions: a.instructions,
          // ── Rémunération — servie DÉLIBÉRÉMENT (cf en-tête) ──────────────
          rateSnapshot: a.rateSnapshot,
          pricingSnapshot: a.pricingSnapshot,
          clipRateSnapshot: a.clipRateSnapshot,
          challengeId: a.challengeId,
          challengeRemovedAt: a.challengeRemovedAt,
          createdAt: a.createdAt,
          creatorName: creatorMap.get(a.creatorId) ?? a.creatorNameSnapshot ?? "—",
          creatorStatus: creatorStatusMap.get(a.creatorId) ?? null,
          // Fuseau de la créatrice — l'écran en a besoin pour juger « en retard »
          // sur SA journée. `null` = inconnu ⇒ l'écran retombe sur Paris.
          creatorTimezone: zoneMap.get(a.creatorId) ?? null,
          formatName: a.formatId ? (formatMap.get(a.formatId) ?? "—") : null,
          targets,
          origin: (a.scriptCombo ? "script" : "format") as "script" | "format",
          // VIDÉO EN PLUS (à l'initiative du créateur) : badge et filtre, son
          // hook en titre — elle n'a ni script ni format.
          initiative: a.initiative ?? null,
          scriptHook: a.initiative === "creator" ? (a.scriptHook ?? null) : null,
          scriptCampaignName,
          scriptCampaignId,
          scriptCampaignStatus,
          comboSummary,
          // Date de publication réelle (confirmation) → statut calendrier (B) et
          // vue calendrier (C). null tant qu'elle n'est pas sortie PARTOUT : une
          // plateforme en attente de lien la laisse « prévue » (cf completedPostedAt).
          postedAt: completedPostedAt(a),
          // Assets — N dossiers liés (badge admin). linkedFolderIds = source
          // résolue (dual-read) pour pré-cocher la modale ; total = somme des
          // fichiers across dossiers liés.
          linkedFolderIds: linkedAssetFolderIds,
          assetFolderNames: linkedAssetFolderIds
            .map((id) => assetFolderMap.get(id))
            .filter((n): n is string => n !== undefined),
          assetFolderCount: linkedAssetFolderIds.reduce(
            (sum, id) => sum + (assetCountByFolder.get(id) ?? 0),
            0,
          ),
        };
      });
}

/** Compteur d'assignments "video_submitted" — badge sidebar de la file de revue. */
export const countVideoSubmitted = permissionQuery("review.manage")({
  args: {},
  handler: (ctx) => countVideoSubmittedCore(ctx),
});

/**
 * Le MÊME compte pour la carte « À valider » de l'accueil, sous le bloc qui
 * gouverne cette carte (`assignments.manage`, cf ActionDashboard). L'accueil
 * lisait `listAssignments` entier (1,4 Mio sur Snytch, renvoyé à chaque
 * écriture) pour n'en afficher que ce nombre.
 */
export const countVideoSubmittedForDashboard = permissionQuery(
  "assignments.manage",
)({
  args: {},
  handler: (ctx) => countVideoSubmittedCore(ctx),
});

async function countVideoSubmittedCore(ctx: ProjectQueryCtx): Promise<number> {
  const subs = await ctx.db
    .query("assignments")
    .withIndex("by_project_status", (q) =>
      q.eq("projectId", ctx.projectId).eq("status", "video_submitted"),
    )
    .collect();
  // Même périmètre que la file : le badge ne compte que ce que l'écran montre.
  return filterByCreatorScope(
    subs,
    (a) => a.creatorId,
    await creatorScopeFor(ctx, ctx.userId, ctx.projectId),
  ).length;
}

/**
 * La NOTIF du combo, à recopier sur la publication (analytics par notif). Objet
 * vide sans notif : la publication reste strictement identique à avant la
 * brique. Seul l'id part — le texte reste figé sur l'assignation.
 */
function notifOfCombo(combo: {
  notifBrickId?: Id<"scriptBricks">;
}): { notifBrickId?: Id<"scriptBricks"> } {
  return combo.notifBrickId ? { notifBrickId: combo.notifBrickId } : {};
}

/**
 * Le SCÉNARIO de la conversation de la vidéo, recopié sur la publication
 * (analytics par scénario, cf convex/scenarioAnalytics). Objet vide sans conv :
 * publication inchangée.
 */
function scenarioOfAssignment(a: Doc<"assignments">): {
  scenarioId?: Id<"scenarios">;
} {
  return a.scenarioId ? { scenarioId: a.scenarioId } : {};
}

/**
 * Le combo que porte la PUBLICATION d'une mission de script : ce que lisent les
 * analytics par script (convex/scriptAnalytics.ts, `hookRunsOf`). `null` sans
 * combo ou sans `comboKey`. Écrit à la publication, et réaligné par
 * `reecrire_mission` avec `aligner_sur_video` quand le script de la mission ne
 * disait pas ce que la créatrice a tourné.
 */
export function comboDePublication(a: Pick<Doc<"assignments">, "scriptCombo" | "comboKey" | "scenarioId">) {
  if (!a.scriptCombo || a.comboKey === undefined) return null;
  return {
    campaignId: a.scriptCombo.campaignId,
    hookBrickId: a.scriptCombo.hookBrickId,
    ...(a.scriptCombo.corpsBrickId ? { corpsBrickId: a.scriptCombo.corpsBrickId } : {}),
    fluxBrickId: a.scriptCombo.fluxBrickId,
    ctaBrickId: a.scriptCombo.ctaBrickId,
    comboKey: a.comboKey,
    ...notifOfCombo(a.scriptCombo),
    ...(a.scenarioId ? { scenarioId: a.scenarioId } : {}),
  };
}

/**
 * Matérialise la publication d'un assignment de SCRIPT et y RACCORDE le combo
 * (analytics S3). Un script = vidéo verticale → mediaType "short". `opts` porte
 * l'URL/plateforme/date du POST PUBLIÉ (résolus à l'étape `published`).
 *
 * Type de retour ANNOTÉ (ctx.runMutation(internal.*) → TS7022). NE PAS retirer.
 */
async function materializeScriptPublication(
  ctx: MutationCtx,
  a: Doc<"assignments">,
  projectId: Id<"projects">,
  opts: { url: string; platform: Plateforme; datePubli: number },
): Promise<Id<"publications">> {
  if (!a.scriptCombo || a.comboKey === undefined) {
    throw err(ERR.SCRIPT_COMBO_MISSING, "Combo de script manquant — matérialisation impossible.");
  }
  let compte: string;
  if (a.accountId) {
    const account = await ctx.db.get(a.accountId);
    compte = account?.handle ?? "—";
  } else {
    const creator = await ctx.db.get(a.creatorId);
    compte = creator?.name ?? "—";
  }
  return await ctx.runMutation(internal.publications.createFromAssignment, {
    projectId,
    assignmentId: a._id,
    mediaType: "short",
    plateforme: opts.platform,
    compte,
    datePubli: opts.datePubli,
    postUrl: opts.url,
    scriptCombo: {
      campaignId: a.scriptCombo.campaignId,
      hookBrickId: a.scriptCombo.hookBrickId,
      corpsBrickId: a.scriptCombo.corpsBrickId,
      fluxBrickId: a.scriptCombo.fluxBrickId,
      ctaBrickId: a.scriptCombo.ctaBrickId,
      comboKey: a.comboKey,
      ...notifOfCombo(a.scriptCombo),
      ...scenarioOfAssignment(a),
    },
  });
}

/**
 * Chantier C — matérialise la publication d'UNE cible (1 plateforme, 1 compte)
 * à la publication. Script → pub "short" + combo ; format non-custom → pub du
 * type ; format custom → pas de pub (null). Compte résolu depuis target.accountId
 * (fallback nom du créateur si legacy sans compte). Appelé en boucle sur les
 * cibles par confirmPublication, qui gère l'accrual base PAR POST.
 *
 * Type de retour ANNOTÉ (ctx.runMutation(internal.*) → TS7022). NE PAS retirer.
 */
async function materializeTargetPublication(
  ctx: MutationCtx,
  a: Doc<"assignments">,
  projectId: Id<"projects">,
  target: { platform: Plateforme; accountId?: Id<"comptes"> },
  url: string,
  datePubli: number,
): Promise<Id<"publications"> | null> {
  let compte: string;
  if (target.accountId) {
    const account = await ctx.db.get(target.accountId);
    compte = account?.handle ?? "—";
  } else {
    const creator = await ctx.db.get(a.creatorId);
    compte = creator?.name ?? "—";
  }
  // Qualification héritée de l'assignation. `contentType` absent ⇒ on ne pose
  // RIEN (publication normale, comportement d'avant ce champ). `remunerated`
  // passe par normalizeRemunere : on ne stocke `remunere` que s'il DIVERGE de
  // « payé ssi pas warmup » — invariant du LOT 2, sinon on créerait 200 lignes
  // explicites qui rendraient invisible la poignée de vraies exceptions.
  const isWarmup =
    a.contentType === undefined ? undefined : a.contentType === "warmup";
  const remunere =
    a.remunerated === undefined || isWarmup === undefined
      ? undefined
      : normalizeRemunere(isWarmup, a.remunerated);
  const qualification = {
    ...(isWarmup !== undefined ? { isWarmup } : {}),
    ...(remunere !== undefined ? { remunere } : {}),
  };
  const isScript = a.scriptCombo !== undefined && a.formatId === undefined;
  if (isScript) {
    if (!a.scriptCombo || a.comboKey === undefined) {
      throw err(ERR.SCRIPT_COMBO_MISSING, "Combo de script manquant — matérialisation impossible.");
    }
    return await ctx.runMutation(internal.publications.createFromAssignment, {
      projectId,
      assignmentId: a._id,
      mediaType: "short",
      plateforme: target.platform,
      compte,
      datePubli,
      postUrl: url,
      scriptCombo: {
        campaignId: a.scriptCombo.campaignId,
        hookBrickId: a.scriptCombo.hookBrickId,
        corpsBrickId: a.scriptCombo.corpsBrickId,
        fluxBrickId: a.scriptCombo.fluxBrickId,
        ctaBrickId: a.scriptCombo.ctaBrickId,
        comboKey: a.comboKey,
        ...notifOfCombo(a.scriptCombo),
        ...scenarioOfAssignment(a),
      },
      ...qualification,
    });
  }
  // SCRIPT LIBRE (défi) — ni combinaison à tracer, ni format à lire. La
  // publication est matérialisée quand même : c'est elle qui porte les vues, et
  // sans elle une vidéo de défi publiée ne compterait NI au score NI à la paie.
  // Elle n'a simplement pas de `scriptCombo` — il n'y a pas de briques à
  // attribuer, et en inventer une fausserait les analytics par combinaison.
  // VIDÉO EN PLUS — même cas : pas de script, pas de format, et c'est sa
  // publication qui porte les vues qui la paient.
  if ((a.freeScript !== undefined || a.initiative === "creator") && a.formatId === undefined) {
    return await ctx.runMutation(internal.publications.createFromAssignment, {
      projectId,
      assignmentId: a._id,
      mediaType: "short",
      plateforme: target.platform,
      compte,
      datePubli,
      postUrl: url,
      ...qualification,
    });
  }
  const format = a.formatId ? await ctx.db.get(a.formatId) : null;
  if (!format) throw err(ERR.FORMAT_NOT_FOUND, "Format introuvable.");
  if (format.type === "custom") return null; // custom = pas de publication trackée.
  return await ctx.runMutation(internal.publications.createFromAssignment, {
    projectId,
    assignmentId: a._id,
    mediaType: format.type,
    plateforme: target.platform,
    compte,
    datePubli,
    postUrl: url,
    ...qualification,
  });
}

// ─── Revue vidéo (admin) — NE crédite ni ne matérialise RIEN (cf published) ───

/** video_submitted → to_publish. Approuve la vidéo ; le paiement attend la
 *  publication (published). Idempotent. */
export const reviewVideoApprove = permissionMutation("review.manage")({
  args: {
    id: v.id("assignments"),
    // RETOUCHE (convex/videoRetouch) : « retouch » valide le fichier coupé ou
    // accéléré, qui devient la vidéo du créateur. Absent = l'originale (l'outil
    // MCP `valider_video`, une carte sans retouche).
    version: v.optional(v.union(v.literal("original"), v.literal("retouch"))),
  },
  handler: (ctx, { id, version }) => reviewVideoApproveCore(ctx, id, { version }),
});

/** Cœur de « Valider » — l'écran Validation et l'outil MCP `valider_video`. */
export async function reviewVideoApproveCore(
  ctx: ProjectMutationCtx,
  id: Id<"assignments">,
  opts: { via?: "claude"; version?: "original" | "retouch" } = {},
) {
  const a = await requireProjectAssignmentInScope(ctx, id);
  if (a.status === "to_publish") return { ok: true, alreadyApproved: true };
  if (a.status !== "video_submitted") {
    throw err(ERR.VIDEO_NOT_IN_REVIEW_APPROVE, "Seules les vidéos en revue peuvent être validées.");
  }
  // Temps de réponse : la décision est notée AVANT que la mission quitte la
  // file (l'entrée dans la file est lue sur la mission telle qu'elle était).
  // La version retouchée devient LA vidéo ; l'originale validée efface la
  // retouche (un passage encore en calcul verra son fichier jeté à l'arrivée).
  const retouche =
    opts.version === "retouch" ? await applyRetouch(ctx, a) : await clearRetouch(ctx, a);
  await enregistrerDecision(ctx, a, "approved", { userId: ctx.userId, via: opts.via });
  await ctx.db.patch(id, { ...retouche, status: "to_publish", inReviewSince: undefined });
  // Notification créateur — hors transaction : un échec d'email ne remet pas
  // en cause la validation. Non atteint sur le retour idempotent ci-dessus,
  // donc re-valider n'envoie pas de second mail.
  await ctx.scheduler.runAfter(0, internal.emails.sendVideoApproved, {
    assignmentId: id,
  });
  // Notification hors-app — même contrat : planifiée, donc la validation est
  // DÉJÀ committée. Placée APRÈS le retour idempotent ci-dessus : re-valider
  // n'envoie pas un second message.
  await ctx.scheduler.runAfter(0, internal.notifications.notifyVideoReviewed, {
    assignmentId: id,
    actorUserId: ctx.userId,
  });
  return { ok: true, alreadyApproved: false };
}

/** video_submitted → video_rejected (feedback obligatoire, visible créateur). */
export const reviewVideoReject = permissionMutation("review.manage")({
  args: { id: v.id("assignments"), feedback: v.string() },
  handler: (ctx, { id, feedback }) => reviewVideoRejectCore(ctx, id, feedback),
});

/** Cœur de « Refuser » — l'écran Validation et l'outil MCP `refuser_video`. */
export async function reviewVideoRejectCore(
  ctx: ProjectMutationCtx,
  id: Id<"assignments">,
  feedback: string,
  opts: { via?: "claude" } = {},
) {
  const a = await requireProjectAssignmentInScope(ctx, id);
  if (a.status !== "video_submitted") {
    throw err(ERR.VIDEO_NOT_IN_REVIEW_REJECT, "Seules les vidéos en revue peuvent être refusées.");
  }
  const fb = feedback.trim();
  if (fb.length === 0) {
    throw err(ERR.REJECTION_REASON_REQUIRED, "Un motif de refus est requis.");
  }
  await enregistrerDecision(ctx, a, "rejected", { userId: ctx.userId, via: opts.via });
  // Le motif est le premier message de l'équipe sur le fil de la mission.
  await addRejectionMessage(ctx, a, fb, { userId: ctx.userId, via: opts.via });
  await ctx.db.patch(id, {
    // Refusée : la retouche n'a plus d'objet, le créateur renverra une vidéo.
    ...(await clearRetouch(ctx, a)),
    status: "video_rejected",
    videoReviewFeedback: fb,
    // Horodate le refus → la file « à traiter » peut repérer ceux qui stagnent.
    videoRejectedAt: Date.now(),
    inReviewSince: undefined,
  });
  // Notification créateur avec le feedback DÉJÀ saisi ici (aucune ressaisie
  // demandée à l'admin). Hors transaction : le refus reste acquis si l'email
  // échoue.
  await ctx.scheduler.runAfter(0, internal.emails.sendVideoRejected, {
    assignmentId: id,
  });
  // Le MOTIF voyage en argument : il est déjà validé non vide ici, et le
  // message hors-app le rend EN ENTIER (c'est tout son contenu utile).
  await ctx.scheduler.runAfter(0, internal.notifications.notifyVideoReviewed, {
    assignmentId: id,
    actorUserId: ctx.userId,
    rejectionReason: fb,
  });
  return { ok: true };
}

/** Fenêtre anti-spam d'une relance MANUELLE : 1 par mission et par 24 h. */
export const NUDGE_COOLDOWN_MS = 24 * 60 * 60 * 1000;

/**
 * Relance MANUELLE d'un créateur sur une mission (bouton « Relancer » de la file
 * à traiter et de /assignments). L'email part via le canal du chantier B, donc
 * hors transaction : un Resend en panne ne fait pas échouer la relance côté DB.
 *
 * Anti-spam : une seule relance par mission et par fenêtre de 24 h. Le marqueur
 * est posé DANS la mutation — l'envoi étant asynchrone, on ne peut pas attendre
 * son issue, et il vaut mieux rater une relance qu'en envoyer dix.
 *
 * Ne relance QUE les missions où la balle est dans le camp du créateur
 * (UNFINISHED_STATUSES, partagé avec le cron de rappel).
 */
export const nudgeAssignment = permissionMutation("assignments.manage")({
  args: { assignmentId: v.id("assignments") },
  handler: (ctx, { assignmentId }) => nudgeAssignmentCore(ctx, assignmentId),
});

/** Cœur de « Relancer » — l'écran et l'outil MCP `relancer`. */
export async function nudgeAssignmentCore(ctx: ProjectMutationCtx, assignmentId: Id<"assignments">) {
  const a = await ctx.db.get(assignmentId);
  if (!a || a.projectId !== ctx.projectId) {
    throw err(ERR.MISSION_NOT_FOUND, "Mission introuvable.");
  }
  await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, a.creatorId);
  const relançable = (UNFINISHED_STATUSES as readonly string[]).includes(
    a.status,
  );
  if (!relançable) {
    throw err(ERR.MISSION_NOT_WAITING_CREATOR, "Cette mission n'attend pas le créateur.");
  }
  const now = Date.now();
  if (
    a.lastNudgeAt !== undefined &&
    now - a.lastNudgeAt < NUDGE_COOLDOWN_MS
  ) {
    return { sent: false, reason: "cooldown" as const };
  }
  await ctx.db.patch(assignmentId, { lastNudgeAt: now });
  await ctx.scheduler.runAfter(0, internal.emails.sendManualNudge, {
    assignmentId,
  });
  return { sent: true, reason: null };
}

/**
 * File de revue vidéo : assignments en video_submitted, avec le MP4 résolu en URL
 * signée (lecture in-app admin). Origin script → nom de campagne visible ADMIN.
 */
/**
 * ORDRE DE LA FILE DE VALIDATION — par date de PUBLICATION prévue, pas par date
 * de création.
 *
 * Le tri était `createdAt` croissant. Or une assignation de LOT crée ses N lignes
 * dans la même transaction : elles portent le MÊME `createdAt` à la milliseconde
 * près, et le tri ne départageait rien. Cinq vidéos soumises ensemble arrivaient
 * donc dans un ordre arbitraire, sans que rien à l'écran ne dise laquelle devait
 * sortir le lendemain.
 *
 * SANS `postDate` → EN DERNIER, jamais en tête. Une mission sans date de
 * publication n'est pas urgente, elle est non planifiée ; la remonter au-dessus
 * d'un post prévu demain inverserait exactement la question qu'on veut trancher.
 * (27 % du parc n'a pas de postDate — ce n'est pas un cas de bord.)
 *
 * Départages : `dueDate` (échéance de production) puis `createdAt`, pour que
 * l'ordre soit TOTAL — deux rendus successifs de la même file donnent la même
 * liste.
 */
function compareByPostDate(
  a: Doc<"assignments">,
  b: Doc<"assignments">,
): number {
  const pa = a.postDate ?? Number.POSITIVE_INFINITY;
  const pb = b.postDate ?? Number.POSITIVE_INFINITY;
  if (pa !== pb) return pa - pb;
  if (a.dueDate !== b.dueDate) return a.dueDate - b.dueDate;
  return a.createdAt - b.createdAt;
}

export const listVideoSubmitted = permissionQuery("review.manage")({
  args: {},
  handler: (ctx) => listVideoSubmittedCore(ctx),
});

/** Le calcul de l'écran Validation — appelé par la query ci-dessus ET par l'outil MCP `validation`. */
export async function listVideoSubmittedCore(ctx: ProjectQueryCtx) {
    const subs = filterByCreatorScope(
      await ctx.db
        .query("assignments")
        .withIndex("by_project_status", (q) =>
          q.eq("projectId", ctx.projectId).eq("status", "video_submitted"),
        )
        .collect(),
      (a) => a.creatorId,
      await creatorScopeFor(ctx, ctx.userId, ctx.projectId),
    );
    // Les briques des SEULES vidéos en attente (hook, flux, CTA de chacune),
    // lues par id : la file relisait toutes les briques du projet (0,85 Mo sur
    // Snytch, 85 % de sa lecture) pour en nommer une poignée. Une brique d'un
    // autre projet reste hors de la carte, comme avec la lecture par projet.
    const brickIds = [
      ...new Set(
        subs.flatMap((a) =>
          a.scriptCombo
            ? [a.scriptCombo.hookBrickId, a.scriptCombo.fluxBrickId, a.scriptCombo.ctaBrickId]
            : [],
        ),
      ),
    ];
    const [creators, formats, campaigns, comptes, scriptBricks, challenges] =
      await Promise.all([
        ctx.db
          .query("creators")
          .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
          .collect(),
        ctx.db
          .query("formats")
          .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
          .collect(),
        ctx.db
          .query("scriptCampaigns")
          .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
          .collect(),
        ctx.db
          .query("comptes")
          .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
          .collect(),
        Promise.all(brickIds.map((id) => ctx.db.get(id))).then((bs) =>
          bs.filter(
            (b): b is Doc<"scriptBricks"> => b !== null && b.projectId === ctx.projectId,
          ),
        ),
        ctx.db
          .query("challenges")
          .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
          .collect(),
      ]);
    const creatorMap = new Map(creators.map((c) => [c._id, c.name]));
    const formatMap = new Map(formats.map((f) => [f._id, f.name]));
    const campaignMap = new Map(campaigns.map((c) => [c._id, c.name]));
    const challengeMap = new Map(challenges.map((c) => [c._id, c.name]));
    const compteMap = new Map(comptes.map((c) => [c._id, c.handle]));
    const brickMap = new Map(scriptBricks.map((b) => [b._id, b]));
    return Promise.all(
      subs
        .sort(compareByPostDate)
        .map(async (a) => {
          const combo = a.scriptCombo;
          // Résumé combo (Hook · Flux · CTA) — contexte ADMIN, comme la modale
          // « Voir le script » côté Assignments. Null hors origine script.
          let comboSummary: string | null = null;
          // HOOK LIBRE — la créatrice a reformulé l'accroche : le relecteur doit
          // le savoir avant de comparer la vidéo au texte figé, sinon il refuse
          // une vidéo conforme parce qu'elle ne dit pas l'exemple mot pour mot.
          let hookLibre = false;
          if (combo) {
            const hook = brickMap.get(combo.hookBrickId);
            const flux = brickMap.get(combo.fluxBrickId);
            const cta = brickMap.get(combo.ctaBrickId);
            comboSummary = `${hook?.label ?? "?"} · ${flux?.label ?? "?"} · ${cta?.label ?? "?"}`;
            hookLibre = hookLibreOf(hook) !== null;
          }
          return {
            _id: a._id,
            creatorName: creatorMap.get(a.creatorId) ?? a.creatorNameSnapshot ?? "—",
            label: combo
              ? (campaignMap.get(combo.campaignId) ?? "Script")
              : a.formatId
                ? (formatMap.get(a.formatId) ?? "—")
                : "—",
            origin: (combo ? "script" : "format") as "script" | "format",
            // VIDÉO EN PLUS : pas de script à comparer, le hook tapé par le
            // créateur à la place. Sans ce champ, la carte la présenterait comme
            // une mission dont le brief a disparu.
            extraHook: a.initiative === "creator" ? (a.scriptHook ?? "") : null,
            // DÉFI — sans ce champ, une soumission de défi arriverait dans la
            // file exactement comme une vidéo ordinaire, sous le nom de la
            // campagne dont son script est tiré. L'admin ne saurait pas que ce
            // qu'il valide compte dans un classement en cours, ni lequel.
            challengeName:
              a.challengeId !== undefined
                ? (challengeMap.get(a.challengeId) ?? "Défi")
                : null,
            // Chantier C — cibles (plateforme + compte) : « 1 vidéo → N posts ».
            targets: (a.targets ?? []).map((t) => ({
              platform: t.platform,
              accountHandle: t.accountId
                ? (compteMap.get(t.accountId) ?? null)
                : null,
            })),
            dueDate: a.dueDate,
            // Date de PUBLICATION planifiée — c'est elle qui dit ce qui doit
            // sortir demain. `dueDate` ne peut pas jouer ce rôle : un lot
            // d'assignation partage UNE échéance de production, si bien que cinq
            // vidéos soumises ensemble affichaient cinq fois la même date.
            postDate: a.postDate ?? null,
            postWindow: a.postWindow ?? null,
            // Entrée dans la file — « envoyée il y a » sur la carte. Null pour
            // une vidéo entrée avant la mesure (heure inconnue, rien affiché).
            inReviewSince: a.inReviewSince ?? null,
            videoStorageId: a.submittedVideoStorageId ?? null,
            videoUrl: a.submittedVideoStorageId
              ? await urlVideo(ctx, a.submittedVideoStorageId)
              : null,
            videoMimeType: a.submittedVideoMimeType ?? "video/mp4",
            // Cloudflare Stream : UID + état du transcoding. "ready" → la carte
            // affiche le PLAYER Stream (HEVC lisible inline) ; "processing" → un
            // message « transcoding en cours » (la réactivité Convex bascule sur
            // le player dès que c'est prêt) ; null/error → fallback <video> +
            // bouton télécharger. Scopé projet (la soumission appartient au
            // projet), UID exposé au seul admin du projet.
            streamUid: a.submittedVideoStreamUid ?? null,
            streamStatus: a.submittedVideoStreamStatus ?? null,
            // RETOUCHE (convex/videoRetouch) : le choix en cours, son état et,
            // une fois prête, le fichier retouché à comparer à l'original.
            retouch: {
              mode: a.retouchMode ?? null,
              status: a.retouchStatus ?? null,
              startedAt: a.retouchStartedAt ?? null,
              url: a.retouchStorageId ? await urlVideo(ctx, a.retouchStorageId) : null,
              sourceSec: a.retouchSourceSec ?? null,
              outputSec: a.retouchOutputSec ?? null,
              blanksRemoved: a.retouchBlanksRemoved ?? null,
              noBlanks: a.retouchNoBlanks === true,
            },
            // SCRIPT MONTÉ FIGÉ (labels:false, sans titres ##) : on l'AFFICHE
            // tel quel pour comparer vidéo ↔ script attendu. JAMAIS re-dérivé —
            // cohérent avec AssignmentScriptDialog. Null hors origine script.
            assembledScript: (await texteDeMission(ctx, a)) ?? null,
            comboSummary,
            hookLibre,
          };
        }),
    );
}

/** « Publiées récemment » (admin) : assignments en published, URL + créateur. */
export const listPublished = permissionQuery("review.manage")({
  args: {},
  handler: (ctx) => listPublishedCore(ctx),
});

/** Le calcul de l'écran Validation — appelé par la query ci-dessus ET par l'outil MCP `validation`. */
export async function listPublishedCore(ctx: ProjectQueryCtx) {
    const pubs = filterByCreatorScope(
      await ctx.db
        .query("assignments")
        .withIndex("by_project_status", (q) =>
          q.eq("projectId", ctx.projectId).eq("status", "published"),
        )
        .collect(),
      (a) => a.creatorId,
      await creatorScopeFor(ctx, ctx.userId, ctx.projectId),
    );
    const [creators, formats, comptes] = await Promise.all([
      ctx.db
        .query("creators")
        .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
        .collect(),
      ctx.db
        .query("formats")
        .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
        .collect(),
      ctx.db
        .query("comptes")
        .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
        .collect(),
    ]);
    const creatorMap = new Map(creators.map((c) => [c._id, c.name]));
    const formatMap = new Map(formats.map((f) => [f._id, f.name]));
    const compteMap = new Map(comptes.map((c) => [c._id, c.handle]));
    // publishedAt représentatif = max des cibles (fallback legacy a.publishedAt).
    const pubAtOf = (a: Doc<"assignments">) =>
      Math.max(
        a.publishedAt ?? 0,
        ...(a.targets ?? []).map((t) => t.publishedAt ?? 0),
      );
    return pubs
      .sort((a, b) => pubAtOf(b) - pubAtOf(a))
      .map((a) => ({
        _id: a._id,
        creatorName: creatorMap.get(a.creatorId) ?? a.creatorNameSnapshot ?? "—",
        label: a.scriptCombo
          ? "Script"
          : a.formatId
            ? (formatMap.get(a.formatId) ?? "—")
            : "—",
        publishedAt: pubAtOf(a) || null,
        // Chantier C — N posts (1 par plateforme) avec URL + compte.
        targets: (a.targets ?? []).map((t) => ({
          platform: t.platform,
          accountHandle: t.accountId
            ? (compteMap.get(t.accountId) ?? null)
            : null,
          publishedUrl: t.publishedUrl ?? null,
        })),
      }));
}

export const backfillManagedAssignments = internalMutation({
  args: {},
  handler: async (
    ctx,
  ): Promise<{ updated: number; skippedMixed: number }> => {
    const assignments = await ctx.db.query("assignments").collect();
    let updated = 0;
    let skippedMixed = 0;
    for (const a of assignments) {
      if (a.managedByAdmin) continue; // déjà géré (idempotence)
      if (a.status !== "todo" && a.status !== "in_progress") continue; // non-agi
      const targets = a.targets ?? [];
      if (targets.length === 0) continue;
      const comptes = await Promise.all(
        targets.map((t) => (t.accountId ? ctx.db.get(t.accountId) : null)),
      );
      const managedCount = comptes.filter((c) => c?.managedByAdmin).length;
      if (managedCount === 0) continue; // aucune cible gérée → assignment normal
      if (managedCount < targets.length) {
        // Mix géré/non-géré (antérieur à l'homogénéité) : ambigu → laissé manuel.
        skippedMixed++;
        continue;
      }
      await ctx.db.patch(a._id, { managedByAdmin: true, status: "to_publish" });
      updated++;
    }
    return { updated, skippedMixed };
  },
});

/**
 * S3 — BACKFILL idempotent du raccord combo ↔ publication. À lancer une fois si
 * des posts de SCRIPT ont été validés AVANT S3 (sous S2 : aucune publication
 * n'était matérialisée → publicationId absent). Pour chaque assignment de script
 * validé :
 *   - publication absente (cas S2)  → matérialise + pose publicationId + combo ;
 *   - publication présente sans combo → patche scriptCombo ;
 *   - publication présente avec combo → no-op (idempotent).
 * Un assignment non matérialisable (plateforme/URL manquante) est compté en
 * `skipped` sans interrompre le reste.
 *
 * Runnable : `npx convex run assignments:backfillPublicationCombos` (dev / --prod).
 * Type de retour ANNOTÉ (ctx.runMutation(internal.*) via le helper → TS7022).
 */
export const backfillPublicationCombos = internalMutation({
  args: {},
  handler: async (
    ctx,
  ): Promise<{
    materialized: number;
    attached: number;
    alreadyOk: number;
    skipped: number;
  }> => {
    const assignments = await ctx.db.query("assignments").collect();
    let materialized = 0;
    let attached = 0;
    let alreadyOk = 0;
    let skipped = 0;
    for (const a of assignments) {
      // Cible : assignments de SCRIPT validés (ou payés) uniquement.
      if (!a.scriptCombo || a.formatId !== undefined) continue;
      if (a.status !== "validated" && a.status !== "paid") continue;
      if (a.comboKey === undefined) {
        skipped++;
        continue;
      }
      const combo = {
        campaignId: a.scriptCombo.campaignId,
        hookBrickId: a.scriptCombo.hookBrickId,
        corpsBrickId: a.scriptCombo.corpsBrickId,
        fluxBrickId: a.scriptCombo.fluxBrickId,
        ctaBrickId: a.scriptCombo.ctaBrickId,
        comboKey: a.comboKey,
        ...notifOfCombo(a.scriptCombo),
        ...scenarioOfAssignment(a),
      };
      if (a.publicationId === undefined) {
        // Cas S2 : pas de publication. La matérialiser rétroactivement exige une
        // plateforme + URL (published ou legacy submitted) ; sinon skip propre.
        const url = a.publishedUrl ?? a.submittedUrl;
        if (a.submittedPlatform === undefined || url === undefined) {
          skipped++;
          continue;
        }
        const publicationId = await materializeScriptPublication(
          ctx,
          a,
          a.projectId,
          {
            url,
            platform: a.submittedPlatform,
            datePubli: a.publishedAt ?? a.submittedAt ?? Date.now(),
          },
        );
        await ctx.db.patch(a._id, { publicationId });
        materialized++;
        continue;
      }
      const pub = await ctx.db.get(a.publicationId);
      if (!pub) {
        skipped++;
        continue;
      }
      if (pub.scriptCombo !== undefined) {
        alreadyOk++;
        continue;
      }
      await ctx.db.patch(a.publicationId, { scriptCombo: combo });
      attached++;
    }
    return { materialized, attached, alreadyOk, skipped };
  },
});

/**
 * MIGRATION — réécrit les statuts LEGACY vers la machine MP4 (0 perte, idempotent).
 *   submitted  → video_submitted   (en attente d'action admin)
 *   validated  → published         (URL fournie + pub matérialisée + base créditée)
 *   rejected   → video_rejected     (+ videoReviewFeedback = ancien adminFeedback)
 * Aligne aussi les champs : publishedUrl/publishedAt ← submittedUrl/submittedAt
 * pour les rows désormais published/paid. Idempotent : ne touche que les rows
 * encore sur un statut legacy ou aux champs published manquants.
 *
 * CHOIX : prod n'a que la démo (pas de vrais créateurs) → on migre proprement
 * vers la nouvelle machine. Le retrait des littéraux legacy de l'union (status)
 * est un RESSERRAGE ultérieur, une fois la migration passée partout.
 *
 * Runnable : `npx convex run assignments:migrateAssignmentStatuses [--prod]`.
 */
export const migrateAssignmentStatuses = internalMutation({
  args: {},
  handler: async (
    ctx,
  ): Promise<{
    submitted: number;
    validated: number;
    rejected: number;
    fieldsAligned: number;
  }> => {
    const all = await ctx.db.query("assignments").collect();
    let submitted = 0;
    let validated = 0;
    let rejected = 0;
    let fieldsAligned = 0;
    for (const a of all) {
      const patch: Partial<Doc<"assignments">> = {};
      if (a.status === "submitted") {
        patch.status = "video_submitted";
        submitted++;
      } else if (a.status === "validated") {
        patch.status = "published";
        validated++;
      } else if (a.status === "rejected") {
        patch.status = "video_rejected";
        if (a.videoReviewFeedback === undefined && a.adminFeedback !== undefined) {
          patch.videoReviewFeedback = a.adminFeedback;
        }
        rejected++;
      }
      const nextStatus = patch.status ?? a.status;
      if (
        (nextStatus === "published" || nextStatus === "paid") &&
        a.publishedUrl === undefined &&
        a.submittedUrl !== undefined
      ) {
        patch.publishedUrl = a.submittedUrl;
        patch.publishedAt = a.submittedAt ?? a.createdAt;
        fieldsAligned++;
      }
      if (Object.keys(patch).length > 0) await patcherMission(ctx, a._id, patch);
    }
    return { submitted, validated, rejected, fieldsAligned };
  },
});

/**
 * MIGRATION Chantier C — convertit les assignments MONO-compte (champs legacy
 * accountId/publishedUrl/publishedAt/publicationId + submittedPlatform) vers
 * `targets` à 1 entrée. Idempotent (skip si `targets` déjà présent). Plateforme
 * dérivée du compte (compte.plateforme) sinon de submittedPlatform. **0 perte** :
 * les champs legacy sont CONSERVÉS (resserrage ultérieur). Un legacy sans compte
 * ni plateforme (todo jamais démarré, absent de la démo) est `skipped` proprement.
 * Runnable : `npx convex run assignments:migrateAssignmentsToTargets [--prod]`.
 */
export const migrateAssignmentsToTargets = internalMutation({
  args: {},
  handler: async (
    ctx,
  ): Promise<{ migrated: number; skipped: number; alreadyOk: number }> => {
    const all = await ctx.db.query("assignments").collect();
    let migrated = 0;
    let skipped = 0;
    let alreadyOk = 0;
    for (const a of all) {
      if (a.targets !== undefined && a.targets.length > 0) {
        alreadyOk++;
        continue;
      }
      let platform = a.submittedPlatform as Plateforme | undefined;
      if (a.accountId) {
        const compte = await ctx.db.get(a.accountId);
        if (compte) platform = compte.plateforme;
      }
      if (platform === undefined) {
        skipped++;
        continue;
      }
      await patcherMission(ctx, a._id, {
        targets: [
          {
            platform,
            accountId: a.accountId,
            publishedUrl: a.publishedUrl,
            publishedAt: a.publishedAt,
            publicationId: a.publicationId,
          },
        ],
      });
      migrated++;
    }
    return { migrated, skipped, alreadyOk };
  },
});

/**
 * Le bonus de vues MANUEL (P8) ne vaut que pour une assignation SANS barème
 * figé : avec un `pricingSnapshot`, le bonus est dérivé automatiquement par la
 * paie (CPM + seuil). LA règle — la liste de l'écran Validation ne propose que
 * ce que `computeViewBonus` accepte.
 */
export function bonusManuelPossible(
  a: Pick<Doc<"assignments">, "pricingSnapshot">,
): boolean {
  return a.pricingSnapshot === undefined;
}

/**
 * P8 — assignments PUBLIÉS (avec publication) candidats au calcul de bonus
 * MANUEL, enrichis des vues du dernier snapshot (préremplissage) et du bonus
 * déjà crédité s'il existe.
 *
 * Seulement les éligibles (`bonusManuelPossible`), filtrés AVANT le calcul des
 * vues : le 05/10/2026, les 631 vidéos publiées des 5 projets avaient toutes un
 * barème — l'écran listait 602 lignes dont aucune ne pouvait recevoir de bonus
 * (le serveur refusait), et relevait leurs vues pour rien (844 Mo lus en base
 * sur 7 jours).
 *
 * Lues PAR INDEX : seules les publiées sans barème (`pricingSnapshot.pricingId`
 * absent ⇔ `pricingSnapshot` absent, cf schema). Relire toutes les publiées pour
 * les écarter au filtre coûtait ~2,3 Mo par appel et relançait la query à
 * chaque publication — pour rendre `[]`. Même ordre (création), même filtre.
 */
export const listValidatedForBonus = permissionQuery("payments.manage")({
  args: {},
  handler: async (ctx) => {
    const validated = (
      await ctx.db
        .query("assignments")
        .withIndex("by_project_status_pricing", (q) =>
          q
            .eq("projectId", ctx.projectId)
            .eq("status", "published")
            .eq("pricingSnapshot.pricingId", undefined),
        )
        .collect()
    ).filter(
      (a) =>
        bonusManuelPossible(a) &&
        (a.targets ?? []).some((t) => t.publicationId !== undefined),
    );
    // Rien d'éligible : ni créatrices, ni formats, ni paie à relire.
    if (validated.length === 0) return [];

    const [creators, formats, payments] = await Promise.all([
      ctx.db
        .query("creators")
        .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
        .collect(),
      ctx.db
        .query("formats")
        .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
        .collect(),
      ctx.db
        .query("payments")
        .withIndex("by_project_period", (q) => q.eq("projectId", ctx.projectId))
        .collect(),
    ]);
    const creatorMap = new Map(creators.map((c) => [c._id, c.name]));
    const formatMap = new Map(formats.map((f) => [f._id, f.name]));
    const bonusByAssignment = new Map<string, number>();
    for (const p of payments) {
      for (const li of p.lineItems) {
        if (li.kind === "bonus" && li.assignmentId)
          bonusByAssignment.set(li.assignmentId, li.amount);
      }
    }

    const rows = await Promise.all(
      validated.map(async (a) => {
        // Chantier C — agrège les vues sur TOUTES les publications des cibles.
        const pubIds = (a.targets ?? [])
          .map((t) => t.publicationId)
          .filter((p): p is Id<"publications"> => p !== undefined);
        // Le préremplissage du bonus est un montant PROPOSÉ À LA PAIE : il doit
        // lire les MÊMES vues que le moteur, donc les vues PAYABLES (posts
        // warmup exclus — le warmup existe précisément pour n'être jamais
        // rémunéré). assignmentViewsAndMetrics est la source unique partagée
        // avec le CPM et les paliers : aucune logique d'exclusion dupliquée ici.
        const { payableViews, hasMetrics } = await assignmentViewsAndMetrics(
          ctx,
          a,
        );
        const latestViews = payableViews;
        const hasSnapshot = hasMetrics;
        return {
          assignmentId: a._id,
          creatorName: creatorMap.get(a.creatorId) ?? a.creatorNameSnapshot ?? "—",
          formatName: a.formatId ? (formatMap.get(a.formatId) ?? "—") : "—",
          postCount: pubIds.length,
          latestViews: hasSnapshot ? latestViews : null,
          hasSnapshot,
          existingBonus: bonusByAssignment.get(a._id) ?? null,
        };
      }),
    );
    // Actionnables (avec snapshot) d'abord.
    return rows.sort((x, y) => Number(y.hasSnapshot) - Number(x.hasSnapshot));
  },
});

/**
 * P8 — BONUS DE VUES (manuel). Sur un assignment validé dont la publication a
 * des snapshots : montant calculé AUTORITATIVEMENT serveur depuis le
 * rateSnapshot figé (jamais un montant fourni par le client) = part liée aux
 * vues (viewBonus + bounty ; la base est déjà créditée à la validation). UN
 * seul bonus par assignment : recalculer REMPLACE la ligne (cf
 * upsertBonusLineItem), jamais d'ajout → idempotent.
 */
export const computeViewBonus = permissionMutation("payments.manage")({
  args: { id: v.id("assignments"), views: v.number() },
  handler: async (ctx, { id, views }) => {
    const a = await ctx.db.get(id);
    if (!a || a.projectId !== ctx.projectId) {
      throw err(ERR.ASSIGNMENT_NOT_FOUND, "Assignment introuvable.");
    }
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, a.creatorId);
    if (a.status !== "published") {
      throw err(ERR.BONUS_NEEDS_PUBLISHED, "Le bonus se calcule sur un assignment publié.");
    }
    if (!bonusManuelPossible(a)) {
      throw err(ERR.BONUS_IS_AUTOMATIC, "Bonus dérivé automatiquement du pricing (CPM + seuil) — non applicable manuellement.");
    }
    const hasPub = (a.targets ?? []).some((t) => t.publicationId !== undefined);
    if (!hasPub) {
      throw err(ERR.BONUS_NO_PUBLICATION, "Pas de publication matérialisée (format custom ?) — bonus non applicable.");
    }
    if (!Number.isFinite(views) || views < 0) {
      throw err(ERR.VIEW_COUNT_INVALID, "Nombre de vues invalide.");
    }
    const format = a.formatId ? await ctx.db.get(a.formatId) : null;
    // Chantier C — `views` = SOMME des vues des N plateformes (le bonus CPM
    // s'additionne sur les cibles). UN seul bonus par assignment (remplacement).
    const earnings = computeEarnings(a.rateSnapshot, views);
    // bonus = part liée aux vues uniquement (la base est déjà créditée par post).
    const bonusAmount =
      Math.round((earnings.viewBonus + earnings.bounty) * 100) / 100;
    await upsertBonusLineItem(ctx, {
      projectId: ctx.projectId,
      creatorId: a.creatorId,
      assignmentId: id,
      label: `${format?.name ?? "Format"} — bonus (${views} vues cumulées)`,
      amount: bonusAmount,
      now: Date.now(),
    });
    return { ok: true, bonus: bonusAmount };
  },
});

// ─── Créateur (isolé par ctx.creatorId) ──────────────────────────────────────

/**
 * Enrichit un assignment pour le CRÉATEUR. ISOLATION : on retire `scriptCombo`
 * et `comboKey` (décomposition/brick ids/perf) — le créateur ne reçoit QUE
 * le script monté (`assembledScript`) et le NOM DE CAMPAGNE (via missionLabelFor),
 * jamais les briques ni le tier. Le nom de campagne est le libellé de la mission
 * côté créateur (ex. « Format 3 - POV Demo »), pour qu'elle sache quel format
 * produire ; il reste distinct de la paie, où il ne fuite pas (lineItems génériques).
 */
/** Cibles enrichies côté créateur : plateforme + handle de SON compte + URL. */
async function enrichTargets(
  ctx: QueryCtx,
  a: Doc<"assignments">,
  /** Lecture mémorisée d'une liste (cf `lectureMemorisee`) ; `ctx.db.get` sinon. */
  get: LectureDoc = (id) => ctx.db.get(id),
) {
  return Promise.all(
    (a.targets ?? []).map(async (t) => {
      const account = t.accountId ? await get(t.accountId) : null;
      return {
        platform: t.platform,
        accountHandle: account?.handle ?? null,
        publishedUrl: t.publishedUrl ?? null,
        publishedAt: t.publishedAt ?? null,
      };
    }),
  );
}

/**
 * ISOLATION assets — le créateur ne voit QUE les dossiers liés à SON assignment
 * (dual-read assetFolderIds/legacy), TOUS dans son projet (chaque dossier
 * re-vérifié `projectId === a.projectId`). Résout les URLs signées, GROUPÉ par
 * dossier (ordre des liens). null si aucun dossier lié ou tous vides/introuvables.
 */
async function resolveAssignmentAssets(
  ctx: QueryCtx,
  a: Doc<"assignments">,
): Promise<{
  folders: {
    folderId: Id<"assetFolders">;
    name: string;
    items: {
      id: Id<"assets">;
      fileName: string;
      contentType: string;
      url: string | null;
    }[];
  }[];
} | null> {
  const ids = effectiveAssetFolderIds(a);
  if (ids.length === 0) return null;
  const folders: {
    folderId: Id<"assetFolders">;
    name: string;
    items: {
      id: Id<"assets">;
      fileName: string;
      contentType: string;
      url: string | null;
    }[];
  }[] = [];
  for (const fid of ids) {
    const folder = await ctx.db.get(fid);
    // ISOLATION : ignore tout dossier hors du projet de l'assignment.
    if (!folder || folder.projectId !== a.projectId) continue;
    const assets = await ctx.db
      .query("assets")
      .withIndex("by_folder", (q) => q.eq("folderId", fid))
      .collect();
    if (assets.length === 0) continue;
    const items = await Promise.all(
      assets
        .sort((x, y) => x.createdAt - y.createdAt)
        .map(async (asset) => ({
          id: asset._id,
          fileName: asset.fileName,
          contentType: asset.contentType,
          url: await urlSelonType(ctx, asset.storageId, asset.contentType),
        })),
    );
    folders.push({ folderId: fid, name: folder.name, items });
  }
  if (folders.length === 0) return null;
  return { folders };
}

/** Mode d'une brique vidéo (réplique lib/script-mode.BrickMode — A6). */
type BrickMode = "dire" | "afficher" | "les_deux";
/** Un bloc de la zone 🎬 (hook / flux) + son mode d'usage PAR BRIQUE. */
type VideoBlock = { text: string; mode: BrickMode };
/** Deux zones de destination d'un script monté (rendu créateur Snytch). La zone
 *  vidéo est éclatée PAR BRIQUE (hook, flux) pour porter un mode par bloc. */
type ScriptZones = { videoBlocks: VideoBlock[]; descriptionScript: string };

/**
 * DEUX ZONES (réglage du projet) — découpe le script monté en deux zones de DESTINATION pour l'affichage
 * créateur : « dans la vidéo » (hook + flux) vs « en description » (cta). Lit les
 * briques FIGÉES du combo et ne renvoie le découpage QUE s'il reconstruit
 * l'assembledScript figé À L'OCTET PRÈS (même join que assembleNoLabels côté
 * write, labels:false). Sinon — brique éditée depuis l'assignation, combo legacy
 * 4-briques (corps), ou cta vide — renvoie null : la fiche retombe alors sur la
 * carte unique « Vidéo à tourner » (le texte figé RESTE la source de vérité, cf.
 * scriptAssembly). Réglage éteint : rien n'est calculé ni renvoyé. Aucune
 * brique/id/campagne n'est exposé — UNIQUEMENT le texte, comme assembledScript.
 */
async function splitScriptZones(
  ctx: QueryCtx,
  a: Doc<"assignments">,
  combo: NonNullable<Doc<"assignments">["scriptCombo"]>,
  /** Le texte FIGÉ de l'assignation (hors du document, cf assignmentScriptText). */
  texte: string | undefined,
  /** La fiche du scénario de la mission : le texte figé est rempli, les briques aussi pour se comparer. */
  valeurs: ValeursFiche | null,
): Promise<ScriptZones | null> {
  // Réglage DU PROJET (convex/scriptZonesSetting) — même décision que l'aperçu
  // admin, qui la reçoit résolue par projectForClient.
  if (!isScriptZonesEnabled(await ctx.db.get(a.projectId))) return null;
  const sections = await splitScriptSections(ctx, combo, texte, valeurs);
  if (!sections || sections.end.length === 0) return null;
  return {
    // Zone vidéo PAR BRIQUE : chaque bloc porte son mode (défaut "les_deux" au
    // read, rétrocompat — réplique de lib/script-mode.resolveBrickMode, A6).
    videoBlocks: [sections.hook, sections.body],
    descriptionScript: sections.end,
  };
}

/** Le script monté en trois parties, dans l'ordre où il se dit. */
type ScriptSections = { hook: VideoBlock; body: VideoBlock; end: string };

/**
 * HOOK / CORPS / FIN (axe 4, maquette A1) — le texte figé de la mission rendu en
 * ses trois briques, pour que la fiche montre le hook en grand. Même lecture et
 * même garde que les zones Snytch, sans le réglage du projet : le découpage n'est
 * renvoyé que s'il reconstitue le texte figé À L'OCTET PRÈS (même assemblage que
 * le write path, labels:false). Brique éditée depuis l'attribution, combo legacy
 * 4-briques : null, la fiche montre le texte d'un seul tenant. Le MODE est
 * orthogonal au contenu → hors garde.
 */
async function splitScriptSections(
  ctx: QueryCtx,
  combo: NonNullable<Doc<"assignments">["scriptCombo"]>,
  texte: string | undefined,
  valeurs: ValeursFiche | null,
): Promise<ScriptSections | null> {
  const [hook, flux, cta] = await Promise.all([
    ctx.db.get(combo.hookBrickId),
    ctx.db.get(combo.fluxBrickId),
    ctx.db.get(combo.ctaBrickId),
  ]);
  if (!hook || !flux || !cta) return null;
  const h = remplirVariables(hook.content, valeurs).trim();
  const f = remplirVariables(flux.content, valeurs).trim();
  const c = remplirVariables(cta.content, valeurs).trim();
  if ([h, f, c].join("\n\n") !== texte) return null;
  return {
    hook: { text: h, mode: hook.mode ?? "les_deux" },
    body: { text: f, mode: flux.mode ?? "les_deux" },
    end: c,
  };
}

/** Une consigne de tournage attachée à un bloc du script. */
type ScriptInstruction = { slot: "hook" | "flux" | "cta"; text: string };

/**
 * CONSIGNES des briques du combo, dans l'ordre de montage — ce que l'admin a
 * écrit sous chaque bloc (« l'élément précis qui justifie la vérification »).
 *
 * Lues LIVE sur les briques, VOLONTAIREMENT : corriger une consigne fausse doit
 * réparer les missions déjà assignées. C'est l'inverse du TEXTE du script, figé
 * dans `assembledScript` — la consigne n'entre ni dans ce texte, ni dans la
 * garde anti-divergence de splitScriptZones, ni dans le comboKey.
 *
 * AUCUNE gate projet ici (contrairement aux zones de destination, propres à
 * Snytch) : un créateur dont la fiche retombe sur la carte unique doit voir ses
 * consignes lui aussi. Rien de la décomposition n'est exposé — pas d'id, pas de
 * label de brique, pas de campagne : le SLOT et le TEXTE, rien d'autre.
 */
async function scriptInstructionsOf(
  ctx: QueryCtx,
  combo: NonNullable<Doc<"assignments">["scriptCombo"]>,
): Promise<ScriptInstruction[]> {
  const bricks = await Promise.all([
    ctx.db.get(combo.hookBrickId),
    ctx.db.get(combo.fluxBrickId),
    ctx.db.get(combo.ctaBrickId),
  ]);
  const slots = ["hook", "flux", "cta"] as const;
  const out: ScriptInstruction[] = [];
  bricks.forEach((b, i) => {
    const text = b?.instruction?.trim();
    if (text) out.push({ slot: slots[i], text });
  });
  return out;
}

/** Un hook LIBRE tel que la fiche l'affiche, et le script qui le suit. */
type ScriptHookLibre = HookLibre & {
  /** Le texte figé SANS l'accroche (flux puis cta) — pour la carte unique. */
  reste: string;
};

/**
 * HOOK LIBRE du combo (cf convex/hookLibre.ts) — la brique hook donnée comme une
 * DIRECTION : l'idée, l'exemple principal et les autres formulations, lus LIVE
 * comme la consigne (basculer la brique met à jour les missions déjà
 * assignées).
 *
 * Null quand le hook est ordinaire, ou quand le texte figé ne commence plus par
 * l'exemple actuel (exemple corrigé depuis l'assignation) : la fiche garde alors
 * l'affichage ordinaire du texte figé, qui reste la source de vérité. Aucune
 * gate projet : une direction vaut pour la carte unique comme pour les deux
 * zones.
 */
async function scriptHookLibreOf(
  ctx: QueryCtx,
  combo: NonNullable<Doc<"assignments">["scriptCombo"]>,
  texte: string | undefined,
  /** La fiche du scénario : direction et exemples remplis comme le texte figé. */
  valeurs: ValeursFiche | null,
): Promise<ScriptHookLibre | null> {
  const hook = await ctx.db.get(combo.hookBrickId);
  return hookLibreDuTexte(hook ? briqueRemplie(hook, valeurs) : null, texte);
}

/**
 * NOTIF de la vidéo, telle que la créatrice doit la recopier à l'écran (brique
 * optionnelle, cf convex/scriptNotif). Le TEXTE est celui FIGÉ à l'assignation,
 * comme le script ; la CONSIGNE est lue LIVE sur la brique, comme celles des
 * autres blocs. Rien d'autre ne sort : ni id, ni label de brique.
 */
type ScriptNotif = { text: string; instruction: string | null };
async function scriptNotifOf(
  ctx: QueryCtx,
  combo: NonNullable<Doc<"assignments">["scriptCombo"]>,
): Promise<ScriptNotif | null> {
  const text = combo.notifText?.trim();
  if (!combo.notifBrickId || !text) return null;
  const brick = await ctx.db.get(combo.notifBrickId);
  return { text, instruction: brick?.instruction?.trim() || null };
}

/**
 * CONVERSATION de la vidéo (option de la campagne, cf convex/scriptConversation) :
 * la mission a-t-elle une histoire, et son MODE TOURNAGE est-il prêt
 * (convex/scenarioTournage) — le lien BLUSH (avec son prénom : lienDeLaMission)
 * et le prénom du fichier figé ?
 * `tournage: null` = pas encore prêt : rien à télécharger ni à importer. Rien
 * du scénario lui-même (code, bible, thème) ne sort.
 */
type ScriptConversation = {
  genere: true;
  fiche: FicheCreatrice | null;
  tournage: { lien: string; prenom: string } | null;
};
async function scriptConversationOf(
  ctx: QueryCtx,
  a: Doc<"assignments">,
): Promise<ScriptConversation | null> {
  const s = await scenarioDeMission(ctx, a);
  if (!s) return null;
  const t = await tournageDe(ctx, a.creatorId, s._id);
  return {
    genere: true,
    fiche: await ficheCreatrice(ctx, s._id),
    tournage: t?.lien ? { lien: lienDeLaMission(t.lien, t.prenom), prenom: t.prenom } : null,
  };
}

// missionLabelFor vit dans convex/missionLabel : un module sans dépendances, que
// payments importe sans tirer celui-ci (et tout son graphe) dans le périmètre i18n.

/** Sous-ensemble d'un assignment EXPOSÉ à la créatrice (allowlist). Le typage
 *  `Pick` fait échouer tsc si le portail lit un champ NON exposé. */
type CreatorAssignment = Pick<
  Doc<"assignments">,
  (typeof CREATOR_ASSIGNMENT_FIELDS)[number]
>;

async function enrichForCreator(
  ctx: QueryCtx,
  a: Doc<"assignments">,
  get: LectureDoc = (id) => ctx.db.get(id),
) {
  const targets = await enrichTargets(ctx, a, get);
  // ALLOWLIST (cf creatorAssignmentFields) — on part de RIEN et on n'expose que les
  // champs autorisés. Un nouveau champ de schéma reste invisible tant qu'il n'est pas
  // ajouté à la liste : plus de fuite par défaut (le piège replayVerbatim/publishedBy).
  const safe = pickCreatorAssignment(a) as CreatorAssignment;
  const label = await missionLabelFor(ctx, a, get);
  // SANS le texte du script : aucune surface de la liste ne l'affiche (missions,
  // accueil, pastilles du jour, série, célébrations). Il pesait 40 % de la liste
  // le 05/10/2026 (Kelly : 475 → 270 Kio pour 269 missions), et le servir
  // coûtait une lecture par mission à chaque rafraîchissement. La fiche d'UNE
  // mission le rend (`assignmentDetailFor`).
  return {
    ...safe,
    targets,
    ...label,
  };
}

// ─── Ordre d'affichage : ALTERNANCE des formats (réplique de lib/assignment-order,
//     règle A6 — convex/ ne peut pas importer lib/). Toute évolution ici DOIT
//     l'être dans lib/assignment-order.ts ; les tests vivent là-bas. Voir ce
//     module pour la justification complète de l'algorithme. ────────────────────

/** Hash FNV-1a 32 bits (déterministe). */
function stableHashServer(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Axe « format » d'une mission : campagne (script) OU formatId, sinon "none". */
function assignmentGroupKeyServer(a: Doc<"assignments">): string {
  if (a.scriptCombo) return `campaign:${a.scriptCombo.campaignId}`;
  if (a.formatId) return `format:${a.formatId}`;
  return "none";
}

const ORDER_SCALE = 1_000_000;
const ORDER_MAX_ROTATIONS = 64;
const ORDER_MAX_REPAIR_PASSES = 6;

function longestRunServer(keys: string[]): number {
  let best = 0;
  let run = 0;
  let prev: string | null = null;
  for (const k of keys) {
    run = k === prev ? run + 1 : 1;
    prev = k;
    best = Math.max(best, run);
  }
  return best;
}

function repairAdjacentServer<T>(seq: T[], keyOf: (item: T) => string): T[] {
  const out = [...seq];
  const keyAt = (i: number) => (i >= 0 && i < out.length ? keyOf(out[i]) : null);
  const swappable = (i: number, j: number): boolean => {
    const ki = keyAt(i);
    const kj = keyAt(j);
    if (ki === kj) return false;
    if (j !== i - 1 && kj === keyAt(i - 1)) return false;
    if (j !== i + 1 && kj === keyAt(i + 1)) return false;
    if (i !== j - 1 && ki === keyAt(j - 1)) return false;
    if (i !== j + 1 && ki === keyAt(j + 1)) return false;
    return true;
  };
  for (let pass = 0; pass < ORDER_MAX_REPAIR_PASSES; pass++) {
    let changed = false;
    for (let i = 1; i < out.length; i++) {
      if (keyAt(i) !== keyAt(i - 1)) continue;
      let partner = -1;
      for (let d = 1; d < out.length && partner === -1; d++) {
        if (i + d < out.length && swappable(i, i + d)) partner = i + d;
        else if (i - d >= 0 && swappable(i, i - d)) partner = i - d;
      }
      if (partner === -1) continue;
      const tmp = out[i];
      out[i] = out[partner];
      out[partner] = tmp;
      changed = true;
    }
    if (!changed) break;
  }
  return out;
}

function spreadServer<T>(
  items: T[],
  keyOf: (item: T) => string,
  seed: string,
): T[] {
  if (items.length < 2) return items;
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const k = keyOf(item);
    const g = groups.get(k);
    if (g) g.push(item);
    else groups.set(k, [item]);
  }
  if (groups.size < 2) return items;

  type Placed = {
    item: T;
    num: number;
    den: number;
    size: number;
    rank: number;
    seq: number;
  };
  const placed: Placed[] = [];
  let seq = 0;
  for (const [key, group] of groups) {
    const rank = stableHashServer(`${seed}:${key}`);
    const den = group.length * ORDER_SCALE;
    group.forEach((item, i) => {
      placed.push({
        item,
        num: i * ORDER_SCALE,
        den,
        size: group.length,
        rank,
        seq: seq++,
      });
    });
  }
  placed.sort((a, b) => {
    const cross = a.num * b.den - b.num * a.den;
    if (cross !== 0) return cross;
    if (a.size !== b.size) return b.size - a.size;
    if (a.rank !== b.rank) return a.rank - b.rank;
    return a.seq - b.seq;
  });
  const comb = placed.map((p) => p.item);
  const n = comb.length;

  const stride = n <= ORDER_MAX_ROTATIONS ? 1 : Math.ceil(n / ORDER_MAX_ROTATIONS);
  let minRun = Infinity;
  const distinct = new Map<string, T[]>();
  for (let o = 0; o < n; o += stride) {
    const rotated = o === 0 ? comb : [...comb.slice(o), ...comb.slice(0, o)];
    const rep = repairAdjacentServer(rotated, keyOf);
    const keys = rep.map(keyOf);
    const sig = keys.join(" ");
    const run = longestRunServer(keys);
    if (run < minRun) {
      minRun = run;
      distinct.clear();
      distinct.set(sig, rep);
    } else if (run === minRun && !distinct.has(sig)) {
      distinct.set(sig, rep);
    }
    if (minRun === 1 && stride === 1 && distinct.size >= n) break;
  }
  const cands = [...distinct.values()];
  return cands[stableHashServer(`${seed}:pick`) % cands.length];
}

// Rang d'urgence — réplique de lib/assignment-status (isActionable +
// assignmentUrgency + urgencyRank, règle A6). 0 = le plus urgent : en retard →
// < 48 h → dans les temps → non actionnable. DOIT rester aligné sur lib.
const ORDER_DAY = 86_400_000;
function isActionableServer(status: string): boolean {
  return (
    status === "todo" ||
    status === "in_progress" ||
    status === "video_rejected" ||
    status === "to_publish" ||
    status === "rejected" // legacy
  );
}
function urgencyTierServer(a: Doc<"assignments">, now: number): number {
  if (!isActionableServer(a.status)) return 3; // none
  if (a.dueDate < now) return 0; // overdue
  if (a.dueDate - now < 2 * ORDER_DAY) return 1; // soon (< 48 h)
  return 2; // ok
}

/**
 * Entrelace les formats d'une liste d'assignments PAR RANG D'URGENCE : dans un
 * rang, les formats s'alternent quelles que soient leurs échéances ; les rangs
 * (en retard → < 48 h → dans les temps → non actionnable) restent ordonnés.
 * Graine = creatorId → ordre propre à chaque créatrice, stable. Réplique de
 * lib/assignment-order.interleaveByGroup.
 */
function interleaveByGroupServer(
  items: Doc<"assignments">[],
  seed: string,
  now: number,
): Doc<"assignments">[] {
  if (items.length < 2) return [...items];
  const buckets = new Map<number, Doc<"assignments">[]>();
  for (const item of items) {
    const t = urgencyTierServer(item, now);
    const b = buckets.get(t);
    if (b) b.push(item);
    else buckets.set(t, [item]);
  }
  const tiers = [...buckets.keys()].sort((a, b) => a - b);
  const out: Doc<"assignments">[] = [];
  for (const t of tiers) {
    // Tri DOUX par échéance dans le rang (base du peigne + repli mono-format).
    const bucket = buckets
      .get(t)!
      .slice()
      .sort((x, y) => x.dueDate - y.dueDate);
    out.push(...spreadServer(bucket, assignmentGroupKeyServer, seed));
  }
  return out;
}

async function assignmentsForCreator(
  ctx: QueryCtx,
  creatorId: Id<"creators">,
) {
  const all = await ctx.db
    .query("assignments")
    .withIndex("by_creator", (q) => q.eq("creatorId", creatorId))
    .collect();
  // ABANDONNÉES : invisibles côté créatrice. Une mission qu'on a annulée n'est
  // pas une mission « à ne pas faire » qu'elle devrait voir traîner — elle
  // disparaît de son espace, de ses compteurs et de son calendrier. Filtré ICI,
  // en amont de l'enrichissement, donc valable pour TOUTES ses surfaces d'un coup.
  const assignments = all.filter((a) => a.status !== "cancelled");
  // Ordre stable par créatrice : entrelacement des FORMATS par rang d'urgence
  // (en retard → < 48 h → dans les temps → non actionnable). Le mélange des
  // formats PRIME sur l'échéance — deux formats d'échéances différentes mais de
  // même urgence s'alternent (fini les blocs par date) — sans noyer les échéances
  // proches (rangs ordonnés). `now` comme getMyPayments/videoStats (Date.now en
  // query = pratique établie). On entrelace les assignments BRUTS avant d'enrichir
  // (enrichForCreator retire scriptCombo → campagne indistinguable après). Le map
  // préserve l'ordre.
  const ordered = interleaveByGroupServer(assignments, creatorId, Date.now());
  // SON fuseau, résolu UNE fois : c'est lui qui décide si sa journée est finie,
  // donc si une mission est « en retard » sur son calendrier. Résolu serveur
  // parce que le navigateur ne connaît que le fuseau de l'appareil — souvent le
  // bon, mais pas quand elle voyage, et jamais en vue admin « voir son espace ».
  const timeZone = await creatorZoneOnly(ctx, creatorId);
  // UNE lecture par compte et par campagne pour toute la liste (cf
  // `lectureMemorisee`) : chaque mission relisait les siens. Cette query est
  // montée dans le shell créatrice (série, StreakWatcher) — 417 appels par jour.
  const get = lectureMemorisee(ctx);
  const rows = await Promise.all(
    ordered.map((a) => enrichForCreator(ctx, a, get)),
  );
  return rows.map((r) => ({ ...r, creatorTimezone: timeZone }));
}

/** Mes assignments UNIQUEMENT (filtre serveur par creatorId), triés deadline. */
export const listMyAssignments = creatorQuery({
  args: {},
  handler: async (ctx) => assignmentsForCreator(ctx, ctx.creatorId),
});

/** ADMIN view-as — assignments du créateur ciblé (lecture seule, scopé projet). */
export const listAssignmentsAsAdmin = adminViewAsQuery({
  args: {},
  handler: async (ctx) => assignmentsForCreator(ctx, ctx.creatorId),
});

// ─── Lecture CLIPPEUR ────────────────────────────────────────────────────────
//
// Allowlist DISTINCTE de celle de la créatrice (convex/clipperAssignmentFields.ts,
// écrite et testée en PR 4) : le clippeur ne reçoit ni `rateSnapshot` ni
// `pricingSnapshot` — il est payé au clip, et un `pricingSnapshot` sur une
// assignation de clip serait le chemin du double paiement. Les retirer ici est
// une DEUXIÈME ligne de défense : même posé par erreur, le champ n'atteindrait
// pas son écran.
//
// L'ordre d'affichage n'est PAS entrelacé par format : l'entrelacement existe
// pour qu'une créatrice partenaire ne tourne pas cinq fois le même format
// d'affilée. Un clippeur monte des rushes de SES talents, tous du même flux —
// mélanger ses missions ne ferait que casser l'ordre d'échéance.

/** Sous-ensemble d'un assignment EXPOSÉ au clippeur (allowlist, cf PR 4). */
type ClipperAssignment = Pick<
  Doc<"assignments">,
  (typeof CLIPPER_ASSIGNMENT_FIELDS)[number]
>;

async function enrichForClipper(
  ctx: QueryCtx,
  a: Doc<"assignments">,
  get: LectureDoc = (id) => ctx.db.get(id),
) {
  const targets = await enrichTargets(ctx, a, get);
  const safe = pickClipperAssignment(a) as ClipperAssignment;
  return {
    ...safe,
    targets,
    // Le TEXTE monté, jamais la décomposition (briques/ids/campagne) : elle
    // sert à l'anti-coordination et aux analytics, pas au montage.
    assembledScript: (await texteDeMission(ctx, a)) ?? null,
  };
}

/**
 * Les clips d'UN clippeur, les plus urgents d'abord. Helper PARTAGÉ par la query
 * clippeur et la query d'observation admin → l'admin lit la même file, dans le
 * même ordre, réduite par la même allowlist.
 */
async function clipsForClipper(ctx: QueryCtx, clipperId: Id<"creators">) {
  const all = await ctx.db
    .query("assignments")
    .withIndex("by_creator", (q) => q.eq("creatorId", clipperId))
    .collect();
  // Abandonnées invisibles, même règle que côté créatrice (assignmentsForCreator).
  const mine = all.filter((a) => a.status !== "cancelled");
  const ordered = [...mine].sort(
    (x, y) => (x.dueDate ?? x.createdAt) - (y.dueDate ?? y.createdAt),
  );
  const get = lectureMemorisee(ctx);
  return Promise.all(ordered.map((a) => enrichForClipper(ctx, a, get)));
}

/**
 * Fiche d'UN clip d'un clippeur DONNÉ. `null` si le clip ne lui appartient pas —
 * jamais une erreur : un assignment d'un autre clippeur doit être INTROUVABLE,
 * pas « refusé ». La garde vaut quel que soit l'appelant (clippeur authentifié
 * OU admin observant), puisqu'elle porte sur le couple (clip, clippeur ciblé).
 */
async function clipDetailFor(
  ctx: QueryCtx,
  clipperId: Id<"creators">,
  id: Id<"assignments">,
) {
  const a = await ctx.db.get(id);
  if (!a || a.creatorId !== clipperId) return null;
  const base = await enrichForClipper(ctx, a);
  // SA vidéo soumise, URL signée résolue serveur (le blob n'est lisible que
  // par lui et par l'admin qui la relit).
  const submittedVideoUrl = a.submittedVideoStorageId
    ? await urlVideo(ctx, a.submittedVideoStorageId)
    : null;
  const assets = await resolveAssignmentAssets(ctx, a);
  const valeurs = await valeursDuScenario(ctx, a.scenarioId);
  const scriptZones = a.scriptCombo
    ? await splitScriptZones(ctx, a, a.scriptCombo, base.assembledScript ?? undefined, valeurs)
    : null;
  const scriptInstructions = a.scriptCombo
    ? await scriptInstructionsOf(ctx, a.scriptCombo)
    : [];
  const scriptNotif = a.scriptCombo
    ? await scriptNotifOf(ctx, a.scriptCombo)
    : null;
  const scriptHookLibre = a.scriptCombo
    ? await scriptHookLibreOf(ctx, a.scriptCombo, base.assembledScript ?? undefined, valeurs)
    : null;
  const scriptConversation = await scriptConversationOf(ctx, a);
  return {
    ...base,
    submittedVideoUrl,
    submittedVideoMimeType: a.submittedVideoMimeType ?? "video/mp4",
    assets,
    scriptZones,
    scriptInstructions,
    scriptNotif,
    scriptHookLibre,
    scriptConversation,
  };
}

/** MES clips (filtre serveur par ctx.creatorId, jamais par un argument). */
export const listMyClips = clipperQuery({
  args: {},
  handler: async (ctx) => clipsForClipper(ctx, ctx.creatorId),
});

/** ADMIN observation — file de clips du clippeur ciblé (lecture seule). */
export const listClipsAsAdmin = adminViewAsClipperQuery({
  args: {},
  handler: async (ctx) => clipsForClipper(ctx, ctx.creatorId),
});

/** Fiche d'un clip. `null` si ce n'est pas le mien. */
export const getMyClip = clipperQuery({
  args: { id: v.id("assignments") },
  handler: async (ctx, { id }) => clipDetailFor(ctx, ctx.creatorId, id),
});

/** ADMIN observation — fiche d'un clip du clippeur ciblé (lecture seule). */
export const getClipDetailAsAdmin = adminViewAsClipperQuery({
  args: { id: v.id("assignments") },
  handler: async (ctx, { id }) => clipDetailFor(ctx, ctx.creatorId, id),
});

/**
 * Fiche assignment côté créateur. null si pas la mienne. ISOLATION : `scriptCombo`
 * et `comboKey` sont RETIRÉS de l'objet renvoyé — pour un assignment script, le
 * créateur reçoit le script monté (`assembledScript`), les consignes de ses
 * blocs et la rému, JAMAIS la décomposition (briques/ids/campagne).
 */
/**
 * Fiche assignment d'un créateur DONNÉ (helper de lecture partagé). MÊME corps
 * que la query créateur ET la variante admin view-as → 0 duplication. ISOLATION :
 * un assignment qui n'appartient pas à `creatorId` → null (garde vraie quel que
 * soit l'appelant : créateur authentifié OU admin scopé projet). Pour un
 * assignment de script, `scriptCombo`/`comboKey` sont RETIRÉS : le créateur (et
 * l'admin qui regarde son écran) ne reçoit que le script monté, jamais la
 * décomposition.
 */

async function assignmentDetailFor(
  ctx: QueryCtx,
  creatorId: Id<"creators">,
  id: Id<"assignments">,
) {
  const a = await ctx.db.get(id);
  // Isolation : un assignment d'un autre créateur → introuvable.
  if (!a || a.creatorId !== creatorId) return null;
  const targets = await enrichTargets(ctx, a);
  // ALLOWLIST (cf creatorAssignmentFields) — comme enrichForCreator : on n'expose
  // QUE les champs autorisés. Script / rejeu / traçabilité admin jamais renvoyés ;
  // un nouveau champ de schéma reste invisible tant qu'il n'est pas classé.
  const safe = pickCreatorAssignment(a) as CreatorAssignment;
  // ISOLATION : SA vidéo soumise, résolue côté serveur (URL signée). Le blob
  // n'est jamais lisible que par le créateur (ici) et l'admin (listVideoSubmitted).
  const submittedVideoUrl = a.submittedVideoStorageId
    ? await urlVideo(ctx, a.submittedVideoStorageId)
    : null;
  const submittedVideoMimeType = a.submittedVideoMimeType ?? "video/mp4";
  // Assets liés (images à télécharger) — dossier de SON assignment uniquement.
  const assets = await resolveAssignmentAssets(ctx, a);
  // Libellé de mission (nom de campagne / format) — MÊME source que la liste.
  const label = await missionLabelFor(ctx, a);
  const videoBonus = await missionVideoBonusOf(ctx, a);
  if (a.scriptCombo) {
    const texte = await texteDuCombo(ctx, a);
    const valeurs = await valeursDuScenario(ctx, a.scenarioId);
    const scriptZones = await splitScriptZones(ctx, a, a.scriptCombo, texte, valeurs);
    // Les zones Snytch l'emportent : sans elles, la fiche montre hook / corps / fin.
    const scriptSections = scriptZones
      ? null
      : await splitScriptSections(ctx, a.scriptCombo, texte, valeurs);
    const scriptInstructions = await scriptInstructionsOf(ctx, a.scriptCombo);
    const scriptNotif = await scriptNotifOf(ctx, a.scriptCombo);
    const scriptHookLibre = await scriptHookLibreOf(ctx, a.scriptCombo, texte, valeurs);
    const scriptConversation = await scriptConversationOf(ctx, a);
    return {
      assignment: safe,
      ...label,
      format: null,
      assembledScript: texte ?? "",
      scriptZones,
      scriptSections,
      scriptInstructions,
      scriptNotif,
      scriptHookLibre,
      scriptConversation,
      targets,
      submittedVideoUrl,
      submittedVideoMimeType,
      assets,
      videoBonus,
    };
  }
  // SCRIPT LIBRE (défi) — pas de combo, donc pas de zones ni d'instructions de
  // brique : juste le texte. Il passe par le MÊME champ `assembledScript`, sinon
  // chaque écran devrait apprendre un second nom pour la même chose.
  if (a.freeScript) {
    return {
      assignment: safe,
      ...label,
      format: null,
      assembledScript: a.freeScript,
      scriptZones: null as ScriptZones | null,
      scriptSections: null as ScriptSections | null,
      scriptInstructions: [] as ScriptInstruction[],
      scriptNotif: null as ScriptNotif | null,
      scriptHookLibre: null as ScriptHookLibre | null,
      scriptConversation: null as ScriptConversation | null,
      targets,
      submittedVideoUrl,
      submittedVideoMimeType,
      assets,
      videoBonus,
    };
  }
  const format = a.formatId ? await ctx.db.get(a.formatId) : null;
  const brief = format ? await withResolvedExamples(ctx, format) : null;
  return {
    assignment: safe,
    ...label,
    format: brief,
    assembledScript: null as string | null,
    scriptZones: null as ScriptZones | null,
    scriptSections: null as ScriptSections | null,
    scriptInstructions: [] as ScriptInstruction[],
    scriptNotif: null as ScriptNotif | null,
    scriptHookLibre: null as ScriptHookLibre | null,
    scriptConversation: null as ScriptConversation | null,
    targets,
    submittedVideoUrl,
    submittedVideoMimeType,
    assets,
    videoBonus,
  };
}

export const getMyAssignment = creatorQuery({
  args: { id: v.id("assignments") },
  handler: async (ctx, { id }) => assignmentDetailFor(ctx, ctx.creatorId, id),
});

/**
 * ADMIN view-as — fiche détail d'une mission du créateur ciblé (lecture seule).
 * adminViewAsQuery garantit : appelant admin du projet (ou superadmin) ET fiche
 * créateur ∈ projet (ctx.creatorId injecté = créateur ciblé). assignmentDetailFor
 * vérifie en plus que la mission appartient à CE créateur → un assignmentId hors
 * créateur/projet renvoie null (aucune fuite).
 */
export const getAssignmentDetailAsAdmin = adminViewAsQuery({
  args: { id: v.id("assignments") },
  handler: async (ctx, { id }) => assignmentDetailFor(ctx, ctx.creatorId, id),
});

/**
 * MA mission, ou rien. Contrôle d'appartenance PARTAGÉ par le chemin créatrice
 * partenaire et le chemin clippeur : les deux wrappers (`creatorMutation`,
 * `clipperMutation`) injectent `ctx.creatorId`, et pour un clip ce `creatorId`
 * EST le clippeur (arbitrage D1). Le contrôle est donc littéralement le même —
 * l'écrire deux fois n'apporterait qu'une occasion de le désaccorder.
 *
 * Message identique dans les deux cas : « introuvable » plutôt que « pas à
 * toi », pour ne pas confirmer l'existence d'une mission d'un autre.
 */
async function requireOwnAssignment(
  ctx: MutationCtx,
  creatorId: Id<"creators">,
  id: Id<"assignments">,
): Promise<Doc<"assignments">> {
  const a = await ctx.db.get(id);
  if (!a || a.creatorId !== creatorId) {
    throw err(ERR.ASSIGNMENT_NOT_FOUND, "Assignment introuvable.");
  }
  return a;
}

/** Cœur « je commence » — PARTAGÉ créatrice / clippeur. */
async function startAssignmentCore(
  ctx: MutationCtx,
  a: Doc<"assignments">,
): Promise<void> {
  if (a.status !== "todo") {
    throw err(ERR.ASSIGNMENT_ALREADY_STARTED, "Cet assignment est déjà démarré.");
  }
  await ctx.db.patch(a._id, { status: "in_progress" });
}

/** todo → in_progress (« Je commence »). */
export const startAssignment = creatorMutation({
  args: { id: v.id("assignments") },
  handler: async (ctx, { id }) =>
    startAssignmentCore(
      ctx,
      await requireOwnAssignment(ctx, ctx.creatorId, id),
    ),
});

/** todo → in_progress, côté CLIPPEUR. Même cœur, wrapper distinct (PR 1). */
export const startClip = clipperMutation({
  args: { id: v.id("assignments") },
  handler: async (ctx, { id }) =>
    startAssignmentCore(
      ctx,
      await requireOwnAssignment(ctx, ctx.creatorId, id),
    ),
});

/**
 * Cœur SOUMISSION VIDÉO (MP4) — PARTAGÉ par la créatrice partenaire
 * (`submitVideo`) et le clippeur (`submitClipVideo`). `a` est déjà AUTORISÉ par
 * l'appelant (`requireOwnAssignment`).
 *
 * Le client a déjà poussé le blob (generateUploadUrl → storage) et fournit le
 * storageId. La vidéo se pose par `poserVideoSoumise` (convex/videoSubmission) —
 * le même cœur que le rattachement d'une vidéo archivée par l'équipe : depuis
 * todo / in_progress / video_rejected, une re-soumission PURGE l'ancien blob.
 *
 * ⚠️ Partager ce cœur fait entrer les CLIPS dans la notification Telegram de
 * soumission — c'est voulu (l'admin doit le savoir), et le message distingue
 * désormais un clip d'une vidéo de partenaire (`isClip`, résolu côté
 * notifications depuis le `kind` du propriétaire).
 */
async function submitVideoCore(
  ctx: MutationCtx,
  a: Doc<"assignments">,
  storageId: Id<"_storage">,
  mimeType: string | undefined,
): Promise<{ ok: true }> {
  await poserVideoSoumise(ctx, a, storageId, mimeType);
  // NOTIFICATION hors-app (Telegram) — même contrat que Cloudflare : planifiée,
  // donc la soumission est DÉJÀ committée quand l'action part. Un canal en panne
  // ne peut structurellement pas faire échouer la soumission. Le statut de
  // DÉPART distingue la première soumission de la re-soumission après refus :
  // c'est la seule chose que l'action ne pourrait plus lire (le statut vaut déjà
  // "video_submitted" quand elle s'exécute).
  await ctx.scheduler.runAfter(0, internal.notifications.notifySubmission, {
    assignmentId: a._id,
    isResubmission: a.status === "video_rejected",
  });
  return { ok: true };
}

export const submitVideo = creatorMutation({
  args: {
    id: v.id("assignments"),
    storageId: v.id("_storage"),
    mimeType: v.optional(v.string()),
  },
  handler: async (ctx, { id, storageId, mimeType }) =>
    submitVideoCore(
      ctx,
      await requireOwnAssignment(ctx, ctx.creatorId, id),
      storageId,
      mimeType,
    ),
});

/** Soumission du montage par le CLIPPEUR. Même cœur, wrapper distinct (PR 1). */
export const submitClipVideo = clipperMutation({
  args: {
    id: v.id("assignments"),
    storageId: v.id("_storage"),
    mimeType: v.optional(v.string()),
  },
  handler: async (ctx, { id, storageId, mimeType }) =>
    submitVideoCore(
      ctx,
      await requireOwnAssignment(ctx, ctx.creatorId, id),
      storageId,
      mimeType,
    ),
});

/**
 * Cœur PUBLICATION — PARTAGÉ par confirmPublication (créatrice) et
 * confirmPublicationAsAdmin (admin, comptes gérés). `a` est déjà AUTORISÉ par
 * l'appelant. Matérialise 1 publication/cible, accrue le paiement de BASE AU
 * CRÉDIT de a.creatorId (D3 : la créatrice est payée À L'IDENTIQUE, quel que soit
 * qui colle le lien), PURGE le MP4 s'il existe. Plateforme détectée serveur.
 * IDEMPOTENT (published/paid → no-op). Garde warmup strict #98 INCHANGÉE. `ctx`
 * porte projectId (injecté par les deux wrappers). Type ANNOTÉ (matérialise via
 * ctx.runMutation(internal.*) → TS7022).
 */
/**
 * QUOTA DE POSTS PAR JOUR — garde SERVEUR, et le seul endroit qui compte.
 *
 * Une garde d'UI seule serait contournée dans la semaine ; le lien entre en base
 * ICI, donc la règle vit ICI.
 *
 * ⚠️ NE REGARDE QUE LES COMPTES DE CLIPPEUR. Un propriétaire d'un autre type fait
 * `continue` — pas une branche qui retomberait sur les mêmes valeurs, un vrai
 * saut : les créateurs partenaires ne sont pas soumis à ce modèle (arbitrage D3,
 * leur warmup se compte en checks réellement posés) et rien de leur flux ne doit
 * dépendre de ce code.
 *
 * ⚠️ COMPTE SUR `at` (la date de publication RÉELLE), JAMAIS sur `Date.now()`.
 * C'est le piège TD-020 : la date d'une publication est aujourd'hui celle où le
 * lien est collé. Un clippeur qui poste à 22 h et colle le lien le lendemain
 * matin produirait sinon un faux dépassement le jour J+1 et un faux trou le jour J.
 */
async function assertClipperDailyQuota(
  ctx: MutationCtx & { projectId: Id<"projects"> },
  targets: NonNullable<Doc<"assignments">["targets"]>,
  at: number,
): Promise<void> {
  const { start, end } = utcDayRange(at);
  let sameDay: Doc<"publications">[] | null = null;

  for (const t of targets) {
    if (!t.accountId) continue;
    const compte = await ctx.db.get(t.accountId);
    if (!compte) continue;
    if (!(await ownerIsClipper(ctx, compte))) continue;

    const phase = accountPhaseAt(compte.validatedAt, at);
    const quota = postsPerDayAt(compte.validatedAt, at);
    if (quota === 0) {
      // Non validé, ou phase de chauffe : rien ne sort, inutile de compter.
      throw quotaRefusal(compte.handle, phase, quota, at);
    }

    // Chargées une seule fois pour toutes les cibles : elles partagent la même
    // journée. Le chargement ET le rapprochement par handle viennent de
    // `convex/clipQuota.ts` — LA même implémentation que celle qui alimente le
    // compteur de l'écran clippeur, pour qu'ils ne puissent pas se contredire.
    sameDay ??= await publicationsInRange(ctx, ctx.projectId, start, end);
    if (countOnHandle(sameDay, compte.handle) >= quota) {
      throw quotaRefusal(compte.handle, phase, quota, at);
    }
  }
}

/**
 * Forme d'un lien de post, pour UNE plateforme. Rend le lien nettoyé, ou lève.
 *
 * Extrait de `confirmPublicationCore` parce qu'un SECOND chemin l'exige : la
 * correction d'un lien après coup (`correctPublishedUrl`). Deux copies de ces
 * trois contrôles, c'est la garantie qu'un jour l'une acceptera ce que l'autre
 * refuse — et le contrôle qui saute en premier est toujours le lien de profil,
 * celui qui crée un post dont aucune vue ne sera jamais relevée.
 */
function assertPostUrlShape(url: string, platform: Plateforme): string {
  const trimmed = url.trim();
  if (!/^https?:\/\/.+/i.test(trimmed)) {
    throw err(ERR.POST_URL_INVALID, `URL du post invalide pour ${platform} (lien http(s) attendu).`, { platform });
  }
  if (detectPostUrlPlatform(trimmed) !== platform) {
    throw err(ERR.POST_URL_WRONG_PLATFORM, `L'URL fournie pour ${platform} ne correspond pas à cette plateforme.`, { platform });
  }
  // Lien de PROFIL collé à la place du lien de post : la plateforme est bonne,
  // donc rien ne l'arrêtait — et la publication créée n'avait aucune vidéo
  // derrière, donc aucune vue à relever, jamais (cf convex/postUrlShape.ts).
  if (isAccountOnlyUrl(trimmed, platform)) {
    throw err(ERR.POST_URL_IS_ACCOUNT, `L'URL fournie pour ${platform} est un lien de profil, pas un lien de publication.`, { platform });
  }
  return trimmed;
}

/** Une cible a son lien : collé à la sortie, ou plus tôt, plateforme par
 *  plateforme (publishOneTarget). */
function isTargetLinked(t: {
  publicationId?: Id<"publications">;
  publishedUrl?: string;
}): boolean {
  return t.publicationId !== undefined || t.publishedUrl !== undefined;
}

/**
 * Garde warmup au moment de publier (symétrique de validateTargets) : un
 * compte cible peut être REPASSÉ en warmup (relance admin restartWarmup)
 * APRÈS la création de l'assignment. En régime STRICT (réglage du projet) un compte en
 * warmup — même terminé — n'est pas publiable tant que l'admin ne l'a pas
 * repassé "actif". shadowban/archived ne sont pas re-gatés ici. Partagée par la
 * sortie complète (confirmPublicationCore) et le lien d'UNE plateforme
 * (publishOneTarget).
 */
async function assertTargetsPublishable(
  ctx: MutationCtx & { projectId: Id<"projects"> },
  targets: readonly { accountId?: Id<"comptes"> }[],
): Promise<void> {
  const strict = await isStrictAccountValidationFor(ctx, ctx.projectId);
  for (const t of targets) {
    if (!t.accountId) continue;
    const compte = await ctx.db.get(t.accountId);
    if (
      compte &&
      compte.status === "warmup" &&
      !isAccountAvailable(
        compte,
        warmupTargetDaysOf((await ctx.db.get(ctx.projectId)) ?? {}),
        { strict },
      )
    ) {
      throw err(
        ERR.ACCOUNT_NOT_APPROVED_TO_PUBLISH,
        `Le compte ${compte.handle} n'est pas validé pour publier (échauffement en cours ou compte à revalider par l'admin).`,
        { handle: compte.handle },
      );
    }
  }
}

/**
 * Modèle LEGACY (pas de snapshot) : base PAR POST. No-op au modèle PRICING et
 * au CLIP (gardes C/D d'accrueBaseLineItem), idempotent par (mission,
 * plateforme). Appelée À LA SORTIE COMPLÈTE de la vidéo, jamais au lien d'une
 * seule plateforme : la vidéo ne compte pour la paie qu'au dernier lien.
 */
async function accrueLegacyBase(
  ctx: MutationCtx & { projectId: Id<"projects"> },
  a: Doc<"assignments">,
  platform: Plateforme,
  at: { now: number; dateLabel: string },
  format: Doc<"formats"> | null,
): Promise<void> {
  if (a.pricingSnapshot !== undefined) return;
  const isScript = a.scriptCombo !== undefined && a.formatId === undefined;
  const label = isScript
    ? `Vidéo — ${platform} — ${at.dateLabel}`
    : `${format?.name ?? "Format"} — ${platform} — ${at.dateLabel}`;
  await accrueBaseLineItem(ctx, {
    projectId: ctx.projectId,
    creatorId: a.creatorId,
    assignmentId: a._id,
    label,
    amount: a.rateSnapshot.basePerPost,
    now: at.now,
    platform,
  });
}

/**
 * Publie UNE cible : matérialise sa publication (suivi des vues) et, au modèle
 * LEGACY (sans barème), accrue sa base PAR POST. Rend la cible publiée.
 *
 * Partagé par la sortie de la vidéo (`confirmPublicationCore`, toutes les
 * cibles d'un coup) et par l'ajout d'une cible après la sortie
 * (`addPublishedTarget`) : une cible ajoutée après coup est publiée exactement
 * comme si elle avait été cochée. Type de retour ANNOTÉ (TS7022).
 */
async function publishTarget(
  ctx: MutationCtx & { projectId: Id<"projects"> },
  a: Doc<"assignments">,
  t: { platform: Plateforme; accountId?: Id<"comptes"> },
  url: string,
  at: { effectiveDate: number; now: number; dateLabel: string },
  format: Doc<"formats"> | null,
): Promise<NonNullable<Doc<"assignments">["targets"]>[number]> {
  const publicationId = await materializeTargetPublication(
    ctx,
    a,
    ctx.projectId,
    t,
    url,
    at.effectiveDate,
  );
  // Modèle PRICING (pricingSnapshot présent) : AUCUNE lineItem base écrite
  // ici — la paie (fixe/CPM/bonus) est calculée à la lecture, en temps réel
  // sur les vues, et GELÉE au paiement (Guard A/B/C, 0 double paiement).
  // Modèle LEGACY (pas de snapshot) : base PAR POST inchangée.
  await accrueLegacyBase(ctx, a, t.platform, at, format);
  return {
    platform: t.platform,
    accountId: t.accountId,
    publishedUrl: url,
    publishedAt: at.effectiveDate,
    publicationId: publicationId ?? undefined,
  };
}

async function confirmPublicationCore(
  ctx: MutationCtx & { projectId: Id<"projects"> },
  a: Doc<"assignments">,
  urls: { platform: Plateforme; url: string }[],
  opts: {
    /** Qui a saisi le lien — tracé sur l'assignment (creator vs admin en secours). */
    confirmedBy: "creator" | "admin";
    /** Date de PUBLICATION RÉELLE si l'admin la corrige (post publié avant la
     *  saisie). Absent = maintenant (chemin créatrice, inchangé). */
    publishedAt?: number;
    /** Secours ADMIN : autoriser la publication depuis N'IMPORTE QUEL statut non
     *  publié (todo/in_progress/vidéo en revue/à refaire) — le post existe déjà
     *  hors app, on rattrape et l'assignation passe DIRECTEMENT en `published`.
     *  Absent = chemin créatrice, gate `to_publish` conservé (workflow normal). */
    fromAnyStatus?: boolean;
  },
): Promise<{
  ok: true;
  alreadyPublished: boolean;
  publicationIds: Id<"publications">[];
}> {
  if (a.status === "published" || a.status === "paid") {
    const ids = (a.targets ?? [])
      .map((t) => t.publicationId)
      .filter((p): p is Id<"publications"> => p !== undefined);
    return { ok: true, alreadyPublished: true, publicationIds: ids };
  }
  // Gate workflow : la créatrice ne publie qu'après validation vidéo (to_publish).
  // L'admin en SECOURS (fromAnyStatus) court-circuite : le post existe déjà hors
  // app, coller le lien passe l'assignation directement en `published` (patch final).
  if (a.status !== "to_publish" && !opts.fromAnyStatus) {
    throw err(ERR.PUBLISH_BEFORE_APPROVAL, "Publication possible seulement après validation de ta vidéo.");
  }
  const targets = a.targets ?? [];
  if (targets.length === 0) {
    throw err(ERR.ASSIGNMENT_NO_TARGET, "Aucune cible sur cet assignment.");
  }

  // Garde warmup au moment de publier (cf assertTargetsPublishable).
  await assertTargetsPublishable(ctx, targets);

  // Index des URLs par plateforme + validation de chaque lien (format + plateforme).
  const urlByPlatform = new Map<Plateforme, string>();
  for (const { platform, url } of urls) {
    urlByPlatform.set(platform, assertPostUrlShape(url, platform));
  }

  // TOUTES les cibles doivent avoir une URL : celle de cet appel, ou celle
  // collée plus tôt, plateforme par plateforme (publishOneTarget).
  const format = a.formatId ? await ctx.db.get(a.formatId) : null;
  for (const t of targets) {
    if (!urlByPlatform.has(t.platform) && !isTargetLinked(t)) {
      throw err(ERR.POST_URL_MISSING, `URL manquante pour ${t.platform} — toutes les plateformes sont obligatoires.`, { platform: t.platform });
    }
    if (
      format &&
      format.type !== "custom" &&
      !isFormatAllowedOnPlatform(format.type, t.platform)
    ) {
      throw err(
        ERR.FORMAT_PLATFORM_MISMATCH,
        `Le format « ${format.name} » (${format.type}) ne peut pas être publié sur ${t.platform}.`,
        { name: format.name, type: format.type, platform: t.platform },
      );
    }
  }

  // UN POST, UNE PUBLICATION (convex/postDuplicateGuard) : un lien dont la
  // vidéo est déjà rattachée à une autre publication du projet est refusé —
  // Naia avait collé le même reel sur sept missions, payées chacune. Seulement
  // sur les cibles qu'on va publier : une cible déjà publiée est conservée telle
  // quelle plus bas (idempotence).
  for (const t of targets) {
    if (isTargetLinked(t)) continue;
    const url = urlByPlatform.get(t.platform);
    if (url !== undefined) {
      await assertPostUrlNotLinked(ctx, ctx.projectId, url, t.platform);
    }
  }

  const now = Date.now();
  // Date de PUBLICATION RÉELLE : l'admin peut la corriger en secours (post publié
  // il y a X jours, lien collé aujourd'hui) → datePubli + suivi des vues + ANCRE de
  // paie calés sur le vrai jour, pas sur la saisie. Créatrice : jamais d'override
  // (= now, inchangé). `now` reste l'horloge des tâches/bookkeeping (purge MP4, row
  // de paie de la période courante) pour ne pas rouvrir une période déjà close.
  const effectiveDate = opts.publishedAt ?? now;
  // Fuseau ÉPINGLÉ (cf. convex/dateFr.ts) : ce libellé part dans les lignes de
  // paie, lues par l'admin et par la créatrice. Confirmer entre 00:00 et 02:00
  // heure de Paris, c'est 22:00-24:00 UTC — sans l'épingle, la ligne annonce LA
  // VEILLE. Fenêtre réelle : l'admin colle des liens le soir.
  const dateLabel = formatDayMonthFr(effectiveDate);

  // Quota de posts par jour des comptes de CLIPPEUR. Posé ICI et pas avec la
  // garde warmup ci-dessus parce qu'il lui faut `effectiveDate` : le quota se
  // compte sur la date de publication RÉELLE, jamais sur l'horodatage d'écriture.
  // No-op complet pour les comptes de créateurs partenaires.
  // Une cible collée plus tôt a déjà sa publication, comptée dans la journée :
  // la recompter ici refuserait à tort.
  await assertClipperDailyQuota(
    ctx,
    targets.filter((t) => !isTargetLinked(t)),
    effectiveDate,
  );

  const publicationIds: Id<"publications">[] = [];
  const newTargets: NonNullable<Doc<"assignments">["targets"]> = [];
  for (const t of targets) {
    // Cible déjà en ligne → conservée telle quelle. C'est le cas d'un lien collé
    // AVANT les autres (publishOneTarget) : sa publication existe déjà (vues
    // suivies), mais sa paie LEGACY attendait la sortie complète — elle tombe
    // maintenant, au jour de SON lien. Idempotent par (mission, plateforme).
    if (isTargetLinked(t)) {
      newTargets.push(t);
      if (t.publicationId) publicationIds.push(t.publicationId);
      await accrueLegacyBase(
        ctx,
        a,
        t.platform,
        { now, dateLabel: formatDayMonthFr(t.publishedAt ?? effectiveDate) },
        format,
      );
      continue;
    }
    const published = await publishTarget(
      ctx,
      a,
      t,
      urlByPlatform.get(t.platform)!,
      { effectiveDate, now, dateLabel },
      format,
    );
    if (published.publicationId) publicationIds.push(published.publicationId);
    newTargets.push(published);
  }

  // Modèle PRICING : pas de lineItem écrite, mais on GARANTIT une row de
  // paiement pour la période → l'admin a une période à marquer payée (le
  // montant pricing est calculé live jusqu'au gel au paiement).
  if (a.pricingSnapshot !== undefined) {
    await getOrCreatePayment(ctx, {
      projectId: ctx.projectId,
      creatorId: a.creatorId,
      period: periodOf(now),
      now,
    });
    // Nouvelle vidéo publiée → recalcule les paliers de bonus du créateur.
    await syncBonusUnlocks(ctx, ctx.projectId, a.creatorId);
  }

  // PURGE du MP4 (1 vidéo pour toutes les cibles, inutile une fois publiée) —
  // côté Convex ET côté Cloudflare Stream (best-effort, hygiène de coût).
  await deleteStorageBestEffort(ctx, a.submittedVideoStorageId);
  if (a.submittedVideoStreamUid) {
    await ctx.scheduler.runAfter(
      0,
      internal.cloudflareStream.deleteStreamAsset,
      { uid: a.submittedVideoStreamUid },
    );
  }

  await patcherMission(ctx, a._id, {
    // Publiée : la retouche a servi (ou pas), il n'en reste rien à montrer.
    ...(await clearRetouch(ctx, a)),
    status: "published",
    targets: newTargets,
    // Traçabilité : qui a saisi le lien (créatrice normalement, admin en secours).
    publishedBy: opts.confirmedBy,
    submittedVideoStorageId: undefined,
    submittedVideoMimeType: undefined,
    submittedVideoStreamUid: undefined,
    submittedVideoStreamStatus: undefined,
  });

  // ANCRE du cycle de paie J+30 : figée au TOUT PREMIER post publié du créateur,
  // JAMAIS réécrite (posée seulement si absente → idempotent, stable). Couvre
  // confirmPublication (créatrice) ET confirmPublicationAsAdmin, qui passent tous
  // deux par ce cœur. Sur `effectiveDate` (date RÉELLE) et non la saisie : un lien
  // collé en secours 3 jours après ne décale plus le cycle. N'affecte AUCUN montant.
  // Une plateforme collée plus tôt (publishOneTarget) a posé le VRAI premier post.
  const firstLinkAt = Math.min(
    effectiveDate,
    ...newTargets
      .map((t) => t.publishedAt)
      .filter((x): x is number => typeof x === "number"),
  );
  const creator = await ctx.db.get(a.creatorId);
  if (creator && creator.firstPostAt === undefined) {
    await ctx.db.patch(a.creatorId, { firstPostAt: firstLinkAt });
  }

  // PAIE DU CLIP — une ligne par CLIP, pas par cible. Placée ICI pour deux
  // raisons qui ne se devinent pas :
  //   1. atteindre ce point EST la preuve que le clip est sorti partout — le
  //      cœur refuse plus haut tant qu'une cible n'a pas d'URL (B5). Rien à
  //      revérifier ;
  //   2. AVANT le bloc de notification, et sans rien planifier. Les bornes
  //      posées par le chantier notifications exigent qu'aucun `throw` ne suive
  //      la planification, et que celle-ci soit la dernière du cœur.
  // Le placement n'est donc pas cosmétique : l'inverser fait rougir ces bornes,
  // et elles auront raison.
  if (a.clipRateSnapshot !== undefined) {
    await accrueClipLineItem(ctx, {
      projectId: ctx.projectId,
      creatorId: a.creatorId,
      assignmentId: a._id,
      label: `Clip — ${dateLabel}`,
      amount: a.clipRateSnapshot,
      now,
    });
  }

  // Le rush source suit son clip : `assigned` → `published`. No-op complet pour
  // une assignation sans rush, donc pour tout le flux partenaire. Ici plutôt que
  // plus haut pour la même raison que l'accrual : avant la notification, et sans
  // rien planifier.
  await markRushPublishedForAssignment(ctx, a._id, effectiveDate);

  // Notification hors-app. Posée dans le CŒUR PARTAGÉ, donc déclenchée aussi
  // bien par la créatrice (confirmPublication) que par l'admin en secours
  // (confirmPublicationAsAdmin) — le message distingue les deux via publishedBy,
  // qui vient d'être patché juste au-dessus. Planifiée : la publication est déjà
  // committée, un canal en panne ne peut pas la faire échouer. Hors du retour
  // idempotent en tête de fonction → re-confirmer n'envoie rien.
  await ctx.scheduler.runAfter(0, internal.notifications.notifyPublication, {
    assignmentId: a._id,
  });

  // RETARD — événement DISTINCT, avec sa propre bascule : l'un dit « c'est
  // sorti », l'autre « c'est sorti trop tard ». Même position que ci-dessus (le
  // cœur partagé, donc le secours admin l'émet aussi) et mêmes garanties. Une
  // publication à l'heure ou EN AVANCE ne produit rien : l'action lit
  // `lateDays`, qui rend `null` dans ces deux cas, et sort sans composer de
  // message. Le tri se fait donc côté action, pas ici, pour que la lecture de
  // `postDate` et des cibles reste hors de la transaction.
  await ctx.scheduler.runAfter(
    0,
    internal.notifications.notifyLatePublication,
    { assignmentId: a._id },
  );

  return { ok: true, alreadyPublished: false, publicationIds };
}

/**
 * BORNES d'une date de publication déclarée. PARTAGÉE par le secours admin et
 * par le clippeur : dans les deux cas c'est une date SAISIE, et une date saisie
 * hors bornes déplacerait l'ancre de paie J+30 n'importe où.
 *
 * Deux bornes, pas une, et elles ne sont PAS de même nature :
 *  - le FUTUR est impossible (une date à venir n'a pas pu être publiée) → dur,
 *    pour tout le monde, jamais franchissable ;
 *  - la CRÉATION de l'assignment protège l'ancre de paie, mais SEULEMENT quand
 *    elle n'est pas encore posée : `firstPostAt` est écrit une fois puis jamais
 *    réécrit (cf. confirmPublicationCore). Chez un créateur qui a déjà publié,
 *    antidater ne déplace plus rien. D'où `allowBeforeCreation` : le secours
 *    admin peut la franchir EXPLICITEMENT (régulariser un post fait hors de
 *    l'app), le clippeur non — sa date pilote le comptage du quota (TD-020).
 *
 * ⚠️ Le message porte l'HEURE, pas seulement le jour : l'écart typique est
 * INFRA-JOURNALIER (assignation créée à 15 h 48 pour un post planifié à minuit
 * le même jour). Un message au jour près donnerait « 13/08 avant 13/08 ».
 *
 * ⚠️ Fuseau ÉPINGLÉ sur Europe/Paris (même convention que convex/analyticsHub) :
 * le runtime Convex tourne en UTC, l'admin lit une heure de Paris. Sans l'épingle
 * le message annoncerait 13:48 pour une assignation créée à 15:48 à l'écran —
 * soit exactement la confusion que cet horodatage doit lever.
 */
function formatDateTimeFr(ts: number): string {
  return new Date(ts).toLocaleString("fr-FR", {
    day: "2-digit",
    month: "2-digit",
    year: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Paris",
  });
}

function assertPublishedAtInRange(
  publishedAt: number | undefined,
  a: Doc<"assignments">,
  opts: { allowBeforeCreation?: boolean } = {},
): void {
  if (publishedAt === undefined) return;
  if (publishedAt > Date.now()) {
    throw err(ERR.PUBLISHED_AT_IN_FUTURE, "La date de publication ne peut pas être dans le futur.");
  }
  if (publishedAt < a.createdAt && !opts.allowBeforeCreation) {
    // Charge STRUCTURÉE : le client branche sur le CODE pour proposer la
    // régularisation. Il branchait auparavant sur la formulation française du
    // message, ce qui rendait toute traduction (ou reformulation) capable de
    // casser le flux en silence.
    throw new ConvexError({
      code: ERR.PUBLISHED_AT_BEFORE_CREATION,
      message:
        `La date de publication (${formatDateTimeFr(publishedAt)}) précède la ` +
        `création de l'assignation (${formatDateTimeFr(a.createdAt)}).`,
    });
  }
}

/**
 * PUBLICATION (CLIPPEUR) — il colle le lien de SON post et déclare la date à
 * laquelle il est SORTI.
 *
 * ⚠️ `publishedAt` n'est pas un confort : le quota se compte sur la date RÉELLE
 * (TD-020). Un clippeur qui publie à 22 h et déclare le lendemain matin
 * saturerait sinon le quota du mauvais jour, en silence. Bornée exactement comme
 * le secours admin.
 *
 * `confirmedBy: "creator"` : le clippeur EST le `creatorId` de son clip
 * (arbitrage D1) — ce n'est pas un rattrapage d'admin. PAS de `fromAnyStatus` :
 * il suit le workflow normal, la publication n'est ouverte qu'après validation
 * de sa vidéo.
 */
export const confirmClipPublication = clipperMutation({
  args: {
    id: v.id("assignments"),
    urls: v.array(v.object({ platform: plateformeValidator, url: v.string() })),
    /** Date de sortie RÉELLE. Absente = maintenant. */
    publishedAt: v.optional(v.number()),
  },
  handler: async (
    ctx,
    { id, urls, publishedAt },
  ): Promise<{
    ok: true;
    alreadyPublished: boolean;
    publicationIds: Id<"publications">[];
  }> => {
    const a = await requireOwnAssignment(ctx, ctx.creatorId, id);
    // Défense en profondeur : un compte de clippeur n'est jamais tenu par
    // l'équipe, mais si ça arrivait c'est l'admin qui publierait.
    if (a.managedByAdmin) {
      throw err(ERR.ACCOUNT_MANAGED_PUBLISH, "Compte géré par l'équipe : la publication est gérée par l'admin.");
    }
    assertPublishedAtInRange(publishedAt, a);
    return confirmPublicationCore(ctx, a, urls, {
      confirmedBy: "creator",
      publishedAt,
    });
  },
});

/**
 * PUBLICATION (CRÉATRICE) — elle fournit l'URL du post publié (étape to_publish).
 * Un compte GÉRÉ par l'équipe est REFUSÉ ici (défense en profondeur, l'UI masque
 * déjà le bouton) : c'est l'admin qui publie (confirmPublicationAsAdmin). Type
 * de retour ANNOTÉ (TS7022).
 */
export const confirmPublication = creatorMutation({
  args: {
    id: v.id("assignments"),
    urls: v.array(v.object({ platform: plateformeValidator, url: v.string() })),
  },
  handler: async (
    ctx,
    { id, urls },
  ): Promise<{
    ok: true;
    alreadyPublished: boolean;
    publicationIds: Id<"publications">[];
  }> => {
    const a = await ctx.db.get(id);
    if (!a || a.creatorId !== ctx.creatorId) {
      throw err(ERR.ASSIGNMENT_NOT_FOUND, "Assignment introuvable.");
    }
    if (a.managedByAdmin) {
      throw err(ERR.ACCOUNT_MANAGED_PUBLISH, "Compte géré par l'équipe : la publication est gérée par l'admin.");
    }
    return confirmPublicationCore(ctx, a, urls, { confirmedBy: "creator" });
  },
});

/**
 * PUBLIER UNE PLATEFORME À LA FOIS (créatrice) — le lien d'UNE cible, collé dès
 * que la vidéo y est en ligne. « TikTok maintenant, Instagram ce soir. »
 *
 * DEUX ISSUES, et la paie ne suit que la seconde (choix produit du 04/12 :
 * « la vidéo compte quand tous les liens sont là ») :
 *  - il manque encore une plateforme → le lien est ENREGISTRÉ et sa publication
 *    créée (les vues sont suivies dès maintenant), la mission RESTE `to_publish`.
 *    Aucune paie, aucune notification, le MP4 est gardé ;
 *  - c'est le DERNIER lien → on passe par `confirmPublicationCore`, exactement
 *    comme la publication groupée : statut `published`, paie (la base legacy de
 *    chaque cible tombe au jour de SON lien), ancre J+30 sur le premier lien,
 *    purge du MP4, notifications.
 *
 * Mêmes contrôles qu'à la sortie groupée pour ce lien : forme, plateforme du
 * format, lien déjà rattaché ailleurs, warmup du compte, quota clippeur.
 * IDEMPOTENT : une cible déjà liée ou une mission déjà publiée ne change rien.
 */
export const publishOneTarget = creatorMutation({
  args: {
    id: v.id("assignments"),
    platform: plateformeValidator,
    url: v.string(),
  },
  handler: async (
    ctx,
    { id, platform, url },
  ): Promise<{ ok: true; complete: boolean; alreadyLinked: boolean }> => {
    const a = await ctx.db.get(id);
    if (!a || a.creatorId !== ctx.creatorId) {
      throw err(ERR.ASSIGNMENT_NOT_FOUND, "Assignment introuvable.");
    }
    if (a.managedByAdmin) {
      throw err(ERR.ACCOUNT_MANAGED_PUBLISH, "Compte géré par l'équipe : la publication est gérée par l'admin.");
    }
    if (a.status === "published" || a.status === "paid") {
      return { ok: true, complete: true, alreadyLinked: true };
    }
    if (a.status !== "to_publish") {
      throw err(ERR.PUBLISH_BEFORE_APPROVAL, "Publication possible seulement après validation de ta vidéo.");
    }
    const targets = a.targets ?? [];
    const target = targets.find((t) => t.platform === platform);
    if (!target) {
      throw err(
        ERR.TARGET_NOT_ON_ASSIGNMENT,
        `Cette assignation n'a pas de cible ${platform}.`,
        { platform },
      );
    }
    if (isTargetLinked(target)) {
      return { ok: true, complete: false, alreadyLinked: true };
    }

    const missing = targets.filter((t) => !isTargetLinked(t));
    if (missing.length === 1) {
      // Le dernier lien : la sortie complète, par le cœur partagé.
      await confirmPublicationCore(ctx, a, [{ platform, url }], {
        confirmedBy: "creator",
      });
      return { ok: true, complete: true, alreadyLinked: false };
    }

    await assertTargetsPublishable(ctx, [target]);
    const clean = assertPostUrlShape(url, platform);
    const format = a.formatId ? await ctx.db.get(a.formatId) : null;
    if (
      format &&
      format.type !== "custom" &&
      !isFormatAllowedOnPlatform(format.type, platform)
    ) {
      throw err(
        ERR.FORMAT_PLATFORM_MISMATCH,
        `Le format « ${format.name} » (${format.type}) ne peut pas être publié sur ${platform}.`,
        { name: format.name, type: format.type, platform },
      );
    }
    await assertPostUrlNotLinked(ctx, ctx.projectId, clean, platform);
    const now = Date.now();
    await assertClipperDailyQuota(ctx, [target], now);
    // Publication seule — PAS publishTarget : la base legacy attend le dernier
    // lien (cf confirmPublicationCore, branche « cible déjà en ligne »).
    const publicationId = await materializeTargetPublication(
      ctx,
      a,
      ctx.projectId,
      target,
      clean,
      now,
    );
    await patcherMission(ctx, a._id, {
      targets: targets.map((t) =>
        t.platform === platform
          ? {
              ...t,
              publishedUrl: clean,
              publishedAt: now,
              publicationId: publicationId ?? undefined,
            }
          : t,
      ),
    });
    return { ok: true, complete: false, alreadyLinked: false };
  },
});

/**
 * PUBLICATION (ADMIN) — l'admin colle le(s) lien(s) à la place de la créatrice.
 * DEUX usages : compte GÉRÉ par l'équipe (nominal) ET compte de CRÉATRICE en
 * SECOURS (elle a oublié de coller le lien). MÊME cœur que confirmPublication → la
 * créatrice est créditée À L'IDENTIQUE. Le flag `managedByAdmin` est REMPLACÉ (pas
 * relâché) par des contrôles EXPLICITES : projet de l'admin + chaque cible existe
 * dans ce projet → la seule différence créatrice↔admin est QUI clique, pas ce qui
 * est vérifié. `publishedAt` optionnel = date RÉELLE corrigeable (l'ancre de paie
 * ne se cale pas sur la saisie). Type de retour ANNOTÉ (TS7022).
 *
 * `allowBackdate` : le cas légitime que la borne de création interdisait sans le
 * dire — RÉGULARISER un post publié hors de l'app, ou créer l'assignation APRÈS
 * coup pour du contenu déjà en ligne. Le défaut reste le refus (l'admin voit la
 * date de création dans le message, puis confirme) : la borne devient un
 * AVERTISSEMENT franchissable, pas une porte ouverte.
 */
export const confirmPublicationAsAdmin = permissionMutation("review.manage")({
  args: {
    id: v.id("assignments"),
    urls: v.array(v.object({ platform: plateformeValidator, url: v.string() })),
    // Date de publication RÉELLE (secours : lien collé après-coup). Absente = now.
    // Bornée dans le handler (ni futur, ni avant la création de l'assignment).
    publishedAt: v.optional(v.number()),
    // Confirmation EXPLICITE d'une date antérieure à la création (régularisation).
    // Ne relâche QUE cette borne — le futur reste refusé.
    allowBackdate: v.optional(v.boolean()),
  },
  handler: (ctx, args) => confirmPublicationAsAdminCore(ctx, args),
});

/**
 * Cœur du lien collé par l'admin — le formulaire « Publier » de l'écran et
 * l'outil MCP `confirmer_publication`.
 */
export async function confirmPublicationAsAdminCore(
  ctx: ProjectMutationCtx,
  { id, urls, publishedAt, allowBackdate }: {
    id: Id<"assignments">;
    urls: { platform: Plateforme; url: string }[];
    publishedAt?: number;
    allowBackdate?: boolean;
  },
): Promise<{
  ok: true;
  alreadyPublished: boolean;
  publicationIds: Id<"publications">[];
}> {
  const a = await requireProjectAssignmentInScope(ctx, id);
  // Remplace le gate managedByAdmin : chaque cible doit exister DANS le projet de
  // l'admin (ce que le flag portait implicitement) — vaut pour compte géré ET
  // compte de créatrice. L'appartenance projet de l'assignment est déjà vérifiée.
  for (const t of a.targets ?? []) {
    if (!t.accountId) continue;
    const compte = await ctx.db.get(t.accountId);
    if (!compte || compte.projectId !== ctx.projectId) {
      throw err(ERR.TARGET_ACCOUNT_NOT_IN_PROJECT, "Compte cible introuvable dans le projet.");
    }
  }
  // Date réelle bornée : ni dans le futur, ni avant la création de l'assignment
  // (sinon l'ancre de paie J+30 se calerait n'importe où). MÊME contrôle que le
  // chemin clippeur — une seule fonction, pas deux listes de bornes. Seule
  // différence : l'admin peut FRANCHIR la borne de création en le disant
  // (régularisation d'un post fait hors de l'app) ; le clippeur, jamais.
  assertPublishedAtInRange(publishedAt, a, {
    allowBeforeCreation: allowBackdate === true,
  });
  return confirmPublicationCore(ctx, a, urls, {
    confirmedBy: "admin",
    publishedAt,
    // Secours : l'admin publie même une assignation restée en "À faire" (post
    // publié hors app) → passage direct en `published`, pas de gate to_publish.
    fromAnyStatus: true,
  });
}

/**
 * AJOUTE une cible DÉJÀ PUBLIÉE — un compte ET le lien de son post — à une
 * vidéo SORTIE. Kelly (19/10) : mission TikTok seule, elle a aussi posté la
 * vidéo sur son Instagram. `addAssignmentTarget` refuse après la sortie (la
 * publication exige tous les liens d'un coup) ; ici le lien arrive AVEC le
 * compte, donc la cible naît publiée.
 *
 * Gardes, dans cet ordre :
 *  1. la vidéo est sortie et pas payée (`canAddPublishedTarget`) ;
 *  2. les refus de l'ajout avant la sortie (`assertTargetAddable`) : compte à
 *     elle, plateforme pas déjà visée, disponibilité, mode géré, format,
 *     script déjà pris sur cette plateforme ;
 *  3. le lien a la forme d'un post de cette plateforme (`assertPostUrlShape`) ;
 *  4. la date n'est ni future ni d'un jour antérieur à la sortie
 *     (`resolvePublishedTargetDate`) : la vidéo reste dans son cycle ;
 *  5. le cycle de paie de la vidéo n'est pas payé — même verrou que
 *     `correctPublishedUrl` : des vues de plus sur un montant versé ;
 *  6. quota journalier des comptes de clippeur, comme à la publication.
 *
 * La cible est publiée par `publishTarget`, comme à la sortie (publication →
 * suivi des vues et CPM ; base par post au modèle legacy ; paliers). Rien
 * d'autre ne bouge : statut, `publishedBy`, ancre de paie, notification (la
 * vidéo est déjà annoncée).
 */
export const addPublishedTarget = permissionMutation("review.manage")({
  args: {
    id: v.id("assignments"),
    accountId: v.id("comptes"),
    url: v.string(),
    /** Date de publication RÉELLE du post. Absente = maintenant. */
    publishedAt: v.optional(v.number()),
  },
  handler: async (
    ctx,
    { id, accountId, url, publishedAt },
  ): Promise<{ platform: Plateforme; publicationId: Id<"publications"> | null }> => {
    const a = await ctx.db.get(id);
    if (!a || a.projectId !== ctx.projectId) {
      throw err(ERR.ASSIGNMENT_NOT_FOUND, "Assignment introuvable.");
    }
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, a.creatorId);
    if (!canAddPublishedTarget(a.status)) {
      throw err(
        ERR.PUBLISHED_TARGET_ADD_LOCKED,
        "Seule une vidéo publiée, et pas encore payée, prend un compte avec le lien de son post. Avant la sortie, ajoute le compte seul : son lien sera demandé à la publication.",
      );
    }
    const { platform, format } = await assertTargetAddable(ctx, a, accountId);
    const clean = assertPostUrlShape(url, platform);
    await assertPostUrlNotLinked(ctx, ctx.projectId, clean, platform);

    const now = Date.now();
    const releasedAt = assignmentPublishedAt(a);
    const date = resolvePublishedTargetDate(publishedAt ?? now, {
      releasedAt,
      now,
    });
    if ("refusal" in date) {
      if (date.refusal === "future") {
        throw err(ERR.PUBLISHED_AT_IN_FUTURE, "La date de publication ne peut pas être dans le futur.");
      }
      throw err(
        ERR.PUBLISHED_AT_BEFORE_RELEASE,
        `La date de ce post (${formatDayMonthFr(publishedAt ?? now)}) précède la sortie de la vidéo (${formatDayMonthFr(releasedAt)}) : la vidéo changerait de cycle de paie.`,
        { at: publishedAt ?? now, releaseAt: releasedAt },
      );
    }

    // Verrou de paie : le cycle se lit sur une publication de la vidéo (il
    // dépend de la vidéo, pas de la plateforme). Sans publication (format
    // custom), pas de vues, donc rien de figé.
    const existing = (a.targets ?? []).find((t) => t.publicationId);
    const pub = existing?.publicationId
      ? await ctx.db.get(existing.publicationId)
      : null;
    if (pub) {
      const payCtx = await publicationPayContext(ctx, pub);
      if (payCtx.locked) {
        throw err(
          ERR.PAY_CYCLE_LOCKED,
          lockedMessage("le nombre de posts de la vidéo", payCtx),
          lockedParams("refusal.locked.addedPost", payCtx),
        );
      }
    }

    const target = { platform, accountId };
    await assertClipperDailyQuota(ctx, [target], date.at);
    const published = await publishTarget(
      ctx,
      a,
      target,
      clean,
      { effectiveDate: date.at, now, dateLabel: formatDayMonthFr(date.at) },
      format,
    );
    await patcherMission(ctx, id, { targets: [...(a.targets ?? []), published] });

    // Modèle PRICING : mêmes suites que la sortie (confirmPublicationCore) —
    // une row de paiement pour la période, et les paliers recalculés avec ce
    // post de plus.
    if (a.pricingSnapshot !== undefined) {
      await getOrCreatePayment(ctx, {
        projectId: ctx.projectId,
        creatorId: a.creatorId,
        period: periodOf(now),
        now,
      });
      await syncBonusUnlocks(ctx, ctx.projectId, a.creatorId);
    }
    return { platform, publicationId: published.publicationId ?? null };
  },
});

/**
 * CORRIGER LE LIEN DE SUIVI d'une cible DÉJÀ publiée — « elle s'est trompée de
 * vidéo ».
 *
 * Le cas réel : la créatrice colle le lien d'une autre de ses vidéos. Le suivi
 * s'accroche alors à un post qui n'a rien à voir, et tout ce qui en découle est
 * faux ensemble — vues (423 000 au lieu de 35 000), médiane de la brique,
 * analytics de campagne, RPM, et le CPM de sa paie. Rien dans l'app ne
 * permettait de le réparer : `confirmPublication` est idempotent (« déjà
 * publiée → conservée telle quelle »), et l'édition tracker ne touchait que la
 * publication, laissant l'assignation pointer l'ancien lien.
 *
 * CE QUE ÇA FAIT, en une transaction :
 *  1. remplace le lien sur la CIBLE (ce que voit la créatrice) ;
 *  2. re-cible la PUBLICATION liée : nouveau postUrl, relevés de l'ancienne
 *     vidéo SUPPRIMÉS, valeurs « latest » recalculées, paliers de bonus
 *     re-synchronisés (cf. publications.retrackPublication) ;
 *  3. journalise le geste, avec le nombre de relevés effacés.
 *
 * CE QUE ÇA NE FAIT PAS :
 *  - ça ne déplace ni `datePubli` ni l'ancre de paie. La correction dit QUELLE
 *    vidéo suivre, pas QUAND elle a été publiée ; bouger la date ferait glisser
 *    le post dans un autre cycle, éventuellement déjà payé ;
 *  - ça ne touche à AUCUN montant déjà versé — d'où le verrou ci-dessous.
 *
 * VERROU : refusé si le cycle de paie du post est déjà payé. Le montant y est
 * gelé sur les vues de l'ancienne vidéo ; le corriger après coup ferait diverger
 * l'écran de ce qui a réellement été viré. Même verrou, même message que la
 * bascule warmup — un seul endroit décide de ce qui est figé.
 */
export const correctPublishedUrl = permissionMutation("review.manage")({
  args: {
    id: v.id("assignments"),
    platform: plateformeValidator,
    url: v.string(),
  },
  handler: async (ctx, { id, platform, url }) => {
    const a = await ctx.db.get(id);
    if (!a || a.projectId !== ctx.projectId) {
      throw err(ERR.ASSIGNMENT_NOT_FOUND, "Assignment introuvable.");
    }
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, a.creatorId);
    const targets = a.targets ?? [];
    const target = targets.find((t) => t.platform === platform);
    if (!target || !target.publishedUrl) {
      throw err(
        ERR.POST_URL_MISSING,
        `Aucun lien publié pour ${platform} — il n'y a rien à corriger.`,
        { platform },
      );
    }
    const clean = assertPostUrlShape(url, platform);
    if (clean === target.publishedUrl) {
      return { ok: true as const, changed: false, deletedSnapshots: 0 };
    }
    const pub = target.publicationId
      ? await ctx.db.get(target.publicationId)
      : null;
    // MÊME VIDÉO sous une autre forme (le lien court qu'elle avait collé, que
    // l'écran résout désormais avant l'envoi) : rien à corriger. Re-cibler
    // effacerait l'historique de la bonne vidéo pour le relever à nouveau.
    const cleKey = postKeyOf(clean);
    if (pub && cleKey !== null && cleKey === postKeyOf(pub.postUrl ?? "")) {
      return { ok: true as const, changed: false, deletedSnapshots: 0 };
    }
    // Le bon lien ne doit pas être celui d'une AUTRE publication — sinon la
    // correction recréerait le doublon qu'elle répare.
    await assertPostUrlNotLinked(
      ctx,
      ctx.projectId,
      clean,
      platform,
      new Set(target.publicationId ? [target.publicationId as string] : []),
    );
    // Verrou de paie — porté par la PUBLICATION (c'est elle qui alimente le
    // montant). Une cible sans publication (format custom) n'a pas de vues,
    // donc rien à figer : le lien reste corrigeable.
    if (pub) {
      const payCtx = await publicationPayContext(ctx, pub);
      if (payCtx.locked) {
        throw err(ERR.PAY_CYCLE_LOCKED, lockedMessage("le lien de suivi", payCtx), lockedParams("refusal.locked.trackingLink", payCtx));
      }
    }

    const before = target.publishedUrl;
    await patcherMission(ctx, id, {
      targets: targets.map((t) =>
        t.platform === platform ? { ...t, publishedUrl: clean } : t,
      ),
    });

    let deletedSnapshots = 0;
    let viewsBefore: number | undefined;
    if (pub) {
      const r = await retrackPublication(ctx, pub, clean);
      deletedSnapshots = r.deletedSnapshots;
      viewsBefore = r.viewsBefore;
    }

    await ctx.db.insert("publicationUrlChanges", {
      projectId: ctx.projectId,
      publicationId: pub?._id,
      assignmentId: id,
      platform,
      beforeUrl: before,
      afterUrl: clean,
      deletedSnapshots,
      viewsBefore,
      actorUserId: ctx.userId,
      at: Date.now(),
    });

    return { ok: true as const, changed: true, deletedSnapshots };
  },
});

/**
 * Les liens publiés d'une mission que le relevé a PROUVÉS à un autre compte
 * (« lien d'un autre compte (@x) », cf convex/postOwner.ts) — affichés
 * dans le panneau à côté de « Corriger le lien », le geste qui les répare.
 *
 * Demandé à l'ouverture du panneau : la liste des missions ne porte pas les
 * publications (cf listAssignmentsPilotage), et les lire pour chaque ligne
 * coûterait la bande passante que #357/#358 ont rendue. Même garde et même
 * repli que `listTargetAccountOptions` : hors périmètre ou introuvable → `[]`.
 */
export const getPublishedLinkFlags = permissionQuery("assignments.manage")({
  args: { id: v.id("assignments") },
  handler: async (
    ctx,
    { id },
  ): Promise<
    {
      platform: Plateforme;
      /** @ du vrai propriétaire si le relevé a prouvé le post à un autre compte. */
      foreignOwner: string | null;
      /**
       * Lien EN DOUBLE (cf convex/postDuplicates) : la créatrice de la mission
       * qui garde la vidéo (nom figé si sa fiche est supprimée, null si elle
       * est introuvable). Absent = pas un doublon.
       */
      duplicateOf: { creatorName: string | null } | null;
      /**
       * La plateforme dit ce post privé ou supprimé, et il fait tomber la paie
       * de la mission — MÊME décision que la paie (cf convex/missionPayBlock),
       * exception du compte archivé comprise. Absent = rien à dire.
       */
      unavailable: "privee" | "supprimee" | null;
    }[]
  > => {
    const a = await ctx.db.get(id);
    if (!a || a.projectId !== ctx.projectId) return [];
    const scope = await creatorScopeFor(ctx, ctx.userId, ctx.projectId);
    if (filterByCreatorScope([a], (x) => x.creatorId, scope).length === 0) return [];
    const out: {
      platform: Plateforme;
      foreignOwner: string | null;
      duplicateOf: { creatorName: string | null } | null;
      unavailable: "privee" | "supprimee" | null;
    }[] = [];
    for (const t of a.targets ?? []) {
      if (!t.publicationId) continue;
      const pub = await ctx.db.get(t.publicationId);
      if (!pub || pub.projectId !== ctx.projectId) continue;
      const accountArchived =
        payBlockNeedsAccount(pub) && t.accountId !== undefined
          ? (await ctx.db.get(t.accountId))?.status === "archived"
          : false;
      const block = postPayBlock(pub, accountArchived);
      const unavailable = block === "privee" || block === "supprimee" ? block : null;
      if (!pub.foreignOwner && !pub.duplicateOf && unavailable === null) continue;
      let duplicateOf: { creatorName: string | null } | null = null;
      if (pub.duplicateOf) {
        const keeper = await ctx.db.get(pub.duplicateOf.publicationId);
        const owner = keeper ? await publicationOwnerAssignment(ctx, keeper) : null;
        const creator = owner ? await ctx.db.get(owner.creatorId) : null;
        duplicateOf = { creatorName: creator?.name ?? owner?.creatorNameSnapshot ?? null };
      }
      out.push({
        platform: t.platform,
        foreignOwner: pub.foreignOwner?.username ?? null,
        duplicateOf,
        unavailable,
      });
    }
    return out;
  },
});

/** Notif in-app : nb de mes assignments « à publier » (vidéo validée). */
export const countMyToPublish = creatorQuery({
  args: {},
  handler: async (ctx) => {
    const mine = await ctx.db
      .query("assignments")
      .withIndex("by_creator", (q) => q.eq("creatorId", ctx.creatorId))
      .collect();
    // Comptes GÉRÉS exclus : c'est l'admin qui publie, la créatrice n'a rien à
    // faire sur ces assignments (lecture seule).
    return mine.filter((a) => a.status === "to_publish" && !a.managedByAdmin)
      .length;
  },
});

/**
 * Statuts ACTIONNABLES par le créateur (= il a quelque chose à faire MAINTENANT).
 * ⚠️ Règle A6 — RÉPLIQUE de lib/assignment-status.isActionable (convex/ ne peut
 * pas importer lib/) : garder les deux EN PHASE. Ce sont EXACTEMENT les catégories
 * mises en avant par le dashboard créateur : à produire (todo / in_progress) +
 * à publier (to_publish) + à refaire (video_rejected, + legacy rejected).
 */
const ACTIONABLE_STATUSES = new Set<string>([
  "todo",
  "in_progress",
  "video_rejected",
  "to_publish",
  "rejected", // legacy
]);

/**
 * Notif in-app : nb TOTAL de mes assignments ACTIONNABLES (à produire + à publier
 * + à refaire) — alimente le badge de l'onglet « Accueil » pour qu'une NOUVELLE
 * mission ou une vidéo REFUSÉE génère bien le badge (countMyToPublish n'en couvre
 * qu'un tiers). LECTURE seule, scopée au créateur courant (ctx.creatorId, déjà
 * propre au projet) : aucune écriture, aucun statut modifié, pas de fuite
 * cross-créateur/cross-projet.
 */
async function actionableCount(ctx: QueryCtx, creatorId: Id<"creators">) {
  const mine = await ctx.db
    .query("assignments")
    .withIndex("by_creator", (q) => q.eq("creatorId", creatorId))
    .collect();
  // Comptes GÉRÉS exclus des actionnables : la créatrice ne produit/soumet/publie
  // rien dessus (l'équipe s'en charge) → ils ne badgent jamais son Accueil.
  return mine.filter(
    (a) => ACTIONABLE_STATUSES.has(a.status) && !a.managedByAdmin,
  ).length;
}

export const countMyActionable = creatorQuery({
  args: {},
  handler: async (ctx) => actionableCount(ctx, ctx.creatorId),
});

/** ADMIN view-as — nb d'assignments actionnables du créateur ciblé (badge accueil). */
export const countActionableAsAdmin = adminViewAsQuery({
  args: {},
  handler: async (ctx) => actionableCount(ctx, ctx.creatorId),
});

// ─── Cleanup e2e (gated E2E_SECRET) ──────────────────────────────────────────

/**
 * Force le statut (+ feedback) d'un assignment — UNIQUEMENT pour les tests
 * (la validation/rejet admin arrive au chantier suivant). Permet de tester la
 * resoumission depuis "rejected".
 */
export const e2eSetAssignmentStatus = e2eMutation({
  args: {
    id: v.id("assignments"),
    status: v.union(
      v.literal("todo"),
      v.literal("in_progress"),
      v.literal("video_submitted"),
      v.literal("video_rejected"),
      v.literal("to_publish"),
      v.literal("published"),
      v.literal("paid"),
    ),
    videoReviewFeedback: v.optional(v.string()),
    // Date de création ANTIDATÉE. `confirmPublicationAsAdmin` borne la date de
    // publication réelle à [createdAt, now] : sans antidater l'assignation, cette
    // fenêtre fait quelques millisecondes et il devient IMPOSSIBLE de prouver que
    // le quota se compte sur la date SAISIE plutôt que sur `Date.now()` — les
    // deux valent alors la même chose. Même rôle que le `now` injecté de
    // l'expiration des rushes : le test exerce le vrai code, il ne le simule pas.
    createdAt: v.optional(v.number()),
    // Entrée dans la file ANTIDATÉE : de quoi mesurer un temps de réponse
    // d'heures sans attendre des heures (le vrai `reviewVideoApprove` le lit).
    inReviewSince: v.optional(v.number()),
  },
  handler: async (ctx, { id, status, videoReviewFeedback, createdAt, inReviewSince }) => {
    await ctx.db.patch(id, {
      status,
      videoReviewFeedback,
      ...(createdAt !== undefined ? { createdAt } : {}),
      ...(inReviewSince !== undefined ? { inReviewSince } : {}),
    });
    return { ok: true };
  },
});

/**
 * E2E — remet une assignation dans l'état d'AVANT la sortie des textes (texte
 * dans `scriptCombo.assembledScript`, aucune ligne dans `assignmentScripts`) :
 * de quoi prouver que le code lit encore ces missions, que leurs écritures ne
 * perdent pas le texte, et que la migration les déplace sans rien perdre.
 */
export const e2eRemettreTexteDansLeDocument = e2eMutation({
  args: { id: v.id("assignments") },
  handler: async (ctx, { id }) => {
    const ligne = await ctx.db
      .query("assignmentScripts")
      .withIndex("by_assignment", (q) => q.eq("assignmentId", id))
      .unique();
    if (ligne === null) throw new Error("Aucun texte à remettre.");
    await remettreTexteDe(ctx, ligne);
    await supprimerTexteDuCombo(ctx, id);
    return { ok: true };
  },
});

/** E2E — la migration (`sortirTexteDe`, le même code que la prod) sur ces assignations. */
export const e2eSortirTextes = e2eMutation({
  args: { ids: v.array(v.id("assignments")) },
  handler: async (ctx, { ids }) => {
    const out: string[] = [];
    for (const id of ids) {
      const a = await ctx.db.get(id);
      out.push(a ? await sortirTexteDe(ctx, a) : "absente");
    }
    return out;
  },
});

/** E2E — OÙ vit le texte d'une assignation : son document, la table, ou nulle part. */
export const e2eEtatDuTexte = e2eMutation({
  args: { id: v.id("assignments") },
  handler: async (ctx, { id }) => {
    const a = await ctx.db.get(id);
    const ligne = await ctx.db
      .query("assignmentScripts")
      .withIndex("by_assignment", (q) => q.eq("assignmentId", id))
      .unique();
    return {
      existe: a !== null,
      dansLeDocument: a?.scriptCombo?.assembledScript ?? null,
      ligne: ligne?.text ?? null,
    };
  },
});

/**
 * E2E — les emails « mission annulée » PLANIFIÉS pour une mission. Localement
 * Resend n'est pas configuré : l'action part et ne fait rien, mais sa
 * planification est la preuve que l'abandon a demandé l'envoi.
 */
export const e2eCancelEmailsFor = e2eMutation({
  args: { id: v.id("assignments") },
  handler: async (ctx, { id }) => {
    const recents = await ctx.db.system.query("_scheduled_functions").order("desc").take(2000);
    return recents
      .filter((f) => f.name.includes("sendAssignmentCancelled"))
      .map((f) => f.args[0] as { assignmentId: string; videoKept: boolean })
      .filter((a) => a.assignmentId === id);
  },
});

/**
 * E2E — les emails « nouvelle mission » PLANIFIÉS pour ces missions (l'email
 * porte la première mission de l'appel). Même preuve que ci-dessus : sans
 * Resend en local, c'est la planification qui dit que l'envoi a été demandé.
 */
export const e2eCreatedEmailsFor = e2eMutation({
  args: { ids: v.array(v.id("assignments")) },
  handler: async (ctx, { ids }) => {
    const recents = await ctx.db.system.query("_scheduled_functions").order("desc").take(2000);
    const voulues = new Set<string>(ids);
    return recents
      .filter((f) => f.name.includes("sendAssignmentCreated"))
      .map((f) => f.args[0] as { assignmentId: string; count: number })
      .filter((a) => voulues.has(a.assignmentId));
  },
});

/**
 * E2E — injecte directement le UID + l'état Cloudflare Stream sur une soumission,
 * SANS appel réseau réel : c'est ainsi que la CI « mocke » Cloudflare (cf
 * apify-sync). Exerce le VRAI rendu (player si "ready", message si "processing",
 * fallback si absent) sans dépendre du transcoding réel. uid null = retire le
 * Stream (revient au fallback Convex).
 */
export const e2eSetSubmittedVideoStream = e2eMutation({
  args: {
    id: v.id("assignments"),
    uid: v.union(v.string(), v.null()),
    status: v.optional(
      v.union(
        v.literal("processing"),
        v.literal("ready"),
        v.literal("error"),
      ),
    ),
  },
  handler: async (ctx, { id, uid, status }) => {
    await ctx.db.patch(id, {
      submittedVideoStreamUid: uid ?? undefined,
      submittedVideoStreamStatus: uid ? (status ?? "processing") : undefined,
    });
    return { ok: true };
  },
});

/** Supprime les assignments liés à un créateur/format de test ([E2E_TEST]). */
export const cleanupTestAssignments = e2eMutation({
  args: {},
  handler: async (ctx) => {
    const all = await ctx.db.query("assignments").collect();
    let deleted = 0;
    for (const a of all) {
      const creator = await ctx.db.get(a.creatorId);
      const format = a.formatId ? await ctx.db.get(a.formatId) : null;
      const isTest =
        (creator && creator.name.startsWith("[E2E_TEST]")) ||
        (creator && creator.email.includes("e2e-creator")) ||
        (format && format.name.startsWith("[E2E_TEST]"));
      if (isTest) {
        // P8/Chantier C — cascade : les publications matérialisées (1 par cible,
        // + legacy a.publicationId) ont notes="" (non captées par
        // cleanupTestPublications) → on les supprime ici, avec leurs snapshots.
        const pubIds = [
          ...(a.targets ?? []).map((t) => t.publicationId),
          a.publicationId,
        ].filter((p): p is Id<"publications"> => p !== undefined);
        for (const pubId of pubIds) {
          const snaps = await ctx.db
            .query("metricSnapshots")
            .withIndex("by_publication", (q) => q.eq("publicationId", pubId))
            .collect();
          for (const s of snaps) await ctx.db.delete(s._id);
          const pub = await ctx.db.get(pubId);
          if (pub) await purgePublicationImage(ctx, pub);
          await ctx.db.delete(pubId);
        }
        // TD-011 — passe par la purge partagée : la vidéo soumise (jusqu'à
        // 1 Go) et la copie Cloudflare Stream partent avec la row.
        await purgeAndDeleteAssignment(ctx, a);
        deleted++;
      }
    }
    return { deleted };
  },
});
