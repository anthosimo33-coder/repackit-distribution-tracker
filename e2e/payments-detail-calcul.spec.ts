import { test, expect, adminPath } from "./fixtures/auth-fixture";
import { createE2eClient, E2E_SECRET } from "./helpers/authed-client";
import { createCreatorSession } from "./helpers/creator-client";
import { availableTarget } from "./helpers/targets";
import { createFormatWithRate } from "./helpers/formats";
import { api } from "../convex/_generated/api";
import { config } from "dotenv";

config({ path: ".env.local" });

const url = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!url) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const admin = createE2eClient(url);

const DAY = 86_400_000;

/**
 * PAIEMENTS — le panneau déplié dit COMMENT chaque montant se calcule, sans
 * passer par l'écran des barèmes : « 2 vidéos × 1,67 · <barème> »,
 * « 130 000 vues × 2,00 pour 1 000 vues », et le plafond par vidéo quand il a
 * rogné le CPM. (Le projet e2e n'a pas de devise : montants sans symbole.)
 *
 * Le point qui compte : les chiffres sont ceux du barème FIGÉ sur les vidéos.
 * Le barème est modifié après l'attribution (fixe 600, CPM 5) ; l'écran doit
 * continuer d'afficher 1,67 et 2,00, ceux qui ont payé.
 *
 * Et le panneau se détache de sa ligne, sans rien laisser déborder.
 */
