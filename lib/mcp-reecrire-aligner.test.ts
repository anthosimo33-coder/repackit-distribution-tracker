import { beforeEach, describe, expect, it } from "vitest";
import { ecrireReecriture } from "../convex/mcpWritesMissions";
import { ecrireDefaire } from "../convex/mcpDefaire";
import { memoryDb, type MemoryDb, type MemoryDoc } from "./convex-memory-db";

/**
 * `reecrire_mission` avec `aligner_sur_video` — incident Deeja du 18/12/2026 :
 * ses scripts ont changé sans qu'on la prévienne, elle a tourné les anciens, et
 * les stats par script (qui lisent `publications.scriptCombo`) comptaient ses
 * vues au nouveau script. L'option remet sur la mission ET sur ses publications
 * le script qu'elle a vraiment tourné ; `defaire` remet les deux.
 */

// ─── Une base qui s'écrit ────────────────────────────────────────────────────

type Handler = { _handler: (ctx: unknown, args: unknown) => Promise<unknown> };
const handler = (f: unknown) => (f as Handler)._handler;
type DbLecture = { get(id: string): Promise<MemoryDoc | null>; query(table: string): unknown };

const tableDe = (id: string) => id.slice(0, id.lastIndexOf("_"));
const sansIndefinis = (champs: Record<string, unknown>) => {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(champs)) if (v !== undefined) out[k] = v;
  return out;
};

/** `memoryDb` est en lecture seule : refaite après chaque écriture, documents remplacés, jamais mutés. */
class Base {
  readonly t: Record<string, MemoryDoc[]>;
  private mem: MemoryDb | null = null;
  private n = 0;
  private ct = 1_000;

  constructor(t: Record<string, MemoryDoc[]>) {
    this.t = t;
  }

  private lecture(): DbLecture {
    this.mem ??= memoryDb(this.t, { limit: null });
    return this.mem.db as DbLecture;
  }

  private trouver(id: string): { arr: MemoryDoc[]; i: number } {
    const arr = this.t[tableDe(id)];
    const i = arr ? arr.findIndex((d) => d._id === id) : -1;
    if (!arr || i < 0) throw new Error(`document absent : ${id}`);
    return { arr, i };
  }

  readonly db = {
    get: (id: string) => this.lecture().get(id),
    query: (table: string) => this.lecture().query(table),
    normalizeId: (table: string, id: string) => (tableDe(id) === table ? id : null),
    insert: async (table: string, champs: Record<string, unknown>) => {
      this.n += 1;
      this.ct += 1;
      const _id = `${table}_w${this.n}`;
      (this.t[table] ??= []).push({ _id, _creationTime: this.ct, ...sansIndefinis(champs) });
      this.mem = null;
      return _id;
    },
    patch: async (id: string, champs: Record<string, unknown>) => {
      const { arr, i } = this.trouver(id);
      const nouveau: MemoryDoc = { ...arr[i] };
      for (const [k, v] of Object.entries(champs)) {
        if (v === undefined) delete nouveau[k];
        else nouveau[k] = v;
      }
      arr[i] = nouveau;
      this.mem = null;
    },
    replace: async (id: string, champs: Record<string, unknown>) => {
      const { arr, i } = this.trouver(id);
      arr[i] = { _id: arr[i]._id, _creationTime: arr[i]._creationTime, ...sansIndefinis(champs) };
      this.mem = null;
    },
    delete: async (id: string) => {
      const { arr, i } = this.trouver(id);
      arr.splice(i, 1);
      this.mem = null;
    },
  };

  readonly scheduler = {
    runAfter: async () => {
      throw new Error("aucun envoi attendu (pas d'email, rien de planifié)");
    },
  };

  doc(id: string): MemoryDoc {
    const { arr, i } = this.trouver(id);
    return arr[i];
  }

  texte(assignmentId: string): string | undefined {
    return (this.t.assignmentScripts ?? []).find((l) => l.assignmentId === assignmentId)?.text as string | undefined;
  }
}

// ─── Le monde : Deeja, une mission publiée en crosspost, une envoyée ─────────
// Le 18/12, ses missions ont quitté la campagne « Reaction + Demo LAB 🇺🇸 » pour
// « Format parlé : When X says Y 🇺🇸 ». Elle a tourné l'ancien script. Elle publie
// le soir à New York : à Paris, ses posts du 19 tombent le 20.

