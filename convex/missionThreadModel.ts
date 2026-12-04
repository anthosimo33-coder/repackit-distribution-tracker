/**
 * Règles PURES du fil d'une mission (convex/missionThread) — aucun import
 * `_generated` : testées par Vitest (lib/mission-thread-server.test.ts).
 */

/** Longueur maximale d'un message, des deux côtés. */
export const MISSION_MESSAGE_MAX = 1000;
/** Au plus `BURST_MAX` messages d'une créatrice par mission sur `BURST_WINDOW_MS`. */
export const BURST_MAX = 10;
export const BURST_WINDOW_MS = 10 * 60_000;

/** Le texte envoyable (bords nettoyés), ou `null` s'il est vide ou trop long. */
export function cleanMissionMessage(text: string): string | null {
  const t = text.replace(/\r/g, "").trim();
  if (t.length === 0 || t.length > MISSION_MESSAGE_MAX) return null;
  return t;
}

/** Le prénom d'un membre de l'équipe — jamais son email. */
export function teamFirstName(name: string | null | undefined): string | null {
  const first = (name ?? "").trim().split(/\s+/)[0];
  return first ? first : null;
}
