import { describe, it, expect } from "vitest";
import {
  USAGE_WINDOW_DAYS,
  compareCreatorRows,
  creatorTab,
  missionDay,
  termParts,
  searchKey,
  summarizePricingUsage,
  wholeOrCents,
  type UsageAssignment,
  type UsageCreator,
} from "../convex/pricingUsage";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 15, 12);
const ago = (d: number) => NOW - d * DAY;

const creators: UsageCreator[] = [
  { _id: "c-alix", name: "Alix", status: "active", bonusPricingId: "p-a" },
  { _id: "c-bea", name: "Béa", status: "paused", bonusPricingId: "p-a" },
  { _id: "c-cyd", name: "Cyd", status: "active", bonusPricingId: "p-b" },
  { _id: "c-dom", name: "Dom", status: "churned", bonusPricingId: null },
  { _id: "c-eve", name: "Ève", status: "invited", bonusPricingId: null },
];

function run(assignments: UsageAssignment[], extra: Partial<Parameters<typeof summarizePricingUsage>[0]> = {}) {
  return summarizePricingUsage({
    pricingIds: ["p-a", "p-b", "p-c", "p-d"],
    assignments,
    creators,
    activeChallenges: [],
    now: NOW,
    ...extra,
  });
}
const row = (r: ReturnType<typeof run>, id: string) => r.pricings.find((p) => p.pricingId === id)!;

describe("summarizePricingUsage — usage d'un barème", () => {
  it("en service avec une mission des 30 derniers jours, dormant au-delà, jamais sans mission", () => {
    const r = run([
      { pricingId: "p-a", creatorId: "c-alix", status: "published", day: ago(3) },
      { pricingId: "p-b", creatorId: "c-cyd", status: "published", day: ago(USAGE_WINDOW_DAYS + 5) },
    ]);
    expect(row(r, "p-a").usage).toBe("service");
    expect(row(r, "p-b").usage).toBe("dormant");
    expect(row(r, "p-b").lastMissionAt).toBe(ago(USAGE_WINDOW_DAYS + 5));
    expect(row(r, "p-b").lastCreatorName).toBe("Cyd");
    expect(row(r, "p-c").usage).toBe("jamais");
    expect(row(r, "p-c").lastMissionAt).toBeNull();
  });

  it("une mission à venir garde le barème en service, même datée d'avant la fenêtre", () => {
    const r = run([{ pricingId: "p-b", creatorId: "c-cyd", status: "todo", day: ago(60) }]);
    expect(row(r, "p-b").usage).toBe("service");
    expect(row(r, "p-b").people[0]).toMatchObject({ creatorId: "c-cyd", upcoming: 1, missions30: 0 });
  });

  it("« 30 jours » = le passé seul : une mission à venir n'y compte pas deux fois", () => {
    const r = run([
      { pricingId: "p-a", creatorId: "c-alix", status: "published", day: ago(3) },
      { pricingId: "p-a", creatorId: "c-alix", status: "todo", day: ago(-4) },
      { pricingId: "p-a", creatorId: "c-alix", status: "paid", day: ago(10) },
    ]);
    expect(row(r, "p-a")).toMatchObject({ usage: "service", missions30: 2, upcoming: 1 });
    expect(row(r, "p-a").people[0]).toMatchObject({ creatorId: "c-alix", missions30: 2, upcoming: 1 });
  });

  it("une vidéo en cours datée de demain garde le barème en service et sa créatrice nommée", () => {
    const r = run([{ pricingId: "p-b", creatorId: "c-cyd", status: "video_submitted", day: ago(-2) }]);
    expect(row(r, "p-b").usage).toBe("service");
    expect(row(r, "p-b").people[0]).toMatchObject({
      creatorId: "c-cyd",
      hasMissions: true,
      missions30: 0,
      upcoming: 0,
    });
  });

  it("les missions annulées ne comptent pas", () => {
    const r = run([{ pricingId: "p-c", creatorId: "c-alix", status: "cancelled", day: ago(1) }]);
    expect(row(r, "p-c").usage).toBe("jamais");
    expect(row(r, "p-c").people).toEqual([]);
  });

  it("un défi ouvert garde son barème en service sans aucune mission", () => {
    const r = run([], { activeChallenges: [{ name: "Défi d'hiver", pricingId: "p-d" }] });
    expect(row(r, "p-d").usage).toBe("service");
    expect(row(r, "p-d").challengeName).toBe("Défi d'hiver");
  });
});

