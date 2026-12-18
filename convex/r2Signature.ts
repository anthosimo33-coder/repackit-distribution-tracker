/**
 * Cloudflare R2 — signature des URL (AWS SigV4, « query string ») et des liens
 * de la route /fichier. Module PUR : ni ctx, ni réseau, testé par
 * lib/r2-signature.test.ts (exemple officiel AWS).
 *
 * POURQUOI R2. Chaque Go servi par le File Storage Convex est facturé au-delà
 * du quota ; R2 ne facture pas la bande passante sortante. Les vidéos restent
 * dans Convex (stockage gratuit jusqu'à 100 Go, et c'est là qu'elles arrivent),
 * une COPIE identique part dans R2 (convex/r2.ts) et c'est elle qui est servie.
 *
 * ⚠️ ENV (posés par le fondateur dans le dashboard Convex, jamais dans le repo) :
 *   - R2_ENDPOINT          https://<compte>.eu.r2.cloudflarestorage.com
 *   - R2_BUCKET
 *   - R2_ACCESS_KEY_ID
 *   - R2_SECRET_ACCESS_KEY
 * Un seul absent → `r2Config()` renvoie null : tout reste servi par Convex,
 * exactement comme avant (c'est le cas du backend e2e local).
 *
 * Pas de SDK : `crypto.subtle` existe dans tous les runtimes Convex (requête
 * comprise), comme dans convex/mcpTokens.ts.
 */

export type R2Config = {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
};

export function r2Config(
  env: Record<string, string | undefined> = process.env,
): R2Config | null {
  const endpoint = env.R2_ENDPOINT?.trim().replace(/\/+$/, "");
  const bucket = env.R2_BUCKET?.trim();
  const accessKeyId = env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.R2_SECRET_ACCESS_KEY?.trim();
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) return null;
  // https obligatoire : une URL présignée vaut accès. Seule exception, la boucle
  // locale (un faux R2 pour essayer la copie sur le backend de dev).
  const boucleLocale = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(endpoint);
  if (!endpoint.startsWith("https://") && !boucleLocale) return null;
  return { endpoint, bucket, accessKeyId, secretAccessKey };
}

const encodeur = new TextEncoder();

