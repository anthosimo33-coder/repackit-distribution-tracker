import { test, expect } from "./fixtures/auth-fixture";
import { createE2eClient } from "./helpers/authed-client";
import { availableTarget } from "./helpers/targets";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { config } from "dotenv";
import { createFormatWithRate } from "./helpers/formats";

config({ path: ".env.local" });

const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!convexUrl) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const admin = createE2eClient(convexUrl);

/**
 * P7 — boucle créateur complète (UI) : assignment en retard visible au
 * dashboard → fiche brief (FormatBriefPreview + vidéo + calculateur) →
 * « J'ai tourné — envoyer ma vidéo » → la galerie, l'envoi, la mission
 * commencée au passage → « soumise » des deux côtés (axe 4 : un geste).
 */
test.describe("Portail créateur — boucle assignment", () => {
  test("dashboard → brief → envoyer ma vidéo en un geste", async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const ts = Date.now();

    // Admin : format (brief + hook + vidéo YouTube + grille) puis invitation.
    const formatName = `[E2E_TEST] BoucleFmt ${ts}`;
    const fid = (await createFormatWithRate(admin, {
      name: formatName,
      type: "short",
      brief: `Brief E2E ${ts}`,
      hooks: [`Hook E2E ${ts}`],
      exampleVideos: [
        {
          kind: "url",
          url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
          platform: "youtube",
          title: "Exemple",
        },
      ],
      rateModel: { basePerPost: 50, viewBonusPer1k: 2 },
    })) as Id<"formats">;

    const email = `e2e-creator-boucle-${ts}@repackit.test`;
    const { creatorId, token } = await admin.mutation(
      api.creators.inviteCreator,
      { name: `[E2E_TEST] BoucleCrea ${ts}`, email },
    );

    // Onboarding créateur en navigation privée (devient assignable : userId +
    // status onboarding — l'assignation se fait APRÈS le join).
    const ctx = await browser.newContext({
      storageState: { cookies: [], origins: [] },
    });
    const page = await ctx.newPage();
    await page.goto(`/join/${token}`);
    await page.getByLabel("Mot de passe").fill("creator-boucle-12345");
    await page.getByRole("button", { name: /activer mon compte/i }).click();
    await page.waitForURL("**/app", { timeout: 20_000 });

    // Assignment EN RETARD (dueDate passée) une fois le créateur onboardé.
    const target = await availableTarget({
      e2eClient: admin,
      creatorId: creatorId as Id<"creators">,
      platform: "TikTok",
      handle: `@e2eboucle${ts}`,
    });
    await admin.mutation(api.assignments.assignFormat, {
      formatId: fid,
      creatorId: creatorId as Id<"creators">,
      targets: [target],
      postsPerCreator: 1,
      dueDate: ts - 2 * 86_400_000,
    });

    // Accueil (axe 3) : l'assignment est LA carte, à tourner, avec son échéance.
    await expect(page.getByText(`${formatName}`)).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByTestId("home-next-pill")).toContainText("À tourner");

    // Ouvre la fiche brief.
    await page.getByText(`${formatName}`).first().click();
    await page.waitForURL(/\/app\/assignments\/[a-z0-9]+$/i, { timeout: 10_000 });

    // Brief rendu (FormatBriefPreview) : texte + hook + section vidéos exemples
    // (lisible in-app côté créateur) + calc.
    await expect(page.getByText(`Brief E2E ${ts}`)).toBeVisible();
    await expect(page.getByText(`Hook E2E ${ts}`)).toBeVisible();
    await expect(page.getByText("Vidéos exemples")).toBeVisible();
    await expect(page.getByTestId("youtube-embed")).toBeVisible();
    // Calculateur : 10k vues × (50 base + 2$/1k) = 70 $ par défaut.
    await expect(page.getByTestId("earnings-total")).toContainText("70");

    // UN bouton : la galerie s'ouvre, la vidéo part dès qu'elle est choisie, la
    // mission « à faire » est commencée au passage. Plus de « Je commence ».
    await expect(page.getByRole("button", { name: /je commence/i })).toHaveCount(0);
    const send = page.getByTestId("send-video");
    await expect(send).toHaveText("J'ai tourné — envoyer ma vidéo");
    const chooser = page.waitForEvent("filechooser");
    await send.click();
    await (await chooser).setFiles("e2e/fixtures/video-7s4.mp4");
    await expect(page.getByText("Vidéo envoyée — en attente de validation").first()).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByTestId("send-video")).toHaveCount(0);

    // Côté admin : la vidéo est soumise.
    const list = await admin.query(api.assignments.listAssignments, {});
    const mine = list.filter((a) => a.formatId === fid);
    expect(mine.length).toBe(1);
    expect(mine[0].status).toBe("video_submitted");

    await ctx.close();
  });
});
