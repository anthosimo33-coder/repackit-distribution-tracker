import { test, expect, adminPath, E2E_PROJECT_SLUG } from "./fixtures/auth-fixture";
import { createE2eClient } from "./helpers/authed-client";
import { createCreatorSession } from "./helpers/creator-client";
import { availableTarget } from "./helpers/targets";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import type { Browser, Page } from "@playwright/test";
import type { ConvexHttpClient } from "convex/browser";
import { config } from "dotenv";

config({ path: ".env.local" });

const envUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!envUrl) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const url: string = envUrl;
const admin = createE2eClient(url);
const DAY = 86_400_000;

/**
 * LE FIL D'UNE MISSION (axe 6, maquettes A1 et A2).
 *
 *  - A1 : une vidéo refusée ouvre sa fiche sur le motif, devenu le premier
 *    message de l'équipe ; « Ok, je la refais » / « Même texte ? » partent en un
 *    tap, le champ « Écrire à l'équipe » aussi ; « Ton script » et « Ta vidéo
 *    refusée » se déplient ; un seul bouton, « Envoyer la nouvelle vidéo ».
 *  - L'équipe lit et répond par Claude : `fils_missions` (les fils qui attendent
 *    une réponse) et `repondre_mission` (interrupteur « Messages ») ; une
 *    réponse ne se défait pas.
 *  - A2 : le fil en plein écran, jour par jour, la ligne de la mission qui
 *    ramène à la fiche, les réponses rapides du moment.
 *  - Aux autres étapes, le champ seul ferme la fiche ; l'admin « voir comme »
 *    lit le fil sans pouvoir écrire ; dix messages en dix minutes au plus ; le
 *    fil part avec la mission.
 */

type Rpc = { result?: { content?: { text: string }[]; isError?: boolean; tools?: { name: string }[] }; error?: { message: string } };
async function rpc(mcpUrl: string, token: string, method: string, params?: unknown): Promise<Rpc> {
  const r = await fetch(mcpUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) }),
  });
  return (await r.json()) as Rpc;
}
const jourParis = (n: number) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(new Date(Date.now() + n * DAY));
const midi = (n: number) => Date.parse(`${jourParis(n)}T10:00:00Z`);

async function uploadFakeVideo(client: ConvexHttpClient): Promise<Id<"_storage">> {
  const uploadUrl = await client.mutation(api.storage.generateUploadUrl, {});
  const res = await fetch(uploadUrl, { method: "POST", headers: { "Content-Type": "video/mp4" }, body: new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70]) });
  if (!res.ok) throw new Error(`upload échoué (HTTP ${res.status})`);
  return ((await res.json()) as { storageId: Id<"_storage"> }).storageId;
}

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

const MOTIF = "Le hook arrive trop tard : dis la première phrase dès la première seconde, face caméra.";
const REPONSE = "Oui, même texte. Juste la première phrase plus tôt.";