const P = "projects_snytch";
const U = "users_admin";
const ACCES = { kind: "token", id: "mcpTokens_cle" } as const;
const CAMP_ANCIENNE = "scriptCampaigns_lab";
const CAMP = "scriptCampaigns_whenx";
const NOM_ANCIENNE = "Reaction + Demo LAB 🇺🇸";
const POST19 = Date.UTC(2026, 11, 19, 17, 30);
const POST21 = Date.UTC(2026, 11, 21, 17, 30);
const PUBLIE_TT = Date.UTC(2026, 11, 19, 23, 34); // 20/12 00:34 à Paris, encore le 19 en UTC
const PUBLIE_IG = Date.UTC(2026, 11, 20, 1, 47);

const doc = (_id: string, champs: Record<string, unknown>): MemoryDoc => ({ _id, _creationTime: 1, ...champs });
const brique = (id: string, campaignId: string, kind: string, label: string, content: string) =>
  doc(`scriptBricks_${id}`, { projectId: P, campaignId, kind, label, content, active: true, createdAt: 1 });

/** Le combo NOUVEAU (posé le 18/12) : celui que la mission et ses publications portent à tort. */
const comboNeuf = {
  campaignId: CAMP,
  hookBrickId: "scriptBricks_h2",
  fluxBrickId: "scriptBricks_f2",
  ctaBrickId: "scriptBricks_c2",
};
const comboPubNeuf = { ...comboNeuf, comboKey: "scriptBricks_h2:scriptBricks_f2:scriptBricks_c2" };
/** Ce qu'elle a vraiment tourné. */
const comboPubAncien = {
  campaignId: CAMP_ANCIENNE,
  hookBrickId: "scriptBricks_h1",
  fluxBrickId: "scriptBricks_f1",
  ctaBrickId: "scriptBricks_c1",
  comboKey: "scriptBricks_h1:scriptBricks_f1:scriptBricks_c1",
};

/** Ses vidéos à reproduire d'alors ; l'ancienne campagne en montre une autre. */
const VIDEOS = [{ url: "https://www.tiktok.com/@kellyszcretacc/video/7716876581188275489", addedAt: 1_765_000_000_000 }];
const VIDEOS_LAB = [{ url: "https://www.tiktok.com/@snytch.lab/video/7701234567890123456", addedAt: 1_760_000_000_000 }];

function monde(): Base {
  const pub = (id: string, plateforme: string, compte: string, datePubli: number, postUrl: string) =>
    doc(`publications_${id}`, {
      projectId: P,
      plateforme,
      compte,
      datePubli,
      postUrl,
      hookText: "",
      vuesLatest: id === "tt" ? 41_873 : 2_214,
      scriptCombo: comboPubNeuf,
      assignmentId: "assignments_publiee",
    });
  return new Base({
    users: [doc(U, { role: "superadmin", name: "Admin" })],
    projects: [doc(P, { name: "snytch" })],
    mcpTokens: [doc("mcpTokens_cle", { userId: U, name: "Claude", writeScopes: ["missions"] })],
    creators: [doc("creators_deeja", { projectId: P, name: "Deeja" })],
    comptes: [
      doc("comptes_tt", { projectId: P, creatorId: "creators_deeja", handle: "@mina_lovestory", plateforme: "TikTok" }),
      doc("comptes_ig", { projectId: P, creatorId: "creators_deeja", handle: "@minas_inlove", plateforme: "Instagram" }),
    ],
    scriptCampaigns: [
      doc(CAMP_ANCIENNE, { projectId: P, name: NOM_ANCIENNE, status: "active", modelVideos: VIDEOS_LAB }),
      doc(CAMP, { projectId: P, name: "Format parlé : When X says Y 🇺🇸", status: "active", modelVideos: VIDEOS }),
    ],
    scriptBricks: [
      brique("h1", CAMP_ANCIENNE, "hook", "H3 — gym", "He said he was at the gym until 11pm."),
      brique("f1", CAMP_ANCIENNE, "flux", "Flux démo", "So I opened Snytch and checked."),
      brique("c1", CAMP_ANCIENNE, "cta", "CTA bio", "link in bio if you need it"),
      brique("h2", CAMP, "hook", "When X — asleep", "Fellas, your girl says \"I was asleep\"?"),
      brique("f2", CAMP, "flux", "Flux When X", "She was online 4 minutes ago."),
      brique("c2", CAMP, "cta", "CTA try", "try it yourself"),
    ],
    assignments: [
      doc("assignments_publiee", {
        projectId: P,
        creatorId: "creators_deeja",
        status: "published",
        postDate: POST19,
        submittedVideoStorageId: "_storage_v19",
        scriptCombo: comboNeuf,
        comboKey: comboPubNeuf.comboKey,
        comboImposed: true,
        modelVideos: VIDEOS,
        targets: [
          { accountId: "comptes_tt", publicationId: "publications_tt", publishedAt: PUBLIE_TT },
          { accountId: "comptes_ig", publicationId: "publications_ig", publishedAt: PUBLIE_IG },
        ],
      }),
      doc("assignments_envoyee", {
        projectId: P,
        creatorId: "creators_deeja",
        status: "video_submitted",
        postDate: POST21,
        submittedVideoStorageId: "_storage_v21",
        scriptCombo: comboNeuf,
        comboKey: comboPubNeuf.comboKey,
        comboImposed: true,
        modelVideos: VIDEOS,
        targets: [{ accountId: "comptes_tt" }, { accountId: "comptes_ig" }],
      }),
    ],
    assignmentScripts: [
      doc("assignmentScripts_publiee", { projectId: P, assignmentId: "assignments_publiee", text: "Fellas, your girl says \"I was asleep\"? She was online 4 minutes ago." }),
      doc("assignmentScripts_envoyee", { projectId: P, assignmentId: "assignments_envoyee", text: "Fellas, your girl says \"I was asleep\"? She was online 4 minutes ago." }),
    ],
    publications: [
      pub("tt", "TikTok", "@mina_lovestory", PUBLIE_TT, "https://www.tiktok.com/@mina_lovestory/video/7718123456789012345"),
      pub("ig", "Instagram", "@minas_inlove", PUBLIE_IG, "https://www.instagram.com/reel/DSx1aBcDeFg/"),
    ],
    mcpWriteLog: [],
  });
}

