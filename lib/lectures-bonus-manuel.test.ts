import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Doc, Id } from "../convex/_generated/dataModel";
import type { ProjectQueryCtx } from "../convex/functions";
import { bonusManuelPossible, listValidatedForBonus } from "../convex/assignments";
import { assignmentViewsAndMetrics } from "../convex/pricing";
import { memoryDb, type MemoryDoc } from "./convex-memory-db";

/**
 * « Bonus de vues » (écran Validation) : seules les vidéos publiées SANS barème
 * y sont proposées. La query relisait TOUTES les publiées du projet pour les
 * écarter au filtre — 2,26 Mo par appel le 16/12/2026, pour rendre `[]` : toutes
 * les vidéos publiées de la prod ont un barème. Elle lit désormais par l'index
 * `by_project_status_pricing`, sur `pricingSnapshot.pricingId` absent.
 *
 * Chaque test compare la sortie à celle du calcul d'avant (recopié tel quel
 * ci-dessous) et pèse ce qui a été lu. Données inventées.
 */

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-10T14:20:00Z");
const P = "projects_principal";
const AUTRE = "projects_voisin";
const ADMIN = "users_admin";

let seq = 0;
const doc = (table: string, champs: Record<string, unknown>): MemoryDoc => {
  seq += 1;
  return {
    _id: `${table}_${String(seq).padStart(6, "0")}`,
    _creationTime: NOW - 200 * DAY + seq * 1_000,
    ...champs,
  };
};

/** Le texte de mission : c'est lui qui fait le poids d'une assignation. */
const CONSIGNE =
  "Ouvre sur la capture de l'échange, laisse 2 s, puis la réaction face caméra. ".repeat(8);

type Monde = Record<string, MemoryDoc[]>;

function mondeVide(): Monde {
  return {
    projects: [
      { _id: P, _creationTime: 1, slug: "principal", name: "Principal", payCurrency: "eur" },
      { _id: AUTRE, _creationTime: 2, slug: "voisin", name: "Voisin", payCurrency: "eur" },
    ],
    users: [{ _id: ADMIN, _creationTime: 1, role: "superadmin", email: "admin@exemple.test" }],
    creators: [],
    formats: [],
    pricings: [],
    assignments: [],
    publications: [],
    metricSnapshots: [],
    comptes: [],
    payments: [],
  };
}

const PLATEFORMES = ["TikTok", "Instagram"] as const;

/** Une publication suivie (ou pas encore relevée) d'une mission. */
function publication(
  t: Monde,
  projectId: string,
  plateforme: string,
  datePubli: number,
  releve: { vues: number; likes: number } | null,
  extra: Record<string, unknown> = {},
): MemoryDoc {
  const p = doc("publications", {
    projectId,
    carouselId: `S${String(seq + 1).padStart(3, "0")}`,
    mediaType: "short",
    plateforme,
    compte: `@compte.${plateforme.toLowerCase()}_${seq}`,
    datePubli,
    postUrl: `https://exemple.test/p/${seq}`,
    postKey: `k${seq}`,
    ...(releve
      ? {
          vuesLatest: releve.vues,
          likesLatest: releve.likes,
          latestSnapshotAt: Math.min(NOW - 3_600_000, datePubli + 40 * DAY),
        }
      : {}),
    ...extra,
  });
  t.publications.push(p);
  if (releve !== null && NOW - datePubli > 31 * DAY) {
    // Fenêtre de paie close : le relevé de la fenêtre est lu par index.
    t.metricSnapshots.push(
      doc("metricSnapshots", {
        projectId,
        publicationId: p._id,
        capturedAt: datePubli + 20 * DAY + 7_200_000,
        vues: Math.round(releve.vues * 0.83),
        likes: Math.round(releve.likes * 0.8),
      }),
    );
  }
  return p;
}