test.describe("Paiements — détail du calcul dans le panneau déplié", () => {
  test("barème figé, plafond par vidéo, panneau aéré et sans débordement", async ({ page }) => {
    test.setTimeout(180_000);
    const ts = Date.now();
    const nomBareme = `[E2E_TEST] Detail CPM ${ts}`;

    const creator = await createCreatorSession(url, {
      name: `[E2E_TEST] Detail Calcul ${ts}`,
      email: `e2e-detail-calcul-${ts}@repackit.test`,
      password: "detail-12345",
    });
    const projectId = creator.projectId;

    // 100 pour 60 vidéos (1,67 la vidéo), 2 pour 1 000 vues.
    const { pricingId } = await admin.mutation(api.pricing.createPricing, {
      name: nomBareme,
      montantFixe: 100,
      nbVideosCible: 60,
      tauxCPM: 2,
    });

    async function publie(suffixe: string, vues: number) {
      const formatId = await createFormatWithRate(admin, {
        name: `[E2E_TEST] FmtDetail ${suffixe} ${ts}`,
        type: "short",
        rateModel: { basePerPost: 0 },
      });
      const target = await availableTarget({
        e2eClient: admin,
        creatorId: creator.creatorId,
        platform: "TikTok",
        handle: `@e2edetail${suffixe}${ts}`,
      });
      await admin.mutation(api.assignments.assignFormat, {
        formatId,
        creatorId: creator.creatorId,
        targets: [target],
        postsPerCreator: 1,
        dueDate: ts + 5 * DAY,
        pricingId,
      });
      const a = (await admin.query(api.assignments.listAssignments, {})).find(
        (x) => x.formatId === formatId && x.creatorId === creator.creatorId,
      )!;
      await admin.mutation(api.assignments.e2eSetAssignmentStatus, {
        secret: E2E_SECRET,
        id: a._id,
        status: "to_publish",
      });
      const { publicationIds } = await creator.client.mutation(api.assignments.confirmPublication, {
        projectId,
        id: a._id,
        urls: [{ platform: "TikTok", url: `https://www.tiktok.com/@e2edetail${suffixe}${ts}/video/73${ts}${suffixe === "a" ? 1 : 2}` }],
      });
      await admin.mutation(api.metricSnapshots.createSnapshot, {
        publicationId: publicationIds[0],
        capturedAt: Date.now(),
        vues,
        likes: 10,
      });
    }

    // 120 000 vues : 240 de CPM + 1,67 de fixe → plafonnée à 150, le CPM perd
    // 91,67. 10 000 vues : 20 de CPM, sous le plafond.
    await publie("a", 120_000);
    await publie("b", 10_000);

    // Le barème change APRÈS l'attribution : rien ne doit bouger à l'écran.
    await admin.mutation(api.pricing.updatePricing, {
      id: pricingId,
      name: nomBareme,
      montantFixe: 600,
      nbVideosCible: 60,
      tauxCPM: 5,
    });

    const cycle = (await admin.query(api.payments.listPayments, {})).find(
      (p) => p.creatorId === creator.creatorId && p.cycleIndex === 0,
    )!;
    expect(cycle.pricingBreakdown.fixedTotal).toBe(3.33);
    expect(cycle.pricingBreakdown.cpmTotal).toBe(168.33);

    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(adminPath("/paiements"));
    const carte = page.getByTestId(`creator-card-${creator.creatorId}`);
    await expect(carte).toBeVisible({ timeout: 20_000 });
    const panneau = carte.locator(".jv-argent-drin");
    await expect(panneau).toBeHidden();
    const largeurTableau = () => carte.evaluate((tb) => (tb.closest("table") as HTMLElement).offsetWidth);
    const fermé = await largeurTableau();
    await carte.getByRole("button", { name: /Detail Calcul/ }).click();
    await expect(panneau).toBeVisible();

    // ── LE CALCUL, sur le barème figé ───────────────────────────────────────
    const fixe = carte.getByTestId(`detail-fixe-${cycle.key}`);
    await expect(fixe).toContainText("2 vidéos");
    await expect(fixe).toContainText(/× 1,67/);
    await expect(fixe).toContainText(nomBareme);
    await expect(fixe).toContainText(/3,33$/);
    // Le fixe d'aujourd'hui (600 / 60 = 10) n'apparaît nulle part.
    await expect(fixe).not.toContainText(/10,00/);

    const cpm = carte.getByTestId(`detail-cpm-${cycle.key}`);
    await expect(cpm).toContainText(/130\s000 vues/);
    await expect(cpm).toContainText(/× 2,00 pour 1\s000 vues/);
    await expect(cpm).not.toContainText(/5,00/);
    await expect(cpm).toContainText(/plafond de 150,00 par vidéo sur 1 vidéo, −91,67/);
    await expect(cpm).toContainText(/168,33$/);
    // Un seul barème dans le cycle : son nom n'est dit qu'une fois, sur le fixe.
    await expect(cpm).not.toContainText(nomBareme);

    // ── LE PANNEAU SE DÉTACHE DE SA LIGNE ───────────────────────────────────
    const ligne = carte.locator("tr.jv-argent-tr");
    const bas = (await ligne.boundingBox())!;
    const haut = (await panneau.boundingBox())!;
    expect(haut.y - (bas.y + bas.height)).toBeGreaterThanOrEqual(12);

    // ── RIEN NE DÉBORDE ─────────────────────────────────────────────────────
    // Ouvrir le panneau n'élargit pas le tableau : le calcul passe à la ligne
    // au lieu de pousser les colonnes.
    expect(await largeurTableau()).toBe(fermé);
    // Chaque case du détail garde son contenu : libellé, calcul (et chacun de
    // ses morceaux), montant. Mesuré dans un panneau CONTRAINT — sur ce tableau
    // la ligne tient de toute façon ; c'est dans un panneau étroit que le calcul
    // doit passer à la ligne sans rien faire sortir.
    const debordements = (largeur: number) =>
      panneau.evaluate((el, w) => {
        (el as HTMLElement).style.width = `${w}px`;
        const fautes: string[] = [];
        const dedans = (n: Element, cadre: DOMRect, nom: string) => {
          const r = n.getBoundingClientRect();
          if (r.left < cadre.left - 0.5 || r.right > cadre.right + 0.5)
            fautes.push(`${nom} [${Math.round(r.left)}, ${Math.round(r.right)}] hors de [${Math.round(cadre.left)}, ${Math.round(cadre.right)}]`);
        };
        const boite = el.getBoundingClientRect();
        for (const dl of el.querySelectorAll(".jv-argent-dl")) {
          dedans(dl, boite, "ligne");
          const cadre = dl.getBoundingClientRect();
          for (const c of dl.children) dedans(c, cadre, c.className || c.tagName);
          for (const lc of dl.querySelectorAll(".jv-argent-lc")) {
            const cadreLc = lc.getBoundingClientRect();
            for (const m of lc.children) dedans(m, cadreLc, `calcul > ${m.className || m.tagName}`);
          }
        }
        (el as HTMLElement).style.width = "";
        return fautes;
      }, largeur);
    expect(await debordements(520)).toEqual([]);
    // Téléphone : le calcul passe sous le libellé, sur toute la largeur.
    await page.setViewportSize({ width: 390, height: 900 });
    await expect(panneau).toBeVisible();
    expect(await debordements(320)).toEqual([]);
  });
});
