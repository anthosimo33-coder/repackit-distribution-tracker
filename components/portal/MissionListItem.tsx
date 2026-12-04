import type { FunctionReturnType } from "convex/server";
import type { api } from "@/convex/_generated/api";

/**
 * UNE MISSION TELLE QUE LA CRÉATRICE LA REÇOIT (`listMyAssignments`), et la date
 * courte de ses écrans.
 *
 * Le module portait aussi la ligne de mission de l'ancien accueil (« Ensuite »,
 * missions gérées). L'accueil « Une seule chose » (axe 3) l'a remplacée par ses
 * lignes fines, et « Missions » a son agenda (MissionAgenda) : seuls le type et
 * la date restent, importés partout sous ce nom.
 */
export type CreatorAssignment = FunctionReturnType<
  typeof api.assignments.listMyAssignments
>[number];

export function formatMissionDate(ts: number, locale: string) {
  return new Date(ts).toLocaleDateString(locale, {
    day: "2-digit",
    month: "short",
  });
}
