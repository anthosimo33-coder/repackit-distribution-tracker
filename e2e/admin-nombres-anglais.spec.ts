import { test, expect, adminPath } from "./fixtures/auth-fixture";
import { createE2eClient, E2E_SECRET } from "./helpers/authed-client";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { config } from "dotenv";

config({ path: ".env.local" });

const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!convexUrl) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const admin = createE2eClient(convexUrl);

/** Vues posées sur la vidéo de la spec : sept chiffres, trois groupes. */
const VUES = 1_234_567;

/**
 * Une vidéo PROMO (non-warmup) du projet e2e, mesurée à `VUES` : elle entre
 * dans le compteur « Promo » (all-time) que lisent la carte RPM promo de la Vue
 * d'ensemble et l'onglet Acquisition — deux écrans qui se rendent sans PostHog.
 */
async function semerVideoPromo(ts: number) {
  const compte = `@e2enombresen${ts}`;
  await admin.mutation(api.comptes.createCompte, {
    handle: compte,
    plateforme: "TikTok",
    notes: "[E2E_TEST] admin-nombres-anglais",
  });
  const icpId = (await admin.mutation(api.icps.createIcp, {
    nom: `[E2E_TEST] nombres anglais ${ts}`,
  })) as Id<"icps">;
  const carouselId = await admin.query(api.publications.getNextCarouselId, {});
  const { ids } = await admin.mutation(api.publications.createPublication, {
    carouselId,
    hookId: null,
    hookText: `[E2E] nombres anglais ${ts}`,
    mecanique: "Erreur",
    niveau: "Broad-A",
    mediaType: "short",
    script: "script e2e",
    angleTonal: "Psycho",
    langue: "FR",
    icpId,
    plateformes: ["TikTok"],
    compte,
    datePubli: Date.now() - 3 * 86_400_000,
    notes: "[E2E_TEST] admin-nombres-anglais",
  });
  const id = ids[0] as Id<"publications">;
  await admin.mutation(api.publications.updateMetrics, {
    id,
    postUrl: `https://www.tiktok.com/@e2e/video/7${ts}`,
  });
  const res = await admin.mutation(api.apifySync.e2eRecordApifySnapshot, {
    secret: E2E_SECRET,
    publicationId: id,
    vues: VUES,
    capturedAt: Date.now() - 3_600_000,
    source: "tiktok",
  });
  expect(res.action).toBe("inserted");
}

/** Le pied de la carte RPM promo : « <N> vues promo cumulées, hors warmup · … ». */
const piedRpmPromo = (page: import("@playwright/test").Page) =>
  page.locator("p").filter({ hasText: "vues promo cumulées, hors warmup" });

/**
 * L'ADMIN EN ANGLAIS — les nombres suivent la langue de l'écran.
 *
 * Défaut d'origine (11/12/2026) : l'admin passé en anglais par la bascule FR/EN
 * affichait « 1 165 », « 11,06 M », « 12 % » — les formateurs de `lib/`
 * retombaient sur `fr-FR` faute de recevoir la langue. La garde statique
 * (scripts/check-number-locale.mjs) refuse l'oubli ; cette spec vérifie le
 * RENDU, là où un oubli que la garde ne sait pas voir se lirait.
 *
 * L'anglais est posé par le cookie NEXT_LOCALE, comme la bascule le pose : la
 * langue du compte admin e2e n'est pas écrite (users.locale vide), donc le
 * cookie l'emporte sur l'Accept-Language « fr-FR » de la config Playwright —
 * et rien ne persiste sur le compte partagé par les autres specs.
 */
test.describe("Admin en anglais — les nombres suivent la langue", () => {
  test("Analytics en anglais : « 1,234,567 » et « 1.2M », jamais « 1 234 567 » ni « 1,2 M »", async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    await semerVideoPromo(Date.now());
    await page.context().addCookies([{ name: "NEXT_LOCALE", value: "en", url: baseURL! }]);

    await page.goto(adminPath("/analytics"));
    // L'écran est bien en anglais : sinon la suite ne prouverait rien.
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.getByRole("heading", { name: /^analytics$/i })).toBeVisible({
      timeout: 15_000,
    });

    // Vue d'ensemble → RPM promo : le cumul des vues promo, nombre groupé.
    const pied = piedRpmPromo(page);
    await expect(pied).toBeVisible({ timeout: 15_000 });
    await expect(pied).toHaveText(/^\d{1,3}(?:,\d{3})+ vues promo cumulées, hors warmup/);
    const n = Number((await pied.textContent())!.split(" vues promo")[0].replace(/,/g, ""));
    expect(n).toBeGreaterThanOrEqual(VUES);

    // Acquisition → compteur « Promo » : format compact, point décimal, sans espace.
    await page.getByRole("tab", { name: /acquisition/i }).click();
    const promo = page
      .getByRole("row")
      .filter({ has: page.getByRole("cell", { name: /^Promo/ }) })
      .getByRole("cell")
      .nth(1);
    await expect(promo).toHaveText(/^\d+(?:\.\d)?[kM]$/, { timeout: 15_000 });
  });

  test("Analytics en français : inchangé, « 1 234 567 » à espace insécable pleine", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await semerVideoPromo(Date.now());

    await page.goto(adminPath("/analytics"));
    await expect(page.locator("html")).toHaveAttribute("lang", "fr");
    const pied = piedRpmPromo(page);
    await expect(pied).toBeVisible({ timeout: 15_000 });
    // U+00A0 et non U+202F : l'admin élargit l'espace fine que Switzer n'a pas
    // (lib/admin-digit-groups.ts) — la règle doit survivre au passage de la langue.
    await expect(pied).toHaveText(/^\d{1,3}(?: \d{3})+ vues promo cumulées, hors warmup/);

    await page.getByRole("tab", { name: /acquisition/i }).click();
    const promo = page
      .getByRole("row")
      .filter({ has: page.getByRole("cell", { name: /^Promo/ }) })
      .getByRole("cell")
      .nth(1);
    await expect(promo).toHaveText(/^\d+(?:,\d)? [kM]$/, { timeout: 15_000 });
  });
});
