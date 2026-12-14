import { ConvexHttpClient } from "convex/browser";
import { test, expect } from "./fixtures/auth-fixture";
import { createE2eClient, E2E_SECRET } from "./helpers/authed-client";
import { api } from "../convex/_generated/api";

const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!convexUrl) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const client = createE2eClient(convexUrl);
// Le candidat n'a pas de compte : client nu, sans session ni projet injecté
// (le client e2e ajoute `projectId`, que la mutation publique refuse).
const visitor = new ConvexHttpClient(convexUrl);

/**
 * « On recrute » — la pastille du menu, la page carrières, les offres et la
 * candidature en quatre étapes. Un visiteur, sans compte : c'est tout l'objet
 * de ces pages (cf proxy.ts, `isPublicPage`).
 */

const CANDIDATURE = {
  role: "italy",
  name: "Giulia Test",
  email: "giulia.e2e@example.com",
  whatsapp: "+39 333 123 4567",
  livesInCountry: true,
  accounts: [
    { platform: "tiktok" as const, handle: " @giulia.creates " },
    { platform: "instagram" as const, handle: "" },
  ],
  managed: "a_few" as const,
  managedFor: "Une App",
  firstMonth: "5_8" as const,
  exclusive: false,
  exclusiveWith: "",
  why: "I know thirty Italian creators by name.",
  consent: true,
  website: "",
};

const deposees = (email: string) =>
  client.mutation(api.careers.e2eApplicationsByEmail, { secret: E2E_SECRET, email });

test.describe("Candidatures — la mutation publique et ses garde-fous", () => {
  test("une candidature est rangée une fois, pseudo nettoyé ; doublon et robot n'écrivent rien", async () => {
    await client.mutation(api.careers.cleanupTestApplications, { secret: E2E_SECRET });

    expect(await visitor.mutation(api.careers.submitApplication, CANDIDATURE)).toEqual({ ok: true });
    // Le double clic, le retour arrière : même adresse, même poste, rien de plus.
    expect(await visitor.mutation(api.careers.submitApplication, CANDIDATURE)).toEqual({ ok: true });
    const rangees = await deposees("GIULIA.E2E@example.com");
    expect(rangees).toHaveLength(1);
    expect(rangees[0]).toMatchObject({
      role: "italy",
      accounts: [{ platform: "tiktok", handle: "giulia.creates" }],
      managedFor: "Une App",
      exclusiveWith: null,
    });

    // Le champ piège rempli : même réponse qu'un envoi réussi, rien d'écrit.
    expect(
      await visitor.mutation(api.careers.submitApplication, {
        ...CANDIDATURE,
        email: "robot.e2e@example.com",
        website: "http://spam.example",
      }),
    ).toEqual({ ok: true });
    expect(await deposees("robot.e2e@example.com")).toHaveLength(0);
  });

  test("ce que le formulaire refuserait, la mutation le refuse aussi", async () => {
    const refus = async (patch: Partial<typeof CANDIDATURE>) => {
      try {
        await visitor.mutation(api.careers.submitApplication, { ...CANDIDATURE, email: "refus.e2e@example.com", ...patch });
        return null;
      } catch (e) {
        return (e as { data?: unknown }).data ?? null;
      }
    };
    expect(await refus({ consent: false })).toEqual({ code: "invalid", fields: ["consent"] });
    expect(await refus({ role: "france" })).toEqual({ code: "invalid", fields: ["role"] });
    expect(await refus({ accounts: [{ platform: "tiktok", handle: "  " }] })).toEqual({
      code: "invalid",
      fields: ["accounts"],
    });
    expect(await refus({ exclusive: true, exclusiveWith: "" })).toEqual({
      code: "invalid",
      fields: ["exclusiveWith"],
    });
    expect(await deposees("refus.e2e@example.com")).toHaveLength(0);
  });
});

