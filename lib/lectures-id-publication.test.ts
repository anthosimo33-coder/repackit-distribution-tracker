import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../convex/_generated/server";
import crons from "../convex/crons";
import {
  LOT_ID_NUM,
  cleanupTestPublications,
  createFromAssignment,
  createPublication,
  deletePublication,
  duplicateCarousel,
  getNextCarouselId,
  getNextPublicationId,
  idNumDePublication,
  prochainIdPublication,
  remplirIdNum,
  remplirIdNumUnLot,
  setPublicationWarmup,
  updateDraft,
  updateMetrics,
  updatePublishedAccount,
} from "../convex/publications";
import { memoryDb, type MemoryDoc } from "./convex-memory-db";

/**
 * Prochain identifiant de publication (C012, S004, SR007) : chaque appel —
 * dont chaque confirmation de publication d'une mission — relisait TOUTES les
 * publications du projet pour en garder un nombre. Il se lit désormais par
 * l'index (projet, mediaType, idNum) : la ligne au plus haut numéro, plus les
 * lignes que la tâche horaire n'a pas encore numérotées.
 *
 * Le calcul d'avant est recopié tel quel ci-dessous ; chaque test compare la
 * sortie à la sienne. Données inventées.
 */

// ─── Le calcul d'avant, recopié tel quel (convex/publications.ts, e4fafb9b) ───

type MediaTypeServer = "carousel" | "short" | "screenrecorder";
/** Ce que l'ancien calcul lisait d'une publication. */
type RefPublication = { carouselId: string; mediaType?: MediaTypeServer };
const ID_PREFIX: Record<MediaTypeServer, string> = {
  carousel: "C",
  short: "S",
  screenrecorder: "SR",
};

function computeNextPublicationId(
  pubs: RefPublication[],
  mediaType: MediaTypeServer,
): string {
  const prefix = ID_PREFIX[mediaType];
  const re = new RegExp(`^${prefix}(\\d+)$`);
  let max = 0;
  for (const p of pubs) {
    if ((p.mediaType ?? "carousel") !== mediaType) continue;
    const m = p.carouselId.match(re);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n > max) max = n;
    }
  }
  return `${prefix}${String(max + 1).padStart(3, "0")}`;
}

/** Ce que faisaient getNextPublicationId, createFromAssignment et duplicateCarousel. */
async function ancienProchainId(db: unknown, projectId: string, mediaType: MediaTypeServer): Promise<string> {
  const all = await (db as QueryCtx["db"])
    .query("publications")
    .withIndex("by_project", (q) => q.eq("projectId", projectId as Id<"projects">))
    .collect();
  return computeNextPublicationId(all, mediaType);
}

/** Le numéro qu'une ligne doit porter, d'après le regex d'avant (indépendant du code testé). */
function numeroAttendu(p: MemoryDoc): number | null {
  const prefix = ID_PREFIX[(p.mediaType as MediaTypeServer | undefined) ?? "carousel"];
  const m = (p.carouselId as string).match(new RegExp(`^${prefix}(\\d+)$`));
  return m ? parseInt(m[1], 10) : null;
}

// ─── Monde inventé ────────────────────────────────────────────────────────────

const NOW = Date.parse("2026-12-18T09:00:00Z");
const DAY = 86_400_000;
const P = "projects_principal";
const AUTRE = "projects_voisin";
const ADMIN = "users_admin";
const TYPES: MediaTypeServer[] = ["carousel", "short", "screenrecorder"];

type Monde = Record<string, MemoryDoc[]>;
type Remplissage = "aucune" | "toutes" | "melange";

let seq = 0;
const doc = (table: string, champs: Record<string, unknown>): MemoryDoc => {
  seq += 1;
  return { _id: `${table}_${String(seq).padStart(6, "0")}`, _creationTime: NOW - 300 * DAY + seq * 1_000, ...champs };
};
const poids = (docs: readonly MemoryDoc[]) => docs.reduce((n, d) => n + JSON.stringify(d).length, 0);

function mondeVide(): Monde {
  seq = 0;
  return {
    projects: [
      { _id: P, _creationTime: NOW - 400 * DAY, name: "Projet principal" },
      { _id: AUTRE, _creationTime: NOW - 400 * DAY, name: "Projet voisin" },
    ],
    users: [{ _id: ADMIN, _creationTime: NOW - 400 * DAY, role: "superadmin" }],
    comptes: [],
    publications: [],
  };
}

/**
 * Une publication telle que la base la garde. `numerotee` : `idNum` posé comme
 * le pose l'écriture (ou la tâche horaire) ; sinon absent, comme avant le champ.
 */
