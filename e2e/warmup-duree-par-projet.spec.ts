import { test, expect } from "./fixtures/auth-fixture";
import { createE2eClient, E2E_SECRET } from "./helpers/authed-client";
import { createCreatorSession } from "./helpers/creator-client";
import { api } from "../convex/_generated/api";
import { config } from "dotenv";

config({ path: ".env.local" });
const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!convexUrl) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const convex = createE2eClient(convexUrl);
const MARKER = "[E2E_TEST]";

/**
 * DURÉE DE WARMUP PAR PROJET — les CINQ chemins d'écriture.
 *
 * Le danger du chantier n'est pas le calcul, c'est l'OUBLI : un chemin qui
 * figerait le repli pendant que le projet dit autre chose, sans erreur ni test
 * rouge. Le paramètre obligatoire le rend impossible à compiler ; ce fichier le
 * rend impossible à régresser, chemin par chemin.
 *
 * Le projet de test est réglé à 5 jours partout, une valeur que rien d'autre ne
 * porte : ni le repli de l'app (3 sur TikTok et Instagram, 7 sur YouTube), ni le
 * barème habituel du projet e2e (7/14/7). Un chemin qui ignorerait le projet
 * poserait 3, 7 ou 14, et l'assertion tomberait.
 */
test.describe("Warmup — la durée du PROJET est posée par tous les chemins", () => {
  test("les 5 chemins d'écriture posent 5, la durée du projet, pas le repli", async () => {
    test.setTimeout(180_000);
    const ts = Date.now();
    const projectId = await convex.getProjectId();
    // ⚠️ Le projet e2e est PARTAGÉ par toute la suite. On le règle à 5 jours le
    // temps de ce test, et on le REMET à son barème habituel (7/14/7, posé par
    // ensureE2eProject) dans un `finally` — sans quoi les specs de warmup qui
    // suivent (checks, restart) verraient une cible de 5 là où elles attendent
    // 7, et tomberaient sans rapport avec leur propre sujet.
    const restore = async () =>
      convex.mutation(api.comptes.e2eSetProjectWarmupDays, {
        secret: E2E_SECRET,
        projectId,
        tiktok: 7,
        instagram: 14,
        youtube: 7,
      });
    await convex.mutation(api.comptes.e2eSetProjectWarmupDays, {
      secret: E2E_SECRET,
      projectId,
      tiktok: 5,
      instagram: 5,
      youtube: 5,
    });
    try {

    const target = async (id: string) => {
      const rows = await convex.query(api.comptes.listComptes, {});
      const row = rows.find((r) => String(r._id) === String(id));
      expect(row, "compte introuvable dans listComptes").toBeTruthy();
      return row!.warmupProtocol?.targetDays;
    };

    // ── Chemin 1 — createCompte (admin) ────────────────────────────────────
    const c1 = await convex.mutation(api.comptes.createCompte, {
      handle: `${MARKER}_tt_create_${ts}`,
      plateforme: "TikTok",
      status: "warmup",
      warmupStartedAt: Date.now(),
      notes: "",
    });
    expect(await target(c1), "createCompte").toBe(5);

    // Instagram aussi : c'est la plateforme où le repli disait 14 avant le 04/12.
    const c1b = await convex.mutation(api.comptes.createCompte, {
      handle: `${MARKER}_ig_create_${ts}`,
      plateforme: "Instagram",
      status: "warmup",
      warmupStartedAt: Date.now(),
      notes: "",
    });
    expect(await target(c1b), "createCompte Instagram").toBe(5);

    // ── Chemin 2 — declareCompte (CRÉATRICE) ───────────────────────────────
    const creator = await createCreatorSession(convexUrl, {
      name: `${MARKER} Warmup Days ${ts}`,
      email: `e2e-warmupdays-${ts}@repackit.test`,
      password: "warmupdays-12345",
    });
    const c2 = await creator.client.mutation(api.comptes.declareCompte, {
      projectId: creator.projectId,
      handle: `${MARKER}_tt_declare_${ts}`,
      plateforme: "TikTok",
    });
    expect(await target(c2), "declareCompte (créatrice)").toBe(5);

    // ── Chemin 3 — declareManagedCompte (admin, compte géré) ───────────────
    const c3 = await convex.mutation(api.comptes.declareManagedCompte, {
      creatorId: creator.creatorId,
      handle: `${MARKER}_tt_managed_${ts}`,
      plateforme: "TikTok",
    });
    expect(await target(c3), "declareManagedCompte").toBe(5);

    // ── Chemin 4 — updateCompte, changement de plateforme (re-fige) ────────
    await convex.mutation(api.comptes.updateCompte, {
      id: c1,
      plateforme: "Instagram",
    });
    expect(await target(c1), "updateCompte (changement de plateforme)").toBe(5);

    // ── Chemin 5 — restartWarmup ───────────────────────────────────────────
    await convex.mutation(api.comptes.restartWarmup, { id: c3 });
    expect(await target(c3), "restartWarmup").toBe(5);

    // ── Chemin e2e — e2eSetWarmupChecks, utilisé par les autres specs ──────
    // S'il posait un défaut global, les tests de warmup deviendraient faux
    // sans que rien ne le signale.
    const c6 = await convex.mutation(api.comptes.createCompte, {
      handle: `${MARKER}_tt_e2e_${ts}`,
      plateforme: "TikTok",
      status: "warmup",
      warmupStartedAt: Date.now(),
      notes: "",
    });
    await convex.mutation(api.comptes.e2eSetWarmupChecks, {
      secret: E2E_SECRET,
      id: c6,
      dailyChecks: ["2026-01-01", "2026-01-02", "2026-01-03", "2026-01-04"],
    });
    expect(await target(c6), "e2eSetWarmupChecks").toBe(5);

    // ── Le serveur SERT la durée : l'écran n'a plus à la calculer ──────────
    const rows = await convex.query(api.comptes.listComptes, {});
    const served = rows.find((r) => String(r._id) === String(c6));
    expect(served?.targetDays, "targetDays servi par listComptes").toBe(5);
    // 4 checks sur 5 → pas terminé. Contrôle de présence apparié plus bas.
    // (4 et pas 2 : avec le repli de 3, 4 checks auraient TERMINÉ le warmup.)
    expect(served?.warmupDone).toBe(false);

    await convex.mutation(api.comptes.e2eSetWarmupChecks, {
      secret: E2E_SECRET,
      id: c6,
      dailyChecks: [
        "2026-01-01",
        "2026-01-02",
        "2026-01-03",
        "2026-01-04",
        "2026-01-05",
      ],
    });
    const done = (await convex.query(api.comptes.listComptes, {})).find(
      (r) => String(r._id) === String(c6),
    );
    expect(done?.warmupDone, "5 checks sur 5 → terminé").toBe(true);
    } finally {
      await restore();
    }
  });
});