/** Une mission publiée, une publication par plateforme. */
function missionPubliee(
  t: Monde,
  o: {
    projectId?: string;
    creatorId: string;
    formatId?: string;
    pricingId?: string;
    status?: string;
    publieIlYa: number;
    releve: { vues: number; likes: number } | null;
    /** Cibles sans publication (mission d'avant les cibles). */
    ciblesSansPublication?: boolean;
    sansCible?: boolean;
    creatorNameSnapshot?: string;
    warmupInstagram?: boolean;
  },
): MemoryDoc {
  const projectId = o.projectId ?? P;
  const datePubli = NOW - o.publieIlYa * DAY - 5 * 3_600_000;
  const targets = o.sansCible
    ? undefined
    : PLATEFORMES.map((plateforme) => {
        const pub = o.ciblesSansPublication
          ? null
          : publication(
              t,
              projectId,
              plateforme,
              datePubli,
              o.releve,
              plateforme === "Instagram" && o.warmupInstagram ? { isWarmup: true } : {},
            );
        return {
          platform: plateforme,
          accountId: `comptes_${plateforme.toLowerCase()}_${o.creatorId}`,
          ...(pub ? { publicationId: pub._id, publishedAt: datePubli, publishedUrl: pub.postUrl } : {}),
        };
      });
  const a = doc("assignments", {
    projectId,
    creatorId: o.creatorId,
    ...(o.formatId ? { formatId: o.formatId } : {}),
    status: o.status ?? "published",
    dueDate: datePubli + DAY,
    createdAt: datePubli - 3 * DAY,
    publishedAt: datePubli,
    instructions: CONSIGNE,
    rateSnapshot: { basePerPost: 18.5, viewBonusPer1k: 0.42 },
    ...(o.pricingId
      ? {
          pricingSnapshot: {
            pricingId: o.pricingId,
            currency: "eur",
            montantFixe: 412.5,
            nbVideosCible: 24,
            tauxCPM: 1.35,
            seuilBonusVues: 150_000,
            montantBonus: 75,
          },
        }
      : {}),
    ...(targets ? { targets } : {}),
    ...(o.ciblesSansPublication ? { publicationId: publication(t, projectId, "TikTok", datePubli, o.releve)._id } : {}),
    ...(o.creatorNameSnapshot ? { creatorNameSnapshot: o.creatorNameSnapshot } : {}),
  });
  t.assignments.push(a);
  return a;
}

/**
 * Le monde de la prod : des centaines de vidéos publiées, toutes avec un barème,
 * plus — si demandé — les cas de bord d'une mission legacy (sans barème).
 */
