import {
  permissionQuery,
  type ProjectQueryCtx,
} from "./functions";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { passesWarmupMode, type WarmupMode } from "./warmupMode";
import {
  ajouterDepartsDePublication,
  computeDailyViewDeltas,
  computeDailyViewDeltasBy,
  computeDailyViewDeltasWithEstimate,
  computeDayContributions,
  parisDayKey,
  parisMidnightUtc,
  type PublicationDepart,
  type SnapshotPoint,
} from "./viewsDaily";
import { savesAvailability } from "./decisionThresholds";
import { collectAvailability } from "./collectAvailability";
import { qualificationOf } from "./quadrant";
import { plateformeValidator, type Plateforme } from "./platforms";
import { missionsParLiens } from "./publicationLinks";

/**
 * Vue TRACKER (refonte) — data des posts publiés. Deux queries scopées projet :
 *
 *  1. listTrackerPosts — la LISTE des posts publiés filtrés, avec leurs métriques
 *     LATEST servies depuis les champs DÉNORMALISÉS de la publication
 *     (vuesLatest/likesLatest/commentsLatest) → ZÉRO lecture de metricSnapshots.
 *     Alimente la zone 2 (stats globales) + la zone 3 mode Liste + les 4 charts
 *     de comparaison par catégorie (tout dérivé client-side de cette liste, cf
 *     lib/tracker-data). C'est la SEULE source en mode Liste.
 *     Elle sert AUSSI la carte « Vues × Intent » : les rows portent les saves et
 *     le classement `quadrant` écrit par le relevé nocturne (convex/quadrantSync),
 *     donc la carte hérite mécaniquement des mêmes filtres que le reste de la
 *     page, sans query ni règle d'inclusion supplémentaire.
 *
 *  2. trackerViewsDaily — la série temporelle "vues GAGNÉES par jour" (deltas de
 *     snapshots répartis AU PRORATA du temps couvert, cf convex/viewsDaily.ts),
 *     pour la courbe du mode Charts UNIQUEMENT. Seul endroit qui lit
 *     metricSnapshots : range-scan BORNÉ sur l'index by_project_capturedAt à la
 *     plage de dates filtrée (jamais un collect global de tout l'historique).
 *
 * Les DEUX queries acceptent le même jeu de filtres MULTI-SELECT (un seul état UI
 * partagé) et appliquent exactement la même règle d'inclusion
 * (publishedAndMatches → matchesDimensionFilters).
 *
 * Sémantique des filtres de dimension : OU à l'intérieur d'une dimension, ET
 * entre dimensions ; liste vide/absente = pas de filtre.
 *
 * WARMUP — filtre tri-état à part (pas une dimension multi-select), appliqué
 * dans publishedAndMatches donc commun aux deux queries. DÉFAUT = "exclude" :
 * les posts de chauffe sont déjà hors paie et hors rentabilité, les inclure
 * dans les vues/likes/commentaires gonflait les agrégats du tracker. C'est un
 * filtre d'AFFICHAGE : ni le moteur de paie ni le flag lui-même ne bougent.
 *
 * Dimensions "créateur" et "format NOMMÉ" : ABSENTES de la table publications.
 * Résolues via les assignments (targets[].publicationId / publicationId legacy →
 * creatorId + creatorNameSnapshot + formatId). Cf buildPublicationAssignmentMap.
 */

// Filtres partagés MULTI-SELECT. dateFrom/dateTo = bornes ms sur datePubli (le
// client passe début-de-jour "Du" et fin-de-jour "Au"). Les listes de dimension
// sont optionnelles ; vide/absente = "Tous". Le format est désormais le format
// NOMMÉ (formatIds → formats), plus le mediaType.
export const filterArgs = {
  dateFrom: v.optional(v.number()),
  dateTo: v.optional(v.number()),
  creatorIds: v.optional(v.array(v.id("creators"))),
  comptes: v.optional(v.array(v.string())),
  plateformes: v.optional(v.array(plateformeValidator)),
  formatIds: v.optional(v.array(v.id("formats"))),
  campaignIds: v.optional(v.array(v.id("scriptCampaigns"))),
  // Tri-état warmup. ABSENT ⇒ "exclude" (cf DEFAULT_WARMUP_FILTER) : le défaut
  // sûr est la lecture NON BIAISÉE, un appelant doit demander explicitement à
  // réintégrer les posts de chauffe.
  warmup: v.optional(
    v.union(v.literal("exclude"), v.literal("all"), v.literal("only")),
  ),
} as const;

export type FilterArgs = {
  dateFrom?: number;
  dateTo?: number;
  creatorIds?: Id<"creators">[];
  comptes?: string[];
  plateformes?: Plateforme[];
  formatIds?: Id<"formats">[];
  campaignIds?: Id<"scriptCampaigns">[];
  warmup?: WarmupFilter;
};

export type AssignmentRef = {
  creatorId: Id<"creators"> | null;
  creatorName: string;
  formatId: Id<"formats"> | null;
  formatName: string | null;
};

/**
 * Map publicationId → { créateur, format nommé }, construite depuis les
 * assignments du projet. Un assignment porte le creatorId (+ creatorNameSnapshot
 * si le créateur a été supprimé), un formatId OPTIONNEL (format nommé ; sparse —
 * les assignments de SCRIPT n'en ont pas), et matérialise 1..3 publications via
 * targets[].publicationId (et le champ legacy publicationId). Le nom vivant prime
 * (creators / formats) ; à défaut, le snapshot ; à défaut, un libellé neutre.
 *
 * Coût : collect assignments + creators + formats, bornés au projet (idiome
 * dashboard/scriptAnalytics). Aucune lecture de snapshots ici.
 */
export async function buildPublicationAssignmentMap(
  ctx: QueryCtx & { projectId: Id<"projects"> },
): Promise<Map<string, AssignmentRef>> {
  return (await loadPublicationAssignmentIndex(ctx)).refs;
}

/**
 * Même construction que `buildPublicationAssignmentMap`, en rendant AUSSI les
 * missions et les fiches lues pour la faire : le dashboard décisionnel en a
 * besoin (recrues à trancher) et relire `assignments` une seconde fois doublait
 * le coût d'un recalcul qui tourne toutes les 30 min.
 */
