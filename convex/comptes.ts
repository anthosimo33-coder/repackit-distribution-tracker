import { internalMutation } from "./_generated/server";
import { passesWarmupMode } from "./warmupMode";
import { effectiveStatus, type CompteStatus } from "./compteStatut";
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
  type ProjectQueryCtx,
  requireCreatorInScope,
  creatorScopeFor,
} from "./functions";
import { filterByCreatorScope, isInCreatorScope } from "./creatorScope";
import {
  defaultTargetDays,
  warmupTargetDaysOf,
  type WarmupTargetDays,
  todayKey,
  checkedToday,
  isWarmupComplete,
  mustCheckToday,
  isAccountAvailable,
  effectiveTargetDays,
  cleanWarmupKeywords,
  effectiveWarmupKeywords,
  paysLesPlusChoisis,
  paysPrerempli,
} from "./warmup";

/**
 * Barème de warmup DU PROJET. Unique manière d'obtenir une durée par défaut
 * côté serveur : `defaultTargetDays` exige ce barème, donc aucun chemin
 * d'écriture ne peut figer 7 en silence pour un projet qui chauffe 3 jours.
 */
async function warmupDaysFor(
  ctx: { db: { get: (id: Id<"projects">) => Promise<{ warmupTargetDays?: Partial<WarmupTargetDays> } | null> } },
  projectId: Id<"projects">,
): Promise<WarmupTargetDays> {
  return warmupTargetDaysOf((await ctx.db.get(projectId)) ?? {});
}
import { isStrictAccountValidationFor, warmupListesDuProjet } from "./projects";
import { resolveCreatorKind } from "./roles";
import { activateCreatorOnAccountValidated } from "./creatorActivation";
import { auditCompteHandle } from "./handleHygiene";
import { postsPerDayAt } from "./accountPhase";
import { creatorZoneOnly, ensureCreatorZone } from "./creatorTimezone";
import { buildZoneMap, type CreatorZone } from "./creatorDay";
import {
  phaseOfClipperAccount,
  sortieDeChauffeAt,
} from "./clipperReadiness";
import { countryValidator } from "./countries";
import { avatarUrlOf, purgeCompteAvatar } from "./compteAvatar";
import { v, ConvexError, type Infer } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { ERR, err } from "./errorCodes";
import { plateformeValidator, type Plateforme } from "./platforms";

const statusValidator = v.union(
  v.literal("warmup"),
  v.literal("actif"),
  v.literal("shadowban"),
  v.literal("archived"),
);

// Statut effectif : dans convex/compteStatut.ts (module PUR), pour que le
// Dashboard (écran) et l'outil MCP `dashboard` le lisent sans tirer ce module
// serveur dans le navigateur. Ré-exporté ici : ses importeurs ne changent pas.
export { effectiveStatus };

/**
 * Une publication est "publiée" ssi postUrl est une string non vide. ⚠️ Dupliqué
 * de lib/publication-status.isPublished (convex/ ne peut pas importer lib/).
 */
function isPublishedDoc(p: Doc<"publications">): boolean {
  return typeof p.postUrl === "string" && p.postUrl.length > 0;
}

export interface ComptePerf {
  /** Somme des vues du dernier snapshot (vuesLatest) des pubs du compte. */
  vuesCumulees: number;
  /** Nombre de publications publiées (postUrl non vide). */
  nbPublies: number;
  /** datePubli du dernier post publié, ou null. */
  dernierPost: number | null;
}

/**
 * CLÉ D'UN COMPTE : (handle, plateforme) — jamais le handle seul.
 *
 * C'est la doctrine déjà écrite dans `convex/quadrant.ts` (`accountKey`) et la
 * clé d'unicité de la table `comptes` : le même pseudo vit sur TikTok et sur
 * Instagram, et ce sont deux comptes, avec deux audiences.
 *
 * `buildPerfMap` l'ignorait et agrégeait sur le handle seul, alors que
 * `publications` porte un champ `plateforme`. Conséquence, sur Snytch : les deux
 * lignes de `@ja.deotn` affichaient toutes deux 15 733 vues et 37 posts, alors
 * que le compte TikTok en a 12 172 pour 19 posts et l'Instagram 3 561 pour 18.
 * La ligne Instagram annonçait 4,4 fois ses vraies vues. Trois handles étaient
 * dans ce cas, et la colonne comptait 25 782 vues en double.
 *
 * Le handle est replié en MINUSCULES. Deux graphies d'un même compte scindaient
 * sa mesure — sur Snytch, `@Cintia_secretacc` et `@cintia_secretacc`. Le cas est
 * aujourd'hui sans effet (leurs graphies coïncident avec deux plateformes
 * différentes, donc deux comptes bien distincts), mais deux graphies sur la MÊME
 * plateforme couperaient un compte en deux, en silence.
 */
export function comptePerfKey(handle: string, plateforme: string): string {
  return `${plateforme}::${handle.toLowerCase()}`;
}

/**
 * Agrège la performance PAR COMPTE (handle × plateforme) depuis les publications
 * du projet. Rapprochement compte↔publication = `publications.compte` (handle)
 * ET `publications.plateforme`. Une seule passe, Map en O(n).
 */
export function buildPerfMap(
  pubs: Doc<"publications">[],
): Map<string, ComptePerf> {
  const map = new Map<string, ComptePerf>();
  for (const p of pubs) {
    const key = comptePerfKey(p.compte, p.plateforme);
    let perf = map.get(key);
    if (!perf) {
      perf = { vuesCumulees: 0, nbPublies: 0, dernierPost: null };
      map.set(key, perf);
    }
    // vues de PERF hors warmup (TD-019, helper unique) ; nbPublies/dernierPost
    // restent sur TOUS les posts (un post de chauffe est bien publié).
    if (passesWarmupMode(p.isWarmup === true, "exclude")) {
      perf.vuesCumulees += p.vuesLatest ?? 0;
    }
    if (isPublishedDoc(p)) {
      perf.nbPublies += 1;
      if (perf.dernierPost === null || p.datePubli > perf.dernierPost) {
        perf.dernierPost = p.datePubli;
      }
    }
  }
  return map;
}

const EMPTY_PERF: ComptePerf = {
  vuesCumulees: 0,
  nbPublies: 0,
  dernierPost: null,
};

export interface CompteUsage {
  inUse: boolean;
  assignments: number;
  /** Sous-ensemble d'`assignments` NON publiés/payés (missions encore en cours). */
  openAssignments: number;
  publications: number;
  /** Somme des vues du dernier relevé des publications du compte (récap UI). */
  views: number;
  snapshots: number;
  payments: number;
}

/**
 * Statuts d'assignment portant une publication matérialisée et/ou de la paie —
 * ⚠️ DUPLIQUÉ du complément de assignments.DELETABLE_STATUSES (import
 * cross-module évité, même idiome que effectiveStatus/isPublishedDoc). Sert
 * UNIQUEMENT à distinguer « mission en cours » de « historique » dans le récap
 * de réassignation ; aucune décision de paie ne s'appuie dessus.
 */
const CLOSED_ASSIGNMENT_STATUSES = new Set<string>([
  "published",
  "paid",
  "validated", // legacy
]);

/**
 * Chantier D — RÉFÉRENCES d'un compte (garde des mutations destructives). Un
 * compte est UTILISÉ s'il apparaît dans une target d'assignment (ou l'accountId
 * legacy), a ≥1 publication (rapprochée par HANDLE), ≥1 metricSnapshot sur ces
 * publications, ou ≥1 lineItem de paiement sur un assignment le ciblant. VIERGE
 * = aucune de ces références → seul cas où la suppression et le changement de
 * plateforme sont permis (jamais de cascade qui orphelinerait pub/paiement).
 */
async function compteUsage(
  ctx: QueryCtx | MutationCtx,
  projectId: Id<"projects">,
  compte: Doc<"comptes">,
): Promise<CompteUsage> {
  const assignments = await ctx.db
    .query("assignments")
    .withIndex("by_project", (q) => q.eq("projectId", projectId))
    .collect();
  const refAssignments = assignments.filter(
    (a) =>
      a.accountId === compte._id ||
      (a.targets ?? []).some((t) => t.accountId === compte._id),
  );
  const pubs = (
    await ctx.db
      .query("publications")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .collect()
  ).filter((p) => p.compte === compte.handle);
  let snapshots = 0;
  for (const p of pubs) {
    snapshots += (
      await ctx.db
        .query("metricSnapshots")
        .withIndex("by_publication", (q) => q.eq("publicationId", p._id))
        .collect()
    ).length;
  }
  const refIds = new Set(refAssignments.map((a) => a._id));
  let payments = 0;
  if (refIds.size > 0) {
    const pays = await ctx.db
      .query("payments")
      .withIndex("by_project_period", (q) => q.eq("projectId", projectId))
      .collect();
    for (const pay of pays) {
      payments += pay.lineItems.filter(
        (li) => li.assignmentId !== undefined && refIds.has(li.assignmentId),
      ).length;
    }
  }
  const inUse =
    refAssignments.length > 0 ||
    pubs.length > 0 ||
    snapshots > 0 ||
    payments > 0;
  return {
    inUse,
    assignments: refAssignments.length,
    openAssignments: refAssignments.filter(
      (a) => !CLOSED_ASSIGNMENT_STATUSES.has(a.status),
    ).length,
    publications: pubs.length,
    // vues de PERF hors warmup (TD-019) ; `inUse`/`publications` comptent tout.
    views: pubs.reduce(
      (sum, p) =>
        sum +
        (passesWarmupMode(p.isWarmup === true, "exclude")
          ? (p.vuesLatest ?? 0)
          : 0),
      0,
    ),
    snapshots,
    payments,
  };
}

/**
 * Le compte est-il UTILISÉ ? Même règle que `compteUsage(...).inUse`, sans en
 * compter les références (facture Convex, 15/12/2026 : le dialogue d'un compte
 * relisait toutes les assignations, publications et paiements du projet,
 * 7,8 Mo par ouverture, relancé à chaque écriture tant qu'il restait ouvert).
 *
 * Pourquoi c'est la même règle : `inUse` = une assignation qui le cite OU une
 * publication sous son handle. Les deux autres références de `compteUsage` en
 * découlent : ses relevés ne sont comptés que sur ses publications, ses lignes
 * de paiement que sur les assignations qui le citent.
 *
 * Lectures, du moins cher au plus cher, chacune arrêtée au premier trouvé :
 *   1. une publication sous son handle (index `by_project_compte`) ;
 *   2. les assignations de sa créatrice, le cas courant d'un compte pas encore
 *      publié ;
 *   3. toutes les assignations du projet, seulement si rien n'a été trouvé :
 *      un compte réassigné (ses anciennes missions sont à l'ancienne
 *      créatrice), un compte interne, un compte vierge.
 */
export async function compteInUse(
  ctx: QueryCtx | MutationCtx,
  projectId: Id<"projects">,
  compte: Doc<"comptes">,
): Promise<boolean> {
  const publication = await ctx.db
    .query("publications")
    .withIndex("by_project_compte", (q) =>
      q.eq("projectId", projectId).eq("compte", compte.handle),
    )
    .first();
  if (publication) return true;
  const cite = (a: Doc<"assignments">) =>
    a.projectId === projectId &&
    (a.accountId === compte._id ||
      (a.targets ?? []).some((t) => t.accountId === compte._id));
  if (compte.creatorId) {
    const creatorId = compte.creatorId;
    for await (const a of ctx.db
      .query("assignments")
      .withIndex("by_creator", (q) => q.eq("creatorId", creatorId))) {
      if (cite(a)) return true;
    }
  }
  for await (const a of ctx.db
    .query("assignments")
    .withIndex("by_project", (q) => q.eq("projectId", projectId))) {
    if (cite(a)) return true;
  }
  return false;
}

/**
 * « Compte utilisé » pour le dialogue d'un compte : il fige la plateforme d'un
 * compte utilisé (même garde que `updateCompte`). Les écrans qui affichent le
 * RÉCAP (suppression, réassignation) lisent `getCompteUsage`.
 */
export const getCompteInUse = permissionQuery("accounts.manage")({
  args: { id: v.id("comptes") },
  handler: async (ctx, { id }) => {
    const compte = await ctx.db.get(id);
    if (!compte || compte.projectId !== ctx.projectId) {
      throw err(ERR.ACCOUNT_NOT_FOUND, "Compte introuvable.");
    }
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, compte.creatorId);
    return { inUse: await compteInUse(ctx, ctx.projectId, compte) };
  },
});

