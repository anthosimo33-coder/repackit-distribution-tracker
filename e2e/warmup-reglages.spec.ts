import { test, expect, adminPath } from "./fixtures/auth-fixture";
import { createE2eClient, E2E_SECRET } from "./helpers/authed-client";
import { api } from "../convex/_generated/api";
import { config } from "dotenv";

config({ path: ".env.local" });
const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!convexUrl) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const convex = createE2eClient(convexUrl);

/**
 * RÉGLAGE DES DURÉES DE WARMUP par l'admin.
 *
 * Le point du chantier : la durée est une règle PRODUIT, elle doit se changer
 * sans PR. Et un champ VIDE doit vouloir dire « ce projet n'utilise pas cette
 * plateforme », pas « zéro jour » — c'est la distinction que l'écran doit tenir.
 */
test.describe("Réglages — durée de warmup du projet", () => {
  test.afterEach(async () => {
    // Le projet e2e est PARTAGÉ : on le rend à son barème habituel (7/14/7,
    // posé par ensureE2eProject), sinon les specs de warmup qui suivent
    // verraient une cible qu'elles n'attendent pas.
    const projectId = await convex.getProjectId();
    await convex.mutation(api.comptes.e2eSetProjectWarmupDays, {
      secret: E2E_SECRET,
      projectId,
      tiktok: 7,
      instagram: 14,
      youtube: 7,
    });
  });

  test("régler 4 jours, puis vider un champ = « non défini »", async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto(adminPath("/comptes"));
    await page.getByRole("button", { name: /durées de warmup/i }).click();

    const panel = page.getByRole("dialog");
    await expect(panel).toBeVisible();
    await expect(
      panel.getByText(/ne change que les chauffes à venir/i),
    ).toBeVisible();

    // Régler TikTok et Instagram à 4, laisser YouTube vide (hors périmètre).
    // 4 et pas 3 : 3 est le repli de l'app sur ces deux plateformes depuis le
    // 2026-12-04, un réglage ignoré passerait inaperçu.
    // Le panneau a plusieurs sections enregistrables (mots-clés, durées) : on
    // vise celle des durées par son titre.
    const durees = panel.getByRole("region", { name: /durée de warmup, par plateforme/i });
    await durees.getByLabel("TikTok").fill("4");
    await durees.getByLabel("Instagram").fill("4");
    await durees.getByLabel("YouTube").fill("");
    // Facebook réglé, Snapchat laissé vide : les deux nouvelles plateformes
    // suivent la même règle que les trois premières.
    await durees.getByLabel("Facebook").fill("5");
    await durees.getByLabel("Snapchat").fill("");
    await durees.getByRole("button", { name: /enregistrer/i }).click();
    await expect(page.getByText(/durées de warmup enregistrées/i)).toBeVisible({
      timeout: 10_000,
    });

    // Le serveur a bien retenu 4/4 ET l'absence de YouTube.
    const saved = await convex.query(api.projects.getWarmupSettings, {});
    expect(saved.defined.tiktok).toBe(4);
    expect(saved.defined.instagram).toBe(4);
    expect(saved.defined.youtube).toBeNull();
    // Un champ vide n'est PAS zéro : la plateforme prend le défaut.
    expect(saved.effective.youtube).toBe(7);
    expect(saved.defined.facebook).toBe(5);
    expect(saved.defined.snapchat).toBeNull();
    expect(saved.effective.snapchat).toBe(7);

    // Un compte créé maintenant prend 4 — la règle vaut vraiment.
    const id = await convex.mutation(api.comptes.createCompte, {
      handle: `[E2E_TEST]_reglage_${Date.now()}`,
      plateforme: "TikTok",
      status: "warmup",
      warmupStartedAt: Date.now(),
      notes: "",
    });
    // Et un compte Facebook prend SA durée, pas celle d'une autre plateforme.
    const idFb = await convex.mutation(api.comptes.createCompte, {
      handle: `[E2E_TEST]_reglage_fb_${Date.now()}`,
      plateforme: "Facebook",
      status: "warmup",
      warmupStartedAt: Date.now(),
      notes: "",
    });
    const rows = await convex.query(api.comptes.listComptes, {});
    expect(rows.find((r) => String(r._id) === String(id))?.targetDays).toBe(4);
    expect(rows.find((r) => String(r._id) === String(idFb))?.targetDays).toBe(5);
  });

  test("un appel SANS les clés Facebook/Snapchat ne les efface pas", async () => {
    // Cas réel : un onglet ouvert avant leur arrivée envoie trois clés.
    await convex.mutation(api.projects.setWarmupSettings, {
      tiktok: 3,
      instagram: null,
      youtube: null,
      facebook: 4,
      snapchat: 6,
    });
    await convex.mutation(api.projects.setWarmupSettings, {
      tiktok: 5,
      instagram: null,
      youtube: null,
    });
    const apres = await convex.query(api.projects.getWarmupSettings, {});
    expect(apres.defined.tiktok).toBe(5);
    expect(apres.defined.facebook).toBe(4);
    expect(apres.defined.snapchat).toBe(6);
    // Contrôle de présence : un null EXPLICITE, lui, vide bien la plateforme.
    await convex.mutation(api.projects.setWarmupSettings, {
      tiktok: 5,
      instagram: null,
      youtube: null,
      facebook: null,
    });
    const vide = await convex.query(api.projects.getWarmupSettings, {});
    expect(vide.defined.facebook).toBeNull();
    expect(vide.defined.snapchat).toBe(6);
  });

  test("une durée hors bornes est REFUSÉE côté serveur", async () => {
    // La garde n'est pas qu'un `min` d'input : l'écran n'est pas la barrière.
    await expect(
      convex.mutation(api.projects.setWarmupSettings, {
        tiktok: 0,
        instagram: null,
        youtube: null,
      }),
    ).rejects.toThrow(/invalide/i);
    await expect(
      convex.mutation(api.projects.setWarmupSettings, {
        tiktok: 999,
        instagram: null,
        youtube: null,
      }),
    ).rejects.toThrow(/invalide/i);
    // Contrôle de présence : une valeur licite passe.
    await expect(
      convex.mutation(api.projects.setWarmupSettings, {
        tiktok: 5,
        instagram: null,
        youtube: null,
      }),
    ).resolves.toEqual({ updated: true });
  });
});
