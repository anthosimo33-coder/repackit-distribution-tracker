import { getFunctionName, type FunctionReference } from "convex/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { appelerExperiences, DOMAINE_EXPERIENCES, ecrireExperience, lireExperiences } from "../convex/mcpExperiences";
import { memoryDb, type MemoryDoc } from "./convex-memory-db";

/**
 * Une expérience de hooks vise TikTok ET Instagram par défaut. Deux vidéos par
 * mission, donc deux compteurs de vues : le verdict doit lire toutes les
 * variantes d'un créateur sur la MÊME plateforme. « La première publiée »
 * comparait un reel à un TikTok dès que l'un des deux sortait en retard.
 */

const NOW = Date.parse("2026-12-22T10:00:00Z");
const P = "projects_demo";
const U = "users_admin";

type Handler = { _handler: (ctx: unknown, args: unknown) => Promise<unknown> };
const handler = (f: unknown) => (f as Handler)._handler;
const doc = (_id: string, champs: Record<string, unknown>): MemoryDoc => ({ _id, _creationTime: 1, ...champs });

function monde(): Record<string, MemoryDoc[]> {
  const compte = (id: string, creatorId: string, plateforme: string, handle: string) =>
    doc(`comptes_${id}`, { projectId: P, creatorId, plateforme, handle, status: "actif", actif: true });
  const createur = (id: string, name: string) =>
    doc(`creators_${id}`, { projectId: P, name, status: "active", userId: `users_${id}`, bonusPricingId: "pricings_fr", createdAt: 0 });
  const brique = (id: string, kind: string, content: string) =>
    doc(`scriptBricks_${id}`, { projectId: P, campaignId: "scriptCampaigns_c", kind, label: id, content, active: true, mode: "texte", createdAt: 0 });
  return {
    users: [doc(U, { role: "superadmin", name: "Admin" })],
    projects: [doc(P, { slug: "demo", name: "Démo", status: "active", payCurrency: "eur" })],
    mcpTokens: [doc("mcpTokens_cle", { userId: U, name: "Claude", writeScopes: ["missions"] })],
    pricings: [doc("pricings_fr", { projectId: P, name: "Barème", status: "active", currency: "eur", createdAt: 0 })],
    creators: [createur("nina", "Nina"), createur("zoe", "Zoé"), createur("ines", "Inès")],
    comptes: [
      compte("nina_ig", "creators_nina", "Instagram", "@a.nina"),
      compte("nina_tt", "creators_nina", "TikTok", "@nina.tests"),
      compte("zoe_tt", "creators_zoe", "TikTok", "@zoe.tests"),
      compte("ines_ig", "creators_ines", "Instagram", "@ines.reels"),
    ],
    scriptCampaigns: [doc("scriptCampaigns_c", { projectId: P, name: "Campagne", status: "active", createdAt: 0 })],
    scriptBricks: [
      brique("h1", "hook", "Premier hook"),
      brique("h2", "hook", "Deuxième hook"),
      brique("f", "flux", "La démo"),
      brique("c", "cta", "Lien en bio"),
    ],
    assignments: [], assignmentScripts: [], publications: [], metricSnapshots: [], hookExperiments: [],
    assetFolders: [], scenarios: [], mcpWriteLog: [],
  };
}

/** La base en mémoire, qui s'écrit : relue à neuf après chaque écriture. */
function base(t: Record<string, MemoryDoc[]>) {
  let n = 0;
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
      for (const lignes of Object.values(t)) {
        const i = lignes.findIndex((d) => d._id === id);
        if (i >= 0) lignes[i] = { ...lignes[i], ...champs };
      }
    },
  };
}

type Json = { content: { type: string }[] };
const lireJson = <T>(r: Json) => JSON.parse(r.content.map((c) => ("text" in c ? (c as { text: string }).text : "")).join("")) as T;

