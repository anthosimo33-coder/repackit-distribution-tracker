import {
  adminViewAsQuery,
  authedQuery,
  creatorMutation,
  creatorQuery,
  e2eMutation,
  permissionMutation,
  permissionQuery,
  type ProjectMutationCtx,
  type ProjectQueryCtx,
  publicQuery,
  requireCreatorObservable,
  requireProjectAdmin,
  creatorScopeFor,
  extendCreatorScopeWith,
  requireCreatorInScope,
} from "./functions";
import { filterByCreatorScope, isInCreatorScope } from "./creatorScope";
import { resolveCreatorLocale } from "./i18n";
import { getProjectBySlug, REPACKIT_SLUG } from "./projects";
import { isFileDropEnabled } from "./fileDrop";
import { deleteAuthDataOfUser } from "./authCleanup";
import { pendingDeletionOf } from "./accountDeletionGuard";
import { deleteByOf } from "./accountDeletionRules";
import {
  MEMBERSHIP_ROLES,
  PORTAL_ROLES,
  TEAM_ROLES,
  hasRole,
  isTeamRole,
  portalRoleOf,
  resolveCreatorKind,
  roleForKind,
  rolesOf,
  teamRoleOf,
  withPortalRole,
  type MembershipRole,
  type TeamRole,
} from "./roles";
import { internal } from "./_generated/api";
import { syncBonusUnlocks } from "./pricing";
import { DELETABLE_STATUSES, archiveAndDeleteAssignment } from "./assignments";
import { invalidateDashboardCache } from "./dashboardCache";
import {
  assignmentCycleIsPaid,
  unpayPostsOfDeletedCreator,
} from "./publications";
import { ConvexError, v } from "convex/values";
import { normalizeRef } from "./conversionAttribution";
import { isSupportedTimezone, resolveCreatorTimezone } from "./creatorDay";
import {
  EMPTY_ACTIVITY,
  activiteTenue,
  oublierActivite,
  curseurRemplissage,
  remplirActivite,
  summarizeCreatorActivity,
} from "./creatorActivity";
import { creatorZone } from "./creatorTimezone";
import { creatorActivationPatch } from "./creatorActivation";
import { appliquerConfianceVideo } from "./videoReviewSkip";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { normalizeCreatorLocale, localeOrDefault} from "./locales";
import { ERR, convexErrorText, err } from "./errorCodes";
import {
  creatorPayCurrency,
  ensureCreatorPayCurrency,
  pricingPayCurrency,
} from "./creatorPayCurrency";
import { faceUrlsByCreator, purgeCompteAvatar } from "./compteAvatar";
import { supprimerTournages } from "./scenarioTournage";
import type { PlateformeKey } from "./platforms";

/**
 * P1 Créateurs — gestion des créateurs côté admin + onboarding par lien
 * d'invitation à token. Un créateur est externe (publie pour le projet) ; à NE
 * PAS confondre avec `personnes` (annuaire interne des gestionnaires).
 *
 * Couche d'accès :
 *   - listCreators / getCreator / inviteCreator / regenerateInvitation /
 *     updateCreator → gardées par bloc (droit d'administration requis).
 *   - getInvitationPreview → publicQuery (pré-session : la page /join lit le
 *     token avant que le compte n'existe). NE LEAK PAS l'état d'un token.
 *   - getMyPortal → authedQuery (routage par rôle, cf /app et /).
 *   - L'acceptation effective de l'invitation (création du compte + membership
 *     creator + liaison + statut onboarding) se fait dans convex/auth.ts
 *     (createOrUpdateUser), atomique avec le signup.
 */

const INVITE_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 jours
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

const CREATOR_STATUSES = v.union(
  v.literal("invited"),
  v.literal("onboarding"),
  v.literal("active"),
  v.literal("paused"),
  v.literal("churned"),
);
const PAYMENT_METHODS = v.union(
  v.literal("sepa"),
  v.literal("paypal"),
  v.literal("usdt"),
  v.literal("autre"),
);

/** Invitation active (non utilisée, future) la plus récente d'un créateur. */
async function activeInvitation(
  ctx: QueryCtx,
  creatorId: Id<"creators">,
): Promise<Doc<"invitations"> | null> {
  const invs = await ctx.db
    .query("invitations")
    .withIndex("by_creator", (q) => q.eq("creatorId", creatorId))
    .collect();
  const usable = invs
    .filter((i) => i.usedAt === undefined)
    .sort((a, b) => b.expiresAt - a.expiresAt);
  return usable[0] ?? null;
}

/** Tue tous les tokens d'un créateur (suppression → lookup futur = invalide). */
async function killInvitations(ctx: MutationCtx, creatorId: Id<"creators">) {
  const invs = await ctx.db
    .query("invitations")
    .withIndex("by_creator", (q) => q.eq("creatorId", creatorId))
    .collect();
  for (const i of invs) await ctx.db.delete(i._id);
}

// ─── Admin ─────────────────────────────────────────────────────────────────

/**
 * Liste des créateurs du projet (récent → ancien). Chaque ligne porte
 * l'invitation active (token + expiresAt) quand le créateur est encore
 * "invited" — pour reconstruire le lien /join et le bouton régénérer côté UI.
 */
export const listCreators = permissionQuery("creators.read")({
  args: {},
  handler: (ctx) => listCreatorsCore(ctx),
});

/**
 * Cœur de `listCreators` — partagé avec l'outil MCP `createatrices` (convex/mcpTools).
 */
export async function listCreatorsCore(
  ctx: ProjectQueryCtx,
) {
  // Périmètre du manager : cette liste nourrit CINQ écrans (cf plus bas), et
  // c'est ce qui les borne tous d'un coup.
  const scope = await creatorScopeFor(ctx, ctx.userId, ctx.projectId);
  const creators = filterByCreatorScope(
    await ctx.db
      .query("creators")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect(),
    (c) => c._id,
    scope,
  );
  const rows = [];
  for (const c of creators) {
    let invitation: { token: string; expiresAt: number } | null = null;
    if (c.status === "invited") {
      const inv = await activeInvitation(ctx, c._id);
      if (inv) invitation = { token: inv.token, expiresAt: inv.expiresAt };
    }
    // Langue RÉSOLUE — celle qui est réellement servie au créateur, pas celle
    // de la fiche. Deux raisons de la calculer ICI plutôt qu'à l'écran :
    //
    //  1. `users.locale` fait foi dès que le compte existe, et cette table
    //     n'est pas exposée au client ;
    //  2. le FRANÇAIS N'EST PAS STOCKÉ — `normalizeCreatorLocale("fr")` rend
    //     `undefined`, donc `creators.locale` vaut « en » ou rien. Un filtre
    //     qui comparerait la valeur brute devrait traiter l'ABSENCE comme du
    //     français, et se tromperait le jour où une créatrice bascule en
    //     français depuis son profil : `setMyLocale` écrit alors « fr »
    //     EXPLICITEMENT sur `users.locale`. En rendant une langue concrète,
    //     l'écran compare une valeur, jamais une absence.
    //
    // `resolveCreatorLocale` est le cœur PARTAGÉ avec `getCreatorLocale`
    // (convex/i18n.ts) : les deux ne peuvent pas diverger.
    rows.push({
      // PROJECTION EXPLICITE — surtout PAS `...c`. La fiche `creators` porte
      // des données de RÉMUNÉRATION et des COORDONNÉES DE PAIEMENT ; un
      // spread les diffusait à tous les écrans qui listent des créatrices
      // (table Créateurs, tracker, appariement, sélecteur de propriétaire,
      // assignation de campagne) alors qu'aucun ne les affiche. Ces champs
      // sortent désormais par `getCreator` seule — la query de la FICHE, qui
      // est le seul écran à les rendre. Cf docs/CHAMPS-SENSIBLES.md.
      //
      // ⚠️ Ajouter un champ ici est une DÉCISION : tout champ absent de cette
      // liste ne quitte pas le serveur.
      _id: c._id,
      _creationTime: c._creationTime,
      projectId: c.projectId,
      userId: c.userId,
      name: c.name,
      email: c.email,
      phone: c.phone,
      timezone: c.timezone,
      timezoneSource: c.timezoneSource,
      kind: c.kind,
      clipperId: c.clipperId,
      status: c.status,
      handlesToCreate: c.handlesToCreate,
      driveFolderId: c.driveFolderId,
      firstPostAt: c.firstPostAt,
      payStartAt: c.payStartAt,
      refSlug: c.refSlug,
      // Décision de fin de test (carte « Recrues à trancher ») — le choix et
      // sa date, jamais l'identifiant de qui a cliqué.
      trialDecision:
        c.trialDecision === undefined
          ? null
          : { decision: c.trialDecision.decision, decidedAt: c.trialDecision.decidedAt },
      // Publie sans validation (cf convex/videoReviewSkip) — un réglage de
      // circuit, lu par l'outil MCP `createatrices`.
      skipVideoReview: c.skipVideoReview === true,
      createdAt: c.createdAt,
      invitation,
      locale: localeOrDefault(await resolveCreatorLocale(ctx, c)),
    });
  }
  return rows.sort((a, b) => b.createdAt - a.createdAt);
}

/**
 * ACTIVITÉ par créatrice — comptes, publications, dernier post.
 *
 * ─── POURQUOI UNE QUERY À PART, ET PAS TROIS CHAMPS SUR `listCreators` ──────
 * `listCreators` est lue par CINQ écrans (table Créateurs, tracker, appariement,
 * sélecteur de propriétaire, assignation de campagne). Y greffer un balayage des
 * comptes ET des assignments du projet ralentirait les quatre qui n'en ont que
 * faire. Cette query-ci n'est appelée que par l'écran Créateurs.
 *
 * ─── CE QUI EST LU ──────────────────────────────────────────────────────────
 * Les comptes du projet, et l'activité TENUE (table `creatorActivity`, une
 * petite ligne par créatrice) au lieu de toutes les missions du projet — elles
 * pesaient l'essentiel de la lecture. Une créatrice sans ligne (pas encore
 * remplie) est recalculée depuis SES missions : la sortie ne dépend pas du
 * remplissage (cf convex/creatorActivity.ts).
 *
 * Rend UNE LIGNE PAR CRÉATRICE, y compris celles qui n'ont rien : c'est ici, et
 * pas dans le module pur, qu'on décide qu'« aucun compte » s'écrit zéro.
 */
export const listCreatorActivity = permissionQuery("creators.read")({
  args: {},
  handler: (ctx) => listCreatorActivityCore(ctx),
});

/**
 * LES VISAGES DU PROJET — nom de la créatrice → sa photo de profil.
 *
 * Pour les ronds des écrans qui ne connaissent que le NOM (Dashboard,
 * Validation, Analytics, Paiements) : une seule lecture, partagée par tous les
 * ronds de la page, au lieu d'une photo greffée sur chacune de leurs queries.
 * Seules les créatrices AVEC photo sont rendues ; les autres gardent leurs
 * initiales (cf CreatorAvatar). Même périmètre que la liste Créateurs.
 */
export const listVisages = permissionQuery("creators.read")({
  args: {},
  handler: async (ctx) => {
    const [creators, comptes] = await Promise.all([
      ctx.db
        .query("creators")
        .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
        .collect(),
      ctx.db
        .query("comptes")
        .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
        .collect(),
    ]);
    const scope = await creatorScopeFor(ctx, ctx.userId, ctx.projectId);
    const visages = await faceUrlsByCreator(ctx, comptes);
    return filterByCreatorScope(creators, (c) => c._id, scope).flatMap((c) => {
      const avatarUrl = visages.get(c._id);
      return avatarUrl ? [{ creatorId: c._id, nom: c.name, avatarUrl }] : [];
    });
  },
});

/**
 * Cœur de `listCreatorActivity` — partagé avec l'outil MCP `createatrices` (convex/mcpTools).
 */
