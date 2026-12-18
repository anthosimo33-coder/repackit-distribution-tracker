import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";
import type { ProjectQueryCtx } from "../convex/functions";
import {
  readConversionAllTimeCore,
  relancerTotaux,
  reinitialiserTotaux,
  remplirTotaux,
  upsertConversionDay,
} from "../convex/conversionSync";
import {
  e2eSeedWhopMembership,
  e2eSeedWhopPayment,
  e2eUpsertWhopPayments,
  upsertWhopMemberships,
  upsertWhopPayments,
} from "../convex/whopSync";
import {
  collectProjectWhopPayments,
  readWhopSyncMarker,
} from "../convex/whopPaymentsAccess";
import { lastWhopSyncMs } from "../convex/changedFields";
import { whopNetContribution } from "../convex/whopRevenue";
import { parisDayKey } from "../convex/viewsDaily";
import {
  normalizeRef,
  refConflicts,
  shapeConversionDay,
} from "../convex/conversionAttribution";
import { memoryDb, type MemoryDb, type MemoryDoc } from "./convex-memory-db";

/**
 * Conversion all-time (`readConversionAllTime`, et l'outil MCP `acquisition`) :
 * la query sommait à chaque appel TOUT `creatorConversions`, tous les
 * `whopPayments` et tous les `whopMemberships` du projet. Les mêmes sommes sont
 * désormais tenues à l'écriture (`conversionTotauxRef` / `conversionTotauxPanier`)
 * et la lecture ne lit plus qu'elles.
 *
 * Ce que ce fichier prouve, contre le calcul d'avant recopié tel quel plus bas :
 * - la sortie est IDENTIQUE (cas fixe, 200 mondes tirés au hasard, cas que la
 *   somme exacte ne sait pas tenir → repli sur l'ancien calcul) ;
 * - la lecture ne relit plus l'historique ;
 * - après CHAQUE écriture des tables sources (jour de conversion, paiements,
 *   abonnements, semeurs e2e, changement des comptes internes, purge), les
 *   totaux tenus valent un recompte complet — y compris quand les écritures
 *   tombent au milieu du remplissage.
 *
 * Données inventées.
 */

// Comptes internes (A4) : une config de test, modifiable par cas — jamais
// celle du dépôt.
const comptesInternes = vi.hoisted(() => ({
  parSlug: {} as Record<string, { handles: string[]; whopMembershipIds: string[] }>,
}));
vi.mock("../convex/internalAccounts", async (importOriginal) => {
  const orig = await importOriginal<typeof import("../convex/internalAccounts")>();
  return {
    ...orig,
    internalAccountsFor: (slug: string) =>
      comptesInternes.parSlug[slug] ?? { handles: [], whopMembershipIds: [] },
  };
});

const HEURE = 3_600_000;
const DAY = 24 * HEURE;
const NOW = Date.parse("2026-12-17T10:40:00Z");
const DEBUT = Date.UTC(2026, 0, 1, 9);
const P = "projects_principal";
const AUTRE = "projects_voisin";
const SLUG_P = "essai-principal";
const SLUG_AUTRE = "essai-voisin";
const SECRET = "secret-de-test";
/** Délai des tests qui tirent des centaines de mondes. */
const LONG = 300_000;

type Monde = Record<string, MemoryDoc[]>;
const TABLES = [
  "projects",
  "creators",
  "creatorConversions",
  "whopPayments",
  "whopMemberships",
  "syncMarkers",
  "conversionTotauxEtat",
  "conversionTotauxRef",
  "conversionTotauxPanier",
];

let seq = 0;
const doc = (table: string, champs: Record<string, unknown>): MemoryDoc => {
  seq += 1;
  const d: MemoryDoc = {
    _id: `${table}_${String(seq).padStart(6, "0")}`,
    _creationTime: NOW - 400 * DAY + seq * 1_000,
  };
  for (const [k, v] of Object.entries(champs)) if (v !== undefined) d[k] = v;
  return d;
};

function mondeVide(): Monde {
  seq = 0;
  const t: Monde = Object.fromEntries(TABLES.map((n) => [n, []]));
  t.projects.push(
    {
      _id: P,
      _creationTime: NOW - 500 * DAY,
      slug: SLUG_P,
      name: "Projet principal",
      influencerRefs: [{ ref: "influ", name: "Influenceuse Essai" }],
    },
    { _id: AUTRE, _creationTime: NOW - 499 * DAY, slug: SLUG_AUTRE, name: "Projet voisin" },
  );
  t.creators.push(
    doc("creators", { projectId: P, name: "Léa Essai", refSlug: "lea", status: "active", createdAt: Date.UTC(2026, 2, 1) }),
    doc("creators", { projectId: P, name: "Zoé Essai", refSlug: "zoe", status: "churned", createdAt: Date.UTC(2025, 11, 1) }),
    doc("creators", { projectId: P, name: "Sans lien", status: "active", createdAt: Date.UTC(2026, 0, 5) }),
  );
  return t;
}

const jour = (i: number) => new Date(Date.UTC(2026, 0, 1) + i * DAY).toISOString().slice(0, 10);

function ligneCc(projectId: string, date: string, ref: string | undefined, visitors?: number, signups?: number) {
  return doc("creatorConversions", { projectId, date, ref, visitors, signups, sales: 0, revenue: 0, updatedAt: NOW - 30 * DAY });
}

function paiement(
  projectId: string,
  champs: {
    status?: string;
    net: number;
    rembourse?: number;
    currency?: string;
    membershipId?: string;
    paidAt: number;
    updatedAt?: number;
  },
) {
  return doc("whopPayments", {
    projectId,
    whopId: `w_${seq + 1}`,
    status: champs.status ?? "paid",
    rawStatus: champs.status ?? "paid",
    currency: champs.currency ?? "EUR",
    grossAmount: champs.net + 1,
    feeAmount: 1,
    netAmount: champs.net,
    refundedAmount: champs.rembourse ?? 0,
    paidAt: champs.paidAt,
    membershipId: champs.membershipId,
    importedAt: NOW - 50 * DAY,
    updatedAt: champs.updatedAt ?? NOW - 40 * DAY,
  });
}

