import {
  e2eMutation,
  permissionMutation,
  permissionQuery,
  requireCreatorInScope,
  creatorScopeFor,
  type ProjectMutationCtx,
  type ProjectQueryCtx,
} from "./functions";
import { isInCreatorScope } from "./creatorScope";
import { invalidateDashboardCache } from "./dashboardCache";
import { internalMutation } from "./_generated/server";
import { internal } from "./_generated/api";
import { CAMPAIGN_NAME, DEMO_BLOCK, SEED_BRICKS } from "./scriptSeedData";
import {
  targetInputValidator,
  validateTargets,
  resolveManagedTargets,
  normalizeOverlayText,
  validateProjectFolderIds,
  effectiveAssetFolderIds,
  buildModelVideoItemsServer,
  appendModelVideoServer,
  mergeModelVideosServer,
  representativePostedAt,
} from "./assignments";
import { COMBO_FREEING_STATUSES } from "./comboFreeing";
import { derniersPassages, tirerPourDates } from "./comboRecency";
import { formatDateFr } from "./dateFr";
import { comboCooldownDaysOf } from "./comboCooldown";
import { isValidPostWindow } from "./postWindow";
import { buildPricingSnapshotFor } from "./pricing";
import { canTransition } from "./rushStatus";
import { resolveCreatorKind } from "./roles";
import { initialMissionState } from "./videoReviewSkip";
import {
  describeIneligibleBrick,
  describeNoEligibleCombo,
  noEligibleComboParams,
  rushBrickRefusalParams,
  eligibleBricksForRush,
  isBrickRushEligible,
  isGuardedKind,
} from "./rushScriptEligibility";
import { ConvexError, v, type ObjectType } from "convex/values";
import {
  PROVEN_CAMPAIGN_NAME,
  campaignNameMatches,
  hookIdentityKey,
  bestRun,
  qualifiesForGraduation,
  type GraduationOutcome,
} from "./graduation";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { ERR, err } from "./errorCodes";
import { MAX_AUTRES_EXEMPLES, normaliserAutresExemples } from "./hookLibre";
import { plateformeValidator } from "./platforms";
import { countryValidator } from "./countries";
import {
  drawableNotifs,
  isNotifEnabled,
  notifsForBackfill,
  notifUsageOf,
  pickNotifs,
} from "./scriptNotif";
import { pickScenarios, scenarioUsageOf, scenariosTirables } from "./scriptConversation";
import { remplirVariables, tirableAvec, utiliseVariables, type ValeursFiche } from "./scenarioFiche";
import { exigerFichePour, textesDeBrique, valeursDuScenario } from "./scenarioScript";
import { requireScenarioDuProjet, scenariosDuProjet } from "./scenarios";
import {
  comboAvecTexte,
  ecrireCombo,
  ecrireTexteDuCombo,
  texteDuCombo,
} from "./assignmentScriptText";
import { assertAcceptsNewMissions } from "./accountDeletionGuard";
import { insererMission } from "./creatorActivity";

/**
 * S1 — Système de scripts combinatoire (fondation). Refonte 3 briques : une
 * vidéo = 1 hook + 1 flux + 1 cta (le kind "corps" et le socle démo ont été
 * retirés du montage). CRUD admin des campagnes et de leurs bricks + import
 * (COPIE) de hooks depuis la bibliothèque. TOUT passe par des gardes de
 * bloc → le rôle creator n'a aucun accès.
 *
 * L'assemblage (assembleScript) et le décompte (countCombinations) vivent dans
 * lib/scriptAssembly.ts (pur, testé) et sont consommés CÔTÉ CLIENT. La
 * génération/sélection des combos est RÉPLIQUÉE ci-dessous (règle A6 : convex/
 * ne peut pas importer lib/) pour l'anti-coordination serveur.
 */

// Kinds créables : refonte → hook/flux/cta, + "notif" (brique OPTIONNELLE hors
// combo, cf convex/scriptNotif). "corps" n'est plus créable (les corps
// existants sont reclassés en hook par migrateCorpsToHooks).
const KIND = v.union(
  v.literal("hook"),
  v.literal("flux"),
  v.literal("cta"),
  v.literal("notif"),
);

// SNYTCH — mode d'usage d'une brique DANS LA VIDÉO (hook / flux) : à dire / à
// afficher / les deux. Stocké UNIQUEMENT pour hook/flux (cf create/updateBrick).
const MODE = v.union(
  v.literal("dire"),
  v.literal("afficher"),
  v.literal("les_deux"),
);

// Ordre d'affichage. Un kind inconnu (ex. "corps" legacy pas encore migré)
// retombe en fin de liste via `?? 99` côté tri.
const KIND_ORDER: Record<string, number> = {
  hook: 0,
  flux: 1,
  cta: 2,
  notif: 3,
};

/** Récupère une campagne du projet courant ou rejette. */
async function requireCampaign(
  ctx: QueryCtx | MutationCtx,
  id: Id<"scriptCampaigns">,
  projectId: Id<"projects">,
): Promise<Doc<"scriptCampaigns">> {
  const c = await ctx.db.get(id);
  if (!c || c.projectId !== projectId) {
    throw err(ERR.CAMPAIGN_NOT_FOUND, "Campagne introuvable.");
  }
  return c;
}

// ─── Réplique serveur de lib/scriptCombos + lib/scriptAssembly (règle A6) ─────
// convex/ ne peut pas importer lib/ → la génération/sélection des combos est
// dupliquée ici pour l'anti-coordination SERVEUR. DOIT rester aligné sur lib.
// Refonte 3 briques : combo = hook × flux × cta, comboKey 3 segments, aucun
// socle démo. Le créateur lit un script naturel → assemblage SANS étiquettes.
type ServerCombo = {
  hookBrickId: Id<"scriptBricks">;
  fluxBrickId: Id<"scriptBricks">;
  ctaBrickId: Id<"scriptBricks">;
  assembledScript: string;
};

/**
 * Montage d'un combo, labels OFF — RÉPLIQUE de lib/scriptAssembly.assembleScript
 * (règle A6). EXPORTÉ pour que `convex/challenges.ts` monte le script d'un défi
 * avec exactement la même fonction : une seconde copie divergerait au premier
 * ajustement de mise en forme, et les créatrices liraient deux textes différents
 * pour le même combo.
 */
export function assembleNoLabels(p: {
  hook: string;
  flux: string;
  cta: string;
}): string {
  return [p.hook, p.flux, p.cta].map((s) => s.trim()).join("\n\n");
}

function comboKeyOf(c: {
  hookBrickId: string;
  fluxBrickId: string;
  ctaBrickId: string;
}): string {
  return `${c.hookBrickId}:${c.fluxBrickId}:${c.ctaBrickId}`;
}

/**
 * Valide un combo IMPOSÉ (« Rejouer ce script » / mode « Combinaison choisie »)
 * et l'assemble depuis les briques VIVANTES (pas un texte figé). Rejette
 * (ConvexError lisible) si une brique est introuvable/supprimée, désactivée, du
 * mauvais kind ou hors campagne — les mêmes cas que l'UI signale au
 * pré-remplissage. On réassemble à neuf (labels:false, comme l'auto) → si une
 * brique a été éditée depuis la source, la reprise reflète la version ACTUELLE.
 */
function validateImposedCombo(
  allBricks: Doc<"scriptBricks">[],
  chosen: {
    hookBrickId: Id<"scriptBricks">;
    fluxBrickId: Id<"scriptBricks">;
    ctaBrickId: Id<"scriptBricks">;
  },
  campaignId: Id<"scriptCampaigns">,
): ServerCombo {
  const byId = new Map(allBricks.map((b) => [b._id as string, b]));
  const pick = (id: Id<"scriptBricks">, kind: "hook" | "flux" | "cta") => {
    const b = byId.get(id as string);
    if (!b || b.campaignId !== campaignId) {
      throw err(ERR.BRICK_SLOT_NOT_FOUND, `Brique ${kind} introuvable (supprimée ?) — choisis-en une autre.`, { kind });
    }
    if (b.kind !== kind) {
      throw err(ERR.BRICK_SLOT_WRONG_KIND, `Brique ${kind} de type inattendu (${b.kind}).`, { kind, kind2: b.kind });
    }
    if (!b.active) {
      throw err(ERR.BRICK_SLOT_DISABLED, `Brique ${kind} désactivée — choisis-en une autre.`, { kind });
    }
    return b;
  };
  const hook = pick(chosen.hookBrickId, "hook");
  const flux = pick(chosen.fluxBrickId, "flux");
  const cta = pick(chosen.ctaBrickId, "cta");
  return {
    hookBrickId: hook._id,
    fluxBrickId: flux._id,
    ctaBrickId: cta._id,
    assembledScript: assembleNoLabels({
      hook: hook.content,
      flux: flux.content,
      cta: cta.content,
    }),
  };
}

function generateCombosServer(bricks: Doc<"scriptBricks">[]): ServerCombo[] {
  const of = (k: string) => bricks.filter((b) => b.active && b.kind === k);
  const out: ServerCombo[] = [];
  for (const h of of("hook")) {
    for (const f of of("flux")) {
      for (const t of of("cta")) {
        out.push({
          hookBrickId: h._id,
          fluxBrickId: f._id,
          ctaBrickId: t._id,
          assembledScript: assembleNoLabels({
            hook: h.content,
            flux: f.content,
            cta: t.content,
          }),
        });
      }
    }
  }
  return out;
}

/**
 * Sélection gloutonne « least-used » équilibrant les 3 dimensions (hook/flux/cta).
 * RÉPLIQUE EXACTE de lib/scriptCombos.pickCombosForCreator (règle A6). Score d'un
 * combo = somme des usages de ses 3 bricks ; on prend le score MINIMAL, tie-break
 * stable par ordre de génération. Compteurs amorcés depuis usedKeys (combos déjà
 * faits par la créatrice, ou interdits à cette date) pour POURSUIVRE l'équilibre.
 * Exclut usedKeys, ≤ n, jamais de doublon. C'est l'étage « jamais fait » du
 * tirage ; quand il ne rend plus rien, convex/comboRecency reprend le moins
 * récemment fait.
 */
