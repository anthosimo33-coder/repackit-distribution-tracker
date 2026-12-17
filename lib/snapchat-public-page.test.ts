import { describe, it, expect } from "vitest";
import {
  fetchSnapchatProfile,
  fetchSnapchatSpotlightStats,
  isSnapchatShortlink,
  parseSnapchatProfilePage,
  parseSnapchatSpotlightPage,
  snapchatProfileUrl,
  snapchatSpotlightId,
} from "../convex/snapchatPublicPage";
import { ID_KELLY, pageRsc, rscVideo } from "./__fixtures__/snapchat-rsc-page";

/**
 * Pages recopiées d'une page RÉELLE relevée le 2026-09-25
 * (`snapchat.com/@f.drl10/spotlight/W7_…`) : compteurs en CHAÎNES, identifiants
 * emballés `{ value }`, `videoMetadata.shareCount` à « 0 » quand
 * `engagementStats.shareCount` en porte 799, et un fil qui porte D'AUTRES
 * Spotlight que celui demandé.
 */
const ID_DRL = "W7_EDlXWTBiXAEEniNoMPwAAYa2pqcm5vbmlsAaChyLxkAaChyHOWAAAAAQ";
const ID_TOKYO = "W7_EDlXWTBiXAEEniNoMPwAAYYnhjeXdhbXdpAZ_IEJF8AZ_IEEf6AAAAAw";

const vm = (uploadDateMs: string, viewCount: string, username: string) => ({
  uploadDateMs,
  viewCount,
  shareCount: "0",
  creator: { personCreator: { username, followerCount: "0" } },
});

const entree = (
  id: string,
  meta: ReturnType<typeof vm>,
  engagement: Record<string, string>,
) => ({
  story: {
    storyId: { value: id },
    snapList: [{ snapIndex: 0, snapId: { value: id } }],
  },
  metadata: { videoMetadata: meta, engagementStats: engagement },
});

const DRL = entree(ID_DRL, vm("1789420663702", "339002", "f.drl10"), {
  viewCount: "339002",
  shareCount: "799",
  commentCount: "468",
  boostCount: "46735",
  recommendCount: "3986",
});
const TOKYO = entree(ID_TOKYO, vm("1785767938042", "126384", "tokyoo2005"), {
  viewCount: "126384",
  shareCount: "203",
  commentCount: "73",
  boostCount: "9080",
  recommendCount: "189",
});

function page(pageProps: unknown): string {
  return (
    `<!DOCTYPE html><html><head><title>Snapchat</title></head><body>` +
    `<script id="__NEXT_DATA__" type="application/json">` +
    JSON.stringify({ props: { pageProps }, page: "/@[username]/spotlight/[snapID]" }) +
    `</script></body></html>`
  );
}

/** La page du Spotlight de @f.drl10 : il est EN TÊTE du fil. */
const PAGE_DRL = page({
  videoMetadata: vm("1789420663702", "339002", "f.drl10"),
  spotlightFeed: { spotlightStories: [DRL, TOKYO] },
  restricted: false,
});

describe("snapchatSpotlightId — l'identifiant dans l'URL", () => {
  it.each([
    [`https://www.snapchat.com/spotlight/${ID_DRL}`, ID_DRL],
    [`https://www.snapchat.com/@f.drl10/spotlight/${ID_DRL}?share_id=MTIz&locale=fr-FR`, ID_DRL],
    [`snapchat.com/spotlight/${ID_DRL}/`, ID_DRL],
    ["https://www.snapchat.com/t/AbCdEf12", null],
    ["https://www.snapchat.com/add/f.drl10", null],
    ["https://www.snapchat.com/@f.drl10", null],
    [`https://snapchat.com.evil.example/spotlight/${ID_DRL}`, null],
    ["", null],
  ])("%s → %s", (url, attendu) => {
    expect(snapchatSpotlightId(url)).toBe(attendu);
  });
});

describe("isSnapchatShortlink", () => {
  it("reconnaît le lien court de partage, rien d'autre", () => {
    expect(isSnapchatShortlink("https://www.snapchat.com/t/AbCdEf12")).toBe(true);
    expect(isSnapchatShortlink("https://snapchat.com/t/AbCdEf12/")).toBe(true);
    expect(isSnapchatShortlink(`https://www.snapchat.com/spotlight/${ID_DRL}`)).toBe(false);
    expect(isSnapchatShortlink("https://www.tiktok.com/t/ZP8cDXdtT/")).toBe(false);
  });
});