export async function listCreatorActivityCore(
  ctx: ProjectQueryCtx,
) {
  const [creators, comptes, lignes] = await Promise.all([
    ctx.db
      .query("creators")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect(),
    ctx.db
      .query("comptes")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect(),
    ctx.db
      .query("creatorActivity")
      .withIndex("by_project_creator", (q) => q.eq("projectId", ctx.projectId))
      .collect(),
  ]);
  const comptesParCreatrice = summarizeCreatorActivity({ comptes, assignments: [] });
  const tenues = new Map(lignes.map((l) => [l.creatorId, l]));
  const scope = await creatorScopeFor(ctx, ctx.userId, ctx.projectId);
  const visibles = filterByCreatorScope(creators, (c) => c._id, scope);
  // Une créatrice sans ligne est recalculée depuis ses missions — en parallèle,
  // et seulement pour celles qu'on rend.
  const activites = await Promise.all(
    visibles.map((c) => activiteTenue(ctx, ctx.projectId, c._id, tenues.get(c._id))),
  );

  // ─── FUSEAU EFFECTIF, celui qui sert vraiment ────────────────────────────
  // `listCreators` sert le fuseau STOCKÉ. Grouper là-dessus mettrait dans
  // « non renseigné » des créatrices dont le fuseau est parfaitement
  // déductible du pays de leurs comptes — donc l'écran désignerait comme un
  // trou à combler quelque chose qui n'en est pas un.
  //
  // La résolution est faite ICI parce que les comptes sont DÉJÀ chargés : le
  // pays vient d'eux. `resolveCreatorTimezone` est la fonction canonique, la
  // même que `creatorZone` appelle — l'écran ne peut donc pas afficher un
  // fuseau différent de celui sur lequel le warmup compte les jours.
  // (`buildZoneMap` ne rendrait que la valeur ; il faut aussi la PROVENANCE,
  // sans quoi on ne peut pas distinguer un fait d'une supposition.)
  const paysParCreatrice = new Map<string, string[]>();
  for (const compte of comptes) {
    const owner = compte.creatorId;
    const pays = compte.targetCountry;
    if (!owner || !pays) continue;
    const liste = paysParCreatrice.get(owner) ?? [];
    liste.push(pays);
    paysParCreatrice.set(owner, liste);
  }

  // PHOTO DE PROFIL — les comptes sont déjà chargés, donc c'est ici que ça
  // coûte le moins. Cette query n'est lue QUE par l'écran Créateurs : y
  // greffer les visages ne ralentit aucun des quatre autres écrans qui lisent
  // `listCreators`.
  const visages = await faceUrlsByCreator(ctx, comptes);

  return visibles.map((c, i) => {
    const zone = resolveCreatorTimezone(c, paysParCreatrice.get(c._id) ?? []);
    return {
      creatorId: c._id,
      /**
       * URL SIGNÉE de sa photo de profil TikTok, recopiée dans le storage.
       * `null` = pas de photo collectée — l'écran affiche ses initiales, et
       * c'est un état normal (compte sans post relevé, compte non-TikTok).
       */
      avatarUrl: visages.get(c._id) ?? null,
      comptes: comptesParCreatrice.get(c._id)?.comptes ?? 0,
      publications: activites[i].publications,
      lastPostAt: activites[i].lastPostAt,
      /** Fuseau EFFECTIF (fiche, sinon déduit du pays des comptes). */
      zone: zone.timezone,
      /** Provenance — « confirmed » est un fait, le reste une supposition. */
      zoneSource: zone.source,
      /** La valeur est-elle FIGÉE en base, ou recalculée à chaque lecture ? */
      zoneStored: zone.stored,
    };
  });
}

/**
 * Activité d'UNE créatrice — l'en-tête de sa fiche.
 *
 * Passe par les index `by_project_creator` / `by_creator` plutôt que de
 * réutiliser la query de liste : sa fiche n'a aucune raison de lire les
 * assignments de tout le projet.
 */
export const getCreatorActivity = permissionQuery("creators.read")({
  args: { id: v.id("creators") },
  handler: async (ctx, { id }) => {
    const creator = await ctx.db.get(id);
    if (!creator || creator.projectId !== ctx.projectId) return null;
    // Hors périmètre : `null`, comme une fiche absente — une query qui LÈVE
    // ferait tomber l'écran entier (cf #227), et la fiche n'est de toute façon
    // plus listée pour ce manager.
    const scope = await creatorScopeFor(ctx, ctx.userId, ctx.projectId);
    if (!isInCreatorScope(scope, id)) return null;
    const [comptes, assignments] = await Promise.all([
      ctx.db
        .query("comptes")
        .withIndex("by_project_creator", (q) =>
          q.eq("projectId", ctx.projectId).eq("creatorId", id),
        )
        .collect(),
      ctx.db
        .query("assignments")
        .withIndex("by_creator", (q) => q.eq("creatorId", id))
        .collect(),
    ]);
    // L'index `by_creator` ne porte PAS `projectId`. Une fiche `creators`
    // appartient bien à un seul projet (`addCreatorToProject` en crée une
    // seconde plutôt que d'en partager une), donc ce filtre ne retire rien
    // aujourd'hui — il empêche la fiche de compter du travail d'un autre projet
    // le jour où cette invariante bougerait, ce qui est exactement le genre
    // d'erreur qu'on ne verrait pas : le chiffre resterait plausible.
    const duProjet = assignments.filter((a) => a.projectId === ctx.projectId);
    const parCreatrice = summarizeCreatorActivity({
      comptes,
      assignments: duProjet,
    });
    const visages = await faceUrlsByCreator(ctx, comptes);
    return {
      ...(parCreatrice.get(id) ?? EMPTY_ACTIVITY),
      /** Sa photo de profil TikTok, ou null → initiales (cf listCreatorActivity). */
      avatarUrl: visages.get(id) ?? null,
    };
  },
});

/** Fiches remplies par passage : le recalcul de chacune lit ses missions. */
const REMPLISSAGE_LOT = 20;
/**
 * Le passage horaire repart une minute AVANT la fiche la plus récente déjà
 * remplie : une fiche reçoit son `_creationTime` dans sa transaction, qui peut
 * valider après un passage déjà lancé. Sans cette marge elle resterait sans
 * ligne — juste quand même (la lecture la recalcule), mais plus chère.
 */
const REMPLISSAGE_MARGE_MS = 60_000;

/**
 * REMPLISSAGE de l'activité tenue (table `creatorActivity`) — une ligne par
 * fiche, recalculée depuis ses missions. Lancé chaque heure par le cron
 * `activite-createurs-remplissage`, sans argument : il reprend à la fiche la
 * plus récente déjà remplie, enchaîne les pages tant qu'il en reste, et ne
 * coûte ensuite qu'une ligne et une plage quasi vide par heure. Les fiches
 * créées depuis le dernier passage sont prises au suivant ; d'ici là, la
 * lecture les recalcule.
 *
 * Idempotent : une ligne déjà posée n'est pas récrite (une lecture d'index).
 * Le curseur est pris en `gte`, avec une marge, et les pages s'enchaînent par
 * le curseur de pagination Convex : deux fiches nées à la même milliseconde ne
 * peuvent être ni sautées ni relues sans fin.
 *
 * À la main, `{"depuis":0}` repasse sur toutes les fiches (une ligne effacée
 * à la main est reposée), et `{"depuis":0,"recalculer":true}` compare chaque
 * ligne à un recalcul et corrige l'écart — le contrôle de l'invariant en
 * production, ou la réparation après une retouche de mission faite depuis le
 * tableau de bord Convex (elle ne passe pas par le code, donc pas par le
 * suivi). Le nombre de lignes corrigées est journalisé : il doit être 0.
 */
export const remplirActiviteCreatrices = internalMutation({
  args: {
    depuis: v.optional(v.number()),
    page: v.optional(v.string()),
    recalculer: v.optional(v.boolean()),
  },
  handler: async (
    ctx,
    { depuis, page, recalculer },
  ): Promise<{ fiches: number; posees: number; corrigees: number }> => {
    const curseur =
      depuis ?? Math.max(0, (await curseurRemplissage(ctx)) - REMPLISSAGE_MARGE_MS);
    const lot = await ctx.db
      .query("creators")
      .withIndex("by_creation_time", (q) => q.gte("_creationTime", curseur))
      .paginate({ cursor: page ?? null, numItems: REMPLISSAGE_LOT });
    let posees = 0;
    let corrigees = 0;
    for (const fiche of lot.page) {
      const fait = await remplirActivite(ctx, fiche, { recalculer });
      if (fait === "posee") posees += 1;
      if (fait === "corrigee") corrigees += 1;
    }
    if (corrigees > 0) {
      console.warn(`creatorActivity : ${corrigees} ligne(s) corrigée(s) au recalcul.`);
    }
    if (!lot.isDone) {
      await ctx.scheduler.runAfter(0, internal.creators.remplirActiviteCreatrices, {
        depuis: curseur,
        page: lot.continueCursor,
        recalculer,
      });
    }
    return { fiches: lot.page.length, posees, corrigees };
  },
});

/** Fiche détaillée d'un créateur + son invitation active éventuelle. */
export const getCreator = permissionQuery("creators.read")({
  args: { id: v.id("creators") },
  handler: async (ctx, { id }) => {
    const creator = await ctx.db.get(id);
    if (!creator || creator.projectId !== ctx.projectId) return null;
    // Hors périmètre : `null`, même raison que `getCreatorActivity`.
    const scope = await creatorScopeFor(ctx, ctx.userId, ctx.projectId);
    if (!isInCreatorScope(scope, id)) return null;
    const inv =
      creator.status === "invited" ? await activeInvitation(ctx, id) : null;
    const deletion =
      creator.userId !== undefined && resolveCreatorKind(creator.kind) === "partner"
        ? await pendingDeletionOf(ctx, creator.userId)
        : null;
    // PROJECTION EXPLICITE (pas de spread). Les champs de RÉMUNÉRATION ne
    // sortent PLUS d'ici : ils ont leur propre query, `getCreatorPayTerms`,
    // gardée par le bloc `creators.pay_terms`. C'est ce découpage qui fait
    // exister la frontière argent — avant lui, « voir une fiche » suffisait à
    // lire un RIB. Cf docs/CHAMPS-SENSIBLES.md.
    return {
      _id: creator._id,
      _creationTime: creator._creationTime,
      projectId: creator.projectId,
      userId: creator.userId,
      name: creator.name,
      email: creator.email,
      phone: creator.phone,
      // Langue RÉELLEMENT servie (compte → fiche), pas la fiche brute : une
      // fois le compte créé, `users.locale` fait foi. Le formulaire part de
      // cette valeur, sinon « Enregistrer » renverrait la langue de la fiche et
      // `updateCreator` y verrait un changement que l'admin n'a pas fait.
      locale: await resolveCreatorLocale(ctx, creator),
      timezone: creator.timezone,
      timezoneSource: creator.timezoneSource,
      kind: creator.kind,
      clipperId: creator.clipperId,
      status: creator.status,
      handlesToCreate: creator.handlesToCreate,
      driveFolderId: creator.driveFolderId,
      firstPostAt: creator.firstPostAt,
      payStartAt: creator.payStartAt,
      refSlug: creator.refSlug,
      // Devise de paie RÉSOLUE (la sienne, sinon celle du projet) : celle dans
      // laquelle s'affichent tous ses montants. Une devise n'est pas un montant,
      // elle ne relève pas de la frontière `creators.pay_terms`.
      payCurrency: creatorPayCurrency(creator, await ctx.db.get(ctx.projectId)),
      createdAt: creator.createdAt,
      // `adminNotes` reste ici : ce sont des notes d'équipe, pas de l'argent.
      adminNotes: creator.adminNotes,
      // Publie sans validation (cf convex/videoReviewSkip). Un réglage de
      // circuit, pas de l'argent.
      skipVideoReview: creator.skipVideoReview === true,
      invitation: inv ? { token: inv.token, expiresAt: inv.expiresAt } : null,
      // Fermeture demandée depuis l'app (convex/accountDeletion.ts) : l'équipe
      // doit le voir avant d'assigner, et savoir quand la fiche disparaîtra.
      deletionRequest: deletion
        ? {
            requestedAt: deletion.requestedAt,
            payoutAt: deletion.payoutAt,
            deleteBy: deleteByOf(deletion.payoutAt),
          }
        : null,
    };
  },
});

/**
 * Invite un créateur : crée la fiche (status "invited") + l'invitation à token.
 * Retourne { creatorId, token } pour afficher le lien /join immédiatement.
 * Dedupe par email dans le projet.
 */
