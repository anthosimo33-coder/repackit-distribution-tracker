import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Doc, Id } from "../convex/_generated/dataModel";
import type { ProjectQueryCtx } from "../convex/functions";
import { getReliabilityCore } from "../convex/analyticsHub";
import { compteInUse, getCompteInUse, getCompteUsage, listComptesCore } from "../convex/comptes";
import {
  computePayrollCaches,
  computeProjectLeaderboard,
  leaderboard,
} from "../convex/payments";
import { creatorCumulViews } from "../convex/pricing";
import {
  getMyPendingCelebrations,
  getMyProgression,
} from "../convex/progression";
import { listAssignmentsAsAdmin } from "../convex/assignments";
import { memoryDb, type MemoryDoc } from "./convex-memory-db";

/**
 * LES ÉCRANS QUI RELISAIENT TOUT LE PROJET POUR UN DÉTAIL (facture Convex,
 * 14/12/2026). Mesures prod du 05→14/12, lectures base par jour :
 *   - `comptes.listComptes` 0,50 Gio (4,3 Mo par appel) — dont toutes les
 *     assignations du projet, pour le seul « compte utilisé » du dialogue ;
 *   - `payments.leaderboard` 0,14 Gio (~7 Mo par appel) — un classement que le
 *     passage de paie range déjà en cache pour le portail ;
 *   - `analyticsHub.getReliability` 0,24 Gio (~12 Mo par appel) — dont le
 *     moteur de paie redéroulé sur tout le projet pour un contrôle ;
 *   - `progression.getMyProgression` 0,18 Gio (425 appels) — ses assignations
 *     lues deux fois, et l'overlay de célébration du shell qui la lisait en
 *     entier pour une seule de ses clés ;
 *   - `assignments.listMyAssignments` 0,10 Gio (417 appels) — le compte de
 *     chaque cible et la campagne de chaque mission relus à chaque ligne.
 *
 * Le monde de test a la forme du plus gros projet (≈2 Mo de publications, ≈1,5 Mo
 * d'assignations, des relevés, Whop, le cache PostHog) avec des données
 * inventées. Chaque test affirme la MÊME sortie qu'avant et le poids lu.
 */

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-14T15:00:00Z");
const P = "projects_test";
const ADMIN = "users_admin";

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

const TABLES = [
  "projects", "users", "memberships", "creators", "assignments", "publications",
  "metricSnapshots", "payments", "pricings", "bonusUnlocks", "challengeWins",
  "comptes", "formats", "posthogCache", "whopPayments", "whopMemberships",
  "dashboardCache", "paymentRowsCache", "payCacheEpochs", "leaderboardCache",
  "syncMarkers", "personnes", "scriptCampaigns", "assignmentScripts",
];