describe("parseSnapchatSpotlightPage — le Spotlight demandé, jamais un autre", () => {
  it("lit les compteurs d'engagement : likes = boostCount, partages de engagementStats", () => {
    const r = parseSnapchatSpotlightPage(PAGE_DRL, ID_DRL);
    expect(r).toEqual({
      kind: "stats",
      stats: {
        views: 339_002,
        likes: 46_735,
        comments: 468,
        shares: 799,
        uploadedAt: 1_789_420_663_702,
        creatorHandle: "f.drl10",
      },
    });
  });

  it("retrouve le Spotlight par son id quand il n'est PAS en tête du fil", () => {
    // Même page, fil dans l'autre ordre : lire « le premier » rendrait 339 002.
    const inverse = page({
      videoMetadata: vm("1785767938042", "126384", "tokyoo2005"),
      spotlightFeed: { spotlightStories: [DRL, TOKYO] },
    });
    const r = parseSnapchatSpotlightPage(inverse, ID_TOKYO);
    expect(r.kind).toBe("stats");
    if (r.kind !== "stats") return;
    expect(r.stats.views).toBe(126_384);
    expect(r.stats.likes).toBe(9_080);
    expect(r.stats.creatorHandle).toBe("tokyoo2005");
  });

  it("un id absent de la page → illisible, jamais les compteurs d'un voisin", () => {
    const r = parseSnapchatSpotlightPage(PAGE_DRL, "W7_EDlXWTBiXAEEniNoMPwAAYZZZZZZZZZZZZZZAAAAAQ");
    expect(r.kind).toBe("unreadable");
  });

  it("lien court (id inconnu) : la vidéo principale, appariée au fil par date ET autrice", () => {
    const r = parseSnapchatSpotlightPage(PAGE_DRL, null);
    expect(r.kind).toBe("stats");
    if (r.kind !== "stats") return;
    expect(r.stats.views).toBe(339_002);
    expect(r.stats.likes).toBe(46_735);
  });

  it("lien court sans entrée correspondante : les vues seules, likes inconnus (pas 0)", () => {
    const seule = page({
      videoMetadata: vm("1790000000000", "5120", "kelly.snytch"),
      spotlightFeed: { spotlightStories: [DRL, TOKYO] },
    });
    const r = parseSnapchatSpotlightPage(seule, null);
    expect(r).toMatchObject({ kind: "stats", stats: { views: 5_120, likes: null, comments: null } });
  });

  it("sans payload __NEXT_DATA__ → illisible (c'est ce qui alimente le coupe-circuit)", () => {
    expect(parseSnapchatSpotlightPage("<html><body>captcha</body></html>", ID_DRL)).toMatchObject({
      kind: "unreadable",
    });
  });
});

describe("parseSnapchatSpotlightPage — forme RSC (servie depuis le 02/11/2026)", () => {
  const ATTENDU = {
    kind: "stats",
    stats: {
      views: 12_467,
      likes: 275,
      comments: 3,
      shares: 24,
      uploadedAt: 1_793_458_546_876,
      creatorHandle: "thekellychapter",
    },
  };

  it("recolle les morceaux du flux et lit NOTRE vidéo : likes = likeCount", () => {
    expect(parseSnapchatSpotlightPage(pageRsc({}), ID_KELLY)).toEqual(ATTENDU);
  });

  it("retrouve la vidéo par son id quand le fil passe AVANT elle", () => {
    expect(parseSnapchatSpotlightPage(pageRsc({ filDabord: true }), ID_KELLY)).toEqual(ATTENDU);
  });

  it("lien court (id inconnu) : la vidéo que la page annonce (`videoId`)", () => {
    expect(parseSnapchatSpotlightPage(pageRsc({ filDabord: true }), null)).toEqual(ATTENDU);
  });

  it("un id absent de la page → illisible, jamais les compteurs d'une voisine", () => {
    const r = parseSnapchatSpotlightPage(
      pageRsc({}),
      "W7_EDlXWTBiXAEEniNoMPwAAYZZZZZZZZZZZZZZAAAAAQ",
    );
    expect(r.kind).toBe("unreadable");
  });

  it("0 vue affiché pour un Spotlight aimé : compteur MASQUÉ, pas un zéro", () => {
    const masquee = rscVideo({ id: ID_KELLY, username: "thekellychapter", viewCount: 0, likeCount: 21 });
    const r = parseSnapchatSpotlightPage(pageRsc({ video: masquee }), ID_KELLY);
    expect(r.kind).toBe("hidden");
    if (r.kind !== "hidden") return;
    expect(r.reason).toContain("masque");
    expect(r.reason).toContain("21 j'aime");
    // Ce qu'on sait quand même : moins de 1 000 vues.
    expect(r.viewsBelow).toBe(1000);
  });

  it("page servie SANS la vidéo (Spotlight retiré ou pas public) : masquée, pas illisible", () => {
    const r = parseSnapchatSpotlightPage(pageRsc({ video: null }), ID_KELLY);
    expect(r).toMatchObject({
      kind: "hidden",
      reason: expect.stringContaining("sans la vidéo"),
    });
    // ABSENCE : rien ne dit qu'elle a moins de 1 000 vues — pas de seuil inventé.
    if (r.kind !== "hidden") return;
    expect(r.viewsBelow).toBeUndefined();
  });

  it("lien court suivi jusqu'à la page RSC : l'id relu dans l'URL finale", async () => {
    const r = await fetchSnapchatSpotlightStats(
      "https://snapchat.com/t/1ChMjkFA",
      null,
      (async () =>
        reponse(
          pageRsc({}),
          200,
          `https://www.snapchat.com/@thekellychapter/spotlight/${ID_KELLY}?type=t1&locale=fr_FR`,
        )) as unknown as typeof fetch,
    );
    expect(r).toEqual(ATTENDU);
  });
});