export const inviteCreator = permissionMutation("creators.manage")({
  args: {
    name: v.string(),
    email: v.string(),
    phone: v.optional(v.string()),
    // POPULATION invitée. ABSENT = "partner" (créateur partenaire) → un appelant
    // existant qui n'envoie rien obtient EXACTEMENT le comportement d'avant. Le
    // littéral `memberships.role` en dérivera au signup (convex/roles.roleForKind).
    kind: v.optional(
      v.union(
        v.literal("partner"),
        v.literal("talent"),
        v.literal("clipper"),
      ),
    ),
    // LANGUE d'interface du créateur invité. ABSENT ⇒ français : on ne stocke
    // que la DIVERGENCE, comme pour `kind`. C'est cette valeur qui décide de la
    // langue de l'e-mail d'invitation — envoyé AVANT que le compte existe, donc
    // avant qu'un `users.locale` puisse exister.
    locale: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const name = args.name.trim();
    const email = args.email.trim().toLowerCase();
    if (name.length === 0) {
      throw err(ERR.CREATOR_NAME_REQUIRED, "Le nom du créateur est requis.");
    }
    if (!EMAIL_RE.test(email)) {
      throw err(ERR.EMAIL_INVALID, "Email invalide.");
    }
    const existing = await ctx.db
      .query("creators")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    if (existing.some((c) => c.email.toLowerCase() === email)) {
      throw err(ERR.CREATOR_EMAIL_TAKEN, "Un créateur avec cet email existe déjà.");
    }
    const now = Date.now();
    const creatorId = await ctx.db.insert("creators", {
      projectId: ctx.projectId,
      name,
      email,
      phone: args.phone?.trim() || undefined,
      status: "invited",
      // Posé UNIQUEMENT si ce n'est pas un partenaire : une fiche de partenaire
      // reste sans `kind`, indistinguable des fiches existantes (0 bruit, et le
      // défaut de lecture resolveCreatorKind fait le reste).
      kind:
        args.kind === undefined || args.kind === "partner"
          ? undefined
          : args.kind,
      // Même règle que `kind` : « fr » est le défaut, on ne l'écrit pas.
      locale: normalizeCreatorLocale(args.locale),
      createdAt: now,
    });
    const token = crypto.randomUUID();
    await ctx.db.insert("invitations", {
      token,
      creatorId,
      projectId: ctx.projectId,
      email,
      expiresAt: now + INVITE_TTL_MS,
    });
    // Dépôt de fichiers Snytch — crée le sous-dossier Drive du créateur (hors
    // chemin critique). ensureCreatorFolder s'auto-gate (Snytch only) et no-op
    // proprement si l'env Drive est absent → aucun impact sur les autres projets.
    await ctx.scheduler.runAfter(0, internal.snytchDrive.ensureCreatorFolder, {
      creatorId,
    });
    // Envoi du lien d'activation par email (hors transaction : un Resend en
    // panne ne doit pas faire échouer la création de la fiche). Le lien reste
    // affiché dans l'UI pour un partage manuel de secours.
    await ctx.scheduler.runAfter(0, internal.emails.sendCreatorInvite, {
      creatorId,
      token,
    });
    // Invitée par un manager restreint ⇒ dans SON périmètre, sinon elle
    // disparaîtrait de son écran à l'instant où il la crée.
    await extendCreatorScopeWith(ctx, ctx.userId, ctx.projectId, creatorId);
    return { creatorId, token };
  },
});

/**
 * Régénère le lien d'un créateur encore "invited" (lien expiré ou perdu) :
 * supprime les anciens tokens (l'ancien lien meurt) et en crée un neuf.
 */
export const regenerateInvitation = permissionMutation("creators.manage")({
  args: { creatorId: v.id("creators") },
  handler: async (ctx, { creatorId }) => {
    const creator = await ctx.db.get(creatorId);
    if (!creator || creator.projectId !== ctx.projectId) {
      throw err(ERR.CREATOR_NOT_FOUND, "Créateur introuvable.");
    }
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, creator._id);
    if (creator.status !== "invited") {
      throw err(ERR.INVITATION_ALREADY_ACCEPTED, "Ce créateur a déjà accepté son invitation.");
    }
    await killInvitations(ctx, creatorId);
    const now = Date.now();
    const token = crypto.randomUUID();
    await ctx.db.insert("invitations", {
      token,
      creatorId,
      projectId: ctx.projectId,
      email: creator.email,
      expiresAt: now + INVITE_TTL_MS,
    });
    // Le nouveau lien part aussi par email (hors transaction).
    await ctx.scheduler.runAfter(0, internal.emails.sendCreatorInvite, {
      creatorId,
      token,
    });
    return { token };
  },
});

/** Patch partiel d'un créateur (statut, paiement, notes admin, contact). */
/** Longueur max d'un @ (handle) — large mais borné (saisie libre). */
const HANDLE_MAX_LENGTH = 64;

const handlesToCreateValidator = v.object({
  tiktok: v.optional(v.string()),
  youtube: v.optional(v.string()),
  instagram: v.optional(v.string()),
  facebook: v.optional(v.string()),
  snapchat: v.optional(v.string()),
});

type HandlesToCreate = Partial<Record<PlateformeKey, string>>;

/** Trim + cap un @ ; vide → undefined. */
function normHandle(raw: string | undefined): string | undefined {
  if (typeof raw !== "string") return undefined;
  const t = raw.trim();
  if (t.length === 0) return undefined;
  return t.length > HANDLE_MAX_LENGTH ? t.slice(0, HANDLE_MAX_LENGTH) : t;
}

/**
 * Normalise les @ à créer : trim chaque réseau, vide → undefined. Si AUCUN
 * réseau renseigné → undefined (pas d'objet vide stocké). Trivial, sans réplique
 * lib (pas d'A6).
 */
function normalizeHandlesToCreate(
  raw: HandlesToCreate | undefined,
): HandlesToCreate | undefined {
  if (!raw) return undefined;
  const out: HandlesToCreate = {
    tiktok: normHandle(raw.tiktok),
    youtube: normHandle(raw.youtube),
    instagram: normHandle(raw.instagram),
    facebook: normHandle(raw.facebook),
    snapchat: normHandle(raw.snapchat),
  };
  return Object.values(out).some(Boolean) ? out : undefined;
}

/**
 * RECRUE À TRANCHER — enregistre « garder » ou « arrêter » sur la fiche, depuis
 * la carte du Dashboard (cf convex/recruitTrial.ts). `null` efface la décision :
 * c'est le « Annuler » du toast, pour un clic de travers.
 *
 * Un ENREGISTREMENT, rien d'autre (arbitrage du 08/10/2026) : le statut, les
 * missions et la paie ne bougent pas — arrêter quelqu'un reste un geste à part.
 * Même garde que la fiche (`creators.manage` + périmètre du manager).
 */
export const recordTrialDecision = permissionMutation("creators.manage")({
  args: {
    creatorId: v.id("creators"),
    decision: v.union(v.literal("keep"), v.literal("stop"), v.null()),
  },
  handler: async (ctx, { creatorId, decision }) => {
    const creator = await ctx.db.get(creatorId);
    if (!creator || creator.projectId !== ctx.projectId) {
      throw err(ERR.CREATOR_NOT_FOUND, "Créateur introuvable.");
    }
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, creator._id);
    await ctx.db.patch(creator._id, {
      trialDecision:
        decision === null
          ? undefined
          : { decision, decidedAt: Date.now(), decidedBy: ctx.userId },
    });
    // La carte doit disparaître tout de suite, pas au recalcul de la demi-heure.
    await invalidateDashboardCache(ctx, ctx.projectId, "decisions");
  },
});

/**
 * PUBLIER SANS VALIDATION — pose ou retire la confiance, et aligne les missions
 * en cours (cf convex/videoReviewSkip). Gardée par `review.manage` : ne peut
 * renoncer à la Validation que qui a le droit de valider. Partenaires seulement.
 * Partagée par l'interrupteur de la fiche et l'outil MCP `publier_sans_validation`.
 */
export const setSkipVideoReview = permissionMutation("review.manage")({
  args: { creatorId: v.id("creators"), enabled: v.boolean() },
  handler: (ctx, { creatorId, enabled }) =>
    setSkipVideoReviewCore(ctx, creatorId, enabled),
});

export async function setSkipVideoReviewCore(
  ctx: ProjectMutationCtx,
  creatorId: Id<"creators">,
  enabled: boolean,
): Promise<{ moved: number }> {
  const creator = await ctx.db.get(creatorId);
  if (!creator || creator.projectId !== ctx.projectId) {
    throw err(ERR.CREATOR_NOT_FOUND, "Créateur introuvable.");
  }
  await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, creator._id);
  // Retirer reste toujours possible (une fiche passée clippeuse depuis doit
  // pouvoir rendre ses missions) ; seule la POSE est réservée aux partenaires.
  if (enabled && resolveCreatorKind(creator.kind) !== "partner") {
    throw err(
      ERR.VIDEO_REVIEW_SKIP_PARTNER_ONLY,
      `${creator.name} n'est pas un créateur partenaire : la publication sans validation ne s'adresse qu'à eux.`,
      { name: creator.name },
    );
  }
  return appliquerConfianceVideo(ctx, creator, enabled);
}

/**
 * Édition de la fiche — IDENTITÉ ET SUIVI, jamais la rémunération.
 *
 * Les cinq champs d'argent (`paymentMethod`, `paymentDetails`, `bonusPricingId`,
 * `clipRate`, `monthlyRetainer`) ont été SORTIS d'ici : ils vivent dans
 * `updateCreatorPayTerms`, gardée par le bloc `creators.pay_terms`. Avant ce
 * découpage, « pouvoir modifier une fiche » signifiait littéralement « pouvoir
 * changer ce qu'on verse à quelqu'un », et aucune permission ne pouvait séparer
 * les deux — c'est ce qui rendait le rôle manager fictif.
 *
 * ⚠️ NE PAS y ré-ajouter un champ de rémunération « pour la commodité de
 * l'écran ». Deux points d'entrée avec chacun sa garde restent séparables ; un
 * point d'entrée à deux gardes ne l'est plus (cf. convex/functions.ts).
 */