export async function loadPublicationAssignmentIndex(
  ctx: QueryCtx & { projectId: Id<"projects"> },
  /** Fiches et formats du projet déjà lus par l'appelant (index by_project). */
  dejaLus?: { creators: Doc<"creators">[]; formats: Doc<"formats">[] },
): Promise<{
  refs: Map<string, AssignmentRef>;
  assignments: Doc<"assignments">[];
  creators: Doc<"creators">[];
}> {
  const [assignments, creators, formats] = await Promise.all([
    ctx.db
      .query("assignments")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect(),
    dejaLus?.creators ??
      ctx.db
        .query("creators")
        .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
        .collect(),
    dejaLus?.formats ??
      ctx.db
        .query("formats")
        .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
        .collect(),
  ]);

  const noms = nomsDuProjet(creators, formats);

  const raw = new Map<string, Doc<"assignments">>();
  for (const a of assignments) {
    if (a.publicationId) raw.set(a.publicationId as string, a);
    for (const t of a.targets ?? []) {
      if (t.publicationId) raw.set(t.publicationId as string, a);
    }
  }

  const resolved = new Map<string, AssignmentRef>();
  for (const [pubId, a] of raw) resolved.set(pubId, refDe(a, noms));
  return { refs: resolved, assignments, creators };
}

type NomsDuProjet = {
  creatorNameById: Map<string, string>;
  formatNameById: Map<string, string>;
};

/** Les noms VIVANTS des fiches et des formats du projet. */
function nomsDuProjet(
  creators: readonly Doc<"creators">[],
  formats: readonly Doc<"formats">[],
): NomsDuProjet {
  return {
    creatorNameById: new Map(creators.map((c) => [c._id as string, c.name])),
    formatNameById: new Map(formats.map((f) => [f._id as string, f.name])),
  };
}

/**
 * La ref d'une publication depuis la mission qui la cite : le nom vivant prime,
 * puis le nom figé à la suppression de la fiche, puis un libellé neutre. UNE
 * règle pour les deux chemins (toutes les missions, ou les liens).
 */
function refDe(a: Doc<"assignments">, noms: NomsDuProjet): AssignmentRef {
  const formatId = a.formatId ?? null;
  return {
    creatorId: a.creatorId,
    creatorName:
      noms.creatorNameById.get(a.creatorId as string) ??
      a.creatorNameSnapshot ??
      "Créateur supprimé",
    formatId,
    formatName: formatId
      ? (noms.formatNameById.get(formatId as string) ?? "Format supprimé")
      : null,
  };
}

/**
 * Les refs de QUELQUES publications, par leur lien vers la mission
 * (`publications.assignmentId`, cf convex/publicationLinks) — sans relire
 * toutes les missions du projet. Mêmes refs que `loadPublicationAssignmentIndex`
 * pour ces publications, ou `null` si un lien manque ou ne se vérifie pas :
 * l'appelant reprend alors la lecture complète. `creators` et `formats` : ceux
 * du PROJET (index by_project), comme la lecture complète.
 */
export async function refsParLiens(
  ctx: { db: QueryCtx["db"] },
  projectId: Id<"projects">,
  pubs: readonly Doc<"publications">[],
  creators: readonly Doc<"creators">[],
  formats: readonly Doc<"formats">[],
): Promise<Map<string, AssignmentRef> | null> {
  const missions = await missionsParLiens(ctx, projectId, pubs);
  if (missions === null) return null;
  const noms = nomsDuProjet(creators, formats);
  const refs = new Map<string, AssignmentRef>();
  for (const [pubId, a] of missions) refs.set(pubId, refDe(a, noms));
  return refs;
}

// ─── Matching des filtres de dimension (multi-select) ────────────────────────
// DUPLIQUÉ de lib/tracker-data (matchesDimensionFilters + PostDimensions) car
// convex/ ne peut pas importer lib/ (A6). La version lib/ est testée en vitest ;
// garder les deux EXACTEMENT synchrones. OU intra-dimension, ET inter-dimensions.

type PostDimensions = {
  creatorId: string | null;
  compte: string;
  plateforme: string;
  formatId: string | null;
  campaignId: string | null;
};

function activeFilter(list?: readonly string[]): list is readonly string[] {
  return Array.isArray(list) && list.length > 0;
}

// Warmup : ALIAS du helper UNIQUE convex/warmupMode.ts (jumeau de lib/warmup-mode,
// parité verrouillée par lib/warmup-mode.test.ts). Plus de logique locale (TD-019).
type WarmupFilter = WarmupMode;
const matchesWarmupFilter = passesWarmupMode;

function matchesDimensionFilters(
  d: PostDimensions,
  f: {
    creatorIds?: readonly string[];
    comptes?: readonly string[];
    plateformes?: readonly string[];
    formatIds?: readonly string[];
    campaignIds?: readonly string[];
  },
): boolean {
  if (
    activeFilter(f.creatorIds) &&
    (d.creatorId === null || !f.creatorIds.includes(d.creatorId))
  ) {
    return false;
  }
  if (activeFilter(f.comptes) && !f.comptes.includes(d.compte)) return false;
  if (activeFilter(f.plateformes) && !f.plateformes.includes(d.plateforme)) {
    return false;
  }
  if (
    activeFilter(f.formatIds) &&
    (d.formatId === null || !f.formatIds.includes(d.formatId))
  ) {
    return false;
  }
  if (
    activeFilter(f.campaignIds) &&
    (d.campaignId === null || !f.campaignIds.includes(d.campaignId))
  ) {
    return false;
  }
  return true;
}

/** Dimensions d'une publication (compte/plateforme/campagne directes ; créateur
 *  + format nommé via la map assignment). */
function dimensionsOf(
  p: Doc<"publications">,
  ref: AssignmentRef | undefined,
): PostDimensions {
  return {
    creatorId: ref?.creatorId ?? null,
    compte: p.compte,
    plateforme: p.plateforme,
    formatId: ref?.formatId ?? null,
    campaignId: p.scriptCombo?.campaignId ?? null,
  };
}

