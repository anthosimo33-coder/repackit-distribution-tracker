/**
 * LIEN DE PARTAGE INSTAGRAM — `instagram.com/share/<code>` (et `/share/reel/…`,
 * `/share/p/…`), la forme que donne la feuille de partage de l'app.
 *
 * ── Le défaut que ce module ferme ────────────────────────────────────────────
 * Le code d'un lien de partage n'est PAS le code du post : le relevé des vues
 * (`instagramShortcode`) ne peut pas le rapprocher. La saisie l'accepte (règle
 * « on ne bloque que ce qu'on prouve faux », cf convex/postUrlShape), mais le
 * post n'était jamais mesuré — chaque nuit un échec de plus, « Lien de post non
 * rapprochable pour Instagram ». Pire pour la paie : une vidéo dont un post
 * rémunéré n'est pas mesuré n'est jamais jugée sur le minimum de vues par vidéo
 * (`isUnderVideoMinimum`), donc son fixe est payé quelles que soient ses vues.
 * Constaté le 04/12/2026 sur Kopycat (Enzo et Sohan, 3 posts).
 *
 * ── La résolution ───────────────────────────────────────────────────────────
 * Comme un lien court TikTok : on suit la redirection et on garde l'URL où elle
 * mène (`/reel/<code>/`), qui porte le vrai code. Instagram ne redirige QUE
 * pour un navigateur de téléphone : avec un navigateur d'ordinateur, la même
 * adresse rend sa page d'erreur, en 200 et sans redirection (vérifié le
 * 04/12/2026). D'où l'en-tête `User-Agent` ci-dessous.
 *
 * SÉCURITÉ (anti-SSRF) : on ne contacte QUE des liens de partage Instagram, et
 * on n'accepte comme résultat qu'une page de post sur instagram.com.
 *
 * Module PUR (aucun import `_generated`) : testable sans Convex, importable par
 * `convex/postUrlShape` (motif d'échec) et par la résolution
 * (`convex/postUrlResolution`).
 */

const FETCH_TIMEOUT_MS = 8000;

/** Navigateur de téléphone : sans lui, Instagram ne redirige pas (cf en-tête). */
export const INSTAGRAM_RESOLVE_USER_AGENT =
  // i18n-exempt: en-tête HTTP envoyé à Instagram, jamais affiché.
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";

const SHARE_LINK_RE =
  /^https?:\/\/(?:www\.)?instagram\.com\/share\/(?:(?:reels?|p)\/)?[A-Za-z0-9_-]+/i;

/** Le lien est-il un lien de PARTAGE Instagram (sans le code du post) ? */
export function isInstagramShareLink(url: string): boolean {
  return SHARE_LINK_RE.test(url.trim());
}

/**
 * URL canonique d'un post Instagram (`https://www.instagram.com/reel/<code>/`
 * ou `/p/<code>/`), paramètres de partage retirés — `null` si l'adresse n'est
 * pas une page de post sur instagram.com (connexion, erreur, accueil, autre
 * hôte).
 */
export function instagramCanonicalPostUrl(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const host = u.hostname.toLowerCase().replace(/^(?:www\.|m\.)/, "");
  if (host !== "instagram.com") return null;
  const m = /^\/(reels?|p|tv)\/([A-Za-z0-9_-]+)\/?$/.exec(u.pathname);
  if (!m) return null;
  const type = m[1] === "p" ? "p" : "reel";
  return `https://www.instagram.com/${type}/${m[2]}/`;
}

/**
 * Résout un lien de partage Instagram en URL canonique du post. `null` si ce
 * n'est pas un lien de partage (rien n'est contacté), si Instagram ne mène pas
 * à un post, ou sur une panne réseau — jamais d'exception : l'appelant garde
 * l'URL d'origine et réessaie plus tard.
 */
export async function resolveInstagramShareLink(url: string): Promise<string | null> {
  if (!isInstagramShareLink(url)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url.trim(), {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
      headers: { "User-Agent": INSTAGRAM_RESOLVE_USER_AGENT },
    });
    // Seule l'URL finale compte : la page elle-même n'est pas lue.
    try {
      await res.body?.cancel();
    } catch {
      /* ignore */
    }
    return res.url ? instagramCanonicalPostUrl(res.url) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
