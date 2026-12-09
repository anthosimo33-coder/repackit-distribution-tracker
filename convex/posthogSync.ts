import {
  internalAction,
  internalMutation,
  internalQuery,
} from "./_generated/server";
import {
  e2eMutation,
  permissionMutation,
  permissionQuery,
  type ProjectQueryCtx,
} from "./functions";
import { internal } from "./_generated/api";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import {
  runHogQL,
  cellNum,
  cellStr,
  cellStrArr,
  cellTimeMs,
  type PosthogTarget,
} from "./posthogApi";
import {
  CONTRACT_EVENTS,
  CONTRACT_PROPERTIES,
  eventAlias,
} from "./analyticsContract";
import {
  internalAccountsFor,
  internalMarkerHogQL,
  notForcedExperimentClause,
  notInternalClause,
} from "./internalAccounts";
import type {
  CancelFlowPayload,
  CancelOutcome,
  CancelServerPayload,
} from "./cancelReasons";
import {
  attributeArmClasses,
  attributePurchaseClasses,
  EMPTY_FLIPPER_REPORT,
  flipperLookupOf,
  parsePlanFamilies,
  type AbPlanFamily,
  type FlipperAttributionReport,
} from "./abAttribution";

/**
 * Ingestion des AGRÉGATS PostHog par projet (hub Analytics). Un cron horaire
 * (convex/crons.ts) exécute, pour CHAQUE projet configuré (projects.posthog), un
 * jeu de requêtes HogQL et stocke leur résultat dans posthogCache. Les queries
 * lues par l'UI ne tapent JAMAIS l'API (lente + rate-limitée) : elles servent le
 * cache. Un bouton « Actualiser » replanifie la même action à la demande.
 *
 * 🔐 La clé API n'est JAMAIS en base : projects.posthog.apiKeyEnvVar NOMME la
 * variable d'env (Convex) qui la porte ; l'action la lit via process.env et la
 * passe à posthogApi (en-tête Authorization uniquement, jamais loguée).
 *
 * ⚠️ ROBUSTESSE — chaque requête est indépendante : un event pas encore émis
 * côté produit rend 0 ligne, ce qui donne un agrégat VIDE (et non une erreur).
 * Une requête en échec n'écrase PAS la dernière valeur connue (on écrit alors
 * seulement `error`) et n'empêche pas les autres d'aboutir → une carte ne casse
 * jamais à cause d'une autre.
 *
 * ⚠️ Les requêtes ci-dessous sont écrites CONTRE LE CONTRAT D'EVENTS attendu
 * (signup_completed, target_added, …) qui n'est pas encore émis par Snytch :
 * elles sont donc NON VÉRIFIÉES en conditions réelles. Tant qu'aucun event
 * n'arrive, toutes les cartes PostHog affichent leur état vide.
 *
 * ⚠️ TS7022 — runHourlySync appelle ctx.runQuery/runMutation(internal.*) et est
 * référencée par le scheduler : son type de retour est ANNOTÉ (PosthogSyncSummary).
 */

/** Profondeur d'historique des requêtes d'agrégat (jours). */
export const WINDOW_DAYS = 90;
/** Largeur de la grille de rétention (S+0 → S+8). */
const RETENTION_WEEKS = 9;
/** Borne des segments listés (sources, variants, langues) — anti-explosion d'UI. */
const SEGMENT_LIMIT = 20;
/**
 * Limite PROPRE à `abOffers` : ses lignes sont (bras × offre), et une ligne
 * tronquée ne se voit pas — elle emporte ses conversions avec elle. Douze lignes
 * en prod le 06/09 après trois changements d'offre ; à 20 on aurait déjà été à
 * portée du plafond au changement suivant.
 */
const OFFER_SEGMENT_LIMIT = 60;
/**
 * Borne PROPRE aux pays. 20 suffit pour des langues ou des bras d'A/B ; pour des
 * pays c'est une troncature de fait — et `SEGMENT_LIMIT` est partagé par six
 * requêtes, le monter reviendrait à en changer six pour une. La borne reste
 * basse devant le plafond du document Convex (~1 Mo) : 60 lignes de funnel
 * pèsent quelques kilo-octets, là où une série (jour × pays) sur 90 jours en
 * ferait 4 500 et taperait dans le plafond — `abPersonArms` y a buté : 788 Ko
 * pour 10 000 lignes TRONQUÉES le 24/10/2026 (cf `AB_LOOKUP_LIMIT`).
 */
const COUNTRY_LIMIT = 60;
/**
 * Profondeur de la série JOUR × PAYS du détail dépliable — 30 jours et non 90.
 *
 * C'est la seule série du hub dont la cardinalité est un PRODUIT : un document
 * `posthogCache` est un JSON unique, plafonné ~1 Mo par Convex. Mesuré sur le
 * payload plat : 12 547 octets pour 60 pays, soit ~210 octets la ligne. À ~15
 * pays actifs par jour, 30 jours font ~450 lignes ≈ 95 Ko — large. Les 90 jours
 * de la fenêtre générale en feraient trois fois plus pour un tableau qui n'en
 * affiche jamais autant : « Détail par jour » ne montre que la période choisie.
 */
const DAY_DETAIL_DAYS = 30;

/**
 * Segment PAYS — le CODE ISO d'abord, le NOM en repli.
 *
 * `Intl.DisplayNames` ne sait traduire qu'un code : sans lui, les pays de
 * connexion s'affichent en anglais (« Belgium », « Switzerland ») à côté des
 * pays de facturation en français, sur le même écran. Deux langues côte à côte
 * font douter du reste.
 *
 * Le repli sur le nom rend la bascule SANS RISQUE : si `$geoip_country_code`
 * n'est pas peuplé, l'expression retombe exactement sur le comportement
 * d'aujourd'hui. Rien ne peut se vider. La sonde du contrat dit seulement lequel
 * des deux a servi, et `countryLabel` laisse passer intact ce qu'il ne sait pas
 * traduire — un nom anglais reste un nom anglais.
 */
const COUNTRY_SEGMENT = `coalesce(
    nullIf(toString(properties['$geoip_country_code']), ''),
    nullIf(toString(properties['$geoip_country_name']), ''),
    '(inconnu)'
  )`;

/**
 * DOUBLE ÉMISSION client + serveur — déduplication de LECTURE.
 *
 * Depuis le lot d'instrumentation serveur de l'app (semaine du 02/08/2026),
 * `target_added` part DEUX FOIS pour un seul ajout de cible : une copie serveur
 * (`server_side='true'`, porteuse de `slot_type`) puis une copie client ~0,1 s
 * après. Les deux ne partagent PAS d'`$insert_id` (la copie serveur n'en a pas)
 * → la déduplication native de PostHog ne joue pas. Mesuré en prod le 22/08 :
 * 339 events post-rupture pour 173 copies serveur et 166 copies client, chaque
 * copie client ayant son jumeau serveur. Conséquence : tout compteur de
 * MAGNITUDE valait le double (la carte affichait 1,85 cible/client pour 0,93).
 *
 * `dedupedCount` garde la copie SERVEUR quand elle existe pour cette personne,
 * et retombe sur le comptage brut sinon — ce qui préserve l'historique
 * ANTÉRIEUR au 02/08 (100 % client, aucune copie serveur) et survivra au jour
 * où l'app retirera la copie client.
 *
 * ⚠️ NE PAS l'appliquer à un test de PRÉSENCE (`countIf(...) > 0`) : il est
 * insensible au doublon, et le filtrer ne ferait que perdre de l'historique.
 * ⚠️ NE PAS l'appliquer à `target_removed` : sa copie serveur est INCOMPLÈTE
 * (18 serveur pour 48 client sur la semaine du 16/08) — dédupliquer y
 * supprimerait des faits réels.
 */
const SERVER_COPY = `toString(properties.server_side) = 'true'`;

/**
 * Un `cancel_reason_selected` qui porte une VRAIE réponse. `skipped` = la
 * personne a passé la question (reason vide) ; `'null'` couvre le JSON null.
 */
const CANCEL_REASON_GIVEN = `ifNull(toString(properties.skipped), '') != 'true'
        AND ifNull(toString(properties.reason), '') NOT IN ('', 'null')`;

/**
 * Compte les occurrences d'un event en neutralisant la double émission.
 * `extra` ajoute une condition (ex. une borne de fenêtre) aux deux branches.
 */
function dedupedCount(event: string, extra = ""): string {
  const srv = `event = '${event}' AND ${SERVER_COPY}${extra}`;
  const all = `event = '${event}'${extra}`;
  return `if(countIf(${srv}) > 0, countIf(${srv}), countIf(${all}))`;
}

/**
 * Idem pour un tableau d'horodatages (`groupArrayIf`) : la branche serveur si
 * elle existe pour cette personne, le tableau brut sinon.
 */
function dedupedTimestamps(event: string, extra = ""): string {
  const srv = `event = '${event}' AND ${SERVER_COPY}${extra}`;
  const all = `event = '${event}'${extra}`;
  return `if(countIf(${srv}) > 0, groupArrayIf(timestamp, ${srv}), groupArrayIf(timestamp, ${all}))`;
}

/**
 * Prédicat de fenêtre PAR DÉFAUT : les 90 jours glissants du cron. Écrit ici une
 * seule fois pour que `buildQueries()` sans argument rende exactement le SQL
 * d'avant le paramétrage — un cron qui changerait de fenêtre par effet de bord
 * réécrirait tout le cache.
 */
export const DEFAULT_WINDOW = `timestamp >= now() - INTERVAL ${WINDOW_DAYS} DAY`;

/**
 * EXPÉRIENCE COURANTE — les requêtes d'A/B test se bornent à UN `experiment_id`,
 * pas à « toute émission d'`experiment_variant` sur 90 jours ». Sans cette
 * borne, une personne passée de `paywall_ab_2026_08` à `…_v2` (les bras sont
 * RE-TIRÉS à chaque nouvelle expérience) comptait comme instable : mesuré en
 * prod le 22/08, 52 personnes écartées dont ~24 par ce seul artefact.
 *
 * QUEL `experiment_id` : celui du test de PAYWALL lancé le plus récemment
 * (choix du user, 25/11/2026), désigné en TypeScript par
 * `pickCurrentAbExperiment` sur les lignes de `abExperimentsQuery`, puis écrit
 * EN DUR dans les six requêtes `ab*` d'un même calcul.
 *
 * ⚠️ AVANT, la CTE prenait `argMax(experiment_id, timestamp)` : l'id du DERNIER
 * event reçu. Or plusieurs expériences émettent en même temps — les assignés
 * d'un test fini gardent leur id, et les relances de paiement
 * (`reprise_refus_*`, `relance_renouvellement_*`) en portent un aussi. Mesuré
 * le 25/11/2026 : `abOffers` rendait 14 lignes à 12:46 UTC, 0 à 12:54 (le
 * dernier event venait de `reprise_refus_2026_10`), `abArms` passait de 17 à
 * 10 lignes. Chaque requête recalculant sa CTE à son heure, deux cartes d'une
 * même synchro pouvaient même parler de deux tests différents.
 *
 * ⚠️ NE SUIT PAS LE SÉLECTEUR DE PÉRIODE, délibérément. Elle répond à « quelle
 * expérience tourne, et depuis quand » — deux faits qui ne dépendent pas de la
 * période qu'on regarde. `ab_start` borné à sept jours deviendrait le début de
 * la fenêtre au lieu du début du test : tous les compteurs « depuis le début du
 * test » se recaleraient sur une date fausse.
 *
 * `null` (aucun test de paywall dans les 90 jours) rend `'' AS ab_exp` : aucun
 * event ne porte cet id, les cartes A/B sortent vides — ce que rendait l'ancien
 * `argMax` sur zéro ligne.
 */
function abExperimentCte(experiment: string | null): string {
  return `${hogStringLiteral(experiment ?? "")} AS ab_exp,
     (SELECT min(timestamp) FROM events
      WHERE toString(properties.experiment_id) = ab_exp
        AND ${DEFAULT_WINDOW}) AS ab_start`;
}

/**
 * Littéral de chaîne HogQL. L'`experiment_id` vient des events, donc de l'app :
 * échappé plutôt que filtré, pour qu'un id inattendu ne fasse pas désigner en
 * silence le test précédent.
 */
