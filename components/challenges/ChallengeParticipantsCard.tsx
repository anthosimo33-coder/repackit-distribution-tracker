"use client";

import { useState } from "react";
import {
  useProjectQuery,
  useProjectMutation,
} from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import { Checkbox } from "@/components/ui/checkbox";
import { toast } from "sonner";
import { Loader2Icon } from "lucide-react";
import { cn } from "@/lib/utils";
import { CreatorAvatar } from "@/components/creators/CreatorAvatar";
import type { Id } from "@/convex/_generated/dataModel";
import { useTranslations } from "next-intl";
import { useConvexError } from "@/lib/use-convex-error";

/**
 * CIBLAGE NOMINATIF — qui voit le défi.
 *
 * C'est le seul mécanisme du produit qui attribue quelque chose à un
 * sous-ensemble de créatrices ; tout le reste (guide, assets, campagnes) est
 * scopé projet et visible de toutes.
 *
 * ⚠️ La liste est une donnée PROPRE au défi, pas une dérivée des assignations :
 * un défi doit être visible AVANT que la première vidéo existe. Retirer une
 * participante qui a déjà produit ou gagné est refusé côté serveur — ses vidéos
 * resteraient en base sans qu'elle figure au classement.
 */
export function ChallengeParticipantsCard({
  challengeId,
  participantIds,
  locked,
  className,
}: {
  challengeId: Id<"challenges">;
  participantIds: string[];
  /** Défi clos : la liste devient une lecture. */
  locked: boolean;
  className?: string;
}) {
  const showError = useConvexError();
  const tr = useTranslations("admin.challenges.ChallengeParticipantsCard");
  const creators = useProjectQuery(api.assignments.listAssignableCreators, {});
  const save = useProjectMutation(api.challenges.setChallengeParticipants);
  const [draft, setDraft] = useState<Set<string> | null>(null);
  const [saving, setSaving] = useState(false);

  const selected = draft ?? new Set(participantIds);
  const dirty = draft !== null;

  async function handleSave() {
    setSaving(true);
    try {
      await save({
        id: challengeId,
        creatorIds: [...selected] as Id<"creators">[],
      });
      setDraft(null);
      toast.success(tr("participantesEnregistrees"));
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    } finally {
      setSaving(false);
    }
  }

  // Refonte : `.card` de la maquette ; la liste à cocher est une liste `.lst`
  // (case, rond teinté, nom) qui défile au-delà de 340 px ; « Enregistrer »
  // en pilule de tête de carte.
  return (
    <article
      data-testid="challenge-participants"
      className={cn("card", className)}
    >
      <div className="ch">
        <span className="cti">
          {tr("participantes", { size: selected.size })}
        </span>
        {!locked && (
          <div className="ca">
            <button
              type="button"
              className="sp go inline-flex items-center gap-2 disabled:opacity-50"
              onClick={handleSave}
              disabled={saving || !dirty}
            >
              {saving && <Loader2Icon className="size-4 animate-spin" />}
              {tr("enregistrer")}
            </button>
          </div>
        )}
      </div>
      <p className="mut -mt-2 text-sm">{tr("ellesSeulesVoientCeDefi")}</p>
      <div className="jv-bibliotheque-scroll">
        {creators === undefined && (
          <p className="mut3 py-2 text-sm">{tr("chargement")}</p>
        )}
        {(creators ?? []).map((c) => (
          <label key={c._id} className="jv-bibliotheque-pick">
            <Checkbox
              checked={selected.has(c._id)}
              disabled={locked}
              onCheckedChange={(checked) => {
                const next = new Set(selected);
                if (checked) next.add(c._id);
                else next.delete(c._id);
                setDraft(next);
              }}
            />
            <CreatorAvatar name={c.name} avatarUrl={null} jv />
            <span className="min-w-0 flex-1 truncate text-[15px] font-medium">
              {c.name}
            </span>
            {c.status === "onboarding" && (
              <span className="tg a">{tr("enOnboarding")}</span>
            )}
          </label>
        ))}
        {creators !== undefined && creators.length === 0 && (
          <p className="mut3 py-2 text-sm">
            {tr("aucuneCreatriceAssignableDansCe")}
          </p>
        )}
      </div>
    </article>
  );
}
