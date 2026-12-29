import {
  authedQuery,
  e2eMutation,
  permissionMutation,
  permissionQuery,
  type ProjectMutationCtx,
} from "./functions";
import { internalMutation } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { v, ConvexError } from "convex/values";
import { internal } from "./_generated/api";
import { coerceSnapshotAge } from "./snapshotMatching";
import { recomputeLatestMetrics } from "./metricSnapshots";
import { resolveDisplayMetrics } from "./metricsDisplay";
import { formatDateFr } from "./dateFr";
import { needsLinkResolution } from "./postUrlShape";
import { cycleIndexOf, cycleWindow, cyclePeriodKey } from "./payCycle";
import { assignmentPublishedAt, syncBonusForPublication } from "./pricing";
import { adCutsPayWindow, payWindowEndsAt } from "./payWindow";
import { parisDayOf, parisDayStart } from "./managerCpm";
import {
  divergesFromWarmup,
  isRemunerated,
  normalizeRemunere,
  remunereAfterWarmupToggle,
} from "./remunerate";
import {
  deleteStorageBestEffort,
  purgePublicationImage,
  purgeUnreferencedImage,
} from "./storageCleanup";
import { ERR, err } from "./errorCodes";
import { assertPostUrlNotLinked, storedPostKey } from "./postDuplicateGuard";
import { PLATEFORMES, plateformeValidator, type Plateforme } from "./platforms";

const mecaniqueValidator = v.union(
  v.literal("Erreur"),
  v.literal("Volume"),
  v.literal("Comparaison"),
  v.literal("Contradiction"),
  v.literal("Universalité"),
  v.literal("Question"),
);

const niveauValidator = v.union(
  v.literal("Broad-A"),
  v.literal("Broad-B"),
  v.literal("Niché"),
);

const formatValidator = v.union(
  v.literal("A"),
  v.literal("B"),
  v.literal("C"),
  v.literal("D"),
  v.literal("E"),
  v.literal("F"),
  v.literal("G"),
  v.literal("H"),
);

const angleValidator = v.union(
  v.literal("Psycho"),
  v.literal("Accusatoire"),
  v.literal("Pédagogique"),
  v.literal("Observation"),
  v.literal("Provocant"),
);

const langueValidator = v.union(v.literal("FR"), v.literal("EN"));

const mediaTypeValidator = v.union(
  v.literal("carousel"),
  v.literal("short"),
  v.literal("screenrecorder"),
);

type MediaTypeServer = "carousel" | "short" | "screenrecorder";

// Defense in depth — dupliqué côté serveur (Convex) car on ne peut pas
// importer lib/media-type.ts depuis un module Convex (tsconfig séparé).
// Logique alignée avec ALLOWED_PLATFORMS_FOR_* côté client.
// Exporté pour la garde de soumission (P8, convex/assignments.submitAssignment).
export function isFormatAllowedOnPlatform(
  mediaType: MediaTypeServer,
  plateforme: Plateforme,
): boolean {
  if (mediaType === "carousel") {
    return plateforme === "TikTok" || plateforme === "Instagram";
  }
  // Short et ScreenRecorder : autorisés sur toutes les plateformes.
  return true;
}

// Préfixe d'ID de publication par mediaType (cf lib/format-config.
// getPublicationIdPrefix — dupliqué côté serveur, cross-tsconfig). Le champ
// Convex reste `carouselId` (Option B) mais son contenu est désormais
// C### (carousel) / S### (short) / SR### (screenrecorder).
const ID_PREFIX: Record<MediaTypeServer, string> = {
  carousel: "C",
  short: "S",
  screenrecorder: "SR",
};

/**
 * Le NUMÉRO d'une publication dans le compteur de son format, rangé sur la
 * ligne à l'écriture (`publications.idNum`) : « C037 » → 37 pour un carrousel.
 * `null` = son id ne compte pas (saisi à la main, autre préfixe, ou un
 * « C037 » legacy sur un short). Ne dépend QUE de `carouselId` et du
 * mediaType (absent = carrousel), qu'aucun chemin ne modifie après l'insert
 * (garde : lib/lectures-id-publication.test.ts).
 *
 * Regex ancré : `^S(\d+)$` ne matche PAS "SR001" (R après S) → pas de
 * collision S/SR.
 */
export function idNumDePublication(
  carouselId: string,
  mediaType: MediaTypeServer | undefined,
): number | null {
  const m = carouselId.match(new RegExp(`^${ID_PREFIX[mediaType ?? "carousel"]}(\\d+)$`));
  return m ? parseInt(m[1], 10) : null;
}

// Les valeurs STOCKÉES de `mediaType` qui comptent pour un format : les lignes
// d'avant les Shorts n'en ont pas, et ce sont des carrousels.
const MEDIA_TYPES_STOCKES: Record<MediaTypeServer, readonly (MediaTypeServer | undefined)[]> = {
  carousel: ["carousel", undefined],
  short: ["short"],
  screenrecorder: ["screenrecorder"],
};

/**
 * Prochain carouselId d'un format dans un projet : plus grand numéro des
 * publications de ce format + 1, sur 3 chiffres au moins (C001, S042, SR100).
 * Compteur PAR PROJET et PAR FORMAT ; le numéro de la plus haute publication
 * supprimée redevient libre.
 *
 * Ne relit plus toutes les publications du projet à chaque appel. Par
 * l'index (projet, mediaType, idNum) : la ligne au plus haut numéro, plus les
 * lignes pas encore numérotées (`idNum` absent : celles d'avant le champ, que
 * la tâche horaire `remplirIdNum` numérote, ou tout chemin qui l'oublierait),
 * dont le numéro se calcule ici. Même résultat que l'ancien calcul sur tout
 * le projet, déployé ou non le remplissage (lib/lectures-id-publication.test.ts).
 */
export async function prochainIdPublication(
  ctx: { db: QueryCtx["db"] },
  projectId: Id<"projects">,
  mediaType: MediaTypeServer,
): Promise<string> {
  const parValeur = await Promise.all(
    MEDIA_TYPES_STOCKES[mediaType].map((stocke) =>
      Promise.all([
        ctx.db
          .query("publications")
          .withIndex("by_project_mediaType_idNum", (q) =>
            q.eq("projectId", projectId).eq("mediaType", stocke),
          )
          .order("desc")
          .first(),
        ctx.db
          .query("publications")
          .withIndex("by_project_mediaType_idNum", (q) =>
            q.eq("projectId", projectId).eq("mediaType", stocke).eq("idNum", undefined),
          )
          .collect(),
      ]),
    ),
  );
  let max = 0;
  for (const [plusHaute, nonNumerotees] of parValeur) {
    // Ordre de l'index : absent < null < nombre. En tête à l'envers, un nombre
    // s'il en existe un ; sinon rien à compter.
    const numeros = [
      plusHaute?.idNum,
      ...nonNumerotees.map((p) => idNumDePublication(p.carouselId, p.mediaType)),
    ];
    for (const n of numeros) {
      if (typeof n === "number" && n > max) max = n;
    }
  }
  return `${ID_PREFIX[mediaType]}${String(max + 1).padStart(3, "0")}`;
}

// ─── Anti-shadowban Shorts — sourceId ────────────────────────────────────────

// Dupliqué de lib/source-id.ts (cross-tsconfig : un module Convex ne peut pas
// importer lib/, cf isFormatAllowedOnPlatform / coerceSnapshotAge). Garder les
// deux implémentations identiques. Règle : trim → strip extension vidéo →
// lowercase.
const VIDEO_EXTENSIONS = [".mp4", ".mov", ".webm", ".avi"];
function normalizeSourceId(raw: string): string {
  const lower = raw.trim().toLowerCase();
  for (const ext of VIDEO_EXTENSIONS) {
    if (lower.endsWith(ext)) {
      return lower.slice(0, lower.length - ext.length);
    }
  }
  return lower;
}

// `formatDateFr` vit désormais dans convex/dateFr.ts (module pur, testé depuis
// lib/date-fr.test.ts) : il était défini ici SANS fuseau, donc rendu en UTC par le
// runtime Convex alors que ses 7 appels formatent `datePubli` — posée à minuit
// PARIS. Cf. l'en-tête du module pour le détail et le piège inverse (emails.ts).

// Statut d'une publication (aligné lib/publication-status isPublished/isLate,
// dupliqué cross-tsconfig). published = postUrl non vide ; late = échéance
// passée sans lien ; draft sinon.
function sourceStatusOf(p: Doc<"publications">): "published" | "draft" | "late" {
  const isPub = typeof p.postUrl === "string" && p.postUrl.length > 0;
  if (isPub) return "published";
  if (p.datePubli < Date.now()) return "late";
  return "draft";
}

/**
 * Récupère les Shorts existants partageant un sourceId normalisé donné.
 * Utilisé par createPublication / updateDraft / duplicateCarousel (validation)
 * et getSourceStatus / listSources (lecture). collect()+filter trivial au
 * volume (pas d'index by_sourceId — décision MVP).
 *
 * `excludeCarouselId` exclut le groupe en cours d'édition (updateDraft) pour
 * ne pas se signaler doublon à soi-même.
 */
async function findExistingSourcePublications(
  ctx: QueryCtx | MutationCtx,
  projectId: Id<"projects">,
  normalizedSourceId: string,
  excludeCarouselId?: string,
): Promise<Array<{ publication: Doc<"publications">; normalizedSourceId: string }>> {
  // A3 — unicité (sourceId × plateforme) scopée projet : on ne cherche QUE
  // dans le projet courant.
  const all = await ctx.db
    .query("publications")
    .withIndex("by_project", (q) => q.eq("projectId", projectId))
    .collect();
  const matches: Array<{
    publication: Doc<"publications">;
    normalizedSourceId: string;
  }> = [];
  for (const p of all) {
    if ((p.mediaType ?? "carousel") !== "short") continue;
    if (p.sourceId === undefined || p.sourceId === "") continue;
    if (normalizeSourceId(p.sourceId) !== normalizedSourceId) continue;
    if (excludeCarouselId !== undefined && p.carouselId === excludeCarouselId) {
      continue;
    }
    matches.push({ publication: p, normalizedSourceId });
  }
  return matches;
}