function publication(
  t: Monde,
  projectId: string,
  carouselId: string,
  mediaType: MediaTypeServer | undefined,
  numerotee: boolean,
  extra: Record<string, unknown> = {},
): MemoryDoc {
  const p = doc("publications", {
    projectId,
    carouselId,
    ...(mediaType !== undefined ? { mediaType } : {}),
    plateforme: mediaType === "carousel" || mediaType === undefined ? "TikTok" : "Instagram",
    compte: "@essai.principal",
    hookText: `Accroche ${carouselId}`,
    mecanique: "Question",
    niveau: "Broad-A",
    angleTonal: "Observation",
    langue: "FR",
    datePubli: NOW - (seq % 90) * DAY,
    notes: "Note de tournage : reprendre la lumière du salon. ".repeat(4),
    slides: [1, 2, 3, 4, 5].map((position) => ({ position, texte: `Texte de la slide ${position}, assez long pour peser.` })),
    saves: null,
    commentsTotal: null,
    commentsAudit: null,
    profileVisits: null,
    likes: null,
    subsGained: null,
    ...extra,
  });
  if (numerotee) p.idNum = idNumDePublication(carouselId, mediaType);
  t.publications.push(p);
  return p;
}

const numerote = (r: Remplissage, i: number) => r === "toutes" || (r === "melange" && i % 2 === 0);

/** Le prochain id calculé par le code testé, sur une base en mémoire neuve. */
async function nouveauProchainId(t: Monde, projectId: string, type: MediaTypeServer) {
  const mem = memoryDb(t, { limit: null });
  const id = await prochainIdPublication({ db: mem.db } as { db: QueryCtx["db"] }, projectId as Id<"projects">, type);
  return { id, mem };
}

async function attendreMemeSortie(t: Monde, contexte: string) {
  for (const projectId of [P, AUTRE]) {
    for (const type of TYPES) {
      const avant = computeNextPublicationId(
        t.publications.filter((p) => p.projectId === projectId) as unknown as RefPublication[],
        type,
      );
      const { id } = await nouveauProchainId(t, projectId, type);
      expect(id, `${contexte} — ${projectId} / ${type}`).toBe(avant);
    }
  }
}

/** Tirage déterministe (pas d'aléa d'un run à l'autre). */
function tirage(graine: number) {
  let s = graine;
  return () => {
    s = (s * 1_103_515_245 + 12_345) % 2_147_483_648;
    return s / 2_147_483_648;
  };
}

const FORMES_LIBRES = [
  "Lancement printemps",
  "c005",
  "C12a",
  "C-3",
  "",
  " C010",
  "C010 ",
  "C",
  "SR",
  "S",
  "C1e3",
  "C" + "9".repeat(20),
  "C" + "1".repeat(400),
  "S" + "0".repeat(6),
  "SR0",
];

function mondeTire(graine: number, remplissage: Remplissage): Monde {
  const alea = tirage(graine);
  const t = mondeVide();
  const n = Math.floor(alea() * 40);
  const valeurs: (MediaTypeServer | undefined)[] = [undefined, "carousel", "short", "screenrecorder"];
  for (let i = 0; i < n; i++) {
    const projectId = alea() < 0.85 ? P : AUTRE;
    const mediaType = valeurs[Math.floor(alea() * valeurs.length)];
    const forme = alea();
    let carouselId: string;
    if (forme < 0.55) {
      // Bien formé pour son format, zéros de tête variables (C7, C007, C0010).
      const numero = Math.floor(alea() * 1_200);
      carouselId = ID_PREFIX[mediaType ?? "carousel"] + String(numero).padStart(1 + Math.floor(alea() * 5), "0");
    } else if (forme < 0.8) {
      // Bien formé pour un AUTRE format (« C037 » sur un short, « SR001 » sur un short…).
      const autre = TYPES[Math.floor(alea() * TYPES.length)];
      carouselId = ID_PREFIX[autre] + String(Math.floor(alea() * 1_200)).padStart(3, "0");
    } else {
      carouselId = FORMES_LIBRES[Math.floor(alea() * FORMES_LIBRES.length)];
    }
    publication(t, projectId, carouselId, mediaType, numerote(remplissage, i));
  }
  return t;
}

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterAll(() => {
  vi.useRealTimers();
});

// ─── 1. Même sortie que le calcul d'avant ─────────────────────────────────────

