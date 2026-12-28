import {
  internalAction,
  internalMutation,
  internalQuery,
  type MutationCtx,
} from "./_generated/server";
import {
  e2eMutation,
  permissionMutation,
} from "./functions";
import { internal } from "./_generated/api";
import { matchCompteByHandle } from "./creatorAvatar";
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import {
  tiktokPostId,
  instagramShortcode,
  type ApifyPlatform,
} from "./apifyApi";
import {
  fetchFacebookViewsSc,
  fetchInstagramViewsSc,
  releveScKey,
  scFailureReason,
  type ScError,
} from "./scrapeCreatorsViews";
import {
  TIKTOK_RESCUE_BUDGET,
  BREAKER_CLOSED,
  collectTikTokInternally,
  rescueWithScrapeCreators,
} from "./tiktokInternal";
import { recomputeLatestMetrics } from "./metricSnapshots";
import { TRACKING_WINDOW_DAYS, horsProjetsArretes, planLots, selectDueOnManualSync } from "./syncScope";
import { projetsSansReleves } from "./viewReadingsStop";
import { needsLinkResolution, unmatchableUrlReason } from "./postUrlShape";
import { syncBonusForPublication } from "./pricing";
import { syncBonusAfterReleves } from "./bonusSync";
import { collectSnapchatInternally } from "./snapchatInternal";
import { isSnapchatShortlink, snapchatSpotlightId } from "./snapchatPublicPage";
import {
  facebookMatchKey,
  facebookNightlyBudget,
  planFacebookBudget,
} from "./facebookApify";
import { plateformeValidator, type Plateforme } from "./platforms";
import { foreignOwnerReason, judgeAndLearnOwner } from "./postOwnerGuard";
import { ownerIsPubHandle, type PostOwner } from "./postOwner";

/**
 * S — Tracking AUTO des vues TikTok/Instagram via Apify. CALQUÉ sur le tracking
 * YouTube (convex/youtubeSync.ts) : un cron quotidien (convex/crons.ts) relève
 * les vues de tous les posts TikTok/Insta ACTIFS via Apify (convex/apifyApi) et
 * écrit un snapshot/jour/publication dans metricSnapshots → CPM, cumul et paliers
 * s'alimentent EXACTEMENT comme pour YouTube (recompute + syncBonus).
 *
 * Tout est interne/admin : le cron tourne sans identité (internalAction), le
 * déclenchement manuel est gated admin (requestApifySync). Aucun token Apify ne
 * fuit côté créateur.
 *
 * TikTok est lu sur la PAGE PUBLIQUE du post depuis le 2026-09-14, un secours
 * payant borné derrière (cf convex/tiktokInternal.ts). Depuis le 2026-11-09,
 * Instagram, Facebook et ce secours passent par ScrapeCreators (cf
 * convex/scrapeCreatorsViews.ts) — le nom « Apify » des fonctions et tables
 * est historique. SANS CLÉ : TikTok continue par la page, Instagram et
 * Facebook sont inscrits en échec avec leur motif — jamais de crash.
 *
 * ⚠️ TS7022 — runDailySync appelle ctx.runQuery/runMutation(internal.*) : type
 * de retour ANNOTÉ (ApifySyncSummary) pour casser le cycle d'inférence.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Temps accordé aux pages TikTok dans la sync MANUELLE. Une action Convex vit
 * 10 minutes au plus ; 5 laissent la place au secours payant et à Snapchat.
 * Instagram et Facebook tournent dans une action à part (cf `requestApifySync`).
 */
const MANUAL_TIKTOK_BUDGET_MS = 5 * 60 * 1000;

/**
 * Temps accordé aux pages Snapchat dans la sync MANUELLE, APRÈS TikTok. Le
 * reste attend le relevé de nuit — ce n'est pas un échec.
 */
const MANUAL_SNAPCHAT_BUDGET_MS = 2 * 60 * 1000;

/** Fenêtre de tracking partagée avec YouTube — définition unique dans
 *  convex/syncScope.ts (plus deux constantes « à garder synchrones »). */
const ACTIVE_WINDOW_DAYS = TRACKING_WINDOW_DAYS;

/** Plateformes Apify + la `source` du snapshot correspondant. */
const APIFY_PLATFORMS: { plateforme: ApifyPlatform; source: ApifySource }[] = [
  { plateforme: "TikTok", source: "tiktok" },
  { plateforme: "Instagram", source: "instagram" },
];

/**
 * Source d'un relevé de POST écrit par ce module. `snapchat` n'est pas Apify
 * (page publique, cf `convex/snapchatInternal.ts`) mais passe par les mêmes
 * mutations d'écriture : même bucketisation par jour, mêmes marqueurs d'échec.
 */
type ApifySource = "tiktok" | "instagram" | "snapchat" | "facebook";

const apifySourceValidator = v.union(
  v.literal("tiktok"),
  v.literal("instagram"),
  v.literal("snapchat"),
  v.literal("facebook"),
);

/** Plateforme d'un relevé, depuis sa source — table FERMÉE, jamais un ternaire. */
const SOURCE_PLATEFORME: Record<ApifySource, Plateforme> = {
  tiktok: "TikTok",
  instagram: "Instagram",
  snapchat: "Snapchat",
  facebook: "Facebook",
};

export interface ApifySyncSummary {
  ok: boolean;
  /** Raison de l'arrêt précoce (ex. token absent). */
  reason?: string;
  /** Publications TikTok/Insta actives scannées (toutes plateformes). */
  scanned: number;
  /** Publications dont l'URL a donné une clé de post valide. */
  matched: number;
  /** Snapshots écrits (insérés ou mis à jour). */
  synced: number;
  /** Posts indisponibles (privés/supprimés/image Insta sans vues). */
  unavailable: number;
  /** Lots Apify en erreur (non bloquant). */
  errors: number;
  /** Runs Apify lancés (≈ unité de coût). */
  runs: number;
  /** Posts relevés par leur page publique (TikTok, Snapchat — gratuit). */
  recovered: number;
  /** Posts TikTok non tentés faute de temps — repris au relevé de nuit. */
  deferred: number;
  /** Posts perdus malgré le repli — échec persisté sur la publication. */
  failed: number;
}

