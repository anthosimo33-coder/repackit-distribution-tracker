import { test, expect, adminPath } from "./fixtures/auth-fixture";
import { createE2eClient } from "./helpers/authed-client";
import { createCreatorSession } from "./helpers/creator-client";
import { availableTarget } from "./helpers/targets";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { config } from "dotenv";

config({ path: ".env.local" });

const rawUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!rawUrl) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const url: string = rawUrl;
const admin = createE2eClient(url);
const DAY = 86_400_000;

/**
 * DÉFIS — SCRIPTS AU CHOIX et HABILLAGE.
 *
 * Ce que ces cas verrouillent :
 *   - la mission porte le texte, le texte à incruster et l'id du script CHOISI,
 *     pas du premier ;
 *   - la limite par jour ferme un script aux AUTRES créateurs, jamais à celle
 *     qui l'a déjà pris ;
 *   - un script déjà pris se RETIRE (ses vidéos le gardent) au lieu de
 *     disparaître, et il sort de ce que voient les créateurs ;
 *   - un défi d'avant (un seul `script`) se convertit sans perdre son texte ;
 *   - les deux écrans : l'admin ajoute un script et pose l'habillage, le
 *     créateur choisit dans la liste et la mission suit son choix.
 */
async function makeChallenge(ts: number, tag: string) {
  const { pricingId } = await admin.mutation(api.pricing.createPricing, {
    name: `[E2E_TEST] Choix CPM ${tag} ${ts}`,
    montantFixe: 0,
    nbVideosCible: 1,
    tauxCPM: 2,
  });
  const { challengeId } = await admin.mutation(api.challenges.createChallenge, {
    name: `[E2E_TEST] Choix ${tag} ${ts}`,
    targetViews: 50_000,
    mode: "cumulative",
    reward: { type: "cash", amount: 200 },
    winnerRule: { kind: "all" },
    deadline: Date.now() + 10 * DAY,
    pricingId,
    script: `[E2E_TEST] ancien texte ${tag}`,
  });
  return challengeId;
}

async function creator(ts: number, tag: string) {
  const s = await createCreatorSession(url, {
    name: `[E2E_TEST] Choix ${tag} ${ts}`,
    email: `e2e-choix-${tag}-${ts}@repackit.test`,
    password: `choix-${tag}-12345`,
  });
  const target = await availableTarget({
    e2eClient: admin,
    creatorId: s.creatorId,
    platform: "TikTok",
    handle: `@choix${tag}${ts}`,
  });
  return { ...s, target };
}

async function mission(id: Id<"assignments">) {
  const rows = await admin.query(api.assignments.listAssignments, {});
  return rows.find((r) => r._id === id)!;
}