function monde() {
  seq = 0;
  const t: Record<string, MemoryDoc[]> = Object.fromEntries(TABLES.map((n) => [n, []]));
  const add = (table: string, d: MemoryDoc) => (t[table].push(d), d);
  t.projects.push({
    _id: P,
    _creationTime: NOW - 400 * DAY,
    slug: "projet-test",
    name: "Projet test",
    payCurrency: "eur",
    whop: { companyId: "biz_test", productIds: ["prod_test"] },
    posthog: { host: "eu", posthogProjectId: "1", apiKeyEnvVar: "CLE_TEST" },
  });
  t.users.push({ _id: ADMIN, _creationTime: 1, role: "superadmin", email: "admin@exemple.test" });
  const pricing = add("pricings", doc("pricings", {
    projectId: P, name: "Barème A", currency: "eur", montantFixe: 350, nbVideosCible: 30,
    tauxCPM: 1.2, seuilBonusVues: 0, montantBonus: 0,
  }));
  const personnes = [0, 1, 2].map((i) => add("personnes", doc("personnes", { projectId: P, prenom: `Prénom${i}`, nom: `Nom${i}` })));
  const campagnes = Array.from({ length: 12 }, (_, i) => add("scriptCampaigns", doc("scriptCampaigns", {
    projectId: P, name: `Campagne interne ${i}`, displayName: `Format ${i}`, demoBlock: texte(900, "Démo du format, plan par plan"),
    status: "active", modelVideos: [{ id: `m${i}`, url: `https://exemple.test/v/${i}`, addedAt: NOW - 40 * DAY }],
    createdAt: NOW - 200 * DAY, updatedAt: NOW - 10 * DAY,
  })));
  const pays = ["FR", "ES", "MX", "US"];
  const PARTENAIRES = 22;
  for (let i = 0; i < PARTENAIRES + 5; i++) {
    const kind = i < PARTENAIRES ? undefined : i < PARTENAIRES + 3 ? "clipper" : "talent";
    const depuis = kind === "talent" ? undefined : 12 + ((i * 37) % 150);
    const creator = add("creators", doc("creators", {
      projectId: P, name: `Créatrice ${i}`, email: `c${i}@exemple.test`, status: i % 9 === 8 ? "paused" : "active",
      ...(kind ? { kind } : {}), timezone: "Europe/Paris", timezoneSource: "confirmed", paymentMethod: "sepa",
      adminNotes: texte(300, "Notes de l'équipe"),
      ...(depuis !== undefined ? { firstPostAt: NOW - depuis * DAY + 3_600_000 * 7 } : {}),
      createdAt: NOW - 200 * DAY,
    }));
    const comptes = ["TikTok", "Instagram"].map((plateforme, k) => add("comptes", doc("comptes", {
      projectId: P, creatorId: creator._id, personneId: personnes[(i + k) % 3]._id,
      handle: `@compte${i}.${plateforme.toLowerCase()}`, plateforme, notes: texte(120, "note"), status: "actif", actif: true,
      targetCountry: pays[i % 4], warmupStartedAt: NOW - 220 * DAY, validatedAt: NOW - 210 * DAY,
      warmupProtocol: {
        keywords: ["mot1", "mot2", "mot3", "mot4", "mot5", "mot6"], instructions: texte(700, "Scroller vingt minutes, aimer, commenter"),
        targetDays: 3, dailyChecks: ["2026-05-01", "2026-05-02", "2026-05-03"],
        checkLog: [1, 2, 3].map((d) => ({ day: `2026-05-0${d}`, at: NOW - 220 * DAY + d * DAY, tz: "Europe/Paris" })),
        updatedAt: NOW - 210 * DAY,
      },
    })));
    if (depuis === undefined) continue;
    for (let jour = depuis - 1, n = 0; jour > 1; jour -= 2.5, n++) {
      const publishedAt = Math.round(NOW - jour * DAY + 3_600_000 * 19 + 1_234);
      const campagne = campagnes[(i + n) % campagnes.length];
      const combo = { campaignId: campagne._id, hookBrickId: `hook_${n % 7}`, bodyBrickId: `body_${n % 5}`, ctaBrickId: `cta_${n % 3}` };
      const pubs = comptes.map((c, k) => {
        const vues = Math.round((jour * 731.37 + k * 2_903.5 + i * 177) % 48_000) + 12;
        const p = add("publications", doc("publications", {
          projectId: P, compte: c.handle, plateforme: c.plateforme, datePubli: publishedAt,
          postUrl: `https://exemple.test/video/${seq}`, postTitle: texte(150, "Légende du post"),
          hookText: texte(90, "Accroche"), vuesLatest: vues, likesLatest: Math.round(vues / 23),
          // Les relevés s'arrêtent à 2 jours ; une vidéo sur onze n'a jamais été relevée.
          ...(n % 11 === 10 ? {} : { latestSnapshotAt: NOW - Math.max(Math.min(jour, 2), 0.5) * DAY - i * 60_000 }),
          scriptCombo: combo, contentType: "promo", isWarmup: n % 9 === 0, notes: texte(200, "Commentaire"),
        }));
        for (const d of [1, 7, 30]) {
          if (jour < d) continue;
          add("metricSnapshots", doc("metricSnapshots", {
            projectId: P, publicationId: p._id, capturedAt: publishedAt + d * DAY, daysSincePublication: d,
            vues: Math.round((vues * d) / 30), likes: Math.round(vues / 23), createdAt: publishedAt + d * DAY, source: "apify",
          }));
        }
        return p;
      });
      add("assignments", doc("assignments", {
        projectId: P, creatorId: creator._id, creatorNameSnapshot: creator.name, status: jour > 45 ? "paid" : "published",
        createdAt: publishedAt - 3 * DAY, dueDate: publishedAt, postDate: publishedAt - DAY, publishedBy: "creator",
        remunerated: true, contentType: "promo",
        pricingSnapshot: { currency: "eur", montantFixe: 350, nbVideosCible: 30, tauxCPM: 1.2, montantBonus: 0, seuilBonusVues: 0, pricingId: pricing._id },
        scriptCombo: combo, scriptHook: texte(80, "Accroche de la mission"), instructions: texte(250, "Consigne de tournage"),
        publicationId: pubs[0]._id,
        targets: pubs.map((p, k) => ({ accountId: comptes[k]._id, platform: p.plateforme, publicationId: p._id, publishedAt, publishedUrl: p.postUrl })),
      }));
    }
    // Des missions encore ouvertes (et une abandonnée) : au calendrier, pas à la paie.
    for (const [k, status] of ["assigned", "to_publish", "in_review", "cancelled"].entries()) {
      add("assignments", doc("assignments", {
        projectId: P, creatorId: creator._id, status, createdAt: NOW - DAY, dueDate: NOW + (k + 1) * DAY,
        ...(k === 3 ? {} : { postDate: NOW + (k + 1) * DAY }),
        pricingSnapshot: { currency: "eur", montantFixe: 350, nbVideosCible: 30, tauxCPM: 1.2, montantBonus: 0, seuilBonusVues: 0, pricingId: pricing._id },
        scriptCombo: { campaignId: campagnes[k]._id, hookBrickId: "hook_1", bodyBrickId: "body_1", ctaBrickId: "cta_1" },
        scriptHook: texte(80, "Accroche"), instructions: texte(250, "Consigne de tournage"),
        targets: comptes.map((c) => ({ accountId: c._id, platform: c.plateforme })),
      }));
    }
  }
  // Paliers débloqués : vus, en attente récents, en attente trop vieux, sur un autre projet.
  for (const [k, c] of t.creators.slice(0, 6).entries()) {
    for (const [j, seuil] of [10_000, 50_000, 100_000].entries()) {
      add("bonusUnlocks", doc("bonusUnlocks", {
        projectId: k === 5 ? "projects_autre" : P, creatorId: c._id, pricingId: pricing._id, seuilVues: seuil,
        rewardType: j === 2 ? "nature" : "cash", ...(j === 2 ? { libelle: "Coffret" } : { montant: 20 * (j + 1), currency: "eur" }),
        unlockedAt: NOW - (j === 0 ? 40 : 2 + k) * DAY, cumulAtUnlock: seuil + 17, attributionPeriod: "2026-12",
        ...(j === 1 && k % 2 === 0 ? { celebrationSeenAt: NOW - DAY } : {}),
      }));
    }
  }
  // Whop : 2 600 paiements pour 1 300 abonnements.
  for (let m = 0; m < 1300; m++) {
    const debut = NOW - ((m * 13) % 140) * DAY - 3_600_000;
    add("whopMemberships", doc("whopMemberships", {
      projectId: P, whopMembershipId: `mem_${m}`, whopUserId: `user_${m % 1250}`, planId: `plan_${m % 4}`,
      status: m % 3 ? "active" : "canceled", valid: true, createdAt: debut, accessEndsAt: debut + 30 * DAY, importedAt: NOW, updatedAt: NOW,
    }));
    for (let r = 0; r < 2; r++) {
      add("whopPayments", doc("whopPayments", {
        projectId: P, whopId: `pay_${m}_${r}`, status: r === 1 && m % 5 === 0 ? "failed" : "paid", rawStatus: "paid",
        currency: "eur", grossAmount: 9.99, feeAmount: 1.1, netAmount: 8.89, refundedAmount: 0, paidAt: debut + r * 7 * DAY,
        planId: `plan_${m % 4}`, membershipId: `mem_${m}`, billingReason: r === 0 ? "subscription_create" : "subscription_cycle",
        billingCountry: pays[m % 4], importedAt: NOW, updatedAt: NOW,
      }));
    }
  }
  for (let k = 0; k < 34; k++) {
    add("posthogCache", doc("posthogCache", {
      projectId: P, key: `cle_${k}`, json: JSON.stringify({ daily: [], lest: texte(30_000, "x") }),
      computedAt: NOW - 3_600_000, okAt: NOW - 3_600_000,
    }));
  }
  return t;
}

