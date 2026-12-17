import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import type { ProjectQueryCtx } from "../convex/functions";
import {
  buildPublicationAssignmentMap,
  listTrackerPostsCore,
  postLabel,
  publishedAndMatches,
  type FilterArgs,
} from "../convex/trackerData";
import { qualificationOf } from "../convex/quadrant";
import { collectAvailability } from "../convex/collectAvailability";
import { savesAvailability } from "../convex/decisionThresholds";
import { memoryDb, type MemoryDoc } from "./convex-memory-db";

/**
 * Tracker (`listTrackerPosts`, et l'outil MCP `meilleurs_posts`) : la query
 * relisait toutes les publications ET toutes les missions du projet à chaque
 * appel, même pour une période de deux semaines. Elle lit désormais la période
 * par l'index `by_project_datePubli`, et le créateur / format nommé par le lien
 * publication → mission quand tous les posts à nommer en ont un qui se vérifie
 * — sinon toutes les missions, comme avant.
 *
 * Chaque test compare la sortie à celle du calcul d'avant (recopié tel quel
 * ci-dessous) et pèse ce qui a été lu. Données inventées.
 */

const HEURE = 3_600_000;
const DAY = 24 * HEURE;
const NOW = Date.parse("2026-12-17T10:40:00Z");
const P = "projects_principal";
const AUTRE = "projects_voisin";

let seq = 0;
const doc = (table: string, champs: Record<string, unknown>): MemoryDoc => {
  seq += 1;
  return {
    _id: `${table}_${String(seq).padStart(6, "0")}`,
    _creationTime: NOW - 400 * DAY + seq * 1_000,
    ...champs,
  };
};
const poids = (docs: readonly MemoryDoc[]) => docs.reduce((n, d) => n + JSON.stringify(d).length, 0);

/** Le texte de mission : c'est lui qui fait le poids d'une assignation. */
const CONSIGNE =
  "Plan serré sur l'écran, la réplique en voix off, puis la réaction en face caméra. ".repeat(8);

type Monde = Record<string, MemoryDoc[]>;
const PLATEFORMES = ["TikTok", "Instagram"] as const;

function mondeVide(): Monde {
  seq = 0;
  return {
    creators: [],
    formats: [],
    scriptCampaigns: [],
    assignments: [],
    publications: [],
  };
}

function publication(t: Monde, projectId: string, plateforme: string, datePubli: number, extra: Record<string, unknown> = {}): MemoryDoc {
  const n = seq + 1;
  const p = doc("publications", {
    projectId,
    carouselId: `S${String(n).padStart(3, "0")}`,
    mediaType: "short",
    plateforme,
    compte: `@essai.${plateforme.toLowerCase()}_${n % 5}`,
    hookText: `Accroche numéro ${n}`,
    datePubli,
    postUrl: `https://exemple.test/p/${n}`,
    postKey: `k${n}`,
    ...(n % 4 === 0 ? { postTitle: `Titre relevé ${n}` } : {}),
    ...(n % 3 === 0
      ? { vuesLatest: 1_000 + ((n * 7_919) % 90_000), likesLatest: 40 + (n % 300), commentsLatest: n % 41, latestSnapshotAt: datePubli + DAY }
      : n % 3 === 1
        ? { collectFailureStreak: 2, lastCollectFailureReason: "HTTP 429" }
        : {}),
    ...(n % 5 === 0 ? { savesLatest: n % 70, quadrant: "scale" } : {}),
    ...extra,
  });
  t.publications.push(p);
  return p;
}