function pickCombosServer(
  all: readonly ServerCombo[],
  usedKeys: ReadonlySet<string>,
  n: number,
): ServerCombo[] {
  if (n <= 0) return [];
  const available = all.filter((c) => !usedKeys.has(comboKeyOf(c)));

  const hookUse = new Map<string, number>();
  const fluxUse = new Map<string, number>();
  const ctaUse = new Map<string, number>();
  const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
  for (const key of usedKeys) {
    const parts = key.split(":");
    if (parts.length !== 3) continue; // clé legacy 4 segments → ignorée
    bump(hookUse, parts[0]);
    bump(fluxUse, parts[1]);
    bump(ctaUse, parts[2]);
  }

  const picked: ServerCombo[] = [];
  const taken = new Array<boolean>(available.length).fill(false);
  for (let step = 0; step < n; step++) {
    let bestIdx = -1;
    let bestScore = Infinity;
    for (let i = 0; i < available.length; i++) {
      if (taken[i]) continue;
      const c = available[i];
      const score =
        (hookUse.get(c.hookBrickId) ?? 0) +
        (fluxUse.get(c.fluxBrickId) ?? 0) +
        (ctaUse.get(c.ctaBrickId) ?? 0);
      if (score < bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    if (bestIdx === -1) break; // stock épuisé
    taken[bestIdx] = true;
    const c = available[bestIdx];
    picked.push(c);
    bump(hookUse, c.hookBrickId);
    bump(fluxUse, c.fluxBrickId);
    bump(ctaUse, c.ctaBrickId);
  }
  return picked;
}

// COMBO_FREEING_STATUSES : cf convex/comboFreeing.ts (partagé avec assignments.ts).

/**
 * Les combos tirables privés des HOOKS écartés pour cette créatrice (le Pilote :
 * hooks ratés chez elle, cf convex/pilotePlan `hooksRates`). Retirés de l'offre
 * et non ajoutés aux exclusions : un combo exclu compterait dans l'équilibre
 * « least-used » (ses flux et légende passeraient pour plus servis).
 */
function sansHooks(combos: ServerCombo[], hooksExclus: ReadonlySet<string> | undefined): ServerCombo[] {
  return hooksExclus && hooksExclus.size > 0 ? combos.filter((c) => !hooksExclus.has(c.hookBrickId)) : combos;
}

/** Notif figée d'une vidéo (cf schema assignments.scriptCombo). */
export type NotifFields = { notifBrickId: Id<"scriptBricks">; notifText: string };

/**
 * NOTIFS des `count` vidéos qu'on s'apprête à créer pour `creatorId`, une par
 * vidéo, dans l'ordre (rotation équilibrée, cf convex/scriptNotif).
 *
 * Campagne sans notif → tableau vide : rien n'est posé, l'assignation est
 * strictement celle d'avant la brique. Campagne AVEC notif mais aucune notif
 * tirable → REFUS : partir sans notif sortirait ces vidéos de la mesure sans
 * que personne ne le voie.
 */
async function notifsForNewVideos(
  ctx: MutationCtx,
  input: {
    campaign: Doc<"scriptCampaigns">;
    bricks: Doc<"scriptBricks">[];
    creatorId: Id<"creators">;
    count: number;
    /** Missions du projet déjà lues par l'appelant (cf `projectRows`). */
    rows?: Doc<"assignments">[];
  },
): Promise<NotifFields[]> {
  if (!isNotifEnabled(input.campaign) || input.count <= 0) return [];
  const notifs = drawableNotifs(input.bricks);
  if (notifs.length === 0) {
    throw err(
      ERR.NO_ACTIVE_NOTIF,
      "Notif activée sur cette campagne, mais aucune notif active : ajoutes-en une, ou désactive la notif.",
    );
  }
  // Seules les missions de la campagne comptent (filtre ci-dessous) : on ne lit qu'elles.
  const rows = input.rows ?? (await campaignAssignments(ctx, input.campaign.projectId, input.campaign._id));
  const usage = notifUsageOf(rows, {
    campaignId: input.campaign._id,
    creatorId: input.creatorId,
    freeingStatuses: COMBO_FREEING_STATUSES,
  });
  return pickNotifs(notifs, usage, input.count).map((b) => ({
    notifBrickId: b._id,
    notifText: b.content.trim(),
  }));
}

/**
 * SCÉNARIOS des `count` vidéos qu'on s'apprête à créer pour `creatorId`, un par
 * vidéo, dans l'ordre — tirés parmi les scénarios du THÈME choisi à
 * l'assignation, en rotation équilibrée (cf convex/scriptConversation).
 *
 * Pas de thème → tableau vide, l'assignation est sans conversation. Un thème
 * sans scénario tirable → REFUS : une vidéo partie sans conv n'aurait rien à
 * importer à l'écran.
 */
async function scenariosForNewVideos(
  ctx: QueryCtx,
  input: {
    theme: string | undefined;
    campaign: Doc<"scriptCampaigns">;
    creatorId: Id<"creators">;
    count: number;
    rows?: Doc<"assignments">[];
  },
): Promise<Id<"scenarios">[]> {
  const theme = input.theme?.trim() ?? "";
  if (theme === "" || input.count <= 0) return [];
  const scenarios = scenariosTirables(await scenariosDuProjet(ctx, input.campaign.projectId), [theme]);
  if (scenarios.length === 0) {
    throw err(
      ERR.NO_ACTIVE_CONVERSATION,
      `Aucun scénario dans le thème « ${theme} » : importes-en un dans Scénarios, ou assigne sans conversation.`,
      { theme },
    );
  }
  // Seules les missions de la campagne comptent (filtre ci-dessous) : on ne lit qu'elles.
  const rows = input.rows ?? (await campaignAssignments(ctx, input.campaign.projectId, input.campaign._id));
  const usage = scenarioUsageOf(rows, {
    campaignId: input.campaign._id,
    creatorId: input.creatorId,
    freeingStatuses: COMBO_FREEING_STATUSES,
  });
  return pickScenarios(scenarios, usage, input.count).map((sc) => sc._id);
}

/**
 * La CONVERSATION des vidéos à créer, tirée AVANT le script : le scénario de
 * chacune et les valeurs de sa fiche (cf convex/scenarioFiche). Le script est
 * ensuite tiré parmi les briques que ces fiches remplissent.
 */
async function tirageConversation(
  ctx: QueryCtx,
  input: Parameters<typeof scenariosForNewVideos>[1],
): Promise<{ scenarioIds: Id<"scenarios">[]; valeurs: (ValeursFiche | null)[] }> {
  const scenarioIds = await scenariosForNewVideos(ctx, input);
  const parScenario = new Map<string, ValeursFiche | null>();
  const valeurs: (ValeursFiche | null)[] = [];
  for (const id of scenarioIds) {
    if (!parScenario.has(id)) parScenario.set(id, await valeursDuScenario(ctx, id));
    valeurs.push(parScenario.get(id)!);
  }
  return { scenarioIds, valeurs };
}

/**
 * La fiche qui décide des briques tirables pour un lot de vidéos : celle de la
 * 1re vidéo si TOUTES en ont une (toutes les fiches fournissent toutes les
 * variables), sinon null — une vidéo sans fiche (pas de conversation, ou une
 * bible d'avant la fiche) écarte les briques à variables pour tout le lot.
 */
function ficheDuLot(valeurs: readonly (ValeursFiche | null)[]): ValeursFiche | null {
  return valeurs.length > 0 && valeurs.every((x) => x !== null) ? valeurs[0]! : null;
}

/**
 * La notif d'un combo DÉJÀ figé, à reporter telle quelle quand on le réécrit
 * (correction d'une brique, rejeu à l'identique). Sans elle, chaque réécriture
 * du combo effacerait la notif en silence.
 */
function notifFieldsOf(combo: {
  notifBrickId?: Id<"scriptBricks">;
  notifText?: string;
}): Partial<NotifFields> {
  return combo.notifBrickId
    ? { notifBrickId: combo.notifBrickId, notifText: combo.notifText ?? "" }
    : {};
}

/**
 * Quand la créatrice dit le script de cette mission : publication prévue,
 * sinon réelle, sinon création de la mission (cf convex/comboRecency).
 */
function passageAt(a: Doc<"assignments">): number {
  if (typeof a.postDate === "number") return a.postDate;
  const stamps = (a.targets ?? [])
    .map((t) => t.publishedAt)
    .filter((x): x is number => typeof x === "number");
  return stamps.length > 0 ? Math.min(...stamps) : a.createdAt;
}

/**
 * Ses derniers passages par script, sur AU MOINS UNE des `platforms` — l'entrée
 * de la préférence « jamais fait d'abord, puis le moins récent »
 * (convex/comboRecency). Plus une exclusion : depuis le 11/11/2026, un script
 * déjà fait peut revenir chez la même créatrice.
 *
 * Abandonnée / vidéo refusée ⇒ jamais publiée ⇒ ne compte pas (cf
 * COMBO_FREEING_STATUSES). Combo IMPOSÉ (rejeu / choix manuel) : ne compte pas
 * non plus (« un choix manuel ne retire rien de la rotation »). Face lib :
 * lib/script-combo-uniqueness.
 */
function derniersPassagesDe(
  existing: Doc<"assignments">[],
  creatorId: Id<"creators">,
  platforms: string[],
): Map<string, number> {
  return derniersPassages(
    existing.map((a) => ({
      creatorId: a.creatorId,
      comboKey: a.comboKey,
      platforms: (a.targets ?? []).map((t) => t.platform),
      at: passageAt(a),
      comboImposed: a.comboImposed === true,
      liberee: COMBO_FREEING_STATUSES.has(a.status),
    })),
    { creatorId, platforms },
  );
}

const DAY_MS = 86_400_000;

/**
 * Durée de cooldown DU PROJET, en jours. Réglage produit (`comboCooldownDays`),
 * défaut dans `convex/comboCooldown.ts` — module PUR partagé par le serveur, lib
 * et le client, donc aucune réplique A6 à tenir sur la valeur.
 *
 * Lue à CHAQUE appel plutôt que mise en cache : un tirage doit obéir au réglage
 * en vigueur au moment où il tourne, et une lecture de document de plus est
 * négligeable devant la lecture intégrale des assignments du projet que le
 * cooldown fait déjà juste à côté.
 */
export async function comboCooldownDaysFor(
  ctx: QueryCtx | MutationCtx,
  projectId: Id<"projects">,
): Promise<number> {
  return comboCooldownDaysOf((await ctx.db.get(projectId)) ?? {});
}

/**
 * Statuts qui ne réservent AUCUNE fenêtre : la vidéo a été refusée, le script
 * n'est jamais sorti. Il n'existe pas de statut « annulé » dans ce modèle — une
 * assignation supprimée disparaît de la table, il n'y a donc rien d'autre à
 * écarter (cf lib/assignment-status).
 */


/**
 * Ancre de cooldown d'un assignment : date de publication PRÉVUE, à défaut la
 * date RÉELLE de sortie. `null` si ni l'une ni l'autre (l'assignation n'occupe
 * alors aucune fenêtre).
 *
 * Le repli sur `dueDate` a été ÉCARTÉ délibérément : c'est une échéance de
 * production, pas une date de sortie ; s'en servir créerait des cooldowns
 * fantômes sur des posts jamais publiés.
 */
function cooldownAnchorOf(a: Doc<"assignments">): number | null {
  // ─── Les vidéos de DÉFI n'occupent aucune fenêtre ──────────────────────────
  // Un défi donne le MÊME script à toutes ses participantes, le même jour :
  // c'est son principe, pas un accident. Sans cette sortie, la première
  // assignation de défi stériliserait son combo pour toute la production
  // normale pendant la fenêtre — on aurait construit un mécanisme qui se
  // sabote lui-même.
  //
  // ⚠️ Sortie ici et non dans les appelants : `cooldownAnchorOf` est le point
  // unique par lequel TOUS les lecteurs de cooldown passent (tirage, aperçu,
  // garde d'édition, premier créneau libre). Un filtre posé dans l'un d'eux
  // seulement laisserait les autres compter ces lignes.
  if (a.challengeId !== undefined) return null;
  if (typeof a.postDate === "number") return a.postDate;
  const stamps = (a.targets ?? [])
    .map((t) => t.publishedAt)
    .filter((x): x is number => typeof x === "number");
  return stamps.length > 0 ? Math.min(...stamps) : null;
}

/**
 * comboKeys indisponibles à `targetAt` sur TOUT le projet — RÉPLIQUE EXACTE de
 * lib/scriptCombos.comboKeysInCooldown (règle A6). Borne stricte : un écart
 * d'exactement `cooldownDays` est autorisé (avec 1 jour : le jour même refusé,
 * la veille acceptée).
 *
 * `cooldownDays` est OBLIGATOIRE, comme côté lib : un appelant qui oublierait de
 * le passer doit casser le typecheck, pas retomber en silence sur une durée qui
 * n'est pas celle du projet.
 *
 * Les combos IMPOSÉS occupent la fenêtre (une publication imposée sort pour de
 * vrai) alors qu'ils ne comptent pas dans ce qu'une créatrice a « déjà fait »
 * (cf derniersPassagesDe) : « hors règles » veut dire jamais REFUSÉ, pas
 * invisible aux autres.
 */
function comboKeysInCooldownServer(
  projectAssignments: Doc<"assignments">[],
  targetAt: number | null | undefined,
  cooldownDays: number,
): Set<string> {
  const out = new Set<string>();
  if (targetAt === null || targetAt === undefined) return out;
  for (const a of projectAssignments) {
    if (!a.comboKey) continue;
    if (COMBO_FREEING_STATUSES.has(a.status)) continue;
    const anchor = cooldownAnchorOf(a);
    if (anchor === null) continue;
    if (Math.abs(anchor - targetAt) < cooldownDays * DAY_MS) out.add(a.comboKey);
  }
  return out;
}

/**
 * Premier instant où un combo bloqué à `targetAt` se libère — RÉPLIQUE de
 * lib/scriptCombos.firstFreeSlotAfter (A6). `null` = rien ne bloque à cette date
 * (la pénurie vient alors du catalogue, pas du cooldown).
 */
function firstFreeSlotServer(
  projectAssignments: Doc<"assignments">[],
  targetAt: number,
  cooldownDays: number,
): number | null {
  let best: number | null = null;
  for (const a of projectAssignments) {
    if (!a.comboKey) continue;
    if (COMBO_FREEING_STATUSES.has(a.status)) continue;
    const anchor = cooldownAnchorOf(a);
    if (anchor === null) continue;
    if (Math.abs(anchor - targetAt) >= cooldownDays * DAY_MS) continue;
    const freeAt = anchor + cooldownDays * DAY_MS;
    if (best === null || freeAt < best) best = freeAt;
  }
  return best;
}

/**
 * TIRAGE VIDÉO PAR VIDÉO — le cœur partagé par la CRÉATION (assignScriptCampaign)
 * et par l'APERÇU (previewCombosForAssignment).
 *
 * Même code pour les deux : c'est ce qui garantit que l'aperçu montre
 * EXACTEMENT ce qui sera créé. Une réimplémentation côté lecture diverge au
 * premier correctif — mieux vaut pas d'aperçu du tout.
 *
 * La boucle vit dans convex/comboRecency (`tirerPourDates`, pure et testée) :
 * pour chaque vidéo, à SA date, un script qu'elle n'a jamais fait (tirage
 * équilibré), sinon celui qu'elle a fait il y a le plus longtemps. Interdits :
 * le délai du projet à cette date (un tirage global sur l'union des dates
 * sur-bloquerait — un combo occupé au jour 1 interdirait le jour 8), y compris
 * entre les vidéos de ce même tirage, et les retraits à la main.
 *
 * `manualExclusions` = combos retirés à la main dans l'aperçu. Ils s'AJOUTENT
 * au délai du projet, ils ne le remplacent pas : le rejet éditorial est une
 * contrainte de plus, jamais un passe-droit.
 *
 * `onExhausted` laisse l'appelant décider : la mutation lève une erreur datée,
 * l'aperçu s'arrête et rend une liste plus courte (montrer la pénurie vaut mieux
 * que la faire découvrir au clic).
 */
function pickForDates(input: {
  combos: ServerCombo[];
  /** Ses derniers passages par script (cf derniersPassagesDe). */
  derniers: ReadonlyMap<string, number>;
  projectRows: Doc<"assignments">[];
  postDates: number[] | undefined;
  count: number;
  /** Durée de cooldown DU PROJET (cf comboCooldownDaysFor). Obligatoire. */
  cooldownDays: number;
  manualExclusions?: string[];
  onExhausted?: (targetAt: number | undefined) => void;
}): ServerCombo[] {
  return tirerPourDates({
    combos: input.combos,
    cleDe: comboKeyOf,
    equilibre: (combos, exclus) => pickCombosServer(combos, exclus, 1)[0] ?? null,
    derniers: input.derniers,
    bloquesLe: (date) =>
      comboKeysInCooldownServer(input.projectRows, date, input.cooldownDays),
    delaiMs: input.cooldownDays * DAY_MS,
    dates: input.postDates,
    count: input.count,
    retiresALaMain: input.manualExclusions,
    // Tout est interdit à cette date : le délai du projet (la création le
    // dit, datée), ou des retraits à la main qui ont vidé le catalogue.
    onExhausted: input.onExhausted,
  });
}

/**
 * Assignments du projet servant au cooldown.
 *
 * ⚠️ LECTURE INTÉGRALE du projet puis filtre en mémoire, DÉLIBÉRÉ : l'ancre est
 * calculée (`postDate ?? targets[].publishedAt`), donc aucun index ne peut la
 * couvrir en entier — un index ["projectId","postDate"] laisserait passer les
 * lignes publiées sans postDate (27 % du parc au 2026-08-14 : 51 sur 191, dont
 * 45 publiées). À ~200 lignes c'est exact et négligeable. SEUIL DE BASCULE :
 * au-delà de ~2 000–3 000 assignments par projet, dénormaliser une colonne
 * `cooldownAnchorAt` (écrite à l'assignation ET à la publication) et l'indexer
 * ["projectId","cooldownAnchorAt"] — pas avant, un index partiel donnerait un
 * faux sentiment d'exhaustivité.
 */
export async function projectAssignmentsForCooldown(
  // QueryCtx et non MutationCtx : cette lecture sert aussi à l'APERÇU, qui est
  // une query. Un MutationCtx reste accepté (son db lit aussi).
  ctx: QueryCtx,
  projectId: Id<"projects">,
): Promise<Doc<"assignments">[]> {
  return await ctx.db
    .query("assignments")
    .withIndex("by_project", (q) => q.eq("projectId", projectId))
    .collect();
}

/**
 * Les missions d'UNE campagne — tout ce que le TIRAGE d'un script de cette
 * campagne a besoin de voir (délai entre deux usages, notif, conversation,
 * dernier usage affiché), à la place de tout le projet.
 *
 * Exact, pas approché : le tirage ne compare que des CLÉS de combo, et une clé
 * n'est faite que des briques de sa campagne (`comboKeyOf` ; le rejeu à
 * l'identique recopie la campagne avec les briques). Une mission d'une autre
 * campagne ne peut donc ni bloquer ni départager un script de celle-ci — vérifié
 * sur l'export prod du 20/11/2026 : 1 898 missions, aucune clé hors de sa
 * campagne. La notif et la conversation filtraient déjà sur la campagne.
 *
 * Pourquoi : `ecrireAssignation` (outils MCP `assigner_scripts`/`rejouer_script`)
 * lisait 8,3 Mo par appel, tout le projet Snytch deux à trois fois ; 185 appels
 * en une demi-journée de calendriers (21/11). Cf lib/tirage-lecture-campagne.test.
 *
 * ⚠️ Le message « le premier se libère le… » d'un jour sans script libre
 * (`firstFreeSlotServer`) se calcule, lui, sur TOUT le projet, comme avant :
 * il est relu à part, sur ce chemin d'erreur seulement.
 */
export async function campaignAssignments(
  ctx: QueryCtx,
  projectId: Id<"projects">,
  campaignId: Id<"scriptCampaigns">,
): Promise<Doc<"assignments">[]> {
  const rows = await ctx.db
    .query("assignments")
    .withIndex("by_campaign", (q) => q.eq("scriptCombo.campaignId", campaignId))
    .collect();
  return rows.filter((a) => a.projectId === projectId);
}

/**
 * Les missions qu'un APERÇU de tirage lit, partagées entre plusieurs aperçus
 * d'UNE même query : celles du projet (cooldown) une fois, celles de chaque
 * créatrice (ce qu'elle a déjà fait) une fois.
 *
 * Le Pilote prévisualise une campagne par créatrice ET par campagne dans une
 * seule query. Relire les missions du projet à chaque aperçu le faisait passer
 * la limite Convex des 32 000 documents par exécution (export prod du
 * 2026-11-08 : 43 641 lectures pour 20 créatrices, dont 39 227 de missions —
 * 1 239 relues une trentaine de fois). Ce sont les MÊMES lignes que l'aperçu
 * lirait seul (mêmes index, même ordre) : le tirage ne change pas.
 *
 * ⚠️ Query seulement : une query lit un instantané, rien n'y change entre deux
 * aperçus. Dans une mutation, chaque tirage crée des missions que le suivant
 * doit voir (cf l'option `projectRows` de assignScriptCampaignCore).
 */
export type LecturesApercu = {
  missionsDuProjet(): Promise<Doc<"assignments">[]>;
  /** Celles d'une campagne (cf campaignAssignments) — tirées de celles du projet si elles sont déjà lues. */
  missionsDeLaCampagne(campaignId: Id<"scriptCampaigns">): Promise<Doc<"assignments">[]>;
  missionsDe(creatorId: Id<"creators">): Promise<Doc<"assignments">[]>;
};

export function lecturesApercu(ctx: ProjectQueryCtx): LecturesApercu {
  let projet: Promise<Doc<"assignments">[]> | null = null;
  const parCampagne = new Map<string, Promise<Doc<"assignments">[]>>();
  const parCreatrice = new Map<string, Promise<Doc<"assignments">[]>>();
  return {
    missionsDuProjet() {
      if (projet === null) projet = projectAssignmentsForCooldown(ctx, ctx.projectId);
      return projet;
    },
    missionsDeLaCampagne(campaignId) {
      let lues = parCampagne.get(campaignId);
      if (lues === undefined) {
        // Le Pilote a déjà lu tout le projet : les mêmes lignes, dans le même
        // ordre (`_creationTime`), sans relire la base.
        lues =
          projet !== null
            ? projet.then((rows) => rows.filter((a) => a.scriptCombo?.campaignId === campaignId))
            : campaignAssignments(ctx, ctx.projectId, campaignId);
        parCampagne.set(campaignId, lues);
      }
      return lues;
    },
    missionsDe(creatorId) {
      let lues = parCreatrice.get(creatorId);
      if (lues === undefined) {
        lues = ctx.db
          .query("assignments")
          .withIndex("by_creator", (q) => q.eq("creatorId", creatorId))
          .collect();
        parCreatrice.set(creatorId, lues);
      }
      return lues;
    },
  };
}

/**
 * Garde serveur du chemin d'ÉDITION : rejette (ConvexError lisible) si
 * `comboKey` est programmé ailleurs sur le projet à moins du délai du projet
 * de la date de CETTE mission.
 *
 * Plus de contrôle d'unicité : depuis le 11/11/2026, un script déjà fait par
 * la créatrice peut lui revenir (cf convex/comboRecency) — y compris par une
 * correction de brique. Le délai, lui, vaut aussi pour elle.
 */
async function assertComboOutOfCooldown(
  ctx: MutationCtx,
  input: {
    comboKey: string;
    excludeAssignmentId?: Id<"assignments">;
    /**
     * Date de publication visée — active le contrôle de COOLDOWN PROJET.
     * Absente/nulle ⇒ rien à vérifier (sans date visée il n'y a pas de
     * fenêtre à calculer).
     */
    targetAt?: number | null;
    /** Projet du cooldown. Passé explicitement : MutationCtx ne le porte pas. */
    projectId: Id<"projects">;
  },
): Promise<void> {
  // ─── Cooldown PROJET ────────────────────────────────────────────────────────
  // Même règle que le tirage auto (commit 1), appliquée ici au chemin d'ÉDITION :
  // changer une brique fabrique un comboKey NEUF, qui peut très bien retomber sur
  // un script programmé ailleurs dans la fenêtre. Sans ce contrôle, l'édition
  // serait la porte de sortie de la règle.
  if (input.targetAt === undefined || input.targetAt === null) return;
  const cooldownDays = await comboCooldownDaysFor(ctx, input.projectId);
  if (cooldownDays === 0) return; // cooldown désactivé pour ce projet
  const projectRows = await projectAssignmentsForCooldown(ctx, input.projectId);
  for (const a of projectRows) {
    if (a._id === input.excludeAssignmentId) continue;
    if (a.comboKey !== input.comboKey) continue;
    if (COMBO_FREEING_STATUSES.has(a.status)) continue;
    const anchor = cooldownAnchorOf(a);
    if (anchor === null) continue;
    if (Math.abs(anchor - input.targetAt) >= cooldownDays * DAY_MS) continue;
    // Message OPÉRATIONNEL : sans le compte ni les dates, l'admin ne peut ni
    // vérifier ni choisir une autre date — il ne peut que subir le refus.
    const handles: string[] = [];
    for (const t of a.targets ?? []) {
      if (!t.accountId) continue;
      const compte = await ctx.db.get(t.accountId);
      if (compte) handles.push(compte.handle);
    }
    const oue = handles.length > 0 ? handles.join(", ") : "un autre compte";
    throw err(
      ERR.COMBO_IN_COOLDOWN,
      `Ce script est déjà programmé sur ${oue} le ${formatDateFr(anchor)} ` +
        `(cooldown de ${cooldownDays} jour${cooldownDays > 1 ? "s" : ""}). ` +
        `Il redevient disponible le ` +
        `${formatDateFr(anchor + cooldownDays * DAY_MS)}.`,
      {
        handles: oue,
        at: anchor,
        days: cooldownDays,
        freeAt: anchor + cooldownDays * DAY_MS,
      },
    );
  }
}

// ─── Queries ─────────────────────────────────────────────────────────────────

/**
 * Scripts que la créatrice n'a JAMAIS faits sur les plateformes données
 * (`available`), sur le total de la campagne. Plus une limite : au-delà, le
 * tirage reprend ceux qu'elle a faits il y a le plus longtemps (scripts
 * réutilisables, 11/11/2026). La modale le dit AVANT d'assigner.
 */
export const availableCombosForAssignment = permissionQuery("scripts.manage")({
  args: {
    campaignId: v.id("scriptCampaigns"),
    creatorId: v.id("creators"),
    platforms: v.array(
      plateformeValidator,
    ),
  },
  handler: async (ctx, args) => {
    await requireCampaign(ctx, args.campaignId, ctx.projectId);
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, args.creatorId);
    const allBricks = await ctx.db
      .query("scriptBricks")
      .withIndex("by_campaign", (q) => q.eq("campaignId", args.campaignId))
      .collect();
    const combos = generateCombosServer(allBricks);
    const existing = await ctx.db
      .query("assignments")
      .withIndex("by_creator", (q) => q.eq("creatorId", args.creatorId))
      .collect();
    const dejaFaits = derniersPassagesDe(existing, args.creatorId, args.platforms);
    const available = combos.filter((c) => !dejaFaits.has(comboKeyOf(c))).length;
    return { total: combos.length, available };
  },
});

/**
 * APERÇU des combos que le tirage va réellement produire, AVANT création.
 *
 * Même code que la mutation (`pickForDates`) : l'aperçu ne peut pas diverger de
 * ce qui sera créé. Lecture pure — rien n'est écrit, rien n'est réservé. Deux
 * appels successifs sans changement en base rendent la même liste, le tirage
 * étant déterministe.
 *
 * `excludedComboKeys` = les combos retirés à la main par l'admin. Ils s'ajoutent
 * aux exclusions automatiques ; l'algo propose alors le suivant selon la MÊME
 * logique least-used, sans rien relâcher.
 *
 * Pour chaque combo rendu, `cooldown` dit s'il est libre ou pourquoi il ne
 * l'était pas ailleurs — c'est de l'affichage : la donnée existe depuis #55.
 *
 * ⚠️ UN SEUL créateur. En lot, les tirages sont séquentiels et interdépendants
 * (les combos du créateur 1 occupent la fenêtre du créateur 2, et les dates sont
 * décalées d'un jour par rang) : un aperçu multi-créateurs devrait simuler toute
 * la chaîne. Tant que ce n'est pas fait, la modale annonce l'aperçu indisponible
 * en lot plutôt que d'en montrer un approximatif.
 */
const previewCombosArgs = {
  campaignId: v.id("scriptCampaigns"),
  creatorId: v.id("creators"),
  targets: v.array(targetInputValidator),
  videosPerCreator: v.number(),
  postDates: v.optional(v.array(v.number())),
  excludedComboKeys: v.optional(v.array(v.string())),
  // Le thème de conversation choisi : l'aperçu tire les scénarios comme la
  // création, ne garde que les briques que leurs fiches remplissent, et montre
  // le texte rempli.
  conversationTheme: v.optional(v.string()),
};

export const previewCombosForAssignment = permissionQuery("scripts.manage")({
  args: previewCombosArgs,
  handler: (ctx, args) => previewCombosCore(ctx, args),
});

/**
 * Cœur de l'aperçu — l'écran (modale d'assignation), la simulation MCP et le
 * Pilote. `lu` : les lectures de missions d'une query qui enchaîne plusieurs
 * aperçus (cf lecturesApercu) ; seul, l'aperçu lit les siennes.
 */
export async function previewCombosCore(
  ctx: ProjectQueryCtx,
  args: ObjectType<typeof previewCombosArgs>,
  lu: LecturesApercu = lecturesApercu(ctx),
  /** `hooksExclus` : hooks à ne pas tirer pour elle — le même ensemble qu'à la création. */
  options: { hooksExclus?: ReadonlySet<string> } = {},
) {
  const campaign = await requireCampaign(ctx, args.campaignId, ctx.projectId);
  await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, args.creatorId);
  const allBricks = await ctx.db
    .query("scriptBricks")
    .withIndex("by_campaign", (q) => q.eq("campaignId", args.campaignId))
    .collect();
  // Même ordre que la création : la conv d'abord. Un thème sans scénario ne
  // casse pas l'aperçu (la création, elle, refusera en le disant).
  let conv: { scenarioIds: Id<"scenarios">[]; valeurs: (ValeursFiche | null)[] } = { scenarioIds: [], valeurs: [] };
  try {
    conv = await tirageConversation(ctx, {
      theme: args.conversationTheme,
      campaign,
      creatorId: args.creatorId,
      count: args.videosPerCreator,
      ...(args.conversationTheme?.trim() ? { rows: await lu.missionsDeLaCampagne(args.campaignId) } : {}),
    });
  } catch {
    conv = { scenarioIds: [], valeurs: [] };
  }
  const fiche = ficheDuLot(conv.valeurs);
  const combos = generateCombosServer(allBricks.filter((b) => tirableAvec(textesDeBrique(b), fiche)));
  if (combos.length === 0) {
    return {
      combos: [],
      total: 0,
      shortage: args.videosPerCreator > 0,
      cooldownDays: await comboCooldownDaysFor(ctx, ctx.projectId),
    };
  }
  const existing = await lu.missionsDe(args.creatorId);
  const derniers = derniersPassagesDe(
    existing,
    args.creatorId,
    args.targets.map((t) => t.platform),
  );
  // Les missions de la campagne suffisent au délai ET au dernier usage affiché :
  // ils ne regardent que des clés de cette campagne (cf campaignAssignments).
  const projectRows = await lu.missionsDeLaCampagne(args.campaignId);
  const cooldownDays = await comboCooldownDaysFor(ctx, ctx.projectId);
  const picked = pickForDates({
    combos: sansHooks(combos, options.hooksExclus),
    derniers,
    projectRows,
    postDates: args.postDates,
    count: args.videosPerCreator,
    cooldownDays,
    manualExclusions: args.excludedComboKeys,
  });

  // Statut cooldown AFFICHÉ : le combo retenu est forcément libre à SA date
  // (sinon le tirage ne l'aurait pas pris) ; on montre l'usage le plus proche
  // pour que l'admin sache d'où vient la rotation — « libre » n'est pas « jamais
  // servi ». On résout le handle du compte : un id ne se relit pas.
  const out = [];
  for (let i = 0; i < picked.length; i++) {
    const c = picked[i];
    const key = comboKeyOf(c);
    const targetAt = args.postDates?.[i];
    let dernierUsage: {
      compte: string;
      le: number;
      disponibleLe: number;
    } | null = null;
    for (const a of projectRows) {
      if (a.comboKey !== key) continue;
      if (COMBO_FREEING_STATUSES.has(a.status)) continue;
      const anchor = cooldownAnchorOf(a);
      if (anchor === null) continue;
      if (dernierUsage !== null && anchor <= dernierUsage.le) continue;
      const handles: string[] = [];
      for (const t of a.targets ?? []) {
        if (!t.accountId) continue;
        const compte = await ctx.db.get(t.accountId);
        if (compte) handles.push(compte.handle);
      }
      dernierUsage = {
        compte: handles.join(", ") || "un autre compte",
        le: anchor,
        disponibleLe: anchor + cooldownDays * DAY_MS,
      };
    }
    out.push({
      comboKey: key,
      hookBrickId: c.hookBrickId,
      fluxBrickId: c.fluxBrickId,
      ctaBrickId: c.ctaBrickId,
      assembledScript: remplirVariables(c.assembledScript, conv.valeurs[i] ?? null),
      postDate: targetAt ?? null,
      dernierUsage,
    });
  }
  return {
    combos: out,
    total: combos.length,
    shortage: picked.length < args.videosPerCreator,
    // La fenêtre EFFECTIVE du projet, rendue au client : l'aperçu explique la
    // rotation qu'il montre, et il ne peut pas annoncer une durée différente de
    // celle que le tirage vient d'appliquer (c'est la même variable).
    cooldownDays,
  };
}