const cle = { userId: U, projectId: P, acces: ACCES };
// `userId`, `projectId`, `acces` : arguments de la mutation interne (cf mcpWriteMutation).
const ctxDe = (b: Base) => ({ db: b.db, scheduler: b.scheduler });

type Resultat = { summary: string; publicationsCorrigees?: { plateforme: string; compte: string; publieeLe: string; lien?: string }[] };
const reecrire = (b: Base, args: Record<string, unknown>) =>
  handler(ecrireReecriture)(ctxDe(b), { ...cle, ...args }) as Promise<Resultat>;
const defaire = (b: Base, rang: number) =>
  handler(ecrireDefaire)(ctxDe(b), { ...cle, rang, outil: "reecrire_mission" }) as Promise<{ summary: string }>;

const ANCIEN = { campagneBriques: NOM_ANCIENNE, hook: "H3 — gym", flux: "Flux démo", legende: "CTA bio" };
const MOTIF = "script changé le 18/12 sans la prévenir ; elle a tourné l'ancien";
const TEXTE_NEUF = "Fellas, your girl says \"I was asleep\"? She was online 4 minutes ago.";

// ─── Les cas ─────────────────────────────────────────────────────────────────

describe("reecrire_mission — aligner_sur_video", () => {
  let b: Base;
  beforeEach(() => {
    b = monde();
  });

  it("sans l'option : refuse une mission dont la vidéo est envoyée, et une publiée — rien n'est écrit", async () => {
    const avant = JSON.stringify(b.t);
    await expect(reecrire(b, { createatrice: "Deeja", jour: "2026-12-21", ...ANCIEN })).rejects.toThrow(
      /vidéo déjà envoyée .* déjà tournée/,
    );
    await expect(reecrire(b, { createatrice: "Deeja", jour: "2026-12-19", ...ANCIEN })).rejects.toThrow(/déjà publiée/);
    expect(JSON.stringify(b.t)).toBe(avant);
  });

  it("l'option exige un motif, et le motif ne sert qu'avec l'option", async () => {
    await expect(
      reecrire(b, { createatrice: "Deeja", jour: "2026-12-19", ...ANCIEN, alignerSurVideo: true, motif: "  " }),
    ).rejects.toThrow(/donne le « motif »/);
    await expect(reecrire(b, { createatrice: "Deeja", jour: "2026-12-21", ...ANCIEN, motif: MOTIF })).rejects.toThrow(
      /ne sert qu'avec « aligner_sur_video »/,
    );
    expect(b.t.mcpWriteLog).toHaveLength(0);
  });

  it("avec l'option : la mission publiée et ses deux publications reprennent le script tourné, rien d'autre ne bouge", async () => {
    const missionAvant = { ...b.doc("assignments_publiee") };
    const r = await reecrire(b, { createatrice: "Deeja", jour: "2026-12-19", ...ANCIEN, alignerSurVideo: true, motif: MOTIF });

    const m = b.doc("assignments_publiee");
    expect(m.scriptCombo).toMatchObject({
      campaignId: CAMP_ANCIENNE,
      hookBrickId: "scriptBricks_h1",
      fluxBrickId: "scriptBricks_f1",
      ctaBrickId: "scriptBricks_c1",
    });
    expect(m.comboKey).toBe(comboPubAncien.comboKey);
    expect(b.texte("assignments_publiee")).toContain("He said he was at the gym until 11pm.");
    // Rien d'autre : statut, vidéo, date, comptes et liens, vidéos à reproduire
    // (l'autre campagne en montre d'autres : sans l'option, elles changeraient).
    for (const champ of ["status", "postDate", "submittedVideoStorageId", "targets", "modelVideos"]) {
      expect(m[champ], champ).toEqual(missionAvant[champ]);
    }

    for (const [id, vues, publie] of [["publications_tt", 41_873, PUBLIE_TT], ["publications_ig", 2_214, PUBLIE_IG]] as const) {
      const p = b.doc(id);
      expect(p.scriptCombo, id).toEqual(comboPubAncien);
      expect(p.vuesLatest, id).toBe(vues);
      expect(p.datePubli, id).toBe(publie);
    }
    expect(r.publicationsCorrigees).toEqual([
      { plateforme: "TikTok", compte: "@mina_lovestory", publieeLe: "2026-12-20", lien: "https://www.tiktok.com/@mina_lovestory/video/7718123456789012345" },
      { plateforme: "Instagram", compte: "@minas_inlove", publieeLe: "2026-12-20", lien: "https://www.instagram.com/reel/DSx1aBcDeFg/" },
    ]);
    expect(r.summary).toContain(`motif : ${MOTIF}`);
    expect(r.summary).toContain("2 publications corrigées");

    // Journalisé, avec de quoi défaire les publications.
    expect(b.t.mcpWriteLog).toHaveLength(1);
    const j = b.t.mcpWriteLog[0] as MemoryDoc & { annulation: { aligne?: boolean; publications?: { publicationId: string }[] } };
    expect(j.tool).toBe("reecrire_mission");
    expect(j.annulation.aligne).toBe(true);
    expect(j.annulation.publications?.map((x) => x.publicationId)).toEqual(["publications_tt", "publications_ig"]);
  });

  it("avec l'option sur une vidéo envoyée pas encore publiée : la mission seule", async () => {
    const r = await reecrire(b, { createatrice: "Deeja", jour: "2026-12-21", ...ANCIEN, alignerSurVideo: true, motif: MOTIF });
    const m = b.doc("assignments_envoyee");
    expect(m.scriptCombo).toMatchObject({ hookBrickId: "scriptBricks_h1" });
    expect(m.status).toBe("video_submitted");
    expect(r.publicationsCorrigees).toEqual([]);
    expect(r.summary).toContain("pas encore publiée");
  });

  it("defaire remet le script d'avant sur la mission ET le combo d'avant sur chaque publication", async () => {
    await reecrire(b, { createatrice: "Deeja", jour: "2026-12-19", ...ANCIEN, alignerSurVideo: true, motif: MOTIF });
    const r = await defaire(b, 1);

    const m = b.doc("assignments_publiee");
    expect(m.scriptCombo).toMatchObject(comboNeuf);
    expect(m.comboKey).toBe(comboPubNeuf.comboKey);
    expect(b.texte("assignments_publiee")).toBe(TEXTE_NEUF);
    expect(b.doc("publications_tt").scriptCombo).toEqual(comboPubNeuf);
    expect(b.doc("publications_ig").scriptCombo).toEqual(comboPubNeuf);
    expect(r.summary).toContain("Combo d'avant remis sur 2 publications");
  });

  it("defaire refuse, sans rien écrire, si le combo d'une publication a changé depuis", async () => {
    await reecrire(b, { createatrice: "Deeja", jour: "2026-12-19", ...ANCIEN, alignerSurVideo: true, motif: MOTIF });
    await b.db.patch("publications_ig", { scriptCombo: { ...comboPubAncien, notifBrickId: "scriptBricks_h2" } });
    const avant = JSON.stringify(b.t);
    await expect(defaire(b, 1)).rejects.toThrow(/publication Instagram @minas_inlove a changé depuis/);
    expect(JSON.stringify(b.t)).toBe(avant);
  });
});