/**
 * Détail des références d'un compte : arbitre l'UI admin (supprimer vs archiver)
 * et alimente le RÉCAP obligatoire avant action destructive / réassignation
 * (handle + publications + vues + missions en cours). Le serveur re-vérifie de
 * toute façon dans deleteCompte — cette query n'est qu'un affichage.
 */
export const getCompteUsage = permissionQuery("accounts.manage")({
  args: { id: v.id("comptes") },
  handler: async (ctx, { id }) => {
    const compte = await ctx.db.get(id);
    if (!compte || compte.projectId !== ctx.projectId) {
      throw err(ERR.ACCOUNT_NOT_FOUND, "Compte introuvable.");
    }
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, compte.creatorId);
    return compteUsage(ctx, ctx.projectId, compte);
  },
});

export const listComptes = permissionQuery("accounts.manage")({
  args: {
    actifOnly: v.optional(v.boolean()),
    statusFilter: v.optional(statusValidator),
  },
  handler: (ctx, args) => listComptesCore(ctx, args),
});

/**
 * Barème de warmup du projet, pour la fenêtre d'un compte : la durée qu'elle
 * annonce doit être celle que `createCompte` / `updateCompte` figeront, pas le
 * repli de l'app. Permission des comptes, pas des réglages : qui peut créer un
 * compte doit voir combien de jours il chauffera, sans pouvoir changer le
 * barème (`getWarmupSettings`, lui, exige `project.settings`).
 */
export const getProjectWarmupDays = permissionQuery("accounts.manage")({
  args: {},
  handler: (ctx): Promise<WarmupTargetDays> =>
    warmupDaysFor(ctx, ctx.projectId),
});

/**
 * LA PHOTO DE CHAQUE COMPTE — `compteId` → photo de profil, pour l'écran
 * Comptes. À part de `listComptes` : cette liste sert aussi aux fiches et à
 * l'outil MCP, qui n'ont pas à payer une résolution d'URL par compte. Seuls
 * les comptes AVEC photo sont rendus ; les autres gardent leur initiale. Même
 * périmètre de manager que `listComptes`.
 */
export const listPhotosComptes = permissionQuery("accounts.manage")({
  args: {},
  handler: async (ctx) => {
    const comptes = filterByCreatorScope(
      await ctx.db
        .query("comptes")
        .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
        .collect(),
      (c) => c.creatorId,
      await creatorScopeFor(ctx, ctx.userId, ctx.projectId),
    );
    const out: { compteId: Id<"comptes">; avatarUrl: string }[] = [];
    for (const c of comptes) {
      const avatarUrl = await avatarUrlOf(ctx, c);
      if (avatarUrl) out.push({ compteId: c._id, avatarUrl });
    }
    return out;
  },
});

/**
 * Cœur de `listComptes` — partagé avec l'outil MCP `comptes` (convex/mcpTools) : même lecture, même périmètre de manager.
 */
export async function listComptesCore(
  ctx: ProjectQueryCtx,
  args: { actifOnly?: boolean; statusFilter?: CompteStatus },
) {
  // Périmètre du manager : les comptes de SES créatrices. Un compte interne
  // (sans créatrice) n'est dans aucun périmètre restreint.
  let results = filterByCreatorScope(
    await ctx.db
      .query("comptes")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect(),
    (c) => c.creatorId,
    await creatorScopeFor(ctx, ctx.userId, ctx.projectId),
  );
  // Backward compat : actifOnly (legacy) est mappé sur statusFilter="actif".
  const filter: CompteStatus | undefined =
    args.statusFilter ?? (args.actifOnly ? "actif" : undefined);
  if (filter) results = results.filter((c) => effectiveStatus(c) === filter);
  const sorted = results.sort((a, b) =>
    a.handle.localeCompare(b.handle, "fr", { sensitivity: "base" }),
  );
  // Enrichissement gestionnaire (scopé projet). N+1 mémoire OK au volume.
  const personnes = await ctx.db
    .query("personnes")
    .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
    .collect();
  const personneMap = new Map(personnes.map((p) => [p._id, p]));
  // Enrichissement créateur (propriétaire) + perf agrégée par handle.
  const creators = await ctx.db
    .query("creators")
    .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
    .collect();
  const creatorMap = new Map(creators.map((c) => [c._id, c]));
  const pubs = await ctx.db
    .query("publications")
    .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
    .collect();
  const perfMap = buildPerfMap(pubs);
  // PAS D'`inUse` ICI (14/12/2026). Il exigeait de relire TOUTES les
  // assignations du projet (~2 Mo sur le plus gros projet, près de la moitié
  // des 4,3 Mo de chaque appel) pour une seule décision : la plateforme
  // est-elle modifiable dans le dialogue d'édition. Et chaque écriture sur une
  // assignation, de la journée entière, relançait la liste. Le dialogue lit `getCompteInUse` à
  // l'ouverture — même règle (cf compteInUse), seulement quand il sert.
  //
  // SOURCE UNIQUE de la durée : elle est résolue ICI (barème du projet +
  // surcharge du compte) et servie telle quelle. Les écrans la LISENT, ils ne
  // la recalculent pas — un second calcul côté client redeviendrait une
  // seconde vérité, exactement ce que ce chantier supprime.
  const days = await warmupDaysFor(ctx, ctx.projectId);
  // MÊME PRINCIPE pour le FUSEAU : résolu ici (fiche créatrice, sinon pays de
  // ses comptes), servi tel quel. Les écrans admin qui comptent des jours
  // (jours manqués, « en retard ») le LISENT — sans lui, ils recompteraient
  // dans l'horloge du navigateur de l'équipe, ce qui est le bug d'origine.
  const zoneMap = buildZoneMap(creators, results);
  return sorted.map((c) => {
    const p = c.personneId ? personneMap.get(c.personneId) : null;
    const creator = c.creatorId ? creatorMap.get(c.creatorId) : null;
    const warmupLike = {
      plateforme: c.plateforme,
      warmupProtocol: c.warmupProtocol,
    };
    return {
      ...c,
      targetDays: effectiveTargetDays(warmupLike, days),
      warmupDone: isWarmupComplete(warmupLike, days),
      // Fuseau de la créatrice propriétaire (null = à définir). Servi, pas
      // recalculé : cf le commentaire de `zoneMap` plus haut.
      creatorTimezone: c.creatorId ? (zoneMap.get(c.creatorId) ?? null) : null,
      personne: p ? { prenom: p.prenom, nom: p.nom } : null,
      // Statut servi pour que le filtre créateur de l'écran ne propose que les
      // créatrices en activité (cf lib/creator-status.isCreatorInactive).
      creator: creator ? { name: creator.name, status: creator.status } : null,
      perf:
        perfMap.get(comptePerfKey(c.handle, c.plateforme)) ?? EMPTY_PERF,
    };
  });
}

/**
 * COMPTES POUR UN SÉLECTEUR — la version LÉGÈRE de `listComptes`.
 *
 * Les listes déroulantes (tracker, publication, duplication, filtre de compte,
 * disponibilité d'un hook, pays déjà posés) ne lisent que l'identité d'un
 * compte. `listComptes`
 * relit en plus TOUTES les publications du projet pour la perf (et relisait
 * les assignations pour l'usage jusqu'au 14/12/2026), relancée à chaque
 * écriture sur ces tables. Ici, la seule table `comptes`.
 *
 * Même garde, même périmètre manager, même filtre de statut et même tri que
 * `listComptes` : seul l'enrichissement disparaît.
 */
export const listComptesChoix = permissionQuery("accounts.manage")({
  args: {
    actifOnly: v.optional(v.boolean()),
    statusFilter: v.optional(statusValidator),
  },
  handler: async (ctx, args) => {
    let results = filterByCreatorScope(
      await ctx.db
        .query("comptes")
        .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
        .collect(),
      (c) => c.creatorId,
      await creatorScopeFor(ctx, ctx.userId, ctx.projectId),
    );
    const filter: CompteStatus | undefined =
      args.statusFilter ?? (args.actifOnly ? "actif" : undefined);
    if (filter) results = results.filter((c) => effectiveStatus(c) === filter);
    return results
      .sort((a, b) =>
        a.handle.localeCompare(b.handle, "fr", { sensitivity: "base" }),
      )
      .map((c) => ({
        _id: c._id,
        handle: c.handle,
        plateforme: c.plateforme,
        creatorId: c.creatorId,
        status: c.status,
        actif: c.actif,
        // Pays déjà posés, remontés en tête du sélecteur de pays (CompteDialog).
        targetCountry: c.targetCountry,
      }));
  },
});

/**
 * COMPTES POUR LE SUIVI DE CHAUFFE — la version LÉGÈRE pour l'accueil admin.
 *
 * `ActionDashboard` ne compte que deux choses : les warmups en retard et ceux
 * qui attendent une validation. Il lisait `listComptes`, qui relit en plus
 * toutes les publications et assignations du projet pour la perf et l'usage
 * (1,9 MB par exécution, relancée à chaque écriture de la journée). Ici, la
 * seule table `comptes` — plus le barème de chauffe du projet, qui est LA
 * source de `targetDays`/`warmupDone` (jamais recalculés côté écran).
 */
export const listComptesSuivi = permissionQuery("accounts.manage")({
  args: {},
  handler: async (ctx) => listComptesSuiviCore(ctx),
});

/** Le calcul de l'écran — appelé par la query ci-dessus ET par l'outil MCP `dashboard`. */
export async function listComptesSuiviCore(ctx: ProjectQueryCtx) {
    const results = filterByCreatorScope(
      await ctx.db
        .query("comptes")
        .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
        .collect(),
      (c) => c.creatorId,
      await creatorScopeFor(ctx, ctx.userId, ctx.projectId),
    );
    const days = await warmupDaysFor(ctx, ctx.projectId);
    return results
      .sort((a, b) =>
        a.handle.localeCompare(b.handle, "fr", { sensitivity: "base" }),
      )
      .map((c) => {
        const warmupLike = {
          plateforme: c.plateforme,
          warmupProtocol: c.warmupProtocol,
        };
        return {
          _id: c._id,
          handle: c.handle,
          plateforme: c.plateforme,
          creatorId: c.creatorId,
          status: c.status,
          actif: c.actif,
          warmupStartedAt: c.warmupStartedAt,
          warmupProtocol: c.warmupProtocol,
          targetDays: effectiveTargetDays(warmupLike, days),
          warmupDone: isWarmupComplete(warmupLike, days),
        };
      });
}

/**
 * Chantier C — comptes d'UN créateur annotés `available`. Alimente les
 * sélecteurs de cibles à la création d'assignment : seuls les comptes
 * disponibles sont choisissables ; une plateforme sans compte disponible est
 * désactivée. Régime STRICT du projet (available = "actif" seulement) ; lenient
 * ailleurs (warmup terminé suffit).
 */
export const listCreatorAvailableComptes = permissionQuery("accounts.manage")({
  args: { creatorId: v.id("creators") },
  handler: async (ctx, { creatorId }) => {
    // Hors périmètre : aucun compte proposé. Liste vide plutôt qu'un refus — ce
    // sélecteur vit dans une modale, et une query qui lève la ferait tomber.
    const scope = await creatorScopeFor(ctx, ctx.userId, ctx.projectId);
    if (!isInCreatorScope(scope, creatorId)) return [];
    const strict = await isStrictAccountValidationFor(ctx, ctx.projectId);
    const comptes = await ctx.db
      .query("comptes")
      .withIndex("by_project_creator", (q) =>
        q.eq("projectId", ctx.projectId).eq("creatorId", creatorId),
      )
      .collect();
    // Phase du compte — AVERTISSEMENT seulement. `available` est INCHANGÉ : un
    // compte en chauffe reste cochable, c'est la publication qui refusera. On
    // donne l'information au moment du geste, la garde reste au moment qui compte.
    //
    // ⚠️ Calculée UNIQUEMENT si le propriétaire est un CLIPPEUR. `updateCompte`
    // pose `validatedAt` sur n'importe quel compte passé en actif, partenaires
    // compris — afficher « en chauffe » sur le compte d'une partenaire ferait
    // fuiter le modèle clippeur dans un écran qui n'en relève pas (arbitrage D3).
    const owner = await ctx.db.get(creatorId);
    const estClippeur =
      owner !== null && resolveCreatorKind(owner.kind) === "clipper";
    const now = Date.now();
    // Barème du projet, résolu UNE fois pour toute la liste.
    const days = await warmupDaysFor(ctx, ctx.projectId);
    return comptes
      .map((c) => ({
        _id: c._id,
        handle: c.handle,
        plateforme: c.plateforme,
        available: isAccountAvailable(c, days, { strict }),
        /** Phase du compte, ou `null` hors population clippeur. */
        phase: estClippeur ? phaseOfClipperAccount(c.validatedAt, now) : null,
        /** Quota de posts du jour — 0 = la publication sera refusée. */
        postsPerDay: estClippeur ? postsPerDayAt(c.validatedAt, now) : null,
        /** Date de sortie de chauffe, à écrire en clair. `null` hors chauffe. */
        sortieDeChauffeAt: estClippeur
          ? sortieDeChauffeAt(c.validatedAt, now)
          : null,
      }))
      .sort((a, b) =>
        a.handle.localeCompare(b.handle, "fr", { sensitivity: "base" }),
      );
  },
});

