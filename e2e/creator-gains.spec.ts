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
const HOUR = 3_600_000;

/**
 * UNE PAGE GAINS (axe 5, maquettes A1/A2) — elle remplace Gains, Mes paiements,
 * Ma progression, Mon contrat et Mes vidéos.
 *
 * Deux vidéos d'une campagne (5 par vidéo publiée, +10 à 10 k vues, +25 à 50 k,
 * paliers qui s'ajoutent) : l'une publiée il y a 31 jours (cycle 0, payé), l'autre
 * aujourd'hui (cycle 1, en cours). La page montre le cycle en cours d'abord, le
 * fixe et sa barre, le bonus, le palier le plus proche, chaque vidéo (hook, vues,
 * ce qu'elle a rapporté, vers sa fiche), le contrat replié, le versement passé.
 * Les anciennes adresses renvoient ici.
 */

const HOOK_A = "Il like ses photos à 2 h du matin.";
const HOOK_B = "Elle a vu son nom dans ses abonnements.";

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

test.describe("Gains — une seule page pour l'argent (axe 5)", () => {
  test("le cycle d'abord, le palier le plus proche, les vidéos, le contrat, les versements", async ({
    browser,
  }) => {
    test.setTimeout(200_000);
    const ts = Date.now();
    const email = `e2e-gains-${ts}@repackit.test`;
    const password = "gains-12345";
    const creator = await createCreatorSession(url, {
      name: `[E2E_TEST] Léa Gains ${ts}`,
      email,
      password,
    });
    const campaignId = await admin.mutation(api.scripts.createCampaign, {
      name: `[E2E_TEST] Gains ${ts}`,
    });
    for (const [label, content] of [
      ["Hook 2 h", HOOK_A],
      ["Hook abonnements", HOOK_B],
    ]) {
      await admin.mutation(api.scripts.createBrick, { campaignId, kind: "hook", label, content });
    }
    await admin.mutation(api.scripts.createBrick, {
      campaignId,
      kind: "flux",
      label: "Flux démo",
      content: "Tu tapes son pseudo dans l'app et tu vois qui il suit.",
    });
    await admin.mutation(api.scripts.createBrick, {
      campaignId,
      kind: "cta",
      label: "CTA bio",
      content: "Le lien est dans ma bio.",
    });
    const { pricingId } = await admin.mutation(api.pricing.createPricing, {
      name: `[E2E_TEST] Gains ${ts}`,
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
    // Le barème est celui de SA fiche (c'est lui que « Mon contrat » relit).
    await admin.mutation(api.creators.updateCreatorPayTerms, {
      id: creator.creatorId,
      bonusPricingId: pricingId,
    });
    const handle = `@lea.gains_${ts}`;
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
      videosPerCreator: 2,
      dueDate: ts + 7 * DAY,
      pricingId,
    });
    const rows = (await admin.query(api.assignments.listAssignments, {})).filter(
      (a) => a.creatorId === creator.creatorId,
    );
    expect(rows).toHaveLength(2);
    const idA = rows[0]._id as Id<"assignments">;
    const idB = rows[1]._id as Id<"assignments">;

    // A : publiée il y a 31 j 2 h (cycle 0, fini depuis 26 h), 12 000 vues dans
    // sa fenêtre de 30 jours. B : publiée aujourd'hui (cycle 1), 15 200 vues.
    const publishedA = ts - 31 * DAY - 2 * HOUR;
    const pubA = await admin.mutation(api.assignments.confirmPublicationAsAdmin, {
      id: idA,
      urls: [{ platform: "TikTok", url: `https://www.tiktok.com/${handle}/video/71${ts}` }],
      publishedAt: publishedA,
      allowBackdate: true,
    });
    await admin.mutation(api.apifySync.e2eRecordApifySnapshot, {
      secret: E2E_SECRET,
      publicationId: (pubA.publicationIds ?? [])[0] as Id<"publications">,
      vues: 12_000,
      capturedAt: publishedA + 2 * DAY,
      source: "tiktok",
    });
    const pubB = await admin.mutation(api.assignments.confirmPublicationAsAdmin, {
      id: idB,
      urls: [{ platform: "TikTok", url: `https://www.tiktok.com/${handle}/video/72${ts}` }],
    });
    await admin.mutation(api.apifySync.e2eRecordApifySnapshot, {
      secret: E2E_SECRET,
      publicationId: (pubB.publicationIds ?? [])[0] as Id<"publications">,
      vues: 15_200,
      capturedAt: Date.now(),
      source: "tiktok",
    });
    await admin.mutation(api.payments.markCyclePaid, {
      creatorId: creator.creatorId,
      cycleIndex: 0,
    });

    // Le hook de chaque mission (une brique chacune), lu comme la page le lit.
    const mine = await creator.client.query(api.creatorVideos.listMyPublishedVideos, {
      projectId: creator.projectId,
    });
    const hookOf = (id: Id<"assignments">) => mine.find((v) => v.id === id)?.hook ?? "";
    const hookA = hookOf(idA);
    const hookB = hookOf(idB);
    expect([hookA, hookB].sort()).toEqual([HOOK_A, HOOK_B].sort());

    const page = await seConnecter(browser, email, password);
    await page.goto("/app/gains");
    await expect(page.getByRole("heading", { level: 1, name: "Gains" })).toBeAttached();

    // ── Le cycle en cours : 5 (vidéo publiée) + 10 (palier 10 k) = 15.
    const cycle = page.getByTestId("gains-cycle");
    await expect(cycle).toContainText("Cycle en cours", { timeout: 20_000 });
    await expect(page.getByTestId("gains-due")).toHaveText(/^15(\D|$)/, { timeout: 20_000 });
    await expect(page.getByTestId("gains-payout-date")).toContainText("Versé le");
    const fixe = page.getByTestId("gains-fixe");
    await expect(fixe).toContainText("Fixe");
    await expect(fixe).toContainText("1 vidéo publiée sur 30");
    await expect(fixe.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "3");
    await expect(page.getByTestId("gains-cpm")).toHaveCount(0);
    await expect(page.getByTestId("gains-bonus")).toContainText("1 vidéo a passé 10 k vues");

    // Le relevé ligne à ligne est replié sous « Comment c'est calculé ».
    await expect(page.getByTestId("bonus-video-ref")).toHaveCount(0);
    await page.getByTestId("gains-how").click();
    await expect(cycle).toContainText(/Bonus vidéo — 15\s?200 vues/);
    await expect(page.getByTestId("bonus-video-ref")).toHaveCount(1);

    // ── Le palier le plus proche : B, encore 34 800 vues pour +25.
    const next = page.getByTestId("gains-next-tier");
    await expect(next).toContainText("Prochain palier");
    await expect(next).toContainText("à 50 k vues");
    await expect(next).toContainText("+25");
    await expect(next).toContainText(/15\s200 vues sur 50\s000/);
    await expect(next).toHaveAttribute("href", `/app/assignments/${idB}`);

    // ── Mes vidéos : la plus récente d'abord, hook, vues, base + bonus.
    const videos = page.getByTestId("gains-video");
    await expect(videos).toHaveCount(2);
    await expect(videos.nth(0)).toContainText(hookB);
    await expect(videos.nth(0)).toContainText(/15\s200 vues/);
    await expect(videos.nth(0).getByTestId("gains-video-amount")).toHaveText(/^15(\D|$)/);
    await expect(videos.nth(1).getByTestId("gains-video-amount")).toHaveText(/^15(\D|$)/);
    await expect(videos.nth(1)).toContainText(hookA);
    await expect(videos.nth(1)).toContainText(/12\s000 vues/);
    await expect(videos.nth(1)).toHaveAttribute("href", `/app/assignments/${idA}`);
    await expect(page.getByTestId("gains-videos-all")).toHaveCount(0);

    // ── Mon contrat : replié en une ligne, ouvert ligne à ligne.
    const contrat = page.getByTestId("gains-contract");
    await expect(contrat).toContainText("Mon contrat");
    await expect(contrat).toContainText("5");
    await expect(contrat).toContainText("par vidéo");
    await expect(contrat).toContainText("paliers à 10 k et 50 k vues");
    await expect(contrat).toHaveAttribute("aria-expanded", "false");
    await contrat.click();
    const ouvert = page.getByTestId("gains-contract-open");
    const lignes = ouvert.getByTestId("gains-contract-row");
    await expect(lignes).toHaveCount(5);
    expect(await lignes.evaluateAll((els) => els.map((e) => e.getAttribute("data-row")))).toEqual([
      "fixed",
      "tier",
      "tier",
      "target",
      "payout",
    ]);
    await expect(lignes.nth(0)).toContainText("Par vidéo publiée");
    await expect(lignes.nth(1)).toContainText("Une vidéo passe 10 k vues");
    await expect(lignes.nth(1)).toContainText("+10");
    await expect(lignes.nth(2)).toContainText("+25");
    await expect(lignes.nth(3)).toContainText("30 vidéos");
    await expect(lignes.nth(4)).toContainText("fin de chaque cycle");
    expect(
      await ouvert.getByTestId("gains-contract-rule").evaluateAll((els) => els.map((e) => e.getAttribute("data-rule"))),
    ).toEqual(["platformsAdd", "window30", "warmupNoBonus", "tiersAdd", "extraVideos"]);
    // Vidéos en plus : fixe sans minimum de vues, pas de CPM, des paliers.
    await expect(ouvert.locator('[data-rule="extraVideos"]')).toHaveText(
      "Tu peux poster des vidéos en plus, autant que tu veux : l'équipe les valide comme tes missions. Le fixe reste pour tes missions. Une vidéo en plus touche tes bonus.",
    );

    // ── Versements : le cycle 0, payé, et son relevé.
    const versement = page.getByTestId("gains-payout");
    await expect(versement).toHaveCount(1);
    await expect(versement).toHaveAttribute("data-status", "paid");
    await expect(versement).toContainText("1 vidéo · 1 palier");
    await expect(versement.getByTestId("gains-payout-amount")).toHaveText(/^15(\D|$)/);
    await versement.getByRole("button").click();
    await expect(versement).toContainText(/Bonus vidéo — 12\s?000 vues/);

    // ── Une vidéo ouvre sa fiche.
    await videos.nth(0).click();
    await page.waitForURL(`**/app/assignments/${idB}`);

    // ── Les anciennes adresses renvoient ici ; /contrat l'ouvre sur le contrat.
    for (const old of ["/app/paiements", "/app/videos", "/app/progression"]) {
      await page.goto(old);
      await page.waitForURL("**/app/gains");
      await expect(page.getByTestId("gains-cycle")).toBeVisible({ timeout: 20_000 });
    }
    await page.goto("/app/contrat");
    await page.waitForURL("**/app/gains#contrat");
    await expect(page.getByTestId("gains-contract-open")).toBeVisible({ timeout: 20_000 });
    await page.context().close();
  });
});
