"use client";

import { useState } from "react";
import { useProjectMutation } from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import { Loader2Icon, TrophyIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { CreatorAvatar } from "@/components/creators/CreatorAvatar";
import { formatDateFr } from "@/convex/dateFr";
import type { Id } from "@/convex/_generated/dataModel";
import { formatViews, type ChallengeReward } from "./challenge-format";
import { useChallengeLabels } from "./use-challenge-labels";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useConvexError } from "@/lib/use-convex-error";

type Win = {
  _id: Id<"challengeWins">;
  creatorName: string;
  wonAt: number;
  scoreAtWin: number;
  position: number;
  reward: ChallengeReward;
  cancelledAt: number | null;
  cancelReason: string | null;
};

/**
 * VICTOIRES actées d'un défi, et le seul geste qui peut en reprendre une.
 *
 * ⚠️ Une victoire ne se dé-acquiert JAMAIS toute seule — ni parce que le score
 * retombe, ni parce qu'une autre passe devant. C'est ce qui rend l'annonce
 * automatique sûre côté créatrice. L'annulation est donc un geste délibéré, avec
 * MOTIF obligatoire, et elle est refusée une fois la prime versée (même verrou
 * que `setPublicationWarmup` : annuler après coup ferait diverger l'écran de ce
 * qui a réellement été payé).
 *
 * Annuler LIBÈRE la place : la prochaine évaluation peut la réattribuer, y
 * compris à la même personne. C'est dit à l'écran, pour que ce ne soit pas une
 * surprise.
 */
export function ChallengeWinsCard({
  wins,
  currency,
  className,
}: {
  wins: Win[];
  currency?: string | null;
  className?: string;
}) {
  const showError = useConvexError();
  const loc = useIntlLocale();
  const tr = useTranslations("admin.challenges.ChallengeWinsCard");
  const L = useChallengeLabels();
  const cancel = useProjectMutation(api.challengeSync.cancelChallengeWin);
  const [target, setTarget] = useState<Win | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  async function handleCancel() {
    if (!target || reason.trim().length === 0) return;
    setBusy(true);
    try {
      await cancel({ winId: target._id, reason: reason.trim() });
      toast.success(tr("victoireAnnuleeLaPlaceEst"));
      setTarget(null);
      setReason("");
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    } finally {
      setBusy(false);
    }
  }

  // Refonte : carte `.card` de la maquette, victoires en liste `.lst` — rond
  // teinté, « rang. nom », relevé en gris ; annulation en pilule de ligne.
  return (
    <article data-testid="challenge-wins" className={cn("card", className)}>
      <div className="ch">
        <span className="cti">
          {tr("victoires", { count: wins.length })}
        </span>
      </div>
      <p className="mut -mt-2 text-sm">{tr("acteesAuReleveDe23h30")}</p>
      {wins.length === 0 ? (
        <p className="mut3 text-sm">{tr("aucuneVictoirePourLInstant")}</p>
      ) : (
        <div className="lst jv-bibliotheque-lst">
          {wins.map((w) => {
            const cancelled = w.cancelledAt !== null;
            return (
              <div key={w._id} className="tx">
                <CreatorAvatar
                  name={w.creatorName}
                  avatarUrl={null}
                  jv
                  className={cn(cancelled && "opacity-40")}
                />
                <span className="txm">
                  <span className={cn("n", cancelled && "mut3 line-through")}>
                    {w.position}. {w.creatorName}
                  </span>
                  <span className="s">
                    <span className="truncate">
                      {tr("vuesAuReleveDu", {
                        count: formatViews(w.scoreAtWin, loc),
                        date: formatDateFr(w.wonAt, loc),
                        value: L.reward(w.reward, undefined, currency),
                      })}
                    </span>
                  </span>
                  {w.cancelledAt !== null && (
                    <span className="s whitespace-normal text-[var(--jv-neg)]">
                      {tr("annuleeLe", {
                        date: formatDateFr(w.cancelledAt, loc),
                        cancelReason: w.cancelReason ?? "",
                      })}
                    </span>
                  )}
                </span>
                {cancelled ? (
                  <TrophyIcon className="size-4 shrink-0 text-[var(--jv-tx3)]" />
                ) : (
                  <button
                    type="button"
                    className="sp shrink-0"
                    onClick={() => {
                      setTarget(w);
                      setReason("");
                    }}
                  >
                    {tr("annuler")}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      <Dialog open={target !== null} onOpenChange={(v) => !v && setTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{tr("annulerLaVictoireDe", { creatorName: target?.creatorName ?? "" })}</DialogTitle>
            <DialogDescription>
              {tr("laPlaceRedevientOuverteLa")}
            </DialogDescription>
          </DialogHeader>
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor="cancel-reason">{tr("motifObligatoire")}</Label>
            <Textarea
              id="cancel-reason"
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={tr("pourquoiCetteVictoireEstAnnulee")}
            />
            <p className="text-xs text-[var(--jv-tx3)]">
              {tr("leMotifResteDansL")}
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setTarget(null)}>
              {tr("retour")}
            </Button>
            <Button
              onClick={handleCancel}
              disabled={busy || reason.trim().length === 0}
            >
              {busy && <Loader2Icon className="mr-2 size-4 animate-spin" />}
              {tr("annulerLaVictoire")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </article>
  );
}
