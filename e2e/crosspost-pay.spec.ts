import { test, expect, adminPath, E2E_PROJECT_SLUG } from "./fixtures/auth-fixture";
import { createE2eClient, E2E_SECRET } from "./helpers/authed-client";
import { createCreatorSession } from "./helpers/creator-client";
import { availableTarget } from "./helpers/targets";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { config } from "dotenv";

config({ path: ".env.local" });

const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!convexUrl) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const admin = createE2eClient(convexUrl);
const DAY = 86_400_000;

type Rpc = { result?: { content?: { text: string }[]; isError?: boolean }; error?: { message: string } };
async function rpc(url: string, token: string, method: string, params?: unknown): Promise<Rpc> {
  const r = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) }),
  });
  return (await r.json()) as Rpc;
}
const jourParis = (n: number) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(new Date(Date.now() + n * DAY));
const midi = (j: string) => {
  const [y, m, d] = j.split("-").map(Number);
  return Date.UTC(y, m - 1, d, 12);
};

/**
 * UN MAUVAIS POST ET LA MISSION N'EST PAS PAYÉE — arbitrage du 01/12/2026.
 *
 * L'unitaire (lib/mission-pay-block.test.ts) tient la règle ; cette spec tient le
 * CÂBLAGE, sur trois crossposts TikTok + Instagram d'une même créatrice :
 *  1. tout est relevé : les trois missions paient leur fixe ;
 *  2. un TikTok passe « visible par son autrice uniquement » sur un compte
 *     VIVANT : sa mission sort de la paie, l'outil MCP et l'écran Paiements le
 *     disent, la fiche de la mission dit pourquoi ;
 *  3. le compte TikTok est ARCHIVÉ (le ban du 12/11) : vu public avant, le post
 *     n'est plus fautif — la paie lit bien le compte de CE post ;
 *  4. un Instagram jamais relevé répond 404 : la mission retombe ;
 *  5. il est relevé de nouveau : elle revient.
 */
