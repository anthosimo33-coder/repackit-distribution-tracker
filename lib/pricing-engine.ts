/**
 * Moteur de calcul de PAIE par PRICING (pur, testé Vitest). De l'ARGENT : la
 * source de vérité du calcul. RÉPLIQUÉ à l'identique dans convex/pricing.ts
 * (règle A6 — un module convex/ ne peut pas importer lib/). Toute évolution
 * DOIT être appliquée des DEUX côtés + couverte par les tests.
 *
 * Modèle (v2), pour un (créateur, projet) :
 *
 *  1. FIXE mensuel — réparti par VIDÉO UNIQUE PUBLIÉE, groupé par pricing,
 *     plafonné à montantFixe par (créateur, pricingId, mois). PAR VIDÉO.
 *  2. CPM — par vidéo, sur les VUES TOTALES (somme des plateformes).
 *  3. BONUS À PALIERS — créateur-niveau, sur le CUMUL TOTAL À VIE de ses vues
 *     (somme de toutes ses vidéos publiées). Chaque palier (cash ou nature) se
 *     débloque UNE fois quand le cumul atteint son seuilVues. Le CASH compte
 *     dans le total $ ; le NATURE est une récompense due (hors total $). La
 *     PERSISTANCE du déblocage (idempotent, période d'attribution, freeze) est
 *     gérée côté serveur (bonusUnlocks) ; ici on fournit le PUR :
 *       - computeMonthlyPayout → fixe + CPM (PAS de bonus par vidéo en v2) ;
 *       - tiersOf → grille de paliers (avec fallback legacy seuil unique) ;
 *       - evaluateBonusTiers → état des paliers pour la jauge (AFFICHAGE).
 *
 * Tous les montants sont arrondis au centime pour que la somme soit exacte.
 */

import { isRemunerated, type RemunerationFlags } from "./remunerate";

export type PricingSnapshot = {
  pricingId: string;
  /**
   * Devise du barème, figée à l'attribution. Absente ⇒ devise du projet. Le
   * moteur ne convertit RIEN : il la lit seulement pour ne jamais mettre deux
   * monnaies dans le même budget fixe (cf payoutGroupKey). Le plafond par vidéo
   * s'applique dans cette devise (cf convex/payCurrency).
   */
  currency?: string;
  montantFixe: number;
  nbVideosCible: number;
  tauxCPM: number;
  /**
   * SEUIL DE VUES QUI CONDITIONNE LE FIXE — 0 ou absent = aucune condition.
   *
   * Certains contrats achètent un forfait mensuel SOUS RÉSERVE d'un volume :
   * « 700 $ pour 60 vidéos, à condition de 100 000 vues cumulées sur le mois ».
   * Le seuil est ABSOLU, jamais pro-raté : sous la barre, le fixe du mois vaut
   * ZÉRO, quel que soit le nombre de vidéos livrées. C'est le sens du contrat —
   * un forfait qui ne se déclenche pas si le volume n'y est pas.
   *
   * ⚠️ IL NE TOUCHE QUE LE FIXE. Le CPM et les paliers de bonus sont calculés
   * exactement comme avant : ils rémunèrent la performance à la vue, et rien ne
   * justifie de les suspendre parce qu'un forfait ne se déclenche pas.
   */
  seuilVuesFixe?: number;
  /**
   * MINIMUM DE VUES PAR VIDÉO — 0 ou absent = aucun minimum.
   *
   * « Une vidéo doit faire au moins 200 vues pour toucher son fixe. » Chaque
   * vidéo est jugée SEULE, sur ses vues payables (les mêmes que le CPM :
   * plateformes additionnées, fenêtre J+30). Sous le minimum, sa part fixe vaut
   * ZÉRO et elle ne consomme RIEN du budget `montantFixe` : la vidéo suivante
   * prend la place (« 240 € pour 30 vidéos » = 30 vidéos qui passent la barre).
   *
   * ⚠️ IL NE TOUCHE QUE LE FIXE, comme `seuilVuesFixe` : le CPM paie la vue, il
   * reste dû sur les vues de la vidéo, et les bonus ne bougent pas.
   *
   * ⚠️ UNE VIDÉO NON MESURÉE N'EST PAS JUGÉE (cf PayoutItem.viewsUnmeasured) :
   * on ne refuse pas un fixe sur une ignorance.
   */
  minVuesParVideo?: number;
  // LEGACY v1 (seuil unique par vidéo) — conservés sur les snapshots existants,
  // PLUS utilisés par le moteur v2 (le bonus est désormais à paliers cumulés).
  seuilBonusVues?: number;
  montantBonus?: number;
};

