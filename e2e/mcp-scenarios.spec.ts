import path from "node:path";
import { readFileSync } from "node:fs";
import { test, expect, adminPath, E2E_PROJECT_SLUG } from "./fixtures/auth-fixture";
import type { Page } from "@playwright/test";
import { createE2eClient } from "./helpers/authed-client";
import { createCreatorSession } from "./helpers/creator-client";
import { availableTarget } from "./helpers/targets";
import { api } from "../convex/_generated/api";
import { config } from "dotenv";

config({ path: ".env.local" });

const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!convexUrl) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const admin = createE2eClient(convexUrl);
const BIBLE_C2 = JSON.parse(
  readFileSync(path.resolve(__dirname, "../docs/scenarios/bibles/bible_C2.json"), "utf8"),
) as Record<string, unknown>;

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
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(new Date(Date.now() + n * 86_400_000));

/** Une clé créée dans l'écran, interrupteur « Scripts » allumé (et « Missions » si demandé). */
async function cle(page: Page, nom: string, missions = false) {
  await page.goto(adminPath("/comptes"));
  await page.getByRole("button", { name: "Connecter Claude" }).click();
  await page.getByLabel("Nom de la clé").fill(nom);
  await page.getByRole("button", { name: "Créer une clé" }).click();
  const token = (await page.getByTestId("mcp-cle-en-clair").textContent())!.trim();
  const url = (await page.locator("pre").filter({ hasText: "claude mcp add" }).textContent())!.match(/jarvia (\S+\/mcp) /)![1];
  await page.getByRole("button", { name: "J’ai copié la clé" }).click();
  const noms = async () => ((await rpc(url, token, "tools/list")).result?.tools ?? []).map((t) => t.name);
  // Lecture : toujours là ; écriture : seulement avec l'interrupteur.
  expect(await noms()).toEqual(expect.arrayContaining(["scenarios", "lire_scenario", "tester_scenario"]));
  expect(await noms()).not.toContain("creer_scenario");
  const interrupteur = page.getByRole("switch", { name: `Modifications des scripts pour ${nom}` });
  await interrupteur.click();
  await expect(interrupteur).toBeChecked();
  expect(await noms()).toEqual(
    expect.arrayContaining(["creer_scenario", "modifier_scenario", "activer_scenario", "supprimer_scenario", "ajouter_notifs"]),
  );
  // Le thème se choisit à l'assignation : plus d'outil pour le régler sur une campagne.
  expect(await noms()).not.toContain("scenarios_campagne");
  if (missions) {
    const m = page.getByRole("switch", { name: `Modifications des missions pour ${nom}` });
    await m.click();
    await expect(m).toBeChecked();
  }
  await page.keyboard.press("Escape");
  const appel = async (name: string, args: Record<string, unknown>) => {
    const r = await rpc(url, token, "tools/call", { name, arguments: { projet: E2E_PROJECT_SLUG, ...args } });
    return { erreur: r.error !== undefined || r.result?.isError === true, texte: r.error?.message ?? r.result?.content?.[0]?.text ?? "" };
  };
  const defaire = async (outil: string) => {
    const liste = JSON.parse((await appel("modifications", { limite: 30 })).texte).modifications as { rang: number; outil: string; etat: string }[];
    const cible = liste.find((m) => m.outil === outil && m.etat === "se défait");
    expect(cible, `aucune modification « ${outil} » défaisable`).toBeDefined();
    return appel("defaire", { rang: cible!.rang, outil });
  };
  return { appel, defaire };
}

/**
 * SCÉNARIOS PAR CLAUDE (étape 4) — créer une bible (vérifiée champ
 * par champ), la lire, la tester pour un prénom (stats + liens qui génèrent et
 * téléchargent la conv dans le navigateur), l'activer, cocher son thème sur une
 * campagne — et tout défaire. Plus les deux trous comblés : `ajouter_notifs` et
 * les champs du hook libre sur `ajouter_hooks`.
 */
