import { describe, expect, it } from "vitest";
import {
  ANALYSIS_SAMPLE_RATE,
  KEPT_GAP_SEC,
  RETOUCH_SPEED,
  RETOUCH_STALE_MS,
  analyseSpeech,
  formatClock,
  isRetouchStale,
  pickHlsSources,
  planRetouch,
  retouchFilterGraph,
  secondsSaved,
} from "../convex/videoRetouchPlan";

const SR = ANALYSIS_SAMPLE_RATE;

/**
 * Un son de synthèse : des passages « voix » (sinus fort) et des silences
 * (souffle très bas), dans l'ordre donné, en secondes. Le souffle compte : un
 * micro de téléphone n'enregistre jamais un zéro numérique.
 */
function synth(parts: Array<["voix" | "blanc", number]>): Int16Array {
  const total = parts.reduce((s, [, d]) => s + Math.round(d * SR), 0);
  const pcm = new Int16Array(total);
  let i = 0;
  let seed = 7;
  for (const [kind, d] of parts) {
    const n = Math.round(d * SR);
    for (let k = 0; k < n; k++, i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const noise = ((seed / 0x7fffffff) * 2 - 1) * 20;
      pcm[i] =
        kind === "voix" ? Math.round(9000 * Math.sin((2 * Math.PI * 220 * i) / SR) + noise) : Math.round(noise);
    }
  }
  return pcm;
}

describe("analyseSpeech — où l'on parle, où l'on se tait", () => {
  it("trouve les blancs ENTRE deux phrases, pas ceux du début et de la fin", () => {
    const pcm = synth([
      ["blanc", 0.8],
      ["voix", 2],
      ["blanc", 1.0],
      ["voix", 2],
      ["blanc", 0.5],
      ["voix", 2],
      ["blanc", 1.2],
    ]);
    const a = analyseSpeech(pcm, SR);
    expect(a.durationSec).toBeCloseTo(9.5, 2);
    expect(a.speechStartSec).toBeCloseTo(0.8, 1);
    expect(a.speechEndSec).toBeCloseTo(8.3, 1);
    expect(a.blanks).toHaveLength(2);
    expect(a.blanks[0].start).toBeCloseTo(2.8, 1);
    expect(a.blanks[0].end).toBeCloseTo(3.8, 1);
    expect(a.blanks[1].end - a.blanks[1].start).toBeCloseTo(0.5, 1);
  });

  it("un souffle de 0,2 s n'est pas un blanc : la phrase respire", () => {
    const a = analyseSpeech(synth([["voix", 1], ["blanc", 0.2], ["voix", 1]]), SR);
    expect(a.blanks).toHaveLength(0);
  });

  it("une vidéo sans écart voix/silence (musique continue) ne se coupe pas", () => {
    const a = analyseSpeech(synth([["voix", 3]]), SR);
    expect(a.speechStartSec).toBeNull();
    expect(a.blanks).toHaveLength(0);
  });
});

describe("planRetouch — ce qu'on garde, la durée qui en sort", () => {
  const pcm = synth([
    ["blanc", 0.8],
    ["voix", 2],
    ["blanc", 1.0],
    ["voix", 2],
    ["blanc", 0.5],
    ["voix", 2],
    ["blanc", 1.2],
  ]);
  const a = analyseSpeech(pcm, SR);

  it("« couper » ramène chaque blanc à 0,12 s et retire le vide des bords", () => {
    const p = planRetouch(a, "cut");
    expect(p.blanksRemoved).toBe(2);
    expect(p.segments).toHaveLength(3);
    expect(p.cutChangesSomething).toBe(true);
    // Gardé : 6 s de voix + 2 blancs de 0,12 s + 0,1 s avant + 0,25 s après.
    expect(p.outputDurationSec).toBeCloseTo(6 + 2 * KEPT_GAP_SEC + 0.1 + 0.25, 1);
    // Chaque coupe laisse exactement KEPT_GAP_SEC du blanc d'origine.
    expect(p.segments[1].start - p.segments[0].end).toBeCloseTo(1.0 - KEPT_GAP_SEC, 1);
  });

  it("« accélérer » garde tout et divise la durée par 1,25", () => {
    const p = planRetouch(a, "speed");
    expect(p.segments).toEqual([{ start: 0, end: a.durationSec }]);
    expect(p.outputDurationSec).toBeCloseTo(a.durationSec / RETOUCH_SPEED, 5);
  });

  it("« les deux » coupe PUIS accélère", () => {
    const cut = planRetouch(a, "cut");
    const both = planRetouch(a, "both");
    expect(both.segments).toEqual(cut.segments);
    expect(both.outputDurationSec).toBeCloseTo(cut.outputDurationSec / RETOUCH_SPEED, 5);
  });

  it("rien à couper : la coupe ne vaut pas un fichier", () => {
    const sans = analyseSpeech(synth([["voix", 1], ["blanc", 0.2], ["voix", 1]]), SR);
    expect(planRetouch(sans, "cut").cutChangesSomething).toBe(false);
    expect(planRetouch(sans, "both").cutChangesSomething).toBe(false);
  });
});