describe("prochain id : la sortie du calcul d'avant, numérotation faite ou non", () => {
  const CAS: { nom: string; lignes: [string, string, MediaTypeServer | undefined][]; attendu: Partial<Record<MediaTypeServer, string>> }[] = [
    { nom: "projet vide", lignes: [], attendu: { carousel: "C001", short: "S001", screenrecorder: "SR001" } },
    {
      nom: "zéros de tête (C007, C0010)",
      lignes: [[P, "C007", "carousel"], [P, "C0010", "carousel"], [P, "C9", "carousel"]],
      attendu: { carousel: "C011" },
    },
    {
      nom: "S et SR ne se mélangent pas",
      lignes: [[P, "S004", "short"], [P, "SR009", "screenrecorder"], [P, "SR020", "short"], [P, "S030", "screenrecorder"]],
      attendu: { short: "S005", screenrecorder: "SR010" },
    },
    {
      nom: "carrousels d'avant les Shorts (mediaType absent)",
      lignes: [[P, "C041", undefined], [P, "C012", "carousel"]],
      attendu: { carousel: "C042" },
    },
    {
      nom: "« C037 » legacy sur un short : compté nulle part",
      lignes: [[P, "C037", "short"], [P, "C002", "carousel"], [P, "S001", "short"]],
      attendu: { carousel: "C003", short: "S002" },
    },
    {
      nom: "ids saisis à la main, minuscules, suffixes",
      lignes: [[P, "Lancement printemps", "carousel"], [P, "c005", "carousel"], [P, "C12a", undefined], [P, "C-3", "carousel"]],
      attendu: { carousel: "C001" },
    },
    {
      nom: "au-delà de 999 : pas de troncature",
      lignes: [[P, "C999", "carousel"], [P, "C1000", undefined], [P, "SR0999", "screenrecorder"]],
      attendu: { carousel: "C1001", screenrecorder: "SR1000" },
    },
    {
      nom: "un autre projet ne compte pas",
      lignes: [[AUTRE, "C500", "carousel"], [AUTRE, "S700", "short"], [P, "C003", "carousel"]],
      attendu: { carousel: "C004", short: "S001" },
    },
    {
      nom: "numéros hors de la précision des nombres (comme avant)",
      lignes: [[P, "C" + "9".repeat(20), "carousel"], [P, "C" + "1".repeat(400), undefined]],
      attendu: {},
    },
  ];

  for (const cas of CAS) {
    for (const remplissage of ["aucune", "melange", "toutes"] as const) {
      it(`${cas.nom} — numérotées : ${remplissage}`, async () => {
        const t = mondeVide();
        cas.lignes.forEach(([projectId, carouselId, mediaType], i) =>
          publication(t, projectId, carouselId, mediaType, numerote(remplissage, i)),
        );
        // La copie du calcul d'avant rend bien ce qu'on attend d'elle…
        const projet = t.publications.filter((p) => p.projectId === P) as unknown as RefPublication[];
        for (const [type, id] of Object.entries(cas.attendu)) {
          expect(computeNextPublicationId(projet, type as MediaTypeServer), `${cas.nom} / ${type}`).toBe(id);
        }
        // … et le nouveau calcul rend la même chose qu'elle, partout.
        await attendreMemeSortie(t, cas.nom);
      });
    }
  }

  it("la plus haute supprimée : son numéro redevient libre, comme avant", async () => {
    for (const remplissage of ["aucune", "toutes"] as const) {
      const t = mondeVide();
      publication(t, P, "C009", "carousel", numerote(remplissage, 0));
      const plusHaute = publication(t, P, "C010", "carousel", numerote(remplissage, 0));
      expect((await nouveauProchainId(t, P, "carousel")).id).toBe("C011");
      t.publications = t.publications.filter((p) => p !== plusHaute);
      expect((await nouveauProchainId(t, P, "carousel")).id).toBe("C010");
      await attendreMemeSortie(t, `suppression — ${remplissage}`);
    }
  });

  it("300 mondes tirés (formats, formes d'id, projets, remplissage)", async () => {
    let nonTriviaux = 0;
    for (let graine = 1; graine <= 100; graine++) {
      for (const remplissage of ["aucune", "melange", "toutes"] as const) {
        const t = mondeTire(graine, remplissage);
        await attendreMemeSortie(t, `graine ${graine} — ${remplissage}`);
        if ((await nouveauProchainId(t, P, "carousel")).id !== "C001") nonTriviaux += 1;
      }
    }
    // Les mondes ne sont pas vides : la plupart ont un compteur carrousel engagé.
    expect(nonTriviaux).toBeGreaterThan(200);
  });
});

// ─── 2. Les lectures baissent ─────────────────────────────────────────────────

function grosMonde(remplissage: Remplissage): Monde {
  const t = mondeVide();
  const valeurs: (MediaTypeServer | undefined)[] = [undefined, "carousel", "carousel", "short", "short", "screenrecorder"];
  for (let i = 0; i < 600; i++) {
    const mediaType = valeurs[i % valeurs.length];
    // Projet voisin une ligne sur 7, numérotation une série de 6 sur deux : chaque format a les deux états.
    const projectId = i % 7 === 3 ? AUTRE : P;
    publication(t, projectId, ID_PREFIX[mediaType ?? "carousel"] + String(i + 1).padStart(3, "0"), mediaType, numerote(remplissage, Math.floor(i / 6)));
  }
  return t;
}