function hogStringLiteral(s: string): string {
  return `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

/**
 * Borne basse du balayage des CANDIDATS : `experiment_id` n'existe pas avant le
 * 03/08/2026 17:02 UTC (cf convex/analyticsContract). Une borne glissante de
 * 90 jours rognerait la 1re émission des tests plus vieux que la fenêtre :
 * tous sortiraient à « il y a 90 jours », à quelques secondes près, et le choix
 * redeviendrait le hasard qu'on corrige — dès que le test en cours aurait 90
 * jours. Le balayage reste léger : `paywall_viewed` seul.
 */
const AB_EXPERIMENTS_SINCE = "2026-08-03 00:00:00";

/**
 * CANDIDATS à l'expérience courante : chaque `experiment_id` porté par un
 * `paywall_viewed`, avec sa PREMIÈRE émission. Seul `paywall_viewed` compte :
 * il écarte les relances de paiement (`reprise_refus_*` sur
 * `payment_recovery_assigned`, `relance_renouvellement_*` sur
 * `renewal_recovery_*`), qui ne sont pas des tests de paywall. Mêmes exclusions
 * que les requêtes A/B (`notCounted` : internes, sessions à bras forcé) : un
 * test répété en QA avant son lancement ne devient pas « courant » pour autant.
 *
 * Ne sont candidats que les tests vus sur les 90 jours du cron (`HAVING`),
 * comme avant : un test sans paywall depuis trois mois n'est plus en cours.
 */
export function abExperimentsQuery(notCounted: string): string {
  return `
SELECT toString(properties.experiment_id) AS experiment,
  min(timestamp) AS first_seen,
  max(timestamp) AS last_seen,
  count() AS paywalls
FROM events
WHERE event = 'paywall_viewed'
  AND timestamp >= toDateTime('${AB_EXPERIMENTS_SINCE}', 'UTC')
  AND isNotNull(properties.experiment_id)${notCounted}
GROUP BY experiment
HAVING experiment != '' AND max(timestamp) >= now() - INTERVAL ${WINDOW_DAYS} DAY
ORDER BY first_seen DESC
LIMIT 100`;
}

/** Une ligne de `abExperimentsQuery`. */
export interface AbExperimentCandidate {
  experiment: string;
  firstSeenMs: number;
  lastSeenMs: number;
  paywalls: number;
}

export function shapeAbExperimentCandidates(
  rows: unknown[][],
): AbExperimentCandidate[] {
  const out: AbExperimentCandidate[] = [];
  for (const r of rows) {
    const firstSeenMs = cellTimeMs(r, 1);
    const lastSeenMs = cellTimeMs(r, 2);
    if (firstSeenMs === null || lastSeenMs === null) continue;
    out.push({ experiment: cellStr(r, 0), firstSeenMs, lastSeenMs, paywalls: cellNum(r, 3) });
  }
  return out;
}

/**
 * L'expérience que montrent les cartes A/B : le test de paywall dont la
 * PREMIÈRE émission est la plus tardive — le dernier LANCÉ, pas celui qui a
 * émis en dernier. Ne change donc qu'au lancement d'un nouveau test.
 * Égalité (improbable à la milliseconde) : l'id le plus grand, pour que deux
 * calculs sur les mêmes lignes désignent toujours le même.
 */
export function pickCurrentAbExperiment(
  candidates: readonly AbExperimentCandidate[],
): string | null {
  let best: AbExperimentCandidate | null = null;
  for (const c of candidates) {
    if (c.experiment === "" || c.experiment === "null") continue;
    if (
      best === null ||
      c.firstSeenMs > best.firstSeenMs ||
      (c.firstSeenMs === best.firstSeenMs && c.experiment > best.experiment)
    ) {
      best = c;
    }
  }
  return best?.experiment ?? null;
}

/** Vrai si l'event porte un bras DE L'EXPÉRIENCE COURANTE. */
const AB_ARMED = `isNotNull(properties.experiment_variant) AND toString(properties.experiment_id) = ab_exp`;

/**
 * ATTRIBUTION DES FLIPPERS (personnes à deux `experiment_variant`) — les
 * requêtes ne TRANCHENT pas, elles rendent les PREUVES ; la règle est dans
 * convex/abAttribution.ts (`attributeFlipper`), testée seule.
 *
 * Pourquoi ne plus les écarter : sur `paywall_pass_2026_10`, 44 des 248
 * nouveaux clients étaient des flippers (18 %, contre 1,4 % des non-acheteurs),
 * 25 d'entre eux changeant de bras APRÈS avoir payé, et l'exclusion retirait
 * 31 acheteurs pass contre 13 hard — la conversion du pass sortait
 * sous-estimée (RR 1,17 au lieu de ~1,13 attribuée, mesuré le 24/10/2026).
 */

/**
 * FAMILLE d'un plan, côté HogQL : l'avant-dernier segment du slug.
 * `checkout_started` émet `pass_7d`, `subscription_completed` émet
 * `snytch_pass_7d` — le même plan, la même famille `pass`.
 * ⚠️ DOIT rester identique à `planFamilyOf` (convex/abAttribution.ts).
 */
function planFamilySql(prop: string): string {
  return `splitByChar('_', toString(${prop}))[-2]`;
}

/**
 * Une famille de plan n'appartient à un bras que si ce bras fait au moins 90 %
 * des personnes STABLES qui l'ont ouverte au checkout, sur au moins 10
 * personnes. Mesuré au 24/10 : `pass` 336/336 au bras pass, `trio` 797/804 au
 * bras hard (les 7 autres : le bras pass servait l'hebdo en dollars du 07 au
 * 13/10). Une famille vendue par les deux bras n'apprend rien sur le bras de
 * qui l'ouvre : ses flippers retombent sur la règle du paywall.
 */
export const AB_FAMILY_MIN_SHARE = 0.9;
export const AB_FAMILY_MIN_PERSONS = 10;

/**
 * Borne des requêtes A/B rendues PAR CLASSE de personnes (stables d'un bras, ou
 * flippers d'une même dernière étiquette et de mêmes preuves). Deux bras
 * donnent au plus 2 + 2 × 4 × 4 = 34 classes ; la borne laisse de quoi passer
 * un troisième bras, et une ligne tronquée emporterait ses personnes.
 */
const AB_CLASS_LIMIT = 200;

/**
 * Borne des deux tables de RATTACHEMENT du revenu (`abPersonArms`,
 * `abFlippers`). Une ligne de plus que la borne ne se voit pas : la requête
 * s'arrête à la borne, le reste disparaît sans erreur. Le 24/10/2026,
 * `abPersonArms` rendait exactement 10 000 lignes pour ~26 000 distinct_id
 * stables — 31 abonnements du test sans metadata y cherchaient leur personne
 * en vain. Atteindre la borne est donc SIGNALÉ (`truncated`), jamais subi.
 */
export const AB_LOOKUP_LIMIT = 10000;

/** Checkout ouvert DEPUIS le début du test, sur un plan émis. */
const AB_CHECKOUT_PLAN = `event = 'checkout_started' AND timestamp >= ab_start AND isNotNull(properties.plan)`;

/** Nombre de bras portés par la personne sur l'expérience courante (1 = stable). */
const AB_N_ARMS = `uniqIf(toString(properties.experiment_variant), ${AB_ARMED})`;

/**
 * Preuve 1 — BRAS des familles de plan ouvertes au checkout, traduites par la
 * table apprise `ab_fam_map` (cf `abFamilyCte`). Une famille absente de la
 * table (vendue par les deux bras, trop peu ouverte, slug sans famille) tombe :
 * elle ne prouve rien.
 */
const AB_CHECKOUT_ARMS = `arraySort(arrayDistinct(arrayFilter(a -> a != '',
      arrayMap(f -> splitByChar('=', arrayFirst(x -> startsWith(x, concat(f, '=')), ab_fam_map))[2],
        groupUniqArrayIf(${planFamilySql("properties.plan")}, ${AB_CHECKOUT_PLAN})))))`;

/** Preuve 2 — bras portés par ses `paywall_viewed` (l'étiquette au moment de la vue). */
const AB_PAYWALL_ARMS = `arraySort(groupUniqArrayIf(toString(properties.experiment_variant), event = 'paywall_viewed' AND ${AB_ARMED}))`;



/** Clés d'agrégat stockées dans posthogCache (une row par (projet, key)). */
export const POSTHOG_CACHE_KEYS = {
  overview: "overview",
  funnelGlobal: "funnel:global",
  funnelSequential: "funnel:sequential",
  funnelSource: "funnel:source",
  funnelLanguage: "funnel:language",
  funnelCountry: "funnel:country",
  /** Funnel par pays, attribué PAR PERSONNE — cf QUERIES.countryPersons. */
  countryPersons: "countryPersons",
  serverSideSplit: "serverSideSplit",
  countryDaily: "countryDaily",
  timeToValue: "timeToValue",
  paywall: "paywall",
  paywallById: "paywallById",
  sources: "sources",
  cohorts: "cohorts",
  predictors: "predictors",
  // ─── C1 — Contrat d'events élargi (phase B consommera ces agrégats) ────────
  instrumentation: "instrumentation",
  checkoutReliability: "checkoutReliability",
  checkoutCauses: "checkoutCauses",
  searchResults: "searchResults",
  scanReliability: "scanReliability",
  scanLatency: "scanLatency",
  friction: "friction",
  frictionByStep: "frictionByStep",
  firstSearchAfterPay: "firstSearchAfterPay",
  scanCost: "scanCost",
  // ─── C2 — Compteur A4 (personnes internes exclues) ─────────────────────────
  internalExcluded: "internalExcluded",
  // ─── Phase B — agrégats des nouveaux onglets ──────────────────────────────
  activation: "activation",
  abVariants: "abVariants",
  abArms: "abArms",
  abOffers: "abOffers",
  abPurchases: "abPurchases",
  abPersonArms: "abPersonArms",
  abFlippers: "abFlippers",
  freePlan: "freePlan",
  // ─── Réconciliation clients PostHog ↔ Whop par membership_id ──────────────
  subsByMembership: "subsByMembership",
  /** Nouveaux abonnés (personnes, hors renouvellements) — cf QUERIES.newSubscribers. */
  newSubscribers: "newSubscribers",
  // ─── Rétention — questionnaire de résiliation de l'app (cf convex/cancelReasons)
  cancelFlow: "cancelFlow",
  cancelServer: "cancelServer",
} as const;

// ─── Formes des agrégats cachés ──────────────────────────────────────────────

/**
 * Un `subscription_completed` NON-renouvellement par (jour Paris, membership_id)
 * — la matière du contrôle croisé « Clients/jour PostHog vs Whop ». Depuis le
 * 28/07 l'event porte `membership_id` : on peut donc APPARIER chaque sub au
 * jour du 1er paiement Whop du même membership au lieu de comparer deux
 * agrégats que rien ne relie. `membership_id` vide = event antérieur à la
 * bascule d'instrumentation (ou schéma non respecté) → inappariable.
 */
export interface SubsByMembershipPayload {
  rows: { day: string; membershipId: string; persons: number }[];
}

/** Personnes distinctes ayant un `subscription_completed` HORS renouvellement. */
export interface NewSubscribersPayload {
  persons: number;
  /**
   * Jours EN PLUS du premier, toutes personnes confondues : Σ(jours d'émission
   * par personne) − personnes. Absent dans un cache écrit avant son ajout.
   */
  extraDays?: number;
  /** Personnes ayant émis sur au moins deux jours Paris. */
  multiDayPersons?: number;
  /** …dont celles dont tous les events portent UN SEUL membership_id. */
  multiDayOneMembership?: number;
}

export interface OverviewPayload {
  daily: {
    ts: number;
    visitors: number;
    signups: number;
    /** Personnes ayant ouvert le checkout ce jour-là (colonne « Détail par jour »). */
    checkouts: number;
    subs: number;
  }[];
}
export interface FunnelSegment {
  key: string;
  steps: { key: string; count: number }[];
}
export interface FunnelPayload {
  segments: FunnelSegment[];
}
export interface TimeToValuePayload {
  steps: { key: string; medianMs: number | null; p90Ms: number | null; n: number }[];
}
export interface ConversionPayload {
  rows: { key: string; n: number; converted: number }[];
  /**
   * Début de la fenêtre analysée (ms), quand l'agrégat est ANCRÉ sur la première
   * émission de sa propriété plutôt que sur les 90 jours (cf. paywallById). null
   * = fenêtre standard. L'UI l'affiche : un taux calculé sur une fenêtre
   * différente de celle annoncée est un chiffre faux.
   */
  startMs?: number | null;
}
/**
 * TEST A/B par BRAS — une ligne par valeur d'`experiment_variant`. Sessions à
 * bras FORCÉ exclues (elles ne sont pas du trafic : les compter fausserait
 * autant la répartition que les taux). Fenêtre ancrée sur la première émission
 * de la propriété, pas sur les 90 jours.
 */
export interface AbArmsPayload {
  rows: {
    variant: string;
    /**
     * Personnes ASSIGNÉES au bras (assignation naturelle). C'est l'unité de
     * randomisation, pas une exposition au paywall : la moitié d'entre elles
     * n'en verra jamais. Dénominateur des taux « par assigné » (intention de
     * traiter), JAMAIS d'un taux de complétion.
     */
    exposed: number;
    /** Sous-ensemble d'`exposed` ayant réellement VU un paywall. */
    paywallViewers: number;
    /** Personnes ayant ouvert un checkout. */
    checkouts: number;
    /**
     * NOUVEAUX clients : personnes dont le PREMIER `subscription_completed` de
     * la fenêtre 90 j tombe après le début du test. Un renouvellement n'est pas
     * une conversion — l'event est émis à chaque cycle, côté serveur.
     */
    paid: number;
    /** Personnes payantes du bras dont l'abonnement PRÉCÈDE le test (renouvellements). */
    renewals: number;
    /**
     * Nouveaux clients SANS `checkout_started` — le numérateur de la complétion
     * n'est alors pas un sous-ensemble de son dénominateur (garde-fou de carte).
     */
    paidWithoutCheckout: number;
    /** Cibles ajoutées par les nouveaux clients APRÈS leur paiement (= cibles payantes). */
    clientTargets: number;
    /**
     * Cibles ajoutées par TOUT le bras (payants ou non). Sert uniquement à savoir
     * si `target_added` est instrumenté ici : 0 sur tout un bras ⇒ le ratio par
     * client n'est pas mesurable, il ne vaut pas « zéro cible ».
     */
    armTargets: number;
    /**
     * Personnes ÉCARTÉES de toutes les colonnes ci-dessus faute de bras stable
     * (deux valeurs d'`experiment_variant` sur la même personne), rangées sous
     * leur dernier bras. Compteur VISIBLE : une exclusion silencieuse se lit
     * comme un bras qui recrute mal.
     */
    excludedFlippers: number;
    /**
     * Sous-total des flippers vus sur PLUSIEURS `$device_id` : c'est la fusion
     * d'identités PostHog (un même humain sur deux navigateurs, chacun tiré de
     * son côté), attendue et non actionnable côté app.
     */
    excludedFlippersMultiDevice: number;
    /**
     * Sous-total des flippers vus sur UN SEUL `$device_id` : là, l'app a
     * re-tiré le bras d'une personne déjà assignée. C'est le SEUL signal d'un
     * défaut applicatif — un total agrégé ne permet pas de le distinguer.
     */
    excludedFlippersSameDevice: number;
    /**
     * Flippers RATTACHÉS à ce bras par la règle (cf abAttribution.attributeFlipper),
     * déjà comptés dans toutes les colonnes ci-dessus. Optionnel : absent d'un
     * cache écrit avant le 24/10/2026, où tout flipper était écarté.
     */
    reattributedFlippers?: number;
  }[];
  /**
   * Début de la fenêtre = 1re émission de l'`experiment_id` COURANT (ms). Ce
   * n'est PAS la 1re émission d'`experiment_variant` tous tests confondus : une
   * expérience précédente décalerait la borne vers le passé et ferait entrer sa
   * cohorte dans les colonnes de celle-ci.
   */
  startMs: number | null;
  /**
   * Bilan de la règle flipper : combien de personnes à bras instable ont été
   * rattachées (par le checkout, par le paywall) ou écartées, et pourquoi.
   * Absent d'un cache antérieur au 24/10/2026.
   */
  flipperAttribution?: FlipperAttributionReport;
  /**
   * Table « famille de plan → bras » apprise des personnes STABLES — celle qui
   * a servi à rattacher les flippers par leur checkout, et qui dit aussi quelle
   * OFFRE vend chaque bras (courbe de revenu projeté, cf convex/abProjection).
   */
  planFamilies?: AbPlanFamily[];
}

/**
 * `distinct_id` des personnes à bras INSTABLE, pour appliquer la garde
 * anti-flipper sur les DEUX voies de rattachement (cf convex/abAttribution.ts).
 * Liste plate : le test est une APPARTENANCE, pas une jointure.
 */
export interface AbFlippersPayload {
  /** TOUS les distinct_id des personnes à bras instable (test positif). */
  distinctIds: string[];
  /**
   * Ceux que la règle flipper rattache à un bras, avec ce bras. Un distinct_id
   * de `distinctIds` absent d'ici est écarté du revenu. Absent tout entier
   * (cache antérieur au 24/10/2026) = règle d'avant, tous écartés.
   */
  resolved?: { distinctId: string; variant: string }[];
  /** Vrai si la requête a atteint `AB_LOOKUP_LIMIT` (des personnes manquent). */
  truncated?: boolean;
}

/**
 * TEST A/B par (BRAS × OFFRE SERVIE) — la dimension qui manquait à `abArms`.
 *
 * ⚠️ POURQUOI CE SECOND AGRÉGAT PLUTÔT QU'UNE COLONNE DE PLUS SUR `abArms`.
 * `abArms.exposed` compte les personnes ASSIGNÉES, et une assignation n'a pas
 * d'offre : plus de la moitié des assignés ne verront jamais de paywall. Ajouter
 * l'offre à ce GROUP BY aurait éclaté le dénominateur de l'intention de traiter
 * entre une vraie offre et un « pas d'offre » fourre-tout. L'offre n'existe qu'à
 * partir de `paywall_viewed` : cet agrégat part donc des VUES de paywall, et la
 * carte des bras reste ce qu'elle est.
 *
 * ⚠️ POURQUOI PAS UNE FENÊTRE DE DATES. Le besoin (« on vient de changer l'offre
 * du bras A, il faut savoir la fenêtre ») se règle mieux par l'offre RÉELLEMENT
 * SERVIE que par des bornes saisies à la main : les bornes se périment au
 * changement suivant, l'offre servie non. Mesuré en prod le 06/09 : l'expérience
 * courante a servi CINQ offres depuis le 08/08 (bascule mensuel → hebdo des deux
 * bras le 18/08, puis bras soft repassé au mensuel le 06/09), que la carte
 * agrégeait en deux lignes.
 */
export interface AbOffersPayload {
  rows: {
    variant: string;
    /** `plan_preselected`. Vide = l'app ne l'a pas émis (trou d'instrumentation). */
    plan: string;
    /** Prix affiché, tel qu'émis. Vide = non émis. '16.9' et '16.99' sont DEUX offres. */
    price: string;
    /**
     * Faux = personne ÉCARTÉE de l'attribution (bras instable, ou DEUX offres
     * vues). Ces lignes portent un plan et un prix vides et ne sont jamais
     * comparées : elles existent pour que l'exclusion soit VISIBLE, comme
     * `excludedFlippers` sur la carte des bras.
     */
    attributed: boolean;
    /** Personnes ayant vu cette offre (dénominateur de tous les taux ci-dessous). */
    paywallViewers: number;
    checkouts: number;
    /** Nouveaux clients (1er abonnement APRÈS le début du test). */
    paid: number;
    /** Personnes payantes dont l'abonnement PRÉCÈDE le test (renouvellements). */
    renewals: number;
    /** Première et dernière vue de paywall sur cette offre — LA fenêtre. */
    firstMs: number | null;
    lastMs: number | null;
  }[];
}

/**
 * Recale une charge `abOffers` lue du cache. Même raison que `normalizeAbArms` :
 * entre le déploiement et le prochain cron, le cache porte la forme précédente,
 * et un `undefined` deviendrait NaN à l'écran.
 */
export function normalizeAbOffers(payload: AbOffersPayload): AbOffersPayload {
  const num = (v: unknown): number =>
    typeof v === "number" && Number.isFinite(v) ? v : 0;
  const ms = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) ? v : null;
  return {
    rows: (payload.rows ?? []).map((r) => ({
      variant: typeof r.variant === "string" ? r.variant : "",
      plan: typeof r.plan === "string" ? r.plan : "",
      price: typeof r.price === "string" ? r.price : "",
      attributed: r.attributed !== false,
      paywallViewers: num(r.paywallViewers),
      checkouts: num(r.checkouts),
      paid: num(r.paid),
      renewals: num(r.renewals),
      firstMs: ms(r.firstMs),
      lastMs: ms(r.lastMs),
    })),
  };
}

/**
 * TEST A/B par (BRAS × PLAN RÉELLEMENT ACHETÉ).
 *
 * ⚠️ CE QUE `abOffers` NE PEUT PAS DIRE. `plan_preselected` est le plan
 * PRÉ-COCHÉ à l'ouverture du paywall — pas l'offre. Chaque bras présente un
 * MENU : le bras B vend 9,99 €/semaine ou 29,99 €/mois, le bras A 16,90 €/mois
 * ou 49,90 €/an. Ce que la personne achète pour de bon ne se lit que sur
 * `subscription_completed`, et c'est ce qui détermine le revenu : mesuré en prod
 * le 06/09, le bras B fait 147 hebdomadaires, 10 mensuels et 1 offre ponctuelle
 * de 3 mois — trois prix que la présélection montrait comme un seul.
 *
 * `whopPlanId` est là pour que le PRIX vienne de Whop (PlanEconomics.price) et
 * non d'une constante : une table de prix écrite en dur a déjà dérivé deux fois
 * en un mois sans que rien ne le signale.
 */
export interface AbPurchasesPayload {
  rows: {
    variant: string;
    /** Slug lisible (`snytch_trio_weekly`). Vide = l'app ne l'a pas émis. */
    plan: string;
    /** Identifiant Whop (`plan_…`) — la clé de jointure vers le prix réel. */
    whopPlanId: string;
    /** NOUVEAUX clients du bras ayant acheté ce plan. */
    clients: number;
    /**
     * Total des nouveaux clients du bras, répété sur chaque ligne (lu une fois).
     * Il ne vaut PAS la somme de la colonne `clients` : une personne qui a
     * acheté deux plans compte dans deux lignes.
     */
    armClients: number;
    /** Combien, parmi eux, ont acheté PLUSIEURS plans — l'écart est là, pas ailleurs. */
    armMultiPlan: number;
  }[];
}

/** Recale une charge `abPurchases` lue du cache (cf `normalizeAbArms`). */
export function normalizeAbPurchases(
  payload: AbPurchasesPayload,
): AbPurchasesPayload {
  const num = (v: unknown): number =>
    typeof v === "number" && Number.isFinite(v) ? v : 0;
  const str = (v: unknown): string => (typeof v === "string" ? v : "");
  return {
    rows: (payload.rows ?? []).map((r) => ({
      variant: str(r.variant),
      plan: str(r.plan),
      whopPlanId: str(r.whopPlanId),
      clients: num(r.clients),
      armClients: num(r.armClients),
      armMultiPlan: num(r.armMultiPlan),
    })),
  };
}

/**
 * Recale une charge `abArms` lue du cache sur la forme COURANTE. Un cache écrit
 * par la version précédente n'a ni `paywallViewers`, ni `renewals`, ni la
 * séparation cibles-du-bras / cibles-des-clients : on rend 0 au lieu de laisser
 * passer un `undefined` qui deviendrait NaN à l'écran.
 *
 * Fenêtre de transition ≤ 1 h (le cron horaire réécrit la charge complète) :
 * pendant ce temps les nouvelles colonnes sont à 0 et le garde-fou de la carte
 * peut signaler « colonnes non emboîtées ». C'est assumé — un contrôle qui
 * s'allume à tort se voit et se résorbe seul, un NaN se lit comme un chiffre.
 */
export function normalizeAbArms(payload: AbArmsPayload): AbArmsPayload {
  const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return {
    startMs: payload.startMs,
    rows: payload.rows.map((r) => ({
      variant: r.variant,
      exposed: num(r.exposed),
      paywallViewers: num(r.paywallViewers),
      checkouts: num(r.checkouts),
      paid: num(r.paid),
      renewals: num(r.renewals),
      paidWithoutCheckout: num(r.paidWithoutCheckout),
      clientTargets: num(r.clientTargets),
      armTargets: num(r.armTargets),
      excludedFlippers: num(r.excludedFlippers),
      excludedFlippersMultiDevice: num(r.excludedFlippersMultiDevice),
      excludedFlippersSameDevice: num(r.excludedFlippersSameDevice),
      reattributedFlippers: num(r.reattributedFlippers),
    })),
    flipperAttribution: payload.flipperAttribution
      ? {
          viaCheckout: num(payload.flipperAttribution.viaCheckout),
          viaPaywall: num(payload.flipperAttribution.viaPaywall),
          buyersReattributed: num(payload.flipperAttribution.buyersReattributed),
          excludedBothFamilies: num(payload.flipperAttribution.excludedBothFamilies),
          excludedBothPaywalls: num(payload.flipperAttribution.excludedBothPaywalls),
          excludedNoEvidence: num(payload.flipperAttribution.excludedNoEvidence),
          buyersExcluded: num(payload.flipperAttribution.buyersExcluded),
        }
      : undefined,
    planFamilies: Array.isArray(payload.planFamilies)
      ? payload.planFamilies.filter(
          (f) => typeof f?.family === "string" && typeof f?.variant === "string",
        )
      : undefined,
  };
}

/**
 * Table `distinct_id → bras` — VOIE DE REPLI du rattachement revenu ↔ bras.
 * La voie primaire est `metadata.abVariant` sur le membership Whop ; ce repli
 * sert aux abonnements qui n'en portent pas, et sert surtout à DÉTECTER une
 * divergence entre les deux sources (un rattachement silencieusement faux est
 * pire qu'un rattachement absent).
 *
 * Volume : seuls les distinct_id qui ont ouvert un checkout ou porté un
 * abonnement depuis le début du test — les seuls qu'un membership Whop peut
 * porter (487 abonnements sur 487 couverts au 24/10/2026, ~1 500 lignes au lieu
 * de ~26 000 distinct_id stables).
 */
export interface AbPersonArmsPayload {
  rows: { distinctId: string; variant: string }[];
  /**
   * Vrai si la requête a atteint `AB_LOOKUP_LIMIT` : des lignes manquent, des
   * abonnements peuvent rester sans bras ou échapper au contrôle de
   * divergence. Absent d'un cache antérieur au correctif.
   */
  truncated?: boolean;
}

export interface CohortsPayload {
  segments: {
    key: string;
    cohorts: { cohort: string; size: number; retainedByWeek: number[] }[];
  }[];
}
export interface PredictorsPayload {
  total: number;
  totalConverted: number;
  behaviors: { key: string; n: number; converted: number }[];
}

// ─── C1 — Formes des agrégats du contrat élargi ──────────────────────────────

/** État d'instrumentation : un item par event du contrat + sondes de propriétés. */
export interface InstrumentationPayload {
  events: {
    name: string;
    category: string;
    persons: number;
    /** null quand l'event n'a JAMAIS été émis (pas d'epoch-0 trompeur). */
    firstSeenMs: number | null;
    /** Déclaré au contrat mais pas attendu émis (règle A1). */
    notYetEmitted: boolean;
    note?: string;
  }[];
  props: {
    key: string;
    onEvent: string;
    /** Nb d'events portant la propriété (0 = jamais vue). */
    present: number;
    notYetEmitted: boolean;
  }[];
}

/** Fiabilité du checkout par appareil + pertes (règle : question → décision). */
export interface CheckoutReliabilityPayload {
  rows: {
    device: string;
    checkouts: number;
    paid: number;
    divertedFree: number;
    /** Non payeurs restés sans suite APRÈS un échec de paiement (sous-ensemble de disparus). */
    failedPayment: number;
    /** Non payeurs disparus SANS aucune tentative de paiement. */
    disappeared: number;
    medPayMs: number | null;
    p90PayMs: number | null;
  }[];
}

/** Motifs d'échec de paiement au checkout (groupés par `decline_reason`). */
export interface CheckoutCausesPayload {
  rows: { cause: string; n: number }[];
}

/** Résultats de recherche de compte (handle_search_result groupé par `result`). */
export interface SearchResultsPayload {
  rows: { result: string; persons: number }[];
}

/**
 * Fiabilité des scans (scan_completed groupé par déclenchement × mode × result).
 * `reason` = baseline / scheduled_light / scheduled_full / manual_refresh (émis
 * server-side depuis le 28/07). scheduled_full détecte les désabonnements.
 */
export interface ScanReliabilityPayload {
  rows: { reason: string; mode: string; result: string; runs: number }[];
}

/** Latence perçue des scans par tranche d'abonnés du compte scanné. */
export interface ScanLatencyPayload {
  rows: { bucket: string; medianMs: number | null; p90Ms: number | null; n: number }[];
}

/**
 * Coût d'infrastructure des scans, ventilé LÉGER vs COMPLET (cost_usd, en $). Une
 * cible gratuite ne déclenche QUE des scans légers → son coût est le tarif léger,
 * pas le tarif complet, et il est en dollars, pas en euros. `withCost` = scans
 * portant un cost_usd exploitable : si 0, l'app n'émet pas encore le coût et la
 * carte le dit au lieu d'inventer un chiffre.
 */
export interface ScanCostPayload {
  rows: {
    kind: string;
    runs: number;
    withCost: number;
    sumCostUsd: number;
    avgCostUsd: number | null;
  }[];
}

/** Points de friction : rageclicks par page. */
export interface FrictionPayload {
  rows: { page: string; persons: number }[];
}

/**
 * Ventilation des rageclicks d'onboarding par ÉTAPE (onboarding_step). En attente
 * de l'émission côté app : tout tombe en '(inconnu)' tant que la propriété n'est
 * pas envoyée. La carte s'allume d'elle-même le jour où le numéro d'étape arrive.
 */
export interface FrictionByStepPayload {
  rows: { step: string; persons: number }[];
}

/** Compteur A4 : personnes internes exclues (marqueur is_internal / handles). */
export interface InternalExcludedPayload {
  persons: number;
  totalPersons: number;
}

/** B0a — activation produit par TYPE d'inscrit (payant / gratuit / sans accès). */
export interface ActivationPayload {
  rows: {
    segment: string;
    /** 1 = inscrit le 28/07 ou après (période où les trois groupes sont comparables). */
    recent: number;
    persons: number;
    targetAdded: number;
    firstAlert: number;
    usernameEntered: number;
  }[];
}

/** B3 — test A/B par variante de paywall (une personne = sa DERNIÈRE variante vue). */
export interface AbVariantsPayload {
  rows: {
    variant: string;
    exposed: number;
    checkouts: number;
    paid: number;
    /** Σ cibles ajoutées par les CLIENTS de la variante (→ cibles/client). */
    clientTargets: number;
  }[];
}

/** B3 — plan gratuit : usage réel, passage au payant, délai gratuit→checkout. */
export interface FreePlanPayload {
  /**
   * Personnes ayant REÇU la semaine offerte (`free_tier_started`). Ce n'est PAS
   * « ont choisi le gratuit » : l'event marque un octroi, émis aussi sur le
   * chemin des payants (cf QUERIES.freePlan).
   */
  signups: number;
  /** A fait ≥ 1 action produit (recherche / scan / cible). */
  used: number;
  /** Passés au payant (subscription_completed). */
  convertedPaid: number;
}

/**
 * La demande la plus importante : que vit un client à sa PREMIÈRE recherche
 * après paiement. Le paywall bloque la recherche AVANT paiement, donc le
 * premier `handle_search_result` d'un payant EST déjà sa recherche post-accès
 * (pas de fenêtre à calculer). Par personne payante : résultat de cette 1re
 * recherche + délai paiement→recherche. La ventilation dit combien tombent sur
 * un résultat exploitable (`found`) vs un mur (private / not_found / error).
 *
 * PAS mesurable ici : le taux de résiliation dans l'heure qui suit un échec.
 * `subscription_cancelled` n'est émis que pour 3 personnes (les vraies
 * résiliations vivent côté Whop, non rattachables à la personne PostHog). Le
 * champ `cancelJoinable` porte ce compte pour que la carte le dise au lieu de
 * bâtir un taux sur 3 cas. Voir [[churn-and-acquisition-bonus]].
 */
export interface FirstSearchAfterPayPayload {
  /** Payants MESURABLES : 1er paiement >= instr_start (recherche instrumentée). */
  paid: number;
  /** Payants EXCLUS : payés avant l'instrumentation → recherche non mesurable. */
  paidExcluded: number;
  /** Début d'instrumentation (1er handle_search_result), ms epoch. null si aucun. */
  instrStartMs: number | null;
  /** …payants mesurables avec au moins une recherche après paiement. */
  searched: number;
  /** Ventilation du résultat de la 1re recherche (exploitable = `found`). */
  results: { result: string; persons: number }[];
  /** Délai paiement→1re recherche, secondes. null si aucun couple valide. */
  medDelaySec: number | null;
  p90DelaySec: number | null;
  /** Payants rattachables à un subscription_cancelled (mesure la faisabilité, pas un taux). */
  cancelJoinable: number;
}

/**
 * Étapes du funnel de CONVERSION (chemin de monétisation), dans l'ORDRE ÉTABLI
 * EMPIRIQUEMENT (diagnostic A6, médiane des délais depuis l'inscription) :
 * paywall (1 s) précède le checkout (18 s) et l'abonnement (97 s). L'ancien
 * ordre plaçait target_added (64 s) et first_alert (~14 h) AVANT le paywall —
 * les taux séquentiels calculés dessus étaient faux. Les jalons d'activation
 * (recherche, cible, alerte) ne sont PAS sur le chemin de monétisation : ils
 * vivent dans predictors / timeToValue, pas ici. Mêmes clés pour l'atteinte
 * brute (funnelGlobal) et le séquentiel (funnelSequential) → comparables côte à côte.
 */
export const FUNNEL_STEP_KEYS = [
  "visit",
  "signup_completed",
  "paywall_viewed",
  "checkout_started",
  "subscription_completed",
] as const;

/** Étapes de time-to-value (l'UI mappe ces clés vers des libellés + budgets). */
export const TTV_STEP_KEYS = [
  "signup_to_target",
  "target_to_alert",
  "alert_to_payment",
] as const;

/** Comportements testés comme prédicteurs d'abonnement. */
export const PREDICTOR_KEYS = [
  "squad",
  "alerts_3",
  "targets_2",
  "push_enabled",
  "referral_shared",
] as const;

// ─── Requêtes HogQL ──────────────────────────────────────────────────────────
// Toutes AGRÉGÉES (count/uniq/quantile + group by) : aucun event brut, aucune
// propriété nominative ne sort de PostHog.

/**
 * Un NOUVEL abonnement : `subscription_completed` hors renouvellement. L'event
 * est réémis à CHAQUE cycle ; `is_renewal` (émise depuis le 28/07) les sépare.
 * `!= 'true'` et non `= 'false'` : les events d'avant le 28/07 n'ont pas la
 * propriété et sont tous des premiers paiements.
 *
 * L'étape « clients » des funnels comptait TOUS les cycles : une personne
 * acquise avant la fenêtre qui y renouvelle était un « client » de l'étape, sans
 * être passée par aucune autre. Relevé du 03/12 (90 j) : 1 063 « clients » au
 * brut pour 955 nouveaux, l'écart de 108 étant fait de renouvellements seuls.
 * Même définition que `overview.subs`, `subsByMembership` et `newSubscribers`.
 */
const NEW_SUBSCRIPTION = `event = 'subscription_completed' AND ifNull(toString(properties.is_renewal), '') != 'true'`;

/**
 * Colonnes `uniqIf` d'ATTEINTE BRUTE d'étape (personnes distinctes ayant réalisé
 * l'étape, indépendamment des autres), réutilisées par les 3 variantes de funnel
 * de reach. NON monotone par nature — le paywall peut dépasser l'inscription
 * (visiteurs anonymes voyant l'offre sans signup). C'est une INFORMATION, pas une
 * erreur ; le tunnel séquentiel (funnelSequential) sert, lui, aux taux.
 * L'étape « clients » compte les NOUVEAUX abonnements (NEW_SUBSCRIPTION).
 */
const FUNNEL_COLUMNS = `
    uniqIf(person_id, event = '$pageview') AS visit,
    uniqIf(person_id, event = 'signup_completed') AS signup_completed,
    uniqIf(person_id, event = 'paywall_viewed') AS paywall_viewed,
    uniqIf(person_id, event = 'checkout_started') AS checkout_started,
    uniqIf(person_id, ${NEW_SUBSCRIPTION}) AS subscription_completed`;

/**
 * Restreint le balayage aux SEULS events que comptent les colonnes du funnel.
 * Sans elle, `overview`, `funnelGlobal` et `funnelSequential` lisaient TOUS
 * les events des 90 jours (autocapture, rageclicks, exceptions…) pour n'en
 * compter que cinq : le 2026-10-19 (≈ 3,1 M d'events), PostHog les coupait
 * toutes les trois en HTTP 504 « max execution time », au cron comme au
 * recalcul sur période (trafic de `marches`). `event` est dans la clé de tri
 * de la table : le filtre élague à la lecture. Résultat inchangé : chaque
 * `uniqIf` / `countIf` de ces requêtes porte déjà sur l'un de ces events.
 */
const FUNNEL_EVENTS = `
  AND event IN ('$pageview', 'signup_completed', 'paywall_viewed', 'checkout_started', 'subscription_completed')`;

/** Expression de segment robuste au vide/null (→ libellé explicite). */
function segExpr(prop: string): string {
  return `coalesce(nullIf(toString(${prop}), ''), '(inconnu)')`;
}

// ─── C1 — Instrumentation générée DEPUIS le contrat (aucune dérive) ───────────

/** Une paire (personnes, première émission) par event du contrat. */
const INSTRUMENTATION_EVENT_COLUMNS = CONTRACT_EVENTS.map((e) => {
  const a = eventAlias(e.name);
  return `    uniqIf(person_id, event = '${e.name}') AS n_${a},\n    minIf(timestamp, event = '${e.name}') AS f_${a}`;
}).join(",\n");

/**
 * Sondes de PRÉSENCE de propriétés — les 3 « pas encore émises » (règle A1) +
 * deux cas signalés par la maquette (result muet, distinct_id manquant). L'ordre
 * est stable : la shape lit par index.
 */
export const INSTRUMENTATION_PROP_PROBES: {
  key: string;
  onEvent: string;
  cond: string;
  notYetEmitted: boolean;
}[] = [
  // isNotNull (et NON `toString(x) != ''`) : `toString(NULL)` rend 'null' (non
  // vide) et ferait passer une propriété ABSENTE pour présente (faux positif
  // vérifié en prod : app_version « présente » sur 30k events alors qu'absente).
  ...CONTRACT_PROPERTIES.map((p) => ({
    key: p.name,
    onEvent: p.onEvent,
    // `cond` explicite quand le gabarit ne suffit pas : propriété de PERSONNE,
    // ou nom qui exige la notation entre crochets (préfixe `$`).
    cond:
      p.cond ??
      (p.onEvent === "*"
        ? `isNotNull(properties.${p.name})`
        : `event = '${p.onEvent}' AND isNotNull(properties.${p.name})`),
    notYetEmitted: p.notYetEmitted === true,
  })),
];
const INSTRUMENTATION_PROP_COLUMNS = INSTRUMENTATION_PROP_PROBES.map(
  (p, i) => `    countIf(${p.cond}) AS p_${i}`,
).join(",\n");

/**
 * Échec d'un paiement AU CHECKOUT (prédicat HogQL) — partagé par la fiabilité
 * du checkout et ses motifs, pour qu'ils parlent des mêmes personnes.
 *
 * `payment_failed` (client) est MORT depuis le 28/07/2026 01:09, et ce n'était
 * qu'un timeout de confirmation (`reason = no_confirmation_60s`), pas un refus.
 * Le relais est `subscription_payment_failed`, émis par le BACKEND Snytch ~5 s
 * après le webhook Whop `payment.failed`, depuis le 28/07 14:21. Tant que le hub
 * lisait l'ancien nom, « échec resté sans suite » valait 0.
 *
 * L'event vivant porte UNE ligne par tentative, renouvellements compris :
 * `billing_reason` garde le 1er paiement (`subscription_create`, `one_time` =
 * le pass) et écarte le cycle (`subscription_cycle`). Recoupé sur 27/09→26/10 :
 * 139 personnes nouvelles refusées au 1er paiement, le chiffre de Whop.
 *
 * L'union garde l'ancien nom : les deux ne se chevauchent pas, et une période
 * libre d'avant le 28/07 ne retombe pas à 0.
 */
const CHECKOUT_PAYMENT_FAILED = `(event = 'payment_failed' OR (event = 'subscription_payment_failed' AND toString(properties.billing_reason) IN ('subscription_create', 'one_time')))`;

/**
 * Jeu de requêtes HogQL construit PAR PROJET. `notCounted` (clauses d'exclusion
 * cumulées : comptes internes — règle A4 — ET sessions à bras d'A/B forcé) et
 * `internalMarker` (l'expression POSITIVE, pour compter les exclus) sont injectés
 * ici, en UN seul endroit : toute requête écarte les deux, sauf `internalExcluded`
 * qui dénombre les internes exprès.
 *
 * `internalMarker` ne couvre QUE les internes : le compteur « comptes internes
 * exclus » resterait honnête si on y ajoutait les sessions forcées, il mentirait
 * sur ce qu'il compte.
 */
/**
 * `window` remplace le prédicat temporel de TOUTES les requêtes (37 sites, un
 * seul motif). Passé `undefined`, le SQL est celui du cron, à l'octet près.
 *
 * ⚠️ La fenêtre est un PRÉDICAT COMPLET, pas une borne : les requêtes à plage
 * libre ont besoin d'une borne HAUTE, que les 90 jours glissants n'avaient pas.
 * Injecter seulement un début aurait laissé passer tout ce qui suit la fin de
 * la période demandée.
 */
export function buildQueries(
  notCounted: string,
  internalMarker: string,
  window: string = DEFAULT_WINDOW,
  /**
   * La MÊME fenêtre, exprimée sur la colonne `t_first_sub` (la date du premier
   * abonnement). Obligatoire dès que `window` n'est pas le défaut : la déduire
   * par substitution de texte dans le prédicat serait une chirurgie qui casse en
   * silence le jour où le prédicat change de forme.
   */
  windowOnFirstSub?: string,
  /**
   * L'`experiment_id` que lisent les six requêtes `ab*`, choisi AVANT par
   * `pickCurrentAbExperiment` (cf abExperimentCte). Omis ou `null` : aucun test
   * de paywall, les cartes A/B sortent vides — jamais un id deviné ici.
   */
  abExperiment: string | null = null,
) {
  const WINDOW = window;
  const fenetree = window !== DEFAULT_WINDOW;
  const AB_EXPERIMENT_CTE = abExperimentCte(abExperiment);

  /**
   * ⚠️ LES REQUÊTES D'A/B TEST NE SE FENÊTRENT PAS COMME LES AUTRES.
   *
   * Leur balayage extérieur doit RESTER sur 90 jours : c'est lui qui fournit
   * `t_first_sub`, le tout premier abonnement d'une personne, seule chose qui
   * sépare un nouveau client d'un renouvellement. Mesuré en prod le 06/09 sur
   * une fenêtre de sept jours : 58 personnes sur 203 ont leur premier
   * abonnement HORS de la fenêtre. Rétrécir le balayage les aurait toutes
   * comptées comme des clients de la semaine — une surestimation de 29 %.
   *
   * Ce qui suit la fenêtre, ce sont les COMPTEURS :
   *  - `AB_MEASURE` borne les expositions (paywalls, checkouts, abonnements) ;
   *  - `AB_ACQUIRED` borne la DATE D'ACQUISITION, pas l'activité : « nouveaux
   *    clients de la période » = ceux dont le premier abonnement TOMBE dedans,
   *    pas ceux qui ont un abonnement actif dedans.
   */
  const AB_MEASURE = fenetree
    ? `timestamp >= ab_start AND ${window}`
    : `timestamp >= ab_start`;
  if (fenetree && !windowOnFirstSub) {
    throw new Error(
      "buildQueries : une fenêtre personnalisée exige windowOnFirstSub, sinon les renouvellements passent pour des nouveaux clients.",
    );
  }
  /**
   * PREMIÈRE RECHERCHE APRÈS PAIEMENT — même piège que les requêtes A/B.
   * `subscription_completed` est réémis à CHAQUE renouvellement : rétrécir le
   * balayage ferait d'un renouvellement de la période le « premier paiement »,
   * et la « première recherche » serait celle d'un client installé depuis des
   * semaines. Le balayage reste donc sur 90 jours (il porte le vrai premier
   * paiement et la recherche qui le suit, même tombée après la fin de la
   * période) ; c'est la COHORTE qui suit la fenêtre : les payants dont le
   * premier paiement tombe dedans.
   */
  const FSP_COHORT = fenetree
    ? `t_first_sub >= instr_start AND ${windowOnFirstSub}`
    : `t_first_sub >= instr_start`;
  const FSP_EXCLUDED = fenetree
    ? `t_first_sub < instr_start AND ${windowOnFirstSub}`
    : `t_first_sub < instr_start`;
  const AB_ACQUIRED = fenetree
    ? `t_first_sub >= ab_start AND ${windowOnFirstSub}`
    : `t_first_sub >= ab_start`;
  /**
   * Personne ASSIGNÉE et présente DANS la période. C'est le dénominateur des
   * taux « par assigné » : le laisser sur 90 jours pendant que les numérateurs
   * suivent la fenêtre écraserait tous les taux — le défaut exact qui vient
   * d'être corrigé sur le coût d'acquisition de l'onglet Rétention.
   *
   * La STABILITÉ du bras, elle, continue de se juger sur 90 jours : avoir
   * changé de bras est un fait historique, pas une activité de la période.
   */
  const AB_ARMED_IN = fenetree ? `${AB_ARMED} AND ${window}` : AB_ARMED;
  const AB_PAYWALL = `event = 'paywall_viewed' AND ${AB_MEASURE}`;
  const AB_BOUGHT = `event = 'subscription_completed' AND ${AB_MEASURE} AND toString(properties.plan) != ''`;
  // Construit DEHORS du littéral de requête : une backtick imbriquée refermerait
  // le template et le SQL deviendrait du TypeScript invalide (déjà vu deux fois
  // sur ce fichier, dont une dans un simple commentaire SQL).
  const AB_TARGET_TS = dedupedTimestamps("target_added", ` AND ${AB_MEASURE}`);
  /**
   * TABLE « FAMILLE DE PLAN → BRAS », apprise à chaque requête des personnes à
   * bras STABLE ayant ouvert un checkout depuis le début du test. Une entrée =
   * `famille=bras=personnes_du_bras=personnes_total`. Jugée sur TOUT le test,
   * jamais sur la période : ce qu'un bras vend est un fait du test, pas de la
   * semaine regardée (même règle que la stabilité du bras).
   */
  const AB_FAMILY_CTE = `(SELECT groupArray(concat(fam, '=', arm, '=', toString(n_arm), '=', toString(n_tot))) FROM (
        SELECT fam, argMax(bras, n) AS arm, max(n) AS n_arm, sum(n) AS n_tot FROM (
          SELECT fam, bras, count() AS n FROM (
            SELECT person_id,
              argMaxIf(toString(properties.experiment_variant), timestamp, ${AB_ARMED}) AS bras,
              groupUniqArrayIf(${planFamilySql("properties.plan")}, ${AB_CHECKOUT_PLAN}) AS fams
            FROM events
            WHERE ${DEFAULT_WINDOW}${notCounted}
            GROUP BY person_id
            HAVING ${AB_N_ARMS} = 1
          )
          ARRAY JOIN fams AS fam
          WHERE fam != ''
          GROUP BY fam, bras
        )
        GROUP BY fam
        HAVING n_tot >= ${AB_FAMILY_MIN_PERSONS} AND n_arm >= ${AB_FAMILY_MIN_SHARE} * n_tot
     )) AS ab_fam_map`;

  return {
  /**
   * Série quotidienne : visiteurs uniques, inscriptions, abonnements. Bucketisée
   * sur le fuseau EUROPE/PARIS (et non UTC) : c'est le jour « métier » de l'équipe
   * et surtout la base des JOURS SOLO (attribution A3), où le jour de publication
   * (postDate à minuit UTC+1) DOIT coïncider avec le jour des inscriptions.
   *
   * `subs` = NOUVEAUX abonnés seulement. `subscription_completed` est réémis à
   * CHAQUE cycle par le lot serveur ; la propriété `is_renewal` (émise depuis le
   * 28/07 01:09 UTC, présente sur 100 % des events depuis) sépare les deux. Sans
   * ce filtre, une journée faite de renouvellements affichait des « nouveaux
   * clients » qui n'en étaient pas, et la série divergeait de Whop (04/08 : 8
   * personnes côté PostHog pour 2 nouveaux clients Whop).
   *
   * `!= 'true'` et NON `= 'false'` : les events antérieurs au 28/07 n'ont pas la
   * propriété et sont tous des premiers paiements — un `= 'false'` effacerait
   * tout l'historique d'avant l'instrumentation.
   *
   * ⚠️ Défaut résiduel MESURÉ en prod le 08/08 (jointure `properties.membership_id`
   * ↔ `whopPayments.billingReason`) : le chemin TEMPS RÉEL a étiqueté
   * `is_renewal=false` deux renouvellements (06/08 05:27 et 07/08 20:15) ; le lot
   * de 06:00 UTC, lui, étiquette juste. Reste donc ≤ 1 faux « nouveau » par jour,
   * sous le seuil du contrôle croisé et sans effet sur la courbe « Clients
   * payants », qui vient de Whop.
   */
  overview: `
SELECT toStartOfDay(timestamp, 'Europe/Paris') AS d,
       uniqIf(person_id, event = '$pageview') AS visitors,
       uniqIf(person_id, event = 'signup_completed') AS signups,
       uniqIf(person_id, event = 'checkout_started') AS checkouts,
       uniqIf(person_id, event = 'subscription_completed'
              AND ifNull(toString(properties.is_renewal), '') != 'true') AS subs
FROM events
WHERE ${WINDOW}${FUNNEL_EVENTS}${notCounted}
GROUP BY d
ORDER BY d
LIMIT 10000`,
  // Subs par (jour Paris, membership_id) — la clé qui rend l'écart EXPLICABLE.
  // Personnes distinctes par membership : un retry serveur qui ré-émet l'event
  // pour le même membership compte 1 ici et se réconcilie ensuite au jour de
  // son paiement Whop (module pur lib/analytics-hub).
  //
  // ⚠️ Le `LIMIT` explicite n'est pas décoratif. Sans lui, PostHog tronque
  // SILENCIEUSEMENT à 100 lignes, et l'`ORDER BY d` étant ascendant, ce sont les
  // jours RÉCENTS qui tombent. Relevé en prod le 2026-08-29 : exactement 100
  // lignes, dernier jour 2026-08-24 — la réconciliation ne voyait plus aucun sub
  // depuis le 25/08 et rangeait TOUS les clients Whop en « paiement sans event »
  // (2 le 25/08, 6 le 26, 8 le 27, 16 le 28), fabriquant un jour divergent de
  // plus chaque jour. Le piège est tenu par lib/posthog-person-counters.test.ts.
  subsByMembership: `
SELECT formatDateTime(toStartOfDay(timestamp, 'Europe/Paris'), '%Y-%m-%d') AS d,
       ifNull(toString(properties.membership_id), '') AS membership_id,
       uniq(person_id) AS persons
FROM events
WHERE event = 'subscription_completed'
  AND ifNull(toString(properties.is_renewal), '') != 'true'
  AND ${WINDOW}${notCounted}
GROUP BY d, membership_id
ORDER BY d
LIMIT 10000`,

  /**
   * Nouveaux abonnés de la fenêtre, en PERSONNES — le côté PostHog du contrôle
   * « Clients dashboard vs Whop ». Ce contrôle lisait l'atteinte brute du funnel
   * (`uniqIf(person_id, subscription_completed)`), qui compte AUSSI les
   * renouvellements : la fenêtre glisse, les clients acquis avant son début en
   * sortent côté Whop (« antérieur à l'instrumentation ») mais leurs
   * renouvellements y restent côté PostHog. Relevé du 2026-12-03 : 1 063
   * personnes au brut, 955 hors renouvellement, 940 côté Whop — l'écart de 124
   * qui suspendait les chiffres par client était à 109 fait de renouvellements.
   * Même filtre que `overview.subs` et `subsByMembership`, donc même définition
   * que la réconciliation par membership.
   *
   * Les trois autres colonnes disent ce que vaut la Σ de `overview.subs` (une
   * personne y compte une fois PAR JOUR où elle émet) : `persons + extra_days`.
   * Relevé du 03/12 : 955 personnes, 266 jours en plus, portés par 181
   * personnes vues plusieurs jours — 93 à plusieurs abonnements, 88 à un seul.
   * Même bucket Paris que `overview`, sans quoi l'identité ne tiendrait pas.
   */
  newSubscribers: `
SELECT count() AS persons,
       sum(n_days) - count() AS extra_days,
       countIf(n_days >= 2) AS multi_day,
       countIf(n_days >= 2 AND n_mem = 1) AS multi_day_one_membership
FROM (
  SELECT person_id,
         uniq(toStartOfDay(timestamp, 'Europe/Paris')) AS n_days,
         uniqIf(toString(properties.membership_id),
                ifNull(toString(properties.membership_id), '') != '') AS n_mem
  FROM events
  WHERE event = 'subscription_completed'
    AND ifNull(toString(properties.is_renewal), '') != 'true'
    AND ${WINDOW}${notCounted}
  GROUP BY person_id
)`,

  /**
   * Funnel GLOBAL — atteinte d'étape (personnes distinctes ayant réalisé chaque
   * étape), pas un funnel séquentiel strict : une étape peut donc dépasser la
   * précédente si le produit permet de la court-circuiter. L'UI le dit.
   */
  funnelGlobal: `
SELECT 'global' AS seg,${FUNNEL_COLUMNS}
FROM events
WHERE ${WINDOW}${FUNNEL_EVENTS}${notCounted}`,

  /**
   * Funnel SÉQUENTIEL (chemin de monétisation) — sous-ensemble STRICT : l'étape k
   * ne compte que les personnes ayant franchi TOUTES les étapes amont. Monotone
   * PAR CONSTRUCTION (aucune étape ne peut dépasser la précédente) → c'est LUI qui
   * porte les taux de conversion. Diffère de l'atteinte brute (funnelGlobal) : les
   * abonnés sans checkout/paywall tracké n'y figurent pas — l'écart entre les deux
   * vues est justement l'information (ex. paiement sans checkout tracké).
   */
  funnelSequential: `
SELECT 'global' AS seg,
  countIf(b_visit) AS visit,
  countIf(b_visit AND b_signup) AS signup_completed,
  countIf(b_visit AND b_signup AND b_paywall) AS paywall_viewed,
  countIf(b_visit AND b_signup AND b_paywall AND b_checkout) AS checkout_started,
  countIf(b_visit AND b_signup AND b_paywall AND b_checkout AND b_sub) AS subscription_completed
FROM (
  SELECT person_id,
    countIf(event = '$pageview') > 0 AS b_visit,
    countIf(event = 'signup_completed') > 0 AS b_signup,
    countIf(event = 'paywall_viewed') > 0 AS b_paywall,
    countIf(event = 'checkout_started') > 0 AS b_checkout,
    countIf(${NEW_SUBSCRIPTION}) > 0 AS b_sub
  FROM events
  WHERE ${WINDOW}${FUNNEL_EVENTS}${notCounted}
  GROUP BY person_id
)`,

  funnelSource: `
SELECT ${segExpr("person.properties.source")} AS seg,${FUNNEL_COLUMNS}
FROM events
WHERE ${WINDOW}${notCounted}
GROUP BY seg
ORDER BY visit DESC
LIMIT ${SEGMENT_LIMIT}`,

  funnelLanguage: `
SELECT ${segExpr("person.properties.language")} AS seg,${FUNNEL_COLUMNS}
FROM events
WHERE ${WINDOW}${notCounted}
GROUP BY seg
ORDER BY visit DESC
LIMIT ${SEGMENT_LIMIT}`,

  /**
   * Funnel par PAYS DU VISITEUR — l'entonnoir complet, coupé par géographie.
   *
   * Lu sur la propriété d'EVENT (`properties['$geoip_country_name']`, posée par
   * GeoIP à l'INGESTION), et surtout PAS sur la personne. La distinction n'est
   * pas cosmétique : `funnelSource` et `funnelLanguage` segmentent sur
   * `person.properties` et rendent 100 % et 84 % d'« inconnu » sur les visiteurs,
   * parce que l'app pose ces propriétés à l'INSCRIPTION — après les pageviews.
   * Sondé avant d'écrire cette requête (#132) : 550 516 events portent le pays,
   * dont 304 sur `subscription_completed` pour 161 personnes, soit ~2 events par
   * personne (double instrumentation client + serveur) — la couverture tient
   * jusqu'en bas du funnel.
   *
   * Chaque étape est donc attribuée au pays de SON event. Une personne qui
   * change de pays entre sa visite et son achat compte dans les deux — c'est le
   * sens voulu (« d'où vient le trafic »), pas un défaut.
   *
   * Notation entre crochets : le nom commence par `$`, l'accès par point est
   * ambigu en HogQL.
   */
  funnelCountry: `
SELECT ${COUNTRY_SEGMENT} AS seg,${FUNNEL_COLUMNS}
FROM events
WHERE ${WINDOW}${notCounted}
  AND NOT (${SERVER_COPY})
GROUP BY seg
ORDER BY visit DESC
LIMIT ${COUNTRY_LIMIT}`,

  /**
   * FUNNEL PAR PAYS, ATTRIBUÉ PAR PERSONNE — le seul qui compte des CLIENTS.
   *
   * ⚠️ CE N'EST PAS UN DOUBLON de `funnelCountry`. Celui-là attribue CHAQUE
   * ÉTAPE au pays de SON event, ce qui est le bon sens pour « d'où vient le
   * trafic » — mais l'achat est émis côté SERVEUR, donc géolocalisé au
   * datacenter et écarté par le filtre anti-copie-serveur. Résultat mesuré en
   * prod le 11/09/2026 : 14 `subscription_completed` portent un pays, contre
   * 450 clients chez Whop. La dernière colonne de `funnelCountry` ne peut donc
   * pas servir de numérateur, et un taux de conversion par pays en est
   * inatteignable.
   *
   * Ici, on regroupe D'ABORD par PERSONNE : son pays est lu sur ses events
   * CLIENT (géoIP réel), puis on compte SES étapes — achat compris, d'où qu'il
   * soit émis. C'est exactement le patron de `abOffers`, qui compte 170 clients
   * là où le funnel filtré n'en voyait aucun.
   *
   * Une personne sans AUCUN event client n'a pas de pays : elle tombe sous
   * « (inconnu) », ligne VISIBLE plutôt que répartie — la répartir inventerait
   * une géographie.
   *
   * Le pays retenu est celui de son DERNIER event client (`argMaxIf`) : une
   * personne qui déménage ou voyage est rangée là où elle a fini, pas là où
   * elle a commencé. Un choix, pas une évidence — mais il faut en faire un, et
   * celui-ci va avec « le pays où elle a acheté ».
   */
  countryPersons: `
SELECT if(pays = '', '(inconnu)', pays) AS seg,
       countIf(n_visit > 0) AS visit,
       countIf(n_signup > 0) AS signup_completed,
       countIf(n_paywall > 0) AS paywall_viewed,
       countIf(n_checkout > 0) AS checkout_started,
       countIf(n_sub > 0) AS subscription_completed
FROM (
  SELECT person_id,
         argMaxIf(${COUNTRY_SEGMENT}, timestamp, NOT (${SERVER_COPY})) AS pays,
         countIf(event = '$pageview' AND NOT (${SERVER_COPY})) AS n_visit,
         countIf(event = 'signup_completed') AS n_signup,
         countIf(event = 'paywall_viewed' AND NOT (${SERVER_COPY})) AS n_paywall,
         countIf(event = 'checkout_started' AND NOT (${SERVER_COPY})) AS n_checkout,
         countIf(${NEW_SUBSCRIPTION}) AS n_sub
  FROM events
  WHERE ${WINDOW}${notCounted}
  GROUP BY person_id
)
GROUP BY seg
ORDER BY visit DESC
LIMIT ${COUNTRY_LIMIT}`,

  /**
   * RÉPARTITION CLIENT / SERVEUR par étape du funnel — le contrôle qui rend le
   * filtre géo lisible, et vérifiable.
   *
   * GeoIP géolocalise l'IP de l'appel. Un event émis par le BACKEND porte donc
   * l'IP du datacenter, pas celle du visiteur : relevé en prod le 30/08, avant
   * filtre, l'Indonésie affichait 58 visiteurs pour 4 243 inscrits et 160
   * clients sur 161 — 86 % de toutes les inscriptions du site sur une ligne à 58
   * visiteurs.
   *
   * On compte les PERSONNES et pas seulement les events, parce que c'est la
   * question qui décide : si une étape n'était émise QUE côté serveur, la
   * filtrer VIDERAIT sa colonne pour tous les pays. `persons_client` répond
   * directement ; un compteur d'events ne l'aurait pas fait, le funnel comptant
   * des personnes.
   */
  /**
   * Trafic par JOUR et par PAYS — les sous-lignes du détail dépliable.
   *
   * Trois colonnes seulement, et c'est délibéré : ce sont les trois étapes dont
   * la couverture client est de 100 % (relevé du 30/08 : visiteurs, paywall et
   * checkouts à 100 %, inscriptions à 32,5 %, clients à 8,5 %). Les colonnes
   * argent ne sont pas ventilables par pays du tout — Whop ne porte aucun pays.
   *
   * Copies serveur exclues, pour la même raison que `funnelCountry` : elles
   * portent l'IP du datacenter. Sans ce filtre, l'Indonésie absorbait 86 % des
   * inscriptions du site sur une ligne à 58 visiteurs.
   */
  countryDaily: `
SELECT formatDateTime(toStartOfDay(timestamp, 'Europe/Paris'), '%Y-%m-%d') AS d,
       ${COUNTRY_SEGMENT} AS pays,
       uniqIf(person_id, event = '$pageview') AS visitors,
       uniqIf(person_id, event = 'signup_completed') AS signups,
       uniqIf(person_id, event = 'checkout_started') AS checkouts
FROM events
WHERE event IN ('$pageview', 'signup_completed', 'checkout_started')
  AND timestamp >= now() - INTERVAL ${DAY_DETAIL_DAYS} DAY${notCounted}
  AND NOT (${SERVER_COPY})
GROUP BY d, pays
ORDER BY d DESC, visitors DESC
LIMIT 10000`,

  serverSideSplit: `
SELECT event,
       uniq(person_id) AS persons_total,
       uniqIf(person_id, NOT (${SERVER_COPY})) AS persons_client,
       count() AS events_total,
       countIf(${SERVER_COPY}) AS events_server
FROM events
WHERE event IN ('$pageview', 'signup_completed', 'paywall_viewed', 'checkout_started', 'subscription_completed')
  AND ${WINDOW}${notCounted}
GROUP BY event
ORDER BY events_total DESC
LIMIT 100`,

  /**
   * Délais médians/p90 (en secondes) entre les jalons d'activation, par personne.
   * Un delta n'entre dans le quantile que si les DEUX jalons existent pour la
   * personne ET que l'aval suit l'amont (delta > 0).
   *
   * ⚠️ Le garde-fou de PRÉSENCE (has_*) est indispensable : `minIf` rend l'epoch 0
   * (1970-01-01), et NON null, quand aucun event ne matche. Un jalon AMONT manquant
   * donnerait alors `dateDiff(1970, aujourd'hui)` ≈ 20 000 j — un delta faussement
   * POSITIF que le seul filtre `> 0` laisserait passer (il n'exclut que le jalon
   * AVAL manquant, qui rend un delta négatif). On gate donc chaque delta à NULL
   * hors des deux jalons présents, puis on conserve `> 0` pour l'ordre chronologique.
   */
  timeToValue: `
SELECT
  quantileIf(0.5)(d_signup_target, d_signup_target > 0) AS m_signup_target,
  quantileIf(0.9)(d_signup_target, d_signup_target > 0) AS p_signup_target,
  countIf(d_signup_target > 0) AS n_signup_target,
  quantileIf(0.5)(d_target_alert, d_target_alert > 0) AS m_target_alert,
  quantileIf(0.9)(d_target_alert, d_target_alert > 0) AS p_target_alert,
  countIf(d_target_alert > 0) AS n_target_alert,
  quantileIf(0.5)(d_alert_payment, d_alert_payment > 0) AS m_alert_payment,
  quantileIf(0.9)(d_alert_payment, d_alert_payment > 0) AS p_alert_payment,
  countIf(d_alert_payment > 0) AS n_alert_payment
FROM (
  SELECT
    if(has_signup > 0 AND has_target > 0, dateDiff('second', t_signup, t_target), NULL) AS d_signup_target,
    if(has_target > 0 AND has_alert > 0, dateDiff('second', t_target, t_alert), NULL) AS d_target_alert,
    if(has_alert > 0 AND has_sub > 0, dateDiff('second', t_alert, t_sub), NULL) AS d_alert_payment
  FROM (
    SELECT person_id,
      minIf(timestamp, event = 'signup_completed') AS t_signup,
      minIf(timestamp, event = 'target_added') AS t_target,
      minIf(timestamp, event = 'first_alert_received') AS t_alert,
      minIf(timestamp, event = 'subscription_completed') AS t_sub,
      countIf(event = 'signup_completed') AS has_signup,
      countIf(event = 'target_added') AS has_target,
      countIf(event = 'first_alert_received') AS has_alert,
      countIf(event = 'subscription_completed') AS has_sub
    FROM events
    WHERE ${WINDOW}${notCounted}
    GROUP BY person_id
  )
)`,

  /**
   * Conversion par variante de paywall : population = personnes ayant VU un
   * paywall ; variante = la DERNIÈRE vue (argMax) ; converti = a un
   * subscription_completed sur la fenêtre.
   */
  paywall: `
SELECT ${segExpr("variant")} AS seg, count() AS n, countIf(subscribed > 0) AS converted
FROM (
  SELECT person_id,
    argMaxIf(properties.variant, timestamp, event = 'paywall_viewed') AS variant,
    countIf(event = 'subscription_completed') AS subscribed,
    countIf(event = 'paywall_viewed') AS viewed
  FROM events
  WHERE ${WINDOW}${notCounted}
    AND event IN ('paywall_viewed', 'subscription_completed')
  GROUP BY person_id
)
WHERE viewed > 0
GROUP BY seg
ORDER BY n DESC
LIMIT ${SEGMENT_LIMIT}`,

  /**
   * Conversion par PAYWALL (paywall_id) — l'app a 7 emplacements mais `variant`
   * n'en distingue que 2.
   *
   * FENÊTRE ANCRÉE SUR LA PREMIÈRE ÉMISSION de `paywall_id` (vérifié prod :
   * 29/07 16:24 Paris). Sans cet ancrage, les 90 jours ramènent tout
   * l'historique d'avant l'instrumentation en '(inconnu)' — 649 personnes sur
   * 814, soit une carte à 80 % illisible qui donne l'impression d'un défaut
   * d'émission alors que la propriété marche. Même parti que
   * `firstSearchAfterPay`, qui s'ancre déjà sur son début d'instrumentation.
   * `started` remonte l'horodatage pour que l'UI DISE sur quoi elle porte.
   */
  paywallById: `
SELECT ${segExpr("paywall_id")} AS seg, count() AS n, countIf(subscribed > 0) AS converted, min(started) AS started
FROM (
  SELECT person_id,
    argMaxIf(properties.paywall_id, timestamp, event = 'paywall_viewed') AS paywall_id,
    countIf(event = 'subscription_completed') AS subscribed,
    countIf(event = 'paywall_viewed') AS viewed,
    (SELECT min(timestamp) FROM events
      WHERE isNotNull(properties.paywall_id)
        AND ${WINDOW}) AS started
  FROM events
  -- La BORNE HAUTE manquait : l'ancrage sur la 1re émission de paywall_id ne
  -- pose qu'un plancher. Sur les 90 jours glissants c'était sans effet (rien
  -- n'existe après « maintenant »), mais sur une plage libre tout ce qui suit
  -- la fin de la période entrait dans le compte.
  WHERE ${WINDOW}
    AND timestamp >= (SELECT min(timestamp) FROM events
      WHERE isNotNull(properties.paywall_id)
        AND ${WINDOW})${notCounted}
    AND event IN ('paywall_viewed', 'subscription_completed')
  GROUP BY person_id
)
WHERE viewed > 0
GROUP BY seg
ORDER BY n DESC
LIMIT ${SEGMENT_LIMIT}`,

  /**
   * TEST A/B par BRAS. `notCounted` écarte déjà les internes ET les sessions à
   * bras forcé (cf internalAccounts.notForcedExperimentClause) : une session de
   * QA n'est pas du trafic. Fenêtre ancrée sur la 1re émission de la propriété.
   * Le revenu par bras n'est PAS ici : la metadata `abVariant` du membership Whop
   * EXISTE (cf convex/whopApi) mais n'est quasiment jamais posée — 1 membership
   * sur 47 en prod au 08/08 (mem_9DufjkSMZ6ipdb, créé le 04/08, bras soft). Le
   * rattachement d'un paiement à un bras reste donc l'exception, via cette
   * metadata ou le repli `distinctId` ; un bras sans abonnement rattaché affiche
   * un tiret plutôt qu'un revenu inventé.
   *
   * Trois pièges, tous corrigés ici et à ne pas réintroduire :
   *   1. `exposed` compte les ASSIGNÉS, pas les gens qui ont vu un paywall (en
   *      prod : 24 assignés pour 11 qui l'ont vu). Bon dénominateur d'un taux
   *      « par assigné » (intention de traiter), faux pour un taux de complétion
   *      — d'où `paywall_viewers`, exposé à côté.
   *   2. `subscription_completed` est réémis à CHAQUE cycle par le serveur : sans
   *      distinguer le 1er abonnement, un renouvellement comptait comme une
   *      conversion du bras (cas réel : un abonné du 29/07 « converti » le 05/08).
   *   3. Les cibles doivent être celles des CLIENTS après paiement, pas celles de
   *      tout le bras : mélanger les deux donnait 14 cibles pour 1 client.
   *   4. Une personne dont le bras a CHANGÉ en cours de route (deux valeurs
   *      d'`experiment_variant`, critère de DÉTECTION — jamais une liste, qui
   *      grossit, ni une fenêtre de date, qui jetterait la cohorte saine) n'est
   *      plus écartée d'office : la requête rend ses PREUVES (`ck_key` : bras des
   *      familles de plan ouvertes au checkout ; `pv_key` : bras de ses
   *      paywalls vus) et `shapeAbArms` la rattache par la règle de
   *      convex/abAttribution (`attributeFlipper`), ou l'écarte si rien n'est
   *      univoque. Les écartées restent comptées à part, sous leur DERNIÈRE
   *      étiquette. Le bras était tiré DEUX fois (navigateur puis serveur, cf
   *      `experiment_source`) ; le correctif du 08/08 a réduit ces bascules sans
   *      les éteindre.
   * Sortie PAR CLASSE de personnes (stables d'un bras, ou flippers de mêmes
   * preuves) : les classes partitionnent les personnes, leurs compteurs
   * s'additionnent dans `shapeAbArms`. Pour une personne stable les preuves sont
   * vidées — elles ne servent à rien et multiplieraient les lignes.
   * L'inner scanne 90 j (il faut le 1er abonnement historique) et chaque compteur
   * est borné à la fenêtre du test par `timestamp >= ab_start`.
   */
  abArms: `
WITH ${AB_EXPERIMENT_CTE},
     ${AB_FAMILY_CTE}
SELECT bras AS variant, stable,
  if(stable, [], ck_arms) AS ck_key,
  if(stable, [], pv_arms) AS pv_key,
  count() AS exposed,
  countIf(n_paywalls > 0) AS paywall_viewers,
  countIf(n_checkouts > 0) AS checkouts,
  countIf(n_subs > 0 AND ${AB_ACQUIRED}) AS paid,
  -- t_first_sub < ab_start reste HORS fenêtre, volontairement : être un
  -- renouvellement est un fait historique, pas une activité de la période. La
  -- période, elle, filtre déjà n_subs via AB_MEASURE.
  countIf(n_subs > 0 AND t_first_sub < ab_start) AS renewals,
  countIf(n_subs > 0 AND ${AB_ACQUIRED} AND n_checkouts = 0) AS paid_without_checkout,
  sum(if(n_subs > 0 AND ${AB_ACQUIRED}, arrayCount(x -> x >= t_first_sub, target_ts), 0)) AS client_targets,
  sum(length(target_ts)) AS arm_targets,
  -- Ventilation par NOMBRE D'APPAREILS, lue sur les seules écartées : un bras
  -- qui diverge entre deux $device_id est une fusion d'identités PostHog
  -- (attendue) ; sur un SEUL appareil, c'est l'app qui re-tire le bras — le
  -- seul signal actionnable.
  countIf(n_devices > 1) AS multi_device,
  min(started) AS started,
  any(fam_map) AS fam_map
FROM (
  SELECT person_id,
    -- Dernière étiquette : le bras d'une personne stable, la ligne sous laquelle
    -- une flipper écartée est rangée.
    argMaxIf(toString(properties.experiment_variant), timestamp, ${AB_ARMED}) AS bras,
    -- Un seul bras vu sur L'EXPÉRIENCE COURANTE = tirage tenu. Sans la borne
    -- par experiment_id, un passage v1 → v2 (bras re-tirés) comptait comme
    -- une bascule : ~24 des 52 exclusions mesurées le 22/08 étaient cet artefact.
    ${AB_N_ARMS} = 1 AS stable,
    ${AB_CHECKOUT_ARMS} AS ck_arms,
    ${AB_PAYWALL_ARMS} AS pv_arms,
    uniq(toString(properties.$device_id)) AS n_devices,
    countIf(event = 'paywall_viewed' AND ${AB_MEASURE}) AS n_paywalls,
    countIf(event = 'checkout_started' AND ${AB_MEASURE}) AS n_checkouts,
    countIf(event = 'subscription_completed' AND ${AB_MEASURE}) AS n_subs,
    -- 1er abonnement sur TOUTE la fenêtre 90 j (pas seulement depuis le test) :
    -- c'est ce qui sépare un nouveau client d'un renouvellement. minIf sans
    -- correspondance rend l'epoch 0, jamais null → toujours gardé par n_subs > 0.
    minIf(timestamp, event = 'subscription_completed') AS t_first_sub,
    -- Cibles DÉDUPLIQUÉES : la double émission client+serveur doublait
    -- client_targets et arm_targets (1,85 cible/client affiché pour 0,93 réel).
    ${AB_TARGET_TS} AS target_ts,
    ab_start AS started,
    ab_fam_map AS fam_map
  FROM events
  WHERE ${DEFAULT_WINDOW}${notCounted}
  GROUP BY person_id
  HAVING countIf(${AB_ARMED_IN}) > 0
)
WHERE isNotNull(bras) AND bras != '' AND bras != 'NULL'
GROUP BY variant, stable, ck_key, pv_key
ORDER BY exposed DESC
LIMIT ${AB_CLASS_LIMIT}`,

  /**
   * TEST A/B par (BRAS × OFFRE SERVIE) — cf AbOffersPayload.
   *
   * Part des VUES DE PAYWALL, pas des assignations : l'offre n'existe pas avant.
   * Une personne qui a vu DEUX offres (elle traversait un changement de prix) est
   * inattribuable, exactement comme une personne à deux bras — et pour la même
   * raison : la comparaison ne tient que si chaque personne a subi UN traitement.
   * Elle n'est pas jetée en silence, elle sort en ligne `attribuee = 0`.
   *
   * `plan` et `prix` viennent de DEUX argMaxIf sur la même condition et la même
   * clé de tri : ils désignent donc le même event. La stabilité, elle, est
   * mesurée sur la clé COMBINÉE — un même prix sous deux plans reste un
   * changement d'offre.
   */
  abOffers: `
WITH ${AB_EXPERIMENT_CTE}
SELECT bras AS variant,
  if(attribuee, plan, '') AS plan_out,
  if(attribuee, prix, '') AS prix_out,
  attribuee,
  count() AS paywall_viewers,
  countIf(n_checkouts > 0) AS checkouts,
  countIf(n_subs > 0 AND ${AB_ACQUIRED}) AS paid,
  -- Hors fenêtre volontairement (cf abArms) : historique, pas activité.
  countIf(n_subs > 0 AND t_first_sub < ab_start) AS renewals,
  min(t_first_paywall) AS first_seen,
  max(t_last_paywall) AS last_seen
FROM (
  SELECT person_id,
    argMaxIf(toString(properties.experiment_variant), timestamp, ${AB_ARMED}) AS bras,
    argMaxIf(toString(properties.plan_preselected), timestamp, ${AB_PAYWALL}) AS plan,
    argMaxIf(toString(properties.price), timestamp, ${AB_PAYWALL}) AS prix,
    uniqIf(toString(properties.experiment_variant), ${AB_ARMED}) = 1
      AND uniqIf(concat(toString(properties.plan_preselected), '@', toString(properties.price)), ${AB_PAYWALL}) = 1
      AS attribuee,
    minIf(timestamp, ${AB_PAYWALL}) AS t_first_paywall,
    maxIf(timestamp, ${AB_PAYWALL}) AS t_last_paywall,
    countIf(event = 'checkout_started' AND ${AB_MEASURE}) AS n_checkouts,
    countIf(event = 'subscription_completed' AND ${AB_MEASURE}) AS n_subs,
    -- 1er abonnement sur TOUTE la fenêtre : c'est ce qui sépare un nouveau
    -- client d'un renouvellement (cf abArms).
    minIf(timestamp, event = 'subscription_completed') AS t_first_sub
  FROM events
  WHERE ${DEFAULT_WINDOW}${notCounted}
  GROUP BY person_id
  HAVING countIf(${AB_ARMED_IN}) > 0 AND countIf(${AB_PAYWALL}) > 0
)
WHERE isNotNull(bras) AND bras != '' AND bras != 'NULL'
GROUP BY variant, plan_out, prix_out, attribuee
ORDER BY variant, last_seen DESC
LIMIT ${OFFER_SEGMENT_LIMIT}`,

  /**
   * TEST A/B par (BRAS × PLAN ACHETÉ) — cf AbPurchasesPayload.
   *
   * Ne compte que les NOUVEAUX clients (1er abonnement après le début du test),
   * même définition que la colonne « Clients » de la carte des bras, et la MÊME
   * attribution des flippers (mêmes preuves, même règle dans
   * `shapeAbPurchases`) : sans elle, les deux tableaux compteraient deux
   * populations et leur écart passerait pour un défaut de mesure. Sortie par
   * (CLASSE × plan), comme `abArms`.
   *
   * `groupUniqArrayIf` + `arrayJoin` : une personne qui a acheté deux plans sort
   * sur DEUX lignes. C'est voulu — le mélange de plans est l'information — mais
   * ça interdit de sommer la colonne pour retrouver les clients du bras, d'où
   * `arm_clients` et `arm_multi_plan` rendus à côté.
   */
  abPurchases: `
WITH ${AB_EXPERIMENT_CTE},
     ${AB_FAMILY_CTE}
SELECT bras AS variant, stable, ck_key, pv_key,
  splitByChar('|', arrayJoin(paires))[1] AS plan_achete,
  splitByChar('|', arrayJoin(paires))[2] AS whop_plan_id,
  uniq(person_id) AS clients,
  any(class_clients) AS class_clients,
  any(class_multi) AS class_multi
FROM (
  SELECT person_id, bras, stable, ck_key, pv_key, paires,
    -- Totaux de la CLASSE, calculés AVANT l'éclatement par plan : après
    -- arrayJoin, une personne à deux plans serait comptée deux fois.
    count() OVER (PARTITION BY bras, stable, ck_key, pv_key) AS class_clients,
    countIf(length(plans) > 1) OVER (PARTITION BY bras, stable, ck_key, pv_key) AS class_multi
  FROM (
    SELECT person_id,
      argMaxIf(toString(properties.experiment_variant), timestamp, ${AB_ARMED}) AS bras,
      ${AB_N_ARMS} = 1 AS stable,
      -- Preuves vidées pour une personne stable : même découpage que abArms.
      if(stable, [], ${AB_CHECKOUT_ARMS}) AS ck_key,
      if(stable, [], ${AB_PAYWALL_ARMS}) AS pv_key,
      -- Le slug et l'identifiant Whop sont appariés DANS LA MÊME valeur : deux
      -- groupUniqArray séparés rendent des tableaux dédupliqués dont les index
      -- ne correspondent plus. Vérifié sur la prod, ça donnait le plan_id de
      -- l'hebdomadaire au mensuel — donc son prix.
      groupUniqArrayIf(
        concat(toString(properties.plan), '|', toString(properties.plan_id)),
        ${AB_BOUGHT}) AS paires,
      groupUniqArrayIf(toString(properties.plan), ${AB_BOUGHT}) AS plans,
      countIf(event = 'subscription_completed' AND ${AB_MEASURE}) AS n_subs,
      minIf(timestamp, event = 'subscription_completed') AS t_first_sub
    FROM events
    WHERE ${DEFAULT_WINDOW}${notCounted}
    GROUP BY person_id
    HAVING countIf(${AB_ARMED_IN}) > 0
  )
  WHERE n_subs > 0 AND ${AB_ACQUIRED}
    AND isNotNull(bras) AND bras != '' AND bras != 'NULL'
)
GROUP BY variant, stable, ck_key, pv_key, plan_achete, whop_plan_id
ORDER BY variant, clients DESC
LIMIT ${AB_CLASS_LIMIT}`,


  /**
   * `distinct_id → bras` pour le REPLI de rattachement (cf AbPersonArmsPayload).
   * Mêmes exclusions que `abArms` (internes, sessions à bras forcé) PLUS les
   * personnes à bras instable : leur revenu suit la règle flipper (`abFlippers`),
   * jamais cette table.
   *
   * ⚠️ DEUX CORRECTIONS du 24/10/2026, mesurées sur la prod :
   *  1. Elle listait TOUS les distinct_id des personnes stables (~26 000) et
   *     s'arrêtait à 10 000 sans le dire : 31 abonnements sans metadata ne
   *     trouvaient plus leur personne. Elle ne garde plus que les distinct_id
   *     qui ont ouvert un checkout ou porté un abonnement depuis le début du
   *     test — ceux que l'app pose sur le membership Whop (487 sur 487).
   *  2. Le bras se lisait PAR distinct_id : un distinct_id sans event armé (la
   *     copie serveur de `subscription_completed`) n'avait pas de bras. Il est
   *     désormais celui de la PERSONNE, posé sur tous ses distinct_id retenus.
   */
  abPersonArms: `
WITH ${AB_EXPERIMENT_CTE}
SELECT did AS distinct_id, bras AS variant FROM (
  SELECT person_id,
    argMaxIf(toString(properties.experiment_variant), timestamp, ${AB_ARMED}) AS bras,
    ${AB_N_ARMS} AS n_bras,
    groupUniqArrayIf(toString(distinct_id),
      event IN ('checkout_started', 'subscription_completed') AND timestamp >= ab_start) AS dids
  FROM events
  WHERE ${DEFAULT_WINDOW}${notCounted}
  GROUP BY person_id
  HAVING n_bras = 1 AND length(dids) > 0
)
ARRAY JOIN dids AS did
WHERE isNotNull(bras) AND bras != '' AND bras != 'NULL'
LIMIT ${AB_LOOKUP_LIMIT}`,

  /**
   * `distinct_id` des personnes à bras INSTABLE — la garde anti-flipper rendue
   * EXPLICITE, en test POSITIF.
   *
   * Sans elle, la seule matérialisation de la garde était l'ABSENCE d'une ligne
   * dans `abPersonArms` : elle ne pouvait donc mordre que sur la voie de repli,
   * et `metadata.abVariant ?? repli` la court-circuitait (cf convex/abAttribution.ts).
   * Une absence est de surcroît AMBIGUË — flipper écarté, jamais assigné, ou
   * payload tronqué ? Ici la présence dans la liste est un fait, pas une déduction.
   *
   * Une ligne par PERSONNE flipper (prod 24/10 : 282 personnes, 1 452
   * distinct_id), avec ses preuves : `shapeAbFlippers` lui applique la règle de
   * convex/abAttribution — la même que les colonnes — et rend, à côté de la
   * liste de garde, le bras de celles qu'elle sait rattacher. Le revenu suit
   * ainsi la personne, pas l'étiquette posée sur l'abonnement. Le `LIMIT`
   * explicite évite la troncature silencieuse à 100.
   */
  abFlippers: `
WITH ${AB_EXPERIMENT_CTE},
     ${AB_FAMILY_CTE}
SELECT dids, ck_arms, pv_arms FROM (
  SELECT person_id,
    groupUniqArray(toString(distinct_id)) AS dids,
    ${AB_N_ARMS} AS n_bras,
    ${AB_CHECKOUT_ARMS} AS ck_arms,
    ${AB_PAYWALL_ARMS} AS pv_arms
  FROM events
  WHERE ${DEFAULT_WINDOW}${notCounted}
  GROUP BY person_id
  HAVING n_bras > 1
)
LIMIT ${AB_LOOKUP_LIMIT}`,

  /** Sources → inscrits / abonnés (une personne compte une fois par source). */
  sources: `
SELECT seg, countIf(signed > 0) AS signups, countIf(subbed > 0) AS subs
FROM (
  SELECT person_id, ${segExpr("person.properties.source")} AS seg,
    countIf(event = 'signup_completed') AS signed,
    countIf(event = 'subscription_completed') AS subbed
  FROM events
  WHERE ${WINDOW}${notCounted}
  GROUP BY person_id, seg
)
GROUP BY seg
HAVING signups > 0 OR subs > 0
ORDER BY signups DESC
LIMIT ${SEGMENT_LIMIT}`,

  /**
   * Rétention par cohorte HEBDO d'inscription, ventilée par comportement
   * (squad / nombre de cibles). « Retenu à S+k » = la personne a encore une
   * activité au moins k semaines après son inscription.
   */
  cohorts: `
SELECT
  toString(toStartOfWeek(t_signup)) AS cohort,
  segment,
  count() AS size,
  ${Array.from(
    { length: RETENTION_WEEKS },
    (_, k) => `countIf(weeks_span >= ${k}) AS w${k}`,
  ).join(",\n  ")}
FROM (
  SELECT person_id, t_signup, t_last,
    dateDiff('week', toStartOfWeek(t_signup), toStartOfWeek(t_last)) AS weeks_span,
    arrayJoin([
      if(squads > 0, 'squad', 'no_squad'),
      if(targets > 1, 'multi_target', 'single_target')
    ]) AS segment
  FROM (
    SELECT person_id,
      minIf(timestamp, event = 'signup_completed') AS t_signup,
      max(timestamp) AS t_last,
      countIf(event IN ('squad_created', 'squad_joined')) AS squads,
      -- Seuil targets > 1 : la double émission faisait basculer en
      -- « multi_target » toute personne n'ayant qu'UNE cible réelle.
      ${dedupedCount("target_added")} AS targets
    FROM events
    WHERE ${WINDOW}${notCounted}
    GROUP BY person_id
    HAVING countIf(event = 'signup_completed') > 0
  )
)
GROUP BY cohort, segment
ORDER BY cohort DESC
LIMIT 10000`,

  /**
   * Prédicteurs d'abonnement : pour chaque comportement, effectif et convertis,
   * plus la base globale (référence du facteur). Une seule ligne — l'UI la
   * découpe en lignes de comparaison.
   */
  predictors: `
SELECT
  count() AS total,
  countIf(subbed > 0) AS total_converted,
  countIf(squads > 0) AS n_squad,
  countIf(squads > 0 AND subbed > 0) AS c_squad,
  countIf(alerts >= 3) AS n_alerts_3,
  countIf(alerts >= 3 AND subbed > 0) AS c_alerts_3,
  countIf(targets >= 2) AS n_targets_2,
  countIf(targets >= 2 AND subbed > 0) AS c_targets_2,
  countIf(push > 0) AS n_push_enabled,
  countIf(push > 0 AND subbed > 0) AS c_push_enabled,
  countIf(referrals > 0) AS n_referral_shared,
  countIf(referrals > 0 AND subbed > 0) AS c_referral_shared
FROM (
  SELECT person_id,
    countIf(event = 'subscription_completed') AS subbed,
    countIf(event IN ('squad_created', 'squad_joined')) AS squads,
    countIf(event = 'first_alert_received') AS alerts,
    -- Seuil targets >= 2 : idem, la double émission le franchissait toute seule.
    ${dedupedCount("target_added")} AS targets,
    countIf(event = 'push_enabled') AS push,
    countIf(event = 'referral_link_shared') AS referrals
  FROM events
  WHERE ${WINDOW}${notCounted}
  GROUP BY person_id
  HAVING countIf(event = 'signup_completed') > 0
)`,

  // ─── C1 — Contrat élargi : instrumentation + fiabilité checkout/scan/friction ─

  /** État d'instrumentation : personnes + première émission pour CHAQUE event. */
  instrumentation: `
SELECT
${INSTRUMENTATION_EVENT_COLUMNS},
${INSTRUMENTATION_PROP_COLUMNS}
FROM events
WHERE ${WINDOW}${notCounted}`,

  /**
   * Fiabilité du checkout, par appareil (webview vs natif). Une personne = un
   * checkout ; `paid` a un subscription_completed, `divertedFree` bascule au
   * gratuit sans payer, `disappeared` ne fait plus rien. Délai checkout→paiement
   * en secondes (médiane/p90) chez ceux qui paient.
   */
  checkoutReliability: `
SELECT
  device,
  count() AS checkouts,
  sum(paid) AS paid,
  sum(diverted) AS diverted_free,
  sum(failed_payment) AS failed_payment,
  sum(disappeared) AS disappeared,
  quantileIf(0.5)(pay_delay, pay_delay > 0) AS med_pay_s,
  quantileIf(0.9)(pay_delay, pay_delay > 0) AS p90_pay_s
FROM (
  SELECT
    device,
    if(paid_c > 0, 1, 0) AS paid,
    if(paid_c = 0 AND freed_c > 0, 1, 0) AS diverted,
    -- Ventilation des NON payeurs, mutuellement exclusive (total = non payeurs) :
    -- échec de paiement resté sans suite, puis disparition sans aucune tentative.
    -- L'échec n'est donc PLUS ajouté depuis un autre agrégat (double compte).
    if(paid_c = 0 AND freed_c = 0 AND failed_c > 0, 1, 0) AS failed_payment,
    if(paid_c = 0 AND freed_c = 0 AND failed_c = 0, 1, 0) AS disappeared,
    if(paid_c > 0, pay_delay_c, 0) AS pay_delay
  FROM (
    SELECT person_id,
      multiIf(
        max(if(event = 'checkout_started' AND isNotNull(properties.is_webview), 1, 0)) = 0, 'inconnu',
        max(if(event = 'checkout_started' AND (properties.is_webview = true OR toString(properties.is_webview) = 'true'), 1, 0)) > 0, 'webview',
        'natif') AS device,
      countIf(event = 'subscription_completed') AS paid_c,
      countIf(event = 'free_tier_started') AS freed_c,
      countIf(${CHECKOUT_PAYMENT_FAILED}) AS failed_c,
      dateDiff('second', minIf(timestamp, event = 'checkout_started'), minIf(timestamp, event = 'subscription_completed')) AS pay_delay_c
    FROM events
    WHERE ${WINDOW}${notCounted}
      AND event IN ('checkout_started', 'subscription_completed', 'free_tier_started', 'payment_failed', 'subscription_payment_failed')
    GROUP BY person_id
    HAVING countIf(event = 'checkout_started') > 0
  )
)
GROUP BY device
ORDER BY checkouts DESC`,

  /**
   * Motifs d'échec de paiement au checkout (CHECKOUT_PAYMENT_FAILED groupé par
   * motif) : `decline_reason` sur l'event vivant (insufficient_funds,
   * card_declined, 3ds_abandoned…), `reason` sur l'ancien (no_confirmation_60s).
   * `cause` n'a été émise sur aucun des deux. `n` = nombre de PERSONNES (uniq),
   * PAS d'events : une personne qui retente échoue plusieurs fois — la carte
   * « Où se perdent les checkouts » compte des gens, pas des tentatives.
   */
  checkoutCauses: `
SELECT coalesce(nullIf(toString(properties.decline_reason), ''), nullIf(toString(properties.reason), ''), '(sans cause)') AS cause,
       uniq(person_id) AS n
FROM events
WHERE ${WINDOW}${notCounted}
  AND ${CHECKOUT_PAYMENT_FAILED}
GROUP BY cause
ORDER BY n DESC
LIMIT ${SEGMENT_LIMIT}`,

  /** Résultats de recherche de compte (handle_search_result groupé par result). */
  searchResults: `
SELECT coalesce(nullIf(toString(properties.result), ''), '(sans result)') AS result,
       uniq(person_id) AS persons
FROM events
WHERE ${WINDOW}${notCounted}
  AND event = 'handle_search_result'
GROUP BY result
ORDER BY persons DESC
LIMIT ${SEGMENT_LIMIT}`,

  /**
   * Fiabilité des scans (scan_completed groupé par DÉCLENCHEMENT × mode × result).
   * `reason` (émis server-side depuis le 28/07) porte le déclenchement : baseline /
   * scheduled_light / scheduled_full / manual_refresh. scheduled_full est le scan
   * qui détecte les désabonnements → la carte le met en évidence.
   */
  scanReliability: `
SELECT coalesce(nullIf(toString(properties.reason), ''), '(sans reason)') AS reason,
       coalesce(nullIf(toString(properties.mode), ''), '(sans mode)') AS mode,
       coalesce(nullIf(toString(properties.result), ''), '(sans result)') AS result,
       count() AS runs
FROM events
WHERE ${WINDOW}${notCounted}
  AND event = 'scan_completed'
GROUP BY reason, mode, result
ORDER BY runs DESC
LIMIT 80`,

  /** Latence perçue des scans par tranche d'abonnés du compte scanné. */
  scanLatency: `
SELECT bucket,
       quantile(0.5)(dur) AS med_ms,
       quantile(0.9)(dur) AS p90_ms,
       count() AS n
FROM (
  SELECT
    multiIf(fc < 1000, '<1k', fc < 10000, '1k-10k', fc < 100000, '10k-100k', '100k+') AS bucket,
    multiIf(fc < 1000, 0, fc < 10000, 1, fc < 100000, 2, 3) AS bidx,
    dur
  FROM (
    SELECT toFloatOrZero(toString(properties.follower_count)) AS fc,
           toFloatOrNull(toString(properties.duration_ms)) AS dur
    FROM events
    WHERE ${WINDOW}${notCounted}
      AND event = 'scan_completed'
  )
  WHERE dur IS NOT NULL
)
GROUP BY bucket, bidx
ORDER BY bidx`,

  /**
   * Coût d'infrastructure des scans, ventilé LÉGER vs COMPLET via `reason`. Le scan
   * complet (scheduled_full) détecte les désabonnements et coûte cher ; le léger
   * (scheduled_light / baseline / manual_refresh) est ce que subit une cible
   * gratuite. cost_usd est en DOLLARS (agrégat d'events, admis par le garde-fou #156).
   */
  scanCost: `
SELECT
  multiIf(
    coalesce(nullIf(toString(properties.reason), ''), '') = 'scheduled_full', 'full',
    coalesce(nullIf(toString(properties.reason), ''), '') IN ('scheduled_light', 'baseline', 'manual_refresh'), 'light',
    '(autre)'
  ) AS kind,
  count() AS runs,
  countIf(toFloatOrNull(toString(properties.cost_usd)) IS NOT NULL) AS with_cost,
  round(sum(toFloatOrZero(toString(properties.cost_usd))), 4) AS sum_cost,
  round(avgIf(toFloatOrZero(toString(properties.cost_usd)), toFloatOrNull(toString(properties.cost_usd)) IS NOT NULL), 5) AS avg_cost
FROM events
WHERE ${WINDOW}${notCounted}
  AND event = 'scan_completed'
GROUP BY kind
ORDER BY runs DESC`,

  /** Points de friction : rageclicks distincts par page. */
  friction: `
SELECT coalesce(
         nullIf(toString(properties['$pathname']), ''),
         coalesce(nullIf(toString(properties['$current_url']), ''), '(sans page)')
       ) AS page,
       uniq(person_id) AS persons
FROM events
WHERE ${WINDOW}${notCounted}
  AND event = '$rageclick'
GROUP BY page
ORDER BY persons DESC
LIMIT ${SEGMENT_LIMIT}`,

  /**
   * Friction d'onboarding par ÉTAPE (onboarding_step). Les 9 écrans partagent la
   * même URL → sans le numéro d'étape, tout tombe en '(inconnu)'. Provisionné pour
   * s'allumer seul quand l'app émettra la propriété (comme paywallById).
   */
  frictionByStep: `
SELECT ${segExpr("properties.onboarding_step")} AS step, uniq(person_id) AS persons
FROM events
WHERE ${WINDOW}${notCounted}
  AND event = '$rageclick'
  AND coalesce(nullIf(toString(properties['$pathname']), ''), toString(properties['$current_url'])) LIKE '%/onboarding%'
GROUP BY step
ORDER BY persons DESC
LIMIT ${SEGMENT_LIMIT}`,

  /**
   * B0a — activation produit par TYPE d'INSCRIT : payant (a un abonnement),
   * gratuit (a le plan gratuit sans payer), « sans accès » (inscrit mais ni
   * gratuit ni payant). Restreint aux INSCRITS (signup_completed) : les visiteurs
   * anonymes ne sont pas des inscrits et gonflaient à tort le groupe « sans accès »
   * (segment 'hors_inscription', écarté à l'affichage). Le drapeau `recent`
   * marque les inscriptions du 28/07 ou après, seule période où les trois groupes
   * sont comparables (handle_submitted émis depuis le 28/07, plan gratuit depuis le
   * 27/07 16 h). L'UI propose une vue « tous » et une vue restreinte au récent.
   */
  activation: `
SELECT segment, recent,
  count() AS persons,
  countIf(has_target > 0) AS target_added,
  countIf(has_alert > 0) AS first_alert,
  countIf(has_username > 0) AS username_entered
FROM (
  SELECT person_id,
    multiIf(
      countIf(event = 'subscription_completed') > 0, 'payant',
      countIf(event = 'free_tier_started') > 0, 'gratuit',
      countIf(event = 'signup_completed') > 0, 'sans_acces',
      'hors_inscription') AS segment,
    if(minIf(timestamp, event = 'signup_completed') >= toDateTime('2026-07-28 00:00:00', 'Europe/Paris'), 1, 0) AS recent,
    countIf(event = 'target_added') AS has_target,
    countIf(event = 'first_alert_received') AS has_alert,
    countIf(event = 'username_entered') AS has_username
  FROM events
  WHERE ${WINDOW}${notCounted}
  GROUP BY person_id
)
GROUP BY segment, recent
ORDER BY persons DESC`,

  /**
   * B3 — test A/B par variante de paywall. Variante = la DERNIÈRE vue (argMax).
   * Niveau intermédiaire (flags) pour éviter l'agrégat-dans-agrégat.
   */
  abVariants: `
SELECT variant,
  count() AS exposed,
  sum(is_checkout) AS checkouts,
  sum(is_paid) AS paid,
  sum(client_targets) AS client_targets
FROM (
  SELECT variant,
    if(checkout > 0, 1, 0) AS is_checkout,
    if(paid > 0, 1, 0) AS is_paid,
    if(paid > 0, targets, 0) AS client_targets
  FROM (
    SELECT person_id,
      coalesce(nullIf(toString(argMaxIf(properties.variant, timestamp, event = 'paywall_viewed')), ''), '(sans variante)') AS variant,
      countIf(event = 'paywall_viewed') AS viewed,
      countIf(event = 'checkout_started') AS checkout,
      countIf(event = 'subscription_completed') AS paid,
      -- client_targets est une SOMME : la double émission la doublait.
      ${dedupedCount("target_added")} AS targets
    FROM events
    WHERE ${WINDOW}${notCounted}
      AND event IN ('paywall_viewed', 'checkout_started', 'subscription_completed', 'target_added')
    GROUP BY person_id
    HAVING countIf(event = 'paywall_viewed') > 0
  )
)
GROUP BY variant
ORDER BY exposed DESC
LIMIT ${SEGMENT_LIMIT}`,

  /**
   * B3 — plan gratuit : population ayant REÇU la semaine offerte, usage réel
   * (≥ 1 action produit) et passage au payant.
   *
   * ⚠️ CE QUE `free_tier_started` DIT, ET CE QU'IL NE DIT PAS. L'event marque
   * un OCTROI (plan `snytch_free_week`), pas un CHOIX : côté serveur il part
   * ~1 s après `onboarding_completed` pour toute personne du bras soft qui
   * termine l'onboarding — y compris celles qui paient 3 s plus tard (mesuré le
   * 22/08 : 22 payants soft sur 22 l'émettent). On ne peut donc PAS en tirer
   * « la personne a préféré le gratuit ».
   *
   * Deux colonnes ont été RETIRÉES pour cette raison, et ne doivent pas être
   * réintroduites : `checkout_before` (« avait ouvert le checkout avant le
   * gratuit ») et `med_free_to_checkout_s` (délai signé gratuit→checkout,
   * médiane mesurée −21 s, 83 % de valeurs négatives). Elles ne mesuraient pas
   * un comportement mais l'ORDRE D'ÉMISSION de l'instrumentation : l'octroi part
   * sur le chemin de RETOUR du checkout, donc après lui, mécaniquement. Il
   * faudrait un event émis au CHOIX explicite du plan gratuit pour répondre à
   * « porte de sortie ou porte de découverte ? » — il n'existe pas encore (cf
   * `free_tier_chosen`, déclaré `notYetEmitted` dans convex/analyticsContract).
   */
  freePlan: `
SELECT
  count() AS signups,
  countIf(used > 0) AS used,
  countIf(paid > 0) AS converted_paid
FROM (
  SELECT person_id,
    countIf(event = 'subscription_completed') AS paid,
    countIf(event IN ('handle_search_result', 'scan_completed', 'target_added')) AS used
  FROM events
  WHERE ${WINDOW}${notCounted}
    AND event IN ('free_tier_started', 'subscription_completed', 'handle_search_result', 'scan_completed', 'target_added')
  GROUP BY person_id
  HAVING countIf(event = 'free_tier_started') > 0
)`,

  /**
   * Première recherche APRÈS paiement (la demande la plus importante). Le paywall
   * bloque la recherche avant paiement → le 1er handle_search_result d'un payant
   * est déjà post-accès. Par personne payante : résultat de cette recherche +
   * délai paiement→recherche.
   *
   * PIÈGE D'INSTRUMENTATION : handle_search_result n'existe que depuis son 1er
   * event (~28/07). Un payant qui a payé AVANT n'a aucune recherche MESURABLE :
   * l'absence n'est pas « il n'a pas cherché ». On borne donc le dénominateur aux
   * payants dont le 1er paiement est >= instr_start (= min timestamp du 1er
   * handle_search_result, dérivé de la donnée, pas codé en dur) et on remonte
   * `paid_excluded` (payés avant) + `instr_start_s` pour que la carte l'affiche.
   *
   * `result_list` collecte le 1er résultat de chaque payant MESURABLE qui a cherché
   * → le shaper le ventile. `cancel_joinable` = payants rattachables à un
   * subscription_cancelled : mesure la FAISABILITÉ du taux de résiliation
   * post-échec, pas le taux (event sous-émis). count()/countIf agrègent la
   * sous-requête GROUP BY person_id (forme freePlan, admise par le garde-fou #156).
   */
  firstSearchAfterPay: `
WITH (SELECT min(timestamp) FROM events WHERE event = 'handle_search_result'${notCounted}) AS instr_start
SELECT
  countIf(${FSP_COHORT}) AS paid,
  countIf(${FSP_EXCLUDED}) AS paid_excluded,
  countIf(${FSP_COHORT} AND has_search > 0) AS searched,
  quantileIf(0.5)(delay_s, ${FSP_COHORT} AND delay_s > 0) AS med_delay_s,
  quantileIf(0.9)(delay_s, ${FSP_COHORT} AND delay_s > 0) AS p90_delay_s,
  countIf(${FSP_COHORT} AND has_cancel > 0) AS cancel_joinable,
  groupArrayIf(first_result, ${FSP_COHORT} AND has_search > 0) AS result_list,
  toUnixTimestamp(instr_start) AS instr_start_s
FROM (
  SELECT person_id,
    minIf(timestamp, event = 'subscription_completed') AS t_first_sub,
    countIf(event = 'handle_search_result') AS has_search,
    countIf(event = 'subscription_cancelled') AS has_cancel,
    argMinIf(coalesce(nullIf(toString(properties.result), ''), '(sans result)'), timestamp, event = 'handle_search_result') AS first_result,
    if(countIf(event = 'handle_search_result') > 0,
       dateDiff('second', minIf(timestamp, event = 'subscription_completed'), minIf(timestamp, event = 'handle_search_result')),
       NULL) AS delay_s
  FROM events
  WHERE ${DEFAULT_WINDOW}${notCounted}
    AND event IN ('subscription_completed', 'handle_search_result', 'subscription_cancelled')
  GROUP BY person_id
  HAVING countIf(event = 'subscription_completed') > 0
)`,

  /**
   * QUESTIONNAIRE DE RÉSILIATION — une personne par passage, rangée au jour de
   * son DERNIER passage (`flow_day`), puis regroupée par attributs : la somme
   * des `persons` sur n'importe quelle période compte donc des personnes
   * DISTINCTES (cf convex/cancelReasons).
   *
   * - `reason` = dernier motif DONNÉ. Une question passée après coup ne l'efface
   *   pas : `argMaxIf` est restreint aux réponses réelles. `(skipped)` seulement
   *   si la personne n'a jamais répondu ; '' si elle n'a pas atteint la question
   *   (flow démarré, aucun `cancel_reason_selected`). `skipped` et `reason`
   *   passent par `ifNull` : `toString` d'une propriété absente rend NULL, et
   *   `NULL != 'true'` est NULL, donc faux.
   * - `outcome` = le DERNIER dénouement : une personne retenue par une pause
   *   puis revenue annuler est une résiliation.
   * - `pause_months` vient de `subscription_paused.months` (la pause posée),
   *   pas de `pause_duration` de l'offre cliquée.
   *
   * count() agrège la sous-requête GROUP BY person_id (forme freePlan, admise
   * par le garde-fou #156). LIMIT explicite : la cardinalité croît d'un jour à
   * l'autre, et PostHog tronque à 100 lignes en silence.
   */
  cancelFlow: `
SELECT flow_day, reason, outcome, sel_pause, sel_swap, accepted, pause_months, count() AS persons
FROM (
  SELECT person_id,
    formatDateTime(toStartOfDay(maxIf(timestamp, event IN ('cancel_flow_started', 'cancel_reason_selected')), 'Europe/Paris'), '%Y-%m-%d') AS flow_day,
    multiIf(
      countIf(event = 'cancel_reason_selected') = 0, '',
      countIf(event = 'cancel_reason_selected' AND ${CANCEL_REASON_GIVEN}) = 0, '(skipped)',
      argMaxIf(toString(properties.reason), timestamp, event = 'cancel_reason_selected' AND ${CANCEL_REASON_GIVEN})
    ) AS reason,
    multiIf(
      countIf(event IN ('cancel_completed', 'cancel_retained')) = 0, 'abandoned',
      argMaxIf(event, timestamp, event IN ('cancel_completed', 'cancel_retained')) = 'cancel_retained', 'retained',
      'canceled'
    ) AS outcome,
    countIf(event = 'cancel_offer_selected' AND ifNull(toString(properties.offer_type), '') = 'pause') > 0 AS sel_pause,
    countIf(event = 'cancel_offer_selected' AND ifNull(toString(properties.offer_type), '') = 'swap') > 0 AS sel_swap,
    if(countIf(event = 'cancel_offer_accepted') = 0, '',
       argMaxIf(ifNull(toString(properties.offer_type), ''), timestamp, event = 'cancel_offer_accepted')) AS accepted,
    if(countIf(event = 'subscription_paused') = 0, 0,
       toInt(argMaxIf(toString(properties.months), timestamp, event = 'subscription_paused'))) AS pause_months
  FROM events
  WHERE ${WINDOW}${notCounted}
    AND event IN ('cancel_flow_started', 'cancel_reason_selected', 'cancel_offer_selected', 'cancel_offer_accepted', 'cancel_completed', 'cancel_retained', 'subscription_paused')
  GROUP BY person_id
  HAVING countIf(event IN ('cancel_flow_started', 'cancel_reason_selected')) > 0
)
GROUP BY flow_day, reason, outcome, sel_pause, sel_swap, accepted, pause_months
ORDER BY flow_day
LIMIT 10000`,

  /**
   * RÉSILIATIONS VUES PAR LE SERVEUR (`subscription_cancelled`, sans motif) et
   * leur passage, ou non, par le questionnaire. Une personne par ligne au jour
   * de sa DERNIÈRE résiliation serveur, regroupée comme `cancelFlow`.
   *
   * `in_flow` est une jointure par PERSONNE PostHog : quand l'identité n'est pas
   * reliée entre l'app et le serveur, la personne compte « sans questionnaire »
   * à tort. Le complément est donc une borne HAUTE — l'écran le dit.
   *
   * `paused_before` : une résiliation serveur postérieure à une pause. Mesuré le
   * 27/10 : 14 des 15 pauses en ont une, souvent ~7 jours après — la pause
   * pourrait remonter du serveur comme une résiliation. Exposé tel quel, à
   * élucider côté app avant de compter une pause comme un client sauvé.
   */
  cancelServer: `
SELECT server_day, in_flow, paused_before, count() AS persons
FROM (
  SELECT person_id,
    formatDateTime(toStartOfDay(maxIf(timestamp, event = 'subscription_cancelled'), 'Europe/Paris'), '%Y-%m-%d') AS server_day,
    countIf(event IN ('cancel_flow_started', 'cancel_reason_selected')) > 0 AS in_flow,
    countIf(event = 'subscription_paused') > 0
      AND maxIf(timestamp, event = 'subscription_cancelled') > minIf(timestamp, event = 'subscription_paused') AS paused_before
  FROM events
  WHERE ${WINDOW}${notCounted}
    AND event IN ('subscription_cancelled', 'cancel_flow_started', 'cancel_reason_selected', 'subscription_paused')
  GROUP BY person_id
  HAVING countIf(event = 'subscription_cancelled') > 0
)
GROUP BY server_day, in_flow, paused_before
ORDER BY server_day
LIMIT 10000`,

  /**
   * Compteur A4 : personnes INTERNES (marqueur positif) vs total, sur la fenêtre.
   * SEULE requête sans exclusion — c'est elle qui dénombre les exclus.
   */
  internalExcluded: `
SELECT uniqIf(person_id, ${internalMarker}) AS internal,
       uniq(person_id) AS total
FROM events
WHERE ${WINDOW}`,
  } as const;
}

