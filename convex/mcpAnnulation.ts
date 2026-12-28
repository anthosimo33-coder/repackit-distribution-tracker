/**
 * DE QUOI DÉFAIRE une modification faite par Claude — gardé au journal
 * (`mcpWriteLog.annulation`) au moment même où elle est écrite.
 *
 * Chaque type porte l'état d'AVANT et ce qui a été ÉCRIT (`apres`). L'outil
 * `defaire` (convex/mcpDefaire) ne restaure l'avant que si la base montre
 * encore exactement l'après : une valeur changée depuis — à l'écran ou par une
 * autre modification — n'est jamais écrasée, le refus le dit.
 *
 * Absent = la modification ne se défait pas par Claude (un email parti, une
 * publication confirmée) : le journal dit où agir à l'écran.
 *
 * Module de VALIDATEURS seulement : importé par convex/schema.ts.
 */

import { v, type Infer } from "convex/values";

const plage = v.object({ startMin: v.number(), endMin: v.number() });

/** Le texte d'une brique et ce qui l'accompagne — ce que `modifier_briques` écrit. */
const etatBrique = v.object({
  content: v.string(),
  label: v.string(),
  instruction: v.union(v.string(), v.null()),
  libre: v.boolean(),
  direction: v.union(v.string(), v.null()),
  autresExemples: v.array(v.string()),
  /** Dossiers d'Assets exigés par la brique — absent des lignes écrites avant le 09/11/2026. */
  dossiers: v.optional(v.array(v.id("assetFolders"))),
});

/**
 * Une brique supprimée par `supprimer_briques`, de quoi la RECRÉER à l'identique
 * (`null` = champ absent). `createdAt` et `order` gardent sa place dans la liste.
 */
const briqueSupprimee = v.object({
  brickId: v.id("scriptBricks"),
  kind: v.union(v.literal("hook"), v.literal("flux"), v.literal("cta"), v.literal("notif")),
  label: v.string(),
  content: v.string(),
  instruction: v.union(v.string(), v.null()),
  active: v.boolean(),
  mode: v.union(v.literal("dire"), v.literal("afficher"), v.literal("les_deux"), v.null()),
  libre: v.boolean(),
  direction: v.union(v.string(), v.null()),
  autresExemples: v.array(v.string()),
  dossiers: v.array(v.id("assetFolders")),
  order: v.union(v.number(), v.null()),
  createdAt: v.number(),
});
export type BriqueSupprimee = Infer<typeof briqueSupprimee>;

const part = v.object({
  id: v.string(),
  amount: v.number(),
  usage: v.string(),
  note: v.optional(v.string()),
  countedAs: v.optional(v.string()),
  partnerId: v.optional(v.string()),
});

