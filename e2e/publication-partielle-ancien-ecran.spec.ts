import { test, expect, type Browser, type Page } from "@playwright/test";
import { createE2eClient, E2E_SECRET } from "./helpers/authed-client";
import { createCreatorSession } from "./helpers/creator-client";
import { availableTarget } from "./helpers/targets";
import { createFormatWithRate } from "./helpers/formats";
import { api } from "../convex/_generated/api";
import { config } from "dotenv";

config({ path: ".env.local" });

const url = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!url) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const admin = createE2eClient(url);

const DAY = 86_400_000;

async function seConnecter(browser: Browser, email: string, password: string): Promise<Page> {
  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await ctx.newPage();
  await page.goto("/login");
  await page.getByLabel(/e-?mail/i).fill(email);
  await page.getByLabel(/mot de passe/i).fill(password);
  await page.getByRole("button", { name: /se connecter/i }).click();
  await page.waitForURL("**/app", { timeout: 30_000 });
  return page;
}

/**
 * RETOUR À L'ESPACE D'AVANT LA REFONTE (14/12) — le formulaire « colle tes
 * liens » d'avant doit accepter une mission dont UNE plateforme a déjà son lien.
 *
 * Entre le 04/12 et le 14/12, un créateur a pu publier une plateforme à la fois
 * (`publishOneTarget`, toujours en place côté serveur). L'ancien écran
 * redemandait TOUS les liens : il ne doit plus réclamer que ceux qui manquent,
 * montrer le lien déjà posé, et la mission passe `published` au dernier.
 */
test("une plateforme déjà publiée : l'ancien formulaire ne demande que l'autre", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const ts = Date.now();
  const email = `e2e-creator-partiel-${ts}@repackit.test`;
  const password = "creator-partiel-12345";
  const A = await createCreatorSession(url, {
    name: `[E2E_TEST] Partiel ${ts}`,
    email,
    password,
  });
  const projectId = A.projectId;
  const tkUrl = `https://www.tiktok.com/@x/video/${ts}`;
  const ytUrl = `https://www.youtube.com/watch?v=pa${ts}`;

  const formatId = await createFormatWithRate(admin, {
    name: `[E2E_TEST] PartielFmt ${ts}`,
    type: "short",
    rateModel: { basePerPost: 10, viewBonusPer1k: 0 },
  });
  const tk = await availableTarget({
    e2eClient: admin,
    creatorId: A.creatorId,
    platform: "TikTok",
    handle: `@e2epa_tk${ts}`,
  });
  const yt = await availableTarget({
    e2eClient: admin,
    creatorId: A.creatorId,
    platform: "YouTube",
    handle: `@e2epa_yt${ts}`,
  });
  await admin.mutation(api.assignments.assignFormat, {
    formatId,
    creatorId: A.creatorId,
    targets: [tk, yt],
    postsPerCreator: 1,
    dueDate: ts + 7 * DAY,
  });
  const mission = async () =>
    (await admin.query(api.assignments.listAssignments, {})).find(
      (x) => x.formatId === formatId && x.creatorId === A.creatorId,
    )!;
  const a = await mission();
  await admin.mutation(api.assignments.e2eSetAssignmentStatus, {
    secret: E2E_SECRET,
    id: a._id,
    status: "to_publish",
  });
  // Le lien TikTok posé seul, comme le permettait l'écran du 04/12.
  const first = await A.client.mutation(api.assignments.publishOneTarget, {
    projectId,
    id: a._id,
    platform: "TikTok",
    url: tkUrl,
  });
  expect(first).toMatchObject({ ok: true, complete: false });

  const page = await seConnecter(browser, email, password);
  await page.goto(`/app/assignments/${a._id}`);
  // Le lien déjà posé se voit, sans champ à remplir.
  const lie = page.getByTestId("publish-linked-TikTok");
  await expect(lie).toBeVisible({ timeout: 30_000 });
  await expect(lie).toHaveText("Voir le post TikTok");
  await expect(lie).toHaveAttribute("href", tkUrl);
  await expect(page.locator("#url-TikTok")).toHaveCount(0);
  // Seul YouTube est demandé ; le bouton attend son lien.
  const bouton = page.getByRole("button", { name: "Confirmer la publication" });
  await expect(bouton).toBeDisabled();
  await page.locator("#url-YouTube").fill(ytUrl);
  await expect(bouton).toBeEnabled();
  await bouton.click();

  await expect.poll(async () => (await mission()).status, { timeout: 30_000 }).toBe("published");
  const fin = await mission();
  expect(fin.targets.find((t) => t.platform === "TikTok")?.publishedUrl).toBe(tkUrl);
  expect(fin.targets.find((t) => t.platform === "YouTube")?.publishedUrl).toBe(ytUrl);
});
