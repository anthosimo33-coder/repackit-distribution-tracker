import { describe, expect, it, vi } from "vitest";
import { snapchatCanonicalSpotlightUrl } from "../convex/snapchatPostUrl";
import { resolveSnapchatShortlink, SNAPCHAT_HEADERS } from "../convex/snapchatPublicPage";
import { needsLinkResolution } from "../convex/postUrlShape";
import { shouldRetrySnapchatResolution } from "../convex/snapchatPostUrl";

const ID = "W7_EDlXWTBiXAEEniNoMPwAAYdGt2aXZld3lvAaJ-LjlLAaJ-LiIpAAAAAA";
const FINALE = `https://www.snapchat.com/@compte.test/spotlight/${ID}?invite_id=abc&type=t1&locale=fr_FR&sid=123`;

function reponse(url: string, status = 200): Response {
  const r = new Response("<html></html>", { status });
  Object.defineProperty(r, "url", { value: url });
  return r;
}

describe("snapchatCanonicalSpotlightUrl — l'adresse stable d'un Spotlight", () => {
  it("retire les paramètres de partage et garde le compte", () => {
    expect(snapchatCanonicalSpotlightUrl(FINALE)).toBe(
      `https://www.snapchat.com/@compte.test/spotlight/${ID}`,
    );
  });
  it("accepte un Spotlight sans compte", () => {
    expect(snapchatCanonicalSpotlightUrl(`https://snapchat.com/spotlight/${ID}/`)).toBe(
      `https://www.snapchat.com/spotlight/${ID}`,
    );
  });
  it("refuse un lien court, un profil, un autre hôte", () => {
    expect(snapchatCanonicalSpotlightUrl("https://snapchat.com/t/RrYIpLFc")).toBeNull();
    expect(snapchatCanonicalSpotlightUrl("https://www.snapchat.com/@compte.test")).toBeNull();
    expect(snapchatCanonicalSpotlightUrl(`https://evil.example/spotlight/${ID}`)).toBeNull();
  });
});

describe("resolveSnapchatShortlink — le lien court livre l'identifiant une fois pour toutes", () => {
  it("suit la redirection, sans se faire passer pour un navigateur, et rend l'adresse canonique", async () => {
    const f = vi.fn(async () => reponse(FINALE));
    await expect(
      resolveSnapchatShortlink("https://snapchat.com/t/RrYIpLFc", f as unknown as typeof fetch),
    ).resolves.toBe(`https://www.snapchat.com/@compte.test/spotlight/${ID}`);
    const init = (f.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.headers).toEqual(SNAPCHAT_HEADERS);
    expect(init.redirect).toBe("follow");
  });
  it("garde l'identifiant même si la page du Spotlight répond 404 (vidéo retirée : le relevé le dira)", async () => {
    const f = vi.fn(async () => reponse(FINALE, 404));
    await expect(
      resolveSnapchatShortlink("https://snapchat.com/t/cxiAcrsE", f as unknown as typeof fetch),
    ).resolves.toBe(`https://www.snapchat.com/@compte.test/spotlight/${ID}`);
  });
  it("rend null quand le lien court lui-même est mort (il reste sur /t/)", async () => {
    const f = vi.fn(async () => reponse("https://www.snapchat.com/t/ZiQbF5Cc", 404));
    await expect(
      resolveSnapchatShortlink("https://snapchat.com/t/ZiQbF5Cc", f as unknown as typeof fetch),
    ).resolves.toBeNull();
  });
  it("rend null si la redirection quitte snapchat.com, ou sur une panne réseau", async () => {
    const ailleurs = vi.fn(async () => reponse(`https://evil.example/spotlight/${ID}`));
    await expect(
      resolveSnapchatShortlink("https://snapchat.com/t/abc", ailleurs as unknown as typeof fetch),
    ).resolves.toBeNull();
    const panne = vi.fn(async () => {
      throw new Error("ECONNRESET");
    });
    await expect(
      resolveSnapchatShortlink("https://snapchat.com/t/abc", panne as unknown as typeof fetch),
    ).resolves.toBeNull();
  });
  it("ne contacte rien pour ce qui n'est pas un lien court Snapchat", async () => {
    const f = vi.fn();
    await expect(
      resolveSnapchatShortlink("https://evil.example/t/abc", f as unknown as typeof fetch),
    ).resolves.toBeNull();
    await expect(
      resolveSnapchatShortlink(`https://www.snapchat.com/spotlight/${ID}`, f as unknown as typeof fetch),
    ).resolves.toBeNull();
    expect(f).not.toHaveBeenCalled();
  });
});

describe("needsLinkResolution — le lien court Snapchat est résolu à la saisie", () => {
  it("vrai pour snapchat.com/t/…, faux pour un Spotlight ou une autre plateforme", () => {
    expect(needsLinkResolution("Snapchat", "https://snapchat.com/t/RrYIpLFc")).toBe(true);
    expect(needsLinkResolution("Snapchat", `https://www.snapchat.com/spotlight/${ID}`)).toBe(false);
    expect(needsLinkResolution("TikTok", "https://snapchat.com/t/RrYIpLFc")).toBe(false);
  });
});

describe("shouldRetrySnapchatResolution — le relevé de nuit ne rattrape que les posts récents", () => {
  const now = Date.UTC(2026, 11, 17, 22, 30);
  const jour = 24 * 3600 * 1000;
  it("relance un lien court déclaré il y a moins de 7 jours", () => {
    expect(shouldRetrySnapchatResolution("https://snapchat.com/t/abc", now - 2 * jour, now)).toBe(true);
  });
  it("laisse en paix les anciens (cycles déjà payés) et les liens déjà résolus", () => {
    expect(shouldRetrySnapchatResolution("https://snapchat.com/t/abc", now - 8 * jour, now)).toBe(false);
    expect(
      shouldRetrySnapchatResolution(`https://www.snapchat.com/spotlight/${ID}`, now - jour, now),
    ).toBe(false);
  });
});