function abonnement(projectId: string, whopMembershipId: string, ref: string | undefined) {
  return doc("whopMemberships", {
    projectId,
    whopMembershipId,
    status: "active",
    valid: true,
    createdAt: NOW - 60 * DAY,
    ref,
    importedAt: NOW - 60 * DAY,
    updatedAt: NOW - 60 * DAY,
  });
}

// ─── Une base qui s'écrit, et un planificateur ───────────────────────────────

type Handler = { _handler: (ctx: unknown, args: unknown) => Promise<unknown> };
const handler = (f: unknown) => (f as Handler)._handler;
type DbLecture = { get(id: string): Promise<MemoryDoc | null>; query(table: string): unknown };

const tableDe = (id: string) => id.slice(0, id.lastIndexOf("_"));
const sansIndefinis = (champs: Record<string, unknown>) => {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(champs)) if (v !== undefined) out[k] = v;
  return out;
};

/**
 * `memoryDb` est en lecture seule et met ses index en cache : elle est refaite
 * après chaque écriture (lecture de ses propres écritures, comme une mutation),
 * et un document modifié est REMPLACÉ, jamais muté — une mutation qui garde
 * l'ancien en main (`upsertConversionDay`) doit le voir tel qu'il était.
 */
class Base {
  readonly t: Monde;
  readonly planifies: { nom: string; args: Record<string, unknown> }[] = [];
  private mem: MemoryDb | null = null;
  private dernierCt: number;
  private n = 0;

  constructor(t: Monde) {
    this.t = t;
    for (const n of TABLES) this.t[n] ??= [];
    this.dernierCt = Math.max(0, ...Object.values(t).flat().map((d) => d._creationTime));
  }

  private lecture(): DbLecture {
    this.mem ??= memoryDb(this.t, { limit: null });
    return this.mem.db as DbLecture;
  }

  private trouver(id: string): { arr: MemoryDoc[]; i: number } {
    const arr = this.t[tableDe(id)];
    const i = arr ? arr.findIndex((d) => d._id === id) : -1;
    if (!arr || i < 0) throw new Error(`document absent : ${id}`);
    return { arr, i };
  }

  readonly db = {
    get: (id: string) => this.lecture().get(id),
    query: (table: string) => this.lecture().query(table),
    normalizeId: (table: string, id: string) => (tableDe(id) === table ? id : null),
    insert: async (table: string, champs: Record<string, unknown>) => {
      this.n += 1;
      this.dernierCt += 1;
      const _id = `${table}_w${String(this.n).padStart(6, "0")}`;
      this.t[table].push({ _id, _creationTime: this.dernierCt, ...sansIndefinis(champs) });
      this.mem = null;
      return _id;
    },
    patch: async (id: string, champs: Record<string, unknown>) => {
      const { arr, i } = this.trouver(id);
      const nouveau: MemoryDoc = { ...arr[i] };
      for (const [k, v] of Object.entries(champs)) {
        if (v === undefined) delete nouveau[k];
        else nouveau[k] = v;
      }
      arr[i] = nouveau;
      this.mem = null;
    },
    replace: async (id: string, champs: Record<string, unknown>) => {
      const { arr, i } = this.trouver(id);
      arr[i] = { _id: arr[i]._id, _creationTime: arr[i]._creationTime, ...sansIndefinis(champs) };
      this.mem = null;
    },
    delete: async (id: string) => {
      const { arr, i } = this.trouver(id);
      arr.splice(i, 1);
      this.mem = null;
    },
  };

  readonly scheduler = {
    runAfter: async (_ms: number, ref: unknown, args: Record<string, unknown>) => {
      this.planifies.push({ nom: getFunctionName(ref as never), args });
      return "planifie";
    },
  };

  ctx() {
    return { db: this.db, scheduler: this.scheduler };
  }

  /**
   * Fait tourner ce qui est planifié — `max` passages au plus, chacun avec ce
   * `budget` de lectures s'il est donné. Les notifications sont ignorées.
   */
  async executer(max = Infinity, budget?: number): Promise<number> {
    let n = 0;
    while (this.planifies.length > 0 && n < max) {
      const job = this.planifies.shift()!;
      n += 1;
      if (n > 50_000) throw new Error("remplissage sans fin");
      if (job.nom !== "conversionSync:remplirTotaux") continue;
      await handler(remplirTotaux)(this.ctx(), budget === undefined ? job.args : { ...job.args, budget });
    }
    return n;
  }
}

// ─── Lire : nouveau calcul, ancien calcul ────────────────────────────────────

async function lireAvec(
  calcul: (ctx: ProjectQueryCtx) => Promise<unknown>,
  t: Monde,
  projectId: string,
) {
  const mem = memoryDb(t, { limit: null });
  const sortie = await calcul({ db: mem.db, projectId } as unknown as ProjectQueryCtx);
  return { sortie, mem };
}

/** La sortie du nouveau calcul, comparée à celle de l'ancien — au bit près. */
async function verifierSortie(t: Monde, projectId: string = P) {
  const ancien = await lireAvec(ancienCalcul, t, projectId);
  const nouveau = await lireAvec(readConversionAllTimeCore, t, projectId);
  expect(nouveau.sortie).toStrictEqual(ancien.sortie);
  // Ordre des clés compris (spans, lignes).
  expect(JSON.stringify(nouveau.sortie)).toBe(JSON.stringify(ancien.sortie));
  return { ancien, nouveau };
}

/** Le chemin pris par la lecture : les totaux ne relisent aucun paiement. */
const parLesTotaux = (mem: MemoryDb) => mem.bytesByTable().whopPayments === undefined;

const etatDe = (t: Monde, projectId: string) =>
  t.conversionTotauxEtat.find((e) => e.projectId === projectId);

/** Les totaux d'un projet, sans champs système, dans un ordre stable. */
function photo(t: Monde, projectId: string) {
  const sans = (d: MemoryDoc) => {
    const { _id, _creationTime, ...reste } = d;
    void _id;
    void _creationTime;
    return reste;
  };
  const par = (champ: string) => (a: Record<string, unknown>, b: Record<string, unknown>) =>
    String(a[champ]) < String(b[champ]) ? -1 : 1;
  const etat = etatDe(t, projectId);
  return {
    refs: t.conversionTotauxRef.filter((d) => d.projectId === projectId).map(sans).sort(par("cle")),
    paniers: t.conversionTotauxPanier.filter((d) => d.projectId === projectId).map(sans).sort(par("panier")),
    etat: etat && {
      pret: etat.pret,
      sig: etat.sig,
      phase: etat.phase,
      joursCollectes: etat.joursCollectes,
    },
  };
}

