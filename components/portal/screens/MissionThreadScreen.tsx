"use client";

import type { Id } from "@/convex/_generated/dataModel";
import { useTranslations } from "next-intl";
import { useCreatorProjectId } from "@/components/portal/use-creator-project";
import { useMyAssignment, useMyMissionThread } from "@/components/portal/creator-data";
import { useReadOnly, usePortalBase } from "@/components/portal/ViewAsContext";
import { MissionThreadView } from "@/components/portal/MissionThread";
import { useMissionName } from "@/components/portal/MissionTitle";
import { MissionDetailSkeleton } from "@/components/portal/skeletons";
import { Card, CardContent } from "@/components/ui/card";
import { CREATOR_STEP_PILL, creatorStep } from "@/lib/creator-mission-step";
import type { AssignmentStatus } from "@/lib/assignment-status";
import { portalHref } from "@/lib/view-as";
import { cn } from "@/lib/utils";

/**
 * Le fil d'une mission en plein écran (axe 6, maquette A2) : l'équipe en tête,
 * la ligne de la mission (étape + hook) qui ramène à la fiche, les messages jour
 * par jour, les réponses rapides et le champ en bas. Lecture seule en view-as.
 */
export default function MissionThreadScreen({ assignmentId }: { assignmentId: Id<"assignments"> }) {
  const ta = useTranslations("portal.assignmentDetail");
  const tStep = useTranslations("portal.missions.step");
  const missionName = useMissionName();
  const projectId = useCreatorProjectId();
  const readOnly = useReadOnly();
  const base = usePortalBase();
  const data = useMyAssignment(projectId, assignmentId);
  const thread = useMyMissionThread(projectId, assignmentId);

  if (data === undefined || thread === undefined) return <MissionDetailSkeleton />;
  if (data === null || thread === null) {
    return (
      <Card>
        <CardContent className="py-12 text-center text-sm text-slate-500">{ta("notFound")}</CardContent>
      </Card>
    );
  }
  const status = data.assignment.status as AssignmentStatus;
  const step = creatorStep(status);
  return (
    <MissionThreadView
      thread={thread}
      projectId={projectId}
      assignmentId={assignmentId}
      redo={step === "redo"}
      readOnly={readOnly}
      backHref={portalHref(base, `/assignments/${assignmentId}`)}
      mission={
        <>
          {step && (
            <span
              data-testid="thread-mission-step"
              className={cn(
                "inline-flex h-[26px] shrink-0 items-center rounded-full px-2.5 text-[13px] font-semibold whitespace-nowrap",
                CREATOR_STEP_PILL[step],
              )}
            >
              {tStep(step)}
            </span>
          )}
          <span className="min-w-0 flex-1 truncate text-[15px] font-semibold">{missionName({ ...data, initiative: data.assignment.initiative })}</span>
        </>
      }
    />
  );
}
