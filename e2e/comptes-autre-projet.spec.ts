import { test, expect } from "./fixtures/auth-fixture";
import { ConvexHttpClient } from "convex/browser";
import { ConvexError } from "convex/values";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { defaultManagerPermissions } from "../convex/permissions";
import { createE2eClient, E2E_SECRET } from "./helpers/authed-client";
import { createCreatorSession } from "./helpers/creator-client";
import { config } from "dotenv";

config({ path: ".env.local" });

const url = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!url) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const admin = createE2eClient(url);

/**
 * REPRENDRE LES COMPTES D'UN AUTRE PROJET (convex/comptesAutreProjet).
 *
 * Le créateur travaille déjà sur le projet A (e2e-test), avec ses comptes ;
 * l'équipe l'ajoute au projet B et y pose ses comptes, sans lui.
 */

async function codeDe(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "PAS DE REFUS";
  } catch (e) {
    if (e instanceof ConvexError) {
      const d = e.data as { code?: string } | string;
      return typeof d === "object" && d.code ? d.code : String(d);
    }
    return String(e);
  }
}

/** Un créateur sur A (3 comptes : actif, géré par l'équipe, archivé), ajouté à B. */
async function monde(etiquette: string) {
  const ts = `${etiquette}${Date.now()}`;
  const nom = `[E2E_TEST] Reprise ${ts}`;
  const slugB = `e2e-reprise-${ts}`;
  const nomB = `E2E Reprise ${ts}`;
  const a = await createCreatorSession(url!, {
    name: nom,
    email: `e2e-creator-reprise-${ts}@repackit.test`,
    password: `reprise-${ts}`,
  });
  const { projectId: projetB } = await admin.mutation(api.projects.e2eEnsureProjectBySlug, {
    secret: E2E_SECRET,
    slug: slugB,
    name: nomB,
  });

  const tiktok = `@e2eReprise.${ts}`;
  const actif = await a.client.mutation(api.comptes.declareCompte, {
    projectId: a.projectId,
    plateforme: "TikTok",
    handle: tiktok,
    url: `https://www.tiktok.com/${tiktok}`,
    targetCountry: "FR",
  });
  await admin.mutation(api.comptes.updateCompte, { id: actif, status: "actif" });
  const gere = await admin.mutation(api.comptes.declareManagedCompte, {
    creatorId: a.creatorId,
    plateforme: "Instagram",
    handle: `@e2erepriseequipe${ts}`,
  });
  const archive = await a.client.mutation(api.comptes.declareCompte, {
    projectId: a.projectId,
    plateforme: "Snapchat",
    handle: `@e2ereprisevieux${ts}`,
  });
  await admin.mutation(api.comptes.archiveCompte, { id: archive });

  const fiche = await admin.query(api.creators.getCreator, { id: a.creatorId });
  const { creatorId: ficheB } = await admin.mutation(api.creators.addCreatorToProject, {
    projectId: projetB,
    creatorUserId: fiche!.userId!,
  });

  const ailleurs = () =>
    admin.query(api.comptesAutreProjet.listComptesAutresProjets, {
      projectId: projetB,
      creatorId: ficheB,
    });
  const surB = () => a.client.query(api.comptes.listMyComptes, { projectId: projetB });
  const surA = () => a.client.query(api.comptes.listMyComptes, { projectId: a.projectId });
  const reprendre = (compteIds: Id<"comptes">[], enActif: boolean) =>
    admin.mutation(api.comptesAutreProjet.reprendreComptes, {
      projectId: projetB,
      creatorId: ficheB,
      compteIds,
      actif: enActif,
    });
  const ranger = () =>
    admin.mutation(api.projects.e2eDeleteProject, { secret: E2E_SECRET, slug: slugB });
  return {
    ts, nom, slugB, projetA: a.projectId, projetB, ficheA: a.creatorId, ficheB,
    tiktok, actif, gere, archive, ailleurs, surA, surB, reprendre, ranger,
  };
}

