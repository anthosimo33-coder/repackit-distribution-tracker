import { test, expect } from "./fixtures/auth-fixture";
import { createE2eClient, E2E_SECRET } from "./helpers/authed-client";
import { availableTarget } from "./helpers/targets";
import { minuitParisDecale } from "./helpers/paris-day";
import { api } from "../convex/_generated/api";
import { config } from "dotenv";

config({ path: ".env.local" });

const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!convexUrl) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const admin = createE2eClient(convexUrl);
const DAY = 86_400_000;

/**
 * RECONNAÎTRE SES MISSIONS (axe 2) et UNE SEULE CHOSE (axe 3), sur de vraies
 * missions « script » : quatre hooks d'une campagne PARLÉE, une vidéo chacune.
 * « Parlé » / « Muet » est réservé à l'admin (04/12/2026) : la campagne est
 * classée, et la créatrice ne le lit nulle part (carte, liste, fiche).
 *
 *  - A1 : la carte prend le retard d'hier, titrée par SON hook, « À publier ·
 *    prévue hier », « TikTok » ; les deux missions du jour en lignes
 *    fines ; celle de demain n'est pas là ; l'argent en une ligne, dessous ;
 *  - Missions : chaque ligne porte son hook et les logos des
 *    comptes pour les vidéos à publier ; la fiche a le même titre ;
 *  - A2 : tout le prévu du jour publié ou envoyé → « Journée bouclée », « Une
 *    vidéo publiée, une envoyée à l'équipe », et la mission de demain.
 */
