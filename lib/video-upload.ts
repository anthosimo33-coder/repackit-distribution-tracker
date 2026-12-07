/**
 * ENVOI D'UNE VIDÉO — la règle du fichier et le POST vers le stockage Convex,
 * partagés par les trois parcours qui envoient une vidéo :
 *   - la mission d'un créateur (components/portal/SendVideo) ;
 *   - la vidéo en plus (components/portal/ExtraVideoFlow) ;
 *   - le clip d'un clippeur et l'exemple d'un format (components/VideoUploader).
 *
 * Ils avaient chacun leur copie du plafond (300 Mo) et des formats : relever la
 * limite dans un seul aurait laissé les deux autres refuser le même fichier.
 *
 * Chaque échec porte un genre (convex/videoSendFailureRules) : c'est ce que le
 * téléphone remonte à l'équipe (convex/videoSendFailures), car un refus de
 * format ou de poids, décidé dans le navigateur, ne laissait aucune trace côté
 * serveur.
 */

/** 1 Go — même unité que l'ancien plafond (300 × 1024 × 1024). */
export const MAX_VIDEO_BYTES = 1024 * 1024 * 1024;

export const ACCEPTED_VIDEO_TYPES: readonly string[] = ["video/mp4", "video/quicktime", "video/webm"];

/** Le téléphone refuse-t-il ce fichier ? `null` = il peut partir. */
export function refuseVideoFile(f: { type: string; size: number }): "format" | "too_heavy" | null {
  if (!ACCEPTED_VIDEO_TYPES.includes(f.type)) return "format";
  if (f.size > MAX_VIDEO_BYTES) return "too_heavy";
  return null;
}

/** Échec du POST vers le stockage, avec ce qu'il faut pour le comprendre. */
export class VideoUploadError extends Error {
  constructor(
    readonly kind: "network" | "http" | "bad_response",
    readonly sentBytes: number,
    readonly elapsedMs: number,
    readonly status?: number,
  ) {
    super(kind);
    this.name = "VideoUploadError";
  }
}

export function isAbort(e: unknown): boolean {
  return e instanceof DOMException && e.name === "AbortError";
}

/**
 * POST du fichier vers l'URL signée Convex, en XMLHttpRequest (fetch n'expose
 * pas la progression d'un envoi). Rend le `storageId`. Rejette par une
 * `VideoUploadError`, ou une `DOMException` « AbortError » après `xhr.abort()`.
 */
export function postVideo(
  url: string,
  file: File,
  opts: {
    onProgress?: (loaded: number) => void;
    /** Pour « Annuler l'envoi » : l'appelant garde la requête et peut l'arrêter. */
    onXhr?: (xhr: XMLHttpRequest) => void;
  } = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    opts.onXhr?.(xhr);
    const started = Date.now();
    let sent = 0;
    const fail = (kind: VideoUploadError["kind"], status?: number) =>
      reject(new VideoUploadError(kind, sent, Date.now() - started, status));
    xhr.open("POST", url);
    xhr.setRequestHeader("Content-Type", file.type);
    xhr.upload.onprogress = (e) => {
      if (!e.lengthComputable) return;
      sent = e.loaded;
      opts.onProgress?.(e.loaded);
    };
    xhr.onload = () => {
      if (xhr.status < 200 || xhr.status >= 300) return fail("http", xhr.status);
      try {
        const { storageId } = JSON.parse(xhr.responseText) as { storageId?: unknown };
        if (typeof storageId !== "string") return fail("bad_response", xhr.status);
        resolve(storageId);
      } catch {
        fail("bad_response", xhr.status);
      }
    };
    xhr.onerror = () => fail("network");
    xhr.onabort = () => reject(new DOMException("aborted", "AbortError"));
    xhr.send(file);
  });
}
