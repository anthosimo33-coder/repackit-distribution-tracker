"use client";

import { useCallback, useEffect, useState } from "react";
import {
  useAction,
  useMutation,
  useQuery,
  useQuery_experimental,
} from "convex/react";
import {
  getFunctionName,
  type FunctionArgs,
  type FunctionReference,
  type FunctionReturnType,
} from "convex/server";
import { convexToJson } from "convex/values";
import { useProjectId } from "./ProjectProvider";

/**
 * P2 — wrappers front qui injectent automatiquement `projectId` (du projet
 * courant) dans les appels aux fonctions Convex scopées projet
 * (projectQuery / projectMutation). Évite de threader projectId à la main sur
 * ~79 call sites.
 *
 * NE PAS utiliser pour les fonctions non scopées (api.projects.getCurrentProject,
 * api.storage.*) : garder useQuery/useMutation bruts pour celles-là.
 */
// i18n-exempt: faux positif du détecteur : générique TypeScript, pas du texte
export type WithoutProject<T> = Omit<T, "projectId">;

export function useProjectQuery<Query extends FunctionReference<"query">>(
  query: Query,
  args: WithoutProject<FunctionArgs<Query>> | "skip",
): FunctionReturnType<Query> | undefined {
  const projectId = useProjectId();
  return useQuery(
    query,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (args === "skip" ? "skip" : { ...args, projectId }) as any,
  );
}

/**
 * Résultat d'une query qui a le DROIT d'échouer sans emporter la page.
 *
 * `loading` : pas encore de réponse. `ok` : la donnée. `error` : la query a
 * levé — le message est celui du serveur, pas un texte inventé.
 */
export type SafeQueryResult<T> =
  | { status: "loading"; data: undefined; error: null }
  | { status: "ok"; data: T; error: null }
  | { status: "error"; data: undefined; error: string };

/**
 * `useProjectQuery`, mais l'échec est une VALEUR au lieu d'une exception.
 *
 * POURQUOI. `useQuery` de convex/react LANCE pendant le rendu quand la query
 * échoue : c'est voulu (les frontières d'erreur React sont faites pour ça), mais
 * un écran qui tire neuf agrégats — le hub Analytics — meurt alors ENTIER parce
 * qu'un seul a expiré. Constaté en production le 2026-09-08 : `getReliability`
 * a échoué cinq fois d'affilée, et les six onglets disparaissaient avec.
 *
 * ⚠️ NE PAS RÉÉCRIRE CE HOOK SUR `useQueries`. C'est la première version, et
 * elle bouclait à l'infini (« Too many re-renders ») : `useQueries` se
 * ré-abonne dès que l'objet de requête change d'IDENTITÉ, et une
 * `FunctionReference` lue sur le proxy `api` est neuve à chaque rendu. C'est
 * exactement pour ça que `useQuery` mémoïse sur `getFunctionName(query)` et pas
 * sur la référence. `useQuery_experimental` est la porte prévue par la
 * bibliothèque pour ne pas lever — on l'emprunte plutôt que de refaire sa
 * mémoïsation à côté.
 *
 * À RÉSERVER aux écrans qui composent PLUSIEURS agrégats indépendants. Pour une
 * page dont la query est LA raison d'être, `useProjectQuery` et la frontière
 * d'erreur du segment restent le bon choix : mieux vaut une page d'erreur
 * franche qu'un écran à moitié vide dont on ne sait pas ce qu'il tait.
 */
/**
 * Le message d'une erreur Convex, débarrassé de son emballage.
 *
 * Brut, il arrive ainsi : « [CONVEX Q(analyticsHub:getReliability)] [Request ID:
 * …] Server Error Uncaught Error: <la phrase utile> at handler (../convex/…) at
 * … ». Affiché tel quel dans un bandeau, la phrase utile se noie dans une pile
 * d'appels que personne ne lira. On garde la phrase, on jette l'emballage — la
 * pile complète reste dans la console et dans les journaux Convex, où elle sert.
 */