test.describe("Comptes — reprendre ceux d'un autre projet", () => {
  test("à l'écran : l'admin coche un compte, il est actif et reste au créateur", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const m = await monde("ui");
    const avant = await m.surA();
    expect(await m.surB()).toEqual([]);

    await page.goto(`/admin/${m.slugB}/createurs/${m.ficheB}`);
    await page.getByRole("tab", { name: "Activité" }).click();
    await page.getByTestId("reprendre-comptes").click();
    const fenetre = page.getByRole("dialog", { name: "Ajouter ses comptes d'un autre projet" });
    const groupe = fenetre.getByRole("group", { name: "E2E Test" });
    await expect(groupe.getByText(m.tiktok)).toBeVisible();
    // Les deux comptes en service, jamais l'archivé.
    await expect(groupe.getByText(`@e2erepriseequipe${m.ts}`)).toBeVisible();
    await expect(groupe.getByText(`@e2ereprisevieux${m.ts}`)).toHaveCount(0);
    // Rien n'est coché d'office : l'admin choisit.
    await expect(fenetre.getByRole("button", { name: "Ajouter", exact: true })).toBeDisabled();

    await groupe.getByText(m.tiktok).click();
    await fenetre.getByRole("button", { name: "Ajouter 1 compte" }).click();
    await expect(page.getByText("1 compte ajouté")).toBeVisible();
    await expect(fenetre).toBeHidden();
    await expect(page.getByRole("link", { name: m.tiktok })).toBeVisible();

    // Chez le créateur, sur B : le compte est là, actif, et c'est lui qui le tient.
    const [repris, ...reste] = await m.surB();
    expect(reste).toEqual([]);
    expect(repris).toMatchObject({
      handle: m.tiktok,
      plateforme: "TikTok",
      status: "actif",
      targetCountry: "FR",
      url: `https://www.tiktok.com/${m.tiktok}`,
    });
    expect(repris.managedByAdmin ?? false).toBe(false);
    // Publiable tout de suite, et la fiche sort de l'onboarding.
    const cibles = await admin.query(api.comptes.listCreatorAvailableComptes, {
      projectId: m.projetB,
      creatorId: m.ficheB,
    });
    expect(cibles).toMatchObject([{ handle: m.tiktok, available: true }]);
    const fiche = await admin.query(api.creators.getCreator, {
      projectId: m.projetB,
      id: m.ficheB,
    });
    expect(fiche?.status).toBe("active");

    // Le projet d'origine n'a pas bougé, et le compte repris n'est plus proposé.
    expect(await m.surA()).toEqual(avant);
    const [encore] = await m.ailleurs();
    expect(encore.comptes.map((c) => c._id)).toEqual([m.gere]);

    await m.ranger();
  });

  test("sans « passer en actif », le compte arrive en warmup et la fiche attend", async () => {
    test.setTimeout(120_000);
    const m = await monde("chauffe");
    expect(await m.reprendre([m.actif, m.gere], false)).toEqual({ ajoutes: 2 });
    const comptes = await m.surB();
    expect(comptes.map((c) => c.status)).toEqual(["warmup", "warmup"]);
    // Un compte tenu par l'équipe le reste : le mode suit le compte.
    expect(comptes.find((c) => c.plateforme === "Instagram")?.managedByAdmin).toBe(true);
    expect(comptes.find((c) => c.plateforme === "TikTok")?.managedByAdmin ?? false).toBe(false);
    const fiche = await admin.query(api.creators.getCreator, {
      projectId: m.projetB,
      id: m.ficheB,
    });
    expect(fiche?.status).toBe("onboarding");
    expect(await m.ailleurs()).toEqual([]);
    await m.ranger();
  });

  test("refus : compte d'un autre, archivé, ou déjà là ; un refus annule tout l'ajout", async () => {
    test.setTimeout(120_000);
    const m = await monde("refus");
    const autre = await createCreatorSession(url!, {
      name: `[E2E_TEST] Voisin ${m.ts}`,
      email: `e2e-creator-voisin-${m.ts}@repackit.test`,
      password: `voisin-${m.ts}`,
    });
    const duVoisin = await autre.client.mutation(api.comptes.declareCompte, {
      projectId: autre.projectId,
      plateforme: "TikTok",
      handle: `@e2evoisin${m.ts}`,
    });

    expect(await codeDe(m.reprendre([m.actif, duVoisin], true))).toBe("ERR_ACCOUNT_NOT_FOUND");
    expect(await codeDe(m.reprendre([m.archive], true))).toBe("ERR_ACCOUNT_NOT_FOUND");
    expect(await m.surB()).toEqual([]);

    // Déjà là sous une autre casse : même compte.
    await admin.mutation(api.comptes.declareManagedCompte, {
      projectId: m.projetB,
      creatorId: m.ficheB,
      plateforme: "TikTok",
      handle: m.tiktok.toUpperCase(),
    });
    expect(await codeDe(m.reprendre([m.gere, m.actif], true))).toBe("ERR_ACCOUNT_ALREADY_EXISTS");
    expect(await m.surB()).toHaveLength(1);
    await m.ranger();
  });

  test("un manager ne voit et ne reprend que depuis un projet où il a la main", async () => {
    test.setTimeout(120_000);
    const m = await monde("droits");
    const email = `e2e-creator-chef-${m.ts}@repackit.test`;
    const chef = await createCreatorSession(url!, {
      name: `[E2E_TEST] Chef ${m.ts}`,
      email,
      password: `chef-${m.ts}`,
    });
    const role = (projectId: Id<"projects">, r: "manager" | "creator") =>
      admin.mutation(api.permissionProbe.e2eSetMembershipRole, {
        secret: E2E_SECRET,
        email,
        projectId,
        role: r,
        ...(r === "manager" ? { permissions: defaultManagerPermissions() } : {}),
      });
    const voit = (c: ConvexHttpClient) =>
      c.query(api.comptesAutreProjet.listComptesAutresProjets, {
        projectId: m.projetB,
        creatorId: m.ficheB,
      });
    const reprend = (c: ConvexHttpClient) =>
      c.mutation(api.comptesAutreProjet.reprendreComptes, {
        projectId: m.projetB,
        creatorId: m.ficheB,
        compteIds: [m.actif],
        actif: true,
      });

    // Manager de B seulement (simple créateur sur A) : rien à voir, rien à prendre.
    await role(m.projetB, "manager");
    expect(await voit(chef.client)).toEqual([]);
    expect(await codeDe(reprend(chef.client))).toBe("ERR_ACCOUNT_NOT_FOUND");
    expect(await m.surB()).toEqual([]);

    // Manager des deux : la même demande passe.
    await role(m.projetA, "manager");
    expect((await voit(chef.client)).flatMap((p) => p.comptes)).toHaveLength(2);

    // Manager des deux, mais ce créateur est hors de son périmètre sur A.
    const membre = (await admin.query(api.team.listMembers, {})).find((r) => r.email === email);
    await admin.mutation(api.team.setMemberCreatorScope, {
      membershipId: membre!.membershipId,
      creatorScope: [],
    });
    expect(await voit(chef.client)).toEqual([]);
    expect(await codeDe(reprend(chef.client))).toBe("ERR_ACCOUNT_NOT_FOUND");

    await admin.mutation(api.team.setMemberCreatorScope, {
      membershipId: membre!.membershipId,
      creatorScope: [m.ficheA],
    });
    expect(await reprend(chef.client)).toEqual({ ajoutes: 1 });
    await m.ranger();
  });
});
