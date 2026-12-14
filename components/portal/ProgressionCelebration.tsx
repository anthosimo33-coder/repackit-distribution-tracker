"use client";

import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useViewAs } from "@/components/portal/ViewAsContext";
import { useCreatorProject } from "@/components/portal/CreatorProjectProvider";
import { rewardEmoji } from "@/lib/progression";
import { formatMoney, formatViews } from "@/lib/format-rate";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useLabel } from "@/lib/use-label";
import { useTranslations } from "next-intl";
import { Confetti } from "@/components/portal/Confetti";
import { SansBlocSiEchec } from "@/components/portal/SansBlocSiEchec";
import { haptic } from "@/lib/haptics";

/**
 * Overlay GLOBAL de célébration de palier — monté dans le shell créateur, donc
 * visible où que soit la créatrice (en pratique à sa prochaine ouverture après
 * la traversée d'un palier). Trigger = les unlocks non vus ET récents
 * (`getMyPendingCelebrations`, la seule part de la progression qu'il lit) :
 * montré UNE fois, puis marqué vu
 * (markCelebrationsSeen). S'adapte cash (« ajouté à ton paiement ») vs physique
 * (« on te contacte »). Jamais actif en view-as (shell créateur uniquement +
 * garde useViewAs).
 */
type Celebration = {
  kind: "cash" | "item";
  amount?: number;
  label?: string;
  emoji: string;
  seuilVues: number;
};

/**
 * L'overlay est monté sur TOUS les écrans de l'espace créatrice : une
 * progression en échec ne doit lui coûter que lui-même (cf SansBlocSiEchec). La
 * célébration reste alors en attente (rien n'est marqué vu) et revient à la
 * prochaine ouverture.
 */
export function ProgressionCelebration({
  projectId,
}: {
  projectId: Id<"projects">;
}) {
  return (
    <SansBlocSiEchec
      // i18n-exempt: étiquette de journal (console.error), jamais affichée.
      nom="ProgressionCelebration"
    >
      <CelebrationOverlay projectId={projectId} />
    </SansBlocSiEchec>
  );
}

function CelebrationOverlay({
  projectId,
}: {
  projectId: Id<"projects">;
}) {
  const tcel = useTranslations("portal.celebration");
  const tLabel = useLabel();
  const loc = useIntlLocale();
  const va = useViewAs();
  // Devise de la paie créatrices ($ Snytch ; null → sans symbole) — le shell
  // créateur monte cet overlay sous le CreatorProjectProvider.
  const payCurrency = useCreatorProject().current.payCurrency;
  // Ses SEULES célébrations en attente (14/12/2026) — pas toute la progression,
  // qui relit ses assignations et leurs vues : cet overlay est monté sur TOUS
  // ses écrans. Rien n'est lu en observation, où il ne s'affiche jamais.
  const pending = useQuery(
    api.progression.getMyPendingCelebrations,
    va ? "skip" : { projectId },
  );
  const markSeen = useMutation(api.progression.markCelebrationsSeen);
  const [queue, setQueue] = useState<Celebration[]>([]);
  const [open, setOpen] = useState(false);
  const firedRef = useRef(false);

  useEffect(() => {
    if (va) return; // View-as : ne JAMAIS déclencher le marqueur du créateur.
    if (!pending || pending.length === 0) return;
    if (firedRef.current) return;
    firedRef.current = true;
    const cels = pending
      .map((u): Celebration =>
        u.rewardType === "cash"
          ? {
              kind: "cash",
              amount: u.montant ?? 0,
              emoji: "💶",
              seuilVues: u.seuilVues,
            }
          : {
              kind: "item",
              label: (u.libelle ?? "").trim() || tcel("reward"),
              emoji: rewardEmoji(u.libelle),
              seuilVues: u.seuilVues,
            },
      )
      // Le plus haut seuil en vedette.
      .sort((a, b) => b.seuilVues - a.seuilVues);
    setQueue(cels);
    setOpen(true);
    haptic("celebrate");
    void markSeen({ projectId }).catch(() => {});
  }, [pending, va, projectId, markSeen]);

  if (va || !open || queue.length === 0) return null;
  const headline = queue[0];
  const extra = queue.length - 1;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={tcel("tierUnlocked")}
      onClick={() => setOpen(false)}
    >
      {/* Palier franchi : le plus grand moment de l'espace, il a droit à
          l'éclat de confettis et à l'arrivée en rebond. */}
      <Confetti />
      <div
        className="animate-pop animate-shine relative w-full max-w-sm overflow-hidden rounded-2xl bg-white p-6 text-center ring-1 ring-black/5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="text-5xl motion-safe:animate-bounce [animation-iteration-count:2]" aria-hidden>
          {headline.emoji}
        </div>
        <p className="mt-3 text-lg font-semibold text-slate-900">{tcel("tierUnlockedBang")}</p>
        <p className="mt-1 text-sm text-slate-500">
          {tcel("reached", { views: formatViews(headline.seuilVues, loc) })}
        </p>

        <div className="mt-4 rounded-xl bg-primary/5 px-4 py-3">
          <p className="text-xl font-semibold text-slate-900">
            {headline.kind === "cash"
              ? formatMoney(headline.amount ?? 0, payCurrency, loc)
              : `${headline.emoji} ${headline.label ?? tLabel("progression.reward")}`}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {headline.kind === "cash"
              ? tcel("addedToPay")
              : tcel("weContactYou")}
          </p>
        </div>

        {extra > 0 && (
          <p className="mt-2 text-xs text-slate-400">
            {tcel("extraRewards", { count: extra })}
          </p>
        )}

        <button
          type="button"
          onClick={() => setOpen(false)}
          className="mt-5 flex h-11 w-full items-center justify-center rounded-md bg-primary text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90"
        >{tcel("great")}</button>
      </div>
    </div>
  );
}
