import type { AssignmentStatus } from "@/lib/assignment-status";

/**
 * L'ÉTAPE D'UNE MISSION, DITE À LA CRÉATRICE — un verbe, pas un statut.
 *
 * Les statuts du workflow (`todo`, `in_progress`, `video_submitted`…) sont ceux
 * de l'équipe : « En cours », « Vidéo en revue » ne disent pas à la créatrice ce
 * qu'elle a à faire. Ici chaque statut se lit comme la prochaine chose à faire
 * (« À tourner », « À publier », « À refaire ») ou comme l'endroit où se trouve
 * la vidéo (« En validation », chez l'équipe).
 *
 * Module PUR : partagé par la liste Missions (agenda) et testé seul.
 */
export type CreatorStep =
  | "shoot"
  | "review"
  | "redo"
  | "publish"
  | "published"
  | "paid";

export function creatorStep(status: AssignmentStatus): CreatorStep | null {
  switch (status) {
    case "todo":
    case "in_progress":
      return "shoot";
    case "video_submitted":
    case "submitted": // legacy
      return "review";
    case "video_rejected":
    case "rejected": // legacy
      return "redo";
    case "to_publish":
    case "validated": // legacy : vidéo approuvée, reste à publier
      return "publish";
    case "published":
      return "published";
    case "paid":
      return "paid";
    case "cancelled":
      return null;
  }
}

/**
 * Une mission qui a sa place dans « À faire » : ce qu'elle doit faire, ET la
 * vidéo qu'elle vient d'envoyer. Sans cette dernière, une vidéo en validation
 * n'était ni dans « À faire » ni dans « Terminées » : elle disparaissait de
 * l'écran pendant que l'équipe la regardait.
 */
export function belongsToTodo(status: AssignmentStatus): boolean {
  const step = creatorStep(status);
  return step === "shoot" || step === "review" || step === "redo" || step === "publish";
}

/** Couleurs de la pastille d'étape (fond / texte, contraste AA sur 13 px). */
export const CREATOR_STEP_PILL: Record<CreatorStep, string> = {
  shoot: "bg-slate-100 text-slate-700",
  review: "bg-indigo-50 text-indigo-800",
  redo: "bg-red-50 text-red-700",
  publish: "bg-orange-50 text-orange-700",
  published: "bg-emerald-50 text-emerald-700",
  paid: "bg-emerald-50 text-emerald-700",
};
