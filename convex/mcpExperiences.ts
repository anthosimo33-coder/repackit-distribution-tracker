/**
 * EXPÉRIENCES DE HOOKS — des tests A/B que Claude monte et lit.
 *
 *  - `lancer_experience` (domaine Missions, droit `assignments.manage`) : 2 à 4
 *    hooks d'une campagne, MÊMES flux et cta, chez 2 à 10 créatrices. Chaque
 *    créatrice tourne toutes les variantes, une par jour, en carré latin (la
 *    créatrice i au jour j tourne la variante (i + j) mod k) : chaque jour voit
 *    chaque variante, aucun hook n'a « le bon jour ». Une seule transaction —
 *    l'expérience est créée entière ou pas du tout — et UN email par créatrice.
 *  - `experiences` (lecture, droit `content.analytics`) : les vues à J+7 de
 *    chaque mission (le même calcul que l'outil `scripts`), et le verdict de
 *    convex/experienceStats : gagnante seulement si p < 0,05 sur au moins 3
 *    créatrices complètes. Une mission part sur plusieurs plateformes, mais le
 *    verdict n'en lit qu'UNE par créatrice (`plateformeDuVerdict`) : un TikTok
 *    comparé à un reel mesurerait la plateforme, pas le hook.
 *
 * Les missions d'une expérience sont des missions comme les autres : combo
 * IMPOSÉ (comme « Rejouer ce script »), barème de chaque créatrice, journal,
 * Défaire (tant qu'elles ne sont pas commencées).
 */

