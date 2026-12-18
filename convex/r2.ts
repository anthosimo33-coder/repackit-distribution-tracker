/**
 * Vidéos servies depuis Cloudflare R2 au lieu du File Storage Convex.
 *
 * LE PROBLÈME. Chaque téléchargement ou aperçu d'une vidéo (Validation, portail
 * créateur, assets, vidéos supprimées, retouche) est servi par Convex, et chaque
 * Go servi au-delà du quota mensuel est facturé. R2 ne facture pas la bande
 * passante sortante.
 *
 * LE PRINCIPE. Rien ne change à l'envoi : la vidéo arrive dans Convex comme
 * avant, et y RESTE (source, secours, Stream la copie de là). Un cron en pose une
 * COPIE identique (octet pour octet, même Content-Type, sans ré-encodage) dans
 * R2. Les écrans reçoivent un lien stable vers la route /fichier de ce
 * déploiement, qui redirige vers la copie R2 si elle existe, sinon vers Convex.
 *
 *   écran ──GET──▶ <site>/fichier?id=…&s=… ──302──▶ R2 (URL présignée 12 h)
 *                                              └──302──▶ Convex (pas encore copiée)
 *
 * INTERRUPTEUR. Sans les quatre variables R2 (convex/r2Signature.ts), les écrans
 * reçoivent l'URL Convex comme avant et le cron de copie ne fait rien.
 *
 * Le bucket doit autoriser GET/HEAD depuis toute origine (CORS) : les écrans
 * téléchargent par fetch → blob, et fetch suit la redirection.
 */
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  httpAction,
  internalAction,
  internalMutation,
  internalQuery,
  type MutationCtx,
} from "./_generated/server";
import {
  aCopierDansR2,
  cleR2,
  decouper,
  erreurSansSecret,
  jetonRoute,
  jetonRouteValide,
  lienRoute,
  lireUploadId,
  presignR2,
  r2Config,
  xmlFinMultipart,
  type R2Config,
} from "./r2Signature";

// ───────────────────────────── Lecture ─────────────────────────────

type CtxStockage = {
  storage: { getUrl(storageId: Id<"_storage">): Promise<string | null> };
};

/**
 * URL à donner aux écrans pour une VIDÉO. Même contrat que `ctx.storage.getUrl`
 * (null si le blob n'existe plus) ; avec R2 configuré, le lien passe par
 * /fichier. Le lien ne dépend que du blob : la requête reste en cache.
 */
export async function urlVideo(
  ctx: CtxStockage,
  storageId: Id<"_storage">,
): Promise<string | null> {
  const url = await ctx.storage.getUrl(storageId);
  if (!url) return null;
  const cfg = r2Config();
  const site = process.env.CONVEX_SITE_URL;
  if (!cfg || !site) return url;
  return lienRoute(site, storageId, await jetonRoute(cfg.secretAccessKey, storageId));
}

/** Fichier de type variable (assets) : seule une vidéo passe par /fichier. */
export async function urlSelonType(
  ctx: CtxStockage,
  storageId: Id<"_storage">,
  contentType: string | undefined,
): Promise<string | null> {
  return contentType?.toLowerCase().startsWith("video/")
    ? urlVideo(ctx, storageId)
    : ctx.storage.getUrl(storageId);
}

/** Validité de l'URL R2 donnée par la redirection (le lien /fichier, lui, ne change pas). */
const DUREE_URL_R2_S = 12 * 60 * 60;

/**
 * Où mène /fichier pour ce blob. null : id invalide ou blob supprimé de Convex
 * (une copie R2 qui lui survit jusqu'au nettoyage n'est plus servie).
 */
export const destinationDe = internalQuery({
  args: { id: v.string() },
  handler: async (ctx, { id }) => {
    const storageId = ctx.db.system.normalizeId("_storage", id);
    if (!storageId) return null;
    if (!(await ctx.db.system.get(storageId))) return null;
    const copie = await ctx.db
      .query("fichiersR2")
      .withIndex("by_storageId", (q) => q.eq("storageId", storageId))
      .unique();
    return { storageId, cle: copie?.cle ?? null };
  },
});