const poids = (docs: readonly MemoryDoc[]) => docs.reduce((n, d) => n + JSON.stringify(d).length, 0);

type Handler = { _handler: (ctx: unknown, args: unknown) => Promise<unknown> };
const handler = (f: unknown) => (f as Handler)._handler;

function contexte(t: Record<string, MemoryDoc[]>, userId: string = ADMIN) {
  const mem = memoryDb(t, { limit: null });
  const ctx = {
    db: mem.db,
    projectId: P as Id<"projects">,
    userId: userId as Id<"users">,
    auth: { getUserIdentity: async () => ({ subject: `${userId}|session`, tokenIdentifier: "t", issuer: "i" }) },
    storage: { getUrl: async () => null },
  };
  return { mem, ctx: ctx as unknown as ProjectQueryCtx };
}

/** Range les caches de la paie comme le cron (`refreshPayViews`). */
async function rangerLaPaie(t: Record<string, MemoryDoc[]>) {
  const { ctx } = contexte(t);
  const paie = (await handler(computePayrollCaches)(ctx, { projectId: P })) as {
    rowsParts: string[];
    leaderboard: unknown[];
  };
  for (const [part, json] of paie.rowsParts.entries()) {
    t.paymentRowsCache.push(doc("paymentRowsCache", { projectId: P, part, of: paie.rowsParts.length, json, changedAt: NOW }));
  }
  t.leaderboardCache.push(doc("leaderboardCache", { projectId: P, rows: paie.leaderboard, changedAt: NOW }));
}