export const createPublication = permissionMutation("tracker.manage")({
  args: {
    carouselId: v.string(),
    hookId: v.union(v.id("hooks"), v.null()),
    hookText: v.string(),
    mecanique: mecaniqueValidator,
    niveau: niveauValidator,
    // Batch 1 Shorts — mediaType optional (default "carousel" pour rétro-compat
    // avec les callers existants qui ne passent pas le champ). Les champs
    // carousel-only (format/nbSlides/slides) deviennent optionnels au niveau
    // args : leur exigence est revalidée dans le handler selon mediaType.
    mediaType: v.optional(mediaTypeValidator),
    format: v.optional(formatValidator),
    nbSlides: v.optional(v.number()),
    slides: v.optional(
      v.array(v.object({ position: v.number(), texte: v.string() })),
    ),
    // Short-only : script continu remplaçant les slides découpées. Réutilisé
    // par ScreenRecorder.
    script: v.optional(v.string()),
    // Batch D — ScreenRecorder uniquement. Validation handler ci-dessous.
    titre: v.optional(v.string()),
    image: v.optional(v.id("_storage")),
    // Refinement ScreenRecorder — recordingDevice + isRepackaging required
    // pour les nouveaux SR (validation handler ci-dessous). Optional côté
    // args pour rester compat avec carousel/short qui ne les passent pas.
    recordingDevice: v.optional(
      v.union(v.literal("phone"), v.literal("desktop")),
    ),
    isRepackaging: v.optional(v.boolean()),
    angleTonal: angleValidator,
    langue: langueValidator,
    // Refinement Shorts — ICP ciblé. Required pour un Short (validation
    // handler ci-dessous). Optional côté args pour rester compat avec
    // carousel/SR qui ne le passent pas.
    icpId: v.optional(v.id("icps")),
    plateformes: v.array(plateformeValidator),
    compte: v.string(),
    datePubli: v.number(),
    notes: v.string(),
    // Anti-shadowban Shorts — sourceId (cross-format au schéma, validé Shorts
    // only). confirmDuplicateOverride débloque un doublon Instagram/YouTube
    // (jamais TikTok — strict bloquant). cf getSourceStatus pour le pré-gate UI.
    sourceId: v.optional(v.string()),
    confirmDuplicateOverride: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const mediaType = args.mediaType ?? "carousel";

    // Validation côté serveur : carousel/short ont chacun leurs champs requis.
    if (mediaType === "carousel") {
      if (
        args.format === undefined ||
        args.nbSlides === undefined ||
        args.slides === undefined
      ) {
        throw err(ERR.CAROUSEL_FIELDS_REQUIRED, "Carrousel : format, nbSlides et slides sont requis.");
      }
    }
    // Short : pas d'exigence stricte sur script (peut être saisi plus tard
    // via updateDraft). L'UI Batch 2 imposera son propre garde-fou.
    //
    // Batch D — ScreenRecorder : titre (3-200 char trim) ET image
    // (storageId non null) sont REQUIS au moment de la création. script
    // reste optional (peut être saisi plus tard, comme un Short).
    if (mediaType === "screenrecorder") {
      const trimmed = (args.titre ?? "").trim();
      if (trimmed.length < 3 || trimmed.length > 200) {
        throw err(ERR.SCREENREC_TITLE_REQUIRED, "ScreenRecorder : titre requis (3-200 caractères).");
      }
      if (args.image === undefined || args.image === null) {
        throw err(ERR.SCREENREC_IMAGE_REQUIRED, "ScreenRecorder : image requise.");
      }
      // Refinement ScreenRecorder — recordingDevice + isRepackaging required.
      // isRepackaging accepte true OU false explicite (le user voit le
      // toggle), mais pas undefined (= pas choisi). recordingDevice : pas
      // de default, force l'utilisateur à choisir explicitement.
      if (args.recordingDevice === undefined) {
        throw err(ERR.SCREENREC_DEVICE_REQUIRED, "ScreenRecorder : appareil d'enregistrement requis.");
      }
      if (args.isRepackaging === undefined) {
        throw err(ERR.SCREENREC_REPACK_REQUIRED, "ScreenRecorder : indique si c'est un repackaging RepackIt.");
      }
    }

    // Refinement Shorts — l'ICP est REQUIS à la création d'un Short. Pour
    // carousel/screenrecorder, icpId est ignoré silencieusement (pas stocké).
    if (mediaType === "short" && args.icpId === undefined) {
      throw err(ERR.ICP_REQUIRED_FOR_SHORT, "ICP requis pour un Short.");
    }

    // Anti-shadowban Shorts — validation sourceId × plateforme. UNIQUEMENT pour
    // les Shorts avec sourceId fourni (carousel/SR ignorés). TikTok = strict
    // bloquant (toujours) ; Instagram/YouTube = bloquant sauf override confirmé.
    if (mediaType === "short" && args.sourceId !== undefined) {
      const normalized = normalizeSourceId(args.sourceId);
      if (normalized === "") {
        throw err(ERR.SOURCE_ID_INVALID, "SourceId vide ou invalide.");
      }
      const existing = await findExistingSourcePublications(
        ctx,
        ctx.projectId,
        normalized,
      );
      for (const plateforme of args.plateformes) {
        const onPlatform = existing.filter(
          (e) => e.publication.plateforme === plateforme,
        );
        if (onPlatform.length === 0) continue;
        const e = onPlatform[0].publication;
        if (plateforme === "TikTok") {
          throw err(ERR.SHORT_ALREADY_ON_TIKTOK, `Ce short a déjà été posté sur TikTok (compte ${e.compte} le ${formatDateFr(e.datePubli)}). Risque shadowban.`, { compte: e.compte, at: e.datePubli });
        }
        if (args.confirmDuplicateOverride !== true) {
          throw err(ERR.SHORT_ALREADY_ON_PLATFORM, `Ce short est déjà posté sur ${plateforme} (compte ${e.compte} le ${formatDateFr(e.datePubli)}). Confirmer l'override.`, { plateforme, compte: e.compte, at: e.datePubli });
        }
      }
    }

    // Couple plateforme/mediaType : carrousel non autorisé sur YouTube.
    for (const plateforme of args.plateformes) {
      if (!isFormatAllowedOnPlatform(mediaType, plateforme)) {
        throw err(ERR.MEDIA_TYPE_NOT_ALLOWED, `Format ${mediaType} non autorisé sur ${plateforme}.`, { mediaType, plateforme });
      }
    }

    const ids = [];
    for (const plateforme of args.plateformes) {
      const id = await ctx.db.insert("publications", {
        projectId: ctx.projectId,
        // Brouillon : pas de lien, donc pas de vidéo — clé « calculée, vide ».
        postKey: "",
        // Saisie à la main : aucune mission ne la cite (cf convex/publicationLinks).
        assignmentId: null,
        carouselId: args.carouselId,
        // Son numéro dans le compteur de son format (cf prochainIdPublication).
        idNum: idNumDePublication(args.carouselId, mediaType),
        hookId: args.hookId,
        hookText: args.hookText,
        mecanique: args.mecanique,
        niveau: args.niveau,
        // mediaType : on stocke explicitement la valeur résolue (jamais
        // undefined côté DB pour les nouvelles rows). Les rows pré-Batch-1
        // restent undefined et sont coercées via getMediaType().
        mediaType,
        format: args.format,
        nbSlides: args.nbSlides,
        slides: args.slides,
        script: args.script,
        // Batch D — ScreenRecorder uniquement. Pour carousel/short, ces
        // valeurs sont undefined (silencieusement ignorées au insert).
        titre: args.titre,
        image: args.image,
        recordingDevice: args.recordingDevice,
        isRepackaging: args.isRepackaging,
        angleTonal: args.angleTonal,
        langue: args.langue,
        // ICP stocké uniquement pour les Shorts (ignoré pour carousel/SR
        // même si fourni — cf décision "ignoré silencieusement").
        icpId: mediaType === "short" ? args.icpId : undefined,
        plateforme,
        compte: args.compte,
        datePubli: args.datePubli,
        // TD-016 : vuesJ1/J3/J7 retirés du schéma (migrés en metricSnapshots).
        saves: null,
        commentsTotal: null,
        commentsAudit: null,
        profileVisits: null,
        likes: null,
        subsGained: null,
        notes: args.notes,
        // Anti-shadowban — stocké NORMALISÉ (cross-format). Empty → undefined.
        sourceId:
          args.sourceId !== undefined
            ? normalizeSourceId(args.sourceId) || undefined
            : undefined,
      });
      ids.push(id);
    }
    return { ids };
  },
});

/**
 * P8 — matérialise une publication À PARTIR d'un assignment validé. Insert
 * DIRECT (PAS via createPublication, dont les validations par mediaType
 * exigent des champs absents du flux créateur : slides/format pour un
 * carousel, ICP/sourceId pour un short, titre/image pour un SR).
 *
 * Champs éditoriaux absents du flux créateur (mecanique/niveau/angleTonal/
 * hookText/langue) → valeurs par défaut neutres. ARBITRAGE : ces défauts
 * polluent les analytics éditoriales (regroupement par mécanique/niveau) et
 * ne sont pas éditables a posteriori (la pub a un postUrl → updateDraft la
 * refuse). Signalé pour décision produit.
 *
 * internalMutation (jamais exposée à l'API publique) appelée par
 * assignments.validateAssignment via ctx.runMutation (MÊME transaction →
 * atomicité : si la validation échoue ensuite, l'insert est rollback).
 */
export const createFromAssignment = internalMutation({
  args: {
    projectId: v.id("projects"),
    mediaType: mediaTypeValidator,
    plateforme: plateformeValidator,
    compte: v.string(),
    datePubli: v.number(),
    postUrl: v.string(),
    // S3 — combo de script (posts issus d'un assignment de SCRIPT uniquement).
    // undefined pour les assignments de FORMAT → champ absent sur la publication.
    scriptCombo: v.optional(
      v.object({
        campaignId: v.id("scriptCampaigns"),
        hookBrickId: v.id("scriptBricks"),
        // Refonte 3 briques — corpsBrickId LEGACY/optional (cf schema).
        corpsBrickId: v.optional(v.id("scriptBricks")),
        fluxBrickId: v.id("scriptBricks"),
        ctaBrickId: v.id("scriptBricks"),
        comboKey: v.string(),
        // Notif de la vidéo (optionnelle, hors comboKey — cf schema).
        notifBrickId: v.optional(v.id("scriptBricks")),
        // Scénario de la conversation (optionnel, hors comboKey — cf schema).
        scenarioId: v.optional(v.id("scenarios")),
      }),
    ),
    // QUALIFICATION héritée de l'assignation (cf assignments.contentType /
    // remunerated). `isWarmup` est le fait ÉDITORIAL, `remunere` le fait
    // FINANCIER — c'est ICI que vit la source de vérité de la paie ; l'assignation
    // ne fait que la pré-remplir. Absents → publication normale, inchangée.
    isWarmup: v.optional(v.boolean()),
    remunere: v.optional(v.boolean()),
    // La mission qui publie ce post : posée sur la publication
    // (`assignmentId`, cf convex/publicationLinks). Absente (graines de démo qui
    // lient la mission après coup) : la tâche horaire de remplissage la trouve.
    assignmentId: v.optional(v.id("assignments")),
  },
  handler: async (ctx, args) => {
    // Defense-in-depth : carousel interdit YouTube (la garde primaire est à la
    // soumission, cf submitAssignment).
    if (!isFormatAllowedOnPlatform(args.mediaType, args.plateforme)) {
      throw err(
        ERR.MEDIA_TYPE_NOT_ALLOWED,
        `Format ${args.mediaType} non autorisé sur ${args.plateforme}.`,
        { mediaType: args.mediaType, plateforme: args.plateforme },
      );
    }
    // Compteur d'ID PAR PROJET, identique à getNextPublicationId.
    const carouselId = await prochainIdPublication(ctx, args.projectId, args.mediaType);

    const id = await ctx.db.insert("publications", {
      projectId: args.projectId,
      carouselId,
      idNum: idNumDePublication(carouselId, args.mediaType),
      // Pas de hook éditorial pour un post créateur matérialisé.
      hookId: null,
      hookText: "",
      // Défauts neutres (champs requis non capturés par le flux créateur).
      mecanique: "Question",
      niveau: "Broad-A",
      mediaType: args.mediaType,
      angleTonal: "Observation",
      langue: "FR",
      plateforme: args.plateforme,
      compte: args.compte,
      ...(args.isWarmup !== undefined ? { isWarmup: args.isWarmup } : {}),
      ...(args.remunere !== undefined ? { remunere: args.remunere } : {}),
      datePubli: args.datePubli,
      // Métriques vides (alimentées ensuite par les snapshots J+X).
      saves: null,
      commentsTotal: null,
      commentsAudit: null,
      profileVisits: null,
      likes: null,
      subsGained: null,
      notes: "",
      // postUrl non vide → publication "publiée" de plein droit (KPIs, verdicts,
      // snapshots s'appliquent).
      postUrl: args.postUrl,
      // La vidéo derrière le lien (cf convex/postDuplicateGuard). Un lien court
      // TikTok a ici la clé de son adresse ; sa résolution la remplace.
      postKey: storedPostKey(args.postUrl),
      // S3 — undefined (format) → champ omis ; objet (script) → join analytics.
      scriptCombo: args.scriptCombo,
      ...(args.assignmentId !== undefined ? { assignmentId: args.assignmentId } : {}),
    });
    // Résolution shortlink TikTok → canonique (async, action), pour que la sync
    // métriques rapproche le post. No-op si non-TikTok / non-shortlink.
    if (needsLinkResolution(args.plateforme, args.postUrl)) {
      await ctx.scheduler.runAfter(
        0,
        internal.postUrlResolution.resolvePublicationShortlink,
        { publicationId: id },
      );
    }
    return id;
  },
});