/** Campagnes du projet (actives d'abord, puis par nom). */
export const listCampaigns = permissionQuery("scripts.manage")({
  args: {},
  handler: async (ctx) => {
    const campaigns = await ctx.db
      .query("scriptCampaigns")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    return campaigns.sort((a, b) => {
      const byStatus =
        (a.status === "archived" ? 1 : 0) - (b.status === "archived" ? 1 : 0);
      if (byStatus !== 0) return byStatus;
      return a.name.localeCompare(b.name, "fr", { sensitivity: "base" });
    });
  },
});

/** Détail d'une campagne + ses bricks (triés kind puis order/createdAt). */
export const getCampaign = permissionQuery("scripts.manage")({
  args: { id: v.id("scriptCampaigns") },
  handler: async (ctx, { id }) => {
    const campaign = await ctx.db.get(id);
    if (!campaign || campaign.projectId !== ctx.projectId) return null;
    const bricks = await ctx.db
      .query("scriptBricks")
      .withIndex("by_campaign", (q) => q.eq("campaignId", id))
      .collect();
    bricks.sort((a, b) => {
      if (a.kind !== b.kind)
        return (KIND_ORDER[a.kind] ?? 99) - (KIND_ORDER[b.kind] ?? 99);
      return (a.order ?? a.createdAt) - (b.order ?? b.createdAt);
    });
    return { ...campaign, bricks };
  },
});

/**
 * Payload de « Rejouer ce script » : résout, depuis une PUBLICATION (ligne
 * tracker) ou une ASSIGNATION (fiche détail), tout ce dont la modale a besoin
 * pour se pré-remplir :
 *  - `bricks` : les 3 brickIds FIGÉS du combo source (la modale les confronte aux
 *     briques VIVANTES → supprimée/désactivée = slot à re-remplir) ;
 *  - `sourceAssignmentId` : lignage (replayedFrom), même pour une variante ;
 *  - `sourceAssembledScript` : texte FIGÉ de la source → la modale détecte « une
 *     brique a été éditée depuis » (réassemblage live ≠ figé) ;
 *  - `perf` : vues (latest dénormalisé) · date · créatrice, pour le panneau qui
 *     rappelle POURQUOI on rejoue.
 * Renvoie null si la source n'est pas un script (pas de scriptCombo) ou est hors
 * projet. L'entrée ANALYTICS (combo agrégé) ne passe PAS par ici : elle n'a pas de
 * source unique (payload construit côté client depuis ComboPerf).
 */
export const getReplaySource = permissionQuery("scripts.manage")({
  args: {
    publicationId: v.optional(v.id("publications")),
    assignmentId: v.optional(v.id("assignments")),
  },
  handler: (ctx, args) => replaySourceCore(ctx, args),
});

/** Cœur de la source d'un rejeu — « Rejouer ce script » et l'outil MCP `rejouer_script`. */
export async function replaySourceCore(
  ctx: ProjectQueryCtx,
  args: { publicationId?: Id<"publications">; assignmentId?: Id<"assignments"> },
) {
  // Exactement UNE source.
  if (
    (args.publicationId === undefined) ===
    (args.assignmentId === undefined)
  ) {
    throw err(ERR.REPLAY_SOURCE_AMBIGUOUS, "Fournis publicationId OU assignmentId (une seule).");
  }

  let assignment: Doc<"assignments"> | null = null;
  let publication: Doc<"publications"> | null = null;

  if (args.assignmentId) {
    assignment = await ctx.db.get(args.assignmentId);
    if (!assignment || assignment.projectId !== ctx.projectId) return null;
    // Publication derrière l'assignation (targets[].publicationId ou legacy).
    const pubId =
      assignment.publicationId ??
      assignment.targets?.find((t) => t.publicationId)?.publicationId;
    publication = pubId ? await ctx.db.get(pubId) : null;
  } else {
    publication = await ctx.db.get(args.publicationId!);
    if (!publication || publication.projectId !== ctx.projectId) return null;
    // Publications sans back-ref vers l'assignation → scan projet, match sur
    // publicationId (top-level legacy ou targets[]). 1 publication = 1 assignation.
    const projectAssignments = await ctx.db
      .query("assignments")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    const pubIdStr = publication._id as string;
    assignment =
      projectAssignments.find(
        (a) =>
          (a.publicationId as string | undefined) === pubIdStr ||
          (a.targets ?? []).some(
            (t) => (t.publicationId as string | undefined) === pubIdStr,
          ),
      ) ?? null;
  }

  // Périmètre : la source d'un rejeu porte le nom et le script d'une créatrice.
  // Hors périmètre — ou publication sans assignation, qui n'appartient à
  // personne — `null`, comme une source absente.
  const scope = await creatorScopeFor(ctx, ctx.userId, ctx.projectId);
  if (!isInCreatorScope(scope, assignment?.creatorId)) return null;

  // La source doit porter un combo de script (sinon rien à rejouer).
  const combo = assignment?.scriptCombo ?? publication?.scriptCombo ?? null;
  if (!combo) return null;

  const campaign = await ctx.db.get(combo.campaignId);
  if (!campaign || campaign.projectId !== ctx.projectId) return null;

  // Créatrice : via l'assignation (la publication n'en porte pas).
  let creatorName = assignment?.creatorNameSnapshot ?? "Créateur supprimé";
  if (assignment) {
    const creator = await ctx.db.get(assignment.creatorId);
    if (creator) creatorName = creator.name;
  }

  return {
    campaignId: combo.campaignId,
    campaignName: campaign.name,
    bricks: {
      hookBrickId: combo.hookBrickId,
      fluxBrickId: combo.fluxBrickId,
      ctaBrickId: combo.ctaBrickId,
    },
    sourceAssignmentId: assignment?._id ?? null,
    // La publication ne stocke pas assembledScript → on prend celui, figé, de
    // l'assignation source (null si orpheline → pas de bandeau « éditée depuis »).
    sourceAssembledScript: assignment
      ? ((await texteDuCombo(ctx, assignment)) ?? null)
      : null,
    // Vues dénormalisées « latest » + date de publi (null si pas encore publié).
    perf: {
      views: publication?.vuesLatest ?? null,
      date: publication?.datePubli ?? assignment?.publishedAt ?? null,
      creatorName,
    },
  };
}

// ─── Mutations — campagnes ───────────────────────────────────────────────────

export const createCampaign = permissionMutation("scripts.manage")({
  args: {
    name: v.string(),
    demoBlock: v.optional(v.string()),
    // Pays de la campagne (cf schema scriptCampaigns.country). Absent = déduit
    // du drapeau du nom, s'il y en a un.
    country: v.optional(countryValidator),
  },
  handler: (ctx, args) => createCampaignCore(ctx, args),
});

/** Cœur de la création d'une campagne — l'écran Scripts et l'outil MCP `creer_campagne`. */
export async function createCampaignCore(
  ctx: ProjectMutationCtx,
  args: { name: string; demoBlock?: string; country?: Doc<"scriptCampaigns">["country"] },
): Promise<Id<"scriptCampaigns">> {
  const name = args.name.trim();
  if (name.length === 0) {
    throw err(ERR.CAMPAIGN_NAME_REQUIRED, "Le nom de la campagne est requis.");
  }
  const now = Date.now();
  return await ctx.db.insert("scriptCampaigns", {
    projectId: ctx.projectId,
    name,
    demoBlock: args.demoBlock ?? "",
    ...(args.country !== undefined ? { country: args.country } : {}),
    status: "active",
    createdAt: now,
    updatedAt: now,
  });
}

const updateCampaignArgs = {
  id: v.id("scriptCampaigns"),
  name: v.optional(v.string()),
  demoBlock: v.optional(v.string()),
  status: v.optional(v.union(v.literal("active"), v.literal("archived"))),
  // Brique NOTIF allumée / éteinte pour la campagne (cf convex/scriptNotif).
  notifEnabled: v.optional(v.boolean()),
  // Pays de la campagne ; `null` = « sans pays » choisi exprès (le drapeau du
  // nom n'est alors plus lu). Absent = inchangé.
  country: v.optional(v.union(countryValidator, v.null())),
};

export const updateCampaign = permissionMutation("scripts.manage")({
  args: updateCampaignArgs,
  handler: async (ctx, args) => {
    await updateCampaignCore(ctx, args);
    return { ok: true };
  },
});

/** Cœur des réglages d'une campagne. */
export async function updateCampaignCore(
  ctx: ProjectMutationCtx,
  args: ObjectType<typeof updateCampaignArgs>,
): Promise<void> {
  await requireCampaign(ctx, args.id, ctx.projectId);
  const patch: Partial<Doc<"scriptCampaigns">> = { updatedAt: Date.now() };
  if (args.name !== undefined) {
    const name = args.name.trim();
    if (name.length === 0) throw err(ERR.NAME_REQUIRED, "Le nom est requis.");
    patch.name = name;
  }
  if (args.demoBlock !== undefined) patch.demoBlock = args.demoBlock;
  if (args.status !== undefined) patch.status = args.status;
  if (args.notifEnabled !== undefined) patch.notifEnabled = args.notifEnabled;
  if (args.country !== undefined) patch.country = args.country;
  await ctx.db.patch(args.id, patch);
}

/**
 * Suppression d'une campagne (cascade ses bricks). S2 : REFUSÉE si la campagne
 * est référencée par des assignments (le combo figé doit rester traçable) →
 * archiver plutôt que supprimer.
 */
export const deleteCampaign = permissionMutation("scripts.manage")({
  args: { id: v.id("scriptCampaigns") },
  handler: (ctx, { id }) => deleteCampaignCore(ctx, id),
});

/** Cœur de la suppression d'une campagne — l'écran Scripts et l'outil MCP `defaire`. */
export async function deleteCampaignCore(ctx: ProjectMutationCtx, id: Id<"scriptCampaigns">) {
  await requireCampaign(ctx, id, ctx.projectId);
  const projectAssignments = await ctx.db
    .query("assignments")
    .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
    .collect();
  if (projectAssignments.some((a) => a.scriptCombo?.campaignId === id)) {
    throw err(ERR.CAMPAIGN_REFERENCED, "Campagne référencée par des assignments : archive-la plutôt que de la supprimer.");
  }
  const bricks = await ctx.db
    .query("scriptBricks")
    .withIndex("by_campaign", (q) => q.eq("campaignId", id))
    .collect();
  for (const b of bricks) await ctx.db.delete(b._id);
  await ctx.db.delete(id);
  return { deleted: bricks.length };
}

// ─── Vidéos exemples de la campagne ──────────────────────────────────────────
// Liens « à reproduire » posés une fois sur la campagne, recopiés sur chaque
// mission qu'elle crée (cf assignScriptCampaignCore). Même règle qu'à l'unité
// sur une mission (appendModelVideoServer) : URL http(s), doublon = no-op,
// plafond partagé.

export const addCampaignModelVideo = permissionMutation("scripts.manage")({
  args: {
    campaignId: v.id("scriptCampaigns"),
    url: v.string(),
    title: v.optional(v.string()),
    note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const campaign = await requireCampaign(ctx, args.campaignId, ctx.projectId);
    const { next, id, duplicate } = appendModelVideoServer(
      campaign.modelVideos ?? [],
      args,
    );
    if (!duplicate) {
      await ctx.db.patch(campaign._id, { modelVideos: next, updatedAt: Date.now() });
    }
    return { id, duplicate };
  },
});

/** Retire une vidéo exemple de la campagne. Les missions déjà assignées la gardent. */
export const removeCampaignModelVideo = permissionMutation("scripts.manage")({
  args: { campaignId: v.id("scriptCampaigns"), videoId: v.string() },
  handler: async (ctx, args) => {
    const campaign = await requireCampaign(ctx, args.campaignId, ctx.projectId);
    const next = (campaign.modelVideos ?? []).filter((mv) => mv.id !== args.videoId);
    // Plus aucune vidéo = absence du champ, comme une campagne qui n'en a jamais eu.
    await ctx.db.patch(campaign._id, {
      modelVideos: next.length > 0 ? next : undefined,
      updatedAt: Date.now(),
    });
    return { ok: true };
  },
});

/**
 * Consigne STOCKÉE pour une saisie quelconque : bords rognés, `undefined` pour
 * une saisie vide, blanche, nulle ou absente. « Pas de consigne » est une
 * ABSENCE, jamais la chaîne vide — sans quoi la fiche créatrice afficherait un
 * encart « Instruction » vide sous le bloc.
 */