const ENTETES_ROUTE = {
  "Access-Control-Allow-Origin": "*",
  // Le navigateur garde la redirection 1 h (l'URL R2 en vaut 12) : une vidéo
  // lue par plages ne repasse pas par Convex à chaque plage.
  "Cache-Control": "private, max-age=3600",
};

export const servirFichier = httpAction(async (ctx, req) => {
  const params = new URL(req.url).searchParams;
  const id = params.get("id") ?? "";
  const jeton = params.get("s") ?? "";
  const cfg = r2Config();
  const introuvable = () =>
    new Response("Fichier introuvable", {
      status: 404,
      headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" },
    });
  if (!cfg || !id || !(await jetonRouteValide(cfg.secretAccessKey, id, jeton))) {
    return introuvable();
  }
  const destination = await ctx.runQuery(internal.r2.destinationDe, { id });
  if (!destination) return introuvable();
  const cible = destination.cle
    ? await presignR2(cfg, "GET", destination.cle, DUREE_URL_R2_S, new Date())
    : await ctx.storage.getUrl(destination.storageId);
  if (!cible) return introuvable();
  return new Response(null, { status: 302, headers: { ...ENTETES_ROUTE, Location: cible } });
});

// ───────────────────────────── Copie ─────────────────────────────

/** Au-delà, envoi en plusieurs parts (la mémoire d'une action V8 est limitée). */
const TAILLE_BLOC = 16 * 1024 * 1024;
/** Une action s'arrête d'elle-même avant le plafond de 10 min de Convex. */
const BUDGET_COPIE_MS = 8 * 60 * 1000;
/** Bail posé par la copie en cours : un seul copieur à la fois. */
const BAIL_MS = 9 * 60 * 1000;
/** Tentatives sur un même fichier avant de le laisser servi par Convex. */
export const R2_TENTATIVES_MAX = 5;
/** Blobs examinés par mutation (les images sont sautées sans rien écrire d'autre). */
const LOT_EXAMEN = 200;

async function etatCopie(ctx: MutationCtx) {
  return await ctx.db.query("r2Copie").first();
}

async function ecrireEtat(
  ctx: MutationCtx,
  etat: Awaited<ReturnType<typeof etatCopie>>,
  champs: {
    curseur: number;
    enCours?: string;
    tentatives?: number;
    bailJusqua?: number;
    derniereErreur?: string;
  },
) {
  const complet = {
    curseur: champs.curseur,
    enCours: champs.enCours,
    tentatives: champs.tentatives,
    bailJusqua: champs.bailJusqua,
    derniereErreur: champs.derniereErreur ?? etat?.derniereErreur,
  };
  if (etat) await ctx.db.replace(etat._id, complet);
  else await ctx.db.insert("r2Copie", complet);
}

/**
 * Prochaine vidéo à copier, dans l'ordre d'arrivée des blobs (curseur =
 * `_creationTime` du dernier traité). Pose le bail. Un fichier repris alors que
 * le bail précédent a expiré sans compte rendu (action tuée) compte une tentative.
 */
export const prendreSuivant = internalMutation({
  args: {},
  handler: async (ctx) => {
    const etat = await etatCopie(ctx);
    const maintenant = Date.now();
    if (etat?.bailJusqua && etat.bailJusqua > maintenant) return { type: "occupe" as const };
    const curseur = etat?.curseur ?? 0;
    const blobs = await ctx.db.system
      .query("_storage")
      .withIndex("by_creation_time", (q) => q.gt("_creationTime", curseur))
      .take(LOT_EXAMEN);

    let avance = curseur;
    for (const b of blobs) {
      const aCopier =
        aCopierDansR2(b.contentType, b.size) &&
        !(await ctx.db
          .query("fichiersR2")
          .withIndex("by_storageId", (q) => q.eq("storageId", b._id))
          .unique());
      if (aCopier) {
        const reprise = etat?.enCours === b._id;
        const tentatives =
          (reprise ? (etat?.tentatives ?? 0) : 0) + (reprise && etat?.bailJusqua ? 1 : 0);
        if (tentatives >= R2_TENTATIVES_MAX) {
          console.warn(`[r2] ${b._id} laissé dans Convex après ${tentatives} tentatives.`);
          avance = b._creationTime;
          continue;
        }
        await ecrireEtat(ctx, etat, {
          curseur: avance,
          enCours: b._id,
          tentatives,
          bailJusqua: maintenant + BAIL_MS,
        });
        return {
          type: "copie" as const,
          storageId: b._id,
          taille: b.size,
          contentType: b.contentType,
          creationTime: b._creationTime,
        };
      }
      avance = b._creationTime;
    }
    if (avance !== curseur) await ecrireEtat(ctx, etat, { curseur: avance });
    return blobs.length === LOT_EXAMEN ? { type: "avance" as const } : { type: "fini" as const };
  },
});

