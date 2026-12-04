import { test, expect } from "./fixtures/auth-fixture";
import type { Id } from "../convex/_generated/dataModel";
import { api } from "../convex/_generated/api";
import { createE2eClient, E2E_PROJECT_SLUG, E2E_SECRET } from "./helpers/authed-client";
import { createCreatorSession } from "./helpers/creator-client";
import { availableTarget } from "./helpers/targets";
import { createFormatWithRate } from "./helpers/formats";
import { minuitParisDecale } from "./helpers/paris-day";
import { viewAsBase } from "../lib/view-as";
import { config } from "dotenv";

config({ path: ".env.local" });

const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!convexUrl) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const admin = createE2eClient(convexUrl);
const DAY = 86_400_000;
// Captures facultatives (comparaison aux maquettes) : E2E_SHOTS=<dossier>.
const SHOTS = process.env.E2E_SHOTS;

/**
 * PREMIERS PAS (axe 8 de l'audit du 04/12, choix A, maquettes A1 et A2) — une
 * créatrice sans mission arrive sur trois étapes :
 *   1. son compte TikTok, ajouté SUR PLACE, puis suivi pendant la chauffe
 *      (décision du 04/12 : la chauffe se suit dans l'étape 1) ;
 *   2. ses coordonnées de paiement ;
 *   3. « Comment tu es payée », cochée à la première lecture du guide ;
 * puis « Tout est prêt » et une vidéo modèle, jusqu'à sa première mission.
 * Le projet e2e est en régime SOUPLE : un compte à chauffe finie (ici semé
 * actif) suffit à finir l'étape 1. En « voir comme » : la liste, sans champ.
 */