function normalizeInstruction(
  input: string | null | undefined,
): string | undefined {
  const trimmed = input?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * DIRECTION d'un hook libre STOCKÉE (cf convex/hookLibre.ts) : même règle que la
 * consigne — une saisie blanche est une absence —, bornée comme un texte de
 * brique.
 */
function normalizeDirection(
  input: string | null | undefined,
): string | undefined {
  const direction = normalizeInstruction(input);
  if (direction && direction.length > MAX_BRICK_TEXT) {
    throw err(ERR.BRICK_TEXT_TOO_LONG, `Texte trop long (max ${MAX_BRICK_TEXT} caractères).`, { p1: MAX_BRICK_TEXT });
  }
  return direction;
}

/**
 * AUTRES EXEMPLES d'un hook libre STOCKÉS : nettoyés, sans répéter l'exemple
 * principal (le `content`). Trop d'exemples est REFUSÉ, jamais tronqué en
 * silence : la saisie enregistrée doit être celle qui s'affichera. Aucun =
 * absence.
 */
function normalizeAutresExemples(
  input: readonly string[],
  exemplePrincipal: string,
): string[] | undefined {
  const exemples = normaliserAutresExemples(input, exemplePrincipal);
  if (exemples.length > MAX_AUTRES_EXEMPLES) {
    throw err(ERR.HOOK_EXAMPLES_TOO_MANY, `${MAX_AUTRES_EXEMPLES} autres exemples au plus.`, { p1: MAX_AUTRES_EXEMPLES });
  }
  if (exemples.some((e) => e.length > MAX_BRICK_TEXT)) {
    throw err(ERR.BRICK_TEXT_TOO_LONG, `Texte trop long (max ${MAX_BRICK_TEXT} caractères).`, { p1: MAX_BRICK_TEXT });
  }
  return exemples.length > 0 ? exemples : undefined;
}

// ─── Mutations — bricks ──────────────────────────────────────────────────────

const createBrickArgs = {
  campaignId: v.id("scriptCampaigns"),
  kind: KIND,
  label: v.string(),
  content: v.string(),
  mode: v.optional(MODE),
  // Consigne de tournage LIBRE et OPTIONNELLE, lue par la créatrice sous ce
  // bloc. Blanche = absence (jamais la chaîne vide, qui afficherait un encart
  // vide côté créatrice).
  instruction: v.optional(v.string()),
  // HOOK LIBRE (hook uniquement, ignoré ailleurs) — cf convex/hookLibre.ts.
  libre: v.optional(v.boolean()),
  direction: v.optional(v.string()),
  autresExemples: v.optional(v.array(v.string())),
};

export const createBrick = permissionMutation("scripts.manage")({
  args: createBrickArgs,
  handler: (ctx, args) => createBrickCore(ctx, args),
});

/**
 * Cœur de la création d'une brique — l'écran de campagne et l'outil MCP
 * `ajouter_hooks`. `active` absent = active, comme à l'écran ; le MCP crée ses
 * hooks ÉTEINTS, pour qu'une personne les relise avant qu'ils partent en tirage.
 */
export async function createBrickCore(
  ctx: ProjectMutationCtx,
  args: ObjectType<typeof createBrickArgs> & { active?: boolean },
) {
  await requireCampaign(ctx, args.campaignId, ctx.projectId);
  const label = args.label.trim();
  if (label.length === 0) {
    throw err(ERR.BRICK_LABEL_REQUIRED, "Le label de la brique est requis.");
  }
  return await ctx.db.insert("scriptBricks", {
    projectId: ctx.projectId,
    campaignId: args.campaignId,
    kind: args.kind,
    label,
    content: args.content,
    // mode (zone vidéo) UNIQUEMENT pour hook/flux ; absent = défaut "les_deux"
    // au read (Snytch). Ignoré pour cta.
    mode:
      args.kind === "hook" || args.kind === "flux" ? args.mode : undefined,
    instruction: normalizeInstruction(args.instruction),
    // HOOK LIBRE — hook uniquement ; éteint = absence.
    ...(args.kind === "hook"
      ? {
          libre: args.libre === true ? true : undefined,
          direction: normalizeDirection(args.direction),
          autresExemples: normalizeAutresExemples(
            args.autresExemples ?? [],
            args.content,
          ),
        }
      : {}),
    active: args.active ?? true,
    createdAt: Date.now(),
  });
}

const updateBrickArgs = {
  id: v.id("scriptBricks"),
  label: v.optional(v.string()),
  content: v.optional(v.string()),
  active: v.optional(v.boolean()),
  order: v.optional(v.number()),
  mode: v.optional(MODE),
  // null = retirer la consigne ; chaîne = définir. Une saisie blanche vaut
  // `null` (normalizeInstruction) : effacer le champ EFFACE la consigne.
  instruction: v.optional(v.union(v.string(), v.null())),
  // HOOK LIBRE (hook uniquement) — mêmes règles : null ou blanc efface la
  // direction, une liste vide efface les autres exemples.
  libre: v.optional(v.boolean()),
  direction: v.optional(v.union(v.string(), v.null())),
  autresExemples: v.optional(v.array(v.string())),
  // Dossiers d'Assets exigés par la brique (cf schema) : la liste ENTIÈRE, qui
  // remplace l'ancienne ; [] les retire tous.
  assetFolderIds: v.optional(v.array(v.id("assetFolders"))),
};

export const updateBrick = permissionMutation("scripts.manage")({
  args: updateBrickArgs,
  handler: async (ctx, args) => {
    await updateBrickCore(ctx, args);
    return { ok: true };
  },
});

/**
 * Cœur de l'édition d'une brique — l'écran de campagne et l'outil MCP
 * `modifier_briques`. Le texte d'une brique ne touche pas les missions déjà
 * assignées (leur script est figé) ; consigne, direction et exemples d'un hook
 * libre, eux, sont lus en direct par la fiche de la créatrice.
 */
export async function updateBrickCore(
  ctx: ProjectMutationCtx,
  args: ObjectType<typeof updateBrickArgs>,
): Promise<void> {
  // L'accueil admin lit un pré-calcul : cette écriture le rend faux, on
  // l'invalide ici (cf convex/dashboardCache.ts).
  await invalidateDashboardCache(ctx, ctx.projectId, "decisions");
  const brick = await ctx.db.get(args.id);
  if (!brick || brick.projectId !== ctx.projectId) {
    throw err(ERR.BRICK_NOT_FOUND, "Brique introuvable.");
  }
  const patch: Partial<Doc<"scriptBricks">> = {};
  if (args.label !== undefined) {
    const label = args.label.trim();
    if (label.length === 0) throw err(ERR.LABEL_REQUIRED, "Le label est requis.");
    patch.label = label;
  }
  if (args.content !== undefined) patch.content = args.content;
  if (args.active !== undefined) patch.active = args.active;
  if (args.order !== undefined) patch.order = args.order;
  // mode (zone vidéo) : hook/flux uniquement.
  if (
    args.mode !== undefined &&
    (brick.kind === "hook" || brick.kind === "flux")
  ) {
    patch.mode = args.mode;
  }
  if (args.instruction !== undefined) {
    patch.instruction = normalizeInstruction(args.instruction);
  }
  // HOOK LIBRE — lu LIVE par la fiche : basculer met à jour les missions déjà
  // assignées, comme une consigne corrigée. Direction et exemples survivent à
  // l'extinction, pour qu'un aller-retour de l'interrupteur ne perde rien.
  if (brick.kind === "hook") {
    if (args.libre !== undefined) patch.libre = args.libre || undefined;
    if (args.direction !== undefined) {
      patch.direction = normalizeDirection(args.direction);
    }
    if (args.autresExemples !== undefined) {
      patch.autresExemples = normalizeAutresExemples(
        args.autresExemples,
        args.content ?? brick.content,
      );
    }
  }
  // Dossiers d'Assets exigés : chacun doit exister dans le projet (même garde
  // que « Lier un dossier » sur une mission). Liste vide = aucun (absence).
  if (args.assetFolderIds !== undefined) {
    const ids =
      args.assetFolderIds.length > 0
        ? await validateProjectFolderIds(ctx, args.assetFolderIds, ctx.projectId)
        : [];
    patch.assetFolderIds = ids.length > 0 ? ids : undefined;
  }
  await ctx.db.patch(args.id, patch);
}

export const deleteBrick = permissionMutation("scripts.manage")({
  args: { id: v.id("scriptBricks") },
  handler: async (ctx, { id }) => {
    const brick = await ctx.db.get(id);
    if (!brick || brick.projectId !== ctx.projectId) return { ok: true };
    await ctx.db.delete(id);
    return { ok: true };
  },
});

/**
 * ACTIONS EN LOT sur une sélection de briques (banc de montage).
 *
 * Pourquoi côté serveur plutôt qu'une boucle de mutations dans l'écran : douze
 * appels séparés, ce sont douze transactions dont n'importe laquelle peut
 * échouer au milieu — l'admin se retrouve avec sept briques désactivées sur
 * douze et aucun moyen de savoir lesquelles. Ici, une seule transaction : tout
 * passe ou rien.
 *
 * ISOLATION : chaque brique est re-vérifiée dans le projet courant et IGNORÉE
 * sinon (même règle que les mutations unitaires, qui ne lèvent pas non plus).
 * `touched` dit combien ont réellement bougé.
 *
 * PLAFOND : une sélection est un geste humain sur un écran ; au-delà de
 * MAX_BULK_BRICKS c'est un script, et une transaction Convex a des limites de
 * lecture/écriture qu'on ne veut pas découvrir en production.
 */
const MAX_BULK_BRICKS = 200;

function assertBulkSize(ids: readonly unknown[]) {
  if (ids.length === 0) throw err(ERR.BULK_EMPTY, "Aucune brique sélectionnée.");
  if (ids.length > MAX_BULK_BRICKS) {
    throw err(ERR.BULK_TOO_MANY, `Trop de briques d'un coup (${ids.length} > ${MAX_BULK_BRICKS}).`, { length: ids.length, p2: MAX_BULK_BRICKS });
  }
}

/** Active / désactive TOUTES les briques de la sélection. */
export const setBricksActive = permissionMutation("scripts.manage")({
  args: { ids: v.array(v.id("scriptBricks")), active: v.boolean() },
  handler: (ctx, args) => setBricksActiveCore(ctx, args),
});

/** Cœur de l'activation en lot — le banc de montage et l'outil MCP `activer_briques`. */
export async function setBricksActiveCore(
  ctx: ProjectMutationCtx,
  args: { ids: Id<"scriptBricks">[]; active: boolean },
) {
  assertBulkSize(args.ids);
  let touched = 0;
  for (const id of args.ids) {
    const brick = await ctx.db.get(id);
    if (!brick || brick.projectId !== ctx.projectId) continue;
    if (brick.active === args.active) continue;
    await ctx.db.patch(id, { active: args.active });
    touched++;
  }
  return { touched };
}

/**
 * Pose (ou retire, avec `null`/blanc) la MÊME consigne sur toute la sélection.
 * Même normalisation que l'édition unitaire : une saisie blanche EFFACE.
 */
export const setBricksInstruction = permissionMutation("scripts.manage")({
  args: {
    ids: v.array(v.id("scriptBricks")),
    instruction: v.union(v.string(), v.null()),
  },
  handler: async (ctx, args) => {
    assertBulkSize(args.ids);
    const instruction = normalizeInstruction(args.instruction);
    let touched = 0;
    for (const id of args.ids) {
      const brick = await ctx.db.get(id);
      if (!brick || brick.projectId !== ctx.projectId) continue;
      await ctx.db.patch(id, { instruction });
      touched++;
    }
    return { touched };
  },
});

/** Supprime TOUTES les briques de la sélection. */
export const deleteBricks = permissionMutation("scripts.manage")({
  args: { ids: v.array(v.id("scriptBricks")) },
  handler: (ctx, args) => deleteBricksCore(ctx, args.ids),
});

/** Cœur de la suppression en lot — le banc de montage et l'outil MCP `defaire`. */
export async function deleteBricksCore(ctx: ProjectMutationCtx, ids: Id<"scriptBricks">[]) {
  assertBulkSize(ids);
  let deleted = 0;
  for (const id of ids) {
    const brick = await ctx.db.get(id);
    if (!brick || brick.projectId !== ctx.projectId) continue;
    await ctx.db.delete(id);
    deleted++;
  }
  return { deleted };
}

/**
 * Importe des hooks de la BIBLIOTHÈQUE (table hooks) en scriptBricks kind="hook".
 * COPIE : le texte du hook devient un brick indépendant (éditable sans toucher
 * la biblio). La table hooks est seulement LUE → reste intacte.
 */
/**
 * Libellé COURT d'un hook créé depuis un texte (import de la bibliothèque, ou
 * hook écrit par Claude) : le texte tel quel jusqu'à 60 caractères.
 */
export function hookLabelOf(text: string): string {
  return text.length > 60 ? `${text.slice(0, 57)}…` : text;
}

export const importHooks = permissionMutation("scripts.manage")({
  args: {
    campaignId: v.id("scriptCampaigns"),
    hookIds: v.array(v.id("hooks")),
  },
  handler: async (ctx, args) => {
    await requireCampaign(ctx, args.campaignId, ctx.projectId);
    const now = Date.now();
    let imported = 0;
    for (const hookId of args.hookIds) {
      const hook = await ctx.db.get(hookId);
      // Isolation projet : on n'importe que les hooks du projet courant.
      if (!hook || hook.projectId !== ctx.projectId) continue;
      const label = hookLabelOf(hook.text);
      await ctx.db.insert("scriptBricks", {
        projectId: ctx.projectId,
        campaignId: args.campaignId,
        kind: "hook",
        label,
        content: hook.text,
        active: true,
        createdAt: now,
      });
      imported++;
    }
    return { imported };
  },
});

// ─── Assignation en masse (S2) — anti-coordination par créateur ──────────────

/**
 * Assigne une campagne à N créateurs × M vidéos. ANTI-COORDINATION : pour chaque
 * créateur, on pioche d'abord des combos qu'il n'a JAMAIS faits sur ces
 * plateformes (diversité de hook maximisée), puis ceux qu'il a faits il y a le
 * plus longtemps : un script peut revenir chez la même créatrice (11/11/2026).
 * Deux créateurs PEUVENT partager un combo, hors du délai du projet. Chaque
 * assignment porte son scriptCombo (assembledScript FIGÉ) + pricingSnapshot
 * figé. Pénurie (tout interdit à une date : délai du projet, retraits à la
 * main) signalée via `shortages`.
 *
 * PRICING OBLIGATOIRE : le barème de paie (fixe/CPM/paliers) vient EXCLUSIVEMENT
 * du pricing choisi, figé en pricingSnapshot. Les anciens champs tarif de base /
 * bonus aux vues (rateModel legacy) sont RETIRÉS de l'assignation.
 */
const assignScriptCampaignArgs = {
  campaignId: v.id("scriptCampaigns"),
  creatorId: v.id("creators"),
  targets: v.array(targetInputValidator),
  videosPerCreator: v.number(),
  dueDate: v.number(),
  // Pricing OBLIGATOIRE (barème de paie). Validator `optional` UNIQUEMENT pour
  // émettre un ConvexError lisible si absent (sinon erreur validator brute) ;
  // le handler le rend requis. Plus aucun mode "sans pricing" (legacy retiré).
  pricingId: v.optional(v.id("pricings")),
  // Texte overlay optionnel à incruster en haut de la vidéo (cf schema).
  overlayText: v.optional(v.string()),
  // Pièces jointes optionnelles attachées DÈS l'assignation, via les MÊMES
  // champs/mécanisme que l'attachement manuel post-assignation (setAssetFolders
  // + addModelVideoToAssignment) : dossiers d'assets (bibliothèque Assets) et
  // vidéos modèles (liens « à reproduire », p.ex. inspirations). Optionnels →
  // sans eux, l'assignation est strictement inchangée. En masse, la boucle
  // client rappelle cette mutation par créateur → chacun reçoit les mêmes.
  assetFolderIds: v.optional(v.array(v.id("assetFolders"))),
  modelVideos: v.optional(
    v.array(
      v.object({
        url: v.string(),
        title: v.optional(v.string()),
        note: v.optional(v.string()),
      }),
    ),
  ),
  // Dates de PUBLICATION planifiées (brique A), une par vidéo demandée, dans
  // l'ORDRE : postDates[i] va sur la i-ème vidéo créée (i-ème combo pioché).
  // Optionnel (assignation possible sans planning) ; si moins de combos que
  // demandé (pénurie), les dates en trop sont ignorées. En masse, le client
  // passe le MÊME tableau pour chaque créateur (même répartition pour toutes).
  postDates: v.optional(v.array(v.number())),
  // Combos RETIRÉS À LA MAIN dans l'aperçu (contrôle qualité éditorial). Ils
  // s'AJOUTENT à l'exclusion automatique (le cooldown projet), ils n'en
  // relâchent rien : rejeter un script est une contrainte de plus.
  // Absent → tirage inchangé, exactement comme avant l'aperçu.
  excludedComboKeys: v.optional(v.array(v.string())),
  // CONVERSATION WhatsApp : le THÈME de scénarios choisi à l'assignation —
  // chaque vidéo en reçoit une, différente, tirée dans ce thème (cf
  // convex/scriptConversation). Absent = sans conversation.
  conversationTheme: v.optional(v.string()),
  // PLAGE HORAIRE par vidéo, positionnelle comme postDates : postWindows[i]
  // accompagne postDates[i]. Minutes depuis minuit LOCAL (cf convex/postWindow).
  // Absente ⇒ aucune consigne d'heure, l'assignation reste valide.
  postWindows: v.optional(
    v.array(v.object({ startMin: v.number(), endMin: v.number() })),
  ),
  // QUALIFICATION stratégique (admin) — pré-remplie par les défauts de campagne
  // côté modale, surchargeable au cas par cas. Absente ⇒ rien n'est posé sur
  // l'assignation, et rien ne sera propagé à la publication.
  contentType: v.optional(v.union(v.literal("warmup"), v.literal("promo"))),
  remunerated: v.optional(v.boolean()),
  // Combinaison IMPOSÉE (« Rejouer ce script » / mode « Combinaison choisie ») :
  // les 3 briques sont fournies par l'admin au lieu du tirage auto. Présent →
  // court-circuite generateCombos/pickCombos et la préférence « jamais fait » ;
  // les N vidéos demandées portent CE combo (aucun blocage, aucun dédoublonnage :
  // « réutiliser une combinaison est volontaire »). Absent → chemin auto inchangé.
  imposedCombo: v.optional(
    v.object({
      hookBrickId: v.id("scriptBricks"),
      fluxBrickId: v.id("scriptBricks"),
      ctaBrickId: v.id("scriptBricks"),
    }),
  ),
  // Lignage : assignation source d'où le combo est rejoué (stocké tel quel sur
  // chaque ligne créée). Ne concerne que l'imposé ; ignoré en auto.
  replayedFrom: v.optional(v.id("assignments")),
  // Rejeu À L'IDENTIQUE : reproduit le combo FIGÉ de `replayedFrom` (texte qui a
  // réellement marché) au lieu de réassembler depuis les briques vivantes.
  // Nécessite `replayedFrom` avec un scriptCombo. Ignore `imposedCombo`.
  replayVerbatim: v.optional(v.boolean()),
};

/** Arguments d'une assignation de campagne — ceux de l'écran, ceux du MCP. */
export type AssignScriptCampaignArgs = ObjectType<typeof assignScriptCampaignArgs>;

export const assignScriptCampaign = permissionMutation("assignments.manage")({
  args: assignScriptCampaignArgs,
  handler: async (ctx, args) => {
    const { created, shortages, totalCombos } = await assignScriptCampaignCore(ctx, args);
    return { created, shortages, totalCombos };
  },
});

/**
 * CŒUR de l'assignation d'une campagne — le bouton « Assigner » de l'écran et
 * l'outil MCP `assigner_scripts` passent par ici : mêmes gardes, même tirage,
 * même email. Rend en plus les assignations créées (le journal MCP les cite).
 *
 * `email: false` : l'appelant enverra lui-même UN email pour plusieurs appels
 * (une expérience crée une mission par variante chez la même créatrice — une
 * notification par mission serait du bruit). Défaut : l'email de l'écran.
 *
 * `notif` : la notif posée sur CHAQUE vidéo, au lieu du tirage en rotation.
 * L'appelant l'a validée (brique notif de la campagne). Hors API publique.
 *
 * `projectRows` : les missions du projet, lues UNE fois par l'appelant qui
 * enchaîne les appels (une expérience : une mission par appel). Sans elle,
 * chaque appel relit tout le projet — douze fois pour un tour de test A/B, au-
 * delà des 16 Mo qu'une mutation Convex peut lire. L'appelant la tient à jour
 * des missions qu'il vient de créer. Sert à la trace des doublons imposés et à
 * la rotation des notifs ; le tirage auto relit toujours lui-même.
 */
export async function assignScriptCampaignCore(
  ctx: ProjectMutationCtx,
  args: AssignScriptCampaignArgs,
  options: {
    email?: boolean;
    notif?: NotifFields;
    projectRows?: Doc<"assignments">[];
    /** Hooks à ne pas tirer pour elle (le Pilote) — ceux que l'aperçu a écartés. */
    hooksExclus?: ReadonlySet<string>;
  } = {},
) {
  const campaign = await requireCampaign(ctx, args.campaignId, ctx.projectId);
  if (campaign.status === "archived") {
    throw err(ERR.CAMPAIGN_ARCHIVED, "Campagne archivée : réactive-la pour l'assigner.");
  }
  await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, args.creatorId);
  if (
    !Number.isInteger(args.videosPerCreator) ||
    args.videosPerCreator < 1 ||
    args.videosPerCreator > 50
  ) {
    throw err(ERR.VIDEO_COUNT_INVALID, "Nombre de vidéos invalide (1–50).");
  }
  if (!args.pricingId) {
    throw err(ERR.PRICING_REQUIRED, "Un barème de paie est requis.");
  }
  // Lignage de rejeu : la source doit exister DANS le projet (défensif ; l'UI ne
  // l'envoie que depuis une vraie assignation source). N'impose rien sur son
  // combo — une variante (brique changée) reste rattachée à son origine.
  let replaySrc: Doc<"assignments"> | null = null;
  if (args.replayedFrom !== undefined) {
    replaySrc = await ctx.db.get(args.replayedFrom);
    if (!replaySrc || replaySrc.projectId !== ctx.projectId) {
      throw err(ERR.REPLAY_SOURCE_NOT_FOUND, "Assignation source du rejeu introuvable.");
    }
  }
  // Rejeu à l'identique : exige une source portant un script FIGÉ (scriptCombo +
  // comboKey) — on le REPRODUIT tel quel (cf branche de sélection ci-dessous).
  if (args.replayVerbatim) {
    if (!replaySrc) {
      throw err(ERR.REPLAY_SOURCE_REQUIRED, "Rejeu à l'identique : source du rejeu requise.");
    }
    if (!replaySrc.scriptCombo || !replaySrc.comboKey) {
      throw err(ERR.REPLAY_SOURCE_NO_SCRIPT, "Rejeu à l'identique impossible : la source n'a pas de script figé.");
    }
  }

  const creator = await ctx.db.get(args.creatorId);
  if (!creator || creator.projectId !== ctx.projectId) {
    throw err(ERR.CREATOR_NOT_IN_PROJECT, "Créateur introuvable dans le projet.");
  }
  if (
    creator.userId === undefined ||
    (creator.status !== "active" && creator.status !== "onboarding")
  ) {
    throw err(ERR.CREATOR_NOT_ASSIGNABLE, `Créateur non assignable (${creator.name} : non onboardé ou inactif).`, { name: creator.name });
  }
  await assertAcceptsNewMissions(ctx, creator);
  // Chantier C — cibles multi-plateformes (1 vidéo de script → N posts).
  await validateTargets(ctx, ctx.projectId, args.creatorId, args.targets);

  // Bricks de la campagne — servent au tirage AUTO (generateCombos) ET à valider
  // un combo IMPOSÉ (validateImposedCombo). La génération ne s'applique qu'au
  // chemin auto (cf branche de sélection ci-dessous).
  const allBricks = await ctx.db
    .query("scriptBricks")
    .withIndex("by_campaign", (q) => q.eq("campaignId", args.campaignId))
    .collect();

  // Pricing OBLIGATOIRE = source unique du barème (fixe/CPM/paliers), figé à
  // l'attribution. rateSnapshot devient un placeholder neutre : le schéma le
  // requiert (assignments.rateSnapshot), mais Guard C (pricingSnapshot présent)
  // garantit qu'il n'est JAMAIS lu pour la paie (cf accrueBaseLineItem /
  // confirmPublication). buildPricingSnapshot rejette un pricing introuvable
  // ou archivé (ConvexError lisible).
  // … et il doit être dans la devise de la créatrice (cf
  // convex/creatorPayCurrency).
  const pricingSnapshot = await buildPricingSnapshotFor(
    ctx,
    ctx.projectId,
    args.pricingId,
    creator,
  );
  const rateSnapshot = { basePerPost: 0 };
  const targets = args.targets.map((t) => ({
    platform: t.platform,
    accountId: t.accountId,
  }));
  // Comptes GÉRÉS PAR L'ÉQUIPE — MÊME court-circuit que assignFormat, via le
  // helper PARTAGÉ (source unique) : cibles gérées ⇒ assignments créés DIRECT en
  // to_publish + managedByAdmin dénormalisé (l'admin publie via la file « Comptes
  // gérés — à publier »). Homogénéité imposée par le helper.
  const { managed } = await resolveManagedTargets(
    ctx,
    ctx.projectId,
    args.creatorId,
    args.targets,
  );
  const overlayText = normalizeOverlayText(args.overlayText);
  const now = Date.now();
  // Pièces jointes optionnelles — validées/normalisées via les MÊMES helpers que
  // l'attachement manuel (validateProjectFolderIds / buildModelVideoItemsServer),
  // AVANT toute insertion : en masse (une mutation par créateur), une entrée
  // invalide fait échouer CE créateur seul (try/catch client) sans toucher les
  // autres. Attachées à CHAQUE assignment créé pour ce créateur (une par vidéo).
  const linkedFolderIds =
    args.assetFolderIds && args.assetFolderIds.length > 0
      ? await validateProjectFolderIds(ctx, args.assetFolderIds, ctx.projectId)
      : [];
  // Les vidéos exemples de la CAMPAGNE d'abord, puis celles choisies à
  // l'assignation : un seul lot, donc un seul dédoublonnage par URL — une
  // inspiration déjà posée sur la campagne n'est jointe qu'une fois. Ce cœur
  // sert aussi le MCP (assigner_scripts, rejouer_script, expériences) : toutes
  // les missions de la campagne les reçoivent, quel que soit le chemin.
  const modelVideoInputs = [
    ...(campaign.modelVideos ?? []).map(({ url, title, note }) => ({ url, title, note })),
    ...(args.modelVideos ?? []),
  ];
  const linkedModelVideos =
    modelVideoInputs.length > 0
      ? buildModelVideoItemsServer(modelVideoInputs)
      : [];
  const shortages: { name: string; requested: number; assigned: number }[] =
    [];

  // ─── Sélection des combos : IMPOSÉE (rejeu / choix manuel) ou AUTO ──────────
  // Imposée : les 3 briques viennent de l'admin ; CHAQUE vidéo demandée porte ce
  // combo, sans tirage (réutilisation volontaire → aucun blocage, aucun
  // avertissement de doublon). Aucune pénurie possible.
  // Auto : tirage anti-coordination least-used, ce qu'elle n'a jamais fait
  // d'abord, puis le moins récent (comboKey × créatrice × plateforme). Les
  // lignes à combo imposé ne comptent pas comme « déjà fait » → le triplet
  // imposé reste neuf pour le tirage auto.
  // ─── Conversation D'ABORD (cf convex/scenarioFiche) ─────────────────────────
  // Le scénario de chaque vidéo est tiré avant le script : le script ne prend
  // que des briques que sa fiche remplit ({duree}, {lui}…), puis le texte est
  // rempli. Rejeu à l'identique : la conv de la source (son texte est déjà
  // rempli). Rejeu d'un script sans thème choisi : le thème de la conv source.
  //
  // Les missions de LA campagne (cf campaignAssignments), lues UNE fois pour la
  // conversation, le délai, la trace des doublons et la notif — toutes avant la
  // première insertion de cet appel, donc le même état. Un appelant qui enchaîne
  // les appels (Pilote, expérience) passe `projectRows`, qu'il tient à jour.
  let lignesLues: Promise<Doc<"assignments">[]> | null = null;
  const missionsDeLaCampagne = () =>
    (lignesLues ??= campaignAssignments(ctx, ctx.projectId, args.campaignId));
  const themeConversation =
    args.conversationTheme ??
    (replaySrc?.scenarioId ? (await ctx.db.get(replaySrc.scenarioId))?.theme : undefined);
  const conv = args.replayVerbatim
    ? { scenarioIds: [] as Id<"scenarios">[], valeurs: [] as (ValeursFiche | null)[] }
    : await tirageConversation(ctx, {
        theme: themeConversation,
        campaign,
        creatorId: args.creatorId,
        count: args.videosPerCreator,
        ...(options.projectRows
          ? { rows: options.projectRows }
          : themeConversation?.trim()
            ? { rows: await missionsDeLaCampagne() }
            : {}),
      });
  const fiche = ficheDuLot(conv.valeurs);

  let picked: ServerCombo[];
  let totalCombos: number;
  // Rejeu à l'identique : on REPRODUIT le combo FIGÉ de la source (validé plus
  // haut). Le texte figé = ce qui a réellement marché ; comboKey de la source →
  // attribution analytics au MÊME combo. Prioritaire sur imposedCombo (ignoré).
  // Le combo source AVEC son texte : le texte ne vit plus dans le document
  // (cf convex/assignmentScriptText).
  const verbatimCombo =
    args.replayVerbatim && replaySrc?.scriptCombo && replaySrc.comboKey
      ? {
          combo: (await comboAvecTexte(ctx, replaySrc))!,
          comboKey: replaySrc.comboKey,
        }
      : null;
  if (verbatimCombo) {
    const c = verbatimCombo.combo;
    picked = Array.from({ length: args.videosPerCreator }, () => ({
      hookBrickId: c.hookBrickId,
      fluxBrickId: c.fluxBrickId,
      ctaBrickId: c.ctaBrickId,
      assembledScript: c.assembledScript,
    }));
    totalCombos = 1;
  } else if (args.imposedCombo) {
    const combo = validateImposedCombo(
      allBricks,
      args.imposedCombo,
      args.campaignId,
    );
    // Imposé, mais pas en clair : un script qui cite la conv exige une fiche.
    exigerFichePour(
      allBricks.filter((b) => b._id === combo.hookBrickId || b._id === combo.fluxBrickId || b._id === combo.ctaBrickId),
      fiche,
    );
    picked = Array.from({ length: args.videosPerCreator }, () => combo);
    totalCombos = 1;
  } else {
    const combos = generateCombosServer(allBricks.filter((b) => tirableAvec(textesDeBrique(b), fiche)));
    if (combos.length === 0) {
      // Des scripts existent, mais tous citent la conv : le dire, pas « aucun combo ».
      if (generateCombosServer(allBricks).length > 0) exigerFichePour(allBricks.filter((b) => b.active), fiche);
      throw err(ERR.NO_COMBO_AVAILABLE, "Aucun combo disponible (un type de brique manque, ou aucun hook actif).");
    }
    totalCombos = combos.length;
    // Ce qu'elle a déjà fait (comboKey, créatrice, PLATEFORME) : une
    // PRÉFÉRENCE depuis le 11/11/2026, plus une exclusion — jamais faits
    // d'abord, puis le moins récent (cf convex/comboRecency). Cross-plateforme :
    // un combo fait sur son TikTok reste neuf pour son YouTube. La créatrice est
    // mono-projet → scoping projet implicite ; comboKey embarque les brickIds
    // (uniques par campagne) → pas de collision inter-campagnes.
    const existing = await ctx.db
      .query("assignments")
      .withIndex("by_creator", (q) => q.eq("creatorId", args.creatorId))
      .collect();
    const targetPlatforms = args.targets.map((t) => t.platform);
    const derniers = derniersPassagesDe(existing, args.creatorId, targetPlatforms);
    // COOLDOWN PROJET : un combo programmé (ou sorti) à moins de
    // `cooldownDays` de la date visée est indisponible, quel que soit le
    // compte ou la créatrice — elle comprise. C'est la SEULE exclusion
    // automatique (0 jour = aucune) ; ce qu'elle a déjà fait ne fait que
    // passer après ce qu'elle n'a jamais fait. Les missions de la campagne
    // suffisent : le délai ne bloque que des clés de cette campagne.
    const lignesCampagne = await missionsDeLaCampagne();
    const cooldownDays = await comboCooldownDaysFor(ctx, ctx.projectId);
    // Le tirage s'arrête au premier jour épuisé : on le note, la date de
    // libération se calcule après (elle relit tout le projet, cf plus bas).
    const epuise: { le?: number } = {};
    picked = pickForDates({
      combos: sansHooks(combos, options.hooksExclus),
      derniers,
      projectRows: lignesCampagne,
      postDates: args.postDates,
      count: args.videosPerCreator,
      cooldownDays,
      manualExclusions: args.excludedComboKeys,
      onExhausted: (targetAt) => {
        epuise.le = targetAt;
      },
    });
    if (epuise.le !== undefined) {
      // POOL ÉPUISÉ pour cette date. On ne dégrade pas en silence : assigner
      // un combo en conflit reproduirait le bug qu'on corrige, et boucler sur
      // les dates suivantes déciderait du planning à la place de l'admin.
      // On refuse en disant QUAND ça repasse — date calculée sur TOUT le
      // projet, comme elle l'a toujours été : chemin d'erreur, lu à part.
      const targetAt = epuise.le;
      const freeAt = firstFreeSlotServer(
        await projectAssignmentsForCooldown(ctx, ctx.projectId),
        targetAt,
        cooldownDays,
      );
      if (freeAt !== null) {
        throw err(
          ERR.NO_SCRIPT_FREE_THAT_DAY,
          `Plus aucun script disponible pour le ${formatDateFr(targetAt)} : ` +
            `tous ceux de cette campagne sont déjà programmés à ` +
            `${cooldownDays} jour${cooldownDays > 1 ? "s" : ""} ou moins. ` +
            `Le premier se libère le ` +
            `${formatDateFr(freeAt)} — replanifie à partir de cette date, ` +
            `ou ajoute des briques à la campagne.`,
          { at: targetAt, days: cooldownDays, freeAt },
        );
      }
    }
    if (picked.length < args.videosPerCreator) {
      shortages.push({
        name: creator.name,
        requested: args.videosPerCreator,
        assigned: picked.length,
      });
    }
  }

  // ─── Imposé : on ne bloque pas, mais on ne se tait pas ──────────────────────
  // Un combo imposé (rejeu / choix manuel) reste hors règles : la réutilisation
  // est volontaire. Elle devient invisible si personne ne la signale — or c'est
  // exactement la forme du problème qu'on corrige. On TRACE donc le doublon
  // qu'on vient de laisser passer, sans l'empêcher.
  if ((verbatimCombo || args.imposedCombo) && picked.length > 0) {
    const imposedKey = verbatimCombo
      ? verbatimCombo.comboKey
      : comboKeyOf(picked[0]);
    // La clé imposée est faite des briques de SA campagne : celle de la source
    // pour un rejeu à l'identique (il recopie sa campagne), sinon celle-ci.
    const rows =
      options.projectRows ??
      (verbatimCombo && verbatimCombo.combo.campaignId !== args.campaignId
        ? await campaignAssignments(ctx, ctx.projectId, verbatimCombo.combo.campaignId)
        : await missionsDeLaCampagne());
    const imposedCooldownDays = await comboCooldownDaysFor(ctx, ctx.projectId);
    for (let i = 0; i < picked.length; i++) {
      const targetAt = args.postDates?.[i];
      if (
        !comboKeysInCooldownServer(rows, targetAt, imposedCooldownDays).has(
          imposedKey,
        )
      ) {
        continue;
      }
      console.warn(
        `[combo-cooldown] Combo imposé ${imposedKey} assigné à ${creator.name} ` +
          `le ${formatDateFr(targetAt as number)} alors qu'il est déjà programmé ` +
          `à ${imposedCooldownDays} jour${imposedCooldownDays > 1 ? "s" : ""} ` +
          `ou moins sur ce projet. Laissé passer (imposé = volontaire), mais ` +
          `c'est un doublon inter-comptes.`,
      );
    }
  }

  // ─── Notif : une par vidéo, tirée À PART du combo ─────────────────────────
  // Le rejeu à l'identique la recopie de la source (cf insertion) ; une notif
  // IMPOSÉE par l'appelant (test A/B : la même partout, sinon elle brouille la
  // comparaison) va sur chaque vidéo ; tout le reste — tirage auto ET combo
  // imposé — la tire en rotation équilibrée : le combo imposé fixe les trois
  // briques du texte, pas la notif.
  const imposedNotif = options.notif;
  const notifs = verbatimCombo
    ? []
    : imposedNotif
      ? picked.map(() => imposedNotif)
      : await notifsForNewVideos(ctx, {
          campaign,
          bricks: allBricks,
          creatorId: args.creatorId,
          count: picked.length,
          rows: options.projectRows ?? (await missionsDeLaCampagne()),
        });
  // La conversation de chaque vidéo, tirée plus haut (rejeu à l'identique :
  // celle de la source).
  const scenarioOf = (i: number): Id<"scenarios"> | undefined =>
    verbatimCombo ? replaySrc?.scenarioId : conv.scenarioIds[i];

  // ─── Dossiers d'Assets de CHAQUE mission ────────────────────────────────────
  // Trois sources, dans cet ordre, sans doublon :
  //  1. ceux choisis à l'assignation (`assetFolderIds`, déjà validés) ;
  //  2. ceux de la mission SOURCE d'un rejeu — même script, donc même matériel
  //     à télécharger (le fond d'un Collage : le 09/11, une mission du Pilote
  //     rejouant un Collage n'avait pas sa vidéo de fond) ;
  //  3. ceux qu'EXIGENT les briques tirées (scriptBricks.assetFolderIds) — un
  //     nouveau tirage d'un flux « FOND C » reçoit la vidéo de Lorena.
  // Un dossier supprimé depuis (source ou brique) ne se lie pas.
  const dossiersSource = replaySrc ? effectiveAssetFolderIds(replaySrc) : [];
  const briquesLues = new Map<string, Doc<"scriptBricks"> | null>();
  const dossierExiste = new Map<string, boolean>();
  const dossiersDeMission = async (
    briques: readonly Id<"scriptBricks">[],
  ): Promise<Id<"assetFolders">[]> => {
    const exiges: Id<"assetFolders">[] = [];
    for (const id of briques) {
      if (!briquesLues.has(id)) briquesLues.set(id, await ctx.db.get(id));
      exiges.push(...(briquesLues.get(id)?.assetFolderIds ?? []));
    }
    const out: Id<"assetFolders">[] = [];
    for (const f of new Set([...linkedFolderIds, ...dossiersSource, ...exiges])) {
      if (!dossierExiste.has(f)) {
        const d = await ctx.db.get(f);
        dossierExiste.set(f, d !== null && d.projectId === ctx.projectId);
      }
      if (dossierExiste.get(f)) out.push(f);
    }
    return out;
  };

  let created = 0;
  let firstAssignmentId: Id<"assignments"> | null = null;
  const assignmentIds: Id<"assignments">[] = [];
  // Positionnel : la i-ème vidéo créée reçoit postDates[i] (undefined sinon).
  for (let i = 0; i < picked.length; i++) {
    const combo = picked[i];
    const dossiers = await dossiersDeMission([combo.hookBrickId, combo.fluxBrickId, combo.ctaBrickId]);
    const postDate = args.postDates?.[i];
    // Plage horaire de CETTE vidéo. Validée ici plutôt que par le validator :
    // une plage inversée ou de durée nulle passe le typage mais n'est pas une
    // consigne. Invalide ⇒ REFUS explicite, jamais un enregistrement silencieux
    // qui afficherait « entre 23h et 21h » à la créatrice.
    const postWindow = args.postWindows?.[i];
    if (postWindow !== undefined && !isValidPostWindow(postWindow)) {
      throw err(ERR.TIME_WINDOW_INVALID, "Plage horaire invalide : l'heure de début doit précéder l'heure de fin, dans la même journée.");
    }
    const insertedId = await insererMission(ctx, {
      projectId: ctx.projectId,
      creatorId: args.creatorId,
      scriptCombo: verbatimCombo
        ? {
            // COPIE du combo figé source (texte verbatim + ids + campagne source),
            // sans editedOnce (verrou de correction propre à la source).
            campaignId: verbatimCombo.combo.campaignId,
            hookBrickId: verbatimCombo.combo.hookBrickId,
            ...(verbatimCombo.combo.corpsBrickId
              ? { corpsBrickId: verbatimCombo.combo.corpsBrickId }
              : {}),
            fluxBrickId: verbatimCombo.combo.fluxBrickId,
            ctaBrickId: verbatimCombo.combo.ctaBrickId,
            // À l'identique : la notif de la source aussi.
            ...notifFieldsOf(verbatimCombo.combo),
          }
        : {
            campaignId: args.campaignId,
            hookBrickId: combo.hookBrickId,
            fluxBrickId: combo.fluxBrickId,
            ctaBrickId: combo.ctaBrickId,
            // Absente si la campagne n'a pas la notif → combo inchangé.
            ...(notifs[i] ?? {}),
          },
      // Verbatim → comboKey EXACT de la source (gère le legacy 4 segments) ;
      // sinon signature des 3 briques choisies.
      comboKey: verbatimCombo ? verbatimCombo.comboKey : comboKeyOf(combo),
      // Absent si la campagne n'a pas la conversation → row inchangée.
      ...(scenarioOf(i) !== undefined ? { scenarioId: scenarioOf(i) } : {}),
      // Rejeu / choix manuel — flag + lignage (undefined en auto → 0 bruit).
      ...(args.imposedCombo || verbatimCombo ? { comboImposed: true } : {}),
      ...(args.replayedFrom !== undefined
        ? { replayedFrom: args.replayedFrom }
        : {}),
      ...(args.replayVerbatim ? { replayVerbatim: true } : {}),
      targets,
      dueDate: args.dueDate,
      // Compte géré, ou créatrice de confiance → direct « à publier »
      // (cf convex/videoReviewSkip). Rien de posé sur une mission normale.
      ...initialMissionState(managed, creator),
      rateSnapshot,
      pricingSnapshot,
      overlayText,
      // Undefined si aucun dossier → rows inchangées vs aujourd'hui.
      ...(dossiers.length > 0 ? { assetFolderIds: dossiers } : {}),
      ...(linkedModelVideos.length > 0
        ? { modelVideos: linkedModelVideos }
        : {}),
      // Date de post planifiée (undefined si non planifiée → row inchangée).
      ...(postDate !== undefined ? { postDate } : {}),
      ...(postWindow !== undefined ? { postWindow } : {}),
      ...(args.contentType !== undefined ? { contentType: args.contentType } : {}),
      ...(args.remunerated !== undefined ? { remunerated: args.remunerated } : {}),
      createdAt: now,
    });
    // Le TEXTE monté, hors du document (verbatim : celui de la source), les
    // variables remplies avec la fiche du scénario de CETTE vidéo.
    await ecrireTexteDuCombo(
      ctx,
      { _id: insertedId, projectId: ctx.projectId },
      verbatimCombo
        ? verbatimCombo.combo.assembledScript
        : remplirVariables(combo.assembledScript, conv.valeurs[i] ?? null),
    );
    if (firstAssignmentId === null) firstAssignmentId = insertedId;
    assignmentIds.push(insertedId);
    created++;
  }
  // 6e événement email — UNE notification par appel (donc par créateur), même
  // quand N vidéos sont créées. En assignation de MASSE, le bulk boucle sur
  // cette mutation → un envoi planifié par créateur, parallèles et hors
  // transaction : 30 assignations ne ralentissent ni ne font échouer la boucle.
  // Cibles GÉRÉES par l'équipe : le créateur n'a rien à produire, pas de mail.
  if (firstAssignmentId !== null && !managed && options.email !== false) {
    await ctx.scheduler.runAfter(0, internal.emails.sendAssignmentCreated, {
      assignmentId: firstAssignmentId,
      count: created,
    });
  }
  return { created, shortages, totalCombos, assignmentIds };
}

