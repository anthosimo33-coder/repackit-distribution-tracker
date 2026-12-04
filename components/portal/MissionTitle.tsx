"use client";

import { useTranslations } from "next-intl";
import { MicIcon, MicOffIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import type { MissionSpeech } from "@/convex/missionLabel";

/**
 * LE TITRE D'UNE MISSION, partout où la créatrice la croise : son HOOK entre
 * guillemets (« Il like ses photos à 2 h du matin »), sinon le nom de campagne
 * ou de format.
 *
 * POURQUOI. Toutes les missions d'une campagne portaient le même nom : dans
 * « Missions » comme sur l'accueil, on ne savait laquelle était laquelle qu'en
 * l'ouvrant. Le hook est propre à chaque vidéo (cf convex/missionHook). Une
 * seule fonction pour tous les écrans : la ligne de liste et la fiche qu'elle
 * ouvre doivent dire la même chose.
 */
export function useMissionTitle() {
  const t = useTranslations("portal.mission");
  return (a: { hook?: string | null; formatName: string }): string =>
    a.hook ? t("quoted", { hook: a.hook }) : a.formatName;
}

/** « Parlé » ou « Muet » : comment se tourne la vidéo. Rien si on ne sait pas. */
export function SpeechPill({
  speech,
  className,
}: {
  speech: MissionSpeech | null | undefined;
  className?: string;
}) {
  const t = useTranslations("portal.mission.speech");
  if (!speech) return null;
  const Icon = speech === "spoken" ? MicIcon : MicOffIcon;
  return (
    <span
      data-testid="mission-speech"
      className={cn(
        "inline-flex h-[26px] shrink-0 items-center gap-1.5 rounded-full border border-slate-300 bg-white px-2.5 text-[13px] font-semibold text-slate-700",
        className,
      )}
    >
      <Icon aria-hidden className="size-3.5" />
      {t(speech)}
    </span>
  );
}