export const updateCreator = permissionMutation("creators.manage")({
  args: {
    id: v.id("creators"),
    name: v.optional(v.string()),
    phone: v.optional(v.string()),
    status: v.optional(CREATOR_STATUSES),
    adminNotes: v.optional(v.string()),
    // LANGUE d'interface — corrigeable SANS régénérer l'invitation. Une valeur
    // « fr » explicite est normalisée en `undefined` (on ne stocke que la
    // divergence) : repasser un créateur en français EFFACE le champ.
    locale: v.optional(v.string()),
    // ─── FUSEAU HORAIRE (IANA) — saisi à la main par l'admin ─────────────────
    // `null` = effacer (la fiche redevient « fuseau à définir » et la déduction
    // depuis le pays des comptes reprend la main). Absent = ne pas toucher.
    // Écrire ici pose TOUJOURS la provenance "admin" : c'est une saisie humaine,
    // pas une confirmation de la créatrice — seule `confirmMyTimezone` peut
    // marquer "confirmed", et faire passer l'une pour l'autre reviendrait à
    // présenter une supposition comme un fait.
    timezone: v.optional(v.union(v.string(), v.null())),
    // Ref du chemin court snytch.co (attribution de conversion). null = retirer.
    refSlug: v.optional(v.union(v.string(), v.null())),
    // @ à créer par réseau (saisie libre admin). Absent = ne pas toucher ;
    // objet (réseaux vides) = effacer.
    handlesToCreate: v.optional(handlesToCreateValidator),
    // ─── APPARIEMENT talent → clippeur (Q3 : 1 talent → 1 clippeur) ──────────
    // Écrit sur la fiche du TALENT. null = désapparier, absent = ne pas toucher.
    // L'ÉCRAN d'appariement est le chantier suivant ; ce write-side est posé ici
    // parce que `assignScriptToRush` en dépend — sans lui la mutation est
    // inassignable et intestable. La cible est vérifiée : elle doit être un
    // CLIPPEUR du même projet, et le champ n'a de sens que sur un talent.
    clipperId: v.optional(v.union(v.id("creators"), v.null())),
    // ─── CHANGEMENT DE POPULATION ────────────────────────────────────────────
    // Corrige une invitation faite avec la mauvaise population. Autorisé
    // UNIQUEMENT sur une fiche VIERGE (cf garde dans le handler) : basculer
    // quelqu'un qui a déjà des comptes changerait leur modèle de chauffe (D3) et
    // donc leur publiabilité, du jour au lendemain et sans geste humain.
    kind: v.optional(
      v.union(v.literal("partner"), v.literal("talent"), v.literal("clipper")),
    ),
  },
  handler: async (ctx, args) => {
    const creator = await ctx.db.get(args.id);
    if (!creator || creator.projectId !== ctx.projectId) {
      throw err(ERR.CREATOR_NOT_FOUND, "Créateur introuvable.");
    }
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, creator._id);
    const patch: Partial<Doc<"creators">> = {};
    if (args.name !== undefined) {
      const name = args.name.trim();
      if (name.length === 0) throw err(ERR.NAME_REQUIRED, "Le nom est requis.");
      patch.name = name;
    }
    // Apparier un talent à un clippeur hors périmètre lui confierait le travail
    // d'une créatrice que ce manager ne gère pas : les DEUX bouts sont à lui.
    if (args.clipperId) {
      await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, args.clipperId);
    }
    if (args.phone !== undefined) patch.phone = args.phone.trim() || undefined;
    if (args.timezone !== undefined) {
      if (args.timezone === null || args.timezone.trim() === "") {
        patch.timezone = undefined;
        patch.timezoneSource = undefined;
      } else {
        const tz = args.timezone.trim();
        if (!isSupportedTimezone(tz)) {
          throw err(ERR.TIMEZONE_UNKNOWN, `Fuseau horaire inconnu : ${tz}. Attendu un identifiant IANA, par exemple America/New_York.`, { tz });
        }
        patch.timezone = tz;
        patch.timezoneSource = "admin";
      }
    }
    if (args.locale !== undefined) {
      // LA LANGUE CHOISIE PAR L'ADMIN S'APPLIQUE À L'ESPACE. À l'activation, la
      // langue de la fiche est recopiée sur le compte (convex/auth.ts), et
      // `users.locale` prime ensuite : changer la fiche seule ne changeait donc
      // PLUS RIEN pour une créatrice déjà inscrite (cas réel : fiche passée en
      // « pt », espace resté en anglais).
      //
      // On n'écrit sur le compte que si la langue SERVIE change. Le formulaire
      // renvoie la langue à chaque « Enregistrer » : sans cette comparaison,
      // corriger un téléphone écraserait la langue que la créatrice s'est
      // choisie elle-même depuis son profil.
      //
      // « fr » est écrit EXPLICITEMENT sur le compte (la fiche, elle, ne stocke
      // que la divergence) : un compte sans langue retomberait sur le cookie
      // NEXT_LOCALE, que /join a posé dans l'ancienne langue.
      const next = localeOrDefault(args.locale);
      const served = localeOrDefault(await resolveCreatorLocale(ctx, creator));
      patch.locale = normalizeCreatorLocale(next);
      if (next !== served && creator.userId) {
        await ctx.db.patch(creator.userId, { locale: next });
      }
    }
    if (args.status !== undefined) patch.status = args.status;
    // ─── ANCRE DE CYCLE D'UN TALENT — la ligne la plus délicate de ce module ──
    // Posée à la PREMIÈRE activation, jamais réécrite.
    //
    // ⚠️ LE GATE SUR LA POPULATION N'EST PAS UN CONFORT. Sans lui, un PARTENAIRE
    // activé recevrait une ancre antérieure à son premier post : `cycleIndexOf`
    // recalerait TOUS ses cycles, y compris ceux déjà payés, et des euros
    // changeraient de cycle sans qu'aucun humain n'ait rien fait. Une spec le
    // vérifie avec un partenaire réel.
    //
    // Le patch lui-même vient de `creatorActivationPatch` : c'est le MÊME geste
    // que l'activation automatique déclenchée par la validation d'un compte
    // (cf convex/creatorActivation.ts). Deux copies de cette règle, et l'une des
    // deux portes d'activation finirait par oublier l'ancre.
    if (args.status === "active") {
      Object.assign(patch, creatorActivationPatch(creator, Date.now()));
    }
    // FIN DE PAIE — le pendant de l'ancre de début. Quitter `active` arrête les
    // mois dus (celui de la sortie est dû en entier) ; revenir efface la borne.
    //
    // Sans elle, un talent arrêté continuerait d'accumuler un forfait tous les
    // mois, indéfiniment : rien ne planterait, le total dû grossirait tout seul,
    // et on le découvrirait au virement.
    //
    // Elle vit ICI et pas dans `creatorActivationPatch` : ce patch dit ce que
    // l'ACTIVATION écrit, et il est partagé avec l'automatisme qui active sur
    // validation d'un compte — lequel ne désactive jamais personne.
    if (
      args.status !== undefined &&
      resolveCreatorKind(creator.kind) === "talent"
    ) {
      if (args.status === "active") {
        patch.payEndAt = undefined;
      } else if (creator.payStartAt !== undefined) {
        // Figée à la PREMIÈRE sortie : repasser de `paused` à `churned` ne
        // déplace pas la borne, donc n'ajoute pas de mois.
        if (creator.payEndAt === undefined) patch.payEndAt = Date.now();
      }
    }
    if (args.adminNotes !== undefined) {
      patch.adminNotes = args.adminNotes.trim() || undefined;
    }
    if (args.refSlug !== undefined) {
      // Une ref appartient à UNE personne. Sans ce contrôle, deux fiches avec
      // la même ref affichaient toutes deux les mêmes chiffres et le total ne
      // le montrait pas (il somme les refs, pas les fiches) : rien n'aurait
      // signalé l'erreur. Couvre aussi le croisement avec une ref d'influenceuse.
      await assertRefSlugFree(ctx, ctx.projectId, args.refSlug, args.id);
      // Normalisée à l'écriture (minuscules, sans « / » ni « @ ») ; null ET
      // saisie blanche retirent la ref — la créatrice repasse « pas de ref
      // configurée » dans la section conversion, jamais à zéro.
      patch.refSlug =
        args.refSlug === null
          ? undefined
          : (normalizeRef(args.refSlug) ?? undefined);
    }
    if (args.handlesToCreate !== undefined) {
      patch.handlesToCreate = normalizeHandlesToCreate(args.handlesToCreate);
    }
    // ─── BASCULE DE POPULATION — trois effets, pas un menu déroulant ─────────
    if (
      args.kind !== undefined &&
      args.kind !== resolveCreatorKind(creator.kind)
    ) {
      const cible = args.kind;
      // 1. GARDE — fiche vierge seulement. Le refus NOMME ce qui bloque : sans
      //    ça l'admin ne sait ni pourquoi ni quoi défaire.
      const impact = await creatorDeletionImpact(ctx, creator);
      const bloquants: string[] = [];
      if (impact.comptes > 0) bloquants.push(`${impact.comptes} compte(s)`);
      if (impact.publications > 0) {
        bloquants.push(`${impact.publications} publication(s)`);
      }
      if (impact.payments > 0) {
        bloquants.push(`${impact.payments} ligne(s) de paiement`);
      }
      if (bloquants.length > 0) {
        throw err(
          ERR.POPULATION_LOCKED,
          `Impossible de changer la population de ${creator.name} : ${bloquants.join(", ")} y sont rattaché(e)s. ` +
            "Un créateur qui a déjà travaillé garde sa population — crée une nouvelle fiche si besoin.",
          {
            name: creator.name,
            comptes: impact.comptes,
            publications: impact.publications,
            payments: impact.payments,
          },
        );
      }
      patch.kind = cible === "partner" ? undefined : cible;

      // 2. LE PORTAIL — le littéral de membership DÉRIVE de la fiche au signup ;
      //    sans cette mise à jour, la personne resterait renvoyée vers l'ancien
      //    portail et serait rejetée du nouveau (les gardes exigent l'accord
      //    entre membership et `kind`). La bascule serait cosmétique et enfermante.
      if (creator.userId) {
        const membership = await ctx.db
          .query("memberships")
          .withIndex("by_user_project", (q) =>
            q.eq("userId", creator.userId!).eq("projectId", ctx.projectId),
          )
          .first();
        if (membership) {
          // ⚠️ `withPortalRole` et non `{ roles: [nouveauPortail] }` : une
          // créatrice-manager qui change de population garde son rôle manager.
          // Écrite en remplacement complet, cette ligne le lui retirerait en
          // silence — elle perdrait l'app interne sans que personne l'ait
          // demandé, et aucun écran ne le dirait.
          await ctx.db.patch(membership._id, {
            roles: withPortalRole(rolesOf(membership), roleForKind(cible)),
            role: undefined,
          });
        }
      }

      // 3. LES BORNES DE PAIE. `payStartAt` se pose à l'activation d'un TALENT ;
      //    quelqu'un déjà actif basculé en talent ne l'aurait jamais eue — il
      //    ne devrait alors aucun mois.
      const statutCible = args.status ?? creator.status;
      if (
        cible === "talent" &&
        statutCible === "active" &&
        creator.payStartAt === undefined
      ) {
        patch.payStartAt = Date.now();
      }
      // Quitter la population talent retire les DEUX bornes : la fiche est
      // vierge par construction (garde ci-dessus), rien ne s'y appuie.
      if (cible !== "talent") {
        patch.payStartAt = undefined;
        patch.payEndAt = undefined;
      }
    }

    if (args.clipperId !== undefined) {
      if (args.clipperId === null) {
        patch.clipperId = undefined;
      } else {
        // La fiche éditée doit être un TALENT : apparier un partenaire ou un
        // clippeur à un clippeur n'a aucun sens et laisserait un champ mort que
        // personne ne relirait.
        if (resolveCreatorKind(creator.kind) !== "talent") {
          throw err(ERR.ONLY_TALENT_PAIRS, "Seul un talent peut être apparié à un clippeur.");
        }
        const clipper = await ctx.db.get(args.clipperId);
        if (!clipper || clipper.projectId !== ctx.projectId) {
          throw err(ERR.CLIPPER_NOT_IN_PROJECT, "Clippeur introuvable dans le projet.");
        }
        if (resolveCreatorKind(clipper.kind) !== "clipper") {
          throw err(ERR.NOT_A_CLIPPER, `${clipper.name} n'est pas un clippeur : impossible de lui rattacher un talent.`, { name: clipper.name });
        }
        patch.clipperId = args.clipperId;
      }
    }
    await ctx.db.patch(args.id, patch);
  },
});

// ─── RÉMUNÉRATION D'UNE CRÉATRICE — bloc `creators.pay_terms` ───────────────
//
// Les cinq champs d'argent de la fiche, extraits de `getCreator`/`updateCreator`
// pour qu'un droit puisse les couvrir SEULS. C'est ce découpage qui fait exister
// la frontière : un manager peut désormais gérer une créatrice sans voir son RIB
// ni pouvoir changer son tarif.
//
// PREMIÈRES vraies `permissionQuery`/`permissionMutation` du dépôt, au-delà des
// sondes ; depuis l'étape 5 toutes les fonctions d'administration sont gardées par bloc
// jusqu'à l'étape 4.

/**
 * Les conditions de rémunération d'UNE créatrice. `null` si la fiche est
 * introuvable ou hors projet — même contrat que `getCreator`.
 *
 * Sert la fiche admin, qui fait donc DEUX lectures : l'identité par `getCreator`,
 * l'argent par celle-ci. C'est le prix du découpage, et il est assumé : une seule
 * query ne peut pas porter deux droits sans devenir insécable.
 */
export const getCreatorPayTerms = permissionQuery("creators.pay_terms")({
  args: { id: v.id("creators") },
  handler: async (ctx, { id }) => {
    const creator = await ctx.db.get(id);
    if (!creator || creator.projectId !== ctx.projectId) return null;
    // Les coordonnées de paiement d'une créatrice hors périmètre ne sortent pas.
    const scope = await creatorScopeFor(ctx, ctx.userId, ctx.projectId);
    if (!isInCreatorScope(scope, id)) return null;
    return {
      paymentMethod: creator.paymentMethod ?? null,
      paymentDetails: creator.paymentDetails ?? null,
      bonusPricingId: creator.bonusPricingId ?? null,
      clipRate: creator.clipRate ?? null,
      monthlyRetainer: creator.monthlyRetainer ?? null,
    };
  },
});

/**
 * Écriture des mêmes cinq champs. Contrat de chaque champ INCHANGÉ par rapport à
 * `updateCreator` : absent = ne pas toucher, `null` = retirer. Un tarif absent et
 * un tarif nul ne veulent pas dire la même chose — sans tarif, aucune ligne de
 * paie n'est créée du tout.
 *
 * Les validations déménagent AVEC les champs (pricing du projet, tarif ≥ 0), et
 * la matérialisation des paliers de bonus aussi : changer la grille doit toujours
 * refléter immédiatement les paliers déjà atteints, sinon l'écran de progression
 * ment jusqu'au prochain cumul.
 */
