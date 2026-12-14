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
 * OUTIL MCP `regler_notifications` — les notifications Telegram de l'équipe,
 * par Claude, sous leur propre interrupteur « Notifications ».
 *
 * Ce que la spec tient :
 *  1. l'interrupteur ouvre l'outil ; sans « evenements », l'état sans écrire ;
 *  2. il écrit par le cœur de l'écran : seuls les événements demandés
 *     changent, le canal (destinataire, heure du bilan) reste tel quel ; un
 *     nom ambigu est refusé sans rien écrire ; un projet sans canal aussi ;
 *  3. `defaire` remet les événements d'avant ; il refuse si l'un a été
 *     rebasculé depuis à l'écran — rien n'est écrasé.
 *
 * Aucun message ne part : le jeton du bot est absent du déploiement de test.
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

/** Une clé créée dans l'écran, interrupteur « Notifications » ouvert, qui vise `projet`. */
async function cleNotifications(page: Page, nom: string, projet: string) {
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
  const interrupteur = page.getByRole("switch", { name: `Modifications des notifications pour ${nom}` });
  await interrupteur.click();
  await expect(interrupteur).toBeChecked();
  const appel = async (name: string, args: Record<string, unknown>) => {
    const r = await rpc(url, token, "tools/call", { name, arguments: { projet, ...args } });
    return { erreur: r.error !== undefined || r.result?.isError === true, texte: r.error?.message ?? r.result?.content?.[0]?.text ?? "" };
  };
  return { appel, outils, ferme };
}

test.describe("MCP — regler_notifications", () => {
  test("état, allumer, refus, défaire (et son refus)", async ({ page }) => {
    test.setTimeout(150_000);
    const ts = Date.now();
    const slug = `e2e-mcp-notif-${ts}`;
    const nom = `E2E MCP notif ${ts}`;
    const { projectId } = (await admin.mutation(api.projects.e2eEnsureProjectBySlug, {
      secret: E2E_SECRET,
      slug,
      name: nom,
    })) as { projectId: Id<"projects"> };
    const reglages = async () => (await admin.query(api.notifications.getNotifySettings, { projectId }))!;
    const CANAL = { projectId, chatId: "-1001234567890", eveningHourParis: 20 };

    try {
      // Le canal du projet, branché à l'écran : un seul événement allumé.
      await admin.mutation(api.notifications.setNotifySettings, { ...CANAL, enabledEvents: ["video_submitted"] });

      const { appel, outils, ferme } = await cleNotifications(page, `E2E notif ${ts}`, slug);
      // ── 1. L'interrupteur ouvre l'outil ; l'état sans écrire ─────────────────
      expect(ferme).not.toContain("regler_notifications");
      expect(await outils()).toContain("regler_notifications");

      const etat = await appel("regler_notifications", {});
      expect(etat.erreur, etat.texte).toBe(false);
      const lu = JSON.parse(etat.texte) as { fait: string; evenements: { cle: string; allumee: boolean }[] };
      expect(lu.fait).toBe("État des notifications : rien n'a été écrit.");
      expect(lu.evenements.filter((e) => e.allumee).map((e) => e.cle)).toEqual(["video_submitted"]);

      // ── 2. Écrire, par le cœur de l'écran ─────────────────────────────────────
      const allume = await appel("regler_notifications", {
        evenements: ["« Litige bancaire Whop »", "digest_pay_cycles"],
        allumees: true,
      });
      expect(allume.erreur, allume.texte).toBe(false);
      expect(JSON.parse(allume.texte).fait).toBe("Notifications allumées : « Litige bancaire Whop », « Cycles de paiement dus »");
      let r = await reglages();
      expect(r.enabledEvents).toEqual(["video_submitted", "whop_dispute", "digest_pay_cycles"]);
      // Le canal n'a pas bougé.
      expect(r.chatId).toBe(CANAL.chatId);
      expect(r.eveningHourParis).toBe(20);

      const deja = await appel("regler_notifications", { evenements: ["Vidéo soumise"], allumees: true });
      expect(deja.erreur, deja.texte).toBe(false);
      expect(JSON.parse(deja.texte).fait).toBe("« Vidéo soumise » : déjà allumée — rien n'a changé.");

      // Tout ou rien : un nom ambigu, et l'autre n'est pas écrit non plus.
      const ambigu = await appel("regler_notifications", { evenements: ["Recrues à trancher", "vidéo"], allumees: true });
      expect(ambigu.erreur).toBe(true);
      expect(ambigu.texte).toContain("désigne plusieurs événements");
      expect((await reglages()).enabledEvents).not.toContain("digest_recrues_a_trancher");

      // ── 3. Défaire ────────────────────────────────────────────────────────────
      const journal = async () =>
        JSON.parse((await appel("modifications", { limite: 10 })).texte).modifications as {
          rang: number;
          outil: string;
          etat: string;
        }[];
      const [derniere] = (await journal()).filter((m) => m.outil === "regler_notifications");
      expect(derniere.etat).toBe("se défait");
      const defait = await appel("defaire", { rang: derniere.rang, outil: "regler_notifications" });
      expect(defait.erreur, defait.texte).toBe(false);
      r = await reglages();
      expect(r.enabledEvents).toEqual(["video_submitted"]);
      expect(r.eveningHourParis).toBe(20);

      // Rebasculé à l'écran depuis : défaire n'écrase rien.
      const eteint = await appel("regler_notifications", { evenements: ["Vidéo soumise"], allumees: false });
      expect(JSON.parse(eteint.texte).fait).toBe("Notification éteinte : « Vidéo soumise »");
      await admin.mutation(api.notifications.setNotifySettings, { ...CANAL, enabledEvents: ["video_submitted"] });
      const rang = (await journal()).find((m) => m.outil === "regler_notifications")!.rang;
      const perime = await appel("defaire", { rang, outil: "regler_notifications" });
      expect(perime.erreur).toBe(true);
      expect(perime.texte).toContain("Rebasculé depuis à l'écran : « Vidéo soumise »");
      expect((await reglages()).enabledEvents).toEqual(["video_submitted"]);

      // Sans canal branché : refusé, rien n'est écrit.
      await admin.mutation(api.notifications.setNotifySettings, { projectId, chatId: "", enabledEvents: [] });
      const sansCanal = await appel("regler_notifications", { evenements: ["Vidéo soumise"], allumees: true });
      expect(sansCanal.erreur).toBe(true);
      expect(sansCanal.texte).toContain("n'est pas branché");
      expect((await reglages()).configured).toBe(false);
    } finally {
      await admin.mutation(api.projectLifecycle.deleteProject, { projectId, confirmation: nom });
    }
  });
});

