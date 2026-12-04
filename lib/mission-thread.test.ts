import { describe, expect, it } from "vitest";
import {
  groupByDay,
  lastTeamMessage,
  quickReplies,
  relativeDay,
  threadTail,
  type ThreadMsg,
} from "./mission-thread";

let n = 0;
const msg = (o: Partial<ThreadMsg>): ThreadMsg => ({
  id: String(++n),
  from: "creator",
  kind: "message",
  text: "x",
  at: 0,
  author: null,
  ...o,
});
const refus = msg({ from: "team", kind: "rejection", author: "Antho" });

describe("quickReplies", () => {
  it("motif d'un refus sans réponse : « Ok, je la refais », « Même texte ? »", () => {
    expect(quickReplies(true, [refus])).toEqual(["redo", "sameText"]);
  });
  it("à refaire, elle a répondu : « Merci ! », « C'est envoyé »", () => {
    expect(quickReplies(true, [refus, msg({})])).toEqual(["thanks", "sent"]);
    expect(quickReplies(true, [refus, msg({}), msg({ from: "team" })])).toEqual(["thanks", "sent"]);
  });
  it("ailleurs, après un message de l'équipe : « Merci ! »", () => {
    expect(quickReplies(false, [msg({}), msg({ from: "team" })])).toEqual(["thanks"]);
  });
  it("fil vide, ou elle a le dernier mot hors refus : rien", () => {
    expect(quickReplies(false, [])).toEqual([]);
    expect(quickReplies(true, [])).toEqual([]);
    expect(quickReplies(false, [msg({ from: "team" }), msg({})])).toEqual([]);
  });
});

describe("threadTail", () => {
  it("le dernier message de l'équipe et ce qu'elle a écrit depuis", () => {
    const a = msg({});
    const t1 = msg({ from: "team" });
    const b = msg({});
    const t2 = msg({ from: "team" });
    const c = msg({});
    expect(threadTail([a, t1, b, t2, c]).map((m) => m.id)).toEqual([t2.id, c.id]);
  });
  it("trois bulles au plus, les plus récentes", () => {
    const t = msg({ from: "team" });
    const r = [msg({}), msg({}), msg({})];
    expect(threadTail([t, ...r]).map((m) => m.id)).toEqual(r.map((m) => m.id));
  });
  it("sans message de l'équipe : ses derniers messages", () => {
    const r = [msg({}), msg({}), msg({}), msg({})];
    expect(threadTail(r)).toEqual(r.slice(1));
  });
});

describe("lastTeamMessage", () => {
  it("le plus récent de l'équipe, ou null", () => {
    const t = msg({ from: "team", author: "Léa" });
    expect(lastTeamMessage([refus, msg({}), t, msg({})])).toBe(t);
    expect(lastTeamMessage([msg({})])).toBeNull();
  });
});

describe("groupByDay", () => {
  it("un groupe par jour local, ouvert à l'heure de son premier message", () => {
    const veille = Date.parse("2026-12-03T17:40:00Z"); // 18:40 à Paris
    const matin = Date.parse("2026-12-04T08:12:00Z");
    const midi = Date.parse("2026-12-04T11:00:00Z");
    const g = groupByDay([{ at: veille }, { at: matin }, { at: midi }], "Europe/Paris");
    expect(g.map((x) => [x.day, x.at, x.messages.length])).toEqual([
      ["2026-12-03", veille, 1],
      ["2026-12-04", matin, 2],
    ]);
  });
  it("le jour se lit dans le fuseau : 23 h 30 à Paris est le 3, pas le 4 UTC", () => {
    const tard = Date.parse("2026-12-03T22:30:00Z"); // 23:30 Paris
    expect(groupByDay([{ at: tard }], "Europe/Paris")[0].day).toBe("2026-12-03");
    expect(groupByDay([{ at: tard }], "Asia/Tokyo")[0].day).toBe("2026-12-04");
  });
});

describe("relativeDay", () => {
  const now = Date.parse("2026-12-04T09:00:00Z");
  it("aujourd'hui, hier, sinon null", () => {
    expect(relativeDay(Date.parse("2026-12-04T06:00:00Z"), now, "Europe/Paris")).toBe("today");
    expect(relativeDay(Date.parse("2026-12-03T17:40:00Z"), now, "Europe/Paris")).toBe("yesterday");
    expect(relativeDay(Date.parse("2026-12-02T17:40:00Z"), now, "Europe/Paris")).toBeNull();
  });
  it("le lendemain d'un changement d'heure, hier reste hier", () => {
    const apres = Date.parse("2026-10-26T09:00:00Z");
    expect(relativeDay(Date.parse("2026-10-25T20:00:00Z"), apres, "Europe/Paris")).toBe("yesterday");
  });
  it("le 1er du mois, hier est le dernier jour du mois d'avant", () => {
    const premier = Date.parse("2026-12-01T09:00:00Z");
    expect(relativeDay(Date.parse("2026-11-30T09:00:00Z"), premier, "Europe/Paris")).toBe("yesterday");
  });
});