/**
 * Prochain carouselId pour un mediaType donné (compteur distinct par format).
 * mediaType optional → default "carousel" (backward compat pour un caller
 * oublié qui n'enverrait pas l'arg). Préfixe automatique C### / S### / SR###.
 */
export const getNextPublicationId = permissionQuery("tracker.manage")({
  args: { mediaType: v.optional(mediaTypeValidator) },
  handler: async (ctx, args) => {
    // A2 — compteur PAR PROJET : on ne compte que les publications du projet.
    return await prochainIdPublication(ctx, ctx.projectId, args.mediaType ?? "carousel");
  },
});

/**
 * Backward-compat : ancien nom de getNextPublicationId, conservé pour ne pas
 * casser les callers carousel existants (route legacy app/nouveau encore
 * présente sur disque + specs e2e). Délègue au compteur carousel. Le nouveau
 * code (NouveauModal) utilise getNextPublicationId({ mediaType }).
 */
export const getNextCarouselId = permissionQuery("legacy.access")({
  args: {},
  handler: async (ctx) => {
    return await prochainIdPublication(ctx, ctx.projectId, "carousel");
  },
});

/** Publications numérotées par passage : borne d'une mutation. */
export const LOT_ID_NUM = 500;

/**
 * UN passage : au plus `lot` publications pas encore numérotées (`idNum`
 * absent) d'un projet et d'une valeur de mediaType, par l'index, et leur
 * numéro posé — `null` compris (« ne compte pas »), qui les sort de la plage
 * des absentes. Idempotent. `0` = plus rien à numéroter.
 */
export async function remplirIdNumUnLot(
  ctx: MutationCtx,
  lot: number = LOT_ID_NUM,
): Promise<number> {
  const projects = await ctx.db.query("projects").collect();
  for (const project of projects) {
    for (const stocke of [undefined, "carousel", "short", "screenrecorder"] as const) {
      const aNumeroter = await ctx.db
        .query("publications")
        .withIndex("by_project_mediaType_idNum", (q) =>
          q.eq("projectId", project._id).eq("mediaType", stocke).eq("idNum", undefined),
        )
        .take(lot);
      if (aNumeroter.length === 0) continue;
      for (const p of aNumeroter) {
        await ctx.db.patch(p._id, { idNum: idNumDePublication(p.carouselId, p.mediaType) });
      }
      return aNumeroter.length;
    }
  }
  return 0;
}

/**
 * Tâche HORAIRE (convex/crons.ts) : numérote les publications qui n'ont pas
 * `idNum`, un lot par passage, et se replanifie tant qu'elle trouve du
 * travail. Au premier passage après le déploiement, tout l'existant y passe
 * en quelques passages ; ensuite elle ne lit que des plages vides. Avant
 * comme après, prochainIdPublication rend le même id : une ligne non
 * numérotée y est lue et calculée.
 */
export const remplirIdNum = internalMutation({
  args: {},
  handler: async (ctx): Promise<{ numerotees: number }> => {
    const numerotees = await remplirIdNumUnLot(ctx);
    if (numerotees > 0) {
      await ctx.scheduler.runAfter(0, internal.publications.remplirIdNum, {});
    }
    return { numerotees };
  },
});

/**
 * Batch D — listPublications enrichit chaque row avec `imageUrl` (résolu
 * depuis le storageId via ctx.storage.getUrl). N+1 acceptable au volume
 * actuel ; à 100+ ScreenRecorders, optimiser via batched query (TD-011).
 *
 * Pour les rows sans image (carousel/short ou ScreenRecorder dont l'image
 * a été supprimée du storage), imageUrl = null. Le client ne doit JAMAIS
 * s'appuyer sur p.image directement pour afficher une URL — toujours
 * passer par imageUrl exposé par cette query.
 */
export const listPublications = permissionQuery("tracker.manage")({
  args: {
    // Refactor multi-snapshots — période d'âge sélectionnée globalement (UI).
    // Optional → "latest" (cf coerceSnapshotAge). customDay pour age="custom".
    snapshotAge: v.optional(v.string()),
    customDay: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const age = coerceSnapshotAge(args.snapshotAge);
    const rows = await ctx.db
      .query("publications")
      .withIndex("by_project_datePubli", (q) =>
        q.eq("projectId", ctx.projectId),
      )
      .order("desc")
      .collect();

    // Enrichissement ICP (scopé projet).
    const icps = await ctx.db
      .query("icps")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    const icpMap = new Map(icps.map((i) => [i._id, i]));

    // Métriques résolues par publication. Vue "latest" (défaut) → champs
    // dénormalisés, ZÉRO lecture de metricSnapshots (le coût ne dépend plus de
    // l'historique). Vues âgées → range-scan borné par publication (cf
    // resolveDisplayMetrics).
    return await Promise.all(
      rows.map(async (p) => {
        const imageUrl =
          p.image !== undefined && p.image !== null
            ? await ctx.storage.getUrl(p.image)
            : null;
        const icpDoc = p.icpId ? icpMap.get(p.icpId) : null;
        const icp = icpDoc
          ? { nom: icpDoc.nom, color: icpDoc.color ?? null }
          : null;
        const displayMetrics = await resolveDisplayMetrics(
          ctx,
          p,
          age,
          args.customDay,
        );
        return { ...p, imageUrl, icp, displayMetrics };
      }),
    );
  },
});

/**
 * Batch B — résout un carouselId vers son mediaType pour permettre au
 * catch-all /p/[carouselId] de rediriger vers la bonne page format.
 *
 * Retourne la PREMIÈRE row (n'importe laquelle) pour ce carouselId : toutes
 * les rows partagent le même mediaType par construction (cf updateDraft +
 * duplicateCarousel qui propagent source.mediaType).
 *
 * Coercion mediaType : alignée avec lib/media-type.getMediaType côté client
 * (rows pré-Batch-1-Shorts → "carousel"). Dupliquée car cross-tsconfig.
 */
export const getByCarouselId = permissionQuery("legacy.access")({
  args: {
    carouselId: v.string(),
    snapshotAge: v.optional(v.string()),
    customDay: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    // A2 — résolution (projectId, carouselId) : carouselId n'est plus unique
    // globalement.
    const row = await ctx.db
      .query("publications")
      .withIndex("by_project_carouselId", (q) =>
        q.eq("projectId", ctx.projectId).eq("carouselId", args.carouselId),
      )
      .first();
    if (!row) return null;
    const age = coerceSnapshotAge(args.snapshotAge);
    return {
      _id: row._id,
      carouselId: row.carouselId,
      mediaType: (row.mediaType ?? "carousel") as MediaTypeServer,
      // Même résolution bornée que listPublications (latest → dénormalisé,
      // âgé → range-scan borné de cette seule publication).
      displayMetrics: await resolveDisplayMetrics(ctx, row, age, args.customDay),
    };
  },
});

/**
 * P3 — resolver deeplink legacy `/p/[carouselId]` HORS contexte projet. Cherche
 * le carouselId dans TOUS les projets (index global by_carouselId) puis retient
 * le premier match ACCESSIBLE à l'utilisateur (superadmin → tous ; sinon →
 * membership). Retourne le slug du projet + mediaType pour rediriger vers la
 * route scopée, ou null (→ 404 propre côté UI). Non scopé projet : authedQuery.
 */
export const resolveCarouselForUser = authedQuery({
  args: { carouselId: v.string() },
  handler: async (ctx, { carouselId }) => {
    const matches = await ctx.db
      .query("publications")
      .withIndex("by_carouselId", (q) => q.eq("carouselId", carouselId))
      .collect();
    if (matches.length === 0) return null;
    const user = await ctx.db.get(ctx.userId);
    const isSuperadmin = user?.role === "superadmin";
    for (const pub of matches) {
      let allowed = isSuperadmin;
      if (!allowed) {
        const membership = await ctx.db
          .query("memberships")
          .withIndex("by_user_project", (q) =>
            q.eq("userId", ctx.userId).eq("projectId", pub.projectId),
          )
          .first();
        allowed = membership !== null;
      }
      if (!allowed) continue;
      const project = await ctx.db.get(pub.projectId);
      if (project === null) continue;
      return {
        projectSlug: project.slug,
        mediaType: (pub.mediaType ?? "carousel") as MediaTypeServer,
      };
    }
    return null;
  },
});

export const updateMetrics = permissionMutation("tracker.manage")({
  args: {
    id: v.id("publications"),
    // TD-016 : vuesJ1/J3/J7 retirés (le front saisit via les snapshots).
    saves: v.optional(v.union(v.number(), v.null())),
    commentsTotal: v.optional(v.union(v.number(), v.null())),
    commentsAudit: v.optional(v.union(v.number(), v.null())),
    profileVisits: v.optional(v.union(v.number(), v.null())),
    // Batch 1 Shorts — métriques short-only, nullable comme les autres.
    // L'UI carrousel ne les saisit pas (les laisse undefined → ne patch pas).
    likes: v.optional(v.union(v.number(), v.null())),
    subsGained: v.optional(v.union(v.number(), v.null())),
    notes: v.optional(v.string()),
    // Refinement Shorts — édition de l'ICP d'un Short publié via le dialog
    // métriques (le seul point d'édition d'un publié — updateDraft refuse
    // les rows publiées). Patch single-row, cohérent avec la granularité de
    // ce dialog. null = désassigner, Id = assigner, absent = ne pas toucher.
    icpId: v.optional(v.union(v.id("icps"), v.null())),
    // postUrl est volontairement intégré ici plutôt que dans une mutation
    // dédiée setPublishedUrl : l'utilisateur saisit le lien dans le même
    // dialog que les métriques (PublicationEditDialog), donc 1 seul appel
    // mutation au save. Passer "" remet la publication en "à venir".
    postUrl: v.optional(v.string()),
    // Anti-shadowban — édition rétroactive du sourceId d'un Short PUBLIÉ
    // (backfill S007/S008). Stocké normalisé. "" = unset. Pas de validation
    // triple-chemin ici : la row est déjà postée (historique), le but est
    // juste de la rattacher à sa source pour la matrice /shorts/sources.
    sourceId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const { id, icpId, sourceId, ...rest } = args;
    const existing = await ctx.db.get(id);
    if (!existing || existing.projectId !== ctx.projectId) {
      throw new Error("Publication not found");
    }

    const update: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(rest)) {
      if (value !== undefined) update[key] = value;
    }
    if (icpId !== undefined) {
      update.icpId = icpId === null ? undefined : icpId;
    }
    if (sourceId !== undefined) {
      update.sourceId = normalizeSourceId(sourceId) || undefined;
    }
    // Lien posé ou changé : même garde qu'à la publication d'une mission — la
    // vidéo ne s'attache qu'à une publication du projet — et la clé suit.
    if (args.postUrl !== undefined && args.postUrl !== existing.postUrl) {
      if (args.postUrl.length > 0) {
        await assertPostUrlNotLinked(
          ctx,
          ctx.projectId,
          args.postUrl,
          existing.plateforme,
          new Set([id as string]),
        );
      }
      update.postKey = storedPostKey(args.postUrl);
    }

    await ctx.db.patch(id, update);
    // Si l'admin pose/édite un lien court TikTok ou un lien de partage
    // Instagram → résolution canonique (async) pour que la sync métriques
    // rapproche le post.
    if (
      typeof args.postUrl === "string" &&
      args.postUrl.length > 0 &&
      needsLinkResolution(existing.plateforme, args.postUrl)
    ) {
      await ctx.scheduler.runAfter(
        0,
        internal.postUrlResolution.resolvePublicationShortlink,
        { publicationId: id },
      );
    }
    return { ok: true };
  },
});