/** La partenaire qui a le plus de missions — le cas qui pèse. */
function plusChargee(t: Record<string, MemoryDoc[]>): MemoryDoc {
  const n = (c: MemoryDoc) => t.assignments.filter((a) => a.creatorId === c._id).length;
  return [...t.creators].sort((a, b) => n(b) - n(a))[0];
}

/** Fait d'une fiche une créatrice connectée (membership + compte utilisateur). */
function connecter(t: Record<string, MemoryDoc[]>, creator: MemoryDoc): string {
  const userId = `users_${creator._id}`;
  t.users.push({ _id: userId, _creationTime: 2, email: "createatrice@exemple.test" });
  t.memberships.push(doc("memberships", { userId, projectId: P, role: "creator" }));
  creator.userId = userId;
  return userId;
}

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterAll(() => {
  vi.useRealTimers();
});

describe("écran Comptes : la liste ne relit plus les assignations", () => {
  it("ne lit aucune assignation, et garde la perf de chaque compte", async () => {
    const t = monde();
    const { mem, ctx } = contexte(t);
    const lignes = await listComptesCore(ctx, {});
    expect(lignes).toHaveLength(t.comptes.length);
    // Le monde n'est pas vide : des comptes publiés, avec des vues.
    expect(lignes.filter((c) => c.perf.nbPublies > 0 && c.perf.vuesCumulees > 0).length).toBeGreaterThan(30);
    expect(lignes.every((c) => !("inUse" in c))).toBe(true);
    expect(mem.bytesByTable().assignments ?? 0).toBe(0);
    // Mesuré : 3 623 → 2 086 Ko sur ce monde (−42 %).
    expect(mem.bytes()).toBeLessThan(poids(t.publications) + 200_000);
  });

  it("le dialogue lit « compte utilisé » dans getCompteUsage : vierge, cible d'une mission seule, publié", async () => {
    const t = monde();
    const creator = t.creators[0];
    const vierge = doc("comptes", { projectId: P, creatorId: creator._id, handle: "@vierge", plateforme: "YouTube", notes: "", status: "actif" });
    const cible = doc("comptes", { projectId: P, creatorId: creator._id, handle: "@cible", plateforme: "YouTube", notes: "", status: "actif" });
    t.comptes.push(vierge, cible);
    // Une mission pas encore publiée, qui vise le second : aucune publication à son nom.
    t.assignments.push(doc("assignments", {
      projectId: P, creatorId: creator._id, status: "assigned", createdAt: NOW, targets: [{ accountId: cible._id, platform: "YouTube" }],
    }));
    const usage = async (id: string) => {
      const { ctx } = contexte(t);
      return (await handler(getCompteUsage)(ctx, { projectId: P, id })) as { inUse: boolean };
    };
    expect((await usage(vierge._id)).inUse).toBe(false);
    expect((await usage(cible._id)).inUse).toBe(true);
    expect((await usage(t.comptes[0]._id)).inUse).toBe(true);
  });
});