/** Une vidéo publiée du mois : 1 assignment + ses vues totales (somme cibles). */
export type PayoutItem = {
  assignmentId: string;
  snapshot: PricingSnapshot;
  totalViews: number;
  /**
   * VUES DE LA PÉRIODE — celles mesurées à la FIN de la période, sans la fenêtre
   * de paie J+30.
   *
   * ⚠️ ELLE NE SERT QU'AU SEUIL DU FIXE, jamais au CPM. Les deux répondent à
   * deux questions différentes : le CPM paie une vidéo pour ce qu'elle a fait
   * dans SES trente jours à elle, la condition demande ce que le MOIS a produit.
   * Une vidéo publiée l'avant-veille de la clôture continue d'accumuler des vues
   * payables pendant un mois — les compter dans la condition ferait basculer un
   * mois déjà clos des semaines plus tard.
   *
   * Absente ⇒ on retombe sur `totalViews` : les appelants qui n'ont pas de borne
   * de période gardent exactement le comportement d'avant.
   */
  periodViews?: number;
  /**
   * Au moins un post RÉMUNÉRÉ de la vidéo n'a PAS de mesure (jamais relevé,
   * collecte en échec, compteur masqué — cf convex/collectAvailability).
   *
   * Le minimum par vidéo ne la juge PAS : ses vues connues ne sont qu'une
   * partie de ses vues réelles, et la règle de la paie est « on signale, on paie
   * quand même ». Absent ⇒ mesurée, jugée normalement.
   */
  viewsUnmeasured?: boolean;
  /**
   * VIDÉO EN PLUS — postée à l'initiative du créateur, hors de nos missions
   * (`assignments.initiative === "creator"`).
   *
   * Décision du 04/12/2026 (option B) : le fixe reste réservé à nos missions.
   * Une vidéo en plus ne prend une place du fixe QUE pour remplacer une mission
   * du même groupe restée sous le minimum de vues, et jamais la place d'une
   * mission qui n'a pas été faite. Sinon elle garde le CPM et les bonus, à 0 de
   * fixe. Absent ⇒ mission, comportement d'avant.
   */
  extra?: boolean;
};

export type PerPricing = {
  pricingId: string;
  /** Un assignment RÉEL de ce groupe (représentant de la ligne « Fixe » gelée). */
  firstAssignmentId: string;
  videoCount: number;
  nbVideosCible: number;
  montantFixe: number;
  fixePerVideo: number;
  fixed: number;
  cpm: number;
  /** Seuil conditionnant le fixe (0 = aucun). */
  seuilVuesFixe: number;
  /** Vues CUMULÉES du groupe — l'assiette comparée au seuil. */
  groupViews: number;
  /**
   * Le fixe est-il ANNULÉ par la condition ? `true` ⇒ `fixed` vaut 0 alors que
   * `montantFixe` annonce toujours le contrat : l'écran doit pouvoir dire
   * « 0 sur 700 — seuil non atteint », pas afficher un contrat à zéro.
   */
  fixeBloque: boolean;
  /** Minimum de vues par vidéo (0 = aucun). */
  minVuesParVideo: number;
  /**
   * Vidéos du groupe SOUS le minimum : part fixe nulle, aucune place prise dans
   * le budget. Comptées dans `videoCount` (elles sont publiées) — l'écran dit
   * « 24 payées sur 26 », jamais « 24 publiées ».
   */
  videosSousMinimum: number;
  /**
   * Vidéos EN PLUS du groupe (cf PayoutItem.extra). Absent quand il n'y en a
   * aucune : la sortie d'un groupe sans vidéo en plus reste celle d'avant.
   * `videoCount` et `videosSousMinimum` ne comptent QUE les missions.
   */
  extras?: number;
  /** Parmi elles, celles qui ont pris la place d'une mission sous le minimum. */
  extrasRemplacantes?: number;
  // ─── AFFICHAGE SEUL — le détail du calcul sur l'écran Paiements ─────────
  // Aucun montant n'en dépend : `fixed` et `cpm` restent la paie. Lus sur le
  // snapshot figé du groupe, jamais sur le barème courant.
  /** Taux CPM figé du groupe (identique pour tous ses membres, cf payoutGroupKey). */
  tauxCPM: number;
  /** Vues payables du groupe, missions ET vidéos en plus : l'assiette du CPM, avant plafond. */
  cpmViews: number;
  /** Ce que le plafond par vidéo a retiré du CPM du groupe (déjà déduit de `cpm`). */
  cpmRogne: number;
  /** Vidéos du groupe dont la paie a touché le plafond par vidéo. */
  videosPlafonnees: number;
  /** Vidéos qui ont reçu une part du fixe (missions, et vidéos en plus remplaçantes). */
  videosAuFixe: number;
  /** Missions qui passaient le minimum mais n'ont rien reçu : le forfait était déjà plein. */
  videosHorsForfait: number;
};