function monde(o: { avecBareme: number; legacy: boolean }) {
  seq = 0;
  const t = mondeVide();
  const noms = ["Clémence Aubry-Saint", "Yasmine El Idrissi", "Margaux Le Floch", "Nora Belkacem"];
  const creators = noms.map((name, i) => {
    const c = doc("creators", {
      projectId: P,
      name,
      email: `createur${i}@exemple.test`,
      status: "active",
      createdAt: NOW - 180 * DAY,
    });
    t.creators.push(c);
    return c;
  });
  const voisine = doc("creators", { projectId: AUTRE, name: "Lou Garnier", email: "lou@exemple.test", status: "active", createdAt: NOW - 90 * DAY });
  t.creators.push(voisine);
  const formats = ["Réaction capture", "Face caméra 3 temps"].map((name) => {
    const f = doc("formats", { projectId: P, name, type: "short" });
    t.formats.push(f);
    return f;
  });
  const pricing = doc("pricings", { projectId: P, name: "Barème décembre", currency: "eur", montantFixe: 412.5, nbVideosCible: 24, tauxCPM: 1.35 });
  t.pricings.push(pricing);

  const cas: Record<string, MemoryDoc> = {};
  // Les vidéos à barème, entrelacées avec les legacy dans l'ordre de création.
  const aBareme = (n: number) => {
    for (let i = 0; i < n; i++) {
      missionPubliee(t, {
        creatorId: creators[i % creators.length]._id,
        pricingId: pricing._id,
        publieIlYa: 2 + (i % 70),
        releve: i % 9 === 0 ? null : { vues: 1_200 + ((i * 7_919) % 240_000), likes: 31 + (i % 400) },
      });
    }
  };
  aBareme(Math.floor(o.avecBareme / 2));
  if (o.legacy) {
    // Sans relevé : proposée, mais APRÈS celles qui en ont un.
    cas.sansReleve = missionPubliee(t, { creatorId: creators[1]._id, formatId: formats[1]._id, publieIlYa: 1, releve: null });
    // Relevée, fenêtre de paie close (relevé de fenêtre lu), bonus déjà crédité.
    cas.avecBonus = missionPubliee(t, { creatorId: creators[0]._id, formatId: formats[0]._id, publieIlYa: 45, releve: { vues: 187_342, likes: 9_214 } });
    // Cibles sans publication : écartée (rien à relever), avant comme après.
    cas.ciblesVides = missionPubliee(t, { creatorId: creators[2]._id, formatId: formats[0]._id, publieIlYa: 12, releve: { vues: 4_310, likes: 122 }, ciblesSansPublication: true });
    // Aucune cible : écartée.
    cas.sansCible = missionPubliee(t, { creatorId: creators[2]._id, publieIlYa: 9, releve: null, sansCible: true });
    // Non publiées, sans barème : hors liste.
    cas.aPublier = missionPubliee(t, { creatorId: creators[3]._id, formatId: formats[0]._id, status: "to_publish", publieIlYa: 0, releve: null });
    cas.annulee = missionPubliee(t, { creatorId: creators[3]._id, formatId: formats[1]._id, status: "cancelled", publieIlYa: 30, releve: null });
    cas.payee = missionPubliee(t, { creatorId: creators[0]._id, formatId: formats[1]._id, status: "paid", publieIlYa: 60, releve: { vues: 52_000, likes: 1_880 } });
    // Un autre projet : hors liste.
    cas.voisine = missionPubliee(t, { projectId: AUTRE, creatorId: voisine._id, publieIlYa: 6, releve: { vues: 8_800, likes: 301 } });
  }
  aBareme(o.avecBareme - Math.floor(o.avecBareme / 2));
  if (o.legacy) {
    // Fiche supprimée (nom figé), format supprimé, une chauffe Instagram.
    cas.ficheSupprimee = missionPubliee(t, {
      creatorId: "creators_supprimee",
      formatId: "formats_supprime",
      creatorNameSnapshot: "Inès Morel-Vidal",
      publieIlYa: 4,
      releve: { vues: 23_517, likes: 1_004 },
      warmupInstagram: true,
    });
    // Récente, relevée.
    cas.recente = missionPubliee(t, { creatorId: creators[3]._id, formatId: formats[1]._id, publieIlYa: 3, releve: { vues: 61_250, likes: 2_407 } });
    t.payments.push(
      doc("payments", {
        projectId: P,
        creatorId: creators[0]._id,
        period: "2026-11",
        status: "accruing",
        totalDue: 31.17,
        createdAt: NOW - 40 * DAY,
        lineItems: [
          { kind: "base", assignmentId: cas.avecBonus._id, amount: 18.5, label: "Base" },
          { kind: "bonus", assignmentId: cas.avecBonus._id, amount: 12.67, label: "Bonus vues" },
        ],
      }),
      doc("payments", {
        projectId: AUTRE,
        creatorId: voisine._id,
        period: "2026-12",
        status: "accruing",
        totalDue: 9.4,
        createdAt: NOW - 5 * DAY,
        lineItems: [{ kind: "bonus", assignmentId: cas.voisine._id, amount: 9.4, label: "Bonus vues" }],
      }),
    );
  }
  return { t, cas };
}