describe("parseSnapchatProfilePage", () => {
  it("abonnés d'un profil public (chaîne → nombre) et photo", () => {
    const r = parseSnapchatProfilePage(
      page({
        userProfile: {
          publicProfileInfo: {
            username: "f.drl10",
            subscriberCount: "146900",
            profilePictureUrl: "https://cf-st.sc-cdn.net/aps/bolt/aHR0cHM6Ly9jZi1zdC5zYy1jZG4ubmV0.png",
          },
        },
      }),
    );
    expect(r).toEqual({
      kind: "profile",
      profile: {
        subscribers: 146_900,
        avatarUrl: "https://cf-st.sc-cdn.net/aps/bolt/aHR0cHM6Ly9jZi1zdC5zYy1jZG4ubmV0.png",
      },
    });
  });

  it("profil privé (pas de publicProfileInfo) : abonnés INCONNUS, pas zéro", () => {
    const r = parseSnapchatProfilePage(page({ userProfile: { userInfo: { username: "x" } } }));
    expect(r).toEqual({ kind: "profile", profile: { subscribers: null, avatarUrl: null } });
  });
});

describe("parseSnapchatProfilePage — forme RSC (servie en décembre 2026)", () => {
  /** Flux coupé au milieu de l'objet, comme en prod. */
  const profilRsc = (profil: Record<string, unknown>) => {
    const flux =
      '0:{"P":null}\n5:["$","$L21",null,{"username":"f.drl10","variant":"public","publicProfile":' +
      JSON.stringify(profil) +
      ',"snapList":[]}]\n';
    const coupe = Math.floor(flux.length / 2);
    return (
      "<html><body><script>(self.__next_f=self.__next_f||[]).push([0])</script>" +
      [flux.slice(0, coupe), flux.slice(coupe)]
        .map((m) => `<script>self.__next_f.push(${JSON.stringify([1, m])})</script>`)
        .join("") +
      "</body></html>"
    );
  };
  const PHOTO = "https://cf-st.sc-cdn.net/aps/bolt/aHR0cHM6Ly9jZi1zdC5zYy1jZG4ubmV0.png";

  it("abonnés (chaîne → nombre) et photo", () => {
    const r = parseSnapchatProfilePage(
      profilRsc({ username: "f.drl10", bio: "{pas} une accolade", profilePictureUrl: PHOTO, subscriberCount: "146900" }),
    );
    expect(r).toEqual({ kind: "profile", profile: { subscribers: 146_900, avatarUrl: PHOTO } });
  });

  it("compteur masqué (« $undefined ») : abonnés INCONNUS, pas zéro — la photo reste", () => {
    const r = parseSnapchatProfilePage(
      profilRsc({ username: "f.drl10", profilePictureUrl: PHOTO, subscriberCount: "$undefined" }),
    );
    expect(r).toEqual({ kind: "profile", profile: { subscribers: null, avatarUrl: PHOTO } });
  });

  it("ni __NEXT_DATA__ ni flux : illisible", () => {
    expect(parseSnapchatProfilePage("<html>Forbidden</html>").kind).toBe("unreadable");
  });
});

describe("snapchatProfileUrl", () => {
  it("l'URL collée prime, sans ses paramètres de partage", () => {
    expect(
      snapchatProfileUrl("@Kelly", "https://www.snapchat.com/add/kelly.snytch?share_id=MTIz&locale=fr-FR"),
    ).toBe("https://www.snapchat.com/add/kelly.snytch");
    expect(snapchatProfileUrl("@Kelly", "https://www.snapchat.com/@kelly.snytch")).toBe(
      "https://www.snapchat.com/add/kelly.snytch",
    );
  });
  it("sans URL exploitable, le handle ; sinon rien", () => {
    expect(snapchatProfileUrl("@kelly.snytch", null)).toBe("https://www.snapchat.com/add/kelly.snytch");
    expect(snapchatProfileUrl("@kelly.snytch", "https://www.instagram.com/kelly/")).toBe(
      "https://www.snapchat.com/add/kelly.snytch",
    );
    expect(snapchatProfileUrl("Kelly Martin", null)).toBeNull();
  });
});

