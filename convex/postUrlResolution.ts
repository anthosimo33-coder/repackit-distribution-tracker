import {
  internalAction,
  internalMutation,
  internalQuery,
} from "./_generated/server";
import { internal } from "./_generated/api";
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import {
  isTikTokShortlink,
  resolveTikTokShortlink,
} from "./modelVideoEmbeds";
import { findLinkedPublication, storedPostKey } from "./postDuplicateGuard";
import { markDuplicate } from "./postDuplicates";
import { authedAction, e2eMutation } from "./functions";
import { isVideoKey, needsLinkResolution, postKeyOf } from "./postUrlShape";
import { isInstagramShareLink, resolveInstagramShareLink } from "./instagramShareLink";
import { isSnapchatShortlink, snapchatSpotlightId } from "./snapchatPostUrl";
import { resolveSnapchatShortlink } from "./snapchatPublicPage";
import type { MutationCtx } from "./_generated/server";

/**
 * Résolution des SHORTLINKS TikTok (vm./vt.tiktok.com) → URL canonique
 * /@user/video/ID, et des liens de PARTAGE Instagram (instagram.com/share/…) →
 * /reel/<code>/ (depuis le 04/12/2026, cf convex/instagramShareLink), pour le
 * tracking des métriques. Sans ça, `tiktokPostId`
 * renvoie null sur un shortlink → la publication est écartée AVANT l'appel Apify
 * (jamais de snapshot). On résout donc UNE FOIS à la saisie (planifié par les
 * mutations qui posent un postUrl) + un BACKFILL ponctuel des posts existants, et
 * on stocke la canonique dans `postUrl` → la sync fonctionne ensuite sans
 * re-résoudre (coûteux) à chaque relevé.
 *
 * La résolution est une I/O réseau (suivi de redirect) → ACTION. Les mutations
 * planifient `resolvePublicationShortlink` (scheduler.runAfter 0). Échec de
 * résolution (réseau, lien mort) → on CONSERVE l'URL d'origine (jamais de crash,
 * jamais de saisie bloquée) ; le post reste juste non-tracké jusqu'à correction.
 *
 * ⚠️ Réutilise resolveTikTokShortlink/isTikTokShortlink de modelVideoEmbeds.ts
 * (garde anti-SSRF : ne suit que les shortlinks TikTok, cible finale tiktok.com).
 * ⚠️ TS7022 — handlers appelés via runQuery/runMutation : types de retour annotés.
 */

/**
 * Suit un lien court TikTok, un lien de partage Instagram ou un lien court
 * Snapchat (depuis le 17/12/2026) jusqu'au post.
 * Chaque résolveur ne contacte QUE sa forme de lien et n'accepte qu'une cible
 * sur sa plateforme (anti-SSRF) ; `null` = rien de résolu.
 */
function resolveShortlink(url: string): Promise<string | null> {
  if (isInstagramShareLink(url)) return resolveInstagramShareLink(url);
  if (isSnapchatShortlink(url)) return resolveSnapchatShortlink(url);
  return resolveTikTokShortlink(url);
}

/** URL + plateforme d'une publication (lecture ciblée pour la résolution). */
export const getPublicationUrl = internalQuery({
  args: { publicationId: v.id("publications") },
  handler: async (
    ctx,
    { publicationId },
  ): Promise<{ plateforme: string; postUrl: string | null } | null> => {
    const pub = await ctx.db.get(publicationId);
    if (!pub) return null;
    return { plateforme: pub.plateforme, postUrl: pub.postUrl ?? null };
  },
});

/**
 * Écrit l'URL canonique dans postUrl — UNIQUEMENT si la valeur courante est
 * encore un shortlink TikTok (idempotent : un re-run ou une URL déjà résolue ne
 * réécrit rien, et on n'écrase pas une URL changée entre-temps).
 */
export const patchPostUrl = internalMutation({
  args: { publicationId: v.id("publications"), canonicalUrl: v.string() },
  handler: (ctx, { publicationId, canonicalUrl }): Promise<boolean> =>
    patchPostUrlCore(ctx, publicationId, canonicalUrl),
});