/**
 * LE DIALOGUE D'UN COMPTE (facture Convex, 15/12/2026). `getCompteUsage`
 * relisait toutes les assignations, publications et paiements du projet pour
 * un seul booléen : 7,8 Mo par ouverture en prod le 15/12, relancé à chaque
 * écriture tant que le dialogue restait ouvert (0,64 Gio/j au rythme de
 * l'après-midi). `getCompteInUse` rend le même booléen en s'arrêtant à la
 * première référence trouvée.
 */
describe("dialogue d'un compte : « utilisé » sans relire tout le projet", () => {
  const P2 = "projects_voisin";
  /** Le monde, plus un compte par cas de bord du rapprochement. */
  function mondeDesCas() {
    const t = monde();
    const [a, b] = t.creators;
    const c = (handle: string, creatorId?: string) => {
      const d = doc("comptes", { projectId: P, ...(creatorId ? { creatorId } : {}), handle, plateforme: "YouTube", notes: "", status: "actif" });
      t.comptes.push(d);
      return d;
    };
    const mission = (creatorId: string, champs: Record<string, unknown>, projectId = P) =>
      t.assignments.push(doc("assignments", { projectId, creatorId, status: "assigned", createdAt: NOW, ...champs }));
    const cas = {
      vierge: c("@cas.vierge", a._id),
      cible: c("@cas.cible", a._id),
      cibleSeconde: c("@cas.cible.seconde", a._id),
      legacy: c("@cas.legacy", a._id),
      reassigne: c("@cas.reassigne", b._id),
      interne: c("@cas.interne"),
      interneVierge: c("@cas.interne.vierge"),
      publieSeul: c("@cas.publie.seul", a._id),
      autreProjet: c("@cas.autre.projet", a._id),
    };
    mission(a._id, { targets: [{ accountId: cas.cible._id, platform: "YouTube" }] });
    // Mission à deux cibles : le compte n'est que la SECONDE.
    mission(a._id, { targets: [{ accountId: t.comptes[0]._id, platform: "TikTok" }, { accountId: cas.cibleSeconde._id, platform: "YouTube" }] });
    // Ligne d'avant les cibles : le seul champ `accountId`.
    mission(a._id, { accountId: cas.legacy._id });
    // Compte passé de A à B : sa mission est restée à A.
    mission(a._id, { targets: [{ accountId: cas.reassigne._id, platform: "YouTube" }] });
    // Compte de l'équipe, sans créatrice, visé par une mission de B.
    mission(b._id, { targets: [{ accountId: cas.interne._id, platform: "YouTube" }] });
    t.publications.push(doc("publications", { projectId: P, compte: cas.publieSeul.handle, plateforme: "YouTube", datePubli: "2026-12-01", vuesLatest: 10 }));
    // Références dans un AUTRE projet : ni comptées avant, ni maintenant.
    mission(a._id, { targets: [{ accountId: cas.autreProjet._id, platform: "YouTube" }] }, P2);
    t.publications.push(doc("publications", { projectId: P2, compte: cas.autreProjet.handle, plateforme: "YouTube", datePubli: "2026-12-01" }));
    t.publications.push(doc("publications", { projectId: P2, compte: cas.vierge.handle, plateforme: "YouTube", datePubli: "2026-12-01" }));
    return { t, cas };
  }

  async function lire(t: Record<string, MemoryDoc[]>, f: unknown, id: string) {
    const { mem, ctx } = contexte(t);
    const r = (await handler(f)(ctx, { projectId: P, id })) as { inUse: boolean };
    return { inUse: r.inUse, octets: mem.bytes(), parTable: mem.bytesByTable() };
  }

  it("rend le même « utilisé » que getCompteUsage, pour chaque compte et chaque cas de bord", async () => {
    const { t, cas } = mondeDesCas();
    const attendu = {
      vierge: false, cible: true, cibleSeconde: true, legacy: true, reassigne: true,
      interne: true, interneVierge: false, publieSeul: true, autreProjet: false,
    };
    for (const [nom, compte] of Object.entries(cas)) {
      const avant = await lire(t, getCompteUsage, compte._id);
      const apres = await lire(t, getCompteInUse, compte._id);
      expect({ nom, inUse: avant.inUse }).toEqual({ nom, inUse: attendu[nom as keyof typeof attendu] });
      expect({ nom, inUse: apres.inUse }).toEqual({ nom, inUse: avant.inUse });
    }
    // Et les comptes du monde, publiés ou non.
    const comptesDuMonde = t.comptes.filter((c) => !Object.values(cas).includes(c));
    expect(comptesDuMonde.length).toBeGreaterThan(40);
    for (const compte of comptesDuMonde) {
      const avant = await lire(t, getCompteUsage, compte._id);
      const apres = await lire(t, getCompteInUse, compte._id);
      expect({ handle: compte.handle, inUse: apres.inUse }).toEqual({ handle: compte.handle, inUse: avant.inUse });
    }
  });

  it("un compte publié se lit en une publication, un compte visé par sa créatrice dans ses seules missions", async () => {
    const { t, cas } = mondeDesCas();
    const publie = t.comptes.find((c) => t.publications.some((p) => p.projectId === P && p.compte === c.handle))!;
    const avant = await lire(t, getCompteUsage, publie._id);
    const apres = await lire(t, getCompteInUse, publie._id);
    expect(apres.inUse).toBe(true);
    expect(apres.parTable.assignments ?? 0).toBe(0);
    expect(apres.parTable.payments ?? 0).toBe(0);
    expect(apres.parTable.metricSnapshots ?? 0).toBe(0);
    expect(apres.parTable.publications ?? 0).toBeLessThan(2_000);
    // Le compte pas encore publié : les missions de SA créatrice, pas celles du projet.
    const cible = await lire(t, getCompteInUse, cas.cible._id);
    const sesMissions = t.assignments.filter((a) => a.creatorId === cas.cible.creatorId);
    expect(cible.inUse).toBe(true);
    expect(cible.parTable.assignments ?? 0).toBeLessThanOrEqual(poids(sesMissions));
    expect(cible.parTable.assignments ?? 0).toBeLessThan(poids(t.assignments) / 10);
    // Le compte vierge : toutes les missions du projet, et rien d'autre de lourd.
    const vierge = await lire(t, getCompteInUse, cas.vierge._id);
    const avantVierge = await lire(t, getCompteUsage, cas.vierge._id);
    expect(vierge.inUse).toBe(false);
    expect(vierge.parTable.payments ?? 0).toBe(0);
    expect(vierge.parTable.metricSnapshots ?? 0).toBe(0);
    expect(vierge.parTable.publications ?? 0).toBe(0);
    expect(vierge.octets).toBeLessThan(avantVierge.octets / 2);
    console.log(
      `[getCompteInUse] compte publié ${Math.round(avant.octets / 1024)} → ${Math.round(apres.octets / 1024)} Ko ; ` +
        `visé, pas publié → ${Math.round(cible.octets / 1024)} Ko ; vierge ${Math.round(avantVierge.octets / 1024)} → ${Math.round(vierge.octets / 1024)} Ko`,
    );
  });

  it("la garde du changement de plateforme suit la même règle (compteInUse)", async () => {
    const { t, cas } = mondeDesCas();
    for (const compte of Object.values(cas)) {
      const { ctx } = contexte(t);
      const avant = await lire(t, getCompteUsage, compte._id);
      expect(await compteInUse(ctx, P as Id<"projects">, compte as unknown as Doc<"comptes">)).toBe(avant.inUse);
    }
  });
});