export const createCompte = permissionMutation("accounts.manage")({
  args: {
    handle: v.string(),
    plateforme: plateformeValidator,
    notes: v.string(),
    status: v.optional(statusValidator),
    warmupStartedAt: v.optional(v.number()),
    personneId: v.optional(v.id("personnes")),
    // Pays ciblé (label informatif, liste fermée partagée). Optional = non défini.
    targetCountry: v.optional(countryValidator),
  },
  handler: async (ctx, args) => {
    // Ce geste crée un compte INTERNE, sans créatrice : il n'entrerait dans aucun
    // périmètre, donc un manager restreint le créerait et ne le verrait plus. Un
    // compte tenu pour une de ses créatrices passe par `declareManagedCompte`.
    if ((await creatorScopeFor(ctx, ctx.userId, ctx.projectId)) !== null) {
      throw err(
        ERR.CREATOR_OUT_OF_SCOPE,
        "Un compte interne n'appartient à aucun créateur de ton périmètre. Déclare-le sur une de tes créateurs.",
      );
    }
    // Barème de warmup DU PROJET — `defaultTargetDays` l'exige.
    const days = await warmupDaysFor(ctx, ctx.projectId);
    // Dedup (handle, plateforme) DANS le projet (by_project_plateforme).
    const samePlatform = await ctx.db
      .query("comptes")
      .withIndex("by_project_plateforme", (q) =>
        q.eq("projectId", ctx.projectId).eq("plateforme", args.plateforme),
      )
      .collect();
    if (samePlatform.some((c) => c.handle === args.handle)) {
      throw err(ERR.ACCOUNT_ALREADY_EXISTS, `Compte ${args.handle} existe déjà sur ${args.plateforme}`, { handle: args.handle, platform: args.plateforme });
    }
    const status: CompteStatus = args.status ?? "actif";
    if (status === "warmup" && args.warmupStartedAt === undefined) {
      throw err(ERR.WARMUP_START_REQUIRED, "Date de début warmup requise.");
    }
    if (status !== "warmup" && args.warmupStartedAt !== undefined) {
      throw err(ERR.WARMUP_DATE_NEEDS_WARMUP, "La date de warmup n'est valide que pour le statut warmup.");
    }
    const now = Date.now();
    return await ctx.db.insert("comptes", {
      projectId: ctx.projectId,
      handle: args.handle,
      plateforme: args.plateforme,
      notes: args.notes,
      personneId: args.personneId,
      targetCountry: args.targetCountry,
      ...(args.targetCountry ? { targetCountrySource: "admin" as const } : {}),
      status,
      warmupStartedAt: status === "warmup" ? args.warmupStartedAt : undefined,
      // Durée FIGÉE au démarrage du warmup (comme declareCompte) → un changement
      // ultérieur du barème plateforme ne recalcule jamais ce warmup. Absent si
      // le compte n'est pas créé en warmup.
      warmupProtocol:
        status === "warmup"
          ? {
              keywords: [],
              instructions: "",
              targetDays: defaultTargetDays(args.plateforme, days),
              dailyChecks: [],
              updatedAt: now,
            }
          : undefined,
      // Legacy : maintenu synchronisé (actif === status "actif"). TD-017.
      actif: status === "actif",
    });
  },
});

/**
 * Lien de profil saisi → valeur stockée. Vide ⇒ `undefined` (le champ est
 * retiré, et le clic retombe sur le @). Le lien n'est PAS réécrit ici : c'est
 * `compteProfileUrl` qui le lit, et qui écarte déjà un lien d'une autre
 * plateforme ou sans nom de compte.
 */
function normalizeCompteUrl(raw: string | null): string | undefined {
  const s = raw?.trim() ?? "";
  if (s === "") return undefined;
  if (s.length > 500) {
    throw err(ERR.ACCOUNT_URL_INVALID, "Lien trop long (500 caractères au plus).");
  }
  return s;
}

/**
 * RENOMMAGE d'un compte — le handle est réécrit SUR LES PUBLICATIONS, pas
 * refusé.
 *
 * `publications.compte` est une chaîne (le handle), pas une clé étrangère :
 * renommer le compte sans toucher aux publications les rendait orphelines, et
 * le garde-fou d'origine bloquait donc purement et simplement le renommage dès
 * qu'un compte avait de l'historique. Sur Snytch, cela enfermait par exemple
 * `@Cintia_secretacc` dans sa majuscule.
 *
 * ⚠️ LA PLATEFORME FAIT PARTIE DE LA CIBLE. Un même pseudo vit sur TikTok ET sur
 * Instagram (`@ja.deotn`), et ce sont deux comptes : réécrire toutes les
 * publications d'un handle emporterait celles de l'autre plateforme. On ne
 * touche donc qu'à `(compte, plateforme)` — la même identité que la clé
 * d'unicité de la table et que la mesure (cf comptePerfKey).
 *
 * Partagé par `updateCompte` (écran) et `correctCompteIdentity` (correction en
 * ligne de commande) : un seul chemin de renommage. Ne patche PAS le compte
 * lui-même — l'appelant le fait avec le reste de sa mise à jour.
 */
async function renameCompteHandleCore(
  ctx: MutationCtx,
  projectId: Id<"projects">,
  compte: Doc<"comptes">,
  nextHandle: string,
): Promise<{ publications: number }> {
  // Refus sur le SEUL motif qui reste : la place est déjà prise.
  const surLaPlateforme = await ctx.db
    .query("comptes")
    .withIndex("by_project_plateforme", (q) =>
      q.eq("projectId", projectId).eq("plateforme", compte.plateforme),
    )
    .collect();
  if (surLaPlateforme.some((c) => c._id !== compte._id && c.handle === nextHandle)) {
    // Code DÉDIÉ : ce n'est pas le verrou « compte déjà utilisé »
    // (ACCOUNT_RENAME_LOCKED, qui compte des publications) mais une collision
    // de handle. Sous l'ancien code, le client rendait « 0 publications
    // l'utilisent » à la place de la vraie raison.
    throw err(
      ERR.ACCOUNT_RENAME_COLLISION,
      `Un compte ${nextHandle} existe déjà sur ${compte.plateforme}. Renommer ici fusionnerait deux comptes distincts.`,
      { handle: nextHandle, platform: compte.plateforme },
    );
  }
  const pubs = await ctx.db
    .query("publications")
    .withIndex("by_project", (q) => q.eq("projectId", projectId))
    .collect();
  let publications = 0;
  for (const pub of pubs) {
    if (pub.compte === compte.handle && pub.plateforme === compte.plateforme) {
      await ctx.db.patch(pub._id, { compte: nextHandle });
      publications += 1;
    }
  }
  return { publications };
}

/**
 * CORRECTION d'identité d'un compte en ligne de commande — son @ et/ou son
 * lien, quand la créatrice les a saisis avec une coquille (cas du 03/10/2026 :
 * `@quentin.snitch` pour `quentin.snytch`, un lien `sarah_snitch1` sous
 * `@Sarah_snytch`). Même renommage que l'écran (`renameCompteHandleCore`).
 *
 * `expectedHandle` est vérifié AVANT toute écriture : un id recopié de travers
 * ne touche pas le compte de quelqu'un d'autre. `commit` absent ⇒ lecture
 * seule, le rapport dit ce qui changerait.
 *
 *   ./scripts/convex-prod.sh run comptes:correctCompteIdentity \
 *     '{"compteId":"…","expectedHandle":"@quentin.snitch","handle":"@quentin.snytch","commit":true}'
 */
export const correctCompteIdentity = internalMutation({
  args: {
    compteId: v.id("comptes"),
    expectedHandle: v.string(),
    handle: v.optional(v.string()),
    url: v.optional(v.union(v.string(), v.null())),
    commit: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const compte = await ctx.db.get(args.compteId);
    if (!compte) throw new ConvexError("Compte introuvable.");
    if (compte.handle !== args.expectedHandle) {
      throw new ConvexError(
        `Le compte ${args.compteId} s'appelle ${compte.handle}, pas ${args.expectedHandle} — rien n'a été écrit.`,
      );
    }
    const nextHandle =
      args.handle !== undefined ? normalizeHandle(args.handle) : compte.handle;
    if (!nextHandle || nextHandle === "@") {
      throw err(ERR.HANDLE_REQUIRED, "Handle requis.");
    }
    const nextUrl = args.url !== undefined ? normalizeCompteUrl(args.url) : compte.url;
    const avant = { handle: compte.handle, url: compte.url ?? null };
    const apres = { handle: nextHandle, url: nextUrl ?? null };
    if (args.commit !== true) return { dryRun: true, plateforme: compte.plateforme, avant, apres };
    let publications = 0;
    if (nextHandle !== compte.handle) {
      publications = (
        await renameCompteHandleCore(ctx, compte.projectId, compte, nextHandle)
      ).publications;
    }
    await ctx.db.patch(compte._id, { handle: nextHandle, url: nextUrl });
    return { dryRun: false, plateforme: compte.plateforme, avant, apres, publicationsRenommees: publications };
  },
});