/** Réponse simulée qui porte son URL finale (après redirection). */
function reponse(body: string, status = 200, url = ""): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    url,
    text: async () => body,
  } as unknown as Response;
}

describe("fetchSnapchatSpotlightStats", () => {
  it("demande l'URL SANS ses paramètres de partage", async () => {
    const vus: string[] = [];
    const impl = (async (u: string) => {
      vus.push(u);
      return reponse(PAGE_DRL);
    }) as unknown as typeof fetch;
    const r = await fetchSnapchatSpotlightStats(
      `https://www.snapchat.com/@f.drl10/spotlight/${ID_DRL}?share_id=MTIz&locale=fr-FR`,
      ID_DRL,
      impl,
    );
    expect(r.kind).toBe("stats");
    expect(vus).toEqual([`https://www.snapchat.com/@f.drl10/spotlight/${ID_DRL}`]);
  });

  it("ne se fait PAS passer pour un navigateur (403 de Snapchat depuis le 12/12/2026)", async () => {
    const vus: Record<string, string>[] = [];
    const impl = (async (_u: string, init?: RequestInit) => {
      vus.push(init?.headers as Record<string, string>);
      return reponse(PAGE_DRL);
    }) as unknown as typeof fetch;
    await fetchSnapchatSpotlightStats(`https://www.snapchat.com/spotlight/${ID_DRL}`, ID_DRL, impl);
    await fetchSnapchatProfile("https://www.snapchat.com/add/f.drl10", impl);
    expect(vus).toHaveLength(2);
    for (const h of vus) {
      expect(h["User-Agent"]).toBe("Jarvia-releve/1.0");
      expect(h["User-Agent"]).not.toMatch(/Mozilla|Chrome|Safari/);
    }
  });

  it("404 → « introuvable », distinct d'une page illisible", async () => {
    const r = await fetchSnapchatSpotlightStats(
      `https://www.snapchat.com/spotlight/${ID_DRL}`,
      ID_DRL,
      (async () => reponse("", 404)) as unknown as typeof fetch,
    );
    expect(r).toMatchObject({ kind: "gone" });
  });

  it("429 et coupure réseau → illisibles, avec leur motif", async () => {
    const r429 = await fetchSnapchatSpotlightStats(
      `https://www.snapchat.com/spotlight/${ID_DRL}`,
      ID_DRL,
      (async () => reponse("Too Many Requests", 429)) as unknown as typeof fetch,
    );
    expect(r429).toEqual({ kind: "unreadable", reason: "HTTP 429" });
    const reseau = await fetchSnapchatSpotlightStats(
      `https://www.snapchat.com/spotlight/${ID_DRL}`,
      ID_DRL,
      (async () => {
        throw new TypeError("fetch failed");
      }) as unknown as typeof fetch,
    );
    expect(reseau.kind).toBe("unreadable");
  });

  it("lien court : l'identifiant est relu dans l'URL où il redirige", async () => {
    const r = await fetchSnapchatSpotlightStats(
      "https://www.snapchat.com/t/AbCdEf12",
      null,
      (async () =>
        reponse(PAGE_DRL, 200, `https://www.snapchat.com/@tokyoo2005/spotlight/${ID_TOKYO}`)) as unknown as typeof fetch,
    );
    // L'URL finale désigne TOKYO : ce sont SES compteurs, pas ceux de la vidéo principale.
    expect(r).toMatchObject({ kind: "stats", stats: { views: 126_384, likes: 9_080 } });
  });

  it("n'appelle JAMAIS un autre hôte que snapchat.com", async () => {
    let appels = 0;
    const r = await fetchSnapchatSpotlightStats(
      `https://snapchat.com.evil.example/spotlight/${ID_DRL}`,
      ID_DRL,
      (async () => {
        appels += 1;
        return reponse(PAGE_DRL);
      }) as unknown as typeof fetch,
    );
    expect(appels).toBe(0);
    expect(r.kind).toBe("unreadable");
  });
});

describe("fetchSnapchatProfile", () => {
  it("404 → profil introuvable, pas un blocage", async () => {
    const r = await fetchSnapchatProfile(
      "https://www.snapchat.com/add/zzzz_no_such_user_zzzz_123",
      (async () => reponse("", 404)) as unknown as typeof fetch,
    );
    expect(r).toMatchObject({ kind: "gone" });
  });
});
