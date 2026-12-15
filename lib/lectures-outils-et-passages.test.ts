import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import type { ProjectQueryCtx } from "../convex/functions";
import {
  getProjectProfitabilityCore,
  profitabilityBase,
  profitabilityCreatorsPart,
} from "../convex/profitability";
import { assembleProfitability } from "../convex/profitabilityMath";
import { finishComptaSync, whopCurrenciesOf } from "../convex/compta";
import { listVideoSubmittedCore } from "../convex/assignments";
import { computeDecisionDashboard } from "../convex/dashboardDecisions";
import { memoryDb, type MemoryDoc } from "./convex-memory-db";

/**
 * FACTURE CONVEX, 2e PASSE (15/12/2026) — quatre lectures qui relisaient une
 * table entière pour en consulter une poignée de lignes. Mesures prod du 15/12,
 * lectures base par jour :
 *   - outil MCP `rentabilite` (`mcpTools.lireRentabiliteCreatrices`) 0,21 Gio :
 *     chaque lot de quatre créatrices relisait TOUTES les publications du
 *     projet (14 lots sur Snytch) ;
 *   - fin de passage compta (`compta.finishComptaSync`) 0,075 Gio : tous les
 *     paiements Whop relus chaque heure pour en tirer trois devises ;
 *   - file de validation (`assignments.listVideoSubmitted`) 0,044 Gio : toutes
 *     les briques du projet pour nommer celles des vidéos en attente ;
 *   - décisions de l'accueil (`dashboardDecisions.computeDecisionsJson`, toutes
 *     les heures) : toutes les briques du projet pour les hooks du LAB et les
 *     hooks morts.
 *
 * Chaque test affirme la MÊME sortie qu'avant et le poids lu. Rejoué aussi sur
 * un export de prod le 15/12 : sorties identiques sur les quatre projets.
 * Données inventées.
 */

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-15T13:20:00Z");
const P = "projects_test";
const P2 = "projects_voisin";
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
const poids = (docs: readonly MemoryDoc[]) => docs.reduce((n, d) => n + JSON.stringify(d).length, 0);

const TABLES = [
  "projects", "users", "memberships", "creators", "assignments", "publications",
  "metricSnapshots", "payments", "pricings", "bonusUnlocks", "challengeWins",
  "comptes", "formats", "whopPayments", "whopMemberships", "syncMarkers",
  "scriptCampaigns", "scriptBricks", "assignmentScripts", "challenges",
  "comptaState", "comptaMonths", "accountProfileSnapshots", "earlyReadings",
];

function vide(): Record<string, MemoryDoc[]> {
  seq = 0;
  const t: Record<string, MemoryDoc[]> = Object.fromEntries(TABLES.map((n) => [n, []]));
  t.users.push({ _id: ADMIN, _creationTime: 1, role: "superadmin", email: "admin@exemple.test" });
  return t;
}

type Handler = { _handler: (ctx: unknown, args: unknown) => Promise<unknown> };
const handler = (f: unknown) => (f as Handler)._handler;

function contexte(t: Record<string, MemoryDoc[]>) {
  const mem = memoryDb(t, { limit: null });
  const ctx = {
    db: mem.db,
    projectId: P as Id<"projects">,
    userId: ADMIN as Id<"users">,
    storage: { getUrl: async () => null },
  };
  return { mem, ctx: ctx as unknown as ProjectQueryCtx };
}

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterAll(() => {
  vi.useRealTimers();
});

/* ── Outil MCP `rentabilite` ─────────────────────────────────────────────── */

/**
 * Un projet Whop à la forme de Snytch, en petit : des créatrices publiées sur
 * TikTok et Instagram, des relevés, des ventes. Et les cas de bord du
 * chargement par lot : une mission au seul champ legacy `publicationId`, une
 * qui cite une publication d'un autre projet, une qui cite une publication
 * supprimée, une créatrice qui travaille aussi pour un autre projet.
 */
