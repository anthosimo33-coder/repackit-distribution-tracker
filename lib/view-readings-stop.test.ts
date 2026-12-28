import { describe, expect, it } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import type { QueryCtx } from "../convex/_generated/server";
import { listActiveApifyPublications, listComptesForProfiles } from "../convex/apifySync";
import { listEarlyCandidates } from "../convex/earlyReadings";
import { basculerReleves, etatDesReleves, OUTIL_REGLER_RELEVES } from "../convex/mcpReleves";
import { OUTILS_DEFAISABLES } from "../convex/mcpDefaire";
import { DOMAINE_PUBLICATIONS } from "../convex/mcpWritesPublications";
import { horsProjetsArretes } from "../convex/syncScope";
import { projetsSansReleves } from "../convex/viewReadingsStop";
import { listActiveYouTubePublications } from "../convex/youtubeSync";
import { memoryDb, type MemoryDoc } from "./convex-memory-db";

/**
 * ARRÊTER LES RELEVÉS d'un projet fermé (`projects.viewReadingsStoppedAt`).
 *
 * Les requêtes RÉELLES qui listent les cibles, rejouées sur une base en
 * mémoire à deux projets : l'un arrêté, l'autre non. Toutes les écritures de
 * relevé partent de ces quatre listes — un projet absent d'elles ne coûte plus
 * rien, ni la nuit, ni au relevé rapide, ni au bouton « Synchroniser ».
 */

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-28T15:00:00Z");
const OUVERT = "projects_ouvert";
const FERME = "projects_ferme";
const PLATEFORMES = ["TikTok", "Instagram", "Snapchat", "Facebook", "YouTube"] as const;

type Handler = { _handler: (ctx: unknown, args: unknown) => Promise<unknown> };
const lire = async <T>(f: unknown, db: unknown, args: unknown) =>
  (await (f as Handler)._handler({ db }, args)) as T[];

/** Une vidéo d'hier par plateforme et un compte Instagram au MÊME pseudo, dans chaque projet. */
function monde(arretesLe?: number) {
  const t: Record<string, MemoryDoc[]> = {
    projects: [
      { _id: OUVERT, _creationTime: 1, slug: "ouvert" },
      { _id: FERME, _creationTime: 2, slug: "ferme", ...(arretesLe !== undefined ? { viewReadingsStoppedAt: arretesLe } : {}) },
    ],
    publications: [],
    comptes: [],
    earlyReadingAttempts: [],
  };
  let n = 10;
  for (const projectId of [OUVERT, FERME]) {
    t.comptes.push({
      _id: `comptes_${projectId}`,
      _creationTime: n++,
      projectId,
      handle: "@demo",
      plateforme: "Instagram",
      url: "https://www.instagram.com/demo",
    });
    for (const plateforme of PLATEFORMES) {
      t.publications.push({
        _id: `publications_${projectId}_${plateforme}`,
        _creationTime: n++,
        projectId,
        plateforme,
        compte: "@demo",
        postUrl: `https://exemple.test/${projectId}/${plateforme}`,
        datePubli: NOW - DAY,
      });
    }
  }
  return memoryDb(t).db;
}

const projetsDe = (l: { projectId: string }[]) => [...new Set(l.map((x) => x.projectId))].sort();
const cutoff = NOW - 90 * DAY;

describe("les cibles d'un relevé, avec un projet arrêté", () => {
  it.each(["TikTok", "Instagram", "Snapchat", "Facebook"] as const)("%s : seul le projet ouvert est relevé", async (plateforme) => {
    // Le témoin : sans le réglage, les deux projets sont bien des cibles.
    expect(projetsDe(await lire(listActiveApifyPublications, monde(), { cutoff, plateforme }))).toEqual([FERME, OUVERT]);
    expect(projetsDe(await lire(listActiveApifyPublications, monde(NOW), { cutoff, plateforme }))).toEqual([OUVERT]);
  });

  it("YouTube : seul le projet ouvert est relevé", async () => {
    expect(projetsDe(await lire(listActiveYouTubePublications, monde(), { cutoff }))).toEqual([FERME, OUVERT]);
    expect(projetsDe(await lire(listActiveYouTubePublications, monde(NOW), { cutoff }))).toEqual([OUVERT]);
  });

  it("le relevé rapide des premières 36 h ne prend plus ses vidéos", async () => {
    const since = NOW - 3 * DAY;
    expect(projetsDe(await lire(listEarlyCandidates, monde(), { since }))).toEqual([FERME, OUVERT]);
    expect(projetsDe(await lire(listEarlyCandidates, monde(NOW), { since }))).toEqual([OUVERT]);
  });

  it("un pseudo partagé : le profil n'est relevé que pour le projet ouvert", async () => {
    const handles = ["@demo"];
    expect(projetsDe(await lire(listComptesForProfiles, monde(), { handles }))).toEqual([FERME, OUVERT]);
    expect(projetsDe(await lire(listComptesForProfiles, monde(NOW), { handles }))).toEqual([OUVERT]);
  });

  it("le bouton « Synchroniser » : rien pour le projet arrêté, tout pour l'autre", async () => {
    const cible = (projectId: string) => ({ cutoff, plateforme: "Instagram", projectId });
    expect(await lire(listActiveApifyPublications, monde(NOW), cible(FERME))).toEqual([]);
    expect(await lire(listActiveYouTubePublications, monde(NOW), { cutoff, projectId: FERME })).toEqual([]);
    expect(await lire(listActiveApifyPublications, monde(NOW), cible(OUVERT))).toHaveLength(1);
  });

  it("projetsSansReleves : tous les arrêtés, ou celui qu'on vise", async () => {
    const ctx = { db: monde(NOW) } as unknown as Pick<QueryCtx, "db">;
    expect([...(await projetsSansReleves(ctx))]).toEqual([FERME]);
    expect([...(await projetsSansReleves(ctx, OUVERT as Id<"projects">))]).toEqual([]);
    expect([...(await projetsSansReleves(ctx, FERME as Id<"projects">))]).toEqual([FERME]);
  });

  it("horsProjetsArretes garde l'ordre", () => {
    const l = [{ projectId: "b" }, { projectId: "a" }, { projectId: "c" }];
    expect(horsProjetsArretes(l, new Set(["a"]))).toEqual([{ projectId: "b" }, { projectId: "c" }]);
  });
});

describe("regler_releves", () => {
  it("arrête à maintenant, rallume en effaçant la date", () => {
    expect(basculerReleves(undefined, false, NOW)).toEqual({ apres: NOW, change: true });
    expect(basculerReleves(NOW - DAY, true, NOW)).toEqual({ apres: undefined, change: true });
  });

  it("redemander le même état ne change rien, et garde la date d'arrêt", () => {
    expect(basculerReleves(NOW - DAY, false, NOW)).toEqual({ apres: NOW - DAY, change: false });
    expect(basculerReleves(undefined, true, NOW)).toEqual({ apres: undefined, change: false });
  });

  it("l'état se lit en clair, au jour de Paris", () => {
    expect(etatDesReleves(undefined)).toBe("en marche");
    expect(etatDesReleves(Date.parse("2026-12-28T23:30:00Z"))).toContain("arrêtés depuis le 2026-12-29");
  });

  it("vit sous l'interrupteur « Publications », au droit du projet, et se défait", () => {
    expect(DOMAINE_PUBLICATIONS.outils).toContain(OUTIL_REGLER_RELEVES);
    expect(DOMAINE_PUBLICATIONS.droits.regler_releves).toBe("project.settings");
    expect(OUTILS_DEFAISABLES.has("regler_releves")).toBe(true);
  });
});
