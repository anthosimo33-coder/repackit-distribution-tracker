/**
 * DÉFAIRE une modification faite par Claude — `modifications` (le journal du
 * projet, numéroté) et `defaire` (rang + outil).
 *
 * Chaque écriture réversible a gardé au journal l'état d'AVANT et ce qu'elle a
 * ÉCRIT (convex/mcpAnnulation). Défaire, c'est restaurer l'avant par le MÊME
 * cœur que l'écran — et seulement si la base montre encore exactement l'après :
 * une valeur changée depuis (à l'écran, par une autre modification) n'est
 * jamais écrasée, le refus dit ce qu'il trouve.
 *
 * La garde est celle de l'écriture d'origine : le domaine de la modification
 * doit être autorisé pour CETTE connexion, et la personne doit avoir le droit
 * du bouton (`exigerEcritureMcp`). On ne défait que ses propres modifications
 * (le journal est par personne), sur 30 jours.
 */

import { v } from "convex/values";
import type { ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type QueryCtx } from "./_generated/server";
import type { PermissionId } from "./permissions";
import { exigerEcritureMcp, mcpWriteMutationDifferee, type McpWriteScope } from "./functions";
import { ERR, err } from "./errorCodes";
import { textResult, ToolError, type McpTool, type ToolResult } from "./mcpProtocol";
import {
  ARG_PROJET,
  ecrire,
  etatsApres,
  jsonCanonique,
  journaliser,
  photographierEtats,
  refusDe,
  resultatEcriture,
  scriptDeMission,
  scriptDePublication,
  texteArg,
  type CibleEcriture,
} from "./mcpWriteCommon";
import { annulationValidator, type Annulation } from "./mcpAnnulation";
import { DOMAINES_ECRITURE } from "./mcpWriteDomains";
import {
  deleteAssignmentCore,
  effectiveAssetFolderIds,
  restoreAssignmentCore,
  setAssetFoldersCore,
  setAssignmentTargetAccountCore,
  setAssignmentInstructionsCore,
  setAssignmentOverlayTextCore,
  setAssignmentPostDateCore,
  setAssignmentPostWindowCore,
} from "./assignments";
import {
  createBrickCore,
  deleteBricksCore,
  deleteCampaignCore,
  setBricksActiveCore,
  updateBrickCore,
  updateCampaignCore,
} from "./scripts";
import { isNotifEnabled } from "./scriptNotif";
import { identiteBrique } from "./mcpWritesScripts";
import { classerCampagneCore } from "./pilote";
import {
  changerStatutScenarioCore,
  creerScenarioCore,
  modifierScenarioCore,
  supprimerScenarioCore,
  type StatutScenario,
} from "./scenarios";
import { empreinteBible } from "./mcpScenarios";
import { deplacerPostsCore } from "./postsDeplacement";
import { etatDeFiche, lireEtatDeFiche } from "./mcpPlaybook";
import { remettreFicheCore, supprimerFicheCore } from "./playbook";
import { supprimerTournages } from "./scenarioTournage";
import { deleteInspirationCore } from "./inspirations";
import { deleteConversationCore, restoreConversationCore, updateConversationCore } from "./instaConversations";
import type { Plateforme } from "./platforms";
import { setPublicationWarmupCore } from "./publications";
import { setSkipVideoReviewCore } from "./creators";
import {
  addComptaChargeCore,
  deleteAccountReadingCore,
  deleteComptaAccountCore,
  deleteComptaChargeCore,
  deleteProvisionUseCore,
  removeLineRuleCore,
  saveAccountReadingCore,
  setLineRuleCore,
  ventilateTransferCore,
} from "./compta";
import { representativePostedAt } from "./calendarStatus";
import { canAddTarget, isTargetAccountLocked } from "./targetAccountSwap";
import { ecrireCombo, supprimerTexteDuCombo } from "./assignmentScriptText";
import { restaurerBaremesCore } from "./pricingReassign";
import { setFxRateCore } from "./fxRates";
import { fxRateOf } from "./fxRatesMath";
import type { PricingSnapshot } from "./pricing";
import { deletePricingCore, pricingUsedByAssignments, updatePricingCore } from "./pricing";
import { empreinteTermes, termesDe, termesDepuisEmpreinte, versChampsPricing } from "./baremeTermes";
import { basculer } from "./mcpNotifications";
import { NOTIFICATION_EVENTS, sanitizeEnabledEvents } from "./notificationEvents";
import { setNotifySettingsCore } from "./notifications";
import { patcherMission } from "./creatorActivity";

const FENETRE_MS = 30 * 86_400_000;
const LIMITE = 30;

// ─── Déclaration des outils ─────────────────────────────────────────────────

