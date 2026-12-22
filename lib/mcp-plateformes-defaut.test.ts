import { getFunctionName, type FunctionReference } from "convex/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DOMAINE_MISSIONS, ecrireAssignation, simulerAssignation } from "../convex/mcpWritesMissions";
import { memoryDb, type MemoryDoc } from "./convex-memory-db";

/**
 * `assigner_scripts` et `rejouer_script` sans « plateformes ». Le défaut était
 * TikTok seul : des calendriers entiers ont été posés sans leur reel Instagram,
 * et rien dans la réponse ne le signalait (22/12/2026). Le défaut vise les deux ;
 * un compte Instagram qui manque n'empêche pas la mission, mais la réponse le dit.
 *
 * L'appel passe par `DOMAINE_MISSIONS.appeler`, comme depuis Claude : c'est là
 * que le défaut est choisi, pas dans la mutation.
 */

const NOW = Date.parse("2026-12-22T10:00:00Z");
const P = "projects_demo";
const U = "users_admin";
const LIEN = "https://www.tiktok.com/@nina.tests/video/7718123456789012345";

type Handler = { _handler: (ctx: unknown, args: unknown) => Promise<unknown> };
const handler = (f: unknown) => (f as Handler)._handler;
const doc = (_id: string, champs: Record<string, unknown>): MemoryDoc => ({ _id, _creationTime: 1, ...champs });

function monde(): Record<string, MemoryDoc[]> {
  const compte = (id: string, creatorId: string, plateforme: string, handle: string, status = "actif") =>
    doc(`comptes_${id}`, { projectId: P, creatorId, plateforme, handle, status, actif: true });
  const createur = (id: string, name: string) =>
    doc(`creators_${id}`, { projectId: P, name, status: "active", userId: `users_${id}`, bonusPricingId: "pricings_fr", createdAt: 0 });
  const brique = (id: string, kind: string, content: string) =>
    doc(`scriptBricks_${id}`, { projectId: P, campaignId: "scriptCampaigns_c", kind, label: id, content, active: true, mode: "texte", createdAt: 0 });
  const combo = { campaignId: "scriptCampaigns_c", hookBrickId: "scriptBricks_h1", fluxBrickId: "scriptBricks_f", ctaBrickId: "scriptBricks_c" };
  const comboKey = "scriptBricks_h1:scriptBricks_f:scriptBricks_c";
  const publieeLe = Date.parse("2026-12-10T18:00:00Z");
  return {
    users: [doc(U, { role: "superadmin", name: "Admin" })],
    projects: [doc(P, { slug: "demo", name: "Démo", status: "active", payCurrency: "eur" })],
    mcpTokens: [doc("mcpTokens_cle", { userId: U, name: "Claude", writeScopes: ["missions"] })],
    pricings: [doc("pricings_fr", { projectId: P, name: "Barème", status: "active", currency: "eur", createdAt: 0 })],
    creators: [createur("nina", "Nina"), createur("zoe", "Zoé"), createur("lou", "Lou"), createur("max", "Max")],
    comptes: [
      // Instagram avant TikTok dans l'alphabet : l'ordre des cibles ne vient pas des handles.
      compte("nina_ig", "creators_nina", "Instagram", "@a.nina"),
      compte("nina_tt", "creators_nina", "TikTok", "@nina.tests"),
      compte("nina_sc", "creators_nina", "Snapchat", "@nina.snap"),
      compte("zoe_tt", "creators_zoe", "TikTok", "@zoe.tests"),
      compte("lou_tt", "creators_lou", "TikTok", "@lou.tests"),
      compte("lou_ig", "creators_lou", "Instagram", "@lou.reels", "archived"),
      compte("max_sc", "creators_max", "Snapchat", "@max.snap"),
    ],
    scriptCampaigns: [doc("scriptCampaigns_c", { projectId: P, name: "Campagne", status: "active", createdAt: 0 })],
    scriptBricks: [
      brique("h1", "hook", "Premier hook"),
      brique("h2", "hook", "Deuxième hook"),
      brique("f", "flux", "La démo"),
      brique("c", "cta", "Lien en bio"),
    ],
    assignments: [
      doc("assignments_source", {
        projectId: P, creatorId: "creators_nina", status: "published", postDate: publieeLe, dueDate: publieeLe, createdAt: 0,
        scriptCombo: combo, comboKey,
        targets: [{ platform: "TikTok", accountId: "comptes_nina_tt", publicationId: "publications_source", publishedAt: publieeLe, publishedUrl: LIEN }],
      }),
    ],
    assignmentScripts: [],
    publications: [
      doc("publications_source", {
        projectId: P, plateforme: "TikTok", compte: "@nina.tests", datePubli: publieeLe, postUrl: LIEN, hookText: "",
        scriptCombo: { ...combo, comboKey }, assignmentId: "assignments_source",
      }),
    ],
    assetFolders: [], scenarios: [], mcpWriteLog: [],
  };
}