test.describe("Défis — scripts au choix", () => {
  test("le choix, la limite par jour, le retrait", async () => {
    test.setTimeout(180_000);
    const ts = Date.now();
    const a = await creator(ts, "a");
    const b = await creator(ts, "b");
    const challengeId = await makeChallenge(ts, "Regles");

    // Défi d'avant : un seul script, lu comme « s0 ».
    let detail = (await admin.query(api.challenges.getChallenge, { id: challengeId }))!;
    expect(detail.challenge.scripts.map((s) => s.id)).toEqual(["s0"]);

    // Ajouter convertit : s0 garde son texte, s1 arrive derrière.
    const { scriptId } = await admin.mutation(api.challengeScripts.addChallengeScript, {
      id: challengeId,
      name: "Je te crois",
      text: "[E2E_TEST] texte du script 2",
      overlayText: "Il m'a dit qu'il était au sport",
      modelVideo: { url: "https://www.tiktok.com/@x/video/1", views: 1200 },
    });
    expect(scriptId).toBe("s1");
    detail = (await admin.query(api.challenges.getChallenge, { id: challengeId }))!;
    expect(detail.challenge.scripts.map((s) => [s.id, s.text])).toEqual([
      ["s0", `[E2E_TEST] ancien texte Regles`],
      ["s1", "[E2E_TEST] texte du script 2"],
    ]);

    await admin.mutation(api.challenges.updateChallenge, {
      id: challengeId,
      scriptDailyLimit: 1,
    });
    await admin.mutation(api.challenges.setChallengeParticipants, {
      id: challengeId,
      creatorIds: [a.creatorId, b.creatorId],
    });
    await admin.mutation(api.challenges.openChallenge, { id: challengeId });

    // A prend le script 2 : la mission porte CE texte, son incrustation, son id
    // et sa vidéo à copier en premier.
    const { assignmentId } = await a.client.mutation(api.challengePortal.startChallengeVideo, {
      projectId: a.projectId,
      challengeId,
      targets: [a.target],
      scriptId: "s1",
    });
    const m = await mission(assignmentId);
    const script = await admin.query(api.assignments.getAssignmentScript, { id: assignmentId });
    expect(script?.assembledScript).toBe("[E2E_TEST] texte du script 2");
    const row = (await admin.query(api.challenges.getChallenge, { id: challengeId }))!.videos.find(
      (v) => v.assignmentId === assignmentId,
    );
    expect(row?.scriptId).toBe("s1");
    expect(m.overlayText).toBe("Il m'a dit qu'il était au sport");
    expect(m.modelVideos?.[0]?.url).toBe("https://www.tiktok.com/@x/video/1");

    // Limite 1 : B voit le script 2 complet et la mutation le lui refuse…
    const forB = await b.client.query(api.challengePortal.getMyChallenges, {
      projectId: b.projectId,
    });
    const cB = forB.find((c) => c._id === challengeId)!;
    expect(cB.scripts.map((s) => [s.id, s.fullToday])).toEqual([
      ["s0", false],
      ["s1", true],
    ]);
    await expect(
      b.client.mutation(api.challengePortal.startChallengeVideo, {
        projectId: b.projectId,
        challengeId,
        targets: [b.target],
        scriptId: "s1",
      }),
    ).rejects.toThrow(/CHALLENGE_SCRIPT_FULL_TODAY/);
    // …mais A, déjà comptée dessus, peut en refaire une.
    await a.client.mutation(api.challengePortal.startChallengeVideo, {
      projectId: a.projectId,
      challengeId,
      targets: [a.target],
      scriptId: "s1",
    });

    // Retirer un script déjà pris : il reste (retiré), il sort du choix.
    const { withdrawn } = await admin.mutation(api.challengeScripts.removeChallengeScript, {
      id: challengeId,
      scriptId: "s1",
    });
    expect(withdrawn).toBe(true);
    detail = (await admin.query(api.challenges.getChallenge, { id: challengeId }))!;
    const s1 = detail.challenge.scripts.find((s) => s.id === "s1")!;
    expect(s1.withdrawnAt).not.toBeNull();
    expect(s1.videoCount).toBe(2);
    const forA = await a.client.query(api.challengePortal.getMyChallenges, {
      projectId: a.projectId,
    });
    expect(forA.find((c) => c._id === challengeId)!.scripts.map((s) => s.id)).toEqual(["s0"]);
    await expect(
      a.client.mutation(api.challengePortal.startChallengeVideo, {
        projectId: a.projectId,
        challengeId,
        targets: [a.target],
        scriptId: "s1",
      }),
    ).rejects.toThrow(/CHALLENGE_SCRIPT_NOT_FOUND/);

    // Jamais utilisé : supprimé pour de bon.
    const { scriptId: s2 } = await admin.mutation(api.challengeScripts.addChallengeScript, {
      id: challengeId,
      name: "Jamais pris",
      text: "[E2E_TEST] jamais pris",
    });
    const gone = await admin.mutation(api.challengeScripts.removeChallengeScript, {
      id: challengeId,
      scriptId: s2,
    });
    expect(gone.withdrawn).toBe(false);
    detail = (await admin.query(api.challenges.getChallenge, { id: challengeId }))!;
    expect(detail.challenge.scripts.map((s) => s.id)).toEqual(["s0", "s1"]);
  });

  test("admin : ajouter un script et poser l'habillage de Noël", async ({ page }) => {
    test.setTimeout(120_000);
    const ts = Date.now();
    const challengeId = await makeChallenge(ts, "Admin");

    await page.goto(adminPath(`/defis/${challengeId}`));
    const rows = page.getByTestId("challenge-script-row");
    await expect(rows).toHaveCount(1, { timeout: 30_000 });

    await page.getByTestId("challenge-script-add").click();
    await page.getByTestId("challenge-script-write").click();
    await page.getByLabel("Nom vu par les créateurs").fill("Cœur brisé");
    await page.getByLabel("Texte à incruster").fill("POV : tu vérifies");
    await page.getByLabel("Script", { exact: true }).fill("[E2E_TEST] écrit à la main");
    await page.getByTestId("challenge-script-save").click();
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(1)).toContainText("Cœur brisé");
    await expect(rows.nth(1)).toContainText("POV : tu vérifies");

    // Habillage : absent, puis posé.
    const hero = page.locator("article[data-theme='noel']");
    await expect(hero).toHaveCount(0);
    await page.getByTestId("challenge-theme-noel").click();
    await expect(hero).toHaveCount(1);
    const detail = (await admin.query(api.challenges.getChallenge, { id: challengeId }))!;
    expect(detail.challenge.theme).toBe("noel");
  });

  test("créateur : choisir le 2e script dans la liste", async ({ browser }) => {
    test.setTimeout(180_000);
    const ts = Date.now();
    const email = `e2e-choix-ui-${ts}@repackit.test`;
    const { creatorId, token } = await admin.mutation(api.creators.inviteCreator, {
      name: `Choix ${ts}`,
      email,
    });
    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const page = await ctx.newPage();
    await page.goto(`/join/${token}`);
    await page.getByLabel("Mot de passe").fill(`choix-ui-12345`);
    await page.getByRole("button", { name: /activer mon compte/i }).click();
    await page.waitForURL("**/app", { timeout: 30_000 });
    await availableTarget({
      e2eClient: admin,
      creatorId,
      platform: "TikTok",
      handle: `@choixui${ts}`,
    });

    const challengeId = await makeChallenge(ts, "Ui");
    await admin.mutation(api.challengeScripts.addChallengeScript, {
      id: challengeId,
      name: "Le deuxième",
      text: "[E2E_TEST] le texte du deuxième",
      overlayText: "Incrustation du deuxième",
    });
    await admin.mutation(api.challenges.updateChallenge, { id: challengeId, theme: "noel" });
    await admin.mutation(api.challenges.setChallengeParticipants, {
      id: challengeId,
      creatorIds: [creatorId],
    });
    await admin.mutation(api.challenges.openChallenge, { id: challengeId });

    await page.reload();
    const card = page.getByTestId("challenge-card");
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card).toHaveAttribute("data-theme", "noel");
    await expect(page.getByTestId("challenge-scripts-count")).toContainText("2");

    await page.getByTestId("challenge-submit").click();
    const picker = page.getByTestId("challenge-script-picker");
    await expect(picker).toBeVisible();
    const options = picker.getByTestId("challenge-script-option");
    await expect(options).toHaveCount(2);
    await options.nth(1).click();
    await expect(picker.getByTestId("challenge-script-title")).toHaveText("Le deuxième");
    await expect(picker).toContainText("Incrustation du deuxième");
    await picker.getByTestId("challenge-script-take").click();
    await expect(picker).toHaveCount(0, { timeout: 15_000 });

    const detail = (await admin.query(api.challenges.getChallenge, { id: challengeId }))!;
    expect(detail.videos).toHaveLength(1);
    expect(detail.videos[0].scriptId).toBe("s1");
    await ctx.close();
  });
});