// ─── Correction du combo — autorisée TANT QU'AUCUN LIEN DE PUBLICATION ────────
// Mirroir serveur de lib/script-combo-edit.canEditScriptCombo (règle A6) : le
// seul verrou est la publication (representativePostedAt(a) !== null = au moins
// une cible publiée). Pas de verrou de statut ni de quota d'éditions — on corrige
// autant que nécessaire avant la mise en ligne. Une fois publié, le texte est
// figé sur la plateforme → interdit (sinon décalage avec la réalité).
// "notif" : la brique optionnelle HORS combo — la changer ne touche ni au texte
// monté, ni au comboKey (cf convex/scriptNotif).
const SLOT = v.union(
  v.literal("hook"),
  v.literal("flux"),
  v.literal("cta"),
  v.literal("notif"),
);

/** Garde partagé : refuse l'édition si un lien de publication existe déjà. */
function assertScriptEditable(a: Doc<"assignments">): void {
  if (representativePostedAt(a) !== null) {
    throw err(ERR.SCRIPT_LOCKED_PUBLISHED, "Le script ne peut plus être modifié : le post est déjà publié.");
  }
}

/**
 * Remplace UNE brique (hook | flux | cta) du combo d'un assignment de script,
 * TANT QUE le post n'est pas publié (assertScriptEditable). Re-fige assembledScript
 * + comboKey via le MÊME chemin que l'assignation (assembleNoLabels → rendu
 * créateur labels:false). pricingSnapshot INCHANGÉ. Corrigeable plusieurs fois.
 *
 * Sécurité analytics : l'édition est bloquée dès qu'un lien de publication existe
 * → AUCUNE donnée de perf/publication rattachée n'est jamais altérée (la
 * publication matérialise la perf ; avant, re-figer est sans conséquence).
 */
