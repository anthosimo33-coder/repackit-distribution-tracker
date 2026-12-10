import { test, expect } from "./fixtures/auth-fixture";
import { createE2eClient } from "./helpers/authed-client";
import { api } from "../convex/_generated/api";
import { config } from "dotenv";

config({ path: ".env.local" });

const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!convexUrl) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const convex = createE2eClient(convexUrl);

/**
 * P5 — portail créateur (UI) : join → déclarer un compte tiktok (défaut 3 j) →
 * l'admin pose des mots-clés + instructions → le créateur les voit → coche le
 * check du jour → bouton désactivé (et persisté au reload).
 */
test.describe("Portail créateur — /app/comptes", () => {
  test("déclarer → voir le protocole → cocher le warmup du jour", async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const ts = Date.now();
    const name = `[E2E_TEST] Portal ${ts}`;
    const email = `e2e-creator-portal-${ts}@repackit.test`;
    const password = "creator-portal-12345";
    const handle = `@e2ewarmup${ts}`;

    // Invitation (admin) → token.
    const { token } = await convex.mutation(api.creators.inviteCreator, {
      name,
      email,
    });

    // Onboarding en navigation privée → /app.
    const ctx = await browser.newContext({
      storageState: { cookies: [], origins: [] },
    });
    const page = await ctx.newPage();
    await page.goto(`/join/${token}`);
    await page.getByLabel("Mot de passe").fill(password);
    await page.getByRole("button", { name: /activer mon compte/i }).click();
    await page.waitForURL("**/app", { timeout: 20_000 });

    // Mes comptes — sous l'onglet « Moi » (nav à quatre onglets). `exact` pour ne
    // pas matcher un autre lien qui contiendrait le mot.
    await page.getByRole("link", { name: "Moi", exact: true }).first().click();
    await page.waitForURL("**/app/moi", { timeout: 15_000 });
    await page.getByRole("link", { name: "Mes comptes", exact: true }).click();
    await page.waitForURL("**/app/comptes", { timeout: 15_000 });

    // Déclarer un compte tiktok.
    await page
      .getByRole("button", { name: /déclarer un compte/i })
      .first()
      .click();
    const dialog = page.getByRole("dialog", { name: "Déclarer un compte" });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel("Handle *", { exact: true }).fill(handle);
    // Pays de l'audience : obligatoire pour un premier compte (2026-12-10).
    await dialog.getByTestId("declare-country").click();
    await page.getByTestId("audience-country-FR").click();
    // L'URL telle qu'une créatrice la tape, SANS https:// (Kelly, 18/11/2026) :
    // un champ type="url" la refusait et bloquait l'envoi sans rien dire.
    await dialog
      .getByLabel("URL du compte", { exact: true })
      .fill(`www.tiktok.com/${handle}`);
    await dialog.getByRole("button", { name: "Déclarer", exact: true }).click();
    await expect(dialog).toBeHidden({ timeout: 8000 });

    // Carte warmup : « Jour 1 / 7 » (défaut TikTok = 7).
    await expect(page.getByText("Jour 1 / 7")).toBeVisible({ timeout: 8000 });

    // L'admin pose le protocole (keywords + instructions).
    const comptes = await convex.query(api.comptes.listComptes, {});
    const compte = comptes.find((c) => c.handle === handle);
    expect(compte).toBeTruthy();
    // Enregistrée complète : le schéma est ajouté à la déclaration.
    expect(compte!.url).toBe(`https://www.tiktok.com/${handle}`);
    await convex.mutation(api.comptes.updateWarmupProtocol, {
      id: compte!._id,
      keywords: [`kw-alpha-${ts}`, `kw-beta-${ts}`],
      instructions: "**Routine :** regarde 10 vidéos par jour",
    });

    // Le créateur voit les mots-clés + instructions après refresh.
    await page.reload();
    await expect(page.getByText(`kw-alpha-${ts}`)).toBeVisible({
      timeout: 8000,
    });
    await expect(page.getByText(/regarde 10 vidéos par jour/i)).toBeVisible();

    // Coche le check du jour → bouton désactivé (✓), persistant au reload.
    await page.getByRole("button", { name: /^warmup du jour fait$/i }).click();
    await expect(
      page.getByRole("button", { name: "Warmup du jour fait ✓" }),
    ).toBeDisabled({ timeout: 8000 });

    await page.reload();
    await expect(
      page.getByRole("button", { name: "Warmup du jour fait ✓" }),
    ).toBeDisabled({ timeout: 8000 });

    await ctx.close();
  });
});