test.describe("Crosspost : un mauvais post et la mission n'est pas payée", () => {
  test("privé, compte archivé, introuvable puis relevé", async ({ page }) => {
    test.setTimeout(240_000);
    const ts = Date.now();
    const lina = `Lina Crosspost ${ts}`;
    const hTikTok = `@lina.stalk02.${ts}`;
    const hInsta = `@lina.stalkk.${ts}`;
    const c = await createCreatorSession(convexUrl, {
      name: `[E2E_TEST] ${lina}`,
      email: `e2e-crosspost-${ts}@repackit.test`,
      password: "crosspost-123456",
    });
    const tTT = await availableTarget({ e2eClient: admin, creatorId: c.creatorId, platform: "TikTok", handle: hTikTok });
    const tIG = await availableTarget({ e2eClient: admin, creatorId: c.creatorId, platform: "Instagram", handle: hInsta });

    const campaignId = (await admin.mutation(api.scripts.createCampaign, {
      name: `[E2E_TEST] Crosspost ${ts}`,
    })) as Id<"scriptCampaigns">;
    for (const [kind, label, content] of [
      ["hook", "Hook 1", `Hook crosspost un ${ts}`],
      ["hook", "Hook 2", `Hook crosspost deux ${ts}`],
      ["hook", "Hook 3", `Hook crosspost trois ${ts}`],
      ["flux", "Flux", "Je regarde ses abonnements avec l'appli."],
      ["cta", "CTA", "Le lien est dans ma bio."],
    ] as const) {
      await admin.mutation(api.scripts.createBrick, { campaignId, kind, label, content });
    }
    // Le barème réel des Françaises : 500 € pour 60 vidéos, 8,33 € la vidéo.
    const { pricingId } = await admin.mutation(api.pricing.createPricing, {
      name: `[E2E_TEST] Créateur Français 500 ${ts}`,
      montantFixe: 500,
      nbVideosCible: 60,
      tauxCPM: 0,
    });
    await admin.mutation(api.scripts.assignScriptCampaign, {
      campaignId,
      creatorId: c.creatorId,
      targets: [tTT, tIG],
      videosPerCreator: 3,
      dueDate: ts + 7 * DAY,
      pricingId,
      postDates: [midi(jourParis(1)), midi(jourParis(2)), midi(jourParis(3))],
    });
    const [m1, m2, m3] = (await admin.query(api.assignments.listAssignments, {}))
      .filter((a) => a.creatorId === c.creatorId)
      .sort((a, b) => (a.postDate ?? 0) - (b.postDate ?? 0));
    expect(m1 && m2 && m3).toBeTruthy();

    // Liens de la forme prod : id TikTok à date décodable, shortcode de reel, paramètres de partage.
    const idTT = (n: number) => ((BigInt(Math.floor(ts / 1000)) << BigInt(32)) + BigInt(n)).toString();
    // 11 caractères, comme un vrai shortcode ; le numéro du post à la fin.
    const code = (n: number) => `D${ts.toString(36).slice(-8)}0${n}`;
    const publier = async (m: { _id: Id<"assignments"> }, n: number) => {
      const r = await admin.mutation(api.assignments.confirmPublicationAsAdmin, {
        id: m._id,
        urls: [
          { platform: "TikTok", url: `https://www.tiktok.com/${hTikTok}/video/${idTT(n)}?_r=1&_t=ZN-9BSJ3gQhM1u` },
          { platform: "Instagram", url: `https://www.instagram.com/reel/${code(n)}/?srtk=MXdxMmk0OGRhYXZqMw==` },
        ],
      });
      return r.publicationIds as Id<"publications">[];
    };
    const pubs = [await publier(m1, 1), await publier(m2, 2), await publier(m3, 3)];
    const listPubs = async () => await admin.query(api.publications.listPublications, {});
    const deCette = async (ids: Id<"publications">[], plateforme: "TikTok" | "Instagram") =>
      (await listPubs()).find((p) => ids.includes(p._id) && p.plateforme === plateforme)!._id;
    const tt = await Promise.all(pubs.map((ids) => deCette(ids, "TikTok")));
    const ig = await Promise.all(pubs.map((ids) => deCette(ids, "Instagram")));
    const releve = (pid: Id<"publications">, vues: number, source: "tiktok" | "instagram") =>
      admin.mutation(api.apifySync.e2eRecordApifySnapshot, {
        secret: E2E_SECRET,
        publicationId: pid,
        vues,
        likes: 41,
        capturedAt: Date.now(),
        source,
      });
    const echec = (pid: Id<"publications">, reason: string) =>
      admin.mutation(api.apifySync.e2eRecordCollectFailure, {
        secret: E2E_SECRET,
        publicationId: pid,
        at: Date.now(),
        reason,
      });
    // Tout est relevé, sauf l'Instagram de la 3ᵉ (pas encore passé).
    for (const [i, vues] of [1_401, 236, 950].entries()) {
      expect((await releve(tt[i], vues, "tiktok")).action).toBe("inserted");
    }
    expect((await releve(ig[0], 1_010, "instagram")).action).toBe("inserted");
    expect((await releve(ig[1], 130, "instagram")).action).toBe("inserted");

    // Clé MCP pour lire `paiements`, comme l'écran.
    const nomCle = `E2E crosspost ${ts}`;
    await page.goto(adminPath("/comptes"));
    await page.getByRole("button", { name: "Connecter Claude" }).click();
    await page.getByLabel("Nom de la clé").fill(nomCle);
    await page.getByRole("button", { name: "Créer une clé" }).click();
    const token = (await page.getByTestId("mcp-cle-en-clair").textContent())!.trim();
    const url = (await page.locator("pre").filter({ hasText: "claude mcp add" }).textContent())!.match(/jarvia (\S+\/mcp) /)![1];
    await page.getByRole("button", { name: "J’ai copié la clé" }).click();
    type Cycle = { detail: { fixe: number }; missionsNonPayees?: number; postsPayablesSansMesure?: number };
    const cycles = async (): Promise<Cycle[]> => {
      const r = await rpc(url, token, "tools/call", {
        name: "paiements",
        arguments: { projet: E2E_PROJECT_SLUG, createatrice: lina, reglees: 0 },
      });
      const texte = r.error?.message ?? r.result?.content?.[0]?.text ?? "";
      expect(r.error === undefined && r.result?.isError !== true, texte).toBe(true);
      return (JSON.parse(texte).parCreatrice[0]?.cycles ?? []) as Cycle[];
    };
    const paie = async () => {
      const cs = await cycles();
      return {
        fixe: Math.round(cs.reduce((s, x) => s + x.detail.fixe, 0) * 100) / 100,
        nonPayees: cs.reduce((s, x) => s + (x.missionsNonPayees ?? 0), 0),
        sansMesure: cs.reduce((s, x) => s + (x.postsPayablesSansMesure ?? 0), 0),
      };
    };

    // ── 1. Trois crossposts : trois fixes. L'Instagram pas encore relevé est payé, signalé.
    expect(await paie()).toEqual({ fixe: 25, nonPayees: 0, sansMesure: 1 });

    // ── 2. Le TikTok de la 2ᵉ passe privé, compte vivant : la mission sort de la paie.
    await echec(tt[1], "visible par son autrice uniquement");
    expect(await paie()).toEqual({ fixe: 16.67, nonPayees: 1, sansMesure: 1 });

    // L'écran Paiements le dit avant « Marquer payé »…
    await page.goto(adminPath("/paiements"));
    const carte = page.getByTestId(`creator-card-${c.creatorId}`);
    await expect(carte.getByTestId(/^blocked-missions-/)).toHaveText("1 non payée");
    // …et la fiche de la mission dit pourquoi, sous le bon lien, pas sous l'autre.
    await page.goto(adminPath("/assignments"));
    await expect(page.getByText(/\d+ \/ \d+ livrable/)).toBeVisible();
    await page.locator("button").filter({ hasText: "Tous créateurs" }).click();
    await page.locator('[role="option"]').filter({ hasText: lina }).click();
    await page.keyboard.press("Escape");
    // Ses trois posts sont prévus demain, après-demain et le jour d'après : la
    // semaine (vue par défaut) peut en laisser à la suivante — la grille du
    // mois les montre ensemble, avec leur titre.
    await page.getByRole("radio", { name: "Mois" }).click();
    const lignes = page.getByTitle(new RegExp(lina.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    await expect(lignes).toHaveCount(3);
    // La fiche se reconnaît au lien de SON TikTok (rendu avec la ligne) ; la note,
    // elle, arrive avec la query des drapeaux — on l'attend.
    const sheet = page.getByTestId("assignment-detail-sheet");
    const saine = async () => {
      await expect(sheet.getByTestId("detail-publication-published")).toBeVisible();
      return (await sheet.locator(`a[href*="${idTT(2)}"]`).count()) === 0;
    };
    let vues = 0;
    for (let i = 0; i < 3; i++) {
      await lignes.nth(i).click();
      if (await saine()) {
        // Une mission saine : aucune note, même une fois les drapeaux chargés.
        await expect(sheet.locator('a[href*="video/"]')).toBeVisible();
        await expect(sheet.getByTestId(/^detail-unavailable-post-/)).toHaveCount(0);
        await page.keyboard.press("Escape");
        continue;
      }
      vues += 1;
      const note = sheet.getByTestId("detail-unavailable-post-TikTok");
      await expect(note).toContainText("Post TikTok privé");
      await expect(note).toContainText("la mission n'est pas payée");
      await expect(sheet.getByTestId("detail-unavailable-post-Instagram")).toHaveCount(0);
      await page.keyboard.press("Escape");
    }
    expect(vues, "la fiche de la 2ᵉ mission n'a pas été trouvée").toBe(1);

    // ── 3. Le compte TikTok est archivé (ban) : vu public avant, plus fautif.
    await admin.mutation(api.comptes.archiveCompte, { id: tTT.accountId });
    expect(await paie()).toEqual({ fixe: 25, nonPayees: 0, sansMesure: 1 });

    // ── 4. L'Instagram de la 3ᵉ, jamais relevé, répond 404 : la mission retombe.
    await echec(ig[2], "ScrapeCreators en erreur (404) — Post not found");
    expect(await paie()).toEqual({ fixe: 16.67, nonPayees: 1, sansMesure: 0 });

    // ── 5. Relevé de nouveau : l'échec s'efface, la mission revient.
    expect((await releve(ig[2], 812, "instagram")).action).toBe("inserted");
    expect(await paie()).toEqual({ fixe: 25, nonPayees: 0, sansMesure: 0 });
  });
});
