import { describe, expect, it } from "vitest";
import { addDays, dayKeyIn, weekStrip, type WeekRow } from "./creator-week";

// Ven. 04/12/2026 14:00 Paris.
const NOW = Date.UTC(2026, 11, 4, 13, 0);
const parisMidnight = (d: number) => Date.UTC(2026, 11, d - 1, 23, 0); // 12/d 00:00 Paris (hiver)
function row(over: Partial<WeekRow> & { status: string }): WeekRow {
  return { creatorTimezone: "Europe/Paris", targets: [{ publishedAt: null }], ...over };
}
const online = (at: number) => [{ publishedAt: at }];

describe("weekStrip — ta semaine (axe 7)", () => {
  it("du lundi au dimanche de la semaine en cours, un état par jour", () => {
    const rows = [
      row({ status: "published", postDate: Date.UTC(2026, 10, 29, 23, 0), targets: online(NOW) }), // lun. 30/11
      row({ status: "published", postDate: parisMidnight(2), targets: online(NOW) }),
      row({ status: "to_publish", postDate: parisMidnight(3) }), // jeu. 3 : pas sorti
      row({ status: "published", postDate: parisMidnight(3), targets: online(NOW) }),
      row({ status: "todo", postDate: parisMidnight(4) }),
      row({ status: "todo", postDate: parisMidnight(5) }),
    ];
    const week = weekStrip(rows, NOW);
    expect(week.map((d) => d.key)).toEqual([
      "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06",
    ]);
    expect(week.map((d) => d.day)).toEqual([30, 1, 2, 3, 4, 5, 6]);
    expect(week.map((d) => d.state)).toEqual(["done", "none", "done", "missed", "today", "planned", "none"]);
    expect(week[3].count).toBe(2);
  });

  it("abandonnée ou gérée par l'équipe : pas comptée", () => {
    const rows = [
      row({ status: "cancelled", postDate: parisMidnight(3) }),
      row({ status: "to_publish", postDate: parisMidnight(2), managedByAdmin: true }),
    ];
    expect(weekStrip(rows, NOW).map((d) => d.state)).toEqual([
      "none", "none", "none", "none", "today", "none", "none",
    ]);
  });

  it("aujourd'hui dans SON fuseau : dimanche soir à New York, la semaine est encore celle du lundi 30", () => {
    // Lun. 07/12 02:00 Paris = dim. 06/12 20:00 à New York.
    const at = Date.UTC(2026, 11, 7, 1, 0);
    const week = weekStrip([row({ status: "todo", postDate: parisMidnight(7), creatorTimezone: "America/New_York" })], at);
    expect(week[0].key).toBe("2026-11-30");
    expect(week[6]).toMatchObject({ key: "2026-12-06", state: "today" });
  });

  it("dayKeyIn / addDays : l'étiquette du jour, sans changement d'heure", () => {
    expect(dayKeyIn(Date.UTC(2026, 2, 28, 23, 30))).toBe("2026-03-29");
    expect(addDays("2026-03-28", 1)).toBe("2026-03-29");
    expect(addDays("2026-12-01", -2)).toBe("2026-11-29");
  });
});
