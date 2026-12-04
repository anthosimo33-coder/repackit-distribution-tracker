import { test, expect, adminPath } from "./fixtures/auth-fixture";
import { createE2eClient } from "./helpers/authed-client";
import { api } from "../convex/_generated/api";
import { config } from "dotenv";

config({ path: ".env.local" });

const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!convexUrl) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const convex = createE2eClient(convexUrl);

test.describe("Compte status CRUD", () => {
  test("warmup via dialog (badge J+0/7) puis transition shadowban", async ({
    page,
  }) => {
    const ts = Date.now();
    const handle = `@e2e_status_${ts}`;
    // Créé sans status → défaut "actif".
    // YouTube, pas TikTok : ce compte passe en warmup par la fenêtre, donc sans
    // durée figée, et le badge du tableau retombe alors sur le REPLI de l'app
    // (3 sur TikTok depuis le 2026-12-04) quand le serveur compte avec le barème
    // du projet e2e (7). Sur YouTube les deux valent 7, et la spec reste sur son
    // sujet (le statut). La durée annoncée par la fenêtre a sa spec, plus bas.
    await convex.mutation(api.comptes.createCompte, {
      handle,
      plateforme: "YouTube",
      notes: "[E2E_TEST] status crud",
    });

    await page.goto(adminPath("/comptes"));
    const row = page.getByRole("row").filter({ hasText: handle });
    await expect(row).toBeVisible();

    // Ouvrir l'édition.
    await row.getByRole("button").last().click();
    await page.getByRole("menuitem", { name: "Modifier" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();

    // Statut → Warmup : le date picker + l'info durée apparaissent.
    await dialog.getByRole("combobox", { name: "Statut" }).click();
    await page.getByRole("option", { name: "Warmup", exact: true }).click();
    await expect(
      dialog.getByText("Durée warmup pour YouTube : 7 jours"),
    ).toBeVisible();

    // Save (date par défaut = aujourd'hui).
    await dialog.getByRole("button", { name: /^enregistrer$/i }).click();
    await expect(dialog).toBeHidden();

    // Badge "Warmup J+0/7".
    await expect(row.getByText("Warmup J+0/7")).toBeVisible();

    // Réouvrir : statut warmup pré-rempli + date conservée + info durée.
    await row.getByRole("button").last().click();
    await page.getByRole("menuitem", { name: "Modifier" }).click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("combobox", { name: "Statut" })).toContainText(
      "Warmup",
    );
    await expect(
      dialog.getByText("Durée warmup pour YouTube : 7 jours"),
    ).toBeVisible();

    // Statut → Shadowban : le date picker disparaît.
    await dialog.getByRole("combobox", { name: "Statut" }).click();
    await page.getByRole("option", { name: "Shadowban", exact: true }).click();
    await expect(dialog.getByText(/Durée warmup pour/)).toBeHidden();
    await dialog.getByRole("button", { name: /^enregistrer$/i }).click();
    await expect(dialog).toBeHidden();

    // Badge rouge "Shadowban".
    await expect(row.getByText("Shadowban", { exact: true })).toBeVisible();
  });

  /**
   * La fenêtre annonce la durée que le SERVEUR appliquera, jamais le repli de
   * l'app. Les trois sources, chacune avec une valeur qui la trahit :
   *   - le barème du projet e2e (7 TikTok, 14 Instagram, posé par
   *     ensureE2eProject) quand le warmup n'a pas encore de durée figée ;
   *   - celui de la NOUVELLE plateforme quand on la change (compte vierge) :
   *     updateCompte refige la durée sur ce barème ;
   *   - la durée propre au compte (5, réglée à la main) une fois figée.
   * Le repli de l'app vaut 3 sur TikTok et Instagram : une fenêtre qui le lirait
   * afficherait 3 partout.
   */
  test("durée affichée : barème du projet, nouvelle plateforme, puis durée du compte", async ({
    page,
  }) => {
    const ts = Date.now();
    const handle = `@e2e_duree_${ts}`;
    const id = await convex.mutation(api.comptes.createCompte, {
      handle,
      plateforme: "TikTok",
      notes: "[E2E_TEST] durée affichée",
    });

    await page.goto(adminPath("/comptes"));
    const row = page.getByRole("row").filter({ hasText: handle });
    await expect(row).toBeVisible();

    await row.getByRole("button").last().click();
    await page.getByRole("menuitem", { name: "Modifier" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();

    await dialog.getByRole("combobox", { name: "Statut" }).click();
    await page.getByRole("option", { name: "Warmup", exact: true }).click();
    await expect(
      dialog.getByText("Durée warmup pour TikTok : 7 jours"),
    ).toBeVisible();

    // Compte vierge : sa plateforme est modifiable, et la durée suit.
    await dialog.getByRole("combobox", { name: "Plateforme" }).click();
    await page.getByRole("option", { name: "Instagram", exact: true }).click();
    await expect(
      dialog.getByText("Durée warmup pour Instagram : 14 jours"),
    ).toBeVisible();

    await dialog.getByRole("combobox", { name: "Plateforme" }).click();
    await page.getByRole("option", { name: "TikTok", exact: true }).click();
    await dialog.getByRole("button", { name: /^enregistrer$/i }).click();
    await expect(dialog).toBeHidden();
    // Le passage en warmup est enregistré. Pas de chiffre ici : sans durée figée,
    // le badge du tableau lit encore le repli de l'app (cf spec ci-dessus).
    await expect(row.getByText(/^Warmup J\+0\//)).toBeVisible();

    // Durée propre au compte : c'est elle qui compte désormais, pas le barème.
    await convex.mutation(api.comptes.updateWarmupProtocol, {
      id,
      targetDays: 5,
    });
    await expect(row.getByText("Warmup J+0/5")).toBeVisible();

    await row.getByRole("button").last().click();
    await page.getByRole("menuitem", { name: "Modifier" }).click();
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByText("Durée warmup pour TikTok : 5 jours"),
    ).toBeVisible();
  });
});