describe("retouchFilterGraph — ce que ffmpeg exécute", () => {
  const a = analyseSpeech(
    synth([["voix", 1], ["blanc", 1], ["voix", 1]]),
    SR,
  );

  it("découpe, recolle, accélère sans changer la hauteur de la voix", () => {
    const g = retouchFilterGraph(planRetouch(a, "both"), "1:a");
    expect(g).toContain("[0:v]trim=start=");
    expect(g).toContain("[1:a]atrim=start=");
    expect(g).toContain("concat=n=2:v=1:a=1[vc][ac]");
    expect(g).toContain("setpts=PTS/1.25");
    expect(g).toContain("[ac]atempo=1.25[ao]");
  });

  it("« couper » seul ne touche pas à la vitesse", () => {
    const g = retouchFilterGraph(planRetouch(a, "cut"), "0:a");
    expect(g).not.toContain("atempo");
    expect(g).not.toContain("PTS/1.25");
    expect(g).toContain("[ac]anull[ao]");
  });

  it("vidéo muette : pas de piste son dans le graphe", () => {
    const g = retouchFilterGraph(planRetouch(a, "speed"), null);
    expect(g).not.toContain(":a]");
    expect(g).toContain("concat=n=1:v=1:a=0[vc]");
  });
});

describe("pickHlsSources — la meilleure qualité de Stream, son à part", () => {
  const master = [
    "#EXTM3U",
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="group_audio",NAME="original",DEFAULT=YES,URI="stream_audio.m3u8"',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",URI="stream_subs.m3u8"',
    '#EXT-X-STREAM-INF:RESOLUTION=720x1280,BANDWIDTH=2016994,AUDIO="group_audio"',
    "stream_720.m3u8",
    '#EXT-X-STREAM-INF:RESOLUTION=1080x1920,BANDWIDTH=4058322,AUDIO="group_audio"',
    "stream_1080.m3u8",
    '#EXT-X-STREAM-INF:RESOLUTION=240x426,BANDWIDTH=529030,AUDIO="group_audio"',
    "stream_240.m3u8",
  ].join("\n");
  const url = "https://videodelivery.net/abc/manifest/video.m3u8";

  it("prend la variante 1080×1920 et la piste son du groupe, en URLs absolues", () => {
    expect(pickHlsSources(master, url)).toEqual({
      video: "https://videodelivery.net/abc/manifest/stream_1080.m3u8",
      audio: "https://videodelivery.net/abc/manifest/stream_audio.m3u8",
    });
  });

  it("son dans la variante (pas de groupe audio) : audio null", () => {
    const simple = "#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1080x1920,BANDWIDTH=1\nv.m3u8\n";
    expect(pickHlsSources(simple, url)).toEqual({
      video: "https://videodelivery.net/abc/manifest/v.m3u8",
      audio: null,
    });
  });

  it("pas une playlist maîtresse : null", () => {
    expect(pickHlsSources("#EXTM3U\n#EXTINF:4,\nseg0.ts\n", url)).toBeNull();
  });
});

describe("affichage et péremption", () => {
  it("formatClock : 70,5 → 1:11 ; 49,6 → 0:50", () => {
    expect(formatClock(70.5)).toBe("1:11");
    expect(formatClock(49.6)).toBe("0:50");
    expect(formatClock(61.84)).toBe("1:02");
  });

  it("secondsSaved arrondit le gain, jamais négatif", () => {
    expect(secondsSaved(70.5, 49.47)).toBe(21);
    expect(secondsSaved(10, 12)).toBe(0);
  });

  it("une retouche « en cours » depuis plus de 6 min est tenue pour perdue", () => {
    expect(isRetouchStale(0, RETOUCH_STALE_MS)).toBe(false);
    expect(isRetouchStale(0, RETOUCH_STALE_MS + 1)).toBe(true);
  });
});