describe("prochain id : lit une ligne par format au lieu de tout le projet", () => {
  it("numérotation faite : au plus 2 lignes (carrousel), 1 ligne (short, SR)", async () => {
    const t = grosMonde("toutes");
    const projet = t.publications.filter((p) => p.projectId === P);
    for (const type of TYPES) {
      const ancien = memoryDb(t, { limit: null });
      const avant = await ancienProchainId(ancien.db, P, type);
      const { id, mem } = await nouveauProchainId(t, P, type);
      expect.soft(id, type).toBe(avant);
      // L'ancien calcul lisait tout le projet…
      expect.soft(ancien.reads(), type).toBe(projet.length);
      expect.soft(ancien.bytesByTable().publications, type).toBe(poids(projet));
      // … le nouveau lit la ligne au plus haut numéro (une par valeur stockée de mediaType).
      expect.soft(mem.reads(), type).toBeGreaterThan(0);
      expect.soft(mem.reads(), type).toBeLessThanOrEqual(type === "carousel" ? 2 : 1);
      expect.soft((mem.bytesByTable().publications ?? 0) * 100, type).toBeLessThan(ancien.bytesByTable().publications);
    }
  });

  it("numérotation pas encore faite : en plus, les lignes non numérotées DU FORMAT", async () => {
    const t = grosMonde("melange");
    const projet = t.publications.filter((p) => p.projectId === P);
    for (const type of TYPES) {
      const duFormat = projet.filter((p) => ((p.mediaType as MediaTypeServer | undefined) ?? "carousel") === type);
      const nonNumerotees = duFormat.filter((p) => !("idNum" in p)).length;
      const { id, mem } = await nouveauProchainId(t, P, type);
      expect.soft(id, type).toBe(computeNextPublicationId(projet as unknown as RefPublication[], type));
      expect.soft(nonNumerotees, type).toBeGreaterThan(0);
      expect.soft(mem.reads(), type).toBeLessThanOrEqual(nonNumerotees + (type === "carousel" ? 2 : 1));
    }
  });

  it("les queries de l'écran (getNextPublicationId, getNextCarouselId) ne relisent plus le projet", async () => {
    const t = grosMonde("toutes");
    const projet = t.publications.filter((p) => p.projectId === P);
    for (const [fn, args, type] of [
      [getNextPublicationId, { mediaType: "short" }, "short"],
      [getNextPublicationId, {}, "carousel"],
      [getNextCarouselId, {}, "carousel"],
    ] as const) {
      const mem = memoryDb(t, { limit: null });
      const ctx = { db: mem.db, auth: identite };
      const id = await handler(fn)(ctx, { projectId: P, ...args });
      expect.soft(id, type).toBe(computeNextPublicationId(projet as unknown as RefPublication[], type));
      expect.soft((mem.bytesByTable().publications ?? 0) * 100, type).toBeLessThan(poids(projet));
    }
  });

  it("confirmer une publication (createFromAssignment) ne relit plus le projet", async () => {
    const t = grosMonde("toutes");
    const projet = t.publications.filter((p) => p.projectId === P);
    const { ctx, lus } = baseVivante(t);
    const id = await handler(createFromAssignment)(ctx, {
      projectId: P,
      mediaType: "short",
      plateforme: "TikTok",
      compte: "@essai.principal",
      datePubli: NOW,
      postUrl: "https://www.tiktok.com/@essai.principal/video/7400000000000000001",
    });
    const creee = t.publications.find((p) => p._id === id);
    expect.soft(creee?.carouselId).toBe(computeNextPublicationId(projet as unknown as RefPublication[], "short"));
    expect.soft(lus.octets() * 100).toBeLessThan(poids(projet));
  });
});

// ─── 3. Après chaque chemin d'écriture, la valeur rangée = un recalcul ─────────

type Handler = { _handler: (ctx: unknown, args: unknown) => Promise<unknown> };
const handler = (f: unknown) => (f as Handler)._handler;
const identite = { getUserIdentity: async () => ({ subject: `${ADMIN}|session`, tokenIdentifier: "t", issuer: "i" }) };

/**
 * Une base qui ÉCRIT : chaque lecture part d'une base en mémoire neuve sur les
 * tables du moment ; insert / patch / replace / delete les modifient comme
 * Convex (un champ `undefined` n'est pas stocké, un patch `undefined` l'efface).
 */
function baseVivante(t: Monde) {
  let n = 0;
  const lectures: { bytesByTable(): Record<string, number> }[] = [];
  const lecture = () => {
    const mem = memoryDb(t, { limit: null });
    lectures.push(mem);
    return mem.db as { get(id: string): Promise<unknown>; query(table: string): unknown };
  };
  const ou = (id: string): [string, number] => {
    for (const [table, docs] of Object.entries(t)) {
      const i = docs.findIndex((d) => d._id === id);
      if (i >= 0) return [table, i];
    }
    throw new Error(`Document absent : ${id}`);
  };
  const sansIndefinis = (v: Record<string, unknown>) => Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined));
  const planifies: { fn: unknown; args: unknown }[] = [];
  const db = {
    get: (id: string) => lecture().get(id),
    query: (table: string) => lecture().query(table),
    insert: async (table: string, valeur: Record<string, unknown>) => {
      n += 1;
      const d = { ...sansIndefinis(valeur), _id: `${table}_ecrit${String(n).padStart(4, "0")}`, _creationTime: NOW + n };
      (t[table] ??= []).push(d);
      return d._id;
    },
    patch: async (id: string, valeur: Record<string, unknown>) => {
      const [table, i] = ou(id);
      const d: MemoryDoc = { ...t[table][i] };
      for (const [k, x] of Object.entries(valeur)) {
        if (x === undefined) delete d[k];
        else d[k] = x;
      }
      t[table][i] = d;
    },
    replace: async (id: string, valeur: Record<string, unknown>) => {
      const [table, i] = ou(id);
      const { _id, _creationTime } = t[table][i];
      t[table][i] = { ...sansIndefinis(valeur), _id, _creationTime };
    },
    delete: async (id: string) => {
      const [table, i] = ou(id);
      t[table].splice(i, 1);
    },
  };
  const ctx = {
    db,
    auth: identite,
    scheduler: {
      runAfter: async (_ms: number, fn: unknown, args: unknown) => void planifies.push({ fn, args }),
      runAt: async (_ms: number, fn: unknown, args: unknown) => void planifies.push({ fn, args }),
    },
    storage: { delete: async () => {}, getUrl: async () => null },
  };
  return {
    ctx,
    planifies,
    /** Octets de publications lus depuis la création de la base. */
    lus: { octets: () => lectures.reduce((s, m) => s + (m.bytesByTable().publications ?? 0), 0) },
  };
}