test("premiers pas : le compte sur place, la chauffe, les coordonnées, le guide, puis « Tout est prêt »", async ({
  browser,
  page,
}) => {
  test.setTimeout(150_000);
  const ts = Date.now();
  const name = `[E2E_TEST] Premiers ${ts}`;
  const email = `e2e-creator-premiers-${ts}@repackit.test`;
  const password = "creator-premiers-12345";
  const me = await createCreatorSession(convexUrl, { name, email, password });

  const ctx = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    viewport: { width: 390, height: 844 },
  });
  const cpage = await ctx.newPage();
  await cpage.goto("/login");
  await cpage.getByLabel("Email").fill(email);
  await cpage.getByLabel("Mot de passe").fill(password);
  await cpage.getByRole("button", { name: /se connecter/i }).click();
  await cpage.waitForURL("**/app", { timeout: 20_000 });

  // ── A1 : « Bienvenue », 0 sur 3, l'étape 1 dépliée avec son champ. ──
  const liste = cpage.getByTestId("welcome-list");
  await expect(liste).toBeVisible({ timeout: 20_000 });
  await expect(cpage.getByRole("heading", { level: 1 })).toHaveText(`Bienvenue ${name}`);
  const progres = cpage.getByTestId("welcome-progress");
  await expect(progres).toHaveText("0 sur 3");
  const etape = cpage.getByTestId("welcome-current");
  await expect(etape).toHaveAttribute("data-step", "1");
  await expect(etape).toHaveAttribute("data-kind", "add");
  await expect(etape.getByRole("heading")).toHaveText("Ton compte TikTok");
  await expect(cpage.getByTestId("welcome-step-2")).toHaveText(/Tes coordonnées de paiement/);
  await expect(cpage.getByTestId("welcome-step-3")).toContainText("1 minute de lecture");
  // Rien de l'accueil habituel : ni carte, ni date, ni argent.
  await expect(cpage.getByTestId("home-next-action")).toHaveCount(0);
  await expect(cpage.getByTestId("cycle-gains-card")).toHaveCount(0);
  if (SHOTS) await cpage.screenshot({ path: `${SHOTS}/premiers-pas-mobile.png` });

  // ── « Voir comme » : la même liste, en lecture seule (aucun champ). ──
  await page.goto(viewAsBase(E2E_PROJECT_SLUG, me.creatorId));
  await expect(page.getByTestId("view-as-banner")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("welcome-current")).toHaveAttribute("data-kind", "add", {
    timeout: 20_000,
  });
  await expect(page.getByTestId("welcome-handle")).toHaveCount(0);

  // ── Étape 1, sur place : le pseudo → sa chauffe. ──
  const pseudo = `e2epremiers${ts}`;
  await cpage.getByTestId("welcome-handle").fill(`@${pseudo}`);
  await cpage.getByTestId("welcome-add").click();
  await expect(etape).toHaveAttribute("data-kind", "warmup", { timeout: 15_000 });
  await expect(etape).toContainText(`@${pseudo}`);
  await expect(etape).toContainText(/chauffe : 0 sur \d jours/);
  // Un seul « @ » même tapé avec le sien.
  await expect(etape).not.toContainText("@@");
  await expect(progres).toHaveText("0 sur 3");

  // Chauffe finie : un compte qui peut recevoir une mission (régime souple).
  const pret = `e2epremiersok${ts}`;
  const target = await availableTarget({
    e2eClient: admin,
    creatorId: me.creatorId,
    platform: "TikTok",
    handle: `@${pret}`,
  });
  await expect(etape).toHaveAttribute("data-step", "2", { timeout: 15_000 });
  await expect(progres).toHaveText("1 sur 3");
  const etape1 = cpage.getByTestId("welcome-step-1");
  await expect(etape1).toHaveAttribute("data-done", "true");
  await expect(etape1).toContainText(`@${pret}`);
  await expect(etape.getByRole("link", { name: "Ajouter mes coordonnées" })).toHaveAttribute(
    "href",
    "/app/profil",
  );

  // ── Étape 2 : ses coordonnées (écrites par elle, comme depuis Moi). ──
  await me.client.mutation(api.creators.updateMyProfile, {
    projectId: me.projectId,
    paymentMethod: "sepa",
    paymentDetails: "FR76 1234 5678",
  });
  await expect(etape).toHaveAttribute("data-step", "3", { timeout: 15_000 });
  await expect(progres).toHaveText("2 sur 3");

  // ── Étape 3 : ouvrir le guide la coche. ──
  // Une vidéo exemple sur une campagne active du projet : « Tout est prêt » en
  // propose une.
  const campaignId = await admin.mutation(api.scripts.createCampaign, {
    name: `[E2E_TEST] Premiers ${ts}`,
  });
  await admin.mutation(api.scripts.addCampaignModelVideo, {
    campaignId,
    url: `https://www.tiktok.com/@snytch.app/video/7431${ts}`,
    title: "La réaction",
  });
  await etape.getByRole("link", { name: "Lire le guide" }).click();
  await cpage.waitForURL("**/app/guide", { timeout: 15_000 });
  await cpage.goto("/app");

  // ── A2 : « Tout est prêt », les trois étapes cochées, une vidéo modèle. ──
  const pretes = cpage.getByTestId("welcome-ready");
  await expect(pretes).toBeVisible({ timeout: 20_000 });
  await expect(pretes.getByRole("heading", { level: 1 })).toHaveText("Tout est prêt");
  await expect(pretes.getByRole("listitem")).toHaveText([
    `Compte TikTok @${pret}`,
    "Coordonnées de paiement",
    "Comment tu es payée",
  ]);
  await expect(cpage.getByTestId("welcome-list")).toHaveCount(0);
  const modele = cpage.getByTestId("welcome-model-video");
  await expect(modele).toHaveText("Regarder une vidéo modèle");
  if (SHOTS) await cpage.screenshot({ path: `${SHOTS}/tout-est-pret-mobile.png` });
  await cpage.setViewportSize({ width: 1440, height: 900 });
  if (SHOTS) await cpage.screenshot({ path: `${SHOTS}/tout-est-pret-desktop.png` });
  await cpage.setViewportSize({ width: 390, height: 844 });
  await modele.click();
  await expect(modele).toHaveCount(0);

  // ── Sa première mission : l'accueil habituel reprend. ──
  const fid = await createFormatWithRate(admin, {
    name: `[E2E_TEST] Premiers ${ts}`,
    type: "short",
    rateModel: { basePerPost: 50, viewBonusPer1k: 2, bounties: [] },
  });
  await admin.mutation(api.assignments.assignFormat, {
    formatId: fid as Id<"formats">,
    creatorId: me.creatorId,
    targets: [target],
    postsPerCreator: 1,
    dueDate: ts + 4 * DAY,
  });
  await cpage.goto("/app");
  await expect(cpage.getByTestId("home-next-action")).toBeVisible({ timeout: 20_000 });
  await expect(cpage.getByRole("heading", { level: 1 })).toHaveText(`Bonjour ${name}`);
  await expect(cpage.getByTestId("welcome-ready")).toHaveCount(0);
  await expect(cpage.getByTestId("welcome-list")).toHaveCount(0);

  await ctx.close();
});

/**
 * AUJOURD'HUI EN DEUX COLONNES (axe 7, choix A) — sur ordinateur : à gauche la
 * grande carte (deux boutons) et « Ta journée » (le jour, puis « Ensuite ») ;
 * à droite le cycle, la semaine et le classement. Le téléphone ne change pas.
 */