test.describe("MCP — scénarios de conversation", () => {
  test("créer, lire, tester (lien = téléchargement), modifier, archiver — et défaire", async ({ page }) => {
    test.setTimeout(240_000);
    const ts = Date.now();
    const { appel, defaire } = await cle(page, `E2E scénarios ${ts}`);
    const code = `K${ts.toString(36).toUpperCase()}`.slice(0, 12);
    const theme = `Il revient ${ts}`;

    // ── Une bible fausse est refusée, champ par champ, sans rien écrire.
    const fausse = await appel("creer_scenario", { bible: { ...BIBLE_C2, id: code, type: "voisin" }, theme });
    expect(fausse.erreur).toBe(true);
    expect(fausse.texte).toContain("Bible refusée");
    expect(fausse.texte).toContain("type : type");

    // ── Créée (tirée dès qu'une assignation choisit son thème), désignée par son code.
    const cree = await appel("creer_scenario", { bible: { ...BIBLE_C2, id: code }, theme });
    expect(cree.erreur, cree.texte).toBe(false);
    const c = JSON.parse(cree.texte) as { fait: string; code: string; lien: string; pourDefaire: string };
    expect(c.code).toBe(code);
    expect(c.fait).toContain("créé, thème");
    expect(c.lien).toMatch(new RegExp(`/admin/${E2E_PROJECT_SLUG}/scenarios/`));

    const liste = JSON.parse((await appel("scenarios", {})).texte) as { themes: string[]; scenarios: { code: string; statut: string; theme: string }[] };
    expect(liste.scenarios.find((s) => s.code === code)).toMatchObject({ statut: "actif", theme });
    expect(liste.themes).toContain(theme);
    const lu = JSON.parse((await appel("lire_scenario", { scenario: code.toLowerCase() })).texte) as { bible: { id: string; lui: string } };
    expect(lu.bible.id).toBe(code);
    expect(lu.bible.lui).toBe("Yanis");

    // ── Tester : le moteur des missions, dates de la bible → l'écran choc tel qu'écrit.
    const t = JSON.parse((await appel("tester_scenario", { scenario: code, prenom: "Kelly", dates: "bible" })).texte) as {
      fichier: string;
      stats: { messages: number; record: { jour: string } };
      fin: string[];
      liens: { txt: string; zip: string; png?: string };
    };
    expect(t.fichier).toBe("WhatsApp Chat - Kelly, Yanis.txt");
    expect(t.stats.messages).toBeGreaterThan(5_300);
    expect(t.stats.messages).toBeLessThan(6_500);
    expect(t.stats.record.jour).toBe("2026-02-14");
    expect(t.fin).toHaveLength(5);
    expect(t.fin.at(-1)).toMatch(/22:33:05\] Kelly: t'as raison pardon$/);
    expect(t.liens.zip).toContain("telecharger=zip");
    expect(t.liens.png).toBeUndefined();
    expect(t.liens.txt).toContain("tester=Kelly");
    expect(t.liens.txt).toContain("telecharger=txt");

    // Le lien télécharge CETTE conv à l'ouverture, puis quitte `telecharger`.
    const telechargement = page.waitForEvent("download");
    await page.goto(t.liens.txt.replace(/^https?:\/\/[^/]+/, ""));
    const fichier = await telechargement;
    expect(fichier.suggestedFilename()).toBe("WhatsApp Chat - Kelly, Yanis.txt");
    const texte = readFileSync((await fichier.path())!, "utf8");
    expect(texte.trimEnd().split(/\r?\n/).at(-1)).toBe(t.fin.at(-1));
    await expect(page).not.toHaveURL(/telecharger=/);
    await expect(page.getByTestId("scenario-stats")).toContainText("Kelly");

    // ── Modifier le thème, puis défaire : le thème d'avant revient.
    const autre = `Autre ${ts}`;
    const modif = await appel("modifier_scenario", { scenario: code, theme: autre });
    expect(modif.erreur, modif.texte).toBe(false);
    const scenarioDb = async () => (await admin.query(api.scenarios.listScenarios, {})).find((s) => s.code === code);
    expect((await scenarioDb())?.theme).toBe(autre);
    expect((await defaire("modifier_scenario")).erreur).toBe(false);
    expect((await scenarioDb())?.theme).toBe(theme);

    // ── Archiver, puis défaire : remis en service.
    const deja = JSON.parse((await appel("activer_scenario", { scenario: code, statut: "actif" })).texte) as { fait: string };
    expect(deja.fait).toContain("déjà « actif »");
    expect((await appel("activer_scenario", { scenario: code, statut: "archive" })).erreur).toBe(false);
    expect((await scenarioDb())?.statut).toBe("archive");
    expect((await defaire("activer_scenario")).erreur).toBe(false);
    expect((await scenarioDb())?.statut).toBe("actif");

    // ── Défaire la création : supprimé (aucune mission ne l'a reçu).
    expect((await defaire("creer_scenario")).erreur).toBe(false);
    expect(await scenarioDb()).toBeUndefined();

    // ── Supprimer, puis défaire : recréé tel quel (même code, même thème).
    expect((await appel("creer_scenario", { bible: { ...BIBLE_C2, id: code }, theme })).erreur).toBe(false);
    const sup = await appel("supprimer_scenario", { scenario: code });
    expect(sup.erreur, sup.texte).toBe(false);
    expect(await scenarioDb()).toBeUndefined();
    expect((await defaire("supprimer_scenario")).erreur).toBe(false);
    expect(await scenarioDb()).toMatchObject({ code, theme, statut: "actif" });
    expect((await appel("supprimer_scenario", { scenario: code })).erreur).toBe(false);
  });

  test("assigner_scripts avec « conversation » : chaque vidéo reçoit un scénario du thème", async ({ page }) => {
    test.setTimeout(180_000);
    const ts = Date.now();
    const { appel } = await cle(page, `E2E assign conv ${ts}`, true);
    const theme = `Il revient ${ts}`;
    const scenarioId = await admin.mutation(api.scenarios.creerScenario, {
      bible: JSON.stringify({ ...BIBLE_C2, id: `R${ts.toString(36).toUpperCase()}`.slice(0, 12) }, null, 2),
      theme,
    });
    const campagne = `[E2E_TEST] Assign conv ${ts}`;
    const campaignId = await admin.mutation(api.scripts.createCampaign, { name: campagne });
    for (const [kind, content] of [
      ["hook", `4 ans de situationship et je découvre ÇA ${ts}`],
      ["hook", `Ce site va RUINER tellement de couples ${ts}`],
      ["flux", `Montre la conv, puis importe-la ${ts}`],
      ["cta", `Le site est en bio 💬 ${ts}`],
    ] as const) {
      await admin.mutation(api.scripts.createBrick, { campaignId, kind, label: kind, content });
    }
    const bareme = `[E2E_TEST] Barème conv ${ts}`;
    await admin.mutation(api.pricing.createPricing, { name: bareme, montantFixe: 100, nbVideosCible: 10, tauxCPM: 2 });
    const nom = `Kelly Martin ${ts}`;
    const kelly = await createCreatorSession(convexUrl!, {
      name: `[E2E_TEST] ${nom}`,
      email: `e2e-mcp-conv-${ts}@repackit.test`,
      password: "kelly-12345",
    });
    await availableTarget({ e2eClient: admin, creatorId: kelly.creatorId, platform: "TikTok", handle: `@kellymartin${ts}` });
    const assigner = { campagne, createatrices: [nom], jours: [jourParis(3)], bareme };

    // Un thème qu'aucun scénario n'a : refusé, rien de créé.
    const inconnu = await appel("assigner_scripts", { ...assigner, conversation: `Inventé ${ts}` });
    expect(inconnu.texte).toContain(`Inventé ${ts}`);
    const missions = async () =>
      (await admin.query(api.assignments.listAssignments, {})).filter((a) => a.scriptCombo?.campaignId === campaignId);
    expect(await missions()).toHaveLength(0);

    // Le bon thème (casse libre) : la mission reçoit son scénario.
    const ok = await appel("assigner_scripts", { ...assigner, conversation: theme.toUpperCase() });
    expect(ok.erreur, ok.texte).toBe(false);
    expect(ok.texte).toContain(`conversation WhatsApp « ${theme.toUpperCase()} »`);
    expect((await missions()).map((m) => m.scenarioId)).toEqual([scenarioId]);
    // Le planning dit quelle conv la mission a reçue.
    const planning = JSON.parse((await appel("planning", { createatrice: nom, jours: 10 })).texte) as Record<string, unknown>;
    expect(JSON.stringify(planning)).toContain(`"conversation":"R${ts.toString(36).toUpperCase()}`.slice(0, 26));
  });

  test("ajouter_notifs (désactivées, doublons, défaire) et hook libre par `exemples`", async ({ page }) => {
    test.setTimeout(150_000);
    const ts = Date.now();
    const { appel, defaire } = await cle(page, `E2E notifs ${ts}`);
    const nom = `[E2E_TEST] Notifs MCP ${ts}`;
    const campaignId = await admin.mutation(api.scripts.createCampaign, { name: nom });
    const briques = async (kind: string) =>
      (await admin.query(api.scripts.getCampaign, { id: campaignId }))!.bricks.filter((b) => b.kind === kind);

    const n = await appel("ajouter_notifs", {
      campagne: nom,
      notifs: [{ texte: `Yanis : « t'es où ? » ${ts}` }, { texte: `Maman : appelle-moi ${ts}`, consigne: "En haut de l'écran" }],
    });
    expect(n.erreur, n.texte).toBe(false);
    const r = JSON.parse(n.texte) as { fait: string; attention?: string };
    expect(r.fait).toContain("2 notifs ajoutées (désactivées)");
    expect(r.attention).toContain("Notif dans la vidéo");
    const notifs = await briques("notif");
    expect(notifs.map((b) => b.active)).toEqual([false, false]);
    expect(notifs.find((b) => b.content.startsWith("Maman"))?.instruction).toBe("En haut de l'écran");
    const doublon = JSON.parse((await appel("ajouter_notifs", { campagne: nom, notifs: [{ texte: `yanis : « T'ES OÙ ? » ${ts}` }] })).texte);
    expect(doublon.dejaPresents).toHaveLength(1);
    expect((await defaire("ajouter_notifs")).erreur).toBe(false);
    expect(await briques("notif")).toHaveLength(0);

    // Hook libre : `exemples` (nom de la spec) rend le hook libre et garde les exemples.
    const h = await appel("ajouter_hooks", {
      campagne: nom,
      hooks: [{ texte: `Il m'a remplacée en 3 jours ${ts}`, direction: "Le choc de la découverte", exemples: [`3 jours. Trois. ${ts}`] }],
    });
    expect(h.erreur, h.texte).toBe(false);
    const [hook] = await briques("hook");
    expect(hook).toMatchObject({ libre: true, direction: "Le choc de la découverte", autresExemples: [`3 jours. Trois. ${ts}`] });
  });

  /**
   * « Active tout et allume la notif » (01/12/2026) : les deux gestes manquaient
   * à Claude. `activer_briques` prend le rôle notif ; `allumer_notif` bascule
   * l'interrupteur de la campagne et DIT quand l'assignation sera refusée. Les
   * deux se défont.
   */
  test("notif d'une campagne : activer_briques role notif, allumer_notif, défaire", async ({ page }) => {
    test.setTimeout(150_000);
    const ts = Date.now();
    const { appel, defaire } = await cle(page, `E2E notif campagne ${ts}`);
    const nom = `[E2E_TEST] Démo muette notif ${ts} 🇫🇷`;
    const campaignId = await admin.mutation(api.scripts.createCampaign, { name: nom });
    const campagne = async () => (await admin.query(api.scripts.getCampaign, { id: campaignId }))!;
    const actives = async () => (await campagne()).bricks.filter((b) => b.kind === "notif").map((b) => b.active);
    const ajout = await appel("ajouter_notifs", {
      campagne: nom,
      notifs: [{ texte: `Yanis : « t'es où ? » 👀 ${ts}` }, { texte: `Maman : rappelle-moi stp ${ts}` }],
    });
    expect(ajout.erreur, ajout.texte).toBe(false);
    expect(await actives()).toEqual([false, false]);

    // Allumée sans notif active : fait, et la réponse dit que l'assignation sera refusée.
    const allume = await appel("allumer_notif", { campagne: nom, allumee: true });
    expect(allume.erreur, allume.texte).toBe(false);
    const a = JSON.parse(allume.texte) as { fait: string; attention?: string; notifsActives: number };
    expect(a.fait).toContain("« Notif dans la vidéo » allumée (aucune notif active)");
    expect(a.attention).toContain("ERR_NO_ACTIVE_NOTIF");
    expect(a.notifsActives).toBe(0);
    expect((await campagne()).notifEnabled).toBe(true);
    expect(JSON.parse((await appel("allumer_notif", { campagne: nom, allumee: true })).texte).fait).toContain("rien n'a changé");

    // Les notifs s'activent par activer_briques, rôle écrit comme Claude l'écrit.
    const active = await appel("activer_briques", { campagne: nom, briques: ["Yanis", "Maman"], role: "Notif", actif: true });
    expect(active.erreur, active.texte).toBe(false);
    const r = JSON.parse(active.texte) as { fait: string; attention?: string };
    expect(r.fait).toContain("2 briques activées");
    expect(r.fait).toContain("notif « Yanis");
    expect(r.attention).toBeUndefined();
    expect(await actives()).toEqual([true, true]);

    // Sans rôle aussi : la notif est désignable. Les éteindre toutes, notif allumée : le refus est dit.
    const coupe = await appel("activer_briques", { campagne: nom, briques: ["Yanis", "Maman"], actif: false });
    expect(coupe.erreur, coupe.texte).toBe(false);
    expect(JSON.parse(coupe.texte).attention).toContain("ERR_NO_ACTIVE_NOTIF");
    expect(await actives()).toEqual([false, false]);
    expect((await appel("activer_briques", { campagne: nom, briques: ["Yanis"], role: "pub", actif: true })).texte).toContain(
      "hook, flux, cta ou notif",
    );

    // Défaire : les notifs reviennent actives, puis la campagne revient éteinte.
    expect((await defaire("activer_briques")).erreur).toBe(false);
    expect(await actives()).toEqual([true, true]);
    const d = await defaire("allumer_notif");
    expect(d.erreur, d.texte).toBe(false);
    expect((await campagne()).notifEnabled).toBe(false);
  });

  /**
   * `supprimer_briques` (01/12/2026) : retirer UNE brique d'un lot ajouté, là où
   * `defaire` de l'ajout retirerait tout le lot. Plus strict que l'écran : une
   * brique active ou déjà tirée dans une mission est refusée, raison dite.
   */
  test("supprimer_briques : garde (active, tirée), une seule du lot, défaire la recrée à l'identique", async ({ page }) => {
    test.setTimeout(180_000);
    const ts = Date.now();
    const { appel, defaire } = await cle(page, `E2E suppr ${ts}`, true);
    const campagne = `[E2E_TEST] Démo muette suppr ${ts} 🇫🇷`;
    const campaignId = await admin.mutation(api.scripts.createCampaign, { name: campagne });
    for (const [kind, label, content] of [
      ["hook", "HOOK DÉMO", `Regarde ce qu'il fait à 3 h du mat ${ts}`],
      ["flux", "LE MUR DE POST-ITS", `Montre le mur de post-its, puis l'onglet ${ts}`],
      ["cta", "CTA BIO", `Le lien est en bio ${ts}`],
    ] as const) {
      await admin.mutation(api.scripts.createBrick, { campaignId, kind, label, content });
    }
    const bareme = `[E2E_TEST] Barème suppr ${ts}`;
    await admin.mutation(api.pricing.createPricing, { name: bareme, montantFixe: 100, nbVideosCible: 10, tauxCPM: 2 });
    const nom = `Jade Rouby ${ts}`;
    const jade = await createCreatorSession(convexUrl!, {
      name: `[E2E_TEST] ${nom}`,
      email: `e2e-mcp-suppr-${ts}@repackit.test`,
      password: "jade-123456",
    });
    await availableTarget({ e2eClient: admin, creatorId: jade.creatorId, platform: "TikTok", handle: `@jaderouby${ts}` });
    const briques = async () => (await admin.query(api.scripts.getCampaign, { id: campaignId }))!.bricks;

    // La mission tire « LE MUR DE POST-ITS », seul flux actif.
    const assigne = await appel("assigner_scripts", { campagne, createatrices: [nom], jours: [jourParis(3)], bareme });
    expect(assigne.erreur, assigne.texte).toBe(false);
    // Deux flux ajoutés par Claude, désactivés : on n'en gardera qu'un.
    const ajout = await appel("ajouter_flux_cta", {
      campagne,
      role: "flux",
      briques: [{ texte: `3 H DU MAT : l'écran s'allume ${ts}`, consigne: "Plan serré sur le téléphone" }, { texte: `LA TENUE DE BOULOT : elle se change ${ts}` }],
    });
    expect(ajout.erreur, ajout.texte).toBe(false);
    const flux3h = (await briques()).find((b) => b.content.startsWith("3 H DU MAT"))!;

    // Garde : active, et tirée dans une mission — les deux raisons dites.
    const active = await appel("supprimer_briques", { campagne, briques: ["MUR DE POST-ITS"] });
    expect(active.erreur).toBe(true);
    expect(active.texte).toContain("encore active");
    expect(active.texte).toContain("tirée dans 1 mission");
    // Désactivée, elle reste refusée (la mission porte ses stats) ; tout ou rien : « 3 H DU MAT » reste aussi.
    expect((await appel("activer_briques", { campagne, briques: ["MUR DE POST-ITS"], actif: false })).erreur).toBe(false);
    const tiree = await appel("supprimer_briques", { campagne, briques: ["MUR DE POST-ITS", "3 H DU MAT"], role: "flux" });
    expect(tiree.erreur).toBe(true);
    expect(tiree.texte).toContain("tirée dans 1 mission");
    expect(tiree.texte).not.toContain("encore active");
    expect((await briques()).filter((b) => b.kind === "flux")).toHaveLength(3);
    expect((await appel("supprimer_briques", { campagne, briques: [`Introuvable ${ts}`] })).texte).toContain("aucune brique");

    // Une seule brique du lot : l'autre reste.
    const ok = await appel("supprimer_briques", { campagne, briques: ["3 H DU MAT"], role: "Flux" });
    expect(ok.erreur, ok.texte).toBe(false);
    expect(JSON.parse(ok.texte).fait).toContain("1 brique supprimée — flux « 3 H DU MAT");
    expect((await briques()).some((b) => b.content === flux3h.content)).toBe(false);
    expect((await briques()).some((b) => b.content.startsWith("LA TENUE DE BOULOT"))).toBe(true);

    // Défaire : recréée à l'identique — texte, consigne, libellé, état, rôle, campagne, place.
    const d = await defaire("supprimer_briques");
    expect(d.erreur, d.texte).toBe(false);
    const recreee = (await briques()).find((b) => b.content === flux3h.content)!;
    expect(recreee._id).not.toBe(flux3h._id);
    expect(recreee).toMatchObject({
      kind: "flux",
      campaignId,
      label: flux3h.label,
      content: flux3h.content,
      instruction: "Plan serré sur le téléphone",
      active: false,
      createdAt: flux3h.createdAt,
    });

    // Une brique au même texte remise depuis : défaire refuse, et le dit.
    expect((await appel("supprimer_briques", { campagne, briques: ["3 H DU MAT"] })).erreur).toBe(false);
    expect((await appel("ajouter_flux_cta", { campagne, role: "flux", briques: [{ texte: flux3h.content }] })).erreur).toBe(false);
    const refuse = await defaire("supprimer_briques");
    expect(refuse.erreur).toBe(true);
    expect(refuse.texte).toContain("de nouveau dans");
    expect((await briques()).filter((b) => b.content === flux3h.content)).toHaveLength(1);
  });
});
