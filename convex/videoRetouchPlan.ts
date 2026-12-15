/**
 * RETOUCHE D'UNE VIDÉO EN VALIDATION — couper les blancs, accélérer, ou les deux.
 *
 * Né de la vidéo d'Ericka (15/12/2026) : 23 blancs pour 11,6 s sur 70,5 s, la
 * tête qui saute à chaque coupe du créateur et le son qui s'arrête avec. L'équipe
 * choisit, vidéo par vidéo, depuis la carte de Validation :
 *  - « cut »   : chaque blanc de 0,3 s ou plus est ramené à 0,12 s, le vide avant
 *                le premier mot et après le dernier disparaît ;
 *  - « speed » : la vidéo entière passe à ×1,25, voix à la même hauteur ;
 *  - « both »  : les deux, dans cet ordre.
 * Le créateur publie ensuite le fichier retouché (écran « à publier »).
 *
 * Module PUR : aucun import runtime, partagé par la route de traitement
 * (app/(app)/api/video-retouch), Convex et l'écran. L'analyse travaille sur le son
 * mono 16 kHz que ffmpeg extrait ; le plan qu'elle rend est ce que ffmpeg coupe.
 */

export type RetouchMode = "cut" | "speed" | "both";

export const RETOUCH_MODES: readonly RetouchMode[] = ["cut", "speed", "both"];

/** Ce que la route de retouche renvoie à l'écran, une ligne JSON par étape. */
export type RetouchEvent =
  | { type: "progress"; value: number }
  | { type: "done" }
  | { type: "nothing" }
  | { type: "error" };

/** Vitesse fixe de l'accélération (décision du 15/12/2026). */
export const RETOUCH_SPEED = 1.25;

/**
 * Au-delà, une retouche « en cours » est tenue pour perdue : le traitement vit
 * dans l'onglet de l'admin qui l'a lancé (comme le post-traitement des Assets),
 * et la route plafonne à 300 s. Un onglet fermé en route laisse l'état « en
 * cours » en base : passé ce délai, l'écran le montre comme un échec et une
 * nouvelle retouche peut repartir.
 */
export const RETOUCH_STALE_MS = 6 * 60_000;

/** Fréquence du son analysé (mono). 16 kHz suffit largement à séparer voix et silence. */
export const ANALYSIS_SAMPLE_RATE = 16_000;

/** Fenêtre de mesure du niveau sonore. */
const WINDOW_SEC = 0.02;
/** Un silence plus court n'est pas un blanc : c'est le souffle d'une phrase. */
export const MIN_BLANK_SEC = 0.3;
/** Ce qui reste d'un blanc coupé : 0,06 s de chaque côté, la phrase respire encore. */
export const KEPT_GAP_SEC = 0.12;
/** Gardé avant le premier mot (l'attaque de la voix) et après le dernier. */
const LEAD_KEEP_SEC = 0.1;
const TAIL_KEEP_SEC = 0.25;
/** En dessous, l'écart voix/silence est trop faible pour trancher (musique, bruit) : on ne coupe rien. */
const MIN_DYNAMIC_DB = 12;
/** Place du seuil entre le fond (p10) et la voix (p90). Calé sur la vidéo d'Ericka. */
const THRESHOLD_RATIO = 0.35;
/** Plancher du niveau d'une fenêtre (silence numérique). */
const FLOOR_DB = -100;

export interface TimeRange {
  start: number;
  end: number;
}

export interface SpeechAnalysis {
  durationSec: number;
  /** Premier et dernier instant de voix ; null quand aucune voix n'est détectée. */
  speechStartSec: number | null;
  speechEndSec: number | null;
  /** Blancs ≥ MIN_BLANK_SEC ENTRE deux passages de voix, dans l'ordre. */
  blanks: TimeRange[];
}

/** Niveau RMS (dBFS) de chaque fenêtre de 20 ms. */
export function windowLevelsDb(pcm: Int16Array, sampleRate: number): Float64Array {
  const size = Math.max(1, Math.round(sampleRate * WINDOW_SEC));
  const count = Math.floor(pcm.length / size);
  const out = new Float64Array(count);
  for (let w = 0; w < count; w++) {
    let sum = 0;
    const base = w * size;
    for (let i = 0; i < size; i++) {
      const s = pcm[base + i] / 32768;
      sum += s * s;
    }
    const rms = Math.sqrt(sum / size);
    out[w] = rms > 0 ? Math.max(FLOOR_DB, 20 * Math.log10(rms)) : FLOOR_DB;
  }
  return out;
}