/**
 * Règle d'inclusion d'une publication : publiée (postUrl non vide) + dates +
 * warmup + filtres de dimension multi-select. Les dimensions créateur/format
 * viennent de la map assignment (publications sans assignment → null → exclues
 * si la dimension correspondante est filtrée).
 *
 * SOURCE UNIQUE d'inclusion des DEUX queries (liste + série temporelle) → le
 * filtre warmup s'applique mécaniquement à TOUS les agrégats de la vue (4 KPI,
 * compteur de posts, liste, charts), sans logique dupliquée par carte.
 */
export function publishedAndMatches(
  p: Doc<"publications">,
  args: FilterArgs,
  refOf: (pubId: string) => AssignmentRef | undefined,
): boolean {
  if (!(typeof p.postUrl === "string" && p.postUrl.length > 0)) return false;
  // Lien en double (cf convex/postDuplicates) : la vidéo est déjà le post d'une
  // autre publication — la compter ici la compterait deux fois (liste, courbe,
  // Rentabilité « Par jour », partage public, outil MCP `meilleurs_posts`).
  if (p.duplicateOf !== undefined) return false;
  if (args.dateFrom !== undefined && p.datePubli < args.dateFrom) return false;
  if (args.dateTo !== undefined && p.datePubli > args.dateTo) return false;
  if (!matchesWarmupFilter(p.isWarmup === true, args.warmup ?? "exclude")) {
    return false;
  }
  return matchesDimensionFilters(dimensionsOf(p, refOf(p._id as string)), {
    creatorIds: args.creatorIds,
    comptes: args.comptes,
    plateformes: args.plateformes,
    formatIds: args.formatIds,
    campaignIds: args.campaignIds,
  });
}

/** Libellé d'un post : titre/légende capturé par la sync (postTitle) en
 *  priorité ; sinon titre des ScreenRecorders (étape Hook skippée) ; sinon
 *  hookText (carousel/short interne). Vide → « (sans titre) » côté UI.
 *  Exporté : réutilisé par le drill-down analytics scripts (scriptAnalytics). */
export function postLabel(p: Doc<"publications">): string {
  if (p.postTitle && p.postTitle.length > 0) return p.postTitle;
  const mediaType = p.mediaType ?? "carousel";
  if (mediaType === "screenrecorder" && p.titre && p.titre.length > 0) {
    return p.titre;
  }
  return p.hookText;
}

export const listTrackerPosts = permissionQuery("content.analytics")({
  args: filterArgs,
  handler: (ctx, args) => listTrackerPostsCore(ctx, args),
});

/**
 * Une borne de date du filtre, telle que `publishedAndMatches` l'applique :
 * `NaN` n'écarte rien (`datePubli < NaN` est faux), donc pas de borne.
 */
const borneDeDate = (ms: number | undefined) =>
  ms === undefined || Number.isNaN(ms) ? undefined : ms;

/**
 * Cœur de `listTrackerPosts` — partagé avec l'outil MCP `meilleurs_posts` (convex/mcpTools) : mêmes posts, mêmes métriques.
 *
 * LECTURES (facture Convex, 17/12/2026). Elle relisait toutes les publications
 * ET toutes les missions du projet à chaque appel, même pour une période de
 * deux semaines. Deux raccourcis, même sortie :
 *   - la période filtrée est lue par l'index `by_project_datePubli` : le filtre
 *     de dates de `publishedAndMatches` n'en garde pas une de plus ;
 *   - le créateur et le format nommé viennent du lien publication → mission
 *     (`refsParLiens`) pour les seuls posts qui passent les premiers contrôles
 *     (publié, pas en double, période, warmup) — les seuls dont la ref est
 *     consultée. Un lien absent, `null` ou faux ⇒ la lecture de toutes les
 *     missions, comme avant, sans rien lire de plus (cf missionsParLiens).
 */
