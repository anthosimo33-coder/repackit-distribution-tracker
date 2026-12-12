"use client";

import { useMemo, useState } from "react";
import {
  useProjectMutation,
  useProjectQuery,
} from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { Loader2Icon, SearchIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useConvexError } from "@/lib/use-convex-error";
import { useIntlLocale } from "@/lib/use-intl-locale";
import type { AdminChallengeScript } from "@/components/challenges/ChallengeScriptsCard";

export type ScriptDialogTarget =
  | { mode: "add"; draft: string | null }
  | { mode: "edit"; script: AdminChallengeScript; index: number };

type Draft = {
  name: string;
  text: string;
  overlayText: string;
  videoUrl: string;
  videoViews: number | null;
  videoHandle: string | null;
  sourceBrickId: Id<"scriptBricks"> | null;
  sourceCampaign: string | null;
};

/**
 * AJOUTER ou RÉGLER un script du défi.
 *
 * Ajout en deux temps : d'abord la SOURCE — un hook pris dans une campagne,
 * classé par sa meilleure vidéo (on prend ce qui a marché), ou une page
 * blanche — puis le RÉGLAGE : le nom que liront les créateurs, la vidéo à
 * copier, le texte à incruster, le script. Ce qui est copié d'une campagne
 * devient le texte du défi : le changer ici ne touche pas la campagne.
 */