function mondeRentabilite() {
  const t = vide();
  const add = (table: string, d: MemoryDoc) => (t[table].push(d), d);
  t.projects.push(
    { _id: P, _creationTime: 1, slug: "projet-test", name: "Projet test", payCurrency: "eur", whop: { companyId: "biz_test" } },
    { _id: P2, _creationTime: 2, slug: "projet-voisin", name: "Projet voisin", payCurrency: "eur" },
  );
  const pricing = add("pricings", doc("pricings", {
    projectId: P, name: "Barème partenaire", currency: "eur", montantFixe: 87.5, nbVideosCible: 12,
    tauxCPM: 1.35, seuilBonusVues: 0, montantBonus: 0,
  }));
  const snapshot = { currency: "eur", montantFixe: 87.5, nbVideosCible: 12, tauxCPM: 1.35, montantBonus: 0, seuilBonusVues: 0, pricingId: pricing._id };
  const prenoms = ["Camille Moreau", "Inès Haddad", "Léa Fontaine", "Sofia Martins", "Jade Lefebvre", "Manon Petit", "Chloé Bernard", "Yasmine Belkacem", "Emma Rousseau"];
  for (const [i, nom] of prenoms.entries()) {
    const creator = add("creators", doc("creators", {
      projectId: P, name: nom, email: `c${i}@exemple.test`, status: "active", createdAt: NOW - 200 * DAY,
      firstPostAt: NOW - 120 * DAY,
    }));
    const handle = nom.toLowerCase().replace(/[^a-z]+/g, ".");
    const comptes = ["TikTok", "Instagram"].map((plateforme) => add("comptes", doc("comptes", {
      projectId: P, creatorId: creator._id, handle: `@${handle}.${plateforme.toLowerCase()}`, plateforme, notes: "", status: "actif",
    })));
    for (let n = 0; n < 8 + i; n++) {
      const jour = 110 - n * 11.5 - i * 0.7;
      const publishedAt = Math.round(NOW - jour * DAY + 3_600_000 * 18 + 417);
      const pubs = comptes.map((c, k) => {
        const vues = Math.round((jour * 913.17 + k * 3_407.5 + i * 211) % 61_000) + 37;
        const p = add("publications", doc("publications", {
          projectId: P, compte: c.handle, plateforme: c.plateforme, datePubli: publishedAt,
          postUrl: `https://exemple.test/video/${seq}`, postTitle: texte(140, "Légende du post"),
          vuesLatest: vues, likesLatest: Math.round(vues / 19), latestSnapshotAt: NOW - DAY,
          isWarmup: n % 7 === 6, notes: texte(160, "Commentaire"),
        }));
        for (const d of [1, 7, 30]) {
          if (jour < d) continue;
          add("metricSnapshots", doc("metricSnapshots", {
            projectId: P, publicationId: p._id, capturedAt: publishedAt + d * DAY, daysSincePublication: d,
            vues: Math.round((vues * Math.min(d, 30)) / 30), likes: Math.round(vues / 19), createdAt: publishedAt + d * DAY, source: "apify",
          }));
        }
        return p;
      });
      // Une mission sur cinq n'a que le champ legacy : sa seconde publication n'est citée nulle part.
      const legacy = n % 5 === 4;
      add("assignments", doc("assignments", {
        projectId: P, creatorId: creator._id, creatorNameSnapshot: nom, status: "published",
        createdAt: publishedAt - 3 * DAY, dueDate: publishedAt, postDate: publishedAt - DAY, publishedAt,
        pricingSnapshot: snapshot, instructions: texte(220, "Consigne de tournage"),
        publicationId: pubs[0]._id,
        ...(legacy ? {} : {
          targets: pubs.map((p, k) => ({ accountId: comptes[k]._id, platform: p.plateforme, publicationId: p._id, publishedAt, publishedUrl: p.postUrl })),
        }),
      }));
    }
  }
  // Une publication d'un autre projet, et une supprimée, citées par une mission du projet.
  const voisine = add("publications", doc("publications", {
    projectId: P2, compte: "@voisine.tiktok", plateforme: "TikTok", datePubli: NOW - 40 * DAY,
    postUrl: "https://exemple.test/video/voisine", vuesLatest: 48_211, likesLatest: 2_004, latestSnapshotAt: NOW - DAY,
  }));
  const camille = t.creators[0];
  add("assignments", doc("assignments", {
    projectId: P, creatorId: camille._id, creatorNameSnapshot: camille.name, status: "published",
    createdAt: NOW - 45 * DAY, dueDate: NOW - 40 * DAY, publishedAt: NOW - 40 * DAY, pricingSnapshot: snapshot,
    targets: [
      { platform: "TikTok", publicationId: voisine._id, publishedAt: NOW - 40 * DAY },
      { platform: "Instagram", publicationId: "publications_supprimee", publishedAt: NOW - 40 * DAY },
    ],
  }));
  // La même créatrice travaille aussi pour l'autre projet : ces missions ne coûtent rien ici.
  for (let n = 0; n < 4; n++) {
    const p = add("publications", doc("publications", {
      projectId: P2, compte: "@camille.voisin", plateforme: "TikTok", datePubli: NOW - (30 + n) * DAY,
      postUrl: `https://exemple.test/video/v${n}`, vuesLatest: 91_500 + n, likesLatest: 3_000, latestSnapshotAt: NOW - DAY,
    }));
    add("assignments", doc("assignments", {
      projectId: P2, creatorId: camille._id, status: "published", createdAt: NOW - (33 + n) * DAY,
      dueDate: NOW - (30 + n) * DAY, publishedAt: NOW - (30 + n) * DAY, pricingSnapshot: snapshot,
      targets: [{ platform: "TikTok", publicationId: p._id, publishedAt: NOW - (30 + n) * DAY }],
    }));
  }
  // Des ventes Whop sur quatre mois.
  for (let m = 0; m < 400; m++) {
    add("whopPayments", doc("whopPayments", {
      projectId: P, whopId: `pay_${m}`, status: m % 13 === 0 ? "refunded" : "paid", rawStatus: "paid", currency: "eur",
      grossAmount: 9.99, feeAmount: 1.13, netAmount: 8.86, refundedAmount: m % 13 === 0 ? 9.99 : 0,
      paidAt: NOW - ((m * 7) % 120) * DAY - 5_000_000, membershipId: `mem_${m}`, importedAt: NOW, updatedAt: NOW,
    }));
  }
  return t;
}

