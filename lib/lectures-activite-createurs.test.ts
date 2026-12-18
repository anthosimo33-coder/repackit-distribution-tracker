import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { creatorScopeFor, type ProjectQueryCtx } from "../convex/functions";
import { filterByCreatorScope } from "../convex/creatorScope";
import { resolveCreatorTimezone } from "../convex/creatorDay";
import { faceUrlsByCreator } from "../convex/compteAvatar";
import {
  EMPTY_ACTIVITY,
  ajusterActivite,
  insererMission,
  oublierActivite,
  patcherMission,
  remplirActivite,
  summarizeCreatorActivity,
  supprimerMission,
} from "../convex/creatorActivity";
import { listCreatorActivityCore, remplirActiviteCreatrices } from "../convex/creators";
import {
  migrateAssignmentStatuses,
  migrateAssignmentsToTargets,
} from "../convex/assignments";
import { memoryDb, type MemoryDoc } from "./convex-memory-db";

/**
 * Écran Créateurs (`creators.listCreatorActivity`, et l'outil MCP
 * `createatrices`) : la query relisait TOUTES les missions du projet à chaque
 * appel pour en tirer deux chiffres par créatrice (publications, dernier post).
 * Ces deux chiffres sont désormais tenus à l'écriture dans `creatorActivity`
 * (cf convex/creatorActivity.ts) ; une créatrice sans ligne est recalculée
 * depuis ses missions.
 *
 * Ce fichier prouve :
 *   1. la MÊME sortie que le calcul d'avant (recopié tel quel ci-dessous), au
 *      caractère près, sans ligne, avec une partie, avec toutes ;
 *   2. ce qui est lu : plus aucune mission quand toutes les lignes existent ;
 *   3. après chaque écriture de mission passée par les helpers (création,
 *      publication, retrait, date changée, legacy, réassignation, changement de
 *      projet, suppression), puis par les vrais handlers de remplissage et de
 *      migration, chaque ligne égale un recalcul complet.
 * Que toute écriture de mission passe par ces helpers est l'affaire de
 * lib/garde-ecritures-missions.test.ts. Données inventées.
 */

const HEURE = 3_600_000;
const DAY = 24 * HEURE;
const NOW = Date.parse("2026-12-18T09:30:00Z");
const P = "projects_principal";
const AUTRE = "projects_voisin";
const SUPERADMIN = "users_superadmin";
const MANAGER = "users_manager";
const ADMIN_PROJET = "users_adminprojet";

/** Le texte de mission : c'est lui qui fait le poids d'une assignation. */
const CONSIGNE =
  "Plan serré sur l'écran, la réplique en voix off, puis la réaction en face caméra. ".repeat(9);

type Monde = Record<string, MemoryDoc[]>;
type Handler = { _handler: (ctx: unknown, args: unknown) => Promise<unknown> };
const handler = (f: unknown) => (f as Handler)._handler;
const poids = (docs: readonly MemoryDoc[]) => docs.reduce((n, d) => n + JSON.stringify(d).length, 0);

/** Hasard reproductible (mulberry32). */
function hasard(graine: number) {
  let a = graine >>> 0;
  const suivant = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  const entier = (n: number) => Math.floor(suivant() * n);
  return {
    suivant,
    entier,
    pile: (p = 0.5) => suivant() < p,
    choisir: <T>(xs: readonly T[]): T => xs[entier(xs.length)],
  };
}
type Hasard = ReturnType<typeof hasard>;

/** Des dates proches les unes des autres : les égalités arrivent souvent. */
/** Copie sans les clés données (une cible qu'on dépublie). */
function sans<T extends Record<string, unknown>>(o: T, ...cles: string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(o).filter(([k]) => !cles.includes(k)));
}

const uneDate = (h: Hasard) => NOW - h.entier(30) * DAY - h.entier(3) * HEURE;

