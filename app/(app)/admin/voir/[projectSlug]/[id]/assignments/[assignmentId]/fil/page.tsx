"use client";

import { use } from "react";
import type { Id } from "@/convex/_generated/dataModel";
import MissionThreadScreen from "@/components/portal/screens/MissionThreadScreen";

// Le fil d'une mission — vue admin (lecture seule) de l'espace d'un créateur.
// Le segment d'URL est [assignmentId] car [id] désigne déjà le créateur ciblé.
export default function ViewAsMissionThreadPage({
  params,
}: {
  params: Promise<{ assignmentId: string }>;
}) {
  const { assignmentId } = use(params);
  return <MissionThreadScreen assignmentId={assignmentId as Id<"assignments">} />;
}
