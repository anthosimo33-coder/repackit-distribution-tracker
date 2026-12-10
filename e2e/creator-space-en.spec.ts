import { test, expect } from "./fixtures/auth-fixture";
import { createE2eClient, E2E_SECRET } from "./helpers/authed-client";
import { minuitParis } from "./helpers/paris-day";
import { availableTarget } from "./helpers/targets";
import { createFormatWithRate } from "./helpers/formats";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { config } from "dotenv";

config({ path: ".env.local" });

const url = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!url) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const admin = createE2eClient(url);
const DAY = 86_400_000;

/**
 * ESPACE CRÉATRICE EN ANGLAIS — les libellés que la garde statique ne voyait pas.
 *
 * Le 2026-09-14, un balayage de l'espace d'une créatrice anglophone a trouvé du
 * français sur des écrans que `check-i18n` déclarait extraits : le bouton
 * « Je commence », l'écran Fichiers entier, « entre 21h et 23h », un calendrier
 * « septembre 2026 / Lun Mar Mer » (retiré de l'accueil depuis ; c'est la carte
 * du jour qui porte désormais l'heure du créneau). (« Published il y a 3 jours » est tenu par
 * `lib/video-tracking.test.ts` : l'écran Vidéos n'est pas ouvert sur le projet e2e.)
 *
 * Chaque absence de français est appariée à la PRÉSENCE du libellé anglais qui
 * le remplace : une page vide ou démontée passerait sinon toutes les absences.
 */
test("une créatrice anglophone lit son espace en anglais, heures comprises", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const ts = Date.now();
  const formatName = `[E2E_TEST] EnSpace Fmt ${ts}`;
  const email = `e2e-creator-enspace-${ts}@repackit.test`;
  const password = "enspace-12345";

  const { creatorId, token } = await admin.mutation(api.creators.inviteCreator, {
    name: `[E2E_TEST] EnSpace ${ts}`,
    email,
    locale: "en",
  });

  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await ctx.newPage();
  await page.goto(`/join/${token}`);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: /activate my account/i }).click();
  await page.waitForURL("**/app", { timeout: 30_000 });

  const fid = (await createFormatWithRate(admin, {
    name: formatName,
    type: "short",
    rateModel: { basePerPost: 40 },
  })) as Id<"formats">;
  const target = await availableTarget({
    e2eClient: admin,
    creatorId: creatorId as Id<"creators">,
    platform: "TikTok",
    handle: `@e2eenspace${ts}`,
  });
  await admin.mutation(api.assignments.assignFormat, {
    formatId: fid,
    creatorId: creatorId as Id<"creators">,
    targets: [target],
    postsPerCreator: 2,
    dueDate: ts + 7 * DAY,
  });
  const [planned, toPost] = (await admin.query(api.assignments.listAssignments, {})).filter(
    (a) => a.formatId === fid && a.creatorId === creatorId,
  );

  // ── Deux missions prévues aujourd'hui, de 21h30 à 23h : une à tourner, une à
  //    publier (la carte de l'accueil) ───────────────────────────────────────────
  const postDate = minuitParis();
  for (const m of [planned, toPost]) {
    await admin.mutation(api.assignments.setAssignmentPostDate, { id: m._id, postDate });
    await admin.mutation(api.assignments.setAssignmentPostWindow, {
      id: m._id,
      postWindow: { startMin: 21 * 60 + 30, endMin: 23 * 60 },
    });
  }
  await admin.mutation(api.assignments.e2eSetAssignmentStatus, {
    secret: E2E_SECRET,
    id: toPost._id,
    status: "to_publish",
  });

  // ── Horloge du navigateur : jamais après 21 h (Paris) ce jour-là ────────────
  // L'accueil juge « en retard » avec l'heure du NAVIGATEUR (`Date.now()` au
  // montage). Joué entre 23 h et minuit à Paris, le créneau 21h30–23h était
  // passé : la carte montrait « To shoot · due today » et la spec rougissait en
  // CI chaque soir, quelle que soit la PR (vu le 10/12 sur #602). On fige donc
  // l'horloge du navigateur à 21 h ce jour-là au plus tard. Jamais EN AVANCE sur
  // le temps réel (Math.min) : avec un navigateur en avance, le jeton de session
  // pourrait déjà paraître expiré.
  await page.clock.setFixedTime(Math.min(Date.now(), postDate + 21 * 3_600_000));

  // ── Accueil : l'étape, le jour et l'heure du créneau, en anglais ────────────
  await page.goto("/app");
  const pill = page.getByTestId("home-next-pill");
  await expect(pill).toHaveText("To publish · before 11pm", { timeout: 30_000 });
  await expect(pill).not.toHaveText(/avant|23h/);
  // Ordinateur (axe 7) : « Your day », les lignes du jour dedans.
  await expect(page.getByTestId("home-day").getByRole("heading", { name: "Your day" })).toBeVisible();
  const day = page.getByTestId("home-today");
  await expect(day).toContainText("To shoot");
  await expect(page.getByText("Aujourd'hui", { exact: true })).toHaveCount(0);
  await expect(page.getByText("À tourner")).toHaveCount(0);

  // ── Fiche mission : le bouton d'envoi ───────────────────────────────────────
  await page.goto(`/app/assignments/${planned._id}`);
  await expect(page.getByTestId("send-video")).toHaveText("I've shot it — send my video", {
    timeout: 30_000,
  });
  await expect(page.getByText("J'ai tourné")).toHaveCount(0);

  // ── Fichiers (dépôt FERMÉ) : l'écran répond en anglais ──────────────────────
  // Le portail suit désormais l'interrupteur du projet, plus le slug : d'autres
  // specs l'allument sur e2e-test sans l'éteindre, donc on le pose ici.
  await admin.mutation(api.projects.setTalentSettings, { fileDropEnabled: false });
  await page.goto("/app/fichiers");
  await expect(page.getByText("File upload isn't available for this project.")).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByText("Dépôt de contenu")).toHaveCount(0);

  await ctx.close();
});
