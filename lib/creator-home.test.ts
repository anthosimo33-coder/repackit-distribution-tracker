import { describe, expect, it } from "vitest";
import { homeDay, homeNext } from "./creator-home";
import { nextCreatorAction, type NextActionRow } from "./creator-next-action";

/**
 * Même forme que la prod (cf creator-next-action.test) : jours prévus à minuit
 * Paris, horloge en milieu de journée, cibles avec ou sans lien.
 */
const NOW = Date.UTC(2026, 8, 18, 12, 37); // jeu. 18/09/2026 14:37 Paris
const parisMidnight = (d: number) => Date.UTC(2026, 8, d - 1, 22, 0); // 09/d 00:00 Paris
let seq = 0;
function row(over: Partial<NextActionRow> & { status: string }): NextActionRow {
  seq += 1;
  return {
    _id: `k97a3x8y2m1q4z6w0n5b7c9e${String(seq).padStart(2, "0")}`,
    dueDate: parisMidnight(25),
    creatorTimezone: "Europe/Paris",
    targets: [{ platform: "TikTok", publishedAt: null }],
    ...over,
  };
}
const online = (at: number) => [{ platform: "TikTok", publishedAt: at }];
const base = { now: NOW, warmupDue: 0, onboardingPending: false };

/** L'accueil tel que l'écran le compose : la carte, puis `homeDay`. */
function accueil(rows: NextActionRow[], over: Partial<typeof base> = {}) {
  const action = nextCreatorAction({ ...base, ...over, rows });
  const heroId = "row" in action ? action.row._id : null;
  return { action, day: homeDay({ ...base, ...over, rows, heroId }) };
}

describe("homeDay — la journée (A1)", () => {
  it("la carte prend la plus pressée ; les lignes donnent le reste du jour, retards d'abord", () => {
    const late = row({ status: "to_publish", postDate: parisMidnight(17) });
    const todayPublish = row({ status: "to_publish", postDate: parisMidnight(18) });
    const todayShoot = row({ status: "todo", postDate: parisMidnight(18) });
    const lateOlder = row({ status: "todo", postDate: parisMidnight(15) });
    const { action, day } = accueil([todayShoot, late, todayPublish, lateOlder]);
    expect(action.kind).toBe("catchup");
    expect("row" in action && action.row._id).toBe(lateOlder._id);
    expect(day.kind).toBe("day");
    if (day.kind !== "day") return;
    // Même jour prévu : l'ordre du serveur (l'alternance des formats) est gardé.
    expect(day.lines.map((l) => l.row._id)).toEqual([late._id, todayShoot._id, todayPublish._id]);
    expect(day.lines.map((l) => l.late)).toEqual([true, false, false]);
  });

  it("une mission d'un autre jour, sans date, en validation ou gérée n'a pas de ligne", () => {
    const today = row({ status: "to_publish", postDate: parisMidnight(18) });
    const tomorrow = row({ status: "todo", postDate: parisMidnight(19) });
    const undated = row({ status: "todo" });
    const review = row({ status: "video_submitted", postDate: parisMidnight(18) });
    const managed = row({ status: "to_publish", postDate: parisMidnight(18), managedByAdmin: true });
    const otherToday = row({ status: "todo", postDate: parisMidnight(18) });
    const { day } = accueil([today, tomorrow, undated, review, managed, otherToday]);
    expect(day.kind === "day" && day.lines.map((l) => l.row._id)).toEqual([otherToday._id]);
  });

  it("une mission à moitié publiée reste dans la journée", () => {
    const half = row({
      status: "to_publish",
      postDate: parisMidnight(18),
      targets: [
        { platform: "TikTok", publishedAt: NOW - 3_600_000 },
        { platform: "Instagram", publishedAt: null },
      ],
    });
    const shoot = row({ status: "todo", postDate: parisMidnight(18) });
    const { action, day } = accueil([half, shoot]);
    expect(action.kind).toBe("publishToday");
    expect(day.kind === "day" && day.lines.map((l) => l.row._id)).toEqual([shoot._id]);
  });

  it("un jour sans rien de prévu garde la carte, même pour une action d'un autre jour", () => {
    const redoLater = row({ status: "video_rejected", postDate: parisMidnight(21) });
    const { action, day } = accueil([redoLater]);
    expect(action.kind).toBe("redo");
    expect(day).toEqual({ kind: "day", lines: [] });
  });
});