/** Une mission publiée : une publication par plateforme, chacune liée à sa mission. */
function mission(
  t: Monde,
  o: {
    projectId?: string;
    creatorId: string;
    formatId?: string;
    campaignId?: string;
    status?: string;
    publieIlYa: number;
    creatorNameSnapshot?: string;
    warmupInstagram?: boolean;
    /** Publications « à venir » (lien vidé, `postUrl` vide). */
    aVenir?: boolean;
    sansPublication?: boolean;
  },
): { a: MemoryDoc; pubs: MemoryDoc[] } {
  const projectId = o.projectId ?? P;
  const datePubli = NOW - o.publieIlYa * DAY - 5 * HEURE;
  const pubs = o.sansPublication
    ? []
    : PLATEFORMES.map((plateforme) =>
        publication(t, projectId, plateforme, datePubli, {
          ...(o.campaignId ? { scriptCombo: { campaignId: o.campaignId } } : {}),
          ...(plateforme === "Instagram" && o.warmupInstagram ? { isWarmup: true } : {}),
          ...(o.aVenir ? { postUrl: "" } : {}),
        }),
      );
  const a = doc("assignments", {
    projectId,
    creatorId: o.creatorId,
    ...(o.formatId ? { formatId: o.formatId } : {}),
    status: o.status ?? "published",
    dueDate: datePubli + DAY,
    createdAt: datePubli - 3 * DAY,
    instructions: CONSIGNE,
    targets: PLATEFORMES.map((plateforme, i) => ({
      platform: plateforme,
      accountId: `comptes_${plateforme.toLowerCase()}_${o.creatorId}`,
      ...(pubs[i] ? { publicationId: pubs[i]._id, publishedAt: datePubli } : {}),
    })),
    ...(o.creatorNameSnapshot ? { creatorNameSnapshot: o.creatorNameSnapshot } : {}),
  });
  for (const p of pubs) p.assignmentId = a._id;
  t.assignments.push(a);
  return { a, pubs };
}

const SNAPSHOT = "Aurore Delmas-Petit";

/**
 * Six mois de missions publiées, plus ce qui ne se publie pas (à faire,
 * annulées : du poids sans publication), plus — si demandé — les posts sans
 * lien vérifiable : saisi à la main, jamais examiné, lien faux.
 */
function monde(o: { manuelle?: boolean; jamaisExaminee?: boolean; lienFaux?: boolean } = {}) {
  const t = mondeVide();
  const creators = ["Salomé Verdier", "Inaya Rousset", "Bérénice Hamel"].map((name, i) => {
    const c = doc("creators", { projectId: P, name, email: `essai${i}@exemple.test`, status: "active", createdAt: NOW - 300 * DAY });
    t.creators.push(c);
    return c;
  });
  const voisine = doc("creators", { projectId: AUTRE, name: "Maëlle Joubert", email: "voisine@exemple.test", status: "active", createdAt: NOW - 90 * DAY });
  t.creators.push(voisine);
  const formats = ["Capture puis réaction", "Liste en trois temps"].map((name) => {
    const f = doc("formats", { projectId: P, name, type: "short" });
    t.formats.push(f);
    return f;
  });
  const campagnes = ["Labo décembre", "Valeurs sûres"].map((name) => {
    const c = doc("scriptCampaigns", { projectId: P, name, displayName: `${name} (affiché)` });
    t.scriptCampaigns.push(c);
    return c;
  });

  const cas: Record<string, { pubs: MemoryDoc[] }> = {};
  for (let i = 0; i < 90; i++) {
    mission(t, {
      creatorId: creators[i % 3]._id,
      ...(i % 4 !== 3 ? { formatId: formats[i % 2]._id } : {}),
      ...(i % 3 === 0 ? { campaignId: campagnes[i % 2]._id } : {}),
      publieIlYa: 1 + ((i * 37) % 180),
      warmupInstagram: i % 11 === 0,
    });
    if (i % 3 === 0) {
      mission(t, { creatorId: creators[(i + 1) % 3]._id, status: i % 2 ? "todo" : "cancelled", publieIlYa: 0, sansPublication: true });
    }
  }
  // Fiche supprimée (nom figé) et format supprimé, dans les deux dernières semaines.
  cas.ficheSupprimee = mission(t, { creatorId: "creators_supprimee", formatId: "formats_supprime", creatorNameSnapshot: SNAPSHOT, publieIlYa: 6 });
  // Publications remises « à venir » : jamais nommées, quel que soit leur lien.
  cas.aVenir = mission(t, { creatorId: creators[2]._id, formatId: formats[0]._id, publieIlYa: 3, aVenir: true });
  // Un post publié en double d'un autre : écarté avant d'être nommé.
  publication(t, P, "TikTok", NOW - 4 * DAY, { duplicateOf: cas.ficheSupprimee.pubs[0]._id, assignmentId: null });
  // Un brouillon saisi à la main dans la période : sans lien, mais pas publié.
  publication(t, P, "Instagram", NOW + 2 * DAY, { postUrl: undefined, assignmentId: null });
  // Le projet voisin : jamais lu.
  mission(t, { projectId: AUTRE, creatorId: voisine._id, publieIlYa: 2 });

  if (o.manuelle) {
    cas.manuelle = { pubs: [publication(t, P, "TikTok", NOW - 150 * DAY, { assignmentId: null, carouselId: "C001", mediaType: undefined })] };
  }
  if (o.jamaisExaminee) {
    cas.jamaisExaminee = mission(t, { creatorId: creators[1]._id, formatId: formats[1]._id, publieIlYa: 9 });
    for (const p of cas.jamaisExaminee.pubs) delete p.assignmentId;
  }
  if (o.lienFaux) {
    // Le lien désigne une mission qui ne cite pas la publication ; la mission
    // qui la cite vraiment est celle d'une autre créatrice.
    const vraie = mission(t, { creatorId: creators[0]._id, formatId: formats[0]._id, publieIlYa: 5 });
    const autre = mission(t, { creatorId: creators[1]._id, formatId: formats[1]._id, publieIlYa: 5 });
    vraie.pubs[0].assignmentId = autre.a._id;
    cas.lienFaux = vraie;
  }
  return { t, cas, creators, formats, campagnes };
}

