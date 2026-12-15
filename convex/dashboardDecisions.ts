import {
  permissionQuery,
  type ProjectQueryCtx,
} from "./functions";
import type { QueryCtx } from "./_generated/server";
import {
  readDashboardCache,
  writeDashboardCacheIfChanged,
} from "./dashboardCache";
import { internalQuery } from "./_generated/server";
import { e2eMutation } from "./functions";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { loadPublicationAssignmentIndex, postLabel, refsParLiens } from "./trackerData";
import { ficheEnTest, recruitsFromDocs } from "./recruitTrial";
import { showcaseSlug } from "./showcase";
import { showcaseStatsOf } from "./showcaseStats";
import {
  detectOpenDoor,
  detectDeadHooks,
  detectAccountAlarms,
  computeDelta24h,
  computeFollowersDelta,
  freshestReading,
  type PostSignal,
  type ReadingSource,
  type AccountAlarm,
} from "./decisions";
import {
  RECENT_WINDOW_MS,
  OPEN_DOOR_MAX_AGE_MS,
  PENDING_POST_MAX_AGE_MS,
  ACCOUNT_ALARM_RUN_LENGTH,
} from "./decisionThresholds";
import {
  LAB_CAMPAIGN_NAME,
  PROVEN_CAMPAIGN_NAME,
  campaignNameMatches,
  bestRun,
  qualifiesForGraduation,
} from "./graduation";

/**
 * QUERY D'ASSEMBLAGE du dashboard décisionnel — la seule lecture serveur des
 * deux sections « À décider » et « Posts des dernières 48 h ».
 *
 * Toute la LOGIQUE vit dans les modules purs déjà testés (convex/decisions.ts,
 * convex/graduation.ts) : cette query ne fait que joindre les tables et leur
 * tendre les signaux. Un seuil qui apparaîtrait ici serait au mauvais endroit.
 *
 * ── Fenêtres ─────────────────────────────────────────────────────────────────
 * La fenêtre « 48 h » est GLISSANTE depuis l'instant de lecture — pas un jour
 * calendaire, donc pas de piège de fuseau ici (le fuseau ne mord que quand on
 * bucketise par jour, cf convex/viewsDaily.ts). Les dates AFFICHÉES restent
 * formatées en Europe/Paris côté client.
 *
 * ── Choix de population, tous documentés ─────────────────────────────────────
 *  - HOOKS MORTS : seuls les runs SORTIS DE FENÊTRE (> 48 h) comptent — un post
 *    de 6 h à 300 vues n'est pas un run raté, c'est un run en cours. Et seuls
 *    les hooks encore ACTIFS sont proposés (désactiver un hook déjà désactivé
 *    n'est pas une décision).
 *  - ALARME : les posts de moins de 12 h (« en attente ») sont exclus de la
 *    série — compter un post pas encore parti ferait sonner l'alarme sur du
 *    vide. La série se lit du plus récent, bornée aux ~8 derniers posts.
 *  - GRADUATION : hooks ACTIFS du LAB dont le MEILLEUR run qualifie. La règle
 *    exige les saves : tant que la collecte ne peuple pas, la liste est vide —
 *    dormance voulue, cf convex/decisions.ts.
 *  - RECRUES À TRANCHER : fiches en test (ni en pause, ni parties, ni déjà
 *    tranchées) dont les 10 premières vidéos promo rendent un verdict — règle
 *    et seuils dans convex/recruitTrial.ts. Vues = relevé le plus récent, le
 *    relevé rapide des 48 h primant sur celui de la nuit.
 */
export const decisionDashboard = permissionQuery("content.analytics")({
  args: {},
  handler: async (ctx): Promise<DecisionDashboard> => decisionDashboardCore(ctx),
});