/** Compteurs des documents inventés, remis à zéro par `monde`. */
let seq = 0;
let ecrits = 0;
let horloge = NOW;
/** Cinq minutes entre deux documents : plus que la marge du remplissage. */
const doc = (table: string, champs: Record<string, unknown>): MemoryDoc => {
  seq += 1;
  return {
    _id: `${table}_${String(seq).padStart(6, "0")}`,
    _creationTime: NOW - 400 * DAY + seq * 5 * 60_000,
    ...champs,
  };
};

/** Les cibles d'une mission — publiées ou non, sur une à trois plateformes. */
function cibles(h: Hasard, creatorId: string, pPubliee: number) {
  return ["TikTok", "Instagram", "YouTube"].slice(0, 1 + h.entier(3)).map((platform) => ({
    platform,
    accountId: `comptes_${platform.toLowerCase()}_${creatorId}`,
    ...(h.pile(pPubliee) ? { publishedAt: uneDate(h), publishedUrl: `https://exemple.test/${platform}` } : {}),
  }));
}

/**
 * Les formes de mission que l'activité distingue : rien de publié, legacy
 * seul, cibles publiées, cibles non publiées + legacy (le legacy compte),
 * cibles publiées + legacy (il ne compte pas), cibles vides + legacy.
 */
function champsDeMission(h: Hasard, creatorId: string): Record<string, unknown> {
  const forme = h.entier(6);
  const legacy = { publishedAt: uneDate(h) };
  switch (forme) {
    case 0:
      return { status: "assigned", targets: cibles(h, creatorId, 0) };
    case 1:
      return { status: "published", ...legacy };
    case 2:
      return { status: "published", targets: cibles(h, creatorId, 0.7) };
    case 3:
      return { status: "paid", targets: cibles(h, creatorId, 0), ...legacy };
    case 4:
      return { status: "published", targets: cibles(h, creatorId, 1), ...legacy };
    default:
      return { status: "validated", targets: [], ...legacy };
  }
}

function mission(t: Monde, h: Hasard, projectId: string, creatorId: string) {
  const a = doc("assignments", {
    projectId,
    creatorId,
    createdAt: NOW - 60 * DAY,
    dueDate: NOW - 10 * DAY,
    instructions: CONSIGNE,
    ...champsDeMission(h, creatorId),
  });
  t.assignments.push(a);
  return a;
}

/**
 * Un projet de `fiches` créatrices, ses comptes (archivés, sans propriétaire,
 * avec pays, avec photo) et ses missions, plus un projet voisin. `bizarre` :
 * des missions qui ne collent pas à leur fiche (mission du voisin chez une
 * créatrice du projet, mission du projet chez une fiche voisine ou supprimée).
 */
function monde(graine: number, o: { fiches?: number; bizarre?: boolean } = {}) {
  seq = 0;
  ecrits = 0;
  horloge = NOW;
  const h = hasard(graine);
  const t: Monde = {
    users: [
      { _id: SUPERADMIN, _creationTime: 1, role: "superadmin", email: "super@exemple.test" },
      { _id: MANAGER, _creationTime: 2, email: "manager@exemple.test" },
      { _id: ADMIN_PROJET, _creationTime: 3, email: "admin@exemple.test" },
    ],
    memberships: [],
    creators: [],
    comptes: [],
    assignments: [],
    creatorActivity: [],
    publications: [],
  };
  const fiches = Array.from({ length: o.fiches ?? 14 }, (_, i) => {
    const c = doc("creators", {
      projectId: P,
      name: `Essai ${String(i + 1).padStart(2, "0")}`,
      email: `essai${i}@exemple.test`,
      status: "active",
      createdAt: NOW - 200 * DAY,
      ...(i % 4 === 0 ? { timezone: "Europe/Paris", timezoneSource: "confirmed" } : {}),
    });
    t.creators.push(c);
    return c;
  });
  const voisine = doc("creators", { projectId: AUTRE, name: "Voisine", email: "voisine@exemple.test", status: "active", createdAt: NOW - 90 * DAY });
  t.creators.push(voisine);
  t.memberships.push(
    doc("memberships", { userId: MANAGER, projectId: P, roles: ["manager"], creatorScope: fiches.filter((_, i) => i % 3 === 0).map((c) => c._id) }),
    doc("memberships", { userId: ADMIN_PROJET, projectId: P, roles: ["admin"] }),
  );
  for (const [i, c] of fiches.entries()) {
    for (let k = 0; k < h.entier(4); k++) {
      t.comptes.push(
        doc("comptes", {
          projectId: P,
          creatorId: c._id,
          handle: `@essai_${i}_${k}`,
          plateforme: k === 0 ? "TikTok" : "Instagram",
          status: h.pile(0.25) ? "archived" : "active",
          notes: "",
          ...(h.pile(0.5) ? { targetCountry: h.choisir(["FR", "US", "BR"]) } : {}),
          ...(k === 0 && h.pile(0.5) ? { avatar: { storageId: `_storage_${i}` } } : {}),
        }),
      );
    }
    // Une fiche sur cinq n'a aucune mission.
    if (i % 5 === 4) continue;
    for (let k = 0; k < 1 + h.entier(9); k++) mission(t, h, P, c._id);
  }
  t.comptes.push(doc("comptes", { projectId: P, handle: "@interne", plateforme: "TikTok", status: "active", notes: "" }));
  mission(t, h, AUTRE, voisine._id);
  if (o.bizarre) {
    mission(t, h, AUTRE, fiches[1]._id);
    mission(t, h, P, voisine._id);
    mission(t, h, P, "creators_disparue");
  }
  return { t, h, fiches, voisine };
}