export const copieFaite = internalMutation({
  args: {
    storageId: v.id("_storage"),
    cle: v.string(),
    taille: v.number(),
    creationTime: v.number(),
  },
  handler: async (ctx, a) => {
    const deja = await ctx.db
      .query("fichiersR2")
      .withIndex("by_storageId", (q) => q.eq("storageId", a.storageId))
      .unique();
    if (!deja) {
      await ctx.db.insert("fichiersR2", {
        storageId: a.storageId,
        cle: a.cle,
        taille: a.taille,
        copieLe: Date.now(),
      });
    }
    const etat = await etatCopie(ctx);
    await ecrireEtat(ctx, etat, { curseur: Math.max(etat?.curseur ?? 0, a.creationTime) });
  },
});

/**
 * Échec : le bail est levé, le prochain passage du cron réessaie. `compter` est
 * faux quand la faute n'est pas celle du fichier (R2 refuse les identifiants,
 * R2 indisponible) : on ne grille pas les tentatives de toutes les vidéos.
 * `definitif` : le blob a disparu, on passe au suivant.
 */
export const copieRatee = internalMutation({
  args: {
    storageId: v.id("_storage"),
    creationTime: v.number(),
    erreur: v.string(),
    compter: v.boolean(),
    definitif: v.boolean(),
  },
  handler: async (ctx, a) => {
    const etat = await etatCopie(ctx);
    const curseur = etat?.curseur ?? 0;
    if (a.definitif) {
      await ecrireEtat(ctx, etat, {
        curseur: Math.max(curseur, a.creationTime),
        derniereErreur: a.erreur,
      });
      return;
    }
    await ecrireEtat(ctx, etat, {
      curseur,
      enCours: a.storageId,
      tentatives: (etat?.enCours === a.storageId ? (etat.tentatives ?? 0) : 0) + (a.compter ? 1 : 0),
      derniereErreur: a.erreur,
    });
  },
});

/** Erreur dont le fichier n'est pas la cause : elle ne compte pas de tentative. */
class ErreurR2 extends Error {
  constructor(
    message: string,
    readonly compter: boolean,
  ) {
    super(message);
  }
}

async function verifierR2(res: Response, etape: string): Promise<void> {
  if (res.ok) return;
  const corps = (await res.text().catch(() => "")).slice(0, 300);
  const pasLaFauteDuFichier = res.status === 401 || res.status === 403 || res.status >= 500;
  throw new ErreurR2(`${etape} : R2 ${res.status} ${corps}`, !pasLaFauteDuFichier);
}

/** Taille de l'objet déjà présent dans R2, ou null s'il n'y est pas. */
async function tailleDansR2(cfg: R2Config, cle: string): Promise<number | null> {
  const res = await fetch(await presignR2(cfg, "HEAD", cle, 600, new Date()), { method: "HEAD" });
  if (res.status === 404) return null;
  await verifierR2(res, "HEAD");
  return Number(res.headers.get("content-length"));
}