export const OUTILS_DEFAIRE: readonly McpTool[] = [
  {
    name: "modifications",
    title: "Modifications faites par Claude",
    description:
      "Le journal des modifications que Claude a faites pour toi sur ce projet (30 derniers jours), la plus récente d'abord : rang, quand, outil, ce qui a changé, et si elle se défait (ou pourquoi pas, ou quand elle l'a été). Le rang sert à `defaire`.",
    inputSchema: {
      type: "object",
      properties: {
        projet: ARG_PROJET,
        limite: { type: "integer", description: "Nombre de modifications listées (défaut 15).", minimum: 1, maximum: LIMITE },
        rang: {
          type: "integer",
          description:
            "Le DÉTAIL d'une modification (son rang) : les documents qu'elle a touchés, en entier, avant et après — de quoi reconstruire une mission supprimée depuis (script, notif, consigne, comptes, dates).",
          minimum: 1,
          maximum: LIMITE,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "defaire",
    title: "Défaire une modification",
    description:
      "MODIFIE : défait une modification faite par Claude, désignée par son rang dans `modifications` ET son outil (garde-fou si le journal a bougé). Restaure l'état d'avant par le même chemin que l'écran — seulement si rien n'a changé depuis ; sinon le refus dit ce qu'il trouve. Un email déjà parti ne se rattrape pas : la réponse le rappelle.",
    inputSchema: {
      type: "object",
      properties: {
        projet: ARG_PROJET,
        rang: { type: "integer", description: "Rang dans `modifications` (1 = la plus récente).", minimum: 1, maximum: LIMITE },
        outil: { type: "string", description: "L'outil de cette modification, tel que `modifications` le montre (ex. replanifier_mission)." },
      },
      required: ["rang", "outil"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
  },
];

/**
 * Les outils dont l'écriture se DÉFAIT (le journal porte une `annulation`) — et,
 * ci-dessous, ceux qui ne se défont pas, avec la raison. Chaque outil
 * d'écriture est dans l'une des deux listes, jamais dans aucune ni dans les deux
 * (lib/mcp-journal-audit.test.ts) ; TOUS gardent au journal les documents
 * touchés, avant et après (`etats`, obligatoire dans `journaliser`).
 */
export const OUTILS_DEFAISABLES: ReadonlySet<string> = new Set([
  "assigner_scripts",
  "rejouer_script",
  "piloter_missions",
  "lancer_experience",
  "replanifier_mission",
  "consigne_mission",
  "changer_compte_cible",
  "ajouter_plateforme",
  "annuler_mission",
  "reecrire_mission",
  "lier_assets",
  "videos_exemples_mission",
  "changer_bareme",
  "creer_bareme",
  "modifier_bareme",
  "regler_taux",
  "regler_notifications",
  "regler_releves",
  "creer_campagne",
  "ajouter_hooks",
  "ajouter_flux_cta",
  "activer_briques",
  "allumer_notif",
  "supprimer_briques",
  "modifier_briques",
  "classer_campagne",
  "marquer_warmup",
  "deplacer_posts",
  "publier_sans_validation",
  "ajouter_inspiration",
  "ventiler_virement",
  "relever_solde",
  "marquer_mis_de_cote_paye",
  "ajouter_charge",
  "supprimer_charge",
  "classer_type_whop",
  "creer_conversation",
  "modifier_conversation",
  "supprimer_conversation",
  "ajouter_notifs",
  "creer_scenario",
  "modifier_scenario",
  "activer_scenario",
  "supprimer_scenario",
  "preparer_tournages",
  "liens_tournage",
  "documenter_format",
]);

/** Pourquoi une modification ne se défait pas par Claude. */
export const NON_DEFAISABLE: Record<string, string> = {
  relancer: "l'email de relance est parti.",
  confirmer_publication: "une publication confirmée ne se dé-publie pas : un mauvais lien se corrige dans Assignments › la mission › « Corriger le lien ».",
  marquer_doublons: "une mission marquée « lien à corriger » se répare dans Assignments › la mission › « Corriger le lien » ; les relevés effacés restent lisibles dans cette ligne du journal.",
  valider_video: "le créateur a reçu la validation et peut publier.",
  refuser_video: "le créateur a reçu le motif ; il renverra une vidéo, à valider à son retour.",
  graduer_hook: "à défaire à l'écran : supprimer la copie dans les ouvertures prouvées, puis réactiver l'original.",
  envoyer_message_createatrice: "un message envoyé ne se reprend pas : écris-lui un nouveau message dans 3 jours.",
  repondre_mission: "un message envoyé ne se reprend pas : écris-lui un nouveau message sur le même fil.",
  envoyer_telegram: "un message Telegram envoyé ne se reprend pas par Claude : supprime-le dans le groupe s'il le faut.",
  defaire: "une annulation ne se défait pas : refais la modification.",
};

function pourquoiPas(l: Doc<"mcpWriteLog">): string {
  return NON_DEFAISABLE[l.tool] ?? "écrite avant que le Défaire existe : à défaire dans l'écran.";
}

/**
 * Les lignes des outils du Radar (`suivre_compte`, `ne_plus_suivre`,
 * `noter_compte_suivi`), écrites avant son départ : elles portent encore une
 * annulation, que plus rien ne sait rejouer.
 */
const RADAR_PARTI = "Le Radar a quitté Jarvia le 20/11/2026 : cette action ne se défait plus.";
const annulationDuRadar = (l: Doc<"mcpWriteLog">) =>
  l.annulation?.type === "veilleSuivi" || l.annulation?.type === "veilleRetire" || l.annulation?.type === "veilleNote";

/** Où en est une ligne du journal : défaite, défaisable, ou pourquoi pas. */
function etatDe(l: Doc<"mcpWriteLog">): string {
  if (l.defaiteLe !== undefined) return `défaite le ${instantParis(l.defaiteLe)}`;
  if (annulationDuRadar(l)) return `ne se défait pas — ${RADAR_PARTI}`;
  return l.annulation ? "se défait" : `ne se défait pas — ${pourquoiPas(l)}`;
}

/** Le domaine (interrupteur) et le droit (bouton) d'un outil d'écriture. */
function droitDe(tool: string): { scope: McpWriteScope; permission: PermissionId } | null {
  const d = DOMAINES_ECRITURE.find((x) => x.outils.some((t) => t.name === tool));
  const permission = d?.droits[tool];
  return d && permission ? { scope: d.scope, permission } : null;
}

// ─── Lecture du journal ─────────────────────────────────────────────────────

async function journalDuProjet(
  ctx: { db: QueryCtx["db"] },
  userId: Id<"users">,
  projectId: Id<"projects">,
  limite: number,
): Promise<Doc<"mcpWriteLog">[]> {
  const lignes = await ctx.db
    .query("mcpWriteLog")
    .withIndex("by_user_at", (q) => q.eq("userId", userId).gte("at", Date.now() - FENETRE_MS))
    .order("desc")
    .take(200);
  return lignes.filter((l) => l.projectId === projectId).slice(0, limite);
}

const instantParis = (ts: number) =>
  new Intl.DateTimeFormat("fr-FR", {
    timeZone: "Europe/Paris",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(ts);

/** `modifications` — le journal de la personne sur ce projet, numéroté. */
export const lireModifications = internalQuery({
  args: { userId: v.id("users"), projectId: v.id("projects"), limite: v.number() },
  handler: async (ctx, { userId, projectId, limite }) =>
    (await journalDuProjet(ctx, userId, projectId, limite)).map((l, i) => ({
      rang: i + 1,
      le: instantParis(l.at),
      outil: l.tool,
      fait: l.summary,
      via: l.via.name,
      etat: etatDe(l),
    })),
});

/** `modifications` avec un rang — le détail : les documents touchés, avant et après. */
export const lireModification = internalQuery({
  args: { userId: v.id("users"), projectId: v.id("projects"), rang: v.number() },
  handler: async (ctx, { userId, projectId, rang }) => {
    const l = (await journalDuProjet(ctx, userId, projectId, LIMITE))[rang - 1];
    if (!l) return null;
    const lire = (x: string | null) => (x === null ? null : (JSON.parse(x) as unknown));
    return {
      rang,
      le: instantParis(l.at),
      outil: l.tool,
      fait: l.summary,
      etat: etatDe(l),
      documents:
        l.etats?.map((e) => ({ table: e.table, id: e.id, avant: lire(e.avant), apres: lire(e.apres) })) ??
        "non gardés : modification d'avant le 05/10/2026",
    };
  },
});

/**
 * RATTRAPAGE — inscrit au journal une écriture faite HORS des outils, pour
 * qu'elle se lise (`modifications`, avec son détail) et se défasse comme les
 * autres. Cas connu : la réécriture de la LAB 2 du 08/10 de Juliette, faite par
 * `missionOps` le 05/10/2026. Interne, lancée à la main par
 * scripts/convex-prod.sh ; aucune écriture des données elles-mêmes.
 */
export const inscrireRattrapage = internalMutation({
  args: {
    userId: v.id("users"),
    projectId: v.id("projects"),
    via: v.object({
      kind: v.union(v.literal("token"), v.literal("oauth"), v.literal("proposition")),
      name: v.string(),
    }),
    tool: v.string(),
    summary: v.string(),
    section: v.string(),
    path: v.optional(v.string()),
    annulation: v.optional(annulationValidator),
    etats: v.array(
      v.object({ table: v.string(), id: v.string(), avant: v.union(v.string(), v.null()), apres: v.union(v.string(), v.null()) }),
    ),
    at: v.number(),
  },
  handler: async (ctx, a) => {
    const id = await ctx.db.insert("mcpWriteLog", {
      userId: a.userId,
      projectId: a.projectId,
      via: a.via,
      tool: a.tool,
      summary: a.summary,
      section: a.section,
      ...(a.path ? { path: a.path } : {}),
      ...(a.annulation ? { annulation: a.annulation } : {}),
      etats: a.etats,
      at: a.at,
    });
    return { id };
  },
});

// ─── Défaire ────────────────────────────────────────────────────────────────

type DefaireCtx = Parameters<typeof deleteAssignmentCore>[0];

const refus = (message: string) => err(ERR.MCP_UNDO_IMPOSSIBLE, message);

/** Les parts d'une ventilation, comparables quel que soit l'ordre des champs. */
const cleParts = (parts: readonly { id: string; amount: number; usage: string; note?: string; countedAs?: string }[] | null) =>
  JSON.stringify((parts ?? []).map((p) => [p.id, p.amount, p.usage, p.note ?? null, p.countedAs ?? null]));
const memePlage = (
  a: { startMin: number; endMin: number } | null | undefined,
  b: { startMin: number; endMin: number } | null | undefined,
) => (a ?? null) === null ? (b ?? null) === null : b != null && a!.startMin === b.startMin && a!.endMin === b.endMin;

/** Supprime les missions PAS COMMENCÉES (rien de produit, rien à perdre) ; garde les autres. */
async function supprimerNonCommencees(ctx: DefaireCtx, ids: readonly Id<"assignments">[]) {
  let supprimees = 0;
  const gardees: string[] = [];
  for (const id of ids) {
    const m = await ctx.db.get(id);
    if (!m) continue;
    if ((m.status === "todo" || m.status === "to_publish") && !m.submittedVideoStorageId && representativePostedAt(m) === null) {
      await deleteAssignmentCore(ctx, id);
      supprimees++;
    } else gardees.push(m.status);
  }
  return { supprimees, gardees };
}

/**
 * Restaure l'état d'avant d'UNE modification. Rend ce qui a été fait (une ou
 * deux phrases) ; lève un refus lisible si la base n'est plus dans l'état écrit.
 */
async function annuler(
  ctx: DefaireCtx,
  a: Annulation,
  /** Les documents de la ligne, avant et après (de quoi remettre une bible). */
  etats: readonly { table: string; id: string; avant: string | null }[],
): Promise<string> {
  switch (a.type) {
    case "abandon": {
      const m = await ctx.db.get(a.assignmentId);
      if (!m) throw refus("Cette mission a été supprimée depuis : relis son état dans `modifications` (rang) pour la recréer.");
      if (m.status !== "cancelled") throw refus(`Elle n'est plus abandonnée (statut ${m.status}) : rien n'a été écrasé.`);
      // Le cœur du bouton « Rétablir » : même garde (script repris entre-temps
      // par une autre mission), même trace sur la fiche.
      await restoreAssignmentCore(ctx, a.assignmentId, { to: a.avant as Doc<"assignments">["status"], via: "claude" });
      return "Mission remise dans son statut d'avant l'abandon.";
    }
    case "combo": {
      const m = await ctx.db.get(a.assignmentId);
      if (!m) throw refus("Cette mission a été supprimée depuis : rien à remettre.");
      // Réécrite APRÈS le tournage (« aligner_sur_video ») : elle l'était déjà
      // quand on l'a réalignée, défaire remet le script d'avant quand même.
      if (!a.aligne && representativePostedAt(m) !== null) throw refus("Publiée depuis : son script ne se réécrit plus.");
      if ((await scriptDeMission(ctx, m)) !== a.apres) throw refus("Le script de la mission a changé depuis : rien n'a été écrasé.");
      // Ses publications réalignées : toutes vérifiées AVANT d'écrire quoi que
      // ce soit. Une supprimée depuis est sautée (rien à remettre).
      const pubs = await Promise.all(
        (a.publications ?? []).map(async (l) => ({ l, p: await ctx.db.get(l.publicationId) })),
      );
      const bougee = pubs.find(({ l, p }) => p !== null && scriptDePublication(p) !== l.apres);
      if (bougee) {
        throw refus(
          `Le combo de la publication ${bougee.p!.plateforme} ${bougee.p!.compte} a changé depuis : rien n'a été écrasé.`,
        );
      }
      const avant = JSON.parse(a.avant) as {
        scriptCombo: Doc<"assignments">["scriptCombo"] | null;
        comboKey: string | null;
        comboImposed: boolean | null;
        instructions: string | null;
      };
      const champs = {
        comboKey: avant.comboKey ?? undefined,
        comboImposed: avant.comboImposed ?? undefined,
        instructions: avant.instructions ?? undefined,
      };
      // Le combo d'avant porte son texte (photo prise avec) : il repart dans
      // `assignmentScripts`, le document ne le garde pas.
      if (avant.scriptCombo) {
        await ecrireCombo(ctx, m, avant.scriptCombo, champs);
      } else {
        await ctx.db.patch(a.assignmentId, { scriptCombo: undefined, ...champs });
        await supprimerTexteDuCombo(ctx, a.assignmentId);
      }
      let remises = 0;
      for (const { l, p } of pubs) {
        if (p === null) continue;
        const pubAvant = JSON.parse(l.avant) as { scriptCombo: Doc<"publications">["scriptCombo"] | null };
        await ctx.db.patch(l.publicationId, { scriptCombo: pubAvant.scriptCombo ?? undefined });
        remises += 1;
      }
      const supprimees = pubs.length - remises;
      const surPubs =
        pubs.length === 0
          ? ""
          : ` Combo d'avant remis sur ${remises} publication${remises > 1 ? "s" : ""}` +
            (supprimees > 0 ? ` (${supprimees} supprimée${supprimees > 1 ? "s" : ""} depuis)` : "") +
            ".";
      if (!a.videos) return `Script d'avant remis (combinaison, texte, notif, consigne).${surPubs}`;
      // Vidéos exemples remplacées par le changement de campagne : remises
      // seulement si personne n'y a touché depuis — le script, lui, revient.
      if (jsonCanonique(m.modelVideos ?? null) !== a.videos.apres) {
        return `Script d'avant remis (combinaison, texte, notif, consigne). Vidéos exemples laissées telles quelles : elles ont changé depuis.${surPubs}`;
      }
      const videosAvant = JSON.parse(a.videos.avant) as Doc<"assignments">["modelVideos"] | null;
      await ctx.db.patch(a.assignmentId, { modelVideos: videosAvant ?? undefined });
      return `Script d'avant remis (combinaison, texte, notif, consigne), avec ses vidéos exemples.${surPubs}`;
    }
    case "assets": {
      const missions = await Promise.all(a.lignes.map((l) => ctx.db.get(l.assignmentId)));
      const memes = (x: readonly string[], y: readonly string[]) => x.length === y.length && x.every((id, i) => id === y[i]);
      const bougees = a.lignes.filter((l, i) => missions[i] === null || !memes(effectiveAssetFolderIds(missions[i]!), l.apres));
      if (bougees.length > 0) {
        throw refus(`${bougees.length} mission(s) supprimée(s) ou dont les dossiers d'Assets ont changé depuis : rien n'a été écrasé.`);
      }
      const ids = [...new Set(a.lignes.flatMap((l) => l.avant))];
      const disparus = (await Promise.all(ids.map((id) => ctx.db.get(id)))).filter((f) => f === null).length;
      if (disparus > 0) throw refus(`${disparus} dossier(s) lié(s) avant ont été supprimés depuis dans Assets : rien n'a été remis.`);
      // Le cœur du bouton « Lier un dossier », mission par mission.
      for (const l of a.lignes) await setAssetFoldersCore(ctx, l.assignmentId, l.avant);
      return `Dossiers d'Assets d'avant remis sur ${a.lignes.length} mission(s).`;
    }
    case "videosExemples": {
      const missions = await Promise.all(a.lignes.map((l) => ctx.db.get(l.assignmentId)));
      const bougees = a.lignes.filter((l, i) => missions[i] === null || jsonCanonique(missions[i]!.modelVideos ?? null) !== l.apres);
      if (bougees.length > 0) {
        throw refus(`${bougees.length} mission(s) supprimée(s) ou dont les vidéos à reproduire ont changé depuis : rien n'a été écrasé.`);
      }
      for (const l of a.lignes) {
        const avant = JSON.parse(l.avant) as Doc<"assignments">["modelVideos"] | null;
        await ctx.db.patch(l.assignmentId, { modelVideos: avant ?? undefined });
      }
      return `Vidéos à reproduire d'avant remises sur ${a.lignes.length} mission(s).`;
    }
    case "bareme": {
      const r = await restaurerBaremesCore(
        ctx,
        a.lignes.map((l) => ({
          assignmentId: l.assignmentId,
          avant: JSON.parse(l.avant) as PricingSnapshot,
          apres: JSON.parse(l.apres) as PricingSnapshot,
        })),
      );
      if ("refus" in r) throw refus(`Rien n'a été remis : ${r.refus}.`);
      return `${r.restaurees} vidéo(s) remise(s) sur leur barème d'avant.`;
    }
    case "baremeCree": {
      const p = await ctx.db.get(a.pricingId);
      if (!p) throw refus("Ce barème a déjà été supprimé.");
      if (empreinteTermes(termesDe(p)) !== a.apres) {
        throw refus("Ses termes ont changé depuis : rien n'a été supprimé — archive-le à l'écran si c'est voulu.");
      }
      // Servi à quelque chose ⇒ on ne le supprime pas : une vidéo, une grille
      // de créatrice ou la grille par défaut du projet le lisent.
      const project = await ctx.db.get(ctx.projectId);
      const grille = (
        await ctx.db
          .query("creators")
          .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
          .collect()
      ).some((c) => c.bonusPricingId === p._id);
      if ((await pricingUsedByAssignments(ctx, ctx.projectId, p._id)) || grille || project?.defaultBonusPricingId === p._id) {
        throw refus("Il sert déjà (vidéos attribuées ou grille de créateur) : rien n'a été supprimé — archive-le à l'écran Barèmes.");
      }
      await deletePricingCore(ctx, p._id);
      return `Barème « ${p.name} » supprimé.`;
    }
    case "baremeModifie": {
      const p = await ctx.db.get(a.pricingId);
      if (!p) throw refus("Ce barème a été supprimé depuis.");
      if (empreinteTermes(termesDe(p)) !== a.apres) throw refus("Ses termes ont changé depuis : rien n'a été écrasé.");
      try {
        // Le geste de l'écran, sous sa règle.
        await updatePricingCore(ctx, p._id, versChampsPricing(termesDepuisEmpreinte(a.avant)));
      } catch (e) {
        const m = refusDe(e);
        if (m === null) throw e;
        throw refus(`Rien n'a été remis : ${m}`);
      }
      return `Termes d'avant remis sur « ${termesDepuisEmpreinte(a.avant).nom} ».`;
    }
    case "experienceCreee":
    case "missionsCreees": {
      const { supprimees, gardees } = await supprimerNonCommencees(ctx, a.assignmentIds);
      if (a.type === "experienceCreee" && supprimees > 0) {
        await ctx.db.patch(a.experienceId, { statut: "annulee" });
      }
      if (supprimees === 0) {
        throw refus(
          gardees.length === 0
            ? "Ces missions n'existent plus."
            : `Rien supprimé : ${gardees.length} mission(s) déjà commencée(s) (${gardees.join(", ")}) — abandonne-les plutôt (annuler_mission).`,
        );
      }
      return (
        `${supprimees} mission(s) supprimée(s), leurs scripts redeviennent disponibles` +
        (gardees.length > 0 ? ` ; ${gardees.length} gardée(s), déjà commencée(s) (${gardees.join(", ")})` : "") +
        ". L'email « nouvelle mission » était déjà parti."
      );
    }
    case "compteCible": {
      const m = await ctx.db.get(a.assignmentId);
      if (!m || m.status === "cancelled") throw refus("Cette mission n'existe plus, ou a été abandonnée.");
      const cible = (m.targets ?? []).find((t) => t.platform === a.platform);
      if (!cible || cible.accountId !== a.apres) throw refus("Le compte de cette cible a changé depuis : rien n'a été écrasé.");
      await setAssignmentTargetAccountCore(ctx, { id: m._id, platform: a.platform as Plateforme, accountId: a.avant });
      const ancien = await ctx.db.get(a.avant);
      return `Compte d'origine remis${ancien ? ` (${ancien.handle})` : ""}.`;
    }
    case "plateformeAjoutee": {
      const m = await ctx.db.get(a.assignmentId);
      if (!m || m.status === "cancelled") throw refus("Cette mission n'existe plus, ou a été abandonnée.");
      // Sortie : la cible porte un post, ses vues et sa paie — elle reste.
      if (!canAddTarget(m.status)) throw refus(`Cette mission est sortie depuis : son post ${a.platform} reste.`);
      const targets = m.targets ?? [];
      const cible = targets.find((t) => t.platform === a.platform);
      if (!cible || cible.accountId !== a.accountId) {
        throw refus(`La cible ${a.platform} de cette mission a changé depuis : rien n'a été écrasé.`);
      }
      if (isTargetAccountLocked(m.status, cible)) throw refus(`Le post ${a.platform} est déjà publié : il reste.`);
      const restantes = targets.filter((t) => t !== cible);
      if (restantes.length === 0) throw refus("C'est la seule cible de cette mission : elle reste.");
      await patcherMission(ctx, m._id, { targets: restantes });
      const compte = await ctx.db.get(a.accountId);
      return `${a.platform} retiré de la mission${compte ? ` (${compte.handle})` : ""}.`;
    }
    case "campagneCreee": {
      if (!(await ctx.db.get(a.campaignId))) throw refus("Cette campagne a déjà été supprimée.");
      const { deleted } = await deleteCampaignCore(ctx, a.campaignId);
      return `Campagne supprimée, avec ses ${deleted} brique(s).`;
    }
    // Les comptes suivis du Radar : il a quitté Jarvia le 20/11/2026, ses
    // annulations restent lisibles au journal mais ne se rejouent plus.
    case "veilleSuivi":
    case "veilleRetire":
    case "veilleNote":
      throw refus(RADAR_PARTI);
    case "inspirationCreee": {
      if (!(await ctx.db.get(a.inspirationId))) throw refus("Cette inspiration a déjà été supprimée.");
      await deleteInspirationCore(ctx, a.inspirationId);
      return "Inspiration retirée de la bibliothèque.";
    }
    case "planning": {
      const m = await ctx.db.get(a.assignmentId);
      if (!m || m.status === "cancelled") throw refus("Cette mission n'existe plus, ou a été abandonnée.");
      if (representativePostedAt(m) !== null) throw refus("Cette mission a été publiée depuis : sa date ne bouge plus.");
      if (a.jour && (m.postDate ?? null) !== a.jour.apres) throw refus("Le jour de cette mission a changé depuis : rien n'a été écrasé.");
      if (a.plage && !memePlage(m.postWindow, a.plage.apres)) throw refus("La plage horaire a changé depuis : rien n'a été écrasé.");
      if (a.echeance && m.dueDate !== a.echeance.apres) throw refus("L'échéance de cette mission a changé depuis : rien n'a été écrasé.");
      if (a.jour) await setAssignmentPostDateCore(ctx, m._id, a.jour.avant ?? undefined);
      if (a.plage) await setAssignmentPostWindowCore(ctx, m._id, a.plage.avant ?? undefined);
      // L'échéance d'avant est remise TELLE QUELLE (l'instant stocké), pas
      // reconvertie depuis un jour : une échéance posée à une autre heure que
      // 23:59:59 Paris revient exactement comme elle était.
      if (a.echeance) await ctx.db.patch(m._id, { dueDate: a.echeance.avant });
      return a.echeance ? "Jour, plage et échéance d'origine remis." : "Jour et plage d'origine remis.";
    }
    case "consigne": {
      const m = await ctx.db.get(a.assignmentId);
      if (!m) throw refus("Cette mission n'existe plus.");
      if (a.consigne && (m.instructions ?? null) !== a.consigne.apres) throw refus("La consigne a changé depuis : rien n'a été écrasé.");
      if (a.incruste && (m.overlayText ?? null) !== a.incruste.apres) throw refus("Le texte à incruster a changé depuis : rien n'a été écrasé.");
      if (a.consigne) await setAssignmentInstructionsCore(ctx, m._id, a.consigne.avant ?? undefined);
      if (a.incruste) await setAssignmentOverlayTextCore(ctx, m._id, a.incruste.avant ?? undefined);
      return "Consigne d'origine remise.";
    }
    case "briquesCreees": {
      const existantes = (await Promise.all(a.brickIds.map((id) => ctx.db.get(id)))).filter(
        (b): b is Doc<"scriptBricks"> => b !== null,
      );
      if (existantes.length === 0) throw refus("Ces briques ont déjà été supprimées.");
      // Un hook déjà TIRÉ dans une mission ne se supprime pas : son texte y vit.
      const ids = new Set<string>(existantes.map((b) => b._id));
      const servis = new Set<string>();
      for (const m of await ctx.db
        .query("assignments")
        .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
        .collect()) {
        for (const id of [m.scriptCombo?.hookBrickId, m.scriptCombo?.fluxBrickId, m.scriptCombo?.ctaBrickId, m.scriptCombo?.notifBrickId]) {
          if (id && ids.has(id)) servis.add(id);
        }
      }
      if (servis.size > 0) {
        const noms = existantes.filter((b) => servis.has(b._id)).map((b) => `« ${b.label} »`);
        throw refus(`Déjà tiré(s) dans une mission : ${noms.join(", ")}. Désactive-les plutôt (activer_briques).`);
      }
      const { deleted } = await deleteBricksCore(ctx, existantes.map((b) => b._id));
      return `${deleted} brique(s) supprimée(s).`;
    }
    case "briquesModifiees": {
      const docs = await Promise.all(a.briques.map((b) => ctx.db.get(b.brickId)));
      // Les dossiers n'entrent dans la comparaison que si la ligne les a notés
      // (une ligne d'avant le 09/11/2026 ne les connaît pas).
      const etat = (d: Doc<"scriptBricks">, avecDossiers: boolean) =>
        jsonCanonique({
          content: d.content,
          label: d.label,
          instruction: d.instruction ?? null,
          libre: d.libre === true,
          direction: d.direction ?? null,
          autresExemples: d.autresExemples ?? [],
          ...(avecDossiers ? { dossiers: d.assetFolderIds ?? [] } : {}),
        });
      const changees = a.briques.filter(
        (b, i) => docs[i] === null || etat(docs[i]!, b.apres.dossiers !== undefined) !== jsonCanonique(b.apres),
      );
      if (changees.length > 0) throw refus(`${changees.length} brique(s) supprimée(s) ou remodifiée(s) depuis : rien n'a été écrasé.`);
      for (const b of a.briques) {
        await updateBrickCore(ctx, {
          id: b.brickId,
          content: b.avant.content,
          label: b.avant.label,
          instruction: b.avant.instruction,
          libre: b.avant.libre,
          direction: b.avant.direction,
          autresExemples: b.avant.autresExemples,
          ...(b.avant.dossiers !== undefined ? { assetFolderIds: b.avant.dossiers } : {}),
        });
      }
      return `${a.briques.length} brique(s) remise(s) dans leur texte d'avant.`;
    }
    case "briquesActives": {
      const docs = await Promise.all(a.briques.map((b) => ctx.db.get(b.brickId)));
      const changees = a.briques.filter((b, i) => docs[i] === null || docs[i]!.active !== a.apres);
      if (changees.length > 0) throw refus(`${changees.length} brique(s) supprimée(s) ou rebasculée(s) depuis : rien n'a été écrasé.`);
      for (const etat of [true, false]) {
        const ids = a.briques.filter((b) => b.avant === etat).map((b) => b.brickId);
        if (ids.length > 0) await setBricksActiveCore(ctx, { ids, active: etat });
      }
      return `${a.briques.length} brique(s) remise(s) dans leur état d'avant.`;
    }
    case "briquesSupprimees": {
      const campagne = await ctx.db.get(a.campaignId);
      if (!campagne || campagne.projectId !== ctx.projectId) throw refus("La campagne a été supprimée depuis : rien n'a été recréé.");
      // Une brique au même texte remise depuis (à l'écran, par un ajout) : la
      // recréer ferait un doublon — on refuse tout, en la nommant.
      const presentes = await ctx.db
        .query("scriptBricks")
        .withIndex("by_campaign", (q) => q.eq("campaignId", a.campaignId))
        .collect();
      const cle = (kind: string, texte: string) => `${kind}:${identiteBrique(kind, texte)}`;
      const vues = new Set(presentes.map((b) => cle(b.kind, b.content)));
      const remises = a.briques.filter((b) => vues.has(cle(b.kind, b.content)));
      if (remises.length > 0) {
        throw refus(
          `Une brique au même texte est de nouveau dans « ${campagne.name} » (${remises.map((b) => `${b.kind} « ${b.label} »`).join(", ")}) : rien n'a été recréé.`,
        );
      }
      const dossiers = [...new Set(a.briques.flatMap((b) => b.dossiers))];
      const disparus = (await Promise.all(dossiers.map((id) => ctx.db.get(id)))).filter((d) => d === null || d.projectId !== ctx.projectId);
      if (disparus.length > 0) {
        throw refus(`${disparus.length} dossier(s) d'Assets exigé(s) par ces briques ont été supprimés depuis : rien n'a été recréé.`);
      }
      try {
        for (const b of a.briques) {
          // Les cœurs de l'écran : « Nouvelle brique », puis « Modifier » pour la place et les dossiers.
          const id = await createBrickCore(ctx, {
            campaignId: a.campaignId,
            kind: b.kind,
            label: b.label,
            content: b.content,
            ...(b.mode !== null ? { mode: b.mode } : {}),
            ...(b.instruction !== null ? { instruction: b.instruction } : {}),
            ...(b.kind === "hook"
              ? { libre: b.libre, ...(b.direction !== null ? { direction: b.direction } : {}), autresExemples: b.autresExemples }
              : {}),
            active: b.active,
          });
          if (b.order !== null || b.dossiers.length > 0) {
            await updateBrickCore(ctx, {
              id,
              ...(b.order !== null ? { order: b.order } : {}),
              ...(b.dossiers.length > 0 ? { assetFolderIds: b.dossiers } : {}),
            });
          }
          // Sa date d'origine : la même place dans la liste (triée par ordre, sinon par date).
          await ctx.db.patch(id, { createdAt: b.createdAt });
        }
      } catch (e) {
        const m = refusDe(e);
        if (m === null) throw e;
        throw refus(`Rien n'a été recréé : ${m}`);
      }
      return `${a.briques.length} brique(s) recréée(s) à l'identique dans « ${campagne.name} » (nouvel identifiant : elles n'avaient servi nulle part).`;
    }
    case "notifCampagne": {
      const c = await ctx.db.get(a.campaignId);
      if (!c) throw refus("Cette campagne a été supprimée depuis : rien à remettre.");
      if (isNotifEnabled(c) !== a.apres) throw refus("« Notif dans la vidéo » a été rebasculée depuis : rien n'a été écrasé.");
      // Le cœur de l'interrupteur de l'écran de la campagne.
      await updateCampaignCore(ctx, { id: a.campaignId, notifEnabled: a.avant });
      return a.avant ? "« Notif dans la vidéo » rallumée, comme avant." : "« Notif dans la vidéo » éteinte, comme avant.";
    }
    case "etageCampagne": {
      const c = await ctx.db.get(a.campaignId);
      if (!c) throw refus("Cette campagne a été supprimée depuis : rien à remettre.");
      if ((c.funnelStage ?? null) !== a.apres) throw refus("Cette campagne a été reclassée depuis : rien n'a été écrasé.");
      // Le cœur du sélecteur de l'écran Pilote.
      await classerCampagneCore(ctx, a.campaignId, a.avant);
      return a.avant === null ? "Campagne remise hors du pilote (non classée)." : `Campagne remise en ${a.avant === "tofu" ? "parlé" : "muet"}.`;
    }
    case "warmup": {
      const pub = await ctx.db.get(a.publicationId);
      if (!pub) throw refus("Ce post n'existe plus.");
      if ((pub.isWarmup === true) !== a.apres) throw refus("Ce post a été rebasculé depuis : rien n'a été écrasé.");
      await setPublicationWarmupCore(ctx, pub._id, a.avant === true);
      // « Non qualifié » n'est pas « promo » : le cœur stocke `false`, on rend
      // l'absence d'origine (même rémunération : seule `=== true` compte).
      if (a.avant === null) await ctx.db.patch(pub._id, { isWarmup: undefined });
      return a.avant === true ? "Remis en chauffe." : a.avant === false ? "Remis en promo." : "Remis comme avant : non qualifié.";
    }
    case "confianceVideo": {
      const c = await ctx.db.get(a.creatorId);
      if (!c) throw refus("Ce créateur n'existe plus.");
      if ((c.skipVideoReview === true) !== a.apres) throw refus("La fiche a été rebasculée depuis : rien n'a été écrasé.");
      const { moved } = await setSkipVideoReviewCore(ctx, c._id, a.avant);
      const missions = moved > 0 ? ` (${moved} mission(s) remise(s) en place)` : "";
      return a.avant ? `Remise sans validation${missions}.` : `Repasse par la Validation${missions}.`;
    }
    case "postsDeplaces": {
      const [depart, arrivee] = await Promise.all([ctx.db.get(a.avant), ctx.db.get(a.apres)]);
      if (!depart) throw refus("Le compte de départ a été supprimé depuis : rien n'a été remis.");
      if (!arrivee) throw refus("Le compte d'arrivée a été supprimé depuis : rien n'a été remis.");
      const posts = await Promise.all(a.publicationIds.map((id) => ctx.db.get(id)));
      const missions = await Promise.all(a.assignmentIds.map((id) => ctx.db.get(id)));
      // Encore là où le déplacement les a mis. Les missions, elles, ne sont
      // réécrites que si leur cible vise encore le compte d'arrivée (cœur).
      const bouges = posts.filter((x) => x === null || x.compte !== arrivee.handle).length;
      if (bouges > 0) throw refus(`${bouges} post(s) supprimé(s) ou changé(s) de compte depuis : rien n'a été écrasé.`);
      await deplacerPostsCore(
        ctx,
        posts.filter((x): x is Doc<"publications"> => x !== null),
        missions.filter((m): m is Doc<"assignments"> => m !== null),
        a.apres,
        depart,
      );
      return `${posts.length} post(s) remis sur ${depart.handle}.`;
    }
    case "ventilation": {
      const ligne = await ctx.db.get(a.lineId);
      if (!ligne) throw refus("Ce virement n'existe plus.");
      if (cleParts(ligne.parts ?? null) !== cleParts(a.apres)) throw refus("La ventilation de ce virement a changé depuis : rien n'a été écrasé.");
      await ventilateTransferCore(ctx, { lineId: a.lineId, parts: a.avant.parts ?? [] });
      if (a.avant.usage !== null || a.avant.note !== null) {
        await ctx.db.patch(a.lineId, {
          ...(a.avant.usage !== null ? { usage: a.avant.usage } : {}),
          ...(a.avant.note !== null ? { note: a.avant.note } : {}),
        });
      }
      return a.avant.parts === null && a.avant.usage === null ? "Ventilation effacée, comme avant." : "Ventilation d'origine remise.";
    }
    case "releve": {
      const compte = await ctx.db.get(a.accountId);
      if (!compte) throw refus("Ce compte n'existe plus.");
      const releves = await ctx.db
        .query("comptaAccountReadings")
        .withIndex("by_account_day", (q) => q.eq("accountId", a.accountId))
        .collect();
      const releve = releves.find((r) => r.day === a.day);
      if (!releve || releve.amount !== a.apres) throw refus("Ce relevé a changé depuis : rien n'a été écrasé.");
      if (a.compteCree && releves.length === 1) {
        await deleteComptaAccountCore(ctx, a.accountId);
        return `Compte « ${compte.name} » retiré (il était né de ce relevé).`;
      }
      if (a.avant !== null) {
        await saveAccountReadingCore(ctx, { accountId: a.accountId, destinations: a.destinationsAvant, day: a.day, amount: a.avant });
        return "Relevé d'origine remis.";
      }
      await deleteAccountReadingCore(ctx, releve._id);
      await ctx.db.patch(a.accountId, { destinations: a.destinationsAvant });
      return "Relevé retiré.";
    }
    case "misDeCote": {
      if (!(await ctx.db.get(a.useId))) throw refus("Ce « marqué payé » a déjà été annulé.");
      await deleteProvisionUseCore(ctx, a.useId);
      return "« Marqué payé » annulé : l'argent revient dans le mis de côté.";
    }
    case "chargeAjoutee": {
      if (!(await ctx.db.get(a.chargeId))) throw refus("Cette charge a déjà été supprimée.");
      await deleteComptaChargeCore(ctx, { chargeId: a.chargeId });
      return "Charge supprimée.";
    }
    case "chargeSupprimee": {
      await addComptaChargeCore(ctx, a.charge);
      return "Charge recréée.";
    }
    case "regle": {
      const etat = await ctx.db
        .query("comptaState")
        .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
        .first();
      const actuelle = etat?.rules.find((r) => r.lineType === a.lineType)?.bucket ?? null;
      if (actuelle !== a.apres) throw refus("Le classement de ce type a changé depuis : rien n'a été écrasé.");
      if (a.avant === null) await removeLineRuleCore(ctx, a.lineType);
      else await setLineRuleCore(ctx, { lineType: a.lineType, bucket: a.avant });
      return a.avant === null ? "Type remis en « non classé »." : "Classement d'origine remis.";
    }
    case "conversationCreee": {
      const c = await ctx.db.get(a.conversationId);
      if (!c) throw refus("Cette conversation a déjà été supprimée.");
      if (c.data !== a.apres) throw refus("Elle a été modifiée depuis : rien n'a été supprimé (supprime-la avec `supprimer_conversation` si c'est voulu).");
      await deleteConversationCore(ctx, a.conversationId);
      return "Conversation supprimée.";
    }
    case "conversationModifiee": {
      const c = await ctx.db.get(a.conversationId);
      if (!c) throw refus("Cette conversation a été supprimée depuis.");
      if (c.data !== a.apres.data || c.titre !== a.apres.titre) throw refus("Elle a changé depuis : rien n'a été écrasé.");
      await updateConversationCore(ctx, a.conversationId, { titre: a.avant.titre, data: a.avant.data });
      return "Version d'avant remise.";
    }
    case "taux": {
      const project = await ctx.db.get(ctx.projectId);
      if (!project) throw refus("Projet introuvable.");
      const C = a.devise.toUpperCase();
      if (fxRateOf(project, a.devise) !== a.apres) throw refus(`Le taux ${C} a changé depuis : rien n'a été écrasé.`);
      // Le geste de l'écran, sous sa règle : un taux dont un barème ou des
      // ventes dépendent désormais ne se retire pas, même pour défaire.
      try {
        await setFxRateCore(ctx, project, {
          currency: a.devise,
          rate: a.avant,
          ...(a.cible !== undefined ? { target: a.cible } : {}),
        });
      } catch (e) {
        const m = refusDe(e);
        if (m === null) throw e;
        throw refus(`Rien n'a été remis : ${m}`);
      }
      return a.avant === null ? `Taux ${C} retiré, comme avant.` : `Taux ${C} remis à ${a.avant}.`;
    }
    case "notificationsProjet": {
      const project = await ctx.db.get(ctx.projectId);
      if (!project) throw refus("Projet introuvable.");
      const notify = project.notify;
      if (!notify) throw refus("Le canal Telegram a été débranché depuis : rien à remettre.");
      const bouges = a.evenements.filter((k) => notify.enabledEvents.includes(k) !== a.allumees);
      if (bouges.length > 0) {
        const noms = bouges.map((k) => `« ${NOTIFICATION_EVENTS.find((e) => e.key === k)?.label ?? k} »`).join(", ");
        throw refus(`Rebasculé depuis à l'écran : ${noms}. Rien n'a été écrasé.`);
      }
      const { apres } = basculer(notify.enabledEvents, sanitizeEnabledEvents(a.evenements), !a.allumees);
      // Le cœur de l'écran Notifications, avec la config du projet telle quelle.
      await setNotifySettingsCore(ctx, ctx.projectId, {
        chatId: notify.chatId,
        tokenEnvVar: notify.tokenEnvVar,
        enabledEvents: apres,
        ...(notify.eveningHourParis !== undefined ? { eveningHourParis: notify.eveningHourParis } : {}),
      });
      return `${a.evenements.length} notification(s) ${a.allumees ? "éteinte(s)" : "rallumée(s)"}, comme avant.`;
    }
    case "relevesProjet": {
      const project = await ctx.db.get(ctx.projectId);
      if (!project) throw refus("Projet introuvable.");
      if ((project.viewReadingsStoppedAt ?? null) !== a.apres) {
        throw refus("Les relevés ont été arrêtés ou rallumés depuis : rien n'a été écrasé.");
      }
      await ctx.db.patch(ctx.projectId, { viewReadingsStoppedAt: a.avant ?? undefined });
      return a.avant === null ? "Relevés de vues rallumés, comme avant." : "Relevés de vues de nouveau arrêtés, comme avant.";
    }
    case "scenarioCree": {
      const sc = await ctx.db.get(a.scenarioId);
      if (!sc) throw refus("Ce scénario a déjà été supprimé.");
      if (empreinteBible(sc.bible) !== a.empreinte || sc.statut === "archive") {
        throw refus("Il a changé depuis (bible ou statut) : rien n'a été supprimé — archive-le avec `activer_scenario` si c'est voulu.");
      }
      try {
        await supprimerScenarioCore(ctx, sc._id);
      } catch (e) {
        const m = refusDe(e);
        if (m === null) throw e;
        throw refus(`Rien n'a été supprimé : ${m}`);
      }
      return `Scénario ${sc.code} supprimé.`;
    }
    case "scenarioModifie": {
      const sc = await ctx.db.get(a.scenarioId);
      if (!sc) throw refus("Ce scénario a été supprimé depuis.");
      if (empreinteBible(sc.bible) !== a.apres.empreinte || sc.theme !== a.apres.theme) {
        throw refus("Il a changé depuis : rien n'a été écrasé.");
      }
      // La bible d'avant vit dans la photo de la ligne (cf mcpAnnulation).
      const photo = etats.find((e) => e.table === "scenarios" && e.id === sc._id)?.avant;
      const avant = photo ? (JSON.parse(photo) as Doc<"scenarios">) : null;
      if (!avant || empreinteBible(avant.bible) !== a.avant.empreinte) {
        throw refus("La version d'avant n'est pas au journal : rien n'a été écrasé.");
      }
      try {
        await modifierScenarioCore(ctx, sc._id, { bible: avant.bible, theme: a.avant.theme });
      } catch (e) {
        const m = refusDe(e);
        if (m === null) throw e;
        throw refus(`Rien n'a été remis : ${m}`);
      }
      return `Version d'avant remise (${avant.code}).`;
    }
    case "scenarioSupprime": {
      // Le scénario d'avant vit dans la photo de la ligne (cf mcpAnnulation).
      const photo = etats.find((e) => e.table === "scenarios" && e.id === a.scenarioId)?.avant;
      const avant = photo ? (JSON.parse(photo) as Doc<"scenarios">) : null;
      if (!avant || empreinteBible(avant.bible) !== a.empreinte) {
        throw refus("Le scénario d'avant n'est pas au journal : rien n'a été recréé.");
      }
      try {
        const id = await creerScenarioCore(ctx, { bible: avant.bible, theme: avant.theme });
        if (avant.statut === "archive") await changerStatutScenarioCore(ctx, id, "archive");
      } catch (e) {
        const m = refusDe(e);
        if (m === null) throw e;
        throw refus(`Rien n'a été recréé : ${m}`);
      }
      return `Scénario ${avant.code} recréé (nouveau lien : outil \`scenarios\`).`;
    }
    case "scenarioStatut": {
      const sc = await ctx.db.get(a.scenarioId);
      if (!sc) throw refus("Ce scénario a été supprimé depuis.");
      if (sc.statut !== a.apres) throw refus(`Son statut a changé depuis (${sc.statut}) : rien n'a été écrasé.`);
      await changerStatutScenarioCore(ctx, sc._id, a.avant as StatutScenario);
      return `Scénario ${sc.code} remis en « ${a.avant} ».`;
    }
    case "conversationSupprimee": {
      await restoreConversationCore(ctx, { titre: a.titre, data: a.data });
      return "Conversation recréée (nouveau lien : outil `conversations`).";
    }
    case "ficheCreee": {
      const f = await ctx.db.get(a.ficheId);
      if (!f) throw refus("Cette fiche a déjà été supprimée.");
      if (etatDeFiche(f) !== a.apres) {
        throw refus("Elle a été retouchée depuis : rien n'a été supprimé (Playbook › la fiche › Supprimer, si c'est voulu).");
      }
      await supprimerFicheCore(ctx, f._id);
      return `Fiche « ${f.titre} » supprimée.`;
    }
    case "ficheModifiee": {
      const f = await ctx.db.get(a.ficheId);
      if (!f) throw refus("Cette fiche a été supprimée depuis.");
      if (etatDeFiche(f) !== a.apres) throw refus("Elle a été retouchée depuis : rien n'a été écrasé.");
      await remettreFicheCore(ctx, f._id, lireEtatDeFiche(a.avant), "Défait : modification de Claude annulée.");
      return `Fiche « ${f.titre} » remise comme avant.`;
    }
    case "tournagesPrepares": {
      const rows = (await Promise.all(a.ids.map((id) => ctx.db.get(id)))).filter((t) => t !== null);
      const avecLien = rows.filter((t) => t.lien);
      if (avecLien.length > 0) {
        throw refus(`${avecLien.length} fichier(s) ont un lien collé depuis : retire d'abord ces liens (\`liens_tournage\` avec "") — rien n'a été effacé.`);
      }
      await supprimerTournages(ctx, rows);
      return `${rows.length} fichier(s) de tournage retiré(s) (BLUSH ne les avait pas reliés à un lien).`;
    }
    case "liensTournage": {
      const rows = await Promise.all(a.lignes.map((l) => ctx.db.get(l.id)));
      const changes = a.lignes.filter((l, i) => rows[i] === null || (rows[i]!.lien ?? null) !== l.apres);
      if (changes.length > 0) throw refus(`${changes.length} lien(s) supprimé(s) ou changé(s) depuis : rien n'a été écrasé.`);
      for (const [i, l] of a.lignes.entries()) {
        await ctx.db.patch(rows[i]!._id, { lien: l.avant ?? undefined, updatedAt: Date.now() });
      }
      return `${a.lignes.length} lien(s) de tournage remis comme avant.`;
    }
  }
}

export const ecrireDefaire = mcpWriteMutationDifferee()({
  args: { rang: v.number(), outil: v.string() },
  handler: async (ctx, { rang, outil }) => {
    const journal = await journalDuProjet(ctx, ctx.userId, ctx.projectId, LIMITE);
    const l = journal[rang - 1];
    if (!l) throw refus(`Pas de modification n°${rang} sur ce projet (30 derniers jours) : relis \`modifications\`.`);
    if (l.tool !== outil) {
      throw refus(`La n°${rang} est « ${l.tool} » (${l.summary}), pas « ${outil} » : le journal a bougé, relis \`modifications\`.`);
    }
    if (l.defaiteLe !== undefined) throw refus(`Déjà défaite le ${instantParis(l.defaiteLe)}.`);
    if (!l.annulation) throw refus(`« ${l.summary} » ne se défait pas : ${pourquoiPas(l)}`);
    if (annulationDuRadar(l)) throw refus(RADAR_PARTI);
    const droit = droitDe(l.tool);
    if (!droit) throw refus("Outil inconnu au journal.");
    // La garde de l'écriture d'origine : son domaine, son bouton.
    const via = await exigerEcritureMcp(ctx, droit.scope, droit.permission);
    const photos = await photographierEtats(ctx, l.etats ?? []);
    const fait = await annuler(ctx, l.annulation, l.etats ?? []);
    await ctx.db.patch(l._id, { defaiteLe: Date.now() });
    const summary = `Défait : ${l.summary} — ${fait}`;
    await journaliser(
      { db: ctx.db, userId: ctx.userId, projectId: ctx.projectId, via },
      {
        tool: "defaire",
        summary,
        section: l.section,
        ...(l.month ? { month: l.month } : {}),
        ...(l.path ? { path: l.path } : {}),
        etats: await etatsApres(ctx, photos),
      },
    );
    return { summary };
  },
});

// ─── L'appel des outils ─────────────────────────────────────────────────────

export const NOMS_DEFAIRE = new Set(OUTILS_DEFAIRE.map((t) => t.name));

export async function appelerDefaire(
  ctx: ActionCtx,
  name: string,
  args: Record<string, unknown>,
  cible: CibleEcriture,
  projet: string,
): Promise<ToolResult> {
  if (name === "modifications" && typeof args.rang === "number") {
    const detail = await ctx.runQuery(internal.mcpDefaire.lireModification, {
      userId: cible.userId,
      projectId: cible.projectId,
      rang: args.rang,
    });
    if (!detail) throw new ToolError(`Pas de modification n°${args.rang} sur ce projet (30 derniers jours).`);
    return textResult(JSON.stringify({ projet, ...detail }, null, 1));
  }
  if (name === "modifications") {
    const limite = typeof args.limite === "number" ? args.limite : 15;
    const liste = await ctx.runQuery(internal.mcpDefaire.lireModifications, {
      userId: cible.userId,
      projectId: cible.projectId,
      limite,
    });
    return textResult(
      JSON.stringify(
        {
          projet,
          modifications: liste,
          lecture: "Pour défaire : `defaire` avec le rang ET l'outil. Seules tes modifications, par Claude, sur 30 jours.",
        },
        null,
        1,
      ),
    );
  }
  if (name === "defaire") {
    const outil = texteArg(args, "outil");
    if (typeof args.rang !== "number" || outil === "") throw new ToolError("« rang » et « outil », tels que `modifications` les montre.");
    const r = await ecrire(() => ctx.runMutation(internal.mcpDefaire.ecrireDefaire, { ...cible, rang: args.rang as number, outil }));
    return resultatEcriture(projet, r.summary, "Une annulation ne se défait pas : refais la modification si besoin.");
  }
  throw new ToolError(`Outil inconnu : ${name}.`);
}
