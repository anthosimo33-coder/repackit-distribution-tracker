/**
 * LIEN PUBLICATION → MISSION (`publications.assignmentId`).
 *
 * La source de vérité reste la mission : `assignments.targets[].publicationId`
 * (et le champ legacy `publicationId`). Une publication, elle, ne savait pas de
 * quelle mission elle sortait : pour nommer la créatrice de quelques posts,
 * l'accueil (`dashboardDecisions`, chaque heure) relisait TOUTES les missions
 * du projet — 3,5 Mo sur Snytch pour une centaine de posts à nommer.
 *
 * `assignmentId` est un RACCOURCI, jamais une vérité :
 *   - il n'est cru que s'il se VÉRIFIE dans les deux sens : la mission existe,
 *     est du projet, et cite bien la publication (`missionsParLiens`) ;
 *   - un lien absent, `null` ou qui ne se vérifie pas rend `null` à l'appelant,
 *     qui reprend l'ancien chemin (toutes les missions). Jamais un « sans
 *     créatrice » inventé : au pire, la lecture coûte ce qu'elle coûtait.
 *
 * Qui l'écrit :
 *   - la matérialisation d'un post (`publications.createFromAssignment`), avec
 *     la mission qui le publie — le seul chemin qui relie une mission à une
 *     publication ; une mission neuve ne porte jamais de publication ;
 *   - un post saisi à la main ou dupliqué naît avec `null` (aucune mission ne
 *     peut citer une publication qui n'existait pas) ;
 *   - la suppression d'une mission remet `null` sur ses posts ;
 *   - la tâche horaire `remplir` examine celles qui n'ont pas encore le champ
 *     (toutes celles d'avant, et tout chemin qui l'oublierait), par l'index
 *     `by_project_assignmentId` : une fois tout examiné, elle ne lit plus rien.
 */
import { internalMutation } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";

type Citante = Pick<Doc<"assignments">, "publicationId" | "targets">;

/** Les publications qu'une mission cite : ses cibles, et le champ legacy. */
export function publicationsCitees(a: Citante): Id<"publications">[] {
  const ids = new Set<Id<"publications">>();
  if (a.publicationId) ids.add(a.publicationId);
  for (const t of a.targets ?? []) if (t.publicationId) ids.add(t.publicationId);
  return [...ids];
}

/**
 * Les publications d'UNE mission, lues par ce qu'elle cite (la source de vérité ;
 * le raccourci `assignmentId` ne s'y ajoute pas) : un post par cible, crossposts
 * TikTok et Instagram compris. Une publication supprimée depuis, ou d'un autre
 * projet, est sautée.
 */
export async function publicationsDeMission(
  ctx: { db: QueryCtx["db"] },
  a: Pick<Doc<"assignments">, "projectId" | "publicationId" | "targets">,
): Promise<Doc<"publications">[]> {
  const lues = await Promise.all(publicationsCitees(a).map((id) => ctx.db.get(id)));
  return lues.filter((p): p is Doc<"publications"> => p !== null && p.projectId === a.projectId);
}

/** La mission cite-t-elle cette publication ? */
export function citePublication(a: Citante, publicationId: string): boolean {
  if (a.publicationId === publicationId) return true;
  return (a.targets ?? []).some((t) => t.publicationId === publicationId);
}

/**
 * Les missions de QUELQUES publications, par leur lien — sans relire toutes les
 * missions du projet. `null` dès qu'un lien manque, vaut `null`, ou ne se
 * vérifie pas : l'appelant reprend alors la lecture de toutes les missions
 * (cf trackerData `loadPublicationAssignmentIndex`), qui rend le même résultat.
 *
 * Même résultat que l'ancien chemin parce qu'une publication n'est citée que
 * par UNE mission : le lien ne se pose qu'à la matérialisation, sur une
 * publication qu'elle vient de créer (0 publication citée deux fois dans
 * l'export de prod du 10/12/2026).
 */