export type PerAssignment = {
  assignmentId: string;
  pricingId: string;
  /** Assiette AVANT plafond (vues payables retenues). */
  totalViews: number;
  cpm: number;
  /**
   * PART FIXE de cette vidéo, APRÈS plafond — la moitié manquante du coût.
   *
   * `cpm` seul ne suffit pas à dire ce qu'une vidéo a coûté : sur un barème au
   * FIXE SEUL il vaut 0, et la vidéo n'en est pas gratuite. Exposé parce que le
   * coût par MARCHÉ (convex/marketCost) se répartit sur des comptes, un cran
   * plus bas que la créatrice — et qu'un second calcul de la part fixe hors du
   * moteur finirait par diverger de celui qui paie.
   *
   * ⚠️ NON ARRONDIE. Le moteur arrondit le fixe au niveau du GROUPE ; arrondir
   * aussi chaque vidéo fait dériver la somme du total (10 centimes sur 30 vidéos
   * à 1,666…). Arrondissez à l'agrégation, pas ici. Somme du groupe =
   * `perPricing.fixed`, dépassement de plafond déjà retiré vidéo par vidéo.
   */
  fixed: number;

  /**
   * Vues réellement FACTURÉES — celles qui ont produit le CPM versé.
   *
   * `totalViews` est l'assiette AVANT plafond ; au-delà du seuil où la vidéo
   * atteint MAX_PAY_PER_VIDEO_EUR, chaque vue supplémentaire est GRATUITE. Les
   * compter dans un ratio « par 1000 vues » fait baisser ce ratio sans qu'un
   * centime ait été dépensé — mesuré en prod le 03/09/2026 : une vidéo de Kelly
   * plafonnée à 150 $ a pris 107 400 vues en 24 h et a fait tomber le RPM d'août
   * de 1,88 € à 1,69 € pour 0 $.
   *
   * Barème au CPM : `min(vues, seuil)`, `seuil = (plafond − part fixe) / tauxCPM
   * × 1000`. Sous le plafond c'est exactement `totalViews` ; au-dessus, le seuil.
   * Barème au FIXE SEUL : `totalViews` — la vidéo est un achat forfaitaire, ses
   * vues sont toutes achetées (0 si le budget fixe est épuisé). Jamais de
   * division par zéro : `tauxCPM = 0` ne passe pas par la branche qui divise.
   */
  billedViews: number;
  /** Sous le minimum de vues par vidéo : fixe non dû (cf PricingSnapshot.minVuesParVideo). */
  sousMinimum: boolean;
  /** Vidéo en plus (absent pour une mission). */
  extra?: true;
  /**
   * Vidéo en plus qui a pris dans le fixe la place de CETTE mission, restée
   * sous le minimum de vues. Absent ⇒ hors forfait (CPM et bonus seulement).
   */
  remplace?: string;
};

export interface MonthlyPayout {
  fixedTotal: number;
  cpmTotal: number;
  total: number; // fixe + CPM (le bonus cash à paliers est ajouté côté serveur)
  perPricing: PerPricing[];
  perAssignment: PerAssignment[];
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Plafond DUR de rémunération PAR VIDÉO — GLOBAL, tous projets (Snytch, RepackIt,
 * …), JAMAIS scopé par projet. Dès que la paie d'UNE vidéo (part fixe + CPM ; ou
 * base + bonus dans le modèle legacy) atteint ce montant, elle est plafonnée —
 * même à des dizaines de millions de vues. Appliqué à la SOURCE du calcul par
 * vidéo (computeMonthlyPayout / estimateMissionEarnings ici ; computeEarnings
 * dans lib/earnings) et RÉPLIQUÉ côté convex (A6). Le total mensuel = SOMME des
 * vidéos DÉJÀ plafonnées (le cap est par vidéo, jamais sur le total agrégé).
 */
export const MAX_PAY_PER_VIDEO_EUR = 150;

/** CPM d'une vidéo (vues totales, toutes plateformes confondues). */
export function assignmentCpm(snapshot: PricingSnapshot, totalViews: number): number {
  const v = Math.max(0, totalViews);
  return round2((v / 1000) * snapshot.tauxCPM);
}

/** Fixe par vidéo (figé) ; 0 si nbVideosCible invalide (garde anti /0). */
function fixePerVideo(snapshot: PricingSnapshot): number {
  if (!(snapshot.nbVideosCible > 0)) return 0;
  return snapshot.montantFixe / snapshot.nbVideosCible;
}

/**
 * La vidéo est-elle SOUS le minimum de vues de son barème ? Faux sans minimum,
 * et faux sur une vidéo non mesurée (cf PayoutItem.viewsUnmeasured). Point de
 * décision UNIQUE du minimum — le moteur, l'estimation et les écrans le lisent
 * tous ici. SOURCE UNIQUE (pure, testée Vitest) — RÉPLIQUÉE dans
 * convex/pricing.ts (règle A6).
 */
export function isUnderVideoMinimum(
  snapshot: Pick<PricingSnapshot, "minVuesParVideo">,
  views: number,
  viewsUnmeasured = false,
): boolean {
  const min = Math.max(0, snapshot.minVuesParVideo ?? 0);
  // Écrit `min > vues` et non `vues < min` : le détecteur i18n prend le `<`
  // pour une ouverture de balise (même piège que le seuil du fixe).
  return min > 0 && !viewsUnmeasured && min > Math.max(0, views);
}

/**
 * PRIX d'une mission, tel que le contrat l'annonce : la part fixe d'UNE vidéo,
 * sans condition de vues. À distinguer d'`estimateMissionEarnings(snapshot, 0)`,
 * qui répond « que touche une vidéo à 0 vue ? » — 0 si le barème exige un
 * minimum, ce qui n'est pas le prix de la mission.
 */
export function missionFixedPrice(snapshot: PricingSnapshot): number {
  return round2(fixePerVideo(snapshot));
}

export interface MissionEstimate {
  /** Part FIXE par vidéo (montantFixe / nbVideosCible). */
  fixed: number;
  /** Part CPM pour `views` (tauxCPM × views / 1000). */
  cpm: number;
  /** fixed + cpm. */
  total: number;
}

/**
 * Estimation de rému d'UNE mission (affichage fiche créateur, modèle pricing v2),
 * pilotée par un nombre de vues (slider) : FIXE/vidéo + CPM(vues). RÉUTILISE les
 * fonctions pures du moteur (fixePerVideo, assignmentCpm) → cohérent avec
 * computeMonthlyPayout, qui exclut lui aussi tout bonus du per-mission. Les
 * paliers de bonus (créateur-niveau, cumul à vie) NE sont PAS inclus ici : ils
 * vivent sur le doc pricings et sont affichés sur l'écran Paiements
 * (evaluateBonusTiers / getMyBonusStatus), pas par mission.
 */
