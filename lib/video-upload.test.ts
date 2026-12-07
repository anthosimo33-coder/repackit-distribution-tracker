import { describe, expect, it } from "vitest";
import { MAX_VIDEO_BYTES, refuseVideoFile } from "./video-upload";
import {
  appareilDe,
  couper,
  poidsFr,
  videoArriveeDepuis,
} from "../convex/videoSendFailureRules";

const MO = 1024 * 1024;

describe("refuseVideoFile — la règle du téléphone, partagée par les trois envois", () => {
  it("laisse partir une vidéo de 400 Mo (refusée avant, 300 Mo max)", () => {
    expect(refuseVideoFile({ type: "video/quicktime", size: 400 * MO })).toBeNull();
  });

  it("laisse partir pile 1 Go, refuse un octet de plus", () => {
    expect(MAX_VIDEO_BYTES).toBe(1024 * MO);
    expect(refuseVideoFile({ type: "video/mp4", size: MAX_VIDEO_BYTES })).toBeNull();
    expect(refuseVideoFile({ type: "video/mp4", size: MAX_VIDEO_BYTES + 1 })).toBe("too_heavy");
  });

  it("refuse un format hors MP4 / MOV / WebM, et un type vide (certaines galeries Android)", () => {
    expect(refuseVideoFile({ type: "video/x-matroska", size: MO })).toBe("format");
    expect(refuseVideoFile({ type: "", size: MO })).toBe("format");
    expect(refuseVideoFile({ type: "video/webm", size: MO })).toBeNull();
  });

  it("le format se juge avant le poids : un .mkv de 2 Go est un problème de format", () => {
    expect(refuseVideoFile({ type: "video/x-matroska", size: 2048 * MO })).toBe("format");
  });
});

describe("appareilDe — l'appareil d'un envoi raté, pour l'équipe", () => {
  it("nomme l'iPhone et le navigateur intégré d'Instagram", () => {
    const ua =
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 356.0.0.0.0";
    expect(appareilDe(ua)).toEqual({ os: "iPhone", appli: "Instagram" });
  });

  it("Safari sur iPhone : l'appareil seul", () => {
    const ua =
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
    expect(appareilDe(ua)).toEqual({ os: "iPhone", appli: null });
  });

  it("Android dans TikTok", () => {
    const ua =
      "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36 musical_ly_2023405030";
    expect(appareilDe(ua)).toEqual({ os: "Android", appli: "TikTok" });
  });

  it("rien de reconnu, ou pas de user-agent : null (pas un appareil inventé)", () => {
    expect(appareilDe("curl/8.0")).toBeNull();
    expect(appareilDe(undefined)).toBeNull();
    expect(appareilDe("")).toBeNull();
  });
});

describe("le reste des règles", () => {
  it("poidsFr parle comme le téléphone (unités décimales)", () => {
    expect(poidsFr(412_000_000)).toBe("412 Mo");
    expect(poidsFr(1_234_000_000)).toBe("1,2 Go");
    expect(poidsFr(10_000)).toBe("1 Mo");
  });

  it("videoArriveeDepuis : la vidéo est arrivée dès qu'elle est en validation", () => {
    expect(videoArriveeDepuis("todo")).toBe(false);
    expect(videoArriveeDepuis("in_progress")).toBe(false);
    expect(videoArriveeDepuis("video_submitted")).toBe(true);
    expect(videoArriveeDepuis("published")).toBe(true);
  });

  it("couper : vide = absent, trop long = coupé avec une ellipse", () => {
    expect(couper("   ", 10)).toBeUndefined();
    expect(couper(undefined, 10)).toBeUndefined();
    expect(couper("abcdefghijkl", 5)).toBe("abcd…");
    expect(couper(" ok ", 5)).toBe("ok");
  });
});