/** Le calcul d'AVANT, recopié tel quel (toutes les missions du projet). */
async function ancienneActivite(ctx: ProjectQueryCtx) {
  const [creators, comptes, assignments] = await Promise.all([
    ctx.db
      .query("creators")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect(),
    ctx.db
      .query("comptes")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect(),
    ctx.db
      .query("assignments")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect(),
  ]);
  const parCreatrice = summarizeCreatorActivity({ comptes, assignments });
  const scope = await creatorScopeFor(ctx, ctx.userId, ctx.projectId);
  const paysParCreatrice = new Map<string, string[]>();
  for (const compte of comptes) {
    const owner = compte.creatorId;
    const pays = compte.targetCountry;
    if (!owner || !pays) continue;
    const liste = paysParCreatrice.get(owner) ?? [];
    liste.push(pays);
    paysParCreatrice.set(owner, liste);
  }
  const visages = await faceUrlsByCreator(ctx, comptes);
  return filterByCreatorScope(creators, (c) => c._id, scope).map((c) => {
    const zone = resolveCreatorTimezone(c, paysParCreatrice.get(c._id) ?? []);
    return {
      creatorId: c._id,
      avatarUrl: visages.get(c._id) ?? null,
      ...(parCreatrice.get(c._id) ?? EMPTY_ACTIVITY),
      zone: zone.timezone,
      zoneSource: zone.source,
      zoneStored: zone.stored,
    };
  });
}

function contexte(t: Monde, userId: string) {
  const mem = memoryDb(t, { limit: null });
  const ctx = {
    db: mem.db,
    projectId: P as Id<"projects">,
    userId: userId as Id<"users">,
    storage: { getUrl: async (id: string) => `https://stockage.exemple.test/${id}` },
  };
  return { mem, ctx: ctx as unknown as ProjectQueryCtx };
}

async function avantApres(t: Monde, userId = SUPERADMIN) {
  const avant = contexte(t, userId);
  const attendu = await ancienneActivite(avant.ctx);
  const apres = contexte(t, userId);
  const obtenu = await listCreatorActivityCore(apres.ctx);
  return { attendu, obtenu, avant: avant.mem, apres: apres.mem };
}

/**
 * Une base mémoire qui ÉCRIT : insert / patch / delete appliqués au monde
 * (clés `undefined` retirées comme Convex). Chaque lecture part d'une base
 * mémoire neuve : elle met ses index en cache, et le monde a pu changer.
 */