/** Les appels de l'outil : la base, puis un lot de quatre créatrices par query (cf mcpTools `lireRentabilite`). */
async function parLOutil(t: Record<string, MemoryDoc[]>, periode?: { du: string; au: string }) {
  const base = await profitabilityBase(contexte(t).ctx, periode);
  if (!base.configured || !("creatorIds" in base)) throw new Error("projet sans Whop");
  const lots: Id<"creators">[][] = [];
  for (let i = 0; i < base.creatorIds.length; i += 4) lots.push(base.creatorIds.slice(i, i + 4));
  const parts = [];
  for (const lot of lots) {
    parts.push(await profitabilityCreatorsPart(contexte(t).ctx, lot, periode !== undefined));
  }
  return { sortie: assembleProfitability(base, parts), lots };
}

describe("outil MCP rentabilite : un lot ne lit que les publications de ses créatrices", () => {
  it("rend la carte Rentabilité, au centime", async () => {
    const t = mondeRentabilite();
    const carte = await getProjectProfitabilityCore(contexte(t).ctx);
    // Le monde n'est pas vide : de l'argent dépensé, des vues payées.
    expect(carte.total.creatorCost).toBeGreaterThan(100);
    expect((await parLOutil(t)).sortie).toEqual(carte);
  });

  it("sur une période : mêmes vidéos facturées, posts compris", async () => {
    const t = mondeRentabilite();
    const periode = { du: "2026-10-01", au: "2026-12-10" };
    const carte = await getProjectProfitabilityCore(contexte(t).ctx, { periode });
    expect((await parLOutil(t, periode)).sortie).toEqual(carte);
  });

  it("chaque lot lit les publications que citent les missions de ses créatrices, rien d'autre", async () => {
    const t = mondeRentabilite();
    const { lots } = await parLOutil(t);
    const lot = lots[0];
    const { mem, ctx } = contexte(t);
    await profitabilityCreatorsPart(ctx, lot, true);
    const citees = new Set(
      t.assignments
        .filter((a) => lot.includes(a.creatorId as Id<"creators">) && a.projectId === P)
        .flatMap((a) => [
          a.publicationId as string | undefined,
          ...((a.targets as { publicationId?: string }[] | undefined) ?? []).map((x) => x.publicationId),
        ]),
    );
    // La publication de l'autre projet est lue DEUX fois : écartée de la carte,
    // le moteur la relit par son id — comme avant, où la carte du projet ne
    // l'avait pas non plus. La supprimée n'existe pas.
    const voisine = t.publications.filter((p) => citees.has(p._id) && p.projectId !== P);
    expect(voisine).toHaveLength(1);
    expect(mem.bytesByTable().publications).toBe(
      poids(t.publications.filter((p) => citees.has(p._id))) + poids(voisine),
    );
  });
});