// ─── Config projet ↔ PostHog (opérateur, via `npx convex run`) ───────────────

/**
 * Configure (ou retire) le mapping projet → projet PostHog. La CLÉ n'est PAS
 * passée ici (secret env) : seulement le NOM de sa variable d'env
 * (`apiKeyEnvVar`, défaut dérivé du slug). Exemple Snytch :
 *   1. npx convex env set POSTHOG_API_KEY_SNYTCH <clé perso PostHog>  (--prod pour la prod)
 *   2. npx convex run posthogSync:setPosthogConfigBySlug '{"slug":"snytch","posthogProjectId":"12345","host":"eu"}'
 * Retirer : '{"slug":"snytch","clear":true}'.
 */
export const setPosthogConfigBySlug = internalMutation({
  args: {
    slug: v.string(),
    posthogProjectId: v.optional(v.string()),
    host: v.optional(v.union(v.literal("eu"), v.literal("us"))),
    apiKeyEnvVar: v.optional(v.string()),
    clear: v.optional(v.boolean()),
  },
  handler: async (
    ctx,
    { slug, posthogProjectId, host, apiKeyEnvVar, clear },
  ): Promise<{ updated: boolean; apiKeyEnvVar?: string }> => {
    const project = await ctx.db
      .query("projects")
      .withIndex("by_slug", (q) => q.eq("slug", slug))
      .first();
    if (!project) return { updated: false };
    if (clear) {
      await ctx.db.patch(project._id, { posthog: undefined });
      return { updated: true };
    }
    if (!posthogProjectId || posthogProjectId.trim() === "") {
      throw new Error(
        "posthogProjectId requis (l'ID numérique du projet PostHog) pour configurer PostHog.",
      );
    }
    const envVar =
      apiKeyEnvVar && apiKeyEnvVar.trim() !== ""
        ? apiKeyEnvVar.trim()
        : `POSTHOG_API_KEY_${slug.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;
    await ctx.db.patch(project._id, {
      posthog: {
        posthogProjectId: posthogProjectId.trim(),
        host: host ?? "eu",
        apiKeyEnvVar: envVar,
      },
    });
    return { updated: true, apiKeyEnvVar: envVar };
  },
});

// ─── Sync (cron + manuel) ────────────────────────────────────────────────────

type PosthogProjectConfig = {
  _id: Id<"projects">;
  slug: string;
  posthogProjectId: string;
  host: "eu" | "us";
  apiKeyEnvVar: string;
};

/** Projets configurés pour PostHog (config non secrète : NOM de la var d'env). */
export const listPosthogProjects = internalQuery({
  args: { projectId: v.optional(v.id("projects")) },
  handler: async (ctx, { projectId }): Promise<PosthogProjectConfig[]> => {
    const projects = projectId
      ? [await ctx.db.get(projectId)].filter(
          (p): p is Doc<"projects"> => p !== null,
        )
      : await ctx.db.query("projects").collect();
    return projects
      .filter((p) => p.posthog !== undefined)
      .map((p) => ({
        _id: p._id,
        slug: p.slug,
        posthogProjectId: p.posthog!.posthogProjectId,
        host: p.posthog!.host,
        apiKeyEnvVar: p.posthog!.apiKeyEnvVar,
      }));
  },
});

/**
 * Écrit les agrégats d'un projet. Une entrée EN ERREUR ne remplace pas la
 * dernière valeur connue : on ne patche que `error` + `computedAt` → l'UI peut
 * continuer à servir la donnée précédente en l'horodatant.
 */
export const upsertPosthogCache = internalMutation({
  args: {
    projectId: v.id("projects"),
    computedAt: v.number(),
    entries: v.array(
      v.object({
        key: v.string(),
        json: v.optional(v.string()),
        error: v.optional(v.string()),
      }),
    ),
  },
  handler: async (ctx, { projectId, computedAt, entries }) => {
    for (const e of entries) {
      const existing = await ctx.db
        .query("posthogCache")
        .withIndex("by_project_key", (q) =>
          q.eq("projectId", projectId).eq("key", e.key),
        )
        .first();
      const ok = e.error === undefined;
      if (!existing) {
        await ctx.db.insert("posthogCache", {
          projectId,
          key: e.key,
          json: e.json ?? "",
          computedAt,
          error: e.error,
          okAt: ok ? computedAt : undefined,
        });
        continue;
      }
      await ctx.db.patch(existing._id, {
        // json conservé si la requête a échoué (dernière valeur connue).
        json: e.json ?? existing.json,
        computedAt,
        error: e.error,
        // …et avec lui l'heure à laquelle cette valeur a été lue.
        okAt: ok ? computedAt : existing.okAt,
      });
    }
    return { written: entries.length };
  },
});

export interface PosthogSyncSummary {
  ok: boolean;
  projectsSynced: number;
  aggregates: number;
  errors: string[];
}

/** Une entrée d'agrégat prête pour le cache. */
type CacheEntry = { key: string; json?: string; error?: string };

/**
 * Exécute une requête HogQL et façonne son résultat. Toute erreur est capturée
 * dans l'entrée (pas de throw) → les autres agrégats du projet aboutissent.
 */
async function collect<T>(
  key: string,
  apiKey: string,
  target: PosthogTarget,
  query: string,
  shape: (rows: unknown[][]) => T,
): Promise<CacheEntry> {
  const res = await runHogQL(apiKey, target, query);
  if (res.error !== null) return { key, error: res.error };
  try {
    return { key, json: JSON.stringify(shape(res.rows)) };
  } catch (e) {
    return { key, error: `shape: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** Lignes de funnel (seg + 7 étapes) → segments. */
export function shapeFunnel(rows: unknown[][]): FunnelPayload {
  return {
    segments: rows.map((r) => ({
      key: cellStr(r, 0),
      steps: FUNNEL_STEP_KEYS.map((k, i) => ({ key: k, count: cellNum(r, i + 1) })),
    })),
  };
}

/** Lignes (seg, n, converted) → lignes de conversion. */
export function shapeConversion(rows: unknown[][]): ConversionPayload {
  return {
    rows: rows.map((r) => ({
      key: cellStr(r, 0),
      n: cellNum(r, 1),
      converted: cellNum(r, 2),
    })),
  };
}

// ─── C1 — Shapes du contrat élargi ───────────────────────────────────────────

/**
 * Une étape du funnel, vue sous l'angle client / serveur. `personsClient` est le
 * chiffre qui décide : c'est lui qui dit si filtrer les copies serveur VIDERAIT
 * une colonne du funnel géographique.
 */
export interface ServerSideSplitRow {
  event: string;
  personsTotal: number;
  personsClient: number;
  eventsTotal: number;
  eventsServer: number;
}
export interface ServerSideSplitPayload {
  rows: ServerSideSplitRow[];
}

/** Une ligne (jour Paris, pays) — seulement les étapes à couverture client 100 %. */
export interface CountryDailyRow {
  day: string;
  country: string;
  visitors: number;
  signups: number;
  checkouts: number;
}
export interface CountryDailyPayload {
  rows: CountryDailyRow[];
}

function shapeCountryDaily(rows: unknown[][]): CountryDailyPayload {
  return {
    rows: rows.map((r) => ({
      day: cellStr(r, 0),
      country: cellStr(r, 1),
      visitors: cellNum(r, 2),
      signups: cellNum(r, 3),
      checkouts: cellNum(r, 4),
    })),
  };
}

/**
 * Mise en forme d'`activation`. Nommée et exportée comme les autres : le chemin
 * À LA DEMANDE (convex/analyticsWindowed) doit produire EXACTEMENT la même
 * charge que le cron, sinon le même onglet afficherait deux formes selon qu'une
 * période est choisie ou non.
 */
/**
 * `abArms` rend des CLASSES de personnes ; la règle flipper
 * (abAttribution.attributeArmClasses) les replie en une ligne par bras. La forme
 * du cache ne change donc pas pour ses lecteurs (onglet, MCP, e2e).
 */
export function shapeAbArms(rows: unknown[][]): AbArmsPayload {
  const { rows: arms, report } = attributeArmClasses(
    rows.map((r) => ({
      label: cellStr(r, 0),
      // HogQL rend le booléen en 0/1 (cf shapeAbOffers).
      stable: cellNum(r, 1) === 1,
      checkoutArms: cellStrArr(r, 2),
      paywallArms: cellStrArr(r, 3),
      exposed: cellNum(r, 4),
      paywallViewers: cellNum(r, 5),
      checkouts: cellNum(r, 6),
      paid: cellNum(r, 7),
      renewals: cellNum(r, 8),
      paidWithoutCheckout: cellNum(r, 9),
      clientTargets: cellNum(r, 10),
      armTargets: cellNum(r, 11),
      multiDevice: cellNum(r, 12),
    })),
  );
  return {
    rows: arms,
    startMs: rows.length > 0 ? cellTimeMs(rows[0], 13) : null,
    flipperAttribution: rows.length > 0 ? report : { ...EMPTY_FLIPPER_REPORT },
    planFamilies: rows.length > 0 ? parsePlanFamilies(cellStrArr(rows[0], 14)) : [],
  };
}

export function shapeAbOffers(rows: unknown[][]): AbOffersPayload {
  return {
    rows: rows.map((r) => ({
      variant: cellStr(r, 0),
      plan: cellStr(r, 1),
      price: cellStr(r, 2),
      // HogQL rend le booléen en 0/1 : cellNum puis comparaison, pas
      // Boolean(cellStr(...)) — la chaîne "0" est vraie en JS.
      attributed: cellNum(r, 3) === 1,
      paywallViewers: cellNum(r, 4),
      checkouts: cellNum(r, 5),
      paid: cellNum(r, 6),
      renewals: cellNum(r, 7),
      firstMs: cellTimeMs(r, 8),
      lastMs: cellTimeMs(r, 9),
    })),
  };
}

/** Même repli par la règle flipper que `shapeAbArms`, sur (classe × plan). */
export function shapeAbPurchases(rows: unknown[][]): AbPurchasesPayload {
  return {
    rows: attributePurchaseClasses(
      rows.map((r) => ({
        label: cellStr(r, 0),
        stable: cellNum(r, 1) === 1,
        checkoutArms: cellStrArr(r, 2),
        paywallArms: cellStrArr(r, 3),
        plan: cellStr(r, 4),
        whopPlanId: cellStr(r, 5),
        clients: cellNum(r, 6),
        classClients: cellNum(r, 7),
        classMultiPlan: cellNum(r, 8),
      })),
    ),
  };
}

/** Une ligne par personne flipper → liste de garde + bras rattachés (cf abFlippers). */
export function shapeAbFlippers(rows: unknown[][]): AbFlippersPayload {
  return {
    ...flipperLookupOf(
      rows.map((r) => ({
        distinctIds: cellStrArr(r, 0),
        checkoutArms: cellStrArr(r, 1),
        paywallArms: cellStrArr(r, 2),
      })),
    ),
    truncated: rows.length >= AB_LOOKUP_LIMIT,
  };
}

/** `distinct_id → bras` (repli du revenu) ; la borne atteinte est SIGNALÉE. */
export function shapeAbPersonArms(rows: unknown[][]): AbPersonArmsPayload {
  return {
    rows: rows
      .map((r) => ({ distinctId: cellStr(r, 0), variant: cellStr(r, 1) }))
      .filter((r) => r.distinctId !== "" && r.variant !== ""),
    truncated: rows.length >= AB_LOOKUP_LIMIT,
  };
}

export function shapeFreePlan(rows: unknown[][]): FreePlanPayload {
  const r = rows[0] ?? [];
  return {
    signups: cellNum(r, 0),
    used: cellNum(r, 1),
    convertedPaid: cellNum(r, 2),
  };
}

/** HogQL rend le booléen en 0/1 (parfois en `true`/`false`) : les deux formes. */
function cellBool(row: unknown[], i: number): boolean {
  return row[i] === true || cellNum(row, i) === 1;
}

const CANCEL_OUTCOMES: readonly CancelOutcome[] = ["canceled", "retained", "abandoned"];

/** Lignes (jour, motif, issue, pause cliquée, cible cliquée, acceptée, mois, personnes). */
export function shapeCancelFlow(rows: unknown[][]): CancelFlowPayload {
  return {
    rows: rows
      .map((r) => {
        const outcome = cellStr(r, 2);
        return {
          day: cellStr(r, 0),
          reason: cellStr(r, 1),
          // Une issue inconnue (contrat changé côté app) reste une personne
          // passée par le parcours : rangée en abandon plutôt que perdue.
          outcome: (CANCEL_OUTCOMES as readonly string[]).includes(outcome)
            ? (outcome as CancelOutcome)
            : "abandoned",
          selectedPause: cellBool(r, 3),
          selectedSwap: cellBool(r, 4),
          accepted: cellStr(r, 5),
          pauseMonths: cellNum(r, 6),
          persons: cellNum(r, 7),
        };
      })
      .filter((r) => r.day !== ""),
  };
}

/** Lignes (jour, passé par le questionnaire, pause avant, personnes). */
export function shapeCancelServer(rows: unknown[][]): CancelServerPayload {
  return {
    rows: rows
      .map((r) => ({
        day: cellStr(r, 0),
        inFlow: cellBool(r, 1),
        pausedBefore: cellBool(r, 2),
        persons: cellNum(r, 3),
      }))
      .filter((r) => r.day !== ""),
  };
}

export function shapeAbVariants(rows: unknown[][]): AbVariantsPayload {
  return {
    rows: rows.map((r) => ({
      variant: cellStr(r, 0),
      exposed: cellNum(r, 1),
      checkouts: cellNum(r, 2),
      paid: cellNum(r, 3),
      clientTargets: cellNum(r, 4),
    })),
  };
}

export function shapeScanCost(rows: unknown[][]): ScanCostPayload {
  return {
    rows: rows.map((r) => {
      const withCost = cellNum(r, 2);
      return {
        kind: cellStr(r, 0),
        runs: cellNum(r, 1),
        withCost,
        sumCostUsd: cellNum(r, 3),
        // avg n'a de sens que si des scans portent un cost_usd.
        avgCostUsd: withCost > 0 ? cellNum(r, 4) : null,
      };
    }),
  };
}

export function shapeActivation(rows: unknown[][]): ActivationPayload {
  return {
    rows: rows.map((r) => ({
      segment: cellStr(r, 0),
      recent: cellNum(r, 1),
      persons: cellNum(r, 2),
      targetAdded: cellNum(r, 3),
      firstAlert: cellNum(r, 4),
      usernameEntered: cellNum(r, 5),
    })),
  };
}

export function shapeServerSideSplit(rows: unknown[][]): ServerSideSplitPayload {
  return {
    rows: rows.map((r) => ({
      event: cellStr(r, 0),
      personsTotal: cellNum(r, 1),
      personsClient: cellNum(r, 2),
      eventsTotal: cellNum(r, 3),
      eventsServer: cellNum(r, 4),
    })),
  };
}

export function shapeSearchResults(rows: unknown[][]): SearchResultsPayload {
  return {
    rows: rows.map((r) => ({ result: cellStr(r, 0), persons: cellNum(r, 1) })),
  };
}

export function shapeScanReliability(rows: unknown[][]): ScanReliabilityPayload {
  return {
    rows: rows.map((r) => ({
      reason: cellStr(r, 0),
      mode: cellStr(r, 1),
      result: cellStr(r, 2),
      runs: cellNum(r, 3),
    })),
  };
}

export function shapeScanLatency(rows: unknown[][]): ScanLatencyPayload {
  return {
    rows: rows.map((r) => {
      const n = cellNum(r, 3);
      return {
        bucket: cellStr(r, 0),
        // duration_ms déjà en ms. n = 0 ⇒ pas de mesure (null, pas 0).
        medianMs: n > 0 ? cellNum(r, 1) : null,
        p90Ms: n > 0 ? cellNum(r, 2) : null,
        n,
      };
    }),
  };
}

export function shapeFriction(rows: unknown[][]): FrictionPayload {
  return {
    rows: rows.map((r) => ({ page: cellStr(r, 0), persons: cellNum(r, 1) })),
  };
}

export function shapeFrictionByStep(rows: unknown[][]): FrictionByStepPayload {
  return {
    rows: rows.map((r) => ({ step: cellStr(r, 0), persons: cellNum(r, 1) })),
  };
}

export function shapeFirstSearchAfterPay(rows: unknown[][]): FirstSearchAfterPayPayload {
  const r = rows[0] ?? [];
  const searched = cellNum(r, 2);
  const tally = new Map<string, number>();
  for (const res of cellStrArr(r, 6)) {
    tally.set(res, (tally.get(res) ?? 0) + 1);
  }
  const instrStartS = cellNum(r, 7);
  return {
    paid: cellNum(r, 0),
    paidExcluded: cellNum(r, 1),
    // secondes epoch → ms ; 0 ⇒ pas d'instrumentation (null).
    instrStartMs: instrStartS > 0 ? instrStartS * 1000 : null,
    searched,
    // délais en secondes ; searched = 0 ⇒ pas de couple valide (null).
    medDelaySec: searched > 0 ? cellNum(r, 3) : null,
    p90DelaySec: searched > 0 ? cellNum(r, 4) : null,
    cancelJoinable: cellNum(r, 5),
    results: [...tally.entries()]
      .map(([result, persons]) => ({ result, persons }))
      .sort((a, b) => b.persons - a.persons),
  };
}

/** Ligne unique → état par event du contrat + présence des propriétés sondées. */
export function shapeInstrumentation(rows: unknown[][]): InstrumentationPayload {
  const r = rows[0] ?? [];
  const events = CONTRACT_EVENTS.map((e, i) => {
    const persons = cellNum(r, i * 2);
    // minIf rend l'epoch 0 (1970) si l'event n'a jamais matché → null si 0 pers.
    const firstSeenMs = persons > 0 ? cellTimeMs(r, i * 2 + 1) : null;
    return {
      name: e.name,
      category: e.category as string,
      persons,
      firstSeenMs,
      notYetEmitted: e.notYetEmitted === true,
      ...(e.note ? { note: e.note } : {}),
    };
  });
  const base = CONTRACT_EVENTS.length * 2;
  const props = INSTRUMENTATION_PROP_PROBES.map((p, i) => ({
    key: p.key,
    onEvent: p.onEvent,
    present: cellNum(r, base + i),
    notYetEmitted: p.notYetEmitted,
  }));
  return { events, props };
}

export function shapeCheckoutReliability(rows: unknown[][]): CheckoutReliabilityPayload {
  return {
    rows: rows.map((r) => {
      const paid = cellNum(r, 2);
      const med = cellNum(r, 6);
      const p90 = cellNum(r, 7);
      return {
        device: cellStr(r, 0),
        checkouts: cellNum(r, 1),
        paid,
        divertedFree: cellNum(r, 3),
        failedPayment: cellNum(r, 4),
        disappeared: cellNum(r, 5),
        // Quantiles en SECONDES → ms. Pas de payeur ⇒ pas de délai (null, pas 0).
        medPayMs: paid > 0 && med > 0 ? med * 1000 : null,
        p90PayMs: paid > 0 && p90 > 0 ? p90 * 1000 : null,
      };
    }),
  };
}

/**
 * Tous les agrégats d'UN projet, prêts pour `upsertPosthogCache`. Sorti de
 * `runHourlySync` pour être testé sans action Convex : ce qui s'y câble (quelle
 * expérience A/B lisent les requêtes `ab*`) se vérifie sur le SQL envoyé.
 */
export async function collectProjectEntries(
  slug: string,
  apiKey: string,
  target: PosthogTarget,
): Promise<CacheEntry[]> {
  // A4 — requêtes construites AVEC l'exclusion interne de CE projet (une
  // seule source : convex/internalAccounts). `QUERIES` est donc local au
  // projet, pas un const de module.
  const internalCfg = internalAccountsFor(slug);
  // Deux exclusions cumulées, même fenêtre que les requêtes : les comptes
  // internes (A4) et les sessions dont le bras d'A/B a été FORCÉ en QA.
  // Une session forcée n'est pas du trafic : la compter fausserait autant
  // la répartition des bras que les taux de conversion.
  const notCounted =
    notInternalClause(internalCfg) + notForcedExperimentClause(WINDOW_DAYS);
  // L'expérience A/B courante, choisie UNE fois pour toute la synchro (cf
  // abExperimentCte). Sans elle, les requêtes `ab*` ne sont pas lancées :
  // leur cache garde la dernière valeur connue, marquée en erreur, plutôt
  // que des chiffres sur un test qui ne serait pas le bon.
  const abCandidates = await runHogQL(apiKey, target, abExperimentsQuery(notCounted));
  const abError =
    abCandidates.error !== null ? `abExperiment: ${abCandidates.error}` : null;
  const abExperiment =
    abCandidates.error === null
      ? pickCurrentAbExperiment(shapeAbExperimentCandidates(abCandidates.rows))
      : null;
  const collectAb = <T,>(
    key: string,
    query: string,
    shape: (rows: unknown[][]) => T,
  ): Promise<CacheEntry> =>
    abError !== null
      ? Promise.resolve({ key, error: abError })
      : collect(key, apiKey, target, query, shape);
  const QUERIES = buildQueries(
    notCounted,
    internalMarkerHogQL(internalCfg),
    DEFAULT_WINDOW,
    undefined,
    abExperiment,
  );

  return [
    await collect(
      POSTHOG_CACHE_KEYS.overview,
      apiKey,
      target,
      QUERIES.overview,
      (rows): OverviewPayload => ({
        daily: rows
          .map((r) => ({
            ts: cellTimeMs(r, 0),
            visitors: cellNum(r, 1),
            signups: cellNum(r, 2),
            checkouts: cellNum(r, 3),
            subs: cellNum(r, 4),
          }))
          .filter((d): d is OverviewPayload["daily"][number] => d.ts !== null),
      }),
    ),
    await collect(
      POSTHOG_CACHE_KEYS.subsByMembership,
      apiKey,
      target,
      QUERIES.subsByMembership,
      (rows): SubsByMembershipPayload => ({
        rows: rows.map((r) => ({
          day: cellStr(r, 0),
          membershipId: cellStr(r, 1),
          persons: cellNum(r, 2),
        })),
      }),
    ),
    await collect(
      POSTHOG_CACHE_KEYS.newSubscribers,
      apiKey,
      target,
      QUERIES.newSubscribers,
      (rows): NewSubscribersPayload => {
        // L'agrégat extérieur n'a pas de GROUP BY : il rend toujours UNE ligne.
        // Son absence est une erreur (cache marqué en erreur), jamais un « 0
        // nouvel abonné ».
        const r = rows[0];
        if (r === undefined) throw new Error("aucune ligne rendue");
        return {
          persons: cellNum(r, 0),
          extraDays: cellNum(r, 1),
          multiDayPersons: cellNum(r, 2),
          multiDayOneMembership: cellNum(r, 3),
        };
      },
    ),
    await collect(
      POSTHOG_CACHE_KEYS.funnelGlobal,
      apiKey,
      target,
      QUERIES.funnelGlobal,
      shapeFunnel,
    ),
    await collect(
      POSTHOG_CACHE_KEYS.funnelSequential,
      apiKey,
      target,
      QUERIES.funnelSequential,
      shapeFunnel,
    ),
    await collect(
      POSTHOG_CACHE_KEYS.funnelSource,
      apiKey,
      target,
      QUERIES.funnelSource,
      shapeFunnel,
    ),
    await collect(
      POSTHOG_CACHE_KEYS.funnelCountry,
      apiKey,
      target,
      QUERIES.funnelCountry,
      shapeFunnel,
    ),
    await collect(
      POSTHOG_CACHE_KEYS.countryPersons,
      apiKey,
      target,
      QUERIES.countryPersons,
      shapeFunnel,
    ),
    await collect(
      POSTHOG_CACHE_KEYS.serverSideSplit,
      apiKey,
      target,
      QUERIES.serverSideSplit,
      shapeServerSideSplit,
    ),
    await collect(
      POSTHOG_CACHE_KEYS.countryDaily,
      apiKey,
      target,
      QUERIES.countryDaily,
      shapeCountryDaily,
    ),
    await collect(
      POSTHOG_CACHE_KEYS.funnelLanguage,
      apiKey,
      target,
      QUERIES.funnelLanguage,
      shapeFunnel,
    ),
    await collect(
      POSTHOG_CACHE_KEYS.timeToValue,
      apiKey,
      target,
      QUERIES.timeToValue,
      (rows): TimeToValuePayload => {
        const r = rows[0] ?? [];
        return {
          steps: TTV_STEP_KEYS.map((k, i) => {
            const median = cellNum(r, i * 3);
            const p90 = cellNum(r, i * 3 + 1);
            const n = cellNum(r, i * 3 + 2);
            // Quantiles rendus en SECONDES par HogQL → ms. n = 0 ⇒ pas de
            // mesure (et non « 0 seconde »).
            return {
              key: k,
              medianMs: n > 0 ? median * 1000 : null,
              p90Ms: n > 0 ? p90 * 1000 : null,
              n,
            };
          }),
        };
      },
    ),
    await collect(
      POSTHOG_CACHE_KEYS.paywall,
      apiKey,
      target,
      QUERIES.paywall,
      shapeConversion,
    ),
    await collect(
      POSTHOG_CACHE_KEYS.paywallById,
      apiKey,
      target,
      QUERIES.paywallById,
      // Colonne 3 = début de fenêtre (première émission de paywall_id),
      // identique sur chaque ligne → on la lit une fois.
      (rows): ConversionPayload => ({
        ...shapeConversion(rows),
        startMs: rows.length > 0 ? cellTimeMs(rows[0], 3) : null,
      }),
    ),
    await collectAb(POSTHOG_CACHE_KEYS.abArms, QUERIES.abArms, shapeAbArms),
    await collectAb(POSTHOG_CACHE_KEYS.abPurchases, QUERIES.abPurchases, shapeAbPurchases),
    await collectAb(POSTHOG_CACHE_KEYS.abOffers, QUERIES.abOffers, shapeAbOffers),
    await collectAb(POSTHOG_CACHE_KEYS.abPersonArms, QUERIES.abPersonArms, shapeAbPersonArms),
    await collectAb(POSTHOG_CACHE_KEYS.abFlippers, QUERIES.abFlippers, shapeAbFlippers),
    await collect(
      POSTHOG_CACHE_KEYS.sources,
      apiKey,
      target,
      QUERIES.sources,
      (rows): ConversionPayload => ({
        // n = inscrits, converted = abonnés → taux d'abonnement par source.
        rows: rows.map((r) => ({
          key: cellStr(r, 0),
          n: cellNum(r, 1),
          converted: cellNum(r, 2),
        })),
      }),
    ),
    await collect(
      POSTHOG_CACHE_KEYS.cohorts,
      apiKey,
      target,
      QUERIES.cohorts,
      (rows): CohortsPayload => {
        const bySegment = new Map<
          string,
          { cohort: string; size: number; retainedByWeek: number[] }[]
        >();
        for (const r of rows) {
          const cohort = cellStr(r, 0);
          const segment = cellStr(r, 1);
          const size = cellNum(r, 2);
          const retainedByWeek = Array.from(
            { length: RETENTION_WEEKS },
            (_, k) => cellNum(r, 3 + k),
          );
          const list = bySegment.get(segment) ?? [];
          list.push({ cohort, size, retainedByWeek });
          bySegment.set(segment, list);
        }
        return {
          segments: [...bySegment.entries()].map(([key, cohorts]) => ({
            key,
            cohorts,
          })),
        };
      },
    ),
    await collect(
      POSTHOG_CACHE_KEYS.predictors,
      apiKey,
      target,
      QUERIES.predictors,
      (rows): PredictorsPayload => {
        const r = rows[0] ?? [];
        return {
          total: cellNum(r, 0),
          totalConverted: cellNum(r, 1),
          behaviors: PREDICTOR_KEYS.map((k, i) => ({
            key: k,
            n: cellNum(r, 2 + i * 2),
            converted: cellNum(r, 3 + i * 2),
          })),
        };
      },
    ),
    await collect(
      POSTHOG_CACHE_KEYS.instrumentation,
      apiKey,
      target,
      QUERIES.instrumentation,
      shapeInstrumentation,
    ),
    await collect(
      POSTHOG_CACHE_KEYS.checkoutReliability,
      apiKey,
      target,
      QUERIES.checkoutReliability,
      shapeCheckoutReliability,
    ),
    await collect(
      POSTHOG_CACHE_KEYS.checkoutCauses,
      apiKey,
      target,
      QUERIES.checkoutCauses,
      (rows): CheckoutCausesPayload => ({
        rows: rows.map((r) => ({ cause: cellStr(r, 0), n: cellNum(r, 1) })),
      }),
    ),
    await collect(
      POSTHOG_CACHE_KEYS.searchResults,
      apiKey,
      target,
      QUERIES.searchResults,
      shapeSearchResults,
    ),
    await collect(
      POSTHOG_CACHE_KEYS.scanReliability,
      apiKey,
      target,
      QUERIES.scanReliability,
      shapeScanReliability,
    ),
    await collect(
      POSTHOG_CACHE_KEYS.scanLatency,
      apiKey,
      target,
      QUERIES.scanLatency,
      shapeScanLatency,
    ),
    await collect(
      POSTHOG_CACHE_KEYS.scanCost,
      apiKey,
      target,
      QUERIES.scanCost,
      shapeScanCost,
    ),
    await collect(
      POSTHOG_CACHE_KEYS.friction,
      apiKey,
      target,
      QUERIES.friction,
      shapeFriction,
    ),
    await collect(
      POSTHOG_CACHE_KEYS.frictionByStep,
      apiKey,
      target,
      QUERIES.frictionByStep,
      shapeFrictionByStep,
    ),
    await collect(
      POSTHOG_CACHE_KEYS.activation,
      apiKey,
      target,
      QUERIES.activation,
      shapeActivation,
    ),
    await collect(
      POSTHOG_CACHE_KEYS.abVariants,
      apiKey,
      target,
      QUERIES.abVariants,
      shapeAbVariants,
    ),
    await collect(
      POSTHOG_CACHE_KEYS.freePlan,
      apiKey,
      target,
      QUERIES.freePlan,
      shapeFreePlan,
    ),
    await collect(
      POSTHOG_CACHE_KEYS.cancelFlow,
      apiKey,
      target,
      QUERIES.cancelFlow,
      shapeCancelFlow,
    ),
    await collect(
      POSTHOG_CACHE_KEYS.cancelServer,
      apiKey,
      target,
      QUERIES.cancelServer,
      shapeCancelServer,
    ),
    await collect(
      POSTHOG_CACHE_KEYS.firstSearchAfterPay,
      apiKey,
      target,
      QUERIES.firstSearchAfterPay,
      shapeFirstSearchAfterPay,
    ),
    await collect(
      POSTHOG_CACHE_KEYS.internalExcluded,
      apiKey,
      target,
      QUERIES.internalExcluded,
      (rows): InternalExcludedPayload => {
        const r = rows[0] ?? [];
        return { persons: cellNum(r, 0), totalPersons: cellNum(r, 1) };
      },
    ),
  ];
}

/**
 * Sync horaire de TOUS les projets configurés (ou d'un seul, pour le bouton
 * « Actualiser »). Une clé d'env absente ⇒ projet SAUTÉ (log clair, pas de
 * throw) ; une requête en échec ⇒ agrégat marqué en erreur, les autres passent.
 */
export const runHourlySync = internalAction({
  args: { projectId: v.optional(v.id("projects")) },
  handler: async (ctx, { projectId }): Promise<PosthogSyncSummary> => {
    const projects: PosthogProjectConfig[] = await ctx.runQuery(
      internal.posthogSync.listPosthogProjects,
      { projectId },
    );
    const errors: string[] = [];
    let aggregates = 0;
    let projectsSynced = 0;

    for (const proj of projects) {
      const apiKey = process.env[proj.apiKeyEnvVar];
      if (!apiKey) {
        console.warn(
          `[posthog] ${proj.slug}: variable d'env ${proj.apiKeyEnvVar} absente — projet sauté.`,
        );
        errors.push(`${proj.slug}: missing-api-key`);
        continue;
      }
      const target: PosthogTarget = {
        posthogProjectId: proj.posthogProjectId,
        host: proj.host,
      };

      const entries = await collectProjectEntries(proj.slug, apiKey, target);

      await ctx.runMutation(internal.posthogSync.upsertPosthogCache, {
        projectId: proj._id,
        computedAt: Date.now(),
        entries,
      });
      projectsSynced += 1;
      aggregates += entries.filter((e) => e.error === undefined).length;
      for (const e of entries) {
        if (e.error) errors.push(`${proj.slug}/${e.key}: ${e.error}`);
      }
    }

    return { ok: errors.length === 0, projectsSynced, aggregates, errors };
  },
});

/**
 * Bouton « Actualiser » — replanifie la sync POUR CE PROJET. Court-circuit si le
 * projet n'a pas de config PostHog (aucun appel API).
 */
export const requestPosthogSync = permissionMutation("business.read")({
  args: {},
  handler: async (ctx): Promise<{ scheduled: boolean; reason?: string }> => {
    const project = await ctx.db.get(ctx.projectId);
    if (!project?.posthog) return { scheduled: false, reason: "not-configured" };
    await ctx.scheduler.runAfter(0, internal.posthogSync.runHourlySync, {
      projectId: ctx.projectId,
    });
    return { scheduled: true };
  },
});

/**
 * Purge des clés de cache ORPHELINES — une row posthogCache dont la `key` n'est
 * plus dans POSTHOG_CACHE_KEYS (ex. `attributionHourly` retirée en C5, jamais
 * réécrite mais persistante). À lancer une fois via `npx convex run --prod
 * posthogSync:purgeStalePosthogCache '{}'`. Idempotent (rien à supprimer = []).
 */
export const purgeStalePosthogCache = internalMutation({
  args: {},
  handler: async (ctx): Promise<{ deleted: string[] }> => {
    const valid = new Set<string>(Object.values(POSTHOG_CACHE_KEYS));
    const rows = await ctx.db.query("posthogCache").collect();
    const deleted: string[] = [];
    for (const r of rows) {
      if (!valid.has(r.key)) {
        await ctx.db.delete(r._id);
        deleted.push(r.key);
      }
    }
    return { deleted };
  },
});

// ─── Lecture (UI) — CACHE UNIQUEMENT ─────────────────────────────────────────

function safeParse<T>(json: string, fallback: T): T {
  if (json === "") return fallback;
  try {
    return JSON.parse(json) as T;
  } catch {
    return fallback;
  }
}

export interface ProductAnalytics {
  /** false ⇒ projet sans config PostHog : la section affiche « non configuré ». */
  configured: boolean;
  /**
   * Horodatage du dernier PASSAGE de sync, réussi ou non (null = jamais
   * synchronisé). L'âge des chiffres en échec est dans `errors[].okAt`.
   */
  computedAt: number | null;
  /**
   * Agrégats en échec au dernier passage. `okAt` = leur dernière lecture
   * réussie, donc l'âge des chiffres affichés (null = inconnu : ligne écrite
   * avant que ce champ existe, ou jamais lue).
   */
  errors: { key: string; message: string; okAt: number | null }[];
  /** Nombre d'agrégats en cache — dit si l'échec est total ou partiel. */
  aggregateCount: number;
  /** Variable d'env de la clé PostHog du projet (son nom, jamais sa valeur). */
  apiKeyEnvVar: string | null;
  overview: OverviewPayload;
  funnels: {
    /** Atteinte BRUTE par étape (peut être non monotone — information). */
    global: FunnelPayload;
    /** Chemin séquentiel strict (monotone) — porte les taux de conversion. */
    sequential: FunnelPayload;
    source: FunnelPayload;
    language: FunnelPayload;
    /** Funnel par PAYS du visiteur (propriété d'event GeoIP, copies serveur exclues). */
    country: FunnelPayload;
    /**
     * Funnel par pays attribué PAR PERSONNE — le seul qui compte des clients.
     *
     * `country` ci-dessus attribue CHAQUE ÉTAPE au pays de SON event : l'achat
     * partant du serveur, il est écarté par le filtre géo et la dernière colonne
     * s'effondre (14 clients mesurés contre 450 chez Whop, relevé du 11/09).
     * Celui-ci prend le pays sur les events CLIENT de la personne, puis compte
     * ses étapes — achat compris, d'où qu'il soit émis.
     */
    countryPersons: FunnelPayload;
  };
  /** Répartition client/serveur par étape — rend le filtre géo vérifiable. */
  serverSideSplit: ServerSideSplitPayload;
  /** Trafic par (jour, pays) sur 30 jours — sous-lignes du détail dépliable. */
  countryDaily: CountryDailyPayload;
  timeToValue: TimeToValuePayload;
  paywall: ConversionPayload;
  /** Conversion par paywall_id (vide/'(inconnu)' tant que paywall_id n'est pas émis). */
  paywallById: ConversionPayload;
  /** Test A/B par bras (sessions forcées exclues). */
  abArms: AbArmsPayload;
  /** Test A/B par (bras × offre servie) — cf AbOffersPayload. */
  abOffers: AbOffersPayload;
  /** Test A/B par (bras × plan réellement acheté) — cf AbPurchasesPayload. */
  abPurchases: AbPurchasesPayload;
  sources: ConversionPayload;
  cohorts: CohortsPayload;
  predictors: PredictorsPayload;
  // ─── C1 — Contrat élargi (phase B) ─────────────────────────────────────────
  instrumentation: InstrumentationPayload;
  checkoutReliability: CheckoutReliabilityPayload;
  checkoutCauses: CheckoutCausesPayload;
  searchResults: SearchResultsPayload;
  scanReliability: ScanReliabilityPayload;
  scanLatency: ScanLatencyPayload;
  /** Coût d'infrastructure des scans, léger vs complet (cost_usd, $). */
  scanCost: ScanCostPayload;
  friction: FrictionPayload;
  /** Point 10 — friction d'onboarding par étape (en attente de onboarding_step). */
  frictionByStep: FrictionByStepPayload;
  /** A4 — personnes internes exclues de tous les agrégats ci-dessus (compteur). */
  internalExcluded: InternalExcludedPayload;
  /** B0a — activation par type d'utilisateur. */
  activation: ActivationPayload;
  /** B3 — test A/B par variante de paywall. */
  abVariants: AbVariantsPayload;
  /** B3 — plan gratuit. */
  freePlan: FreePlanPayload;
  /** Première recherche après paiement (la demande la plus importante). */
  firstSearchAfterPay: FirstSearchAfterPayPayload;
  /** Questionnaire de résiliation (motifs, contre-offres) — cf convex/cancelReasons. */
  cancelFlow: CancelFlowPayload;
  /** Résiliations vues par le serveur, passées ou non par le questionnaire. */
  cancelServer: CancelServerPayload;
}

const EMPTY_FUNNEL: FunnelPayload = { segments: [] };
const EMPTY_CONVERSION: ConversionPayload = { rows: [] };
const EMPTY_INSTRUMENTATION: InstrumentationPayload = { events: [], props: [] };
const EMPTY_INTERNAL_EXCLUDED: InternalExcludedPayload = {
  persons: 0,
  totalPersons: 0,
};

/**
 * Agrégats PostHog du projet, servis DEPUIS LE CACHE (jamais d'appel API dans le
 * rendu). Un projet non configuré rend `configured:false` et des payloads vides
 * → chaque carte bascule sur son état vide sans jamais afficher un 0 trompeur.
 */
export const getProductAnalytics = permissionQuery("business.read")({
  args: {},
  handler: (ctx) => getProductAnalyticsCore(ctx),
});

/** Le calcul de l'écran — appelé par la query ci-dessus ET par l'outil MCP `marches`. */
export async function getProductAnalyticsCore(
  ctx: ProjectQueryCtx,
): Promise<ProductAnalytics> {
    const project = await ctx.db.get(ctx.projectId);
    const empty: ProductAnalytics = {
      configured: project?.posthog !== undefined,
      computedAt: null,
      errors: [],
      aggregateCount: 0,
      apiKeyEnvVar: project?.posthog?.apiKeyEnvVar ?? null,
      overview: { daily: [] },
      funnels: {
        global: EMPTY_FUNNEL,
        sequential: EMPTY_FUNNEL,
        source: EMPTY_FUNNEL,
        language: EMPTY_FUNNEL,
        country: EMPTY_FUNNEL,
        countryPersons: EMPTY_FUNNEL,
      },
      serverSideSplit: { rows: [] },
      countryDaily: { rows: [] },
      timeToValue: { steps: [] },
      paywall: EMPTY_CONVERSION,
      paywallById: EMPTY_CONVERSION,
      abArms: { rows: [], startMs: null },
      abOffers: { rows: [] },
      abPurchases: { rows: [] },
      sources: EMPTY_CONVERSION,
      cohorts: { segments: [] },
      predictors: { total: 0, totalConverted: 0, behaviors: [] },
      instrumentation: EMPTY_INSTRUMENTATION,
      checkoutReliability: { rows: [] },
      checkoutCauses: { rows: [] },
      searchResults: { rows: [] },
      scanReliability: { rows: [] },
      scanLatency: { rows: [] },
      scanCost: { rows: [] },
      friction: { rows: [] },
      frictionByStep: { rows: [] },
      internalExcluded: EMPTY_INTERNAL_EXCLUDED,
      activation: { rows: [] },
      abVariants: { rows: [] },
      freePlan: {
        signups: 0,
        used: 0,
        convertedPaid: 0,
      },
      firstSearchAfterPay: {
        paid: 0,
        paidExcluded: 0,
        instrStartMs: null,
        searched: 0,
        results: [],
        medDelaySec: null,
        p90DelaySec: null,
        cancelJoinable: 0,
      },
      cancelFlow: { rows: [] },
      cancelServer: { rows: [] },
    };
    if (!empty.configured) return empty;

    const rows = await ctx.db
      .query("posthogCache")
      .withIndex("by_project_key", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    const byKey = new Map(rows.map((r) => [r.key, r]));
    const read = <T,>(key: string, fallback: T): T => {
      const row = byKey.get(key);
      return row ? safeParse<T>(row.json, fallback) : fallback;
    };

    return {
      configured: true,
      computedAt:
        rows.length > 0 ? Math.max(...rows.map((r) => r.computedAt)) : null,
      errors: rows
        .filter((r) => r.error !== undefined)
        .map((r) => ({ key: r.key, message: r.error!, okAt: r.okAt ?? null })),
      aggregateCount: rows.length,
      apiKeyEnvVar: empty.apiKeyEnvVar,
      overview: read(POSTHOG_CACHE_KEYS.overview, empty.overview),
      funnels: {
        global: read(POSTHOG_CACHE_KEYS.funnelGlobal, EMPTY_FUNNEL),
        sequential: read(POSTHOG_CACHE_KEYS.funnelSequential, EMPTY_FUNNEL),
        source: read(POSTHOG_CACHE_KEYS.funnelSource, EMPTY_FUNNEL),
        language: read(POSTHOG_CACHE_KEYS.funnelLanguage, EMPTY_FUNNEL),
        country: read(POSTHOG_CACHE_KEYS.funnelCountry, EMPTY_FUNNEL),
        countryPersons: read(POSTHOG_CACHE_KEYS.countryPersons, EMPTY_FUNNEL),
      },
      serverSideSplit: read(POSTHOG_CACHE_KEYS.serverSideSplit, { rows: [] }),
      countryDaily: read(POSTHOG_CACHE_KEYS.countryDaily, { rows: [] }),
      timeToValue: read(POSTHOG_CACHE_KEYS.timeToValue, empty.timeToValue),
      paywall: read(POSTHOG_CACHE_KEYS.paywall, EMPTY_CONVERSION),
      paywallById: read(POSTHOG_CACHE_KEYS.paywallById, EMPTY_CONVERSION),
      // Colonnes ajoutées après coup (vues du paywall, renouvellements, cibles
      // des clients) : entre le déploiement et le prochain cron, le cache porte
      // encore l'ANCIENNE forme. Sans ce recalage, l'écran afficherait NaN sur
      // des champs absents — un chiffre faux plutôt qu'un chiffre en attente.
      abArms: normalizeAbArms(
        read<AbArmsPayload>(POSTHOG_CACHE_KEYS.abArms, {
          rows: [],
          startMs: null,
        }),
      ),
      abOffers: normalizeAbOffers(
        read<AbOffersPayload>(POSTHOG_CACHE_KEYS.abOffers, { rows: [] }),
      ),
      abPurchases: normalizeAbPurchases(
        read<AbPurchasesPayload>(POSTHOG_CACHE_KEYS.abPurchases, { rows: [] }),
      ),
      sources: read(POSTHOG_CACHE_KEYS.sources, EMPTY_CONVERSION),
      cohorts: read(POSTHOG_CACHE_KEYS.cohorts, empty.cohorts),
      predictors: read(POSTHOG_CACHE_KEYS.predictors, empty.predictors),
      instrumentation: read(
        POSTHOG_CACHE_KEYS.instrumentation,
        EMPTY_INSTRUMENTATION,
      ),
      checkoutReliability: read(POSTHOG_CACHE_KEYS.checkoutReliability, {
        rows: [],
      }),
      checkoutCauses: read(POSTHOG_CACHE_KEYS.checkoutCauses, { rows: [] }),
      searchResults: read(POSTHOG_CACHE_KEYS.searchResults, { rows: [] }),
      scanReliability: read(POSTHOG_CACHE_KEYS.scanReliability, { rows: [] }),
      scanLatency: read(POSTHOG_CACHE_KEYS.scanLatency, { rows: [] }),
      scanCost: read(POSTHOG_CACHE_KEYS.scanCost, { rows: [] }),
      friction: read(POSTHOG_CACHE_KEYS.friction, { rows: [] }),
      frictionByStep: read(POSTHOG_CACHE_KEYS.frictionByStep, { rows: [] }),
      internalExcluded: read(
        POSTHOG_CACHE_KEYS.internalExcluded,
        EMPTY_INTERNAL_EXCLUDED,
      ),
      activation: read(POSTHOG_CACHE_KEYS.activation, { rows: [] }),
      abVariants: read(POSTHOG_CACHE_KEYS.abVariants, { rows: [] }),
      freePlan: read(POSTHOG_CACHE_KEYS.freePlan, empty.freePlan),
      firstSearchAfterPay: read(
        POSTHOG_CACHE_KEYS.firstSearchAfterPay,
        empty.firstSearchAfterPay,
      ),
      cancelFlow: read(POSTHOG_CACHE_KEYS.cancelFlow, empty.cancelFlow),
      cancelServer: read(POSTHOG_CACHE_KEYS.cancelServer, empty.cancelServer),
    };
}

/**
 * Les deux agrégats du questionnaire de résiliation, SEULS — pour l'outil MCP
 * `retention`, qui n'a pas à lire tout le cache (`getProductAnalyticsCore` en
 * collecte chaque ligne, ~1 Mo) pour deux clés. Mêmes lignes, même lecture que
 * l'écran.
 */
export async function getCancelReasonsCore(ctx: ProjectQueryCtx): Promise<{
  configured: boolean;
  computedAt: number | null;
  error: string | null;
  flow: CancelFlowPayload;
  server: CancelServerPayload;
}> {
  const project = await ctx.db.get(ctx.projectId);
  const out = {
    configured: project?.posthog !== undefined,
    computedAt: null as number | null,
    error: null as string | null,
    flow: { rows: [] } as CancelFlowPayload,
    server: { rows: [] } as CancelServerPayload,
  };
  if (!out.configured) return out;
  const one = (key: string) =>
    ctx.db
      .query("posthogCache")
      .withIndex("by_project_key", (q) =>
        q.eq("projectId", ctx.projectId).eq("key", key),
      )
      .first();
  const [flow, server] = await Promise.all([
    one(POSTHOG_CACHE_KEYS.cancelFlow),
    one(POSTHOG_CACHE_KEYS.cancelServer),
  ]);
  if (flow) out.flow = safeParse<CancelFlowPayload>(flow.json, out.flow);
  if (server) out.server = safeParse<CancelServerPayload>(server.json, out.server);
  const present = [flow, server].filter((r) => r !== null);
  out.computedAt = present.length > 0 ? Math.min(...present.map((r) => r.computedAt)) : null;
  out.error = present.find((r) => r.error !== undefined)?.error ?? null;
  return out;
}

/**
 * E2E — pose une configuration PostHog SANS clé (la synchro saute le projet :
 * variable d'env absente, cache intact) et range des agrégats dans le cache
 * tels que le cron les aurait rangés. Écrans et outils MCP les lisent ensuite
 * par leur chemin normal : c'est le seul moyen de mettre des chiffres PostHog
 * devant une spec sans appeler PostHog.
 */
export const e2eSeedPosthogCache = e2eMutation({
  args: {
    projectId: v.id("projects"),
    entries: v.array(
      v.object({
        key: v.string(),
        json: v.string(),
        computedAt: v.number(),
        // Un agrégat EN ÉCHEC au dernier passage, et sa dernière lecture réussie.
        error: v.optional(v.string()),
        okAt: v.optional(v.number()),
      }),
    ),
  },
  handler: async (ctx, { projectId, entries }): Promise<null> => {
    await ctx.db.patch(projectId, {
      posthog: {
        posthogProjectId: "e2e",
        host: "eu",
        apiKeyEnvVar: "POSTHOG_API_KEY_E2E_ABSENTE",
      },
    });
    for (const e of entries) {
      const existing = await ctx.db
        .query("posthogCache")
        .withIndex("by_project_key", (q) =>
          q.eq("projectId", projectId).eq("key", e.key),
        )
        .unique();
      if (existing) {
        await ctx.db.patch(existing._id, {
          json: e.json,
          computedAt: e.computedAt,
          error: e.error,
          okAt: e.okAt,
        });
      } else {
        await ctx.db.insert("posthogCache", { projectId, ...e });
      }
    }
    return null;
  },
});