export const updateCompte = permissionMutation("accounts.manage")({
  args: {
    id: v.id("comptes"),
    handle: v.optional(v.string()),
    notes: v.optional(v.string()),
    // Chantier D — changement de plateforme : permis UNIQUEMENT si le compte est
    // VIERGE (compteUsage). Reset du warmup sur la nouvelle durée plateforme.
    plateforme: v.optional(plateformeValidator),
    // Legacy : conservé pour les callers e2e existants (setup/cleanup). Mappé
    // sur status quand status est absent (true → "actif", false → "archived").
    actif: v.optional(v.boolean()),
    status: v.optional(statusValidator),
    // number = set, null = unset explicite, absent = ne pas toucher.
    warmupStartedAt: v.optional(v.union(v.number(), v.null())),
    // null = désassigner le gestionnaire (unset), Id = assigner, absent =
    // ne pas toucher. Pattern folderId/thumbnail d'updateInspiration.
    personneId: v.optional(v.union(v.id("personnes"), v.null())),
    // Mode "géré par l'équipe" : true/false pour (dé)marquer un compte EXISTANT,
    // absent = ne pas toucher. Un compte géré DOIT être rattaché à une créatrice
    // (creatorId) — rejet sinon. NB (dénormalisation D1) : le flag figé sur les
    // assignments DÉJÀ créés n'est pas réécrit ; seuls les futurs assignments
    // captent le nouveau mode (sémantique snapshot du repo).
    managedByAdmin: v.optional(v.boolean()),
    // ─── RÉASSIGNATION du propriétaire (admin) ───────────────────────────────
    // Id = rattacher le compte à cette créatrice, null = détacher (compte
    // INTERNE équipe), absent = ne pas toucher (pattern personneId).
    // PUREMENT PROSPECTIF : ne réécrit NI les assignments existants (chacun
    // porte SON creatorId + rateSnapshot figés) NI les publications (rapprochées
    // par HANDLE, sans lien créateur) → l'historique et la paie déjà calculée ne
    // bougent pas. N'agit que sur l'éligibilité FUTURE (listCreatorAvailableComptes,
    // listAssignableCreatorsWithAccounts), « Mes comptes »/warmup côté portail et
    // la bio (le protocole warmup + la bio restent attachés au compte PHYSIQUE :
    // ni reset ni purge, la nouvelle propriétaire reprend l'état en place).
    creatorId: v.optional(v.union(v.id("creators"), v.null())),
    // Pays ciblé (label informatif) : code de la liste fermée = set, null = unset
    // (« non défini »), absent = ne pas toucher. Validé par countryValidator.
    targetCountry: v.optional(v.union(countryValidator, v.null())),
    // LIEN DU PROFIL (cf schema `url`). Il PRIME sur le @ au clic (cf
    // lib/compte-profile-url) : un lien de partage collé avec une coquille
    // envoyait sur le mauvais profil, sans aucun moyen de le corriger ensuite.
    // Chaîne = poser, null = retirer, absent = ne pas toucher.
    url: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, args) => {
    // Barème de warmup DU PROJET — `defaultTargetDays` l'exige.
    const days = await warmupDaysFor(ctx, ctx.projectId);
    const { id } = args;
    const compte = await ctx.db.get(id);
    if (!compte || compte.projectId !== ctx.projectId) {
      throw err(ERR.ACCOUNT_NOT_FOUND, "Compte introuvable.");
    }
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, compte.creatorId);
    // Rattachement RÉSULTANT (après application des args) : la garde « géré ⇒
    // créatrice » est évaluée sur l'ÉTAT CIBLE, pas sur l'état courant — sinon
    // détacher la créatrice d'un compte géré laisserait un managed orphelin.
    if (args.creatorId !== undefined && args.creatorId !== null) {
      const creator = await ctx.db.get(args.creatorId);
      if (!creator || creator.projectId !== ctx.projectId) {
        throw err(ERR.CREATOR_NOT_IN_PROJECT, "Créateur introuvable dans le projet.");
      }
      // Réassigner à une créatrice hors périmètre = donner le compte à
      // quelqu'un qu'on ne gère pas, puis le perdre de vue.
      await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, args.creatorId);
    } else if (args.creatorId === null) {
      // Détacher = rendre le compte INTERNE : même motif que `createCompte`.
      await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, null);
    }
    const nextCreatorId =
      args.creatorId === undefined
        ? compte.creatorId
        : (args.creatorId ?? undefined);
    const nextManagedByAdmin =
      args.managedByAdmin ?? compte.managedByAdmin ?? false;
    if (nextManagedByAdmin && nextCreatorId === undefined) {
      throw err(ERR.MANAGED_ACCOUNT_NEEDS_CREATOR, "Un compte géré par l'équipe doit être rattaché à un créateur.");
    }

    // RENOMMAGE — le handle est réécrit SUR LES PUBLICATIONS, pas refusé.
    //
    // `publications.compte` est une chaîne (le handle), pas une clé étrangère :
    // renommer le compte sans toucher aux publications les rendait orphelines,
    // et le garde-fou d'origine bloquait donc purement et simplement le
    // renommage dès qu'un compte avait de l'historique. Sur Snytch, cela
    // enfermait par exemple `@Cintia_secretacc` dans sa majuscule.
    //
    // ⚠️ LA PLATEFORME FAIT PARTIE DE LA CIBLE. Un même pseudo vit sur TikTok ET
    // sur Instagram (`@ja.deotn`), et ce sont deux comptes : réécrire toutes les
    // publications d'un handle emporterait celles de l'autre plateforme. On ne
    // touche donc qu'à `(compte, plateforme)` — la même identité que la clé
    // d'unicité de la table et que la mesure (cf comptePerfKey).
    if (args.handle !== undefined && args.handle !== compte.handle) {
      await renameCompteHandleCore(ctx, ctx.projectId, compte, args.handle);
    }

    const update: Record<string, unknown> = {};
    if (args.handle !== undefined) update.handle = args.handle;
    // Lien du profil : chaîne = poser, `null` ou vide = retirer (le clic
    // retombe alors sur le @), absent = ne pas toucher.
    if (args.url !== undefined) update.url = normalizeCompteUrl(args.url);
    if (args.notes !== undefined) update.notes = args.notes;
    if (args.personneId !== undefined) {
      update.personneId =
        args.personneId === null ? undefined : args.personneId;
    }
    if (args.managedByAdmin !== undefined) {
      update.managedByAdmin = args.managedByAdmin;
    }
    if (args.creatorId !== undefined) {
      // null → compte INTERNE (unset), Id → nouvelle propriétaire.
      update.creatorId = args.creatorId === null ? undefined : args.creatorId;
    }
    if (args.targetCountry !== undefined) {
      // null → « non défini » (unset) ; sinon code validé (countryValidator).
      update.targetCountry =
        args.targetCountry === null ? undefined : args.targetCountry;
      // Un pays CHANGÉ ici l'est par l'équipe ; inchangé, il garde sa
      // provenance (« choisi par le créateur » ne disparaît pas parce qu'on a
      // enregistré la fiche pour autre chose).
      if ((args.targetCountry ?? undefined) !== compte.targetCountry) {
        update.targetCountrySource = args.targetCountry === null ? undefined : "admin";
      }
    }

    // Chantier D — changement de PLATEFORME : VIERGE uniquement (sinon le
    // tracking des publications passées serait faussé). Reset du warmup : la
    // durée effective dépend de la plateforme → le compteur de checks repart
    // proprement (dailyChecks vidés, targetDays = défaut de la NOUVELLE
    // plateforme ; warmupStartedAt re-amorcé si le compte est en warmup).
    if (args.plateforme !== undefined && args.plateforme !== compte.plateforme) {
      if (await compteInUse(ctx, ctx.projectId, compte)) {
        throw err(
          ERR.ACCOUNT_PLATFORM_LOCKED,
          "Impossible de changer la plateforme d'un compte déjà utilisé — archive-le et le créateur en déclare un nouveau.",
        );
      }
      const finalHandle = args.handle ?? compte.handle;
      const samePlatform = await ctx.db
        .query("comptes")
        .withIndex("by_project_plateforme", (q) =>
          q.eq("projectId", ctx.projectId).eq("plateforme", args.plateforme!),
        )
        .collect();
      if (samePlatform.some((c) => c._id !== id && c.handle === finalHandle)) {
        throw err(ERR.ACCOUNT_ALREADY_EXISTS, `Le compte ${finalHandle} existe déjà sur ${args.plateforme}.`, { handle: finalHandle, platform: args.plateforme });
      }
      update.plateforme = args.plateforme;
      const proto = compte.warmupProtocol;
      update.warmupProtocol = {
        keywords: proto?.keywords ?? [],
        instructions: proto?.instructions ?? "",
        targetDays: defaultTargetDays(args.plateforme, days),
        dailyChecks: [],
        updatedAt: Date.now(),
      };
      if (effectiveStatus(compte) === "warmup") {
        update.warmupStartedAt = Date.now();
      }
    }

    // Statut cible : status explicite prioritaire, sinon legacy actif mappé.
    const targetStatus: CompteStatus | undefined =
      args.status ??
      (args.actif !== undefined
        ? args.actif
          ? "actif"
          : "archived"
        : undefined);

    if (targetStatus !== undefined) {
      if (targetStatus === "warmup") {
        // Date requise : fournie en arg OU déjà présente (compte déjà warmup).
        const start =
          typeof args.warmupStartedAt === "number"
            ? args.warmupStartedAt
            : compte.warmupStartedAt;
        if (start === undefined || start === null) {
          throw err(ERR.WARMUP_START_REQUIRED, "Date de début warmup requise.");
        }
        update.warmupStartedAt = start;
      } else {
        // Transition vers un statut non-warmup → unset warmupStartedAt.
        update.warmupStartedAt = undefined;
      }
      update.status = targetStatus;
      // Legacy synchronisé (TD-017).
      update.actif = targetStatus === "actif";
      // ANCRE de phase — posée à la PREMIÈRE validation seulement (cf schema).
      // Le `?? undefined` du côté droit n'existe pas : on ne touche au champ que
      // s'il est absent, pour qu'une revalidation ne décale jamais la phase d'un
      // compte de clippeur déjà en croisière.
      if (targetStatus === "actif" && compte.validatedAt === undefined) {
        update.validatedAt = Date.now();
      }
    } else if (args.warmupStartedAt !== undefined) {
      // Édition de la date de warmup sans changer le statut.
      update.warmupStartedAt =
        args.warmupStartedAt === null ? undefined : args.warmupStartedAt;
    }

    await ctx.db.patch(id, update);

    // ─── PREMIER COMPTE VALIDÉ ⇒ LA FICHE SORT DE L'ONBOARDING ───────────────
    // Le sens de l'onboarding est « elle n'a encore rien qui tourne » : dès qu'un
    // de ses comptes est en service, ce statut ment. On l'écrit ICI, sur la
    // transition, plutôt que de le dériver à la lecture — le statut est édité à
    // la main (pause, départ), donc il doit rester une VALEUR, pas un calcul.
    // Sans effet si la fiche n'est pas en onboarding (cf shouldAutoActivateCreator).
    // Propriétaire APRÈS le patch : la même mutation peut réassigner le compte
    // (args.creatorId), et c'est la nouvelle propriétaire qui vient d'avoir un
    // compte en service, pas l'ancienne.
    const owner =
      args.creatorId !== undefined
        ? (args.creatorId ?? undefined)
        : compte.creatorId;
    if (targetStatus === "actif" && owner) {
      await activateCreatorOnAccountValidated(ctx, owner);
    }
  },
});

/**
 * Chantier D — suppression SSI le compte est VIERGE (compteUsage = aucune
 * référence : pas de target d'assignment, publication, snapshot, ni lineItem de
 * paiement). Sinon REJET (archivage à la place) — jamais de cascade qui
 * orphelinerait des publications/paiements.
 */
export const deleteCompte = permissionMutation("accounts.manage")({
  args: { id: v.id("comptes") },
  handler: async (ctx, args) => {
    const compte = await ctx.db.get(args.id);
    if (!compte || compte.projectId !== ctx.projectId) {
      throw err(ERR.ACCOUNT_NOT_FOUND, "Compte introuvable.");
    }
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, compte.creatorId);
    const usage = await compteUsage(ctx, ctx.projectId, compte);
    if (usage.inUse) {
      throw err(
        ERR.ACCOUNT_IN_USE,
        `Ce compte est utilisé (${usage.assignments} assignment(s), ${usage.publications} publication(s), ${usage.payments} ligne(s) de paiement) — tu ne peux pas le supprimer, archive-le plutôt.`,
        {
          assignments: usage.assignments,
          publications: usage.publications,
          payments: usage.payments,
        },
      );
    }
    await purgeCompteAvatar(ctx, compte);
    await ctx.db.delete(args.id);
  },
});

/**
 * Chantier D — archive un compte (admin). Statut "archived" → exclu des cibles
 * d'assignment (isAccountAvailable) et de la notif warmup créateur
 * (countMyWarmupDue) ; warmup GELÉ (warmupStartedAt unset). Données passées
 * (publications/paiements) intactes. Toujours autorisé (vierge ou utilisé).
 */
export const archiveCompte = permissionMutation("accounts.manage")({
  args: { id: v.id("comptes") },
  handler: async (ctx, { id }) => {
    const compte = await ctx.db.get(id);
    if (!compte || compte.projectId !== ctx.projectId) {
      throw err(ERR.ACCOUNT_NOT_FOUND, "Compte introuvable.");
    }
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, compte.creatorId);
    await ctx.db.patch(id, {
      status: "archived",
      actif: false,
      warmupStartedAt: undefined,
    });
    return { ok: true };
  },
});

/**
 * FILE DE VALIDATION — comptes déclarés par un CLIPPEUR, en attente de la
 * décision admin.
 *
 * Critère : statut `warmup` ET pas encore d'ancre de phase (`validatedAt`). Les
 * deux, parce qu'ils ne disent pas la même chose — un compte remis en chauffe
 * par `restartWarmup` a bien perdu son ancre et doit REPASSER par la file, alors
 * qu'un compte simplement archivé puis réactivé garde la sienne et n'y revient
 * pas.
 *
 * PROPRIÉTAIRE CLIPPEUR UNIQUEMENT. Un compte de partenaire en warmup n'est pas
 * « à valider » : son warmup se termine par des CHECKS RÉELS, pas par une
 * décision (arbitrage D3). Le mélanger ici transformerait la file en liste de
 * tous les warmups en cours du projet.
 *
 * Chaque ligne porte son audit de pseudo (cf convex/handleHygiene) — calculé
 * SERVEUR parce qu'il a besoin du nom du projet et de la liste des talents, que
 * l'écran des comptes ne charge pas.
 */
