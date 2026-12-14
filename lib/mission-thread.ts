/**
 * LE FIL D'UNE MISSION, CÔTÉ ÉCRAN (axe 6, maquettes A1 et A2) — ce que le fil
 * décide de montrer, isolé et testé. Les messages viennent du serveur
 * (convex/missionThread) ; ici, on choisit les réponses rapides, la fin du fil
 * à montrer sur la fiche, et les séparateurs de jour de l'écran plein.
 */

export type ThreadMsg = {
  id: string;
  from: "creator" | "team";
  kind: "message" | "rejection";
  text: string;
  at: number;
  author: string | null;
  /** Les réactions de l'équipe sur SES messages, par emoji (sans qui ni quand). */
  reactions?: { emoji: string; n: number }[];
};

/** Le fil tel que le serveur le rend (`getMyMissionThread`). */
export type MissionThreadData = {
  /** Le nom du projet signe les messages de l'équipe (« l'équipe Snytch »). */
  projectName: string;
  messages: ThreadMsg[];
};

/** Les réponses rapides, dans l'ordre des boutons (clés i18n `portal.thread.quick.*`). */
export type QuickReply = "redo" | "sameText" | "thanks" | "sent";

/**
 * Les réponses qu'elle peut envoyer en un tap.
 *  - Elle n'a pas encore répondu au motif d'un refus : « Ok, je la refais »,
 *    « Même texte ? » (A1).
 *  - Vidéo à refaire, elle a déjà répondu : « Merci ! », « C'est envoyé » (A2).
 *  - Ailleurs, après un message de l'équipe : « Merci ! ».
 *  - Sinon (fil vide, ou elle a le dernier mot hors refus) : rien.
 */
export function quickReplies(redo: boolean, messages: readonly ThreadMsg[]): QuickReply[] {
  const last = messages[messages.length - 1];
  if (!last) return [];
  if (last.from === "team" && last.kind === "rejection") return ["redo", "sameText"];
  if (redo) return ["thanks", "sent"];
  return last.from === "team" ? ["thanks"] : [];
}

/**
 * Ce que la fiche montre du fil (A1) : le dernier message de l'équipe et ce
 * qu'elle a écrit depuis, trois bulles au plus. Sans message de l'équipe, ses
 * derniers messages. Le reste est dans l'écran plein (A2).
 */
export function threadTail(messages: readonly ThreadMsg[], max = 3): ThreadMsg[] {
  let start = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].from === "team") {
      start = i;
      break;
    }
  }
  const tail = start === -1 ? messages : messages.slice(start);
  return tail.slice(-max);
}

/** Le dernier message de l'équipe (qui signe l'en-tête du fil), ou `null`. */
export function lastTeamMessage(messages: readonly ThreadMsg[]): ThreadMsg | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].from === "team") return messages[i];
  }
  return null;
}

/** Jour local « AAAA-MM-JJ » d'un instant, dans le fuseau donné. */
export function localDayKey(ms: number, timeZone?: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(ms);
}

/**
 * L'écran plein (A2) : les messages groupés par jour, chaque groupe ouvert par
 * son séparateur (« Hier · 18:40 » = le jour et l'heure de son premier message).
 */
export function groupByDay<M extends { at: number }>(
  messages: readonly M[],
  timeZone?: string,
): { day: string; at: number; messages: M[] }[] {
  const out: { day: string; at: number; messages: M[] }[] = [];
  for (const m of messages) {
    const day = localDayKey(m.at, timeZone);
    const g = out[out.length - 1];
    if (g && g.day === day) g.messages.push(m);
    else out.push({ day, at: m.at, messages: [m] });
  }
  return out;
}

/** « today » / « yesterday » / `null` (un autre jour) — par rapport à `now`. */
export function relativeDay(ms: number, now: number, timeZone?: string): "today" | "yesterday" | null {
  const d = localDayKey(ms, timeZone);
  if (d === localDayKey(now, timeZone)) return "today";
  // La veille : le jour local de « maintenant moins 24 h » ne suffit pas un jour
  // de changement d'heure ; on recule depuis midi du jour courant.
  const [y, mo, da] = localDayKey(now, timeZone).split("-").map(Number);
  const yesterday = new Date(Date.UTC(y, mo - 1, da - 1, 12));
  const yk = `${yesterday.getUTCFullYear()}-${String(yesterday.getUTCMonth() + 1).padStart(2, "0")}-${String(yesterday.getUTCDate()).padStart(2, "0")}`;
  return d === yk ? "yesterday" : null;
}