describe("classement admin : lu dans le cache rangé par le passage de paie", () => {
  it("rend le classement du calcul direct, sans relire publications ni assignations", async () => {
    const t = monde();
    const direct = contexte(t);
    const attendu = await computeProjectLeaderboard(direct.ctx, P as Id<"projects">, NOW);
    // Le monde n'est pas vide : des partenaires classées, de l'argent dû.
    expect(attendu.length).toBeGreaterThan(15);
    expect(attendu.some((r) => r.totalDue > 0)).toBe(true);

    await rangerLaPaie(t);
    const { mem, ctx } = contexte(t);
    expect(await handler(leaderboard)(ctx, { projectId: P })).toEqual(attendu);
    expect(mem.bytesByTable().publications ?? 0).toBe(0);
    expect(mem.bytesByTable().assignments ?? 0).toBe(0);
    expect(mem.reads()).toBeLessThan(10);
  });

  it("sans row en cache (projet neuf) : calcul direct", async () => {
    const t = monde();
    const { mem, ctx } = contexte(t);
    const r = (await handler(leaderboard)(ctx, { projectId: P })) as unknown[];
    expect(r.length).toBeGreaterThan(15);
    expect(mem.bytesByTable().publications).toBeGreaterThan(0);
  });
});

describe("Fiabilité : le contrôle du montant dû lit les lignes de l'écran Paiements", () => {
  it("même résultat qu'en calcul direct, sans relire publications ni relevés", async () => {
    const t = monde();
    const direct = contexte(t);
    const attendu = await getReliabilityCore(direct.ctx);
    // Le monde n'est pas vide : des cycles en cours, de l'argent, des relevés.
    expect(attendu.coherence.payDue.cycles).toBeGreaterThan(15);
    expect(attendu.coherence.payDue.displayedTotal).toBeGreaterThan(0);
    const releves = t.publications.flatMap((p) => (typeof p.latestSnapshotAt === "number" ? [p.latestSnapshotAt] : []));
    expect(attendu.freshness.find((f) => f.source === "scraping")?.lastSyncMs).toBe(Math.max(...releves));

    await rangerLaPaie(t);
    const { mem, ctx } = contexte(t);
    expect(await getReliabilityCore(ctx)).toEqual(attendu);
    // La fraîcheur du relevé : UNE publication, par l'index.
    expect(mem.bytesByTable().publications ?? 0).toBeLessThan(2_000);
    expect(mem.bytesByTable().metricSnapshots ?? 0).toBe(0);
    // Mesuré : 6 438 → 4 384 Ko sur ce monde (−32 %).
    expect(mem.bytes()).toBeLessThan(direct.mem.bytes() - poids(t.publications));
  });
});

