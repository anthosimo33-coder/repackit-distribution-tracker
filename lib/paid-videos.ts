/**
 * Témoignages vidéo de la section « Ce qu'ils ont perçu » de l'accueil.
 *
 * Les fichiers et les repères de temps vivent ici ; le TEXTE des sous-titres
 * vit dans les catalogues (`home.paid.videos.<id>.cues`), un par langue, et
 * reprend ces repères un pour un : la page en portugais sous-titre en
 * portugais. `lib/paid-videos.test.ts` vérifie que chaque langue a exactement
 * un sous-titre par repère.
 */

export const PAID_VIDEO_IDS = ["kelly", "juliette"] as const;
export type PaidVideoId = (typeof PAID_VIDEO_IDS)[number];

/** Repère : [début, fin[ en secondes. */
export type Cue = readonly [number, number];

export const PAID_VIDEO_FILES: Record<PaidVideoId, { src: string; seconds: number; duration: string }> = {
  kelly: { src: "/landing/temoignages/kelly.mp4", seconds: 15.1, duration: "0:15" },
  juliette: { src: "/landing/temoignages/juliette.mp4", seconds: 20.6, duration: "0:20" },
};

export const PAID_VIDEO_CUES: Record<PaidVideoId, readonly Cue[]> = {
  kelly: [
    [0, 2.3],
    [2.3, 4.76],
    [4.76, 5.24],
    [5.24, 6.54],
    [6.54, 8.88],
    [8.88, 10.31],
    [10.31, 12.79],
    [12.79, 14.12],
    [14.12, 15.2],
  ],
  juliette: [
    [0, 1.14],
    [1.14, 3.06],
    [3.06, 4.35],
    [4.35, 5.92],
    [5.92, 7.42],
    [7.42, 9.72],
    [9.72, 11.64],
    [11.64, 13.65],
    [13.65, 14.86],
    [14.86, 16.42],
    [16.42, 18.4],
    [18.4, 20.7],
  ],
};

/** Index du sous-titre affiché à l'instant `t`, ou -1 entre deux phrases. */
export function cueIndexAt(cues: readonly Cue[], t: number): number {
  return cues.findIndex(([start, end]) => t >= start && t < end);
}

/** Les sous-titres d'un catalogue (`{ "1": …, "2": … }`), dans l'ordre des repères. */
export function cueTexts(raw: Record<string, string>): string[] {
  return Object.keys(raw)
    .sort((a, b) => Number(a) - Number(b))
    .map((k) => raw[k]);
}