/**
 * Ce que rend l'écriture d'un relevé. `sibling` : le post est à un AUTRE compte
 * de la créatrice (cf `judgePostOwner`) — ses vues sont écrites, mais les
 * abonnés et la photo servis avec lui sont ceux de cet autre compte.
 */
export type SnapshotWrite = {
  action: "inserted" | "updated" | "skipped" | "foreign_owner";
  sibling?: true;
};

/**
 * Upsert IDEMPOTENT du snapshot Apify du JOUR pour une publication. Si un
 * snapshot de MÊME `source` (tiktok/instagram) existe déjà aujourd'hui (même jour
 * UTC) pour cette publication, on le MET À JOUR au lieu d'en créer un second →
 * relancer la sync le même jour ne duplique pas. Maintient `vuesLatest`
 * (recomputeLatestMetrics), les paliers de bonus (syncBonusForPublication) et
 * l'indicateur `lastApifySyncAt`. Même mécanisme d'écriture que YouTube.
 *
 * Likes : on écrit le like Apify (diggCount TikTok / likesCount Instagram) quand
 * il est fourni ; sinon on PRÉSERVE le dernier like connu (likesLatest) plutôt
 * que d'écraser à 0 (comme YouTube quand likeCount est masqué).
 *
 * Titre : si fourni (légende du post), patché sur la publication (postTitle) —
 * propriété du post, pas une série temporelle, donc hors snapshot.
 *
 * PALIERS : `differerBonus` retire la synchro des paliers de l'écriture. Les
 * relevés en masse le passent tous, puis appellent `syncBonusAfterReleves` en
 * fin de passage — une synchro par créatrice au lieu d'une par post (cf
 * convex/bonusSync.ts). Absent = synchro immédiate, comme avant.
 *
 * AUTEUR (Instagram, TikTok) : `ownerUsername`/`ownerId` rendus par la source
 * (item Apify Instagram, page publique TikTok ou `authorMeta` chez Apify) sont
 * jugés AVANT toute écriture (cf convex/postOwner.ts). Un post PROUVÉ à un
 * autre compte n'écrit rien : la publication est marquée `foreignOwner`, et
 * inscrite en échec avec son motif (« lien d'un autre compte (@x) ») — ce qui
 * dit à l'écran pourquoi elle n'a pas de chiffre. Résultat `foreign_owner`.
 * Un post d'un AUTRE compte de la créatrice est écrit, et rendu `sibling` :
 * ses vues sont à elle, le profil de son auteur n'est pas celui du compte.
 *
 * Partagé par recordApifySnapshot (cron) et e2eRecordApifySnapshot (test).
 */
async function upsertApifySnapshot(
  ctx: MutationCtx,
  args: {
    publicationId: Id<"publications">;
    vues: number;
    likes?: number | null;
    comments?: number | null;
    saves?: number | null;
    title?: string | null;
    capturedAt: number;
    source: ApifySource;
    differerBonus?: boolean;
    ownerUsername?: string | null;
    ownerId?: string | null;
  },
): Promise<SnapshotWrite> {
  const pub = await ctx.db.get(args.publicationId);
  if (!pub) return { action: "skipped" };
  // Lien en double (cf convex/postDuplicates) : la vidéo est relevée sur la
  // publication qui la garde ; écrire ici la compterait deux fois.
  if (pub.duplicateOf !== undefined) return { action: "skipped" };
  // Invariant metricSnapshots : capturedAt jamais antérieur à la publication.
  if (args.capturedAt < pub.datePubli) return { action: "skipped" };

  const owner: PostOwner | undefined =
    args.ownerUsername !== undefined || args.ownerId !== undefined
      ? { ownerUsername: args.ownerUsername ?? null, ownerId: args.ownerId ?? null }
      : undefined;
  const verdict = await judgeAndLearnOwner(ctx, pub, owner);
  if (verdict.kind === "foreign") {
    await ctx.db.patch(pub._id, {
      foreignOwner: { username: verdict.ownerUsername, at: args.capturedAt },
      lastCollectFailureAt: args.capturedAt,
      collectFailureStreak: (pub.collectFailureStreak ?? 0) + 1,
      lastCollectFailureReason: foreignOwnerReason(verdict.ownerUsername),
    });
    return { action: "foreign_owner" };
  }
  const sibling = verdict.kind === "own" && verdict.account === "sibling";

  const dayStart = Math.floor(args.capturedAt / DAY_MS) * DAY_MS;
  const dayEnd = dayStart + DAY_MS;
  const todays = await ctx.db
    .query("metricSnapshots")
    .withIndex("by_publication_and_capturedAt", (q) =>
      q
        .eq("publicationId", args.publicationId)
        .gte("capturedAt", dayStart)
        .lt("capturedAt", dayEnd),
    )
    .collect();
  const existing = todays.find((s) => s.source === args.source);

  const daysSincePublication = Math.floor(
    (args.capturedAt - pub.datePubli) / DAY_MS,
  );
  // Like Apify s'il est fourni, sinon dernier like connu (jamais d'écrasement à 0).
  const likes = args.likes ?? pub.likesLatest ?? 0;
  // Commentaires : MÊME règle que likes (préserve le dernier connu si non fourni).
  const comments = args.comments ?? pub.commentsLatest ?? 0;
  // SAVES : règle DIFFÉRENTE des likes — on ne replie PAS sur 0. `undefined`
  // signifie « non collecté » (Instagram/YouTube n'exposent pas la métrique, et
  // les relevés d'avant ce chantier ne la portaient pas) ; l'écrire à 0 ferait
  // passer une absence pour une mesure et satisferait des seuils à tort.
  // On préserve le dernier connu plutôt que d'effacer une mesure valable.
  const saves = args.saves ?? pub.savesLatest ?? undefined;
  // Patch publication : indicateur de sync + titre (légende) si capturé.
  //
  // La RÉUSSITE EFFACE L'ÉCHEC — les trois marqueurs sont remis à `undefined`,
  // pas laissés à leur ancienne valeur. Un compteur d'échecs consécutifs qui ne
  // se remet pas à zéro finirait par accuser une publication qui va très bien.
  //
  // Le drapeau « lien d'un autre compte » tombe AVEC eux : on n'arrive ici que
  // si le verdict ne l'a pas maintenu, c'est-à-dire si le post est prouvé à
  // elle (cf `judgePostOwner`, `flaggedOwner`).
  const pubPatch: {
    lastApifySyncAt: number;
    postTitle?: string;
    lastCollectFailureAt: undefined;
    collectFailureStreak: undefined;
    lastCollectFailureReason: undefined;
    viewsMaskedBelow: undefined;
    foreignOwner: undefined;
  } = {
    lastApifySyncAt: args.capturedAt,
    lastCollectFailureAt: undefined,
    collectFailureStreak: undefined,
    lastCollectFailureReason: undefined,
    // Une mesure remplace « moins de 1 000 » : le compteur est sorti du masque.
    viewsMaskedBelow: undefined,
    foreignOwner: undefined,
  };
  if (typeof args.title === "string" && args.title.length > 0) {
    pubPatch.postTitle = args.title;
  }

  if (existing) {
    await ctx.db.patch(existing._id, {
      vues: args.vues,
      likes,
      comments,
      saves,
      capturedAt: args.capturedAt,
      daysSincePublication,
    });
    await recomputeLatestMetrics(ctx, args.publicationId);
    if (args.differerBonus !== true) {
      await syncBonusForPublication(ctx, args.publicationId);
    }
    await ctx.db.patch(args.publicationId, pubPatch);
    return sibling ? { action: "updated", sibling } : { action: "updated" };
  }

  await ctx.db.insert("metricSnapshots", {
    projectId: pub.projectId,
    publicationId: args.publicationId,
    capturedAt: args.capturedAt,
    daysSincePublication,
    vues: args.vues,
    likes,
    comments,
    saves,
    createdAt: Date.now(),
    source: args.source,
  });
  await recomputeLatestMetrics(ctx, args.publicationId);
  if (args.differerBonus !== true) {
    await syncBonusForPublication(ctx, args.publicationId);
  }
  await ctx.db.patch(args.publicationId, pubPatch);
  return sibling ? { action: "inserted", sibling } : { action: "inserted" };
}

