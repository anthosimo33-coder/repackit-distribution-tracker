import { test, expect } from "./fixtures/auth-fixture";
import { createE2eClient } from "./helpers/authed-client";
import { createCreatorSession } from "./helpers/creator-client";
import { availableTarget } from "./helpers/targets";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import type { Browser, Page } from "@playwright/test";
import { config } from "dotenv";

config({ path: ".env.local" });

const envUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!envUrl) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const url: string = envUrl;
const admin = createE2eClient(url);

const VIDEO = "e2e/fixtures/video-7s4.mp4";
const HOOK = "Il a liké la photo de son ex à 3 h du matin.";

/**
 * VIDÉOS EN PLUS (décisions du 04/12/2026) — le créateur poste une vidéo hors
 * de nos missions, sans script, son hook en titre.
 *
 *  - Pas de contrat, pas de bouton : le serveur dit non (`myEligibility`).
 *  - La feuille dit ce qu'elle touche sous CE contrat (fixe + minimum de vues
 *    + CPM, sans bonus) — la phrase change avec le contrat.
 *  - Envoyée, elle entre dans la file Validation MÊME chez un créateur de
 *    confiance (`skipVideoReview`) : c'est la règle qui la distingue d'une
 *    mission, et l'assertion qui échouerait si on la faisait naître par
 *    `initialMissionState`.
 *  - Elle se range dans Missions avec la pastille « En plus », sans jour prévu.
 *  - Refusée, le créateur peut la retirer : elle passe « annulée ».
 */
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

test.describe("Vidéos en plus — à l'initiative du créateur", () => {
  test("envoi, validation forcée chez un créateur de confiance, retrait après refus", async ({
    browser,
    page,
  }) => {
    test.setTimeout(180_000);
    const ts = Date.now();
    const email = `e2e-creator-extra-${ts}@repackit.test`;
    const password = "extra-video-12345";
    const creator = await createCreatorSession(url, {
      name: `[E2E_TEST] Extra ${ts}`,
      email,
      password,
    });
    const { projectId, creatorId } = creator;
    const eligible = async () =>
      (await creator.client.query(api.extraVideos.myEligibility, { projectId })).allowed;

    // ── Sans contrat : rien à poster.
    expect(await eligible()).toBe(false);

    // 240 / 30 vidéos, minimum 200 vues par vidéo, CPM, aucun bonus.
    const { pricingId } = await admin.mutation(api.pricing.createPricing, {
      name: `[E2E_TEST] Extra ${ts}`,
      montantFixe: 240,
      nbVideosCible: 30,
      tauxCPM: 1.1,
      minVuesParVideo: 200,
    });
    await admin.mutation(api.creators.updateCreatorPayTerms, { id: creatorId, bonusPricingId: pricingId });
    expect(await eligible()).toBe(true);
    // Créateur de CONFIANCE : ses missions sautent la validation, pas ses vidéos en plus.
    await admin.mutation(api.creators.setSkipVideoReview, { creatorId, enabled: true });
    await availableTarget({
      e2eClient: admin,
      creatorId,
      platform: "TikTok",
      handle: `@extra_${ts}`,
    });

    // ── La feuille : la règle, la vidéo, le hook, le compte, l'envoi.
    const cpage = await seConnecter(browser, email, password);
    await cpage.goto("/app/missions");
    await cpage.getByTestId("extra-video-open").click();
    const sheet = cpage.getByTestId("extra-video-sheet");
    await expect(sheet.getByRole("heading", { name: "Une vidéo en plus" })).toBeVisible();
    // Le remplacement d'une mission sous le minimum joue dans la paie, il n'est pas écrit.
    await expect(sheet.getByTestId("extra-video-pay")).toHaveText("Une vidéo en plus est payée à ses vues.");
    const chooser = cpage.waitForEvent("filechooser");
    await sheet.getByTestId("extra-video-choose").click();
    await (await chooser).setFiles(VIDEO);
    await expect(sheet).toHaveAttribute("data-step", "form");
    // Sans hook, pas d'envoi.
    await expect(sheet.getByTestId("extra-video-send")).toBeDisabled();
    await sheet.getByTestId("extra-video-hook").fill(HOOK);
    const compte = sheet.getByTestId("extra-video-account");
    await expect(compte).toHaveCount(1);
    await expect(compte.getByRole("checkbox")).toBeChecked();
    await sheet.getByTestId("extra-video-send").click();
    const done = cpage.getByTestId("extra-video-done");
    await expect(done).toContainText("C'est envoyé", { timeout: 30_000 });
    await done.getByRole("button", { name: "OK" }).click();
    await expect(sheet).toHaveCount(0);

    // ── Dans Missions : son groupe, son hook en titre, la pastille « En plus ».
    const groupe = cpage.getByTestId("missions-group-extra");
    await expect(groupe).toHaveAttribute("data-count", "1", { timeout: 20_000 });
    await expect(groupe.getByTestId("mission-title")).toContainText(HOOK);
    await expect(groupe.getByTestId("mission-extra-pill")).toHaveText("En plus");

    // ── En validation, MÊME chez un créateur de confiance, et sans jour prévu.
    const file = await admin.query(api.assignments.listVideoSubmitted, {});
    const ligne = file.find((a) => a.extraHook === HOOK);
    expect(ligne, "la vidéo en plus doit être dans la file Validation").toBeTruthy();
    const id = ligne!._id as Id<"assignments">;
    const mienne = async () =>
      (await creator.client.query(api.assignments.getMyAssignment, { projectId, id }))!.assignment;
    const a = await mienne();
    expect(a.status).toBe("video_submitted");
    expect(a.initiative).toBe("creator");
    expect(a.reviewSkippedFrom).toBeUndefined();
    expect(a.postDate).toBeUndefined();
    // Confiance reposée APRÈS l'envoi : elle fait passer « à publier » les
    // vidéos soumises de ses missions, jamais sa vidéo en plus.
    await admin.mutation(api.creators.setSkipVideoReview, { creatorId, enabled: false });
    const repose = await admin.mutation(api.creators.setSkipVideoReview, { creatorId, enabled: true });
    expect(repose.moved).toBe(0);
    expect((await mienne()).status).toBe("video_submitted");

    // ── Côté équipe : badge et hook, pas de script à comparer.
    await page.goto("/admin/e2e-test/validation");
    await expect(page.getByTestId(`extra-hook-${id}`)).toContainText(HOOK, { timeout: 30_000 });

    // ── Refusée : il la refait, ou la retire.
    await admin.mutation(api.assignments.reviewVideoReject, { id, feedback: "Le son est trop bas." });
    await cpage.goto(`/app/assignments/${id}`);
    // Fiche d'avant la refonte : refusée, elle se renvoie par « Re-soumettre ».
    await expect(cpage.getByRole("button", { name: "Re-soumettre une vidéo" })).toBeVisible({
      timeout: 20_000,
    });
    await expect(cpage.getByText("Le brief de ce format n'est plus disponible.")).toHaveCount(0);
    await cpage.getByTestId("extra-video-withdraw").click();
    await expect(cpage.getByTestId("extra-video-withdraw-confirm")).toContainText(
      "Elle ne sera ni publiée ni payée.",
    );
    await cpage.getByTestId("extra-video-withdraw-yes").click();
    await cpage.waitForURL("**/app/missions", { timeout: 20_000 });
    await expect.poll(async () => (await mienne()).status).toBe("cancelled");
  });
});