/** Chaque `idNum` rangé = le recalcul ; le prochain id = le calcul d'avant. */
async function verifierApres(t: Monde, etape: string) {
  for (const p of t.publications) {
    if ("idNum" in p) expect(p.idNum, `${etape} — ${p._id} (${String(p.carouselId)})`).toBe(numeroAttendu(p));
  }
  // Les lignes écrites par le code (pas les lignes de départ) arrivent numérotées.
  const ecritesSansNumero = t.publications.filter((p) => p._id.includes("_ecrit") && !("idNum" in p));
  expect(ecritesSansNumero.map((p) => p.carouselId), etape).toEqual([]);
  await attendreMemeSortie(t, etape);
}

describe("chemins d'écriture : le numéro rangé reste celui d'un recalcul complet", () => {
  it("création, saisie à la main, mission, duplication, brouillon, métriques, compte, warmup, suppression, nettoyage, numérotation", async () => {
    vi.stubEnv("E2E_SECRET", "secret-de-test");
    const t = mondeVide();
    t.comptes.push(
      doc("comptes", { projectId: P, plateforme: "TikTok", handle: "@essai.principal" }),
      doc("comptes", { projectId: P, plateforme: "Instagram", handle: "@essai.insta" }),
      doc("comptes", { projectId: P, plateforme: "TikTok", handle: "@essai.second" }),
    );
    // Départ : un projet d'avant le champ (rien de numéroté) et quelques lignes déjà numérotées.
    publication(t, P, "C004", undefined, false);
    publication(t, P, "C007", "carousel", true);
    publication(t, P, "C0010", "carousel", false);
    publication(t, P, "S003", "short", true);
    publication(t, P, "C037", "short", false);
    publication(t, P, "SR002", "screenrecorder", true, { image: "_storage_1", titre: "Démo écran" });
    publication(t, P, "Lancement printemps", "carousel", true);
    publication(t, AUTRE, "C050", "carousel", false);
    publication(t, AUTRE, "S080", "short", true);
    await verifierApres(t, "départ");

    const { ctx, planifies } = baseVivante(t);
    const mutation = (fn: unknown, args: Record<string, unknown>) => handler(fn)(ctx, { projectId: P, ...args });
    const commun = {
      hookId: null,
      hookText: "Accroche inventée",
      mecanique: "Question",
      niveau: "Broad-A",
      angleTonal: "Observation",
      langue: "FR",
      compte: "@essai.principal",
      datePubli: NOW,
      notes: "",
    };
    const carrousel = { format: "Liste", nbSlides: 1, slides: [{ position: 1, texte: "Une slide" }] };

    // Création depuis l'écran : l'id proposé, puis la création sur deux plateformes.
    const propose = (await mutation(getNextPublicationId, {})) as string;
    expect(propose).toBe("C011");
    await mutation(createPublication, { ...commun, ...carrousel, carouselId: propose, plateformes: ["TikTok", "Instagram"] });
    await verifierApres(t, "createPublication carrousel");

    // Saisie à la main d'un id qui ne compte pas, puis d'un id qui compte.
    await mutation(createPublication, { ...commun, ...carrousel, carouselId: "Série été", plateformes: ["TikTok"] });
    await verifierApres(t, "createPublication id libre");
    await mutation(createPublication, { ...commun, ...carrousel, carouselId: "C0040", plateformes: ["TikTok"], notes: "[E2E_TEST] à nettoyer" });
    await verifierApres(t, "createPublication id à la main");

    await mutation(createPublication, { ...commun, mediaType: "short", carouselId: "S004", icpId: "icps_1", plateformes: ["TikTok"] });
    await mutation(createPublication, {
      ...commun,
      mediaType: "screenrecorder",
      carouselId: "SR003",
      titre: "Démo de l'écran",
      image: "_storage_2",
      recordingDevice: "phone",
      isRepackaging: false,
      plateformes: ["Instagram"],
    });
    await verifierApres(t, "createPublication short et SR");

    // Confirmation d'une mission (createFromAssignment), chaque format.
    const confirmees: string[] = [];
    for (const mediaType of TYPES) {
      confirmees.push(
        (await handler(createFromAssignment)(ctx, {
          projectId: P,
          mediaType,
          plateforme: "TikTok",
          compte: "@essai.principal",
          datePubli: NOW,
          postUrl: `https://www.tiktok.com/@essai.principal/video/74000000000000000${confirmees.length}`,
        })) as string,
      );
      await verifierApres(t, `createFromAssignment ${mediaType}`);
    }
    expect(confirmees.map((id) => t.publications.find((p) => p._id === id)?.carouselId)).toEqual(["C041", "S005", "SR004"]);

    // Duplication (préfixe du format source).
    await mutation(duplicateCarousel, { sourceCarouselId: "C011", targetCompte: "@essai.insta", targetPlateforme: "Instagram" });
    await mutation(duplicateCarousel, { sourceCarouselId: "S005", targetCompte: "@essai.second", targetPlateforme: "TikTok" });
    await verifierApres(t, "duplicateCarousel");
    expect(t.publications.filter((p) => p._id.includes("_ecrit")).map((p) => p.carouselId).slice(-2)).toEqual(["C042", "S006"]);

    // Modifications.
    await mutation(updateDraft, { carouselId: "Série été", patch: { slides: [{ position: 1, texte: "Réécrite" }], compte: "@essai.second" } });
    await verifierApres(t, "updateDraft");
    await mutation(updateMetrics, { id: confirmees[0], saves: 12, likes: 40, notes: "relevé à la main" });
    await verifierApres(t, "updateMetrics");
    await mutation(updatePublishedAccount, { id: confirmees[1], newCompte: "@essai.second" });
    await verifierApres(t, "updatePublishedAccount");
    await mutation(setPublicationWarmup, { publicationId: confirmees[2], isWarmup: true });
    await verifierApres(t, "setPublicationWarmup");

    // Suppressions : la plus haute (son numéro redevient libre), une image partagée.
    const plusHaute = t.publications.find((p) => p.projectId === P && p.carouselId === "C042");
    await mutation(deletePublication, { id: plusHaute?._id });
    await verifierApres(t, "deletePublication");
    expect(await mutation(getNextPublicationId, {})).toBe("C042");
    await handler(cleanupTestPublications)(ctx, { secret: "secret-de-test" });
    await verifierApres(t, "cleanupTestPublications");
    expect(t.publications.some((p) => p.carouselId === "C0040")).toBe(false);

    // Écritures des autres modules (graines de démo, missions, migrations,
    // relevés, déplacement de posts, défaire) : suppressions brutes et patchs
    // d'autres champs — le garde statique plus bas prouve qu'aucun ne touche
    // carouselId ni mediaType.
    await ctx.db.delete(confirmees[0]);
    await ctx.db.patch(confirmees[1], { notes: "graine de démo" });
    await ctx.db.patch(confirmees[2], { isWarmup: false, remunere: undefined });
    const legacy = t.publications.find((p) => p.carouselId === "C004");
    await ctx.db.patch(legacy?._id as string, { compte: "@essai.second", vuesLatest: 1_234, likesLatest: 56 });
    const migree = t.publications.find((p) => p.carouselId === "S004");
    await ctx.db.patch(migree?._id as string, { projectId: AUTRE });
    await verifierApres(t, "autres modules");

    // Numérotation de l'existant (tâche horaire), jusqu'au bout.
    let passages = 0;
    for (;;) {
      planifies.length = 0;
      const { numerotees } = (await handler(remplirIdNum)(ctx, {})) as { numerotees: number };
      passages += 1;
      expect(planifies.length, "se replanifie tant qu'il reste du travail").toBe(numerotees > 0 ? 1 : 0);
      await verifierApres(t, `remplirIdNum passage ${passages}`);
      expect(passages, "le remplissage finit").toBeLessThanOrEqual(20);
      if (numerotees === 0) break;
    }
    expect(t.publications.every((p) => "idNum" in p)).toBe(true);
    vi.unstubAllEnvs();
  });
});