test("ordinateur : la carte et la journée à gauche, le cycle et la semaine à droite", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const ts = Date.now();
  const { creatorId, token } = await admin.mutation(api.creators.inviteCreator, {
    name: `[E2E_TEST] Deux colonnes ${ts}`,
    email: `e2e-creator-deuxcol-${ts}@repackit.test`,
  });
  const ctx = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    viewport: { width: 1440, height: 900 },
  });
  const page = await ctx.newPage();
  await page.goto(`/join/${token}`);
  await page.getByLabel("Mot de passe").fill("creator-deuxcol-12345");
  await page.getByRole("button", { name: /activer mon compte/i }).click();
  await page.waitForURL("**/app", { timeout: 20_000 });

  // Quatre missions : hier (à publier, en retard), aujourd'hui (à tourner),
  // demain et après-demain (à tourner).
  const target = await availableTarget({
    e2eClient: admin,
    creatorId,
    platform: "TikTok",
    handle: `@e2edeuxcol${ts}`,
  });
  const fid = await createFormatWithRate(admin, {
    name: `[E2E_TEST] Deux colonnes ${ts}`,
    type: "short",
    rateModel: { basePerPost: 50, viewBonusPer1k: 2, bounties: [] },
  });
  await admin.mutation(api.assignments.assignFormat, {
    formatId: fid as Id<"formats">,
    creatorId,
    targets: [target],
    postsPerCreator: 4,
    dueDate: ts + 7 * DAY,
  });
  const mine = (await admin.query(api.assignments.listAssignments, {})).filter(
    (a) => a.creatorId === creatorId,
  );
  expect(mine).toHaveLength(4);
  const [late, today, plus1, plus2] = mine;
  for (const [m, d] of [
    [late, -1],
    [today, 0],
    [plus1, 1],
    [plus2, 2],
  ] as const) {
    await admin.mutation(api.assignments.setAssignmentPostDate, {
      id: m._id,
      postDate: minuitParisDecale(d),
    });
  }
  await admin.mutation(api.assignments.e2eSetAssignmentStatus, {
    secret: E2E_SECRET,
    id: late._id,
    status: "to_publish",
  });

  await page.goto("/app");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Bonjour");

  // ── À gauche : la grande carte, l'étape en capitales, deux boutons. ──
  const carte = page.getByTestId("home-next-action");
  await expect(carte).toHaveAttribute("data-kind", "catchup", { timeout: 20_000 });
  const etiquette = carte.getByTestId("home-next-pill");
  await expect(etiquette).toHaveText("À publier · prévue hier");
  expect(await etiquette.evaluate((el) => getComputedStyle(el).textTransform)).toBe("uppercase");
  await expect(carte.getByRole("link", { name: "Publier maintenant" })).toHaveAttribute(
    "href",
    `/app/assignments/${late._id}#publier`,
  );
  await expect(carte.getByRole("link", { name: "Voir la fiche" })).toHaveAttribute(
    "href",
    `/app/assignments/${late._id}`,
  );

  // ── « Ta journée » : la mission du jour, puis « Ensuite » : demain, après-demain. ──
  const journee = page.getByTestId("home-day");
  await expect(journee.getByRole("heading", { name: "Ta journée" })).toBeVisible();
  const duJour = journee.getByTestId("home-today").getByRole("link");
  await expect(duJour).toHaveCount(1);
  await expect(duJour).toHaveAttribute("href", `/app/assignments/${today._id}`);
  await expect(duJour).toContainText("Aujourd'hui");
  await expect(duJour).toContainText("À tourner");
  const ensuite = journee.getByTestId("home-next");
  await expect(ensuite).toContainText("Ensuite");
  await expect(ensuite.getByRole("link")).toHaveCount(2);
  await expect(ensuite.getByRole("link").first()).toHaveAttribute(
    "href",
    `/app/assignments/${plus1._id}`,
  );
  // La carte n'est pas répétée en ligne.
  await expect(page.locator(`a[href="/app/assignments/${late._id}"]`)).toHaveCount(2);

  // ── À droite : le cycle, la semaine. ──
  const cycle = page.getByTestId("cycle-gains-card");
  const semaine = page.getByTestId("home-week");
  const boxCarte = (await carte.boundingBox())!;
  for (const bloc of [cycle, semaine]) {
    await expect(bloc).toBeVisible();
    expect((await bloc.boundingBox())!.x).toBeGreaterThan(boxCarte.x + boxCarte.width);
  }
  expect((await journee.boundingBox())!.x).toBe(boxCarte.x);
  await expect(page.getByTestId("dashboard-due")).toHaveCount(1);
  const jours = semaine.getByTestId("week-day");
  await expect(jours).toHaveCount(7);
  const etats = await jours.evaluateAll((els) => els.map((e) => e.getAttribute("data-state")));
  const iToday = etats.indexOf("today");
  expect(iToday).toBeGreaterThanOrEqual(0);
  expect(etats.filter((s) => s === "today")).toHaveLength(1);
  // Hier, dans la semaine (pas un lundi) : la mission n'est pas sortie.
  if (iToday > 0) expect(etats[iToday - 1]).toBe("missed");
  // Demain, dans la semaine (pas un dimanche) : une mission prévue.
  if (iToday < 6) expect(etats[iToday + 1]).toBe("planned");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/aujourdhui-desktop.png`, fullPage: true });

  // ── Téléphone : rien ne change, une colonne, ni semaine ni « Ensuite ». ──
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId("home-week")).toHaveCount(0);
  await expect(page.getByTestId("home-day")).toHaveCount(0);
  await expect(page.getByTestId("home-today").getByRole("heading", { name: "Aujourd'hui" })).toBeVisible();

  await ctx.close();
});
