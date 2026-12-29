import { test, expect } from "./fixtures/auth-fixture";
import { createE2eClient, E2E_SECRET } from "./helpers/authed-client";
import { createCreatorSession } from "./helpers/creator-client";
import { availableTarget } from "./helpers/targets";
import { createFormatWithRate } from "./helpers/formats";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import type { RapportRattachement } from "../convex/rattachementFiche";
import { ConvexError } from "convex/values";
import { config } from "dotenv";

config({ path: ".env.local" });

const url = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!url) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const admin = createE2eClient(url);

const DAY = 86_400_000;
const PASSWORD = "rattachement-12345";

/**
 * Rattachement de l'historique d'une fiche supprimée (convex/rattachementFiche).
 *
 * La personne garde une fiche sur un AUTRE projet et un rôle d'équipe sur
 * celui-ci : c'est le cas qui rend le rattachement possible (son compte a
 * survécu à la suppression) et celui où un lien d'invitation ne peut rien.
 */

/** Une personne avec un post publié, une fiche ailleurs et un rôle manager. */
async function personneAvecUnPost(suffixe: string) {
  const ts = Date.now();
  const email = `e2e-creator-rat-${suffixe}-${ts}@repackit.test`;
  const handle = `@e2e_rat_${suffixe}_${ts}`;
  const c = await createCreatorSession(url!, {
    name: `[E2E_TEST] Rattachement ${suffixe} ${ts}`,
    email,
    password: PASSWORD,
  });

  const { projectId: autreProjet } = await admin.mutation(
    api.projects.e2eEnsureProjectBySlug,
    { secret: E2E_SECRET, slug: `e2e-rat-${suffixe}-${ts}`, name: "[E2E_TEST] Autre projet" },
  );
  const { creatorId: ficheSource } = await admin.mutation(
    api.creators.e2eAddCreatorToProject,
    { secret: E2E_SECRET, email, projectId: autreProjet },
  );
  const { userId } = await admin.mutation(api.permissionProbe.e2eSetMembershipRole, {
    secret: E2E_SECRET,
    email,
    projectId: c.projectId,
    role: "creator",
    extraRoles: ["manager"],
  });

  const formatId = await createFormatWithRate(admin, {
    name: `[E2E_TEST] Format rattachement ${suffixe} ${ts}`,
    type: "short",
    rateModel: { basePerPost: 37.5 },
  });
  const cible = await availableTarget({
    e2eClient: admin,
    creatorId: c.creatorId,
    platform: "TikTok",
    handle,
  });
  await admin.mutation(api.assignments.assignFormat, {
    formatId,
    creatorId: c.creatorId,
    targets: [cible],
    postsPerCreator: 1,
    dueDate: ts + 7 * DAY,
  });
  const mission = (await admin.query(api.assignments.listAssignments, {})).find(
    (a) => a.creatorId === c.creatorId,
  )!;
  await admin.mutation(api.assignments.e2eSetAssignmentStatus, {
    secret: E2E_SECRET,
    id: mission._id,
    status: "to_publish",
  });
  await c.client.mutation(api.assignments.confirmPublication, {
    projectId: c.projectId,
    id: mission._id,
    urls: [{ platform: "TikTok", url: `https://www.tiktok.com/@m/video/${ts}` }],
  });
  const publication = (await admin.query(api.publications.listPublications, {})).find(
    (p) => p.compte === handle,
  )!;

  return {
    ...c,
    autreProjet,
    handle,
    missionId: mission._id,
    publicationId: publication._id,
    compteId: cible.accountId as Id<"comptes">,
    base: {
      secret: E2E_SECRET,
      ancienneFiche: c.creatorId,
      projectId: c.projectId,
      ficheSource,
      acteur: userId,
    },
  };
}

type Args = Parameters<typeof rattacher>[0];

function rattacher(args: {
  secret: string;
  ancienneFiche: Id<"creators">;
  projectId: Id<"projects">;
  ficheSource: Id<"creators">;
  acteur: Id<"users">;
  sortieDePaieAt?: number;
  comptes?: { ancienId: Id<"comptes">; status?: "actif" | "shadowban" | "archived"; url?: string }[];
  attendu?: { missions: number; paiements: number; postsRemisEnPaie: number };
  commit?: boolean;
}) {
  return admin.mutation(api.rattachementFiche.e2eRattacherHistorique, args);
}

/** La simulation LÈVE son rapport : c'est ce qui annule ses écritures. */
async function simuler(args: Args): Promise<RapportRattachement> {
  try {
    await rattacher(args);
  } catch (e) {
    if (e instanceof ConvexError && typeof e.data === "object") {
      return e.data as unknown as RapportRattachement;
    }
    throw e;
  }
  throw new Error("La simulation aurait dû lever son rapport.");
}

const remunere = async (publicationId: Id<"publications">) =>
  (await admin.query(api.publications.getPublicationPayFlags, { publicationId }))!.isRemunerated;

const fiches = async (nom: string) =>
  (await admin.query(api.creators.listCreators, {})).filter((c) => c.name === nom);

