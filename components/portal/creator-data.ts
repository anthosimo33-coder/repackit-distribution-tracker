"use client";

import { useMemo } from "react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { boardForCreator } from "@/convex/leaderboardView";
import { useLocale } from "next-intl";
import { useViewAs } from "./ViewAsContext";

/**
 * Admin « voir l'espace d'un créateur » (LECTURE SEULE) — hooks d'INDIRECTION
 * des données portail. Chaque écran réutilisé lit ses données via ces hooks au
 * lieu d'un useQuery(api.*.getMy*) en dur :
 *   - créateur normal (useViewAs() === null) → la creatorQuery `getMy*`
 *     (la query view-as est `"skip"`) → comportement et runtime IDENTIQUES à
 *     avant le chantier ;
 *   - admin view-as → la query `*AsAdmin` (adminViewAsQuery : admin+projet+
 *     vérif creator∈projet côté serveur) avec le creatorId ciblé.
 *
 * Les deux variantes partagent le MÊME helper de lecture serveur → shapes
 * identiques, aucun branchement de type côté écran. AUCUNE mutation ici : la
 * lecture seule est garantie par construction (pas de variante mutation view-as).
 */

export function useMyAssignments(projectId: Id<"projects">) {
  const va = useViewAs();
  const mine = useQuery(
    api.assignments.listMyAssignments,
    va ? "skip" : { projectId },
  );
  const asAdmin = useQuery(
    api.assignments.listAssignmentsAsAdmin,
    va ? { projectId, creatorId: va.creatorId } : "skip",
  );
  return va ? asAdmin : mine;
}

/** Fiche détail d'une mission. View-as → getAssignmentDetailAsAdmin (scopé serveur). */
export function useMyAssignment(
  projectId: Id<"projects">,
  id: Id<"assignments">,
) {
  const va = useViewAs();
  const mine = useQuery(
    api.assignments.getMyAssignment,
    va ? "skip" : { projectId, id },
  );
  const asAdmin = useQuery(
    api.assignments.getAssignmentDetailAsAdmin,
    va ? { projectId, creatorId: va.creatorId, id } : "skip",
  );
  return va ? asAdmin : mine;
}

export function useWarmupDue(projectId: Id<"projects">) {
  const va = useViewAs();
  const mine = useQuery(
    api.comptes.countMyWarmupDue,
    va ? "skip" : { projectId },
  );
  const asAdmin = useQuery(
    api.comptes.countWarmupDueAsAdmin,
    va ? { projectId, creatorId: va.creatorId } : "skip",
  );
  return va ? asAdmin : mine;
}

export function useWarmupInProgress(projectId: Id<"projects">) {
  const va = useViewAs();
  const mine = useQuery(
    api.comptes.countMyWarmupInProgress,
    va ? "skip" : { projectId },
  );
  const asAdmin = useQuery(
    api.comptes.countWarmupInProgressAsAdmin,
    va ? { projectId, creatorId: va.creatorId } : "skip",
  );
  return va ? asAdmin : mine;
}

/** Premiers pas (axe 8) : comptes propres, chauffe, guide lu. View-as → lecture seule. */
export function useWelcomeState(projectId: Id<"projects">) {
  const va = useViewAs();
  const mine = useQuery(
    api.comptes.getMyWelcomeState,
    va ? "skip" : { projectId },
  );
  const asAdmin = useQuery(
    api.comptes.getWelcomeStateAsAdmin,
    va ? { projectId, creatorId: va.creatorId } : "skip",
  );
  return va ? asAdmin : mine;
}

/** La vidéo modèle de « Tout est prêt » (axe 8) — chargée seulement quand l'écran la montre. */
export function useWelcomeModelVideo(projectId: Id<"projects">, enabled: boolean) {
  const va = useViewAs();
  const mine = useQuery(
    api.creatorWelcome.getMyWelcomeModelVideo,
    va || !enabled ? "skip" : { projectId },
  );
  const asAdmin = useQuery(
    api.creatorWelcome.getWelcomeModelVideoAsAdmin,
    va && enabled ? { projectId, creatorId: va.creatorId } : "skip",
  );
  return va ? asAdmin : mine;
}

export function useActionable(projectId: Id<"projects">) {
  const va = useViewAs();
  const mine = useQuery(
    api.assignments.countMyActionable,
    va ? "skip" : { projectId },
  );
  const asAdmin = useQuery(
    api.assignments.countActionableAsAdmin,
    va ? { projectId, creatorId: va.creatorId } : "skip",
  );
  return va ? asAdmin : mine;
}

