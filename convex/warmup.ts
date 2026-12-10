/**
 * P5 — Réplique SERVEUR des helpers warmup (règle A6 : convex/ ne peut pas
 * importer lib/). Doit rester en phase avec lib/warmup.ts (mêmes valeurs, même
 * sémantique). Les tests de référence vivent côté lib (lib/warmup.test.ts).
 *
 * Pas de `export const meta`/fonction Convex ici : module de pures fonctions
 * importé par convex/comptes.ts.
 *
 * ⚠️ LE JOUR N'EST PLUS UTC — il est celui de la CRÉATRICE. Le décompte de
 * warmup suivait la journée UTC, ce qui faisait perdre un jour à toute
 * créatrice qui cochait après 20 h heure de New York : son check partait dans
 * la journée UTC du LENDEMAIN, et son check du lendemain matin était refusé
 * (« le check du jour est déjà fait »). Le fuseau vient désormais de
 * `creators.timezone`, via `convex/creatorDay.ts` — définition UNIQUE du jour
 * dans tout le dépôt. Cf docs/diagnostic-fuseaux.md.
 */
import { dayKey, zoneOrNeutral, type CreatorZone } from "./creatorDay";
import { PLATEFORME_KEY, type Plateforme, type PlateformeKey } from "./platforms";

export type { CreatorZone };

const DAY_MS = 86_400_000;



// Réplique de lib/warmup (A6). Barème de DERNIER RECOURS : la durée de warmup
// est une règle PRODUIT par projet (projects.warmupTargetDays), pas une
// constante de l'app. Durée figée au démarrage du warmup → changement non
// rétroactif sur les warmups en cours.
// 2026-12-04 : 3 jours sur TikTok et Instagram dans TOUS les projets, repli
// compris (un projet créé sans réglage ne repart pas sur 7 et 14).
export const WARMUP_TARGET_DAYS_FALLBACK = {
  youtube: 7,
  tiktok: 3,
  instagram: 3,
  facebook: 7,
  snapchat: 7,
} as const satisfies Record<PlateformeKey, number>;

export type WarmupTargetDays = Record<PlateformeKey, number>;

/**
 * Barème effectif d'un projet — unique porte d'entrée vers le défaut.
 *
 * Repli CHAMP PAR CHAMP : un projet ne définit que les plateformes de son
 * périmètre (Snytch ne fait pas de YouTube), les autres retombent sur le
 * dernier recours. Donner une valeur à une plateforme hors périmètre
 * affirmerait une règle qui n'existe pas.
 */
export function warmupTargetDaysOf(project: {
  warmupTargetDays?: Partial<WarmupTargetDays> | null;
}): WarmupTargetDays {
  const p = project.warmupTargetDays ?? {};
  return {
    tiktok: p.tiktok ?? WARMUP_TARGET_DAYS_FALLBACK.tiktok,
    instagram: p.instagram ?? WARMUP_TARGET_DAYS_FALLBACK.instagram,
    youtube: p.youtube ?? WARMUP_TARGET_DAYS_FALLBACK.youtube,
    facebook: p.facebook ?? WARMUP_TARGET_DAYS_FALLBACK.facebook,
    snapchat: p.snapchat ?? WARMUP_TARGET_DAYS_FALLBACK.snapchat,
  };
}

/**
 * Durée par défaut de la plateforme DANS CE PROJET.
 *
 * ⚠️ `days` est OBLIGATOIRE : un site d'écriture oublié doit casser le
 * typecheck, pas figer 7 en silence (cf lib/warmup, même contrat).
 */
export function defaultTargetDays(
  plateforme: Plateforme,
  days: WarmupTargetDays,
): number {
  return days[PLATEFORME_KEY[plateforme]];
}

/**
 * Clé de jour "YYYY-MM-DD" TELLE QUE LA CRÉATRICE LA VIT (cf lib/warmup).
 *
 * Remplace l'ancienne clé UTC. `tz` null ⇒ UTC (comportement d'avant, explicite).
 */
export function todayKey(now: number, tz: CreatorZone): string {
  return dayKey(now, zoneOrNeutral(tz));
}

/**
 * Jours pleins écoulés depuis le début du warmup (réplique de lib/warmup).
 *
 * ⚠️ PAS de fuseau ici, et c'est VOLONTAIRE. Cette fonction ne dérive aucune
 * date : elle divise un écart d'instants. Elle est donc déjà indépendante du
 * fuseau, et lui en passer un CHANGERAIT sa sémantique — « jours calendaires
 * franchis » au lieu de « tranches de 24 h révolues » — ce qui ferait apparaître
 * un jour manqué de plus dès le lendemain matin d'un warmup commencé le soir.
 * Le chantier fuseaux corrige QUI compte le jour du check, pas la durée écoulée.
 */
