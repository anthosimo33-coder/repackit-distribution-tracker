"use client";

import { useCallback } from "react";
import { useMutation } from "convex/react";
import { useTranslations } from "next-intl";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { VideoSendContext, VideoSendFailureKind } from "@/convex/videoSendFailureRules";
import { convexErrorCode } from "@/lib/convex-error";
import { VideoUploadError } from "@/lib/video-upload";

/**
 * Le texte d'un échec de POST vers le stockage, dans la langue du créateur.
 * `null` : l'échec ne vient pas du POST (refus de Jarvia, à rendre par
 * `useConvexError`).
 */
export function useUploadErrorText(): (e: unknown) => string | null {
  const tu = useTranslations("uploader");
  return useCallback(
    (e: unknown) => {
      if (!(e instanceof VideoUploadError)) return null;
      if (e.kind === "network") return tu("interrupted");
      if (e.kind === "http") return tu("httpFailed", { status: e.status ?? 0 });
      return tu("badResponse");
    },
    [tu],
  );
}

/**
 * REMONTE UN ENVOI RATÉ à l'équipe (écran Validation, outil MCP `validation`).
 *
 * Sans ça, un refus décidé par le téléphone (format, poids) ou une connexion qui
 * lâche ne laissait aucune trace : le 07/12/2026, un créateur « n'arrivait pas
 * à déposer » et le serveur n'avait rien vu passer.
 *
 * Silencieux par construction : le créateur a déjà son message à l'écran, un
 * rapport qui échoue ne doit rien lui ajouter. Hors ligne, le client Convex le
 * garde et l'envoie au retour du réseau.
 */
export function useReportSendFailure(population: "creator" | "clipper" = "creator") {
  const asCreator = useMutation(api.videoSendFailures.report);
  const asClipper = useMutation(api.videoSendFailures.reportClip);
  return useCallback(
    (
      projectId: Id<"projects">,
      context: VideoSendContext,
      assignmentId: Id<"assignments"> | undefined,
      failure: {
        kind: VideoSendFailureKind;
        /** Le texte que le créateur a vu. */
        message: string;
        file: File;
        error?: unknown;
      },
    ) => {
      const up = failure.error instanceof VideoUploadError ? failure.error : null;
      const code = failure.error === undefined ? null : convexErrorCode(failure.error);
      const send = population === "clipper" ? asClipper : asCreator;
      send({
        projectId,
        context,
        kind: failure.kind,
        message: failure.message,
        ...(assignmentId ? { assignmentId } : {}),
        ...(code !== null ? { code } : {}),
        ...(up?.status !== undefined ? { httpStatus: up.status } : {}),
        ...(up ? { sentBytes: up.sentBytes, elapsedMs: up.elapsedMs } : {}),
        fileType: failure.file.type,
        fileSize: failure.file.size,
        fileName: failure.file.name,
        userAgent: typeof navigator === "undefined" ? undefined : navigator.userAgent,
      }).catch(() => {});
    },
    [asCreator, asClipper, population],
  );
}

/** Le genre d'un échec survenu APRÈS le contrôle du fichier. */
export function sendFailureKind(e: unknown): VideoSendFailureKind {
  return e instanceof VideoUploadError ? e.kind : "server";
}
