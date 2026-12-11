/**
 * JOURNAL DU RELEVÉ DE NUIT — règles pures (`convex/nightlyRunRules.ts`) et
 * message de la veille (`buildSyncInterruptedMessage`).
 *
 * Le cas d'origine : la nuit du 4 au 5 décembre 2026, la chaîne s'est arrêtée
 * au milieu des lots Instagram, sans fin de run, donc sans alerte. Ces tests
 * figent ce que la veille doit voir, et ce qu'elle doit taire.
 */
import { describe, it, expect } from "vitest";
import {
  NIGHTLY_STALL_MS,
  chaineArretee,
  comptesDesCibles,
  comptesNonReleves,
  heureParis,
  lotDArret,
  releveDeNuitEnCours,
  type RunJournal,
} from "../convex/nightlyRunRules";
import { buildSyncInterruptedMessage } from "../convex/notificationMessage";

const MIN = 60_000;
// 4 décembre 2026, 23 h 30 Paris (22:30 UTC).
const DEPART = Date.UTC(2026, 11, 4, 22, 30);

function run(partiel: Partial<RunJournal> = {}): RunJournal {
  return {
    startedAt: DEPART,
    lastProgressAt: DEPART,
    lots: [
      {
        plateforme: "TikTok",
        cibles: 25,
        comptes: [{ projectId: "p1", compte: "@a" }],
        debut: DEPART,
        fin: DEPART + 5 * MIN,
        releves: 25,
      },
      {
        plateforme: "Instagram",
        cibles: 25,
        comptes: [
          { projectId: "p1", compte: "@kelly" },
          { projectId: "p2", compte: "@autre-projet" },
        ],
        debut: DEPART + 66 * MIN,
      },
      {
        plateforme: "Instagram",
        cibles: 20,
        comptes: [
          { projectId: "p1", compte: "@kelly" },
          { projectId: "p1", compte: "@elisa" },
        ],
      },
      { plateforme: "Snapchat", cibles: 3, comptes: [{ projectId: "p1", compte: "@snap" }] },
    ],
    ...partiel,
  };
}

describe("chaineArretee — la veille ne crie qu'une fois, et jamais sur une chaîne vivante", () => {
  const muette = run({ lastProgressAt: DEPART + 66 * MIN });

  it("muette depuis plus de 25 min, sans fin : arrêtée", () => {
    expect(chaineArretee(muette, DEPART + 66 * MIN + NIGHTLY_STALL_MS + 1)).toBe(true);
  });

  it("muette depuis 25 min pile : pas encore (un lot vit 10 min au plus)", () => {
    expect(chaineArretee(muette, DEPART + 66 * MIN + NIGHTLY_STALL_MS)).toBe(false);
  });

  it("allée au bout : jamais arrêtée, même des heures plus tard", () => {
    expect(chaineArretee({ ...muette, finishedAt: DEPART + 80 * MIN }, DEPART + 24 * 60 * MIN)).toBe(
      false,
    );
  });

  it("déjà constatée arrêtée : silence (une alerte par run)", () => {
    expect(
      chaineArretee({ ...muette, interruptedAt: DEPART + 100 * MIN }, DEPART + 24 * 60 * MIN),
    ).toBe(false);
  });
});

describe("releveDeNuitEnCours — le relevé rapide attend la fin du nocturne", () => {
  // 5 décembre 2026, 0 h 26 Paris : le dernier lot Instagram démarre.
  const vivant = run({ lastProgressAt: DEPART + 56 * MIN });

  it("le 5/12 à 0 h 35, la partie Instagram tournait : le rapide se tait", () => {
    expect(releveDeNuitEnCours(vivant, DEPART + 65 * MIN)).toBe(true);
  });

  it("signe de vie il y a 25 min pile : encore en cours", () => {
    expect(releveDeNuitEnCours(vivant, DEPART + 56 * MIN + NIGHTLY_STALL_MS)).toBe(true);
  });

  it("muet depuis plus de 25 min : chaîne morte, le rapide reprend", () => {
    expect(releveDeNuitEnCours(vivant, DEPART + 56 * MIN + NIGHTLY_STALL_MS + 1)).toBe(false);
  });

  it("allé au bout, ou constaté arrêté : le rapide reprend aussitôt", () => {
    const now = DEPART + 60 * MIN;
    expect(releveDeNuitEnCours({ ...vivant, finishedAt: now - MIN }, now)).toBe(false);
    expect(releveDeNuitEnCours({ ...vivant, interruptedAt: now - MIN }, now)).toBe(false);
  });

  it("aucun run au journal (base neuve) : rien n'empêche le rapide", () => {
    expect(releveDeNuitEnCours(null, DEPART)).toBe(false);
  });
});