export function daysElapsed(warmupStartedAt: number, now: number): number {
  return Math.floor((now - warmupStartedAt) / DAY_MS);
}

/**
 * Jours manqués — RÉPLIQUE de lib/warmup.missedDays (A6). Jours pleinement
 * écoulés (aujourd'hui exclu, capé à targetDays) moins les checks posés,
 * clampé à 0. TZ-robuste : ne dérive aucune date depuis warmupStartedAt.
 *
 * Parité verrouillée par lib/ops-digest.test.ts, qui compare les deux versions
 * à travers isWarmupLate.
 */
export function missedDays(
  warmupStartedAt: number,
  dailyChecks: string[],
  targetDays: number,
  now: number,
): number {
  const fullDays = Math.min(daysElapsed(warmupStartedAt, now), targetDays);
  return Math.max(0, fullDays - dailyChecks.length);
}

/** Le check du jour est-il déjà posé, DANS LE FUSEAU DE LA CRÉATRICE ? */
export function checkedToday(
  dailyChecks: string[],
  now: number,
  tz: CreatorZone,
): boolean {
  return dailyChecks.includes(todayKey(now, tz));
}

// ─── Chantier B — progression par CHECKS RÉELS (réplique de lib/warmup) ───────

type WarmupCompteLike = {
  plateforme: Plateforme;
  warmupProtocol?: { targetDays?: number; dailyChecks?: string[] } | null;
};

/** Durée effective : surcharge protocole sinon barème plateforme. */
export function effectiveTargetDays(
  c: WarmupCompteLike,
  days: WarmupTargetDays,
): number {
  return c.warmupProtocol?.targetDays ?? defaultTargetDays(c.plateforme, days);
}

/** Nb de checks distincts réellement posés. */
export function checksCompleted(c: WarmupCompteLike): number {
  return c.warmupProtocol?.dailyChecks?.length ?? 0;
}

/** Warmup terminé = N checks réels atteints (≠ calendaire). */
export function isWarmupComplete(
  c: WarmupCompteLike,
  days: WarmupTargetDays,
): boolean {
  return checksCompleted(c) >= effectiveTargetDays(c, days);
}

/** Check dû aujourd'hui : warmup non terminé ET pas coché aujourd'hui (fuseau créatrice). */
export function mustCheckToday(
  c: WarmupCompteLike,
  days: WarmupTargetDays,
  now: number,
  tz: CreatorZone,
): boolean {
  if (isWarmupComplete(c, days)) return false;
  return !checkedToday(c.warmupProtocol?.dailyChecks ?? [], now, tz);
}

type CompteStatusLike = "warmup" | "actif" | "shadowban" | "archived";

/**
 * Compte DISPONIBLE pour publier (réplique de lib/warmup.isAccountAvailable,
 * chantier C). shadowban / archived → toujours indisponible. Coercion legacy du
 * status identique à convex/comptes.effectiveStatus.
 *
 * Deux régimes selon `opts.strict` :
 *   - LENIENT (défaut) : "actif" OU warmup TERMINÉ (assez de checks). Régime
 *     historique, conservé pour les projets hors Snytch (ne PAS changer le
 *     gating RepackIt).
 *   - STRICT : "actif" UNIQUEMENT. Un warmup terminé mais pas encore validé par
 *     l'admin n'est PAS disponible → le passage "actif" devient un VRAI gate.
 *     strict:true selon le RÉGLAGE du projet (convex/accountValidation,
 *     lu par projects.isStrictAccountValidationFor).
 */
export function isAccountAvailable(
  c: WarmupCompteLike & { status?: CompteStatusLike; actif?: boolean },
  days: WarmupTargetDays,
  opts?: { strict?: boolean },
): boolean {
  const status = c.status ?? (c.actif === false ? "archived" : "actif");
  if (status === "actif") return true;
  if (status === "warmup")
    return opts?.strict ? false : isWarmupComplete(c, days);
  return false;
}

// ─── Mots-clés de warmup : liste du projet, liste propre au compte ────────────
//
// MOTS-CLÉS DU WARMUP, PAR PAYS (décisions du 2026-12-10). Le projet tient une
// liste par pays visé ; un compte reçoit celle du pays qu'il vise
// (`comptes.targetCountry`), dès qu'il est déclaré. Un compte qui a SES
// mots-clés les garde : ils REMPLACENT la liste de son pays pour lui seul.
// Il n'y a PAS de liste par défaut : un compte sans pays, ou dont le pays n'a
// pas de liste, n'en reçoit aucune — l'écran le signale pour qu'on lui en donne
// un. Rien n'est recopié sur les comptes : les listes sont lues à l'affichage,
// donc en modifier une vaut aussitôt pour tous les comptes qui la suivent.