/** Le calcul d'AVANT, recopié tel quel (lecture de toutes les publiées du projet). */
async function ancienneListe(ctx: ProjectQueryCtx) {
  const validated = (
    await ctx.db
      .query("assignments")
      .withIndex("by_project_status", (q) =>
        q.eq("projectId", ctx.projectId).eq("status", "published"),
      )
      .collect()
  ).filter(
    (a) =>
      bonusManuelPossible(a) &&
      (a.targets ?? []).some((t) => t.publicationId !== undefined),
  );
  if (validated.length === 0) return [];
  const [creators, formats, payments] = await Promise.all([
    ctx.db.query("creators").withIndex("by_project", (q) => q.eq("projectId", ctx.projectId)).collect(),
    ctx.db.query("formats").withIndex("by_project", (q) => q.eq("projectId", ctx.projectId)).collect(),
    ctx.db.query("payments").withIndex("by_project_period", (q) => q.eq("projectId", ctx.projectId)).collect(),
  ]);
  const creatorMap = new Map(creators.map((c) => [c._id, c.name]));
  const formatMap = new Map(formats.map((f) => [f._id, f.name]));
  const bonusByAssignment = new Map<string, number>();
  for (const p of payments) {
    for (const li of p.lineItems) {
      if (li.kind === "bonus" && li.assignmentId) bonusByAssignment.set(li.assignmentId, li.amount);
    }
  }
  const rows = await Promise.all(
    validated.map(async (a) => {
      const pubIds = (a.targets ?? [])
        .map((t) => t.publicationId)
        .filter((p): p is Id<"publications"> => p !== undefined);
      const { payableViews, hasMetrics } = await assignmentViewsAndMetrics(ctx, a);
      return {
        assignmentId: a._id,
        creatorName: creatorMap.get(a.creatorId) ?? a.creatorNameSnapshot ?? "—",
        formatName: a.formatId ? (formatMap.get(a.formatId) ?? "—") : "—",
        postCount: pubIds.length,
        latestViews: hasMetrics ? payableViews : null,
        hasSnapshot: hasMetrics,
        existingBonus: bonusByAssignment.get(a._id) ?? null,
      };
    }),
  );
  return rows.sort((x, y) => Number(y.hasSnapshot) - Number(x.hasSnapshot));
}

type Ligne = Awaited<ReturnType<typeof ancienneListe>>[number];
type Handler = { _handler: (ctx: unknown, args: unknown) => Promise<unknown> };
const nouvelleListe = (ctx: ProjectQueryCtx) =>
  (listValidatedForBonus as unknown as Handler)._handler(ctx, { projectId: P }) as Promise<Ligne[]>;

function contexte(t: Monde) {
  const mem = memoryDb(t, { limit: null });
  const ctx = {
    db: mem.db,
    projectId: P as Id<"projects">,
    userId: ADMIN as Id<"users">,
    auth: { getUserIdentity: async () => ({ subject: `${ADMIN}|session`, tokenIdentifier: "t", issuer: "i" }) },
  };
  return { mem, ctx: ctx as unknown as ProjectQueryCtx };
}

const poids = (docs: readonly MemoryDoc[]) => docs.reduce((n, d) => n + JSON.stringify(d).length, 0);

async function avantApres(t: Monde) {
  const avant = contexte(t);
  const attendu = await ancienneListe(avant.ctx);
  const apres = contexte(t);
  const obtenu = await nouvelleListe(apres.ctx);
  return { attendu, obtenu, avant: avant.mem, apres: apres.mem };
}

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterAll(() => {
  vi.useRealTimers();
});