describe("numérotation de l'existant (remplirIdNum)", () => {
  it("par lots, tous projets et tous mediaType (absent compris), puis plus rien : idempotente", async () => {
    const t = mondeTire(7, "aucune");
    for (let i = 0; i < 12; i++) publication(t, AUTRE, `C${100 + i}`, undefined, false);
    const total = t.publications.length;
    expect(total).toBeGreaterThan(20);
    const { ctx } = baseVivante(t);
    let numerotees = 0;
    let passages = 0;
    for (;;) {
      const n = await remplirIdNumUnLot(ctx as unknown as MutationCtx, 5);
      expect.soft(n).toBeLessThanOrEqual(5);
      numerotees += n;
      passages += 1;
      await attendreMemeSortie(t, `lot ${passages}`);
      expect.soft(passages, "le remplissage finit").toBeLessThanOrEqual(total);
      if (n === 0 || passages > total) break;
    }
    expect.soft(numerotees).toBe(total);
    for (const p of t.publications) expect.soft(p.idNum, String(p.carouselId)).toBe(numeroAttendu(p));
    expect.soft(t.publications.some((p) => p.idNum === null), "des ids qui ne comptent pas").toBe(true);

    // Une fois fait, avec le lot de production : rien à faire, aucune publication lue.
    const fini = baseVivante(t);
    expect.soft(await remplirIdNumUnLot(fini.ctx as unknown as MutationCtx, LOT_ID_NUM)).toBe(0);
    expect.soft(fini.lus.octets()).toBe(0);
  });

  it("est posée en tâche horaire", () => {
    const job = (crons as unknown as { crons: Record<string, { name: string; schedule: { type: string } }> }).crons[
      "backfill-publication-id-num"
    ];
    expect(job?.name).toBe("publications:remplirIdNum");
    expect(job?.schedule.type).toBe("hourly");
  });
});