/**
 * Publications actives (publiées + < ACTIVE_WINDOW_DAYS) d'UNE plateforme
 * (TikTok ou Instagram). `cutoff` passé par l'appelant (une query ne peut pas
 * appeler Date.now()). `projectId` optionnel : absent (cron) = tous les projets ;
 * présent (sync manuelle) = scopé.
 *
 * Rend aussi `compte`, `projectId` et `lastSyncAt` — de quoi appliquer la
 * politique du relevé NOCTURNE (comptes actifs, garde des 2 h, imputation des
 * échecs par projet, cf `convex/syncScope.ts`) sans deuxième scan. Le chemin
 * MANUEL ignore simplement ces champs : son périmètre reste inchangé.
 *
 * `lastSyncAt` = `latestSnapshotAt` (dernier snapshot TOUTES sources) et non
 * `lastApifySyncAt` : c'est le signal « il existe déjà un point de mesure
 * frais », qui est ce que la garde des 2 h veut vraiment savoir, et il vaut pour
 * YouTube comme pour Apify.
 */
export const listActiveApifyPublications = internalQuery({
  args: {
    cutoff: v.number(),
    plateforme: v.union(
      v.literal("TikTok"),
      v.literal("Instagram"),
      v.literal("Snapchat"),
      v.literal("Facebook"),
    ),
    projectId: v.optional(v.id("projects")),
  },
  handler: async (
    ctx,
    { cutoff, plateforme, projectId },
  ): Promise<
    {
      _id: Id<"publications">;
      postUrl: string;
      compte: string;
      projectId: Id<"projects">;
      datePubli: number;
      lastSyncAt?: number;
    }[]
  > => {
    const pubs = projectId
      ? await ctx.db
          .query("publications")
          .withIndex("by_project_plateforme", (q) =>
            q.eq("projectId", projectId).eq("plateforme", plateforme),
          )
          .collect()
      : await ctx.db
          .query("publications")
          .withIndex("by_plateforme", (q) => q.eq("plateforme", plateforme))
          .collect();
    return horsProjetsArretes(pubs, await projetsSansReleves(ctx, projectId))
      .filter(
        (p) =>
          typeof p.postUrl === "string" &&
          p.postUrl.length > 0 &&
          p.datePubli >= cutoff &&
          // Lien en double : sa vidéo est relevée sur la publication gardée.
          p.duplicateOf === undefined,
      )
      .map((p) => ({
        _id: p._id,
        postUrl: p.postUrl as string,
        compte: p.compte,
        projectId: p.projectId,
        datePubli: p.datePubli,
        lastSyncAt: p.latestSnapshotAt,
      }));
  },
});