function baseModifiable(t: Monde) {
  type Db = { get(id: string): Promise<MemoryDoc | null>; query(table: string): unknown };
  const lecture = () => memoryDb(t, { limit: null }).db as Db;
  const tableDe = (id: string) => id.slice(0, id.lastIndexOf("_"));
  const sansUndefined = (o: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
  const ecrire = (table: string, docs: MemoryDoc[]) => {
    t[table] = docs;
  };
  const trouver = (id: string) => {
    const table = tableDe(id);
    const docs = t[table] ?? [];
    const i = docs.findIndex((d) => d._id === id);
    if (i < 0) throw new Error(`${id} introuvable`);
    return { table, docs, i };
  };
  return {
    get: (id: string) => lecture().get(id),
    query: (table: string) => lecture().query(table),
    async insert(table: string, valeur: Record<string, unknown>) {
      ecrits += 1;
      horloge += 1;
      const d = { ...sansUndefined(valeur), _id: `${table}_n${ecrits}`, _creationTime: horloge } as MemoryDoc;
      ecrire(table, [...(t[table] ?? []), d]);
      return d._id;
    },
    async patch(id: string, valeur: Record<string, unknown>) {
      const { table, docs, i } = trouver(id);
      const suivant = sansUndefined({ ...docs[i], ...valeur }) as MemoryDoc;
      ecrire(table, docs.map((d, j) => (j === i ? suivant : d)));
    },
    async delete(id: string) {
      const { table, docs, i } = trouver(id);
      ecrire(table, docs.filter((_, j) => j !== i));
    },
  };
}
type Ecriture = Parameters<typeof insererMission>[0];
const ecriture = (t: Monde) => ({ db: baseModifiable(t) }) as unknown as Ecriture;

/** Le recalcul COMPLET d'une ligne : toutes les missions du projet, l'ancienne règle. */
function recalcul(t: Monde, projectId: unknown, creatorId: unknown) {
  const a = summarizeCreatorActivity({
    comptes: [],
    assignments: t.assignments.filter((m) => m.projectId === projectId) as never,
  }).get(creatorId as string);
  return { publications: a?.publications ?? 0, lastPostAt: a?.lastPostAt ?? null };
}

/** Chaque ligne tenue égale le recalcul complet ; une seule ligne par fiche. */
function verifierLignes(t: Monde, contexteMsg: string) {
  const cles = new Set<string>();
  for (const l of t.creatorActivity) {
    const cle = `${String(l.projectId)}|${String(l.creatorId)}`;
    expect(cles.has(cle), `${contexteMsg} : deux lignes pour ${cle}`).toBe(false);
    cles.add(cle);
    expect(
      { cle, publications: l.publications, lastPostAt: l.lastPostAt },
      contexteMsg,
    ).toEqual({ cle, ...recalcul(t, l.projectId, l.creatorId) });
  }
}

/** Le remplissage par le VRAI handler, pages enchaînées comme le planificateur. */
async function remplirTout(t: Monde, args: Record<string, unknown> = {}) {
  const db = baseModifiable(t);
  const file: unknown[] = [args];
  const passages: { fiches: number; posees: number; corrigees: number }[] = [];
  while (file.length > 0) {
    if (passages.length > 200) throw new Error("le remplissage ne s'arrête pas");
    const suite = file.shift();
    const ctx = {
      db,
      scheduler: {
        runAfter: async (_delai: number, _fn: unknown, a: unknown) => {
          file.push(a);
        },
      },
    };
    passages.push((await handler(remplirActiviteCreatrices)(ctx, suite)) as (typeof passages)[number]);
  }
  return passages;
}

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterAll(() => {
  vi.useRealTimers();
});

describe("Écran Créateurs (listCreatorActivityCore) : l'activité tenue au lieu de toutes les missions", () => {
  it("sans aucune ligne (avant le remplissage) : la même sortie, au caractère près, pour chaque rôle", async () => {
    for (const graine of [1, 2, 3]) {
      const { t } = monde(graine, { bizarre: graine === 3 });
      for (const userId of [SUPERADMIN, ADMIN_PROJET, MANAGER]) {
        const { attendu, obtenu } = await avantApres(t, userId);
        expect(JSON.stringify(obtenu)).toBe(JSON.stringify(attendu));
      }
    }
  });

  it("sans ligne, un manager restreint : seules les missions de SES créatrices sont lues", async () => {
    const { t, fiches } = monde(4);
    const { attendu, obtenu, avant, apres } = await avantApres(t, MANAGER);
    expect(JSON.stringify(obtenu)).toBe(JSON.stringify(attendu));
    const siennes = new Set(fiches.filter((_, i) => i % 3 === 0).map((c) => c._id));
    expect(apres.bytesByTable().assignments).toBe(poids(t.assignments.filter((a) => siennes.has(a.creatorId as string))));
    expect(apres.bytes()).toBeLessThan(avant.bytes());
  });

  it("une partie des lignes posées : la même sortie, y compris avec des missions qui ne collent pas à leur fiche", async () => {
    for (const graine of [5, 6]) {
      const { t, fiches } = monde(graine, { bizarre: true });
      const ctx = ecriture(t);
      for (const c of fiches.filter((_, i) => i % 2 === 0)) {
        expect(await remplirActivite(ctx, c as never)).toBe("posee");
      }
      verifierLignes(t, `graine ${graine}`);
      for (const userId of [SUPERADMIN, MANAGER]) {
        const { attendu, obtenu } = await avantApres(t, userId);
        expect(JSON.stringify(obtenu)).toBe(JSON.stringify(attendu));
      }
    }
  });

  it("toutes les lignes posées : la même sortie, et plus une seule mission lue", async () => {
    const { t } = monde(7, { fiches: 40 });
    const avantRemplissage = await avantApres(t);
    await remplirTout(t);
    const { attendu, obtenu, avant, apres } = await avantApres(t);
    expect(JSON.stringify(obtenu)).toBe(JSON.stringify(attendu));
    expect(JSON.stringify(obtenu)).toBe(JSON.stringify(avantRemplissage.obtenu));
    expect(apres.bytesByTable().assignments).toBeUndefined();
    expect(apres.bytesByTable().creatorActivity).toBe(poids(t.creatorActivity.filter((l) => l.projectId === P)));
    expect(apres.bytes()).toBeLessThan(avant.bytes() / 3);
    expect(apres.reads()).toBeLessThan(avant.reads());
    console.log(
      `[listCreatorActivity] 40 fiches : ${Math.round(avant.bytes() / 1024)} Ko lus → ${Math.round(apres.bytes() / 1024)} Ko (${avant.reads()} → ${apres.reads()} documents ; missions ${Math.round((avant.bytesByTable().assignments ?? 0) / 1024)} Ko → 0)`,
    );
  });

  it("une fiche supprimée : sa ligne part avec, la sortie reste la même", async () => {
    const { t, fiches } = monde(8);
    await remplirTout(t);
    const ctx = ecriture(t);
    const partie = fiches[2];
    await oublierActivite(ctx, P as Id<"projects">, partie._id as Id<"creators">);
    await ctx.db.delete(partie._id as Id<"creators">);
    expect(t.creatorActivity.some((l) => l.creatorId === partie._id)).toBe(false);
    expect(t.creatorActivity).toHaveLength(fiches.length);
    const { attendu, obtenu } = await avantApres(t);
    expect(JSON.stringify(obtenu)).toBe(JSON.stringify(attendu));
  });
});

describe("Remplissage (creators.remplirActiviteCreatrices, le vrai handler)", () => {
  it("pose une ligne juste par fiche, par pages enchaînées ; idempotent ; ensuite presque rien à lire", async () => {
    const { t, fiches, voisine } = monde(9, { fiches: 45, bizarre: true });
    const passages = await remplirTout(t);
    expect(passages.length).toBeGreaterThan(2);
    expect(passages.reduce((n, p) => n + p.posees, 0)).toBe(fiches.length + 1);
    expect(t.creatorActivity).toHaveLength(fiches.length + 1);
    expect(t.creatorActivity.find((l) => l.creatorId === voisine._id)?.projectId).toBe(AUTRE);
    verifierLignes(t, "après remplissage");

    // Le passage horaire suivant : rien à poser, et une poignée de documents lus.
    const mem = memoryDb(t, { limit: null });
    const lus = await handler(remplirActiviteCreatrices)(
      { db: mem.db, scheduler: { runAfter: async () => { throw new Error("rien à enchaîner"); } } },
      {},
    );
    expect(lus).toEqual({ fiches: 1, posees: 0, corrigees: 0 });
    expect(mem.reads()).toBeLessThanOrEqual(3);

    // Une fiche créée ensuite est prise au passage suivant.
    const ctx = ecriture(t);
    const nouvelle = await ctx.db.insert("creators", { projectId: P, name: "Nouvelle", email: "nouvelle@exemple.test", status: "active", createdAt: NOW } as never);
    await insererMission(ctx, { projectId: P, creatorId: nouvelle, status: "published", publishedAt: NOW - DAY } as never);
    expect((await remplirTout(t)).reduce((n, p) => n + p.posees, 0)).toBe(1);
    verifierLignes(t, "fiche nouvelle");

    // Une fiche née juste AVANT la dernière remplie (sa transaction a validé
    // après le passage) : la marge du curseur la rattrape.
    const plusRecente = Math.max(...t.creatorActivity.map((l) => l.remplissage as number));
    t.creators.push({ _id: "creators_tardive", _creationTime: plusRecente - 30_000, projectId: P, name: "Tardive", email: "tardive@exemple.test", status: "active", createdAt: NOW });
    expect((await remplirTout(t)).reduce((n, p) => n + p.posees, 0)).toBe(1);
    expect(t.creatorActivity.some((l) => l.creatorId === "creators_tardive")).toBe(true);
  });

  it("des fiches nées à la même milliseconde ne sont ni sautées ni relues sans fin", async () => {
    const { t } = monde(10, { fiches: 3 });
    const meme = NOW - DAY;
    for (let i = 0; i < 47; i++) {
      t.creators.push({ _id: `creators_jumelle${String(i).padStart(2, "0")}`, _creationTime: meme, projectId: P, name: `Jumelle ${i}`, email: `j${i}@exemple.test`, status: "active", createdAt: meme });
    }
    await remplirTout(t);
    expect(t.creatorActivity).toHaveLength(t.creators.length);
    // Le passage horaire repart de cette milliseconde : il relit les jumelles, n'en repose aucune.
    const passages = await remplirTout(t);
    expect(passages.reduce((n, p) => n + p.posees, 0)).toBe(0);
    expect(passages.length).toBeLessThanOrEqual(4);
  });

  it("le contrôle (`recalculer`) corrige une ligne fausse et le dit ; sans lui, une ligne posée n'est pas relue", async () => {
    const { t, fiches } = monde(11);
    await remplirTout(t);
    const fausse = t.creatorActivity.find((l) => l.creatorId === fiches[0]._id)!;
    t.creatorActivity = t.creatorActivity.map((l) => (l === fausse ? { ...l, publications: 999 } : l));
    expect((await remplirTout(t, { depuis: 0 })).reduce((n, p) => n + p.corrigees + p.posees, 0)).toBe(0);
    const passages = await remplirTout(t, { depuis: 0, recalculer: true });
    expect(passages.reduce((n, p) => n + p.corrigees, 0)).toBe(1);
    verifierLignes(t, "après contrôle");
  });
});

describe("Activité tenue : chaque écriture de mission passée par les helpers garde les lignes justes", () => {
  it("ajusterActivite : les cas qui se déduisent, et ceux qui demandent un recalcul", () => {
    const l = { publications: 4, lastPostAt: 100 };
    expect(ajusterActivite(l, [], [120])).toEqual({ publications: 5, lastPostAt: 120 });
    expect(ajusterActivite(l, [], [80])).toEqual({ publications: 5, lastPostAt: 100 });
    expect(ajusterActivite(l, [80], [])).toEqual({ publications: 3, lastPostAt: 100 });
    expect(ajusterActivite(l, [100], [130])).toEqual({ publications: 4, lastPostAt: 130 });
    expect(ajusterActivite(l, [100], [100])).toEqual({ publications: 4, lastPostAt: 100 });
    // Le plus récent part et rien d'aussi récent n'arrive : le suivant est dans les missions.
    expect(ajusterActivite(l, [100], [])).toBeNull();
    expect(ajusterActivite(l, [100], [90])).toBeNull();
    expect(ajusterActivite({ publications: 0, lastPostAt: null }, [], [50])).toEqual({ publications: 1, lastPostAt: 50 });
    expect(ajusterActivite({ publications: 0, lastPostAt: null }, [50], [])).toBeNull();
  });

  it("deux cibles publiées à la même date : en dépublier une retire UNE publication", async () => {
    const { t, fiches } = monde(31, { fiches: 2 });
    const ctx = ecriture(t);
    const c = fiches[0];
    const d = NOW - 2 * DAY;
    const deux = ["TikTok", "Instagram"].map((platform) => ({ platform, accountId: `comptes_${platform}`, publishedAt: d, publishedUrl: `https://exemple.test/${platform}` }));
    const id = await insererMission(ctx, { projectId: P, creatorId: c._id, createdAt: NOW, instructions: "x", status: "published", targets: deux } as never);
    await remplirActivite(ctx, c as never);
    const avant = t.creatorActivity.find((l) => l.creatorId === c._id)!.publications as number;
    const nue = sans(deux[1], "publishedAt", "publishedUrl");
    await patcherMission(ctx, id as never, { targets: [deux[0], nue] } as never);
    const ligne = t.creatorActivity.find((l) => l.creatorId === c._id)!;
    expect(ligne.publications).toBe(avant - 1);
    expect({ publications: ligne.publications, lastPostAt: ligne.lastPostAt }).toEqual(recalcul(t, P, c._id as string));
  });

  it("des centaines d'écritures au hasard (création, publication, retrait, legacy, réassignation, projet, suppression)", async () => {
    let ajustements = 0;
    for (const graine of [21, 22, 23, 24, 25, 26]) {
      const { t, h, fiches, voisine } = monde(graine, { fiches: 8 });
      const ctx = ecriture(t);
      // Une moitié remplie d'emblée, l'autre au fil de l'eau.
      for (const c of fiches.filter((_, i) => i % 2 === 0)) await remplirActivite(ctx, c as never);
      const toutes = [...fiches, voisine];
      const uneMission = () => h.choisir(t.assignments);
      const cibleDe = (a: MemoryDoc) => (a.targets as Record<string, unknown>[] | undefined) ?? [];
      const ops: [string, () => Promise<unknown>][] = [
        ["création", () => { const c = h.choisir(toutes); return insererMission(ctx, { projectId: c.projectId, creatorId: c._id, createdAt: NOW, instructions: "x", ...champsDeMission(h, c._id) } as never); }],
        ["publication d'une cible", () => { const a = uneMission(); const ts = cibleDe(a); if (ts.length === 0) return patcherMission(ctx, a._id as never, { targets: cibles(h, a.creatorId as string, 1) } as never); const k = h.entier(ts.length); return patcherMission(ctx, a._id as never, { targets: ts.map((x, i) => (i === k ? { ...x, publishedAt: uneDate(h) } : x)) } as never); }],
        // Plusieurs cibles publiées à la MÊME date : une seule qui part ne
        // retire qu'une publication (différence de multiensembles).
        ["dates en double", () => { const a = uneMission(); const ts = cibleDe(a); const d = uneDate(h); const doublees = (ts.length >= 2 ? ts : cibles(h, a.creatorId as string, 1).concat(cibles(h, a.creatorId as string, 1))).map((x) => ({ ...x, publishedAt: d, publishedUrl: "https://exemple.test/d" })); return patcherMission(ctx, a._id as never, { targets: doublees } as never); }],
        ["dépublication d'une cible", () => { const a = uneMission(); const ts = cibleDe(a); const k = h.entier(Math.max(1, ts.length)); return patcherMission(ctx, a._id as never, { targets: ts.map((x, i) => { return i === k ? sans(x, "publishedAt") : x; }) } as never); }],
        ["retrait d'une cible", () => { const a = uneMission(); const ts = cibleDe(a); const k = h.entier(Math.max(1, ts.length)); return patcherMission(ctx, a._id as never, { targets: ts.filter((_, i) => i !== k) } as never); }],
        ["ajout d'une cible", () => { const a = uneMission(); return patcherMission(ctx, a._id as never, { targets: [...cibleDe(a), ...cibles(h, a.creatorId as string, 0.5).slice(0, 1)] } as never); }],
        ["cibles effacées", () => patcherMission(ctx, uneMission()._id as never, { targets: h.pile() ? undefined : [] } as never)],
        ["legacy posé ou effacé", () => patcherMission(ctx, uneMission()._id as never, { publishedAt: h.pile() ? uneDate(h) : undefined } as never)],
        ["réassignation", () => patcherMission(ctx, uneMission()._id as never, { creatorId: h.choisir(toutes)._id } as never)],
        ["changement de projet", () => patcherMission(ctx, uneMission()._id as never, { projectId: h.choisir([P, AUTRE]) } as never)],
        ["patch neutre", () => patcherMission(ctx, uneMission()._id as never, { status: "video_submitted" } as never)],
        ["tout à la fois", () => { const a = uneMission(); const c = h.choisir(toutes); return patcherMission(ctx, a._id as never, { creatorId: c._id, projectId: c.projectId, ...champsDeMission(h, c._id) } as never); }],
        ["suppression", () => supprimerMission(ctx, uneMission()._id as never)],
        ["remplissage d'une fiche", () => remplirActivite(ctx, h.choisir(toutes) as never)],
      ];
      for (let pas = 0; pas < 160; pas++) {
        if (t.assignments.length < 5) await ops[0][1]();
        const [nom, faire] = h.choisir(ops);
        const avantPas = JSON.stringify(t.creatorActivity);
        await faire();
        if (JSON.stringify(t.creatorActivity) !== avantPas) ajustements += 1;
        verifierLignes(t, `graine ${graine}, pas ${pas} (${nom})`);
      }
      for (const userId of [SUPERADMIN, MANAGER]) {
        const { attendu, obtenu } = await avantApres(t, userId);
        expect(JSON.stringify(obtenu)).toBe(JSON.stringify(attendu));
      }
    }
    // Le test ne prouve rien si les lignes ne bougent jamais.
    expect(ajustements).toBeGreaterThan(200);
  });

  it("les migrations de missions (vrais handlers) : statuts legacy, puis passage aux cibles", async () => {
    const { t, fiches } = monde(31);
    // Des missions d'avant : validées sans date de publication, mono-compte.
    for (const [i, c] of fiches.slice(0, 6).entries()) {
      const compte = doc("comptes", { projectId: P, creatorId: c._id, handle: `@ancien_${i}`, plateforme: "TikTok", status: "active", notes: "" });
      t.comptes.push(compte);
      t.assignments.push(
        doc("assignments", { projectId: P, creatorId: c._id, status: "validated", createdAt: NOW - 5 * DAY, submittedUrl: "https://exemple.test/v", submittedAt: NOW - (i % 2 === 0 ? 1 : 90) * DAY, accountId: compte._id, instructions: CONSIGNE }),
        doc("assignments", { projectId: P, creatorId: c._id, status: "published", createdAt: NOW - 9 * DAY, accountId: compte._id, publishedUrl: "https://exemple.test/w", publishedAt: NOW - 3 * DAY, instructions: CONSIGNE }),
      );
    }
    await remplirTout(t);
    const avant = fiches.map((c) => recalcul(t, P, c._id));
    const ctx = ecriture(t);
    await handler(migrateAssignmentStatuses)(ctx, {});
    verifierLignes(t, "après migrateAssignmentStatuses");
    // La migration a bien changé l'activité (sinon ce test ne prouverait rien).
    expect(fiches.map((c) => recalcul(t, P, c._id))).not.toEqual(avant);
    await handler(migrateAssignmentsToTargets)(ctx, {});
    verifierLignes(t, "après migrateAssignmentsToTargets");
    const { attendu, obtenu } = await avantApres(t);
    expect(JSON.stringify(obtenu)).toBe(JSON.stringify(attendu));
  });
});