export const listComptesAValider = permissionQuery("accounts.manage")({
  args: {},
  handler: async (ctx) => {
    const project = await ctx.db.get(ctx.projectId);
    const creators = await ctx.db
      .query("creators")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    const creatorMap = new Map(creators.map((c) => [c._id, c]));
    // Noms du produit : le projet et son slug, jamais une liste saisie — elle
    // serait périmée au premier renommage.
    const productNames = [project?.name, project?.slug].filter(
      (x): x is string => typeof x === "string" && x.length > 0,
    );
    const talentNames = creators
      .filter((c) => resolveCreatorKind(c.kind) === "talent")
      .map((c) => c.name);

    const comptes = await ctx.db
      .query("comptes")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    const scope = await creatorScopeFor(ctx, ctx.userId, ctx.projectId);

    return comptes
      .filter((c) => {
        if (!isInCreatorScope(scope, c.creatorId)) return false;
        if (effectiveStatus(c) !== "warmup") return false;
        if (c.validatedAt !== undefined) return false;
        if (!c.creatorId) return false;
        const owner = creatorMap.get(c.creatorId);
        return owner !== undefined && resolveCreatorKind(owner.kind) === "clipper";
      })
      .map((c) => ({
        _id: c._id,
        handle: c.handle,
        plateforme: c.plateforme,
        url: c.url ?? null,
        declaredAt: c._creationTime,
        clipperName: c.creatorId
          ? (creatorMap.get(c.creatorId)?.name ?? "—")
          : "—",
        audit: auditCompteHandle(c.handle, { productNames, talentNames }),
      }))
      .sort((a, b) => a.declaredAt - b.declaredAt);
  },
});

/**
 * REFUSE un compte de la file de validation (admin). Archive + horodate + motif.
 *
 * Le refus n'a pas de statut à lui : il ARCHIVE, en réutilisant le statut
 * terminal existant. Ajouter un littéral « refusé » à l'union `status` la ferait
 * traverser effectiveStatus, les badges, les filtres, isAccountAvailable et
 * isSelectableForPublication — soit le chemin PARTENAIRE modifié pour un besoin
 * clippeur. Les deux champs additifs suffisent à distinguer les deux morts.
 *
 * Le MOTIF est obligatoire, comme sur un refus de vidéo (`reviewVideoReject`) :
 * un refus sans raison ne s'explique pas au clippeur, et ne s'explique plus à
 * soi-même trois semaines plus tard.
 *
 * IDEMPOTENT sur un compte déjà refusé (on ne réécrit ni la date ni le motif —
 * le premier refus est celui qui compte). Un compte déjà archivé pour une autre
 * raison peut être refusé : c'est une qualification, pas une transition.
 */
export const refuseCompte = permissionMutation("accounts.manage")({
  args: { id: v.id("comptes"), reason: v.string() },
  handler: async (ctx, { id, reason }) => {
    const compte = await ctx.db.get(id);
    if (!compte || compte.projectId !== ctx.projectId) {
      throw err(ERR.ACCOUNT_NOT_FOUND, "Compte introuvable.");
    }
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, compte.creatorId);
    const motif = reason.trim();
    if (motif.length === 0) {
      throw err(ERR.REJECTION_REASON_REQUIRED, "Un motif de refus est requis.");
    }
    if (compte.refusedAt !== undefined) {
      return { ok: true, alreadyRefused: true };
    }
    await ctx.db.patch(id, {
      status: "archived",
      actif: false,
      // Même geste qu'archiveCompte : le warmup est gelé, pas poursuivi.
      warmupStartedAt: undefined,
      refusedAt: Date.now(),
      refusedReason: motif,
    });
    return { ok: true, alreadyRefused: false };
  },
});

/** Réactive un compte archivé → "actif" (action ADMIN ; le créateur ne peut pas). */
export const unarchiveCompte = permissionMutation("accounts.manage")({
  args: { id: v.id("comptes") },
  handler: async (ctx, { id }) => {
    const compte = await ctx.db.get(id);
    if (!compte || compte.projectId !== ctx.projectId) {
      throw err(ERR.ACCOUNT_NOT_FOUND, "Compte introuvable.");
    }
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, compte.creatorId);
    if (effectiveStatus(compte) !== "archived") return { ok: true };
    await ctx.db.patch(id, {
      status: "actif",
      actif: true,
      // Même règle que updateCompte : ancre posée si elle manque, jamais
      // réécrite. Désarchiver n'est pas revalider — un compte archivé trois mois
      // puis remis en service garde sa phase, il n'a pas été réchauffé.
      ...(compte.validatedAt === undefined
        ? { validatedAt: Date.now() }
        : {}),
      // Réactiver, c'est revenir sur le refus : la trace part avec lui. La
      // laisser ferait afficher « refusé le … » sur un compte en service.
      refusedAt: undefined,
      refusedReason: undefined,
    });
    // Désarchiver, c'est remettre le compte en service : même conséquence que la
    // validation initiale sur une fiche restée en onboarding.
    if (compte.creatorId) {
      await activateCreatorOnAccountValidated(ctx, compte.creatorId);
    }
    return { ok: true };
  },
});

/**
 * RELANCE le warmup d'un compte (admin only, scopé projet). Le compte repasse
 * en statut "warmup" avec un warmup NEUF de la durée plateforme courante
 * (defaultTargetDays = 7 pour TikTok/YouTube), compteur de checks remis à zéro
 * et warmupStartedAt = now — EXACTEMENT comme un warmup initial (cf
 * declareCompte). keywords/instructions du protocole sont CONSERVÉS (config du
 * compte, pas une progression). Effet immédiat : isAccountAvailable repasse à
 * false → le compte redevient warmup-gated (ni cible d'assignment, ni
 * publication possible) tant que les N checks ne sont pas posés. NE TOUCHE NI
 * les publications NI les assignments existants : ça ne fait que ré-échauffer.
 */
export const restartWarmup = permissionMutation("accounts.manage")({
  args: { id: v.id("comptes") },
  handler: async (ctx, { id }) => {
    // Barème de warmup DU PROJET — `defaultTargetDays` l'exige.
    const days = await warmupDaysFor(ctx, ctx.projectId);
    const compte = await ctx.db.get(id);
    if (!compte || compte.projectId !== ctx.projectId) {
      throw err(ERR.ACCOUNT_NOT_FOUND, "Compte introuvable.");
    }
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, compte.creatorId);
    const now = Date.now();
    const proto = compte.warmupProtocol;
    const targetDays = defaultTargetDays(compte.plateforme, days);
    await ctx.db.patch(id, {
      status: "warmup",
      // Legacy synchronisé (TD-017) : un compte en warmup n'est pas "actif".
      actif: false,
      warmupStartedAt: now,
      // SEUL endroit qui efface l'ancre de phase. Relancer le warmup, c'est dire
      // « ce compte repart de zéro » : sans cet effacement, un compte validé il y
      // a 20 jours, remis en chauffe puis revalidé, repartirait à 2 posts/jour
      // sur un compte fraîchement réchauffé. Sans effet sur les partenaires (la
      // garde de quota ne les regarde pas).
      validatedAt: undefined,
      warmupProtocol: {
        keywords: proto?.keywords ?? [],
        instructions: proto?.instructions ?? "",
        targetDays,
        dailyChecks: [],
        updatedAt: now,
      },
    });
    return { ok: true, targetDays };
  },
});

/** Normalise un handle : trim + préfixe @ (convention CompteDialog). */
export function normalizeHandle(h: string): string {
  const t = h.trim();
  if (!t) return "";
  return t.startsWith("@") ? t : `@${t}`;
}

// ─── P5 — Protocole de warmup (admin) ────────────────────────────────────────

/**
 * Édite le protocole de warmup d'un compte (keywords / instructions /
 * targetDays). Préserve dailyChecks. Les keywords sont trim + dédupliqués DANS
 * le compte ; non vides, ils REMPLACENT la liste de son pays pour ce compte (insensible à la casse, garde la 1re forme). AUCUNE contrainte
 * d'unicité inter-comptes : un même mot-clé peut être partagé entre plusieurs
 * comptes (la règle « unique par compte dans le projet » a été retirée — elle
 * bloquait l'admin qui assigne des niches communes aux comptes d'un créateur).
 */
export const updateWarmupProtocol = permissionMutation("accounts.manage")({
  args: {
    id: v.id("comptes"),
    keywords: v.optional(v.array(v.string())),
    instructions: v.optional(v.string()),
    targetDays: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    // Barème de warmup DU PROJET — `defaultTargetDays` l'exige.
    const days = await warmupDaysFor(ctx, ctx.projectId);
    const compte = await ctx.db.get(args.id);
    if (!compte || compte.projectId !== ctx.projectId) {
      throw err(ERR.ACCOUNT_NOT_FOUND, "Compte introuvable.");
    }
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, compte.creatorId);
    const current = compte.warmupProtocol ?? {
      keywords: [],
      instructions: "",
      targetDays: defaultTargetDays(compte.plateforme, days),
      dailyChecks: [],
      updatedAt: Date.now(),
    };

    // Trim + dedupe intra-compte (insensible à la casse, garde la 1re forme).
    // Pas d'unicité inter-comptes : un mot-clé peut servir sur plusieurs comptes.
    // Une liste VIDE remet le compte sur la liste du pays qu'il vise.
    const keywords =
      args.keywords !== undefined ? cleanWarmupKeywords(args.keywords) : current.keywords;

    const targetDays = args.targetDays ?? current.targetDays;
    if (!Number.isInteger(targetDays) || targetDays < 1 || targetDays > 60) {
      throw err(ERR.WARMUP_DURATION_INVALID, "La durée cible doit être un entier entre 1 et 60.");
    }
    const instructions = args.instructions ?? current.instructions;

    await ctx.db.patch(args.id, {
      warmupProtocol: {
        keywords,
        instructions,
        targetDays,
        dailyChecks: current.dailyChecks,
        updatedAt: Date.now(),
      },
    });
  },
});

/**
 * Listes de mots-clés de warmup PAR PAYS, pour la fiche compte : elle montre la
 * liste que suit le compte (celle du pays qu'il vise) et ce que proposerait
 * « Donner un pays ». Lecture seule ici ; les listes s'écrivent dans le réglage
 * du projet (projects.setWarmupKeywordLists, droit project.settings).
 */
export const warmupKeywordListsForCompte = permissionQuery("accounts.manage")({
  args: {},
  handler: async (ctx) => {
    const { listes, pays } = await warmupListesDuProjet(ctx, ctx.projectId);
    return { listes, pays };
  },
});

/**
 * DONNER UN PAYS à un compte (décision du 2026-12-10) : il reçoit aussitôt la
 * liste de mots-clés de ce pays. C'est le VRAI pays visé du compte qui est
 * écrit — le même que dans « Modifier le compte » —, donc l'onglet Pays et les
 * répartitions par marché le suivent aussi.
 */
export const donnerUnPays = permissionMutation("accounts.manage")({
  args: { id: v.id("comptes"), country: countryValidator },
  handler: async (ctx, { id, country }) => {
    const compte = await ctx.db.get(id);
    if (!compte || compte.projectId !== ctx.projectId) {
      throw err(ERR.ACCOUNT_NOT_FOUND, "Compte introuvable.");
    }
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, compte.creatorId);
    await ctx.db.patch(id, { targetCountry: country, targetCountrySource: "admin" });
  },
});

// ─── Bio à mettre (par compte) ───────────────────────────────────────────────

type BioStatus = "to_apply" | "applied";

interface BioState {
  bioToApply?: string;
  bioStatus?: BioStatus;
  bioUpdatedAt?: number;
  bioAppliedAt?: number;
}
interface BioPatch {
  bioToApply?: string | undefined;
  bioStatus?: BioStatus | undefined;
  bioUpdatedAt?: number | undefined;
  bioAppliedAt?: number | undefined;
}

/**
 * ⚠️ A6 (cross-tsconfig) — DUPLIQUÉ à l'identique de lib/account-bio.computeBioPatch
 * (convex/ ne peut pas importer lib/). Toute évolution doit être répliquée des
 * deux côtés ; la logique est testée côté lib (vitest) + e2e. Décide le patch
 * résultant quand l'admin enregistre `rawBio` : pose/modif → "to_apply" (+ purge
 * bioAppliedAt) ; même texte → no-op ; bio vidée → efface tout.
 */
function computeBioPatch(
  current: BioState,
  rawBio: string,
  now: number,
): BioPatch | null {
  const bio = rawBio.trim();
  if (bio.length === 0) {
    if (current.bioToApply === undefined) return null;
    return {
      bioToApply: undefined,
      bioStatus: undefined,
      bioUpdatedAt: undefined,
      bioAppliedAt: undefined,
    };
  }
  if (current.bioToApply === bio && current.bioStatus !== undefined) {
    return null;
  }
  return {
    bioToApply: bio,
    bioStatus: "to_apply",
    bioUpdatedAt: now,
    bioAppliedAt: undefined,
  };
}