// ─── 4. Garde statique : aucun chemin ne change carouselId / mediaType ────────

const CONVEX = join(__dirname, "..", "convex");
const fichiersConvex = readdirSync(CONVEX).filter((f) => f.endsWith(".ts") && !f.endsWith(".d.ts"));
const CHAMPS_DU_NUMERO = new Set(["carouselId", "mediaType"]);

type Cles = { cles: Set<string>; inconnus: string[] };

/** Les clés qu'écrit une expression : littéraux, spreads, conditions, variables du même fichier et leurs affectations. */
function clesEcrites(sf: ts.SourceFile, e: ts.Expression, vus = new Set<string>()): Cles {
  const r: Cles = { cles: new Set(), inconnus: [] };
  const ajoute = (x: Cles) => {
    for (const k of x.cles) r.cles.add(k);
    r.inconnus.push(...x.inconnus);
  };
  if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isNonNullExpression(e)) {
    return clesEcrites(sf, e.expression, vus);
  }
  if (ts.isConditionalExpression(e)) {
    ajoute(clesEcrites(sf, e.whenTrue, vus));
    ajoute(clesEcrites(sf, e.whenFalse, vus));
    return r;
  }
  if (ts.isObjectLiteralExpression(e)) {
    for (const p of e.properties) {
      if (ts.isSpreadAssignment(p)) ajoute(clesEcrites(sf, p.expression, vus));
      else if (ts.isShorthandPropertyAssignment(p)) r.cles.add(p.name.text);
      else if (p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) r.cles.add(p.name.text);
      else r.inconnus.push(p.getText(sf));
    }
    return r;
  }
  if (ts.isIdentifier(e)) {
    if (e.text === "undefined" || vus.has(e.text)) return r;
    vus.add(e.text);
    let decl: ts.VariableDeclaration | ts.ParameterDeclaration | undefined;
    for (let portee: ts.Node | undefined = e.parent; portee && !decl; portee = portee.parent) {
      if (!ts.isBlock(portee) && !ts.isFunctionLike(portee) && !ts.isSourceFile(portee)) continue;
      const cherche = (n: ts.Node): void => {
        if (decl) return;
        if ((ts.isVariableDeclaration(n) || ts.isParameter(n)) && ts.isIdentifier(n.name) && n.name.text === e.text) {
          decl = n;
          return;
        }
        if (n !== portee && ts.isFunctionLike(n)) return;
        ts.forEachChild(n, cherche);
      };
      ts.forEachChild(portee, cherche);
    }
    if (!decl || ts.isParameter(decl) || !decl.initializer) {
      r.inconnus.push(e.text);
      return r;
    }
    ajoute(clesEcrites(sf, decl.initializer, vus));
    let fonction: ts.Node | undefined = decl.parent;
    while (fonction && !ts.isFunctionLike(fonction) && !ts.isSourceFile(fonction)) fonction = fonction.parent;
    const scan = (n: ts.Node): void => {
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        const g = n.left;
        if (ts.isPropertyAccessExpression(g) && ts.isIdentifier(g.expression) && g.expression.text === e.text) r.cles.add(g.name.text);
        if (ts.isElementAccessExpression(g) && ts.isIdentifier(g.expression) && g.expression.text === e.text) {
          if (ts.isStringLiteral(g.argumentExpression)) r.cles.add(g.argumentExpression.text);
          else r.inconnus.push(g.getText(sf));
        }
      }
      if (ts.isCallExpression(n) && n.expression.getText(sf) === "Object.assign") {
        const [cible, ...sources] = n.arguments;
        if (cible && ts.isIdentifier(cible) && cible.text === e.text) for (const s of sources) ajoute(clesEcrites(sf, s, vus));
      }
      ts.forEachChild(n, scan);
    };
    if (fonction) ts.forEachChild(fonction, scan);
    return r;
  }
  r.inconnus.push(e.getText(sf));
  return r;
}

type Ecriture = { fichier: string; ligne: number; op: string; table: string | null; cles: Cles; fonction: string };