/* ── Fin de passage compta ───────────────────────────────────────────────── */

function mondeCompta() {
  const t = vide();
  t.projects.push({
    _id: P, _creationTime: 1, slug: "projet-test", name: "Projet test", payCurrency: "eur",
    fxRatesToRevenue: [{ currency: "usd", rate: 0.9214 }, { currency: "brl", rate: 0.1688 }],
  });
  t.comptaState.push(doc("comptaState", { projectId: P, rules: [], exports: [], lastPostedAt: NOW - 3 * DAY }));
  const devises: [string, number][] = [["eur", 180], ["EUR", 3], ["usd", 41], ["", 1], ["brl", 9]];
  let m = 0;
  for (const [currency, n] of devises) {
    for (let k = 0; k < n; k++, m++) {
      t.whopPayments.push(doc("whopPayments", {
        projectId: P, whopId: `pay_${m}`, status: "paid", rawStatus: "paid", currency,
        grossAmount: 12.49, feeAmount: 1.37, netAmount: 11.12, refundedAmount: 0,
        paidAt: NOW - ((m * 3) % 90) * DAY, membershipId: `mem_${m}`, importedAt: NOW, updatedAt: NOW,
      }));
    }
  }
  // Un autre projet, en livres : jamais dans ce projet-ci.
  t.whopPayments.push(doc("whopPayments", {
    projectId: P2, whopId: "pay_voisin", status: "paid", rawStatus: "paid", currency: "gbp",
    grossAmount: 7.99, feeAmount: 0.9, netAmount: 7.09, refundedAmount: 0, paidAt: NOW - DAY, importedAt: NOW, updatedAt: NOW,
  }));
  return t;
}

describe("fin de passage compta : les devises Whop lues une par une", () => {
  it("les devises distinctes du projet, casse comprise, en lisant un paiement par devise", async () => {
    const t = mondeCompta();
    const { mem, ctx } = contexte(t);
    expect(await whopCurrenciesOf(ctx, P as Id<"projects">)).toEqual(["", "EUR", "brl", "eur", "usd"]);
    expect(mem.reads()).toBe(5);
  });

  it("la devise de référence reste celle qu'on tirait de tous les paiements", async () => {
    const t = mondeCompta();
    const { mem } = contexte(t);
    const patches: Record<string, unknown>[] = [];
    const db = Object.assign(Object.create(null) as object, mem.db as object, {
      patch: async (_id: string, v: Record<string, unknown>) => {
        patches.push(v);
      },
    });
    await handler(finishComptaSync)({ db }, {
      projectId: P, at: NOW, lastError: null, lastPostedAt: null, historyComplete: true, scanError: null,
    });
    // eur, usd, brl vus ; seul l'euro n'a pas de taux : c'est la référence.
    expect(patches.map((p) => p.referenceCurrency)).toEqual(["eur"]);
  });
});

/* ── File de validation ──────────────────────────────────────────────────── */