test.describe("Fil d'une mission (axe 6)", () => {
  test("A1, Claude répond, A2, champ seul, voir comme, garde-fous, suppression", async ({ page, browser }) => {
    test.setTimeout(240_000);
    const ts = Date.now();
    const P = E2E_PROJECT_SLUG;
    const nom = `Léa Fil ${ts}`;
    const email = `e2e-fil-${ts}@repackit.test`;
    const password = "fil-12345";
    const lea = await createCreatorSession(url, { name: `[E2E_TEST] ${nom}`, email, password });
    const campaignId = await admin.mutation(api.scripts.createCampaign, { name: `[E2E_TEST] Fil ${ts}` });
    for (const [kind, label, content] of [
      ["hook", "Hook 23 h", `Mon mec m'a dit qu'il dormait à 23 h ${ts}`],
      ["hook", "Hook 2 h", `Il like ses photos à 2 h du matin ${ts}`],
      ["flux", "Flux démo", "Tu tapes son pseudo dans l'app, et tu vois les derniers comptes suivis."],
      ["cta", "CTA bio", "Le lien est dans ma bio."],
    ] as const) {
      await admin.mutation(api.scripts.createBrick, { campaignId, kind, label, content });
    }
    const { pricingId } = await admin.mutation(api.pricing.createPricing, {
      name: `[E2E_TEST] Fil ${ts}`,
      montantFixe: 150,
      nbVideosCible: 30,
      tauxCPM: 0,
    });
    const target = await availableTarget({ e2eClient: admin, creatorId: lea.creatorId, platform: "TikTok", handle: `@lea.fil_${ts}` });
    await admin.mutation(api.scripts.assignScriptCampaign, {
      campaignId,
      creatorId: lea.creatorId,
      targets: [target],
      videosPerCreator: 2,
      dueDate: ts + 7 * DAY,
      pricingId,
    });
    const [a, b] = (await admin.query(api.assignments.listAssignments, {}))
      .filter((x) => x.creatorId === lea.creatorId)
      .sort((x, y) => x._creationTime - y._creationTime);
    const A = a._id as Id<"assignments">;
    const B = b._id as Id<"assignments">;
    await admin.mutation(api.assignments.setAssignmentPostDate, { id: A, postDate: midi(1) });
    await admin.mutation(api.assignments.setAssignmentPostDate, { id: B, postDate: midi(2) });
    const hookA = (await lea.client.query(api.assignments.getMyAssignment, { projectId: lea.projectId, id: A }))!.hook!;
    // A : vidéo envoyée puis refusée — le motif devient le premier message.
    await lea.client.mutation(api.assignments.submitVideo, { projectId: lea.projectId, id: A, storageId: await uploadFakeVideo(lea.client), mimeType: "video/mp4" });
    await admin.mutation(api.assignments.reviewVideoReject, { id: A, feedback: MOTIF });
    const fil = async (id: Id<"assignments">) =>
      (await lea.client.query(api.missionThread.getMyMissionThread, { projectId: lea.projectId, id }))!.messages;
    expect((await fil(A)).map((m) => [m.from, m.kind, m.text])).toEqual([["team", "rejection", MOTIF]]);

    // ── A1 : la fiche à refaire s'ouvre sur le fil ───────────────────────────
    const lp = await seConnecter(browser, email, password);
    await lp.goto(`/app/assignments/${A}`);
    await expect(lp.getByTestId("mission-step")).toHaveText("À refaire", { timeout: 20_000 });
    const bloc = lp.getByTestId("mission-thread");
    await expect(bloc.getByTestId("thread-open")).toContainText(/l'équipe /i);
    const motif = bloc.getByTestId("thread-team");
    await expect(motif).toHaveText(MOTIF);
    await expect(motif).toHaveAttribute("data-kind", "rejection");
    expect(await motif.evaluate((e) => getComputedStyle(e).fontSize)).toBe("17px");
    await expect(bloc.getByTestId("thread-quick")).toHaveText(["Ok, je la refais", "Même texte ?"]);
    await expect(bloc.getByPlaceholder("Écrire à l'équipe")).toBeVisible();
    // L'ancien encadré « Vidéo à refaire » a laissé place au fil.
    await expect(lp.getByText("Vidéo à refaire")).toHaveCount(0);
    // « Ton script » et « Ta vidéo refusée » se déplient ; un seul bouton.
    const lignes = lp.getByTestId("redo-rows");
    await expect(lignes.locator("summary")).toHaveText(["Ton script", "Ta vidéo refusée"]);
    await expect(lp.getByTestId("script-sheet")).toBeHidden();
    await lp.getByTestId("redo-script").locator("summary").click();
    await expect(lp.getByTestId("script-sheet")).toBeVisible();
    await expect(lp.getByTestId("send-video")).toHaveText("Envoyer la nouvelle vidéo");

    // Une réponse rapide part en un tap ; les suivantes changent.
    await bloc.getByRole("button", { name: "Même texte ?" }).click();
    await expect(bloc.getByTestId("thread-me")).toHaveText(["Même texte ?"]);
    await expect(bloc.getByTestId("thread-quick")).toHaveText(["Merci !", "C'est envoyé"]);
    // Le champ : Entrée envoie, le champ se vide.
    const champ = bloc.getByTestId("thread-input");
    await expect(bloc.getByTestId("thread-send")).toBeDisabled();
    await champ.fill("Je la refais ce soir.");
    await champ.press("Enter");
    await expect(bloc.getByTestId("thread-me")).toHaveText(["Même texte ?", "Je la refais ce soir."]);
    await expect(champ).toHaveValue("");
    expect((await fil(A)).map((m) => m.from)).toEqual(["team", "creator", "creator"]);

    // ── L'équipe répond par Claude ───────────────────────────────────────────
    const nomCle = `E2E fil ${ts}`;
    await page.goto(adminPath("/comptes"));
    await page.getByRole("button", { name: "Connecter Claude" }).click();
    await page.getByLabel("Nom de la clé").fill(nomCle);
    await page.getByRole("button", { name: "Créer une clé" }).click();
    const token = (await page.getByTestId("mcp-cle-en-clair").textContent())!.trim();
    const mcpUrl = (await page.locator("pre").filter({ hasText: "claude mcp add" }).textContent())!.match(/jarvia (\S+\/mcp) /)![1];
    await page.getByRole("button", { name: "J’ai copié la clé" }).click();
    const noms = async () => ((await rpc(mcpUrl, token, "tools/list")).result?.tools ?? []).map((t) => t.name);
    const appel = async (name: string, args: Record<string, unknown>) => {
      const r = await rpc(mcpUrl, token, "tools/call", { name, arguments: { projet: P, ...args } });
      return { erreur: r.error !== undefined || r.result?.isError === true, texte: r.error?.message ?? r.result?.content?.[0]?.text ?? "" };
    };
    const fils = async (args: Record<string, unknown> = {}) => {
      const r = await appel("fils_missions", { createatrice: nom, ...args });
      expect(r.erreur, r.texte).toBe(false);
      return JSON.parse(r.texte);
    };
    expect(await noms()).toContain("fils_missions");
    expect(await noms()).not.toContain("repondre_mission");

    const attente = await fils();
    expect(attente.total).toBe(1);
    const filA = attente.fils[0];
    expect(filA).toMatchObject({
      createatrice: `[E2E_TEST] ${nom}`,
      langue: "français",
      aRepondre: true,
      mission: { jour: jourParis(1), hook: hookA, statut: "vidéo à refaire" },
      pourRepondre: { createatrice: `[E2E_TEST] ${nom}`, jour: jourParis(1) },
    });
    expect(filA.messages.map((m: { de: string; texte: string }) => [m.de.replace(/ \(.*\)/, ""), m.texte])).toEqual([
      ["équipe — motif du refus", MOTIF],
      ["elle", "Même texte ?"],
      ["elle", "Je la refais ce soir."],
    ]);
    expect(filA.messages[0].le).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    // Sans l'interrupteur « Messages », répondre n'existe pas.
    expect((await appel("repondre_mission", { ...filA.pourRepondre, message: REPONSE })).erreur).toBe(true);

    await page.goto(adminPath("/comptes"));
    await page.getByRole("button", { name: "Connecter Claude" }).click();
    const interrupteur = page.getByRole("switch", { name: `Modifications des messages pour ${nomCle}` });
    await interrupteur.click();
    await expect(interrupteur).toBeChecked();
    expect(await noms()).toContain("repondre_mission");
    expect((await appel("repondre_mission", { ...filA.pourRepondre, message: "   " })).erreur).toBe(true);
    const rep = await appel("repondre_mission", { ...filA.pourRepondre, message: REPONSE });
    expect(rep.erreur, rep.texte).toBe(false);
    expect(JSON.parse(rep.texte).fait).toContain(REPONSE);
    // L'équipe a le dernier mot : le fil sort de « à répondre », reste dans « tous ».
    expect((await fils()).total).toBe(0);
    const tous = await fils({ tous: true });
    expect(tous.fils[0]).toMatchObject({ aRepondre: false });
    expect(tous.fils[0].messages.at(-1)).toMatchObject({ texte: REPONSE });
    expect(tous.fils[0].messages.at(-1).de).toMatch(/^équipe/);
    // Une réponse ne se défait pas.
    const modifs = JSON.parse((await appel("modifications", { limite: 30 })).texte).modifications as { rang: number; outil: string; fait: string }[];
    const ligne = modifs.find((x) => x.outil === "repondre_mission" && x.fait.includes(REPONSE))!;
    expect((await appel("defaire", { rang: ligne.rang, outil: "repondre_mission" })).texte).toContain("un message envoyé ne se reprend pas");
    expect((await fil(A)).map((m) => m.from)).toEqual(["team", "creator", "creator", "team"]);

    // ── Sur la fiche : la réponse de l'équipe, et ce qu'elle a écrit depuis ──
    await expect(bloc.getByTestId("thread-team")).toHaveText([REPONSE]);
    await expect(bloc.getByTestId("thread-me")).toHaveCount(0);

    // ── A2 : le fil en plein écran ────────────────────────────────────────────
    await bloc.getByTestId("thread-open").click();
    await lp.waitForURL(`**/app/assignments/${A}/fil`);
    const ecran = lp.getByTestId("thread-screen");
    await expect(ecran.getByRole("heading", { level: 1 })).toContainText(/l'équipe /i);
    const ligneMission = ecran.getByTestId("thread-mission");
    await expect(ligneMission.getByTestId("thread-mission-step")).toHaveText("À refaire");
    await expect(ligneMission).toContainText(hookA);
    await expect(ecran.getByText(/^Aujourd'hui · \d{2}:\d{2}$/)).toHaveCount(1);
    await expect(ecran.locator("[data-testid=thread-team], [data-testid=thread-me]")).toHaveText([
      MOTIF,
      "Même texte ?",
      "Je la refais ce soir.",
      REPONSE,
    ]);
    await expect(ecran.getByTestId("thread-quick")).toHaveText(["Merci !", "C'est envoyé"]);
    await ecran.getByRole("button", { name: "Merci !" }).click();
    await expect(ecran.getByTestId("thread-me").last()).toHaveText("Merci !");
    await ecran.getByRole("link", { name: "Retour à la mission" }).click();
    await lp.waitForURL(`**/app/assignments/${A}`);

    // ── B, à tourner : le champ seul ferme la fiche ───────────────────────────
    await lp.goto(`/app/assignments/${B}`);
    await expect(lp.getByTestId("mission-step")).toHaveText("À tourner", { timeout: 20_000 });
    const blocB = lp.getByTestId("mission-thread");
    await expect(blocB.getByTestId("thread-open")).toHaveCount(0);
    await expect(blocB.getByTestId("thread-quick")).toHaveCount(0);
    await expect(lp.getByTestId("redo-rows")).toHaveCount(0);
    await blocB.getByTestId("thread-input").fill("Je peux la tourner dehors ?");
    await blocB.getByTestId("thread-send").click();
    await expect(blocB.getByTestId("thread-me")).toHaveText(["Je peux la tourner dehors ?"]);
    // Personne de l'équipe n'a encore écrit : le fil est signé par le projet.
    await expect(blocB.getByTestId("thread-open")).toContainText("L'équipe ");
    // À répondre : B (le plus récent), puis A, où « Merci ! » a eu le dernier mot.
    expect((await fils()).fils.map((f: { mission: { jour: string } }) => f.mission.jour)).toEqual([jourParis(2), jourParis(1)]);

    // ── Voir comme : le fil se lit, rien ne s'écrit ───────────────────────────
    await page.goto(`/admin/voir/${P}/${lea.creatorId}/assignments/${A}`);
    const vu = page.getByTestId("mission-thread");
    await expect(vu.getByTestId("thread-team")).toHaveText([REPONSE], { timeout: 20_000 });
    await expect(vu.getByTestId("thread-input")).toHaveCount(0);
    await expect(vu.getByTestId("thread-quick")).toHaveCount(0);
    await vu.getByTestId("thread-open").click();
    await page.waitForURL(`**/admin/voir/${P}/${lea.creatorId}/assignments/${A}/fil`);
    await expect(page.getByTestId("thread-screen").getByTestId("thread-me")).toHaveCount(3);
    await expect(page.getByTestId("thread-input")).toHaveCount(0);

    // ── Garde-fous serveur ────────────────────────────────────────────────────
    const envoi = (id: Id<"assignments">, text: string) =>
      lea.client.mutation(api.missionThread.sendMyMissionMessage, { projectId: lea.projectId, id, text });
    await expect(envoi(B, "   ")).rejects.toThrow(/ERR_MISSION_MESSAGE_INVALID|1 à 1000/);
    await expect(envoi(B, "x".repeat(1001))).rejects.toThrow(/ERR_MISSION_MESSAGE_INVALID|1 à 1000/);
    // Dix messages en dix minutes par mission : B en a un, neuf passent encore.
    for (let i = 0; i < 9; i++) await envoi(B, `Message ${i}`);
    await expect(envoi(B, "Un de trop")).rejects.toThrow(/ERR_MISSION_MESSAGE_TOO_MANY|Pas plus de 10/);
    // Une autre créatrice ne lit ni n'écrit sur le fil de Léa.
    const ines = await createCreatorSession(url, { name: `[E2E_TEST] Inès Fil ${ts}`, email: `e2e-fil-ines-${ts}@repackit.test`, password: "ines-12345" });
    expect(await ines.client.query(api.missionThread.getMyMissionThread, { projectId: ines.projectId, id: A })).toBeNull();
    await expect(
      ines.client.mutation(api.missionThread.sendMyMissionMessage, { projectId: ines.projectId, id: A, text: "Coucou" }),
    ).rejects.toThrow(/ERR_ASSIGNMENT_NOT_FOUND|introuvable/);

    // ── Renvoyée, la vidéo quitte « à refaire » ; le motif reste en tête du fil.
    await lea.client.mutation(api.assignments.submitVideo, { projectId: lea.projectId, id: A, storageId: await uploadFakeVideo(lea.client), mimeType: "video/mp4" });
    const apres = await fil(A);
    expect(apres[0]).toMatchObject({ from: "team", kind: "rejection", text: MOTIF });
    expect(apres.map((m) => m.text)).toEqual([MOTIF, "Même texte ?", "Je la refais ce soir.", REPONSE, "Merci !"]);

    // ── Le fil part avec la mission ───────────────────────────────────────────
    await admin.mutation(api.assignments.deleteAssignment, { id: B });
    const restants = (await fils({ tous: true })).fils.map((f: { mission: { jour: string } }) => f.mission.jour);
    expect(restants).toEqual([jourParis(1)]);
  });
});
