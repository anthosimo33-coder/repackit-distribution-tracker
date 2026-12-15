import { test, expect, adminPath } from "./fixtures/auth-fixture";
import { createE2eClient } from "./helpers/authed-client";
import { api } from "../convex/_generated/api";
import { config } from "dotenv";

config({ path: ".env.local" });

const url = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!url) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const admin = createE2eClient(url);

/**
 * Menu « … » d'une ligne de la liste Créateurs (maquette du 15/12) :
 *  - le STATUT se change en un clic, sans fenêtre de confirmation, et
 *    « Annuler » dans le message qui suit remet le statut d'avant ;
 *  - le menu a sa propre largeur : il prenait celle du bouton « … » et
 *    « Supprimer le créateur » s'y cassait sur trois lignes.
 */
test.describe("Créateurs — menu de ligne : statut en raccourci", () => {
  test("le statut se change depuis le menu, Annuler le remet, et chaque entrée tient sur une ligne", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const ts = Date.now();
    const name = `[E2E_TEST] MenuStatut ${ts}`;
    const { creatorId } = await admin.mutation(api.creators.inviteCreator, {
      name,
      email: `e2e-creator-menu-${ts}@repackit.test`,
    });
    const statutServeur = async () =>
      (await admin.query(api.creators.listCreators, {})).find((c) => c._id === creatorId)
        ?.status;

    await page.goto(adminPath("/createurs"));
    const ligne = page.getByRole("row").filter({ hasText: name });
    const pilule = ligne.locator(".jv-createurs-statut");
    await expect(pilule).toHaveText("Invité");

    // ── Menu d'un invité : statut actuel coché, lien d'invitation, et chaque
    //    entrée sur UNE ligne ──
    await ligne.getByTestId("row-actions").click();
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitemradio", { name: "Invité" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await expect(menu.getByRole("menuitem", { name: "Copier le lien" })).toBeVisible();
    const supprimer = menu.getByTestId("row-delete");
    await expect(supprimer).toBeVisible();
    // Une ligne = la hauteur d'une entrée (40 px). Le menu à la largeur du
    // bouton cassait l'entrée sur trois lignes.
    const boite = await supprimer.boundingBox();
    expect(boite!.height).toBeLessThanOrEqual(44);
    // …et sans être rogné : une entrée qui ne passe pas à la ligne dans un menu
    // trop étroit déborde au lieu de grandir.
    expect(await supprimer.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

    // ── Un clic : actif, sans confirmation ──
    await page.getByTestId("row-status-active").click();
    await expect(menu).toBeHidden();
    await expect(pilule).toHaveText("Actif");
    await expect.poll(statutServeur).toBe("active");

    // ── Puis en pause ; « Annuler » remet le statut d'avant ──
    await ligne.getByTestId("row-actions").click();
    await expect(menu.getByRole("menuitemradio", { name: "Actif" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await page.getByTestId("row-status-paused").click();
    await expect(pilule).toHaveText("En pause");
    await expect.poll(statutServeur).toBe("paused");
    const toast = page.locator("[data-sonner-toast]").filter({ hasText: `${name} est en pause` });
    await expect(toast).toBeVisible();
    await toast.getByRole("button", { name: "Annuler" }).click();
    await expect(pilule).toHaveText("Actif");
    await expect.poll(statutServeur).toBe("active");
  });
});