/**
 * Admin — définit/modifie la « bio à mettre » d'un compte (scopé projet). Toute
 * bio NOUVELLE ou MODIFIÉE repasse le compte en "to_apply" (le créateur devra
 * re-confirmer) ; re-sauver le même texte est un no-op ; vider la bio l'efface.
 * Garanti SERVEUR via computeBioPatch (pas seulement l'UI).
 */
export const setAccountBio = permissionMutation("accounts.manage")({
  args: { id: v.id("comptes"), bio: v.string() },
  handler: async (ctx, { id, bio }) => {
    const compte = await ctx.db.get(id);
    if (!compte || compte.projectId !== ctx.projectId) {
      throw err(ERR.ACCOUNT_NOT_FOUND, "Compte introuvable.");
    }
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, compte.creatorId);
    const patch = computeBioPatch(compte, bio, Date.now());
    if (patch !== null) await ctx.db.patch(id, patch);
  },
});

/**
 * Créateur — confirme avoir appliqué la bio sur son vrai compte social →
 * "applied" + bioAppliedAt = now. Strictement scopé : le compte doit appartenir
 * au créateur authentifié (creatorId) ET avoir une bio en attente. Idempotent si
 * déjà appliquée. Un créateur ne peut JAMAIS confirmer le compte d'un autre.
 */
export const confirmAccountBioApplied = creatorMutation({
  args: { id: v.id("comptes") },
  handler: async (ctx, { id }) => {
    const compte = await ctx.db.get(id);
    if (
      !compte ||
      compte.projectId !== ctx.projectId ||
      compte.creatorId !== ctx.creatorId
    ) {
      throw err(ERR.ACCOUNT_NOT_FOUND, "Compte introuvable.");
    }
    if (compte.bioToApply === undefined || compte.bioStatus === undefined) {
      throw err(ERR.NO_BIO_TO_APPLY, "Aucune bio à appliquer sur ce compte.");
    }
    if (compte.bioStatus === "applied") return; // idempotent
    await ctx.db.patch(id, { bioStatus: "applied", bioAppliedAt: Date.now() });
  },
});

// ─── P5 — Portail créateur (creatorQuery / creatorMutation) ───────────────────
//
// Lecture des écrans portail : helpers PURS de données (ctx.db + projectId +
// creatorId explicites) appelés à la fois par la creatorQuery (créateur sur SA
// fiche) ET par l'adminViewAsQuery (admin « voir l'espace d'un créateur »,
// lecture seule scopée projet). MÊME code → 0 duplication, le chemin créateur
// normal est inchangé (le helper reçoit ctx.creatorId résolu par requireCreator).

async function comptesForCreator(
  ctx: QueryCtx,
  projectId: Id<"projects">,
  creatorId: Id<"creators">,
) {
  const comptes = await ctx.db
    .query("comptes")
    .withIndex("by_project_creator", (q) =>
      q.eq("projectId", projectId).eq("creatorId", creatorId),
    )
    .collect();
  // Durée RÉSOLUE côté serveur (cf listComptes) : le portail la lit, il ne la
  // recalcule pas.
  const days = await warmupDaysFor(ctx, projectId);
  const now = Date.now();
  // Fuseau de la créatrice : `dueToday` doit répondre « aujourd'hui » au sens
  // où ELLE le vit, sinon le portail réaffiche « à cocher » un jour de trop.
  const tz = await creatorZoneOnly(ctx, creatorId);
  // Régime STRICT (réglage du projet) : un compte en warmup, même terminé, n'est pas
  // publiable tant que l'admin ne l'a pas repassé actif. Résolu SERVEUR, comme
  // targetDays / dueToday juste en dessous.
  const strict = await isStrictAccountValidationFor(ctx, projectId);
  // Listes de mots-clés par pays : lues ici, jamais recopiées sur les comptes.
  const listesParPays = (await ctx.db.get(projectId))?.warmupKeywordsByCountry;
  return comptes
    .sort((a, b) => a.handle.localeCompare(b.handle, "fr", { sensitivity: "base" }))
    .map((c) => {
      const warmupLike = {
        plateforme: c.plateforme,
        warmupProtocol: c.warmupProtocol,
      };
      return {
        ...c,
        targetDays: effectiveTargetDays(warmupLike, days),
        warmupDone: isWarmupComplete(warmupLike, days),
        // DISPONIBLE pour publier — MÊME prédicat que `validateTargets` côté
        // écriture (`isAccountAvailable`, régime strict inclus). Servi plutôt
        // que redérivé côté client : un calcul parallèle finirait par proposer
        // un compte que le serveur refuse ensuite, et c'est exactement le
        // défaut que `dueToday` a été ajouté pour corriger.
        disponible: isAccountAvailable(c, days, { strict }),
        // Check dû aujourd'hui : servi lui aussi, pour la même raison — le
        // portail affichait « à cocher » sur un calcul client parallèle.
        dueToday:
          effectiveStatus(c) === "warmup" &&
          mustCheckToday(warmupLike, days, now, tz),
        // « Déjà coché aujourd'hui » — servi pour la MÊME raison que dueToday.
        // Le calculer côté écran le ferait dans le fuseau du NAVIGATEUR : une
        // créatrice à New York verrait le bouton se réarmer à 20 h locales,
        // alors que le serveur refuserait le check.
        doneToday: checkedToday(c.warmupProtocol?.dailyChecks ?? [], now, tz),
        // Fuseau retenu pour ces calculs (null = à définir).
        creatorTimezone: tz,
        // Mots-clés à rechercher, RÉSOLUS serveur : ceux du compte s'il en a,
        // sinon la liste du pays qu'il vise — le portail n'a pas à connaître
        // la règle. Sans pays, ou pays sans liste : aucun.
        ...(() => {
          const r = effectiveWarmupKeywords(
            c.warmupProtocol?.keywords,
            c.targetCountry,
            listesParPays,
          );
          // `source` dit au portail QUOI afficher sans liste : « l'équipe
          // prépare tes mots-clés pour … » (pays sans liste) ou « Choisir le
          // pays » (aucun pays).
          return { warmupKeywords: r.keywords, warmupKeywordsSource: r.source };
        })(),
      };
    });
}

// Comptes GÉRÉS exclus : c'est l'équipe qui coche leur warmup, jamais la
// créatrice → ils ne doivent JAMAIS peser dans ses compteurs / notifs à faire.
function warmupDueCount(
  comptes: Doc<"comptes">[],
  days: WarmupTargetDays,
  now: number,
  tz: CreatorZone,
) {
  return comptes.filter(
    (c) =>
      !c.managedByAdmin &&
      effectiveStatus(c) === "warmup" &&
      mustCheckToday(c, days, now, tz),
  ).length;
}

function warmupInProgressCount(
  comptes: Doc<"comptes">[],
  days: WarmupTargetDays,
) {
  return comptes.filter(
    (c) =>
      !c.managedByAdmin &&
      effectiveStatus(c) === "warmup" &&
      !isWarmupComplete(
        { plateforme: c.plateforme, warmupProtocol: c.warmupProtocol },
        days,
      ),
  ).length;
}

/** Comptes du créateur courant UNIQUEMENT (filtré serveur par ctx.creatorId). */
export const listMyComptes = creatorQuery({
  args: {},
  handler: async (ctx) => comptesForCreator(ctx, ctx.projectId, ctx.creatorId),
});

/** ADMIN view-as — comptes du créateur ciblé (lecture seule, scopé projet). */
export const listComptesAsAdmin = adminViewAsQuery({
  args: {},
  handler: async (ctx) => comptesForCreator(ctx, ctx.projectId, ctx.creatorId),
});

/**
 * Cœur de la DÉCLARATION d'un compte — PARTAGÉ par les trois points d'entrée :
 * la créatrice partenaire (`declareCompte`), l'admin sur un compte tenu par
 * l'équipe (`declareManagedCompte`) et le clippeur (`declareClipperCompte`).
 * La reprise d'un compte d'un autre projet (convex/comptesAutreProjet) part du
 * même document, puis y ajoute ce que l'autre projet sait déjà.
 *
 * POURQUOI UN CŒUR. Les deux premiers étaient déjà des quasi-copies ; en écrire
 * une troisième garantissait la divergence. Le document produit doit rester
 * IDENTIQUE pour les trois — statut "warmup", `actif: false`, protocole
 * initialisé au défaut de la plateforme — parce que le gate strict #98
 * (`isAccountAvailable`) et `effectiveStatus` le lisent de la même façon quel
 * que soit le propriétaire.
 *
 * ⚠️ Le compte de CLIPPEUR reçoit le MÊME `warmupProtocol` que les autres, alors
 * que sa phase se dérive d'une date (arbitrage D3) et qu'il ne cochera jamais de
 * check. C'est volontaire : diverger sur la FORME du document ferait ressurgir
 * ailleurs le faux positif que la PR 5 vient de corriger sur
 * `digest_warmup_late`. Ce sont les LECTEURS qui excluent les comptes de
 * clippeur des compteurs de checks, pas le document qui change de forme.
 *
 * Le seul écart entre les trois est l'appartenance et le MODE opératoire, portés
 * par `owner`. `managedByAdmin` est ajouté par spread CONDITIONNEL : poser la clé
 * à `undefined` n'est pas la même chose que ne pas la poser.
 */
export async function declareCompteCore(
  ctx: MutationCtx,
  projectId: Id<"projects">,
  args: {
    plateforme: Plateforme;
    handle: string;
    url?: string;
    targetCountry?: Infer<typeof countryValidator>;
  },
  owner: { creatorId: Id<"creators">; managedByAdmin?: boolean },
): Promise<Id<"comptes">> {
  const handle = normalizeHandle(args.handle);
  if (!handle || handle === "@") {
    throw err(ERR.HANDLE_REQUIRED, "Handle requis.");
  }
  const samePlatform = await ctx.db
    .query("comptes")
    .withIndex("by_project_plateforme", (q) =>
      q.eq("projectId", projectId).eq("plateforme", args.plateforme),
    )
    .collect();
  if (samePlatform.some((c) => c.handle === handle)) {
    throw err(ERR.ACCOUNT_ALREADY_EXISTS, `Le compte ${handle} existe déjà sur ${args.plateforme}.`, { handle, platform: args.plateforme });
  }
  const now = Date.now();
  return await ctx.db.insert("comptes", {
    projectId,
    handle,
    plateforme: args.plateforme,
    notes: "",
    url: args.url?.trim() || undefined,
    // Pays visé, choisi à la déclaration : c'est lui qui donne au compte sa
    // liste de mots-clés de warmup, dès maintenant. Absent = aucun pays.
    // Seul le créateur le passe ici : il est « choisi par le créateur ».
    ...(args.targetCountry
      ? { targetCountry: args.targetCountry, targetCountrySource: "creator" as const }
      : {}),
    creatorId: owner.creatorId,
    ...(owner.managedByAdmin ? { managedByAdmin: true as const } : {}),
    status: "warmup",
    warmupStartedAt: now,
    actif: false,
    warmupProtocol: {
      keywords: [],
      instructions: "",
      targetDays: defaultTargetDays(
        args.plateforme,
        await warmupDaysFor(ctx, projectId),
      ),
      dailyChecks: [],
      updatedAt: now,
    },
  });
}

/**
 * Déclaration d'un compte par le créateur (plateforme, handle, URL). Créé en
 * "warmup", warmupStartedAt = now, lié à SA fiche, protocole initialisé avec
 * targetDays au défaut plateforme. Dedup (handle, plateforme) dans le projet.
 */
export const declareCompte = creatorMutation({
  args: {
    plateforme: plateformeValidator,
    handle: v.string(),
    url: v.optional(v.string()),
    // Pays que vise le compte (liste fermée) : il reçoit la liste de
    // mots-clés de warmup de ce pays. Facultatif — l'admin peut aussi le donner.
    targetCountry: v.optional(countryValidator),
  },
  handler: async (ctx, args) =>
    declareCompteCore(ctx, ctx.projectId, args, { creatorId: ctx.creatorId }),
});

/**
 * Le champ « Pays de ton audience » de la déclaration : le pays pré-rempli
 * (celui de son autre compte le plus récent qui en a un ; null pour un premier
 * compte) et « Les plus choisis » (pays des comptes du projet). Seuls des
 * codes pays sortent : rien sur les autres créateurs.
 */