export async function listTrackerPostsCore(
  ctx: ProjectQueryCtx,
  args: FilterArgs,
) {
  const du = borneDeDate(args.dateFrom);
  const au = borneDeDate(args.dateTo);
  const [creators, formats, campaigns, pubs] = await Promise.all([
    ctx.db
      .query("creators")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect(),
    ctx.db
      .query("formats")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect(),
    // Noms INTERNES des campagnes du projet — une seule lecture, comme les
    // formats. Le graphe « Vues par campagne » et le multi-select de la barre
    // de filtres lisent ainsi la même source.
    ctx.db
      .query("scriptCampaigns")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect(),
    // datePubli desc → ordre stable par défaut (le client re-trie selon la
    // colonne choisie, défaut vues desc). Lecture latest = champs dénormalisés.
    ctx.db
      .query("publications")
      .withIndex("by_project_datePubli", (q) => {
        const projet = q.eq("projectId", ctx.projectId);
        if (du !== undefined && au !== undefined) {
          return projet.gte("datePubli", du).lte("datePubli", au);
        }
        if (du !== undefined) return projet.gte("datePubli", du);
        if (au !== undefined) return projet.lte("datePubli", au);
        return projet;
      })
      .order("desc")
      .collect(),
  ]);
  const campaignNameById = new Map(
    campaigns.map((c) => [c._id as string, c.name]),
  );

  // Sans filtre de dimension, `publishedAndMatches` ne garde que les premiers
  // contrôles : ce sont exactement les posts dont il consulte la ref.
  const premiersControles: FilterArgs = {
    dateFrom: args.dateFrom,
    dateTo: args.dateTo,
    warmup: args.warmup,
  };
  const aNommer = pubs.filter((p) =>
    publishedAndMatches(p, premiersControles, () => undefined),
  );
  const refs =
    (await refsParLiens(ctx, ctx.projectId, aNommer, creators, formats)) ??
    (await loadPublicationAssignmentIndex(ctx, { creators, formats })).refs;

  const rows = [];
  for (const p of pubs) {
    if (!publishedAndMatches(p, args, (id) => refs.get(id))) continue;
    const ref = refs.get(p._id as string) ?? null;
    rows.push({
      _id: p._id,
      carouselId: p.carouselId,
      label: postLabel(p),
      plateforme: p.plateforme,
      mediaType: (p.mediaType ?? "carousel") as
        | "carousel"
        | "short"
        | "screenrecorder",
      compte: p.compte,
      creatorId: ref?.creatorId ?? null,
      creatorName: ref?.creatorName ?? null,
      // Format NOMMÉ rattaché (via assignment), null si aucun.
      formatId: ref?.formatId ?? null,
      formatName: ref?.formatName ?? null,
      // CAMPAGNE d'origine — lue sur la publication (scriptCombo recopié à la
      // matérialisation), pas sur l'assignment : c'est déjà la source du filtre
      // multi-select campagne de cette page, donc graphe et filtre lisent la
      // MÊME chose. Nom INTERNE : écran admin (displayName est le nom exposé
      // aux créatrices, cf #59). null = publication sans campagne rattachée.
      campaignId: (p.scriptCombo?.campaignId as string | undefined) ?? null,
      campaignName: p.scriptCombo?.campaignId
        ? (campaignNameById.get(p.scriptCombo.campaignId as string) ??
          "Campagne supprimée")
        : null,
      datePubli: p.datePubli,
      postUrl: p.postUrl ?? null,
      // Flag warmup (PR #119) — pastille "hors paie" dans la liste tracker.
      // Les posts warmup sont désormais EXCLUS par défaut de cette query (cf
      // filterArgs.warmup) ; la pastille reste affichée sur les lignes quand
      // l'utilisateur choisit de les voir ("Tous"/"Warmup seulement"). Le
      // moteur de paie reste inchangé.
      isWarmup: p.isWarmup === true,
      // QUALIFICATION éditoriale, TRI-ÉTAT — et c'est tout l'objet du champ.
      // `isWarmup` ci-dessus est volontairement un booléen (la pastille « hors
      // paie » ne connaît que deux états), mais il écrase la différence entre
      // « promo, décidé » et « jamais qualifié ». La carte quadrant colore par
      // qualification : sans ce champ, un post jamais qualifié serait peint
      // « promo », c'est-à-dire qu'un défaut de saisie prendrait l'apparence
      // d'une décision. Dérivé ici, au contact du champ brut.
      qualification: qualificationOf(p.isWarmup),
      // Métriques LATEST dénormalisées (null → 0 pour les agrégats).
      //
      // ⚠️ Le `?? 0` reste, et c'est VOULU : les sommes et les moyennes ont
      // besoin d'un nombre. Ce qui change, c'est qu'on dit désormais à côté
      // s'il s'agit d'une MESURE ou d'une ignorance (cf `collect` plus bas) —
      // l'écran affiche un tiret dans le second cas au lieu de peindre « 0 »
      // sur une vidéo qu'on n'a pas su relever.
      vues: p.vuesLatest ?? 0,
      likes: p.likesLatest ?? 0,
      comments: p.commentsLatest ?? 0,
      // STATUT DE COLLECTE — mesuré / en attente / en échec, avec le motif.
      collect: {
        availability: collectAvailability(p),
        reason: p.lastCollectFailureReason ?? null,
        failureStreak: p.collectFailureStreak ?? 0,
        // Compteur masqué (Snapchat < 1 000) : l'écran l'écrit au lieu du tiret.
        maskedBelow: p.viewsMaskedBelow ?? null,
      },
      // SAVES — `null` et jamais 0 par défaut : Instagram/YouTube n'exposent
      // pas la métrique et les posts antérieurs à sa collecte n'en portent
      // pas. Replier sur 0 ferait passer une absence pour un save rate nul,
      // c'est-à-dire pour une contre-performance (cf savesAvailability, qui
      // sépare « la plateforme ne le donnera jamais » de « pas encore relevé »).
      saves: p.savesLatest ?? null,
      savesAvailability: savesAvailability(p.savesLatest, p.plateforme),
      // Classement « Vues × Intent » écrit par le relevé nocturne (cf
      // convex/quadrantSync.ts). `null` = jamais recalculé → la carte l'affiche
      // « en attente du prochain relevé », pas « sous les seuils ».
      quadrant: p.quadrant ?? null,
    });
  }
  return rows;
}

/**
 * Dates de publication des posts que le filtre WARMUP retire de la lecture.
 *
 * La carte « Vues × Intent » ne peut pas les compter elle-même : `listTrackerPosts`
 * les a déjà retirés quand elle reçoit ses lignes. Sans eux, la carte affiche
 * « 3 Scale » sans pouvoir dire de quelle population c'est tiré.
 *
 * ⚠️ DES DATES, ET PAS UN COMPTE — c'est le correctif. Un compte calculé ici
 * porte la plage de dates de la PAGE (illimitée par défaut), alors que la carte
 * raisonne sur SA période (7/14/30 j). Additionner les deux donnait un total
 * qui n'était celui d'aucune période : 74 posts sur 14 jours + 85 posts de
 * chauffe de TOUTE l'histoire = « 159 publiés dans la période ». En rendant les
 * dates, c'est `buildQuadrantView` qui applique la fenêtre — le même `floor`
 * qu'aux posts visibles, au même endroit.
 *
 * `since` est fourni par l'appelant (jamais `Date.now()` ici : une query qui lit
 * l'horloge n'est plus cachable sur ses arguments) et vaut la plus longue
 * période offerte par la carte. Au-delà, une date ne peut plus servir.
 *
 * MÊME règle d'inclusion que les deux autres queries (`publishedAndMatches`), le
 * warmup NEUTRALISÉ le temps du comptage. Mode « all » ⇒ rien, sans lire la base.
 */
export const trackerWarmupHiddenDates = permissionQuery("content.analytics")({
  args: { ...filterArgs, since: v.number() },
  handler: async (ctx, args): Promise<number[]> => {
    const mode = args.warmup ?? "exclude";
    if (mode === "all") return [];

    const refs = await buildPublicationAssignmentMap(ctx);
    const pubs = await ctx.db
      .query("publications")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();

    const dates: number[] = [];
    for (const p of pubs) {
      if (p.datePubli < args.since) continue;
      const sansFiltreWarmup = { ...args, warmup: "all" as const };
      if (!publishedAndMatches(p, sansFiltreWarmup, (id) => refs.get(id))) continue;
      if (!matchesWarmupFilter(p.isWarmup === true, mode)) dates.push(p.datePubli);
    }
    return dates;
  },
});

