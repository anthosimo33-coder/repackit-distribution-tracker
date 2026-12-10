import { test, expect, adminPath } from "./fixtures/auth-fixture";
import { createE2eClient } from "./helpers/authed-client";
import { createCreatorSession } from "./helpers/creator-client";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { config } from "dotenv";

config({ path: ".env.local" });
const url = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!url) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const admin = createE2eClient(url);

/**
 * MOTS-CLÉS DE WARMUP DU PROJET (décision du 2026-12-10).
 *
 * Avant : un compte déclaré attendait que l'équipe lui écrive ses mots-clés, et
 * le créateur lisait « En attente des mots-clés définis par l'admin ». Désormais
 * le projet a UNE liste, que le créateur voit dès la déclaration ; un compte qui
 * a ses propres mots-clés les garde — ils REMPLACENT la liste, ils ne s'y
 * ajoutent pas — et « Revenir à la liste du projet » le remet sur la liste.
 */
test.describe("Warmup — mots-clés du projet", () => {
  test.afterEach(async () => {
    // Projet e2e PARTAGÉ : on le rend sans liste, comme avant ce test.
    await admin.mutation(api.projects.setWarmupKeywords, { keywords: [] });
  });

  test("liste du projet vue dès la déclaration ; mots-clés du compte en remplacement", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const ts = Date.now();
    const kw1 = `kwprojet-a-${ts}`;
    const kw2 = `kwprojet-b-${ts}`;
    const kwCompte = `kwcompte-${ts}`;

    // 1. L'admin écrit la liste dans le panneau de l'écran Comptes.
    await page.goto(adminPath("/comptes"));
    await page.getByRole("button", { name: /durées de warmup/i }).click();
    const motsCles = page
      .getByRole("dialog")
      .getByRole("region", { name: /mots-clés du warmup/i });
    const champ = motsCles.getByRole("textbox", { name: "Ajouter un mot-clé" });
    await champ.fill(kw1);
    await champ.press("Enter");
    await champ.fill(kw2);
    await champ.press("Enter");
    // Doublon à la casse près : écarté.
    await champ.fill(kw1.toUpperCase());
    await champ.press("Enter");
    await motsCles.getByRole("button", { name: "Enregistrer" }).click();
    await expect(page.getByText("Mots-clés enregistrés")).toBeVisible({ timeout: 10_000 });
    expect((await admin.query(api.projects.getWarmupKeywords, {})).keywords).toEqual([kw1, kw2]);

    // 2. Un créateur déclare un compte : la liste est là, sans rien attendre.
    const C = await createCreatorSession(url, {
      name: `[E2E_TEST] MotsCles ${ts}`,
      email: `e2e-creator-motscles-${ts}@repackit.test`,
      password: "creator-motscles-12345",
    });
    const compteId: Id<"comptes"> = await C.client.mutation(api.comptes.declareCompte, {
      projectId: C.projectId,
      plateforme: "TikTok",
      handle: `@e2e_motscles${ts}`,
    });
    const vus = async () =>
      (await C.client.query(api.comptes.listMyComptes, { projectId: C.projectId })).find(
        (c) => c._id === compteId,
      )!.warmupKeywords;
    expect(await vus()).toEqual([kw1, kw2]);

    // 3. Fiche du compte : la liste du projet en lecture, puis personnalisée.
    await page.goto(adminPath(`/comptes/${compteId}`));
    await expect(page.getByText("Liste du projet · 2")).toBeVisible({ timeout: 10_000 });
    await page.getByRole("button", { name: "Personnaliser pour ce compte" }).click();
    await page.getByRole("button", { name: `Retirer ${kw2}` }).click();
    const champCompte = page.getByRole("textbox", { name: "Ajouter un mot-clé" });
    await champCompte.fill(kwCompte);
    await champCompte.press("Enter");
    await expect(page.getByText("Propres à ce compte · 2")).toBeVisible();
    await page.getByRole("button", { name: "Enregistrer le protocole" }).click();
    await expect(page.getByText("Protocole enregistré")).toBeVisible({ timeout: 10_000 });

    // Ils REMPLACENT la liste du projet : kw2 n'est plus vu, kwCompte l'est.
    expect(await vus()).toEqual([kw1, kwCompte]);
    // Et le réglage du projet nomme ce compte parmi ceux qui gardent les leurs.
    const reglage = await admin.query(api.projects.getWarmupKeywords, {});
    expect(reglage.comptesPropres.map((c) => c._id)).toContain(compteId);

    // 4. Retour à la liste du projet.
    await page.getByRole("button", { name: "Revenir à la liste du projet" }).click();
    await page.getByRole("button", { name: "Enregistrer le protocole" }).click();
    await expect(page.getByText("Liste du projet · 2")).toBeVisible({ timeout: 10_000 });
    await expect.poll(vus, { timeout: 10_000 }).toEqual([kw1, kw2]);
  });
});