/**
 * SCÉNARIO de la conversation d'une vidéo (hors combo, cf
 * convex/scriptConversation) — l'ajouter (vidéo assignée avant que la campagne
 * ait la conversation), le changer, ou le retirer (`null`), TANT QUE le post
 * n'est pas publié : une vidéo en ligne a été tournée avec le sien, et ses vues
 * lui sont comptées. Un scénario ARCHIVÉ ne se donne plus. Ni le texte, ni la
 * clé de combo, ni la paie ne bougent.
 */
export const setAssignmentScenario = permissionMutation("scripts.manage")({
  args: {
    id: v.id("assignments"),
    scenarioId: v.union(v.id("scenarios"), v.null()),
  },
  handler: async (ctx, args) => {
    const a = await ctx.db.get(args.id);
    if (!a || a.projectId !== ctx.projectId) {
      throw err(ERR.ASSIGNMENT_NOT_FOUND, "Assignment introuvable.");
    }
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, a.creatorId);
    if (!a.scriptCombo) {
      throw err(ERR.ASSIGNMENT_NOT_SCRIPT, "Cet assignment n'est pas un script.");
    }
    assertScriptEditable(a);
    if (args.scenarioId !== null) {
      const scenario = await requireScenarioDuProjet(ctx, ctx.projectId, args.scenarioId);
      if (scenario.statut === "archive") {
        throw err(ERR.SCENARIO_ARCHIVED, "Ce scénario est archivé : remets-le en « Actif » pour le donner.", { code: scenario.code });
      }
    }
    // Un script qui cite la conv ({duree}, {lui}…) suit le nouveau scénario :
    // son texte est remonté depuis les briques et rempli avec la nouvelle
    // fiche. Sans scénario (ou sans fiche), il ne peut plus être rempli : refus.
    const combo = a.scriptCombo;
    const [hook, flux, cta] = await Promise.all([
      ctx.db.get(combo.hookBrickId),
      ctx.db.get(combo.fluxBrickId),
      ctx.db.get(combo.ctaBrickId),
    ]);
    if (hook && flux && cta && [hook, flux, cta].some((b) => textesDeBrique(b).some(utiliseVariables))) {
      const valeurs = await valeursDuScenario(ctx, args.scenarioId);
      exigerFichePour([hook, flux, cta], valeurs);
      const avant = (await comboAvecTexte(ctx, a))!;
      await ecrireCombo(ctx, a, {
        ...avant,
        assembledScript: remplirVariables(
          assembleNoLabels({ hook: hook.content, flux: flux.content, cta: cta.content }),
          valeurs,
        ),
      });
    }
    await ctx.db.patch(a._id, { scenarioId: args.scenarioId ?? undefined });
    return { ok: true };
  },
});

export const editScriptCombo = permissionMutation("scripts.manage")({
  args: {
    id: v.id("assignments"),
    slot: SLOT,
    newBrickId: v.id("scriptBricks"),
  },
  handler: async (ctx, args) => {
    const a = await ctx.db.get(args.id);
    if (!a || a.projectId !== ctx.projectId) {
      throw err(ERR.ASSIGNMENT_NOT_FOUND, "Assignment introuvable.");
    }
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, a.creatorId);
    const combo = a.scriptCombo;
    if (!combo) {
      throw err(ERR.ASSIGNMENT_NOT_SCRIPT, "Cet assignment n'est pas un script.");
    }
    assertScriptEditable(a);
    // Nouvelle brique : même projet + même campagne + bon kind + active.
    const newBrick = await ctx.db.get(args.newBrickId);
    if (
      !newBrick ||
      newBrick.projectId !== ctx.projectId ||
      newBrick.campaignId !== combo.campaignId
    ) {
      throw err(ERR.BRICK_NOT_IN_CAMPAIGN, "Brique introuvable dans la campagne.");
    }
    if (newBrick.kind !== args.slot) {
      throw err(ERR.BRICK_WRONG_SLOT, `La brique doit être de type « ${args.slot} ».`, { slot: args.slot });
    }
    if (!newBrick.active) {
      throw err(ERR.BRICK_DISABLED, "La brique choisie est désactivée.");
    }

    // NOTIF — hors combo : on remplace la notif figée, et rien d'autre. Ni
    // texte monté, ni comboKey, donc pas de cooldown à revérifier.
    if (args.slot === "notif") {
      const notifText = newBrick.content.trim();
      if (notifText.length === 0) {
        throw err(ERR.BRICK_TEXT_REQUIRED, "Le texte de la brique est requis.");
      }
      await ecrireCombo(ctx, a, {
        ...combo,
        notifBrickId: newBrick._id,
        notifText,
        editedOnce: true,
      });
      return { ok: true, comboKey: a.comboKey ?? null };
    }

    const hookBrickId =
      args.slot === "hook" ? newBrick._id : combo.hookBrickId;
    const fluxBrickId =
      args.slot === "flux" ? newBrick._id : combo.fluxBrickId;
    const ctaBrickId = args.slot === "cta" ? newBrick._id : combo.ctaBrickId;

    const [hook, flux, cta] = await Promise.all([
      ctx.db.get(hookBrickId),
      ctx.db.get(fluxBrickId),
      ctx.db.get(ctaBrickId),
    ]);
    if (!hook || !flux || !cta) {
      throw err(ERR.COMBO_BRICK_NOT_FOUND, "Brique du combo introuvable.");
    }
    // Rempli avec la fiche du scénario de la mission (cf convex/scenarioFiche).
    const valeurs = await valeursDuScenario(ctx, a.scenarioId);
    exigerFichePour([hook, flux, cta], valeurs);
    const assembledScript = remplirVariables(
      assembleNoLabels({
        hook: hook.content,
        flux: flux.content,
        cta: cta.content,
      }),
      valeurs,
    );
    const comboKey = comboKeyOf({ hookBrickId, fluxBrickId, ctaBrickId });

    // Cooldown PROJET à la date de publication de CETTE assignation (son
    // ancre : prévue, sinon réelle). Un script qu'elle a déjà fait reste
    // permis (scripts réutilisables, 11/11/2026).
    await assertComboOutOfCooldown(ctx, {
      comboKey,
      excludeAssignmentId: a._id,
      targetAt: cooldownAnchorOf(a),
      projectId: ctx.projectId,
    });

    // Combo RE-FIGÉ (3 kinds, sans corpsBrickId legacy). editedOnce = simple
    // TRACEUR « corrigé au moins une fois » — PLUS un verrou (on corrige autant
    // que nécessaire avant publication ; le seul verrou est representativePostedAt).
    await ecrireCombo(
      ctx,
      a,
      {
        campaignId: combo.campaignId,
        hookBrickId,
        fluxBrickId,
        ctaBrickId,
        assembledScript,
        editedOnce: true,
        // La notif ne dépend pas de la brique changée : elle reste.
        ...notifFieldsOf(combo),
      },
      // pricingSnapshot, rateSnapshot, status… : STRICTEMENT inchangés.
      { comboKey },
    );
    return { ok: true, comboKey };
  },
});

const MAX_BRICK_TEXT = 2000;

/**
 * Édite le TEXTE d'UNE brique (hook | flux | cta) sur un assignment : FORKE une
 * NOUVELLE brique en bibliothèque (même kind, texte modifié, active,
 * même campagne) et l'applique au combo. La brique d'origine reste INTACTE.
 *
 * MÊME garde que editScriptCombo : autorisé TANT QUE le post n'est pas publié
 * (assertScriptEditable), corrigeable plusieurs fois. Re-fige assembledScript +
 * comboKey (assembleNoLabels → rendu créateur labels:false). pricingSnapshot
 * INCHANGÉ. La brique forkée démarre vierge côté analytics (nouvelle brique).
 */
export const editScriptBrickText = permissionMutation("scripts.manage")({
  args: {
    id: v.id("assignments"),
    slot: SLOT,
    newText: v.string(),
  },
  handler: async (ctx, args) => {
    const a = await ctx.db.get(args.id);
    if (!a || a.projectId !== ctx.projectId) {
      throw err(ERR.ASSIGNMENT_NOT_FOUND, "Assignment introuvable.");
    }
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, a.creatorId);
    const combo = a.scriptCombo;
    if (!combo) {
      throw err(ERR.ASSIGNMENT_NOT_SCRIPT, "Cet assignment n'est pas un script.");
    }
    assertScriptEditable(a);
    const text = args.newText.trim();
    if (text.length === 0) {
      throw err(ERR.BRICK_TEXT_REQUIRED, "Le texte de la brique est requis.");
    }
    if (text.length > MAX_BRICK_TEXT) {
      throw err(ERR.BRICK_TEXT_TOO_LONG, `Texte trop long (max ${MAX_BRICK_TEXT} caractères).`, { p1: MAX_BRICK_TEXT });
    }

    // Brique d'origine du slot → on en HÉRITE le kind (jamais écrasée).
    const currentId =
      args.slot === "hook"
        ? combo.hookBrickId
        : args.slot === "flux"
          ? combo.fluxBrickId
          : args.slot === "cta"
            ? combo.ctaBrickId
            : combo.notifBrickId;
    if (currentId === undefined) {
      throw err(ERR.NOTIF_MISSING, "Cette vidéo n'a pas de notif à modifier.");
    }
    const orig = await ctx.db.get(currentId);
    if (!orig) {
      throw err(ERR.SOURCE_BRICK_NOT_FOUND, "Brique d'origine introuvable.");
    }

    // FORK : nouvelle brique en bibliothèque (même kind, texte modifié). La
    // CONSIGNE suit le texte : elle décrit ce que la créatrice doit faire de ce
    // bloc, pas la version du texte — la perdre à chaque correction de coquille
    // viderait silencieusement les fiches.
    const forkedId = await ctx.db.insert("scriptBricks", {
      projectId: ctx.projectId,
      campaignId: combo.campaignId,
      kind: orig.kind,
      label: `${orig.label} (variante)`,
      content: text,
      instruction: orig.instruction,
      // HOOK LIBRE — suit le texte comme la consigne : corriger une coquille de
      // l'exemple ne doit pas refaire du hook une phrase imposée.
      libre: orig.libre,
      direction: orig.direction,
      autresExemples: orig.autresExemples,
      active: true,
      createdAt: Date.now(),
    });

    // NOTIF — hors combo : la variante remplace la notif figée, le texte monté
    // et le comboKey ne bougent pas.
    if (args.slot === "notif") {
      await ecrireCombo(ctx, a, {
        ...combo,
        notifBrickId: forkedId,
        notifText: text,
        editedOnce: true,
      });
      return { ok: true, forkedBrickId: forkedId, comboKey: a.comboKey ?? null };
    }

    const hookBrickId = args.slot === "hook" ? forkedId : combo.hookBrickId;
    const fluxBrickId = args.slot === "flux" ? forkedId : combo.fluxBrickId;
    const ctaBrickId = args.slot === "cta" ? forkedId : combo.ctaBrickId;

    const [hook, flux, cta] = await Promise.all([
      ctx.db.get(hookBrickId),
      ctx.db.get(fluxBrickId),
      ctx.db.get(ctaBrickId),
    ]);
    if (!hook || !flux || !cta) {
      throw err(ERR.COMBO_BRICK_NOT_FOUND, "Brique du combo introuvable.");
    }
    // Rempli avec la fiche du scénario de la mission (cf convex/scenarioFiche).
    const valeurs = await valeursDuScenario(ctx, a.scenarioId);
    exigerFichePour([hook, flux, cta], valeurs);
    const assembledScript = remplirVariables(
      assembleNoLabels({
        hook: hook.content,
        flux: flux.content,
        cta: cta.content,
      }),
      valeurs,
    );
    // Le fork crée une brique NEUVE (brickId inédit) → comboKey forcément
    // inédit → rien d'autre ne le porte, ni ailleurs dans la fenêtre du délai
    // projet. Pas de garde nécessaire ici (cf #53).
    const comboKey = comboKeyOf({ hookBrickId, fluxBrickId, ctaBrickId });

    await ecrireCombo(
      ctx,
      a,
      {
        campaignId: combo.campaignId,
        hookBrickId,
        fluxBrickId,
        ctaBrickId,
        assembledScript,
        editedOnce: true, // TRACEUR « corrigé au moins une fois » (plus un verrou)
        ...notifFieldsOf(combo),
      },
      // pricingSnapshot, rateSnapshot, status… : STRICTEMENT inchangés.
      { comboKey },
    );
    return { ok: true, forkedBrickId: forkedId, comboKey };
  },
});

