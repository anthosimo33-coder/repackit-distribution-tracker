import { describe, expect, it } from "vitest";
import {
  buildPublishReminderEmail,
  groupPublishReminders,
  joinPlatforms,
  localHour,
  reminderKindAt,
  type PublishReminderTarget,
} from "../convex/publishReminders";
import { publishDayEmailCopy } from "../convex/emailMessages";

const APP = "https://app.example";

function target(over: Partial<PublishReminderTarget> = {}): PublishReminderTarget {
  return {
    assignmentId: "a1",
    email: "lea@example.com",
    name: "Léa",
    locale: "fr",
    missionLabel: "Il like ses photos",
    missing: ["TikTok", "Instagram"],
    kind: "morning",
    ...over,
  };
}

describe("heure de la créatrice", () => {
  // 04/12/2026 08:00 UTC : 9 h à Paris (heure d'hiver), 3 h à New York.
  const at = Date.UTC(2026, 11, 4, 8, 0);
  it("lit l'heure dans SON fuseau", () => {
    expect(localHour(at, "Europe/Paris")).toBe(9);
    expect(localHour(at, "America/New_York")).toBe(3);
  });
  it("un fuseau inconnu ne déclenche rien", () => {
    expect(localHour(at, "Pas/UnFuseau")).toBeNull();
    expect(reminderKindAt(null)).toBeNull();
  });
  it("9 h = le matin, 20 h = le soir, rien d'autre", () => {
    expect(reminderKindAt(9)).toBe("morning");
    expect(reminderKindAt(20)).toBe("evening");
    expect(reminderKindAt(10)).toBeNull();
    expect(reminderKindAt(19)).toBeNull();
  });
});

describe("un e-mail par créatrice et par moment", () => {
  it("regroupe sans tenir compte de la casse, sépare matin et soir", () => {
    const groups = groupPublishReminders([
      target({ assignmentId: "a1" }),
      target({ assignmentId: "a2", email: "LEA@example.com" }),
      target({ assignmentId: "a3", kind: "evening" }),
      target({ assignmentId: "a4", email: "kelly@example.com" }),
    ]);
    expect(groups.map((g) => [g.kind, g.items.map((t) => t.assignmentId)])).toEqual([
      ["morning", ["a1", "a2"]],
      ["evening", ["a3"]],
      ["morning", ["a4"]],
    ]);
  });
});

describe("contenu", () => {
  const fr = publishDayEmailCopy("fr");
  it("matin, une mission : le nom et les plateformes du jour", () => {
    const [g] = groupPublishReminders([target()]);
    const m = buildPublishReminderEmail(g, fr, APP);
    expect(m.subject).toBe("Aujourd'hui, tu publies « Il like ses photos »");
    expect(m.bodyHtml).toContain(
      "Aujourd'hui tu publies <strong>« Il like ses photos »</strong> sur TikTok et Instagram.",
    );
    expect(m.ctaUrl).toBe(`${APP}/app/assignments/a1`);
  });
  it("soir, il manque Instagram : on nomme le lien qui manque", () => {
    const [g] = groupPublishReminders([target({ kind: "evening", missing: ["Instagram"] })]);
    const m = buildPublishReminderEmail(g, fr, APP);
    expect(m.subject).toBe("Il manque le lien Instagram");
    expect(m.bodyHtml).toContain("le lien Instagram n'est pas encore là");
    expect(m.ctaLabel).toBe("Coller le lien");
  });
  it("soir, deux missions : une liste, et le bouton mène aux missions", () => {
    const [g] = groupPublishReminders([
      target({ kind: "evening", missing: ["Instagram"] }),
      target({ kind: "evening", assignmentId: "a2", missionLabel: null, missing: ["TikTok"] }),
    ]);
    const m = buildPublishReminderEmail(g, fr, APP);
    expect(m.subject).toBe("2 vidéos attendent leur lien");
    expect(m.bodyHtml).toContain("<strong>ta vidéo</strong> — TikTok");
    expect(m.ctaUrl).toBe(`${APP}/app/missions`);
  });
  it("le nom de la mission est échappé", () => {
    const [g] = groupPublishReminders([target({ missionLabel: "<b>x</b>" })]);
    expect(buildPublishReminderEmail(g, fr, APP).bodyHtml).toContain("&lt;b&gt;x&lt;/b&gt;");
  });
  it("dans la langue de la créatrice", () => {
    const [g] = groupPublishReminders([
      target({ locale: "en", kind: "evening", missing: ["Instagram"] }),
    ]);
    const m = buildPublishReminderEmail(g, publishDayEmailCopy("en"), APP);
    expect(m.subject).toBe("The Instagram link is missing");
    // Règle de la langue, pas une table maison : « y » devient « e » devant « I ».
    expect(joinPlatforms(["Instagram", "TikTok"], "es")).toBe("Instagram y TikTok");
    expect(joinPlatforms(["TikTok", "Instagram"], "es")).toBe("TikTok e Instagram");
  });
});
