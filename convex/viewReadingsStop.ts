/**
 * Les projets dont les RELEVÉS DE VUES sont arrêtés (`projects.viewReadingsStoppedAt`).
 *
 * Un relevé Instagram ou Facebook se paie au post : un projet fermé continuait
 * d'en coûter chaque nuit tant que ses vidéos avaient moins de 90 jours. Ces
 * lectures sont le seul endroit qui le sait ; elles servent les requêtes qui
 * LISTENT les cibles, donc la nuit, le relevé rapide et le bouton
 * « Synchroniser » s'arrêtent ensemble.
 */

import type { QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";

/**
 * Les projets arrêtés parmi ceux que l'appelant va relever : le sien s'il en
 * vise un, tous sinon.
 */
export async function projetsSansReleves(
  ctx: Pick<QueryCtx, "db">,
  projectId?: Id<"projects">,
): Promise<ReadonlySet<string>> {
  const projets =
    projectId !== undefined ? [await ctx.db.get(projectId)] : await ctx.db.query("projects").collect();
  const arretes = new Set<string>();
  for (const p of projets) {
    if (p !== null && p.viewReadingsStoppedAt !== undefined) arretes.add(p._id);
  }
  return arretes;
}