export const annulationValidator = v.union(
  // ── Missions ──────────────────────────────────────────────────────────────
  /** assigner_scripts, rejouer_script, piloter_missions : les missions créées. */
  v.object({ type: v.literal("missionsCreees"), assignmentIds: v.array(v.id("assignments")) }),
  /** lancer_experience : l'expérience et ses missions. */
  v.object({
    type: v.literal("experienceCreee"),
    experienceId: v.id("hookExperiments"),
    assignmentIds: v.array(v.id("assignments")),
  }),
  /** changer_compte_cible : le compte d'une cible, avant et après. */
  v.object({
    type: v.literal("compteCible"),
    assignmentId: v.id("assignments"),
    platform: v.string(),
    avant: v.id("comptes"),
    apres: v.id("comptes"),
  }),
  /**
   * ajouter_plateforme : la cible ajoutée (sa plateforme et son compte). Défaire
   * la retire — tant que la mission n'est pas sortie et que la cible n'a pas
   * changé de compte.
   */
  v.object({
    type: v.literal("plateformeAjoutee"),
    assignmentId: v.id("assignments"),
    platform: v.string(),
    accountId: v.id("comptes"),
  }),
  /** replanifier_mission : jour, plage et/ou échéance de production, avant et après. */
  v.object({
    type: v.literal("planning"),
    assignmentId: v.id("assignments"),
    jour: v.optional(v.object({ avant: v.union(v.number(), v.null()), apres: v.union(v.number(), v.null()) })),
    plage: v.optional(v.object({ avant: v.union(plage, v.null()), apres: v.union(plage, v.null()) })),
    echeance: v.optional(v.object({ avant: v.number(), apres: v.number() })),
  }),
  /** consigne_mission : consigne et/ou texte à incruster, avant et après. */
  v.object({
    type: v.literal("consigne"),
    assignmentId: v.id("assignments"),
    consigne: v.optional(v.object({ avant: v.union(v.string(), v.null()), apres: v.union(v.string(), v.null()) })),
    incruste: v.optional(v.object({ avant: v.union(v.string(), v.null()), apres: v.union(v.string(), v.null()) })),
  }),
  /**
   * annuler_mission : le statut d'avant l'abandon. Défaire le remet — seulement
   * si la mission est toujours abandonnée (et donc pas supprimée depuis).
   */
  v.object({ type: v.literal("abandon"), assignmentId: v.id("assignments"), avant: v.string() }),
  /**
   * reecrire_mission : le script de la mission (combinaison, texte figé, notif,
   * consigne), avant et après, en JSON (cf `scriptDeMission`). Défaire remet
   * l'avant si la mission montre encore exactement l'après. `videos` : ses
   * vidéos exemples, quand le changement de campagne les a remplacées (JSON).
   * `aligne` : réécrite APRÈS le tournage (« aligner_sur_video ») — défaire
   * passe outre « publiée depuis ». `publications` : le combo de chaque
   * publication de la mission recopié à cette occasion, avant et après (JSON
   * `{ scriptCombo }`) ; défaire le remet si chacune montre encore l'après.
   */
  v.object({
    type: v.literal("combo"),
    assignmentId: v.id("assignments"),
    avant: v.string(),
    apres: v.string(),
    videos: v.optional(v.object({ avant: v.string(), apres: v.string() })),
    aligne: v.optional(v.boolean()),
    publications: v.optional(
      v.array(v.object({ publicationId: v.id("publications"), avant: v.string(), apres: v.string() })),
    ),
  }),
  /**
   * lier_assets : les dossiers d'Assets de chaque mission touchée, avant et
   * après, dans l'ordre des liens. Défaire remet l'avant si TOUTES montrent
   * encore l'après.
   */
  v.object({
    type: v.literal("assets"),
    lignes: v.array(
      v.object({
        assignmentId: v.id("assignments"),
        avant: v.array(v.id("assetFolders")),
        apres: v.array(v.id("assetFolders")),
      }),
    ),
  }),
  /**
   * videos_exemples_mission : les vidéos à reproduire de chaque mission
   * touchée, avant et après (JSON, null = aucune). Défaire remet l'avant si
   * TOUTES montrent encore l'après.
   */
  v.object({
    type: v.literal("videosExemples"),
    lignes: v.array(v.object({ assignmentId: v.id("assignments"), avant: v.string(), apres: v.string() })),
  }),
  // ── Barèmes ───────────────────────────────────────────────────────────────
  /**
   * changer_bareme : le `pricingSnapshot` de chaque vidéo, avant et après, en
   * JSON. Défaire remet l'avant si TOUTES montrent encore l'après et qu'aucune
   * n'est entrée dans un cycle payé (cf restaurerBaremesCore).
   */
  v.object({
    type: v.literal("bareme"),
    lignes: v.array(v.object({ assignmentId: v.id("assignments"), avant: v.string(), apres: v.string() })),
  }),
  /**
   * creer_bareme : le barème créé et ses termes à la création (empreinte de
   * convex/baremeTermes). Défaire le supprime s'il n'a pas bougé, n'est
   * attribué à aucune vidéo et n'est la grille d'aucune créatrice.
   */
  v.object({ type: v.literal("baremeCree"), pricingId: v.id("pricings"), apres: v.string() }),
  /**
   * modifier_bareme : les termes du barème, avant et après (même empreinte).
   * Défaire remet l'avant si le barème montre encore l'après.
   */
  v.object({
    type: v.literal("baremeModifie"),
    pricingId: v.id("pricings"),
    avant: v.string(),
    apres: v.string(),
  }),
  // ── Scripts ───────────────────────────────────────────────────────────────
  /**
   * regler_taux : le taux d'UNE devise, avant et après (`null` = pas de taux).
   * `cible` : la devise du revenu choisie à l'appel, quand celle du projet
   * était indéterminée. Défaire remet l'avant si le taux montre encore l'après.
   */
  v.object({
    type: v.literal("taux"),
    devise: v.string(),
    avant: v.union(v.number(), v.null()),
    apres: v.union(v.number(), v.null()),
    cible: v.optional(v.string()),
  }),
  /**
   * regler_notifications : les événements RÉELLEMENT basculés, et l'état où ils
   * ont été mis (`allumees`). Défaire les remet dans l'état inverse si chacun
   * montre encore celui-là — les autres événements ne sont jamais touchés.
   */
  v.object({
    type: v.literal("notificationsProjet"),
    evenements: v.array(v.string()),
    allumees: v.boolean(),
  }),
  /**
   * regler_releves : depuis quand les relevés étaient arrêtés, avant et après
   * (`null` = en marche). Défaire remet l'avant si le projet montre encore l'après.
   */
  v.object({
    type: v.literal("relevesProjet"),
    avant: v.union(v.number(), v.null()),
    apres: v.union(v.number(), v.null()),
  }),
  /** creer_campagne : la campagne créée (et ses briques). */
  v.object({ type: v.literal("campagneCreee"), campaignId: v.id("scriptCampaigns") }),
  /** ajouter_hooks, ajouter_flux_cta, ajouter_notifs : les briques créées. */
  v.object({ type: v.literal("briquesCreees"), brickIds: v.array(v.id("scriptBricks")) }),
  /** modifier_briques : le texte (et consigne, libellé, hook libre) de chaque brique, avant et après. */
  v.object({
    type: v.literal("briquesModifiees"),
    briques: v.array(v.object({ brickId: v.id("scriptBricks"), avant: etatBrique, apres: etatBrique })),
  }),
  /** activer_briques : les briques réellement basculées, et leur état d'avant. */
  v.object({
    type: v.literal("briquesActives"),
    apres: v.boolean(),
    briques: v.array(v.object({ brickId: v.id("scriptBricks"), avant: v.boolean() })),
  }),
  /**
   * supprimer_briques : les briques supprimées, entières. Défaire les recrée
   * (nouvel id : rien ne pointait vers elles, c'est la condition pour les
   * supprimer) — refusé si la campagne n'est plus là ou si une brique au même
   * texte y a été remise depuis.
   */
  v.object({
    type: v.literal("briquesSupprimees"),
    campaignId: v.id("scriptCampaigns"),
    briques: v.array(briqueSupprimee),
  }),
  /**
   * allumer_notif : « Notif dans la vidéo » de la campagne, avant et après
   * (champ absent = éteinte). Défaire remet l'avant si la campagne montre encore l'après.
   */
  v.object({
    type: v.literal("notifCampagne"),
    campaignId: v.id("scriptCampaigns"),
    avant: v.boolean(),
    apres: v.boolean(),
  }),
  /**
   * classer_campagne : l'étage du Pilote, avant et après (`null` = non classée,
   * hors du pilote). Défaire remet l'avant si la campagne porte encore l'après.
   */
  v.object({
    type: v.literal("etageCampagne"),
    campaignId: v.id("scriptCampaigns"),
    avant: v.union(v.literal("tofu"), v.literal("bofu"), v.null()),
    apres: v.union(v.literal("tofu"), v.literal("bofu"), v.null()),
  }),
  // ── Scénarios de conversation ─────────────────────────────────────────────
  /** creer_scenario : le scénario créé, et l'empreinte de sa bible à la création. */
  v.object({ type: v.literal("scenarioCree"), scenarioId: v.id("scenarios"), empreinte: v.string() }),
  /**
   * modifier_scenario : l'EMPREINTE de la bible et le thème, avant et après. La
   * bible d'avant n'est pas recopiée ici (jusqu'à 300 000 caractères, sous la
   * limite d'un document) : `defaire` la relit dans les `etats` de la ligne.
   */
  v.object({
    type: v.literal("scenarioModifie"),
    scenarioId: v.id("scenarios"),
    avant: v.object({ empreinte: v.string(), theme: v.string() }),
    apres: v.object({ empreinte: v.string(), theme: v.string() }),
  }),
  /**
   * supprimer_scenario : le scénario supprimé et l'empreinte de sa bible ; le
   * document entier (de quoi le recréer) est dans les `etats` de la ligne.
   */
  v.object({ type: v.literal("scenarioSupprime"), scenarioId: v.id("scenarios"), empreinte: v.string() }),
  /** activer_scenario : le statut, avant et après. */
  v.object({ type: v.literal("scenarioStatut"), scenarioId: v.id("scenarios"), avant: v.string(), apres: v.string() }),
  // ── Mode tournage BLUSH ───────────────────────────────────────────────────
  /** preparer_tournages : les fichiers figés préparés (lignes + fichiers effacés au défaire). */
  v.object({ type: v.literal("tournagesPrepares"), ids: v.array(v.id("scenarioTournages")) }),
  /** liens_tournage : le lien de chaque paire, avant et après (null = pas de lien). */
  v.object({
    type: v.literal("liensTournage"),
    lignes: v.array(
      v.object({ id: v.id("scenarioTournages"), avant: v.union(v.string(), v.null()), apres: v.union(v.string(), v.null()) }),
    ),
  }),
  // ── Playbook ──────────────────────────────────────────────────────────────
  /**
   * documenter_format (fiche créée) : la fiche telle qu'écrite, contenu et posts
   * en JSON à clés triées (cf `etatDeFiche`). Défaire la supprime si elle n'a
   * pas bougé depuis.
   */
  v.object({ type: v.literal("ficheCreee"), ficheId: v.id("playbookFiches"), apres: v.string() }),
  /** documenter_format (fiche existante) : la fiche avant et après, même forme. */
  v.object({ type: v.literal("ficheModifiee"), ficheId: v.id("playbookFiches"), avant: v.string(), apres: v.string() }),
  // ── Publications ──────────────────────────────────────────────────────────
  /** marquer_warmup : `null` = « non qualifié » (champ absent), pas « promo ». */
  v.object({
    type: v.literal("warmup"),
    publicationId: v.id("publications"),
    avant: v.union(v.boolean(), v.null()),
    apres: v.boolean(),
  }),
  /**
   * deplacer_posts : les posts passés du compte `avant` au compte `apres`, et
   * les missions qui les portent. Défaire les remet si TOUS les posts portent
   * encore le handle du compte d'arrivée ; une cible n'est remise que si elle
   * vise encore ce compte.
   */
  v.object({
    type: v.literal("postsDeplaces"),
    avant: v.id("comptes"),
    apres: v.id("comptes"),
    publicationIds: v.array(v.id("publications")),
    assignmentIds: v.array(v.id("assignments")),
  }),
  /**
   * publier_sans_validation : la confiance de la fiche avant et après. Défaire
   * repose `avant` par le même cœur — qui aligne les missions — si la fiche
   * porte encore `apres`.
   */
  v.object({
    type: v.literal("confianceVideo"),
    creatorId: v.id("creators"),
    avant: v.boolean(),
    apres: v.boolean(),
  }),
  // ── Veille & bibliothèque ─────────────────────────────────────────────────
  // Les trois variantes du Radar (suivre_compte, ne_plus_suivre,
  // noter_compte_suivi) ne servent plus qu'à relire les lignes du journal
  // écrites avant son départ de Jarvia, le 20/11/2026 : plus rien ne les écrit
  // ni ne les rejoue. `accountId` y reste une simple chaîne, la table
  // radarAccounts ayant quitté le schéma.
  /** suivre_compte : le compte suivi. */
  v.object({ type: v.literal("veilleSuivi"), accountId: v.string(), handle: v.optional(v.string()) }),
  /** ne_plus_suivre : de quoi le suivre à nouveau. */
  v.object({ type: v.literal("veilleRetire"), handle: v.string(), note: v.union(v.string(), v.null()) }),
  /** noter_compte_suivi : la note, avant et après. */
  v.object({
    type: v.literal("veilleNote"),
    accountId: v.string(),
    avant: v.union(v.string(), v.null()),
    apres: v.union(v.string(), v.null()),
  }),
  /** ajouter_inspiration : l'inspiration créée. */
  v.object({ type: v.literal("inspirationCreee"), inspirationId: v.id("inspirations") }),
  // ── Compta ────────────────────────────────────────────────────────────────
  /** ventiler_virement : la ventilation (et l'annotation d'avant les parts). */
  v.object({
    type: v.literal("ventilation"),
    lineId: v.id("whopLedgerLines"),
    avant: v.object({
      parts: v.union(v.array(part), v.null()),
      usage: v.union(v.string(), v.null()),
      note: v.union(v.string(), v.null()),
    }),
    apres: v.union(v.array(part), v.null()),
  }),
  /** relever_solde : le relevé du jour, les destinations, et si le compte est né là. */
  v.object({
    type: v.literal("releve"),
    accountId: v.id("comptaAccounts"),
    compteCree: v.boolean(),
    day: v.string(),
    avant: v.union(v.number(), v.null()),
    apres: v.number(),
    destinationsAvant: v.array(v.string()),
  }),
  /** marquer_mis_de_cote_paye : la ligne créée. */
  v.object({ type: v.literal("misDeCote"), useId: v.id("comptaProvisionUses") }),
  /** ajouter_charge : la charge créée. */
  v.object({ type: v.literal("chargeAjoutee"), chargeId: v.id("comptaCharges") }),
  /** supprimer_charge : de quoi la recréer. */
  v.object({
    type: v.literal("chargeSupprimee"),
    charge: v.object({
      day: v.string(),
      label: v.string(),
      category: v.string(),
      amount: v.number(),
      currency: v.string(),
      recurring: v.boolean(),
    }),
  }),
  /** classer_type_whop : la colonne d'avant (`null` = non classé) et celle posée. */
  v.object({ type: v.literal("regle"), lineType: v.string(), avant: v.union(v.string(), v.null()), apres: v.string() }),
  // ── Conversations Instagram ───────────────────────────────────────────────
  /** creer_conversation : la conversation créée, et son contenu à la création. */
  v.object({ type: v.literal("conversationCreee"), conversationId: v.id("instaConversations"), apres: v.string() }),
  /** modifier_conversation : titre et contenu, avant et après. */
  v.object({
    type: v.literal("conversationModifiee"),
    conversationId: v.id("instaConversations"),
    avant: v.object({ titre: v.string(), data: v.string() }),
    apres: v.object({ titre: v.string(), data: v.string() }),
  }),
  /** supprimer_conversation : de quoi la recréer. */
  v.object({ type: v.literal("conversationSupprimee"), titre: v.string(), data: v.string() }),
);

export type Annulation = Infer<typeof annulationValidator>;