export const updateCreatorPayTerms = permissionMutation("creators.pay_terms")({
  args: {
    id: v.id("creators"),
    paymentMethod: v.optional(PAYMENT_METHODS),
    paymentDetails: v.optional(v.string()),
    bonusPricingId: v.optional(v.union(v.id("pricings"), v.null())),
    clipRate: v.optional(v.union(v.number(), v.null())),
    monthlyRetainer: v.optional(v.union(v.number(), v.null())),
  },
  handler: async (ctx, args) => {
    const creator = await ctx.db.get(args.id);
    if (!creator || creator.projectId !== ctx.projectId) {
      throw err(ERR.CREATOR_NOT_FOUND, "Créateur introuvable.");
    }
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, creator._id);
    const patch: Partial<Doc<"creators">> = {};
    if (args.bonusPricingId !== undefined) {
      if (args.bonusPricingId === null) {
        patch.bonusPricingId = undefined;
      } else {
        const pricing = await ctx.db.get(args.bonusPricingId);
        if (!pricing || pricing.projectId !== ctx.projectId) {
          throw err(ERR.BONUS_PRICING_NOT_FOUND, "Pricing de bonus introuvable dans le projet.");
        }
        // Les paliers paient dans la devise de la grille : elle doit être
        // celle de la créatrice (ou sa fiche vierge, qui la prend).
        const project = await ctx.db.get(ctx.projectId);
        if (project && pricing._id !== creator.bonusPricingId) {
          await ensureCreatorPayCurrency(
            ctx,
            creator,
            project,
            pricingPayCurrency(pricing, project),
          );
        }
        patch.bonusPricingId = args.bonusPricingId;
      }
    }
    for (const champ of ["clipRate", "monthlyRetainer"] as const) {
      const valeur = args[champ];
      if (valeur === undefined) continue;
      if (valeur !== null && (!Number.isFinite(valeur) || valeur < 0)) {
        throw err(ERR.RATE_INVALID, "Le tarif doit être un nombre ≥ 0.");
      }
      patch[champ] = valeur === null ? undefined : valeur;
    }
    if (args.paymentMethod !== undefined) patch.paymentMethod = args.paymentMethod;
    if (args.paymentDetails !== undefined) {
      patch.paymentDetails = args.paymentDetails.trim() || undefined;
    }
    await ctx.db.patch(args.id, patch);
    // Changer la grille de bonus → matérialise immédiatement les paliers déjà
    // atteints par le cumul (idempotent).
    if (args.bonusPricingId !== undefined) {
      await syncBonusUnlocks(ctx, ctx.projectId, args.id);
    }
  },
});

// ─── Suppression d'un créateur (hard-delete + cascade, historique conservé) ──

/**
 * Compteurs de ce que deleteCreator SUPPRIMERA vs CONSERVERA. Lecture seule,
 * partagé par la query de prévisualisation (UI de confirmation) et la mutation
 * (résumé de succès). `publications` = posts sur les handles de compte du
 * créateur (publications n'ont pas de creatorId direct ; le handle est le seul
 * lien — scan projet, action admin ponctuelle, hors chemin chaud).
 */
async function creatorDeletionImpact(
  ctx: QueryCtx,
  creator: Doc<"creators">,
): Promise<{
  comptes: number;
  deletableAssignments: number;
  keptAssignments: number;
  payments: number;
  publications: number;
  contracts: number;
}> {
  const projectId = creator.projectId;
  const comptes = await ctx.db
    .query("comptes")
    .withIndex("by_project_creator", (q) =>
      q.eq("projectId", projectId).eq("creatorId", creator._id),
    )
    .collect();
  const handles = new Set(comptes.map((c) => c.handle));
  const assignments = await ctx.db
    .query("assignments")
    .withIndex("by_creator", (q) => q.eq("creatorId", creator._id))
    .collect();
  let deletableAssignments = 0;
  for (const a of assignments) {
    if (DELETABLE_STATUSES.has(a.status)) deletableAssignments++;
  }
  const payments = await ctx.db
    .query("payments")
    .withIndex("by_creator", (q) => q.eq("creatorId", creator._id))
    .collect();
  let publications = 0;
  if (handles.size > 0) {
    const pubs = await ctx.db
      .query("publications")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .collect();
    publications = pubs.filter((p) => handles.has(p.compte)).length;
  }
  // Les contrats PDF partent avec la fiche : le blob n'est référencé par rien
  // d'autre, et un contrat sans signataire ne se rattache à personne.
  const contracts = await ctx.db
    .query("creatorContracts")
    .withIndex("by_creator", (q) => q.eq("creatorId", creator._id))
    .collect();
  return {
    comptes: comptes.length,
    deletableAssignments,
    keptAssignments: assignments.length - deletableAssignments,
    payments: payments.length,
    publications,
    contracts: contracts.length,
  };
}

/**
 * Prévisualisation pour la confirmation de suppression : nom exact (saisie de
 * confirmation) + compteurs supprimé/conservé. null si introuvable / hors projet.
 */
export const getCreatorDeletionImpact = permissionQuery("creators.delete")({
  args: { id: v.id("creators") },
  handler: async (ctx, { id }) => {
    const creator = await ctx.db.get(id);
    if (!creator || creator.projectId !== ctx.projectId) return null;
    const scope = await creatorScopeFor(ctx, ctx.userId, ctx.projectId);
    if (!isInCreatorScope(scope, id)) return null;
    const impact = await creatorDeletionImpact(ctx, creator);
    return { name: creator.name, ...impact };
  },
});

/**
 * HARD-DELETE d'un créateur (Approche C) — opération la plus destructrice de
 * l'app. Scopé projet, admin only, idempotent (déjà supprimé / hors projet →
 * `alreadyGone`).
 *
 * SUPPRIMÉ (opérationnel, sans valeur historique) :
 *   - comptes du créateur (bio + warmup embarqués dans la row) ;
 *   - assignments NON publiés/payés (DELETABLE_STATUSES) → purge vidéo orpheline
 *     (Convex + Stream, best-effort) + suppression de la row, ce qui LIBÈRE le
 *     comboKey (réassignable) ;
 *   - invitations (tokens one-shot) ;
 *   - contrats PDF (row + blob storage) ;
 *   - membership creator du projet (révoque l'accès portail) ;
 *   - le compte user partagé + ses reset tokens + son login Convex Auth
 *     (deleteAuthDataOfUser — sinon l'email reste pris et une réinvitation
 *     échoue) UNIQUEMENT s'il devient orphelin (aucun autre membership ni
 *     fiche) → ne casse pas un créateur multi-projets ni un admin.
 *
 * CONSERVÉ (historique), avec le nom FIGÉ en dénormalisation (creatorNameSnapshot,
 * le creatorId reste comme référence morte mais utile au regroupement) :
 *   - publications (liées par handle de compte, conservent leur handle string) ;
 *   - paiements / line items (le breakdown live des paiements non soldés reste
 *     correct : il recompute depuis les assignments published/paid + bonusUnlocks
 *     CONSERVÉS, jamais depuis la fiche créateur) ;
 *   - assignments published/paid/validated + bonusUnlocks (financier).
 *
 * MAIS ce qui n'était pas encore PAYÉ ne le sera plus : les posts des vidéos
 * conservées hors cycle payé passent en non rémunéré (unpayPostsOfDeletedCreator),
 * puis les paliers sont resynchronisés. Sans ça, Analytics comptait leur coût,
 * la Rentabilité l'oubliait et Paiements affichait 0 $ — trois lectures du même
 * argent, qui n'a jamais été versé.
 *
 * Les vidéos envoyées des missions supprimées ne sont PAS effacées : elles
 * partent en archive 30 jours (archiveAndDeleteAssignment, idiome
 * deleteAssignment), récupérables, puis purgées par le cron.
 */
export const deleteCreator = permissionMutation("creators.delete")({
  args: { id: v.id("creators") },
  handler: async (ctx, { id }) => {
    const creator = await ctx.db.get(id);
    if (!creator || creator.projectId !== ctx.projectId) {
      return { ok: true as const, alreadyGone: true as const };
    }
    // Refus EXPLICITE, jamais `alreadyGone` : répondre « déjà supprimée » sur une
    // fiche bien vivante mentirait sur l'opération la plus destructrice de l'app.
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, creator._id);
    return hardDeleteCreatorFiche(ctx, creator, ctx.userId);
  },
});


/**
 * Le cœur de `deleteCreator`, sans ses contrôles d'accès : la cascade décrite
 * au-dessus de la mutation, pour UNE fiche déjà lue.
 *
 * Deux appelants : l'équipe (`deleteCreator`, après permission et périmètre) et
 * la créatrice qui ferme son compte (convex/accountDeletion.ts, une fois tout ce
 * qu'on lui doit versé). `actorUserId` signe les posts sortis de la paie : la
 * personne de l'équipe, ou la créatrice elle-même quand c'est elle qui a demandé.
 */
export async function hardDeleteCreatorFiche(
  ctx: MutationCtx,
  creator: Doc<"creators">,
  actorUserId: Id<"users">,
) {
  const id = creator._id;
  const name = creator.name;
  const projectId = creator.projectId;
  // La vidéo archivée est signée par celle ou celui qui supprime.
  const actorCtx = { ...ctx, userId: actorUserId };

  // Handles de compte AVANT suppression → compte les publications conservées.
  const comptes = await ctx.db
    .query("comptes")
    .withIndex("by_project_creator", (q) =>
      q.eq("projectId", projectId).eq("creatorId", id),
    )
    .collect();
  const handles = new Set(comptes.map((c) => c.handle));
  let keptPublications = 0;
  if (handles.size > 0) {
    const pubs = await ctx.db
      .query("publications")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .collect();
    keptPublications = pubs.filter((p) => handles.has(p.compte)).length;
  }

  // 1. Figer le nom sur les paiements CONSERVÉS (tous).
  const payments = await ctx.db
    .query("payments")
    .withIndex("by_creator", (q) => q.eq("creatorId", id))
    .collect();
  for (const p of payments) {
    await ctx.db.patch(p._id, { creatorNameSnapshot: name });
  }

  // 2. Assignments : supprimer les opérationnels (combo libéré + purge vidéo),
  //    figer le nom sur les conservés (published/paid/validated).
  const assignments = await ctx.db
    .query("assignments")
    .withIndex("by_creator", (q) => q.eq("creatorId", id))
    .collect();
  let deletedAssignments = 0;
  let freedCombos = 0;
  let keptAssignments = 0;
  let unpaidPosts = 0;
  for (const a of assignments) {
    if (DELETABLE_STATUSES.has(a.status)) {
      if (a.comboKey !== undefined) freedCombos++;
      await archiveAndDeleteAssignment(actorCtx, a);
      deletedAssignments++;
    } else {
      await ctx.db.patch(a._id, { creatorNameSnapshot: name });
      keptAssignments++;
      // Ce qui n'est pas encore payé ne le sera plus : ses posts sortent de la
      // paie (cf unpayPostsOfDeletedCreator). Un cycle déjà PAYÉ garde tout.
      if (!assignmentCycleIsPaid(creator.firstPostAt, a, payments)) {
        unpaidPosts += await unpayPostsOfDeletedCreator(ctx, a, actorUserId);
      }
    }
  }
  // Le cumul payable vient de baisser : les paliers qu'il ne tient plus sont
  // révoqués TANT QUE la fiche existe (le resync la relit, cf syncBonusUnlocks).
  if (unpaidPosts > 0) await syncBonusUnlocks(ctx, projectId, id);

  // 3. Supprimer les comptes (opérationnels). Les publications gardent leur
  //    handle (string) → restent lisibles sans la row compte. La photo de
  //    profil recopiée part avec : plus aucun écran ne la désignerait.
  for (const c of comptes) {
    await purgeCompteAvatar(ctx, c);
    await ctx.db.delete(c._id);
  }

  // 4. Supprimer les invitations (tokens one-shot, sans valeur historique).
  const invitations = await ctx.db
    .query("invitations")
    .withIndex("by_creator", (q) => q.eq("creatorId", id))
    .collect();
  for (const inv of invitations) {
    await ctx.db.delete(inv._id);
  }

  // 4bis. Contrats : row ET blob. Sans cette purge, le PDF resterait dans le
  //       storage sans plus aucune row pour le désigner — introuvable, et
  //       pourtant toujours là.
  const contracts = await ctx.db
    .query("creatorContracts")
    .withIndex("by_creator", (q) => q.eq("creatorId", id))
    .collect();
  for (const c of contracts) {
    await ctx.db.delete(c._id);
    await ctx.storage.delete(c.storageId);
  }

  // 4ter. Mode tournage : ses fichiers figés (row ET blob). Les liens BLUSH,
  //       eux, s'arrêtent dans BLUSH.
  await supprimerTournages(
    ctx,
    await ctx.db
      .query("scenarioTournages")
      .withIndex("by_creator_scenario", (q) => q.eq("creatorId", id))
      .collect(),
  );

  // 5. Révoquer l'accès : supprimer le membership creator de CE projet. Le
  //    compte user partagé n'est supprimé que s'il devient totalement orphelin.
  const userId = creator.userId;
  if (userId) {
    const memberships = await ctx.db
      .query("memberships")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    const remaining: typeof memberships = [];
    for (const m of memberships) {
      if (m.projectId !== projectId || !hasRole(m, "creator")) {
        remaining.push(m);
        continue;
      }
      // Le membership peut porter D'AUTRES rôles (une créatrice-manager) :
      // on retire SON rôle de portail, on ne supprime la ligne que s'il ne
      // reste rien. Supprimer d'office rendrait le retrait d'une fiche
      // créatrice équivalent à un renvoi de l'équipe.
      const restants = withPortalRole(rolesOf(m), null);
      if (restants.length === 0) {
        await ctx.db.delete(m._id);
      } else {
        await ctx.db.patch(m._id, { roles: restants, role: undefined });
        remaining.push(m);
      }
    }
    const otherFiches = await ctx.db
      .query("creators")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    const hasOtherFiche = otherFiches.some((f) => f._id !== id);
    if (remaining.length === 0 && !hasOtherFiche) {
      const resets = await ctx.db
        .query("passwordResetTokens")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .collect();
      for (const r of resets) await ctx.db.delete(r._id);
      await deleteAuthDataOfUser(ctx, userId);
      await ctx.db.delete(userId);
    }
  }

  // 5 bis. Retirer la fiche des PÉRIMÈTRES des managers du projet. Sinon l'id
  //    reste dans leur liste, invisible à l'écran (plus de fiche à afficher),
  //    et fait refuser le prochain enregistrement de cette liste. Le taux de
  //    CPM (`managerCpms`), lui, est CONSERVÉ : les vidéos gardées de cette
  //    créatrice ont déjà rapporté au manager, l'historique ne doit pas fondre.
  const projectMemberships = await ctx.db
    .query("memberships")
    .withIndex("by_project", (q) => q.eq("projectId", projectId))
    .collect();
  for (const m of projectMemberships) {
    if (m.creatorScope?.includes(id)) {
      await ctx.db.patch(m._id, {
        creatorScope: m.creatorScope.filter((c) => c !== id),
      });
    }
  }

  // 6. Supprimer la fiche créateur (hard-delete), et son activité tenue.
  await oublierActivite(ctx, projectId, id);
  await ctx.db.delete(id);

  return {
    ok: true as const,
    alreadyGone: false as const,
    name,
    deleted: {
      comptes: comptes.length,
      assignments: deletedAssignments,
      invitations: invitations.length,
      contracts: contracts.length,
      freedCombos,
    },
    kept: {
      publications: keptPublications,
      // Posts de ces publications sortis de la paie (cycle non payé).
      unpaidPosts,
      payments: payments.length,
      assignments: keptAssignments,
    },
  };
}