function percentile(sorted: Float64Array, p: number): number {
  if (sorted.length === 0) return FLOOR_DB;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * p)));
  return sorted[i];
}

/**
 * Seuil voix/silence ADAPTÉ à la vidéo : un micro de téléphone ne capte pas le
 * même fond d'une pièce à l'autre, et une voix posée reste basse (Ericka : −38 dB
 * en moyenne). Un seuil fixe (−35 dB) prenait la moitié de ses phrases pour du
 * silence. Null : pas assez d'écart pour trancher.
 */
export function silenceThresholdDb(levels: Float64Array): number | null {
  const sorted = Float64Array.from(levels).sort();
  const floor = percentile(sorted, 0.1);
  const loud = percentile(sorted, 0.9);
  if (loud - floor < MIN_DYNAMIC_DB) return null;
  return floor + THRESHOLD_RATIO * (loud - floor);
}

/** Où parle-t-on, où se tait-on ? */
export function analyseSpeech(pcm: Int16Array, sampleRate: number): SpeechAnalysis {
  const durationSec = pcm.length / sampleRate;
  const levels = windowLevelsDb(pcm, sampleRate);
  const threshold = silenceThresholdDb(levels);
  if (threshold === null || levels.length === 0) {
    return { durationSec, speechStartSec: null, speechEndSec: null, blanks: [] };
  }
  const win = Math.max(1, Math.round(sampleRate * WINDOW_SEC)) / sampleRate;
  let first = -1;
  let last = -1;
  for (let w = 0; w < levels.length; w++) {
    if (levels[w] >= threshold) {
      if (first < 0) first = w;
      last = w;
    }
  }
  if (first < 0) {
    return { durationSec, speechStartSec: null, speechEndSec: null, blanks: [] };
  }
  const blanks: TimeRange[] = [];
  let runStart = -1;
  for (let w = first; w <= last; w++) {
    const silent = levels[w] < threshold;
    if (silent && runStart < 0) runStart = w;
    if (!silent && runStart >= 0) {
      const start = runStart * win;
      const end = w * win;
      if (end - start >= MIN_BLANK_SEC) blanks.push({ start, end });
      runStart = -1;
    }
  }
  return {
    durationSec,
    speechStartSec: first * win,
    speechEndSec: Math.min(durationSec, (last + 1) * win),
    blanks,
  };
}

export interface RetouchPlan {
  mode: RetouchMode;
  /** Morceaux GARDÉS de la vidéo d'origine, dans l'ordre (secondes). */
  segments: TimeRange[];
  /** Blancs raccourcis entre deux phrases (le début et la fin n'y comptent pas). */
  blanksRemoved: number;
  sourceDurationSec: number;
  outputDurationSec: number;
  /** La coupe retire-t-elle quelque chose ? (« speed » change toujours la vidéo.) */
  cutChangesSomething: boolean;
}

/** Ce qu'on coupe, ce qu'on garde, et la durée qui en sort. */
export function planRetouch(analysis: SpeechAnalysis, mode: RetouchMode): RetouchPlan {
  const total = analysis.durationSec;
  const speed = mode === "cut" ? 1 : RETOUCH_SPEED;
  const whole: TimeRange[] = [{ start: 0, end: total }];
  if (mode === "speed" || analysis.speechStartSec === null || analysis.speechEndSec === null) {
    return {
      mode,
      segments: whole,
      blanksRemoved: 0,
      sourceDurationSec: total,
      outputDurationSec: total / speed,
      cutChangesSomething: false,
    };
  }
  const from = Math.max(0, analysis.speechStartSec - LEAD_KEEP_SEC);
  const to = Math.min(total, analysis.speechEndSec + TAIL_KEEP_SEC);
  const half = KEPT_GAP_SEC / 2;
  const segments: TimeRange[] = [];
  let cursor = from;
  for (const b of analysis.blanks) {
    const cutFrom = b.start + half;
    const cutTo = b.end - half;
    if (cutTo - cutFrom <= 0 || cutFrom <= cursor) continue;
    segments.push({ start: cursor, end: cutFrom });
    cursor = cutTo;
  }
  segments.push({ start: cursor, end: to });
  const kept = segments.reduce((s, r) => s + (r.end - r.start), 0);
  const blanksRemoved = segments.length - 1;
  return {
    mode,
    segments,
    blanksRemoved,
    sourceDurationSec: total,
    outputDurationSec: kept / speed,
    // Moins de 0,2 s gagnés : rien qui se voie, la coupe ne vaut pas un fichier.
    cutChangesSomething: total - kept >= 0.2,
  };
}

const num = (s: number) => s.toFixed(3);

