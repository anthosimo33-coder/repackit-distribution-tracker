/**
 * LE CLASSEMENT VU PAR UNE CRÉATRICE — les 5 premières, sa ligne, l'écart.
 *
 * RÈGLE du 04/12/2026 : une créatrice ne voit JAMAIS tout le classement. Elle
 * voit le top 5 au plus ; hors du top 5, on lui dit sa place (et ce qui la
 * sépare de la place du dessus) sans lui montrer les autres lignes. Le serveur
 * (`payments.projectLeaderboard`) ne lui envoie que ça : la liste entière ne
 * quitte pas Convex. L'admin qui « voit comme elle » passe par le même découpage
 * (components/portal/creator-data).
 *
 * Module PUR (testé en vitest : lib/leaderboard-view.test.ts). Les entrées
 * arrivent TRIÉES et RANKÉES (computeProjectLeaderboard) : rien n'est reclassé.
 */

export const TOP_VISIBLE = 5;

export type RankedEntry = {
  creatorId: string;
  name: string;
  rank: number;
  /** Gains du cycle, dans la devise de CETTE créatrice. */
  totalDue: number;
  isMe: boolean;
  /**
   * 1 unité de la devise de la ligne = `rate` unités de la devise du projet
   * (cf convex/payCurrency). Absent ⇒ 1 : tout le monde est payé dans la devise
   * du projet.
   */
  rate?: number;
};

export type CreatorBoard<T extends RankedEntry> = {
  /** Les premières du classement, dans l'ordre — `TOP_VISIBLE` au plus. */
  top: T[];
  /**
   * SA ligne, et ce qui la sépare de la place du dessus (≥ 0 ; 0 à égalité ;
   * `null` si elle est première) — TOUJOURS dans SA devise. `null` si elle n'est
   * pas classée (aucun post, donc aucun cycle) : aucune place inventée.
   */
  me: (T & { gapToAhead: number | null }) | null;
  /** Nombre de classées. */
  total: number;
};

export function boardForCreator<T extends RankedEntry>(
  entries: readonly T[],
): CreatorBoard<T> {
  const i = entries.findIndex((e) => e.isMe);
  const me = i < 0 ? null : entries[i];
  const ahead = i > 0 ? entries[i - 1] : null;
  return {
    top: entries.slice(0, TOP_VISIBLE),
    me:
      me === null
        ? null
        : {
            ...me,
            // Arrondi au centime : 318.4 - 142.1 donnerait 176.29999999999998.
            gapToAhead:
              ahead === null
                ? null
                : Math.max(0, Math.round((aheadInMyCurrency(ahead, me) - me.totalDue) * 100) / 100),
          },
    total: entries.length,
  };
}

/** Le gain de `ahead` exprimé dans la devise de `me` (identique si même taux). */
function aheadInMyCurrency(ahead: RankedEntry, me: RankedEntry): number {
  const a = ahead.rate ?? 1;
  const m = me.rate ?? 1;
  return a === m || !(m > 0) ? ahead.totalDue : (ahead.totalDue * a) / m;
}
