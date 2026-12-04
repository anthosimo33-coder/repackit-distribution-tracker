import { test, expect } from "./fixtures/auth-fixture";
import { createE2eClient, E2E_SECRET } from "./helpers/authed-client";
import { availableTarget } from "./helpers/targets";
import { api } from "../convex/_generated/api";
import { config } from "dotenv";
import { createFormatWithRate } from "./helpers/formats";

config({ path: ".env.local" });

const url = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!url) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const admin = createE2eClient(url);

const DAY = 86_400_000;

/**
 * Accueil créatrice (/app) : UNE carte, scopée au PROJET COURANT.
 *  - sur e2e-test : 2 à produire + 1 à publier + 1 à refaire (feedback), sans
 *    jour prévu → la carte prend la vidéo refusée, avec son retour, et mène à
 *    sa fiche ; rien n'est prévu aujourd'hui, donc pas de lignes du jour ;
 *  - SCOPE PROJET : on rattache le créateur à un 2ᵉ projet VIDE → en switchant
 *    dessus, « tout à jour » s'affiche, aucune fuite ; retour sur e2e-test → la
 *    carte revient.
 */
test.describe("Créateur — dashboard orienté action (scopé projet)", () => {
  test("une carte + retour de l'équipe + scope projet courant + tout à jour", async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const ts = Date.now();
    const name = `[E2E_TEST] Dash ${ts}`;
    const email = `e2e-creator-dash-${ts}@repackit.test`;
    const password = "creator-dash-12345";
    const slugB = `e2e-dash-${ts}`;
    const nameB = `E2E Dash Projet ${ts}`;

    // ── Invite + finalisation (contexte créateur authentifié sur /app). ──
    const { creatorId, token } = await admin.mutation(
      api.creators.inviteCreator,
      { name, email },
    );
    const ctx = await browser.newContext({
      storageState: { cookies: [], origins: [] },
    });
    const cpage = await ctx.newPage();
    await cpage.goto(`/join/${token}`);
    await cpage.getByLabel("Mot de passe").fill(password);
    await cpage.getByRole("button", { name: /activer mon compte/i }).click();
    await cpage.waitForURL("**/app", { timeout: 20_000 });

    // ── Seed e2e-test : 4 assignments → 2 todo, 1 to_publish, 1 video_rejected. ──
    const formatId = await createFormatWithRate(admin, {
      name: `[E2E_TEST] Format Dash ${ts}`,
      type: "short",
      rateModel: { basePerPost: 10 },
    });
    const target = await availableTarget({
      e2eClient: admin,
      creatorId,
      platform: "TikTok",
      handle: `@e2edash${ts}`,
    });
    await admin.mutation(api.assignments.assignFormat, {
      formatId,
      creatorId,
      targets: [target],
      postsPerCreator: 4,
      dueDate: ts + 5 * DAY,
    });
    const mine = (await admin.query(api.assignments.listAssignments, {})).filter(
      (a) => a.formatId === formatId && a.creatorId === creatorId,
    );
    expect(mine.length).toBe(4);
    await admin.mutation(api.assignments.e2eSetAssignmentStatus, {
      secret: E2E_SECRET,
      id: mine[0]._id,
      status: "to_publish",
    });
    await admin.mutation(api.assignments.e2eSetAssignmentStatus, {
      secret: E2E_SECRET,
      id: mine[1]._id,
      status: "video_rejected",
      videoReviewFeedback: `Refais le hook ${ts}`,
    });

    // ── Accueil e2e-test : UNE carte, le retour de l'équipe, la navigation. ──
    // La vidéo refusée est LA prochaine action (elle bloque sa mission) : la
    // carte l'annonce, avec le retour à corriger. Aucune mission n'est prévue
    // aujourd'hui : pas de lignes « Aujourd'hui », et les compteurs de l'ancien
    // accueil ne reviennent pas.
    await cpage.goto("/app");
    const carte = cpage.getByTestId("home-next-action");
    await expect(carte).toHaveAttribute("data-kind", "redo", { timeout: 15_000 });
    await expect(carte.getByTestId("home-next-pill")).toHaveText("À refaire");
    await expect(carte).toContainText(`Refais le hook ${ts}`);
    await expect(carte.getByRole("heading")).toHaveText(`[E2E_TEST] Format Dash ${ts}`);
    await expect(cpage.getByTestId("home-today")).toHaveCount(0);
    await expect(cpage.getByTestId("produce-count")).toHaveCount(0);
    await expect(cpage.getByTestId("dashboard-due")).toBeVisible();
    // Le bouton de la carte mène au détail de la mission refusée.
    await carte.getByRole("link", { name: "Voir le retour" }).click();
    await expect(cpage).toHaveURL(`/app/assignments/${mine[1]._id}`, { timeout: 10_000 });

    // ── Rattachement à un 2ᵉ projet VIDE. ──
    const { projectId: projectBId } = await admin.mutation(
      api.projects.e2eEnsureProjectBySlug,
      { secret: E2E_SECRET, slug: slugB, name: nameB },
    );
    await admin.mutation(api.creators.e2eAddCreatorToProject, {
      secret: E2E_SECRET,
      email,
      projectId: projectBId,
    });

    // ── Switch sur le projet B (vide) → ses premiers pas (axe 8) : sa fiche de
    //    ce projet est neuve, aucune mission, rien de la carte. ──
    await cpage.goto("/app");
    await cpage.getByRole("button", { name: "Changer de projet" }).click();
    await cpage.getByRole("menuitem", { name: nameB }).click();
    await cpage.waitForURL("**/app", { timeout: 10_000 });
    await expect(cpage.getByTestId("welcome-list")).toBeVisible({ timeout: 15_000 });
    await expect(cpage.getByTestId("home-next-action")).toHaveCount(0);
    await expect(cpage.getByTestId("home-today")).toHaveCount(0);

    // ── Retour sur e2e-test → la carte revient (scope projet). ──
    await cpage.getByRole("button", { name: "Changer de projet" }).click();
    await cpage.getByRole("menuitem", { name: "E2E Test" }).click();
    await cpage.waitForURL("**/app", { timeout: 10_000 });
    await expect(cpage.getByTestId("home-next-action")).toHaveAttribute("data-kind", "redo", {
      timeout: 15_000,
    });

    await ctx.close();

    // ── Cleanup. ──
    await admin.mutation(api.assignments.cleanupTestAssignments, {
      secret: E2E_SECRET,
    });
    await admin.mutation(api.creators.cleanupTestCreators, {
      secret: E2E_SECRET,
    });
    await admin.mutation(api.projects.e2eDeleteProject, {
      secret: E2E_SECRET,
      slug: slugB,
    });
  });
});
