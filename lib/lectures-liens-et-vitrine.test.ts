import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import type { ProjectQueryCtx } from "../convex/functions";
import { computeDecisionDashboard, computeDecisionsJson } from "../convex/dashboardDecisions";
import { refreshAll } from "../convex/dashboardCache";
import { delierPublicationsDe, remplir, remplirUnLot } from "../convex/publicationLinks";
import { createFromAssignment, createPublication } from "../convex/publications";
import { getShowcaseStats } from "../convex/showcase";
import { postsVuesCore } from "../convex/trackerData";
import { memoryDb, type MemoryDoc } from "./convex-memory-db";

/**
 * FACTURE CONVEX, 3e PASSE (15/12/2026) — trois lectures qui relisaient tout
 * un projet pour quelques lignes. Mesures prod du 15/12, lectures base par jour :
 *   - décisions de l'accueil (`dashboardDecisions.computeDecisionsJson`, chaque
 *     heure) 0,25 Gio : toutes les missions du projet (3,5 Mo sur Snytch) pour
 *     nommer la créatrice d'une centaine de posts ;
 *   - compteurs de la vitrine publique (`showcase.getShowcaseStats`) 0,22 Gio :
 *     toutes les publications de Snytch à chaque visite qui suivait une
 *     écriture ;
 *   - outil MCP `vues` (`mcpTools.lireVuesPosts`) 0,08 Gio : toutes les
 *     missions, même pour une répartition par compte ou par pays.
 *
 * Le lien publication → mission (`publications.assignmentId`) est un
 * raccourci : il n'est cru que s'il se vérifie, sinon la lecture reprend
 * l'ancien chemin. Chaque test affirme la MÊME sortie que ce chemin et le poids
 * lu. Données inventées.
 */

const HEURE = 3_600_000;
const DAY = 24 * HEURE;
const NOW = Date.parse("2026-12-15T13:20:00Z");
const P = "projects_test";
const P2 = "projects_voisin";
const ADMIN = "users_admin";
const SLUG_VITRINE = "projet-test";

let seq = 0;
const doc = (table: string, champs: Record<string, unknown>): MemoryDoc => {
  seq += 1;
  return {
    _id: `${table}_${String(seq).padStart(6, "0")}`,
    _creationTime: NOW - 300 * DAY + seq * 1_000,
    ...champs,
  };
};
const texte = (n: number, graine: string) =>
  `${graine} `.repeat(Math.ceil(n / (graine.length + 1))).slice(0, n);
const poids = (docs: readonly MemoryDoc[]) => docs.reduce((n, d) => n + JSON.stringify(d).length, 0);

const TABLES = [
  "projects", "users", "memberships", "creators", "assignments", "publications",
  "metricSnapshots", "comptes", "formats", "scriptCampaigns", "scriptBricks",
  "accountProfileSnapshots", "earlyReadings", "dashboardCache", "marketGroups", "icps",
];

type Tables = Record<string, MemoryDoc[]>;

function vide(): Tables {
  seq = 0;
  const t: Tables = Object.fromEntries(TABLES.map((n) => [n, []]));
  t.users.push({ _id: ADMIN, _creationTime: 1, role: "superadmin", email: "admin@exemple.test" });
  return t;
}

type Handler = { _handler: (ctx: unknown, args: unknown) => Promise<unknown> };
const handler = (f: unknown) => (f as Handler)._handler;

function contexte(t: Tables) {
  const mem = memoryDb(t, { limit: null });
  const ctx = {
    db: mem.db,
    projectId: P as Id<"projects">,
    userId: ADMIN as Id<"users">,
    storage: { getUrl: async () => null },
  };
  return { mem, ctx: ctx as unknown as ProjectQueryCtx };
}

/**
 * Une base qui ÉCRIT : chaque écriture modifie les tables, et la lecture
 * suivante voit l'état nouveau (une base en mémoire refaite à chaque écriture).
 * Les octets lus s'additionnent d'une base à l'autre.
 */