export function estimateMissionEarnings(
  snapshot: PricingSnapshot,
  views: number,
): MissionEstimate {
  // Sous le minimum de vues par vidéo, la part fixe n'est pas due : même point
  // de décision que computeMonthlyPayout (isUnderVideoMinimum).
  const fixed = isUnderVideoMinimum(snapshot, views) ? 0 : round2(fixePerVideo(snapshot));
  const cpm = assignmentCpm(snapshot, views);
  const total = round2(fixed + cpm);
  if (total <= MAX_PAY_PER_VIDEO_EUR) return { fixed, cpm, total };
  // Plafond 150 $/vidéo : on garde la part fixe et on rogne le CPM (puis le fixe
  // au cas pathologique fixe/vidéo > 150). Cohérent avec computeMonthlyPayout.
  const cappedFixed = Math.min(fixed, MAX_PAY_PER_VIDEO_EUR);
  const cappedCpm = round2(MAX_PAY_PER_VIDEO_EUR - cappedFixed);
  return { fixed: cappedFixed, cpm: cappedCpm, total: MAX_PAY_PER_VIDEO_EUR };
}

// ─── Warmup — exclusion des posts de la paie (par POST) ──────────────────────

/** Un post publié d'une vidéo : ses vues + son flag warmup. */
/**
 * Vues d'un post + ses flags de rémunération (isRemunerated → paie).
 * `blocksMissionPay` : post FAUTIF (doublon, autre compte, privé, supprimé — cf
 * convex/missionPayBlock) ; un seul suffit pour que la vidéo ne soit pas payée.
 */
export type PublicationViews = RemunerationFlags & { views: number; blocksMissionPay?: boolean };

export interface PayableViews {
  /** Σ des vues des posts NON-warmup — base du CPM ET du cumul de paliers. */
  payableViews: number;
  /**
   * La vidéo compte-t-elle comme une VIDÉO PAYABLE (part fixe) ? true sauf si
   * elle a ≥1 post ET qu'ils sont TOUS warmup (→ vidéo entièrement warmup,
   * exclue du fixe). Une vidéo SANS post matérialisé garde le comportement
   * historique (compte pour le fixe) → un post warmup ne peut que RETIRER.
   */
  hasPayablePost: boolean;
}

/**
 * Vues PAYABLES d'une vidéo = somme des vues de ses posts RÉMUNÉRÉS (isRemunerated).
 * Les posts non rémunérés sont EXCLUS : ni CPM sur leurs vues, ni cumul pour les
 * paliers. `hasPayablePost` pilote le FIXE (une vidéo sans aucun post rémunéré ne
 * compte pas comme vidéo publiée). SOURCE UNIQUE (pure, testée Vitest) — RÉPLIQUÉE
 * dans convex/pricing.ts (règle A6). Tant que `remunere` est absent, isRemunerated
 * retombe sur !isWarmup → payableViews et hasPayablePost STRICTEMENT INCHANGÉS.
 */
export function payableAssignmentViews(pubs: PublicationViews[]): PayableViews {
  // Un post fautif et la vidéo n'est pas payée du tout : ni fixe, ni CPM sur
  // les vues de ses AUTRES posts (arbitrage du 01/12/2026, cf
  // convex/missionPayBlock).
  if (pubs.some((p) => p.blocksMissionPay === true)) {
    return { payableViews: 0, hasPayablePost: false };
  }
  let payableViews = 0;
  let remuneratedCount = 0;
  for (const p of pubs) {
    if (!isRemunerated(p)) continue;
    remuneratedCount += 1;
    payableViews += Math.max(0, p.views);
  }
  return {
    payableViews,
    hasPayablePost: pubs.length === 0 || remuneratedCount > 0,
  };
}

/**
 * Part de la paie d'UNE vidéo réellement engagée pour ses posts PROMO — sert aux
 * indicateurs dont le DÉNOMINATEUR est en vues promo (RPM coût, coût
 * d'acquisition), où mélanger les deux périmètres gonfle le chiffre.
 *
 * Le CPM est payé sur les vues PAYABLES (posts rémunérés), qui incluent un post
 * warmup RÉMUNÉRÉ — l'exception historique traitée par le champ `remunere`. Ces
 * vues-là sont HORS promo : sans prorata, une vidéo qui mêle un post promo et un
 * post warmup rémunéré ferait entrer sa paie de warmup au numérateur alors que
 * ses vues de warmup restent hors du dénominateur. Le CPM étant linéaire en vues,
 * le prorata `promoPaidViews / payableViews` est EXACT, pas une estimation (et il
 * répartit proportionnellement une vidéo plafonnée à MAX_PAY_PER_VIDEO_EUR).
 *
 * Le FIXE, lui, est par VIDÉO : une vidéo qui porte au moins un post promo est
 * une vidéo promo, son fixe compte EN ENTIER. Une vidéo entièrement warmup n'a
 * aucun post promo et n'est pas censée passer par ici.
 *
 * `payableViews` à 0 (vidéo publiée pas encore mesurée) ⇒ aucun CPM n'a pu être
 * gagné, il ne reste que le fixe. Le CPM étant calculé SUR ces vues payables, il
 * vaut alors 0 de toute façon ; on retient 0 plutôt que 1 pour que le contrat de
 * la fonction (aucune paie hors promo au numérateur) tienne même sur une entrée
 * incohérente. SOURCE UNIQUE (pure, testée Vitest) — RÉPLIQUÉE dans
 * convex/pricing.ts (règle A6).
 */
