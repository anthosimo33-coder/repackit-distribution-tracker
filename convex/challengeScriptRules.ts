/**
 * SCRIPTS AU CHOIX D'UN DÉFI — les règles, sans base de données.
 *
 * Un défi propose plusieurs textes ; le créateur choisit le sien en lançant sa
 * vidéo. Ce module dit lesquels sont proposés, lequel est complet pour la
 * journée, et comment lire un défi d'avant (un seul `script`). Pur : testé en
 * vitest, et lu à l'identique par l'admin, l'espace créateur et la mutation.
 *
 * Aucun texte d'interface ici : un nom vide se dit « Script N » côté client,
 * dans la langue de l'écran.
 */
import { dayKeyParis } from "./dateFr";

export type ChallengeScript = {
  id: string;
  name: string;
  text: string;
  overlayText?: string;
  modelVideo?: { url: string; views?: number; handle?: string };
  sourceBrickId?: string;
  withdrawnAt?: number;
  addedAt: number;
};

/** Au plus 10 scripts par défi : au-delà, le choix devient une liste à lire. */
export const CHALLENGE_SCRIPTS_MAX = 10;
export const CHALLENGE_SCRIPT_NAME_MAX = 60;
export const CHALLENGE_OVERLAY_MAX = 300;
/** Limite par script et par jour : 1 à 20 créateurs. */
export const CHALLENGE_DAILY_LIMIT_MAX = 20;

/**
 * Id du script d'un défi d'AVANT les scripts au choix (seulement `script`).
 * Il garde cet id à la conversion : une mission qui l'aurait déjà pris reste
 * rattachée au même script.
 */
export const LEGACY_SCRIPT_ID = "s0";

/**
 * Les scripts du défi, défi d'avant compris.
 *
 * `scripts` gagne dès qu'il existe, même vide : c'est la nouvelle forme, et
 * l'admin a pu tout retirer. Sinon, l'ancien `script` se lit comme un défi à un
 * script, au nom vide.
 */
export function effectiveScripts<S extends ChallengeScript>(c: {
  scripts?: S[];
  script?: string;
  createdAt: number;
}): (S | ChallengeScript)[] {
  if (c.scripts !== undefined) return c.scripts;
  if (c.script !== undefined && c.script.trim() !== "") {
    return [{ id: LEGACY_SCRIPT_ID, name: "", text: c.script, addedAt: c.createdAt }];
  }
  return [];
}

/** Ceux qu'un créateur peut prendre : tous, sauf les retirés. */
export function offeredScripts<S extends { withdrawnAt?: number }>(scripts: S[]): S[] {
  return scripts.filter((s) => s.withdrawnAt === undefined);
}

/** Prochain id libre : « s » + (plus grand numéro + 1). Jamais un id réutilisé. */
export function nextScriptId(scripts: { id: string }[]): string {
  let max = 0;
  for (const s of scripts) {
    const n = Number(s.id.replace(/^s/, ""));
    if (Number.isFinite(n) && n > max) max = n;
  }
  return `s${max + 1}`;
}

/**
 * Les créateurs déjà comptés sur chaque script AUJOURD'HUI (jour de Paris) :
 * ceux qui ont lancé une vidéo de ce script dans la journée, mission annulée
 * exclue — une vidéo abandonnée ne doit pas fermer la place à quelqu'un d'autre.
 */
export function creatorsTodayByScript(
  missions: {
    challengeScriptId?: string;
    creatorId: string;
    createdAt: number;
    status: string;
  }[],
  now: number,
): Map<string, Set<string>> {
  const today = dayKeyParis(now);
  const out = new Map<string, Set<string>>();
  for (const m of missions) {
    if (m.challengeScriptId === undefined) continue;
    if (m.status === "cancelled") continue;
    if (dayKeyParis(m.createdAt) !== today) continue;
    const set = out.get(m.challengeScriptId) ?? new Set<string>();
    set.add(m.creatorId);
    out.set(m.challengeScriptId, set);
  }
  return out;
}

/**
 * Ce script est-il COMPLET pour ce créateur aujourd'hui ?
 *
 * Non s'il n'y a pas de limite, ou s'il est déjà compté dessus aujourd'hui (la
 * limite répartit les créateurs, elle ne compte pas leurs vidéos).
 */
export function scriptFullFor(input: {
  limit: number | undefined;
  creatorsToday: Set<string> | undefined;
  creatorId: string;
}): boolean {
  if (input.limit === undefined) return false;
  const set = input.creatorsToday;
  if (set === undefined) return false;
  if (set.has(input.creatorId)) return false;
  return set.size >= input.limit;
}

/** La limite telle qu'on la stocke : un entier de 1 à 20, ou rien. */
export function normalizeDailyLimit(limit: number | null): number | undefined | "invalid" {
  if (limit === null) return undefined;
  if (!Number.isInteger(limit) || limit < 1 || limit > CHALLENGE_DAILY_LIMIT_MAX) {
    return "invalid";
  }
  return limit;
}