function ecrivain(t: Tables) {
  let mem = memoryDb(t, { limit: null });
  const lus: Record<string, number> = {};
  const ecrits: { table: string; id: string; champs: Record<string, unknown> }[] = [];
  const planifies: { fonction: string; args: unknown }[] = [];
  const refaire = () => {
    for (const [k, v] of Object.entries(mem.bytesByTable())) lus[k] = (lus[k] ?? 0) + v;
    mem = memoryDb(t, { limit: null });
  };
  const trouver = (id: string) => {
    for (const [table, docs] of Object.entries(t)) {
      const d = docs.find((x) => x._id === id);
      if (d) return { table, d };
    }
    throw new Error(`document introuvable : ${id}`);
  };
  const db = {
    get: (id: string) => (mem.db as { get: (id: string) => Promise<unknown> }).get(id),
    query: (table: string) => (mem.db as { query: (t: string) => unknown }).query(table),
    insert: async (table: string, champs: Record<string, unknown>) => {
      const d = doc(table, champs);
      d._creationTime = NOW + seq;
      t[table].push(d);
      ecrits.push({ table, id: d._id, champs });
      refaire();
      return d._id;
    },
    patch: async (id: string, champs: Record<string, unknown>) => {
      const { table, d } = trouver(id);
      for (const [k, v] of Object.entries(champs)) {
        if (v === undefined) delete d[k];
        else d[k] = v;
      }
      ecrits.push({ table, id, champs });
      refaire();
    },
    delete: async (id: string) => {
      const { table, d } = trouver(id);
      t[table].splice(t[table].indexOf(d), 1);
      refaire();
    },
  };
  const scheduler = {
    runAfter: async (_ms: number, fonction: unknown, args: unknown) => {
      planifies.push({ fonction: getFunctionName(fonction as never), args });
    },
  };
  const ctx = {
    db,
    scheduler,
    projectId: P as Id<"projects">,
    userId: ADMIN as Id<"users">,
    auth: { getUserIdentity: async () => ({ subject: `${ADMIN}|session`, tokenIdentifier: "t", issuer: "i" }) },
  };
  return {
    ctx,
    ecrits,
    planifies,
    lus: () => {
      refaire();
      return { ...lus };
    },
  };
}

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterAll(() => {
  vi.useRealTimers();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

/* ── Le monde : un projet à la forme de Snytch, en petit ─────────────────── */

/**
 * Des créatrices publiées sur TikTok et Instagram, et tous les cas que la
 * lecture par les liens doit rendre à l'identique :
 *   - posts des 48 h, dont un d'une fiche SUPPRIMÉE (nom figé sur la mission)
 *     et un d'une mission au seul champ legacy `publicationId` ;
 *   - des séries d'alarme (cinq posts et plus sous les seuils) ;
 *   - deux recrues à trancher (une à garder, une à arrêter), une tranchée, une
 *     en pause, une trop neuve ;
 *   - beaucoup de missions sans post (à faire, abandonnées), lourdes de
 *     consignes : ce sont elles que l'accueil relisait pour rien ;
 *   - une créatrice qui travaille aussi pour un autre projet.
 */
function monde(): Tables {
  const t = vide();
  const add = (table: string, d: MemoryDoc) => (t[table].push(d), d);
  t.projects.push(
    { _id: P, _creationTime: 1, slug: SLUG_VITRINE, name: "Projet test" },
    { _id: P2, _creationTime: 2, slug: "projet-voisin", name: "Projet voisin" },
  );
  const format = add("formats", doc("formats", { projectId: P, name: "Format parlé · face caméra", type: "short", status: "active" }));
  const fiche = (name: string, status: string, extra: Record<string, unknown> = {}) =>
    add("creators", doc("creators", {
      projectId: P, name, email: `${name.split(" ")[0].toLowerCase()}@exemple.test`, status,
      createdAt: NOW - 120 * DAY, ...extra,
    }));
  const lea = fiche("Léa Fontaine", "active", { trialDecision: { decision: "keep", at: NOW - 40 * DAY } });
  const sofia = fiche("Sofia Martins", "active");
  const jade = fiche("Jade Lefebvre", "onboarding");
  const manon = fiche("Manon Petit", "paused");
  const yasmine = fiche("Yasmine Belkacem", "active");
  const comptesDe = (c: MemoryDoc, slug: string) =>
    ["TikTok", "Instagram"].map((plateforme) =>
      add("comptes", doc("comptes", {
        projectId: P, creatorId: c._id, handle: `@${slug}.${plateforme === "TikTok" ? "tt" : "ig"}_off`,
        plateforme, notes: "", status: "actif", targetCountry: plateforme === "TikTok" ? "FR" : "BE",
      })),
    );
  const comptes = new Map<string, MemoryDoc[]>([
    [lea._id, comptesDe(lea, "lea.fontaine")],
    [sofia._id, comptesDe(sofia, "sofia.martins")],
    [jade._id, comptesDe(jade, "jade.lefebvre")],
    [manon._id, comptesDe(manon, "manon.petit")],
    [yasmine._id, comptesDe(yasmine, "yasmine.belkacem")],
  ]);

  /** Une vidéo publiée : une mission, une publication par plateforme. */
  const video = (
    c: MemoryDoc,
    ilYa: number,
    vues: [number, number],
    opts: { legacy?: boolean; formatId?: string; projectId?: string; nomFige?: string; mesuree?: boolean } = {},
  ) => {
    const projectId = opts.projectId ?? P;
    const publishedAt = Math.round(NOW - ilYa + 417);
    // Une mission legacy (d'avant les cibles) ne publiait que sur UN compte.
    const cs = (comptes.get(c._id) ?? [
      { _id: "comptes_supprime", handle: "@chloe.bernard.tt_off", plateforme: "TikTok" },
    ]).slice(0, opts.legacy ? 1 : 2);
    const pubs = cs.map((compte, k) =>
      add("publications", doc("publications", {
        projectId, compte: compte.handle, plateforme: compte.plateforme, datePubli: publishedAt,
        postUrl: `https://exemple.test/${String(compte.handle).slice(1)}/video/7${seq}0${k}`,
        hookText: "", notes: texte(120, "Note de suivi"), carouselId: `S${seq}`,
        ...(opts.mesuree === false ? {} : {
          vuesLatest: vues[k], likesLatest: Math.round(vues[k] * 0.031), savesLatest: Math.round(vues[k] / 211),
          latestSnapshotAt: Math.min(NOW - HEURE, publishedAt + DAY),
        }),
      })),
    );
    add("assignments", doc("assignments", {
      projectId, creatorId: c._id, status: "published", createdAt: publishedAt - 4 * DAY,
      dueDate: publishedAt, postDate: publishedAt - DAY, publishedAt,
      ...(opts.nomFige ? { creatorNameSnapshot: opts.nomFige } : {}),
      ...(opts.formatId ? { formatId: opts.formatId } : {}),
      instructions: texte(380, "Filme en extérieur, le hook dans les deux premières secondes"),
      modelVideos: [{ id: `mv${seq}`, url: "https://exemple.test/modele/1", addedAt: NOW - 9 * DAY }],
      rateSnapshot: { basePerPost: 0 },
      publicationId: pubs[0]._id,
      ...(opts.legacy ? {} : {
        targets: pubs.map((p, k) => ({
          platform: p.plateforme, accountId: cs[k]._id, publicationId: p._id, publishedAt,
          publishedUrl: p.postUrl,
        })),
      }),
    }));
    return pubs;
  };

  // Léa (tranchée) : deux posts des dernières 48 h, et un de sa mission legacy.
  video(lea, 5 * HEURE, [2_310, 640]);
  video(lea, 30 * HEURE, [18_420, 3_115], { formatId: format._id });
  video(lea, 10 * HEURE, [912, 0], { legacy: true });
  for (let n = 0; n < 6; n++) video(lea, (3 + n * 2.5) * DAY, [21_000 + n * 917, 4_000]);
  // Sofia (en test) : dix vidéos, une publication à 12 480 vues → à garder.
  for (let n = 0; n < 11; n++) video(sofia, (60 - n * 4.5) * DAY, [n === 6 ? 12_480 : 1_407 + n * 31, 803]);
  // Jade (en test) : dix vidéos sous 2 000, la 10e il y a neuf jours → à arrêter.
  for (let n = 0; n < 10; n++) video(jade, (45 - n * 4) * DAY, [1_118 + n * 47, 512 + n * 9]);
  // Manon (en pause) : une série sous les seuils → alarme, à son nom.
  for (let n = 0; n < 7; n++) video(manon, (1.5 + n) * DAY, [1_480 + n * 13, 2_210]);
  // Yasmine (en test) : trois vidéos, rien à trancher encore.
  for (let n = 0; n < 3; n++) video(yasmine, (6 + n) * DAY, [4_870, 1_204]);
  // Une fiche SUPPRIMÉE : son post récent garde le nom figé sur la mission.
  video({ _id: "creators_supprimee", _creationTime: 1 }, 20 * HEURE, [7_604, 0], { nomFige: "Chloé Bernard" });
  // Un post jamais relevé, publié il y a 3 h.
  video(sofia, 3 * HEURE, [0, 0], { mesuree: false });
  // Sofia travaille aussi pour l'autre projet.
  for (let n = 0; n < 3; n++) video(sofia, (8 + n) * DAY, [31_500, 0], { projectId: P2 });
  // Un brouillon saisi à la main, sans mission ni lien.
  add("publications", doc("publications", {
    projectId: P, compte: "@studio.interne", plateforme: "TikTok", datePubli: NOW - 2 * DAY,
    hookText: "Brouillon interne", notes: "", carouselId: "C042",
  }));
  // Le gros des missions : à faire ou abandonnées, sans post, lourdes de
  // consignes — surtout chez les anciennes, comme en vrai (les recrues en test
  // n'en ont que quelques-unes).
  for (const [c, combien] of [[lea, 30], [manon, 24], [sofia, 3], [jade, 3], [yasmine, 2]] as const) {
    for (let n = 0; n < combien; n++) {
      add("assignments", doc("assignments", {
        projectId: P, creatorId: c._id, status: n % 4 === 0 ? "cancelled" : "todo",
        createdAt: NOW - (20 - n) * DAY, dueDate: NOW + n * DAY, postDate: NOW + (n - 1) * DAY,
        instructions: texte(520, "Consigne détaillée pour la créatrice"),
        modelVideos: [1, 2, 3].map((k) => ({ id: `mv${seq}${k}`, url: `https://exemple.test/modele/${k}`, note: texte(90, "Reprendre le rythme"), addedAt: NOW - 3 * DAY })),
        scriptHook: texte(110, "Quand il dit qu'il est au sport mais"),
        rateSnapshot: { basePerPost: 0 },
        targets: (comptes.get(c._id) ?? []).map((cp) => ({ platform: cp.plateforme, accountId: cp._id })),
      }));
    }
  }
  return t;
}

/** Les liens tels que la tâche de remplissage les pose (passages jusqu'au vide). */
async function remplirTout(t: Tables, lot?: number): Promise<number> {
  const w = ecrivain(t);
  let passages = 0;
  for (;;) {
    const n = await remplirUnLot(w.ctx as never, lot);
    if (n === 0) return passages;
    passages += 1;
  }
}

/** Le propriétaire de chaque publication, calculé ici sans le code testé. */
function proprietaires(t: Tables): Map<string, string> {
  const out = new Map<string, string>();
  const missions = [...t.assignments].sort((a, b) => a._creationTime - b._creationTime);
  for (const a of missions) {
    const ids = [a.publicationId, ...((a.targets as { publicationId?: string }[] | undefined) ?? []).map((x) => x.publicationId)];
    for (const id of ids) if (typeof id === "string") out.set(id, a._id);
  }
  return out;
}

/**
 * Les missions que les liens désignent pour les posts que l'accueil nomme :
 * ceux des 48 h, et le dernier post « relevé » (12 h et plus) de chaque compte.
 */
function missionsDesPostsNommes(t: Tables): MemoryDoc[] {
  const publiees = t.publications.filter((p) => p.projectId === P && typeof p.postUrl === "string");
  const ids = new Set<string>();
  for (const p of publiees) if (NOW - (p.datePubli as number) <= 48 * HEURE) ids.add(p.assignmentId as string);
  const tetes = new Set<string>();
  for (const p of [...publiees].sort((a, b) => (b.datePubli as number) - (a.datePubli as number))) {
    if (NOW - (p.datePubli as number) < 12 * HEURE || tetes.has(p.compte as string)) continue;
    tetes.add(p.compte as string);
    ids.add(p.assignmentId as string);
  }
  return t.assignments.filter((a) => ids.has(a._id));
}

/* ── Décisions de l'accueil ──────────────────────────────────────────────── */

describe("décisions de l'accueil : les créatrices nommées par le lien de chaque post", () => {
  it("le monde n'est pas vide : noms des 48 h, alarmes nommées, recrues à garder et à arrêter", async () => {
    const t = monde();
    const d = await computeDecisionDashboard(contexte(t).ctx, P as Id<"projects">, NOW);
    expect(d.posts48h.map((p) => p.creatorName)).toEqual([
      "Sofia Martins", "Sofia Martins", "Léa Fontaine", "Léa Fontaine", "Léa Fontaine",
      "Chloé Bernard", "Léa Fontaine", "Léa Fontaine", "Manon Petit", "Manon Petit",
    ]);
    expect(d.alarms.map((a) => [a.compte, a.creatorName, a.streak])).toEqual([
      ["@manon.petit.tt_off", "Manon Petit", 7],
      ["@manon.petit.ig_off", "Manon Petit", 7],
      ["@jade.lefebvre.tt_off", "Jade Lefebvre", 8],
      ["@jade.lefebvre.ig_off", "Jade Lefebvre", 8],
      ["@sofia.martins.ig_off", "Sofia Martins", 8],
    ]);
    expect(d.recruits.map((r) => [r.creatorName, r.proposed, r.videos])).toEqual([
      ["Sofia Martins", "keep", 10], ["Jade Lefebvre", "stop", 10],
    ]);
  });

  it("même écran par les liens que par toutes les missions", async () => {
    const t = monde();
    const avant = await computeDecisionDashboard(contexte(t).ctx, P as Id<"projects">, NOW);
    await remplirTout(t);
    expect(await computeDecisionDashboard(contexte(t).ctx, P as Id<"projects">, NOW)).toEqual(avant);
  });

  it("ne lit plus que les missions des posts nommés et celles des recrues en test", async () => {
    const t = monde();
    await remplirTout(t);
    const { mem, ctx } = contexte(t);
    await computeDecisionDashboard(ctx, P as Id<"projects">, NOW);
    const enTest = new Set(
      t.creators.filter((c) => c.trialDecision === undefined && ["invited", "onboarding", "active"].includes(c.status as string)).map((c) => c._id),
    );
    // Une lecture par lien, puis les missions des fiches en test (tous projets : l'index by_creator).
    const parLien = missionsDesPostsNommes(t);
    const desRecrues = t.assignments.filter((a) => enTest.has(a.creatorId as string));
    expect(parLien.length).toBeGreaterThan(5);
    expect(desRecrues.length).toBeGreaterThan(10);
    expect(mem.bytesByTable().assignments).toBe(poids(parLien) + poids(desRecrues));
    // Toutes les missions du projet relues avant ; les deux lectures en pèsent moins de la moitié.
    expect(poids(parLien) + poids(desRecrues)).toBeLessThan(0.5 * poids(t.assignments.filter((a) => a.projectId === P)));
  });

  it("un lien qui ne se vérifie pas : retour à toutes les missions, même écran", async () => {
    const t = monde();
    const avant = await computeDecisionDashboard(contexte(t).ctx, P as Id<"projects">, NOW);
    await remplirTout(t);
    // Le post le plus récent pointe une mission qui ne le cite pas.
    const recent = [...t.publications].filter((p) => p.projectId === P).sort((a, b) => (b.datePubli as number) - (a.datePubli as number))[0];
    const autre = t.assignments.find((a) => a.projectId === P && a._id !== recent.assignmentId && a.status === "published")!;
    recent.assignmentId = autre._id;
    const essayees = missionsDesPostsNommes(t);
    const { mem, ctx } = contexte(t);
    expect(await computeDecisionDashboard(ctx, P as Id<"projects">, NOW)).toEqual(avant);
    // Les liens lus pour rien, puis toutes les missions du projet : le coût d'avant, et la vérification.
    expect(mem.bytesByTable().assignments).toBe(poids(essayees) + poids(t.assignments.filter((a) => a.projectId === P)));
  });

  it("un post récent saisi à la main (lien null) : retour à toutes les missions, sans nom inventé", async () => {
    const t = monde();
    t.publications.push(doc("publications", {
      projectId: P, compte: "@studio.interne", plateforme: "TikTok", datePubli: NOW - 4 * HEURE,
      postUrl: "https://exemple.test/studio.interne/video/7001", hookText: "Post interne", notes: "", carouselId: "C043",
      vuesLatest: 3_204, likesLatest: 98, latestSnapshotAt: NOW - HEURE,
    }));
    const avant = await computeDecisionDashboard(contexte(t).ctx, P as Id<"projects">, NOW);
    await remplirTout(t);
    expect(t.publications.at(-1)!.assignmentId).toBeNull();
    const { mem, ctx } = contexte(t);
    const apres = await computeDecisionDashboard(ctx, P as Id<"projects">, NOW);
    expect(apres).toEqual(avant);
    expect(apres.posts48h.find((p) => p.compte === "@studio.interne")!.creatorName).toBeNull();
    // `null` n'est pas cru : toutes les missions du projet sont relues, aucun lien suivi.
    expect(mem.bytesByTable().assignments).toBe(poids(t.assignments.filter((a) => a.projectId === P)));
  });
});

/* ── Le remplissage des liens ────────────────────────────────────────────── */

describe("remplissage : chaque publication reçoit la mission qui la cite, ou null", () => {
  it("pose le propriétaire de chaque publication, sur les deux projets, null sans mission", async () => {
    const t = monde();
    const attendu = proprietaires(t);
    await remplirTout(t);
    for (const p of t.publications) {
      expect(p.assignmentId === undefined ? "absent" : p.assignmentId).toBe(attendu.get(p._id) ?? null);
    }
    // Le brouillon saisi à la main : aucune mission ne le cite.
    expect(t.publications.filter((p) => p.assignmentId === null).map((p) => p.carouselId)).toEqual(["C042"]);
  });

  it("un projet et un lot par passage, jusqu'au vide", async () => {
    const t = monde();
    const parProjet = (pid: string) => t.publications.filter((p) => p.projectId === pid).length;
    const passages = await remplirTout(t, 7);
    expect(passages).toBe(Math.ceil(parProjet(P) / 7) + Math.ceil(parProjet(P2) / 7));
    expect(t.publications.every((p) => p.assignmentId !== undefined)).toBe(true);
  });

  it("idempotent : une fois tout examiné, un passage n'écrit rien et ne lit ni publication ni mission", async () => {
    const t = monde();
    await remplirTout(t);
    const w = ecrivain(t);
    expect(await remplirUnLot(w.ctx as never)).toBe(0);
    expect(w.ecrits).toEqual([]);
    expect(w.lus().publications ?? 0).toBe(0);
    expect(w.lus().assignments ?? 0).toBe(0);
  });

  it("la tâche se replanifie tant qu'elle trouve du travail, puis s'arrête", async () => {
    const t = monde();
    const w1 = ecrivain(t);
    expect(await handler(remplir)(w1.ctx, {})).toEqual({ examinees: t.publications.filter((p) => p.projectId === P).length });
    expect(w1.planifies.map((p) => p.fonction)).toEqual(["publicationLinks:remplir"]);
    await remplirTout(t);
    const w2 = ecrivain(t);
    expect(await handler(remplir)(w2.ctx, {})).toEqual({ examinees: 0 });
    expect(w2.planifies).toEqual([]);
  });
});

/* ── Les écritures tiennent le lien ──────────────────────────────────────── */

describe("écritures : le lien est posé à la naissance du post, retiré avec la mission", () => {
  it("la matérialisation d'un post pose la mission qui le publie", async () => {
    const t = monde();
    const mission = t.assignments.find((a) => a.status === "todo")!;
    const w = ecrivain(t);
    const id = (await handler(createFromAssignment)(w.ctx, {
      projectId: P, assignmentId: mission._id, mediaType: "short", plateforme: "TikTok",
      compte: "@sofia.martins.tt_off", datePubli: NOW - HEURE, postUrl: "https://www.tiktok.com/@sofia.martins.tt_off/video/7583014429512340758",
    })) as string;
    expect(t.publications.find((p) => p._id === id)!.assignmentId).toBe(mission._id);
  });

  it("un post saisi à la main naît sans mission (null), pas « à examiner »", async () => {
    const t = monde();
    const w = ecrivain(t);
    await handler(createPublication)(w.ctx, {
      projectId: P, carouselId: "C044", hookId: null, hookText: "Trois signes qu'il te ment", mecanique: "Question",
      niveau: "Broad-A", mediaType: "carousel", format: "A", nbSlides: 1, slides: [{ position: 1, texte: "Slide 1" }],
      angleTonal: "Observation", langue: "FR", plateformes: ["TikTok"], compte: "@studio.interne",
      datePubli: NOW - 2 * HEURE, notes: "",
    });
    const cree = t.publications.find((p) => p.carouselId === "C044")!;
    expect(cree).toHaveProperty("assignmentId", null);
  });

  it("une mission supprimée rend ses posts à « aucune mission »", async () => {
    const t = monde();
    await remplirTout(t);
    const mission = t.assignments.find((a) => a.projectId === P && Array.isArray(a.targets) && (a.targets as { publicationId?: string }[]).some((x) => x.publicationId))!;
    const ids = (mission.targets as { publicationId: string }[]).map((x) => x.publicationId);
    // Une publication citée, mais dont le lien vise déjà une autre mission : on n'y touche pas.
    const autre = t.publications.find((p) => p._id === ids[1])!;
    autre.assignmentId = "assignments_autre";
    const w = ecrivain(t);
    await delierPublicationsDe(w.ctx as never, mission as never);
    expect(t.publications.find((p) => p._id === ids[0])!.assignmentId).toBeNull();
    expect(autre.assignmentId).toBe("assignments_autre");
  });
});

/* ── Outil MCP `vues` ────────────────────────────────────────────────────── */

describe("outil MCP vues : les missions ne se lisent que pour nommer une créatrice", () => {
  for (const par of ["compte", "pays", "plateforme"] as const) {
    it(`répartition par ${par} : aucune mission lue, mêmes lignes`, async () => {
      const t = monde();
      const { mem, ctx } = contexte(t);
      const sans = await postsVuesCore(ctx, { par, warmup: "all" });
      expect(mem.bytesByTable().assignments ?? 0).toBe(0);
      // Le filtre « » charge les missions sans rien écarter : la sortie d'avant.
      const avec = await postsVuesCore(contexte(t).ctx, { par, warmup: "all", createatrice: " " });
      expect(sans).toEqual(avec);
      expect(sans.length).toBeGreaterThan(40);
    });
  }

  it("répartition par créatrice, ou filtre de créatrice : les noms, comme avant", async () => {
    const t = monde();
    const { mem, ctx } = contexte(t);
    const lignes = await postsVuesCore(ctx, { par: "createatrice", warmup: "all" });
    expect(new Set(lignes.map((l) => l.libelle))).toEqual(
      new Set(["Léa Fontaine", "Sofia Martins", "Jade Lefebvre", "Manon Petit", "Yasmine Belkacem", "Chloé Bernard"]),
    );
    expect(mem.bytesByTable().assignments).toBeGreaterThan(0);
    const filtre = await postsVuesCore(contexte(t).ctx, { par: "compte", warmup: "all", createatrice: "jade" });
    expect(new Set(filtre.map((l) => l.libelle))).toEqual(
      new Set(["@jade.lefebvre.tt_off (TikTok)", "@jade.lefebvre.ig_off (Instagram)"]),
    );
  });
});

/* ── Compteurs de la vitrine publique ────────────────────────────────────── */

type Stats = { videos: number; views: number; accounts: number; creators: number; firstPublishedAt: number | null };

describe("vitrine publique : les compteurs rangés par la passe horaire des décisions", () => {
  it("la passe range, pour le seul projet en vitrine, les compteurs du calcul direct au même instant", async () => {
    vi.stubEnv("SHOWCASE_PROJECT_SLUG", SLUG_VITRINE);
    const t = monde();
    // Un compte saisi avec des majuscules : le même compte que sa version en minuscules.
    t.publications.push(doc("publications", {
      projectId: P, compte: "@Lea.Fontaine.TT_off", plateforme: "TikTok", datePubli: NOW - 70 * DAY,
      postUrl: "https://exemple.test/lea.fontaine.tt_off/video/7999", hookText: "", notes: "", carouselId: "C045",
      vuesLatest: 1_207, latestSnapshotAt: NOW - 69 * DAY,
    }));
    const direct = (await handler(getShowcaseStats)(contexte(t).ctx, {})) as Stats;
    // Le calcul de la vitrine, refait ici à la main sur les tables.
    const pubs = t.publications.filter((p) => p.projectId === P);
    expect(direct).toEqual({
      videos: pubs.length,
      views: pubs.reduce((n, p) => n + ((p.vuesLatest as number | undefined) ?? 0), 0),
      accounts: new Set(pubs.map((p) => (p.compte as string).toLowerCase())).size,
      creators: t.creators.filter((c) => c.projectId === P && c.status === "active").length,
      firstPublishedAt: Math.min(...pubs.map((p) => p.datePubli as number)),
    });
    expect(direct.videos).toBeGreaterThan(80);
    expect(direct.views).toBeGreaterThan(250_000);
    const json = (await handler(computeDecisionsJson)(contexte(t).ctx, { projectId: P })) as {
      decisions: string;
      showcaseStats: string | null;
    };
    expect(JSON.parse(json.showcaseStats!)).toEqual(direct);
    expect(JSON.parse(json.decisions)).toEqual(
      JSON.parse(JSON.stringify(await computeDecisionDashboard(contexte(t).ctx, P as Id<"projects">, NOW))),
    );
    // L'autre projet n'est pas en vitrine : rien à ranger.
    expect(((await handler(computeDecisionsJson)(contexte(t).ctx, { projectId: P2 })) as { showcaseStats: string | null }).showcaseStats).toBeNull();
  });

  it("avec la ligne rangée, la vitrine la rend telle quelle sans relire publications ni fiches", async () => {
    vi.stubEnv("SHOWCASE_PROJECT_SLUG", SLUG_VITRINE);
    const t = monde();
    const direct = (await handler(getShowcaseStats)(contexte(t).ctx, {})) as Stats;
    const { showcaseStats } = (await handler(computeDecisionsJson)(contexte(t).ctx, { projectId: P })) as { showcaseStats: string };
    t.dashboardCache.push(doc("dashboardCache", { projectId: P, key: "showcaseStats", json: showcaseStats, changedAt: NOW }));
    const { mem, ctx } = contexte(t);
    expect(await handler(getShowcaseStats)(ctx, {})).toEqual(direct);
    expect(mem.bytesByTable().publications ?? 0).toBe(0);
    expect(mem.bytesByTable().creators ?? 0).toBe(0);
    expect(mem.reads()).toBe(2);
  });

  it("sans ligne, ou une ligne illisible : le calcul direct, jamais un zéro", async () => {
    vi.stubEnv("SHOWCASE_PROJECT_SLUG", SLUG_VITRINE);
    const t = monde();
    const direct = (await handler(getShowcaseStats)(contexte(t).ctx, {})) as Stats;
    expect(direct.videos).toBe(t.publications.filter((p) => p.projectId === P).length);
    for (const json of ["", "{\"videos\":0}", "null"]) {
      t.dashboardCache = [doc("dashboardCache", { projectId: P, key: "showcaseStats", json, changedAt: NOW })];
      expect(await handler(getShowcaseStats)(contexte(t).ctx, {})).toEqual(direct);
    }
  });

  it("le cron range les décisions de chaque projet, et la vitrine du sien — jamais sur un déploiement de test", async () => {
    vi.stubEnv("SHOWCASE_PROJECT_SLUG", SLUG_VITRINE);
    const t = monde();
    const passe = async () => {
      const ecrites: [string, string][] = [];
      const ctx = {
        runQuery: async (ref: unknown, args: unknown) => {
          const nom = getFunctionName(ref as never);
          if (nom === "dashboardCache:listProjectIds") return [P, P2];
          if (nom === "dashboardDecisions:computeDecisionsJson") {
            return handler(computeDecisionsJson)(contexte(t).ctx, args);
          }
          throw new Error(`lecture inattendue : ${nom}`);
        },
        runMutation: async (ref: unknown, args: { projectId: string; key: string; json: string }) => {
          ecrites.push([`${getFunctionName(ref as never)} ${args.projectId}`, args.key]);
          return { changed: true };
        },
      };
      await handler(refreshAll)(ctx, {});
      return ecrites;
    };
    expect(await passe()).toEqual([
      [`dashboardCache:writeJson ${P}`, "decisions"],
      [`dashboardCache:writeJson ${P}`, "showcaseStats"],
      [`dashboardCache:writeJson ${P2}`, "decisions"],
    ]);
    vi.stubEnv("E2E_SECRET", "secret-de-test");
    expect(await passe()).toEqual([
      [`dashboardCache:writeJson ${P}`, "decisions"],
      [`dashboardCache:writeJson ${P2}`, "decisions"],
    ]);
  });
});