export function promoVideoCost(
  fixed: number,
  cpm: number,
  payableViews: number,
  promoPaidViews: number,
): number {
  const payable = Math.max(0, payableViews);
  const promo = Math.min(Math.max(0, promoPaidViews), payable);
  const share = payable > 0 ? promo / payable : 0;
  return round2(Math.max(0, fixed) + Math.max(0, cpm) * share);
}

/**
 * Paie du mois (FIXE + CPM) à partir des vidéos publiées (1 item par assignment
 * publié). PAS de bonus par vidéo en v2 (le bonus est créateur-niveau à paliers
 * cumulés, géré séparément).
 */
/**
 * Clé de GROUPE — le pricingId NE SUFFIT PAS.
 *
 * Le barème est FIGÉ par assignation (`pricingSnapshot`) mais un pricing peut
 * être ÉDITÉ EN PLACE : deux assignations du MÊME pricingId portent alors des
 * termes différents. Grouper sur le seul pricingId mélangeait ces générations,
 * et le calcul de groupe lisait `groupItems[0].snapshot` → la part fixe
 * dépendait de l'ORDRE DES DOCUMENTS. Constaté en prod : un cycle de 7 vidéos
 * à 100 $/60 + 12 à 0 $/60 valait 69,50 $ ou 37,83 $ selon le tirage.
 *
 * La clé inclut donc TOUS les termes que le calcul de groupe utilise. Deux
 * générations = deux groupes, chacun avec SON budget `montantFixe` — ce qui est
 * la seule lecture cohérente avec le figement : les vidéos attribuées sous un
 * barème à 0 $ de fixe ne peuvent pas puiser dans le budget fixe d'un autre.
 *
 * ⚠️ Toute valeur de barème lue AU NIVEAU DU GROUPE doit figurer ici.
 */
function payoutGroupKey(s: PricingSnapshot): string {
  // ⚠️ LE SEUIL EN FAIT PARTIE. Sans lui, deux générations de snapshot qui ne
  // diffèrent QUE par la condition tomberaient dans le même groupe, donc dans le
  // même budget fixe — et la condition de l'une déciderait pour l'autre.
  // ⚠️ LA DEVISE AUSSI. Le budget fixe se lit au niveau du groupe : 465 et 400
  // ne se comparent pas s'ils ne sont pas dans la même monnaie. Absente sur les
  // snapshots d'avant ⇒ segment vide, regroupement strictement inchangé.
  return [
    s.pricingId,
    s.montantFixe,
    s.nbVideosCible,
    s.tauxCPM,
    s.seuilVuesFixe ?? 0,
    s.currency ?? "",
    // LE MINIMUM PAR VIDÉO AUSSI : il décide quelles vidéos puisent dans le
    // budget fixe du groupe. Deux générations qui ne diffèrent que par lui ne
    // partagent pas un budget.
    s.minVuesParVideo ?? 0,
  ].join("|");
}