/** Le calcul d'AVANT, recopié tel quel (toutes les missions, toutes les publications). */
async function ancienneListe(ctx: ProjectQueryCtx, args: FilterArgs) {
  const refs = await buildPublicationAssignmentMap(ctx);
  const campaignNameById = new Map(
    (
      await ctx.db
        .query("scriptCampaigns")
        .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
        .collect()
    ).map((c) => [c._id as string, c.name]),
  );
  const pubs = await ctx.db
    .query("publications")
    .withIndex("by_project_datePubli", (q) =>
      q.eq("projectId", ctx.projectId),
    )
    .order("desc")
    .collect();
  const rows = [];
  for (const p of pubs) {
    if (!publishedAndMatches(p, args, (id) => refs.get(id))) continue;
    const ref = refs.get(p._id as string) ?? null;
    rows.push({
      _id: p._id,
      carouselId: p.carouselId,
      label: postLabel(p),
      plateforme: p.plateforme,
      mediaType: (p.mediaType ?? "carousel") as
        | "carousel"
        | "short"
        | "screenrecorder",
      compte: p.compte,
      creatorId: ref?.creatorId ?? null,
      creatorName: ref?.creatorName ?? null,
      formatId: ref?.formatId ?? null,
      formatName: ref?.formatName ?? null,
      campaignId: (p.scriptCombo?.campaignId as string | undefined) ?? null,
      campaignName: p.scriptCombo?.campaignId
        ? (campaignNameById.get(p.scriptCombo.campaignId as string) ??
          "Campagne supprimée")
        : null,
      datePubli: p.datePubli,
      postUrl: p.postUrl ?? null,
      isWarmup: p.isWarmup === true,
      qualification: qualificationOf(p.isWarmup),
      vues: p.vuesLatest ?? 0,
      likes: p.likesLatest ?? 0,
      comments: p.commentsLatest ?? 0,
      collect: {
        availability: collectAvailability(p),
        reason: p.lastCollectFailureReason ?? null,
        failureStreak: p.collectFailureStreak ?? 0,
        maskedBelow: p.viewsMaskedBelow ?? null,
      },
      saves: p.savesLatest ?? null,
      savesAvailability: savesAvailability(p.savesLatest, p.plateforme),
      quadrant: p.quadrant ?? null,
    });
  }
  return rows;
}

function contexte(t: Monde) {
  const mem = memoryDb(t, { limit: null });
  const ctx = { db: mem.db, projectId: P as Id<"projects"> };
  return { mem, ctx: ctx as unknown as ProjectQueryCtx };
}

async function avantApres(t: Monde, args: FilterArgs) {
  const avant = contexte(t);
  const attendu = await ancienneListe(avant.ctx, args);
  const apres = contexte(t);
  const obtenu = await listTrackerPostsCore(apres.ctx, args);
  return { attendu, obtenu, avant: avant.mem, apres: apres.mem };
}