describe("progression créatrice : ses assignations lues une fois", () => {
  it("rend la même progression, en lisant ses assignations une seule fois", async () => {
    const t = monde();
    const elle = plusChargee(t);
    const userId = connecter(t, elle);
    const sesAssignations = t.assignments.filter((a) => a.creatorId === elle._id);
    // Référence : le cumul par son chemin d'avant (il relit lui-même ses assignations).
    const ref = contexte(t, userId);
    const cumulAttendu = await creatorCumulViews(ref.ctx, P as Id<"projects">, elle._id as Id<"creators">);
    expect(cumulAttendu).toBeGreaterThan(0);

    const { mem, ctx } = contexte(t, userId);
    const r = (await handler(getMyProgression)(ctx, { projectId: P })) as {
      cumulViews: number;
      publishedPostsCount: number;
      pendingCelebrations: unknown[];
    };
    expect(r.cumulViews).toBe(cumulAttendu);
    expect(r.publishedPostsCount).toBe(sesAssignations.filter((a) => a.status === "published" || a.status === "paid").length);
    expect(mem.bytesByTable().assignments).toBe(poids(sesAssignations));
  });
});

describe("overlay de célébration du shell : ses seules célébrations", () => {
  it("rend les célébrations de getMyProgression, sans lire assignations, publications ni relevés", async () => {
    const t = monde();
    // Une créatrice avec des paliers en attente (et des vus, et des vieux).
    const elle = t.creators[0];
    const userId = connecter(t, elle);
    const complet = contexte(t, userId);
    const progression = (await handler(getMyProgression)(complet.ctx, { projectId: P })) as {
      pendingCelebrations: { seuilVues: number }[];
    };
    expect(progression.pendingCelebrations.length).toBeGreaterThan(0);

    const { mem, ctx } = contexte(t, userId);
    expect(await handler(getMyPendingCelebrations)(ctx, { projectId: P })).toEqual(progression.pendingCelebrations);
    const lu = mem.bytesByTable();
    expect(lu.assignments ?? 0).toBe(0);
    expect(lu.publications ?? 0).toBe(0);
    expect(lu.metricSnapshots ?? 0).toBe(0);
    expect(mem.bytes()).toBeLessThan(complet.mem.bytes() / 10);
  });
});