/** Le calcul de l'écran — appelé par la query ci-dessus ET par l'outil MCP `dashboard`. */
export async function decisionDashboardCore(ctx: ProjectQueryCtx): Promise<DecisionDashboard> {
    // LU DANS LE CACHE (convex/dashboardCache.ts, recalculé toutes les heures).
    // Cette query est montée sur l'ACCUEIL admin : elle relit tout le projet
    // (~2,4 MB) et se relançait à chaque écriture de la journée — 689 MB le
    // 2026-09-19. Sans row en cache (projet neuf), calcul en direct.
    const cached = await readDashboardCache(ctx, ctx.projectId, "decisions");
    if (cached !== null) {
      const parsed = JSON.parse(cached) as Omit<DecisionDashboard, "recruits"> &
        Partial<Pick<DecisionDashboard, "recruits">>;
      // Une row écrite AVANT l'ajout des recrues n'a pas le champ jusqu'au
      // recalcul suivant (≤ 1 h) : sans ce défaut, l'écran lirait
      // `undefined.length` et l'accueil entier tomberait.
      if (parsed.recruits === undefined) parsed.recruits = [];
      return parsed as DecisionDashboard;
    }
    return computeDecisionDashboard(ctx, ctx.projectId, Date.now());
}

export type DecisionDashboard = Awaited<
  ReturnType<typeof computeDecisionDashboard>
>;

export async function computeDecisionDashboard(
  ctx: QueryCtx,
  projectId: Id<"projects">,
  now: number,
) {
  return (await decisionsEtDocs(ctx, projectId, now)).dashboard;
}

/**
 * Les décisions, et les documents qu'elles ont lus pour les faire : la passe
 * horaire en tire aussi les compteurs de la vitrine (cf `computeDecisionsJson`),
 * sans les relire.
 */
