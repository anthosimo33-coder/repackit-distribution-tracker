import { describe, expect, it } from "vitest";
import { belongsToTodo, creatorStep } from "./creator-mission-step";

describe("creatorStep", () => {
  it("dit l'étape à la créatrice, pas le statut de l'équipe", () => {
    expect(creatorStep("todo")).toBe("shoot");
    expect(creatorStep("in_progress")).toBe("shoot");
    expect(creatorStep("video_submitted")).toBe("review");
    expect(creatorStep("video_rejected")).toBe("redo");
    expect(creatorStep("to_publish")).toBe("publish");
    expect(creatorStep("published")).toBe("published");
    expect(creatorStep("paid")).toBe("paid");
  });

  it("range les statuts legacy à la même étape que leurs successeurs", () => {
    expect(creatorStep("submitted")).toBe("review");
    expect(creatorStep("rejected")).toBe("redo");
    expect(creatorStep("validated")).toBe("publish");
  });

  it("n'a pas d'étape pour une mission abandonnée", () => {
    expect(creatorStep("cancelled")).toBeNull();
  });
});

describe("belongsToTodo", () => {
  it("garde la vidéo envoyée dans À faire, à côté de ce qui reste à faire", () => {
    expect(belongsToTodo("video_submitted")).toBe(true);
    expect(belongsToTodo("todo")).toBe(true);
    expect(belongsToTodo("video_rejected")).toBe(true);
    expect(belongsToTodo("to_publish")).toBe(true);
  });

  it("laisse les vidéos en ligne à Terminées", () => {
    expect(belongsToTodo("published")).toBe(false);
    expect(belongsToTodo("paid")).toBe(false);
    expect(belongsToTodo("cancelled")).toBe(false);
  });
});
