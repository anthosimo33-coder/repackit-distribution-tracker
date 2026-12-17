import { test, expect, adminPath } from "./fixtures/auth-fixture";
import type { Browser } from "@playwright/test";
import { createE2eClient, E2E_SECRET } from "./helpers/authed-client";
import { createCreatorSession } from "./helpers/creator-client";
import { availableTarget } from "./helpers/targets";
import { createFormatWithRate } from "./helpers/formats";
import { api } from "../convex/_generated/api";
import { config } from "dotenv";
import { ConvexHttpClient } from "convex/browser";

config({ path: ".env.local" });

const url = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!url) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const admin = createE2eClient(url);

const DAY = 86_400_000;
const MOBILE = { width: 390, height: 844 };

/** Connexion email + mot de passe : true si une session est ouverte. */
async function connexion(email: string, password: string): Promise<boolean> {
  try {
    const res = await new ConvexHttpClient(url!).action(api.auth.signIn, {
      provider: "password",
      params: { email, password, flow: "signIn" },
    });
    return Boolean(res.tokens?.token);
  } catch {
    return false;
  }
}

async function ouvrirMoi(browser: Browser, email: string, password: string) {
  const ctx = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    viewport: MOBILE,
  });
  const page = await ctx.newPage();
  await page.goto("/login");
  await page.getByLabel(/e-?mail/i).fill(email);
  await page.getByLabel(/mot de passe/i).fill(password);
  await page.getByRole("button", { name: /se connecter/i }).click();
  await page.waitForURL("**/app", { timeout: 30_000 });
  await page.goto("/app/moi");
  return { ctx, page };
}

/**
 * FERMER SON COMPTE DEPUIS L'APP (exigence App Store) — variante B : on paie
 * d'abord, on efface ensuite (convex/accountDeletion.ts).
 *
 * Ce que ça verrouille :
 *  - jamais publié → rien à verser → effacement IMMÉDIAT, la connexion échoue ;
 *  - a publié → la demande se pose, plus AUCUNE nouvelle mission ne passe
 *    (ERR_CREATOR_DELETION_PENDING), l'équipe le lit sur la fiche, la
 *    créatrice peut annuler, et le cron efface à la date du dernier paiement.
 */
test.describe("Créateur — suppression du compte depuis l'app", () => {
  test("jamais publié : effacé tout de suite, la connexion échoue", async ({ browser }) => {
    test.setTimeout(180_000);
    const ts = Date.now();
    const email = `e2e-acc-del-now-${ts}@repackit.test`;
    const password = "acc-del-now-12345";
    await createCreatorSession(url, { name: `[E2E_TEST] AccDelNow ${ts}`, email, password });

    const { ctx, page } = await ouvrirMoi(browser, email, password);
    await page.getByRole("link", { name: "Supprimer mon compte" }).click();
    await page.waitForURL("**/app/moi/suppression");
    await expect(page.getByRole("heading", { name: "Fermer ton compte" })).toBeVisible();
    await expect(page.getByText(/effacés tout de suite/)).toBeVisible();
    // Rien à verser : pas de calendrier en trois temps.
    await expect(page.getByTestId("deletion-timeline")).toHaveCount(0);

    await page.getByRole("button", { name: "Supprimer mon compte" }).click();
    await page.waitForURL("**/compte-supprime", { timeout: 30_000 });
    await expect(page.getByRole("heading", { name: "Ton compte est supprimé" })).toBeVisible();

    expect(await connexion(email, password)).toBe(false);
    await ctx.close();
  });

  test("a publié : demande, plus de mission, annulation, puis effacement au paiement", async ({
    browser,
    page: adminPage,
  }) => {
    test.setTimeout(240_000);
    const ts = Date.now();
    const email = `e2e-acc-del-later-${ts}@repackit.test`;
    const password = "acc-del-later-12345";
    const c = await createCreatorSession(url, {
      name: `[E2E_TEST] AccDelLater ${ts}`,
      email,
      password,
    });
    // « A publié » il y a 10 jours : son cycle de 30 jours finit dans 20.
    await admin.mutation(api.creators.e2eSetPayAnchor, {
      secret: E2E_SECRET,
      creatorId: c.creatorId,
      firstPostAt: ts - 10 * DAY,
    });

    // ── Demande depuis l'app.
    const { ctx, page } = await ouvrirMoi(browser, email, password);
    await page.getByRole("link", { name: "Supprimer mon compte" }).click();
    await page.waitForURL("**/app/moi/suppression");
    await expect(page.getByTestId("deletion-timeline")).toBeVisible();
    await expect(page.getByText("Plus de nouvelles missions")).toBeVisible();
    await page.getByRole("button", { name: "Demander la suppression" }).click();
    await page.waitForURL("**/app/moi");
    const bandeau = page.getByTestId("deletion-banner");
    await expect(bandeau).toContainText("Suppression demandée");
    await expect(page.getByRole("link", { name: "Supprimer mon compte" })).toHaveCount(0);

    const plan = await c.client.query(api.accountDeletion.myDeletionPlan, {
      projectId: c.projectId,
    });
    expect(plan.payoutAt).not.toBeNull();
    const payoutAt = plan.payoutAt!;
    expect(payoutAt).toBeGreaterThan(ts);

    // ── Plus aucune nouvelle mission.
    const formatId = await createFormatWithRate(admin, {
      name: `[E2E_TEST] AccDelFmt ${ts}`,
      type: "short",
      rateModel: { basePerPost: 10 },
    });
    const target = await availableTarget({
      e2eClient: admin,
      creatorId: c.creatorId,
      platform: "TikTok",
      handle: `@e2eaccdel${ts}`,
    });
    await expect(
      admin.mutation(api.assignments.assignFormat, {
        formatId,
        creatorId: c.creatorId,
        targets: [target],
        postsPerCreator: 1,
        dueDate: ts + 3 * DAY,
      }),
    ).rejects.toThrow(/CREATOR_DELETION_PENDING/);

    // ── L'équipe le lit sur la fiche.
    await adminPage.goto(adminPath(`/createurs/${c.creatorId}`));
    await expect(adminPage.getByTestId("creator-deletion-banner")).toContainText(
      "plus de nouvelle mission",
      { timeout: 30_000 },
    );

    // ── Elle change d'avis : la demande tombe, la ligne revient.
    await bandeau.getByRole("button", { name: "Annuler la demande" }).click();
    await expect(bandeau).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Supprimer mon compte" })).toBeVisible();
    expect(
      await c.client.query(api.accountDeletion.myDeletionRequest, { projectId: c.projectId }),
    ).toBeNull();
    await ctx.close();

    // ── Nouvelle demande ; avant la date du paiement, le cron n'y touche pas.
    const again = await c.client.mutation(api.accountDeletion.requestAccountDeletion, {
      projectId: c.projectId,
    });
    expect(again.status).toBe("pending");
    const avant = await admin.mutation(api.accountDeletion.e2eRunDueDeletions, {
      secret: E2E_SECRET,
      creatorId: c.creatorId,
      now: payoutAt - 1,
    });
    expect(avant.erased).toBe(0);
    expect(await connexion(email, password)).toBe(true);

    // ── Le jour du paiement, rien n'est dû : la fiche s'efface.
    const apres = await admin.mutation(api.accountDeletion.e2eRunDueDeletions, {
      secret: E2E_SECRET,
      creatorId: c.creatorId,
      now: payoutAt + 1,
    });
    expect(apres.erased).toBe(1);
    expect(await connexion(email, password)).toBe(false);
  });
});