test.describe("Candidatures — le parcours d'un visiteur, de l'accueil à « Got it. »", () => {
  test("ordinateur : la pastille du menu mène aux postes, puis à l'offre", async ({ browser }) => {
    const context = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      viewport: { width: 1440, height: 900 },
    });
    const page = await context.newPage();
    await page.goto("/");
    await page.getByRole("link", { name: /^On recrute · \d+ postes ouverts$/ }).click();
    await page.waitForURL("**/careers");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(/Take Jarvia to your country\./);
    // Sur les pages carrières, la pastille dit où l'on est.
    await expect(page.getByRole("link", { name: /^We're hiring/ })).toHaveAttribute("aria-current", "page");

    await page.locator('a[href="/careers/italy"]').first().click();
    await page.waitForURL("**/careers/italy");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(/Country Manager · Italy/);
    // Les pages publiques en anglais ne posent aucun cookie (ce que /privacy promet).
    expect(await context.cookies()).toEqual([]);
    await context.close();
  });

  test("téléphone : quatre étapes, le lien vers /privacy, et la candidature est rangée", async ({ browser }) => {
    await client.mutation(api.careers.cleanupTestApplications, { secret: E2E_SECRET });
    const email = "chiara.ui.e2e@example.com";
    const context = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      viewport: { width: 390, height: 844 },
    });
    const page = await context.newPage();
    await page.goto("/careers/italy/apply");

    await expect(page.getByRole("heading", { name: "About you" })).toBeVisible();
    await page.getByLabel("Your name").fill("Chiara Test");
    await page.getByLabel("Email", { exact: true }).fill(email);
    await page.getByLabel("WhatsApp", { exact: true }).fill("+39 333 765 4321");
    await page.getByRole("radio", { name: "Yes", exact: true }).check();
    await page.getByRole("button", { name: "Continue" }).click();

    await expect(page.getByRole("heading", { name: "Your experience" })).toBeVisible();
    await page.getByRole("textbox", { name: "Account" }).fill("https://www.tiktok.com/@chiara.ui");
    await page.getByRole("radio", { name: "A few", exact: true }).check();
    await page.getByRole("button", { name: "Continue" }).click();

    await expect(page.getByRole("heading", { name: "Getting started" })).toBeVisible();
    await page.getByRole("radio", { name: "5 to 8", exact: true }).check();
    await page.getByRole("radio", { name: "No", exact: true }).check();
    await page.getByRole("button", { name: "Continue" }).click();

    await page.getByLabel("Why you, in a few lines").fill("I run a team of creators in Milan.");
    // Le consentement renvoie à la politique, dans un nouvel onglet : la
    // candidature n'est gardée nulle part, la quitter la perdrait.
    const policy = page.getByRole("link", { name: "Privacy policy" });
    await expect(policy).toHaveAttribute("href", "/privacy");
    await expect(policy).toHaveAttribute("target", "_blank");
    // Sans la case : rien ne part.
    await page.getByRole("button", { name: "Send my application" }).click();
    await expect(page.getByText("Please tick the box to send your application.")).toBeVisible();
    expect(await deposees(email)).toHaveLength(0);

    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "Send my application" }).click();
    await expect(page.getByRole("heading", { name: "Got it." })).toBeVisible();

    const rangees = await deposees(email);
    expect(rangees).toHaveLength(1);
    expect(rangees[0]).toMatchObject({
      role: "italy",
      accounts: [{ platform: "tiktok", handle: "chiara.ui" }],
      managed: "a_few",
      firstMonth: "5_8",
      exclusive: false,
      why: "I run a team of creators in Milan.",
    });
    await context.close();
  });
});

test.describe("Privacy — la page que le formulaire cite", () => {
  test("ordinateur : le sommaire mène à la section et la surligne ; le pied de page dit où l'on est", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      viewport: { width: 1440, height: 900 },
    });
    const page = await context.newPage();
    await page.goto("/privacy");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Privacy, in plain words.");
    // La politique promet deux ans : c'est la règle que la tâche quotidienne applique.
    await expect(page.getByText(/two years after you apply/)).toBeVisible();

    const toc = page.getByRole("navigation", { name: "On this page" });
    await toc.getByRole("link", { name: /How long we keep it/ }).click();
    await page.waitForURL("**/privacy#keep");
    await expect(toc.getByRole("link", { name: /How long we keep it/ })).toHaveAttribute("aria-current", "location");

    const footer = page.getByRole("navigation", { name: "Footer" });
    await expect(footer.getByRole("link", { name: "Privacy" })).toHaveAttribute("aria-current", "page");
    // La pastille du menu reste un lien vers les postes, sans se dire « ici ».
    await expect(page.getByRole("link", { name: /^We're hiring/ })).not.toHaveAttribute("aria-current", /.*/);
    expect(await context.cookies()).toEqual([]);
    await context.close();
  });

  test("téléphone : « Contents » ouvre la liste, un choix la ferme et mène à la section", async ({ browser }) => {
    const context = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      viewport: { width: 390, height: 844 },
    });
    const page = await context.newPage();
    await page.goto("/privacy");
    await expect(page.getByRole("navigation", { name: "On this page" })).toBeHidden();

    await page.getByRole("button", { name: /Contents/ }).click();
    const sheet = page.getByRole("dialog", { name: "On this page" });
    await expect(sheet).toBeVisible();
    await sheet.getByRole("link", { name: /Your rights/ }).click();
    await expect(sheet).toBeHidden();
    await page.waitForURL("**/privacy#rights");
    await expect(page.getByRole("button", { name: /Contents/ })).toContainText("06 · Your rights");
    await context.close();
  });
});