describe("où la chaîne est morte, et ce qu'elle n'a pas relevé", () => {
  it("le lot d'arrêt est le premier lot sans fin — commencé ou non", () => {
    expect(lotDArret(run())).toMatchObject({ index: 1, lot: { plateforme: "Instagram" } });
    const toutFini = run({
      lots: run().lots.map((l) => ({ ...l, debut: DEPART, fin: DEPART + MIN })),
    });
    expect(lotDArret(toutFini)).toBeNull();
  });

  it("comptes non relevés, PAR PROJET : lot en cours + lots jamais lancés, sans doublon", () => {
    const parProjet = comptesNonReleves(run());
    expect(parProjet.get("p1")).toEqual(["@kelly", "@elisa", "@snap"]);
    // Un autre projet ne voit que les siens.
    expect(parProjet.get("p2")).toEqual(["@autre-projet"]);
    // Le compte d'un lot TERMINÉ n'y est pas.
    expect(parProjet.get("p1")).not.toContain("@a");
  });

  it("un compte réparti sur un lot fini et un lot non fini compte comme non relevé", () => {
    const r = run();
    r.lots[0].comptes.push({ projectId: "p1", compte: "@elisa" });
    expect(comptesNonReleves(r).get("p1")).toContain("@elisa");
  });

  it("les comptes d'un lot : un par (projet, @), dans l'ordre", () => {
    expect(
      comptesDesCibles([
        { projectId: "p1", compte: "@kelly" },
        { projectId: "p1", compte: "@kelly" },
        { projectId: "p2", compte: "@kelly" },
        { projectId: "p1", compte: "@elisa" },
      ]),
    ).toEqual([
      { projectId: "p1", compte: "@kelly" },
      { projectId: "p2", compte: "@kelly" },
      { projectId: "p1", compte: "@elisa" },
    ]);
  });
});

describe("buildSyncInterruptedMessage — dit où, quand, et quels comptes", () => {
  it("heure de Paris à la française, hiver comme été", () => {
    expect(heureParis(Date.UTC(2026, 11, 4, 23, 36))).toBe("0 h 36");
    expect(heureParis(Date.UTC(2026, 6, 4, 21, 30))).toBe("23 h 30");
  });

  it("nomme le lot, la plateforme, l'heure et les comptes du projet", () => {
    const msg = buildSyncInterruptedMessage({
      lotIndex: 11,
      lotTotal: 30,
      plateforme: "Instagram",
      arretA: Date.UTC(2026, 11, 4, 23, 36),
      comptes: ["@elisa.test", "@heloise.test"],
      appBaseUrl: "https://app.example",
      projectSlug: "demo",
    });
    expect(msg).toContain("Relevé de vues interrompu");
    expect(msg).toContain("arrêté à 0 h 36, au lot 12 sur 30 (Instagram)");
    expect(msg).toContain("<b>2</b> comptes de ce projet n'ont pas été relevés");
    expect(msg).toContain("• @elisa.test");
    expect(msg).toContain('href="https://app.example/admin/demo/dashboard"');
  });

  it("un seul compte : accord au singulier ; lot inconnu : pas de « au lot »", () => {
    const msg = buildSyncInterruptedMessage({
      lotIndex: null,
      lotTotal: 0,
      plateforme: null,
      arretA: Date.UTC(2026, 11, 4, 23, 36),
      comptes: ["@seul"],
      appBaseUrl: "https://app.example",
      projectSlug: "demo",
    });
    expect(msg).toContain("<b>1</b> compte de ce projet n'a pas été relevé,");
    expect(msg).not.toContain("au lot");
  });

  it("échappe un @ qui porterait du HTML", () => {
    const msg = buildSyncInterruptedMessage({
      lotIndex: 0,
      lotTotal: 1,
      plateforme: "Instagram",
      arretA: DEPART,
      comptes: ["@<b>x</b>"],
      appBaseUrl: "https://app.example",
      projectSlug: "demo",
    });
    expect(msg).not.toContain("@<b>x</b>");
  });
});