// ─── Rattrapages : vidéos déjà assignées de la campagne ──────────────────────

/**
 * Vidéo de la campagne qu'un RATTRAPAGE peut encore toucher :
 *  - PAS ENCORE PUBLIÉE — une vidéo en ligne a été tournée sans ce qu'on lui
 *    ajouterait (une notif compterait des vues pour une notif qu'on n'y voit
 *    pas ; une vidéo exemple arriverait après le tournage) ;
 *  - ni refusée ni abandonnée (jamais publiée, rien à tourner) ;
 *  - dans le PÉRIMÈTRE de l'appelant (une manageuse ne rattrape que ses
 *    créatrices).
 * Le critère propre à chaque rattrapage (sans notif, vidéo exemple manquante)
 * s'ajoute par-dessus.
 */
function isBackfillable(
  a: Doc<"assignments">,
  campaignId: Id<"scriptCampaigns">,
  scope: Awaited<ReturnType<typeof creatorScopeFor>>,
): boolean {
  return (
    a.scriptCombo?.campaignId === campaignId &&
    !COMBO_FREEING_STATUSES.has(a.status) &&
    representativePostedAt(a) === null &&
    isInCreatorScope(scope, a.creatorId)
  );
}

/**
 * Vidéos de la campagne qui peuvent RECEVOIR une notif après coup : sans notif
 * (assignées avant que la campagne ait les siennes), et rattrapables (cf
 * isBackfillable). Triées par date de post prévue, sinon d'échéance : la
 * rotation sert les vidéos dans l'ordre où elles seront tournées.
 */
async function notifBackfillTargets(
  ctx: QueryCtx,
  input: {
    campaignId: Id<"scriptCampaigns">;
    projectId: Id<"projects">;
    userId: Id<"users">;
  },
): Promise<{ targets: Doc<"assignments">[]; all: Doc<"assignments">[] }> {
  const all = await projectAssignmentsForCooldown(ctx, input.projectId);
  const scope = await creatorScopeFor(ctx, input.userId, input.projectId);
  const targets = all
    .filter(
      (a) =>
        isBackfillable(a, input.campaignId, scope) &&
        a.scriptCombo?.notifBrickId === undefined,
    )
    .sort((x, y) => (x.postDate ?? x.dueDate) - (y.postDate ?? y.dueDate));
  return { targets, all };
}

/**
 * Vidéos de la campagne, rattrapables (cf isBackfillable), auxquelles il MANQUE
 * au moins une des vidéos exemples de la campagne (comparées par URL) :
 * assignées avant qu'elle en ait, ou avant qu'on en ajoute une.
 */
async function modelVideosBackfillTargets(
  ctx: QueryCtx,
  input: { campaign: Doc<"scriptCampaigns">; userId: Id<"users"> },
): Promise<Doc<"assignments">[]> {
  const extra = input.campaign.modelVideos ?? [];
  if (extra.length === 0) return [];
  const projectId = input.campaign.projectId;
  const all = await projectAssignmentsForCooldown(ctx, projectId);
  const scope = await creatorScopeFor(ctx, input.userId, projectId);
  return all.filter((a) => {
    if (!isBackfillable(a, input.campaign._id, scope)) return false;
    const urls = new Set((a.modelVideos ?? []).map((mv) => mv.url));
    return extra.some((mv) => !urls.has(mv.url));
  });
}

/** Combien de vidéos déjà assignées le rattrapage des vidéos exemples toucherait. */
export const modelVideosBackfillCount = permissionQuery("scripts.manage")({
  args: { campaignId: v.id("scriptCampaigns") },
  handler: async (ctx, { campaignId }): Promise<number> => {
    const campaign = await requireCampaign(ctx, campaignId, ctx.projectId);
    const targets = await modelVideosBackfillTargets(ctx, {
      campaign,
      userId: ctx.userId,
    });
    return targets.length;
  },
});

/**
 * Joint les vidéos exemples de la campagne aux vidéos déjà assignées qui ne les
 * ont pas toutes (cf modelVideosBackfillTargets) : seules les URL manquantes
 * sont ajoutées, celles jointes à la main restent. Ne touche ni au script, ni
 * aux dates, ni à la paie. Idempotent — une vidéo complète n'est plus une cible.
 * `full` : vidéos laissées telles quelles parce que le plafond de vidéos modèles
 * serait dépassé (jamais tronqué en silence).
 */
export const backfillCampaignModelVideos = permissionMutation("scripts.manage")({
  args: { campaignId: v.id("scriptCampaigns") },
  handler: async (
    ctx,
    { campaignId },
  ): Promise<{ updated: number; full: number }> => {
    const campaign = await requireCampaign(ctx, campaignId, ctx.projectId);
    const targets = await modelVideosBackfillTargets(ctx, {
      campaign,
      userId: ctx.userId,
    });
    let updated = 0;
    let full = 0;
    for (const a of targets) {
      const merged = mergeModelVideosServer(
        a.modelVideos ?? [],
        campaign.modelVideos ?? [],
      );
      if (merged === null) {
        full++;
        continue;
      }
      if (merged.added === 0) continue;
      await ctx.db.patch(a._id, { modelVideos: merged.next });
      updated++;
    }
    return { updated, full };
  },
});

/** Une vidéo proposée au rattrapage, telle que l'admin la reconnaît. */
export interface NotifBackfillCandidate {
  assignmentId: Id<"assignments">;
  creatorName: string;
  /** Début du script FIGÉ (l'accroche) : c'est ce qui distingue deux vidéos. */
  hook: string;
  accounts: { platform: string; handle: string | null }[];
  postDate: number | null;
  status: Doc<"assignments">["status"];
}

/**
 * Les vidéos que le rattrapage toucherait (cf notifBackfillTargets), dans
 * l'ordre où il les servirait — la fenêtre de confirmation les liste, et
 * l'admin décoche celles à laisser sans notif.
 */
export const notifBackfillCandidates = permissionQuery("scripts.manage")({
  args: { campaignId: v.id("scriptCampaigns") },
  handler: async (ctx, { campaignId }): Promise<NotifBackfillCandidate[]> => {
    await requireCampaign(ctx, campaignId, ctx.projectId);
    const { targets } = await notifBackfillTargets(ctx, {
      campaignId,
      projectId: ctx.projectId,
      userId: ctx.userId,
    });
    const names = new Map<string, string>();
    const handles = new Map<string, string | null>();
    for (const a of targets) {
      if (!names.has(a.creatorId)) {
        names.set(a.creatorId, (await ctx.db.get(a.creatorId))?.name ?? "—");
      }
      for (const t of a.targets ?? []) {
        if (t.accountId && !handles.has(t.accountId)) {
          handles.set(t.accountId, (await ctx.db.get(t.accountId))?.handle ?? null);
        }
      }
    }
    const textes = new Map<string, string>();
    for (const a of targets) {
      textes.set(a._id, (await texteDuCombo(ctx, a)) ?? "");
    }
    return targets.map((a) => ({
      assignmentId: a._id,
      creatorName: names.get(a.creatorId) ?? "—",
      hook: (textes.get(a._id)!.split("\n\n")[0] ?? "").trim(),
      accounts: (a.targets ?? []).map((t) => ({
        platform: t.platform,
        handle: t.accountId ? (handles.get(t.accountId) ?? null) : null,
      })),
      postDate: a.postDate ?? null,
      status: a.status,
    }));
  },
});

/**
 * Donne une notif à chaque vidéo déjà assignée qui n'en a pas (cf
 * notifBackfillTargets), avec la MÊME rotation qu'à l'assignation
 * (convex/scriptNotif.notifsForBackfill). Ne touche ni au texte monté, ni au
 * comboKey, ni à la paie : seule la notif figée est posée. Idempotent — une
 * vidéo qui a sa notif n'est plus une cible.
 */
export const backfillNotifs = permissionMutation("scripts.manage")({
  args: {
    campaignId: v.id("scriptCampaigns"),
    // Les vidéos COCHÉES dans la fenêtre de confirmation. Absent = toutes les
    // cibles. Un id qui n'est pas (ou plus) une cible est ignoré : la liste
    // affichée a pu vieillir, les règles d'éligibilité restent celles du serveur.
    assignmentIds: v.optional(v.array(v.id("assignments"))),
  },
  handler: async (
    ctx,
    { campaignId, assignmentIds },
  ): Promise<{ added: number }> => {
    await requireCampaign(ctx, campaignId, ctx.projectId);
    const eligible = await notifBackfillTargets(ctx, {
      campaignId,
      projectId: ctx.projectId,
      userId: ctx.userId,
    });
    const chosen = assignmentIds ? new Set<string>(assignmentIds) : null;
    const targets = chosen
      ? eligible.targets.filter((a) => chosen.has(a._id))
      : eligible.targets;
    const all = eligible.all;
    if (targets.length === 0) return { added: 0 };
    const bricks = await ctx.db
      .query("scriptBricks")
      .withIndex("by_campaign", (q) => q.eq("campaignId", campaignId))
      .collect();
    const notifs = drawableNotifs(bricks);
    if (notifs.length === 0) {
      throw err(
        ERR.NO_ACTIVE_NOTIF,
        "Notif activée sur cette campagne, mais aucune notif active : ajoutes-en une, ou désactive la notif.",
      );
    }
    const picks = notifsForBackfill(notifs, targets, all, {
      campaignId,
      freeingStatuses: COMBO_FREEING_STATUSES,
    });
    for (const { row, notif } of picks) {
      await ecrireCombo(ctx, row, {
        ...row.scriptCombo!,
        notifBrickId: notif._id,
        notifText: notif.content.trim(),
      });
    }
    return { added: picks.length };
  },
});

// ─── Cleanup e2e (gated E2E_SECRET) ──────────────────────────────────────────

/**
 * SEED — campagne « RepackIt — Bulk Testing » pré-remplie (contenu réel
 * verbatim, cf convex/scriptSeedData.ts généré). internalMutation runnable via
 * `npx convex run scripts:seedRepackitScriptCampaign` (dev ET --prod).
 *
 * IDEMPOTENCE STRICTE : si une campagne du même nom existe déjà sur le projet
 * `repackit`, ne crée RIEN (ni campagne ni bricks). Relançable sans doublon.
 */