/** La base en mémoire, qui s'écrit : relue à neuf après chaque écriture. */
function base(t: Record<string, MemoryDoc[]>) {
  let n = 0;
  const table = (id: string) => id.slice(0, id.lastIndexOf("_"));
  const place = (id: string) => {
    const nom = Object.keys(t).find((k) => t[k].some((d) => d._id === id)) ?? table(id);
    return { lignes: t[nom], i: t[nom].findIndex((d) => d._id === id) };
  };
  const lecture = () => memoryDb(t, { limit: null }).db as { get(id: string): Promise<MemoryDoc | null>; query(nom: string): unknown };
  return {
    get: (id: string) => lecture().get(id),
    query: (nom: string) => lecture().query(nom),
    normalizeId: (nom: string, id: string) => ((t[nom] ?? []).some((d) => d._id === id) ? id : null),
    insert: async (nom: string, champs: Record<string, unknown>) => {
      const _id = `${nom}_neuf${++n}`;
      (t[nom] ??= []).push({ _id, _creationTime: NOW + n, ...champs });
      return _id;
    },
    patch: async (id: string, champs: Record<string, unknown>) => {
      const { lignes, i } = place(id);
      lignes[i] = { ...lignes[i], ...champs };
    },
  };
}

describe("assigner_scripts / rejouer_script — sans « plateformes », TikTok ET Instagram", () => {
  let t: Record<string, MemoryDoc[]>;

  beforeAll(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });
  afterAll(() => {
    vi.useRealTimers();
  });
  beforeEach(() => {
    t = monde();
  });

  const appeler = async (nom: string, args: Record<string, unknown>) => {
    const ctx = { db: base(t), scheduler: { runAfter: async () => null, runAt: async () => null } };
    const internes: Record<string, unknown> = {
      "mcpWritesMissions:simulerAssignation": simulerAssignation,
      "mcpWritesMissions:ecrireAssignation": ecrireAssignation,
    };
    const lancer = (ref: FunctionReference<"query" | "mutation", "internal">, a: unknown) =>
      handler(internes[getFunctionName(ref)])(ctx, a);
    const r = await DOMAINE_MISSIONS.appeler(
      { runQuery: lancer, runMutation: lancer } as unknown as Parameters<typeof DOMAINE_MISSIONS.appeler>[0],
      nom,
      { jours: ["2026-12-26"], prevenir: false, ...args },
      { userId: U, projectId: P, acces: { kind: "token", id: "mcpTokens_cle" } } as unknown as Parameters<typeof DOMAINE_MISSIONS.appeler>[3],
      "Démo",
    );
    return JSON.parse(r.content.map((c) => ("text" in c ? c.text : "")).join("")) as {
      simulation?: { assignation: { comptes: string[]; sansCompteDisponible?: string[] } };
      parCreatrice?: { createatrice: string; creees: number; comptes?: string[]; sansCompteDisponible?: string[]; refus?: string }[];
    };
  };
  /** Les cibles écrites en base par l'appel, mission par mission. */
  const cibles = () =>
    t.assignments
      .filter((a) => a._id !== "assignments_source")
      .map((a) => (a.targets as { platform: string; accountId: string }[]).map((c) => `${c.platform} ${c.accountId}`));

  it("la mission créée vise les deux comptes, TikTok en premier", async () => {
    const r = await appeler("assigner_scripts", { campagne: "Campagne", createatrices: ["Nina"] });
    expect(r.parCreatrice).toMatchObject([{ creees: 1, comptes: ["@nina.tests (TikTok)", "@a.nina (Instagram)"] }]);
    expect(r.parCreatrice![0]).not.toHaveProperty("sansCompteDisponible");
    expect(cibles()).toEqual([["TikTok comptes_nina_tt", "Instagram comptes_nina_ig"]]);
  });

  it("la simulation montre les deux comptes, et n'écrit rien", async () => {
    const r = await appeler("assigner_scripts", { campagne: "Campagne", createatrices: ["Nina"], simuler: true });
    expect(r.simulation!.assignation.comptes).toEqual(["@nina.tests (TikTok)", "@a.nina (Instagram)"]);
    expect(cibles()).toEqual([]);
  });

  it("rejouer_script prend le même défaut", async () => {
    const r = await appeler("rejouer_script", { lien: LIEN, createatrices: ["Nina"] });
    expect(r.parCreatrice).toMatchObject([{ creees: 1 }]);
    expect(cibles()).toEqual([["TikTok comptes_nina_tt", "Instagram comptes_nina_ig"]]);
  });

  it("Instagram absent ou archivé : la mission part sur TikTok, et la réponse le dit pour chacun", async () => {
    const r = await appeler("assigner_scripts", { campagne: "Campagne", createatrices: ["Zoé", "Lou"] });
    expect(r.parCreatrice).toMatchObject([
      { createatrice: "Zoé", creees: 1, comptes: ["@zoe.tests (TikTok)"], sansCompteDisponible: ["Instagram"] },
      { createatrice: "Lou", creees: 1, comptes: ["@lou.tests (TikTok)"], sansCompteDisponible: ["Instagram"] },
    ]);
    expect(cibles()).toEqual([["TikTok comptes_zoe_tt"], ["TikTok comptes_lou_tt"]]);
  });

  it("ni TikTok ni Instagram : refus, aucune mission", async () => {
    const r = await appeler("assigner_scripts", { campagne: "Campagne", createatrices: ["Max"] });
    expect(r.parCreatrice).toMatchObject([{ creees: 0 }]);
    expect(r.parCreatrice![0].refus).toContain("aucun compte disponible sur TikTok, Instagram");
    expect(cibles()).toEqual([]);
  });

  it("« plateformes » ou « comptes » donnés : eux seuls", async () => {
    await appeler("assigner_scripts", { campagne: "Campagne", createatrices: ["Nina"], plateformes: ["TikTok"] });
    await appeler("assigner_scripts", { campagne: "Campagne", createatrices: ["Nina"], jours: ["2026-12-28"], comptes: ["@nina.snap"] });
    expect(cibles()).toEqual([["TikTok comptes_nina_tt"], ["Snapchat comptes_nina_sc"]]);
  });
});