test("hook en titre, une seule chose, puis « Journée bouclée » et demain", async ({ browser }) => {
  test.setTimeout(150_000);
  const ts = Date.now();
  const hooks = [
    `Il like ses photos à 2 h du matin ${ts}`,
    `J'ai découvert qui il suivait en secret ${ts}`,
    `Si ton copain like les photos de son ex ${ts}`,
    `Mon mec m'a dit qu'il dormait à 23 h ${ts}`,
  ];
  // Espaces insécables : le « » ne part jamais seul à la ligne.
  const q = (h: string) => `«\u00a0${h}\u00a0»`;

  const { creatorId, token } = await admin.mutation(api.creators.inviteCreator, {
    name: `[E2E_TEST] Accueil ${ts}`,
    email: `e2e-creator-accueil-${ts}@repackit.test`,
  });
  const ctx = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    viewport: { width: 390, height: 844 },
  });
  const page = await ctx.newPage();
  await page.goto(`/join/${token}`);
  await page.getByLabel("Mot de passe").fill("creator-accueil-12345");
  await page.getByRole("button", { name: /activer mon compte/i }).click();
  await page.waitForURL("**/app", { timeout: 20_000 });

  // ── Une campagne PARLÉE : 4 hooks × 1 flux × 1 cta = 4 vidéos distinctes. ──
  const campaignId = await admin.mutation(api.scripts.createCampaign, {
    name: `[E2E_TEST] Accueil ${ts}`,
  });
  const hookDeBrique = new Map<string, string>();
  for (const [i, content] of hooks.entries()) {
    const id = await admin.mutation(api.scripts.createBrick, { campaignId, kind: "hook", label: `H${i}`, content });
    hookDeBrique.set(id, content);
  }
  await admin.mutation(api.scripts.createBrick, {
    campaignId,
    kind: "flux",
    label: "F",
    content: "Tu tapes son pseudo dans Snytch.\n\nEn dix secondes tu vois tout.",
  });
  await admin.mutation(api.scripts.createBrick, {
    campaignId,
    kind: "cta",
    label: "C",
    content: "Le lien est dans ma bio.",
  });
  await admin.mutation(api.pilote.classerCampagne, { campaignId, etage: "tofu" });
  const { pricingId } = await admin.mutation(api.pricing.createPricing, {
    name: `[E2E_TEST] PricingAccueil ${ts}`,
    montantFixe: 100,
    nbVideosCible: 10,
    tauxCPM: 2,
  });
  const handle = `@e2eaccueil${ts}`;
  const target = await availableTarget({ e2eClient: admin, creatorId, platform: "TikTok", handle });
  await admin.mutation(api.scripts.assignScriptCampaign, {
    campaignId,
    creatorId,
    targets: [target],
    videosPerCreator: 4,
    dueDate: ts + 7 * DAY,
    pricingId,
  });
  const mine = (await admin.query(api.assignments.listAssignments, {})).filter(
    (a) => a.scriptCombo?.campaignId === campaignId && a.creatorId === creatorId,
  );
  expect(mine).toHaveLength(4);
  // Le hook de chaque mission, par sa brique (la liste admin ne sert pas
  // `scriptHook` : projection explicite). Que `scriptHook` soit bien POSÉ à
  // l'assignation, c'est l'écran qui le prouve : il ne lit que lui.
  const hookOf = (m: (typeof mine)[number]) => hookDeBrique.get(m.scriptCombo!.hookBrickId)!;
  expect(new Set(mine.map(hookOf))).toEqual(new Set(hooks));
  const [late, todayPost, todayShoot, tomorrow] = mine;

  const plan: [typeof late, number][] = [
    [late, -1],
    [todayPost, 0],
    [todayShoot, 0],
    [tomorrow, 1],
  ];
  for (const [m, d] of plan) {
    await admin.mutation(api.assignments.setAssignmentPostDate, {
      id: m._id,
      postDate: minuitParisDecale(d),
    });
  }
  for (const m of [late, todayPost]) {
    await admin.mutation(api.assignments.e2eSetAssignmentStatus, {
      secret: E2E_SECRET,
      id: m._id,
      status: "to_publish",
    });
  }

  // ── A1 : une seule chose, puis la journée. ──
  await page.goto("/app");
  const carte = page.getByTestId("home-next-action");
  await expect(carte).toHaveAttribute("data-kind", "catchup", { timeout: 20_000 });
  await expect(carte.getByRole("heading")).toHaveText(q(hookOf(late)));
  await expect(carte.getByTestId("home-next-pill")).toHaveText("À publier · prévue hier");
  await expect(carte).toContainText("TikTok");
  await expect(carte).not.toContainText(/Parlé|Muet/);
  await expect(carte.getByRole("link", { name: "Publier maintenant" })).toHaveAttribute(
    "href",
    `/app/assignments/${late._id}`,
  );

  const jour = page.getByTestId("home-today");
  await expect(jour.getByRole("heading", { name: "Aujourd'hui" })).toBeVisible();
  const lignes = jour.getByRole("link");
  await expect(lignes).toHaveCount(2);
  await expect(jour.getByRole("link", { name: q(hookOf(todayPost)) })).toContainText("À publier");
  await expect(jour.getByRole("link", { name: q(hookOf(todayShoot)) })).toContainText("À tourner");
  // Une mission n'apparaît qu'une fois : la carte n'est pas répétée en ligne, et
  // celle de demain attend dans « Missions ».
  await expect(page.getByText(q(hookOf(late)))).toHaveCount(1);
  await expect(page.getByText(q(hookOf(tomorrow)))).toHaveCount(0);
  // L'argent en une ligne, sous la journée. Plus de compteurs.
  const cycle = page.getByTestId("cycle-gains-card");
  await expect(cycle).toContainText("Ce cycle");
  expect((await cycle.boundingBox())!.y).toBeGreaterThan((await jour.boundingBox())!.y);
  await expect(page.getByTestId("produce-count")).toHaveCount(0);

  // ── Missions : le hook en titre, les comptes des vidéos à publier — pas « Parlé ». ──
  await page.goto("/app/missions");
  const liste = page.getByTestId("missions-list");
  await expect(liste.getByTestId("mission-title")).toHaveCount(4, { timeout: 20_000 });
  expect(new Set(await liste.getByTestId("mission-title").allTextContents())).toEqual(
    new Set(hooks.map(q)),
  );
  await expect(liste).not.toContainText(/Parlé|Muet/);
  await expect(liste.getByTestId("mission-platforms")).toHaveCount(2);

  // ── La fiche porte le même titre que sa ligne. ──
  await page.goto(`/app/assignments/${todayShoot._id}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(q(hookOf(todayShoot)), {
    timeout: 20_000,
  });
  await expect(page.getByTestId("mission-meta")).toBeVisible();
  await expect(page.getByTestId("mission-meta")).not.toContainText(/Parlé|Muet/);

  // ── A2 : le retard et la mission du jour publiés, l'autre envoyée. ──
  for (const [i, m] of [late, todayPost].entries()) {
    await admin.mutation(api.assignments.confirmPublicationAsAdmin, {
      id: m._id,
      urls: [{ platform: "TikTok", url: `https://www.tiktok.com/${handle}/video/74123456789${i}${ts % 100_000}` }],
    });
  }
  await admin.mutation(api.assignments.e2eSetAssignmentStatus, {
    secret: E2E_SECRET,
    id: todayShoot._id,
    status: "video_submitted",
  });
  await page.goto("/app");
  const fin = page.getByTestId("home-day-done");
  await expect(fin).toBeVisible({ timeout: 20_000 });
  await expect(fin.getByRole("heading")).toHaveText("Journée bouclée");
  // Le retard publié aujourd'hui était prévu HIER : il ne compte pas dans la journée.
  await expect(fin).toContainText("Une vidéo publiée,");
  await expect(fin).toContainText("une envoyée à l'équipe.");
  await expect(page.getByTestId("home-next-action")).toHaveCount(0);
  const demain = page.getByTestId("home-tomorrow");
  await expect(demain.getByRole("heading", { name: "Demain" })).toBeVisible();
  await expect(demain.getByRole("link")).toHaveCount(1);
  await expect(demain.getByRole("link", { name: q(hookOf(tomorrow)) })).toContainText("À tourner");

  await ctx.close();
});