async function decisionsEtDocs(
  ctx: QueryCtx,
  projectId: Id<"projects">,
  now: number,
) {

    const [pubs, creators, formats, campaigns, comptes] = await Promise.all([
      ctx.db
        .query("publications")
        .withIndex("by_project", (q) => q.eq("projectId", projectId))
        .collect(),
      ctx.db
        .query("creators")
        .withIndex("by_project", (q) => q.eq("projectId", projectId))
        .collect(),
      ctx.db
        .query("formats")
        .withIndex("by_project", (q) => q.eq("projectId", projectId))
        .collect(),
      ctx.db
        .query("scriptCampaigns")
        .withIndex("by_project", (q) => q.eq("projectId", projectId))
        .collect(),
      ctx.db
        .query("comptes")
        .withIndex("by_project", (q) => q.eq("projectId", projectId))
        .collect(),
    ]);

    const campaignById = new Map(campaigns.map((c) => [c._id as string, c]));
    const compteByHandle = new Map(comptes.map((c) => [c.handle, c]));
    const lab = campaigns.find((c) =>
      campaignNameMatches(c.name, LAB_CAMPAIGN_NAME),
    );
    const proven = campaigns.find((c) =>
      campaignNameMatches(c.name, PROVEN_CAMPAIGN_NAME),
    );

    const published = pubs.filter(
      (p) => typeof p.postUrl === "string" && p.postUrl.length > 0,
    );
    const settled = published
      .filter((p) => now - p.datePubli >= PENDING_POST_MAX_AGE_MS)
      .sort((a, b) => b.datePubli - a.datePubli);

    // ── Les créatrices à nommer, et les missions des recrues ─────────────────
    // L'écran ne nomme que les posts des 48 h et, par compte, le DERNIER post
    // de la série d'alarme (`detectAccountAlarms` ne lit le nom que de la tête
    // de série). Leurs missions se lisent par le lien de chaque publication
    // (cf convex/publicationLinks) ; les recrues, par les missions des seules
    // fiches encore en test. Toutes les missions du projet (3,5 Mo sur Snytch,
    // chaque heure) ne se relisent plus que si un lien manque ou ne se vérifie
    // pas — même résultat, au coût d'avant.
    const aNommer = new Map<string, Doc<"publications">>();
    for (const p of published) {
      if (now - p.datePubli <= RECENT_WINDOW_MS) aNommer.set(p._id as string, p);
    }
    const tetes = new Set<string>();
    for (const p of settled) {
      if (tetes.has(p.compte)) continue;
      tetes.add(p.compte);
      aNommer.set(p._id as string, p);
    }
    const parLiens = await refsParLiens(ctx, projectId, [...aNommer.values()], creators, formats);
    const index =
      parLiens === null
        ? await loadPublicationAssignmentIndex({ ...ctx, projectId }, { creators, formats })
        : {
            refs: parLiens,
            assignments: (
              await Promise.all(
                creators.filter(ficheEnTest).map((c) =>
                  ctx.db
                    .query("assignments")
                    .withIndex("by_creator", (q) => q.eq("creatorId", c._id))
                    .collect(),
                ),
              )
            )
              .flat()
              .filter((a) => a.projectId === projectId),
            creators,
          };
    const refs = index.refs;

    // ── Deltas d'abonnés PAR COMPTE (un chargement par compte concerné) ──────
    // Seuls les comptes ayant publié dans la fenêtre en ont besoin : le tableau
    // 48 h est la seule surface qui les affiche.
    const recentHandles = [
      ...new Set(
        published
          .filter((p) => now - p.datePubli <= RECENT_WINDOW_MS)
          .map((p) => p.compte),
      ),
    ];
    const followersByHandle = new Map<string, number | null>();
    for (const handle of recentHandles) {
      const compte = compteByHandle.get(handle);
      if (!compte) {
        followersByHandle.set(handle, null);
        continue;
      }
      // 4 jours d'historique : assez pour deux nuits de relevés plus la marge
      // d'un raté, sans charger toute la vie du compte.
      const snaps = await ctx.db
        .query("accountProfileSnapshots")
        .withIndex("by_compte_capturedAt", (q) =>
          q
            .eq("compteId", compte._id)
            .gte("capturedAt", now - 4 * 86_400_000),
        )
        .collect();
      followersByHandle.set(handle, computeFollowersDelta(snaps));
    }

    /**
     * Type ÉDITORIAL d'un post (badge du tableau 48 h) : campagne prouvée →
     * « prouvé », LAB → « lab », sinon warmup/promo selon le flag. Dérivé des
     * MÊMES campagnes que la graduation — un renommage qui casserait l'une
     * casserait l'autre au même endroit.
     */
    const typeOf = (p: Doc<"publications">): "prouve" | "lab" | "warmup" | "promo" => {
      const cid = p.scriptCombo?.campaignId as string | undefined;
      if (cid !== undefined && proven !== undefined && cid === (proven._id as string)) return "prouve";
      if (cid !== undefined && lab !== undefined && cid === (lab._id as string)) return "lab";
      return p.isWarmup === true ? "warmup" : "promo";
    };

    // ── PostSignal d'une publication (+ libellé et type pour l'affichage) ────
    type Post48h = PostSignal & {
      label: string;
      type: string;
      snapshotAt: number | null;
      snapshotSource: ReadingSource | null;
      /** @ du vrai propriétaire si le post est à un autre compte (cf foreignOwner). */
      foreignOwner: string | null;
    };
    const signalOf = async (p: Doc<"publications">): Promise<Post48h> => {
      const ref = refs.get(p._id as string);
      const hookBrickId = (p.scriptCombo?.hookBrickId as string) ?? null;
      // Historique de CETTE publication (≤ 48 h de vie → une poignée de rows).
      const snaps = await ctx.db
        .query("metricSnapshots")
        .withIndex("by_publication_and_capturedAt", (q) =>
          q.eq("publicationId", p._id),
        )
        .collect();
      // RELEVÉ RAPIDE (toutes les 2 h sur les 36 premières heures, cf
      // convex/earlyReadings.ts) : une série à part, jamais écrite dans
      // metricSnapshots. Sans elle, un post de 13 h restait « en attente de
      // relevé » jusqu'à 23 h 30 alors qu'il avait été relu trois fois.
      const rapides = await ctx.db
        .query("earlyReadings")
        .withIndex("by_publication_capturedAt", (q) => q.eq("publicationId", p._id))
        .collect();
      const dernierRapide = rapides.reduce<(typeof rapides)[number] | null>(
        (m, r) => (m === null || r.capturedAt > m.capturedAt ? r : m),
        null,
      );
      const retenu = freshestReading(
        p.latestSnapshotAt === undefined
          ? null
          : {
              at: p.latestSnapshotAt,
              vues: p.vuesLatest ?? 0,
              likes: p.likesLatest ?? 0,
              saves: p.savesLatest ?? null,
            },
        dernierRapide === null
          ? null
          : {
              at: dernierRapide.capturedAt,
              vues: dernierRapide.vues,
              likes: dernierRapide.likes ?? null,
              saves: dernierRapide.saves ?? null,
            },
      );
      // Sans aucun relevé : les valeurs d'avant (0, « en attente » à l'écran).
      const vues = retenu?.vues ?? p.vuesLatest ?? 0;
      // LIEN D'UN AUTRE COMPTE : les relevés éventuellement présents ont été
      // écrits avant que le compte soit confirmé, et décrivent le post de
      // quelqu'un d'autre. Ils ne comptent ni dans la somme du compte, ni pour
      // une porte ouverte ; la ligne affiche « — » et dit pourquoi.
      const foreignOwner = p.foreignOwner?.username ?? null;
      if (foreignOwner !== null) {
        return {
          publicationId: p._id as string,
          compte: p.compte,
          plateforme: p.plateforme,
          creatorId: (ref?.creatorId as string) ?? null,
          creatorName: ref?.creatorName ?? null,
          postedAt: p.datePubli,
          vues: 0,
          likes: 0,
          saves: null,
          delta24h: null,
          followersDelta: followersByHandle.get(p.compte) ?? null,
          hookBrickId,
          label: postLabel(p),
          type: typeOf(p),
          snapshotAt: null,
          snapshotSource: null,
          foreignOwner,
        };
      }
      return {
        publicationId: p._id as string,
        compte: p.compte,
        plateforme: p.plateforme,
        creatorId: (ref?.creatorId as string) ?? null,
        creatorName: ref?.creatorName ?? null,
        postedAt: p.datePubli,
        vues,
        likes: retenu === null ? (p.likesLatest ?? 0) : retenu.likes,
        saves: retenu === null ? (p.savesLatest ?? null) : retenu.saves,
        delta24h: computeDelta24h(
          p.datePubli,
          vues,
          [...snaps, ...rapides.map((r) => ({ capturedAt: r.capturedAt, vues: r.vues }))],
          now,
        ),
        followersDelta: followersByHandle.get(p.compte) ?? null,
        hookBrickId,
        label: postLabel(p),
        type: typeOf(p),
        // Instant du relevé qui porte vues/likes/saves affichés — l'écran le
        // DATE quand il n'est pas d'aujourd'hui : « 3 218 · au 16/08 » vaut
        // mieux qu'un tiret, tant que la date est visible. Et il dit DE QUEL
        // relevé il s'agit : 23 h 30, ou l'heure du relevé rapide.
        snapshotAt: retenu?.at ?? null,
        snapshotSource: retenu?.source ?? null,
        // Le 18/10/2026, c'est sur ce tableau que 371 878 vues d'un reel de
        // @princiaconfort se sont affichées comme celles de @quentin.snytch.
        foreignOwner: null,
      };
    };

    // ── Section « Posts des dernières 48 h » + portes ouvertes ───────────────
    const posts48h: Post48h[] = [];
    for (const p of published) {
      if (now - p.datePubli > RECENT_WINDOW_MS) continue;
      posts48h.push(await signalOf(p));
    }
    posts48h.sort((a, b) => b.postedAt - a.postedAt);
    const openDoors = posts48h
      .map((p) => detectOpenDoor(p, now))
      .filter((d): d is NonNullable<typeof d> => d !== null);

    // ── ALARME — série des derniers posts par compte, hors « en attente » ────
    // Le nom n'est résolu que pour la tête de chaque série (cf `aNommer`) : les
    // autres posts n'en ont pas besoin, `detectAccountAlarms` ne lit que celui
    // de la tête.
    const byCompteDesc = new Map<string, PostSignal[]>();
    for (const p of settled) {
      const arr = byCompteDesc.get(p.compte) ?? [];
      if (arr.length >= ACCOUNT_ALARM_RUN_LENGTH + 3) continue;
      // Les signaux d'alarme n'ont besoin ni du delta ni des abonnés : version
      // allégée SANS lecture de snapshots (les 5 derniers posts suffisent).
      arr.push({
        publicationId: p._id as string,
        compte: p.compte,
        plateforme: p.plateforme,
        creatorId: (refs.get(p._id as string)?.creatorId as string) ?? null,
        creatorName: refs.get(p._id as string)?.creatorName ?? null,
        postedAt: p.datePubli,
        vues: p.vuesLatest ?? 0,
        likes: p.likesLatest ?? 0,
        saves: p.savesLatest ?? null,
        delta24h: null,
        followersDelta: null,
        hookBrickId: (p.scriptCombo?.hookBrickId as string) ?? null,
      });
      byCompteDesc.set(p.compte, arr);
    }
    const alarms: AccountAlarm[] = detectAccountAlarms(byCompteDesc);

    // ── HOOKS MORTS — runs sortis de fenêtre, hooks encore actifs ────────────
    const settledOld = settled.filter(
      (p) => now - p.datePubli > OPEN_DOOR_MAX_AGE_MS && p.scriptCombo,
    );
    const deadCandidates = detectDeadHooks(
      settledOld.map((p) => ({
        publicationId: p._id as string,
        compte: p.compte,
        plateforme: p.plateforme,
        creatorId: null,
        creatorName: null,
        postedAt: p.datePubli,
        vues: p.vuesLatest ?? 0,
        likes: p.likesLatest ?? 0,
        saves: null,
        delta24h: null,
        followersDelta: null,
        hookBrickId: p.scriptCombo?.hookBrickId as string,
      })),
    );
    // BRIQUES LUES PAR ID — celles des seuls hooks candidats (et, plus bas, les
    // hooks du LAB par l'index de leur campagne) : le passage horaire relisait
    // toutes les briques du projet, 0,85 Mo sur Snytch, 24 fois par jour. Une
    // brique d'un autre projet reste écartée, comme avec la lecture par projet.
    const brickById = new Map<string, Doc<"scriptBricks">>();
    for (const b of await Promise.all(
      [...new Set(deadCandidates.map((d) => d.hookBrickId))].map((id) =>
        ctx.db.get(id as Id<"scriptBricks">),
      ),
    )) {
      if (b !== null && b.projectId === projectId) brickById.set(b._id as string, b);
    }
    const deadHooks = deadCandidates.flatMap((d) => {
      const brick = brickById.get(d.hookBrickId);
      if (!brick || !brick.active) return [];
      return [
        {
          // Champs listés un par un : le signal vient d'un module pur, mais la
          // garde anti-fuite (scripts/check-db-spread) ne distingue pas un
          // spread d'objet local d'un spread de document — et elle a raison de
          // ne pas essayer.
          kind: d.kind,
          hookBrickId: d.hookBrickId,
          runs: d.runs,
          bestViews: d.bestViews,
          brickId: brick._id,
          content: brick.content,
          campaignName:
            campaignById.get(brick.campaignId as string)?.name ?? "?",
        },
      ];
    });

    // ── GRADUATIONS — hooks actifs du LAB dont le meilleur run qualifie ──────
    const runsByHook = new Map<
      string,
      { vues: number; likes: number; saves: number | null }[]
    >();
    for (const p of published) {
      const h = p.scriptCombo?.hookBrickId as string | undefined;
      if (!h) continue;
      const arr = runsByHook.get(h) ?? [];
      arr.push({
        vues: p.vuesLatest ?? 0,
        likes: p.likesLatest ?? 0,
        saves: p.savesLatest ?? null,
      });
      runsByHook.set(h, arr);
    }
    // Les hooks du LAB, par l'index de leur campagne : même ensemble, même
    // ordre (création) que le filtre sur toutes les briques du projet.
    const labHooks =
      lab === undefined
        ? []
        : await ctx.db
            .query("scriptBricks")
            .withIndex("by_campaign_kind", (q) =>
              q.eq("campaignId", lab._id).eq("kind", "hook"),
            )
            .collect();
    const graduations =
      lab === undefined
        ? []
        : labHooks.flatMap((b) => {
            if (b.projectId !== projectId || !b.active) {
              return [];
            }
            const runs = runsByHook.get(b._id as string) ?? [];
            const best = bestRun(runs);
            if (best === null || !qualifiesForGraduation(best)) return [];
            return [
              {
                brickId: b._id as Id<"scriptBricks">,
                content: b.content,
                best,
                runs: runs.length,
              },
            ];
          });

    // ── RECRUES À TRANCHER — test des 10 premières vidéos, cf recruitTrial ───
    // Le relevé rapide des posts récents prime sur celui de la nuit : un post
    // de 20 h à 12 000 vues ne doit pas attendre 23 h 30 pour faire garder.
    const fresher = new Map<string, number>();
    for (const p of posts48h) {
      if (p.snapshotAt !== null) fresher.set(p.publicationId, p.vues);
    }
    const recruits = recruitsFromDocs({
      creators: index.creators,
      assignments: index.assignments,
      publications: pubs,
      fresher,
      now,
    });

    const dashboard = {
      posts48h,
      openDoors,
      alarms,
      deadHooks,
      graduations,
      recruits,
      // La modale « Programmer la frappe » assigne la campagne des ouvertures
      // prouvées ; absente sur ce projet → le bouton l'explique au lieu d'ouvrir.
      provenCampaign: proven
        ? { id: proven._id as Id<"scriptCampaigns">, name: proven.name }
        : null,
    };
    return { dashboard, publications: pubs, creators };
}