/** Nettoyage commun aux deux listes : espaces retirés, vides écartés, doublons
 *  supprimés sans tenir compte de la casse (la 1re forme écrite est gardée). */
export function cleanWarmupKeywords(raw: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const r of raw) {
    const k = r.trim();
    if (k.length === 0) continue;
    const low = k.toLowerCase();
    if (seen.has(low)) continue;
    seen.add(low);
    out.push(k);
  }
  return out;
}

/** Une liste de mots-clés du projet, pour les comptes qui visent `country`. */
export type WarmupKeywordList = { country: string; keywords: string[] };

/** La liste d'un pays, s'il en a une (non vide). */
export function warmupListFor(
  lists: readonly WarmupKeywordList[] | undefined,
  country: string | undefined,
): string[] | undefined {
  if (!country) return undefined;
  const l = lists?.find((x) => x.country === country);
  return l && l.keywords.length > 0 ? [...l.keywords] : undefined;
}

/**
 * Les listes telles qu'on les enregistre : mots-clés nettoyés, un seul exemplaire
 * par pays (le premier gagne), listes VIDES écartées — une liste vide ne donne
 * rien de plus que pas de liste, et la garder laisserait croire au sélecteur
 * que ce pays « a sa liste ». L'ordre d'ajout est gardé.
 */
export function cleanWarmupKeywordLists<C extends string>(
  raw: readonly { country: C; keywords: readonly string[] }[],
): { country: C; keywords: string[] }[] {
  const vus = new Set<string>();
  const out: { country: C; keywords: string[] }[] = [];
  for (const l of raw) {
    if (vus.has(l.country)) continue;
    vus.add(l.country);
    const keywords = cleanWarmupKeywords(l.keywords);
    if (keywords.length > 0) out.push({ country: l.country, keywords });
  }
  return out;
}

/**
 * D'où viennent les mots-clés d'un compte :
 *  - "compte" : les siens ;
 *  - "pays" : la liste du pays qu'il vise ;
 *  - "pays-sans-liste" : il vise un pays qui n'a pas de liste → rien ;
 *  - "sans-pays" : il ne vise aucun pays → rien.
 */
export type WarmupKeywordsSource = "compte" | "pays" | "pays-sans-liste" | "sans-pays";

/** Les mots-clés qu'un compte en chauffe doit rechercher, et d'où ils viennent. */
export function effectiveWarmupKeywords(
  compte: readonly string[] | undefined,
  country: string | undefined,
  lists: readonly WarmupKeywordList[] | undefined,
): { keywords: string[]; source: WarmupKeywordsSource } {
  if (compte && compte.length > 0) return { keywords: [...compte], source: "compte" };
  if (!country) return { keywords: [], source: "sans-pays" };
  const liste = warmupListFor(lists, country);
  return liste ? { keywords: liste, source: "pays" } : { keywords: [], source: "pays-sans-liste" };
}

/**
 * PAYS PRÉ-REMPLI à la déclaration d'un compte (décision du 2026-12-10) :
 * celui de l'autre compte du créateur dans ce projet — le plus récent qui en a
 * un. Aucun ⇒ null : pour un PREMIER compte le champ reste vide (et
 * obligatoire), jamais déduit de la langue ni du fuseau.
 */
export function paysPrerempli(
  comptes: readonly { targetCountry?: string; _creationTime: number }[],
): string | null {
  let best: { targetCountry?: string; _creationTime: number } | null = null;
  for (const c of comptes) {
    if (!c.targetCountry) continue;
    if (!best || c._creationTime > best._creationTime) best = c;
  }
  return best?.targetCountry ?? null;
}

/**
 * « LES PLUS CHOISIS », en tête de la liste des pays à la déclaration : les
 * pays des comptes du projet, du plus fréquent au moins fréquent (à égalité,
 * par code, pour un ordre stable). Seuls des codes pays sortent d'ici.
 */
export function paysLesPlusChoisis(
  comptes: readonly { targetCountry?: string }[],
  max = 6,
): string[] {
  const n = new Map<string, number>();
  for (const c of comptes) {
    if (c.targetCountry) n.set(c.targetCountry, (n.get(c.targetCountry) ?? 0) + 1);
  }
  return [...n.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, max)
    .map(([code]) => code);
}
