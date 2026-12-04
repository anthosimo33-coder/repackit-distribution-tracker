import { test, expect } from "@playwright/test";
import { createE2eClient, E2E_SECRET } from "./helpers/authed-client";
import { createCreatorSession } from "./helpers/creator-client";
import { availableTarget } from "./helpers/targets";
import { api } from "../convex/_generated/api";
import { config } from "dotenv";
import { createFormatWithRate } from "./helpers/formats";

config({ path: ".env.local" });

const url = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!url) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const admin = createE2eClient(url);

const DAY = 86_400_000;

/**
 * PUBLIER UNE PLATEFORME À LA FOIS — preuves SERVEUR de `publishOneTarget`.
 *
 * Règle produit (04/12) : chaque lien est enregistré dès qu'il est collé, et ses
 * vues sont suivies ; la vidéo ne compte pour la paie qu'au DERNIER lien.
 *   - 1er lien : publication créée, mission toujours `to_publish`, aucune paie ;
 *   - le même lien re-collé ne crée rien ;
 *   - la mission ne se supprime plus (sa publication serait orpheline) ;
 *   - dernier lien : `published`, une base par cible (modèle legacy), rien en
 *     double.
 */
test("un lien par plateforme : suivi dès le 1er lien, paie au dernier", async () => {
  test.setTimeout(150_000);
  const ts = Date.now();
  const A = await createCreatorSession(url, {
    name: `[E2E_TEST] UnLien ${ts}`,
    email: `e2e-creator-unlien-${ts}@repackit.test`,
    password: "creator-unlien-12345",
  });
  const projectId = A.projectId;
  // Une créatrice qui a déjà publié : sans ancre de cycle, `listPayments` ne
  // montre AUCUNE ligne, et « pas de paie au 1er lien » passerait pour rien.
  await admin.mutation(api.creators.e2eSetPayAnchor, {
    secret: E2E_SECRET,
    creatorId: A.creatorId,
    firstPostAt: ts - 2 * DAY,
  });
  const tkUrl = `https://www.tiktok.com/@x/video/${ts}`;
  const ytUrl = `https://www.youtube.com/watch?v=ul${ts}`;

  const formatId = await createFormatWithRate(admin, {
    name: `[E2E_TEST] UnLienFmt ${ts}`,
    type: "short",
    rateModel: { basePerPost: 10, viewBonusPer1k: 0 },
  });
  const tk = await availableTarget({
    e2eClient: admin,
    creatorId: A.creatorId,
    platform: "TikTok",
    handle: `@e2eul_tk${ts}`,
  });
  const yt = await availableTarget({
    e2eClient: admin,
    creatorId: A.creatorId,
    platform: "YouTube",
    handle: `@e2eul_yt${ts}`,
  });
  await admin.mutation(api.assignments.assignFormat, {
    formatId,
    creatorId: A.creatorId,
    targets: [tk, yt],
    postsPerCreator: 1,
    dueDate: ts + 7 * DAY,
  });
  const mission = async () =>
    (await admin.query(api.assignments.listAssignments, {})).find(
      (x) => x.formatId === formatId && x.creatorId === A.creatorId,
    )!;
  const a = await mission();

  // Avant la validation de la vidéo : refusé.
  await expect(
    A.client.mutation(api.assignments.publishOneTarget, {
      projectId,
      id: a._id,
      platform: "TikTok",
      url: tkUrl,
    }),
  ).rejects.toThrow(/ERR_PUBLISH_BEFORE_APPROVAL|validation/i);

  await admin.mutation(api.assignments.e2eSetAssignmentStatus, {
    secret: E2E_SECRET,
    id: a._id,
    status: "to_publish",
  });

  // Une plateforme que la mission ne vise pas : refusé.
  await expect(
    A.client.mutation(api.assignments.publishOneTarget, {
      projectId,
      id: a._id,
      platform: "Instagram",
      url: `https://www.instagram.com/reel/ul${ts}/`,
    }),
  ).rejects.toThrow(/ERR_TARGET_NOT_ON_ASSIGNMENT|cible/i);

  const baseLines = async () =>
    (
      (await admin.query(api.payments.listPayments, {})).find(
        (p) => p.creatorId === A.creatorId,
      )?.lineItems ?? []
    ).filter((li) => li.kind === "base" && li.assignmentId === a._id);
  const pubsOf = async () =>
    (await admin.query(api.publications.listPublications, {})).filter(
      (p) => p.postUrl === tkUrl || p.postUrl === ytUrl,
    );

  // ── 1er lien (TikTok) : suivi, pas de paie, mission à publier. ────────────
  const first = await A.client.mutation(api.assignments.publishOneTarget, {
    projectId,
    id: a._id,
    platform: "TikTok",
    url: tkUrl,
  });
  expect(first).toEqual({ ok: true, complete: false, alreadyLinked: false });
  const partial = await mission();
  expect(partial.status).toBe("to_publish");
  expect(
    partial.targets.find((t) => t.platform === "TikTok")?.publishedUrl,
  ).toBe(tkUrl);
  expect(
    partial.targets.find((t) => t.platform === "YouTube")?.publishedUrl,
  ).toBeNull();
  expect((await pubsOf()).map((p) => p.plateforme)).toEqual(["TikTok"]);
  expect(await baseLines()).toHaveLength(0);

  // Le même lien re-collé : rien de neuf.
  const again = await A.client.mutation(api.assignments.publishOneTarget, {
    projectId,
    id: a._id,
    platform: "TikTok",
    url: tkUrl,
  });
  expect(again).toEqual({ ok: true, complete: false, alreadyLinked: true });
  expect(await pubsOf()).toHaveLength(1);

  // Une plateforme en ligne : la mission ne se supprime plus.
  await expect(
    admin.mutation(api.assignments.deleteAssignment, { id: a._id }),
  ).rejects.toThrow(/ERR_ASSIGNMENT_DELETE_LOCKED|supprimé/i);

  // ── Dernier lien (YouTube) : publiée, une base par cible. ─────────────────
  const last = await A.client.mutation(api.assignments.publishOneTarget, {
    projectId,
    id: a._id,
    platform: "YouTube",
    url: ytUrl,
  });
  expect(last).toEqual({ ok: true, complete: true, alreadyLinked: false });
  const done = await mission();
  expect(done.status).toBe("published");
  expect(new Set((await pubsOf()).map((p) => p.plateforme))).toEqual(
    new Set(["TikTok", "YouTube"]),
  );
  const lines = await baseLines();
  expect(lines.map((li) => li.platform).sort()).toEqual(["TikTok", "YouTube"]);
  expect(lines.reduce((s, li) => s + li.amount, 0)).toBe(20);

  // Après la sortie : idempotent, rien en double.
  const after = await A.client.mutation(api.assignments.publishOneTarget, {
    projectId,
    id: a._id,
    platform: "YouTube",
    url: ytUrl,
  });
  expect(after).toEqual({ ok: true, complete: true, alreadyLinked: true });
  expect(await baseLines()).toHaveLength(2);
  expect(await pubsOf()).toHaveLength(2);
});
