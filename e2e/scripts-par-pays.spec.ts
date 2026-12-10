import { test, expect, adminPath } from "./fixtures/auth-fixture";
import { createE2eClient } from "./helpers/authed-client";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { config } from "dotenv";

config({ path: ".env.local" });

const envUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!envUrl) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const admin = createE2eClient(envUrl);

/**
 * SCRIPTS CLASSÉS PAR PAYS — l'écran /scripts.
 *
 * Le pays d'une campagne est son champ `country`, sinon le drapeau emoji de son
 * nom (« Format parlé 🇧🇷 », la façon dont l'équipe le notait avant le champ).
 * Les pastilles filtrent sur UN pays, l'étage du tunnel et la recherche se
 * combinent, et la fenêtre de création part du pays affiché.
 *
 * Pays choisis hors de ceux des autres specs (Islande, Nouvelle-Zélande) et
 * recherche sur un jeton unique : les comptes ne dépendent que de ce test.
 */

async function campagne(name: string, extra: { country?: "IS" | "NZ" } = {}) {
  return await admin.mutation(api.scripts.createCampaign, { name, ...extra });
}

async function paysDe(id: Id<"scriptCampaigns">) {
  const toutes = await admin.query(api.scripts.listCampaigns, {});
  return toutes.find((c) => c._id === id)?.country;
}

test.describe("scripts classés par pays", () => {
  test("pastilles, tunnel, recherche, archives et pays donné depuis la fenêtre", async ({ page }) => {
    test.setTimeout(120_000);
    const ts = Date.now();
    const jeton = `Labo pays ${ts}`;

    // Islande par le DRAPEAU du nom, et par le CHAMP ; Nouvelle-Zélande ; sans pays.
    const parle = await campagne(`${jeton} parlé 🇮🇸`);
    const muet = await campagne(`${jeton} muet`, { country: "IS" });
    await campagne(`${jeton} kiwi 🇳🇿`);
    const libre = await campagne(`${jeton} libre`);
    const ancien = await campagne(`${jeton} ancien 🇮🇸`);
    await admin.mutation(api.pilote.classerCampagne, { campaignId: parle, etage: "tofu" });
    await admin.mutation(api.pilote.classerCampagne, { campaignId: muet, etage: "bofu" });
    await admin.mutation(api.scripts.updateCampaign, { id: ancien, status: "archived" });

    await page.goto(adminPath(`/scripts?q=${encodeURIComponent(jeton)}`));
    const pays = page.getByRole("navigation", { name: "Pays des scripts" });
    await expect(pays.getByRole("link", { name: /^Tous les pays\s*4$/ })).toBeVisible({
      timeout: 20_000,
    });
    await expect(pays.getByRole("link", { name: /^Islande\s*2$/ })).toBeVisible();
    await expect(pays.getByRole("link", { name: /^Nouvelle-Zélande\s*1$/ })).toBeVisible();
    await expect(pays.getByRole("link", { name: /^Sans pays\s*1$/ })).toBeVisible();
    // Le drapeau a quitté le titre affiché ; le nom stocké n'a pas bougé.
    await expect(page.getByRole("link", { name: `${jeton} parlé`, exact: true })).toBeVisible();

    // UN pays : ses actives, et ce que la recherche trouve ailleurs.
    await pays.getByRole("link", { name: /^Islande/ }).click();
    await expect(page).toHaveURL(/pays=IS/);
    await expect(page.getByRole("heading", { name: /^Actives · Islande\s*2$/ })).toBeVisible();
    await expect(page.getByText("2 autres résultats")).toBeVisible();
    await expect(page.getByRole("link", { name: `${jeton} kiwi`, exact: true })).toHaveCount(0);

    // L'étage du tunnel.
    await page.getByRole("button", { name: "BOFU", exact: true }).click();
    await expect(page).toHaveURL(/tunnel=bofu/);
    await expect(page.getByRole("link", { name: `${jeton} muet`, exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: `${jeton} parlé`, exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Tout le tunnel" }).click();
    await expect(page.getByRole("link", { name: `${jeton} parlé`, exact: true })).toBeVisible();

    // Les archives du pays, repliées.
    await expect(page.getByRole("heading", { name: /^Archivées · Islande\s*1$/ })).toBeVisible();
    await expect(page.getByRole("link", { name: `${jeton} ancien`, exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Afficher" }).click();
    await expect(page.getByRole("link", { name: `${jeton} ancien`, exact: true })).toBeVisible();

    // Nouvelle campagne depuis l'Islande : le pays est pré-rempli.
    await page.getByRole("button", { name: "Nouvelle campagne", exact: true }).click();
    const fenetre = page.getByRole("dialog");
    await expect(fenetre.getByRole("combobox", { name: "Pays" })).toHaveText(/Islande/);
    await fenetre.getByLabel("Nom").fill(`${jeton} neuf`);
    await fenetre.getByRole("button", { name: "Créer" }).click();
    await expect(page.getByText("Campagne créée")).toBeVisible();
    await expect(page.getByRole("link", { name: `${jeton} neuf`, exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: /^Actives · Islande\s*3$/ })).toBeVisible();

    // « Sans pays » → « Donner un pays » ouvre la campagne à classer.
    await pays.getByRole("link", { name: /^Tous les pays/ }).click();
    await page.getByRole("button", { name: "Donner un pays" }).click();
    await expect(fenetre.getByLabel("Nom")).toHaveValue(`${jeton} libre`);
    await fenetre.getByRole("combobox", { name: "Pays" }).click();
    await page.getByPlaceholder("Cherche un pays ou un code…").fill("Nouvelle-Zélande");
    await page.getByRole("option", { name: /Nouvelle-Zélande/ }).click();
    await fenetre.getByRole("button", { name: "Enregistrer" }).click();
    await expect(page.getByText("Campagne mise à jour")).toBeVisible();
    await expect(pays.getByRole("link", { name: /^Nouvelle-Zélande\s*2$/ })).toBeVisible();
    // Plus aucune campagne sans pays dans la recherche (la pastille peut rester,
    // à 0, si d'autres specs en ont laissé hors de la recherche).
    await expect(pays.getByRole("link", { name: /^Sans pays\s*[1-9]/ })).toHaveCount(0);
    await expect.poll(() => paysDe(libre)).toBe("NZ");
    // Le drapeau du nom n'a jamais été ÉCRIT dans le champ.
    expect(await paysDe(parle)).toBeUndefined();
  });

  test("un pays sans script actif dit quoi faire", async ({ page }) => {
    const ts = Date.now();
    // Une campagne pour que la page ait des pastilles, aucune en Allemagne.
    await campagne(`Labo pays ${ts} témoin 🇮🇸`);
    await page.goto(adminPath("/scripts?pays=DE"));
    const pays = page.getByRole("navigation", { name: "Pays des scripts" });
    await expect(pays.getByRole("link", { name: /^Allemagne\s*0$/ })).toHaveAttribute(
      "aria-current",
      "page",
      { timeout: 20_000 },
    );
    await expect(
      page.getByRole("heading", { name: "Aucun script actif pour l'Allemagne" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Nouvelle campagne pour l'Allemagne" }).click();
    await expect(page.getByRole("dialog").getByRole("combobox", { name: "Pays" })).toHaveText(
      /Allemagne/,
    );
  });
});