/**
 * Modification du compte d'une publication PUBLIÉE, autorisée UNE SEULE fois
 * (friction observée : erreur de saisie du compte ~1/15 au moment du post).
 *
 * Garde-fous serveur :
 *   - publication doit être publiée (postUrl non vide) — sinon le compte est
 *     librement éditable via le DraftEditView.
 *   - accountModified !== true (modification unique et définitive).
 *   - le nouveau compte doit exister sur la MÊME plateforme que la pub.
 *
 * Patch single-row (chaque row = 1 plateforme a son propre compte). Pas de
 * updatedAt sur publications → non patché. Pattern cohérent avec updateMetrics.
 */
export const updatePublishedAccount = permissionMutation("tracker.manage")({
  args: { id: v.id("publications"), newCompte: v.string() },
  handler: async (ctx, args) => {
    const pub = await ctx.db.get(args.id);
    if (!pub || pub.projectId !== ctx.projectId) {
      throw err(ERR.PUBLICATION_NOT_FOUND, "Publication introuvable.");
    }

    const isPub = typeof pub.postUrl === "string" && pub.postUrl.length > 0;
    if (!isPub) {
      throw err(ERR.ACCOUNT_EDIT_AFTER_PUBLISH, "Modification du compte uniquement possible après publication.");
    }
    if (pub.accountModified === true) {
      throw err(ERR.ACCOUNT_EDIT_ONCE, "Le compte ne peut être modifié qu'une seule fois.");
    }

    const comptes = await ctx.db
      .query("comptes")
      .withIndex("by_project_plateforme", (q) =>
        q.eq("projectId", ctx.projectId).eq("plateforme", pub.plateforme),
      )
      .collect();
    const match = comptes.find((c) => c.handle === args.newCompte);
    if (!match) {
      throw err(ERR.ACCOUNT_NOT_ON_PLATFORM, `Le compte ${args.newCompte} n'existe pas sur ${pub.plateforme}.`, { newCompte: args.newCompte, plateforme: pub.plateforme });
    }

    await ctx.db.patch(args.id, {
      compte: args.newCompte,
      accountModified: true,
    });
    return { ok: true };
  },
});

// ─── Warmup — flag PAR POST excluant de la paie (rentabilité P1) ─────────────

/**
 * Contexte de PAIE d'un post — sert les DEUX bascules (warmup éditorial et
 * rémunération financière), qui partagent exactement le même verrou.
 *
 * `locked` = le CYCLE de paie du post est DÉJÀ PAYÉ (flags figés). RÉUTILISE la
 * logique de cycle existante (aucune réinvention) : résout la vidéo (assignment)
 * propriétaire du post — même résolution que pricing.syncBonusForPublication —
 * → son créateur (firstPostAt = ancre) → l'index de cycle de la date de
 * publication (cycleIndexOf) → la clé de période (cyclePeriodKey), puis cherche
 * une row payments `paid` sur cette période.
 *
 * `payLinked` = le post est rattaché à une vidéo (sinon les flags n'ont aucun
 * effet sur la paie). Un post sans vidéo / sans ancre n'a AUCUN cycle → jamais
 * verrouillé (rien à geler).
 *
 * Les BORNES du cycle et la date de paiement remontent avec : un refus doit
 * pouvoir dire POURQUOI et DEPUIS QUAND, pas seulement « impossible ».
 */
export async function publicationPayContext(
  ctx: QueryCtx | MutationCtx,
  pub: Doc<"publications">,
): Promise<{
  payLinked: boolean;
  locked: boolean;
  cycleStart: number | null;
  cycleEnd: number | null;
  paidAt: number | null;
}> {
  const UNLINKED = {
    payLinked: false,
    locked: false,
    cycleStart: null,
    cycleEnd: null,
    paidAt: null,
  };
  const assignments = await ctx.db
    .query("assignments")
    .withIndex("by_project", (q) => q.eq("projectId", pub.projectId))
    .collect();
  const a = assignments.find(
    (x) =>
      (x.targets ?? []).some((t) => t.publicationId === pub._id) ||
      x.publicationId === pub._id,
  );
  if (!a) return UNLINKED;
  const creator = await ctx.db.get(a.creatorId);
  const firstPostAt = creator?.firstPostAt;
  if (firstPostAt === undefined) return { ...UNLINKED, payLinked: true };
  const cycleIndex = cycleIndexOf(firstPostAt, assignmentPublishedAt(a));
  const { cycleStart, cycleEnd } = cycleWindow(firstPostAt, cycleIndex);
  const period = cyclePeriodKey(cycleStart);
  const paidRow = (
    await ctx.db
      .query("payments")
      .withIndex("by_creator", (q) => q.eq("creatorId", a.creatorId))
      .collect()
  ).find(
    (p) =>
      p.projectId === pub.projectId &&
      p.period === period &&
      p.status === "paid",
  );
  return {
    payLinked: true,
    locked: paidRow !== undefined,
    cycleStart,
    cycleEnd,
    paidAt: paidRow?.paidAt ?? null,
  };
}

/** Date FR courte et déterministe (UTC) — messages de verrou. */
function frDate(ms: number): string {
  const d = new Date(ms);
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  return `${dd}/${mm}/${d.getUTCFullYear()}`;
}

/**
 * Message de refus DATÉ. « Impossible » n'apprend rien : on dit quel cycle est
 * en cause, sur quelles bornes, et depuis quand il est payé.
 */
/**
 * Le verrou de paie en PARAMÈTRES, pour que le client écrive la phrase dans sa
 * langue. Les parties absentes (bornes, date de paiement) passent par un
 * `select` ; leurs instants valent 0 quand ils manquent, jamais rendus.
 */
export function lockedParams(
  whatKey: string,
  ctxInfo: { cycleStart: number | null; cycleEnd: number | null; paidAt: number | null },
): { whatKey: string; hasRange: string; startAt: number; endAt: number; paid: string; paidAt: number } {
  const range = ctxInfo.cycleStart !== null && ctxInfo.cycleEnd !== null;
  return {
    whatKey,
    hasRange: range ? "yes" : "no",
    startAt: ctxInfo.cycleStart ?? 0,
    endAt: ctxInfo.cycleEnd ?? 0,
    paid: ctxInfo.paidAt !== null ? "yes" : "no",
    paidAt: ctxInfo.paidAt ?? 0,
  };
}

export function lockedMessage(
  quoi: string,
  ctxInfo: { cycleStart: number | null; cycleEnd: number | null; paidAt: number | null },
): string {
  const bornes =
    ctxInfo.cycleStart !== null && ctxInfo.cycleEnd !== null
      ? ` du ${frDate(ctxInfo.cycleStart)} au ${frDate(ctxInfo.cycleEnd)}`
      : "";
  const quand =
    ctxInfo.paidAt !== null ? `, payé le ${frDate(ctxInfo.paidAt)}` : " (déjà payé)";
  return (
    `Le cycle de paie${bornes} de ce post est clos${quand} : ${quoi} y est figé. ` +
    `Le montant déjà versé n'est jamais recalculé — modifier ce réglage ferait ` +
    `diverger l'affichage de ce qui a réellement été payé.`
  );
}

/**
 * ADMIN — état des DEUX flags d'un post + verrou, pour piloter les deux bascules.
 * null si le post n'existe pas / hors projet.
 *
 * Rend l'état EFFECTIF (`isRemunerated`) et pas seulement les champs bruts : le
 * piège du LOT 2 est précisément que `remunere` prime silencieusement sur
 * `isWarmup`, donc l'écran doit montrer la conclusion, pas les ingrédients.
 * `diverges` = le post s'écarte de la règle par défaut « payé ssi pas warmup »,
 * ce qui mérite d'être dit explicitement à l'écran.
 */
export const getPublicationPayFlags = permissionQuery("tracker.manage")({
  args: { publicationId: v.id("publications") },
  handler: async (ctx, { publicationId }) => {
    const pub = await ctx.db.get(publicationId);
    if (!pub || pub.projectId !== ctx.projectId) return null;
    const { payLinked, locked, cycleStart, cycleEnd, paidAt } =
      await publicationPayContext(ctx, pub);
    const flags = { isWarmup: pub.isWarmup === true, remunere: pub.remunere };
    return {
      isWarmup: flags.isWarmup,
      isRemunerated: isRemunerated(flags),
      diverges: divergesFromWarmup(flags),
      sparkAd: await sparkAdState(ctx, pub),
      locked,
      payLinked,
      cycleStart,
      cycleEnd,
      paidAt,
    };
  },
});

/**
 * ADMIN — pose/retire le flag WARMUP d'un post (fait ÉDITORIAL : le contenu ne
 * mentionne pas l'app). Jamais le créateur.
 *
 * ⚠️ Ce flag pilote les VUES PROMO et le cumul des PALIERS. Côté PAIE (fixe/CPM),
 * deux cas — c'est la séparation du LOT 2, et l'UI doit le dire :
 *   - post SANS `remunere` explicite (le cas normal) : la paie SUIT la bascule.
 *     Passer un post en warmup le sort de la paie, l'en sortir l'y remet.
 *   - post dont la rémunération a été fixée EXPLICITEMENT (`remunere`, cf
 *     setPublicationRemuneration) : cette décision garde son effet, la bascule ne
 *     la contredit pas.
 *
 * La forme stockée est RENORMALISÉE dans les deux cas (remunereAfterWarmupToggle) :
 * on n'écrit jamais une valeur qui ne fait que répéter la règle par défaut, sans
 * quoi le post serait ÉPINGLÉ et ses bascules futures deviendraient silencieusement
 * inopérantes — le mode de panne qu'avait produit `backfillRemunere` sur 143
 * publications (cf lib/remunerate.ts).
 *
 * Réversible MAIS borné : VERROUILLÉ dès que le cycle du post est payé — garde
 * SERVEUR, pas seulement l'UI, et le refus est DATÉ. Ne touche jamais un cycle
 * payé (il lit ses lineItems gelées). Re-sync des paliers ensuite : retirer le
 * warmup peut refranchir un palier (idempotent, immuable).
 */
/**
 * Journalise une bascule de drapeau de paie — EN AJOUT SEUL (cf. schema).
 *
 * Appelée APRÈS le patch, et seulement quand la valeur CHANGE : les deux
 * mutations retournent en no-op si l'état voulu est déjà celui en base, donc le
 * journal ne consigne que de vrais événements. Un journal qui enregistre les
 * non-événements devient illisible, et c'est comme ça qu'on cesse de le lire.
 */
/**
 * Efface les relevés rapides d'une publication et sa dernière tentative (cf
 * convex/earlyReadings.ts). Ils appartiennent à SA vidéo : un changement de lien
 * ou une suppression les rendent faux ou orphelins — et sans tentative, la
 * nouvelle vidéo est relevée dès le passage suivant au lieu d'attendre 2 h.
 */
export async function deleteEarlyReadings(
  ctx: MutationCtx,
  publicationId: Id<"publications">,
): Promise<void> {
  const rows = await ctx.db
    .query("earlyReadings")
    .withIndex("by_publication_capturedAt", (q) => q.eq("publicationId", publicationId))
    .collect();
  for (const r of rows) await ctx.db.delete(r._id);
  const attempt = await ctx.db
    .query("earlyReadingAttempts")
    .withIndex("by_publication", (q) => q.eq("publicationId", publicationId))
    .first();
  if (attempt) await ctx.db.delete(attempt._id);
}

