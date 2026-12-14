import { test, expect, adminPath } from "./fixtures/auth-fixture";
import { createE2eClient } from "./helpers/authed-client";
import { createCreatorSession } from "./helpers/creator-client";
import { availableTarget } from "./helpers/targets";
import { createFormatWithRate } from "./helpers/formats";
import { api } from "../convex/_generated/api";
import type { Browser, Page } from "@playwright/test";
import { config } from "dotenv";

config({ path: ".env.local" });

const envUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!envUrl) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const url: string = envUrl;
const admin = createE2eClient(url);

const VIDEO = "e2e/fixtures/video-7s4.mp4";
const MESSAGE_FORMAT = "Format vidéo invalide. Utilise MP4, MOV ou WebM.";

/**
 * ENVOIS RATÉS (07/12/2026) — un créateur « n'arrivait pas à déposer » sa
 * vidéo, et le serveur n'avait rien vu : le format et le poids se décident dans
 * le navigateur, avant tout appel.
 *
 *  - Un fichier refusé par le téléphone laisse la mission « à faire » (rien
 *    n'est parti) MAIS remonte à l'équipe, avec le message que le créateur a vu.
 *  - L'écran Validation le montre, et dit si la vidéo est arrivée depuis : la
 *    pastille bascule dès que le créateur réussit son envoi.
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

test.describe("Envois ratés — remontés à l'équipe", () => {
  test("un format refusé par le téléphone apparaît dans Validation, puis « arrivée » après l'envoi", async ({
    browser,
    page,
  }) => {
    test.setTimeout(150_000);
    const ts = Date.now();
    const name = `[E2E_TEST] Loane Envoi ${ts}`;
    const email = `e2e-envoi-rate-${ts}@repackit.test`;
    const password = "envoi-rate-12345";
    const creator = await createCreatorSession(url, { name, email, password });
    const formatId = await createFormatWithRate(admin, {
      name: `[E2E_TEST] Format envoi raté ${ts}`,
      type: "short",
      rateModel: { basePerPost: 5 },
    });
    const target = await availableTarget({
      e2eClient: admin,
      creatorId: creator.creatorId,
      platform: "TikTok",
      handle: `@loane_${ts}`,
    });
    await admin.mutation(api.assignments.assignFormat, {
      formatId,
      creatorId: creator.creatorId,
      targets: [target],
      postsPerCreator: 1,
      dueDate: ts + 2 * 86_400_000,
    });
    const [mission] = (await admin.query(api.assignments.listAssignments, {})).filter(
      (x) => x.formatId === formatId && x.creatorId === creator.creatorId,
    );
    expect(mission).toBeDefined();

    // ── Le créateur choisit un .mkv : refusé par le téléphone, message à l'écran.
    const cpage = await seConnecter(browser, email, password);
    await cpage.goto(`/app/assignments/${mission._id}`);
    // L'écran d'avant la refonte : « Je commence », puis « Soumettre ma vidéo »
    // ouvre le dépôt (VideoUploader).
    await cpage.getByRole("button", { name: "Je commence" }).click();
    await cpage.getByRole("button", { name: "Soumettre ma vidéo" }).click();
    const fichier = cpage.getByLabel("Sélectionner une vidéo");
    await fichier.setInputFiles({
      name: "rush-final.mkv",
      mimeType: "video/x-matroska",
      buffer: Buffer.from("pas une vraie vidéo"),
    });
    await expect(cpage.getByText(MESSAGE_FORMAT)).toBeVisible({ timeout: 10_000 });

    // Rien n'est parti : la mission n'a pas bougé.
    const statut = async () =>
      (await admin.query(api.assignments.listAssignments, {})).find((x) => x._id === mission._id)?.status;
    expect(await statut()).toBe("in_progress");

    // ── Mais l'équipe le sait : la ligne est écrite, avec ce qu'il a vu.
    await expect
      .poll(async () => (await admin.query(api.videoSendFailures.listRecent, {})).lignes.filter((l) => l.creatorName === name).length, {
        timeout: 15_000,
      })
      .toBe(1);
    const ligne = (await admin.query(api.videoSendFailures.listRecent, {})).lignes.find(
      (l) => l.creatorName === name,
    )!;
    expect(ligne.kind).toBe("format");
    expect(ligne.context).toBe("mission");
    expect(ligne.message).toBe(MESSAGE_FORMAT);
    expect(ligne.fileType).toBe("video/x-matroska");
    expect(ligne.fileName).toBe("rush-final.mkv");
    expect(ligne.mission?._id).toBe(mission._id);
    expect(ligne.mission?.arriveeDepuis).toBe(false);

    // ── Écran Validation : la ligne, le message vu, « toujours pas arrivée ».
    await page.goto(adminPath("/validation"));
    const row = page.getByTestId("send-failure").filter({ hasText: name });
    await expect(row).toHaveCount(1, { timeout: 30_000 });
    await expect(row.getByTestId("send-failure-kind")).toHaveAttribute("data-kind", "format");
    await expect(row.getByTestId("send-failure-kind")).toContainText("video/x-matroska");
    await expect(row.getByTestId("send-failure-message")).toHaveText(`Il a vu : « ${MESSAGE_FORMAT} »`);
    await expect(row).toContainText("rush-final.mkv");
    await expect(row.getByTestId("send-failure-arrived")).toHaveAttribute("data-arrived", "false");

    // ── Il renvoie un vrai MP4 : la pastille bascule, sans recharger l'écran.
    await fichier.setInputFiles(VIDEO);
    await expect(cpage.getByText("Vidéo envoyée — en attente de validation").first()).toBeVisible({
      timeout: 30_000,
    });
    await expect(row.getByTestId("send-failure-arrived")).toHaveAttribute("data-arrived", "true", {
      timeout: 20_000,
    });
    await expect(row.getByTestId("send-failure-arrived")).toHaveText("Vidéo arrivée depuis");
    // Un envoi réussi n'écrit rien.
    expect(
      (await admin.query(api.videoSendFailures.listRecent, {})).lignes.filter((l) => l.creatorName === name),
    ).toHaveLength(1);

    await cpage.context().close();
  });
});