export function computeMonthlyPayout(items: PayoutItem[]): MonthlyPayout {
  const groups = new Map<string, PayoutItem[]>();
  for (const it of items) {
    const key = payoutGroupKey(it.snapshot);
    const arr = groups.get(key);
    if (arr) arr.push(it);
    else groups.set(key, [it]);
  }

  const perPricing: PerPricing[] = [];
  const perAssignment: PerAssignment[] = [];
  let fixedTotal = 0;
  let cpmTotal = 0;

  for (const groupItems of groups.values()) {
    // Le budget fixe est le SEUL paramètre encore lu au niveau du groupe, et il
    // est identique pour tous ses membres par construction (cf payoutGroupKey) —
    // donc indépendant de l'ordre. Tout le reste se lit par ITEM, sur SON
    // snapshot, exactement comme le CPM.
    // VIDÉOS EN PLUS APRÈS LES MISSIONS (option B, 04/12/2026) : le fixe va
    // d'abord à nos missions, dans leur ordre ; une vidéo en plus ne peut
    // prendre que la place d'une mission restée sous le minimum. Tri stable, et
    // sans vidéo en plus l'ordre — donc la sortie — reste exactement celui d'avant.
    const missions = groupItems.filter((it) => !it.extra);
    const extras = groupItems.filter((it) => it.extra);
    const ordered = extras.length === 0 ? groupItems : [...missions, ...extras];
    const groupSnapshot = ordered[0].snapshot;
    const videoCount = missions.length;

    // ─── CONDITION DE VUES SUR LE FIXE ─────────────────────────────────────
    // L'assiette est la somme des vues du groupe — LES MÊMES vues que celles qui
    // paient le CPM (`payableViews` côté serveur). Un second sens du mot
    // « vues » rendrait la jauge de la créatrice incompréhensible : elle lirait
    // un total ici et un autre sur sa vidéo.
    //
    // Le seuil est ABSOLU. Le pro rata a été écarté : à 30 vidéos sur 60 il
    // ramènerait la barre à 50 000, et un forfait qui s'adapte à la
    // sous-livraison n'est plus une condition.
    //
    // Non atteint ⇒ le BUDGET tombe à zéro, et tout le reste en découle sans
    // autre exception : parts fixes nulles, plafond 150 $ appliqué au seul CPM,
    // aucune vue « achetée » sur un barème au fixe seul. Une branche ajoutée
    // plus bas aurait dû répéter chacune de ces conséquences.
    const seuilVuesFixe = Math.max(0, groupSnapshot.seuilVuesFixe ?? 0);
    // Les vues DE LA PÉRIODE (cf PayoutItem.periodViews), pas l'assiette du CPM.
    // Celles des MISSIONS seulement : les vues d'une vidéo en plus ne débloquent
    // pas le fixe de nos missions (le fixe leur reste réservé).
    const groupViews = missions.reduce(
      (s, it) => s + Math.max(0, it.periodViews ?? it.totalViews),
      0,
    );
    // Écrit `seuil > vues` et non `vues < seuil` : le détecteur i18n prend le
    // `<` pour une ouverture de balise et signale un faux littéral en dur.
    const fixeBloque = seuilVuesFixe > 0 && seuilVuesFixe > groupViews;
    const budgetFixe = fixeBloque ? 0 : groupSnapshot.montantFixe;

    // ─── Plafond 150 $/vidéo ───────────────────────────────────────────────
    // Chaque vidéo = part fixe (répartie, bornée au budget montantFixe) + CPM.
    // Le dépassement au-delà de MAX_PAY_PER_VIDEO_EUR est rogné sur le CPM en
    // premier, puis sur la part fixe (cas pathologique fixe/vidéo > 150). Sans
    // dépassement, fixedOverflow reste 0 → fixe et CPM identiques à avant.
    let remainingFixe = budgetFixe;
    let fixedRaw = 0;
    let groupCpm = 0;
    let fixedOverflow = 0;
    let videosSousMinimum = 0;
    let extrasRemplacantes = 0;
    let cpmViews = 0;
    let cpmRogne = 0;
    let videosPlafonnees = 0;
    let videosAuFixe = 0;
    let videosHorsForfait = 0;
    // Missions sous le minimum, dans l'ordre : les places qu'une vidéo en plus
    // a le droit de reprendre, une chacune.
    const placesARemplacer: string[] = [];
    for (const it of ordered) {
      // ─── MINIMUM DE VUES PAR VIDÉO ───────────────────────────────────────
      // Jugée SEULE, sur ses vues payables (l'assiette du CPM). Sous la barre,
      // sa part fixe vaut 0 AVANT de toucher au budget : elle ne prend pas la
      // place d'une vidéo qui, elle, passe le minimum. Tout le reste en découle
      // comme pour un budget épuisé : plafond 150 $ sur le seul CPM, aucune vue
      // « achetée » sur un barème au fixe seul.
      const sousMinimum = isUnderVideoMinimum(it.snapshot, it.totalViews, it.viewsUnmeasured);
      if (sousMinimum && !it.extra) {
        videosSousMinimum += 1;
        placesARemplacer.push(it.assignmentId);
      }
      // Part fixe de CETTE vidéo, lue sur SON snapshot (jamais celui du voisin).
      let perVideo = sousMinimum ? 0 : fixePerVideo(it.snapshot);
      // Vidéo en plus : une place du fixe SEULEMENT en remplacement d'une
      // mission sous le minimum, et s'il reste du budget (au demi-centime près :
      // 200/30 laisse un reliquat flottant après la 30ᵉ vidéo).
      let remplace: string | undefined;
      if (it.extra) {
        if (perVideo > 0 && placesARemplacer.length > 0 && remainingFixe >= 0.005) {
          remplace = placesARemplacer.shift();
          extrasRemplacantes += 1;
        } else {
          perVideo = 0;
        }
      }
      const fixedShare = Math.min(perVideo, Math.max(0, remainingFixe));
      remainingFixe -= fixedShare;
      fixedRaw += fixedShare;
      const cpm = assignmentCpm(it.snapshot, it.totalViews);
      const excess = Math.max(0, fixedShare + cpm - MAX_PAY_PER_VIDEO_EUR);
      const cpmOverflow = Math.min(cpm, excess);
      fixedOverflow += excess - cpmOverflow;
      const cappedCpm = round2(cpm - cpmOverflow);
      groupCpm = round2(groupCpm + cappedCpm);
      const views = Math.max(0, it.totalViews);
      // Affichage seul (cf PerPricing.tauxCPM). Le demi-centime écarte le bruit
      // flottant : 200/30 laisse un reliquat après la 30ᵉ vidéo.
      cpmViews += views;
      cpmRogne += cpmOverflow;
      if (excess >= 0.005) videosPlafonnees += 1;
      if (fixedShare >= 0.005) videosAuFixe += 1;
      else if (!it.extra && perVideo > 0 && budgetFixe > 0) videosHorsForfait += 1;
      // Vues FACTURÉES.
      //
      // Barème au CPM (tauxCPM > 0) : les vues en deçà du SEUIL où la vidéo
      // atteint le plafond. Au-delà, chaque vue est un EXCÉDENT gratuit. Le seuil
      // est calculé exactement, PAS depuis le ratio des montants arrondis au
      // centime — la conversion inverse dérivait (149 999 au lieu de 150 000).
      //
      // Barème au FIXE SEUL (tauxCPM = 0) : la paie ne scale PAS du tout avec les
      // vues, la vidéo est un achat FORFAITAIRE. Toutes ses vues sont donc
      // achetées — les exclure rendrait invisible une créatrice entière (cas
      // « Cintia - Brazil », 5 $/vidéo, 30 vidéos au contrat), alors que son coût,
      // lui, pèse sur la marge. C'est la différence avec l'excédent du plafond :
      // là il reste une part scalante et on ne rogne que ce qui la dépasse.
      // Budget fixe ÉPUISÉ (fixedShare = 0, p. ex. la 31ᵉ vidéo d'un barème à 30) :
      // la vidéo n'est payée ni au fixe ni au CPM → aucune vue achetée.
      const billableViews =
        it.snapshot.tauxCPM > 0
          ? Math.max(0, (MAX_PAY_PER_VIDEO_EUR - fixedShare) / it.snapshot.tauxCPM) * 1000
          : fixedShare > 0
            ? views
            : 0;
      perAssignment.push({
        assignmentId: it.assignmentId,
        pricingId: it.snapshot.pricingId,
        totalViews: views,
        cpm: cappedCpm,
        // NON ARRONDIE, délibérément : le moteur arrondit le fixe au niveau du
        // GROUPE (cf `fixed` plus bas). Arrondir ici aussi ferait dériver la
        // somme des vidéos du total du groupe — mesuré à 10 centimes sur 30
        // vidéos à 1,666…. L'appelant arrondit quand il agrège.
        fixed: fixedShare - (excess - cpmOverflow),
        billedViews: Math.round(Math.min(views, billableViews)),
        sousMinimum,
        ...(it.extra ? { extra: true as const } : {}),
        ...(remplace !== undefined ? { remplace } : {}),
      });
    }
    // Arrondi AU NIVEAU DU GROUPE, comme avant : à snapshots homogènes (le cas
    // normal) la somme des parts vaut min(videoCount × perVideo, budget) et le
    // résultat est identique au centime près à l'implémentation précédente.
    const fixed = round2(round2(fixedRaw) - fixedOverflow);

    perPricing.push({
      pricingId: groupSnapshot.pricingId,
      // Un membre RÉEL de CE groupe : depuis que deux générations de snapshot
      // peuvent partager un pricingId, chercher un représentant par pricingId
      // seul renverrait le même assignment pour les deux groupes (ligne « Fixe »
      // gelée attribuée à la mauvaise vidéo).
      firstAssignmentId: ordered[0].assignmentId,
      videoCount,
      nbVideosCible: groupSnapshot.nbVideosCible,
      // Le CONTRAT, pas le budget effectif : bloqué, l'écran doit lire
      // « 0 sur 700 », jamais « 0 sur 0 ».
      montantFixe: groupSnapshot.montantFixe,
      fixePerVideo: round2(fixePerVideo(groupSnapshot)),
      fixed,
      cpm: groupCpm,
      seuilVuesFixe,
      groupViews,
      fixeBloque,
      minVuesParVideo: Math.max(0, groupSnapshot.minVuesParVideo ?? 0),
      videosSousMinimum,
      ...(extras.length > 0 ? { extras: extras.length, extrasRemplacantes } : {}),
      tauxCPM: groupSnapshot.tauxCPM,
      cpmViews,
      cpmRogne: round2(cpmRogne),
      videosPlafonnees,
      videosAuFixe,
      videosHorsForfait,
    });
    fixedTotal = round2(fixedTotal + fixed);
    cpmTotal = round2(cpmTotal + groupCpm);
  }

  return {
    fixedTotal,
    cpmTotal,
    total: round2(fixedTotal + cpmTotal),
    perPricing,
    perAssignment,
  };
}