describe("Bonus de vues (listValidatedForBonus) : lu par l'index des publiées sans barème", () => {
  it("avec des missions legacy : la même liste qu'avant, dans le même ordre", async () => {
    const { t, cas } = monde({ avecBareme: 120, legacy: true });
    const { attendu, obtenu } = await avantApres(t);
    expect(obtenu).toEqual(attendu);
    // Présence ET absence, sur le monde où chacune doit se voir.
    expect(obtenu.map((r) => r.assignmentId)).toEqual([
      cas.avecBonus._id,
      cas.ficheSupprimee._id,
      cas.recente._id,
      cas.sansReleve._id,
    ]);
    const parId = new Map(obtenu.map((r) => [r.assignmentId as string, r]));
    expect(parId.get(cas.avecBonus._id)).toMatchObject({
      creatorName: "Clémence Aubry-Saint",
      formatName: "Réaction capture",
      postCount: 2,
      hasSnapshot: true,
      existingBonus: 12.67,
    });
    expect(parId.get(cas.ficheSupprimee._id)).toMatchObject({
      creatorName: "Inès Morel-Vidal",
      formatName: "—",
      hasSnapshot: true,
      existingBonus: null,
    });
    expect(parId.get(cas.sansReleve._id)).toMatchObject({ latestViews: null, hasSnapshot: false });
  });

  it("ne lit que les publiées sans barème du projet, plus ce que la liste enrichit", async () => {
    const { t } = monde({ avecBareme: 120, legacy: true });
    const { avant, apres } = await avantApres(t);
    const legacyPubliees = t.assignments.filter(
      (a) => a.projectId === P && a.status === "published" && a.pricingSnapshot === undefined,
    );
    expect(legacyPubliees).toHaveLength(6);
    expect(apres.bytesByTable().assignments).toBe(poids(legacyPubliees));
    // Le reste de la lecture ne bouge pas : seules les assignations s'allègent
    // (la référence, appelée sans le wrapper, ne lit ni utilisateur ni projet).
    const horsAcces = ["assignments", "projects", "users"];
    const sauf = (m: Record<string, number>) =>
      Object.fromEntries(Object.entries(m).filter(([k]) => !horsAcces.includes(k)));
    expect(Object.keys(sauf(avant.bytesByTable())).sort()).toEqual(["creators", "formats", "metricSnapshots", "payments", "publications"]);
    expect(sauf(apres.bytesByTable())).toEqual(sauf(avant.bytesByTable()));
  });

  it("monde de la prod (toutes avec barème) : [] sans lire une seule assignation", async () => {
    const { t } = monde({ avecBareme: 1_600, legacy: false });
    const { attendu, obtenu, avant, apres } = await avantApres(t);
    expect(attendu).toEqual([]);
    expect(obtenu).toEqual([]);
    expect(apres.bytesByTable().assignments ?? 0).toBe(0);
    // Ne reste que le contrôle d'accès du wrapper (utilisateur, projet).
    expect(Object.keys(apres.bytesByTable()).sort()).toEqual(["projects", "users"]);
    expect(apres.reads()).toBe(2);
    // L'ancien calcul pesait toutes les publiées du projet.
    expect(avant.bytesByTable().assignments).toBe(
      poids(t.assignments.filter((a) => a.projectId === P && a.status === "published")),
    );
    console.log(
      `[listValidatedForBonus] 1 600 publiées à barème : ${Math.round(avant.bytes() / 1024)} Ko lus → ${apres.bytes()} o (${avant.reads()} → ${apres.reads()} documents)`,
    );
  });

  it("la règle de l'index est celle de bonusManuelPossible : un snapshot porte toujours son pricingId", () => {
    // L'index ne lit que `pricingSnapshot.pricingId` absent. Si la règle du bonus
    // manuel s'ouvrait à une forme de barème, la liste la perdrait sans bruit.
    const minimal = { pricingId: "pricings_000001", montantFixe: 0, nbVideosCible: 1, tauxCPM: 0, seuilBonusVues: 0, montantBonus: 0 };
    const formes: Array<Record<string, unknown> | undefined> = [
      undefined,
      minimal,
      { ...minimal, currency: "usd" },
      { ...minimal, montantFixe: 412.5, nbVideosCible: 24, tauxCPM: 1.35, seuilBonusVues: 150_000, montantBonus: 75, seuilVuesFixe: 2_500, minVuesParVideo: 300 },
    ];
    const verdicts = formes.map((pricingSnapshot) => {
      const a = { pricingSnapshot } as unknown as Doc<"assignments">;
      return [bonusManuelPossible(a), (pricingSnapshot as { pricingId?: string } | undefined)?.pricingId === undefined];
    });
    expect(verdicts).toEqual([
      [true, true],
      [false, false],
      [false, false],
      [false, false],
    ]);
  });
});