describe("homeDay — journée bouclée (A2)", () => {
  it("tout le prévu du jour publié ou envoyé : le compte, et demain", () => {
    const pub1 = row({ status: "published", postDate: parisMidnight(18), targets: online(NOW - 7_200_000) });
    const pub2 = row({ status: "paid", postDate: parisMidnight(18), targets: online(NOW - 3_600_000) });
    const sent = row({ status: "video_submitted", postDate: parisMidnight(18) });
    const redoTomorrow = row({ status: "video_rejected", postDate: parisMidnight(19) });
    const shootSaturday = row({ status: "todo", postDate: parisMidnight(20) });
    const reviewTomorrow = row({ status: "video_submitted", postDate: parisMidnight(19) });
    const { action, day } = accueil([pub1, pub2, sent, redoTomorrow, shootSaturday, reviewTomorrow]);
    // La carte aurait proposé la vidéo à refaire de demain : la journée bouclée passe avant.
    expect(action.kind).toBe("redo");
    expect(day.kind).toBe("done");
    if (day.kind !== "done") return;
    expect(day.published).toBe(2);
    expect(day.sent).toBe(1);
    expect(day.tomorrow.map((r) => r._id)).toEqual([redoTomorrow._id]);
  });

  it("un retard, un lien manquant, un warmup ou l'onboarding : pas bouclée", () => {
    const pub = row({ status: "published", postDate: parisMidnight(18), targets: online(NOW - 60_000) });
    expect(accueil([pub]).day.kind).toBe("done");

    const late = row({ status: "to_publish", postDate: parisMidnight(16) });
    expect(accueil([pub, late]).day.kind).toBe("day");

    const half = row({
      status: "to_publish",
      postDate: parisMidnight(18),
      targets: [
        { platform: "TikTok", publishedAt: NOW - 60_000 },
        { platform: "Instagram", publishedAt: null },
      ],
    });
    expect(accueil([pub, half]).day.kind).toBe("day");

    expect(accueil([pub], { warmupDue: 1 }).day.kind).toBe("day");
    expect(accueil([pub], { onboardingPending: true }).day.kind).toBe("day");
  });

  it("le jour se lit dans le fuseau de la créatrice", () => {
    // 18/09 00:30 à Paris = 17/09 18:30 à New York. Prévue le 17 (Paris) et
    // publiée : pour New York c'est AUJOURD'HUI, journée bouclée ; pour Paris
    // c'est hier, rien n'était prévu aujourd'hui.
    const now = Date.UTC(2026, 8, 17, 22, 30);
    const pub = (tz: string) =>
      row({
        status: "published",
        postDate: parisMidnight(17),
        creatorTimezone: tz,
        targets: online(now - 60_000),
      });
    const ny = homeDay({ ...base, now, heroId: null, rows: [pub("America/New_York")] });
    const paris = homeDay({ ...base, now, heroId: null, rows: [pub("Europe/Paris")] });
    expect(ny.kind).toBe("done");
    expect(paris.kind).toBe("day");
  });
});

describe("homeNext — « Ensuite » sur ordinateur (axe 7)", () => {
  it("les missions après aujourd'hui, dans l'ordre du calendrier, sans celles déjà à l'écran", () => {
    const today = row({ status: "todo", postDate: parisMidnight(18) });
    const sat = row({ status: "video_rejected", postDate: parisMidnight(20) });
    const fri = row({ status: "todo", postDate: parisMidnight(19) });
    const sun = row({ status: "video_submitted", postDate: parisMidnight(21) });
    const shown = row({ status: "to_publish", postDate: parisMidnight(19) });
    const next = homeNext({ rows: [today, sat, sun, fri, shown], now: NOW, exclude: new Set([shown._id]) });
    expect(next.map((r) => r._id)).toEqual([fri._id, sat._id, sun._id]);
  });

  it("jamais : sans date, publiée, abandonnée, gérée par l'équipe ; trois au plus", () => {
    const rows = [
      row({ status: "todo" }),
      row({ status: "published", postDate: parisMidnight(19), targets: online(NOW) }),
      row({ status: "cancelled", postDate: parisMidnight(19) }),
      row({ status: "todo", postDate: parisMidnight(19), managedByAdmin: true }),
    ];
    expect(homeNext({ rows, now: NOW, exclude: new Set() })).toEqual([]);
    const many = [19, 20, 21, 22].map((d) => row({ status: "todo", postDate: parisMidnight(d) }));
    expect(homeNext({ rows: many, now: NOW, exclude: new Set() })).toHaveLength(3);
  });

  it("« après aujourd'hui » se lit dans SON fuseau : à New York, demain Paris peut être après-demain", () => {
    // 18/09 23:30 Paris = 17:30 à New York : le 18 est encore « aujourd'hui » chez elle.
    const late = Date.UTC(2026, 8, 18, 21, 30);
    const r18 = row({ status: "todo", postDate: parisMidnight(18), creatorTimezone: "America/New_York" });
    const r19 = row({ status: "todo", postDate: parisMidnight(19), creatorTimezone: "America/New_York" });
    expect(homeNext({ rows: [r18, r19], now: late, exclude: new Set() }).map((r) => r._id)).toEqual([r19._id]);
  });
});