// ─── Vues gagnées par jour (deltas de snapshots) ─────────────────────────────
// L'algorithme (répartition AU PRORATA du temps, jours calendaires Europe/Paris)
// vit dans le module PUR convex/viewsDaily.ts — importé tel quel ici ET par
// lib/tracker-data pour le client. Plus de réplique à tenir synchrone : c'est le
// même code des deux côtés, testé en vitest (lib/views-daily.test.ts).

/**
 * LE MARCHÉ DE CHAQUE PUBLICATION — par son PROPRE compte.
 *
 * `publications.compte` porte le handle sur lequel le post est réellement parti,
 * et `comptes.targetCountry` le marché que ce compte vise. La jointure se fait
 * sur (plateforme, handle) : un même pseudo peut exister sur deux plateformes.
 *
 * ⚠️ PAS LE MÊME CHEMIN QUE L'ONGLET PAYS, et c'est voulu. Là-bas le coût d'une
 * assignation se RÉPARTIT entre plusieurs comptes visés, donc la jointure part
 * de `assignments.targets[].accountId`. Ici on attribue les vues D'UN post, et
 * le post n'est parti que d'un seul compte — celui qu'il porte. Ce chemin couvre
 * aussi les publications sans assignation (publication de secours par l'admin).
 *
 * Un compte introuvable ou sans marché visé rend `""` : le groupe « sans
 * marché ». Le verser dans un marché réel gonflerait celui-ci d'un volume qui
 * n'est rattaché à rien.
 */
async function buildPublicationMarketMap(
  ctx: QueryCtx & { projectId: Id<"projects"> },
  publications: readonly Doc<"publications">[],
): Promise<Map<string, string>> {
  const comptes = await ctx.db
    .query("comptes")
    .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
    .collect();
  const marcheDuCompte = new Map<string, string>();
  for (const c of comptes) {
    marcheDuCompte.set(`${c.plateforme}|${c.handle}`, c.targetCountry ?? "");
  }
  const out = new Map<string, string>();
  for (const p of publications) {
    out.set(
      p._id as string,
      marcheDuCompte.get(`${p.plateforme}|${p.compte}`) ?? "",
    );
  }
  return out;
}

/**
 * LES MARCHÉS COMPOSÉS s'appliquent ICI AUSSI — « Serbie + Croatie » se lit
 * d'un seul trait dans le tracker comme dans l'onglet Pays.
 *
 * ⚠️ LA TABLE EST LUE CÔTÉ SERVEUR, pas par une query du client. Le tracker est
 * gardé par `content.analytics` ; `marketGroups.listMarketGroups`, par
 * `business.read`. Faire lire cette query à l'écran aurait tué la page pour un
 * gestionnaire qui a l'un sans l'autre — le défaut corrigé en #227. Regrouper
 * des VUES par marché est de l'analyse de contenu, pas de la donnée d'argent :
 * la lecture se fait donc dans cette query, sous son propre bloc.
 */
async function buildMarketLabelMap(
  ctx: QueryCtx & { projectId: Id<"projects"> },
): Promise<Map<string, { key: string; label: string }>> {
  const groupes = await ctx.db
    .query("marketGroups")
    .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
    .collect();
  const out = new Map<string, { key: string; label: string }>();
  for (const g of groupes) {
    for (const pays of g.countries) {
      out.set(pays, { key: `g:${g._id as string}`, label: g.name });
    }
  }
  return out;
}

/**
 * CE QUE LA COURBE ET LE DÉTAIL D'UN JOUR LISENT DES PUBLICATIONS : les posts
 * retenus par les filtres, leur marché, et la borne basse du scan des relevés.
 *
 * Séparé des relevés pour qu'une ACTION puisse lire ceux-ci par pages
 * (`convex/trackerCourbe.ts`) : en une seule query, l'historique de Snytch
 * (44 565 relevés au 10/12/2026) dépasse ce qu'une query Convex peut lire, et
 * la courbe du Tracker tombait en erreur. Les queries ci-dessous et l'action
 * partagent ce contexte et l'assemblage : même calcul, au chiffre près.
 */
export type PostCourbe = {
  publicationId: string;
  datePubli: number;
  /** Clé de marché : le marché composé, sinon le code pays, sinon "". */
  marcheCle: string;
  /** Son libellé : nom du marché composé, sinon code pays, sinon "". */
  marcheLibelle: string;
  titre: Doc<"publications">["titre"] | null;
  compte: Doc<"publications">["compte"] | null;
  plateforme: Doc<"publications">["plateforme"] | null;
  isWarmup: boolean;
  creatorName: string | null;
};
export type ContexteCourbe = { posts: PostCourbe[]; lower: number };

export async function lireContexteCourbe(
  ctx: QueryCtx & { projectId: Id<"projects"> },
  filters: FilterArgs,
): Promise<ContexteCourbe | null> {
  const refs = await buildPublicationAssignmentMap(ctx);
  const pubs = await ctx.db
    .query("publications")
    .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
    .collect();
  const gardees: Doc<"publications">[] = [];
  let minDatePubli = Number.POSITIVE_INFINITY;
  for (const p of pubs) {
    if (!publishedAndMatches(p, filters, (id) => refs.get(id))) continue;
    gardees.push(p);
    if (p.datePubli < minDatePubli) minDatePubli = p.datePubli;
  }
  if (gardees.length === 0) return null;
  const marcheDe = await buildPublicationMarketMap(ctx, pubs);
  const composeDe = await buildMarketLabelMap(ctx);
  return {
    // Borne basse du scan = « Du » si posé, sinon la 1re publication retenue
    // (jamais 0 → jamais tout l'historique du projet sans raison). Chaque post
    // retenu est publié APRÈS elle : sa vie entière est lue, son DÉPART peut
    // donc être posé (cf convex/viewsDaily `ajouterDepartsDePublication`).
    lower: filters.dateFrom ?? minDatePubli,
    posts: gardees.map((p) => {
      const id = p._id as string;
      const pays = marcheDe.get(id) ?? "";
      const compose = pays === "" ? undefined : composeDe.get(pays);
      return {
        publicationId: id,
        datePubli: p.datePubli,
        marcheCle: compose?.key ?? pays,
        marcheLibelle: compose?.label ?? pays,
        titre: p.titre ?? null,
        compte: p.compte ?? null,
        plateforme: p.plateforme ?? null,
        isWarmup: p.isWarmup === true,
        creatorName: refs.get(id)?.creatorName ?? null,
      };
    }),
  };
}