async function lirePlage(source: string, debut: number, fin: number): Promise<ArrayBuffer> {
  const res = await fetch(source, { headers: { Range: `bytes=${debut}-${fin}` } });
  // 200 = la plage est ignorée et c'est le fichier entier qui arrive : on coupe
  // avant de le lire, il ferait exploser la mémoire de l'action.
  if (res.status !== 206) {
    await res.body?.cancel();
    throw new ErreurR2(`lecture Convex ${debut}-${fin} : statut ${res.status} (206 attendu)`, true);
  }
  const octets = await res.arrayBuffer();
  if (octets.byteLength !== fin - debut + 1) {
    throw new ErreurR2(`lecture Convex ${debut}-${fin} : ${octets.byteLength} octets reçus`, true);
  }
  return octets;
}

async function envoyerEnUneFois(
  cfg: R2Config,
  cle: string,
  source: string,
  taille: number,
  contentType: string | undefined,
): Promise<void> {
  const res = await fetch(source);
  if (!res.ok) throw new ErreurR2(`lecture Convex : statut ${res.status}`, true);
  const octets = await res.arrayBuffer();
  if (octets.byteLength !== taille) {
    throw new ErreurR2(`lecture Convex : ${octets.byteLength} octets sur ${taille}`, true);
  }
  const put = await fetch(await presignR2(cfg, "PUT", cle, 600, new Date()), {
    method: "PUT",
    headers: contentType ? { "Content-Type": contentType } : {},
    body: octets,
  });
  await verifierR2(put, "PUT");
}

async function envoyerEnParts(
  cfg: R2Config,
  cle: string,
  source: string,
  taille: number,
  contentType: string | undefined,
  limite: number,
): Promise<void> {
  const debut = await fetch(await presignR2(cfg, "POST", cle, 600, new Date(), { uploads: "" }), {
    method: "POST",
    headers: contentType ? { "Content-Type": contentType } : {},
  });
  await verifierR2(debut, "début d'envoi");
  const uploadId = lireUploadId(await debut.text());
  if (!uploadId) throw new ErreurR2("début d'envoi : pas d'UploadId", false);

  try {
    const parts: { numero: number; etag: string }[] = [];
    for (const [i, bloc] of decouper(taille, TAILLE_BLOC).entries()) {
      if (Date.now() > limite) throw new ErreurR2("temps écoulé", true);
      const numero = i + 1;
      const octets = await lirePlage(source, bloc.debut, bloc.fin);
      const put = await fetch(
        await presignR2(cfg, "PUT", cle, 600, new Date(), {
          partNumber: String(numero),
          uploadId,
        }),
        { method: "PUT", body: octets },
      );
      await verifierR2(put, `part ${numero}`);
      const etag = put.headers.get("etag");
      if (!etag) throw new ErreurR2(`part ${numero} : pas d'ETag`, false);
      parts.push({ numero, etag });
    }
    const fin = await fetch(await presignR2(cfg, "POST", cle, 600, new Date(), { uploadId }), {
      method: "POST",
      headers: { "Content-Type": "application/xml" },
      body: xmlFinMultipart(parts),
    });
    await verifierR2(fin, "fin d'envoi");
    // S3 peut répondre 200 avec une <Error> dans le corps.
    const corps = await fin.text();
    if (corps.includes("<Error>")) throw new ErreurR2(`fin d'envoi : ${corps.slice(0, 300)}`, true);
  } catch (e) {
    await fetch(await presignR2(cfg, "DELETE", cle, 600, new Date(), { uploadId }), {
      method: "DELETE",
    }).catch(() => undefined);
    throw e;
  }
}

/**
 * Cron (toutes les 5 min) + enchaînement : copie UNE vidéo puis se replanifie
 * tant qu'il en reste. Sans configuration R2 : ne fait rien.
 */
