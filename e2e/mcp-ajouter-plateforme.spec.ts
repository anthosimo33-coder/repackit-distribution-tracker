import { test, expect, adminPath, E2E_PROJECT_SLUG } from "./fixtures/auth-fixture";
import { createE2eClient } from "./helpers/authed-client";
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

type Rpc = { result?: { tools?: { name: string }[]; content?: { text: string }[]; isError?: boolean }; error?: { message: string } };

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

/**
 * AJOUTER UNE PLATEFORME À UNE MISSION : des missions assignées sur le seul
 * TikTok d'une créatrice qui a aussi un Instagram. Claude ajoute le compte
 * mission par mission, comme « Ajouter un compte » du panneau de détail ; deux
 * missions le même jour se complètent par deux appels identiques ; défaire
 * retire la plateforme ajoutée.
 */
test.describe("MCP — ajouter_plateforme", () => {
  test("Instagram ajouté à deux missions TikTok du même jour, refus quand tout est couvert, puis défaire", async ({ page }) => {
    test.setTimeout(180_000);
    const ts = Date.now();
    const P = E2E_PROJECT_SLUG;
    const nom = `Lina Moreau ${ts}`;
    const lina = await createCreatorSession(convexUrl, { name: `[E2E_TEST] ${nom}`, email: `e2e-mcp-plateforme-${ts}@repackit.test`, password: "lina-12345" });
    const hTT = `@lina.story${ts}`;
    const hIG = `@lina.reels${ts}`;
    const tiktok = await availableTarget({ e2eClient: admin, creatorId: lina.creatorId, platform: "TikTok", handle: hTT });
    await availableTarget({ e2eClient: admin, creatorId: lina.creatorId, platform: "Instagram", handle: hIG });

    // ── Une clé, le domaine missions ──────────────────────────────────────────
    const nomCle = `E2E plateforme ${ts}`;
    await page.goto(adminPath("/comptes"));
    await page.getByRole("button", { name: "Connecter Claude" }).click();
    await page.getByLabel("Nom de la clé").fill(nomCle);
    await page.getByRole("button", { name: "Créer une clé" }).click();
    const token = (await page.getByTestId("mcp-cle-en-clair").textContent())!.trim();
    const url = (await page.locator("pre").filter({ hasText: "claude mcp add" }).textContent())!.match(/jarvia (\S+\/mcp) /)![1];
    await page.getByRole("button", { name: "J’ai copié la clé" }).click();
    const noms = async () => ((await rpc(url, token, "tools/list")).result?.tools ?? []).map((t) => t.name);
    expect(await noms()).not.toContain("ajouter_plateforme");
    const interrupteur = page.getByRole("switch", { name: `Modifications des missions pour ${nomCle}` });
    await interrupteur.click();
    await expect(interrupteur).toBeChecked();
    expect(await noms()).toContain("ajouter_plateforme");

    const appel = async (name: string, args: Record<string, unknown>) => {
      const r = await rpc(url, token, "tools/call", { name, arguments: { projet: P, ...args } });
      return { erreur: r.error !== undefined || r.result?.isError === true, texte: r.error?.message ?? r.result?.content?.[0]?.text ?? "" };
    };

    // ── Deux missions TikTok le même jour ─────────────────────────────────────
    const campaignId = (await admin.mutation(api.scripts.createCampaign, { name: `[E2E_TEST] Plateforme ${ts}` })) as Id<"scriptCampaigns">;
    for (const [kind, label] of [["hook", "H1"], ["hook", "H2"], ["flux", "F"], ["cta", "C"]] as const) {
      await admin.mutation(api.scripts.createBrick, { campaignId, kind, label, content: `${label} quand ton mec dit ${ts}` });
    }
    const { pricingId } = await admin.mutation(api.pricing.createPricing, { name: `[E2E_TEST] Barème plateforme ${ts}`, montantFixe: 70, nbVideosCible: 7, tauxCPM: 1.5 });
    const J3 = jourParis(3);
    const [y, m, d] = J3.split("-").map(Number);
    await admin.mutation(api.scripts.assignScriptCampaign, {
      campaignId,
      creatorId: lina.creatorId,
      targets: [tiktok],
      videosPerCreator: 2,
      dueDate: ts + 7 * DAY,
      pricingId,
      postDates: [Date.UTC(y, m - 1, d, 12), Date.UTC(y, m - 1, d, 18)],
    });
    const missions = async () => (await admin.query(api.assignments.listAssignments, {})).filter((a) => a.creatorId === lina.creatorId);
    const handles = async () => (await missions()).map((a) => a.targets.map((t) => t.accountHandle)).sort((p, q) => p.length - q.length);
    expect(await handles()).toEqual([[hTT], [hTT]]);

    // ── Ambigu : deux missions sans Instagram ce jour-là ──────────────────────
    const ambigu = await appel("ajouter_plateforme", { createatrice: nom, jour: J3, nouveau_compte: hIG });
    expect(ambigu.erreur).toBe(true);
    expect(ambigu.texte).toContain("Plusieurs missions");
    expect(await handles()).toEqual([[hTT], [hTT]]);

    // ── La première par un morceau de son script, la seconde sans préciser ────
    const premiere = await appel("ajouter_plateforme", { createatrice: nom, jour: J3, script: `H1 quand ton mec dit ${ts}`, nouveau_compte: hIG });
    expect(premiere.erreur, premiere.texte).toBe(false);
    expect(JSON.parse(premiere.texte).fait).toContain(`+ ${hIG} (Instagram)`);
    expect(await handles()).toEqual([[hTT], [hTT, hIG]]);
    const seconde = await appel("ajouter_plateforme", { createatrice: nom, jour: J3, nouveau_compte: hIG });
    expect(seconde.erreur, seconde.texte).toBe(false);
    expect(await handles()).toEqual([[hTT, hIG], [hTT, hIG]]);
    // targets[0] ne bouge pas : la plateforme s'ajoute en fin de liste.
    expect((await missions()).map((a) => a.targets.map((t) => t.platform))).toEqual([
      ["TikTok", "Instagram"],
      ["TikTok", "Instagram"],
    ]);

    // ── Tout est couvert : refus qui le dit, rien n'est écrit ─────────────────
    const couvert = await appel("ajouter_plateforme", { createatrice: nom, jour: J3, nouveau_compte: hIG });
    expect(couvert.erreur).toBe(true);
    expect(couvert.texte).toContain("vise déjà Instagram");
    const memePlateforme = await appel("ajouter_plateforme", { createatrice: nom, jour: J3, nouveau_compte: hTT });
    expect(memePlateforme.erreur).toBe(true);
    expect(memePlateforme.texte).toContain("vise déjà TikTok");

    // ── Défaire retire Instagram de la dernière mission complétée ─────────────
    const journal = JSON.parse((await appel("modifications", { limite: 30 })).texte).modifications as { rang: number; outil: string; etat: string; fait: string }[];
    const ajouts = journal.filter((x) => x.outil === "ajouter_plateforme" && x.fait.includes(nom));
    expect(ajouts).toHaveLength(2);
    expect(ajouts.every((x) => x.etat === "se défait")).toBe(true);
    const defait = await appel("defaire", { rang: ajouts[0].rang, outil: "ajouter_plateforme" });
    expect(defait.erreur, defait.texte).toBe(false);
    expect(await handles()).toEqual([[hTT], [hTT, hIG]]);
    // Défaire deux fois ne retire rien de plus (le journal relu : un rang peut avoir glissé).
    const relu = JSON.parse((await appel("modifications", { limite: 30 })).texte).modifications as { rang: number; outil: string; fait: string }[];
    const meme = relu.find((x) => x.outil === "ajouter_plateforme" && x.fait === ajouts[0].fait)!;
    const encore = await appel("defaire", { rang: meme.rang, outil: "ajouter_plateforme" });
    expect(encore.erreur).toBe(true);
    expect(await handles()).toEqual([[hTT], [hTT, hIG]]);
  });
});