/** Les posts que la période fait nommer : publiés, pas en double, hors chauffe. */
const aNommer = (t: Monde, du: number) =>
  t.publications.filter(
    (p) =>
      p.projectId === P &&
      (p.datePubli as number) >= du &&
      typeof p.postUrl === "string" &&
      p.postUrl.length > 0 &&
      p.duplicateOf === undefined &&
      p.isWarmup !== true,
  );

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterAll(() => {
  vi.useRealTimers();
});

describe("Tracker (listTrackerPostsCore) : la période par l'index, le créateur par le lien", () => {
  it("vue par défaut, avec un post saisi à la main : la même liste, et pas un document de plus qu'avant", async () => {
    const { t } = monde({ manuelle: true });
    const { attendu, obtenu, avant, apres } = await avantApres(t, { warmup: "exclude" });
    expect(obtenu).toEqual(attendu);
    // Le post sans lien fait reprendre toutes les missions : rien de lu en plus.
    expect(apres.bytesByTable()).toEqual(avant.bytesByTable());
  });

  it("deux semaines, tous les posts liés : la même liste ; ne lit que la période et ses missions", async () => {
    const { t } = monde();
    const du = NOW - 14 * DAY;
    const { attendu, obtenu, avant, apres } = await avantApres(t, { dateFrom: du, warmup: "exclude" });
    expect(obtenu).toEqual(attendu);
    expect(obtenu.map((r) => [r.creatorName, r.formatName])).toContainEqual([SNAPSHOT, "Format supprimé"]);
    expect(apres.bytesByTable().publications).toBe(
      poids(t.publications.filter((p) => p.projectId === P && (p.datePubli as number) >= du)),
    );
    const missions = new Set(aNommer(t, du).map((p) => p.assignmentId as string));
    expect(apres.bytesByTable().assignments).toBe(poids(t.assignments.filter((a) => missions.has(a._id))));
    console.log(
      `[listTrackerPosts] période de 14 j : ${Math.round(avant.bytes() / 1024)} Ko lus → ${Math.round(apres.bytes() / 1024)} Ko (${avant.reads()} → ${apres.reads()} documents)`,
    );
  });

  it("la même liste qu'avant pour chaque combinaison de filtres", async () => {
    const { t, creators, formats, campagnes } = monde({ manuelle: true, jamaisExaminee: true });
    const combinaisons: FilterArgs[] = [
      {},
      { warmup: "all" },
      { warmup: "only" },
      { dateFrom: NOW - 14 * DAY },
      { dateFrom: NOW - 14 * DAY, warmup: "all" },
      { dateFrom: NOW - 8 * DAY },
      { dateTo: NOW - 60 * DAY },
      { dateFrom: NOW - 90 * DAY, dateTo: NOW - 30 * DAY },
      { dateFrom: NOW - 30 * DAY, dateTo: NOW - 60 * DAY },
      { dateFrom: NOW - 30 * DAY, creatorIds: [creators[1]._id as Id<"creators">] },
      { dateFrom: NOW - 30 * DAY, formatIds: [formats[0]._id as Id<"formats">] },
      { campaignIds: [campagnes[0]._id as Id<"scriptCampaigns">] },
      { dateFrom: NOW - 45 * DAY, plateformes: ["Instagram"], warmup: "all" },
      { comptes: ["@essai.tiktok_2"] },
    ];
    for (const args of combinaisons) {
      const { attendu, obtenu } = await avantApres(t, args);
      expect({ args, lignes: obtenu }).toEqual({ args, lignes: attendu });
    }
  });

  it("un lien qui ne se vérifie pas : reprise de toutes les missions, la vraie créatrice affichée", async () => {
    const { t, cas, creators } = monde({ lienFaux: true });
    const { attendu, obtenu } = await avantApres(t, { dateFrom: NOW - 14 * DAY, warmup: "exclude" });
    expect(obtenu).toEqual(attendu);
    const ligne = obtenu.find((r) => r._id === cas.lienFaux.pubs[0]._id);
    expect(ligne?.creatorName).toBe(creators[0].name);
  });
});