/** Les totaux recomptés de zéro, sur une copie de la base. */
async function recompte(t: Monde, projectId: string) {
  const copie = new Base(structuredClone(t));
  await handler(reinitialiserTotaux)(copie.ctx(), { projectId });
  await copie.executer();
  return photo(copie.t, projectId);
}

const signatureCourante = (slug: string) =>
  JSON.stringify([...(comptesInternes.parSlug[slug]?.whopMembershipIds ?? [])].sort());

/**
 * Invariant central : quand la lecture PEUT se servir des totaux (prêts, sur la
 * config A4 courante), ils valent un recompte complet. Rend vrai s'il a été vérifié.
 */
async function totauxConformes(t: Monde, projectId: string, slug: string): Promise<boolean> {
  const etat = etatDe(t, projectId);
  if (!etat || etat.pret !== true || etat.sig !== signatureCourante(slug)) return false;
  expect(photo(t, projectId)).toStrictEqual(await recompte(t, projectId));
  return true;
}

async function remplir(base: Base, budget?: number) {
  await handler(relancerTotaux)(base.ctx(), {});
  await base.executer(Infinity, budget);
  expect(etatDe(base.t, P)?.pret).toBe(true);
  expect(etatDe(base.t, AUTRE)?.pret).toBe(true);
}

// ─── Hasard reproductible ────────────────────────────────────────────────────

function alea(graine: number) {
  let a = graine >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = a;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}
type Alea = ReturnType<typeof alea>;
const choix = <T,>(r: Alea, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];
const entier = (r: Alea, max: number) => Math.floor(r() * (max + 1));
const melanger = <T,>(r: Alea, xs: T[]): T[] => {
  for (let i = xs.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [xs[i], xs[j]] = [xs[j], xs[i]];
  }
  return xs;
};

const REFS_CC = ["lea", "zoe", "influ", "mia", "cc-seul", undefined] as const;
const REFS_ABO = ["lea", "Lea", "@zoe", "/influ/", " Mia ", "ventes-seules", "", "  ", undefined] as const;
const MIDS = ["m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8", "m_interne"] as const;
const STATUTS = ["paid", "paid", "paid", "refunded", "failed", "pending", "disputed", "other"] as const;
const DEVISES = ["EUR", "EUR", "USD", ""] as const;

const montant = (r: Alea) => entier(r, 15_000) / 100;
const remboursement = (r: Alea) => (r() < 0.2 ? (r() < 0.5 ? entier(r, 3_000) / 100 : 200) : 0);

/** Un monde tiré au hasard : deux projets qui partagent des ids d'abonnement. */
function mondeAleatoire(r: Alea): Monde {
  const t = mondeVide();
  const cc: (() => MemoryDoc)[] = [];
  const whop: (() => MemoryDoc)[] = [];
  for (const projectId of [P, AUTRE]) {
    const jours = new Set<number>();
    const nJours = entier(r, projectId === P ? 25 : 6);
    for (let i = 0; i < nJours; i++) jours.add(entier(r, 60));
    for (const j of jours) {
      for (const ref of REFS_CC) {
        if (r() < 0.45) continue;
        const v = r() < 0.15 ? undefined : entier(r, 60);
        const s = r() < 0.15 ? undefined : entier(r, 6);
        cc.push(() => ligneCc(projectId, jour(j), ref, v, s));
        // Doublon de clé sur un jour : ne devrait pas exister, l'ancien calcul le somme.
        if (r() < 0.03) cc.push(() => ligneCc(projectId, jour(j), ref, entier(r, 9), entier(r, 2)));
      }
    }
    for (const mid of MIDS) {
      if (r() < 0.3) continue;
      const ref = choix(r, REFS_ABO);
      whop.push(() => abonnement(projectId, mid, ref));
      if (r() < 0.15) {
        const autre = choix(r, REFS_ABO);
        whop.push(() => abonnement(projectId, mid, autre));
      }
    }
    const nPaiements = entier(r, projectId === P ? 40 : 10);
    for (let k = 0; k < nPaiements; k++) {
      const champs = {
        status: choix(r, STATUTS),
        net: montant(r),
        rembourse: remboursement(r),
        currency: choix(r, DEVISES),
        membershipId: choix(r, [...MIDS, "m9", undefined, undefined, ""] as const),
        paidAt: DEBUT + entier(r, 80) * DAY + entier(r, 23) * HEURE,
        updatedAt: NOW - entier(r, 2_000) * HEURE,
      };
      whop.push(() => paiement(projectId, champs));
    }
  }
  // Ordre d'insertion mélangé : c'est `_creationTime` qui fait l'ordre des lignes.
  for (const f of melanger(r, [...cc, ...whop])) {
    const d = f();
    t[tableDe(d._id)].push(d);
  }
  if (r() < 0.7) t.syncMarkers.push(doc("syncMarkers", { projectId: P, source: "whop", lastSyncAt: NOW - entier(r, 2_000) * HEURE }));
  comptesInternes.parSlug[SLUG_P] = { handles: [], whopMembershipIds: r() < 0.5 ? ["m_interne"] : ["m_interne", "m3"] };
  comptesInternes.parSlug[SLUG_AUTRE] = { handles: [], whopMembershipIds: r() < 0.5 ? [] : ["m2"] };
  return t;
}

// ─── Les écritures, tirées au hasard ─────────────────────────────────────────