// ─── Paliers de bonus (cumul de vues créateur) ───────────────────────────────

export type BonusTier = {
  seuilVues: number;
  rewardType: "cash" | "nature";
  montant?: number;
  libelle?: string;
  /**
   * Récompense NATURE uniquement — ce que l'objet nous COÛTE réellement (prix
   * d'achat négocié), JAMAIS son prix public ni sa valeur perçue par la
   * créatrice. Sert à faire entrer les iPhone/MacBook/voitures dans l'économie du
   * moteur ; absent ⇒ la récompense s'affiche sans montant (tiret), jamais à 0.
   * Non affiché à la créatrice : c'est un coût interne, pas sa rémunération.
   */
  coutReel?: number;
};

/** Source de paliers d'un pricing (avec fallback legacy seuil unique → 1 cash). */
export function tiersOf(pricing: {
  bonusTiers?: BonusTier[];
  seuilBonusVues?: number;
  montantBonus?: number;
}): BonusTier[] {
  if (pricing.bonusTiers && pricing.bonusTiers.length > 0) {
    return pricing.bonusTiers;
  }
  if (
    (pricing.seuilBonusVues ?? 0) > 0 &&
    (pricing.montantBonus ?? 0) > 0
  ) {
    return [
      {
        seuilVues: pricing.seuilBonusVues!,
        rewardType: "cash",
        montant: pricing.montantBonus!,
      },
    ];
  }
  return [];
}

export interface BonusTierEvaluation {
  /** Paliers franchis (seuil ≤ cumul), triés par seuil croissant. */
  crossed: BonusTier[];
  /** Total $ des paliers CASH franchis (les nature sont exclus). */
  cashCrossedTotal: number;
  /** Paliers NATURE franchis (récompenses dues). */
  natureCrossed: BonusTier[];
  /** Prochain palier non encore franchi (le plus bas au-dessus du cumul). */
  nextTier: BonusTier | null;
  /** Vues restantes avant le prochain palier (null si aucun). */
  viewsToNext: number | null;
}