/**
 * E2E — la résolution d'un lien court, sans le réseau : repose le lien court
 * puis applique EXACTEMENT ce que fait la résolution (`patchPostUrlCore`). Le
 * lien court est reposé d'abord parce que la vraie résolution, planifiée à la
 * saisie, a pu passer entre-temps (un faux code mène à l'accueil TikTok).
 */
export const e2eResolveShortlink = e2eMutation({
  args: {
    publicationId: v.id("publications"),
    shortlink: v.string(),
    canonicalUrl: v.string(),
  },
  handler: async (ctx, { publicationId, shortlink, canonicalUrl }): Promise<boolean> => {
    await ctx.db.patch(publicationId, { postUrl: shortlink, postKey: storedPostKey(shortlink) });
    return patchPostUrlCore(ctx, publicationId, canonicalUrl);
  },
});

async function patchPostUrlCore(
  ctx: MutationCtx,
  publicationId: Id<"publications">,
  canonicalUrl: string,
): Promise<boolean> {
  const pub = await ctx.db.get(publicationId);
  if (!pub || typeof pub.postUrl !== "string") return false;
  // Déjà résolu / changé entre-temps : on n'écrase rien.
  if (!needsLinkResolution(pub.plateforme, pub.postUrl)) return false;
  // La clé suit : c'est ici, et seulement ici, qu'un lien court révèle sa vidéo.
  await ctx.db.patch(publicationId, {
    postUrl: canonicalUrl,
    postKey: storedPostKey(canonicalUrl),
  });
  // FILET de la garde de saisie : la vidéo résolue est déjà rattachée à une
  // autre publication du projet (lien court collé sans résolution préalable,
  // ou résolution d'écran en échec). La saisie est passée ; cette publication
  // devient « lien à corriger », non payée — arbitrage du 19/11/2026. Celle
  // qui garde les vues est la publication déjà en place (ou celle qu'elle
  // double elle-même) : un lien arrivé APRÈS est le doublon, comme à la saisie.
  if (pub.duplicateOf === undefined && isVideoKey(postKeyOf(canonicalUrl))) {
    const linked = await findLinkedPublication(
      ctx,
      pub.projectId,
      canonicalUrl,
      new Set([publicationId as string]),
    );
    if (linked !== null) {
      await markDuplicate(
        ctx,
        { ...pub, postUrl: canonicalUrl },
        linked.duplicateOf?.publicationId ?? linked._id,
        Date.now(),
      );
    }
  }
  return true;
}

/**
 * Résout le shortlink TikTok d'UNE publication et stocke la canonique. No-op si
 * la pub n'est pas TikTok, sans postUrl, ou déjà canonique. Planifié (runAfter 0)
 * par les mutations qui posent un postUrl TikTok shortlink.
 */
export const resolvePublicationShortlink = internalAction({
  args: { publicationId: v.id("publications") },
  handler: async (ctx, { publicationId }): Promise<null> => {
    const pub = await ctx.runQuery(
      internal.postUrlResolution.getPublicationUrl,
      { publicationId },
    );
    if (!pub || !pub.postUrl || !needsLinkResolution(pub.plateforme, pub.postUrl)) {
      return null;
    }
    const canonical = await resolveShortlink(pub.postUrl);
    if (!canonical || canonical === pub.postUrl) {
      console.warn(
        `[shortlink] résolution échouée pour ${publicationId} (${pub.postUrl}) — URL d'origine conservée.`,
      );
      return null;
    }
    await ctx.runMutation(internal.postUrlResolution.patchPostUrl, {
      publicationId,
      canonicalUrl: canonical,
    });
    return null;
  },
});

/** Liens par appel : une mission vise au plus 5 plateformes. */
const MAX_LINKS_PER_CALL = 5;