function argPaiement(r: Alea, existant?: MemoryDoc) {
  const base = existant
    ? {
        whopId: existant.whopId as string,
        status: existant.status as string,
        rawStatus: existant.rawStatus as string,
        currency: existant.currency as string,
        grossAmount: existant.grossAmount as number,
        feeAmount: existant.feeAmount as number,
        netAmount: existant.netAmount as number,
        refundedAmount: existant.refundedAmount as number,
        paidAt: existant.paidAt as number,
        membershipId: existant.membershipId as string | undefined,
      }
    : {
        whopId: `w_neuf_${Math.floor(r() * 1e9)}`,
        status: choix(r, STATUTS) as string,
        rawStatus: "x",
        currency: choix(r, DEVISES) as string,
        grossAmount: 10,
        feeAmount: 1,
        netAmount: montant(r),
        refundedAmount: remboursement(r),
        paidAt: DEBUT + entier(r, 90) * DAY + entier(r, 23) * HEURE,
        membershipId: choix(r, [...MIDS, "m9", undefined, ""] as const) as string | undefined,
      };
  if (existant) {
    // Un ou deux champs changent — dont, parfois, l'abonnement lui-même.
    const n = 1 + entier(r, 1);
    for (let i = 0; i < n; i++) {
      switch (entier(r, 6)) {
        case 0:
          base.status = choix(r, STATUTS);
          break;
        case 1:
          base.refundedAmount = remboursement(r) || montant(r);
          break;
        case 2:
          base.membershipId = choix(r, [...MIDS, "m9", undefined, ""] as const);
          break;
        case 3:
          base.currency = choix(r, DEVISES);
          break;
        case 4:
          base.netAmount = montant(r);
          break;
        case 5:
          base.paidAt = DEBUT + entier(r, 90) * DAY;
          break;
        default:
          base.rawStatus = `${base.rawStatus}+`;
      }
    }
  }
  return base;
}

function compteurs(r: Alea) {
  return { visitors: entier(r, 40), signups: entier(r, 4) };
}