export const copierSuivant = internalAction({
  args: {},
  handler: async (ctx): Promise<void> => {
    const cfg = r2Config();
    if (!cfg) return;
    const limite = Date.now() + BUDGET_COPIE_MS;
    const tache = await ctx.runMutation(internal.r2.prendreSuivant, {});
    if (tache.type === "avance") {
      await ctx.scheduler.runAfter(0, internal.r2.copierSuivant, {});
      return;
    }
    if (tache.type !== "copie") return;

    const { storageId, taille, contentType, creationTime } = tache;
    const cle = cleR2(storageId);
    try {
      const source = await ctx.storage.getUrl(storageId);
      if (!source) {
        await ctx.runMutation(internal.r2.copieRatee, {
          storageId,
          creationTime,
          erreur: `${storageId} supprimé avant sa copie`,
          compter: false,
          definitif: true,
        });
        await ctx.scheduler.runAfter(0, internal.r2.copierSuivant, {});
        return;
      }
      // Déjà là et complet (copie interrompue après l'envoi) : rien à renvoyer.
      if ((await tailleDansR2(cfg, cle)) !== taille) {
        if (taille <= TAILLE_BLOC) {
          await envoyerEnUneFois(cfg, cle, source, taille, contentType);
        } else {
          await envoyerEnParts(cfg, cle, source, taille, contentType, limite);
        }
        const posee = await tailleDansR2(cfg, cle);
        if (posee !== taille) {
          throw new ErreurR2(`après envoi, R2 annonce ${posee} octets sur ${taille}`, true);
        }
      }
      await ctx.runMutation(internal.r2.copieFaite, { storageId, cle, taille, creationTime });
      console.info(`[r2] copié ${storageId} (${(taille / 1048576).toFixed(1)} Mo)`);
      await ctx.scheduler.runAfter(0, internal.r2.copierSuivant, {});
    } catch (e) {
      const erreur = erreurSansSecret(e instanceof Error ? e.message : String(e), cfg.accessKeyId);
      console.error(`[r2] copie de ${storageId} ratée : ${erreur}`);
      await ctx.runMutation(internal.r2.copieRatee, {
        storageId,
        creationTime,
        erreur: erreur.slice(0, 500),
        // Hors ErreurR2, c'est le réseau qui a lâché (fetch rejeté) : pas le fichier.
        compter: e instanceof ErreurR2 ? e.compter : false,
        definitif: false,
      });
    }
  },
});

// ───────────────────────────── Nettoyage ─────────────────────────────

/** Copies dont le blob Convex a été supprimé (vidéo effacée, purge des 30 jours). */
export const copiesOrphelines = internalQuery({
  args: {},
  handler: async (ctx) => {
    const orphelines: { id: Id<"fichiersR2">; cle: string }[] = [];
    for (const f of await ctx.db.query("fichiersR2").collect()) {
      const storageId = ctx.db.system.normalizeId("_storage", f.storageId);
      if (!storageId || !(await ctx.db.system.get(storageId))) {
        orphelines.push({ id: f._id, cle: f.cle });
      }
    }
    return orphelines;
  },
});

export const oublierCopies = internalMutation({
  args: { ids: v.array(v.id("fichiersR2")) },
  handler: async (ctx, { ids }) => {
    for (const id of ids) {
      if (await ctx.db.get(id)) await ctx.db.delete(id);
    }
  },
});

/** Cron quotidien : supprime de R2 ce qui a été supprimé de Convex. */
export const nettoyerR2 = internalAction({
  args: {},
  handler: async (ctx): Promise<void> => {
    const cfg = r2Config();
    if (!cfg) return;
    const orphelines = await ctx.runQuery(internal.r2.copiesOrphelines, {});
    const supprimees: Id<"fichiersR2">[] = [];
    for (const o of orphelines) {
      let res: Response;
      try {
        res = await fetch(await presignR2(cfg, "DELETE", o.cle, 600, new Date()), {
          method: "DELETE",
        });
      } catch (e) {
        // R2 injoignable : on garde ce qui est fait, le reste attend demain.
        const erreur = erreurSansSecret(e instanceof Error ? e.message : String(e), cfg.accessKeyId);
        console.error(`[r2] suppression de ${o.cle} : ${erreur}`);
        break;
      }
      if (res.ok || res.status === 404) supprimees.push(o.id);
      else console.error(`[r2] suppression de ${o.cle} : R2 ${res.status}`);
    }
    if (supprimees.length > 0) {
      await ctx.runMutation(internal.r2.oublierCopies, { ids: supprimees });
      console.info(`[r2] ${supprimees.length} copie(s) supprimée(s) de R2.`);
    }
  },
});
