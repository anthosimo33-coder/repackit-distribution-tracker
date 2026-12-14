import type { QueryCtx } from "./_generated/server";
import type { Doc, Id, TableNames } from "./_generated/dataModel";
import { hookDuTexte } from "./missionHook";

/**
 * Libellé de mission RÉEXPOSÉ au créateur — le SEUL élément du `scriptCombo`
 * qu'il reçoit. Script → NOM DE CAMPAGNE (ex. « Format 3 - POV Demo ») ; format
 * → nom + type du format. La décomposition (bricks/comboKey) et les données
 * de perf restent STRICTEMENT côté admin : on ne lit ici que le `name` de la
 * campagne. `formatType` est null pour un script (le type de contenu est porté
 * par le nom de campagne, pas par un champ dédié). Fallback « Vidéo à tourner »
 * si la campagne a disparu → jamais de libellé vide.
 *
 * « Parlé » / « Muet » (l'étage `funnelStage` de la campagne) n'en sort PAS :
 * c'est une donnée de pilotage, réservée à l'admin (04/12/2026). La créatrice
 * l'a vu sur ses missions pendant une semaine, retiré à sa demande.
 */
export async function missionLabelFor(
  ctx: QueryCtx,
  a: Doc<"assignments">,
  /**
   * Lecture d'un document — `ctx.db.get` par défaut. Une LISTE passe une
   * lecture mémorisée (cf `lectureMemorisee`) : ses missions partagent une
   * poignée de campagnes, relues sinon une fois par mission.
   */
  get: LectureDoc = (id) => ctx.db.get(id),
): Promise<{
  formatName: string;
  formatType: string | null;
  origin: "script" | "format";
  /** Le TITRE de la mission dans ses listes (cf convex/missionHook) ; `null` =
   *  pas encore posé, ou pas de script : l'écran garde `formatName`. */
  hook: string | null;
}> {
  if (a.scriptCombo) {
    const campaign = await get(a.scriptCombo.campaignId);
    return {
      // `displayName` d'abord : `name` est le nom INTERNE de production
      // (« Format Warmup LAB »), et il fuitait tel quel dans l'espace créatrice
      // ET clippeur — révélant la taxonomie de pilotage. Repli sur `name` quand
      // aucun nom d'affichage n'est défini : comportement actuel, 0 migration.
      // Côté ADMIN, c'est toujours `name` qui s'affiche (autre chemin de lecture).
      formatName:
        // `|| ` et non `?? ` : un displayName VIDÉ (chaîne vide) doit retomber
        // sur le nom interne, pas afficher une étiquette vide à la créatrice.
        campaign?.displayName?.trim() ||
        campaign?.name ||
        // i18n-exempt: repli d'une campagne SUPPRIMÉE, servi tel quel depuis toujours (déplacé d'assignments.ts, hors périmètre)
        "Vidéo à tourner",
      formatType: null,
      origin: "script",
      // Lu sur le DOCUMENT (copie posée avec le texte), jamais dans le texte :
      // une lecture de plus par mission, c'est ce que la sortie des textes a ôté.
      hook: a.scriptHook ?? null,
    };
  }
  const format = a.formatId ? await get(a.formatId) : null;
  return {
    formatName: format?.name ?? "—",
    formatType: format?.type ?? "custom",
    origin: "format",
    // DÉFI : son script libre est déjà dans le document. VIDÉO EN PLUS : le hook
    // tapé par le créateur, dans `scriptHook` (elle n'a pas de script).
    hook: (a.initiative === "creator" ? a.scriptHook : hookDuTexte(a.freeScript)) ?? null,
  };
}

/** Lecture d'un document par son id : `ctx.db.get`, ou sa version mémorisée. */
export type LectureDoc = <T extends TableNames>(
  id: Id<T>,
) => Promise<Doc<T> | null>;

/**
 * `db.get` MÉMORISÉ le temps d'UN appel de query. Une liste de missions relit
 * les mêmes documents à chaque ligne : le compte de chaque cible, la campagne
 * de chaque script. Sur la créatrice la plus chargée du jeu de test (68
 * missions), 132 lectures de 2 comptes et 68 de quelques campagnes — 288 Ko
 * pour ~16 Ko de documents distincts. Dans une query, la base est un instantané :
 * relire un document rend le même, la mémoire ne change donc aucun résultat.
 */
export function lectureMemorisee(ctx: QueryCtx): LectureDoc {
  const lus = new Map<string, Promise<unknown>>();
  return <T extends TableNames>(
    id: Id<T>,
  ) => {
    let lecture = lus.get(id);
    if (lecture === undefined) {
      lecture = ctx.db.get(id);
      lus.set(id, lecture);
    }
    return lecture as Promise<Doc<T> | null>;
  };
}