// ─── Public (pré-session) ────────────────────────────────────────────────────

/**
 * Aperçu d'une invitation par token, pour la page /join. Retour discriminé
 * SANS LEAK : tout token absent / utilisé / expiré / créateur non-"invited"
 * renvoie le MÊME `{ status: "invalid" }` (on ne révèle jamais qu'un token a
 * existé). Cas valide : email pré-rempli + nom + projet pour un formulaire
 * accueillant.
 */
export const getInvitationPreview = publicQuery({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const inv = await ctx.db
      .query("invitations")
      .withIndex("by_token", (q) => q.eq("token", token))
      .first();
    if (!inv || inv.usedAt !== undefined || inv.expiresAt < Date.now()) {
      return { status: "invalid" as const };
    }
    const creator = await ctx.db.get(inv.creatorId);
    if (!creator || creator.status !== "invited") {
      return { status: "invalid" as const };
    }
    const project = await ctx.db.get(inv.projectId);
    return {
      status: "valid" as const,
      // LANGUE choisie par l'admin à l'invitation. Exposée ici parce que c'est
      // le SEUL moment où /join peut la connaître : le créateur arrive sans
      // session (rien à lire côté users) et sans cookie (premier passage sur le
      // domaine). Sans elle, il clique un e-mail en anglais et atterrit sur un
      // écran français — `Accept-Language` peut le sauver par chance, jamais par
      // choix de l'admin.
      //
      // Aucune fuite ajoutée : le token garde déjà toute cette lecture, et c'est
      // une valeur POSÉE PAR L'ADMIN, pas une donnée personnelle du créateur.
      // `null` = défaut, la page ne pose alors aucun cookie.
      locale: creator.locale ?? null,
      email: inv.email,
      name: creator.name,
      projectName: project?.name ?? null,
    };
  },
});

// ─── Routage par rôle ────────────────────────────────────────────────────────

/**
 * Portail de l'utilisateur courant — base du routage par rôle :
 *   - superadmin OU au moins un membership d'ÉQUIPE ("admin" ou "manager") →
 *     ce rôle + slug du projet d'équipe par défaut (cible de redirection depuis
 *     / et les portails).
 *   - sinon, au moins un membership de PORTAIL → ce rôle ("creator" partenaire,
 *     "talent" ou "clipper") + nom de la fiche (pour l'accueil du portail).
 *     L'ÉQUIPE PRIME (un humain admin+créateur va sur l'app interne) ; entre
 *     rôles de portail, le PREMIER trouvé dans l'ordre creator → talent →
 *     clipper gagne : un même humain n'est pas censé cumuler deux populations,
 *     et si ça arrive, mieux vaut un choix déterministe qu'un écran vide.
 *   - sinon → role "none".
 *
 * ── DEUX DÉFAUTS CORRIGÉS ICI, TOUS DEUX ANTÉRIEURS AU CUMUL DE RÔLES ────────
 *
 * 1. « MANAGER » N'ÉTAIT NI L'UN NI L'AUTRE. La condition d'équipe testait
 *    `role === "admin"` strictement, et `manager` n'est pas un rôle de portail :
 *    un manager tombait donc dans le `role: "none"` final, c'est-à-dire sur
 *    l'écran « aucun espace ». Le rôle existait depuis #154 et n'a jamais été
 *    exercé en production (0 manager en base au 2026-09-05) — le défaut était
 *    armé, pas déclenché. Il se serait déclenché sur le PREMIER manager.
 *
 * 2. LE SLUG D'ATTERRISSAGE SE CHOISISSAIT PARMI **TOUS** LES MEMBERSHIPS.
 *    Le `reduce` prenait le plus récent sans regarder son rôle. Un admin du
 *    projet A qui devient créateur du projet B (chemin `addCreatorToProject`,
 *    qui existe et est utilisé) atterrissait donc sur `/admin/B/dashboard`, où
 *    `ProjectProvider` voit un rôle de portail et le renvoie sur `/app` : il ne
 *    revoyait JAMAIS son app interne. Le slug se choisit désormais parmi les
 *    seuls memberships qui OUVRENT l'app interne.
 *    ⚠️ Ne pas « simplifier » en reprenant tous les memberships : le cumul
 *    équipe + portail devient la norme (promotion interne), donc ce cas cesse
 *    d'être théorique.
 *
 * La FORME du retour est volontairement UNIQUE pour les trois portails (mêmes
 * champs projectId/payoutDay/accentColor) : un objet discriminé par rôle
 * obligerait chaque appelant front à narrower avant de lire `projectId`, pour
 * zéro gain — la donnée est la même, seul le portail cible change.
 *
 * Le rôle d'équipe est rendu TEL QUEL ("admin" ou "manager"), jamais aplati en
 * "admin" : le client s'en sert pour router (via `isTeamRole`), et lui répondre
 * « admin » pour un manager serait une donnée fausse dans le seul but d'éviter
 * un littéral de plus. Ce qu'un manager peut FAIRE reste décidé par les blocs,
 * requête par requête.
 */
export const getMyPortal = authedQuery({
  args: {},
  handler: async (ctx) => {
    const user = await ctx.db.get(ctx.userId);
    const memberships = await ctx.db
      .query("memberships")
      .withIndex("by_user", (q) => q.eq("userId", ctx.userId))
      .collect();
    const isSuperadmin = user?.role === "superadmin";
    // TOUS les rôles de la personne, tous projets confondus, filtrés par la
    // liste fermée. Sert au CLIENT à savoir quels espaces lui sont légitimes —
    // c'est ce qui empêche les gardes de portail de renvoyer chez elle une
    // créatrice-manager qui ouvre /app. Ce n'est PAS une barrière : chaque
    // fonction revérifie côté serveur, membership par membership.
    const tous = new Set<MembershipRole>();
    for (const m of memberships) for (const r of rolesOf(m)) tous.add(r);
    const roles = MEMBERSHIP_ROLES.filter((r) => tous.has(r));

    // Ordre significatif (TEAM_ROLES) : admin avant manager — même priorité que
    // la cascade de requirePermission pour une personne qui cumulerait les deux
    // sur deux projets.
    const teamRole = TEAM_ROLES.find((r) => tous.has(r));
    const portalRole = PORTAL_ROLES.find((r) => tous.has(r));

    // ── LE CONTEXTE DU PORTAIL, calculé DÈS QU'ELLE EN A UN ──────────────────
    // Et non plus seulement quand le portail est son espace PRINCIPAL. Une
    // créatrice-manager atterrit côté équipe (l'équipe prime), mais /app doit
    // pouvoir se rendre pour elle : sans ces champs, son shell créatrice n'a ni
    // projectId ni accent et reste bloqué sur son écran d'attente.
    let creatorName: string | null = null;
    let projectId: Id<"projects"> | null = null;
    let payoutDay: number | null = null;
    let accentColor: string | null = null;
    if (portalRole !== undefined) {
      // Résolution INCHANGÉE (`.first()` par userId) : le partenaire multi-projets
      // continue de passer par getMyCreatorProjects pour la liste ; ici on ne sert
      // que le nom d'accueil + le projet par défaut du portail.
      const creator = await ctx.db
        .query("creators")
        .withIndex("by_user", (q) => q.eq("userId", ctx.userId))
        .first();
      creatorName = creator?.name ?? null;
      // P5 — projectId du créateur : le portail le passe aux creator/talent/
      // clipperQuery (qui exigent projectId, hors ProjectProvider).
      projectId = creator?.projectId ?? null;
      if (creator?.projectId) {
        const project = await ctx.db.get(creator.projectId);
        // P9 — payoutDay : le portail affiche la prochaine date de paie.
        payoutDay = project?.payoutDay ?? null;
        // P10 branding — accentColor injecté dans --primary (#FF5200 sinon).
        accentColor = project?.accentColor ?? null;
      }
    }

    if (isSuperadmin || teamRole !== undefined) {
      let slug: string | null = null;
      // Le plus récent parmi les memberships D'ÉQUIPE (cf défaut 2 ci-dessus) :
      // un membership de portail ne désigne pas un projet où l'on administre.
      const teamMemberships = memberships.filter(
        (m) => teamRoleOf(m) !== null,
      );
      if (teamMemberships.length > 0) {
        const latest = teamMemberships.reduce((a, b) =>
          b._creationTime > a._creationTime ? b : a,
        );
        const project = await ctx.db.get(latest.projectId);
        if (project) slug = project.slug;
      }
      if (slug === null) {
        const repackit = await getProjectBySlug(ctx, REPACKIT_SLUG);
        slug = repackit?.slug ?? null;
      }
      // Un superadmin est TOUJOURS annoncé "admin", même s'il se trouve manager
      // quelque part : son accès est implicite et total (cf requireProjectAdmin
      // / requirePermission, qui le laissent passer avant toute autre lecture).
      // L'annoncer "manager" décrirait un pouvoir plus petit que le sien.
      const role: TeamRole = isSuperadmin ? "admin" : (teamRole ?? "admin");
      return {
        role,
        roles,
        slug,
        creatorName,
        projectId,
        payoutDay,
        accentColor,
      };
    }

    if (portalRole !== undefined) {
      return {
        role: portalRole,
        roles,
        slug: null,
        creatorName,
        projectId,
        payoutDay,
        accentColor,
      };
    }

    return {
      role: "none" as const,
      roles,
      slug: null,
      creatorName: null,
      projectId: null,
      payoutDay: null,
      accentColor: null,
    };
  },
});

// ─── Portail créateur — profil (P9, isolé par ctx.creatorId) ─────────────────

