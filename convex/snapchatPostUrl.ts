/**
 * LECTURE D'UNE URL SNAPCHAT — Spotlight ou lien court. Module PUR, sans le
 * scraper : importable côté client (`lib/post-url-recognized`) sans tirer
 * dans le bundle créateur les motifs d'échec et l'User-Agent du relevé
 * (`convex/snapchatPublicPage.ts`, qui ré-exporte ces fonctions).
 */

/** L'hôte appartient-il à snapchat.com (lui-même ou un sous-domaine) ? */
export function isSnapchatHost(host: string): boolean {
  const h = host.toLowerCase();
  return h === "snapchat.com" || h.endsWith(".snapchat.com");
}

export function parseSnapchatUrl(url: string): URL | null {
  const raw = url.trim();
  if (raw === "") return null;
  try {
    return new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
}

/**
 * Identifiant du Spotlight dans son URL : `/spotlight/<id>`, nu ou sous
 * `/@user/`. `null` pour tout le reste (lien court, profil, Story).
 */
export function snapchatSpotlightId(
  url: string | null | undefined,
): string | null {
  if (!url) return null;
  const u = parseSnapchatUrl(url);
  if (!u || !isSnapchatHost(u.hostname)) return null;
  const m = u.pathname.match(/\/spotlight\/([A-Za-z0-9_-]{10,})/);
  return m ? m[1] : null;
}

/** Lien court de partage `snapchat.com/t/<code>` — l'identifiant n'y est pas. */
export function isSnapchatShortlink(url: string): boolean {
  const u = parseSnapchatUrl(url);
  if (!u || !isSnapchatHost(u.hostname)) return false;
  return /^\/t\/[A-Za-z0-9_-]+\/?$/.test(u.pathname);
}

/**
 * Adresse CANONIQUE d'un Spotlight — `https://www.snapchat.com/@user/spotlight/<id>`
 * (ou `/spotlight/<id>` sans compte), paramètres de partage retirés. `null` si
 * ce n'est pas une page de Spotlight sur snapchat.com.
 *
 * C'est ce qu'on stocke à la place d'un lien court (cf `resolveSnapchatShortlink`) :
 * un lien `snapchat.com/t/…` peut cesser de rediriger des semaines plus tard
 * alors que la vidéo est toujours en ligne (constaté sur des posts d'octobre
 * 2026, relus « introuvables » en décembre) ; l'identifiant, lui, ne bouge pas.
 */
export function snapchatCanonicalSpotlightUrl(url: string): string | null {
  const u = parseSnapchatUrl(url);
  if (!u || !isSnapchatHost(u.hostname)) return null;
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const m = /^\/(?:(@[A-Za-z0-9._-]+)\/)?spotlight\/([A-Za-z0-9_-]{10,})\/?$/.exec(u.pathname);
  if (!m) return null;
  return `https://www.snapchat.com/${m[1] ? `${m[1]}/` : ""}spotlight/${m[2]}`;
}

/** Fenêtre où le relevé de nuit retente de résoudre un lien court Snapchat. */
export const SNAPCHAT_RESOLUTION_RETRY_MS = 7 * 24 * 3600 * 1000;

/**
 * Le relevé de nuit doit-il retenter la résolution de ce lien ? Seulement un
 * lien court déclaré depuis moins de 7 jours : la saisie l'a déjà tentée, ceci
 * rattrape une panne passagère. Les anciens posts (cycles déjà payés) ne sont
 * pas réécrits — décision du 17/12/2026.
 */
export function shouldRetrySnapchatResolution(
  url: string,
  datePubli: number,
  now: number,
): boolean {
  return isSnapchatShortlink(url) && now - datePubli < SNAPCHAT_RESOLUTION_RETRY_MS;
}