describe("missions de la créatrice : un compte et une campagne lus une fois par liste", () => {
  it("rend les mêmes libellés et pseudos, en lisant chaque document une fois", async () => {
    const t = monde();
    const elle = plusChargee(t);
    const { mem, ctx } = contexte(t);
    const lignes = (await handler(listAssignmentsAsAdmin)(ctx, { projectId: P, creatorId: elle._id })) as {
      _id: string;
      formatName: string;
      targets: { accountHandle: string | null }[];
    }[];
    const siennes = t.assignments.filter((a) => a.creatorId === elle._id && a.status !== "cancelled");
    expect(lignes).toHaveLength(siennes.length);
    const parId = new Map([...t.comptes, ...t.scriptCampaigns].map((d) => [d._id, d]));
    for (const l of lignes) {
      const a = siennes.find((x) => x._id === l._id)!;
      const combo = a.scriptCombo as { campaignId: string };
      expect(l.formatName).toBe(parId.get(combo.campaignId)?.displayName);
      expect(l.targets.map((x) => x.accountHandle)).toEqual(
        (a.targets as { accountId: string }[]).map((x) => parId.get(x.accountId)?.handle),
      );
    }
    const sesComptes = t.comptes.filter((c) => c.creatorId === elle._id);
    const sesCampagnes = t.scriptCampaigns.filter((c) =>
      siennes.some((a) => (a.scriptCombo as { campaignId: string }).campaignId === c._id),
    );
    expect(mem.bytesByTable().comptes).toBe(poids(sesComptes));
    expect(mem.bytesByTable().scriptCampaigns).toBe(poids(sesCampagnes));
  });
});