function mondeValidation() {
  const t = vide();
  const add = (table: string, d: MemoryDoc) => (t[table].push(d), d);
  t.projects.push({ _id: P, _creationTime: 1, slug: "projet-test", name: "Projet test" });
  const campagne = add("scriptCampaigns", doc("scriptCampaigns", { projectId: P, name: "Format parlé · Quand il dit", status: "active", createdAt: NOW - 90 * DAY }));
  const voisine = add("scriptCampaigns", doc("scriptCampaigns", { projectId: P2, name: "Campagne voisine", status: "active", createdAt: NOW - 90 * DAY }));
  const brique = (projectId: string, campaignId: string, kind: string, label: string, extra: Record<string, unknown> = {}) =>
    add("scriptBricks", doc("scriptBricks", {
      projectId, campaignId, kind, label, content: texte(380, `Texte de la brique ${label}`), active: true,
      createdAt: NOW - 80 * DAY, ...extra,
    }));
  // Le projet a beaucoup de briques ; la file n'en nomme que quelques-unes.
  for (let k = 0; k < 120; k++) brique(P, campagne._id, ["hook", "flux", "cta"][k % 3], `Brique ${k}`);
  const hookLibre = brique(P, campagne._id, "hook", "Hook « il a liké son ex »", {
    libre: true, direction: "Raconter la scène comme si on y était", autresExemples: ["Il like encore ses photos de 2023"],
  });
  const hook = brique(P, campagne._id, "hook", "Hook « 3 h du matin »");
  const flux = brique(P, campagne._id, "flux", "Flux démo de l'app");
  const cta = brique(P, campagne._id, "cta", "CTA lien en bio");
  const hookVoisin = brique(P2, voisine._id, "hook", "Hook d'un autre projet");
  const creator = add("creators", doc("creators", { projectId: P, name: "Inès Haddad", status: "active", createdAt: NOW - 60 * DAY }));
  const soumise = (combo: Record<string, string> | undefined, h: number) =>
    add("assignments", doc("assignments", {
      projectId: P, creatorId: creator._id, status: "video_submitted", createdAt: NOW - 3 * DAY,
      dueDate: NOW + DAY, postDate: NOW + h * 3_600_000, inReviewSince: NOW - h * 3_600_000,
      ...(combo ? { scriptCombo: { campaignId: campagne._id, comboKey: `k${h}`, ...combo } } : {}),
      targets: [{ platform: "TikTok" }],
    }));
  soumise({ hookBrickId: hookLibre._id, fluxBrickId: flux._id, ctaBrickId: cta._id }, 1);
  soumise({ hookBrickId: hook._id, fluxBrickId: flux._id, ctaBrickId: cta._id }, 2);
  soumise({ hookBrickId: hookVoisin._id, fluxBrickId: flux._id, ctaBrickId: "scriptBricks_supprimee" }, 3);
  soumise(undefined, 4);
  return { t, lues: [hookLibre, hook, flux, cta, hookVoisin] };
}

describe("file de validation : les briques des seules vidéos en attente", () => {
  it("mêmes libellés de combo : une brique d'un autre projet ou supprimée reste « ? »", async () => {
    const { t } = mondeValidation();
    const { ctx } = contexte(t);
    const lignes = await listVideoSubmittedCore(ctx);
    expect(lignes.map((l) => [l.comboSummary, l.hookLibre])).toEqual([
      ["Hook « il a liké son ex » · Flux démo de l'app · CTA lien en bio", true],
      ["Hook « 3 h du matin » · Flux démo de l'app · CTA lien en bio", false],
      ["? · Flux démo de l'app · ?", false],
      [null, false],
    ]);
  });

  it("ne lit que les briques citées", async () => {
    const { t, lues } = mondeValidation();
    const { mem, ctx } = contexte(t);
    await listVideoSubmittedCore(ctx);
    expect(mem.bytesByTable().scriptBricks).toBe(poids(lues));
  });
});

/* ── Décisions de l'accueil ──────────────────────────────────────────────── */

