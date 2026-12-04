import { test, expect } from "./fixtures/auth-fixture";
import { createE2eClient, E2E_SECRET } from "./helpers/authed-client";
import { availableTarget } from "./helpers/targets";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { createFormatWithRate } from "./helpers/formats";
import { config } from "dotenv";

config({ path: ".env.local" });

const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!convexUrl) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const admin = createE2eClient(convexUrl);

/**
 * PUBLIER UNE PLATEFORME À LA FOIS — le parcours à l'écran (maquettes A2 → A4).
 *
 *  - A2 : une ligne par compte, « Publie sur tes deux comptes » ;
 *  - TikTok collé → sa ligne « Publiée à HH:MM », le titre « Plus qu'Instagram »,
 *    l'étape « 1/2 », « Plus tard » ; côté serveur la mission reste à publier ;
 *  - Instagram collé → « Publiée partout », la mission est publiée.
 */
test("deux plateformes : TikTok maintenant, Instagram ensuite, puis « Publiée partout »", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const ts = Date.now();
  const handle = `@e2eunparun${ts}`;
  const fid = await createFormatWithRate(admin, {
    name: `[E2E_TEST] UnParUn ${ts}`,
    type: "short",
    rateModel: { basePerPost: 5, viewBonusPer1k: 0, bounties: [] },
  });
  const { creatorId, token } = await admin.mutation(api.creators.inviteCreator, {
    name: `[E2E_TEST] UnParUn ${ts}`,
    email: `e2e-creator-unparun-${ts}@repackit.test`,
  });
  const ctx = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const page = await ctx.newPage();
  await page.goto(`/join/${token}`);
  await page.getByLabel("Mot de passe").fill("creator-unparun-12345");
  await page.getByRole("button", { name: /activer mon compte/i }).click();
  await page.waitForURL("**/app", { timeout: 20_000 });

  const tk = await availableTarget({
    e2eClient: admin,
    creatorId,
    platform: "TikTok",
    handle,
  });
  const ig = await availableTarget({
    e2eClient: admin,
    creatorId,
    platform: "Instagram",
    handle: `@e2eunparunig${ts}`,
  });
  await admin.mutation(api.assignments.assignFormat, {
    formatId: fid as Id<"formats">,
    creatorId,
    targets: [tk, ig],
    postsPerCreator: 1,
    dueDate: ts + 5 * 86_400_000,
  });
  const aid = (await admin.query(api.assignments.listAssignments, {})).find(
    (a) => a.formatId === fid,
  )!._id;
  await admin.mutation(api.assignments.e2eSetAssignmentStatus, {
    secret: E2E_SECRET,
    id: aid,
    status: "to_publish",
  });
  const statut = async () =>
    (await admin.query(api.assignments.listAssignments, {})).find((a) => a._id === aid)?.status;
  const coller = (p: string, texte: string) =>
    page
      .evaluate((u) => navigator.clipboard.writeText(u), texte)
      .then(() => page.getByTestId(`paste-url-${p}`).click());

  // ── A2 : deux lignes, rien de collé.
  await page.goto(`/app/assignments/${aid}`);
  const bloc = page.getByTestId("publish-targets");
  await expect(bloc).toBeVisible({ timeout: 15_000 });
  await expect(bloc.getByRole("heading", { name: "Publie sur tes deux comptes" })).toBeVisible();
  await expect(page.getByTestId("publish-pending-TikTok")).toBeVisible();
  await expect(page.getByTestId("publish-pending-Instagram")).toBeVisible();

  // ── A3 : TikTok collé, Instagram attend.
  await coller("TikTok", `https://www.tiktok.com/${handle}/video/7412345678901${ts % 1_000_000}`);
  const tiktok = page.getByTestId("publish-linked-TikTok");
  await expect(tiktok).toBeVisible({ timeout: 15_000 });
  await expect(tiktok).toContainText(/Publiée à \d{2}:\d{2}/);
  await expect(tiktok).toContainText("Lien reconnu");
  await expect(bloc.getByRole("heading", { name: "Plus qu'Instagram" })).toBeVisible();
  await expect(page.getByTestId("mission-step")).toHaveText("1/2 Publiée");
  await expect(page.getByRole("link", { name: "Plus tard" })).toHaveAttribute("href", "/app/missions");
  expect(await statut()).toBe("to_publish");

  // ── A4 : Instagram collé, la vidéo est publiée partout.
  await coller("Instagram", `https://www.instagram.com/reel/C${ts.toString(36)}Ab/`);
  const fin = page.getByTestId("publish-done");
  await expect(fin).toBeVisible({ timeout: 15_000 });
  await expect(fin.getByRole("heading", { name: "Publiée partout" })).toBeVisible();
  await expect(fin).toContainText(/TikTok à \d{2}:\d{2} · Instagram à \d{2}:\d{2}/);
  await expect.poll(statut, { timeout: 15_000 }).toBe("published");

  await ctx.close();
});