/** Borne haute (exclue) des relevés : « Au » inclus s'il est posé, sinon le présent. */
export function borneHauteReleves(dateTo: number | undefined): number {
  return dateTo !== undefined ? dateTo + 1 : Number.MAX_SAFE_INTEGER;
}

/** Les relevés de la fenêtre en UNE lecture — pour les petits projets et les e2e. */
async function relevesCourbe(
  ctx: QueryCtx & { projectId: Id<"projects"> },
  c: ContexteCourbe,
  dateTo: number | undefined,
): Promise<SnapshotPoint[]> {
  const snaps = await ctx.db
    .query("metricSnapshots")
    .withIndex("by_project_capturedAt", (ix) =>
      ix
        .eq("projectId", ctx.projectId)
        .gte("capturedAt", c.lower)
        .lt("capturedAt", borneHauteReleves(dateTo)),
    )
    .collect();
  return snaps.map((s) => ({
    publicationId: s.publicationId as string,
    capturedAt: s.capturedAt,
    vues: s.vues,
  }));
}

/** Les points de la courbe : les relevés des posts retenus, plus leurs départs. */
function pointsCourbe(c: ContexteCourbe, releves: readonly SnapshotPoint[]) {
  const retenus = new Map(c.posts.map((p) => [p.publicationId, p]));
  const points = ajouterDepartsDePublication(
    releves.filter((s) => retenus.has(s.publicationId)),
    c.posts.map((p) => ({ publicationId: p.publicationId, publishedAt: p.datePubli })),
    c.lower,
  );
  return { retenus, points };
}

export const COURBE_VIDE = { daily: [], byMarket: [], marketLabels: [] };
export const DETAIL_JOUR_VIDE = { total: 0, rows: [] };

/** La série des vues gagnées par jour, totale et ventilée par marché. */
export function assemblerCourbe(c: ContexteCourbe, releves: readonly SnapshotPoint[]) {
  const { retenus, points } = pointsCourbe(c, releves);
  // ── VENTILATION PAR MARCHÉ ────────────────────────────────────────────
  // Le pays visé du compte, puis le marché composé s'il en fait partie. Les
  // deux séries sortent de la MÊME répartition : le total d'un jour et la
  // somme de ses tranches ne peuvent pas diverger (cf convex/viewsDaily).
  const libelles = new Map<string, string>();
  const groupeDe = (publicationId: string): string => {
    const p = retenus.get(publicationId);
    const key = p?.marcheCle ?? "";
    // Le groupe VIDE n'a pas de libellé à porter : l'absence de marché n'est
    // pas un marché qui s'appellerait « ». C'est l'écran qui la nomme, et il
    // la nomme une seule fois (« Sans marché »).
    if (key !== "" && !libelles.has(key)) libelles.set(key, p?.marcheLibelle ?? key);
    return key;
  };
  const parMarche = computeDailyViewDeltasBy(points, groupeDe);
  return {
    /** La série totale — inchangée, même forme qu'avant. */
    daily: computeDailyViewDeltas(points),
    /** La même, ventilée. Chaque jour : somme des tranches = total du jour. */
    byMarket: parMarche,
    /** Clé de groupe → libellé lisible (nom du marché composé, ou code pays). */
    marketLabels: [...libelles.entries()].map(([key, label]) => ({ key, label })),
  };
}

/** Ce qui a fait les vues d'un jour : MÊMES points que la courbe, donc même total. */
export function assemblerDetailJour(
  c: ContexteCourbe,
  releves: readonly SnapshotPoint[],
  day: string,
  limit: number | undefined,
) {
  const { retenus, points } = pointsCourbe(c, releves);
  const detail = computeDayContributions(points, day);
  const limite = Math.max(1, Math.min(limit ?? 20, 100));
  return {
    /** Le total du jour — le MÊME chiffre que le point de la courbe. */
    total: detail.total,
    rows: detail.parts.slice(0, limite).map((x) => {
      const p = retenus.get(x.publicationId);
      return {
        publicationId: x.publicationId as Id<"publications">,
        value: x.value,
        titre: p?.titre ?? null,
        compte: p?.compte ?? null,
        plateforme: p?.plateforme ?? null,
        datePubli: p?.datePubli ?? null,
        isWarmup: p?.isWarmup === true,
        creatorName: p?.creatorName ?? null,
        market: p !== undefined && p.marcheLibelle !== "" ? p.marcheLibelle : null,
      };
    }),
  };
}

/**
 * La courbe en UNE query. L'écran passe par l'action paginée
 * (`trackerCourbe.lireCourbe`) ; celle-ci reste pour les e2e et les petits
 * projets, avec le même contexte et le même assemblage.
 */
export const trackerViewsDaily = permissionQuery("content.analytics")({
  args: filterArgs,
  handler: async (ctx, args) => {
    const c = await lireContexteCourbe(ctx, args);
    if (c === null) return COURBE_VIDE;
    return assemblerCourbe(c, await relevesCourbe(ctx, c, args.dateTo));
  },
});

/**
 * LE DÉTAIL D'UN JOUR — ce qui a fait les vues de cette date.
 *
 * Query SÉPARÉE et non un champ de la série : le détail est |jours| × |posts|,
 * soit des dizaines de milliers de lignes sur une fenêtre de trois mois. On ne
 * le calcule que pour le jour qu'on regarde, et on le borne.
 *
 * Elle rejoue la MÊME répartition que la courbe (cf `computeDayContributions`) :
 * un détail recalculé par un autre chemin donnerait un total voisin mais
 * différent, et l'écart se lirait comme un bug de l'un ou de l'autre.
 */
