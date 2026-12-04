import { afterEach, describe, expect, it, vi } from "vitest";
import {
  INSTAGRAM_RESOLVE_USER_AGENT,
  instagramCanonicalPostUrl,
  isInstagramShareLink,
  resolveInstagramShareLink,
} from "../convex/instagramShareLink";
import { needsLinkResolution, unmatchableUrlReason } from "../convex/postUrlShape";

// Les liens ci-dessous sont des formes RÉELLES : `share/<code>` est ce que
// colle un créateur depuis la feuille de partage de l'app Instagram (3 posts
// Kopycat non mesurés le 04/12/2026), `reel/<code>/?jplx=` est la page où
// Instagram y mène.

describe("isInstagramShareLink — le lien de partage n'a pas le code du post", () => {
  it.each([
    "https://www.instagram.com/share/BAbUSMb6_i",
    "https://www.instagram.com/share/_30XNMujb",
    "https://instagram.com/share/reel/_pBcDeF12/",
    "https://www.instagram.com/share/p/BATuRRJiLN/?utm_source=ig_web",
    "  https://www.instagram.com/share/BAbUSMb6_i  ",
  ])("reconnaît %s", (url) => {
    expect(isInstagramShareLink(url)).toBe(true);
  });

  it.each([
    "https://www.instagram.com/reel/DgdQnVkRC47/",
    "https://www.instagram.com/p/DgdQnVkRC47/",
    "https://www.instagram.com/shanakopycat",
    "https://www.facebook.com/share/r/1AbCdEf/",
    "https://www.tiktok.com/t/ZP8cDXdtT/",
    "https://evil.example/instagram.com/share/BAbUSMb6_i",
    "",
  ])("écarte %s", (url) => {
    expect(isInstagramShareLink(url)).toBe(false);
  });
});

describe("instagramCanonicalPostUrl — n'accepte qu'une page de post Instagram", () => {
  it("garde le code et jette les paramètres de partage", () => {
    expect(
      instagramCanonicalPostUrl("https://www.instagram.com/reel/DgdQnVkRC47/?jplx=cmVpOXUyazNqcm1v"),
    ).toBe("https://www.instagram.com/reel/DgdQnVkRC47/");
  });

  it("ramène /reels/ à /reel/ et garde /p/ pour une publication photo", () => {
    expect(instagramCanonicalPostUrl("https://instagram.com/reels/DgdQnVkRC47")).toBe(
      "https://www.instagram.com/reel/DgdQnVkRC47/",
    );
    expect(instagramCanonicalPostUrl("https://m.instagram.com/p/DgdQnVkRC47/")).toBe(
      "https://www.instagram.com/p/DgdQnVkRC47/",
    );
  });

  it.each([
    // Page de connexion ou d'erreur : Instagram n'a pas rendu le post.
    "https://www.instagram.com/accounts/login/?next=%2Fshare%2FBAbUSMb6_i",
    "https://www.instagram.com/share/BAbUSMb6_i",
    "https://www.instagram.com/",
    // Autre hôte : jamais une URL hors d'Instagram (garde anti-SSRF).
    "https://evil.example/reel/DgdQnVkRC47/",
    "https://instagram.com.evil.example/reel/DgdQnVkRC47/",
    "pas une url",
  ])("refuse %s", (url) => {
    expect(instagramCanonicalPostUrl(url)).toBeNull();
  });
});

describe("resolveInstagramShareLink — suit la redirection, avec un navigateur de téléphone", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubFetch(finalUrl: string) {
    const fetchMock = vi.fn(async () => ({ url: finalUrl, body: null }));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("rend l'URL canonique du reel", async () => {
    const fetchMock = stubFetch("https://www.instagram.com/reel/DgdQnVkRC47/?jplx=cmVp");
    await expect(
      resolveInstagramShareLink("https://www.instagram.com/share/BAbUSMb6_i"),
    ).resolves.toBe("https://www.instagram.com/reel/DgdQnVkRC47/");
    // Sans un navigateur de téléphone, Instagram rend sa page d'erreur au lieu
    // de rediriger (vérifié le 04/12/2026) : l'en-tête fait partie du contrat.
    const init = (fetchMock.mock.calls[0] as unknown[])[1] as RequestInit;
    expect(init.redirect).toBe("follow");
    expect((init.headers as Record<string, string>)["User-Agent"]).toBe(
      INSTAGRAM_RESOLVE_USER_AGENT,
    );
    expect(INSTAGRAM_RESOLVE_USER_AGENT).toMatch(/iPhone/);
  });

  it("rend null quand Instagram s'arrête sur une page qui n'est pas un post", async () => {
    stubFetch("https://www.instagram.com/share/BAbUSMb6_i");
    await expect(
      resolveInstagramShareLink("https://www.instagram.com/share/BAbUSMb6_i"),
    ).resolves.toBeNull();
  });

  it("ne contacte personne pour un lien qui n'est pas un lien de partage", async () => {
    const fetchMock = stubFetch("https://www.instagram.com/reel/DgdQnVkRC47/");
    await expect(
      resolveInstagramShareLink("https://www.instagram.com/reel/DgdQnVkRC47/"),
    ).resolves.toBeNull();
    await expect(resolveInstagramShareLink("http://169.254.169.254/latest")).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rend null sur une panne réseau, sans lever", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("ECONNRESET");
      }),
    );
    await expect(
      resolveInstagramShareLink("https://www.instagram.com/share/BAbUSMb6_i"),
    ).resolves.toBeNull();
  });
});

describe("needsLinkResolution — quels liens la saisie et le relevé doivent résoudre", () => {
  it("lien court TikTok et lien de partage Instagram, chacun sur sa plateforme", () => {
    expect(needsLinkResolution("TikTok", "https://www.tiktok.com/t/ZP8cDXdtT/")).toBe(true);
    expect(needsLinkResolution("Instagram", "https://www.instagram.com/share/BAbUSMb6_i")).toBe(
      true,
    );
  });

  it("rien d'autre", () => {
    expect(needsLinkResolution("Instagram", "https://www.instagram.com/reel/DgdQnVkRC47/")).toBe(
      false,
    );
    expect(needsLinkResolution("TikTok", "https://www.instagram.com/share/BAbUSMb6_i")).toBe(false);
    expect(needsLinkResolution("Instagram", "https://www.tiktok.com/t/ZP8cDXdtT/")).toBe(false);
    expect(needsLinkResolution("Facebook", "https://www.facebook.com/share/r/1AbCdEf/")).toBe(false);
  });
});

describe("unmatchableUrlReason — le lien de partage Instagram dit qu'on va le résoudre", () => {
  it("annonce une nouvelle tentative, comme un lien court TikTok", () => {
    const r = unmatchableUrlReason("https://www.instagram.com/share/BAbUSMb6_i", "Instagram");
    expect(r).toMatch(/partage Instagram non résolu/);
    expect(r).toMatch(/nouvelle tentative/);
  });

  it("un lien Instagram illisible d'une autre forme garde le motif d'origine", () => {
    expect(unmatchableUrlReason("https://www.instagram.com/explore/", "Instagram")).toMatch(
      /non rapprochable pour Instagram/,
    );
  });
});