/** Une écriture des tables sources, par un des chemins réels. Rend son nom. */
async function ecritureAleatoire(r: Alea, base: Base): Promise<string> {
  vi.setSystemTime(Date.now() + 60_000);
  const projectId = r() < 0.8 ? P : AUTRE;
  const ctx = base.ctx();
  const genre = entier(r, 10);
  if (genre <= 2) {
    const byRef: Record<string, { visitors: number; signups: number }> = {};
    const ventes: Record<string, { sales: number; revenue: number; currency?: string }> = {};
    for (const ref of ["lea", "Zoe", "@mia", "influ", "nouvelle", ""]) {
      if (r() < 0.5) byRef[ref] = compteurs(r);
      if (r() < 0.3) ventes[ref] = { sales: entier(r, 3), revenue: montant(r), currency: "EUR" };
    }
    await handler(upsertConversionDay)(ctx, {
      projectId,
      date: jour(entier(r, 70)),
      posthog: { ok: r() < 0.8, byRef, unattributed: compteurs(r) },
      whop: { ok: r() < 0.6, byRef: ventes, unattributed: { sales: entier(r, 2), revenue: montant(r) } },
    });
    return "upsertConversionDay";
  }
  if (genre <= 5) {
    const tous = base.t.whopPayments;
    const payments = Array.from({ length: 1 + entier(r, 2) }, () =>
      tous.length > 0 && r() < 0.6 ? argPaiement(r, choix(r, tous)) : argPaiement(r),
    );
    if (genre === 5) {
      await handler(e2eUpsertWhopPayments)(ctx, { secret: SECRET, projectId, payments });
      return "e2eUpsertWhopPayments";
    }
    await handler(upsertWhopPayments)(ctx, { projectId, payments });
    return "upsertWhopPayments";
  }
  if (genre === 6) {
    const memberships = Array.from({ length: 1 + entier(r, 1) }, () => ({
      whopMembershipId: choix(r, [...MIDS, "m9", "m10"] as const),
      status: r() < 0.8 ? "active" : "canceled",
      createdAt: NOW - 60 * DAY,
      ref: choix(r, REFS_ABO),
    }));
    await handler(upsertWhopMemberships)(ctx, { projectId, memberships });
    return "upsertWhopMemberships";
  }
  if (genre === 7) {
    await handler(e2eSeedWhopPayment)(ctx, {
      secret: SECRET,
      projectId,
      whopId: `w_seme_${Math.floor(r() * 1e9)}`,
      status: choix(r, STATUTS),
      grossAmount: 20,
      netAmount: montant(r),
      paidAt: DEBUT + entier(r, 90) * DAY,
      currency: r() < 0.5 ? choix(r, DEVISES) : undefined,
      membershipId: choix(r, [...MIDS, undefined] as const),
    });
    return "e2eSeedWhopPayment";
  }
  if (genre === 8) {
    await handler(e2eSeedWhopMembership)(ctx, {
      secret: SECRET,
      projectId,
      whopMembershipId: choix(r, [...MIDS, "m10"] as const),
      ref: choix(r, REFS_ABO),
    });
    return "e2eSeedWhopMembership";
  }
  if (genre === 9) {
    // Les comptes internes changent (un déploiement) : rien n'est écrit en base.
    comptesInternes.parSlug[SLUG_P] = {
      handles: [],
      whopMembershipIds: choix(r, [["m_interne"], ["m_interne", "m3"], ["m4"], []]),
    };
    return "comptes internes";
  }
  // Le cron quotidien passe.
  await handler(relancerTotaux)(ctx, {});
  return "relancerTotaux";
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.stubEnv("E2E_SECRET", SECRET);
  comptesInternes.parSlug = {};
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

// ─── Les tests ───────────────────────────────────────────────────────────────

/** Le monde du cas fixe : chaque règle de l'ancien calcul y a son cas. */
function mondeFixe(): Monde {
  const t = mondeVide();
  const ajoute = (d: MemoryDoc) => t[tableDe(d._id)].push(d);
  // Même premier jour pour zoe et lea : c'est le rang d'insertion qui ordonne.
  ajoute(ligneCc(P, "2026-02-10", "zoe", 12, 1));
  ajoute(ligneCc(P, "2026-02-10", "lea", 30, 2));
  ajoute(ligneCc(P, "2026-02-10", undefined, 5, 0));
  ajoute(ligneCc(P, "2026-02-11", "lea", 8, undefined));
  ajoute(ligneCc(P, "2026-02-11", "cc-seul", 3, 0));
  ajoute(ligneCc(P, "2026-03-05", "influ", 40, 4));
  ajoute(ligneCc(P, "2026-03-05", undefined, 2, 1));
  ajoute(ligneCc(P, "2026-03-06", "mia")); // ni visiteurs ni inscrits
  ajoute(ligneCc(AUTRE, "2026-02-10", "lea", 99, 9));
  ajoute(abonnement(P, "mem_lea", "Lea"));
  ajoute(abonnement(P, "mem_zoe", "/Zoe/"));
  ajoute(abonnement(P, "mem_sans", undefined));
  ajoute(abonnement(P, "mem_vs", "@ventes-seules"));
  ajoute(abonnement(P, "mem_dup", "lea"));
  ajoute(abonnement(P, "mem_dup", "zoe")); // le dernier l'emporte
  ajoute(abonnement(P, "mem_interne", "lea"));
  ajoute(abonnement(P, "mem_vide", "   "));
  ajoute(abonnement(P, "mem_tard", "Tard"));
  ajoute(abonnement(AUTRE, "mem_lea", "mia")); // même id, autre projet : sans effet sur P
  const jourP = (m: number, d: number, h = 12) => Date.UTC(2026, m, d, h);
  ajoute(paiement(P, { net: 19.99, membershipId: "mem_lea", paidAt: jourP(0, 20) }));
  ajoute(paiement(P, { net: 19.99, rembourse: 5.5, currency: "USD", membershipId: "mem_lea", paidAt: jourP(1, 12) }));
  ajoute(paiement(P, { status: "refunded", net: 19.99, membershipId: "mem_lea", paidAt: jourP(1, 13) }));
  ajoute(paiement(P, { net: 0.1, currency: "", membershipId: "mem_zoe", paidAt: jourP(1, 14) }));
  ajoute(paiement(P, { net: 0.2, currency: "USD", membershipId: "mem_zoe", paidAt: jourP(1, 15) }));
  ajoute(paiement(P, { net: 7.77, membershipId: "mem_dup", paidAt: jourP(3, 1, 23) }));
  ajoute(paiement(P, { net: 3.33, paidAt: jourP(1, 16) }));
  ajoute(paiement(P, { net: 4.44, currency: "", membershipId: "", paidAt: jourP(1, 17) }));
  ajoute(paiement(P, { net: 12, rembourse: 20, membershipId: "mem_vs", paidAt: jourP(4, 2) }));
  ajoute(paiement(P, { status: "failed", net: 12, membershipId: "mem_vs", paidAt: jourP(4, 3) }));
  ajoute(paiement(P, { net: 50, membershipId: "mem_interne", paidAt: jourP(1, 18), updatedAt: NOW - HEURE }));
  ajoute(paiement(P, { net: 1.01, membershipId: "mem_inconnu", paidAt: jourP(1, 19) }));
  ajoute(paiement(P, { status: "disputed", net: 9, membershipId: "mem_lea", paidAt: jourP(1, 20) }));
  ajoute(paiement(P, { status: "pending", net: 9, paidAt: jourP(1, 21), updatedAt: NOW - 2 * HEURE }));
  ajoute(paiement(P, { net: 2.22, membershipId: "mem_vide", paidAt: jourP(1, 22) }));
  // Payé plus tôt mais enregistré après : c'est l'enregistrement qui ordonne.
  ajoute(paiement(P, { net: 5, membershipId: "mem_tard", paidAt: jourP(0, 2) }));
  ajoute(paiement(AUTRE, { net: 1000, membershipId: "mem_lea", paidAt: jourP(1, 10) }));
  ajoute(doc("syncMarkers", { projectId: P, source: "whop", lastSyncAt: NOW - 3 * HEURE }));
  comptesInternes.parSlug[SLUG_P] = { handles: [], whopMembershipIds: ["mem_interne"] };
  return t;
}

describe("conversion all-time — totaux tenus à l'écriture", () => {
  it("cas fixe : la sortie est celle de l'ancien calcul, lue sur les totaux", async () => {
    const base = new Base(mondeFixe());
    await remplir(base);
    const { ancien, nouveau } = await verifierSortie(base.t);
    expect(parLesTotaux(nouveau.mem)).toBe(true);

    const s = ancien.sortie as {
      collectedDays: number;
      firstDate: string;
      salesSyncMs: number;
      visitorsThroughDate: string;
      spans: Record<string, { first: string; last: string }>;
    };
    // Repères écrits à la main : le cas fixe dit bien ce qu'on croit qu'il dit.
    expect(s.collectedDays).toBe(4);
    expect(s.firstDate).toBe("2026-01-02");
    expect(s.visitorsThroughDate).toBe("2026-03-06");
    // Le paiement interne (le plus récent) ne date pas la synchro.
    expect(s.salesSyncMs).toBe(NOW - 2 * HEURE);
    expect(Object.keys(s.spans)).toEqual(["zoe", "lea", "cc-seul", "influ", "mia", "ventes-seules", "tard"]);
    expect(s.spans.lea).toEqual({ first: "2026-01-20", last: "2026-02-12" });

    // Le projet voisin a ses propres totaux, et sa propre sortie.
    await verifierSortie(base.t, AUTRE);
    expect(await totauxConformes(base.t, P, SLUG_P)).toBe(true);
    expect(await totauxConformes(base.t, AUTRE, SLUG_AUTRE)).toBe(true);
  });

  it("200 mondes tirés au hasard : sortie identique, lue sur les totaux", async () => {
    for (let graine = 1; graine <= 200; graine++) {
      const r = alea(graine);
      const base = new Base(mondeAleatoire(r));
      // Un remplissage sur deux par tout petits passages.
      await remplir(base, graine % 2 === 0 ? 1 + entier(r, 12) : undefined);
      for (const projectId of [P, AUTRE]) {
        const { nouveau, ancien } = await verifierSortie(base.t, projectId);
        if (ancien.sortie !== null) expect(parLesTotaux(nouveau.mem)).toBe(true);
      }
    }
  }, LONG);

  it("avant le remplissage, la lecture refait l'ancien calcul ; la première écriture le lance", async () => {
    const base = new Base(mondeFixe());
    const avant = await verifierSortie(base.t);
    expect(parLesTotaux(avant.nouveau.mem)).toBe(false);

    await handler(upsertWhopMemberships)(base.ctx(), {
      projectId: P,
      memberships: [{ whopMembershipId: "mem_sans", status: "active", createdAt: NOW, ref: "zoe" }],
    });
    expect(etatDe(base.t, P)?.pret).toBe(false);
    expect(base.planifies.map((j) => j.nom)).toEqual(["conversionSync:remplirTotaux"]);
    expect(parLesTotaux((await verifierSortie(base.t)).nouveau.mem)).toBe(false);

    await base.executer();
    expect(etatDe(base.t, P)?.pret).toBe(true);
    expect(parLesTotaux((await verifierSortie(base.t)).nouveau.mem)).toBe(true);
  });

  it("ce que la somme exacte ne sait pas tenir renvoie à l'ancien calcul — même sortie", async () => {
    const casDeRepli: [string, (t: Monde) => void][] = [
      ["ref vide", (t) => t.creatorConversions.push(ligneCc(P, "2026-02-12", "", 4, 1))],
      ["visiteurs non entiers", (t) => t.creatorConversions.push(ligneCc(P, "2026-02-12", "lea", 1.5, 1))],
      ["inscrits négatifs", (t) => t.creatorConversions.push(ligneCc(P, "2026-02-12", "zoe", 3, -1))],
      ["fraîcheur illisible", (t) => t.whopPayments.push(paiement(P, { net: 1, membershipId: "mem_lea", paidAt: DEBUT, updatedAt: Number.NaN }))],
      ["montant hors norme", (t) => t.whopPayments.push(paiement(P, { net: 1e12, membershipId: "mem_zoe", paidAt: DEBUT }))],
    ];
    for (const [nom, poser] of casDeRepli) {
      const t = mondeFixe();
      poser(t);
      const base = new Base(t);
      await remplir(base);
      const { nouveau } = await verifierSortie(base.t);
      expect(parLesTotaux(nouveau.mem), nom).toBe(false);
      expect(await totauxConformes(base.t, P, SLUG_P), nom).toBe(true);
    }
  });

  it("comptes internes changés : repli tant que la partie Whop n'est pas refaite", async () => {
    const base = new Base(mondeFixe());
    await remplir(base);
    comptesInternes.parSlug[SLUG_P] = { handles: [], whopMembershipIds: ["mem_lea"] };
    expect(parLesTotaux((await verifierSortie(base.t)).nouveau.mem)).toBe(false);

    await handler(relancerTotaux)(base.ctx(), {});
    expect(etatDe(base.t, P)?.pret).toBe(false);
    await base.executer();
    expect(parLesTotaux((await verifierSortie(base.t)).nouveau.mem)).toBe(true);
    expect(await totauxConformes(base.t, P, SLUG_P)).toBe(true);
  });

  it("la lecture ne relit plus l'historique", async () => {
    const r = alea(7);
    const t = mondeVide();
    // Deux ans de jours, des centaines d'abonnements et de paiements.
    for (let j = 0; j < 700; j++) {
      for (const ref of ["lea", "zoe", "influ", undefined]) t.creatorConversions.push(ligneCc(P, jour(j - 300), ref, entier(r, 50), entier(r, 3)));
    }
    for (let k = 0; k < 400; k++) t.whopMemberships.push(abonnement(P, `m${k}`, choix(r, REFS_ABO)));
    for (let k = 0; k < 2_500; k++) {
      t.whopPayments.push(paiement(P, { net: montant(r), membershipId: `m${entier(r, 399)}`, paidAt: DEBUT - entier(r, 600) * DAY }));
    }
    t.syncMarkers.push(doc("syncMarkers", { projectId: P, source: "whop", lastSyncAt: NOW - HEURE }));
    const base = new Base(t);
    await remplir(base);

    const { ancien, nouveau } = await verifierSortie(base.t);
    const lusAncien = ancien.mem.bytesByTable();
    const lusNouveau = nouveau.mem.bytesByTable();
    expect(lusAncien.whopPayments).toBeGreaterThan(0);
    expect(lusNouveau.whopPayments).toBeUndefined();
    expect(lusNouveau.whopMemberships).toBeUndefined();
    // Une seule ligne de conversion : le dernier jour collecté.
    expect(lusNouveau.creatorConversions).toBe(JSON.stringify(t.creatorConversions.at(-1)).length);
    expect(nouveau.mem.bytes() * 30).toBeLessThan(ancien.mem.bytes());
    expect(nouveau.mem.reads()).toBeLessThan(20);
  }, LONG);

  it("après CHAQUE écriture, les totaux tenus valent un recompte complet", async () => {
    let verifies = 0;
    const chemins = new Set<string>();
    for (let graine = 1; graine <= 30; graine++) {
      const r = alea(1_000 + graine);
      const base = new Base(mondeAleatoire(r));
      await remplir(base);
      for (let k = 0; k < 25; k++) {
        chemins.add(await ecritureAleatoire(r, base));
        await base.executer();
        await verifierSortie(base.t, P);
        await verifierSortie(base.t, AUTRE);
        if (await totauxConformes(base.t, P, SLUG_P)) verifies += 1;
        if (await totauxConformes(base.t, AUTRE, SLUG_AUTRE)) verifies += 1;
      }
      await handler(relancerTotaux)(base.ctx(), {});
      await base.executer();
      expect(await totauxConformes(base.t, P, SLUG_P)).toBe(true);
      expect(parLesTotaux((await verifierSortie(base.t)).nouveau.mem) || etatDe(base.t, P) === undefined).toBe(true);
    }
    // Tous les chemins d'écriture ont été joués, et l'invariant vérifié pour de bon.
    expect([...chemins].sort()).toEqual([
      "comptes internes",
      "e2eSeedWhopMembership",
      "e2eSeedWhopPayment",
      "e2eUpsertWhopPayments",
      "relancerTotaux",
      "upsertConversionDay",
      "upsertWhopMemberships",
      "upsertWhopPayments",
    ]);
    expect(verifies).toBeGreaterThan(1_000);
  }, LONG);

  it("écritures au milieu du remplissage (et d'une purge) : rien compté deux fois, rien oublié", async () => {
    for (let graine = 1; graine <= 40; graine++) {
      const r = alea(5_000 + graine);
      const base = new Base(mondeAleatoire(r));
      if (graine % 2 === 0) {
        // Des totaux déjà là : la purge a de quoi faire, par petits lots.
        await remplir(base);
        await handler(reinitialiserTotaux)(base.ctx(), { projectId: P });
      } else {
        await handler(relancerTotaux)(base.ctx(), {});
      }
      for (let k = 0; k < 30; k++) {
        await ecritureAleatoire(r, base);
        await base.executer(1 + entier(r, 2), 1 + entier(r, 6));
        await verifierSortie(base.t, P);
      }
      await handler(relancerTotaux)(base.ctx(), {});
      await base.executer();
      expect(await totauxConformes(base.t, P, SLUG_P)).toBe(true);
      expect(await totauxConformes(base.t, AUTRE, SLUG_AUTRE)).toBe(true);
      expect(parLesTotaux((await verifierSortie(base.t)).nouveau.mem)).toBe(true);
    }
  }, LONG);

  it("paiements sans abonnement nés au même instant : un lot ne les coupe pas", async () => {
    const t = mondeFixe();
    const instant = NOW - 10 * DAY;
    for (let k = 0; k < 7; k++) {
      const p = paiement(P, { net: 1 + k, paidAt: DEBUT + k * DAY, membershipId: k % 2 === 0 ? undefined : "" });
      p._creationTime = instant;
      t.whopPayments.push(p);
    }
    const base = new Base(t);
    await remplir(base, 3);
    expect(parLesTotaux((await verifierSortie(base.t)).nouveau.mem)).toBe(true);
    expect(await totauxConformes(base.t, P, SLUG_P)).toBe(true);
  });

  it("une chaîne de remplissage perdue est relancée par le cron, pas une chaîne vivante", async () => {
    const base = new Base(mondeFixe());
    await handler(relancerTotaux)(base.ctx(), {});
    await base.executer(1, 2);
    base.planifies.length = 0; // la chaîne meurt
    vi.setSystemTime(NOW + 30 * 60_000);
    expect(await handler(relancerTotaux)(base.ctx(), {})).toEqual({ projets: 2, relances: 0 });
    vi.setSystemTime(NOW + 2 * HEURE);
    expect(await handler(relancerTotaux)(base.ctx(), {})).toEqual({ projets: 2, relances: 2 });
    await base.executer();
    expect(etatDe(base.t, P)?.pret).toBe(true);
    expect(parLesTotaux((await verifierSortie(base.t)).nouveau.mem)).toBe(true);
    // Tout est prêt : le cron ne relance plus rien.
    expect(await handler(relancerTotaux)(base.ctx(), {})).toEqual({ projets: 2, relances: 0 });
  });
});

// ─── L'ancien calcul, recopié tel quel (convex/conversionSync.ts avant) ──────

/** Arrondi au centime — une somme de montants flottants traîne sinon. */
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
/** Le calcul de l'écran — appelé par la query ci-dessus ET par l'outil MCP `acquisition`. */
async function ancienCalcul(ctx: ProjectQueryCtx) {
    const all = await ctx.db
      .query("creatorConversions")
      .withIndex("by_project_date", (q) => q.eq("projectId", ctx.projectId))
      .collect();

    const project = await ctx.db.get(ctx.projectId);

    // ── VISITEURS / INSCRITS : l'agrégat quotidien (source PostHog) ─────────
    // Un champ reste ABSENT tant qu'aucun jour ne le porte — c'est ce qui
    // distingue « jamais collecté » d'un « zéro mesuré », et la distinction doit
    // survivre à la somme.
    type Acc = {
      ref?: string;
      visitors?: number;
      signups?: number;
      sales?: number;
      revenue?: number;
      currency?: string;
      firstDate: string;
      lastDate: string;
    };
    const byRef = new Map<string, Acc>();
    const days = new Set<string>();
    const touch = (key: string, ref: string | undefined, date: string): Acc => {
      const cur = byRef.get(key) ?? { ref, firstDate: date, lastDate: date };
      if (date < cur.firstDate) cur.firstDate = date;
      if (date > cur.lastDate) cur.lastDate = date;
      byRef.set(key, cur);
      return cur;
    };
    for (const r of all) {
      days.add(r.date);
      const cur = touch(r.ref ?? "", r.ref, r.date);
      if (r.visitors !== undefined) cur.visitors = (cur.visitors ?? 0) + r.visitors;
      if (r.signups !== undefined) cur.signups = (cur.signups ?? 0) + r.signups;
      // `sales`/`revenue` de la table ne sont PLUS LUS : ils viennent désormais
      // en direct de Whop (ci-dessous). Ils restent ÉCRITS — c'est un instantané
      // quotidien figé de l'attribution Whop, que le calcul en direct ne peut
      // pas reproduire si `whopMemberships.ref` change (re-synchro, ref
      // réaffectée). Ce n'est en revanche PAS une trace de ce que PostHog a vu
      // sur les ventes : la requête de collecte ne demande que `$pageview` et
      // `signup_completed`, jamais `subscription_completed`.
    }

    // ── VENTES / REVENU : lus EN DIRECT, sans passer par l'agrégat ──────────
    // Ils n'ont jamais eu besoin de PostHog : `whopPayments` et
    // `whopMemberships.ref` sont déjà en Convex, rafraîchis toutes les heures
    // par whop-revenue-sync. Les faire transiter par la collecte quotidienne
    // leur imposait le retard de CELLE-CI : le cron conversion est un no-op hors
    // de 23 h Paris et collecte la veille, soit jusqu'à 47 h. Symptôme vécu :
    // `paredes` affichée à 0 alors qu'elle avait 3 ventes encaissées (27,81 €)
    // les 29 et 30/08.
    //
    // Même lecture que le reste du hub : point de passage A4 (internes exclus —
    // `gatherWhopDays` ne les excluait pas, ils gonflaient la ligne « sans
    // source ») et `whopNetContribution`, qui retire les remboursements
    // partiels au lieu de compter le net brut.
    const { payments } = await collectProjectWhopPayments(
      ctx,
      ctx.projectId,
      project?.slug ?? "",
    );
    const memberships = await ctx.db
      .query("whopMemberships")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    const refOfMembership = new Map<string, string | null>(
      memberships.map((m) => [m.whopMembershipId, normalizeRef(m.ref ?? null)]),
    );
    // Fraîcheur des ventes : dernier passage marqué de la synchro (une ligne
    // inchangée n'est plus réécrite, cf lastWhopSyncMs).
    const salesSyncMs = lastWhopSyncMs(
      await readWhopSyncMarker(ctx, ctx.projectId),
      payments,
    );
    for (const p of payments) {
      if (p.status !== "paid") continue;
      const net = whopNetContribution(p);
      const ref = p.membershipId
        ? (refOfMembership.get(p.membershipId) ?? null)
        : null;
      const day = parisDayKey(p.paidAt);
      const cur = touch(ref ?? "", ref ?? undefined, day);
      cur.sales = (cur.sales ?? 0) + 1;
      cur.revenue = round2((cur.revenue ?? 0) + net);
      if (p.currency) cur.currency ??= p.currency;
    }
    // La source des ventes est COMPLÈTE : une absence y vaut zéro, pas
    // « inconnu ». Sans ça une ref sans vente afficherait « — » alors qu'on
    // sait, à l'heure près, qu'elle n'en a aucune.
    for (const acc of byRef.values()) {
      acc.sales ??= 0;
      acc.revenue ??= 0;
    }

    const creators = await ctx.db
      .query("creators")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();

    // Rien nulle part ⇒ pas de bloc. Le contrôle est fait APRÈS les deux sources :
    // un projet avec des ventes Whop mais dont la collecte PostHog n'a pas encore
    // tourné affichait « pas encore de données » alors que l'argent était là —
    // le même défaut que celui qu'on vient de corriger pour `paredes`, un cran
    // plus tôt.
    if (byRef.size === 0) return null;

    // Borne BASSE de la plage de données, sur les deux sources réunies : un jour
    // de vente est une donnée au même titre qu'un jour de trafic. (La borne
    // haute n'est plus calculée : elle n'était affichée nulle part — l'écran
    // date la fraîcheur par `visitorsThroughDate` et `salesSyncMs`, pas par la
    // fin de la plage.)
    const accs = [...byRef.values()];
    const firstDate = accs.reduce(
      (a, r) => (r.firstDate < a ? r.firstDate : a),
      accs[0].firstDate,
    );
    const collectedSorted = [...days].sort();

    // ── MISE EN FORME CÔTÉ SERVEUR ─────────────────────────────────────────
    // Elle vivait dans le composant : le navigateur recevait les lignes BRUTES
    // par ref, la liste des créatrices et celle des influenceuses, puis dérivait
    // l'affichage. Trois listes traversaient le réseau pour en rendre une, et
    // toute ref non affichée partait quand même. Le calcul est INCHANGÉ — mêmes
    // fonctions pures (`shapeConversionDay`, `refConflicts`), mêmes entrées,
    // même ordre — seul son LIEU d'exécution change.
    const rows = [...byRef.values()].map((a) => ({
      ref: a.ref,
      visitors: a.visitors,
      signups: a.signups,
      sales: a.sales,
      revenue:
        a.revenue === undefined ? undefined : Math.round(a.revenue * 100) / 100,
      currency: a.currency,
      firstDate: a.firstDate,
      lastDate: a.lastDate,
    }));
    // PLUS DE FILTRE `churned` (TD-027). Il écartait les fiches parties, donc
    // tout leur travail retombait sous le slug nu et leur revenu sortait du
    // « Total attribué » : en all-time, chaque départ réécrivait le passé.
    // Simulé sur l'export de prod — le Total attribué tombait de 92,67 € à
    // 37,08 € au départ de Kelly. Le tri de ce qui reste listé se fait
    // désormais à l'affichage, sur la présence de DONNÉES (shapeConversionDay),
    // pas sur le statut à la source.
    //
    // Effet de bord souhaitable : le bandeau de conflits de refs voit enfin
    // les fiches parties. Le refus à l'écriture, lui, les couvrait déjà —
    // `assertRefSlugFree` interroge toutes les fiches sans filtre de statut.
    const creatorRefs = creators.map((c) => ({
      creatorId: c._id as string,
      name: c.name,
      refSlug: c.refSlug ?? null,
      status: c.status,
      // Pour signaler une attribution DOUTEUSE : des données de conversion
      // antérieures à l'existence même de la créatrice ne peuvent pas être
      // les siennes (ref réaffectée, ou reprise d'un slug déjà utilisé).
      // C'est le seul repère disponible — la DATE DE POSE du refSlug n'est
      // stockée nulle part, donc une ref configurée tardivement sur une
      // créatrice ancienne ne déclenchera PAS l'avertissement. Le contrôle
      // ne crie jamais à tort ; il ne voit simplement pas tout.
      createdAt: c.createdAt,
    }));
    // Refs d'influenceuses — nommées, sans fiche créatrice (cf schema).
    const influencers = project?.influencerRefs ?? [];

    // Plage réelle PAR REF : en all-time, « 146 visiteurs » ne veut pas dire la
    // même chose sur 2 jours et sur 41.
    const spans: Record<string, { first: string; last: string }> = {};
    for (const r of rows) {
      if (r.ref !== undefined) {
        spans[r.ref] = { first: r.firstDate, last: r.lastDate };
      }
    }
    // Attribution DOUTEUSE : des conversions antérieures à l'existence de la
    // créatrice ne peuvent pas être les siennes. Le refSlug est résolu au READ
    // et sa date de pose n'est stockée nulle part — ce contrôle ne voit donc
    // pas tout, mais il ne crie jamais à tort.
    const createdAtByRef = new Map(
      creatorRefs
        .filter((c) => c.refSlug)
        .map((c) => [c.refSlug as string, c.createdAt]),
    );
    const suspectRefs = Object.entries(spans)
      .filter(([ref, span]) => {
        const createdAt = createdAtByRef.get(ref);
        if (createdAt === undefined) return false;
        return span.first < new Date(createdAt).toISOString().slice(0, 10);
      })
      .map(([ref]) => ref);

    return {
      firstDate,
      collectedDays: days.size,
      /** Dernier jour COLLECTÉ côté PostHog — fraîcheur des colonnes visiteurs
       *  et inscrits, arrêtées à ce jour-là. */
      visitorsThroughDate: collectedSorted[collectedSorted.length - 1] ?? null,
      /** Dernière synchro Whop — fraîcheur des colonnes ventes et revenu, lues
       *  en direct. Les deux cadences diffèrent, l'écran doit le dire. */
      salesSyncMs,
      /** Les lignes RENDUES, et elles seules : `shapeConversionDay` a déjà
       *  décidé qui s'affiche, sous quel libellé et avec quels totaux. */
      display: shapeConversionDay(rows, creatorRefs, {
        collectedDays: days.size,
        influencers,
      }),
      /** Une ref ne peut appartenir qu'à UNE personne — bandeau d'alerte. */
      conflicts: refConflicts(creatorRefs, influencers),
      spans,
      suspectRefs,
    };
}
