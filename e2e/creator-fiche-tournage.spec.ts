import { test, expect } from "./fixtures/auth-fixture";
import { createE2eClient, E2E_SECRET } from "./helpers/authed-client";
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

const DAY = 86_400_000;
const VIDEO = "e2e/fixtures/video-7s4.mp4";

/**
 * LA FICHE EN MODE TOURNAGE (axe 4, maquettes A1, A2, A3).
 *
 *  - A1 : la fiche s'ouvre sur l'étape, le jour et le hook ; puis « Ton script »
 *    (hook, corps, fin, tous en texte de lecture), le texte à l'écran, la consigne, la vidéo
 *    modèle, et UN bouton « J'ai tourné — envoyer ma vidéo ». Plus de
 *    « Je commence ».
 *  - A2 : le bouton ouvre la galerie ; la vidéo part dès qu'elle est choisie,
 *    une feuille montre l'envoi et « Annuler l'envoi » l'arrête (la mission est
 *    commencée au passage). Un second envoi la soumet.
 *  - A3 : publiée, la fiche s'ouvre sur ses vues et ses gains (moteur de paie) :
 *    le palier suivant, la base, le palier franchi, le post et son lien ; le
 *    script se replie sous « Revoir le script ».
 */

// Textes de forme réelle.
const HOOK = "Il like ses photos à 2 h du matin.";
const FLUX =
  "Tu tapes son pseudo Instagram dans l'app, et en dix secondes tu vois les derniers comptes qu'il a suivis.";
const CTA = "L'app s'appelle Snytch, le lien est dans ma bio.";
const OVERLAY = "Il dort à 23 h ?";
const CONSIGNE = "Filme en lumière du jour, téléphone à hauteur des yeux.";