/**
 * Efface TOUT ce qui a été mesuré d'une publication : relevés (metricSnapshots),
 * relevés rapides et dernière tentative. Rend les documents effacés (le journal
 * MCP les garde en entier). N'écrit PAS les champs « latest » : l'appelant
 * enchaîne `recomputeLatestMetrics`, qui les vide faute de relevé.
 *
 * Partagé par le re-ciblage d'un lien (`retrackPublication`) et le drapeau
 * « lien en double » (convex/postDuplicates) : deux gestes qui disent « ces
 * relevés ne sont pas ceux de cette publication ».
 */
export async function purgeMeasurements(
  ctx: MutationCtx,
  publicationId: Id<"publications">,
): Promise<{ snapshots: Doc<"metricSnapshots">[]; earlyReadings: Doc<"earlyReadings">[] }> {
  const snapshots = await ctx.db
    .query("metricSnapshots")
    .withIndex("by_publication_and_capturedAt", (q) =>
      q.eq("publicationId", publicationId),
    )
    .collect();
  for (const snap of snapshots) await ctx.db.delete(snap._id);
  // Même raison pour les relevés rapides : ils décrivent la même vidéo.
  const earlyReadings = await ctx.db
    .query("earlyReadings")
    .withIndex("by_publication_capturedAt", (q) => q.eq("publicationId", publicationId))
    .collect();
  await deleteEarlyReadings(ctx, publicationId);
  return { snapshots, earlyReadings };
}

/**
 * RE-CIBLE une publication sur une AUTRE vidéo : c'est le geste « la créatrice
 * s'est trompée de lien ».
 *
 * ⚠️ DESTRUCTEUR, et il doit l'être. Les relevés déjà accumulés décrivent la
 * MAUVAISE vidéo : les garder mélangerait deux courbes sans aucun moyen de les
 * séparer ensuite, et laisserait la médiane, le J+X, le RPM et le CPM se
 * calculer sur des vues qui n'ont jamais appartenu à ce post (423 000 au lieu
 * de 35 000, cas réel). On efface donc l'historique du post, on remet ses
 * valeurs « latest » à zéro via le recalcul standard, et le prochain relevé
 * repart de la bonne vidéo.
 *
 * Ce qui NE bouge PAS, volontairement :
 *  - `datePubli` et l'ancre de paie : la correction dit QUELLE vidéo suivre,
 *    pas QUAND elle a été publiée. Déplacer la date ferait glisser le post dans
 *    un autre cycle de paie — éventuellement déjà payé.
 *  - la qualification (warmup / rémunéré) : elle porte sur la mission, pas sur
 *    le lien.
 *
 * L'appelant DOIT avoir vérifié le verrou de paie (publicationPayContext) : un
 * cycle payé a figé son montant sur les vues de l'ancienne vidéo.
 */
export async function retrackPublication(
  ctx: MutationCtx,
  pub: Doc<"publications">,
  url: string,
): Promise<{ deletedSnapshots: number; viewsBefore: number | undefined }> {
  const { snapshots } = await purgeMeasurements(ctx, pub._id);

  // Ce qui décrivait l'ANCIEN lien tombe avec lui : le drapeau « lien d'un
  // autre compte » et le drapeau « lien en double » (c'est précisément le geste
  // qui les répare) et les marqueurs d'échec — sans quoi le lien corrigé
  // s'afficherait « Non mesuré — lien d'un autre compte » jusqu'à son premier
  // relevé. La clé de post suit le nouveau lien.
  await ctx.db.patch(pub._id, {
    postUrl: url,
    postKey: storedPostKey(url),
    duplicateOf: undefined,
    foreignOwner: undefined,
    lastCollectFailureAt: undefined,
    collectFailureStreak: undefined,
    lastCollectFailureReason: undefined,
    viewsMaskedBelow: undefined,
  });
  // Remet les champs dénormalisés en cohérence : plus aucun snapshot ⇒ tous les
  // « latest » sont effacés (le helper le fait déjà, on ne le redouble pas ici).
  await recomputeLatestMetrics(ctx, pub._id);
  // Le cumul PAYABLE du créateur vient de perdre ces vues → re-sync des paliers.
  await syncBonusForPublication(ctx, pub._id);
  // Shortlink TikTok (vm./vt./tiktok.com/t/) : résolution canonique async, sans
  // quoi la synchro des métriques ne rapproche jamais le post. Même traitement
  // qu'à la saisie initiale (updateMetrics).
  if (needsLinkResolution(pub.plateforme, url)) {
    await ctx.scheduler.runAfter(
      0,
      internal.postUrlResolution.resolvePublicationShortlink,
      { publicationId: pub._id },
    );
  }
  return { deletedSnapshots: snapshots.length, viewsBefore: pub.vuesLatest };
}

async function traceFlagChange(
  ctx: MutationCtx,
  projectId: Id<"projects">,
  publicationId: Id<"publications">,
  actorUserId: Id<"users">,
  flag: "warmup" | "remunerated",
  before: boolean,
  after: boolean,
) {
  if (before === after) return;
  await ctx.db.insert("publicationFlagChanges", {
    projectId,
    publicationId,
    flag,
    before,
    after,
    actorUserId,
    at: Date.now(),
  });
}

/**
 * LECTURE DE TEST du registre des drapeaux. `e2eMutation` — donc injoignable en
 * production (E2E_SECRET n'y est jamais défini) et rangée sous AUCUN bloc de
 * permission, volontairement : `publicationFlagChanges` est un REGISTRE, pas une
 * fonctionnalité. Lui donner une query applicative reviendrait à décider tout de
 * suite qui a le droit de le lire, alors que la question ne se pose pas encore.
 * Le jour où un écran l'affichera, ce sera une décision à elle seule.
 */
/** LECTURE DE TEST du journal des corrections de lien — même arrangement (et
 *  mêmes raisons) que `e2eReadFlagChanges` juste en dessous. */
export const e2eReadUrlChanges = e2eMutation({
  args: { publicationId: v.id("publications") },
  handler: async (ctx, { publicationId }) =>
    await ctx.db
      .query("publicationUrlChanges")
      .withIndex("by_publication", (q) => q.eq("publicationId", publicationId))
      .collect(),
});

export const e2eReadFlagChanges = e2eMutation({
  args: { publicationId: v.id("publications") },
  handler: async (ctx, { publicationId }) => {
    const rows = await ctx.db
      .query("publicationFlagChanges")
      .withIndex("by_publication", (q) => q.eq("publicationId", publicationId))
      .collect();
    return rows
      .sort((a, b) => a.at - b.at)
      .map((r) => ({ flag: r.flag, before: r.before, after: r.after }));
  },
});

/**
 * État « poussé en pub » d'un post, pour le panneau admin. `null` = organique.
 *
 * `effect` dit ce que la date CHANGE réellement, pour que l'écran ne laisse pas
 * croire à une protection qui n'existe pas :
 *   - `frozen`  : la pub coupe avant J+31, l'assiette est figée au relevé avant ;
 *   - `pending` : date posée mais pas encore atteinte (lancement demain) ;
 *   - `none`    : la pub part après J+30 — la paie était déjà figée, la date ne
 *                 change plus que le score de défi.
 * Les chiffres sont ceux du moteur (même borne, même `min` que retainedViews).
 */
async function sparkAdState(ctx: QueryCtx, pub: Doc<"publications">) {
  const launchedAt = pub.sparkAdLaunchedAt;
  if (launchedAt === undefined) return null;
  const measuredViews = Math.max(0, pub.vuesLatest ?? 0);
  const cuts = adCutsPayWindow(pub.datePubli, launchedAt);
  const bound = cuts ? launchedAt : payWindowEndsAt(pub.datePubli);
  const snap = await ctx.db
    .query("metricSnapshots")
    .withIndex("by_publication_and_capturedAt", (q) =>
      q.eq("publicationId", pub._id).lt("capturedAt", bound),
    )
    .order("desc")
    .first();
  const frozenViews = Math.min(measuredViews, Math.max(0, snap?.vues ?? 0));
  return {
    day: parisDayOf(launchedAt),
    launchedAt,
    effect: !cuts ? "none" : Date.now() < launchedAt ? "pending" : "frozen",
    frozenViews,
    measuredViews,
    viewsAfterLaunch: measuredViews - frozenViews,
    snapshotAt: snap?.capturedAt ?? null,
    postAgeDays: Math.floor((Date.now() - pub.datePubli) / 86_400_000),
  } as const;
}

/**
 * ADMIN — pose, déplace ou retire la date de lancement d'une SPARK AD sur ce
 * post (`day` "YYYY-MM-DD" heure de Paris, `null` = retirer).
 *
 * Fait FINANCIER (il change l'assiette de paie) → `payments.manage`, comme la
 * rémunération, et MÊME VERROU : un cycle payé a figé son montant.
 *
 * Un jour ANTÉRIEUR au jour de publication est refusé : la pub ne peut pas
 * pousser un post qui n'existait pas, et accepter la date gèlerait l'assiette à
 * zéro en silence.
 */
export const setPublicationSparkAd = permissionMutation("payments.manage")({
  args: {
    publicationId: v.id("publications"),
    day: v.union(v.string(), v.null()),
  },
  handler: async (ctx, { publicationId, day }) => {
    const pub = await ctx.db.get(publicationId);
    if (!pub || pub.projectId !== ctx.projectId) {
      throw err(ERR.PUBLICATION_NOT_FOUND, "Publication introuvable.");
    }
    const payCtx = await publicationPayContext(ctx, pub);
    if (payCtx.locked) {
      throw err(ERR.PAY_CYCLE_LOCKED, lockedMessage("la date de pub", payCtx), lockedParams("refusal.locked.sparkAd", payCtx));
    }
    let launchedAt: number | undefined;
    if (day !== null) {
      const start = parisDayStart(day);
      if (start === null || day < parisDayOf(pub.datePubli)) {
        throw err(
          ERR.SPARK_AD_DATE_INVALID,
          "La date de lancement de la pub ne peut pas précéder la publication du post.",
        );
      }
      launchedAt = start;
    }
    if (pub.sparkAdLaunchedAt === launchedAt) return { ok: true };
    await ctx.db.patch(publicationId, { sparkAdLaunchedAt: launchedAt });
    // L'assiette des paliers vient de bouger → re-sync (idempotent).
    await syncBonusForPublication(ctx, publicationId);
    return { ok: true };
  },
});

export const setPublicationWarmup = permissionMutation("tracker.manage")({
  args: { publicationId: v.id("publications"), isWarmup: v.boolean() },
  handler: (ctx, { publicationId, isWarmup }) => setPublicationWarmupCore(ctx, publicationId, isWarmup),
});

/** Cœur de la bascule warmup — le Tracker et l'outil MCP `marquer_warmup`. */
export async function setPublicationWarmupCore(
  ctx: ProjectMutationCtx,
  publicationId: Id<"publications">,
  isWarmup: boolean,
) {
  const pub = await ctx.db.get(publicationId);
  if (!pub || pub.projectId !== ctx.projectId) {
    throw err(ERR.PUBLICATION_NOT_FOUND, "Publication introuvable.");
  }
  const payCtx = await publicationPayContext(ctx, pub);
  if (payCtx.locked) {
    throw err(ERR.PAY_CYCLE_LOCKED, lockedMessage("le réglage warmup", payCtx), lockedParams("refusal.locked.warmupSetting", payCtx));
  }
  if ((pub.isWarmup === true) === isWarmup) {
    return { ok: true, isWarmup }; // déjà dans l'état voulu — no-op
  }
  // Règle PURE et testée (lib/remunerate.remunereAfterWarmupToggle, jumeau A6) :
  // sans `remunere` explicite la paie SUIT le nouveau warmup ; avec, la décision
  // de l'admin garde son effet. Dans les deux cas rien de redondant n'est stocké.
  //
  // ⚠️ Ne PAS recalculer la valeur effective sur l'ANCIEN warmup : c'était le bug
  // (« la bascule ne change jamais la paie »), qui épinglait tout post implicite
  // au premier passage en warmup, en silence.
  // Rémunération EFFECTIVE avant/après : la bascule warmup la change quand le
  // post n'a pas de `remunere` explicite. C'est précisément cette conséquence
  // qu'on veut pouvoir relire — d'où la seconde ligne de journal ci-dessous.
  const remunereAvant = isRemunerated({
    isWarmup: pub.isWarmup === true,
    remunere: pub.remunere,
  });
  const remunereApres = remunereAfterWarmupToggle(isWarmup, pub.remunere);
  await ctx.db.patch(publicationId, {
    isWarmup,
    remunere: remunereApres,
  });
  await traceFlagChange(
    ctx,
    ctx.projectId,
    publicationId,
    ctx.userId,
    "warmup",
    pub.isWarmup === true,
    isWarmup,
  );
  await traceFlagChange(
    ctx,
    ctx.projectId,
    publicationId,
    ctx.userId,
    "remunerated",
    remunereAvant,
    isRemunerated({ isWarmup, remunere: remunereApres }),
  );
  // Le cumul PAYABLE du créateur change → re-sync des paliers de bonus.
  await syncBonusForPublication(ctx, publicationId);
  return { ok: true, isWarmup };
}

