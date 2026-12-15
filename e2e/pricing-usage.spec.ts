import { test, expect } from "./fixtures/auth-fixture";
import { adminPath, createE2eClient, E2E_SECRET } from "./helpers/authed-client";
import { createCreatorSession } from "./helpers/creator-client";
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
 * ÉCRAN BARÈMES — QUI UTILISE QUEL BARÈME.
 *
 * Trois barèmes, un par état d'usage :
 *   - « en service » : une mission à venir pour Alix, et posé sur la fiche de
 *     Bérénice, qui n'a aucune mission dessus (pastille en pointillés) ;
 *   - « dormant » : une seule mission, payée il y a 60 jours, par Côme, qui n'a
 *     pas ce barème sur sa fiche (« Plus personne », mais on dit qui était là) ;
 *   - « jamais servi » : aucune mission.
 * Puis la recherche par nom de CRÉATEUR, et la vue « Par créateur » avec le
 * tarif en clair à côté du nom.
 */
test("onglets d'usage, pastilles des créateurs, recherche par créateur, vue Par créateur", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const ts = Date.now();
  const nom = (s: string) => `[E2E_TEST] ${s} ${ts}`;

  const { pricingId: enService } = await admin.mutation(api.pricing.createPricing, {
    name: nom("Usage service"),
    montantFixe: 300,
    nbVideosCible: 30,
    tauxCPM: 0,
    videoBonus: { tiers: [{ seuilVues: 10_000, montant: 10 }], cumulative: false },
  });
  const { pricingId: dormant } = await admin.mutation(api.pricing.createPricing, {
    name: nom("Usage dormant"),
    montantFixe: 200,
    nbVideosCible: 30,
    tauxCPM: 1,
  });
  await admin.mutation(api.pricing.createPricing, {
    name: nom("Usage jamais"),
    montantFixe: 0,
    nbVideosCible: 1,
    tauxCPM: 1.5,
  });

  const createur = (prenom: string) =>
    createCreatorSession(url, {
      name: `[E2E_TEST] ${prenom} ${ts}`,
      email: `e2e-usage-${prenom.toLowerCase()}-${ts}@repackit.test`,
      password: `creator-usage-${prenom.toLowerCase()}-12345`,
    });
  const alix = await createur("Alix");
  const berenice = await createur("Berenice");
  const come = await createur("Come");
  await admin.mutation(api.pricing.setPricingCreators, {
    pricingId: enService,
    creatorIds: [alix.creatorId, berenice.creatorId],
  });

  const formatId = await createFormatWithRate(admin, {
    name: `[E2E_TEST] Format usage ${ts}`,
    type: "short",
    rateModel: { basePerPost: 0 },
  });
  async function mission(
    creatorId: Id<"creators">,
    pricingId: Id<"pricings">,
    dueDate: number,
    handle: string,
  ): Promise<Id<"assignments">> {
    const target = await availableTarget({ e2eClient: admin, creatorId, platform: "TikTok", handle });
    await admin.mutation(api.assignments.assignFormat, {
      formatId,
      creatorId,
      targets: [target],
      postsPerCreator: 1,
      dueDate,
      pricingId,
    });
    return (await admin.query(api.assignments.listAssignments, {})).find(
      (a) => a.formatId === formatId && a.creatorId === creatorId,
    )!._id;
  }
  await mission(alix.creatorId, enService, ts + 5 * DAY, `@e2eusagealix${ts}`);
  const ancienne = await mission(come.creatorId, dormant, ts - 60 * DAY, `@e2eusagecome${ts}`);
  // Payée : ni annulée (elle compte), ni à venir (elle ne fait plus vivre le barème).
  await admin.mutation(api.assignments.e2eSetAssignmentStatus, {
    secret: E2E_SECRET,
    id: ancienne,
    status: "paid",
  });

  // ── Ce que dit le serveur ────────────────────────────────────────────────
  const usage = await admin.query(api.pricing.listPricingUsage, {});
  const ligne = (id: Id<"pricings">) => usage.pricings.find((p) => p.pricingId === id)!;
  expect(ligne(enService).usage).toBe("service");
  expect(ligne(dormant).usage).toBe("dormant");
  expect(ligne(dormant).lastCreatorName).toBe(`[E2E_TEST] Come ${ts}`);

  // ── Écran : l'onglet par défaut, « En service » ──────────────────────────
  await page.goto(adminPath("/pricings"));
  const onglet = (label: string) => page.getByRole("button", { name: new RegExp(`^${label} · \\d+$`) });
  await expect(onglet("En service")).toHaveAttribute("aria-pressed", "true");
  const rangee = (s: string) => page.locator(`[data-testid="pricing-row"][data-pricing="${nom(s)}"]`);
  await expect(rangee("Usage service")).toHaveAttribute("data-usage", "service");
  await expect(rangee("Usage dormant")).toHaveCount(0);
  await expect(rangee("Usage jamais")).toHaveCount(0);

  // Alix a une mission dessus : pastille pleine. Bérénice ne l'a que sur sa
  // fiche : pointillés.
  const pastille = (prenom: string) =>
    rangee("Usage service").locator(
      `[data-testid="pricing-creator-chip"][data-creator="[E2E_TEST] ${prenom} ${ts}"]`,
    );
  await expect(pastille("Alix")).toHaveAttribute("data-state", "missions");
  await expect(pastille("Berenice")).toHaveAttribute("data-state", "fiche");
  await pastille("Alix").hover();
  const bulle = page.locator('[data-slot="tooltip-content"]');
  // Sa seule mission est à venir : elle ne compte pas dans les 30 derniers jours.
  await expect(bulle).toContainText("0 mission sur 30 jours · 1 à venir");
  await expect(bulle).toContainText("Barème de sa fiche");

  // ── Dormants : plus personne, mais on dit qui était là et quand ──────────
  await onglet("Dormants").click();
  await expect(rangee("Usage dormant")).toHaveAttribute("data-usage", "dormant");
  await expect(rangee("Usage dormant")).toContainText("Plus personne");
  await expect(rangee("Usage dormant")).toContainText(
    new RegExp(`Dernière mission le .+ · \\[E2E_TEST\\] Come ${ts}`),
  );
  await expect(rangee("Usage service")).toHaveCount(0);

  // ── Jamais servis : le compte de l'onglet est celui des lignes ───────────
  await onglet("Jamais servis").click();
  await expect(rangee("Usage jamais")).toContainText("Personne");
  const annonce = Number(
    (await onglet("Jamais servis").textContent())!.match(/· (\d+)$/)![1],
  );
  await expect(page.getByTestId("pricing-row")).toHaveCount(annonce);

  // ── Recherche par nom de créateur : tous les états, groupés ──────────────
  const recherche = page.getByLabel("Rechercher un barème ou un créateur");
  await recherche.fill(`Come ${ts}`);
  await expect(onglet("Tous")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("pricing-row")).toHaveCount(1);
  await expect(rangee("Usage dormant")).toBeVisible();
  await expect(page.getByTestId("pricing-section")).toHaveText(/^Dormants1/);
  await recherche.fill(`Alix ${ts}`);
  await expect(page.getByTestId("pricing-row")).toHaveCount(1);
  await expect(rangee("Usage service")).toBeVisible();

  // ── Par créateur : le tarif en clair à côté du nom ───────────────────────
  await page.getByRole("button", { name: "Par créateur" }).click();
  await recherche.fill(`${ts}`);
  const createurRow = (prenom: string) =>
    page.locator(`[data-testid="pricing-creator-row"][data-creator="[E2E_TEST] ${prenom} ${ts}"]`);
  // Le projet de test n'a pas de devise de paie : le montant s'écrit alors sans
  // symbole, comme partout ailleurs sur l'écran.
  await expect(createurRow("Alix").getByTestId("pricing-creator-terms")).toHaveText(
    /^300(\s[$€])? pour 30 vidéos \+ bonus de vues$/,
  );
  await expect(createurRow("Alix")).toContainText(nom("Usage service"));
  // Côme n'a aucun barème sur sa fiche : pas de tarif, et on le dit.
  await expect(createurRow("Come").getByTestId("pricing-creator-terms")).toHaveCount(0);
  await expect(createurRow("Come")).toContainText("Aucun barème sur sa fiche");

  // « Voir son barème » ramène à la ligne du barème.
  await createurRow("Alix").getByRole("button", { name: `Actions pour [E2E_TEST] Alix ${ts}` }).click();
  await page.getByRole("menuitem", { name: "Voir son barème" }).click();
  await expect(page.getByRole("button", { name: "Par barème" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("pricing-row")).toHaveCount(1);
  await expect(rangee("Usage service")).toBeVisible();

  await admin.mutation(api.pricing.cleanupTestPricings, { secret: E2E_SECRET });
});
