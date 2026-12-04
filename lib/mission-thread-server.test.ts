import { describe, expect, it } from "vitest";
// Modules SERVEUR purs (aucun import `_generated`).
import { cleanMissionMessage, MISSION_MESSAGE_MAX, teamFirstName } from "../convex/missionThreadModel";
import { buildCreatorMessageMessage } from "../convex/notificationMessage";
import { missionReplyEmailCopy } from "../convex/emailMessages";

describe("cleanMissionMessage", () => {
  it("nettoie les bords et les retours chariot, garde les lignes", () => {
    expect(cleanMissionMessage("  Ok !\r\nJe la refais.  ")).toBe("Ok !\nJe la refais.");
  });
  it("vide ou trop long : null", () => {
    expect(cleanMissionMessage("   \n ")).toBeNull();
    expect(cleanMissionMessage("x".repeat(MISSION_MESSAGE_MAX))).toHaveLength(MISSION_MESSAGE_MAX);
    expect(cleanMissionMessage("x".repeat(MISSION_MESSAGE_MAX + 1))).toBeNull();
  });
});

describe("teamFirstName", () => {
  it("le prénom seul, jamais rien d'autre", () => {
    expect(teamFirstName("  Antho  Simonet ")).toBe("Antho");
    expect(teamFirstName("")).toBeNull();
    expect(teamFirstName(undefined)).toBeNull();
  });
});

describe("buildCreatorMessageMessage", () => {
  const base = {
    creatorName: "Kelly <Martin>",
    campaignName: "Snytch FR",
    formatName: null,
    hook: "Il dort à 23 h ?",
    day: "05/12",
    text: "Je garde le même texte ?\nEt la même lumière ?",
    appBaseUrl: "https://app.example",
    projectSlug: "snytch",
    creatorId: "c123",
  };
  it("le message EN ENTIER, la mission, et comment répondre", () => {
    const msg = buildCreatorMessageMessage(base);
    expect(msg).toContain("💬 <b>Message d'une créatrice</b>");
    expect(msg).toContain("<b>Kelly &lt;Martin&gt;</b> — Snytch FR");
    expect(msg).toContain("Mission du 05/12 · « Il dort à 23 h ? »");
    expect(msg).toContain("Je garde le même texte ?\nEt la même lumière ?");
    expect(msg).toContain("repondre_mission");
    expect(msg).toContain('href="https://app.example/admin/snytch/assignments?createur=c123"');
  });
  it("mission sans date ni hook", () => {
    const msg = buildCreatorMessageMessage({ ...base, day: null, hook: null });
    expect(msg).toContain("Mission sans date\n");
  });
});

describe("missionReplyEmailCopy", () => {
  it("objet signé du prénom, sinon de l'équipe, dans les quatre langues", () => {
    expect(missionReplyEmailCopy("fr").subject("Antho")).toBe("Antho t'a répondu");
    expect(missionReplyEmailCopy("fr").subject(null)).toBe("L'équipe t'a répondu");
    expect(missionReplyEmailCopy("en").subject(null)).toBe("The team replied to you");
    expect(missionReplyEmailCopy("es").ctaLabel).toBe("Responder");
    expect(missionReplyEmailCopy("pt").intro(null)).toBe("Sobre a sua missão:");
    // Langue inconnue : le français.
    expect(missionReplyEmailCopy("de").ctaLabel).toBe("Répondre");
  });
});