export const seedRepackitScriptCampaign = internalMutation({
  args: {},
  handler: async (ctx) => {
    const project = await ctx.db
      .query("projects")
      .withIndex("by_slug", (q) => q.eq("slug", "repackit"))
      .first();
    if (!project) {
      throw new Error("Projet de slug 'repackit' introuvable sur ce déploiement.");
    }
    const projectId = project._id;

    const existing = (
      await ctx.db
        .query("scriptCampaigns")
        .withIndex("by_project", (q) => q.eq("projectId", projectId))
        .collect()
    ).find((c) => c.name === CAMPAIGN_NAME);
    if (existing) {
      return {
        created: false,
        reason: "déjà seedée",
        campaignId: existing._id,
        bricks: 0,
      };
    }

    const now = Date.now();
    const campaignId = await ctx.db.insert("scriptCampaigns", {
      projectId,
      name: CAMPAIGN_NAME,
      demoBlock: DEMO_BLOCK,
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    let bricks = 0;
    for (const b of SEED_BRICKS) {
      await ctx.db.insert("scriptBricks", {
        projectId,
        campaignId,
        kind: b.kind,
        label: b.label,
        content: b.content,
        active: b.active,
        createdAt: now,
      });
      bricks++;
    }
    return { created: true, campaignId, bricks };
  },
});

/**
 * REFONTE 3 briques — migration data : reclasse TOUTES les briques kind="corps"
 * en kind="hook" (l'audit confirme que les corps sont des hooks). PATCH
 * uniquement (même _id), JAMAIS de delete → 0 perte d'historique. Les combos
 * figés (assignments.scriptCombo.assembledScript) sont du TEXTE autonome : ils
 * ne bougent pas. Les publications.scriptCombo.corpsBrickId historiques pointent
 * toujours vers la brique (désormais un hook) — leur _id ne change pas.
 *
 * IDEMPOTENTE : relançable sans effet (no-op s'il ne reste aucun corps). Tourne
 * sur TOUS les projets (internalMutation, pas de ctx.projectId). À lancer après
 * le deploy du code 3-kinds (même PR) :
 *   npx convex run scripts:migrateCorpsToHooks --prod
 */
export const migrateCorpsToHooks = internalMutation({
  args: {},
  handler: async (ctx) => {
    const all = await ctx.db.query("scriptBricks").collect();
    let migrated = 0;
    for (const b of all) {
      if (b.kind !== "corps") continue;
      await ctx.db.patch(b._id, { kind: "hook" });
      migrated++;
    }
    return { migrated };
  },
});

/**
 * RETRAIT de la taxonomie de hook (`tier` + `angleFamily`) : efface les DEUX
 * champs de TOUTES les briques. Plus rien ne les écrit ni ne les lit — mais un
 * `convex deploy` refuse tout document portant un champ absent du schéma, donc
 * cette migration doit passer AVANT la PR de resserrage qui retire les deux
 * lignes de `convex/schema.ts`.
 *
 * PATCH du seul couple de champs (même _id) → n'altère AUCUN assembledScript
 * figé, combo, assignment ni publication : le texte des briques, leur kind et
 * leur mode ne bougent pas.
 *
 * IDEMPOTENTE : relançable sans effet (no-op quand plus aucune brique n'en
 * porte). Tourne sur TOUS les projets (internalMutation, pas de ctx.projectId).
 * À lancer APRÈS le deploy de cette PR :
 *   ./scripts/convex-prod.sh run scripts:stripBrickTaxonomy
 */
async function stripTaxonomy(ctx: MutationCtx): Promise<{ migrated: number }> {
  const all = await ctx.db.query("scriptBricks").collect();
  let migrated = 0;
  for (const b of all) {
    if (b.tier === undefined && b.angleFamily === undefined) continue;
    await ctx.db.patch(b._id, { tier: undefined, angleFamily: undefined });
    migrated++;
  }
  return { migrated };
}

export const stripBrickTaxonomy = internalMutation({
  args: {},
  handler: (ctx) => stripTaxonomy(ctx),
});

/** Variante e2e (gated E2E_SECRET) pour prouver la migration en test. */
export const e2eStripBrickTaxonomy = e2eMutation({
  args: {},
  handler: (ctx) => stripTaxonomy(ctx),
});

/** Supprime les campagnes de test ([E2E_TEST]) + leurs bricks (cascade). */
export const cleanupTestScripts = e2eMutation({
  args: {},
  handler: async (ctx) => {
    const campaigns = await ctx.db.query("scriptCampaigns").collect();
    let deleted = 0;
    for (const c of campaigns) {
      if (!c.name.startsWith("[E2E_TEST]")) continue;
      const bricks = await ctx.db
        .query("scriptBricks")
        .withIndex("by_campaign", (q) => q.eq("campaignId", c._id))
        .collect();
      for (const b of bricks) await ctx.db.delete(b._id);
      await ctx.db.delete(c._id);
      deleted++;
    }
    return { deleted };
  },
});

// ─── PR 4 — ASSIGNER UN SCRIPT À UN RUSH ─────────────────────────────────────

/**
 * Monte un script sur un RUSH déposé par un talent, et crée le clip à produire.
 *
 * ⚠️ `assignScriptCampaign` n'est PAS modifiée : elle fait autre chose (elle tire
 * N combos pour un créateur et ses cibles). Celle-ci part d'UN rush et crée UNE
 * assignation. Tout ce qui pouvait être réutilisé l'est — `validateTargets`,
 * `resolveManagedTargets`, `validateImposedCombo`, le tirage least-used — et rien
 * du chemin partenaire n'est touché.
 *
 * QUI EST PAYÉ (D1) : `creatorId` = LE CLIPPEUR, dérivé de `talent.clipperId`. Il
 * possède les comptes cibles et c'est lui qui publie ; c'est le `creatorId`
 * naturel au sens du code existant (`validateTargets` exige que chaque cible lui
 * appartienne). Le talent reste relié par le rush, pas par l'assignation.
 *
 * ⚠️ INVARIANT D'ARGENT — AUCUN `pricingSnapshot`, JAMAIS. C'est le chemin du
 * DOUBLE PAIEMENT : `computeLivePricingBreakdown` ramasse tout assignment qui en
 * porte un et lui applique fixe + CPM, alors que le clippeur est payé un montant
 * FIXE PAR CLIP (chantier pricing, champ `clipRateSnapshot` DISJOINT). Une spec
 * e2e échoue si cette ligne réapparaît, et elle a été vue rouge.
 *
 * GARDE D7 : les rushes sont muets, donc seules les briques `hook`/`flux` en
 * « afficher » entrent dans le tirage (cf convex/rushScriptEligibility.ts). Le
 * filtrage précède le tirage pour que l'erreur nomme la brique fautive.
 */
export const assignScriptToRush = permissionMutation("assignments.manage")({
  args: {
    rushId: v.id("rushes"),
    campaignId: v.id("scriptCampaigns"),
    targets: v.array(targetInputValidator),
    dueDate: v.number(),
    overlayText: v.optional(v.string()),
    // Consigne de montage libre, propre à ce clip (champ partagé avec le flux
    // partenaire, déjà classé dans les deux allowlists).
    instructions: v.optional(v.string()),
    // Combinaison imposée (même sémantique que l'assignation de campagne) : les
    // 3 briques viennent de l'admin au lieu du tirage. Reste soumise à D7.
    imposedCombo: v.optional(
      v.object({
        hookBrickId: v.id("scriptBricks"),
        fluxBrickId: v.id("scriptBricks"),
        ctaBrickId: v.id("scriptBricks"),
      }),
    ),
  },
  handler: async (
    ctx,
    args,
  ): Promise<{ assignmentId: Id<"assignments"> }> => {
    const rush = await ctx.db.get(args.rushId);
    if (!rush || rush.projectId !== ctx.projectId) {
      throw err(ERR.RUSH_NOT_IN_PROJECT, "Rush introuvable dans ce projet.");
    }
    // Machine à états : un rush déjà retenu, publié, refusé ou expiré ne repart
    // pas (cf convex/rushStatus.ts — les états terminaux ont vu leur binaire purgé).
    if (!canTransition(rush.status, "assigned")) {
      throw err(ERR.RUSH_NOT_ASSIGNABLE, "Ce rush n'est plus assignable (déjà retenu, publié, refusé ou expiré).");
    }

    const talent = await ctx.db.get(rush.talentId);
    if (!talent || talent.projectId !== ctx.projectId) {
      throw err(ERR.TALENT_NOT_IN_PROJECT, "Talent introuvable dans ce projet.");
    }
    // Appariement requis — message qui NOMME le geste manquant plutôt qu'un code.
    if (!talent.clipperId) {
      throw err(ERR.TALENT_NOT_PAIRED, `${talent.name} n'est apparié à aucun clippeur : rattache-lui un clippeur depuis sa fiche avant d'assigner un script.`, { name: talent.name });
    }
    const clipper = await ctx.db.get(talent.clipperId);
    if (!clipper || clipper.projectId !== ctx.projectId) {
      throw err(ERR.CLIPPER_NOT_IN_PROJECT, "Clippeur introuvable dans ce projet.");
    }
    // L'assignation créée appartient au CLIPPEUR : c'est lui qui doit être dans
    // le périmètre, quel que soit le manager qui suit le talent.
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, clipper._id);
    if (resolveCreatorKind(clipper.kind) !== "clipper") {
      throw err(ERR.CLIPPER_NO_LONGER, `${clipper.name} n'est plus un clippeur : refais l'appariement de ${talent.name}.`, { name: clipper.name, name2: talent.name });
    }
    if (
      clipper.userId === undefined ||
      (clipper.status !== "active" && clipper.status !== "onboarding")
    ) {
      throw err(ERR.CLIPPER_NOT_ASSIGNABLE, `Clippeur non assignable (${clipper.name} : non onboardé ou inactif).`, { name: clipper.name });
    }

    const campaign = await requireCampaign(ctx, args.campaignId, ctx.projectId);
    if (campaign.status === "archived") {
      throw err(ERR.CAMPAIGN_ARCHIVED, "Campagne archivée : réactive-la pour l'assigner.");
    }
    if (args.targets.length === 0) {
      throw err(ERR.PUBLISH_ACCOUNT_REQUIRED, "Choisis au moins un compte de publication.");
    }
    // Cibles : mêmes gardes que le flux partenaire (appartenance au clippeur,
    // disponibilité du compte, homogénéité géré/non géré).
    await validateTargets(ctx, ctx.projectId, talent.clipperId, args.targets);
    const { managed } = await resolveManagedTargets(
      ctx,
      ctx.projectId,
      talent.clipperId,
      args.targets,
    );

    const allBricks = await ctx.db
      .query("scriptBricks")
      .withIndex("by_campaign", (q) => q.eq("campaignId", args.campaignId))
      .collect();

    let combo: ServerCombo;
    if (args.imposedCombo) {
      // Validé d'abord contre TOUTES les briques : sinon une brique refusée par
      // D7 remonterait « introuvable (supprimée ?) », message faux et déroutant.
      combo = validateImposedCombo(
        allBricks,
        args.imposedCombo,
        args.campaignId,
      );
      const chosen = [
        args.imposedCombo.hookBrickId,
        args.imposedCombo.fluxBrickId,
      ];
      for (const id of chosen) {
        const b = allBricks.find((x) => x._id === id);
        if (b && !isBrickRushEligible(b)) {
          throw err(
            ERR.BRICK_NOT_RUSH_ELIGIBLE,
            describeIneligibleBrick(b),
            rushBrickRefusalParams(b),
          );
        }
      }
    } else {
      // D7 : filtrage AVANT le tirage (un rush est muet — seul ce qui s'affiche
      // est assignable), comme dans le chemin partenaire.
      const eligible = eligibleBricksForRush(allBricks);
      const combos = generateCombosServer(eligible);
      if (combos.length === 0) {
        // Message qui NOMME les briques à corriger — « aucun combo disponible »
        // tout court laisse l'admin sans geste possible.
        const refuses = allBricks.filter(
          (b) => isGuardedKind(b.kind) && !isBrickRushEligible(b),
        );
        const params = noEligibleComboParams(refuses);
        throw err(
          params.empty ? ERR.NO_ACTIVE_HOOK_OR_BODY : ERR.NO_ELIGIBLE_COMBO,
          describeNoEligibleCombo(refuses),
          params.empty
            ? undefined
            : {
                kindKey: params.kindKey,
                causeKey: params.causeKey,
                extract: params.extract,
                more: params.more,
              },
        );
      }
      // Même préférence que les partenaires (créatrice, plateforme) : un script
      // jamais fait sur ces comptes d'abord, sinon le moins récemment fait
      // (scripts réutilisables, 11/11/2026). L'amendement B1 (clé par compte
      // pour les clippeurs) reste hors périmètre.
      const existing = await ctx.db
        .query("assignments")
        .withIndex("by_creator", (q) => q.eq("creatorId", talent.clipperId!))
        .collect();
      const derniers = derniersPassagesDe(
        existing,
        talent.clipperId,
        args.targets.map((t) => t.platform),
      );
      const [tire] = tirerPourDates({
        combos,
        cleDe: comboKeyOf,
        equilibre: (cs, exclus) => pickCombosServer(cs, exclus, 1)[0] ?? null,
        derniers,
        // Ce chemin n'a jamais appliqué le délai du projet : un rush n'a pas de
        // date de publication visée.
        bloquesLe: () => new Set<string>(),
        delaiMs: 0,
        dates: undefined,
        count: 1,
      });
      // Rien n'est interdit ici : le tirage rend toujours un script tant que
      // la campagne en a un (vérifié juste au-dessus).
      combo = tire ?? combos[0];
    }

    // Notif : même règle que l'assignation de campagne (tirée hors combo).
    const [notif] = await notifsForNewVideos(ctx, {
      campaign,
      bricks: allBricks,
      creatorId: talent.clipperId,
      count: 1,
    });

    const now = Date.now();
    const assignmentId = await insererMission(ctx, {
      projectId: ctx.projectId,
      creatorId: talent.clipperId,
      scriptCombo: {
        campaignId: args.campaignId,
        hookBrickId: combo.hookBrickId,
        fluxBrickId: combo.fluxBrickId,
        ctaBrickId: combo.ctaBrickId,
        ...(notif ?? {}),
      },
      comboKey: comboKeyOf(combo),
      ...(args.imposedCombo ? { comboImposed: true } : {}),
      targets: args.targets.map((t) => ({
        platform: t.platform,
        accountId: t.accountId,
      })),
      dueDate: args.dueDate,
      status: managed ? "to_publish" : "todo",
      managedByAdmin: managed ? true : undefined,
      // Placeholder neutre exigé par le schéma. AUCUN pricingSnapshot : cf
      // l'invariant d'argent en tête de cette mutation.
      rateSnapshot: { basePerPost: 0 },
      // TARIF DU CLIP figé ICI, à l'assignation — le moment où le travail est
      // commandé, comme rateSnapshot/pricingSnapshot/assembledScript. Changer le
      // tarif d'un clippeur ne réécrit aucun clip déjà commandé. Absent si aucun
      // tarif n'est réglé : la publication n'accroche alors rien, et l'admin voit
      // un clip sans montant plutôt qu'un montant inventé.
      ...(typeof clipper.clipRate === "number" && clipper.clipRate > 0
        ? { clipRateSnapshot: clipper.clipRate }
        : {}),
      overlayText: normalizeOverlayText(args.overlayText),
      ...(args.instructions?.trim()
        ? { instructions: args.instructions.trim() }
        : {}),
      createdAt: now,
    });
    // Le TEXTE monté, hors du document (cf convex/assignmentScriptText).
    await ecrireTexteDuCombo(
      ctx,
      { _id: assignmentId, projectId: ctx.projectId },
      combo.assembledScript,
    );

    // Rush retenu — le talent lira « Validé », jamais « Assigné » (cf
    // convex/rushStatus.TALENT_STATUS_LABELS).
    await ctx.db.patch(args.rushId, {
      status: "assigned",
      assignedAt: now,
      assignmentId,
    });

    return { assignmentId };
  },
});

// ─── GRADUATION d'un hook (LAB → ouvertures prouvées) ────────────────────────

/**
 * Runs d'un hook = les publications dont le combo porte cette brique en hook.
 * Lecture par index projet puis filtrage en mémoire : Convex n'indexe pas les
 * champs imbriqués, `scriptCombo.hookBrickId` n'est donc pas requêtable — même
 * idiome que scriptAnalytics et trackerData.
 *
 * Métriques LATEST dénormalisées (pas de lecture de snapshots) : c'est ce que
 * l'admin voit au moment où il gradue, donc ce qu'il faut figer dans le journal.
 */
async function hookRunsOf(
  ctx: Parameters<typeof requireCampaign>[0],
  projectId: Id<"projects">,
  brickId: Id<"scriptBricks">,
): Promise<{ vues: number; likes: number; saves: number | null }[]> {
  const pubs = await ctx.db
    .query("publications")
    .withIndex("by_project", (q) => q.eq("projectId", projectId))
    .collect();
  return pubs
    .filter((p) => p.scriptCombo?.hookBrickId === brickId)
    .map((p) => ({
      vues: p.vuesLatest ?? 0,
      likes: p.likesLatest ?? 0,
      // `undefined` (jamais collecté) ≠ 0 (mesuré à zéro) — la règle de
      // graduation refuse un taux non mesuré, elle ne le suppose pas satisfait.
      saves: p.savesLatest ?? null,
    }));
}

/**
 * GRADUER un hook : le copier dans « Format Warmup - Ouvertures prouvées » ET
 * désactiver l'original dans « Format Warmup LAB ». Les DEUX, dans la MÊME
 * mutation — donc dans la même transaction Convex.
 *
 * Séparer les deux écritures laisserait le même TEXTE actif dans deux
 * campagnes, et le cooldown ne le verrait pas : il travaille sur `comboKey`,
 * c'est-à-dire sur des identifiants de briques. Deux briques portant le même
 * hook sont deux clés distinctes — rien ne les empêcherait de sortir le même
 * jour sur deux comptes. Cf convex/graduation.ts.
 *
 * IDEMPOTENTE : si le texte existe déjà dans la campagne cible, on ne duplique
 * pas — on désactive quand même l'original (c'est ce qui rétablit l'invariant)
 * et on le SIGNALE via `outcome: "already-graduated"`.
 *
 * Les scores sont recalculés ICI, côté serveur : un journal d'audit alimenté par
 * des chiffres venus du client n'auditerait rien.
 */
export const graduateHook = permissionMutation("scripts.manage")({
  args: { brickId: v.id("scriptBricks") },
  handler: (ctx, { brickId }) => graduateHookCore(ctx, brickId),
});

/** Cœur de la graduation — le bouton « Graduer » et l'outil MCP `graduer_hook`. */
export async function graduateHookCore(
  ctx: ProjectMutationCtx,
  brickId: Id<"scriptBricks">,
): Promise<{
  outcome: GraduationOutcome;
  targetBrickId: Id<"scriptBricks">;
  targetCampaignName: string;
}> {
  // L'accueil admin lit un pré-calcul : graduer un hook le retire de la
  // liste « à décider », on invalide (cf convex/dashboardCache.ts).
  await invalidateDashboardCache(ctx, ctx.projectId, "decisions");
  const brick = await ctx.db.get(brickId);
  if (!brick || brick.projectId !== ctx.projectId) {
    throw err(ERR.HOOK_NOT_FOUND, "Hook introuvable.");
  }
  if (brick.kind !== "hook") {
    throw err(ERR.ONLY_HOOK_GRADUATES, "Seul un hook peut être gradué.");
  }

  const campaigns = await ctx.db
    .query("scriptCampaigns")
    .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
    .collect();
  const target = campaigns.find((c) =>
    campaignNameMatches(c.name, PROVEN_CAMPAIGN_NAME),
  );
  if (!target) {
    // Message ACTIONNABLE : la campagne cible est identifiée par son nom, son
    // absence est une situation normale sur un projet neuf.
    throw err(ERR.PROVEN_CAMPAIGN_MISSING, `Aucune campagne « ${PROVEN_CAMPAIGN_NAME} » sur ce projet — crée-la d'abord.`, { p1: PROVEN_CAMPAIGN_NAME });
  }
  if (target._id === brick.campaignId) {
    throw err(ERR.HOOK_ALREADY_PROVEN, "Ce hook est déjà dans les ouvertures prouvées.");
  }

  // Idempotence par le TEXTE (la copie a forcément un autre id). Les briques
  // INACTIVES comptent : une graduation annulée à la main ne doit pas
  // permettre d'en recréer une seconde copie.
  const existing = (
    await ctx.db
      .query("scriptBricks")
      .withIndex("by_campaign_kind", (q) =>
        q.eq("campaignId", target._id).eq("kind", "hook"),
      )
      .collect()
  ).find(
    (b) => hookIdentityKey(b.content) === hookIdentityKey(brick.content),
  );

  // Désactivation de l'original — faite dans les DEUX branches : c'est elle
  // qui garantit qu'un seul exemplaire reste actif.
  await ctx.db.patch(brickId, { active: false });

  if (existing) {
    return {
      outcome: "already-graduated",
      targetBrickId: existing._id,
      targetCampaignName: target.name,
    };
  }

  const targetBrickId = await ctx.db.insert("scriptBricks", {
    projectId: ctx.projectId,
    campaignId: target._id,
    kind: "hook",
    label: brick.label,
    content: brick.content,
    mode: brick.mode,
    // La CONSIGNE suit le hook : c'est une propriété du texte, pas de la
    // campagne qui l'héberge. Le mode LIBRE aussi : c'est la direction qu'on a
    // prouvée, pas une formulation.
    instruction: brick.instruction,
    libre: brick.libre,
    direction: brick.direction,
    autresExemples: brick.autresExemples,
    active: true,
    createdAt: Date.now(),
  });

  const runs = await hookRunsOf(ctx, ctx.projectId, brickId);
  const meilleur = bestRun(runs);
  await ctx.db.insert("hookGraduations", {
    projectId: ctx.projectId,
    sourceBrickId: brickId,
    sourceCampaignId: brick.campaignId,
    targetBrickId,
    targetCampaignId: target._id,
    content: brick.content,
    graduatedAt: Date.now(),
    scores: {
      vues: meilleur?.vues ?? 0,
      likes: meilleur?.likes ?? 0,
      saves: meilleur?.saves ?? undefined,
      runs: runs.length,
    },
  });

  return {
    outcome: "graduated",
    targetBrickId,
    targetCampaignName: target.name,
  };
}

/**
 * Ce qu'il faut MONTRER avant de graduer : le texte du hook, ses scores, et vers
 * quelle campagne il part. Query séparée pour que l'écran de confirmation
 * affiche des chiffres relus en base, jamais des chiffres portés par le clic.
 */
export const getGraduationPreview = permissionQuery("scripts.manage")({
  args: { brickId: v.id("scriptBricks") },
  handler: async (ctx, { brickId }) => {
    const brick = await ctx.db.get(brickId);
    if (!brick || brick.projectId !== ctx.projectId) return null;

    const campaigns = await ctx.db
      .query("scriptCampaigns")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    const target = campaigns.find((c) =>
      campaignNameMatches(c.name, PROVEN_CAMPAIGN_NAME),
    );

    const runs = await hookRunsOf(ctx, ctx.projectId, brickId);
    const meilleur = bestRun(runs);
    const dejaPresent =
      target !== undefined &&
      (
        await ctx.db
          .query("scriptBricks")
          .withIndex("by_campaign_kind", (q) =>
            q.eq("campaignId", target._id).eq("kind", "hook"),
          )
          .collect()
      ).some(
        (b) => hookIdentityKey(b.content) === hookIdentityKey(brick.content),
      );

    return {
      content: brick.content,
      targetCampaignName: target?.name ?? null,
      runs: runs.length,
      best: meilleur,
      qualifies: meilleur !== null && qualifiesForGraduation(meilleur),
      alreadyPresent: dejaPresent,
    };
  },
});

// ─── Disponibilité des hooks (affichage) ─────────────────────────────────────

/**
 * USAGES PASSÉS de chaque hook de la campagne — matière première de
 * l'indicateur de disponibilité (convex/hookAvailability.ts).
 *
 * Ne DÉCIDE rien : rend les faits (qui a eu ce hook, sur quelles plateformes, à
 * quelle date d'ancrage, était-ce un combo imposé), la lecture se fait côté
 * client avec le même module pur que les tests. Le tirage et le cooldown
 * restent intacts — ceci n'est qu'une vue.
 *
 * Un comboKey vaut « hook:flux:cta » (ou « hook:corps:flux:cta » en legacy) :
 * le hook est TOUJOURS le premier segment, dans les deux espaces de clés.
 */
export const hookUsagesForCampaign = permissionQuery("scripts.manage")({
  args: { campaignId: v.id("scriptCampaigns") },
  handler: async (ctx, { campaignId }) => {
    await requireCampaign(ctx, campaignId, ctx.projectId);

    const [assignments, creators] = await Promise.all([
      ctx.db
        .query("assignments")
        .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
        .collect(),
      ctx.db
        .query("creators")
        .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
        .collect(),
    ]);
    const nameById = new Map(creators.map((c) => [c._id as string, c.name]));

    const parHook = new Map<
      string,
      {
        creatorId: string;
        creatorName: string;
        platforms: string[];
        anchorAt: number | null;
        comboImposed: boolean;
      }[]
    >();
    for (const a of assignments) {
      if (!a.comboKey) continue;
      const hookBrickId = a.comboKey.split(":")[0];
      if (!hookBrickId) continue;
      // Ancrage = date de publication PRÉVUE, à défaut la date RÉELLE de sortie.
      // Même convention que le cooldown (lib/scriptCombos.ScheduledComboUsage) :
      // deux lectures divergentes donneraient deux vérités à l'écran.
      const anchorAt =
        a.postDate ??
        (a.targets ?? []).reduce<number | null>(
          (acc, t) =>
            t.publishedAt !== undefined && (acc === null || t.publishedAt < acc)
              ? t.publishedAt
              : acc,
          null,
        );
      const arr = parHook.get(hookBrickId) ?? [];
      arr.push({
        creatorId: a.creatorId as string,
        creatorName:
          nameById.get(a.creatorId as string) ??
          a.creatorNameSnapshot ??
          "Créateur supprimé",
        platforms: [...new Set((a.targets ?? []).map((t) => t.platform))],
        anchorAt,
        comboImposed: a.comboImposed === true,
      });
      parHook.set(hookBrickId, arr);
    }
    return Object.fromEntries(parHook);
  },
});