import { v } from "convex/values";
import type { ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { mcpPermissionQuery, mcpWriteMutation } from "./functions";
import { ERR, err } from "./errorCodes";
import { textResult, ToolError, type McpTool, type ToolResult } from "./mcpProtocol";
import {
  AJOUTE,
  ARG_PROJET,
  briqueDe,
  designerOuRefuser,
  ecrire,
  etatsCrees,
  journaliser,
  resultatEcriture,
  texteArg,
  textesArg,
  type CibleEcriture,
  type DomaineEcriture,
} from "./mcpWriteCommon";
import { designer, jourTexte, plageDepuis, plateformeDepuis, plierTexte, typeContenuDepuis } from "./mcpWriteArgs";
import { jourValide, resoudre } from "./mcpWritesMissions";
import { assembleNoLabels, assignScriptCampaignCore, projectAssignmentsForCooldown } from "./scripts";
import { drawableNotifs, isNotifEnabled } from "./scriptNotif";
import { setAssignmentInstructionsCore } from "./assignments";
import { parisDayStart } from "./managerCpm";
import { shiftDay } from "./analyticsDates";
import { parisDayKey } from "./comptaMath";
import { findMatchingSnapshot } from "./snapshotMatching";
import { analyserExperience, BLOCS_MIN, varianteDe } from "./experienceStats";
import { PLATEFORMES_PAR_DEFAUT, plateformeValidator, type Plateforme } from "./platforms";

// ─── Déclaration des outils ─────────────────────────────────────────────────

export const OUTIL_LANCER_EXPERIENCE: McpTool = {
  name: "lancer_experience",
  title: "Lancer un test A/B de hooks",
  description:
    "MODIFIE les missions : monte un test A/B de 2 à 4 hooks d'une campagne, avec le MÊME flux et le MÊME cta, chez 2 à 10 créateurs. Chaque créateur tourne TOUTES les variantes, une par jour (un jour par hook, dans « jours »), en carré latin : chaque jour voit chaque variante. Chaque vidéo part sur TikTok ET Instagram par défaut ; le verdict se lit sur UNE seule plateforme par créateur, la même pour toutes ses variantes (TikTok s'il y est). Les hooks doivent être ACTIFS (sinon `activer_briques` d'abord — ils entrent alors aussi au tirage normal). Tout est créé en une fois ou rien ; ENVOIE un email « nouvelle mission » par créateur (dis-le avant). Utilise « simuler » pour montrer le plan. Le verdict se lit avec `experiences`, à J+7 de la dernière publication. Pour conclure, il faut au moins 3 créateurs qui publient TOUTES leurs variantes ; 6 ou plus pour espérer un verdict net avec 2 hooks.",
  inputSchema: {
    type: "object",
    properties: {
      projet: ARG_PROJET,
      nom: { type: "string", description: "Nom de l'expérience (unique dans le projet)." },
      campagne: { type: "string", description: "Nom de la campagne (outil `scripts`)." },
      hooks: { type: "array", description: "Les 2 à 4 hooks testés : libellés (outil `scripts`) ou morceaux de texte.", items: { type: "string" }, minItems: 2, maxItems: 4 },
      flux: { type: "string", description: "Le flux commun (libellé). Facultatif si la campagne n'en a qu'un actif." },
      cta: { type: "string", description: "Le cta commun (libellé). Facultatif si la campagne n'en a qu'un actif." },
      createatrices: { type: "array", description: "Les créateurs (2 à 10), par leur nom.", items: { type: "string" }, minItems: 2, maxItems: 10 },
      jours: { type: "array", description: "Un jour de publication par hook, AAAA-MM-JJ (Paris), pas de jour passé.", items: { type: "string" }, minItems: 2, maxItems: 4 },
      plateformes: { type: "array", description: "Plateformes visées (défaut : TikTok ET Instagram) — premier compte disponible de chaque créateur. Une plateforme où il n'a pas de compte disponible est laissée de côté, et le plan la nomme (« sansCompteDisponible ») : dis-le. La PREMIÈRE de la liste est celle du verdict. Pour n'en viser qu'une, nomme-la.", items: { type: "string" } },
      bareme: { type: "string", description: "Nom du barème. Défaut : celui de chaque créateur." },
      plage: { type: "string", description: "Plage horaire commune : « 21h-23h », midi, après-midi, soir." },
      consigne: { type: "string", description: "Consigne de tournage commune." },
      notif: { type: "string", description: "La notif commune à TOUTES les missions (libellé, outil `scripts`), une notif active de la campagne. Sans elle, si la campagne a la notif, chaque mission en tire une en rotation — elles diffèrent alors d'une mission à l'autre." },
      type: { type: "string", description: "Contenu « promo » ou « warmup ». Défaut : celui de la campagne." },
      remuneree: { type: "boolean", description: "Vidéos rémunérées ? Défaut : celui de la campagne." },
      echeance: { type: "string", description: "Échéance de production : « publication » (le jour de publication de CHAQUE mission) ou AAAA-MM-JJ. Défaut : le dernier jour de l'expérience, au plus tôt dans 7 jours." },
      simuler: { type: "boolean", description: "true = n'écrit rien : montre le plan créateur × jour × hook, les scripts et la notif." },
    },
    required: ["nom", "campagne", "hooks", "createatrices", "jours"],
    additionalProperties: false,
  },
  annotations: AJOUTE,
};

export const OUTIL_EXPERIENCES: McpTool = {
  name: "experiences",
  title: "Tests A/B de hooks",
  description:
    "Les tests A/B de hooks du projet. Sans « experience » : la liste (statut, variantes, missions publiées et mesurées sur la plateforme du verdict). Avec : par hook, les vues à J+7 de chaque créateur (le même calcul que l'outil `scripts`), lues pour toutes ses variantes sur la même plateforme (« plateforme »), et le VERDICT — une gagnante seulement si le hasard l'explique mal (p < 0,05, test de permutation apparié par créateur, sur le logarithme des vues) avec au moins 3 créateurs dont TOUTES les variantes sont mesurées. Sinon : « pas de gagnant démontré » ou « trop tôt ».",
  inputSchema: {
    type: "object",
    properties: {
      projet: ARG_PROJET,
      experience: { type: "string", description: "Nom de l'expérience (ou morceau) — sans, la liste." },
    },
    additionalProperties: false,
  },
};

// ─── Lancer ─────────────────────────────────────────────────────────────────


export const ecrireExperience = mcpWriteMutation("assignments.manage", "missions")({
  args: {
    nom: v.string(),
    campagne: v.string(),
    hooks: v.array(v.string()),
    flux: v.optional(v.string()),
    cta: v.optional(v.string()),
    createatrices: v.array(v.string()),
    jours: v.array(v.string()),
    plateformes: v.array(plateformeValidator),
    bareme: v.optional(v.string()),
    /** AAAA-MM-JJ, ou « publication » : la fin du jour de publication de chaque mission. */
    echeance: v.string(),
    plage: v.optional(v.object({ startMin: v.number(), endMin: v.number() })),
    consigne: v.optional(v.string()),
    notif: v.optional(v.string()),
    type: v.optional(v.union(v.literal("promo"), v.literal("warmup"))),
    remuneree: v.optional(v.boolean()),
    simuler: v.boolean(),
  },
  handler: async (ctx, a) => {
    const deja = await ctx.db
      .query("hookExperiments")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    if (deja.some((x) => plierTexte(x.nom) === plierTexte(a.nom))) {
      throw err(ERR.MCP_DESIGNATION, `Une expérience « ${a.nom.trim()} » existe déjà : choisis un autre nom.`);
    }
    const campagnes = await ctx.db
      .query("scriptCampaigns")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    const campagne = designerOuRefuser(campagnes, (c) => c.name, a.campagne, "campagnes");
    const briques = await ctx.db
      .query("scriptBricks")
      .withIndex("by_campaign", (q) => q.eq("campaignId", campagne._id))
      .collect();
    const deRole = (role: "hook" | "flux" | "cta" | "notif") => briques.filter((b) => b.kind === role);
    const hooks = a.hooks.map((h) => briqueDe(deRole("hook"), h, "hook"));
    if (new Set(hooks.map((h) => h._id)).size !== hooks.length) throw err(ERR.MCP_DESIGNATION, "Deux variantes désignent le même hook.");
    const eteints = hooks.filter((h) => !h.active);
    if (eteints.length > 0) {
      throw err(
        ERR.MCP_DESIGNATION,
        `Hook désactivé : ${eteints.map((h) => `« ${h.label} »`).join(", ")}. Active-le d'abord (activer_briques) — il entrera aussi au tirage normal.`,
      );
    }
    const commun = (role: "flux" | "cta", demande: string | undefined) => {
      const actifs = deRole(role).filter((b) => b.active);
      if (demande !== undefined) return briqueDe(actifs, demande, role);
      if (actifs.length === 1) return actifs[0];
      throw err(ERR.MCP_DESIGNATION, `La campagne a ${actifs.length} ${role} actifs : précise « ${role} » (${actifs.slice(0, 6).map((b) => `« ${b.label} »`).join(", ")}).`);
    };
    const flux = commun("flux", a.flux);
    const cta = commun("cta", a.cta);
    // La notif COMMUNE : sans elle, le tirage en rotation en pose une différente
    // par mission, et la variante ne serait plus la seule différence.
    let notif: Doc<"scriptBricks"> | null = null;
    if (a.notif !== undefined) {
      if (!isNotifEnabled(campagne)) {
        throw err(ERR.MCP_DESIGNATION, `La notif n'est pas activée sur « ${campagne.name} » : retire « notif », ou active-la sur la campagne.`);
      }
      notif = briqueDe(drawableNotifs(deRole("notif")), a.notif, "notif");
    }
    const k = hooks.length;
    if (a.jours.length !== k) throw err(ERR.MCP_DESIGNATION, `${k} hooks : il faut ${k} jours de publication, un par variante.`);
    const finDuJour = (jour: string) => {
      const lendemain = parisDayStart(shiftDay(jour, 1));
      if (lendemain === null) throw err(ERR.MCP_DESIGNATION, `Échéance invalide : « ${jour} ».`);
      return lendemain - 1000;
    };
    const parPublication = a.echeance === "publication";
    const echeanceFixe = parPublication ? null : finDuJour(a.echeance);
    const contentType = a.type ?? campagne.defaultContentType;
    const remunerated = a.remuneree ?? campagne.defaultRemunerated;

    const plan: {
      createatrice: string;
      comptes: string[];
      /** Les plateformes demandées où ce créateur n'a aucun compte disponible. */
      sansCompteDisponible?: Plateforme[];
      bareme: string;
      jours: { jour: string; hook: string }[];
    }[] = [];
    const cellules: { creatorId: Id<"creators">; assignmentId: Id<"assignments">; variante: number; jour: string }[] = [];
    // Les missions du projet, lues UNE fois : relues à chaque mission (douze par
    // tour), elles dépassaient les 16 Mo qu'une mutation peut lire (04/10, 727
    // missions Snytch). Tenues à jour de chaque mission créée ci-dessous.
    const lignesProjet = a.simuler ? [] : await projectAssignmentsForCooldown(ctx, ctx.projectId);
    for (const [i, nom] of a.createatrices.entries()) {
      const r = await resoudre(ctx, {
        campagne: campagne.name,
        createatrice: nom,
        jours: a.jours,
        plateformes: a.plateformes,
        comptes: [],
        ...(a.bareme ? { bareme: a.bareme } : {}),
      });
      if (cellules.some((c) => c.creatorId === r.creatrice._id) || plan.some((p) => p.createatrice === r.creatrice.name)) {
        throw err(ERR.MCP_DESIGNATION, `${r.creatrice.name} est deux fois dans la liste.`);
      }
      plan.push({
        createatrice: r.creatrice.name,
        comptes: r.handles,
        ...(r.manquantes.length > 0 ? { sansCompteDisponible: r.manquantes } : {}),
        bareme: r.bareme.nom,
        jours: a.jours.map((jour, j) => ({ jour, hook: hooks[varianteDe(i, j, k)].label })),
      });
      if (a.simuler) continue;
      const ids: Id<"assignments">[] = [];
      for (let j = 0; j < k; j++) {
        const variante = varianteDe(i, j, k);
        const res = await assignScriptCampaignCore(
          ctx,
          {
            campaignId: campagne._id,
            creatorId: r.creatrice._id,
            targets: r.targets,
            videosPerCreator: 1,
            dueDate: echeanceFixe ?? finDuJour(a.jours[j]),
            pricingId: r.bareme.id,
            postDates: [r.postDates[j]],
            ...(a.plage ? { postWindows: [a.plage] } : {}),
            imposedCombo: { hookBrickId: hooks[variante]._id, fluxBrickId: flux._id, ctaBrickId: cta._id },
            ...(contentType !== undefined ? { contentType } : {}),
            ...(remunerated !== undefined ? { remunerated } : {}),
          },
          {
            email: false,
            projectRows: lignesProjet,
            ...(notif ? { notif: { notifBrickId: notif._id, notifText: notif.content.trim() } } : {}),
          },
        );
        for (const id of res.assignmentIds) {
          if (a.consigne) await setAssignmentInstructionsCore(ctx, id, a.consigne);
          ids.push(id);
          const creee = await ctx.db.get(id);
          if (creee) lignesProjet.push(creee);
          cellules.push({ creatorId: r.creatrice._id, assignmentId: id, variante, jour: a.jours[j] });
        }
      }
      // UN email par créatrice pour toutes ses variantes (sauf comptes gérés).
      const premiere = ids.length > 0 ? await ctx.db.get(ids[0]) : null;
      if (premiere && premiere.managedByAdmin !== true) {
        await ctx.scheduler.runAfter(0, internal.emails.sendAssignmentCreated, { assignmentId: premiere._id, count: ids.length });
      }
    }
    // Ce que chaque mission recevra, à relire AVANT de lancer : le texte monté
    // (même assemblage que l'assignation), la notif, et ce qui est commun.
    const notifTexte = notif
      ? notif.content.trim()
      : isNotifEnabled(campagne)
        ? "tirée en rotation : une notif différente par mission"
        : null;
    const scripts = hooks.map((h) => ({
      hook: h.label,
      script: assembleNoLabels({ hook: h.content, flux: flux.content, cta: cta.content }),
      notif: notifTexte,
    }));
    const communs = {
      flux: flux.label,
      cta: cta.label,
      notif: notifTexte,
      type: contentType ?? null,
      remuneree: remunerated ?? null,
      echeance: parPublication ? "le jour de publication de chaque mission" : jourTexte(a.echeance),
    };
    if (a.simuler) return { simulation: true as const, plan, scripts, communs, summary: "" };

    const experienceId = await ctx.db.insert("hookExperiments", {
      projectId: ctx.projectId,
      nom: a.nom.trim(),
      campaignId: campagne._id,
      variantes: hooks.map((h) => ({ hookBrickId: h._id, label: h.label })),
      fluxBrickId: flux._id,
      ctaBrickId: cta._id,
      cellules,
      creePar: ctx.userId,
      creeLe: Date.now(),
      statut: "en_cours",
    });
    const summary =
      `Expérience « ${a.nom.trim()} » (${campagne.name}) : ${k} hooks × ${a.createatrices.length} créateurs = ${cellules.length} missions, ` +
      `du ${jourTexte(a.jours[0])} au ${jourTexte(a.jours[k - 1])}` +
      (notif ? `, notif « ${notif.content.trim()} »` : "");
    await journaliser(ctx, {
      tool: "lancer_experience",
      summary,
      section: "planning",
      path: "assignments",
      annulation: { type: "experienceCreee", experienceId, assignmentIds: cellules.map((c) => c.assignmentId) },
      etats: [
        ...(await etatsCrees(ctx, "hookExperiments", [experienceId])),
        ...(await etatsCrees(ctx, "assignments", cellules.map((c) => c.assignmentId))),
      ],
    });
    return { simulation: false as const, plan, scripts, communs, summary };
  },
});

async function appelerLancement(
  ctx: ActionCtx,
  name: string,
  args: Record<string, unknown>,
  cible: CibleEcriture,
  projet: string,
): Promise<ToolResult> {
  if (name !== "lancer_experience") throw new ToolError(`Outil inconnu : ${name}.`);
  const aujourdhui = parisDayKey(Date.now());
  const jours = textesArg(args, "jours");
  for (const j of jours) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(j) || parisDayStart(j) === null) throw new ToolError(`« jours » : « ${j} » n'est pas un jour AAAA-MM-JJ.`);
    if (j < aujourdhui) throw new ToolError(`« jours » : ${j} est passé (aujourd'hui : ${aujourdhui}).`);
  }
  if (new Set(jours).size !== jours.length) throw new ToolError("« jours » : un jour différent par variante.");
  const createatrices = textesArg(args, "createatrices");
  if (createatrices.length * jours.length > 30) throw new ToolError(`${createatrices.length * jours.length} missions d'un coup : 30 au plus.`);
  const plateformes = textesArg(args, "plateformes").map((p) => {
    const pf = plateformeDepuis(p);
    if (pf === null) throw new ToolError(`Plateforme inconnue : « ${p} ».`);
    return pf;
  });
  const plage = args.plage === undefined ? undefined : plageDepuis(args.plage);
  if (plage === null || plage === "aucune") throw new ToolError("« plage » : par exemple « 21h-23h », ou soir.");
  const derniere = [...jours].sort()[jours.length - 1] ?? aujourdhui;
  const echeanceBrute = texteArg(args, "echeance");
  const echeance =
    echeanceBrute === ""
      ? shiftDay(aujourdhui, 7) > derniere
        ? shiftDay(aujourdhui, 7)
        : derniere
      : ["publication", "jour de publication"].includes(plierTexte(echeanceBrute))
        ? "publication"
        : jourValide(echeanceBrute, "echeance", aujourdhui);
  const typeBrut = texteArg(args, "type");
  const type = typeBrut === "" ? undefined : typeContenuDepuis(typeBrut);
  if (type === null) throw new ToolError("« type » : « promo » ou « warmup ».");
  const r = await ecrire(() =>
    ctx.runMutation(internal.mcpExperiences.ecrireExperience, {
      ...cible,
      nom: texteArg(args, "nom"),
      campagne: texteArg(args, "campagne"),
      hooks: textesArg(args, "hooks"),
      ...(texteArg(args, "flux") ? { flux: texteArg(args, "flux") } : {}),
      ...(texteArg(args, "cta") ? { cta: texteArg(args, "cta") } : {}),
      createatrices,
      jours,
      plateformes: plateformes.length > 0 ? plateformes : [...PLATEFORMES_PAR_DEFAUT],
      ...(texteArg(args, "bareme") ? { bareme: texteArg(args, "bareme") } : {}),
      echeance,
      ...(plage ? { plage } : {}),
      ...(texteArg(args, "consigne") ? { consigne: texteArg(args, "consigne") } : {}),
      ...(texteArg(args, "notif") ? { notif: texteArg(args, "notif") } : {}),
      ...(type ? { type } : {}),
      ...(typeof args.remuneree === "boolean" ? { remuneree: args.remuneree } : {}),
      simuler: args.simuler === true,
    }),
  );
  if (r.simulation) {
    return resultatEcriture(projet, "Simulation : rien n'a été écrit.", "Rien à défaire.", {
      plan: r.plan,
      scripts: r.scripts,
      communs: r.communs,
      suite: "Pour lancer : rappelle lancer_experience sans « simuler » — un email « nouvelle mission » partira à chaque créateur.",
    });
  }
  return resultatEcriture(
    projet,
    r.summary,
    "`defaire` supprime les missions pas encore commencées et annule l'expérience ; les emails sont partis.",
    { plan: r.plan, communs: r.communs, verdict: "À lire avec `experiences`, à J+7 de la dernière publication." },
  );
}

