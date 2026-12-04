"use client";

import { use } from "react";
import type { Id } from "@/convex/_generated/dataModel";
import MissionThreadScreen from "@/components/portal/screens/MissionThreadScreen";

// Le fil d'une mission en plein écran (axe 6, maquette A2). Même écran en
// lecture seule dans le mode admin « voir l'espace d'un créateur ».
export default function MissionThreadPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  return <MissionThreadScreen assignmentId={id as Id<"assignments">} />;
}