function mondeDecisions() {
  const t = vide();
  const add = (table: string, d: MemoryDoc) => (t[table].push(d), d);
  t.projects.push({ _id: P, _creationTime: 1, slug: "projet-test", name: "Projet test" });
  const camp = (projectId: string, name: string) =>
    add("scriptCampaigns", doc("scriptCampaigns", { projectId, name, status: "active", createdAt: NOW - 120 * DAY }));
  const lab = camp(P, "Format Warmup LAB 🇫🇷");
  camp(P, "Format Warmup - Ouvertures prouvées 🇫🇷");
  const autre = camp(P, "Format 3 - POV Demo 🇫🇷");
  const voisine = camp(P2, "Format voisin");
  const brique = (projectId: string, campaignId: string, kind: string, label: string, active = true) =>
    add("scriptBricks", doc("scriptBricks", {
      projectId, campaignId, kind, label, content: texte(260, `Accroche ${label}`), active, createdAt: NOW - 100 * DAY,
    }));
  // Le gros des briques : flux, CTA et hooks jamais publiés, que les décisions n'ont pas à lire.
  for (let k = 0; k < 150; k++) brique(P, k % 2 ? lab._id : autre._id, k % 3 === 0 ? "cta" : "flux", `Remplissage ${k}`);
  const A = brique(P, lab._id, "hook", "A — LAB qui qualifie");
  const B = brique(P, lab._id, "hook", "B — LAB désactivé", false);
  const C = brique(P, lab._id, "hook", "C — LAB sous le seuil");
  const D = brique(P, autre._id, "hook", "D — hors LAB qui qualifierait");
  const E = brique(P, autre._id, "hook", "E — mort, actif");
  const F = brique(P, autre._id, "hook", "F — mort, désactivé", false);
  const G = brique(P2, voisine._id, "hook", "G — mort, autre projet");
  const flux = brique(P, autre._id, "flux", "Flux");
  const cta = brique(P, autre._id, "cta", "CTA");
  const post = (hookBrickId: string, campaignId: string, ilYa: number, vues: number, likes: number, saves: number, compte: string) =>
    add("publications", doc("publications", {
      projectId: P, compte, plateforme: "TikTok", datePubli: NOW - ilYa * DAY - 2_417_000,
      postUrl: `https://exemple.test/video/${seq}`, vuesLatest: vues, likesLatest: likes, savesLatest: saves,
      latestSnapshotAt: NOW - DAY, notes: "",
      scriptCombo: { campaignId, hookBrickId, fluxBrickId: flux._id, ctaBrickId: cta._id, comboKey: `${hookBrickId}|${flux._id}|${cta._id}` },
    }));
  post(A._id, lab._id, 9, 23_418, 2_391, 402, "@lea.fontaine.tiktok");
  post(B._id, lab._id, 8, 31_007, 3_222, 517, "@lea.fontaine.tiktok");
  post(C._id, lab._id, 7, 5_211, 260, 31, "@sofia.martins.tiktok");
  post(D._id, autre._id, 6, 44_120, 4_870, 901, "@sofia.martins.tiktok");
  post(E._id, autre._id, 12, 312, 9, 1, "@jade.lefebvre.tiktok");
  post(E._id, autre._id, 10, 547, 14, 0, "@manon.petit.tiktok");
  post(F._id, autre._id, 11, 104, 3, 0, "@jade.lefebvre.tiktok");
  post(F._id, autre._id, 9, 211, 5, 0, "@manon.petit.tiktok");
  post(G._id, voisine._id, 13, 58, 1, 0, "@chloe.bernard.tiktok");
  post(G._id, voisine._id, 12, 61, 2, 0, "@chloe.bernard.tiktok");
  return { t, A, E, lues: [A, B, C, E, F, G] };
}

describe("décisions de l'accueil : les hooks du LAB et les hooks morts, sans toutes les briques", () => {
  it("mêmes graduations : hooks actifs du LAB dont le meilleur run qualifie", async () => {
    const { t, A } = mondeDecisions();
    const { ctx } = contexte(t);
    const d = await computeDecisionDashboard(ctx, P as Id<"projects">, NOW);
    expect(d.graduations.map((g) => [g.brickId, g.content, g.runs])).toEqual([[A._id, A.content, 1]]);
  });

  it("mêmes hooks morts : actifs, du projet", async () => {
    const { t, E } = mondeDecisions();
    const { ctx } = contexte(t);
    const d = await computeDecisionDashboard(ctx, P as Id<"projects">, NOW);
    expect(d.deadHooks.map((h) => [h.brickId, h.runs, h.bestViews, h.campaignName])).toEqual([
      [E._id, 2, 547, "Format 3 - POV Demo 🇫🇷"],
    ]);
  });

  it("ne lit que les hooks du LAB et ceux des hooks candidats", async () => {
    const { t, lues } = mondeDecisions();
    const { mem, ctx } = contexte(t);
    await computeDecisionDashboard(ctx, P as Id<"projects">, NOW);
    expect(mem.bytesByTable().scriptBricks).toBe(poids(lues));
  });
});