export const trackerViewsDayDetail = permissionQuery("content.analytics")({
  /**
   * Les filtres arrivent GROUPÉS et non étalés, pour deux raisons qui vont dans
   * le même sens. La garde anti-fuite (`scripts/check-db-spread`) refuse tout
   * spread d'identifiant dans une query — elle ne peut pas distinguer un spread
   * d'ARGUMENTS d'un spread de DOCUMENT, et c'est très bien ainsi : la contourner
   * aurait coûté plus cher que de s'y plier. Et réécrire la liste à la main
   * l'aurait fait diverger de `filterArgs` au premier filtre ajouté, avec pour
   * symptôme un détail qui ne somme plus au point de la courbe.
   */
  args: {
    filters: v.object(filterArgs),
    day: v.string(),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, { filters, day, limit }) => {
    // La fenêtre du scan est celle des FILTRES, pas celle du jour demandé : un
    // intervalle qui traverse minuit alimente le jour depuis un relevé de la
    // veille, et le borner au jour ferait disparaître cette part.
    const c = await lireContexteCourbe(ctx, filters);
    if (c === null) return DETAIL_JOUR_VIDE;
    return assemblerDetailJour(c, await relevesCourbe(ctx, c, filters.dateTo), day, limit);
  },
});

/* ── Vues gagnées sur une PÉRIODE (outil MCP `vues`) ─────────────────────── */

/** Jours relus AVANT la période pour trouver la référence de chaque post. */
const LECTURE_AVANT_MS = 7 * 86_400_000;
/**
 * …et APRÈS : un écart entre deux relevés qui DÉBORDE la fin de la période y
 * dépose sa part au prorata — sans le relevé d'après, elle disparaissait (vu par
 * e2e/mcp-vues.spec.ts : 0 vue au lieu de 2 000 sur la période précédente).
 */
const LECTURE_APRES_MS = 7 * 86_400_000;
/** Un mois entier par appel ; au-delà, l'outil demande de découper. */
export const VUES_PERIODE_MAX_JOURS = 31;
/**
 * Relevés lus par query. La lecture d'une période est PAGINÉE : en une seule
 * query, 15 jours de Snytch (13 831 documents, posts et relevés) dépassaient la
 * seconde de calcul d'une query Convex en production (19/11/2026), et un mois
 * de septembre (~440 relevés par jour) aurait aussi dépassé 32 000 documents
 * lus. Une page de 4 000 relevés reste loin des deux limites.
 */
export const VUES_RELEVES_PAR_PAGE = 4_000;

const JOUR_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Minuit Paris d'un jour « AAAA-MM-JJ », ou null si la chaîne n'en est pas un. */
export function minuitParisDe(jour: string): number | null {
  const m = jour.match(JOUR_RE);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = parisMidnightUtc(y, mo, d);
  // « 2026-02-30 » passerait le motif : on vérifie que le jour existe.
  return parisDayKey(t) === jour ? t : null;
}

/** Répartition demandée à l'outil `vues`. */
export type VuesPar = "createatrice" | "compte" | "pays" | "plateforme";

export type VuesFiltres = {
  /** Sous-chaîne du nom de la créatrice (accents et casse ignorés). */
  createatrice?: string;
  /** Sous-chaîne du handle du compte. */
  compte?: string;
  /** Code pays ISO du compte visé. */
  pays?: string;
  plateforme?: Plateforme;
  warmup?: WarmupFilter;
};

/** Un post que l'outil `vues` suit, et la ligne de répartition où il compte. */
export type PostVues = {
  publicationId: string;
  datePubli: number;
  /** Ligne de la répartition demandée : clé de regroupement et libellé. */
  cle: string;
  libelle: string;
};

/** Les bornes d'une période « AAAA-MM-JJ » inclusives, et la fenêtre de relevés à lire pour elle. */
export function fenetreVues(du: string, au: string) {
  const debut = minuitParisDe(du);
  const dernier = minuitParisDe(au);
  if (debut === null || dernier === null) {
    throw new Error("Dates attendues au format AAAA-MM-JJ.");
  }
  const [ya, ma, da] = au.split("-").map(Number);
  const fin = parisMidnightUtc(ya, ma, da + 1); // exclu
  return { fin, de: debut - LECTURE_AVANT_MS, a: fin + LECTURE_APRES_MS };
}

/**
 * Les posts du projet que l'outil `vues` suit — mêmes règles que la courbe du
 * Tracker (posts publiés, lien posé, filtre de chauffe) et les filtres de
 * l'appel — avec leur ligne dans la répartition demandée. Aucun relevé ici :
 * ils sont lus par pages (`relevesVuesPage`), le calcul se fait hors query
 * (`calculerVuesGagnees`).
 */