/** Profil de paiement du créateur courant (SES données uniquement). */
async function profileFor(ctx: QueryCtx, creatorId: Id<"creators">) {
  const c = await ctx.db.get(creatorId);
  if (!c) return null;
  return {
    name: c.name,
    email: c.email,
    phone: c.phone ?? null,
    paymentMethod: c.paymentMethod ?? null,
    paymentDetails: c.paymentDetails ?? null,
    // @ à créer par réseau (consigne onboarding). null = aucun.
    handlesToCreate: c.handlesToCreate ?? null,
  };
}

export const getMyProfile = creatorQuery({
  args: {},
  handler: async (ctx) => profileFor(ctx, ctx.creatorId),
});

/**
 * FUSEAU de la créatrice connectée + provenance — lecture.
 *
 * Sert l'invite d'onboarding : « tu es bien à New York ? ». L'écran compare
 * cette valeur à `Intl.DateTimeFormat().resolvedOptions().timeZone` (le fuseau
 * réel de son navigateur) et propose de confirmer ou de corriger.
 */
export const getCreatorTimezone = permissionQuery("creators.read")({
  args: { id: v.id("creators") },
  handler: async (ctx, { id }) => {
    const creator = await ctx.db.get(id);
    if (!creator || creator.projectId !== ctx.projectId) {
      throw err(ERR.CREATOR_NOT_IN_PROJECT, "Créateur introuvable dans le projet.");
    }
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, creator._id);
    return creatorZone(ctx, id);
  },
});

export const getMyTimezone = creatorQuery({
  args: {},
  handler: async (ctx) => creatorZone(ctx, ctx.creatorId),
});

/**
 * La créatrice CONFIRME son fuseau — la seule source de provenance "confirmed".
 *
 * Pré-rempli depuis son navigateur puis validé par elle : c'est le seul chemin
 * qui produit un FAIT plutôt qu'une supposition. L'admin, lui, ne peut poser que
 * "admin" (cf updateCreator) et la déduction depuis le pays que "inferred".
 *
 * Idempotent : reconfirmer le même fuseau ne fait rien de plus. Une créatrice
 * qui déménage rappelle simplement cette mutation.
 */
export const confirmMyTimezone = creatorMutation({
  args: { timezone: v.string() },
  handler: async (ctx, { timezone }) => {
    const tz = timezone.trim();
    if (!isSupportedTimezone(tz)) {
      throw err(
        ERR.TIMEZONE_UNKNOWN,
        `Fuseau horaire inconnu : ${timezone}. Attendu un identifiant IANA, par exemple America/New_York.`,
        { tz: timezone },
      );
    }
    await ctx.db.patch(ctx.creatorId, {
      timezone: tz,
      timezoneSource: "confirmed",
    });
    // Même forme que `getMyTimezone` / `getCreatorTimezone` : un appelant qui
    // compare les deux ne doit pas avoir à connaître deux contrats.
    return { timezone: tz, source: "confirmed" as const, stored: true };
  },
});

/** ADMIN view-as — profil (lecture) du créateur ciblé. Scopé projet + superadmin. */
export const getProfileAsAdmin = adminViewAsQuery({
  args: {},
  handler: async (ctx) => profileFor(ctx, ctx.creatorId),
});

/**
 * Le créateur édite SON profil de paiement (téléphone + méthode + coordonnées).
 * Filtré serveur : patch sur ctx.creatorId (résolu par requireCreator) → un
 * créateur ne peut écrire que sa propre fiche. name/email restent gérés admin
 * (identité). Ces champs sont les MÊMES colonnes que la fiche admin (P4) →
 * visibles côté admin sans duplication.
 */
export const updateMyProfile = creatorMutation({
  args: {
    phone: v.optional(v.string()),
    paymentMethod: v.optional(PAYMENT_METHODS),
    paymentDetails: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const patch: Partial<Doc<"creators">> = {};
    if (args.phone !== undefined) {
      patch.phone = args.phone.trim() || undefined;
    }
    if (args.paymentMethod !== undefined) {
      patch.paymentMethod = args.paymentMethod;
    }
    if (args.paymentDetails !== undefined) {
      patch.paymentDetails = args.paymentDetails.trim() || undefined;
    }
    await ctx.db.patch(ctx.creatorId, patch);
    return { ok: true };
  },
});

// ─── Multi-projets créateur — un compte, N memberships ──────────────────────
//
// MODÈLE : aucun changement de schéma. Un créateur multi-projets = 1 user +
// N memberships (role "creator") + N fiches `creators` (une par projet, qui
// PORTE les données par-projet : statut, paiement, nom affiché). requireCreator
// (convex/functions.ts) résout DÉJÀ la fiche par (userId, projectId) → toutes
// les creatorQuery/creatorMutation sont isolées par le projet courant SANS
// modification. Les créateurs actuels (1 fiche + 1 membership) sont déjà ce
// modèle avec N=1 : 0 migration, 0 perte.

/**
 * Projets du PORTAIL de l'utilisateur courant (switcher /app, et résolution du
 * projet pour les portails talent/clippeur). Liste les projets où il a un
 * membership de portail — "creator", "talent" ou "clipper" — avec le branding par
 * projet (nom, accent, logo) + payoutDay + le nom de SA fiche sur ce projet.
 * Vide s'il n'a aucun membership de portail. N'expose JAMAIS un projet où il n'est
 * pas membre, ni un projet où il n'est QU'admin (l'app interne a son propre
 * résolveur, `projects.getProjectForCurrentUser`).
 *
 * Un utilisateur n'ayant qu'UNE population, cette liste reste, pour un partenaire,
 * exactement celle d'avant : le rôle est porté par le membership, jamais mélangé.
 */
export const getMyCreatorProjects = authedQuery({
  args: {},
  handler: async (ctx) => {
    const memberships = await ctx.db
      .query("memberships")
      .withIndex("by_user", (q) => q.eq("userId", ctx.userId))
      .collect();
    const fiches = await ctx.db
      .query("creators")
      .withIndex("by_user", (q) => q.eq("userId", ctx.userId))
      .collect();
    const out: {
      projectId: Id<"projects">;
      slug: string;
      name: string;
      accentColor: string;
      logoUrl: string | null;
      payoutDay: number;
      creatorName: string | null;
      /** Devise de la PAIE (dollars pour Snytch). null → montants sans symbole. */
      payCurrency: string | null;
      /** Dépôt de fichiers ouvert ? Décision serveur (cf convex/fileDrop) : le
       *  portail n'a plus à comparer le slug, et suit l'interrupteur admin. */
      fileDropEnabled: boolean;
    }[] = [];
    for (const m of memberships) {
      if (portalRoleOf(m) === null) continue;
      const project = await ctx.db.get(m.projectId);
      if (!project) continue;
      const fiche = fiches.find((c) => c.projectId === m.projectId);
      out.push({
        projectId: project._id,
        slug: project.slug,
        name: project.name,
        accentColor: project.accentColor,
        logoUrl: project.logoUrl ?? null,
        payoutDay: project.payoutDay,
        creatorName: fiche?.name ?? null,
        // La devise de SA paie (la sienne, sinon celle du projet) : une
        // créatrice payée en euros voit ses montants en euros, même dans un
        // projet en dollars (cf convex/payCurrency).
        payCurrency: fiche
          ? creatorPayCurrency(fiche, project)
          : (project.payCurrency ?? null),
        fileDropEnabled: isFileDropEnabled(project),
      });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  },
});

/**
 * ADMIN — projets vers lesquels l'admin courant peut rattacher CE créateur :
 * les projets dont l'admin a les droits (superadmin → tous ; sinon ses
 * memberships "admin") MOINS ceux où le créateur est déjà membre. Alimente le
 * sélecteur du bouton « Ajouter à un autre projet ». Renvoie [] pour un non-
 * admin (aucun projet admin) → aucun leak.
 */
export const listAddableProjectsForCreator = authedQuery({
  args: { creatorUserId: v.id("users") },
  handler: async (ctx, { creatorUserId }) => {
    const me = await ctx.db.get(ctx.userId);
    let adminProjects: Doc<"projects">[];
    if (me?.role === "superadmin") {
      adminProjects = await ctx.db.query("projects").collect();
    } else {
      const myMemberships = await ctx.db
        .query("memberships")
        .withIndex("by_user", (q) => q.eq("userId", ctx.userId))
        .collect();
      adminProjects = [];
      for (const m of myMemberships) {
        if (!hasRole(m, "admin")) continue;
        const p = await ctx.db.get(m.projectId);
        if (p) adminProjects.push(p);
      }
    }
    const creatorMemberships = await ctx.db
      .query("memberships")
      .withIndex("by_user", (q) => q.eq("userId", creatorUserId))
      .collect();
    const memberOf = new Set(creatorMemberships.map((m) => m.projectId));
    return adminProjects
      .filter((p) => p.status === "active" && !memberOf.has(p._id))
      .map((p) => ({ projectId: p._id, name: p.name, slug: p.slug }))
      .sort((a, b) => a.name.localeCompare(b.name));
  },
});

/**
 * ADMIN — rattache un créateur DÉJÀ inscrit (compte existant, identifié par son
 * userId) au projet courant (= projet cible, sur lequel la garde vérifie
 * les droits de l'appelant). Crée une nouvelle fiche `creators` + un membership
 * "creator" pour ce compte sur ce projet. NE touche NI au login NI au mot de
 * passe (même compte). Identité (nom/email/téléphone) copiée depuis une fiche
 * existante du créateur ; statut initial "onboarding" (il configure ses comptes
 * pour ce projet). Garde-fous : compte existant requis, pas de doublon.
 *
 * Pour un créateur JAMAIS inscrit (aucun compte), ce bouton ne s'applique pas :
 * c'est /join (invitation à token) qui crée un nouveau compte.
 */
export const addCreatorToProject = permissionMutation("creators.manage")({
  args: { creatorUserId: v.id("users") },
  handler: async (ctx, { creatorUserId }): Promise<{ creatorId: Id<"creators"> }> => {
    const user = await ctx.db.get(creatorUserId);
    if (!user) {
      throw err(ERR.CREATOR_ACCOUNT_NOT_FOUND, "Compte créateur introuvable.");
    }
    // Identité de référence : une fiche existante de ce créateur (n'importe quel
    // projet). Sans fiche, ce compte n'est pas un créateur → refus.
    const fiches = await ctx.db
      .query("creators")
      .withIndex("by_user", (q) => q.eq("userId", creatorUserId))
      .collect();
    const source = fiches[0];
    if (!source) {
      throw err(ERR.NOT_A_CREATOR_ACCOUNT, "Ce compte n'est pas un créateur.");
    }
    // Pas de doublon : déjà rattaché (quel que soit le rôle) au projet cible.
    const existing = await ctx.db
      .query("memberships")
      .withIndex("by_user_project", (q) =>
        q.eq("userId", creatorUserId).eq("projectId", ctx.projectId),
      )
      .first();
    if (existing) {
      throw err(ERR.CREATOR_ALREADY_IN_PROJECT, "Ce créateur est déjà rattaché à ce projet.");
    }
    const now = Date.now();
    const creatorId = await ctx.db.insert("creators", {
      projectId: ctx.projectId,
      userId: creatorUserId,
      name: source.name,
      email: source.email,
      phone: source.phone,
      status: "onboarding",
      createdAt: now,
    });
    await ctx.db.insert("memberships", {
      userId: creatorUserId,
      projectId: ctx.projectId,
      roles: ["creator"],
    });
    // Dépôt de fichiers Snytch — crée le sous-dossier Drive (self-gaté Snytch,
    // no-op sans env Drive). Cf inviteCreator.
    await ctx.scheduler.runAfter(0, internal.snytchDrive.ensureCreatorFolder, {
      creatorId,
    });
    // Même règle qu'`inviteCreator` : ce qu'un manager restreint crée reste à lui.
    await extendCreatorScopeWith(ctx, ctx.userId, ctx.projectId, creatorId);
    return { creatorId };
  },
});

// ─── Helpers e2e (gated E2E_SECRET) ──────────────────────────────────────────

/**
 * Rattache (idempotent) un créateur existant (par email) à un projet — setup
 * du test multi-projets sans passer par l'UI admin. Crée la fiche + le
 * membership "creator" si absents. Retourne le creatorId.
 */
/**
 * Lecture e2e de la LANGUE, des deux côtés à la fois : la fiche et le compte.
 * Les deux ensemble parce que c'est leur COHÉRENCE qui est testée — la fiche
 * porte le choix de l'admin, le compte en hérite au signup et fait foi ensuite.
 * `null` des deux côtés = français par défaut, rien de stocké.
 */
export const e2eGetCreatorLocaleState = e2eMutation({
  args: { creatorId: v.id("creators") },
  handler: async (ctx, { creatorId }) => {
    const c = await ctx.db.get(creatorId);
    if (!c) throw new ConvexError("Fiche introuvable.");
    const user = c.userId ? await ctx.db.get(c.userId) : null;
    return {
      creatorLocale: c.locale ?? null,
      userLocale: user?.locale ?? null,
    };
  },
});

export const e2eAddCreatorToProject = e2eMutation({
  args: { email: v.string(), projectId: v.id("projects") },
  handler: async (ctx, { email, projectId }) => {
    const user = await ctx.db
      .query("users")
      .withIndex("email", (q) => q.eq("email", email))
      .first();
    if (user === null) throw new ConvexError(`Compte introuvable: ${email}`);
    const fiches = await ctx.db
      .query("creators")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .collect();
    const source = fiches[0];
    if (!source) throw new ConvexError("Ce compte n'est pas un créateur.");
    const existingFiche = fiches.find((c) => c.projectId === projectId);
    if (existingFiche) {
      // Idempotent : s'assure que le membership existe aussi.
      const m = await ctx.db
        .query("memberships")
        .withIndex("by_user_project", (q) =>
          q.eq("userId", user._id).eq("projectId", projectId),
        )
        .first();
      if (!m) {
        await ctx.db.insert("memberships", {
          userId: user._id,
          projectId,
          roles: ["creator"],
        });
      }
      return { creatorId: existingFiche._id };
    }
    const creatorId = await ctx.db.insert("creators", {
      projectId,
      userId: user._id,
      name: source.name,
      email: source.email,
      phone: source.phone,
      status: "onboarding",
      createdAt: Date.now(),
    });
    await ctx.db.insert("memberships", {
      userId: user._id,
      projectId,
      roles: ["creator"],
    });
    return { creatorId };
  },
});

/**
 * Exécute requireProjectAdmin pour le user (par email) sur projectId et
 * retourne { allowed, error? }. Preuve serveur que la garde des wrappers
 * la garde rejette un creator (sans avoir à ouvrir une session
 * pour un user de test dépourvu de mot de passe). Cf e2eAssertAccess.
 */
export const e2eAssertAdminAccess = e2eMutation({
  args: { email: v.string(), projectId: v.id("projects") },
  handler: async (ctx, args) => {
    const user = await ctx.db
      .query("users")
      .withIndex("email", (q) => q.eq("email", args.email))
      .first();
    if (user === null) return { allowed: false, error: "user introuvable" };
    try {
      await requireProjectAdmin(ctx, user._id, args.projectId);
      return { allowed: true };
    } catch (e) {
      return {
        allowed: false,
        error: convexErrorText(e),
      };
    }
  },
});

/**
 * Assertion du contrôle d'accès du mode admin « voir l'espace d'un créateur »
 * (adminViewAsQuery), AS l'utilisateur `email`, pour (projectId, creatorId).
 * Exécute la MÊME gate que le wrapper (requireCreatorObservable) → prouve
 * le scoping serveur : admin du projet OK ; créateur hors projet / autre projet
 * refusé ; rôle creator refusé. Renvoie { allowed, error } sans lever.
 */
export const e2eAssertViewAsAccess = e2eMutation({
  args: {
    email: v.string(),
    projectId: v.id("projects"),
    creatorId: v.id("creators"),
  },
  handler: async (ctx, args) => {
    const user = await ctx.db
      .query("users")
      .withIndex("email", (q) => q.eq("email", args.email))
      .first();
    if (user === null) return { allowed: false, error: "user introuvable" };
    try {
      await requireCreatorObservable(
        ctx,
        user._id,
        args.projectId,
        args.creatorId,
      );
      return { allowed: true };
    } catch (e) {
      return {
        allowed: false,
        error: convexErrorText(e),
      };
    }
  },
});

/** Force l'expiration d'une invitation par token (spec « token expiré »). */
/**
 * e2e ONLY — ANTIDATE l'ancre de cycle d'un talent.
 *
 * `payStartAt` est posée par le moteur à l'activation (`Date.now()`) et jamais
 * réécrite : sans antidatage, tester un talent qui a plusieurs cycles derrière
 * lui demanderait d'attendre 30 jours par cycle. Même rôle que le `now` injecté
 * de l'expiration des rushes et que le `validatedAt` du seed de compte — le test
 * exerce le VRAI moteur de cycle, il ne le simule pas.
 */
export const e2eSetPayAnchor = e2eMutation({
  args: {
    creatorId: v.id("creators"),
    payStartAt: v.optional(v.number()),
    // Borne de SORTIE, antidatable pour la même raison : prouver qu'un talent
    // activé le 28 et arrêté le 3 doit deux mois demanderait sinon d'attendre
    // un changement de mois.
    payEndAt: v.optional(v.number()),
    // `firstPostAt` sert aux specs qui ont besoin d'un créateur « qui a publié »
    // sans dérouler une publication complète (classement du cycle).
    firstPostAt: v.optional(v.number()),
  },
  handler: async (ctx, { creatorId, payStartAt, payEndAt, firstPostAt }) => {
    await ctx.db.patch(creatorId, {
      ...(payStartAt !== undefined ? { payStartAt } : {}),
      ...(payEndAt !== undefined ? { payEndAt } : {}),
      ...(firstPostAt !== undefined ? { firstPostAt } : {}),
    });
    return { ok: true };
  },
});

export const e2eExpireInvitation = e2eMutation({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const inv = await ctx.db
      .query("invitations")
      .withIndex("by_token", (q) => q.eq("token", token))
      .first();
    if (!inv) return { expired: false };
    await ctx.db.patch(inv._id, { expiresAt: Date.now() - 1000 });
    return { expired: true };
  },
});