/**
 * ADMIN — pose/retire la RÉMUNÉRATION d'un post (fait FINANCIER : ce post est-il
 * payé ?). Contrepartie manquante de `setPublicationWarmup` : jusqu'ici aucune
 * mutation applicative n'écrivait `remunere` (seules deux migrations CLI le
 * faisaient), donc on pouvait sortir une vidéo des vues promo mais PAS de la paie.
 *
 * Pilote le fixe, le CPM et — conjointement avec le warmup — le cumul des paliers
 * (isBonusTierPost = rémunéré ET en promo).
 *
 * STOCKAGE NORMALISÉ : la valeur n'est écrite que si elle DIVERGE de la règle par
 * défaut « payé ssi pas warmup ». Poser une valeur redondante épinglerait le post
 * et rendrait sa bascule warmup silencieusement inopérante — c'est exactement le
 * défaut qu'avait introduit backfillRemunere (cf normalizeRemunere).
 *
 * MÊME VERROU que le warmup, et pour la même raison : un cycle payé lit ses
 * lineItems gelées, donc modifier ce réglage ne réécrirait aucun montant versé
 * mais ferait diverger l'affichage de ce qui a réellement été payé.
 */
export const setPublicationRemuneration = permissionMutation("payments.manage")({
  args: { publicationId: v.id("publications"), remunere: v.boolean() },
  handler: async (ctx, { publicationId, remunere }) => {
    const pub = await ctx.db.get(publicationId);
    if (!pub || pub.projectId !== ctx.projectId) {
      throw err(ERR.PUBLICATION_NOT_FOUND, "Publication introuvable.");
    }
    const payCtx = await publicationPayContext(ctx, pub);
    if (payCtx.locked) {
      throw err(ERR.PAY_CYCLE_LOCKED, lockedMessage("la rémunération", payCtx), lockedParams("refusal.locked.remuneration", payCtx));
    }
    const isWarmup = pub.isWarmup === true;
    if (isRemunerated({ isWarmup, remunere: pub.remunere }) === remunere) {
      return { ok: true, remunere }; // déjà dans l'état voulu — no-op
    }
    await ctx.db.patch(publicationId, {
      remunere: normalizeRemunere(isWarmup, remunere),
    });
    await traceFlagChange(
      ctx,
      ctx.projectId,
      publicationId,
      ctx.userId,
      "remunerated",
      isRemunerated({ isWarmup, remunere: pub.remunere }),
      remunere,
    );
    // Le cumul PAYABLE du créateur change → re-sync des paliers de bonus.
    await syncBonusForPublication(ctx, publicationId);
    return { ok: true, remunere };
  },
});

/**
 * Un cycle de paie PAYÉ couvre-t-il cette vidéo ? Même résolution que
 * `publicationPayContext` (ancre firstPostAt → index de cycle → clé de période →
 * row `paid`), mais sur des lectures déjà faites par l'appelant : la suppression
 * d'une créatrice le demande pour chacune de ses vidéos. Sans ancre, aucun cycle
 * n'existe, donc rien n'a pu être payé.
 */
export function assignmentCycleIsPaid(
  firstPostAt: number | undefined,
  a: Doc<"assignments">,
  payments: readonly Doc<"payments">[],
): boolean {
  if (firstPostAt === undefined) return false;
  const { cycleStart } = cycleWindow(
    firstPostAt,
    cycleIndexOf(firstPostAt, assignmentPublishedAt(a)),
  );
  const period = cyclePeriodKey(cycleStart);
  return payments.some(
    (p) => p.projectId === a.projectId && p.period === period && p.status === "paid",
  );
}

/**
 * CRÉATRICE SUPPRIMÉE — sort de la paie les posts d'une vidéo qu'on ne lui paiera
 * pas. Une suppression met fin à la relation : ce qui n'était pas encore payé ne
 * le sera jamais (décision du 2026-09-19, Laure/Keziah/Janeth).
 *
 * POURQUOI LE DRAPEAU `remunere` et pas un filtre par écran : la fiche disparue,
 * trois écrans lisaient la même vidéo de trois façons. Analytics recalculait son
 * coût depuis la vidéo (79,86 $ comptés en septembre), la Rentabilité l'oubliait
 * (elle parcourt les fiches), Paiements n'affichait que la row stockée (0 $).
 * Poser le fait financier sur le post aligne tout ce qui le lit déjà — coût,
 * vues promo, vues rémunérées, paliers — sans une ligne de plus dans ces écrans.
 *
 * Même écriture que `setPublicationRemuneration` (forme normalisée + journal) :
 * un post warmup, déjà non payé, n'est pas touché. L'appelant écarte les vidéos
 * d'un cycle PAYÉ, qui gardent ce qui a été versé.
 */
export async function unpayPostsOfDeletedCreator(
  ctx: MutationCtx,
  a: Doc<"assignments">,
  actorUserId: Id<"users">,
): Promise<number> {
  const pubIds = new Set<Id<"publications">>(
    [...(a.targets ?? []).map((t) => t.publicationId), a.publicationId].filter(
      (p): p is Id<"publications"> => p !== undefined,
    ),
  );
  let changed = 0;
  for (const pid of pubIds) {
    const pub = await ctx.db.get(pid);
    if (!pub || pub.projectId !== a.projectId) continue;
    const isWarmup = pub.isWarmup === true;
    if (!isRemunerated({ isWarmup, remunere: pub.remunere })) continue;
    await ctx.db.patch(pid, { remunere: normalizeRemunere(isWarmup, false) });
    await traceFlagChange(ctx, a.projectId, pid, actorUserId, "remunerated", true, false);
    changed++;
  }
  return changed;
}

/**
 * CRÉATRICE REVENUE — remet en paie les posts que la suppression de sa fiche en
 * avait sortis (inverse de `unpayPostsOfDeletedCreator`, même écriture, même
 * journal). L'appelant (convex/rattachementFiche.ts) ne passe QUE les posts que
 * le registre désigne : un post sorti de la paie à la main n'a rien à faire ici.
 */
export async function repayPostsOfReattachedCreator(
  ctx: MutationCtx,
  pubs: readonly Doc<"publications">[],
  actorUserId: Id<"users">,
): Promise<number> {
  let changed = 0;
  for (const pub of pubs) {
    const isWarmup = pub.isWarmup === true;
    if (isRemunerated({ isWarmup, remunere: pub.remunere })) continue;
    await ctx.db.patch(pub._id, { remunere: normalizeRemunere(isWarmup, true) });
    await traceFlagChange(ctx, pub.projectId, pub._id, actorUserId, "remunerated", false, true);
    changed++;
  }
  return changed;
}

export const deletePublication = permissionMutation("tracker.manage")({
  args: { id: v.id("publications") },
  handler: async (ctx, args) => {
    const pub = await ctx.db.get(args.id);
    if (!pub || pub.projectId !== ctx.projectId) return { ok: true };
    // TD-011 — l'image ScreenRecorder part avec la row, SAUF si un duplicat la
    // partage encore (duplicateCarousel réutilise le même storageId).
    await purgePublicationImage(ctx, pub);
    await deleteEarlyReadings(ctx, args.id);
    await ctx.db.delete(args.id);
    return { ok: true };
  },
});

/**
 * Modif 2 — Duplique un carrousel existant en draft.
 *
 * Crée une nouvelle row (1 mutation = 1 carouselId = 1 row pour la plateforme
 * cible). Pour dupliquer sur 2 plateformes, le user appelle 2 fois.
 *
 * Logique parentCarouselId : pointe TOUJOURS vers le parent ORIGINAL pour que
 * tous les duplicats d'une même lignée partagent un seul point d'ancrage.
 *   - source originale (parentCarouselId === undefined) → parentAncre = source.carouselId
 *   - source déjà duplicat (parentCarouselId défini)    → parentAncre = source.parentCarouselId
 *
 * Pas de garde isPublished : dupliquer une publication qui a marché pour la
 * rejouer ailleurs est un cas d'usage attendu (décision tranchée 3-bis).
 *
 * Race condition sur nextCarouselId : héritée de getNextCarouselId (TD-004),
 * pas adressée ici.
 */