export const paysPourDeclarer = creatorQuery({
  args: {},
  handler: async (ctx) => {
    const projet = await ctx.db
      .query("comptes")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    return {
      prerempli: paysPrerempli(projet.filter((c) => c.creatorId === ctx.creatorId)),
      plusChoisis: paysLesPlusChoisis(projet.filter((c) => effectiveStatus(c) !== "archived")),
    };
  },
});

/**
 * Le créateur CHOISIT LE PAYS d'un compte déclaré sans (avant le 2026-12-10,
 * ou depuis l'accueil). Une seule fois : un pays déjà posé — par lui ou par
 * l'équipe — ne se change plus que côté admin.
 */
export const choisirPaysDuCompte = creatorMutation({
  args: { id: v.id("comptes"), country: countryValidator },
  handler: async (ctx, { id, country }) => {
    const compte = await ctx.db.get(id);
    if (!compte || compte.projectId !== ctx.projectId || compte.creatorId !== ctx.creatorId) {
      throw err(ERR.ACCOUNT_NOT_FOUND, "Compte introuvable.");
    }
    if (compte.targetCountry) {
      throw err(
        ERR.COUNTRY_ALREADY_CHOSEN,
        "Le pays de ce compte est déjà choisi : seule l'équipe peut le changer.",
      );
    }
    await ctx.db.patch(id, { targetCountry: country, targetCountrySource: "creator" });
  },
});

/**
 * Déclaration d'un compte par le CLIPPEUR. Même document qu'une déclaration de
 * créatrice : il arrive en "warmup", donc invisible des cibles publiables tant
 * que l'admin ne l'a pas validé (régime strict #98) — et c'est cette validation
 * qui pose `validatedAt`, l'ancre de sa phase (PR 3).
 *
 * ⚠️ Un wrapper distinct, PAS un élargissement de `creatorMutation` :
 * `requireCreator` repousse les nouveaux rôles PAR CONCEPTION (PR 1), et le
 * relâcher toucherait le chemin partenaire pour un besoin clippeur.
 */
export const declareClipperCompte = clipperMutation({
  args: {
    plateforme: plateformeValidator,
    handle: v.string(),
    url: v.optional(v.string()),
  },
  handler: async (ctx, args) =>
    declareCompteCore(ctx, ctx.projectId, args, { creatorId: ctx.creatorId }),
});

/**
 * SES comptes, tels que le clippeur doit les lire : où il en est, et ce qu'il
 * peut publier aujourd'hui.
 *
 * On renvoie l'ANCRE (`validatedAt`) plutôt que la phase calculée : l'écran la
 * dérive avec `convex/accountPhase.ts`, le même module que la garde serveur. Un
 * calcul ici en ferait un second, qui dériverait de l'autre.
 *
 * `refusedAt`/`refusedReason` sortent aussi (PR 5) : un compte refusé est
 * archivé, et sans le motif le clippeur ne saurait pas quoi corriger.
 */
async function clipperComptesFor(
  ctx: QueryCtx,
  projectId: Id<"projects">,
  clipperId: Id<"creators">,
  days: WarmupTargetDays,
) {
  const strict = await isStrictAccountValidationFor(ctx, projectId);
  const comptes = await comptesForCreator(ctx, projectId, clipperId);
  return comptes.map((c) => ({
    _id: c._id,
    handle: c.handle,
    plateforme: c.plateforme,
    url: c.url ?? null,
    statut: effectiveStatus(c),
    /** L'ancre de phase — absente tant que l'admin n'a pas validé. */
    validatedAt: c.validatedAt ?? null,
    /** Publiable au sens du gate strict #98 (statut, pas quota du jour). */
    publiable: isAccountAvailable(c, days, { strict }),
    refusedAt: c.refusedAt ?? null,
    refusedReason: c.refusedReason ?? null,
  }));
}

/** SES comptes (filtre serveur par ctx.creatorId, jamais par un argument). */
export const listMyClipperComptes = clipperQuery({
  args: {},
  handler: async (ctx) =>
    clipperComptesFor(
      ctx,
      ctx.projectId,
      ctx.creatorId,
      await warmupDaysFor(ctx, ctx.projectId),
    ),
});

/** ADMIN observation — comptes du clippeur ciblé (lecture seule, scopé projet). */
export const listClipperComptesAsAdmin = adminViewAsClipperQuery({
  args: {},
  handler: async (ctx) =>
    clipperComptesFor(
      ctx,
      ctx.projectId,
      ctx.creatorId,
      await warmupDaysFor(ctx, ctx.projectId),
    ),
});

/**
 * Déclaration d'un compte GÉRÉ PAR L'ÉQUIPE (admin) rattaché à une créatrice.
 * Point d'écriture de comptes.creatorId à la CRÉATION côté admin (declareCompte,
 * côté créatrice, reste l'autre ; la RÉASSIGNATION d'un compte existant passe par
 * updateCompte.creatorId). L'appartenance = la créatrice ciblée (elle voit
 * scripts + Mes vidéos + perfs), le MODE = managedByAdmin:true (l'équipe coche le
 * warmup, soumet, publie). Créé en "warmup" (l'admin cochera puis activera) —
 * même init que declareCompte pour rester en phase avec le gate strict #98.
 */
export const declareManagedCompte = permissionMutation("accounts.manage")({
  args: {
    creatorId: v.id("creators"),
    plateforme: plateformeValidator,
    handle: v.string(),
    url: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const creator = await ctx.db.get(args.creatorId);
    if (!creator || creator.projectId !== ctx.projectId) {
      throw err(ERR.CREATOR_NOT_IN_PROJECT, "Créateur introuvable dans le projet.");
    }
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, creator._id);
    return declareCompteCore(ctx, ctx.projectId, args, {
      // Appartenance : la créatrice ciblée (comme declareCompte pose ctx.creatorId).
      creatorId: args.creatorId,
      // MODE opératoire : l'équipe tient physiquement le compte.
      managedByAdmin: true,
    });
  },
});

/**
 * Cœur du check warmup du jour — PARTAGÉ par le check CRÉATRICE (markWarmupCheck)
 * et le check ADMIN d'un compte géré (markWarmupCheckAsAdmin). Le compte est déjà
 * AUTORISÉ par l'appelant (appartenance créatrice OU compte géré du projet).
 * REFUSE un 2e check le même jour et un warmup déjà terminé — gardes serveur,
 * pas seulement UI. Chantier B : progression par checks RÉELS.
 *
 * ⚠️ « LE MÊME JOUR » = le jour de la CRÉATRICE, plus la journée UTC. C'est le
 * correctif du chantier fuseaux : à 21 h à New York, la journée UTC du lendemain
 * a déjà commencé — le check partait sur J+1, et celui du lendemain matin était
 * refusé. La créatrice perdait un jour de warmup à chaque fois qu'elle cochait
 * le soir. Cf docs/diagnostic-fuseaux.md.
 */
async function applyWarmupCheck(
  ctx: MutationCtx,
  compte: Doc<"comptes">,
  days: WarmupTargetDays,
  tz: CreatorZone,
): Promise<{ totalChecks: number }> {
  if (effectiveStatus(compte) !== "warmup") {
    throw err(ERR.ACCOUNT_NOT_IN_WARMUP, "Ce compte n'est plus en warmup.");
  }
  const now = Date.now();
  const protocol = compte.warmupProtocol ?? {
    keywords: [],
    instructions: "",
    targetDays: defaultTargetDays(compte.plateforme, days),
    dailyChecks: [],
    updatedAt: now,
  };
  if (
    isWarmupComplete(
      { plateforme: compte.plateforme, warmupProtocol: protocol },
      days,
    )
  ) {
    throw err(ERR.WARMUP_ALREADY_DONE, "Warmup déjà terminé — en attente de validation admin.");
  }
  if (checkedToday(protocol.dailyChecks, now, tz)) {
    throw err(ERR.WARMUP_CHECK_ALREADY_DONE, "Le check du jour est déjà fait.");
  }
  const jour = todayKey(now, tz);
  const dailyChecks = [...protocol.dailyChecks, jour];
  // TRACE (AT-002) — l'instant et le fuseau, à côté du jour. Jamais relus par la
  // logique : `dailyChecks` reste seul juge du décompte et de la garde 1/jour.
  const checkLog = [
    ...(protocol.checkLog ?? []),
    { day: jour, at: now, ...(tz ? { tz } : {}) },
  ];
  await ctx.db.patch(compte._id, {
    warmupProtocol: { ...protocol, dailyChecks, checkLog },
  });
  return { totalChecks: dailyChecks.length };
}

/**
 * Check warmup du jour (CRÉATRICE). Le compte doit lui appartenir ET être en
 * warmup. Un compte GÉRÉ par l'équipe est REFUSÉ ici : c'est l'admin qui coche
 * (markWarmupCheckAsAdmin) — la créatrice ne touche pas ces comptes.
 */
export const markWarmupCheck = creatorMutation({
  args: { id: v.id("comptes") },
  handler: async (ctx, args) => {
    const compte = await ctx.db.get(args.id);
    if (
      !compte ||
      compte.projectId !== ctx.projectId ||
      compte.creatorId !== ctx.creatorId
    ) {
      throw err(ERR.ACCOUNT_NOT_FOUND, "Compte introuvable.");
    }
    if (compte.managedByAdmin) {
      throw err(ERR.ACCOUNT_MANAGED_WARMUP, "Compte géré par l'équipe : le warmup est coché par l'admin.");
    }
    return applyWarmupCheck(
      ctx,
      compte,
      await warmupDaysFor(ctx, compte.projectId),
      // GEL au premier check : la déduction depuis le pays cesse d'être
      // recalculée à chaque lecture, donc de bouger quand on touche aux comptes.
      await ensureCreatorZone(ctx, ctx.creatorId),
    );
  },
});

/**
 * Check warmup du jour (ADMIN) d'un compte GÉRÉ. Même logique + garde 1-par-jour
 * que la créatrice, mais gaté sur compte.managedByAdmin + projectId (pas
 * d'appartenance créatrice requise : l'équipe tient le compte). Puis activation
 * via updateCompte status:"actif" (déjà dispo) → le gate strict #98 reste le
 * VRAI passage warmup → disponible.
 */
export const markWarmupCheckAsAdmin = permissionMutation("accounts.manage")({
  args: { id: v.id("comptes") },
  handler: async (ctx, args) => {
    const compte = await ctx.db.get(args.id);
    if (!compte || compte.projectId !== ctx.projectId) {
      throw err(ERR.ACCOUNT_NOT_FOUND, "Compte introuvable.");
    }
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, compte.creatorId);
    if (!compte.managedByAdmin) {
      throw err(ERR.ACCOUNT_NOT_MANAGED, "Ce compte n'est pas géré par l'équipe (le créateur coche son warmup).");
    }
    // ⚠️ Le fuseau est celui de la CRÉATRICE rattachée, pas celui de l'admin qui
    // clique : le compte est chauffé POUR elle, et son historique de checks doit
    // rester lisible dans une seule horloge — la sienne.
    return applyWarmupCheck(
      ctx,
      compte,
      await warmupDaysFor(ctx, compte.projectId),
      compte.creatorId ? await ensureCreatorZone(ctx, compte.creatorId) : null,
    );
  },
});

/**
 * Notif in-app créateur : nb de MES comptes ayant un warmup à faire/rattraper
 * AUJOURD'HUI (en warmup, non terminé par les checks, pas encore coché
 * aujourd'hui). Filtré serveur par creatorId. Compteur DÉRIVÉ (pas de table
 * notifications), pattern countMyToPublish.
 */
export const countMyWarmupDue = creatorQuery({
  args: {},
  handler: async (ctx) => {
    const comptes = await comptesForCreator(ctx, ctx.projectId, ctx.creatorId);
    return warmupDueCount(
      comptes,
      await warmupDaysFor(ctx, ctx.projectId),
      Date.now(),
      await creatorZoneOnly(ctx, ctx.creatorId),
    );
  },
});

/** ADMIN view-as — warmups à cocher aujourd'hui du créateur ciblé (lecture). */
export const countWarmupDueAsAdmin = adminViewAsQuery({
  args: {},
  handler: async (ctx) => {
    const comptes = await comptesForCreator(ctx, ctx.projectId, ctx.creatorId);
    return warmupDueCount(
      comptes,
      await warmupDaysFor(ctx, ctx.projectId),
      Date.now(),
      await creatorZoneOnly(ctx, ctx.creatorId),
    );
  },
});