/**
 * OUTIL MCP `envoyer_telegram` — un texte libre dans le groupe de l'équipe (le
 * bilan du lundi). Le déploiement de test n'a pas le jeton du bot : la spec
 * tient le câblage et chaque refus ; aucun ne part, aucun n'est au journal.
 */
test.describe("MCP — envoyer_telegram", () => {
  test("ouvert par l'interrupteur ; refus sans canal, avec un email, sans jeton", async ({ page }) => {
    test.setTimeout(150_000);
    const ts = Date.now();
    const slug = `e2e-mcp-tg-${ts}`;
    const nom = `E2E MCP tg ${ts}`;
    const { projectId } = (await admin.mutation(api.projects.e2eEnsureProjectBySlug, {
      secret: E2E_SECRET,
      slug,
      name: nom,
    })) as { projectId: Id<"projects"> };

    try {
      const { appel, outils, ferme } = await cleNotifications(page, `E2E tg ${ts}`, slug);
      expect(ferme).not.toContain("envoyer_telegram");
      expect(await outils()).toContain("envoyer_telegram");

      // Pas de canal branché : refusé avant tout envoi.
      const sansCanal = await appel("envoyer_telegram", { message: "Bilan de la semaine" });
      expect(sansCanal.erreur).toBe(true);
      expect(sansCanal.texte).toContain("n'est pas branché");
      expect(sansCanal.texte).toContain("Rien n'est parti.");

      await admin.mutation(api.notifications.setNotifySettings, { projectId, chatId: "-1001234567890", enabledEvents: [] });
      const email = await appel("envoyer_telegram", { message: "Écrire à prenom.nom@example.com" });
      expect(email.erreur).toBe(true);
      expect(email.texte).toContain("adresse email");

      // Canal branché, mais pas de jeton sur ce déploiement : rien ne part.
      const sansJeton = await appel("envoyer_telegram", { message: "**Bilan** : revenu net 1 234,56 €" });
      expect(sansJeton.erreur).toBe(true);
      expect(sansJeton.texte).toContain("n'est pas actif sur ce déploiement");

      // Aucun de ces refus n'est noté au journal.
      const journal = JSON.parse((await appel("modifications", { limite: 10 })).texte).modifications as { outil: string }[];
      expect(journal.filter((m) => m.outil === "envoyer_telegram")).toEqual([]);
    } finally {
      await admin.mutation(api.projectLifecycle.deleteProject, { projectId, confirmation: nom });
    }
  });
});
