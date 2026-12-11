import { test, expect, adminPath } from "./fixtures/auth-fixture";
import { createE2eClient } from "./helpers/authed-client";
import { createCreatorSession } from "./helpers/creator-client";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import type { Page } from "@playwright/test";
import { config } from "dotenv";

config({ path: ".env.local" });
const url = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!url) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const admin = createE2eClient(url);

/**
 * MOTS-CLÉS DE WARMUP PAR PAYS (décisions du 2026-12-10).
 *
 * Une liste par pays visé ; un compte reçoit celle du pays qu'il vise dès sa
 * déclaration ; ses mots-clés propres la REMPLACENT. Pas de liste par défaut :
 * un compte sans pays ne reçoit rien, jusqu'à ce que le créateur le choisisse
 * (une seule fois) ou que l'équipe le lui donne. Le pays se choisit à la
 * déclaration — pré-rempli avec celui de son autre compte, vide pour un premier.
 */
test.describe("Warmup — mots-clés par pays", () => {
  test.afterEach(async () => {
    // Projet e2e PARTAGÉ : on le rend sans liste, comme avant ce test.
    await admin.mutation(api.projects.setWarmupKeywordLists, { listes: [] });
  });

  /** Ajoute la liste d'un pays dans le panneau ouvert, avec ses mots-clés. */
  async function ajouterListe(page: Page, nom: string, mots: string[]) {
    const region = page.getByRole("dialog").getByRole("region", { name: /mots-clés du warmup/i });
    await region.getByRole("button", { name: "Ajouter une liste pour un pays" }).click();
    const choix = page.getByRole("dialog", { name: "Pays de la nouvelle liste" });
    await choix.getByPlaceholder("Chercher un pays").fill(nom);
    await choix.getByRole("option", { name: new RegExp(`^${nom}`) }).click();
    const champ = region.getByRole("textbox", { name: `Ajouter un mot-clé · ${nom}` });
    for (const m of mots) {
      await champ.fill(m);
      await champ.press("Enter");
    }
    return region;
  }

  test("listes France et États-Unis ; sans pays → rien ; donner un pays → la liste", async ({ page }) => {
    test.setTimeout(150_000);
    const ts = Date.now();
    const fr = [`kwfr-a-${ts}`, `kwfr-b-${ts}`];
    const us = [`kwus-a-${ts}`, `kwus-b-${ts}`, `kwus-c-${ts}`];
    const kwCompte = `kwcompte-${ts}`;

    // 1. L'admin écrit les deux listes dans le panneau de l'écran Comptes.
    await page.goto(adminPath("/comptes"));
    await page.getByRole("button", { name: /durées de warmup/i }).click();
    await ajouterListe(page, "France", fr);
    // Doublon à la casse près : écarté.
    const region = await ajouterListe(page, "États-Unis", [...us, us[0].toUpperCase()]);
    await region.getByRole("button", { name: "Enregistrer" }).click();
    await expect(page.getByText("Mots-clés enregistrés")).toBeVisible({ timeout: 10_000 });
    expect((await admin.query(api.projects.getWarmupKeywordLists, {})).listes).toEqual([
      { country: "FR", keywords: fr },
      { country: "US", keywords: us },
    ]);

    // 2. Un créateur déclare un compte qui vise les États-Unis : leur liste, aussitôt.
    const C = await createCreatorSession(url, {
      name: `[E2E_TEST] MotsCles ${ts}`,
      email: `e2e-creator-motscles-${ts}@repackit.test`,
      password: "creator-motscles-12345",
    });
    const mien = async (id: Id<"comptes">) =>
      (await C.client.query(api.comptes.listMyComptes, { projectId: C.projectId })).find((c) => c._id === id)!;
    // Premier compte : rien à pré-remplir.
    expect((await C.client.query(api.comptes.paysPourDeclarer, { projectId: C.projectId })).prerempli).toBeNull();
    const usId = await C.client.mutation(api.comptes.declareCompte, {
      projectId: C.projectId,
      plateforme: "TikTok",
      handle: `@e2e_motscles_us${ts}`,
      targetCountry: "US",
    });
    expect((await mien(usId)).warmupKeywords).toEqual(us);
    expect((await mien(usId)).targetCountrySource).toBe("creator");
    // Compte suivant : pré-rempli avec le pays de son autre compte.
    expect((await C.client.query(api.comptes.paysPourDeclarer, { projectId: C.projectId })).prerempli).toBe("US");

    // 3. Un compte SANS pays : aucun mot-clé, même si la France et les
    //    États-Unis ont leur liste. Le créateur le choisit, UNE fois.
    const sansId = await C.client.mutation(api.comptes.declareCompte, {
      projectId: C.projectId,
      plateforme: "Instagram",
      handle: `@e2e_motscles_sans${ts}`,
    });
    expect((await mien(sansId)).warmupKeywords).toEqual([]);
    expect((await mien(sansId)).warmupKeywordsSource).toBe("sans-pays");
    await C.client.mutation(api.comptes.choisirPaysDuCompte, { projectId: C.projectId, id: sansId, country: "FR" });
    expect((await mien(sansId)).warmupKeywords).toEqual(fr);
    await expect(
      C.client.mutation(api.comptes.choisirPaysDuCompte, { projectId: C.projectId, id: sansId, country: "US" }),
    ).rejects.toThrow(/COUNTRY_ALREADY_CHOSEN|déjà choisi/);

    // 4. Un 3e compte sans pays : l'équipe le lui donne depuis la fiche.
    const adminId = await C.client.mutation(api.comptes.declareCompte, {
      projectId: C.projectId,
      plateforme: "YouTube",
      handle: `@e2e_motscles_admin${ts}`,
    });
    await page.goto(adminPath(`/comptes/${adminId}`));
    await expect(page.getByTestId("compte-country-badge")).toContainText("Aucun pays visé", { timeout: 15_000 });
    await expect(page.getByText("Le créateur attend ses mots-clés.")).toBeVisible();
    await page.getByRole("button", { name: "Donner un pays" }).click();
    await page.getByRole("dialog", { name: /^Pays visé par/ }).getByRole("option", { name: /^France/ }).click();
    await expect(page.getByText(`Liste France · ${fr.length}`)).toBeVisible({ timeout: 10_000 });
    await expect.poll(async () => (await mien(adminId)).warmupKeywords).toEqual(fr);
    expect((await mien(adminId)).targetCountrySource).toBe("admin");

    // 5. Fiche du compte américain : son pays « choisi par le créateur », sa
    //    liste en lecture, puis personnalisée — elle REMPLACE la liste.
    await page.goto(adminPath(`/comptes/${usId}`));
    await expect(page.getByTestId("compte-country-badge")).toContainText("choisi par le créateur", {
      timeout: 15_000,
    });
    await expect(page.getByText(`Liste États-Unis · ${us.length}`)).toBeVisible();
    await page.getByRole("button", { name: "Personnaliser pour ce compte" }).click();
    await page.getByRole("button", { name: `Retirer ${us[1]}` }).click();
    const champCompte = page.getByRole("textbox", { name: "Ajouter un mot-clé" });
    await champCompte.fill(kwCompte);
    await champCompte.press("Enter");
    await expect(page.getByText("Propres à ce compte · 3")).toBeVisible();
    await page.getByRole("button", { name: "Enregistrer le protocole" }).click();
    await expect(page.getByText("Protocole enregistré")).toBeVisible({ timeout: 10_000 });
    expect((await mien(usId)).warmupKeywords).toEqual([us[0], us[2], kwCompte]);
    const reglage = await admin.query(api.projects.getWarmupKeywordLists, {});
    expect(reglage.comptesPropres.map((c) => c._id)).toContain(usId);

    // 6. Retour à la liste de son pays.
    await page.getByRole("button", { name: "Revenir à la liste États-Unis" }).click();
    await page.getByRole("button", { name: "Enregistrer le protocole" }).click();
    await expect(page.getByText(`Liste États-Unis · ${us.length}`)).toBeVisible({ timeout: 10_000 });
    await expect.poll(async () => (await mien(usId)).warmupKeywords, { timeout: 10_000 }).toEqual(us);
  });

  test("le panneau signale les comptes en chauffe sans mots-clés, et donne un pays sur place", async ({ page }) => {
    test.setTimeout(120_000);
    const ts = Date.now();
    const fr = [`kwfr-${ts}`];
    await admin.mutation(api.projects.setWarmupKeywordLists, { listes: [{ country: "FR", keywords: fr }] });
    const C = await createCreatorSession(url, {
      name: `[E2E_TEST] Alerte ${ts}`,
      email: `e2e-creator-alerte-${ts}@repackit.test`,
      password: "creator-alerte-12345",
    });
    const handleSans = `@e2e_alerte_sans${ts}`;
    const handleMx = `@e2e_alerte_mx${ts}`;
    const sansId = await C.client.mutation(api.comptes.declareCompte, {
      projectId: C.projectId,
      plateforme: "TikTok",
      handle: handleSans,
    });
    await C.client.mutation(api.comptes.declareCompte, {
      projectId: C.projectId,
      plateforme: "TikTok",
      handle: handleMx,
      targetCountry: "MX",
    });
    const reglage = await admin.query(api.projects.getWarmupKeywordLists, {});
    const attente = new Map(reglage.enAttente.map((c) => [c.handle, c]));
    expect(attente.get(handleSans)?.country).toBeNull();
    expect(attente.get(handleMx)).toMatchObject({ country: "MX", countrySource: "creator" });

    await page.goto(adminPath("/comptes"));
    await page.getByRole("button", { name: /durées de warmup/i }).click();
    const alerte = page.getByTestId("warmup-sans-pays");
    // Les deux cas à la fois : sans pays, et pays sans liste.
    await expect(alerte).toContainText("n'ont aucun mot-clé", { timeout: 15_000 });
    await alerte
      .getByRole("listitem")
      .filter({ hasText: handleSans })
      .getByRole("button", { name: "Donner un pays" })
      .click();
    await page.getByRole("dialog", { name: `Pays visé par ${handleSans}` }).getByRole("option", { name: /^France/ }).click();
    await expect(page.getByText(`Pays enregistré pour ${handleSans}`)).toBeVisible({ timeout: 10_000 });
    await expect(alerte.getByRole("listitem").filter({ hasText: handleSans })).toHaveCount(0);
    expect(
      (await C.client.query(api.comptes.listMyComptes, { projectId: C.projectId })).find((c) => c._id === sansId)!
        .warmupKeywords,
    ).toEqual(fr);
    // Le compte mexicain reste signalé, avec de quoi écrire la liste du Mexique.
    await expect(
      alerte.getByRole("listitem").filter({ hasText: handleMx }).getByRole("button", { name: "Écrire la liste" }),
    ).toBeVisible();
  });

  test("portail : déclarer avec un pays, puis choisir le pays d'un compte qui n'en a pas", async ({ browser }) => {
    test.setTimeout(150_000);
    const ts = Date.now();
    const fr = [`kwportfr-${ts}`];
    const us = [`kwportus-${ts}`];
    await admin.mutation(api.projects.setWarmupKeywordLists, {
      listes: [
        { country: "FR", keywords: fr },
        { country: "US", keywords: us },
      ],
    });
    const email = `e2e-creator-pays-${ts}@repackit.test`;
    const password = "creator-pays-12345";
    const C = await createCreatorSession(url, { name: `[E2E_TEST] Pays ${ts}`, email, password });
    // Un compte déclaré SANS pays (comme avant ce changement, ou depuis l'accueil).
    const handleSans = `@e2epayssans${ts}`;
    await C.client.mutation(api.comptes.declareCompte, {
      projectId: C.projectId,
      plateforme: "Instagram",
      handle: handleSans,
    });

    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const page = await ctx.newPage();
    try {
      await page.goto("/login");
      await page.getByLabel(/e-?mail/i).fill(email);
      await page.getByLabel(/mot de passe/i).fill(password);
      await page.getByRole("button", { name: /se connecter/i }).click();
      await page.waitForURL("**/app", { timeout: 30_000 });
      await page.goto("/app/comptes");

      // Sa carte l'invite à choisir le pays ; une fois choisi, la liste arrive.
      const besoin = page.getByTestId("warmup-keywords-need-country");
      await expect(besoin).toContainText("Choisis le pays de ton audience pour recevoir tes mots-clés.", {
        timeout: 15_000,
      });
      await besoin.getByRole("button", { name: "Choisir le pays" }).click();
      await page.getByPlaceholder("Chercher un pays").fill("Fra");
      await page.getByTestId("audience-country-FR").click();
      await expect(page.getByRole("button", { name: `Copier « ${fr[0]} »` })).toBeVisible({ timeout: 10_000 });
      await expect(besoin).toHaveCount(0);

      // Nouveau compte : pré-rempli avec la France de son autre compte ; il
      // choisit les États-Unis, dont la carte montre aussitôt la liste.
      await page.getByRole("button", { name: /déclarer un compte/i }).first().click();
      const dialog = page.getByRole("dialog", { name: "Déclarer un compte" });
      await dialog.getByLabel("Handle *", { exact: true }).fill(`@e2epaysus${ts}`);
      await expect(dialog.getByTestId("declare-country")).toContainText("France");
      await dialog.getByTestId("declare-country").click();
      await page.getByPlaceholder("Chercher un pays").fill("Éta");
      await page.getByTestId("audience-country-US").click();
      await expect(dialog.getByTestId("declare-country")).toContainText("États-Unis");
      await dialog.getByRole("button", { name: "Déclarer", exact: true }).click();
      await expect(dialog).toBeHidden({ timeout: 8000 });
      await expect(page.getByRole("button", { name: `Copier « ${us[0]} »` })).toBeVisible({ timeout: 10_000 });
    } finally {
      await ctx.close();
    }
  });

  test("portail : un premier compte ne se déclare pas sans pays", async ({ browser }) => {
    test.setTimeout(120_000);
    const ts = Date.now();
    const email = `e2e-creator-premier-${ts}@repackit.test`;
    const password = "creator-premier-12345";
    await createCreatorSession(url, { name: `[E2E_TEST] Premier ${ts}`, email, password });
    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const page = await ctx.newPage();
    try {
      await page.goto("/login");
      await page.getByLabel(/e-?mail/i).fill(email);
      await page.getByLabel(/mot de passe/i).fill(password);
      await page.getByRole("button", { name: /se connecter/i }).click();
      await page.waitForURL("**/app", { timeout: 30_000 });
      await page.goto("/app/comptes");
      await page.getByRole("button", { name: /déclarer un compte/i }).first().click();
      const dialog = page.getByRole("dialog", { name: "Déclarer un compte" });
      await dialog.getByLabel("Handle *", { exact: true }).fill(`@e2epremier${ts}`);
      // Jamais deviné : vide, et obligatoire.
      await expect(dialog.getByTestId("declare-country")).toContainText("Choisis un pays");
      await dialog.getByRole("button", { name: "Déclarer", exact: true }).click();
      await expect(dialog.getByText("Choisis le pays de ton audience.")).toBeVisible();
      await expect(dialog).toBeVisible();
    } finally {
      await ctx.close();
    }
  });

  test("le nom du pays d'une liste n'est jamais tronqué, même dans un panneau étroit", async ({ page }) => {
    // Vu en prod le 11/12 : « États-… » dans l'en-tête de la carte, les compteurs
    // prenant la place du nom. Faute de place, ce sont eux qui passent dessous.
    for (const largeur of [1280, 390]) {
      await page.setViewportSize({ width: largeur, height: 900 });
      await page.goto(adminPath("/comptes"));
      await page.getByRole("button", { name: /durées de warmup/i }).click();
      for (const nom of ["États-Unis", "Géorgie du Sud-et-les Îles Sandwich du Sud"]) {
        const region = await ajouterListe(page, nom, []);
        const titre = region.getByRole("heading", { name: nom, exact: true });
        await expect(titre).toBeVisible();
        // Tronqué = le texte déborde de sa boîte (ellipsis).
        const deborde = await titre.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
        expect(deborde, `${nom} tronqué à ${largeur} px`).toBe(false);
      }
    }
  });

  test("fermer le panneau garde les listes non enregistrées", async ({ page }) => {
    // Vu en prod le 11/12 : Échap fermait le panneau et les listes saisies
    // partaient sans un mot. Décision du 11/12 : on ferme comme avant, on
    // retrouve son brouillon en rouvrant, Enregistrer toujours actif.
    const ts = Date.now();
    const mot = `kwbrouillon-${ts}`;
    await page.goto(adminPath("/comptes"));
    const ouvrir = page.getByRole("button", { name: /durées de warmup/i });
    await ouvrir.click();
    const panneau = page.getByRole("dialog", { name: /warmup et validation/i });
    await ajouterListe(page, "France", [mot]);

    // Échap, le champ du mot-clé ayant le focus : le panneau se ferme.
    await page.keyboard.press("Escape");
    await expect(panneau).toBeHidden();
    await ouvrir.click();
    const region = panneau.getByRole("region", { name: /mots-clés du warmup/i });
    await expect(region.getByTestId("warmup-liste-FR")).toContainText(mot);
    const enregistrer = region.getByRole("button", { name: "Enregistrer" });
    await expect(enregistrer).toBeEnabled();
    // Rien n'est parti au serveur avant « Enregistrer ».
    expect((await admin.query(api.projects.getWarmupKeywordLists, {})).listes).toEqual([]);

    await enregistrer.click();
    await expect(page.getByText("Mots-clés enregistrés")).toBeVisible({ timeout: 10_000 });
    expect((await admin.query(api.projects.getWarmupKeywordLists, {})).listes).toEqual([
      { country: "FR", keywords: [mot] },
    ]);
    // Enregistré : plus de brouillon, le bouton se rendort.
    await expect(enregistrer).toBeDisabled();
  });
});
