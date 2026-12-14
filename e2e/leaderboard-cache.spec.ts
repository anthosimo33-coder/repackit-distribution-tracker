import { test, expect } from "./fixtures/auth-fixture";
import { api } from "../convex/_generated/api";
import { createE2eClient, E2E_SECRET } from "./helpers/authed-client";
import { createCreatorSession } from "./helpers/creator-client";
import { availableTarget } from "./helpers/targets";
import { createFormatWithRate } from "./helpers/formats";
import type { Browser, Page } from "@playwright/test";
import { config } from "dotenv";

config({ path: ".env.local" });
const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!convexUrl) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const admin = createE2eClient(convexUrl);

const DAY = 86_400_000;

async function seConnecter(browser: Browser, email: string, password: string): Promise<Page> {
  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await ctx.newPage();
  await page.goto("/login");
  await page.getByLabel(/e-?mail/i).fill(email);
  await page.getByLabel(/mot de passe/i).fill(password);
  await page.getByRole("button", { name: /se connecter/i }).click();
  await page.waitForURL("**/app", { timeout: 30_000 });
  return page;
}

/**
 * CLASSEMENT DU PORTAIL LU DANS LE CACHE — il doit valoir le classement calculé.
 *
 * Le portail ne recalcule plus le classement : il lit `leaderboardCache`,
 * recalculé toutes les 10 minutes (convex/leaderboardCache.ts). C'était 45 % de
 * la facture Convex. Le risque de l'opération, c'est de l'ARGENT affiché faux :
 * cette spec compare ce que le portail sert à ce que le calcul direct du cycle
 * (`getCreatorCurrentCycle`) rend. Le classement admin lit le même cache depuis
 * le 14/12/2026 : il est vérifié périmé lui aussi en phase 4.
 *
 * Elle prouve aussi que le cache est VRAIMENT lu. Sans la phase « périmé », une
 * query qui recalculerait encore tout passerait l'égalité — et la facture ne
 * baisserait pas.
 */