export function ChallengeScriptDialog({
  challengeId,
  target,
  nextIndex,
  onClose,
}: {
  challengeId: Id<"challenges">;
  target: ScriptDialogTarget;
  nextIndex: number;
  onClose: () => void;
}) {
  const tr = useTranslations("admin.challenges.ChallengeScriptDialog");
  const showError = useConvexError();
  const add = useProjectMutation(api.challengeScripts.addChallengeScript);
  const edit = useProjectMutation(api.challengeScripts.updateChallengeScript);
  const [step, setStep] = useState<"source" | "settings">(
    target.mode === "edit" ? "settings" : "source",
  );
  const [draft, setDraft] = useState<Draft>(() =>
    target.mode === "edit"
      ? {
          name: target.script.name,
          text: target.script.text,
          overlayText: target.script.overlayText ?? "",
          videoUrl: target.script.modelVideo?.url ?? "",
          videoViews: target.script.modelVideo?.views ?? null,
          videoHandle: target.script.modelVideo?.handle ?? null,
          sourceBrickId: null,
          sourceCampaign: null,
        }
      : {
          name: "",
          text: target.draft ?? "",
          overlayText: "",
          videoUrl: "",
          videoViews: null,
          videoHandle: null,
          sourceBrickId: null,
          sourceCampaign: null,
        },
  );
  const [saving, setSaving] = useState(false);

  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));

  async function save() {
    if (saving) return;
    setSaving(true);
    try {
      const sameVideo =
        target.mode === "edit" && draft.videoUrl.trim() === (target.script.modelVideo?.url ?? "");
      const modelVideo =
        draft.videoUrl.trim() === ""
          ? null
          : {
              url: draft.videoUrl.trim(),
              // Les vues et le compte décrivent LA vidéo trouvée dans la
              // campagne : un lien collé à la main n'en porte pas.
              ...((draft.sourceBrickId !== null || sameVideo) && draft.videoViews !== null
                ? { views: draft.videoViews }
                : {}),
              ...((draft.sourceBrickId !== null || sameVideo) && draft.videoHandle !== null
                ? { handle: draft.videoHandle }
                : {}),
            };
      if (target.mode === "add") {
        await add({
          id: challengeId,
          name: draft.name,
          text: draft.text,
          overlayText: draft.overlayText,
          ...(modelVideo !== null ? { modelVideo } : {}),
          ...(draft.sourceBrickId !== null ? { sourceBrickId: draft.sourceBrickId } : {}),
        });
        toast.success(tr("ajoute"));
      } else {
        await edit({
          id: challengeId,
          scriptId: target.script.id,
          name: draft.name,
          text: draft.text,
          overlayText: draft.overlayText,
          modelVideo,
        });
        toast.success(tr("enregistre"));
      }
      onClose();
    } catch (e) {
      toast.error(showError(e, tr("erreur")));
    } finally {
      setSaving(false);
    }
  }

  const number = target.mode === "edit" ? target.index + 1 : nextIndex + 1;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="jv gap-5 rounded-[28px] p-6 max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        {step === "source" ? (
          <SourceStep
            onPick={(picked) => {
              set(picked);
              setStep("settings");
            }}
            onWrite={() => setStep("settings")}
            onCancel={onClose}
          />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle className="text-[22px] leading-tight font-medium tracking-[-0.02em]">{tr("scriptN", { n: number })}</DialogTitle>
              {draft.sourceCampaign !== null && (
                <DialogDescription className="text-[14.5px] leading-normal text-[var(--jv-tx2)]">
                  {tr("copieDe", { campaign: draft.sourceCampaign })}
                </DialogDescription>
              )}
            </DialogHeader>
            <div className="grid min-w-0 gap-4">
              <div className="grid min-w-0 gap-4 sm:grid-cols-2">
                <div className="grid min-w-0 gap-1.5">
                  <Label htmlFor="cs-name">{tr("nomVuParLesCreateurs")}</Label>
                  <Input
                    id="cs-name"
                    value={draft.name}
                    onChange={(e) => set({ name: e.target.value })}
                    placeholder={tr("nomPlaceholder")}
                    maxLength={60}
                  />
                </div>
                <div className="grid min-w-0 gap-1.5">
                  <Label htmlFor="cs-video">{tr("videoACopier")}</Label>
                  <Input
                    id="cs-video"
                    value={draft.videoUrl}
                    onChange={(e) => set({ videoUrl: e.target.value })}
                    placeholder="https://"
                    inputMode="url"
                  />
                </div>
              </div>
              <div className="grid min-w-0 gap-1.5">
                <Label htmlFor="cs-overlay">{tr("texteAIncruster")}</Label>
                <Input
                  id="cs-overlay"
                  value={draft.overlayText}
                  onChange={(e) => set({ overlayText: e.target.value })}
                  maxLength={300}
                />
              </div>
              <div className="grid min-w-0 gap-1.5">
                <div className="flex items-baseline justify-between">
                  <Label htmlFor="cs-text">{tr("script")}</Label>
                  <span className="text-xs tabular-nums text-[var(--jv-tx3)]">
                    {tr("caracteres", { count: draft.text.length })}
                  </span>
                </div>
                <Textarea
                  id="cs-text"
                  value={draft.text}
                  onChange={(e) => set({ text: e.target.value })}
                  rows={12}
                  className="text-[13.5px] leading-relaxed"
                />
              </div>
            </div>
            <DialogFooter className="mx-0 mb-0 rounded-none border-0 bg-transparent p-0 pt-1">
              <Button variant="outline" onClick={onClose} disabled={saving}>
                {tr("annuler")}
              </Button>
              <Button
                disabled={saving || draft.name.trim() === "" || draft.text.trim() === ""}
                onClick={save}
                data-testid="challenge-script-save"
              >
                {saving && <Loader2Icon className="mr-2 size-4 animate-spin" />}
                {target.mode === "add" ? tr("ajouterAuDefi") : tr("enregistrer")}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Étape 1 de l'ajout : un hook d'une campagne, ou une page blanche. */