function hex(octets: ArrayBuffer): string {
  return [...new Uint8Array(octets)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(texte: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", encodeur.encode(texte)));
}

async function hmac(cle: ArrayBuffer | Uint8Array, texte: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey(
    "raw",
    cle as BufferSource,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return await crypto.subtle.sign("HMAC", k, encodeur.encode(texte));
}

/** Encodage RFC 3986 exigé par SigV4 (encodeURIComponent laisse passer !'()*). */
export function encodeRfc3986(texte: string): string {
  return encodeURIComponent(texte).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** Horodatage SigV4 : 20130524T000000Z. */
function amzDate(maintenant: Date): string {
  return maintenant.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

/**
 * URL présignée SigV4 (S3). `url` = l'objet, chemin déjà encodé segment par
 * segment ; `requete` = paramètres propres à l'opération (uploads, partNumber,
 * uploadId…), signés avec le reste. Seul l'en-tête `host` est signé : le
 * Content-Type ou le Range envoyés avec la requête restent libres.
 */
export async function presignS3(p: {
  methode: string;
  url: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  expireEnSecondes: number;
  maintenant: Date;
  requete?: Record<string, string>;
}): Promise<string> {
  const u = new URL(p.url);
  const date = amzDate(p.maintenant);
  const jour = date.slice(0, 8);
  const portee = `${jour}/${p.region}/s3/aws4_request`;
  const params: [string, string][] = [
    ...Object.entries(p.requete ?? {}),
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${p.accessKeyId}/${portee}`],
    ["X-Amz-Date", date],
    ["X-Amz-Expires", String(p.expireEnSecondes)],
    ["X-Amz-SignedHeaders", "host"],
  ];
  const requeteCanonique = params
    .map(([k, v]) => [encodeRfc3986(k), encodeRfc3986(v)] as const)
    .sort(([ka, va], [kb, vb]) => (ka < kb ? -1 : ka > kb ? 1 : va < vb ? -1 : va > vb ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  const demandeCanonique = [
    p.methode,
    u.pathname,
    requeteCanonique,
    `host:${u.host}\n`,
    "host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");
  const aSigner = [
    "AWS4-HMAC-SHA256",
    date,
    portee,
    await sha256Hex(demandeCanonique),
  ].join("\n");
  const kDate = await hmac(encodeur.encode(`AWS4${p.secretAccessKey}`), jour);
  const kRegion = await hmac(kDate, p.region);
  const kService = await hmac(kRegion, "s3");
  const kSignature = await hmac(kService, "aws4_request");
  const signature = hex(await hmac(kSignature, aSigner));
  return `${u.origin}${u.pathname}?${requeteCanonique}&X-Amz-Signature=${signature}`;
}

/** Clé d'objet R2 d'un blob Convex : le storageId suffit à la rendre unique. */
export function cleR2(storageId: string): string {
  return `fichiers/${storageId}`;
}

/** URL présignée d'un objet du bucket (adressage par chemin, région « auto »). */
export function presignR2(
  cfg: R2Config,
  methode: "GET" | "HEAD" | "PUT" | "POST" | "DELETE",
  cle: string,
  expireEnSecondes: number,
  maintenant: Date,
  requete?: Record<string, string>,
): Promise<string> {
  const chemin = [cfg.bucket, ...cle.split("/")].map(encodeRfc3986).join("/");
  return presignS3({
    methode,
    url: `${cfg.endpoint}/${chemin}`,
    region: "auto",
    accessKeyId: cfg.accessKeyId,
    secretAccessKey: cfg.secretAccessKey,
    expireEnSecondes,
    maintenant,
    requete,
  });
}

function base64url(octets: ArrayBuffer): string {
  let bin = "";
  for (const b of new Uint8Array(octets)) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Jeton du lien /fichier d'un blob : HMAC du storageId, sous une clé DÉRIVÉE
 * du secret R2 (jamais le secret lui-même). Sans lui, la route ne sert rien :
 * connaître un storageId (certaines requêtes le renvoient au client) ne suffit
 * pas. Déterministe, sans horloge → calculable dans une requête mise en cache.
 */
export async function jetonRoute(secret: string, storageId: string): Promise<string> {
  const cle = await hmac(encodeur.encode(secret), "jarvia:route-fichier:v1");
  return base64url(await hmac(cle, storageId));
}

export async function jetonRouteValide(
  secret: string,
  storageId: string,
  jeton: string,
): Promise<boolean> {
  const attendu = await jetonRoute(secret, storageId);
  if (attendu.length !== jeton.length) return false;
  let diff = 0;
  for (let i = 0; i < attendu.length; i++) diff |= attendu.charCodeAt(i) ^ jeton.charCodeAt(i);
  return diff === 0;
}

/** Lien stable servi aux écrans : <CONVEX_SITE_URL>/fichier?id=…&s=… */
export function lienRoute(siteUrl: string, storageId: string, jeton: string): string {
  return `${siteUrl.replace(/\/+$/, "")}/fichier?id=${encodeURIComponent(storageId)}&s=${jeton}`;
}

/** Une vidéo part dans R2 : type vidéo déclaré, ou fichier lourd sans type. */
export const R2_TAILLE_MIN_SANS_TYPE = 10 * 1024 * 1024;
export function aCopierDansR2(contentType: string | undefined, taille: number): boolean {
  if (contentType?.toLowerCase().startsWith("video/")) return true;
  return !contentType && taille >= R2_TAILLE_MIN_SANS_TYPE;
}

/** Découpe d'un envoi en plusieurs parts : [début, fin] inclus, toutes de même taille sauf la dernière. */
export function decouper(taille: number, tailleBloc: number): { debut: number; fin: number }[] {
  const blocs: { debut: number; fin: number }[] = [];
  for (let debut = 0; debut < taille; debut += tailleBloc) {
    blocs.push({ debut, fin: Math.min(debut + tailleBloc, taille) - 1 });
  }
  return blocs;
}

/** <UploadId> de la réponse à CreateMultipartUpload, ou null. */
export function lireUploadId(xml: string): string | null {
  return xml.match(/<UploadId>([^<]+)<\/UploadId>/)?.[1] ?? null;
}

function echapperXml(texte: string): string {
  return texte.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Corps de CompleteMultipartUpload : chaque part avec l'ETag rendu par R2. */
export function xmlFinMultipart(parts: { numero: number; etag: string }[]): string {
  const lignes = parts
    .map((p) => `<Part><PartNumber>${p.numero}</PartNumber><ETag>${echapperXml(p.etag)}</ETag></Part>`)
    .join("");
  return `<CompleteMultipartUpload>${lignes}</CompleteMultipartUpload>`;
}

/**
 * Message d'erreur bon à stocker et à journaliser : sans la query string des URL
 * (une URL présignée vaut accès tant qu'elle n'a pas expiré) ni l'identifiant de
 * clé, que les erreurs S3 recopient.
 */
export function erreurSansSecret(texte: string, accessKeyId: string): string {
  const sansRequete = texte.replace(/(https?:\/\/[^\s?)'"]+)\?[^\s)'"]*/g, "$1?…");
  return accessKeyId ? sansRequete.split(accessKeyId).join("…") : sansRequete;
}