/**
 * Notif in-app créateur : nb de MES comptes dont le warmup est EN COURS (en
 * warmup ET pas encore terminé par les checks), QU'UN CHECK SOIT DÛ AUJOURD'HUI
 * OU NON. Alimente le rappel PERMANENT du dashboard (« reviens le cocher chaque
 * jour ») — distinct de countMyWarmupDue qui ne compte que les checks à faire
 * AUJOURD'HUI. LECTURE seule, filtré serveur par creatorId : aucune écriture,
 * aucune dérivation calendaire (la complétion est fondée sur les checks réels).
 */
export const countMyWarmupInProgress = creatorQuery({
  args: {},
  handler: async (ctx) => {
    const comptes = await comptesForCreator(ctx, ctx.projectId, ctx.creatorId);
    return warmupInProgressCount(
      comptes,
      await warmupDaysFor(ctx, ctx.projectId),
    );
  },
});

/** ADMIN view-as — warmups EN COURS du créateur ciblé (lecture seule). */
export const countWarmupInProgressAsAdmin = adminViewAsQuery({
  args: {},
  handler: async (ctx) => {
    const comptes = await comptesForCreator(ctx, ctx.projectId, ctx.creatorId);
    return warmupInProgressCount(
      comptes,
      await warmupDaysFor(ctx, ctx.projectId),
    );
  },
});

// ─── SNYTCH — état d'ONBOARDING créatrice (dérivé serveur COMPACT) ────────────
// Alimente la checklist du dashboard (cf lib/onboarding.deriveOnboarding + le
// DashboardScreen). On NE renvoie QUE le strict nécessaire (statut, warmup, bio)
// par compte — jamais le brut (protocole, keywords, notes). RÉGIME STRICT SEUL :
// régime souple → { applicable:false } → la checklist ne s'affiche pas et le
// dashboard garde son comportement historique.

type OnboardingAccountPayload = {
  id: Id<"comptes">;
  handle: string;
  plateforme: Doc<"comptes">["plateforme"];
  status: CompteStatus;
  checksDone: number;
  targetDays: number;
  warmupDone: boolean;
  dueToday: boolean;
  bio: "none" | "to_apply" | "applied";
};

type OnboardingStatePayload = {
  applicable: boolean;
  accounts: OnboardingAccountPayload[];
  fullyManaged: boolean;
};

async function onboardingStateForCreator(
  ctx: QueryCtx,
  projectId: Id<"projects">,
  creatorId: Id<"creators">,
  days: WarmupTargetDays,
  now: number,
): Promise<OnboardingStatePayload> {
  // La checklist suit le RÉGIME STRICT : sa ligne d'arrivée est le compte
  // « actif » (validé admin, cf lib/onboarding). En régime souple cette étape
  // n'existe pas — la checklist exigerait une validation que rien ne demande —
  // donc on ne charge même pas les comptes.
  if (!(await isStrictAccountValidationFor(ctx, projectId))) {
    return { applicable: false, accounts: [], fullyManaged: false };
  }
  const allComptes = await comptesForCreator(ctx, projectId, creatorId);
  // Comptes GÉRÉS exclus de la checklist d'onboarding : la créatrice n'a ni
  // warmup ni bio ni @ à créer dessus (l'équipe tient le compte). « Full gérée »
  // = 0 compte propre + ≥1 géré → aucun onboarding à faire (message dédié au lieu
  // de la checklist, cf DashboardScreen), à distinguer d'une créatrice NEUVE
  // (0 compte du tout → elle doit déclarer).
  const comptes = allComptes.filter((c) => !c.managedByAdmin);
  const fullyManaged =
    comptes.length === 0 && allComptes.some((c) => c.managedByAdmin);
  // Fuseau de la créatrice : « à cocher aujourd'hui » se juge dans SON horloge.
  const tz = await creatorZoneOnly(ctx, creatorId);
  const accounts = comptes.map((c) => {
    const warmupLike = {
      plateforme: c.plateforme,
      warmupProtocol: c.warmupProtocol,
    };
    const status = effectiveStatus(c);
    return {
      id: c._id,
      handle: c.handle,
      plateforme: c.plateforme,
      status,
      checksDone: c.warmupProtocol?.dailyChecks?.length ?? 0,
      targetDays: effectiveTargetDays(warmupLike, days),
      warmupDone: isWarmupComplete(warmupLike, days),
      dueToday:
        status === "warmup" && mustCheckToday(warmupLike, days, now, tz),
      bio: (c.bioStatus ?? "none") as "none" | "to_apply" | "applied",
    };
  });
  return { applicable: true, accounts, fullyManaged };
}

/** État d'onboarding de MON espace créateur (régime strict). Cf lib/onboarding. */
export const getMyOnboardingState = creatorQuery({
  args: {},
  handler: async (ctx) =>
    onboardingStateForCreator(
      ctx,
      ctx.projectId,
      ctx.creatorId,
      await warmupDaysFor(ctx, ctx.projectId),
      Date.now(),
    ),
});

/** ADMIN view-as — état d'onboarding du créateur ciblé (lecture seule). */
export const getOnboardingStateAsAdmin = adminViewAsQuery({
  args: {},
  handler: async (ctx) =>
    onboardingStateForCreator(
      ctx,
      ctx.projectId,
      ctx.creatorId,
      await warmupDaysFor(ctx, ctx.projectId),
      Date.now(),
    ),
});

/**
 * Migration data ONE-SHOT (internal — à lancer UNE SEULE FOIS post-deploy via
 * `pnpm dlx convex@latest run --prod comptes:migrateComptesStatus`, testable
 * d'abord en dev). Backfill `status` à partir du legacy `actif` :
 *  - status déjà défini → skip (idempotence, pas de flag dédié)
 *  - actif === true → "actif"
 *  - actif === false → "archived"
 *  - actif === undefined (edge) → "actif" (assumption documentée)
 * Re-sync `actif` au passage. Ne touche pas warmupStartedAt (aucun compte
 * legacy n'était en warmup). Relançable sans effet de bord.
 */
export const migrateComptesStatus = internalMutation({
  args: {},
  handler: async (ctx) => {
    const comptes = await ctx.db.query("comptes").collect();
    let migrated = 0;
    let skipped = 0;
    for (const c of comptes) {
      if (c.status !== undefined) {
        skipped++;
        continue;
      }
      const status: CompteStatus = c.actif === false ? "archived" : "actif";
      await ctx.db.patch(c._id, { status, actif: status === "actif" });
      migrated++;
    }
    return { migrated, skipped };
  },
});

/**
 * BACKFILL ONE-SHOT de l'activation automatique (internal — à lancer une fois
 * post-deploy : `./scripts/convex-prod.sh run comptes:backfillCreatorActivation`).
 *
 * L'automatisme ne se déclenche que sur la TRANSITION d'un compte vers "actif" :
 * les fiches restées en onboarding alors qu'un de leurs comptes tourne déjà
 * (validé avant ce chantier) n'ont pas d'événement à attendre — c'est ce que ce
 * backfill rattrape. Idempotent : une fiche déjà "active" (ou en pause, ou
 * partie) n'est pas touchée, cf shouldAutoActivateCreator.
 */
export const backfillCreatorActivation = internalMutation({
  args: {},
  handler: async (ctx) => {
    const comptes = await ctx.db.query("comptes").collect();
    const owners = new Set<Id<"creators">>();
    for (const c of comptes) {
      if (c.creatorId && effectiveStatus(c) === "actif") owners.add(c.creatorId);
    }
    let activated = 0;
    for (const creatorId of owners) {
      if (await activateCreatorOnAccountValidated(ctx, creatorId)) activated++;
    }
    return { candidates: owners.size, activated };
  },
});

/**
 * Remédiation sécurité — cleanup e2e server-side (cf cleanupTestPublications
 * dans publications.ts). Supprime les comptes marqués [E2E_TEST] dans notes ;
 * fallback archive si des publications référencent encore le handle
 * (comportement historique du helper e2e). Gated E2E_SECRET.
 */
export const cleanupTestComptes = e2eMutation({
  args: {},
  handler: async (ctx) => {
    const comptes = await ctx.db.query("comptes").collect();
    const pubs = await ctx.db.query("publications").collect();
    let deleted = 0;
    let archived = 0;
    for (const compte of comptes) {
      // Marqueur notes [E2E_TEST] (comptes admin) OU handle @e2e… (comptes
      // déclarés par un créateur de test, dont les notes sont vides).
      const isTest =
        compte.notes.startsWith("[E2E_TEST]") ||
        compte.handle.toLowerCase().startsWith("@e2e");
      if (!isTest) continue;
      const used = pubs.some((p) => p.compte === compte.handle);
      if (used) {
        await ctx.db.patch(compte._id, {
          status: "archived",
          actif: false,
          warmupStartedAt: undefined,
        });
        archived++;
      } else {
        await purgeCompteAvatar(ctx, compte);
        await ctx.db.delete(compte._id);
        deleted++;
      }
    }
    return { deleted, archived };
  },
});

/**
 * e2e ONLY (gated E2E_SECRET) — pose un historique de checks de warmup arbitraire
 * sur un compte. markWarmupCheck est limité à 1 check/jour (Date.now non
 * injectable) ; ce helper permet aux tests de simuler des jours cochés/manqués
 * (rattrapage, warmup terminé) de façon déterministe. Initialise un protocole par
 * défaut si absent.
 */
export const e2eSetWarmupChecks = e2eMutation({
  args: { id: v.id("comptes"), dailyChecks: v.array(v.string()) },
  handler: async (ctx, { id, dailyChecks }) => {
    const compte = await ctx.db.get(id);
    if (!compte) throw err(ERR.ACCOUNT_NOT_FOUND, "Compte introuvable.");
    // Même barème que la prod : le chemin e2e ne doit pas figer un défaut
    // global, sinon un test vert ne prouverait rien du comportement réel.
    const days = await warmupDaysFor(ctx, compte.projectId);
    const protocol = compte.warmupProtocol ?? {
      keywords: [],
      instructions: "",
      targetDays: defaultTargetDays(compte.plateforme, days),
      dailyChecks: [],
      updatedAt: Date.now(),
    };
    await ctx.db.patch(id, {
      warmupProtocol: { ...protocol, dailyChecks },
    });
    return { totalChecks: dailyChecks.length };
  },
});

/**
 * e2e ONLY (gated E2E_SECRET) — crée un compte ACTIF (donc DISPONIBLE) lié à un
 * créateur, pour servir de CIBLE d'assignment dans les tests multi-plateformes
 * (chantier C). Évite d'avoir à déclarer un compte côté créateur puis compléter
 * son warmup. Marqué [E2E_TEST] → nettoyé par cleanupTestComptes.
 */
export const e2eSeedAvailableCompte = e2eMutation({
  args: {
    creatorId: v.id("creators"),
    plateforme: plateformeValidator,
    handle: v.string(),
    // ANCRE DE PHASE antidatée — sans elle, impossible de tester un compte de
    // clippeur « en croisière » sans attendre 14 jours. Même rôle que le `now`
    // injecté de l'expiration des rushes : le test exerce le VRAI code de phase,
    // il ne le simule pas. Absent = compte non validé (quota 0), ce qui est sans
    // effet sur les comptes de partenaires — la garde ne les regarde pas.
    validatedAt: v.optional(v.number()),
  },
  handler: async (
    ctx,
    { creatorId, plateforme, handle, validatedAt },
  ): Promise<Id<"comptes">> => {
    const creator = await ctx.db.get(creatorId);
    if (!creator) throw new ConvexError("Créateur introuvable.");
    return ctx.db.insert("comptes", {
      projectId: creator.projectId,
      handle,
      plateforme,
      notes: "[E2E_TEST] compte cible",
      status: "actif",
      validatedAt,
      actif: true,
      creatorId,
    });
  },
});

/**
 * e2e — pose le barème de warmup d'un projet. L'éditeur admin arrive au lot
 * suivant ; en attendant, les tests doivent pouvoir exercer un projet qui
 * chauffe 3 jours, sans quoi ils ne prouveraient rien du comportement réel.
 */
export const e2eSetProjectWarmupDays = e2eMutation({
  args: {
    projectId: v.id("projects"),
    tiktok: v.number(),
    instagram: v.number(),
    youtube: v.number(),
    facebook: v.optional(v.number()),
    snapchat: v.optional(v.number()),
  },
  handler: async (ctx, { projectId, ...days }) => {
    await ctx.db.patch(projectId, { warmupTargetDays: days });
    return days;
  },
});