function SourceStep({
  onPick,
  onWrite,
  onCancel,
}: {
  onPick: (d: Partial<Draft>) => void;
  onWrite: () => void;
  onCancel: () => void;
}) {
  const tr = useTranslations("admin.challenges.ChallengeScriptDialog");
  const loc = useIntlLocale();
  const campaigns = useProjectQuery(api.challengeScripts.challengeSourceCampaigns, {});
  const [campaignId, setCampaignId] = useState<Id<"scriptCampaigns"> | null>(null);
  const effectiveCampaign = campaignId ?? campaigns?.[0]?._id ?? null;
  const hooks = useProjectQuery(
    api.challengeScripts.challengeSourceHooks,
    effectiveCampaign !== null ? { campaignId: effectiveCampaign } : "skip",
  );
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string | null>(null);

  const compact = new Intl.NumberFormat(loc, {
    notation: "compact",
    maximumFractionDigits: 1,
  });
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (hooks ?? []).filter((h) => q === "" || h.text.toLowerCase().includes(q));
  }, [hooks, query]);
  const campaignName =
    campaigns?.find((c) => c._id === effectiveCampaign)?.name ?? null;

  function next() {
    const h = (hooks ?? []).find((x) => x.brickId === picked);
    if (!h) return;
    onPick({
      text: h.text,
      overlayText: h.overlayText ?? "",
      videoUrl: h.bestUrl ?? "",
      videoViews: h.bestViews,
      videoHandle: h.bestHandle,
      sourceBrickId: h.brickId,
      sourceCampaign: campaignName,
    });
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle className="text-[22px] leading-tight font-medium tracking-[-0.02em]">{tr("ajouterUnScript")}</DialogTitle>
      </DialogHeader>
      <div className="flex flex-wrap items-center gap-3">
        <div className="seg" role="tablist" aria-label={tr("source")}>
          <button type="button" role="tab" aria-selected>
            {tr("depuisUneCampagne")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={false}
            onClick={onWrite}
            data-testid="challenge-script-write"
          >
            {tr("ecrire")}
          </button>
        </div>
        {campaigns !== undefined && campaigns.length > 0 && (
          <NativeSelect
            aria-label={tr("campagne")}
            value={effectiveCampaign ?? ""}
            onChange={(e) => {
              setCampaignId(e.target.value as Id<"scriptCampaigns">);
              setPicked(null);
            }}
            className="h-10 max-w-[320px] rounded-full"
          >
            {campaigns.map((c) => (
              <option key={c._id} value={c._id}>
                {c.name}
              </option>
            ))}
          </NativeSelect>
        )}
      </div>
      <div className="relative">
        <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 opacity-50" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={tr("chercherUnHook")}
          className="pl-9"
        />
      </div>
      <div className="jv-defi-src" role="radiogroup" aria-label={tr("hooks")}>
        {campaigns === undefined || (effectiveCampaign !== null && hooks === undefined) ? (
          <p className="mut3 p-3 text-sm">…</p>
        ) : campaigns.length === 0 ? (
          <p className="mut3 p-3 text-sm">{tr("aucuneCampagne")}</p>
        ) : shown.length === 0 ? (
          <p className="mut3 p-3 text-sm">{tr("aucunHook")}</p>
        ) : (
          shown.map((h) => (
            <button
              key={h.brickId}
              type="button"
              role="radio"
              aria-checked={picked === h.brickId}
              className={cn("jv-defi-o", picked === h.brickId && "on")}
              onClick={() => setPicked(h.brickId)}
              data-testid="challenge-script-source"
            >
              <span className="jv-defi-rad" />
              <span className="jv-defi-ot">{h.text.split("\n")[0]}</span>
              <span className="jv-defi-ov">
                {h.bestViews !== null && h.bestViews > 0
                  ? tr("vues", { count: compact.format(h.bestViews) })
                  : "—"}
              </span>
            </button>
          ))
        )}
      </div>
      <DialogFooter className="mx-0 mb-0 rounded-none border-0 bg-transparent p-0 pt-1">
        <span className="mut3 mr-auto self-center text-xs">{tr("classesParMeilleureVideo")}</span>
        <Button variant="outline" onClick={onCancel}>
          {tr("annuler")}
        </Button>
        <Button disabled={picked === null} onClick={next} data-testid="challenge-script-continue">
          {tr("continuer")}
        </Button>
      </DialogFooter>
    </>
  );
}