describe("summarizePricingUsage — à qui sert un barème", () => {
  it("la fiche nomme le créateur même sans mission ; ses missions s'y ajoutent", () => {
    const r = run([{ pricingId: "p-a", creatorId: "c-alix", status: "published", day: ago(2) }]);
    const a = row(r, "p-a").people;
    expect(a.map((p) => p.creatorId)).toEqual(["c-alix", "c-bea"]);
    expect(a[0]).toMatchObject({ onFiche: true, missions30: 1, upcoming: 0 });
    expect(a[1]).toMatchObject({ onFiche: true, missions30: 0, upcoming: 0, status: "paused" });
  });

  it("des missions sur un autre barème que la fiche le font apparaître, hors fiche", () => {
    const r = run([{ pricingId: "p-c", creatorId: "c-cyd", status: "to_publish", day: ago(0) }]);
    expect(row(r, "p-c").people).toEqual([
      { creatorId: "c-cyd", name: "Cyd", status: "active", onFiche: false, missions30: 1, upcoming: 1, hasMissions: true },
    ]);
  });

  it("une vieille mission hors fiche ne nomme personne", () => {
    const r = run([{ pricingId: "p-c", creatorId: "c-cyd", status: "published", day: ago(90) }]);
    expect(row(r, "p-c").people).toEqual([]);
    expect(row(r, "p-c").lastCreatorName).toBe("Cyd");
  });

  it("un créateur supprimé compte pour l'usage mais n'est jamais nommé", () => {
    const r = run([{ pricingId: "p-c", creatorId: "c-supprime", status: "published", day: ago(1) }]);
    expect(row(r, "p-c").usage).toBe("service");
    expect(row(r, "p-c").missions30).toBe(1);
    expect(row(r, "p-c").people).toEqual([]);
    expect(row(r, "p-c").lastCreatorName).toBeNull();
  });

  it("hors périmètre du lecteur : jamais nommé, ni en pastille, ni en dernier, ni en ligne", () => {
    const r = run([{ pricingId: "p-b", creatorId: "c-cyd", status: "published", day: ago(1) }], {
      inScope: (id) => id !== "c-cyd",
    });
    expect(row(r, "p-b").usage).toBe("service");
    expect(row(r, "p-b").people).toEqual([]);
    expect(row(r, "p-b").lastCreatorName).toBeNull();
    expect(r.creators.map((c) => c.creatorId)).not.toContain("c-cyd");
  });

  it("le plus chargé en premier, puis l'actif avant l'arrêté", () => {
    const r = summarizePricingUsage({
      pricingIds: ["p-a"],
      assignments: [
        { pricingId: "p-a", creatorId: "c-bea", status: "published", day: ago(1) },
        { pricingId: "p-a", creatorId: "c-bea", status: "published", day: ago(2) },
        { pricingId: "p-a", creatorId: "c-alix", status: "published", day: ago(1) },
      ],
      creators,
      activeChallenges: [],
      now: NOW,
    });
    expect(r.pricings[0]!.people.map((p) => p.creatorId)).toEqual(["c-bea", "c-alix"]);
  });
});

describe("summarizePricingUsage — vue Par créateur", () => {
  it("compte les missions de chaque créateur tous barèmes confondus", () => {
    const r = run([
      { pricingId: "p-a", creatorId: "c-alix", status: "published", day: ago(1) },
      { pricingId: null, creatorId: "c-alix", status: "todo", day: ago(-2) },
      { pricingId: "p-a", creatorId: "c-alix", status: "cancelled", day: ago(1) },
    ]);
    // La mission à venir compte dans « à venir », pas dans les 30 derniers jours.
    expect(r.creators.find((c) => c.creatorId === "c-alix")).toMatchObject({
      missions30: 1,
      upcoming: 1,
      bonusPricingId: "p-a",
    });
    expect(r.creators.find((c) => c.creatorId === "c-eve")).toMatchObject({ missions30: 0, upcoming: 0 });
  });

  it("chaque créateur tombe dans un seul onglet", () => {
    expect(creatorTab({ status: "active", bonusPricingId: "p" })).toBe("actifs");
    expect(creatorTab({ status: "onboarding", bonusPricingId: "p" })).toBe("actifs");
    expect(creatorTab({ status: "paused", bonusPricingId: "p" })).toBe("pause");
    expect(creatorTab({ status: "paused", bonusPricingId: null })).toBe("sans");
    expect(creatorTab({ status: "invited", bonusPricingId: null })).toBe("sans");
    expect(creatorTab({ status: "churned", bonusPricingId: "p" })).toBe("arretes");
    expect(creatorTab({ status: "churned", bonusPricingId: null })).toBe("arretes");
  });

  it("trie le plus chargé en haut, puis par nom", () => {
    const base = { status: "active" as const, bonusPricingId: null };
    const rows = [
      { ...base, creatorId: "1", name: "Zoé", missions30: 1, upcoming: 0 },
      { ...base, creatorId: "2", name: "Ana", missions30: 1, upcoming: 0 },
      { ...base, creatorId: "3", name: "Lou", missions30: 9, upcoming: 2 },
    ].sort(compareCreatorRows);
    expect(rows.map((r) => r.name)).toEqual(["Lou", "Ana", "Zoé"]);
  });
});

describe("helpers", () => {
  it("missionDay : la publication prévue, sinon l'échéance", () => {
    expect(missionDay({ postDate: 5, dueDate: 3 })).toBe(5);
    expect(missionDay({ dueDate: 3 })).toBe(3);
  });

  it("searchKey ignore accents, casse et espaces", () => {
    expect(searchKey("  Éloïse   MARTIN ")).toBe("eloise martin");
  });

  it("termParts : le fixe, le CPM, puis le bonus par vidéo sinon les paliers", () => {
    const base = { montantFixe: 0, nbVideosCible: 30, tauxCPM: 0, hasVideoBonus: false, hasTiers: false };
    expect(termParts({ ...base, montantFixe: 300, hasVideoBonus: true, hasTiers: true })).toEqual([
      { kind: "fixe", amount: 300, videos: 30 },
      { kind: "videoBonus" },
    ]);
    expect(termParts({ ...base, montantFixe: 200, tauxCPM: 1 })).toEqual([
      { kind: "fixe", amount: 200, videos: 30 },
      { kind: "cpm", amount: 1 },
    ]);
    expect(termParts({ ...base, tauxCPM: 1, hasTiers: true })).toEqual([
      { kind: "cpm", amount: 1 },
      { kind: "tiers" },
    ]);
    expect(termParts(base)).toEqual([]);
  });

  it("wholeOrCents : rond sans décimales, sinon au centime", () => {
    const whole = (n: number) => `W${n}`;
    const cents = (n: number) => `C${n}`;
    expect(wholeOrCents(300, whole, cents)).toBe("W300");
    expect(wholeOrCents(1.5, whole, cents)).toBe("C1.5");
  });
});