describe("lancer_experience / experiences — TikTok ET Instagram, comparés à plateforme égale", () => {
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

  const ctxAction = () => {
    const ctx = { db: base(t), scheduler: { runAfter: async () => null, runAt: async () => null } };
    const internes: Record<string, unknown> = {
      "mcpExperiences:ecrireExperience": ecrireExperience,
      "mcpExperiences:lireExperiences": lireExperiences,
    };
    const lancer = (ref: FunctionReference<"query" | "mutation", "internal">, a: unknown) => handler(internes[getFunctionName(ref)])(ctx, a);
    return { runQuery: lancer, runMutation: lancer } as unknown as Parameters<typeof appelerExperiences>[0];
  };

  type Plan = { createatrice: string; comptes: string[]; sansCompteDisponible?: string[] }[];
  const lancerExperience = async (args: Record<string, unknown>) => {
    const r = await DOMAINE_EXPERIENCES.appeler(
      ctxAction(),
      "lancer_experience",
      { nom: "Duel", campagne: "Campagne", hooks: ["h1", "h2"], jours: ["2026-12-26", "2026-12-28"], ...args },
      { userId: U, projectId: P, acces: { kind: "token", id: "mcpTokens_cle" } } as unknown as Parameters<typeof DOMAINE_EXPERIENCES.appeler>[3],
      "Démo",
    );
    return lireJson<{ plan: Plan }>(r).plan;
  };
  const cibles = () => t.assignments.map((a) => (a.targets as { platform: string; accountId: string }[]).map((c) => `${c.platform} ${c.accountId}`));

  describe("lancer", () => {
    it("sans « plateformes » : chaque mission vise les deux comptes, TikTok en premier", async () => {
      const plan = await lancerExperience({ createatrices: ["Nina"] });
      expect(plan).toMatchObject([{ comptes: ["@nina.tests (TikTok)", "@a.nina (Instagram)"] }]);
      expect(plan[0]).not.toHaveProperty("sansCompteDisponible");
      const deux = ["TikTok comptes_nina_tt", "Instagram comptes_nina_ig"];
      expect(cibles()).toEqual([deux, deux]);
    });

    it("un compte qui manque est dit AVANT de lancer, puis au lancement", async () => {
      const attendu = [
        { createatrice: "Nina" },
        { createatrice: "Zoé", comptes: ["@zoe.tests (TikTok)"], sansCompteDisponible: ["Instagram"] },
        { createatrice: "Inès", comptes: ["@ines.reels (Instagram)"], sansCompteDisponible: ["TikTok"] },
      ];
      const createatrices = ["Nina", "Zoé", "Inès"];
      expect(await lancerExperience({ createatrices, simuler: true })).toMatchObject(attendu);
      expect(t.assignments).toEqual([]);
      expect(await lancerExperience({ createatrices })).toMatchObject(attendu);
      expect(t.assignments).toHaveLength(6);
    });

    it("« plateformes » donné : lui seul, et rien n'est signalé manquant", async () => {
      const plan = await lancerExperience({ createatrices: ["Zoé"], plateformes: ["TikTok"] });
      expect(plan[0]).not.toHaveProperty("sansCompteDisponible");
      expect(cibles()).toEqual([["TikTok comptes_zoe_tt"], ["TikTok comptes_zoe_tt"]]);
    });
  });

  describe("lire", () => {
    /** Une cible : prévue seulement (`null`), ou publiée avec ses vues à J+7. */
    type Cible = [plateforme: string, vues: number | null];
    /** Une expérience h1/h2 : pour chaque créateur, les cibles de sa mission h1 puis h2 (`null` : mission supprimée). */
    const poser = (parCreateur: Record<string, [Cible[] | null, Cible[] | null]>) => {
      const cellules: Record<string, unknown>[] = [];
      for (const [qui, missions] of Object.entries(parCreateur)) {
        for (const [variante, visees] of missions.entries()) {
          const assignmentId = `assignments_${qui}${variante}`;
          cellules.push({ creatorId: `creators_${qui}`, assignmentId, variante, jour: "2026-12-01" });
          if (visees === null) continue;
          const targets = visees.map(([platform, vues]) => {
            if (vues === null) return { platform, accountId: `comptes_${qui}` };
            const publicationId = `publications_${qui}${variante}${platform}`;
            t.publications.push(doc(publicationId, { projectId: P, plateforme: platform, compte: `@${qui}`, datePubli: NOW - 10 * 86_400_000 }));
            t.metricSnapshots.push(
              doc(`metricSnapshots_${qui}${variante}${platform}`, {
                projectId: P, publicationId, capturedAt: NOW - 3 * 86_400_000, daysSincePublication: 7, vues, likes: 0, createdAt: NOW, source: "manual",
              }),
            );
            return { platform, accountId: `comptes_${qui}`, publicationId };
          });
          t.assignments.push(doc(assignmentId, { projectId: P, creatorId: `creators_${qui}`, status: "assigned", dueDate: NOW, createdAt: 0, targets }));
        }
      }
      t.hookExperiments = [
        doc("hookExperiments_x", {
          projectId: P, nom: "Duel", campaignId: "scriptCampaigns_c",
          variantes: [{ hookBrickId: "scriptBricks_h1", label: "h1" }, { hookBrickId: "scriptBricks_h2", label: "h2" }],
          fluxBrickId: "scriptBricks_f", ctaBrickId: "scriptBricks_c", cellules, creePar: U, creeLe: 0, statut: "en_cours",
        }),
      ];
    };
    const lire = async <T>(args: Record<string, unknown>) =>
      lireJson<T>(
        await appelerExperiences(
          ctxAction(), args, { userId: U, projectId: P } as unknown as Parameters<typeof appelerExperiences>[2], "Démo", (f) => f(),
        ),
      );
    const detail = () => lire<{ parCreatrice: Record<string, unknown>[] }>({ experience: "Duel" }).then((r) => r.parCreatrice);
    const compteurs = () =>
      lire<{ experiences: { publiees: number; mesureesJ7: number }[] }>({}).then(({ experiences: [x] }) => [x.publiees, x.mesureesJ7]);

    it("un reel publié avant son TikTok n'est jamais comparé au TikTok de l'autre variante", async () => {
      poser({ nina: [[["TikTok", 1_000], ["Instagram", 50]], [["TikTok", null], ["Instagram", 900_000]]] });
      expect(await detail()).toEqual([
        {
          createatrice: "Nina", plateforme: "TikTok", vuesJ7: { h1: 1_000, h2: null },
          enAttente: "toutes les variantes ne sont pas publiées sur TikTok",
        },
      ]);
      // La liste compte les mêmes vidéos que le détail.
      expect(await compteurs()).toEqual([1, 1]);
    });

    it("l'ordre des comptes d'une mission ne change pas la plateforme lue", async () => {
      poser({ nina: [[["TikTok", 1_000], ["Instagram", 50]], [["Instagram", 80], ["TikTok", 2_000]]] });
      expect(await detail()).toEqual([{ createatrice: "Nina", plateforme: "TikTok", vuesJ7: { h1: 1_000, h2: 2_000 } }]);
    });

    it("TikTok visé par une seule variante : les deux se lisent sur Instagram", async () => {
      poser({ nina: [[["TikTok", 1_000], ["Instagram", 50]], [["Instagram", 80]]] });
      expect(await detail()).toEqual([{ createatrice: "Nina", plateforme: "Instagram", vuesJ7: { h1: 50, h2: 80 } }]);
    });

    it("chacun sur sa plateforme : TikTok seul ou Instagram seul se comparent comme avant", async () => {
      poser({ zoe: [[["TikTok", 300]], [["TikTok", 400]]], ines: [[["Instagram", 10]], [["Instagram", 20]]] });
      expect(await detail()).toEqual([
        { createatrice: "Zoé", plateforme: "TikTok", vuesJ7: { h1: 300, h2: 400 } },
        { createatrice: "Inès", plateforme: "Instagram", vuesJ7: { h1: 10, h2: 20 } },
      ]);
      expect(await compteurs()).toEqual([4, 4]);
    });

    it("aucune plateforme commune : le créateur n'entre pas dans le verdict, et c'est dit", async () => {
      poser({ nina: [[["TikTok", 1_000]], [["Instagram", 80]]] });
      expect(await detail()).toEqual([
        {
          createatrice: "Nina", plateforme: null, vuesJ7: { h1: null, h2: null },
          nonCompare: "ses variantes ne visent aucune plateforme commune",
        },
      ]);
    });

    it("une mission supprimée laisse l'autre lisible, et le créateur en attente", async () => {
      poser({ nina: [null, [["TikTok", 700], ["Instagram", 5]]] });
      expect(await detail()).toMatchObject([
        { plateforme: "TikTok", vuesJ7: { h1: null, h2: 700 }, enAttente: "toutes les variantes ne sont pas publiées sur TikTok" },
      ]);
    });
  });
});