/**
 * Les JSON rangés par le cron dans `dashboardCache` (cf convex/dashboardCache) :
 * les décisions, et — pour le projet en vitrine seulement — les compteurs de la
 * page d'accueil publique (`showcase.getShowcaseStats`), tirés des mêmes
 * publications et fiches que celles que les décisions viennent de lire.
 */
export const computeDecisionsJson = internalQuery({
  args: { projectId: v.id("projects") },
  handler: async (
    ctx,
    { projectId },
  ): Promise<{ decisions: string; showcaseStats: string | null }> => {
    const { dashboard, publications, creators } = await decisionsEtDocs(
      ctx,
      projectId,
      Date.now(),
    );
    const project = await ctx.db.get(projectId);
    return {
      decisions: JSON.stringify(dashboard),
      showcaseStats:
        project !== null && project.slug === showcaseSlug()
          ? JSON.stringify(showcaseStatsOf(publications, creators))
          : null,
    };
  },
});

/** E2E — recalcul immédiat des décisions, sans attendre le cron. */
export const e2eRefreshDecisionsCache = e2eMutation({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }): Promise<{ changed: boolean }> =>
    writeDashboardCacheIfChanged(
      ctx,
      projectId,
      "decisions",
      JSON.stringify(
        await computeDecisionDashboard(ctx, projectId, Date.now()),
      ),
    ),
});