async function mission(ts: number) {
  const email = `e2e-fiche-tournage-${ts}@repackit.test`;
  const password = "fiche-12345";
  const creator = await createCreatorSession(url, {
    name: `[E2E_TEST] Léa Tournage ${ts}`,
    email,
    password,
  });
  const campaignId = await admin.mutation(api.scripts.createCampaign, {
    name: `[E2E_TEST] Fiche tournage ${ts}`,
  });
  await admin.mutation(api.scripts.createBrick, {
    campaignId, kind: "hook", label: "Hook 2 h", content: HOOK,
  });
  await admin.mutation(api.scripts.createBrick, {
    campaignId, kind: "flux", label: "Flux démo", content: FLUX,
  });
  await admin.mutation(api.scripts.createBrick, {
    campaignId, kind: "cta", label: "CTA bio", content: CTA,
  });
  // 150 / 30 vidéos = 5 par vidéo publiée ; paliers qui s'ajoutent : +10 à
  // 10 k vues, +25 à 50 k.
  const { pricingId } = await admin.mutation(api.pricing.createPricing, {
    name: `[E2E_TEST] Fiche tournage ${ts}`,
    montantFixe: 150,
    nbVideosCible: 30,
    tauxCPM: 0,
    videoBonus: {
      cumulative: true,
      tiers: [
        { seuilVues: 10_000, montant: 10 },
        { seuilVues: 50_000, montant: 25 },
      ],
    },
  });
  const handle = `@lea.tournage_${ts}`;
  const target = await availableTarget({
    e2eClient: admin,
    creatorId: creator.creatorId,
    platform: "TikTok",
    handle,
  });
  await admin.mutation(api.scripts.assignScriptCampaign, {
    campaignId,
    creatorId: creator.creatorId,
    targets: [target],
    videosPerCreator: 1,
    dueDate: ts + 7 * DAY,
    pricingId,
  });
  const row = (await admin.query(api.assignments.listAssignments, {})).find(
    (a) => a.creatorId === creator.creatorId,
  )!;
  const id = row._id as Id<"assignments">;
  await admin.mutation(api.assignments.setAssignmentOverlayText, { id, overlayText: OVERLAY });
  await admin.mutation(api.assignments.setAssignmentInstructions, { id, instructions: CONSIGNE });
  await admin.mutation(api.assignments.addModelVideoToAssignment, {
    id,
    url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    note: "Reprends le rythme et le regard caméra.",
  });
  return { creator, email, password, handle, id };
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

test.describe("Fiche mission — le mode tournage (axe 4)", () => {
  test("A1 + A2 : le script d'abord, un bouton, l'envoi annulable", async ({ browser }) => {
    test.setTimeout(150_000);
    const ts = Date.now();
    const { creator, email, password, id } = await mission(ts);
    const statut = async () =>
      (await creator.client.query(api.assignments.getMyAssignment, {
        projectId: creator.projectId,
        id,
      }))!.assignment.status;

    const page = await seConnecter(browser, email, password);
    await page.goto(`/app/assignments/${id}`);

    // ── A1 : l'étape, le hook en titre, puis le script.
    await expect(page.getByTestId("mission-step")).toHaveText("À tourner", { timeout: 20_000 });
    await expect(page.getByTestId("mission-title")).toContainText(HOOK);
    await expect(page.getByRole("link", { name: "Missions" }).first()).toHaveAttribute(
      "href",
      "/app/missions",
    );
    const script = page.getByTestId("script-sheet");
    await expect(script.getByRole("heading", { name: "Ton script" })).toBeVisible();
    await expect(script.getByRole("button", { name: "Copier" })).toBeVisible();
    const parts = script.getByTestId("script-section");
    await expect(parts).toHaveCount(3);
    await expect(parts.nth(0)).toContainText("Hook · les 2 premières secondes");
    await expect(parts.nth(0)).toContainText(HOOK);
    await expect(parts.nth(1)).toContainText("Corps");
    await expect(parts.nth(1)).toContainText(FLUX);
    await expect(parts.nth(2)).toContainText("Fin");
    await expect(parts.nth(2)).toContainText(CTA);
    // Tout le script en texte de lecture : le hook à la taille du corps, pas en gras.
    const style = (i: number) =>
      parts
        .nth(i)
        .locator("p")
        .last()
        .evaluate((e) => ({ taille: getComputedStyle(e).fontSize, graisse: getComputedStyle(e).fontWeight }));
    const [hook, corps] = [await style(0), await style(1)];
    expect(hook).toEqual(corps);
    expect(hook).toEqual({ taille: "18px", graisse: "400" });

    const overlay = page.getByTestId("mission-overlay");
    await expect(overlay).toContainText("Texte à l'écran");
    await expect(overlay).toContainText(`« ${OVERLAY} »`);
    await expect(overlay).toContainText("Tu ne le lis pas.");
    await expect(page.getByTestId("mission-instructions")).toHaveText(CONSIGNE);
    const modele = page.getByTestId("model-video");
    await expect(modele).toContainText("Vidéo modèle");
    await expect(modele).toContainText("Reprends le rythme et le regard caméra.");
    await expect(modele.getByRole("button", { name: "Regarder" })).toBeVisible();

    // UN bouton, plus de « Je commence » ni d'avancement.
    await expect(page.getByRole("button", { name: /je commence/i })).toHaveCount(0);
    const send = page.getByTestId("send-video");
    await expect(send).toHaveText("J'ai tourné — envoyer ma vidéo");
    expect(await statut()).toBe("todo");

    // ── A2 : la vidéo part dès qu'elle est choisie ; la feuille montre l'envoi.
    // L'envoi est retenu le temps de lire la feuille et de l'annuler.
    let retenir = true;
    await page.route("**/api/storage/upload**", async (route) => {
      if (retenir) {
        await new Promise((r) => setTimeout(r, 4_000));
        await route.continue().catch(() => {});
      } else {
        await route.continue();
      }
    });
    let chooser = page.waitForEvent("filechooser");
    await send.click();
    await (await chooser).setFiles(VIDEO);
    const feuille = page.getByTestId("send-video-sheet");
    await expect(feuille).toBeVisible({ timeout: 10_000 });
    await expect(feuille.getByRole("heading", { name: "Envoi de ta vidéo" })).toBeVisible();
    await expect(feuille).toContainText("video-7s4.mp4");
    await expect(feuille).toContainText("%");
    // La mission est commencée au moment où la vidéo part.
    await expect.poll(statut, { timeout: 10_000 }).toBe("in_progress");
    await feuille.getByRole("button", { name: "Annuler l'envoi" }).click();
    await expect(page.getByText("Envoi annulé")).toBeVisible({ timeout: 10_000 });
    await expect(feuille).toHaveCount(0);
    expect(await statut()).toBe("in_progress");

    // Second envoi, jusqu'au bout : la vidéo est soumise.
    retenir = false;
    chooser = page.waitForEvent("filechooser");
    await page.getByTestId("send-video").click();
    await (await chooser).setFiles(VIDEO);
    await expect(page.getByText("Vidéo envoyée — en attente de validation").first()).toBeVisible({
      timeout: 20_000,
    });
    await expect.poll(statut, { timeout: 10_000 }).toBe("video_submitted");
    await expect(page.getByTestId("mission-step")).toHaveText("En validation");
    await expect(page.getByTestId("send-video")).toHaveCount(0);
    await page.context().close();
  });

  test("A3 : publiée, la fiche s'ouvre sur ses vues et ses gains", async ({ browser }) => {
    test.setTimeout(150_000);
    const ts = Date.now();
    const { email, password, handle, id } = await mission(ts);
    const pub = await admin.mutation(api.assignments.confirmPublicationAsAdmin, {
      id,
      urls: [{ platform: "TikTok", url: `https://www.tiktok.com/${handle}/video/74${ts}` }],
    });
    await admin.mutation(api.apifySync.e2eRecordApifySnapshot, {
      secret: E2E_SECRET,
      publicationId: (pub.publicationIds ?? [])[0] as Id<"publications">,
      vues: 15_200,
      capturedAt: Date.now(),
      source: "tiktok",
    });

    const page = await seConnecter(browser, email, password);
    await page.goto(`/app/assignments/${id}`);

    await expect(page.getByTestId("mission-step")).toHaveText("Publiée", { timeout: 20_000 });
    const result = page.getByTestId("mission-result");
    await expect(result.getByTestId("mission-result-views")).toHaveText(/^15\s200$/, {
      timeout: 20_000,
    });
    // 5 (vidéo publiée) + 10 (palier 10 k) = 15.
    await expect(result).toContainText(/vues · .*15.* gagnés/);
    const next = result.getByTestId("mission-result-next");
    await expect(next).toContainText("Prochain palier : 50 k vues");
    await expect(next).toContainText("+25");
    await expect(next).toContainText(/Encore 34\s800 vues/);
    await expect(result).toContainText("Vidéo publiée");
    await expect(result).toContainText("Palier 10 k vues atteint");
    const post = result.getByTestId("mission-result-post");
    await expect(post).toContainText(/TikTok · 15\s200 vues/);
    await expect(post).toHaveAttribute("href", `https://www.tiktok.com/${handle}/video/74${ts}`);

    // Le script et le reste du tournage se replient sous « Revoir le script ».
    const replie = page.getByText("Revoir le script");
    await expect(replie).toBeVisible();
    await expect(page.getByTestId("script-sheet")).toBeHidden();
    await expect(page.getByTestId("mission-instructions")).toBeHidden();
    await replie.click();
    await expect(page.getByTestId("script-sheet")).toBeVisible();
    await expect(page.getByTestId("mission-instructions")).toBeVisible();
    await expect(page.getByTestId("send-video")).toHaveCount(0);
    await page.context().close();
  });
});