function messageCourt(e: Error): string {
  const brut = e.message;
  // i18n-exempt: marqueur TECHNIQUE émis par le runtime Convex, pas de l'interface — le traduire ne matcherait plus rien.
  const MARQUEUR = "Uncaught Error: ";
  const apresPrefixe = brut.includes(MARQUEUR)
    ? brut.slice(brut.lastIndexOf(MARQUEUR) + MARQUEUR.length)
    : brut;
  // Coupe à la PREMIÈRE trame de pile — sa forme est « at <nom> ( » (« at
  // handler (../convex/… », « at Object.foo (… »). Exiger la parenthèse évite
  // de trancher une phrase qui contiendrait « at » par hasard.
  const sansPile = apresPrefixe.split(/\s+at\s+[\w.$<>[\]]+\s*\(/)[0];
  return sansPile.trim().slice(0, 300);
}

export function useProjectQuerySafe<Query extends FunctionReference<"query">>(
  query: Query,
  args: WithoutProject<FunctionArgs<Query>> | "skip",
): SafeQueryResult<FunctionReturnType<Query>> {
  const projectId = useProjectId();
  const state = useQuery_experimental({
    query,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    args: (args === "skip" ? "skip" : { ...args, projectId }) as any,
  });
  return versSafe(state as EtatQuery<FunctionReturnType<Query>>);
}

/** L'état brut de `useQuery_experimental`, typé ici : son type est interne à convex. */
type EtatQuery<T> =
  | { status: "pending" }
  | { status: "success"; data: T }
  | { status: "error"; error: Error };

// i18n-exempt: faux positif du détecteur : générique TypeScript, pas du texte
function versSafe<T>(state: EtatQuery<T>): SafeQueryResult<T> {
  if (state.status === "error") {
    return { status: "error", data: undefined, error: messageCourt(state.error) };
  }
  if (state.status === "pending") {
    return { status: "loading", data: undefined, error: null };
  }
  return { status: "ok", data: state.data, error: null };
}

/**
 * Délai d'onglet caché au-delà duquel une query « en veille » coupe son
 * abonnement.
 *
 * POURQUOI CE HOOK. Le client `convex` (1.37) ne réagit pas à
 * `visibilitychange` : un onglet admin oublié en arrière-plan reste abonné, et
 * chaque écriture dans `publications`, `assignments` ou `comptes` relance les
 * queries lourdes de l'écran ouvert. Mesuré en prod : hub Analytics ~800
 * exécutions de chaque query le 25/11 (getReliability 7,7 Gio à elle seule),
 * `listComptes` 704 le 10/12, `listTrackerPosts` 464 le 12/12.
 *
 * POURQUOI 60 s. Couper puis reprendre coûte UNE relecture complète au retour.
 * Ça ne rapporte que si, pendant l'absence, au moins une écriture aurait
 * relancé la query. Aux rythmes mesurés (464 à 800 relances par jour, soit une
 * toutes les 2-3 min en moyenne), un aller-retour de moins d'une minute (lire
 * un message, copier un lien) n'en évite le plus souvent aucune : couper
 * coûterait la relecture du retour pour rien. Au-delà d'une minute, chaque
 * relance évitée est un gain net.
 */
export const DELAI_VEILLE_MS = 60_000;

/**
 * Vrai quand l'onglet du navigateur est caché depuis au moins `delaiMs`.
 * Repasse à faux dès qu'il redevient visible.
 */
export function useOngletEnVeille(delaiMs: number = DELAI_VEILLE_MS): boolean {
  const [enVeille, setEnVeille] = useState(false);
  useEffect(() => {
    let minuteur: ReturnType<typeof setTimeout> | null = null;
    const armer = () => {
      if (minuteur !== null) return;
      minuteur = setTimeout(() => {
        minuteur = null;
        setEnVeille(true);
      }, delaiMs);
    };
    const desarmer = () => {
      if (minuteur === null) return;
      clearTimeout(minuteur);
      minuteur = null;
    };
    const surChangement = () => {
      if (document.visibilityState === "hidden") {
        armer();
      } else {
        desarmer();
        setEnVeille(false);
      }
    };
    // Page ouverte d'emblée en arrière-plan (clic molette) : le délai part du
    // montage, la première lecture a donc lieu.
    if (document.visibilityState === "hidden") armer();
    document.addEventListener("visibilitychange", surChangement);
    return () => {
      document.removeEventListener("visibilitychange", surChangement);
      desarmer();
    };
  }, [delaiMs]);
  return enVeille;
}

/** Options des queries en veille. */
export interface OptionsVeille {
  /**
   * `false` : l'écran qui affiche cette donnée n'est pas ouvert (onglet du hub
   * Analytics). La query est coupée tout de suite, sa dernière valeur gardée.
   * Défaut `true`.
   */
  actif?: boolean;
}

/**
 * Le cœur des queries en veille : passe `"skip"` à Convex quand l'onglet est
 * caché depuis `DELAI_VEILLE_MS` ou que l'écran n'est pas `actif`, et rend
 * alors la DERNIÈRE valeur reçue. Au retour, l'abonnement reprend (une seule
 * relecture) et l'écran garde l'ancienne valeur jusqu'à la nouvelle : pas de
 * squelette, pas de clignotement.
 *
 * La valeur gardée est liée à SES arguments : si la période a changé pendant
 * la coupure, on ne montre pas les chiffres de l'ancienne sous le libellé de la
 * nouvelle, on rend « en chargement » comme le ferait `useQuery`.
 */
function useQueryEnVeille<Query extends FunctionReference<"query">>(
  query: Query,
  args: FunctionArgs<Query> | "skip",
  actif: boolean,
): EtatQuery<FunctionReturnType<Query>> {
  const enVeille = useOngletEnVeille();
  const coupee = enVeille || !actif;
  const etat = useQuery_experimental({
    query,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    args: (coupee ? "skip" : args) as any,
  }) as EtatQuery<FunctionReturnType<Query>>;
  const cle =
    args === "skip"
      ? null
      : `${getFunctionName(query)}|${JSON.stringify(convexToJson(args))}`;
  const [gardee, setGardee] = useState<{
    cle: string;
    etat: Exclude<EtatQuery<FunctionReturnType<Query>>, { status: "pending" }>;
  } | null>(null);
  // Mémoriser la dernière réponse pendant le rendu (et non dans un effet) :
  // c'est le motif React « garder une info du rendu précédent ». Gardé par une
  // comparaison d'identité, il ne boucle pas : convex rend le même objet tant
  // que le résultat ne change pas.
  if (
    etat.status !== "pending" &&
    cle !== null &&
    (gardee === null || gardee.cle !== cle || !memeEtat(gardee.etat, etat))
  ) {
    setGardee({ cle, etat });
  }
  if (etat.status !== "pending") return etat;
  if (gardee !== null && gardee.cle === cle) return gardee.etat;
  return etat;
}

function memeEtat<T>(
  a: Exclude<EtatQuery<T>, { status: "pending" }>,
  b: Exclude<EtatQuery<T>, { status: "pending" }>,
): boolean {
  if (a.status === "success" && b.status === "success") return a.data === b.data;
  if (a.status === "error" && b.status === "error") {
    return a.error.message === b.error.message;
  }
  return false;
}

/**
 * `useProjectQuery` pour les queries LOURDES (tables entières du projet) d'un
 * écran admin : coupée quand l'onglet du navigateur est caché depuis
 * `DELAI_VEILLE_MS` ou quand `actif` vaut `false`, sans rien changer à l'écran.
 * Même contrat que `useProjectQuery` : `undefined` en chargement, l'échec
 * LANCE.
 */
export function useProjectQueryEnVeille<Query extends FunctionReference<"query">>(
  query: Query,
  args: WithoutProject<FunctionArgs<Query>> | "skip",
  options: OptionsVeille = {},
): FunctionReturnType<Query> | undefined {
  const projectId = useProjectId();
  const etat = useQueryEnVeille(
    query,
    args === "skip" ? "skip" : ({ ...args, projectId } as FunctionArgs<Query>),
    options.actif ?? true,
  );
  if (etat.status === "error") throw etat.error;
  return etat.status === "success" ? etat.data : undefined;
}

/** `useProjectQuerySafe` en veille : mêmes règles que `useProjectQueryEnVeille`. */
export function useProjectQuerySafeEnVeille<
  Query extends FunctionReference<"query">,
>(
  query: Query,
  args: WithoutProject<FunctionArgs<Query>> | "skip",
  options: OptionsVeille = {},
): SafeQueryResult<FunctionReturnType<Query>> {
  const projectId = useProjectId();
  return versSafe(
    useQueryEnVeille(
      query,
      args === "skip" ? "skip" : ({ ...args, projectId } as FunctionArgs<Query>),
      options.actif ?? true,
    ),
  );
}

export function useProjectMutation<
  Mutation extends FunctionReference<"mutation">,
>(
  mutation: Mutation,
): (
  args: WithoutProject<FunctionArgs<Mutation>>,
) => Promise<FunctionReturnType<Mutation>> {
  const projectId = useProjectId();
  const fn = useMutation(mutation);
  return (args) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    fn({ ...args, projectId } as any);
}

/**
 * Idem useProjectMutation pour les ACTIONS scopées projet (ex. ventes par jour).
 *
 * ⚠️ IDENTITÉ STABLE (useCallback). Une action coûte : un appelant qui la met
 * dans les dépendances d'un effet doit pouvoir compter sur une fonction qui ne
 * change qu'avec le projet. Le 25/11/2026, une fonction neuve à chaque rendu
 * relançait le recalcul PostHog de l'onglet Parcours toutes les ~0,6 s (145
 * appels en 2 min en prod, tout en 429).
 */
export function useProjectAction<Action extends FunctionReference<"action">>(
  action: Action,
): (
  args: WithoutProject<FunctionArgs<Action>>,
) => Promise<FunctionReturnType<Action>> {
  const projectId = useProjectId();
  const fn = useAction(action);
  return useCallback(
    (args: WithoutProject<FunctionArgs<Action>>) =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      fn({ ...args, projectId } as any),
    [fn, projectId],
  );
}