/**
 * RÉSOUT les liens courts TikTok AVANT la saisie — appelée par les écrans qui
 * collent un lien de post, juste avant la mutation de publication.
 *
 * Pourquoi avant : un lien court n'a pas d'id de vidéo, et chaque « Partager »
 * en fabrique un nouveau. Le 19/11/2026, 14 doublons TikTok sur 19 avaient été
 * collés avec des codes courts DIFFÉRENTS pour la même vidéo : seule l'URL
 * résolue permet à la garde de saisie (convex/postDuplicateGuard) de les voir.
 *
 * Rend les liens dans le même ordre : un lien court résolu devient l'URL
 * canonique, tout le reste est rendu tel quel — y compris un lien court dont la
 * résolution échoue (réseau, lien mort) : la saisie ne se bloque jamais sur une
 * panne, la résolution différée (`resolvePublicationShortlink`) reprend le
 * relais et marque le doublon s'il y en a un.
 *
 * `resolveTikTokShortlink` ne suit que des liens courts TikTok et n'accepte
 * qu'une cible finale sur tiktok.com (anti-SSRF) : un appelant ne peut pas s'en
 * servir pour joindre une autre adresse.
 */
export const resolvePostLinks = authedAction({
  args: { urls: v.array(v.string()) },
  handler: async (_ctx, { urls }): Promise<string[]> => {
    return Promise.all(
      urls.map(async (url, i) => {
        const lien = url.trim();
        if (
          i >= MAX_LINKS_PER_CALL ||
          !(isTikTokShortlink(lien) || isInstagramShareLink(lien) || isSnapchatShortlink(lien))
        ) {
          return url;
        }
        const resolved = await resolveShortlink(lien);
        // Seule une URL qui porte l'id de la vidéo remplace le lien collé : un
        // lien court mort mène à l'accueil TikTok, qui n'est pas un post.
        // Un Spotlight Snapchat se reconnaît à son identifiant (sa clé reste
        // une adresse, cf `postKeyOf`).
        return resolved !== null &&
          (isVideoKey(postKeyOf(resolved)) || snapchatSpotlightId(resolved) !== null)
          ? resolved
          : url;
      }),
    );
  },
});

export interface ShortlinkBackfillSummary {
  /** Publications TikTok scannées (toutes celles avec un postUrl). */
  scanned: number;
  /** Déjà canoniques (non shortlink) → ignorées. */
  skipped: number;
  /** Shortlinks résolus + postUrl mis à jour. */
  resolved: number;
  /** Shortlinks dont la résolution a échoué (URL d'origine conservée). */
  failed: number;
}

/**
 * BACKFILL ponctuel — résout tous les postUrl TikTok shortlink existants en
 * canonique. Idempotent (skip les URLs déjà canoniques). `projectId` optionnel :
 * absent = tous les projets ; présent = scopé. À lancer après merge :
 *   npx convex run postUrlResolution:backfillTikTokShortlinks --prod
 * Puis relancer une sync TikTok pour que ces posts remontent vues+likes+titre.
 */
export const backfillTikTokShortlinks = internalAction({
  args: { projectId: v.optional(v.id("projects")) },
  handler: async (ctx, { projectId }): Promise<ShortlinkBackfillSummary> => {
    // cutoff 0 → TOUTES les publications TikTok ayant un postUrl (pas seulement
    // la fenêtre active 90 j : on veut corriger l'historique).
    const pubs: { _id: Id<"publications">; postUrl: string }[] =
      await ctx.runQuery(internal.apifySync.listActiveApifyPublications, {
        cutoff: 0,
        plateforme: "TikTok",
        ...(projectId ? { projectId } : {}),
      });

    const summary: ShortlinkBackfillSummary = {
      scanned: pubs.length,
      skipped: 0,
      resolved: 0,
      failed: 0,
    };

    for (const p of pubs) {
      if (!isTikTokShortlink(p.postUrl)) {
        summary.skipped += 1;
        continue;
      }
      const canonical = await resolveTikTokShortlink(p.postUrl);
      if (!canonical || canonical === p.postUrl) {
        summary.failed += 1;
        console.warn(
          `[shortlink-backfill] échec ${p._id} (${p.postUrl}) — conservé.`,
        );
        continue;
      }
      const patched = await ctx.runMutation(
        internal.postUrlResolution.patchPostUrl,
        { publicationId: p._id, canonicalUrl: canonical },
      );
      if (patched) summary.resolved += 1;
      else summary.skipped += 1;
    }

    console.info(
      `[shortlink-backfill] Terminé — ${summary.resolved} résolu(s), ${summary.failed} échec(s), ${summary.skipped} ignoré(s) sur ${summary.scanned} TikTok.`,
    );
    return summary;
  },
});
