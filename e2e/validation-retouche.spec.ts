import { test, expect, adminPath } from "./fixtures/auth-fixture";
import { createE2eClient, E2E_SECRET } from "./helpers/authed-client";
import { createCreatorSession } from "./helpers/creator-client";
import { availableTarget } from "./helpers/targets";
import { createFormatWithRate } from "./helpers/formats";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import type { Browser, Page } from "@playwright/test";
import type { ConvexHttpClient } from "convex/browser";
import { config } from "dotenv";

config({ path: ".env.local" });

const envUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!envUrl) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const url: string = envUrl;
const admin = createE2eClient(url);

const DAY = 86_400_000;

/** Quelques octets « MP4 » : on teste les écrans et le circuit, pas la lecture. */
async function uploadFake(client: ConvexHttpClient): Promise<Id<"_storage">> {
  const uploadUrl = await client.mutation(api.storage.generateUploadUrl, {});
  const res = await fetch(uploadUrl, {
    method: "POST",
    headers: { "Content-Type": "video/mp4" },
    body: new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70]),
  });
  if (!res.ok) throw new Error(`upload échoué (HTTP ${res.status})`);
  return ((await res.json()) as { storageId: Id<"_storage"> }).storageId;
}

/** Une vidéo envoyée, en file de Validation, et le créateur qui l'a envoyée. */
async function makeSubmission(tag: string) {
  const ts = Date.now();
  const email = `e2e-retouche-${tag}-${ts}@repackit.test`;
  const password = "retouche-12345";
  const creator = await createCreatorSession(url, {
    name: `[E2E_TEST] Retouche ${tag} ${ts}`,
    email,
    password,
  });
  const formatId = await createFormatWithRate(admin, {
    name: `[E2E_TEST] Format Retouche ${tag} ${ts}`,
    type: "short",
    rateModel: { basePerPost: 5 },
  });
  const target = await availableTarget({
    e2eClient: admin,
    creatorId: creator.creatorId,
    platform: "TikTok",
    handle: `@e2eretouche${tag}${ts}`,
  });
  await admin.mutation(api.assignments.assignFormat, {
    formatId,
    creatorId: creator.creatorId,
    targets: [target],
    postsPerCreator: 1,
    dueDate: ts + 7 * DAY,
  });
  const a = (await admin.query(api.assignments.listAssignments, {})).find(
    (x) => x.formatId === formatId && x.creatorId === creator.creatorId,
  )!;
  const original = await uploadFake(creator.client);
  await creator.client.mutation(api.assignments.submitVideo, {
    projectId: creator.projectId,
    id: a._id,
    storageId: original,
    mimeType: "video/mp4",
  });
  return { id: a._id, creator, email, password, original };
}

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
 * RETOUCHE en Validation (couper les blancs, accélérer ×1,25, les deux).
 * Le calcul ffmpeg lui-même est couvert par lib/video-retouch-plan.test.ts ;
 * ici, les écrans et le circuit Convex. La version « prête » est posée par
 * e2eSetVideoRetouch (la CI n'a ni Stream ni vraie vidéo).
 */
test.describe("Validation — retouche de la vidéo", () => {
  test("prête : deux versions à comparer, la version coupée ×1,25 part chez le créateur", async ({
    page,
    browser,
  }) => {
    test.setTimeout(150_000);
    const s = await makeSubmission("prete");
    const retouche = await uploadFake(s.creator.client);
    await admin.mutation(api.videoRetouch.e2eSetVideoRetouch, {
      secret: E2E_SECRET,
      id: s.id,
      state: "ready",
      mode: "both",
      storageId: retouche,
    });

    await page.goto(adminPath("/validation"));
    const tiles = page.getByTestId(`retouch-tiles-${s.id}`);
    await expect(tiles).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId(`retouch-video-${s.id}`)).toBeVisible();
    // 71 s → 49,6 s : 21 s gagnées, 12 blancs coupés, accélérée.
    await expect(page.getByTestId(`retouch-gain-${s.id}`)).toContainText("−21 s");
    await expect(page.getByTestId(`retouch-gain-${s.id}`)).toContainText("12 blancs coupés · accélérée ×1,25");
    await expect(page.getByTestId(`retouch-mode-both-${s.id}`)).toHaveAttribute("aria-selected", "true");

    // Le choix de la version change ce que « Valider » envoie.
    const approve = page.getByTestId(`approve-${s.id}`);
    await expect(approve).toHaveText("Valider la version coupée ×1,25");
    await page.getByTestId(`retouch-choose-original-${s.id}`).click();
    await expect(approve).toHaveText("Valider l'originale");
    await page.getByTestId(`retouch-choose-retouch-${s.id}`).click();
    await expect(approve).toHaveText("Valider la version coupée ×1,25");

    await approve.click();
    await expect(page.getByText(/publiera la version coupée ×1,25/)).toBeVisible({ timeout: 15_000 });
    await expect(approve).toHaveCount(0);

    // La version retouchée EST devenue la vidéo de la mission.
    const mine = (await s.creator.client.query(api.assignments.getMyAssignment, {
      projectId: s.creator.projectId,
      id: s.id,
    }))!;
    expect(mine.assignment.status).toBe("to_publish");
    expect(mine.assignment.submittedVideoStorageId).toBe(retouche);
    expect(mine.assignment.retouchStatus).toBe("applied");
    expect(mine.assignment.retouchMode).toBe("both");

    // Le créateur récupère ce fichier, avec ce qui a changé.
    const cp = await seConnecter(browser, s.email, s.password);
    await cp.goto(`/app/assignments/${s.id}`);
    const bloc = cp.getByTestId("retouch-save");
    await expect(bloc).toBeVisible({ timeout: 20_000 });
    await expect(bloc.getByRole("heading", { name: "Blancs coupés, vidéo accélérée" })).toBeVisible();
    await expect(bloc).toContainText("Ta vidéo passe de 1:11 à 0:50.");
    await expect(cp.getByTestId("retouch-save-button")).toHaveText("Télécharger la vidéo");
  });

  test("l'originale validée efface la retouche", async ({ page }) => {
    test.setTimeout(120_000);
    const s = await makeSubmission("orig");
    await admin.mutation(api.videoRetouch.e2eSetVideoRetouch, {
      secret: E2E_SECRET,
      id: s.id,
      state: "ready",
      mode: "cut",
      storageId: await uploadFake(s.creator.client),
    });
    await page.goto(adminPath("/validation"));
    await expect(page.getByTestId(`approve-${s.id}`)).toHaveText("Valider la version coupée", {
      timeout: 15_000,
    });
    await page.getByTestId(`retouch-choose-original-${s.id}`).click();
    await expect(page.getByTestId(`approve-${s.id}`)).toHaveText("Valider l'originale");

    // Une NOUVELLE retouche (autre mode) revient sur la version retouchée :
    // « Originale », cochée pour la précédente, ne vaut pas pour celle-ci.
    await admin.mutation(api.videoRetouch.e2eSetVideoRetouch, {
      secret: E2E_SECRET,
      id: s.id,
      state: "ready",
      mode: "speed",
      storageId: await uploadFake(s.creator.client),
    });
    await expect(page.getByTestId(`approve-${s.id}`)).toHaveText("Valider la version accélérée");
    await expect(page.getByTestId(`retouch-gain-${s.id}`)).toContainText("accélérée ×1,25");

    await page.getByTestId(`retouch-choose-original-${s.id}`).click();
    await page.getByTestId(`approve-${s.id}`).click();
    await expect(page.getByTestId(`approve-${s.id}`)).toHaveCount(0, { timeout: 15_000 });

    const mine = (await s.creator.client.query(api.assignments.getMyAssignment, {
      projectId: s.creator.projectId,
      id: s.id,
    }))!;
    expect(mine.assignment.submittedVideoStorageId).toBe(s.original);
    expect(mine.assignment.retouchStatus).toBeUndefined();
  });

  test("aucun blanc : « Couper » et « Couper et accélérer » sont grisés, « Accélérer » reste", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const s = await makeSubmission("rien");
    await admin.mutation(api.videoRetouch.e2eSetVideoRetouch, {
      secret: E2E_SECRET,
      id: s.id,
      state: "nothing",
    });
    await page.goto(adminPath("/validation"));
    const pick = page.getByTestId(`retouch-pick-${s.id}`);
    await expect(pick).toBeVisible({ timeout: 15_000 });
    await expect(pick.getByRole("button", { name: "Aucun blanc à couper" })).toBeDisabled();
    await expect(page.getByTestId(`retouch-both-${s.id}`)).toBeDisabled();
    await expect(page.getByTestId(`retouch-speed-${s.id}`)).toBeEnabled();
    await expect(page.getByTestId(`retouch-cut-${s.id}`)).toHaveCount(0);
  });

  test("le vrai circuit : un fichier illisible finit en « La retouche a échoué »", async ({ page }) => {
    test.setTimeout(120_000);
    const s = await makeSubmission("echec");
    await page.goto(adminPath("/validation"));
    await page.getByTestId(`retouch-cut-${s.id}`).click();
    // La route lit la mission avec la session de l'admin, ffmpeg refuse ces
    // huit octets, l'échec est posé sur la mission : la carte le dit.
    await expect(page.getByTestId(`retouch-failed-${s.id}`)).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId(`retouch-failed-${s.id}`)).toHaveText("La retouche a échoué");
    await expect(page.getByTestId(`approve-${s.id}`)).toBeEnabled();
  });
});
