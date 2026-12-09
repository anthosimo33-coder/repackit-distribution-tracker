import { test, expect, adminPath, E2E_PROJECT_SLUG } from "./fixtures/auth-fixture";
import { createE2eClient, E2E_SECRET } from "./helpers/authed-client";
import { createCreatorSession } from "./helpers/creator-client";
import { availableTarget } from "./helpers/targets";
import { createFormatWithRate } from "./helpers/formats";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import type { Page } from "@playwright/test";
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
const jourDe = (ts: number | undefined) =>
  ts === undefined ? null : new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(new Date(ts));

/** Une clé « Missions » créée dans l'écran, et de quoi appeler ses outils. */
async function cleMissions(page: Page, nom: string) {
  await page.goto(adminPath("/comptes"));
  await page.getByRole("button", { name: "Connecter Claude" }).click();
  await page.getByLabel("Nom de la clé").fill(nom);
  await page.getByRole("button", { name: "Créer une clé" }).click();
  const token = (await page.getByTestId("mcp-cle-en-clair").textContent())!.trim();
  const url = (await page.locator("pre").filter({ hasText: "claude mcp add" }).textContent())!.match(/jarvia (\S+\/mcp) /)![1];
  await page.getByRole("button", { name: "J’ai copié la clé" }).click();
  const interrupteur = page.getByRole("switch", { name: `Modifications des missions pour ${nom}` });
  await interrupteur.click();
  await expect(interrupteur).toBeChecked();
  const appel = async (name: string, args: Record<string, unknown>) => {
    const r = await rpc(url, token, "tools/call", { name, arguments: { projet: E2E_PROJECT_SLUG, ...args } });
    return { erreur: r.error !== undefined || r.result?.isError === true, texte: r.error?.message ?? r.result?.content?.[0]?.text ?? "" };
  };
  /** La ligne de journal la plus récente de cet outil, et son détail avant/après. */
  const journal = async (outil: string) => {
    const liste = JSON.parse((await appel("modifications", { limite: 30 })).texte).modifications as { rang: number; outil: string; etat: string }[];
    const l = liste.find((m) => m.outil === outil)!;
    expect(l, `aucune ligne « ${outil} » au journal`).toBeDefined();
    // `rang` en TEXTE, comme l'enverrait un connecteur au schéma périmé.
    const d = await appel("modifications", { rang: String(l.rang) });
    expect(d.erreur, d.texte).toBe(false);
    return { ...l, detail: JSON.parse(d.texte) as { documents: { table: string; id: string; avant: Record<string, unknown> | null; apres: Record<string, unknown> | null }[] } };
  };
  return { appel, journal };
}

/**
 * GARDE-FOUS VIDÉO ET JOURNAL — incident du 05/10/2026 : une mission « à
 * publier » (vidéo envoyée) abandonnée par l'outil, puis supprimée à l'écran,
 * a perdu sa vidéo ; sa combinaison n'était plus nulle part. Trois règles :
 * l'abandon d'une mission avec vidéo exige « forcer » et garde la vidéo ; la
 * suppression met la vidéo en archive 30 jours ; chaque écriture garde au
 * journal la mission avant/après, et `defaire` remet l'état exact.
 */