test.describe("Classement du portail — servi par le cache", () => {
  test("le cache vaut le calcul direct, n'est réécrit que s'il change, et c'est lui qui est lu", async ({ browser }) => {
    test.setTimeout(300_000);
    const ts = Date.now();
    const projectId = await admin.getProjectId();
    const { pricingId } = await admin.mutation(api.pricing.createPricing, {
      name: `[E2E_TEST] Pricing cache classement ${ts}`,
      montantFixe: 300,
      nbVideosCible: 10,
      tauxCPM: 3,
    });

    // Deux partenaires aux noms COMPLETS : une qui gagne (fixe + CPM sur des
    // vues non rondes), une ancrée sans rien publier (0 $, mais classée).
    const gagnante = await createCreatorSession(convexUrl, {
      name: `[E2E_TEST] Marie-Clémentine Deschamps cache ${ts}`,
      email: `e2e-cache-classement-a-${ts}@repackit.test`,
      password: "classement-12345678",
    });
    const muette = await createCreatorSession(convexUrl, {
      name: `[E2E_TEST] Inès Belkacem-Rousseau cache ${ts}`,
      email: `e2e-cache-classement-b-${ts}@repackit.test`,
      password: "classement-12345678",
    });

    const formatId = await createFormatWithRate(admin, {
      name: `[E2E_TEST] Fmt cache classement ${ts}`,
      type: "short",
      rateModel: { basePerPost: 5 },
    });
    const target = await availableTarget({
      e2eClient: admin,
      creatorId: gagnante.creatorId,
      platform: "TikTok",
      handle: `@e2e.cache_classement${ts}`,
    });
    await admin.mutation(api.assignments.assignFormat, {
      formatId,
      creatorId: gagnante.creatorId,
      targets: [target],
      postsPerCreator: 1,
      dueDate: ts + 5 * DAY,
      pricingId,
    });
    const [mission] = (
      await admin.query(api.assignments.listAssignments, {})
    ).filter(
      (a) => a.formatId === formatId && a.creatorId === gagnante.creatorId,
    );
    await admin.mutation(api.assignments.e2eSetAssignmentStatus, {
      secret: E2E_SECRET,
      id: mission._id,
      status: "to_publish",
    });
    const { publicationIds } = await gagnante.client.mutation(
      api.assignments.confirmPublication,
      {
        projectId,
        id: mission._id,
        urls: [
          {
            platform: "TikTok",
            url: `https://www.tiktok.com/@e2e.cache_classement${ts}/video/73000000${ts % 100000}`,
          },
        ],
      },
    );
    const publicationId = publicationIds[0];
    expect(publicationId).toBeTruthy();
    await admin.mutation(api.metricSnapshots.createSnapshot, {
      publicationId,
      capturedAt: Date.now(),
      vues: 21_413,
      likes: 3_021,
    });
    // Quatre partenaires de plus, ancrées à 0 $ : avec la gagnante et la muette,
    // au moins SIX classées — donc au moins une des nôtres hors du top 5.
    const figurantes = [];
    for (const i of [1, 2, 3, 4]) {
      figurantes.push(
        await createCreatorSession(convexUrl, {
          name: `[E2E_TEST] Figurante ${i} cache ${ts}`,
          email: `e2e-cache-classement-f${i}-${ts}@repackit.test`,
          password: "classement-12345678",
        }),
      );
    }
    for (const c of [muette, ...figurantes]) {
      await admin.mutation(api.creators.e2eSetPayAnchor, {
        secret: E2E_SECRET,
        creatorId: c.creatorId,
        firstPostAt: ts - 3 * DAY - 7_321_000,
      });
    }

    // Le rang dépend de TOUT le projet (d'autres specs y laissent des
    // créatrices) : il est vérifié à part.
    const sansRang = <T extends { rank: number }>(rows: T[]) =>
      rows.map((r) => ({ ...r, rank: undefined }));

    // 1. PREMIER CALCUL : le classement a bougé, la row est écrite.
    const premier = await admin.mutation(
      api.leaderboardCache.e2eRefreshLeaderboardCache,
      { secret: E2E_SECRET, projectId },
    );
    expect(premier.changed).toBe(true);

    // 2. RIEN N'A BOUGÉ : aucune écriture — c'est elle qui relancerait la query
    //    chez toutes les créatrices connectées.
    const second = await admin.mutation(
      api.leaderboardCache.e2eRefreshLeaderboardCache,
      { secret: E2E_SECRET, projectId },
    );
    expect(second.changed).toBe(false);

    // 3. ÉGALITÉ avec le calcul direct, du point de vue de la gagnante : SA
    //    ligne, telle que le portail la lui sert. Le classement ADMIN lit le
    //    même cache depuis le 14/12/2026 : il donne la forme de la ligne, et le
    //    calcul direct du cycle (`getCreatorCurrentCycle`) donne l'argent.
    const admin14 = await admin.query(api.payments.leaderboard, {});
    const cycleDirect = await admin.query(api.payments.getCreatorCurrentCycle, {
      creatorId: gagnante.creatorId,
    });
    const servi = await gagnante.client.query(api.payments.projectLeaderboard, {
      projectId,
    });
    // PRÉSENCE d'abord : sans elle, l'égalité passerait sur une ligne absente.
    expect(servi.me?.creatorId).toBe(gagnante.creatorId);
    const ligneGagnante = servi.me!;
    expect(ligneGagnante.totalDue).toBeGreaterThan(0);
    const { gapToAhead, ...sansEcart } = ligneGagnante;
    expect(gapToAhead === null || gapToAhead >= 0).toBe(true);
    expect(sansRang([sansEcart])).toEqual(
      sansRang(
        admin14
          .filter((r) => r.creatorId === gagnante.creatorId)
          .map((r) => ({ ...r, isMe: true })),
      ),
    );
    expect(cycleDirect).not.toBeNull();
    expect({
      totalDue: ligneGagnante.totalDue,
      currency: ligneGagnante.currency,
      cycleStart: ligneGagnante.cycleStart,
      cycleEnd: ligneGagnante.cycleEnd,
    }).toEqual({
      totalDue: cycleDirect!.totalDue,
      currency: cycleDirect!.currency,
      cycleStart: cycleDirect!.cycleStart,
      cycleEnd: cycleDirect!.cycleEnd,
    });

    // JAMAIS TOUT LE CLASSEMENT (règle du 04/12/2026) : le portail ne sert
    // que le top 5, SA ligne et le nombre de classées — rien d'autre.
    expect(Object.keys(servi).sort()).toEqual(["me", "top", "total"]);
    expect(servi.total).toBeGreaterThanOrEqual(6);
    expect(servi.top.map((r) => r.rank)).toEqual([1, 2, 3, 4, 5]);

    // Chacune des nôtres : même classement, SA ligne marquée. Et la plus mal
    // classée est hors du top 5 : elle a sa place, pas les lignes des autres.
    const vues = [];
    for (const c of [gagnante, muette, ...figurantes]) {
      const b = await c.client.query(api.payments.projectLeaderboard, { projectId });
      expect(b.me?.creatorId).toBe(c.creatorId);
      expect(b.top.filter((r) => r.isMe).map((r) => r.creatorId)).toEqual(
        b.me!.rank <= 5 ? [c.creatorId] : [],
      );
      vues.push({ c, b });
    }
    const { c: elle, b: horsTop } = vues.reduce((x, y) => (y.b.me!.rank > x.b.me!.rank ? y : x));
    expect(horsTop.me!.rank).toBeGreaterThan(5);
    expect(horsTop.top).toHaveLength(5);
    expect(horsTop.top.map((r) => r.creatorId)).not.toContain(horsTop.me!.creatorId);
    expect(horsTop.me!.gapToAhead).toBeGreaterThanOrEqual(0);

    // À L'ÉCRAN (Gains) : sa place, les cinq premières, « … », puis SA ligne.
    const page = await seConnecter(browser, elle.email, "classement-12345678");
    await page.goto("/app/gains");
    const carte = page.getByTestId("rank-card");
    await expect(carte.getByTestId("rank-place")).toHaveText(
      `${horsTop.me!.rank}e sur ${horsTop.total}`,
      { timeout: 20_000 },
    );
    const lignes = carte.getByTestId("rank-row");
    await expect(lignes).toHaveCount(6);
    await expect(lignes.nth(4)).toContainText(horsTop.top[4].name);
    // « … » seulement s'il cache quelqu'un entre la 5e et elle.
    await expect(carte.getByTestId("rank-gap")).toHaveCount(horsTop.me!.rank > 6 ? 1 : 0);
    await expect(lignes.last()).toHaveAttribute("data-me", "true");
    await expect(lignes.last()).toContainText(`${horsTop.me!.rank}`);
    await page.context().close();

    // 4. LE CACHE EST LU : de nouvelles vues changent le calcul direct, pas ce
    //    que le portail — ni l'admin — sert, jusqu'au recalcul suivant.
    // Vues choisies SOUS le plafond de 150 $ par vidéo : au-delà, les deux
    // montants seraient plafonnés et égaux, et la phase ne prouverait rien.
    await admin.mutation(api.metricSnapshots.createSnapshot, {
      publicationId,
      capturedAt: Date.now() + 1_000,
      vues: 33_907,
      likes: 5_380,
    });
    const directApres = await admin.query(api.payments.getCreatorCurrentCycle, {
      creatorId: gagnante.creatorId,
    });
    expect(directApres!.totalDue).toBeGreaterThan(ligneGagnante!.totalDue);
    const perime = (
      await gagnante.client.query(api.payments.projectLeaderboard, { projectId })
    ).me;
    expect(perime!.totalDue).toBe(ligneGagnante!.totalDue);
    const perimeAdmin = (await admin.query(api.payments.leaderboard, {})).find(
      (r) => r.creatorId === gagnante.creatorId,
    );
    expect(perimeAdmin!.totalDue).toBe(ligneGagnante!.totalDue);

    const troisieme = await admin.mutation(
      api.leaderboardCache.e2eRefreshLeaderboardCache,
      { secret: E2E_SECRET, projectId },
    );
    expect(troisieme.changed).toBe(true);
    const frais = (
      await gagnante.client.query(api.payments.projectLeaderboard, { projectId })
    ).me;
    expect(frais!.totalDue).toBe(directApres!.totalDue);
  });
});