/**
 * État des paliers pour un cumul donné — AFFICHAGE (jauge) UNIQUEMENT. Le $
 * réellement crédité vient des bonusUnlocks persistés (serveur), jamais d'ici.
 */
export function evaluateBonusTiers(
  cumulViews: number,
  tiers: BonusTier[],
): BonusTierEvaluation {
  const cumul = Math.max(0, cumulViews);
  const sorted = [...tiers].sort((a, b) => a.seuilVues - b.seuilVues);
  const crossed = sorted.filter((t) => cumul >= t.seuilVues);
  const cashCrossedTotal = round2(
    crossed
      .filter((t) => t.rewardType === "cash")
      .reduce((s, t) => s + (t.montant ?? 0), 0),
  );
  const natureCrossed = crossed.filter((t) => t.rewardType === "nature");
  const nextTier = sorted.find((t) => cumul < t.seuilVues) ?? null;
  return {
    crossed,
    cashCrossedTotal,
    natureCrossed,
    nextTier,
    viewsToNext: nextTier ? Math.max(0, nextTier.seuilVues - cumul) : null,
  };
}

// ─── Bonus PAR VIDÉO (seuils de vues d'UNE vidéo) ────────────────────────────
//
// DISJOINT des paliers ci-dessus, qui se jugent sur le CUMUL à vie de la
// créatrice : ici chaque vidéo est évaluée SEULE, sur ses propres vues, et
// rapporte son bonus à elle. « 50 k vues → 10 $, 100 k → 20 $. »
//
// Trois règles tranchées au lancement (28/09/2026) :
//   - l'assiette est celle des paliers (vues RÉMUNÉRÉES ET en promo, retenues
//     par la fenêtre de paie) — un post warmup rémunéré ne débloque pas de bonus ;
//   - le bonus S'AJOUTE au-dessus du plafond MAX_PAY_PER_VIDEO_EUR, qui reste
//     sur fixe + CPM : son maximum est connu d'avance (le haut de la grille) ;
//   - la grille est lue EN DIRECT sur le barème (aucun snapshot) : la rattacher
//     à un barème vaut pour toutes ses vidéos non encore payées.
//
// CASH uniquement : une récompense en nature par vidéo n'a pas de sens produit.

/** Un palier du bonus par vidéo. */
export type VideoBonusTier = { seuilVues: number; montant: number };

/**
 * Grille de bonus par vidéo.
 *
 * `cumulative` — les paliers franchis s'ADDITIONNENT-ils ? Avec 50 k → 10 et
 * 100 k → 20, une vidéo à 120 k touche 30 si oui, 20 si non (seul le palier le
 * plus haut atteint paie).
 */
export type VideoBonusGrid = {
  tiers: VideoBonusTier[];
  cumulative: boolean;
};

export interface VideoBonusEvaluation {
  /** Paliers franchis (seuil ≤ vues), triés par seuil croissant. */
  crossed: VideoBonusTier[];
  /** Ce que la vidéo touche au titre du bonus. */
  amount: number;
  /** Prochain palier non franchi (le plus bas au-dessus des vues). */
  nextTier: VideoBonusTier | null;
  /** Vues restantes avant le prochain palier (null si aucun). */
  viewsToNext: number | null;
}

/**
 * Bonus d'UNE vidéo pour ses vues. Grille absente ou vide ⇒ 0, et c'est l'état
 * de tous les barèmes d'avant ce bonus : aucun montant existant ne bouge.
 * SOURCE UNIQUE (pure, testée Vitest) — RÉPLIQUÉE dans convex/pricing.ts (A6).
 */
export function evaluateVideoBonus(
  views: number,
  grid: VideoBonusGrid | null | undefined,
): VideoBonusEvaluation {
  const v = Math.max(0, views);
  const sorted = [...(grid?.tiers ?? [])].sort((a, b) => a.seuilVues - b.seuilVues);
  const crossed = sorted.filter((t) => v >= t.seuilVues);
  const nextTier = sorted.find((t) => v < t.seuilVues) ?? null;
  const amount =
    crossed.length === 0
      ? 0
      : grid?.cumulative
        ? round2(crossed.reduce((s, t) => s + Math.max(0, t.montant), 0))
        : round2(Math.max(0, crossed[crossed.length - 1].montant));
  return {
    crossed,
    amount,
    nextTier,
    viewsToNext: nextTier ? Math.max(0, nextTier.seuilVues - v) : null,
  };
}

/** Raccourci : le seul montant (cf evaluateVideoBonus). */
export function videoBonusAmount(
  grid: VideoBonusGrid | null | undefined,
  views: number,
): number {
  return evaluateVideoBonus(views, grid).amount;
}

/**
 * Ce qu'une vidéo est encore DUE au titre de son bonus : ce qu'elle vaut
 * aujourd'hui moins ce qui lui a déjà été versé (lignes `video_bonus` gelées),
 * jamais négatif — un montant payé ne se reprend pas, même si la grille baisse
 * ou si des vues sont retirées. C'est le COMPLÉMENT qu'un cycle suivant porte
 * quand le cycle de la vidéo a été payé avant qu'elle franchisse son palier
 * (cf convex/videoBonusCarry). Sans rien de versé, c'est le bonus entier.
 */
export function videoBonusComplement(
  grid: VideoBonusGrid | null | undefined,
  views: number,
  alreadyPaid: number,
): number {
  return Math.max(0, round2(videoBonusAmount(grid, views) - Math.max(0, alreadyPaid)));
}
