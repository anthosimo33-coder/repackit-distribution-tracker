import { test, expect, adminPath } from "./fixtures/auth-fixture";
import { createE2eClient } from "./helpers/authed-client";
import { createCreatorSession } from "./helpers/creator-client";
import { availableTarget } from "./helpers/targets";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { minuitParis } from "./helpers/paris-day";
import { config } from "dotenv";
import { createFormatWithRate } from "./helpers/formats";

config({ path: ".env.local" });

const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!convexUrl) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const admin = createE2eClient(convexUrl);

const DAY = 86_400_000;
const HEURE = 3_600_000;
/** Clé « aaaa-mm-jj » du jour de Paris qui contient `at` (celle des colonnes). */
const cleParis = (at: number) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(new Date(at));
const estLundiParis = () =>
  new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Paris", weekday: "short" }).format(new Date()) === "Mon";

/**
 * Vue SEMAINE du calendrier (piste A, 10/12/2026) : la période par défaut, et
 * une HIÉRARCHIE entre les jours — aujourd'hui en grand qui ne défile jamais,
 * les autres jours en colonnes compactes qui défilent, le jour passé en bilan
 * (ce qui a mal tourné en tête). Le survol d'une ligne ouvre la mission ; les
 * filtres actifs sont résumés et s'effacent d'un clic.
 */