/** Le lancement d'expériences : rattaché à l'interrupteur « Missions ». */
export const DOMAINE_EXPERIENCES: DomaineEcriture = {
  scope: "missions",
  outils: [OUTIL_LANCER_EXPERIENCE],
  droits: { lancer_experience: "assignments.manage" },
  appeler: appelerLancement,
};

// ─── Lire ───────────────────────────────────────────────────────────────────

/**
 * La plateforme sur laquelle un créateur est comparé à lui-même : la première
 * que visent TOUTES ses missions, dans l'ordre de leurs cibles.
 *
 * Elle se décide sur ce qui était PRÉVU, jamais sur ce qui est publié ou mesuré :
 * prendre « la première publication trouvée » comparerait un reel à un TikTok
 * dès que l'un des deux sort en retard, et le verdict changerait en route.
 * `null` : aucune plateforme commune, ce créateur ne peut pas être comparé.
 */
function plateformeDuVerdict(missions: Doc<"assignments">[]): Plateforme | null {
  const visees = missions.map((m) => (m.targets ?? []).map((t) => t.platform));
  return visees[0]?.find((pf) => visees.every((v) => v.includes(pf))) ?? null;
}

export const lireExperiences = mcpPermissionQuery("content.analytics")({
  args: { nom: v.optional(v.string()) },
  handler: async (ctx, { nom }) => {
    const toutes = (
      await ctx.db
        .query("hookExperiments")
        .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
        .collect()
    ).sort((x, y) => y.creeLe - x.creeLe);
    const campagne = async (id: Id<"scriptCampaigns">) => (await ctx.db.get(id))?.name ?? "campagne supprimée";
    const createatrice = async (id: Id<"creators">) => (await ctx.db.get(id))?.name ?? "créateur supprimé";

    /** Vues à J+7 de la mission sur `plateforme` (null tant que pas publiée ou pas mesurée), et sa date de publication. */
    const mesure = async (m: Doc<"assignments">, plateforme: Plateforme) => {
      const pubId = m.targets?.find((t) => t.platform === plateforme)?.publicationId;
      const pub = pubId ? await ctx.db.get(pubId) : null;
      if (!pub) return { vues: null, publieeLe: null };
      const releves = await ctx.db
        .query("metricSnapshots")
        .withIndex("by_publication", (q) => q.eq("publicationId", pub._id))
        .collect();
      return { vues: findMatchingSnapshot(releves, "j7")?.vues ?? null, publieeLe: pub.datePubli };
    };

    /** Une expérience, créateur par créateur : la liste et le détail lisent la même chose. */
    const lireLignes = async (x: Doc<"hookExperiments">) => {
      const parCreateur = new Map<Id<"creators">, { variante: number; mission: Doc<"assignments"> }[]>();
      for (const c of x.cellules) {
        const siennes = parCreateur.get(c.creatorId) ?? [];
        parCreateur.set(c.creatorId, siennes);
        const mission = await ctx.db.get(c.assignmentId);
        if (mission) siennes.push({ variante: c.variante, mission });
      }
      return await Promise.all(
        [...parCreateur].map(async ([creatorId, siennes]) => {
          const plateforme = plateformeDuVerdict(siennes.map((s) => s.mission));
          const vues: (number | null)[] = x.variantes.map(() => null);
          const publieeLe: (number | null)[] = x.variantes.map(() => null);
          if (plateforme !== null) {
            for (const { variante, mission } of siennes) {
              const m = await mesure(mission, plateforme);
              vues[variante] = m.vues;
              publieeLe[variante] = m.publieeLe;
            }
          }
          return { creatorId, plateforme, comparable: plateforme !== null || siennes.length === 0, vues, publieeLe };
        }),
      );
    };

    if (nom === undefined) {
      return {
        kind: "liste" as const,
        experiences: await Promise.all(
          toutes.map(async (x) => {
            const lignes = await lireLignes(x);
            return {
              nom: x.nom,
              campagne: await campagne(x.campaignId),
              statut: x.statut,
              variantes: x.variantes.map((h) => h.label),
              missions: x.cellules.length,
              publiees: lignes.flatMap((l) => l.publieeLe).filter((d) => d !== null).length,
              mesureesJ7: lignes.flatMap((l) => l.vues).filter((v) => v !== null).length,
            };
          }),
        ),
      };
    }
    const choisie = designerOuRefuser(toutes, (x) => x.nom, nom, "expériences");
    const lignes = await Promise.all(
      (await lireLignes(choisie)).map(async (l) => ({
        nom: await createatrice(l.creatorId),
        plateforme: l.plateforme,
        comparable: l.comparable,
        vues: l.vues,
        publieeLe: l.publieeLe,
      })),
    );
    return {
      kind: "detail" as const,
      nom: choisie.nom,
      campagne: await campagne(choisie.campaignId),
      statut: choisie.statut,
      variantes: choisie.variantes.map((h) => h.label),
      lignes,
      resultat: analyserExperience(
        lignes.map((l) => ({ cle: l.nom, vues: l.vues })),
        choisie.variantes.length,
      ),
    };
  },
});