export function useMyComptes(projectId: Id<"projects">) {
  const va = useViewAs();
  const mine = useQuery(
    api.comptes.listMyComptes,
    va ? "skip" : { projectId },
  );
  const asAdmin = useQuery(
    api.comptes.listComptesAsAdmin,
    va ? { projectId, creatorId: va.creatorId } : "skip",
  );
  return va ? asAdmin : mine;
}

/**
 * L'OBSERVATEUR PEUT-IL LIRE L'ARGENT DE LA PERSONNE OBSERVÉE ?
 *
 * Hors observation, la question ne se pose pas : une créatrice lit SES gains par
 * `creatorQuery`, et ce hook rend `true` sans consulter le moindre droit — son
 * portail est STRICTEMENT inchangé.
 *
 * En observation, la réponse est celle que le provider a déjà résolue
 * (`payments.manage`, le même bloc que la garde serveur
 * `requireCreatorMoneyObservable`). Elle est LUE EN CONTEXTE et pas recalculée
 * par `usePermissions()` : ces hooks servent aussi le portail réel, où il n'y a
 * pas de `ProjectProvider` — l'appeler ici casserait l'espace des créatrices.
 *
 * Les écrans s'en servent pour deux choses : ne pas lancer une query qui
 * lèverait, et ne pas laisser un squelette tourner sur un bloc qui ne viendra
 * jamais.
 */
export function useArgentObservable(): boolean {
  return useViewAs()?.argent ?? true;
}

/** Mes vidéos publiées (Snytch). View-as → listPublishedVideosAsAdmin (scopé serveur). */
export function useMyPublishedVideos(projectId: Id<"projects">) {
  const va = useViewAs();
  // Chaque ligne porte le GAIN de la vidéo : cette liste est un écran d'argent.
  const argent = useArgentObservable();
  const mine = useQuery(
    api.creatorVideos.listMyPublishedVideos,
    va ? "skip" : { projectId },
  );
  const asAdmin = useQuery(
    api.creatorVideos.listPublishedVideosAsAdmin,
    va && argent ? { projectId, creatorId: va.creatorId } : "skip",
  );
  return va ? asAdmin : mine;
}

/**
 * La fiche d'une vidéo PUBLIÉE (axe 4, A3) : vues, gain, palier suivant, posts.
 * Rien tant que la mission n'est pas en ligne (`enabled`). View-as →
 * getMissionResultAsAdmin, fermé sans le droit « Paiements » (gains).
 */
export function useMyMissionResult(
  projectId: Id<"projects">,
  id: Id<"assignments">,
  enabled: boolean,
) {
  const va = useViewAs();
  const argent = useArgentObservable();
  const mine = useQuery(
    api.missionResult.getMyMissionResult,
    !va && enabled ? { projectId, id } : "skip",
  );
  const asAdmin = useQuery(
    api.missionResult.getMissionResultAsAdmin,
    va && argent && enabled ? { projectId, creatorId: va.creatorId, id } : "skip",
  );
  // Rien à attendre quand la query ne part pas : sans le droit « Paiements » (ou
  // mission pas encore en ligne), `null` — jamais un chargement sans fin.
  if (!enabled || (va && !argent)) return null;
  return va ? asAdmin : mine;
}

/** Le fil d'une mission (axe 6). View-as → getMissionThreadAsAdmin (lecture). */
export function useMyMissionThread(
  projectId: Id<"projects">,
  id: Id<"assignments">,
) {
  const va = useViewAs();
  const mine = useQuery(api.missionThread.getMyMissionThread, va ? "skip" : { projectId, id });
  const asAdmin = useQuery(
    api.missionThread.getMissionThreadAsAdmin,
    va ? { projectId, creatorId: va.creatorId, id } : "skip",
  );
  return va ? asAdmin : mine;
}

/** Récap vidéos du mois (Snytch). View-as → getVideoStatsAsAdmin. */
export function useMyVideoStats(projectId: Id<"projects">) {
  const va = useViewAs();
  const argent = useArgentObservable();
  const mine = useQuery(
    api.creatorVideos.getMyVideoStats,
    va ? "skip" : { projectId },
  );
  const asAdmin = useQuery(
    api.creatorVideos.getVideoStatsAsAdmin,
    va && argent ? { projectId, creatorId: va.creatorId } : "skip",
  );
  return va ? asAdmin : mine;
}

export function useMyPayments(projectId: Id<"projects">) {
  const va = useViewAs();
  const argent = useArgentObservable();
  const mine = useQuery(
    api.payments.getMyPayments,
    va ? "skip" : { projectId },
  );
  const asAdmin = useQuery(
    api.payments.getPaymentsAsAdmin,
    va && argent ? { projectId, creatorId: va.creatorId } : "skip",
  );
  return va ? asAdmin : mine;
}