test.describe("Admin — calendrier : la semaine hiérarchise ses jours", () => {
  test("aujourd'hui grandit sans défiler, les autres jours défilent ; survol, filtre, bascule Mois", async ({
    page,
  }) => {
    test.setTimeout(150_000);
    const ts = Date.now();
    const creatorName = `[E2E_TEST] CalSemaine ${ts}`;
    const C = await createCreatorSession(convexUrl, {
      name: creatorName,
      email: `e2e-creator-calsemaine-${ts}@repackit.test`,
      password: "creator-calsemaine-12345",
    });
    const fid = (await createFormatWithRate(admin, {
      name: `[E2E_TEST] CalSemaine Fmt ${ts}`,
      type: "short",
      rateModel: { basePerPost: 30 },
    })) as Id<"formats">;
    const handle = `@e2ecalsemaine${ts}`;
    const target = await availableTarget({
      e2eClient: admin,
      creatorId: C.creatorId,
      platform: "TikTok",
      handle,
    });
    const AUJ = 14;
    const AUTRE = 26;
    await admin.mutation(api.assignments.assignFormat, {
      formatId: fid,
      creatorId: C.creatorId,
      targets: [target],
      postsPerCreator: AUJ + AUTRE,
      dueDate: ts + 7 * DAY,
    });
    const rows = (await admin.query(api.assignments.listAssignments, {})).filter(
      (a) => a.formatId === fid && a.creatorId === C.creatorId,
    );
    expect(rows).toHaveLength(AUJ + AUTRE);

    // L'AUTRE jour est dans la semaine courante : hier (un jour passé), sauf
    // un lundi, où c'est demain (un jour à venir). Les deux sont compacts.
    const aujourdhui = minuitParis();
    const passe = !estLundiParis();
    const autre = minuitParis(aujourdhui + (passe ? -1 : 1) * DAY + 12 * HEURE);
    for (const [i, r] of rows.entries()) {
      await admin.mutation(api.assignments.setAssignmentPostDate, {
        id: r._id,
        postDate: i < AUJ ? aujourdhui : autre,
      });
    }
    // Jour passé : un post publié À L'HEURE au milieu des manqués — le bilan le
    // range APRÈS eux (ce qui a mal tourné d'abord).
    if (passe) {
      await admin.mutation(api.assignments.confirmPublicationAsAdmin, {
        id: rows[AUJ]._id,
        urls: [{ platform: "TikTok", url: `https://www.tiktok.com/${handle}/video/79${ts}` }],
        publishedAt: autre + 12 * HEURE,
        allowBackdate: true,
      });
    }

    await page.goto(adminPath("/assignments"));
    await expect(page.getByText(/\d+ \/ \d+ livrable/)).toBeVisible();
    await page.locator("button").filter({ hasText: "Tous créateurs" }).click();
    await page.locator('[role="option"]').filter({ hasText: creatorName }).click();
    await page.keyboard.press("Escape");

    // ── La SEMAINE est la période par défaut ─────────────────────────────────
    await expect(page.getByRole("radio", { name: "Semaine" })).toHaveAttribute("aria-checked", "true");
    await expect(page.getByRole("button", { name: "Semaine suivante" })).toBeVisible();

    const nom = new RegExp(creatorName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const jourJ = page.getByTestId("semaine-aujourdhui");
    const jourAutre = page.getByTestId(`semaine-jour-${cleParis(autre)}`);

    // ── Aujourd'hui : toutes les cartes, et la colonne GRANDIT au lieu de défiler.
    await expect(jourJ.getByTitle(nom)).toHaveCount(AUJ);
    const mesuresJ = await jourJ.evaluate((el) => ({
      deborde: el.scrollHeight - el.clientHeight,
      overflowY: getComputedStyle(el).overflowY,
      h: el.getBoundingClientRect().height,
      w: el.getBoundingClientRect().width,
    }));
    expect(mesuresJ.deborde).toBeLessThanOrEqual(1);
    expect(mesuresJ.overflowY).toBe("visible");
    // Au-delà du plafond des jours compacts (620 px) : c'est lui qui donne la hauteur.
    expect(mesuresJ.h).toBeGreaterThan(620);

    // ── L'autre jour : colonne COMPACTE qui défile, « +N » sous le pli.
    await expect(jourAutre).toHaveAttribute("data-genre", passe ? "passe" : "avenir");
    await expect(jourAutre.getByRole("button", { name: nom })).toHaveCount(AUTRE);
    const mesuresAutre = await jourAutre.evaluate((el) => {
      const corps = el.querySelector(".jv-missions-sc") as HTMLElement;
      return {
        w: el.getBoundingClientRect().width,
        deborde: corps.scrollHeight - corps.clientHeight,
      };
    });
    expect(mesuresAutre.w).toBeLessThan(mesuresJ.w / 2);
    expect(mesuresAutre.deborde).toBeGreaterThan(0);
    await expect(jourAutre.getByRole("button", { name: /de plus, faire défiler/ })).toBeVisible();

    if (passe) {
      // Bilan du jour passé : le verdict, puis les manqués en tête, le publié à l'heure en dernier.
      await expect(jourAutre).toContainText(`${AUTRE - 1} manqués`);
      const classes = await jourAutre
        .getByRole("button", { name: nom })
        .evaluateAll((els) => els.map((e) => e.className));
      expect(classes[0]).toContain("ko");
      expect(classes[classes.length - 1]).toContain("ok");
    } else {
      await expect(jourAutre).toContainText("prévus");
    }

    // ── Survol d'une ligne compacte : la fiche courte, puis la mission.
    await jourAutre.getByRole("button", { name: nom }).first().hover();
    const fiche = page.getByTestId("calendar-row-tip");
    await expect(fiche).toBeVisible();
    await expect(fiche).toContainText("Campagne");
    await expect(fiche).toContainText("Le créateur publie");
    await fiche.getByRole("button", { name: "Ouvrir la mission" }).click();
    const sheet = page.getByTestId("assignment-detail-sheet");
    await expect(sheet).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();

    // ── Filtres actifs : résumés sur la semaine, et effaçables d'un clic.
    const resume = page.getByTestId("calendar-filter-summary");
    await expect(resume).toContainText(creatorName);
    await expect(resume).toContainText(`${AUJ + AUTRE} posts cette semaine`);
    await resume.getByRole("button", { name: "Effacer les filtres" }).click();
    await expect(page.locator("button").filter({ hasText: "Tous créateurs" })).toBeVisible();
    await expect(resume).toHaveCount(0);

    // ── Le MOIS reste à un clic ──────────────────────────────────────────────
    await page.getByRole("radio", { name: "Mois" }).click();
    await expect(page.getByRole("button", { name: "Mois suivant" })).toBeVisible();
    await expect(page.getByTestId("calendar-week")).toHaveCount(0);
    await page.getByRole("radio", { name: "Semaine" }).click();
    await expect(page.getByTestId("calendar-week")).toBeVisible();
  });
});