test.describe("Garde-fous vidéo et journal", () => {
  test("abandon d'une mission avec vidéo : refusé, puis forcé (vidéo gardée), défait à l'identique", async ({ page }) => {
    test.setTimeout(180_000);
    const ts = Date.now();
    const nom = `Lina Garde ${ts}`;
    const c = await createCreatorSession(convexUrl, { name: `[E2E_TEST] ${nom}`, email: `e2e-garde-${ts}@repackit.test`, password: "garde-123456" });
    await availableTarget({ e2eClient: admin, creatorId: c.creatorId, platform: "TikTok", handle: `@lina${ts}` });
    const campagne = `Garde ${ts}`;
    const campaignId = (await admin.mutation(api.scripts.createCampaign, { name: `[E2E_TEST] ${campagne}` })) as Id<"scriptCampaigns">;
    for (const [kind, label, content] of [
      ["hook", "Hook A", `Hook A ${ts}`],
      ["hook", "Hook B", `Hook B ${ts}`],
      ["flux", "Flux", "Je montre l'appli."],
      ["cta", "CTA", "Le lien est dans ma bio."],
    ] as const) {
      await admin.mutation(api.scripts.createBrick, { campaignId, kind, label, content });
    }
    const bareme = `Barème garde ${ts}`;
    await admin.mutation(api.pricing.createPricing, { name: `[E2E_TEST] ${bareme}`, montantFixe: 50, nbVideosCible: 5, tauxCPM: 1.1 });
    const { appel, journal } = await cleMissions(page, `E2E garde ${ts}`);
    const J3 = jourParis(3);
    expect((await appel("assigner_scripts", { campagne, createatrices: [nom], jours: [J3], bareme })).erreur).toBe(false);
    const mission = async () => (await admin.query(api.assignments.listAssignments, {})).find((a) => a.creatorId === c.creatorId && jourDe(a.postDate) === J3)!;

    // La création est au journal : la mission APRÈS, rien avant.
    const creation = await journal("assigner_scripts");
    expect(creation.detail.documents).toHaveLength(1);
    expect(creation.detail.documents[0]).toMatchObject({ table: "assignments", avant: null });
    expect(creation.detail.documents[0].apres).toMatchObject({ status: "todo" });

    // La créatrice a envoyé sa vidéo, validée : « à publier », avec son fichier.
    const m0 = await mission();
    await admin.mutation(api.assignments.e2eSetAssignmentStatus, { secret: E2E_SECRET, id: m0._id, status: "to_publish" });
    await admin.mutation(api.assignments.e2eSetSubmittedVideoStream, { secret: E2E_SECRET, id: m0._id, uid: `uid-garde-${ts}`, status: "ready" });
    const avantAbandon = await mission();

    // Refusé par défaut, avec le statut et la façon de confirmer.
    const refus = await appel("annuler_mission", { createatrice: nom, jour: J3 });
    expect(refus.erreur).toBe(true);
    expect(refus.texte).toContain("vidéo déjà envoyée (statut à publier), annulation refusée ; passe forcer: true pour confirmer");
    expect((await mission()).status).toBe("to_publish");
    // Le bouton de l'écran tient la même règle.
    await expect(admin.mutation(api.assignments.cancelAssignment, { id: m0._id })).rejects.toThrow(/ERR_ASSIGNMENT_HAS_VIDEO|Vidéo déjà envoyée/);

    // Forcé (« true » en TEXTE : schéma périmé côté connecteur) : abandonnée, vidéo gardée.
    const force = await appel("annuler_mission", { createatrice: nom, jour: J3, forcer: "true" });
    expect(force.erreur, force.texte).toBe(false);
    const abandonnee = await mission();
    expect(abandonnee.status).toBe("cancelled");
    expect(abandonnee.submittedVideoStreamUid).toBe(`uid-garde-${ts}`);
    // Sans « prevenir » : aucun email à la créatrice.
    expect(await admin.mutation(api.assignments.e2eCancelEmailsFor, { secret: E2E_SECRET, id: m0._id })).toEqual([]);

    // Le journal a la mission entière avant/après — et l'abandon se DÉFAIT.
    const j = await journal("annuler_mission");
    expect(j.etat).toBe("se défait");
    expect(j.detail.documents[0].avant).toMatchObject({ status: "to_publish", submittedVideoStreamUid: `uid-garde-${ts}` });
    expect(j.detail.documents[0].apres).toMatchObject({ status: "cancelled", submittedVideoStreamUid: `uid-garde-${ts}` });
    const d = await appel("defaire", { rang: j.rang, outil: "annuler_mission" });
    expect(d.erreur, d.texte).toBe(false);
    expect(await mission()).toEqual(avantAbandon);

    // « prevenir » (en TEXTE, schéma périmé) : le même email que la case de l'écran.
    const prevenue = await appel("annuler_mission", { createatrice: nom, jour: J3, forcer: true, prevenir: "true" });
    expect(prevenue.erreur, prevenue.texte).toBe(false);
    expect((await mission()).status).toBe("cancelled");
    expect(await admin.mutation(api.assignments.e2eCancelEmailsFor, { secret: E2E_SECRET, id: m0._id })).toEqual([
      { assignmentId: m0._id, videoKept: true },
    ]);
    const j2 = await journal("annuler_mission");
    const ligne = JSON.parse((await appel("modifications", { limite: 30 })).texte).modifications.find((x: { rang: number }) => x.rang === j2.rang);
    expect(ligne.fait).toContain("créateur prévenu par email");
  });

  test("reecrire_mission : hook, notif et consigne réécrits sans email ; défait à l'identique ; refusé si vidéo envoyée", async ({ page }) => {
    test.setTimeout(180_000);
    const ts = Date.now();
    const nom = `Maé Script ${ts}`;
    const c = await createCreatorSession(convexUrl, { name: `[E2E_TEST] ${nom}`, email: `e2e-reecrire-${ts}@repackit.test`, password: "reecrire-12345" });
    await availableTarget({ e2eClient: admin, creatorId: c.creatorId, platform: "TikTok", handle: `@mae${ts}` });
    const campagne = `Réécrire ${ts}`;
    const campaignId = (await admin.mutation(api.scripts.createCampaign, { name: `[E2E_TEST] ${campagne}` })) as Id<"scriptCampaigns">;
    await admin.mutation(api.scripts.updateCampaign, { id: campaignId, notifEnabled: true });
    const brique = (kind: "hook" | "flux" | "cta" | "notif", label: string, content: string) =>
      admin.mutation(api.scripts.createBrick, { campaignId, kind, label, content }) as Promise<Id<"scriptBricks">>;
    await brique("hook", "Hook actif", `Hook actif ${ts}`);
    const hookEteint = await brique("hook", "Hook éteint", `Mon mec m’a envoyé ça hier soir ${ts}`);
    await admin.mutation(api.scripts.updateBrick, { id: hookEteint, active: false });
    await brique("flux", "Flux", "Je montre l'appli.");
    await brique("cta", "CTA", "Tous les memes finalement");
    await brique("notif", "Notif 1", `Je te quitte ${ts}`);
    const notif2 = await brique("notif", "Notif 2", `Ma copine est pas là ce soir 😏 ${ts}`);
    const bareme = `Barème réécrire ${ts}`;
    await admin.mutation(api.pricing.createPricing, { name: `[E2E_TEST] ${bareme}`, montantFixe: 50, nbVideosCible: 5, tauxCPM: 1.1 });
    const { appel, journal } = await cleMissions(page, `E2E réécrire ${ts}`);
    const J3 = jourParis(3);
    expect((await appel("assigner_scripts", { campagne, createatrices: [nom], jours: [J3], bareme })).erreur).toBe(false);
    const missionDu = async (jour: string) =>
      (await admin.query(api.assignments.listAssignments, {})).find((a) => a.creatorId === c.creatorId && jourDe(a.postDate) === jour)!;
    const avant = await missionDu(J3);

    // Hook DÉSACTIVÉ (hors tirage) + autre notif + consigne : écrits sur place.
    const r = await appel("reecrire_mission", {
      createatrice: nom,
      jour: J3,
      hook: "Hook éteint",
      notif: "Notif 2",
      consigne: "Fais arriver la notification pendant la démo.",
    });
    expect(r.erreur, r.texte).toBe(false);
    const apres = await missionDu(J3);
    expect(apres.scriptCombo?.hookBrickId).toBe(hookEteint);
    expect(apres.scriptCombo?.notifBrickId).toBe(notif2);
    expect(apres.instructions).toBe("Fais arriver la notification pendant la démo.");
    expect(apres.comboImposed).toBe(true);
    expect(apres.status).toBe(avant.status);
    expect(apres.dueDate).toBe(avant.dueDate);

    // Journal : la mission entière avant/après ; défaire remet l'état EXACT.
    const j = await journal("reecrire_mission");
    expect(j.etat).toBe("se défait");
    expect((j.detail.documents[0].avant as { scriptCombo: { hookBrickId: string } }).scriptCombo.hookBrickId).toBe(avant.scriptCombo?.hookBrickId);
    const scriptApres = (j.detail.documents[0].apres as { scriptCombo: { hookBrickId: string; assembledScript: string; notifText: string } }).scriptCombo;
    expect(scriptApres.hookBrickId).toBe(hookEteint);
    // Le texte monté depuis les briques, comme à l'assignation ; la notif figée.
    expect(scriptApres.assembledScript).toBe(`Mon mec m’a envoyé ça hier soir ${ts}\n\nJe montre l'appli.\n\nTous les memes finalement`);
    expect(scriptApres.notifText).toBe(`Ma copine est pas là ce soir 😏 ${ts}`);
    const d = await appel("defaire", { rang: j.rang, outil: "reecrire_mission" });
    expect(d.erreur, d.texte).toBe(false);
    expect(await missionDu(J3)).toEqual(avant);

    // Une fois la vidéo envoyée, la mission est tournée : elle ne se réécrit plus.
    await admin.mutation(api.assignments.e2eSetSubmittedVideoStream, { secret: E2E_SECRET, id: avant._id, uid: `uid-reecrire-${ts}`, status: "ready" });
    const tournee = await appel("reecrire_mission", { createatrice: nom, jour: J3, hook: "Hook éteint" });
    expect(tournee.erreur).toBe(true);
    expect(tournee.texte).toContain("vidéo déjà envoyée");
    expect((await missionDu(J3)).scriptCombo?.hookBrickId).toBe(avant.scriptCombo?.hookBrickId);

    // En attente de validation : toujours refusé.
    await admin.mutation(api.assignments.e2eSetAssignmentStatus, { secret: E2E_SECRET, id: avant._id, status: "video_submitted" });
    const enRevue = await appel("reecrire_mission", { createatrice: nom, jour: J3, hook: "Hook éteint" });
    expect(enRevue.erreur).toBe(true);
    expect(enRevue.texte).toContain("vidéo déjà envoyée (statut vidéo envoyée)");

    // 09/12/2026 : vidéo REFUSÉE pour être retournée sur un autre script. La
    // vidéo refusée reste jointe, la mission n'est pas tournée pour autant.
    await admin.mutation(api.assignments.reviewVideoReject, { id: avant._id, feedback: "Refais-la sur l'autre fond." });
    const aRefaire = await appel("reecrire_mission", { createatrice: nom, jour: J3, hook: "Hook éteint" });
    expect(aRefaire.erreur, aRefaire.texte).toBe(false);
    expect(aRefaire.texte).toContain("vidéo à refaire");
    const refaite = await missionDu(J3);
    expect(refaite.scriptCombo?.hookBrickId).toBe(hookEteint);
    expect(refaite.status).toBe("video_rejected");
  });

  // 19/11/2026 : les missions de Kelly, Sarah, Elisa et Juliette (publication
  // sans validation) naissent « à publier » ; l'outil les prenait toutes pour
  // tournées, quand l'écran laisse éditer le script jusqu'à la publication.
  test("reecrire_mission chez une créatrice qui publie sans validation : la mission « à publier » d'office se réécrit et la réponse le signale ; refusée une fois la vidéo envoyée", async ({ page }) => {
    test.setTimeout(180_000);
    const ts = Date.now();
    const nom = `Lou Confiance ${ts}`;
    const c = await createCreatorSession(convexUrl, { name: `[E2E_TEST] ${nom}`, email: `e2e-confiance-${ts}@repackit.test`, password: "confiance-12345" });
    await availableTarget({ e2eClient: admin, creatorId: c.creatorId, platform: "TikTok", handle: `@lou${ts}` });
    await admin.mutation(api.creators.setSkipVideoReview, { creatorId: c.creatorId, enabled: true });
    const campagne = `Confiance ${ts}`;
    const campaignId = (await admin.mutation(api.scripts.createCampaign, { name: `[E2E_TEST] ${campagne}` })) as Id<"scriptCampaigns">;
    const brique = (kind: "hook" | "flux" | "cta", label: string, content: string) =>
      admin.mutation(api.scripts.createBrick, { campaignId, kind, label, content }) as Promise<Id<"scriptBricks">>;
    await brique("hook", "Hook tiré", `Hook tiré ${ts}`);
    const hookNeuf = await brique("hook", "Hook neuf", `Il est revenu au bout d'une semaine ${ts}`);
    await admin.mutation(api.scripts.updateBrick, { id: hookNeuf, active: false });
    await brique("flux", "Flux", "Je montre l'appli.");
    await brique("cta", "CTA", "Tous les memes finalement");
    const bareme = `Barème confiance ${ts}`;
    await admin.mutation(api.pricing.createPricing, { name: `[E2E_TEST] ${bareme}`, montantFixe: 50, nbVideosCible: 5, tauxCPM: 1.1 });
    const { appel } = await cleMissions(page, `E2E confiance ${ts}`);
    const J3 = jourParis(3);
    expect((await appel("assigner_scripts", { campagne, createatrices: [nom], jours: [J3], bareme })).erreur).toBe(false);
    const missionDu = async (jour: string) =>
      (await admin.query(api.assignments.listAssignments, {})).find((a) => a.creatorId === c.creatorId && jourDe(a.postDate) === jour)!;
    const avant = await missionDu(J3);
    // Née « à publier » (la liste ne renvoie pas `reviewSkippedFrom`).
    expect(avant.status).toBe("to_publish");

    const r = await appel("reecrire_mission", { createatrice: nom, jour: J3, hook: "Hook neuf" });
    expect(r.erreur, r.texte).toBe(false);
    expect(r.texte).toContain("publie sans validation");
    const apres = await missionDu(J3);
    expect(apres.scriptCombo?.hookBrickId).toBe(hookNeuf);
    expect(apres.status).toBe("to_publish");

    // Vidéo envoyée : tournée, même chez une créatrice de confiance.
    await admin.mutation(api.assignments.e2eSetSubmittedVideoStream, { secret: E2E_SECRET, id: avant._id, uid: `uid-confiance-${ts}`, status: "ready" });
    const tournee = await appel("reecrire_mission", { createatrice: nom, jour: J3, hook: "Hook tiré" });
    expect(tournee.erreur).toBe(true);
    expect(tournee.texte).toContain("vidéo déjà envoyée");
    expect((await missionDu(J3)).scriptCombo?.hookBrickId).toBe(hookNeuf);
  });

  test("reecrire_mission vers une autre campagne : la mission prend les vidéos à reproduire de la nouvelle campagne, les autres partent ; défait à l'identique", async ({ page }) => {
    test.setTimeout(180_000);
    const ts = Date.now();
    const nom = `Noa Campagne ${ts}`;
    const c = await createCreatorSession(convexUrl, { name: `[E2E_TEST] ${nom}`, email: `e2e-reecrire-camp-${ts}@repackit.test`, password: "reecrire-12345" });
    await availableTarget({ e2eClient: admin, creatorId: c.creatorId, platform: "TikTok", handle: `@noa${ts}` });
    const url = (x: number) => `https://www.tiktok.com/@e2e/video/${x}${ts}`;
    // Deux campagnes, chacune ses briques et ses vidéos exemples ; une vidéo est
    // dans les deux (elle reste sur la mission, une seule fois).
    const campagne = async (nomCampagne: string, videos: [string, string][]) => {
      const id = (await admin.mutation(api.scripts.createCampaign, { name: `[E2E_TEST] ${nomCampagne}` })) as Id<"scriptCampaigns">;
      for (const [kind, label, content] of [
        ["hook", "Hook", `Hook ${nomCampagne}`],
        ["flux", "Flux", `Flux ${nomCampagne}`],
        ["cta", "CTA", `CTA ${nomCampagne}`],
      ] as const) {
        await admin.mutation(api.scripts.createBrick, { campaignId: id, kind, label, content });
      }
      for (const [title, u] of videos) await admin.mutation(api.scripts.addCampaignModelVideo, { campaignId: id, url: u, title });
      return id;
    };
    const depart = `Démo ${ts}`;
    const arrivee = `Collage ${ts}`;
    await campagne(depart, [["Démo muette", url(1)], ["Partagée", url(2)]]);
    await campagne(arrivee, [["Partagée", url(2)], ["Vidéo gagnante", url(3)]]);
    const bareme = `Barème campagne ${ts}`;
    await admin.mutation(api.pricing.createPricing, { name: `[E2E_TEST] ${bareme}`, montantFixe: 50, nbVideosCible: 5, tauxCPM: 1.1 });
    const { appel, journal } = await cleMissions(page, `E2E campagne ${ts}`);
    const J3 = jourParis(3);
    expect((await appel("assigner_scripts", { campagne: depart, createatrices: [nom], jours: [J3], bareme })).erreur).toBe(false);
    const missionDu = async (jour: string) =>
      (await admin.query(api.assignments.listAssignments, {})).find((a) => a.creatorId === c.creatorId && jourDe(a.postDate) === jour)!;
    const urls = async () => ((await missionDu(J3)).modelVideos ?? []).map((mv) => mv.url);
    expect(await urls()).toEqual([url(1), url(2)]);
    // Jointe hors campagne — comme la vidéo qu'attache `rejouer_script` : elle
    // montre un autre format, elle part aussi.
    await admin.mutation(api.assignments.addModelVideoToAssignment, { id: (await missionDu(J3))._id, url: url(4), title: "Vidéo rejouée" });
    const avant = await missionDu(J3);
    const idPartagee = avant.modelVideos!.find((mv) => mv.url === url(2))!.id;

    const r = await appel("reecrire_mission", { createatrice: nom, jour: J3, campagne_briques: arrivee, hook: "Hook", flux: "Flux", legende: "CTA" });
    expect(r.erreur, r.texte).toBe(false);
    expect(r.texte).toContain("vidéos à reproduire retirées : « Démo muette »");
    expect(r.texte).toContain("« Vidéo rejouée »");
    expect(r.texte).toContain(`vidéos à reproduire de la campagne ajoutées : « Vidéo gagnante » (${url(3)})`);
    // Seules celles de la nouvelle campagne : la partagée garde sa place et son id.
    expect(await urls()).toEqual([url(2), url(3)]);
    expect((await missionDu(J3)).modelVideos![0].id).toBe(idPartagee);

    const j = await journal("reecrire_mission");
    expect(j.etat).toBe("se défait");
    const d = await appel("defaire", { rang: j.rang, outil: "reecrire_mission" });
    expect(d.erreur, d.texte).toBe(false);
    expect(d.texte).toContain("avec ses vidéos exemples");
    expect(await missionDu(J3)).toEqual(avant);

    // « garder_videos_exemples » : celles d'avant restent, celles de la campagne s'ajoutent.
    const g = await appel("reecrire_mission", {
      createatrice: nom, jour: J3, campagne_briques: arrivee, hook: "Hook", flux: "Flux", legende: "CTA", garder_videos_exemples: true,
    });
    expect(g.erreur, g.texte).toBe(false);
    expect(g.texte).toContain("vidéos à reproduire d'avant gardées");
    expect(await urls()).toEqual([url(1), url(2), url(4), url(3)]);
  });

  // 20/11/2026 : un calendrier de 20 rejeux pour une créatrice qui reprend, à
  // poser SANS la noyer sous 20 emails (un par appel, échéance = jour de
  // publication). Le Pilote savait déjà se taire ; les outils non.
  test("assigner_scripts avec « prevenir: false » : la mission est créée sans email ; sans l'option, l'email part", async ({ page }) => {
    test.setTimeout(120_000);
    const ts = Date.now();
    const nom = `Léna Silence ${ts}`;
    const c = await createCreatorSession(convexUrl, { name: `[E2E_TEST] ${nom}`, email: `e2e-silence-${ts}@repackit.test`, password: "silence-12345" });
    await availableTarget({ e2eClient: admin, creatorId: c.creatorId, platform: "TikTok", handle: `@lena${ts}` });
    const campagne = `Silence ${ts}`;
    const campaignId = (await admin.mutation(api.scripts.createCampaign, { name: `[E2E_TEST] ${campagne}` })) as Id<"scriptCampaigns">;
    const brique = (kind: "hook" | "flux" | "cta", label: string, content: string) =>
      admin.mutation(api.scripts.createBrick, { campaignId, kind, label, content });
    await brique("hook", "Hook 1", `Premier hook ${ts}`);
    await brique("hook", "Hook 2", `Second hook ${ts}`);
    await brique("flux", "Flux", "Je montre l'appli.");
    await brique("cta", "CTA", "Le lien est dans ma bio.");
    const bareme = `Barème silence ${ts}`;
    await admin.mutation(api.pricing.createPricing, { name: `[E2E_TEST] ${bareme}`, montantFixe: 50, nbVideosCible: 5, tauxCPM: 1.1 });
    const { appel } = await cleMissions(page, `E2E silence ${ts}`);
    const missionDu = async (jour: string) =>
      (await admin.query(api.assignments.listAssignments, {})).find((a) => a.creatorId === c.creatorId && jourDe(a.postDate) === jour)!;
    const emails = async (jour: string) =>
      admin.mutation(api.assignments.e2eCreatedEmailsFor, { secret: E2E_SECRET, ids: [(await missionDu(jour))._id] });
    const J3 = jourParis(3);
    const J4 = jourParis(4);

    // Témoin : sans l'option, l'email de la mission est planifié.
    const prevenue = await appel("assigner_scripts", { campagne, createatrices: [nom], jours: [J3], bareme });
    expect(prevenue.erreur, prevenue.texte).toBe(false);
    expect(JSON.parse(prevenue.texte).parCreatrice[0]).toMatchObject({ creees: 1, emailEnvoye: true });
    expect(JSON.parse(prevenue.texte).pourDefaire).toContain("L'email au créateur est parti.");
    expect(await emails(J3)).toEqual([{ assignmentId: (await missionDu(J3))._id, count: 1 }]);

    // « prevenir: false » : la mission existe, aucun email planifié, la réponse le dit.
    const silence = await appel("assigner_scripts", { campagne, createatrices: [nom], jours: [J4], bareme, prevenir: false });
    expect(silence.erreur, silence.texte).toBe(false);
    const resultat = JSON.parse(silence.texte) as { fait: string | string[]; pourDefaire: string; parCreatrice: Record<string, unknown>[] };
    // 20/11 : la réponse disait « L'email à la créatrice est parti » même ici.
    expect(resultat.pourDefaire).toContain("Aucun email n'est parti.");
    expect(resultat.pourDefaire).not.toContain("L'email au créateur est parti.");
    expect(resultat.parCreatrice[0]).toMatchObject({ creees: 1, emailEnvoye: false });
    expect(String(resultat.fait)).toContain("sans email");
    expect(await missionDu(J4)).toBeDefined();
    expect(await emails(J4)).toEqual([]);
  });

  test("supprimer une mission qui a une vidéo : l'écran prévient, la vidéo reste 30 jours en archive", async ({ page }) => {
    test.setTimeout(120_000);
    const ts = Date.now();
    const C = await createCreatorSession(convexUrl, { name: `[E2E_TEST] Archive ${ts}`, email: `e2e-archive-${ts}@repackit.test`, password: "archive-12345" });
    const formatName = `[E2E_TEST] Archive Fmt ${ts}`;
    const fid = (await createFormatWithRate(admin, { name: formatName, type: "short", rateModel: { basePerPost: 30 } })) as Id<"formats">;
    const target = await availableTarget({ e2eClient: admin, creatorId: C.creatorId, platform: "TikTok", handle: `@archive${ts}` });
    await admin.mutation(api.assignments.assignFormat, { formatId: fid, creatorId: C.creatorId, targets: [target], postsPerCreator: 1, dueDate: ts + 7 * DAY });
    const m = (await admin.query(api.assignments.listAssignments, {})).find((a) => a.creatorId === C.creatorId)!;
    await admin.mutation(api.assignments.e2eSetAssignmentStatus, { secret: E2E_SECRET, id: m._id, status: "to_publish" });
    await admin.mutation(api.assignments.e2eSetSubmittedVideoStream, { secret: E2E_SECRET, id: m._id, uid: `uid-archive-${ts}`, status: "ready" });

    await page.goto(adminPath("/assignments"));
    await page.getByRole("radio", { name: "Liste" }).click();
    const row = page.getByRole("row").filter({ hasText: formatName });
    await expect(row).toHaveCount(1, { timeout: 10_000 });
    await row.getByRole("button", { name: "Supprimer cet assignment" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog.getByTestId("delete-video-warning")).toContainText("conservée 30 jours après la suppression");
    await dialog.getByRole("button", { name: "Supprimer" }).click();
    // La fenêtre fermée = la suppression est enregistrée. Tant qu'elle est
    // ouverte, la page dessous est masquée : « 0 ligne » serait vrai trop tôt.
    await expect(dialog).toBeHidden({ timeout: 10_000 });
    await expect(row).toHaveCount(0, { timeout: 10_000 });

    // Partie la mission, PAS la vidéo : archivée avec la mission entière, 30 jours.
    const archive = await admin.mutation(api.deletedVideos.e2eArchiveOf, { secret: E2E_SECRET, assignmentId: m._id });
    expect(archive).not.toBeNull();
    expect(archive!.streamUid).toBe(`uid-archive-${ts}`);
    expect(archive!.purgeAfter - archive!.deletedAt).toBe(30 * DAY);
    expect(JSON.parse(archive!.mission)).toMatchObject({ _id: m._id, status: "to_publish", submittedVideoStreamUid: `uid-archive-${ts}` });
  });
});
