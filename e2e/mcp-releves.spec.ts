import { test, expect, adminPath } from "./fixtures/auth-fixture";
import { createE2eClient, E2E_SECRET } from "./helpers/authed-client";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import type { Page } from "@playwright/test";
import { config } from "dotenv";

config({ path: ".env.local" });

const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!convexUrl) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const admin = createE2eClient(convexUrl);

/**
 * OUTIL MCP `regler_releves` — arrêter ou rallumer les relevés de vues d'un
 * projet, sous l'interrupteur « Publications ».
 *
 * Ce que la spec tient : l'interrupteur ouvre l'outil ; sans « actifs », l'état
 * sans écrire ; redemander le même état n'écrit rien ; `defaire` remet l'état
 * d'avant, et refuse si les relevés ont été rebasculés depuis.
 *
 * Que les relevés écartent bien le projet arrêté se tient sur les requêtes
 * réelles : lib/view-readings-stop.test.ts.
 */

type Rpc = { result?: { content?: { text: string }[]; isError?: boolean }; error?: { message: string } };

async function rpc(url: string, token: string, method: string, params?: unknown): Promise<Rpc> {
  const r = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) }),
  });
  return (await r.json()) as Rpc;
}

/** Une clé créée dans l'écran, interrupteur « Publications » ouvert, qui vise `projet`. */
async function clePublications(page: Page, nom: string, projet: string) {
  await page.goto(adminPath("/comptes"));
  await page.getByRole("button", { name: "Connecter Claude" }).click();
  await page.getByLabel("Nom de la clé").fill(nom);
  await page.getByRole("button", { name: "Créer une clé" }).click();
  const token = (await page.getByTestId("mcp-cle-en-clair").textContent())!.trim();
  const url = (await page.locator("pre").filter({ hasText: "claude mcp add" }).textContent())!.match(/jarvia (\S+\/mcp) /)![1];
  await page.getByRole("button", { name: "J’ai copié la clé" }).click();
  const outils = async () =>
    ((await rpc(url, token, "tools/list")).result as unknown as { tools: { name: string }[] }).tools.map((t) => t.name);
  const ferme = await outils();
  const interrupteur = page.getByRole("switch", { name: `Modifications des publications pour ${nom}` });
  await interrupteur.click();
  await expect(interrupteur).toBeChecked();
  const appel = async (name: string, args: Record<string, unknown>) => {
    const r = await rpc(url, token, "tools/call", { name, arguments: { projet, ...args } });
    return { erreur: r.error !== undefined || r.result?.isError === true, texte: r.error?.message ?? r.result?.content?.[0]?.text ?? "" };
  };
  return { appel, outils, ferme };
}

test.describe("MCP — regler_releves", () => {
  test("état, arrêter, même état, défaire (et son refus), journal à l'écran", async ({ page }) => {
    test.setTimeout(150_000);
    const ts = Date.now();
    const slug = `e2e-mcp-releves-${ts}`;
    const nom = `E2E MCP releves ${ts}`;
    const { projectId } = (await admin.mutation(api.projects.e2eEnsureProjectBySlug, {
      secret: E2E_SECRET,
      slug,
      name: nom,
    })) as { projectId: Id<"projects"> };

    try {
      const { appel, outils, ferme } = await clePublications(page, `E2E releves ${ts}`, slug);
      const regler = async (args: Record<string, unknown>) => {
        const r = await appel("regler_releves", args);
        expect(r.erreur, r.texte).toBe(false);
        return JSON.parse(r.texte) as { fait: string; releves: string };
      };
      const journal = async () =>
        (
          JSON.parse((await appel("modifications", { limite: 10 })).texte).modifications as {
            rang: number;
            outil: string;
            etat: string;
          }[]
        ).filter((m) => m.outil === "regler_releves");

      // ── 1. L'interrupteur ouvre l'outil ; l'état sans écrire ─────────────────
      expect(ferme).not.toContain("regler_releves");
      expect(await outils()).toContain("regler_releves");
      expect((await regler({})).releves).toBe("en marche");
      expect((await regler({ actifs: true })).fait).toContain("rien n'a changé");
      expect(await journal()).toEqual([]);

      const pasUnBooleen = await appel("regler_releves", { actifs: "non" });
      expect(pasUnBooleen.erreur).toBe(true);
      expect((await regler({})).releves).toBe("en marche");

      // ── 2. Arrêter ; redemander n'écrit rien ──────────────────────────────────
      const arret = await regler({ actifs: false });
      expect(arret.fait).toBe("Relevés de vues arrêtés : vues et paie figées au dernier relevé");
      expect(arret.releves).toContain("arrêtés depuis le ");
      expect((await regler({ actifs: false })).fait).toContain("rien n'a changé");
      const lignes = await journal();
      expect(lignes).toHaveLength(1);
      expect(lignes[0].etat).toBe("se défait");

      // ── 3. Défaire ────────────────────────────────────────────────────────────
      const defait = await appel("defaire", { rang: lignes[0].rang, outil: "regler_releves" });
      expect(defait.erreur, defait.texte).toBe(false);
      expect((await regler({})).releves).toBe("en marche");

      // Rallumés depuis : défaire l'arrêt n'écrase rien.
      await regler({ actifs: false });
      const { rang } = (await journal())[0];
      await regler({ actifs: true });
      const perime = await appel("defaire", { rang: rang + 1, outil: "regler_releves" });
      expect(perime.erreur).toBe(true);
      expect(perime.texte).toContain("arrêtés ou rallumés depuis");
      expect((await regler({})).releves).toBe("en marche");

      // Le journal de l'écran nomme l'outil dans la langue de l'app.
      await page.reload();
      await page.getByRole("button", { name: "Connecter Claude" }).click();
      await expect(page.getByText("Relevés de vues arrêtés ou rallumés").first()).toBeVisible();
    } finally {
      await admin.mutation(api.projectLifecycle.deleteProject, { projectId, confirmation: nom });
    }
  });
});