/** Écrit (upsert idempotent) le snapshot Apify du jour. Appelé par le cron. */
export const recordApifySnapshot = internalMutation({
  args: {
    publicationId: v.id("publications"),
    vues: v.number(),
    likes: v.union(v.number(), v.null()),
    comments: v.union(v.number(), v.null()),
    saves: v.optional(v.union(v.number(), v.null())),
    title: v.optional(v.string()),
    capturedAt: v.number(),
    source: apifySourceValidator,
    /** Paliers synchronisés en fin de passage par l'appelant (cf bonusSync). */
    differerBonus: v.optional(v.boolean()),
    /** Auteur rendu par la source (Instagram, TikTok) — cf convex/postOwner.ts. */
    ownerUsername: v.optional(v.union(v.string(), v.null())),
    ownerId: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (
    ctx,
    args,
  ): Promise<SnapshotWrite> => upsertApifySnapshot(ctx, args),
});

/**
 * Écrit un relevé de PROFIL de compte, déduit d'une publication.
 *
 * L'appelant fournit `publicationId` plutôt qu'un handle : le handle rendu par
 * l'acteur (« kellyleydie ») ne coïncide pas avec celui saisi en base
 * (« @kelly.leydie »), un appariement par chaîne serait faux. La publication,
 * elle, porte son `compte` sans ambiguïté.
 *
 * UN relevé par compte et par jour UTC — même bucketisation que les snapshots de
 * post : rejouer la nuit ne crée pas de doublon, il met à jour.
 *
 * Ignore silencieusement un profil SANS aucun compteur : historiser des lignes
 * vides ferait calculer le delta d'abonnés sur du vide.
 */
/**
 * Enregistre un ÉCHEC de collecte sur une publication.
 *
 * Appelée quand Apify n'a pas rendu le post ET que le repli maison n'a pas pu
 * le lire non plus. C'est la contrepartie de `recordApifySnapshot` : l'un efface
 * les marqueurs d'échec, l'autre les pose.
 *
 * `streak` s'INCRÉMENTE : c'est lui qui permet de distinguer l'aléa d'une nuit
 * d'un post durablement perdu — la distinction que l'ancien `console.warn` ne
 * permettait pas, et qui a laissé 10 publications non relevées pendant 26 jours.
 *
 * Le `reason` est destiné à être LU (« visible par son autrice uniquement »,
 * « HTTP 429 ») : c'est ce qui permettra à l'écran de dire pourquoi une ligne
 * n'a pas de chiffres, au lieu de la peindre à 0.
 */
const collectFailureArgs = {
  publicationId: v.id("publications"),
  at: v.number(),
  reason: v.string(),
  /** Compteur masqué : « moins de N vues » (cf `publications.viewsMaskedBelow`). */
  viewsMaskedBelow: v.optional(v.number()),
};

async function writeCollectFailure(
  ctx: MutationCtx,
  {
    publicationId,
    at,
    reason,
    viewsMaskedBelow,
  }: { publicationId: Id<"publications">; at: number; reason: string; viewsMaskedBelow?: number },
): Promise<{ streak: number }> {
  const pub = await ctx.db.get(publicationId);
  if (!pub) return { streak: 0 };
  const streak = (pub.collectFailureStreak ?? 0) + 1;
  await ctx.db.patch(publicationId, {
    lastCollectFailureAt: at,
    collectFailureStreak: streak,
    // Tronqué : un motif est une phrase, pas un dump de page.
    lastCollectFailureReason: reason.slice(0, 200),
    // Chaque échec dit ce qu'IL sait : absent ici = on ne sait plus rien des
    // vues (le champ est retiré), jamais un « < 1 000 » resté d'une autre nuit.
    viewsMaskedBelow,
  });
  return { streak };
}

export const recordCollectFailure = internalMutation({
  args: collectFailureArgs,
  handler: (ctx, args) => writeCollectFailure(ctx, args),
});

/**
 * E2E — un échec de relevé, par le MÊME chemin que la nuit (« visible par son
 * autrice uniquement », « supprimé »…). Sert e2e/crosspost-pay.spec.ts : un post
 * déclaré privé fait tomber la paie de sa mission (cf convex/missionPayBlock).
 */
export const e2eRecordCollectFailure = e2eMutation({
  args: collectFailureArgs,
  handler: (ctx, args) => writeCollectFailure(ctx, args),
});

export const recordAccountProfile = internalMutation({
  args: {
    publicationId: v.id("publications"),
    capturedAt: v.number(),
    followers: v.optional(v.union(v.number(), v.null())),
    following: v.optional(v.union(v.number(), v.null())),
    totalLikes: v.optional(v.union(v.number(), v.null())),
    source: apifySourceValidator,
  },
  handler: async (ctx, args): Promise<{ action: "written" | "skipped" }> => {
    // LE COMPTE D'ABORD, les compteurs ensuite. L'ordre inverse (l'historique,
    // c'était tout ce que cette mutation faisait) renvoyait « skipped » sans
    // jamais résoudre le compte quand aucun compteur n'arrivait — et l'appelant
    // n'avait alors pas de `compteId` où accrocher la photo de profil, qui,
    // elle, était peut-être bien là.
    const pub = await ctx.db.get(args.publicationId);
    if (!pub) return { action: "skipped" };
    // ⚠️ LE @ SEUL NE SUFFIT PAS À DÉSIGNER UN COMPTE. Sept des quarante-six @
    // de la prod existent à la fois en TikTok et en Instagram
    // (`@introvertgela`, `@juliettesnytch`, `@repackit.io`…). Ce `find` ne
    // filtrait que sur le handle : les abonnés TikTok d'un de ces comptes
    // pouvaient être écrits sur la ligne INSTAGRAM du même @, et la row
    // recopiait `plateforme: compte.plateforme` — donc un relevé TikTok
    // étiqueté Instagram, sans erreur nulle part.
    const compte = matchCompteByHandle(
      await ctx.db
        .query("comptes")
        .withIndex("by_project", (q) => q.eq("projectId", pub.projectId))
        .collect(),
      pub.compte,
      // Table fermée : un ternaire « TikTok sinon Instagram » aurait rangé les
      // abonnés d'un compte Snapchat sous son homonyme Instagram.
      SOURCE_PLATEFORME[args.source],
    );
    // Compte non déclaré en base (publication saisie à la main) : rien à
    // historiser, mais ce n'est pas une erreur de relevé.
    if (!compte) return { action: "skipped" };

    const followers = args.followers ?? undefined;
    const following = args.following ?? undefined;
    const totalLikes = args.totalLikes ?? undefined;
    if (
      followers === undefined &&
      following === undefined &&
      totalLikes === undefined
    ) {
      return { action: "skipped" };
    }

    const dayStart = Math.floor(args.capturedAt / DAY_MS) * DAY_MS;
    const existing = await ctx.db
      .query("accountProfileSnapshots")
      .withIndex("by_compte_capturedAt", (q) =>
        q
          .eq("compteId", compte._id)
          .gte("capturedAt", dayStart)
          .lt("capturedAt", dayStart + DAY_MS),
      )
      .first();

    const row = {
      projectId: pub.projectId,
      compteId: compte._id,
      handle: compte.handle,
      plateforme: compte.plateforme,
      capturedAt: args.capturedAt,
      followers,
      following,
      totalLikes,
      source: args.source,
    };
    if (existing) await ctx.db.patch(existing._id, row);
    else await ctx.db.insert("accountProfileSnapshots", row);
    return { action: "written" };
  },
});

/**
 * Comptes du projet correspondant aux handles donnés — pour les plateformes dont
 * les compteurs de profil demandent un appel DÉDIÉ (Instagram, YouTube).
 *
 * Rend `url` : c'est elle qui sert d'entrée au run de profil Instagram. Un
 * compte sans URL publique ne peut pas être relevé — l'appelant le saute.
 */
export const listComptesForProfiles = internalQuery({
  args: { handles: v.array(v.string()) },
  handler: async (ctx, { handles }) => {
    const wanted = new Set(handles);
    const out: {
      _id: Id<"comptes">;
      projectId: Id<"projects">;
      handle: string;
      plateforme: Plateforme;
      url: string | null;
    }[] = [];
    // Un même pseudo peut vivre dans deux projets : relevé pour l'un, son profil
    // ne doit pas l'être aussi pour celui dont les relevés sont arrêtés.
    const arretes = await projetsSansReleves(ctx);
    for (const c of horsProjetsArretes(await ctx.db.query("comptes").collect(), arretes)) {
      if (!wanted.has(c.handle)) continue;
      out.push({
        _id: c._id,
        projectId: c.projectId,
        handle: c.handle,
        plateforme: c.plateforme,
        url: c.url ?? null,
      });
    }
    return out;
  },
});

/**
 * Écrit un relevé de profil pour un compte DÉSIGNÉ (Instagram/YouTube, dont les
 * compteurs viennent d'un appel dédié) — variante de `recordAccountProfile`, qui
 * part d'une publication parce que TikTok sert ses compteurs avec les vidéos.
 *
 * Même bucketisation par jour UTC, même refus d'historiser un relevé vide.
 */
export const recordAccountProfileByCompte = internalMutation({
  args: {
    compteId: v.id("comptes"),
    capturedAt: v.number(),
    followers: v.optional(v.union(v.number(), v.null())),
    following: v.optional(v.union(v.number(), v.null())),
    totalLikes: v.optional(v.union(v.number(), v.null())),
    source: v.union(
      v.literal("tiktok"),
      v.literal("instagram"),
      v.literal("youtube"),
      v.literal("snapchat"),
    ),
  },
  handler: async (ctx, args): Promise<{ action: "written" | "skipped" }> => {
    const followers = args.followers ?? undefined;
    const following = args.following ?? undefined;
    const totalLikes = args.totalLikes ?? undefined;
    if (
      followers === undefined &&
      following === undefined &&
      totalLikes === undefined
    ) {
      return { action: "skipped" };
    }
    const compte = await ctx.db.get(args.compteId);
    if (!compte) return { action: "skipped" };

    const dayStart = Math.floor(args.capturedAt / DAY_MS) * DAY_MS;
    const existing = await ctx.db
      .query("accountProfileSnapshots")
      .withIndex("by_compte_capturedAt", (q) =>
        q
          .eq("compteId", compte._id)
          .gte("capturedAt", dayStart)
          .lt("capturedAt", dayStart + DAY_MS),
      )
      .first();

    const row = {
      projectId: compte.projectId,
      compteId: compte._id,
      handle: compte.handle,
      plateforme: compte.plateforme,
      capturedAt: args.capturedAt,
      followers,
      following,
      totalLikes,
      source: args.source,
    };
    if (existing) await ctx.db.patch(existing._id, row);
    else await ctx.db.insert("accountProfileSnapshots", row);
    return { action: "written" };
  },
});

/**
 * Cœur du relevé MANUEL. `projectId` présent = scopé au projet de l'admin.
 * `plateformes` absent = toutes ; le bouton lance deux exécutions en parallèle,
 * l'une pour les plateformes payées au post, l'autre pour les pages publiques
 * (cf `requestApifySync`). Si APIFY_API_TOKEN est absent du deployment, log
 * clair + rejet PROPRE (pas d'exception). Un lot Apify en erreur n'empêche pas
 * les autres ; un post indisponible (privé/supprimé/image Insta) est inscrit en
 * échec avec son motif, sans crash. 1 run Apify par lot de 25.
 */
export const runDailySync = internalAction({
  args: {
    projectId: v.optional(v.id("projects")),
    /** Plateformes relevées par CETTE exécution ; absent = toutes. */
    plateformes: v.optional(v.array(plateformeValidator)),
  },
  handler: async (ctx, { projectId, plateformes }): Promise<ApifySyncSummary> => {
    // Publications dont le relevé est TENTÉ pendant ce passage : leurs
    // propriétaires voient leurs paliers synchronisés UNE fois, en fin de
    // passage (cf convex/bonusSync.ts) — y compris si le passage lève à
    // mi-chemin, d'où le `finally`.
    const tentees: Id<"publications">[] = [];
    try {
      const scKey = releveScKey();
      const now = Date.now();
      const cutoff = now - ACTIVE_WINDOW_DAYS * DAY_MS;
      const releve = (p: Plateforme): boolean =>
        plateformes === undefined || plateformes.includes(p);
      // Vidéos d'un défi actif : relevées par le bouton quel que soit leur âge,
      // comme la nuit (cf `selectDueOnManualSync`).
      const defisActifs = new Set<string>(
        releve("Instagram") || releve("Facebook")
          ? await ctx.runQuery(internal.challengeSync.listLiveChallengePublicationIds, {})
          : [],
      );
      const summary: ApifySyncSummary = {
        ok: true,
        scanned: 0,
        matched: 0,
        synced: 0,
        unavailable: 0,
        errors: 0,
        runs: 0,
        recovered: 0,
        deferred: 0,
        failed: 0,
      };

      for (const { plateforme, source } of APIFY_PLATFORMS) {
        if (!releve(plateforme)) continue;
        const actives = await ctx.runQuery(
          internal.apifySync.listActiveApifyPublications,
          projectId ? { cutoff, plateforme, projectId } : { cutoff, plateforme },
        );
        summary.scanned += actives.length;
        // Instagram est payé au post : la cadence de la nuit, pas tout le
        // catalogue (cf `selectDueOnManualSync`). TikTok, lu sur sa page, est
        // gratuit : périmètre complet.
        const pubs =
          plateforme === "Instagram"
            ? selectDueOnManualSync(actives, now, defisActifs)
            : actives;

        // Clé de post par publication (id TikTok / shortcode Insta).
        const keyFor = (url: string): string | null =>
          plateforme === "TikTok" ? tiktokPostId(url) : instagramShortcode(url);
        const targets: {
          publicationId: Id<"publications">;
          key: string;
          url: string;
          /** @ TEL QU'IL EST EN BASE — la photo s'accroche là-dessus. */
          compte: string;
          projectId: Id<"projects">;
        }[] = [];
        // Les plus RÉCENTES d'abord : si le temps manque (TikTok), ce sont les
        // vidéos qui bougent le plus qui passent.
        for (const p of [...pubs].sort((a, b) => b.datePubli - a.datePubli)) {
          const key = keyFor(p.postUrl);
          // URL non rapprochable : inscrite comme échec de collecte AVEC son motif
          // (même traitement que le relevé nocturne, cf convex/nightlyViewsSync).
          // Le `continue` d'origine ne laissait qu'un écart entre `scanned` et
          // `matched` dans un log — invisible depuis l'application.
          if (!key) {
            await ctx.runMutation(internal.apifySync.recordCollectFailure, {
              publicationId: p._id,
              at: now,
              reason: unmatchableUrlReason(p.postUrl, plateforme),
            });
            if (needsLinkResolution(plateforme, p.postUrl)) {
              await ctx.scheduler.runAfter(
                0,
                internal.postUrlResolution.resolvePublicationShortlink,
                { publicationId: p._id },
              );
            }
            continue;
          }
          targets.push({
            publicationId: p._id,
            key,
            url: p.postUrl,
            compte: p.compte,
            projectId: p.projectId,
          });
        }
        summary.matched += targets.length;
        for (const t of targets) tentees.push(t.publicationId);
        if (targets.length === 0) continue;

        if (plateforme === "TikTok") {
          // PAGE PUBLIQUE d'abord, dans la limite de MANUAL_TIKTOK_BUDGET_MS : une
          // action Convex a une durée maximale, et une page toutes les ~2 s ne
          // relève pas un gros projet d'un bloc. Le reste n'est PAS un échec :
          // il attend le relevé de nuit, qui découpe en lots.
          const interne = await collectTikTokInternally(
            ctx,
            targets,
            now,
            BREAKER_CLOSED,
            { deadline: Date.now() + MANUAL_TIKTOK_BUDGET_MS },
          );
          if (interne.avatars.length > 0) {
            await ctx.runAction(internal.compteAvatar.rafraichirAvatars, {
              candidats: interne.avatars.map((a) => ({ ...a, plateforme })),
            });
          }
          const secours = await rescueWithScrapeCreators(
            ctx,
            interne.aSecourir,
            now,
            scKey,
            TIKTOK_RESCUE_BUDGET,
          );
          summary.recovered += interne.releves.length;
          summary.synced += interne.releves.length + secours.releves.length;
          summary.runs += secours.runs;
          summary.deferred += interne.nonTentes.length;
          // Vidéo d'un autre compte : inscrite en échec par la mutation, rien d'écrit.
          const etrangers = interne.foreign + secours.foreign;
          summary.failed += interne.refused + secours.failed + etrangers;
          console.info(
            `[apify-sync] TikTok — ${targets.length} post(s) : ${interne.releves.length} par la page, ` +
              `${secours.releves.length} par ScrapeCreators (${secours.runs} crédit(s)), ${interne.refused} refusé(s), ` +
              (etrangers > 0 ? `${etrangers} lien(s) d'un autre compte non relevé(s), ` : "") +
              `${secours.failed} perdu(s), ${interne.nonTentes.length} reporté(s) au relevé de nuit` +
              (interne.breaker.trippedReason ? ` — COUPE-CIRCUIT : ${interne.breaker.trippedReason}` : "") +
              ".",
          );
          continue;
        }

        if (!scKey) {
          console.error(
            "[apify-sync] clé ScrapeCreators absente — relevé Instagram annulé. " +
              "Posez SCRAPECREATORS_RELEVES_API_KEY (ou SCRAPECREATORS_API_KEY).",
          );
          for (const t of targets) {
            await ctx.runMutation(internal.apifySync.recordCollectFailure, {
              publicationId: t.publicationId,
              at: now,
              reason: "pas de relevé Instagram (clé ScrapeCreators absente)",
            });
          }
          summary.ok = false;
          summary.reason = "missing-api-token";
          summary.failed += targets.length;
          continue;
        }

        // LOT PAR LOT, écrit dès qu'il revient : les chiffres apparaissent au fil
        // des runs au lieu d'attendre le dernier. Le 2026-10-06, 17 lots en série
        // ont laissé l'écran figé 7 min avant la première écriture.
        let runs = 0;
        let unavailable = 0;
        const errors: ScError[] = [];
        for (const lot of planLots(targets)) {
          const r = await fetchInstagramViewsSc(lot, scKey);
          runs += r.calls;
          unavailable += r.unavailable.length;
          errors.push(...r.errors);
          // Instagram n'a pas de lecture publique : le post est inscrit en
          // échec avec son motif, jamais laissé à « 0 vue » sans explication.
          const motif =
            r.errors.length > 0
              ? scFailureReason(r.errors[0])
              : "ScrapeCreators n'a pas rendu le post (privé, supprimé, ou photo sans vues)";
          // Même ordre que la nuit : les posts qui confirment leur compte
          // d'abord (cf `syncInstagramLot`, convex/nightlyViewsSync.ts).
          const ordered = [...lot].sort(
            (a, b) =>
              Number(ownerIsPubHandle(r.stats[b.key]?.ownerUsername ?? null, b.compte)) -
              Number(ownerIsPubHandle(r.stats[a.key]?.ownerUsername ?? null, a.compte)),
          );
          for (const t of ordered) {
            const stat = r.stats[t.key];
            if (stat === undefined) {
              await ctx.runMutation(internal.apifySync.recordCollectFailure, {
                publicationId: t.publicationId,
                at: now,
                reason: motif,
              });
              summary.failed += 1;
              continue;
            }
            const w = await ctx.runMutation(internal.apifySync.recordApifySnapshot, {
              publicationId: t.publicationId,
              vues: stat.views,
              likes: stat.likes,
              comments: stat.comments,
              saves: stat.saves,
              title: stat.title ?? undefined,
              capturedAt: now,
              source,
              differerBonus: true,
              ownerUsername: stat.ownerUsername,
              ownerId: stat.ownerId,
            });
            // Reel d'un autre compte : inscrit en échec par la mutation, rien d'écrit.
            if (w.action === "foreign_owner") summary.failed += 1;
            else if (w.action !== "skipped") summary.synced += 1;
          }
        }
        summary.unavailable += unavailable;
        summary.errors += errors.length;
        summary.runs += runs;

        if (errors.length > 0) {
          console.error(
            `[apify-sync] ${plateforme} — ${errors.length} requête(s) en erreur:`,
            errors,
          );
        }
        if (unavailable > 0) {
          console.warn(
            `[apify-sync] ${plateforme} — ${unavailable} post(s) indisponible(s) (privé/supprimé/image).`,
          );
        }
        console.info(
          `[apify-sync] ${plateforme} OK — ${targets.length} post(s) dus sur ${actives.length} actif(s), ${runs} crédit(s) ScrapeCreators.`,
        );
      }

      // ── Snapchat : pages publiques des Spotlight, gratuites ───────────────────
      const pubsSnap = releve("Snapchat")
        ? await ctx.runQuery(
            internal.apifySync.listActiveApifyPublications,
            projectId
              ? { cutoff, plateforme: "Snapchat" as const, projectId }
              : { cutoff, plateforme: "Snapchat" as const },
          )
        : [];
      summary.scanned += pubsSnap.length;
      const ciblesSnap: {
        publicationId: Id<"publications">;
        projectId: Id<"projects">;
        compte: string;
        key: string;
        url: string;
      }[] = [];
      for (const p of [...pubsSnap].sort((a, b) => b.datePubli - a.datePubli)) {
        // Lien court : "" — l'identifiant sera lu dans l'URL où il redirige.
        const key =
          snapchatSpotlightId(p.postUrl) ?? (isSnapchatShortlink(p.postUrl) ? "" : null);
        if (key === null) {
          await ctx.runMutation(internal.apifySync.recordCollectFailure, {
            publicationId: p._id,
            at: now,
            reason: unmatchableUrlReason(p.postUrl, "Snapchat"),
          });
          summary.failed += 1;
          continue;
        }
        ciblesSnap.push({
          publicationId: p._id,
          projectId: p.projectId,
          compte: p.compte,
          key,
          url: p.postUrl,
        });
      }
      summary.matched += ciblesSnap.length;
      for (const c of ciblesSnap) tentees.push(c.publicationId);
      if (ciblesSnap.length > 0) {
        const snap = await collectSnapchatInternally(ctx, ciblesSnap, now, BREAKER_CLOSED, {
          deadline: Date.now() + MANUAL_SNAPCHAT_BUDGET_MS,
        });
        summary.synced += snap.releves.length;
        summary.recovered += snap.releves.length;
        summary.deferred += snap.nonTentes.length;
        summary.failed += snap.gone + snap.failed;
        console.info(
          `[apify-sync] Snapchat — ${ciblesSnap.length} Spotlight : ${snap.releves.length} relevé(s), ` +
            `${snap.gone} introuvable(s), ${snap.failed} en échec, ${snap.nonTentes.length} reporté(s) au relevé de nuit` +
            (snap.breaker.trippedReason ? ` — COUPE-CIRCUIT : ${snap.breaker.trippedReason}` : "") +
            ".",
        );
      }

      // ── Facebook : ScrapeCreators, un crédit par post ────────────────────────
      const pubsFb = releve("Facebook")
        ? await ctx.runQuery(
            internal.apifySync.listActiveApifyPublications,
            projectId
              ? { cutoff, plateforme: "Facebook" as const, projectId }
              : { cutoff, plateforme: "Facebook" as const },
          )
        : [];
      summary.scanned += pubsFb.length;
      // Payé au post, comme Instagram : la cadence de la nuit, moins ce qui a
      // été relevé il y a moins de 6 h (cf `selectDueOnManualSync`).
      const aRelever = selectDueOnManualSync(pubsFb, now, defisActifs);
      const { retenus: fbRetenus } = planFacebookBudget(
        aRelever,
        facebookNightlyBudget(process.env.APIFY_FACEBOOK_NIGHTLY_BUDGET),
      );
      const ciblesFb: { publicationId: Id<"publications">; key: string; url: string }[] = [];
      for (const p of fbRetenus) {
        const key = facebookMatchKey(p.postUrl);
        if (key === null) {
          await ctx.runMutation(internal.apifySync.recordCollectFailure, {
            publicationId: p._id,
            at: now,
            reason: unmatchableUrlReason(p.postUrl, "Facebook"),
          });
          summary.failed += 1;
          continue;
        }
        ciblesFb.push({ publicationId: p._id, key, url: p.postUrl });
      }
      summary.matched += ciblesFb.length;
      for (const c of ciblesFb) tentees.push(c.publicationId);
      if (ciblesFb.length > 0 && !scKey) {
        for (const t of ciblesFb) {
          await ctx.runMutation(internal.apifySync.recordCollectFailure, {
            publicationId: t.publicationId,
            at: now,
            reason: "pas de relevé Facebook (clé ScrapeCreators absente)",
          });
        }
        summary.failed += ciblesFb.length;
      } else if (ciblesFb.length > 0 && scKey) {
        const fb = await fetchFacebookViewsSc(ciblesFb, scKey);
        summary.runs += fb.runs;
        summary.errors += fb.errors.length;
        for (const t of ciblesFb) {
          const stat = fb.stats[t.key];
          if (stat === undefined) {
            await ctx.runMutation(internal.apifySync.recordCollectFailure, {
              publicationId: t.publicationId,
              at: now,
              reason:
                fb.errors.length > 0
                  ? scFailureReason(fb.errors[0])
                  : "ScrapeCreators n'a pas rendu le post Facebook (privé, supprimé, photo sans vues, ou profil personnel)",
            });
            summary.failed += 1;
            continue;
          }
          const r = await ctx.runMutation(internal.apifySync.recordApifySnapshot, {
            publicationId: t.publicationId,
            vues: stat.views,
            likes: stat.likes,
            comments: stat.comments,
            saves: null,
            title: stat.title ?? undefined,
            capturedAt: now,
            source: "facebook",
            differerBonus: true,
          });
          if (r.action !== "skipped") summary.synced += 1;
        }
        console.info(
          `[apify-sync] Facebook — ${ciblesFb.length} post(s) demandé(s) sur ${pubsFb.length}, ` +
            `${Object.keys(fb.stats).length} rendu(s), ${fb.runs} crédit(s), ${fb.errors.length} requête(s) en erreur.`,
        );
      }

      console.info(
        `[apify-sync] Terminé — ${summary.synced} snapshot(s), ${summary.runs} crédit(s) ScrapeCreators au total (~coût).`,
      );
      return summary;
    } finally {
      const b = await syncBonusAfterReleves(ctx, tentees);
      console.info(
        `[apify-sync] Paliers — ${b.creatrices} créateur(s) synchronisé(s), ` +
          `${b.unlocked} débloqué(s), ${b.revoked} révoqué(s)` +
          (b.echecs > 0 ? `, ${b.echecs} échec(s)` : "") +
          ".",
      );
    }
  },
});

/**
 * Déclenchement MANUEL (admin) — « Synchroniser TikTok/Insta maintenant ».
 * Planifie le relevé, SCOPÉ au projet de l'admin (ctx.projectId), sans
 * attendre le cron. Asynchrone : les snapshots apparaissent au fil de l'eau
 * (réactivité Convex). Gardée par un bloc de permission → le créateur est rejeté.
 *
 * DEUX actions en parallèle : les plateformes payées au post (Apify) n'attendent
 * plus les 5 min de pages TikTok. Le 2026-10-06, en une seule action, le premier
 * chiffre Instagram est arrivé 12 min après le clic, et le relevé a duré 18 min.
 *
 * ⚠️ TS7022 — référence internal.apifySync.runDailySync via le scheduler : type
 * de retour annoté.
 */
export const requestApifySync = permissionMutation("tracker.manage")({
  args: {},
  handler: async (ctx): Promise<{ scheduled: true }> => {
    await ctx.scheduler.runAfter(0, internal.apifySync.runDailySync, {
      projectId: ctx.projectId,
      plateformes: ["Instagram", "Facebook"],
    });
    await ctx.scheduler.runAfter(0, internal.apifySync.runDailySync, {
      projectId: ctx.projectId,
      plateformes: ["TikTok", "Snapchat"],
    });
    return { scheduled: true };
  },
});

/**
 * Test e2e — exerce l'upsert idempotent réel SANS dépendre d'Apify (pas de token
 * requis sur le deployment de test). Gated par le secret e2e.
 */
export const e2eRecordApifySnapshot = e2eMutation({
  args: {
    publicationId: v.id("publications"),
    vues: v.number(),
    likes: v.optional(v.union(v.number(), v.null())),
    comments: v.optional(v.union(v.number(), v.null())),
    saves: v.optional(v.union(v.number(), v.null())),
    title: v.optional(v.string()),
    capturedAt: v.number(),
    source: apifySourceValidator,
    /** Paliers synchronisés en fin de passage par l'appelant (cf bonusSync). */
    differerBonus: v.optional(v.boolean()),
    /** Auteur rendu par la source (Instagram, TikTok) — cf convex/postOwner.ts. */
    ownerUsername: v.optional(v.union(v.string(), v.null())),
    ownerId: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (
    ctx,
    args,
  ): Promise<SnapshotWrite> => upsertApifySnapshot(ctx, args),
});

/**
 * E2E — VOLUME de relevés, pour l'outil MCP `vues` (e2e/mcp-vues.spec.ts) : un
 * relevé toutes les `pasMs` à partir de `debut`, gagnant `vuesParPas` à chaque
 * fois (0 au premier). Insertion brute : ni dédoublonnage par jour ni garde
 * d'auteur — c'est le NOMBRE de relevés lus que le test met à l'épreuve.
 */
export const e2eSemerReleves = e2eMutation({
  args: {
    publicationId: v.id("publications"),
    debut: v.number(),
    pasMs: v.number(),
    n: v.number(),
    vuesParPas: v.number(),
  },
  handler: async (ctx, args) => {
    const pub = await ctx.db.get(args.publicationId);
    if (!pub) throw new Error("Publication introuvable");
    for (let k = 0; k < args.n; k++) {
      const capturedAt = args.debut + k * args.pasMs;
      await ctx.db.insert("metricSnapshots", {
        projectId: pub.projectId,
        publicationId: pub._id,
        capturedAt,
        daysSincePublication: Math.floor((capturedAt - pub.datePubli) / DAY_MS),
        vues: k * args.vuesParPas,
        likes: 0,
        createdAt: capturedAt,
        source: "tiktok",
      });
    }
    return { inseres: args.n };
  },
});

/** E2E — efface les relevés d'un projet, par lots ; `reste` tant qu'il en reste. */
export const e2eEffacerRelevesDuProjet = e2eMutation({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    const lot = await ctx.db
      .query("metricSnapshots")
      .withIndex("by_project_capturedAt", (q) => q.eq("projectId", projectId))
      .take(2_000);
    for (const s of lot) await ctx.db.delete(s._id);
    return { effaces: lot.length, reste: lot.length === 2_000 };
  },
});