/**
 * Cleanup test-only : supprime les créateurs marqués (nom [E2E_TEST] ou email
 * e2e-creator) + leurs invitations, memberships et user de connexion (login
 * Convex Auth compris, cf deleteAuthDataOfUser).
 */
export const cleanupTestCreators = e2eMutation({
  args: {},
  handler: async (ctx) => {
    const all = await ctx.db.query("creators").collect();
    let deleted = 0;
    for (const c of all) {
      const isTest =
        c.name.startsWith("[E2E_TEST]") || c.email.includes("e2e-creator");
      if (!isTest) continue;
      const invs = await ctx.db
        .query("invitations")
        .withIndex("by_creator", (q) => q.eq("creatorId", c._id))
        .collect();
      for (const i of invs) await ctx.db.delete(i._id);
      if (c.userId) {
        const userId = c.userId;
        const ms = await ctx.db
          .query("memberships")
          .withIndex("by_user", (q) => q.eq("userId", userId))
          .collect();
        for (const m of ms) await ctx.db.delete(m._id);
        // Tokens de reset mot de passe liés à ce user (Voie B).
        const resets = await ctx.db
          .query("passwordResetTokens")
          .withIndex("by_user", (q) => q.eq("userId", userId))
          .collect();
        for (const r of resets) await ctx.db.delete(r._id);
        await deleteAuthDataOfUser(ctx, userId);
        const u = await ctx.db.get(userId);
        if (u) await ctx.db.delete(u._id);
      }
      // Paliers de bonus débloqués de ce créateur (pricing v2).
      const unlocks = await ctx.db
        .query("bonusUnlocks")
        .withIndex("by_creator", (q) => q.eq("creatorId", c._id))
        .collect();
      for (const u of unlocks) await ctx.db.delete(u._id);
      // Rushes déposés si la fiche est un TALENT (cascade, comme ci-dessus) :
      // sans ça, chaque run laisse des rushes orphelins pointant une fiche morte.
      const rushes = await ctx.db
        .query("rushes")
        .withIndex("by_talent", (q) => q.eq("talentId", c._id))
        .collect();
      for (const r of rushes) await ctx.db.delete(r._id);
      await oublierActivite(ctx, c.projectId, c._id);
      await ctx.db.delete(c._id);
      deleted++;
    }
    return { deleted };
  },
});


/**
 * Refuse une ref déjà portée par QUELQU'UN D'AUTRE — une autre créatrice du
 * projet, ou une influenceuse déclarée (`projects.influencerRefs`).
 *
 * Une ref est une clé d'attribution : deux porteurs, et les deux lignes
 * affichent les mêmes chiffres pendant que le total reste juste (il somme les
 * refs, pas les lignes). Le défaut serait donc invisible — d'où un refus À
 * L'ÉCRITURE plutôt qu'un contrôle à la lecture.
 *
 * Effacer une ref (null/vide) est toujours autorisé, et reposer la MÊME ref sur
 * la même fiche reste idempotent.
 */
export async function assertRefSlugFree(
  ctx: QueryCtx,
  projectId: Id<"projects">,
  refSlug: string | null | undefined,
  selfId: Id<"creators">,
): Promise<void> {
  const next = normalizeRef(refSlug ?? null);
  if (next === null) return;
  const others = (
    await ctx.db
      .query("creators")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .collect()
  ).filter((c) => c._id !== selfId && normalizeRef(c.refSlug ?? null) === next);
  if (others.length > 0) {
    throw err(ERR.REF_TAKEN_BY_CREATOR, `La ref « ${next} » est déjà portée par ${others[0].name}. Une ref ne peut appartenir qu'à une seule personne.`, { next, name: others[0].name });
  }
  const project = await ctx.db.get(projectId);
  const influencer = (project?.influencerRefs ?? []).find(
    (i) => normalizeRef(i.ref) === next,
  );
  if (influencer) {
    throw err(ERR.REF_TAKEN_BY_INFLUENCER, `La ref « ${next} » est déclarée pour l'influenceur ${influencer.name}. Une ref ne peut appartenir qu'à une seule personne.`, { next, name: influencer.name });
  }
}

// ─── Outillage : pose des refSlug depuis le CLI (npx convex run --prod) ──────

/**
 * Pose la ref du chemin court snytch.co sur une créatrice, DEPUIS LE CLI.
 *
 * `updateCreator` est gardée par bloc (session requise) — inatteignable
 * depuis `npx convex run`. Cette mutation interne sert l'amorçage : les
 * refSlug n'existaient sur aucune fiche après le déploiement de #72, et sans
 * elles la section « Ce que ça a rapporté » affiche « pas de ref configurée »
 * partout.
 *
 * Résolution par (slug de projet, nom de créatrice) : les deux choses lisibles
 * dans un appel CLI. Nom plié (casse/accents/espaces). REFUSE d'écraser une
 * ref DIFFÉRENTE déjà posée sans `force` : une ref est une clé d'attribution —
 * la changer par mégarde rattacherait l'historique à la mauvaise personne.
 * Idempotent si la ref est identique.
 */
export const setCreatorRefSlugBySlug = internalMutation({
  args: {
    projectSlug: v.string(),
    creatorName: v.string(),
    refSlug: v.union(v.string(), v.null()),
    force: v.optional(v.boolean()),
  },
  handler: async (ctx, { projectSlug, creatorName, refSlug, force }) => {
    const project = (await ctx.db.query("projects").collect()).find(
      (p) => p.slug === projectSlug,
    );
    if (!project) throw new ConvexError(`Projet « ${projectSlug} » introuvable.`);
    const fold = (t: string) =>
      t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
    const creators = await ctx.db
      .query("creators")
      .withIndex("by_project", (q) => q.eq("projectId", project._id))
      .collect();
    const matches = creators.filter((c) => fold(c.name) === fold(creatorName));
    if (matches.length !== 1) {
      throw new ConvexError(
        `${matches.length} créateur(s) « ${creatorName} » sur ${projectSlug} — il en faut exactement une.`,
      );
    }
    const c = matches[0];
    const next = refSlug === null ? undefined : (normalizeRef(refSlug) ?? undefined);
    if (
      c.refSlug !== undefined &&
      next !== undefined &&
      c.refSlug !== next &&
      force !== true
    ) {
      throw new ConvexError(
        `${c.name} porte déjà la ref « ${c.refSlug} » — passer force:true pour la remplacer par « ${next} ».`,
      );
    }
    await assertRefSlugFree(ctx, project._id, refSlug, c._id);
    await ctx.db.patch(c._id, { refSlug: next });
    return {
      creatorId: c._id,
      name: c.name,
      before: c.refSlug ?? null,
      after: next ?? null,
    };
  },
});