export async function postsVuesCore(
  ctx: QueryCtx & { projectId: Id<"projects"> },
  args: VuesFiltres & { par: VuesPar },
): Promise<PostVues[]> {
  const plier = (s: string) =>
    s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
  // Les missions ne servent qu'à NOMMER la créatrice d'un post : pour une
  // répartition par compte, pays ou plateforme sans filtre de créatrice, aucune
  // ligne ne la lit (les filtres de dimension de l'appel n'en portent pas) — et
  // l'outil relisait toutes les missions du projet (3,5 Mo sur Snytch) pour rien.
  const refs: Map<string, AssignmentRef> =
    args.par === "createatrice" || Boolean(args.createatrice)
      ? await buildPublicationAssignmentMap(ctx)
      : new Map();
  const pubs = await ctx.db
    .query("publications")
    .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
    .collect();
  const marcheDe = await buildPublicationMarketMap(ctx, pubs);
  const composeDe = await buildMarketLabelMap(ctx);

  const filtres: FilterArgs = {
    warmup: args.warmup,
    ...(args.plateforme ? { plateformes: [args.plateforme] } : {}),
  };
  const ligne = (p: Doc<"publications">): [string, string] => {
    switch (args.par) {
      case "createatrice": {
        const nom = refs.get(p._id as string)?.creatorName ?? "(sans créateur)";
        return [`c:${nom}`, nom];
      }
      case "compte":
        return [`${p.plateforme}|${p.compte}`, `${p.compte} (${p.plateforme})`];
      case "pays": {
        const pays = marcheDe.get(p._id as string) ?? "";
        const compose = pays === "" ? undefined : composeDe.get(pays);
        return [compose?.key ?? (pays || "-"), compose?.label ?? (pays || "sans pays")];
      }
      case "plateforme":
        return [p.plateforme ?? "?", p.plateforme ?? "?"];
    }
  };

  const out: PostVues[] = [];
  for (const p of pubs) {
    if (!publishedAndMatches(p, filtres, (id) => refs.get(id))) continue;
    const ref = refs.get(p._id as string);
    if (args.createatrice && !plier(ref?.creatorName ?? "").includes(plier(args.createatrice))) {
      continue;
    }
    if (args.compte && !plier(p.compte).includes(plier(args.compte))) continue;
    if (args.pays && (marcheDe.get(p._id as string) ?? "") !== args.pays.trim().toUpperCase()) {
      continue;
    }
    const [cle, libelle] = ligne(p);
    out.push({ publicationId: p._id as string, datePubli: p.datePubli, cle, libelle });
  }
  return out;
}

/** Une page des relevés du projet capturés dans `[de, a[`, réduits à ce que le calcul lit. */
export async function relevesVuesPage(
  ctx: QueryCtx & { projectId: Id<"projects"> },
  args: { de: number; a: number; cursor: string | null },
): Promise<PageReleves> {
  const page = await ctx.db
    .query("metricSnapshots")
    .withIndex("by_project_capturedAt", (ix) =>
      ix.eq("projectId", ctx.projectId).gte("capturedAt", args.de).lt("capturedAt", args.a),
    )
    .paginate({ cursor: args.cursor, numItems: VUES_RELEVES_PAR_PAGE });
  return {
    points: page.page.map((s) => ({
      publicationId: s.publicationId as string,
      capturedAt: s.capturedAt,
      vues: s.vues,
    })),
    continueCursor: page.continueCursor,
    isDone: page.isDone,
  };
}

export type PageReleves = { points: SnapshotPoint[]; continueCursor: string; isDone: boolean };

/**
 * Tous les relevés d'une fenêtre, page après page (une query par page), réduits
 * aux posts `suivis` au fil de l'eau.
 */
export async function relevesVuesParPages(
  lirePage: (cursor: string | null) => Promise<PageReleves>,
  suivis: ReadonlySet<string>,
): Promise<SnapshotPoint[]> {
  const out: SnapshotPoint[] = [];
  let cursor: string | null = null;
  for (;;) {
    const page = await lirePage(cursor);
    for (const pt of page.points) if (suivis.has(pt.publicationId)) out.push(pt);
    if (page.isDone) return out;
    cursor = page.continueCursor;
  }
}

/**
 * VUES GAGNÉES pendant une période, par TOUS les posts suivis — quelle que soit
 * leur date de publication. C'est la courbe du Tracker (même répartition,
 * mêmes départs, mêmes filtres de dimension et de warmup) lue sur ces jours-là.
 *
 * ⚠️ Différence VOULUE avec le filtre « Du / Au » du Tracker : celui-ci retient
 * les posts PUBLIÉS dans la fenêtre (une cohorte). « Combien de vues Kelly a
 * faites cette semaine » compte aussi celles de ses vidéos plus anciennes.
 *
 * `releves` peut couvrir plus large que `fenetreVues(du, au)` (l'outil lit une
 * seule fois la période et sa période de comparaison) : seuls ceux de la
 * fenêtre comptent, le résultat est celui d'une lecture de cette fenêtre seule.
 *
 * Arrondi : chaque jour est un entier arrondi au plus fort reste sur la série
 * lue (période + 7 jours avant) ; un jour peut donc différer d'une vue du point
 * de la courbe du Tracker, qui arrondit sur une autre série. Les totaux, eux,
 * sont ceux des jours.
 */
export function calculerVuesGagnees(
  posts: readonly PostVues[],
  releves: readonly SnapshotPoint[],
  periode: { du: string; au: string },
) {
  const { fin, de, a } = fenetreVues(periode.du, periode.au);
  const gardes = new Map<string, PostVues>();
  for (const p of posts) {
    if (p.datePubli < fin) gardes.set(p.publicationId, p); // publiée pendant ou avant la période
  }
  const points = ajouterDepartsDePublication(
    releves.filter((s) => s.capturedAt >= de && s.capturedAt < a && gardes.has(s.publicationId)),
    [...gardes.values()].map((p) => ({ publicationId: p.publicationId, publishedAt: p.datePubli })),
    de,
  );

  const dansLaPeriode = (jour: string) => jour >= periode.du && jour <= periode.au;
  const parLigne = new Map<string, number>();
  const serie = computeDailyViewDeltasBy(points, (id) => gardes.get(id)?.cle ?? "");
  for (const j of serie) {
    if (!dansLaPeriode(j.date)) continue;
    for (const part of j.parts) {
      parLigne.set(part.group, (parLigne.get(part.group) ?? 0) + part.value);
    }
  }
  const libelles = new Map([...gardes.values()].map((p) => [p.cle, p.libelle]));
  const repartition = [...parLigne.entries()]
    .map(([cle, vues]) => ({ cle, libelle: libelles.get(cle) ?? cle, vues }))
    .filter((r) => r.vues > 0)
    .sort((x, y) => y.vues - x.vues);

  const parJour = computeDailyViewDeltasWithEstimate(points)
    .filter((j) => dansLaPeriode(j.date))
    .map((j) => ({
      jour: j.date,
      vues: j.value,
      estime: j.estimated,
      vuesEstimees: j.estimatedValue,
    }));
  return {
    du: periode.du,
    au: periode.au,
    total: parJour.reduce((s, j) => s + j.vues, 0),
    postsRetenus: gardes.size,
    parJour,
    repartition,
  };
}