const pTexte = (p: number) => String(p).replace(".", ",");

export async function appelerExperiences(
  ctx: ActionCtx,
  args: Record<string, unknown>,
  ids: { userId: Id<"users">; projectId: Id<"projects"> },
  projet: string,
  lire: <T>(f: () => Promise<T>) => Promise<T>,
): Promise<ToolResult> {
  const nom = texteArg(args, "experience");
  const r = await lire(() => ctx.runQuery(internal.mcpExperiences.lireExperiences, { ...ids, ...(nom ? { nom } : {}) }));
  if (r.kind === "liste") return textResult(JSON.stringify({ projet, experiences: r.experiences }, null, 1));
  const res = r.resultat;
  const label = (i: number | null) => (i === null ? "" : r.variantes[i]);
  const verdict =
    r.statut === "annulee"
      ? "Expérience annulée."
      : res.verdict === "gagnante"
        ? `« ${label(res.meilleure)} » gagne : +${String(res.ecartPct).replace(".", ",")} % de vues à J+7 (moyenne géométrique des rapports par créateur), p = ${pTexte(res.p!)} sur ${res.blocsComplets} créateurs complets.`
        : res.verdict === "pas_de_difference"
          ? `Pas de gagnant démontré : la meilleure, « ${label(res.meilleure)} », fait +${String(res.ecartPct).replace(".", ",")} %, mais p = ${pTexte(res.p!)} (≥ 0,05) — l'écart peut venir du hasard. Plus de créateurs le trancheraient.`
          : `Trop tôt : ${res.blocsComplets} créateur(s) sur ${r.lignes.length} ont toutes leurs variantes mesurées à J+7 (il en faut ${BLOCS_MIN}).`;
  return textResult(
    JSON.stringify(
      {
        projet,
        experience: r.nom,
        campagne: r.campagne,
        verdict,
        ...(res.p !== null ? { p: res.p, creatricesCompletes: res.blocsComplets } : {}),
        variantes: r.variantes.map((h, i) => ({
          hook: h,
          mesurees: res.variantes[i].mesurees,
          medianeVuesJ7: res.variantes[i].medianeVues,
        })),
        parCreatrice: r.lignes.map((l) => ({
          createatrice: l.nom,
          plateforme: l.plateforme,
          vuesJ7: Object.fromEntries(r.variantes.map((h, i) => [h, l.vues[i]])),
          ...(!l.comparable
            ? { nonCompare: "ses variantes ne visent aucune plateforme commune" }
            : l.publieeLe.some((x) => x === null)
              ? { enAttente: `toutes les variantes ne sont pas publiées${l.plateforme ? ` sur ${l.plateforme}` : ""}` }
              : {}),
        })),
        lecture: [
          "Vues à J+7 après publication, comme l'outil `scripts` (fenêtre j7). Chaque créateur est comparé à lui-même : seul l'effet du hook reste.",
          "Pour un créateur, toutes les variantes sont lues sur la même « plateforme » : la première que visent toutes ses missions. Ses vidéos sur les autres plateformes n'entrent pas dans le verdict.",
          "Une gagnante n'est annoncée que si p < 0,05 (permutation appariée sur le logarithme des vues) avec au moins 3 créateurs complets ; une vidéo virale ne décide pas seule.",
          "Après un verdict : couper le perdant (`activer_briques`), graduer le gagnant (`graduer_hook`) — sur accord.",
        ],
      },
      null,
      1,
    ),
  );
}

export const NOMS_EXPERIENCES_LECTURE = new Set([OUTIL_EXPERIENCES.name]);