/**
 * Classement du projet (portail créateur), tel qu'ELLE le voit : le top 5, sa
 * ligne, sa place (`boardForCreator`, jamais la liste entière). Créateur normal
 * → creatorQuery `projectLeaderboard`, qui ne lui envoie que ça. View-as admin →
 * adminQuery `leaderboard` EXISTANTE (l'admin y a accès), isMe recalculé pour le
 * créateur ciblé et le MÊME découpage : l'admin voit exactement ce qu'elle voit.
 */
export function useProjectLeaderboard(projectId: Id<"projects">) {
  const va = useViewAs();
  // Le classement du projet montre les GAINS DE TOUTES : en observation il passe
  // par `payments.leaderboard`, qui exige déjà `payments.manage`. Sans le droit,
  // la query serait REFUSÉE — donc une exception, donc le dashboard démonté.
  const argent = useArgentObservable();
  const mine = useQuery(
    api.payments.projectLeaderboard,
    va ? "skip" : { projectId },
  );
  const asAdmin = useQuery(
    api.payments.leaderboard,
    va && argent ? { projectId } : "skip",
  );
  const vuParElle = useMemo(
    () =>
      va && asAdmin
        ? boardForCreator(asAdmin.map((e) => ({ ...e, isMe: e.creatorId === va.creatorId })))
        : undefined,
    [va, asAdmin],
  );
  return va ? vuParElle : mine;
}

export function useMyProfile(projectId: Id<"projects">) {
  const va = useViewAs();
  const mine = useQuery(
    api.creators.getMyProfile,
    va ? "skip" : { projectId },
  );
  const asAdmin = useQuery(
    api.creators.getProfileAsAdmin,
    va ? { projectId, creatorId: va.creatorId } : "skip",
  );
  return va ? asAdmin : mine;
}

/** Contrats PDF déposés par l'admin sur SA fiche. View-as →
 *  listContractsAsAdmin (même lecture serveur, scopée creator∈projet). */
/**
 * « Mon contrat » — le barème qui la paie. View-as → getTermsAsAdmin, gardée
 * ARGENT comme ses paiements (un barème dit ce qu'elle gagne).
 */
export function useMyTerms(projectId: Id<"projects">) {
  const va = useViewAs();
  const argent = useArgentObservable();
  const mine = useQuery(api.creatorTerms.getMyTerms, va ? "skip" : { projectId });
  const asAdmin = useQuery(
    api.creatorTerms.getTermsAsAdmin,
    va && argent ? { projectId, creatorId: va.creatorId } : "skip",
  );
  return va ? asAdmin : mine;
}

export function useMyContracts(projectId: Id<"projects">) {
  const va = useViewAs();
  const mine = useQuery(
    api.creatorContracts.listMyContracts,
    va ? "skip" : { projectId },
  );
  const asAdmin = useQuery(
    api.creatorContracts.listContractsAsAdmin,
    va ? { projectId, creatorId: va.creatorId } : "skip",
  );
  return va ? asAdmin : mine;
}

/** Progression (échelle des paliers + victoires + célébrations). View-as →
 *  getProgressionAsAdmin (adminViewAsQuery : admin+projet+creator∈projet). */
export function useMyProgression(projectId: Id<"projects">) {
  const va = useViewAs();
  // Les paliers portent leurs MONTANTS : écran d'argent lui aussi.
  const argent = useArgentObservable();
  const mine = useQuery(
    api.progression.getMyProgression,
    va ? "skip" : { projectId },
  );
  const asAdmin = useQuery(
    api.progression.getProgressionAsAdmin,
    va && argent ? { projectId, creatorId: va.creatorId } : "skip",
  );
  return va ? asAdmin : mine;
}

/**
 * Statut bonus (paliers). View-as → `getBonusStatusAsAdmin`.
 *
 * ⚠️ PAS `getCreatorBonusStatus` (bloc `pricing.manage`) : c'est ce qu'elle
 * lisait, et un manager qui a le bloc Paiements sans le bloc Pricings passait la
 * porte de l'écran pour se prendre un refus DERRIÈRE elle — la query levait, et
 * l'écran mourait. Un écran ouvert par `payments.manage` ne lit que des queries
 * gardées par `payments.manage`.
 */
export function useMyBonusStatus(projectId: Id<"projects">) {
  const va = useViewAs();
  const argent = useArgentObservable();
  const mine = useQuery(
    api.pricing.getMyBonusStatus,
    va ? "skip" : { projectId },
  );
  const asAdmin = useQuery(
    api.pricing.getBonusStatusAsAdmin,
    va && argent ? { projectId, creatorId: va.creatorId } : "skip",
  );
  return va ? asAdmin : mine;
}