test.describe("Rattachement de l'historique d'une fiche supprimée", () => {
  test("cycle non payé : tout revient sur la nouvelle fiche, le post rentre en paie", async () => {
    test.setTimeout(180_000);
    const p = await personneAvecUnPost("np");
    const nom = (await admin.query(api.creators.listCreators, {})).find(
      (c) => c._id === p.creatorId,
    )!.name;
    expect(await remunere(p.publicationId)).toBe(true);

    // Tant que l'ancienne fiche vit, rien à rattacher.
    await expect(rattacher(p.base)).rejects.toThrow(/l'ancienne fiche existe encore/);

    await admin.mutation(api.creators.deleteCreator, { id: p.creatorId });
    expect(await remunere(p.publicationId)).toBe(false);
    expect(
      (await admin.mutation(api.permissionProbe.e2eReadMembership, {
        secret: E2E_SECRET,
        email: p.email,
        projectId: p.projectId,
      }))!.effectifs,
    ).toEqual(["manager"]);

    // ── SIMULATION : un rapport complet, et RIEN d'écrit. ──
    // (Un « paiement » dès la première publication : la ligne du cycle en cours.)
    const vue = await simuler(p.base);
    expect(vue).toMatchObject({ simulation: true, missions: 1, paiements: 1, postsRemisEnPaie: 0 });
    expect(vue.sortiesDePaie).toHaveLength(1);
    expect(vue.sortiesDePaie[0].posts).toBe(1);
    expect(await fiches(nom)).toHaveLength(0);

    const args = {
      ...p.base,
      sortieDePaieAt: vue.sortiesDePaie[0].at,
      comptes: [
        { ancienId: p.compteId, status: "archived" as const, url: "https://www.tiktok.com/@m" },
      ],
    };
    expect((await simuler(args)).postsRemisEnPaie).toBe(1);
    expect(await remunere(p.publicationId)).toBe(false);

    // ── Écrire exige des volumes annoncés, et les bons. ──
    await expect(rattacher({ ...args, commit: true })).rejects.toThrow(/`attendu` est obligatoire/);
    await expect(
      rattacher({
        ...args,
        commit: true,
        attendu: { missions: 2, paiements: 1, postsRemisEnPaie: 1 },
      }),
    ).rejects.toThrow(/volumes différents/);
    await expect(
      rattacher({ ...args, sortieDePaieAt: args.sortieDePaieAt + 1 }),
    ).rejects.toThrow(/aucune sortie de paie/);
    expect(await fiches(nom)).toHaveLength(0);

    // ── ÉCRITURE. ──
    const attendu = { missions: 1, paiements: 1, postsRemisEnPaie: 1 };
    const fait = await rattacher({ ...args, commit: true, attendu });
    expect(fait).toMatchObject({ simulation: false, ...attendu });

    const [fiche, ...autres] = await fiches(nom);
    expect(autres).toHaveLength(0);
    expect(fiche._id).toBe(fait.nouvelleFiche);
    expect(fiche._id).not.toBe(p.creatorId);
    expect(fiche.status).toBe("active");

    // La mission et son compte suivent ; le compte garde le réglage demandé.
    const mission = (await admin.query(api.assignments.listAssignments, {})).find(
      (a) => a._id === p.missionId,
    )!;
    expect(mission.creatorId).toBe(fait.nouvelleFiche);
    expect(fait.comptes).toEqual([
      { plateforme: "TikTok", handle: p.handle, status: "archived" },
    ]);

    // La paie : le post compte de nouveau, et le registre garde les deux gestes.
    expect(await remunere(p.publicationId)).toBe(true);
    expect(
      await admin.mutation(api.publications.e2eReadFlagChanges, {
        secret: E2E_SECRET,
        publicationId: p.publicationId,
      }),
    ).toEqual([
      { flag: "remunerated", before: true, after: false },
      { flag: "remunerated", before: false, after: true },
    ]);

    // Les accès : l'espace créateur revient, le rôle manager n'a pas bougé.
    expect(
      (await admin.mutation(api.permissionProbe.e2eReadMembership, {
        secret: E2E_SECRET,
        email: p.email,
        projectId: p.projectId,
      }))!.effectifs.toSorted(),
    ).toEqual(["creator", "manager"]);

    // Et la personne, avec sa session d'avant, retrouve sa mission.
    const siennes = await p.client.query(api.assignments.listMyAssignments, {
      projectId: p.projectId,
    });
    expect(JSON.stringify(siennes)).toContain(p.missionId);

    // Une deuxième exécution ne crée pas de doublon.
    await expect(rattacher({ ...args, commit: true, attendu })).rejects.toThrow(
      /Rattachement refusé/,
    );
    expect(await fiches(nom)).toHaveLength(1);
  });

  test("cycle déjà payé : le paiement revient, son post n'est pas repayé", async () => {
    test.setTimeout(180_000);
    const p = await personneAvecUnPost("paye");
    await admin.mutation(api.payments.markCyclePaid, { creatorId: p.creatorId, cycleIndex: 0 });
    const avant = await p.client.query(api.payments.getMyPayments, { projectId: p.projectId });
    await admin.mutation(api.creators.deleteCreator, { id: p.creatorId });
    // Payé, donc gardé tel quel par la suppression : rien n'est sorti de la paie.
    expect(await remunere(p.publicationId)).toBe(true);

    // Deux lignes : le cycle payé, et le suivant ouvert par ce paiement.
    const vue = await simuler(p.base);
    expect(vue).toMatchObject({ missions: 1, paiements: 2, postsRemisEnPaie: 0 });
    expect(vue.sortiesDePaie).toHaveLength(0);

    await rattacher({
      ...p.base,
      commit: true,
      attendu: { missions: 1, paiements: 2, postsRemisEnPaie: 0 },
    });
    // L'écran de paie de la personne est celui d'avant la suppression : même
    // ancre, même cycle, même montant, toujours payé.
    const apres = await p.client.query(api.payments.getMyPayments, { projectId: p.projectId });
    expect(apres).toEqual(avant);
  });
});
