import { test, expect } from "./fixtures/auth-fixture";
import { createE2eClient, E2E_PROJECT_SLUG } from "./helpers/authed-client";
import { createCreatorSession } from "./helpers/creator-client";
import { availableTarget } from "./helpers/targets";
import { api } from "../convex/_generated/api";
import { config } from "dotenv";

config({ path: ".env.local" });

const url = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!url) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const admin = createE2eClient(url);

const DAY = 86_400_000;

/**
 * « Assigner cette campagne » à plusieurs créateurs, sans toucher aux
 * plateformes. Seul TikTok était coché : chaque mission partait sans son reel
 * Instagram, et rien à l'écran ne le disait.
 *
 * La vérification est SERVEUR (les `targets` des missions) : une case cochée ne
 * prouve pas que le compte est parti avec la mission.
 */
test("assignation en masse : TikTok et Instagram cochés d'office, chaque créateur sur ses comptes", async ({ page }) => {
  test.setTimeout(150_000);
  const ts = Date.now();
  const createur = async (cle: string) => {
    const name = `[E2E_TEST] Masse ${cle} ${ts}`;
    const { creatorId } = await createCreatorSession(url, {
      name,
      email: `e2e-creator-masse-${cle}-${ts}@repackit.test`,
      password: "masse-12345",
    });
    const compte = async (platform: "TikTok" | "Instagram", prefixe: string) => {
      const handle = `@${prefixe}.masse${cle}${ts}`;
      await availableTarget({ e2eClient: admin, creatorId, platform, handle });
      return { platform, handle };
    };
    return { name, creatorId, compte };
  };
  const deux = await createur("deux");
  const seul = await createur("seul");
  // Instagram d'abord, à la création comme dans l'alphabet : l'ordre des cibles
  // vient des plateformes, pas des comptes.
  const deuxIG = await deux.compte("Instagram", "a");
  const deuxTT = await deux.compte("TikTok", "z");
  const seulTT = await seul.compte("TikTok", "z");

  const campaignId = await admin.mutation(api.scripts.createCampaign, { name: `[E2E_TEST] Masse ${ts}` });
  for (const kind of ["hook", "flux", "cta"] as const) {
    await admin.mutation(api.scripts.createBrick, { campaignId, kind, label: kind, content: `Texte ${kind} ${ts}` });
  }
  const bareme = `[E2E_TEST] PricingMasse ${ts}`;
  await admin.mutation(api.pricing.createPricing, { name: bareme, montantFixe: 100, nbVideosCible: 10, tauxCPM: 2 });

  await page.goto(`/admin/${E2E_PROJECT_SLUG}/scripts/${campaignId}`);
  await page.getByRole("button", { name: "Assigner cette campagne" }).click();
  const dialog = page.getByRole("dialog").first();
  await dialog.getByRole("radio", { name: "Plusieurs créateurs" }).click();

  // Ce que le manager trouve en arrivant. Le nom d'une case est suivi du texte
  // de son étiquette (« TikTok TikTok ») : on lit son début.
  const plateforme = (pf: string) => dialog.getByRole("checkbox", { name: new RegExp(`^${pf}`) });
  for (const pf of ["TikTok", "Instagram"]) {
    await expect(plateforme(pf)).toBeChecked();
  }
  for (const pf of ["YouTube", "Facebook", "Snapchat"]) {
    await expect(plateforme(pf)).not.toBeChecked();
  }

  for (const c of [deux, seul]) await dialog.getByRole("checkbox", { name: `Sélectionner ${c.name}` }).click();
  await dialog.locator("#videos").fill("1");
  const slot = dialog.getByRole("button", { name: "Vidéo 1 à placer" });
  if ((await slot.getAttribute("aria-pressed")) !== "true") await slot.click();
  const jour = new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(
    new Date(ts + 3 * DAY),
  );
  const cellule = dialog.locator(`[aria-label="${jour}"]`);
  if ((await cellule.count()) === 0) await dialog.getByRole("button", { name: "Mois suivant" }).click();
  await cellule.first().click();
  await dialog.getByRole("combobox", { name: "Pricing" }).click();
  await page.getByRole("option", { name: new RegExp(`PricingMasse ${ts}`) }).click();
  await dialog.getByTestId("bulk-assign").click();
  await page.getByTestId("bulk-assign-confirm").click();

  const ciblesDe = async (creatorId: string) =>
    (await admin.query(api.assignments.listAssignments, {}))
      .filter((m) => m.scriptCombo?.campaignId === campaignId && m.creatorId === creatorId)
      .map((m) => (m.targets ?? []).map((c) => ({ platform: c.platform, handle: c.accountHandle })));
  await expect.poll(() => ciblesDe(deux.creatorId), { timeout: 20_000 }).toEqual([[deuxTT, deuxIG]]);
  // Sans compte Instagram, la mission part quand même, sur TikTok seul.
  await expect.poll(() => ciblesDe(seul.creatorId), { timeout: 20_000 }).toEqual([[seulTT]]);
});