/** Guide « Comment ça marche » LEGACY (mono-bloc). View-as → getGuideForAdmin
 *  (per-projet, existant). Sert de FALLBACK quand aucun module n'est publié. */
export function useMyGuide(projectId: Id<"projects">) {
  const va = useViewAs();
  const mine = useQuery(api.guide.getMyGuide, va ? "skip" : { projectId });
  const asAdmin = useQuery(
    api.guide.getGuideForAdmin,
    va ? { projectId } : "skip",
  );
  return va ? asAdmin : mine;
}

/** Modules « Comment ça marche » v2 (published, triés par order) DANS LA LANGUE
 *  RENDUE. View-as → listModulesAsAdmin (adminViewAsQuery, même contenu que le
 *  créateur).
 *
 *  La langue passée est celle du provider next-intl COURANT — donc, en mode
 *  « voir l'espace d'un créateur », celle de la personne observée (provider
 *  imbriqué) et non celle de l'admin. C'est la même valeur qui a choisi tous les
 *  autres mots de l'écran : le guide ne peut pas diverger du reste de la page.
 *
 *  Le serveur rend `servedLocale` à côté de `requestedLocale` — c'est l'écran
 *  qui décide quoi en faire (cf GuideScreen : le bandeau de repli). */
export function useMyGuideModules(projectId: Id<"projects">) {
  const va = useViewAs();
  const locale = useLocale();
  const mine = useQuery(
    api.guideModules.listMyModules,
    va ? "skip" : { projectId, locale },
  );
  const asAdmin = useQuery(
    api.guideModules.listModulesAsAdmin,
    va ? { projectId, creatorId: va.creatorId, locale } : "skip",
  );
  return va ? asAdmin : mine;
}


/**
 * Module warm-up du guide (celui qu'ouvre le bouton de l'écran comptes).
 *
 * ⚠️ POURQUOI CE HOOK EXISTE. Le bouton appelait `getMyWarmupModule` en direct.
 * C'est une `creatorQuery` : en observation, l'appelant est l'ADMIN, la garde de
 * rôle rejetait, et l'exception non rattrapée tuait la page entière — écran mort
 * du navigateur, pas une erreur applicative. Tous les autres écrans réutilisés
 * passent par ce fichier ; celui-là avait été écrit sans, et c'est exactement le
 * défaut que cette indirection existe pour empêcher.
 *
 * Le guide est PER-PROJET : les deux variantes servent le même contenu, seul le
 * gate diffère (créateur du projet / admin du projet).
 */
export function useMyWarmupModule(
  projectId: Id<"projects">,
  locale: string,
  /**
   * `false` sur les écrans INTERNES, qui ont leur propre query admin.
   *
   * ⚠️ Un hook ne peut pas être appelé conditionnellement : sans ce drapeau,
   * l'écran admin exécutait quand même la creatorQuery et la faisait rejeter —
   * le MÊME défaut qu'en observation, en miroir. Les deux queries sont donc
   * `"skip"` quand le hook est désactivé.
   */
  enabled = true,
) {
  const va = useViewAs();
  const mine = useQuery(
    api.guideModules.getMyWarmupModule,
    enabled && !va ? { projectId, locale } : "skip",
  );
  const asAdmin = useQuery(
    api.guideModules.getWarmupModuleForAdmin,
    enabled && va ? { projectId, locale } : "skip",
  );
  if (!enabled) return undefined;
  return va ? asAdmin : mine;
}

/**
 * Les vues gagnées HIER, par vidéo. Ce sont des vues, pas de l'argent : lisibles
 * en observation sans le droit « Paiements ». View-as → `getViewsPulseAsAdmin`.
 */
export function useMyViewsPulse(projectId: Id<"projects">) {
  const va = useViewAs();
  const mine = useQuery(api.viewsPulse.getMyViewsPulse, va ? "skip" : { projectId });
  const asAdmin = useQuery(
    api.viewsPulse.getViewsPulseAsAdmin,
    va ? { projectId, creatorId: va.creatorId } : "skip",
  );
  return va ? asAdmin : mine;
}

/**
 * DÉFIS ouverts où la créatrice est nommément inscrite.
 *
 * View-as admin → `getChallengesAsAdmin` (adminViewAsQuery, scopé serveur) :
 * l'observation rend EXACTEMENT le même DTO, donc l'écran ne branche sur rien.
 */
export function useMyChallenges(projectId: Id<"projects">) {
  const va = useViewAs();
  const mine = useQuery(
    api.challengePortal.getMyChallenges,
    va ? "skip" : { projectId },
  );
  const asAdmin = useQuery(
    api.challengePortal.getChallengesAsAdmin,
    va ? { projectId, creatorId: va.creatorId } : "skip",
  );
  return va ? asAdmin : mine;
}
