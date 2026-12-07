/**
 * ENVOIS RATÉS — les règles pures, partagées par le serveur
 * (convex/videoSendFailures), le téléphone (lib/video-upload) et l'écran
 * Validation (components/admin/VideoSendFailures). Testées par
 * lib/video-upload.test.ts.
 */

/**
 * Les échecs d'un envoi, dans l'ordre où ils peuvent arriver :
 *   - `format` / `too_heavy` : refusé par le téléphone, avant tout envoi ;
 *   - `network` : la connexion a lâché pendant l'envoi ;
 *   - `http` : le stockage a répondu par une erreur ;
 *   - `bad_response` : le stockage a répondu 2xx sans `storageId` lisible ;
 *   - `server` : le fichier est stocké, mais Jarvia a refusé la mission
 *     (démarrage, soumission, création de la vidéo en plus).
 * Une annulation par le créateur n'en est pas un.
 */
export const VIDEO_SEND_FAILURE_KINDS = [
  "format",
  "too_heavy",
  "network",
  "http",
  "bad_response",
  "server",
] as const;
export type VideoSendFailureKind = (typeof VIDEO_SEND_FAILURE_KINDS)[number];

/** D'où partait l'envoi : une mission, une vidéo en plus, un clip. */
export const VIDEO_SEND_CONTEXTS = ["mission", "extra", "clip"] as const;
export type VideoSendContext = (typeof VIDEO_SEND_CONTEXTS)[number];

/** Fenêtre de l'écran et de l'outil MCP. */
export const ENVOIS_RATES_JOURS = 7;

/** Premier jour relevé : avant, un envoi raté ne laissait aucune trace. */
export const ENVOIS_RATES_DEPUIS = "2026-12-07";

/** Longueurs gardées (le reste est coupé) : un rapport ne peut pas gonfler la base. */
export const LIMITES = { message: 500, fileName: 200, fileType: 100, userAgent: 400 } as const;

export function couper(s: string | undefined, max: number): string | undefined {
  if (s === undefined) return undefined;
  const t = s.trim();
  if (t === "") return undefined;
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/**
 * L'appareil et l'appli derrière un user-agent. Le navigateur intégré
 * d'Instagram ou de TikTok est le premier suspect d'un envoi qui casse : il est
 * nommé à part.
 */
export function appareilDe(
  ua: string | null | undefined,
): { os: string | null; appli: string | null } | null {
  if (!ua) return null;
  const os = /iPhone/.test(ua)
    ? "iPhone"
    : /iPad/.test(ua)
      ? "iPad"
      : /Android/.test(ua)
        ? "Android"
        : /Macintosh/.test(ua)
          ? "Mac"
          : /Windows/.test(ua)
            ? "Windows"
            : null;
  const appli = /Instagram/.test(ua)
    ? "Instagram"
    : /musical_ly|BytedanceWebview|TikTok/i.test(ua)
      ? "TikTok"
      : /FBAN|FBAV/.test(ua)
        ? "Facebook"
        : null;
  return os === null && appli === null ? null : { os, appli };
}

/** La mission a-t-elle reçu sa vidéo depuis l'échec ? (statut d'aujourd'hui) */
export function videoArriveeDepuis(status: string): boolean {
  return ["video_submitted", "to_publish", "published", "paid"].includes(status);
}

/** Poids lisible, en unités décimales comme le téléphone les affiche : « 412 Mo », « 1,2 Go ». */
export function poidsFr(octets: number): string {
  if (octets < 1e9) return `${Math.max(1, Math.round(octets / 1e6))} Mo`;
  return `${(octets / 1e9).toFixed(1).replace(".", ",")} Go`;
}
