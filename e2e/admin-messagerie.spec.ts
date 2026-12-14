import { test, expect, adminPath } from "./fixtures/auth-fixture";
import { createE2eClient } from "./helpers/authed-client";
import { createCreatorSession } from "./helpers/creator-client";
import { availableTarget } from "./helpers/targets";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import type { Page } from "@playwright/test";
import { config } from "dotenv";

config({ path: ".env.local" });

const envUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!envUrl) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const url: string = envUrl;
const admin = createE2eClient(url);
const DAY = 86_400_000;

/**
 * LA MESSAGERIE DE L'ADMIN (maquette validée le 14/12/2026).
 *
 * Le bouton en bas à droite de l'admin compte les fils qui attendent une
 * réponse ; un message qui arrive s'annonce au-dessus du bouton ; la
 * conversation s'ouvre et l'équipe y répond. La réponse arrive sur la mission
 * du créateur, et le fil quitte « À répondre » pour « Tous les fils ».
 */

const QUESTION = "Je peux tourner celle-ci en extérieur, ou il faut rester chez moi ?";
const RELANCE = "Et je la poste à quelle heure, du coup ?";
const REPONSE = "Dehors c'est parfait. Poste-la vers 19 h.";

async function compteDuBouton(page: Page): Promise<number> {
  const badge = page.getByTestId("messagerie-compte");
  return (await badge.count()) === 0 ? 0 : Number(await badge.textContent());
}

test.describe("Messagerie de l'admin", () => {
  test("compteur, aperçu, conversation, réponse, et le fil passe dans « Tous les fils »", async ({ page }) => {
    test.setTimeout(180_000);
    const ts = Date.now();
    const nom = `[E2E_TEST] Léa Messagerie ${ts}`;
    const lea = await createCreatorSession(url, {
      name: nom,
      email: `e2e-messagerie-${ts}@repackit.test`,
      password: "messagerie-12345",
    });
    const campaignId = await admin.mutation(api.scripts.createCampaign, { name: `[E2E_TEST] Messagerie ${ts}` });
    for (const [kind, label, content] of [
      ["hook", "Hook", `Il a liké sa photo à 3 h du matin ${ts}`],
      ["flux", "Flux", "Tu tapes son pseudo dans l'app, et tu vois les derniers comptes suivis."],
      ["cta", "CTA", "Le lien est dans ma bio."],
    ] as const) {
      await admin.mutation(api.scripts.createBrick, { campaignId, kind, label, content });
    }
    const { pricingId } = await admin.mutation(api.pricing.createPricing, {
      name: `[E2E_TEST] Messagerie ${ts}`,
      montantFixe: 150,
      nbVideosCible: 30,
      tauxCPM: 0,
    });
    const target = await availableTarget({ e2eClient: admin, creatorId: lea.creatorId, platform: "TikTok", handle: `@lea.messagerie_${ts}` });
    await admin.mutation(api.scripts.assignScriptCampaign, {
      campaignId,
      creatorId: lea.creatorId,
      targets: [target],
      videosPerCreator: 1,
      dueDate: ts + 7 * DAY,
      pricingId,
    });
    const mission = (await admin.query(api.assignments.listAssignments, {})).find((x) => x.creatorId === lea.creatorId)!;
    const id = mission._id as Id<"assignments">;
    const ecrire = (text: string) =>
      lea.client.mutation(api.missionThread.sendMyMissionMessage, { projectId: lea.projectId, id, text });

    // Le créateur écrit AVANT que l'admin n'ouvre la page : pas d'aperçu au
    // chargement, mais le fil compte dans le bouton.
    await ecrire(QUESTION);
    await page.goto(adminPath("/createurs"));
    const bouton = page.getByTestId("messagerie-bouton");
    await expect(bouton).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("messagerie-compte")).toBeVisible();
    const avant = await compteDuBouton(page);
    expect(avant).toBeGreaterThanOrEqual(1);
    await expect(bouton).toHaveAttribute("data-attente", "true");
    await expect(page.getByTestId("messagerie-apercu")).toHaveCount(0);

    // Un message qui ARRIVE s'annonce au-dessus du bouton. Même fil : le
    // compteur ne bouge pas.
    await ecrire(RELANCE);
    const apercu = page.getByTestId("messagerie-apercu");
    await expect(apercu).toBeVisible({ timeout: 15_000 });
    await expect(apercu).toContainText(nom);
    await expect(apercu).toContainText(RELANCE);
    expect(await compteDuBouton(page)).toBe(avant);

    // L'aperçu ouvre la conversation : les deux messages, et l'attente dite.
    await apercu.click();
    const fil = page.getByTestId("messagerie-conversation");
    await expect(fil.getByTestId("messagerie-createur")).toHaveText([QUESTION, RELANCE]);
    await expect(fil.getByTestId("messagerie-attente")).toBeVisible();
    await expect(page.getByTestId("messagerie-panneau")).toContainText(`Il a liké sa photo à 3 h du matin ${ts}`);

    // On répond : Entrée envoie, la bulle reste, l'attente disparaît.
    const saisie = page.getByTestId("messagerie-saisie");
    await expect(saisie).toHaveAttribute("placeholder", /^Réponds à /);
    await expect(page.getByTestId("messagerie-envoyer")).toBeDisabled();
    await saisie.fill(REPONSE);
    await saisie.press("Enter");
    await expect(fil.getByTestId("messagerie-equipe")).toHaveText([REPONSE]);
    await expect(fil.getByTestId("messagerie-attente")).toHaveCount(0);
    await expect(saisie).toHaveValue("");

    // La réponse est sur la mission du créateur, signée de l'équipe.
    const vu = await lea.client.query(api.missionThread.getMyMissionThread, { projectId: lea.projectId, id });
    expect(vu!.messages.map((m) => [m.from, m.text])).toEqual([
      ["creator", QUESTION],
      ["creator", RELANCE],
      ["team", REPONSE],
    ]);

    // Retour à la liste : le fil a quitté « À répondre »…
    await page.getByTestId("messagerie-retour").click();
    const lignes = page.getByTestId("messagerie-fil");
    await expect(page.getByTestId("messagerie-onglet-attente")).toHaveAttribute("aria-selected", "true");
    await expect(lignes.filter({ hasText: nom })).toHaveCount(0);
    // … pour « Tous les fils », où il dit qui a répondu en dernier.
    await page.getByTestId("messagerie-onglet-tous").click();
    const ligne = lignes.filter({ hasText: nom });
    await expect(ligne).toHaveAttribute("data-attente", "false");
    await expect(ligne).toContainText(`Toi : ${REPONSE}`);

    // Fermée, la messagerie compte un fil de moins.
    await bouton.click();
    await expect(page.getByTestId("messagerie-panneau")).toHaveCount(0);
    await expect.poll(() => compteDuBouton(page)).toBe(avant - 1);
  });
});