/**
 * Le graphe de filtres ffmpeg du plan : chaque morceau gardé est découpé
 * (trim/atrim), les morceaux sont recollés (concat), puis la vidéo est ramenée à
 * 1080 px de large au plus et, s'il le faut, accélérée (setpts + atempo, qui
 * garde la hauteur de la voix). Sorties : [vo] et, avec du son, [ao].
 *
 * `audio` : le flux son à prendre (« 1:a » quand Stream sert le son à part,
 * « 0:a » quand il est dans le fichier), null pour une vidéo muette.
 */
export function retouchFilterGraph(plan: RetouchPlan, audio: string | null): string {
  const speed = plan.mode === "cut" ? 1 : RETOUCH_SPEED;
  const hasAudio = audio !== null;
  const parts: string[] = [];
  const n = plan.segments.length;
  plan.segments.forEach((r, i) => {
    parts.push(`[0:v]trim=start=${num(r.start)}:end=${num(r.end)},setpts=PTS-STARTPTS[v${i}]`);
    if (hasAudio) {
      parts.push(`[${audio}]atrim=start=${num(r.start)}:end=${num(r.end)},asetpts=PTS-STARTPTS[a${i}]`);
    }
  });
  const inputs = plan.segments.map((_, i) => (hasAudio ? `[v${i}][a${i}]` : `[v${i}]`)).join("");
  parts.push(`${inputs}concat=n=${n}:v=1:a=${hasAudio ? 1 : 0}${hasAudio ? "[vc][ac]" : "[vc]"}`);
  const scale = "scale=w='trunc(min(1080,iw)/2)*2':h=-2";
  parts.push(speed === 1 ? `[vc]${scale}[vo]` : `[vc]setpts=PTS/${speed},${scale}[vo]`);
  if (hasAudio) parts.push(speed === 1 ? `[ac]anull[ao]` : `[ac]atempo=${speed}[ao]`);
  return parts.join(";");
}

/**
 * Dans la playlist maîtresse HLS de Cloudflare Stream : la variante la plus
 * nette (1080×1920 d'habitude) et la piste son, que Stream sert À PART
 * (#EXT-X-MEDIA TYPE=AUDIO). Lire la maîtresse telle quelle ferait choisir à
 * ffmpeg un flux vidéo au hasard parmi cinq qualités. URLs absolues.
 */
export function pickHlsSources(
  master: string,
  masterUrl: string,
): { video: string; audio: string | null } | null {
  const lines = master.split(/\r?\n/).map((l) => l.trim());
  const audioGroups = new Map<string, string>();
  for (const l of lines) {
    if (!l.startsWith("#EXT-X-MEDIA:") || !/TYPE=AUDIO/.test(l)) continue;
    const group = /GROUP-ID="([^"]+)"/.exec(l)?.[1];
    const uri = /URI="([^"]+)"/.exec(l)?.[1];
    if (group && uri && (!audioGroups.has(group) || /DEFAULT=YES/.test(l))) {
      audioGroups.set(group, uri);
    }
  }
  let best: { pixels: number; bandwidth: number; uri: string; audio: string | null } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!l.startsWith("#EXT-X-STREAM-INF:")) continue;
    const uri = lines.slice(i + 1).find((x) => x.length > 0 && !x.startsWith("#"));
    if (!uri) continue;
    const res = /RESOLUTION=(\d+)x(\d+)/.exec(l);
    const pixels = res ? Number(res[1]) * Number(res[2]) : 0;
    const bandwidth = Number(/BANDWIDTH=(\d+)/.exec(l)?.[1] ?? 0);
    const group = /AUDIO="([^"]+)"/.exec(l)?.[1];
    const audio = group ? (audioGroups.get(group) ?? null) : null;
    if (!best || pixels > best.pixels || (pixels === best.pixels && bandwidth > best.bandwidth)) {
      best = { pixels, bandwidth, uri, audio };
    }
  }
  if (!best) return null;
  const abs = (u: string) => new URL(u, masterUrl).toString();
  return { video: abs(best.uri), audio: best.audio ? abs(best.audio) : null };
}

/** La retouche « en cours » est-elle perdue (onglet fermé, route coupée) ? */
export function isRetouchStale(startedAt: number, now: number): boolean {
  return now - startedAt > RETOUCH_STALE_MS;
}

/** 62 → « 1:02 » ; 49,6 → « 0:50 ». */
export function formatClock(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Secondes gagnées, arrondies, pour « −21 s ». */
export function secondsSaved(sourceSec: number, outputSec: number): number {
  return Math.max(0, Math.round(sourceSec - outputSec));
}
