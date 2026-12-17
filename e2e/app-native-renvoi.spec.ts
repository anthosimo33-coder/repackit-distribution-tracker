import { ConvexHttpClient } from "convex/browser";
import { test, expect, adminPath } from "./fixtures/auth-fixture";
import { createE2eClient } from "./helpers/authed-client";
import { api } from "../convex/_generated/api";
import { config } from "dotenv";

config({ path: ".env.local" });

const url = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!url) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const admin = createE2eClient(url);

/**
 * L'APP iPhone / Android EST RÉSERVÉE AUX CRÉATEURS (mobile/, NativeAppGate).
 *
 * L'app ouvre le vrai site dans une WebView et y injecte `window.Capacitor`
 * avant tout script de la page : c'est ce que `addInitScript` reproduit ici, y
 * compris le plugin AppLauncher, dont on garde l'adresse reçue pour vérifier
 * que « Ouvrir dans Safari » ouvre bien LA page de l'admin.
 *
 * Les deux moitiés comptent : l'admin est renvoyé DANS l'app, mais le créateur
 * y garde son espace, et l'admin hors de l'app ne voit aucune différence.
 */
// `string` et non "ios" | "android" : addInitScript type son argument en string.
function simulerApp(platform: string) {
  const w = window as unknown as Record<string, unknown>;
  w.Capacitor = {
    isNativePlatform: () => true,
    getPlatform: () => platform,
    Plugins: {
      AppLauncher: {
        openUrl: async ({ url }: { url: string }) => {
          w.__urlOuverte = url;
          return { completed: true };
        },
      },
    },
  };
}

const TITRE_RENVOI = "Ton espace est sur le site";

test.describe("App native — renvoi vers le site", () => {
  test("dans l'app, un admin sur /admin voit l'écran de renvoi", async ({ page, baseURL }) => {
    test.setTimeout(120_000);
    await page.addInitScript(simulerApp, "ios");
    await page.goto(adminPath("/dashboard"));

    await expect(page.getByRole("heading", { name: TITRE_RENVOI })).toBeVisible({ timeout: 30_000 });
    await expect(
      page.getByText("L'app est réservée aux créateurs. Ton espace s'ouvre dans Safari, avec le même email et le même mot de passe."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Se déconnecter" })).toBeVisible();
    // Rien de l'admin n'est monté derrière.
    await expect(page.getByRole("link", { name: /Assignments/ })).toHaveCount(0);

    // « Ouvrir dans Safari » passe par le plugin natif, avec la page courante.
    await page.getByRole("button", { name: "Ouvrir dans Safari" }).click();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __urlOuverte?: string }).__urlOuverte))
      .toBe(`${baseURL}${adminPath("/dashboard")}`);

    // Android : même écran, le bouton parle du navigateur. Le second script
    // s'exécute après le premier et le remplace.
    await page.addInitScript(simulerApp, "android");
    await page.reload();
    await expect(page.getByRole("heading", { name: TITRE_RENVOI })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("button", { name: "Ouvrir dans le navigateur" })).toBeVisible();

    // « Se déconnecter » ferme la session et ramène à la connexion de l'app.
    await page.getByRole("button", { name: "Se déconnecter" }).click();
    await page.waitForURL("**/login", { timeout: 30_000 });
  });

  test("dans l'app, un créateur sur /app voit son espace", async ({ browser }) => {
    test.setTimeout(120_000);
    const ts = Date.now();
    const name = `[E2E_TEST] App native ${ts}`;
    const email = `e2e-app-native-${ts}@repackit.test`;
    const password = `app-native-${ts}`;
    const { token } = await admin.mutation(api.creators.inviteCreator, { name, email });
    await new ConvexHttpClient(url).action(api.auth.signIn, {
      provider: "password",
      params: { email, password, flow: "signUp", inviteToken: token },
    });

    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const page = await ctx.newPage();
    await page.addInitScript(simulerApp, "ios");
    await page.goto("/login");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Mot de passe").fill(password);
    await page.getByRole("button", { name: "Se connecter" }).click();
    await page.waitForURL("**/app", { timeout: 30_000 });

    const heading = page.getByRole("heading", { name: /Bonjour/ });
    await expect(heading).toBeVisible({ timeout: 30_000 });
    await expect(heading).toContainText(name);
    await expect(page.getByRole("heading", { name: TITRE_RENVOI })).toHaveCount(0);
    await ctx.close();
  });

  test("hors de l'app, l'admin voit l'admin", async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto(adminPath("/dashboard"));
    await expect(page.getByRole("heading", { name: "Bonjour" })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("link", { name: /Assignments/ }).first()).toBeVisible();
    await expect(page.getByRole("heading", { name: TITRE_RENVOI })).toHaveCount(0);
  });
});