function ecrituresDb(): Ecriture[] {
  const out: Ecriture[] = [];
  for (const fichier of fichiersConvex) {
    const sf = ts.createSourceFile(fichier, readFileSync(join(CONVEX, fichier), "utf8"), ts.ScriptTarget.Latest, true);
    const visite = (n: ts.Node): void => {
      if (
        ts.isCallExpression(n) &&
        ts.isPropertyAccessExpression(n.expression) &&
        ["insert", "patch", "replace"].includes(n.expression.name.text) &&
        /\bdb$/.test(n.expression.expression.getText(sf))
      ) {
        const op = n.expression.name.text;
        const valeur = n.arguments[n.arguments.length - 1];
        const premier = n.arguments[0];
        let fonction = "";
        for (let p: ts.Node | undefined = n.parent; p && !fonction; p = p.parent) {
          if (ts.isFunctionDeclaration(p) && p.name) fonction = p.name.text;
          if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) fonction = p.name.text;
        }
        out.push({
          fichier,
          ligne: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1,
          op,
          table: op === "insert" ? (premier && ts.isStringLiteral(premier) ? premier.text : null) : null,
          cles: valeur ? clesEcrites(sf, valeur) : { cles: new Set(), inconnus: ["(aucune valeur)"] },
          fonction,
        });
      }
      ts.forEachChild(n, visite);
    };
    visite(sf);
  }
  return out;
}

/**
 * Valeurs de patch que la lecture du fichier ne résout pas, dans un fichier qui
 * NOMME carouselId ou mediaType — chacune justifiée et vérifiée ci-dessous.
 * (Un fichier qui ne nomme jamais ces champs ne peut pas les écrire.)
 */
const INCONNUS_ADMIS: { fichier: string; texte: string; pourquoi: string }[] = [
  { fichier: "assignments.ts", texte: "await applyRetouch(ctx, a)", pourquoi: "champs de retouche d'une mission (convex/videoRetouch.ts)" },
  { fichier: "assignments.ts", texte: "await clearRetouch(ctx, a)", pourquoi: "champs de retouche d'une mission (convex/videoRetouch.ts)" },
  { fichier: "publications.ts", texte: "update[key]", pourquoi: "updateMetrics : les champs reçus, bornés par son validateur d'args" },
];

describe("garde : le numéro ne dépend que de champs qu'aucun chemin ne réécrit", () => {
  const ecritures = ecrituresDb();

  it("chaque insert dans publications pose idNum ; aucun insert à table non littérale", () => {
    const inserts = ecritures.filter((e) => e.op === "insert" && e.table === "publications");
    expect(inserts.length).toBeGreaterThanOrEqual(3);
    for (const e of inserts) expect(e.cles.cles.has("idNum"), `${e.fichier}:${e.ligne}`).toBe(true);
    expect(ecritures.filter((e) => e.op === "insert" && e.table === null).map((e) => `${e.fichier}:${e.ligne}`)).toEqual([]);
  });

  it("aucun patch / replace n'écrit carouselId ni mediaType ; seule la numérotation écrit idNum", () => {
    const modifs = ecritures.filter((e) => e.op !== "insert");
    expect(modifs.length).toBeGreaterThan(50);
    const fautifs = modifs.filter((e) => [...e.cles.cles].some((k) => CHAMPS_DU_NUMERO.has(k)));
    expect(fautifs.map((e) => `${e.fichier}:${e.ligne}`)).toEqual([]);
    const idNum = modifs.filter((e) => e.cles.cles.has("idNum"));
    expect(idNum.map((e) => `${e.fichier}:${e.fonction}`)).toEqual(["publications.ts:remplirIdNumUnLot"]);
  });

  it("les valeurs non résolues ne viennent que de chemins justifiés", () => {
    const nommants = new Set(fichiersConvex.filter((f) => /\b(carouselId|mediaType)\b/.test(readFileSync(join(CONVEX, f), "utf8"))));
    const vus = ecritures
      .filter((e) => e.op !== "insert" && nommants.has(e.fichier))
      .flatMap((e) => e.cles.inconnus.map((texte) => ({ fichier: e.fichier, texte })));
    for (const v of vus) {
      expect(INCONNUS_ADMIS.some((a) => a.fichier === v.fichier && a.texte === v.texte), `${v.fichier} : ${v.texte}`).toBe(true);
    }
    // Pas d'entrée périmée.
    for (const a of INCONNUS_ADMIS) {
      expect(vus.some((v) => v.fichier === a.fichier && v.texte === a.texte), `${a.fichier} : ${a.texte}`).toBe(true);
    }
    // Les justifications tiennent : videoRetouch ne nomme pas ces champs…
    expect(readFileSync(join(CONVEX, "videoRetouch.ts"), "utf8")).not.toMatch(/\b(carouselId|mediaType|idNum)\b/);
    // … et updateMetrics ne les reçoit pas.
    const args = JSON.parse((updateMetrics as unknown as { exportArgs(): string }).exportArgs()) as { value: Record<string, unknown> };
    expect(Object.keys(args.value)).toContain("saves");
    for (const k of ["carouselId", "mediaType", "idNum"]) expect(Object.keys(args.value)).not.toContain(k);
  });
});