export async function missionsParLiens(
  ctx: { db: QueryCtx["db"] },
  projectId: Id<"projects">,
  pubs: readonly Doc<"publications">[],
): Promise<Map<string, Doc<"assignments">> | null> {
  const ids = new Set<Id<"assignments">>();
  for (const p of pubs) {
    if (typeof p.assignmentId !== "string") return null;
    ids.add(p.assignmentId);
  }
  const lues = new Map<string, Doc<"assignments"> | null>();
  await Promise.all(
    [...ids].map(async (id) => {
      lues.set(id as string, await ctx.db.get(id));
    }),
  );
  const out = new Map<string, Doc<"assignments">>();
  for (const p of pubs) {
    const a = lues.get(p.assignmentId as string) ?? null;
    if (a === null || a.projectId !== projectId || !citePublication(a, p._id)) {
      return null;
    }
    out.set(p._id as string, a);
  }
  return out;
}

/**
 * La mission qui cite chaque publication du projet — construite comme la map
 * des écrans (cf trackerData `loadPublicationAssignmentIndex`) : missions dans
 * l'ordre de l'index, la dernière qui cite une publication l'emporte.
 */
function proprietaires(missions: readonly Doc<"assignments">[]): Map<string, Id<"assignments">> {
  const out = new Map<string, Id<"assignments">>();
  for (const a of missions) {
    for (const id of publicationsCitees(a)) out.set(id as string, a._id);
  }
  return out;
}

/** Publications examinées par passage : borne d'une mutation. */
export const LOT_LIENS = 1000;

/**
 * UN passage : les publications pas encore examinées d'UN projet (au plus
 * `lot`, par l'index), une lecture des missions de ce projet, et le lien posé
 * — l'id de la mission qui la cite, sinon `null`. Idempotent : une publication
 * examinée sort de l'index des « absents ». `0` = plus rien à examiner.
 */
export async function remplirUnLot(ctx: MutationCtx, lot: number = LOT_LIENS): Promise<number> {
  const projects = await ctx.db.query("projects").collect();
  for (const project of projects) {
    const aExaminer = await ctx.db
      .query("publications")
      .withIndex("by_project_assignmentId", (q) =>
        q.eq("projectId", project._id).eq("assignmentId", undefined),
      )
      .take(lot);
    if (aExaminer.length === 0) continue;
    const missions = await ctx.db
      .query("assignments")
      .withIndex("by_project", (q) => q.eq("projectId", project._id))
      .collect();
    const proprio = proprietaires(missions);
    for (const p of aExaminer) {
      await ctx.db.patch(p._id, { assignmentId: proprio.get(p._id as string) ?? null });
    }
    return aExaminer.length;
  }
  return 0;
}

/**
 * Tâche HORAIRE (convex/crons.ts) : examine les publications sans lien, un
 * projet et un lot par passage, et se replanifie tant qu'elle a trouvé du
 * travail. Au premier passage après le déploiement, tout l'existant y passe en
 * quelques secondes (export du 10/12/2026 : 3 155 publications, 6 passages
 * puis un vide ; 16 Mio lus et 4,4 Mio écrits une fois pour toutes) ; ensuite
 * elle ne lit que l'index vide de chaque projet.
 */
export const remplir = internalMutation({
  args: {},
  handler: async (ctx): Promise<{ examinees: number }> => {
    const examinees = await remplirUnLot(ctx);
    if (examinees > 0) {
      await ctx.scheduler.runAfter(0, internal.publicationLinks.remplir, {});
    }
    return { examinees };
  },
});

/**
 * Une mission supprimée ne cite plus ses posts : leur lien redevient `null`
 * (« aucune mission »), plutôt qu'un id qui ne mène nulle part.
 */
export async function delierPublicationsDe(
  ctx: MutationCtx,
  a: Pick<Doc<"assignments">, "_id" | "publicationId" | "targets">,
): Promise<void> {
  for (const id of publicationsCitees(a)) {
    const p = await ctx.db.get(id);
    if (p !== null && p.assignmentId === a._id) {
      await ctx.db.patch(id, { assignmentId: null });
    }
  }
}