export const duplicateCarousel = permissionMutation("legacy.access")({
  args: {
    sourceCarouselId: v.string(),
    targetCompte: v.string(),
    targetPlateforme: plateformeValidator,
    // Anti-shadowban Shorts — sourceId du duplicat. undefined → hérite du
    // sourceId source. Validé × targetPlateforme si Short. override = IG/YT.
    newSourceId: v.optional(v.string()),
    confirmDuplicateOverride: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const sourceRows = await ctx.db
      .query("publications")
      .withIndex("by_project_carouselId", (q) =>
        q
          .eq("projectId", ctx.projectId)
          .eq("carouselId", args.sourceCarouselId),
      )
      .collect();

    if (sourceRows.length === 0) {
      throw new ConvexError("Carrousel source introuvable.");
    }
    // N'importe quelle row : tous les champs hors plateforme/compte sont
    // identiques entre les rows d'un même carouselId (cf updateDraft).
    const source = sourceRows[0];

    // Batch 1 Shorts — propage explicitement le mediaType source. Les rows
    // pré-Shorts ont mediaType undefined → coerce en "carousel" (cohérent
    // avec getMediaType côté client). La cohérence format/plateforme cible
    // est validée juste après.
    // Batch D — supporte aussi "screenrecorder" (le union étendu).
    const sourceMediaType: MediaTypeServer = source.mediaType ?? "carousel";

    if (!isFormatAllowedOnPlatform(sourceMediaType, args.targetPlateforme)) {
      throw new ConvexError(
        `Format ${sourceMediaType} non autorisé sur ${args.targetPlateforme}.`,
      );
    }

    // Validation cross-table compte/plateforme (scopée projet).
    const allComptes = await ctx.db
      .query("comptes")
      .withIndex("by_project_plateforme", (q) =>
        q
          .eq("projectId", ctx.projectId)
          .eq("plateforme", args.targetPlateforme),
      )
      .collect();
    const matchingCompte = allComptes.find(
      (c) => c.handle === args.targetCompte,
    );
    if (!matchingCompte) {
      throw new ConvexError(
        "Le compte sélectionné n'est pas sur cette plateforme.",
      );
    }

    const parentAncre =
      source.parentCarouselId === undefined
        ? source.carouselId
        : source.parentCarouselId;

    // Anti-shadowban Shorts — sourceId du duplicat : override explicite sinon
    // hérité de la source. Validation × targetPlateforme (le duplicat est une
    // nouvelle row → pas d'exclude). TikTok strict bloquant / IG-YT override.
    const sourceIdToUse = args.newSourceId ?? source.sourceId;
    if (sourceMediaType === "short" && sourceIdToUse !== undefined) {
      const normalized = normalizeSourceId(sourceIdToUse);
      if (normalized !== "") {
        const existing = await findExistingSourcePublications(
          ctx,
          ctx.projectId,
          normalized,
        );
        const onPlatform = existing.filter(
          (e) => e.publication.plateforme === args.targetPlateforme,
        );
        if (onPlatform.length > 0) {
          const e = onPlatform[0].publication;
          if (args.targetPlateforme === "TikTok") {
            throw new ConvexError(
              `Ce short a déjà été posté sur TikTok (compte ${e.compte} le ${formatDateFr(e.datePubli)}). Risque shadowban.`,
            );
          }
          if (args.confirmDuplicateOverride !== true) {
            throw new ConvexError(
              `Ce short est déjà posté sur ${args.targetPlateforme} (compte ${e.compte} le ${formatDateFr(e.datePubli)}). Confirmer l'override.`,
            );
          }
        }
      }
    }

    // 🔴 Bug fix ID-prefix : le préfixe d'ID doit suivre le mediaType source
    // (S### pour un Short, SR### pour un SR), pas un "C" hardcodé. On réutilise
    // prochainIdPublication (déjà ancré par préfixe + filtré par mediaType),
    // identique à getNextPublicationId. TD-004 (race condition) inchangé.
    const nextCarouselId = await prochainIdPublication(ctx, ctx.projectId, sourceMediaType);

    await ctx.db.insert("publications", {
      projectId: ctx.projectId,
      // Duplicat = brouillon sans lien (cf createPublication).
      postKey: "",
      // Neuve : aucune mission ne la cite (cf convex/publicationLinks).
      assignmentId: null,
      carouselId: nextCarouselId,
      idNum: idNumDePublication(nextCarouselId, sourceMediaType),
      hookId: source.hookId,
      hookText: source.hookText,
      mecanique: source.mecanique,
      niveau: source.niveau,
      // Propagation explicite mediaType + champs format-spécifiques.
      // Carousel → format/nbSlides/slides ; Short → script. Les champs non
      // pertinents au format restent undefined (omis du spread).
      mediaType: sourceMediaType,
      format: source.format,
      nbSlides: source.nbSlides,
      slides: source.slides,
      script: source.script,
      // Batch D — ScreenRecorder uniquement. Décision tranchée : on PARTAGE
      // le storageId (économique, simple). Les 2 publications référencent
      // le même blob. Conséquence documentée : supprimer l'image d'une pub
      // orphelinerait le partage côté Convex storage. Pas de cascade
      // implémentée dans deletePublication (TD-011).
      titre: source.titre,
      image: source.image,
      // Refinement SR — propagation des nouveaux champs SR vers le duplicat.
      // Cohérent avec décision : la duplication conserve le mediaType source
      // et ses champs spécifiques.
      recordingDevice: source.recordingDevice,
      isRepackaging: source.isRepackaging,
      angleTonal: source.angleTonal,
      langue: source.langue,
      // Refinement Shorts — propage l'ICP source au duplicat (un duplicat de
      // Short conserve son ICP ; undefined pour carousel/SR).
      icpId: source.icpId,
      plateforme: args.targetPlateforme,
      compte: args.targetCompte,
      datePubli: Date.now(),
      // TD-016 : vuesJ1/J3/J7 retirés du schéma.
      saves: null,
      commentsTotal: null,
      commentsAudit: null,
      profileVisits: null,
      // Métriques Shorts également remises à null (pas d'héritage des chiffres
      // source — un duplicat est un nouveau test).
      likes: null,
      subsGained: null,
      notes: "",
      // postUrl undefined → draft (cf isPublished). Volontairement omis.
      parentCarouselId: parentAncre,
      // Anti-shadowban — propage le sourceId (override ou hérité), normalisé.
      sourceId:
        sourceIdToUse !== undefined
          ? normalizeSourceId(sourceIdToUse) || undefined
          : undefined,
    });

    return { carouselId: nextCarouselId };
  },
});

/**
 * Édition d'un brouillon au niveau CARROUSEL : patch toutes les rows
 * partageant le même carouselId. Refuse l'opération si AU MOINS UNE row a
 * postUrl renseigné (= déjà publiée) — on n'autorise pas la réécriture
 * partielle d'un carrousel à moitié publié.
 *
 * Note multi-plateformes : tous les champs du patch (slides, datePubli,
 * compte, plateforme) sont appliqués uniformément à toutes les rows. Si
 * le carrousel a 2 rows (TikTok + IG) et que l'utilisateur change
 * plateforme→TikTok, les 2 rows deviennent TikTok (data redundant mais
 * cohérent avec « édition au niveau carrousel »). Le UI ouvre le dialog
 * depuis une row spécifique mais propage à tout le carrousel.
 */
export const updateDraft = permissionMutation("legacy.access")({
  args: {
    carouselId: v.string(),
    patch: v.object({
      slides: v.optional(
        v.array(v.object({ position: v.number(), texte: v.string() })),
      ),
      // Batch 1 Shorts — script éditable au niveau carrousel pour les Shorts.
      // Les Carrousels n'utilisent pas ce champ ; l'UI Batch 2 affichera l'un
      // ou l'autre selon mediaType. Réutilisé par ScreenRecorder (Batch D).
      script: v.optional(v.string()),
      // Batch D — ScreenRecorder uniquement. Le DraftEditView du dialog
      // détail expose Input titre + ImageUploader. titre vide = "" pour
      // distinguer absent (undefined côté DB) vs reset explicite.
      titre: v.optional(v.string()),
      // Note : v.union pour permettre setter à null = retirer l'image.
      // L'UI passera null sur "Supprimer", undefined sur "non touché".
      image: v.optional(v.union(v.id("_storage"), v.null())),
      // Refinement SR — recordingDevice + isRepackaging éditables au niveau
      // draft. Pas de validation stricte ici (l'utilisateur peut rester
      // temporairement undefined ; la validation stricte est au create).
      recordingDevice: v.optional(
        v.union(v.literal("phone"), v.literal("desktop")),
      ),
      isRepackaging: v.optional(v.boolean()),
      // Refinement Shorts — ICP éditable au niveau draft (édition progressive
      // des Shorts pré-existants). null = désassigner, Id = assigner, absent =
      // ne pas toucher. Pas de validation required ici (uniquement au create).
      icpId: v.optional(v.union(v.id("icps"), v.null())),
      datePubli: v.optional(v.number()),
      compte: v.optional(v.string()),
      plateforme: v.optional(plateformeValidator),
    }),
    // Anti-shadowban Shorts — sourceId éditable a posteriori (top-level, hors
    // patch car couplé à confirmDuplicateOverride). undefined = ne pas toucher ;
    // null = désassigner (unset) ; string = (re)définir + valider si Short.
    sourceId: v.optional(v.union(v.string(), v.null())),
    confirmDuplicateOverride: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query("publications")
      .withIndex("by_project_carouselId", (q) =>
        q.eq("projectId", ctx.projectId).eq("carouselId", args.carouselId),
      )
      .collect();

    if (rows.length === 0) {
      throw new Error(`Carrousel ${args.carouselId} introuvable.`);
    }

    for (const r of rows) {
      const isPub = typeof r.postUrl === "string" && r.postUrl.length > 0;
      if (isPub) {
        throw err(ERR.CAROUSEL_PARTLY_PUBLISHED, "Carrousel partiellement publié, édition impossible. Vide d'abord les liens de publication ou supprime les rows publiées.");
      }
    }

    // Validation cross-table : si la plateforme cible change, le compte (s'il
    // est aussi patché) doit exister sur cette plateforme côté table comptes.
    if (args.patch.plateforme && args.patch.compte) {
      const allComptes = await ctx.db
        .query("comptes")
        .withIndex("by_project_plateforme", (q) =>
          q
            .eq("projectId", ctx.projectId)
            .eq("plateforme", args.patch.plateforme!),
        )
        .collect();
      const matching = allComptes.find(
        (c) => c.handle === args.patch.compte,
      );
      if (!matching) {
        throw new Error(
          `Le compte ${args.patch.compte} n'existe pas sur ${args.patch.plateforme}.`,
        );
      }
    }

    // Si la plateforme cible change, vérifier la cohérence avec le mediaType
    // de la row (toutes les rows partagent le même mediaType — cf modèle
    // 1 carouselId = N rows). Carrousel → YouTube est rejeté ici.
    if (args.patch.plateforme !== undefined) {
      const rowMediaType: MediaTypeServer = rows[0].mediaType ?? "carousel";
      if (!isFormatAllowedOnPlatform(rowMediaType, args.patch.plateforme)) {
        throw err(ERR.MEDIA_TYPE_NOT_ALLOWED, `Format ${rowMediaType} non autorisé sur ${args.patch.plateforme}.`, { mediaType: rowMediaType, plateforme: args.patch.plateforme });
      }
    }

    const update: Record<string, unknown> = {};
    if (args.patch.slides !== undefined) {
      update.slides = args.patch.slides;
      // nbSlides est dérivé : on le synchronise systématiquement avec
      // slides.length pour qu'aucun appelant n'oublie. No-op pour les
      // Shorts (l'UI ne pousse pas slides pour un Short).
      update.nbSlides = args.patch.slides.length;
    }
    if (args.patch.script !== undefined) update.script = args.patch.script;
    if (args.patch.titre !== undefined) update.titre = args.patch.titre;
    if (args.patch.image !== undefined) update.image = args.patch.image;
    if (args.patch.recordingDevice !== undefined) {
      update.recordingDevice = args.patch.recordingDevice;
    }
    if (args.patch.isRepackaging !== undefined) {
      update.isRepackaging = args.patch.isRepackaging;
    }
    if (args.patch.icpId !== undefined) {
      update.icpId = args.patch.icpId === null ? undefined : args.patch.icpId;
    }
    if (args.patch.datePubli !== undefined) update.datePubli = args.patch.datePubli;
    if (args.patch.compte !== undefined) update.compte = args.patch.compte;
    if (args.patch.plateforme !== undefined) update.plateforme = args.patch.plateforme;

    // Anti-shadowban Shorts — édition du sourceId (a posteriori, ex: backfill
    // S007/S008). null = unset ; string = (re)définir. Validation × plateforme
    // courante uniquement pour les Shorts, en excluant le groupe lui-même.
    if (args.sourceId !== undefined) {
      if (args.sourceId === null) {
        update.sourceId = undefined;
      } else {
        const rowMediaType = rows[0].mediaType ?? "carousel";
        const normalized = normalizeSourceId(args.sourceId);
        if (rowMediaType === "short") {
          if (normalized === "") {
            throw err(ERR.SOURCE_ID_INVALID, "SourceId vide ou invalide.");
          }
          const existing = await findExistingSourcePublications(
            ctx,
            ctx.projectId,
            normalized,
            args.carouselId,
          );
          for (const r of rows) {
            const onPlatform = existing.filter(
              (e) => e.publication.plateforme === r.plateforme,
            );
            if (onPlatform.length === 0) continue;
            const e = onPlatform[0].publication;
            if (r.plateforme === "TikTok") {
              throw err(ERR.SHORT_ALREADY_ON_TIKTOK, `Ce short a déjà été posté sur TikTok (compte ${e.compte} le ${formatDateFr(e.datePubli)}). Risque shadowban.`, { compte: e.compte, at: e.datePubli });
            }
            if (args.confirmDuplicateOverride !== true) {
              throw err(ERR.SHORT_ALREADY_ON_PLATFORM, `Ce short est déjà posté sur ${r.plateforme} (compte ${e.compte} le ${formatDateFr(e.datePubli)}). Confirmer l'override.`, { plateforme: r.plateforme, compte: e.compte, at: e.datePubli });
            }
          }
        }
        update.sourceId = normalized || undefined;
      }
    }

    // TD-011 — images remplacées : mémorise les anciennes AVANT le patch pour
    // les purger après, si plus personne ne les référence.
    const replacedImages =
      args.patch.image !== undefined
        ? new Set(
            rows
              .map((r) => r.image)
              .filter(
                (i): i is Id<"_storage"> =>
                  i !== undefined && i !== args.patch.image,
              ),
          )
        : new Set<Id<"_storage">>();

    for (const r of rows) {
      await ctx.db.patch(r._id, update);
    }

    // Après patch : les rows du carrousel portent la nouvelle image, un blob
    // encore référencé ne peut donc l'être que par un duplicat → on le garde.
    for (const image of replacedImages) {
      await purgeUnreferencedImage(ctx, ctx.projectId, image);
    }

    return { ok: true, rowsPatched: rows.length };
  },
});

// NB (P2) : migrateLegacyCarouselIds (renumérotation one-shot des préfixes
// d'ID par mediaType) a été SUPPRIMÉE — elle a déjà tourné en prod, et sa
// logique de numérotation GLOBALE est incompatible avec le compteur PAR PROJET
// (A2). Toute renumérotation future devra être scopée projet.

/**
 * Anti-shadowban Shorts — bibliothèque des sources (/shorts/sources) du projet.
 * 1 entrée par sourceId normalisé distinct, avec la matrice de couverture par
 * plateforme. Shorts only, scopé projet (by_project).
 */
/**
 * ⚠️ RECLASSÉE DE `legacy.access` VERS `tracker.manage`.
 *
 * `legacy.access` est le MARQUEUR des écrans retirés du menu, pas un fourre-tout
 * pour tout ce qui touche aux Shorts. Or cette lecture sert le flux VIVANT
 * « Nouveau → Short » : la laisser là faisait mentir le marqueur sur ce qu'il
 * reste à supprimer, et privait un manager d'un garde-fou anti-shadowban dont il
 * a besoin pour faire son travail.
 *
 * Pas de version étroite ici, contrairement aux découpages financiers de
 * l'étape 3 : un sourceId et sa couverture par plateforme ne portent ni argent
 * ni donnée personnelle. Dupliquer la lecture aurait créé deux chemins vers la
 * même information sans rien protéger de plus.
 */
export const listSources = permissionQuery("tracker.manage")({
  args: {},
  handler: async (ctx) => {
    const all = await ctx.db
      .query("publications")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    const shorts = all.filter(
      (p) =>
        (p.mediaType ?? "carousel") === "short" &&
        p.sourceId !== undefined &&
        p.sourceId !== "",
    );
    const groups = new Map<
      string,
      {
        displaySourceId: string;
        latestAt: number;
        pubs: Doc<"publications">[];
      }
    >();
    for (const p of shorts) {
      if (p.sourceId === undefined) continue;
      const norm = normalizeSourceId(p.sourceId);
      if (norm === "") continue;
      const g = groups.get(norm);
      if (g) {
        g.pubs.push(p);
        if (p._creationTime > g.latestAt) {
          g.latestAt = p._creationTime;
          g.displaySourceId = p.sourceId;
        }
      } else {
        groups.set(norm, {
          displaySourceId: p.sourceId,
          latestAt: p._creationTime,
          pubs: [p],
        });
      }
    }
    const result = Array.from(groups.entries()).map(([sourceId, g]) => {
      const publications = g.pubs.map((p) => ({
        publicationId: p._id,
        carouselId: p.carouselId,
        plateforme: p.plateforme,
        compte: p.compte,
        datePubli: p.datePubli,
        status: sourceStatusOf(p),
      }));
      const tiktok = publications.some((x) => x.plateforme === "TikTok");
      const instagram = publications.some((x) => x.plateforme === "Instagram");
      const youtube = publications.some((x) => x.plateforme === "YouTube");
      return {
        sourceId,
        displaySourceId: g.displaySourceId,
        publications,
        coverage: {
          tiktok,
          instagram,
          youtube,
          total: [tiktok, instagram, youtube].filter(Boolean).length,
        },
      };
    });
    result.sort((a, b) => a.sourceId.localeCompare(b.sourceId));
    return result;
  },
});

/**
 * Anti-shadowban Shorts — statut d'un sourceId pour le pré-gate UI (modal
 * étape Hook + Publication). Retourne les plateformes bloquées (TikTok déjà
 * posté), à confirmer (IG/YT déjà posté, override possible) et disponibles.
 * Source unique de vérité de l'UX ; la validation mutation reste le filet
 * defense-in-depth. sourceId vide/inédit → exists=false, tout disponible.
 */
/**
 * ⚠️ RECLASSÉE DE `legacy.access` VERS `tracker.manage`.
 *
 * `legacy.access` est le MARQUEUR des écrans retirés du menu, pas un fourre-tout
 * pour tout ce qui touche aux Shorts. Or cette lecture sert le flux VIVANT
 * « Nouveau → Short » : la laisser là faisait mentir le marqueur sur ce qu'il
 * reste à supprimer, et privait un manager d'un garde-fou anti-shadowban dont il
 * a besoin pour faire son travail.
 *
 * Pas de version étroite ici, contrairement aux découpages financiers de
 * l'étape 3 : un sourceId et sa couverture par plateforme ne portent ni argent
 * ni donnée personnelle. Dupliquer la lecture aurait créé deux chemins vers la
 * même information sans rien protéger de plus.
 */
export const getSourceStatus = permissionQuery("tracker.manage")({
  args: { sourceId: v.string() },
  handler: async (ctx, args) => {
    const normalized = normalizeSourceId(args.sourceId);
    const existing = await findExistingSourcePublications(
      ctx,
      ctx.projectId,
      normalized,
    );
    const publications = existing.map((e) => ({
      plateforme: e.publication.plateforme,
      compte: e.publication.compte,
      datePubli: e.publication.datePubli,
      status: sourceStatusOf(e.publication),
      carouselId: e.publication.carouselId,
    }));
    // TikTok bloque (shadowban sur doublon) ; toute AUTRE plateforme déjà
    // postée avertit seulement. Bouclé sur PLATEFORMES : une plateforme ajoutée
    // ne tombe ni dans « bloqué » ni hors de « disponible » par oubli.
    const postees = new Set(publications.map((x) => x.plateforme));
    const blockedPlatforms: string[] = postees.has("TikTok") ? ["TikTok"] : [];
    const warningPlatforms: string[] = PLATEFORMES.filter(
      (p) => p !== "TikTok" && postees.has(p),
    );
    const availablePlatforms: string[] = PLATEFORMES.filter(
      (p) => !postees.has(p),
    );
    return {
      exists: publications.length > 0,
      publications,
      blockedPlatforms,
      warningPlatforms,
      availablePlatforms,
    };
  },
});

/**
 * Anti-shadowban Shorts — renomme un sourceId EN CASCADE (toutes les Shorts qui
 * le partagent, depuis /shorts/sources). Différent du create/update : toute
 * collision plateforme bloque (PAS d'override possible), car un rename qui
 * fusionnerait deux sources sur une même plateforme produirait un état
 * incohérent (2 Shorts du même fichier source sur la même plateforme = le
 * risque shadowban qu'on combat). Shorts uniquement, normalisation systématique.
 */
export const renameSourceId = permissionMutation("legacy.access")({
  args: { oldSourceId: v.string(), newSourceId: v.string() },
  handler: async (ctx, args) => {
    const normalizedOld = normalizeSourceId(args.oldSourceId);
    const normalizedNew = normalizeSourceId(args.newSourceId);
    if (normalizedOld === "") {
      throw new ConvexError("Ancien sourceId vide ou invalide.");
    }
    if (normalizedNew === "") {
      throw new ConvexError("Nouveau sourceId vide ou invalide.");
    }
    if (normalizedOld === normalizedNew) {
      return {
        renamed: 0,
        oldSourceId: normalizedOld,
        newSourceId: normalizedNew,
        message: "No-op (même valeur)",
      };
    }

    // Cascade scopée projet (A3).
    const all = await ctx.db
      .query("publications")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    const isShort = (p: Doc<"publications">) =>
      (p.mediaType ?? "carousel") === "short";

    const publicationsOld = all.filter(
      (p) => isShort(p) && normalizeSourceId(p.sourceId ?? "") === normalizedOld,
    );
    if (publicationsOld.length === 0) {
      throw new ConvexError("Aucune publication trouvée avec ce sourceId.");
    }

    // Exclut les rows déjà sur l'ancien sourceId (on ne se compare pas à
    // soi-même). Reste les rows qui portent DÉJÀ le nouveau sourceId ailleurs.
    const oldCarouselIds = new Set(publicationsOld.map((p) => p.carouselId));
    const publicationsNew = all.filter(
      (p) =>
        isShort(p) &&
        normalizeSourceId(p.sourceId ?? "") === normalizedNew &&
        !oldCarouselIds.has(p.carouselId),
    );

    // Validation collision : si une row à renommer partage une plateforme avec
    // une row portant déjà le nouveau sourceId → bloquant (aucun override).
    for (const pub of publicationsOld) {
      const onPlatform = publicationsNew.filter(
        (e) => e.plateforme === pub.plateforme,
      );
      if (onPlatform.length > 0) {
        const collision = onPlatform[0];
        throw new ConvexError(
          `Renommage impossible : ${normalizedNew} est déjà utilisé sur ${pub.plateforme} (compte ${collision.compte} le ${formatDateFr(collision.datePubli)}). Risque de conflit.`,
        );
      }
    }

    // Patch en cascade (sourceId stocké normalisé, cohérent avec les écritures).
    for (const pub of publicationsOld) {
      await ctx.db.patch(pub._id, { sourceId: normalizedNew });
    }

    return {
      renamed: publicationsOld.length,
      oldSourceId: normalizedOld,
      newSourceId: normalizedNew,
    };
  },
});

/**
 * Remédiation sécurité — cleanup e2e server-side. Porte la boucle historique
 * de e2e/helpers/cleanup.ts (listPublications anonyme + deletePublication row
 * par row) côté serveur : le global-setup Playwright tourne AVANT toute
 * session (fenêtre bootstrap pas forcément franchie), il ne peut donc pas
 * appeler les fonctions authed*. Gated E2E_SECRET (cf functions.ts).
 */
export const cleanupTestPublications = e2eMutation({
  args: {},
  handler: async (ctx) => {
    const all = await ctx.db.query("publications").collect();
    let deleted = 0;
    for (const p of all) {
      if (p.notes.startsWith("[E2E_TEST]")) {
        await purgePublicationImage(ctx, p);
        await ctx.db.delete(p._id);
        deleted++;
      }
    }
    return { deleted };
  },
});

/**
 * Outillage dev (scripts/wipe-publications.ts) — vide TOUTES les publications
 * ET leurs snapshots (l'ancien script laissait les snapshots orphelins).
 * Inutilisable en prod par design : E2E_SECRET n'y est jamais défini.
 */
export const wipeAllPublications = e2eMutation({
  args: {},
  handler: async (ctx) => {
    const snaps = await ctx.db.query("metricSnapshots").collect();
    for (const s of snaps) {
      await ctx.db.delete(s._id);
    }
    const pubs = await ctx.db.query("publications").collect();
    // TD-011 — tout part : chaque image devient orpheline par construction, on
    // purge sans contrôle de partage (dédupe par Set, un duplicat partage le
    // storageId de sa source).
    const images = new Set(
      pubs.map((p) => p.image).filter((i): i is Id<"_storage"> => i !== undefined),
    );
    for (const image of images) {
      await deleteStorageBestEffort(ctx, image);
    }
    for (const p of pubs) {
      await ctx.db.delete(p._id);
    }
    return {
      deletedPublications: pubs.length,
      deletedSnapshots: snaps.length,
      deletedImages: images.size,
    };
  },
});
