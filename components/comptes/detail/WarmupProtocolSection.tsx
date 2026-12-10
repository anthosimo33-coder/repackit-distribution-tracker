"use client";

import { useState } from "react";
import { useProjectMutation, useProjectQuery } from "@/components/project/use-project-convex";
import { usePermissions } from "@/components/project/use-permissions";
import { WarmupKeywordsEditor } from "@/components/warmup/WarmupKeywordsEditor";
import { WarmupSettingsButton } from "@/components/warmup/WarmupSettingsButton";
import { api } from "@/convex/_generated/api";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  CheckIcon,
  ClockIcon,
  FlameIcon,
  Loader2Icon,
  PencilIcon,
  SlidersHorizontalIcon,
  Undo2Icon,
} from "lucide-react";
import { toast } from "sonner";
import type { Compte } from "@/components/comptes/CompteDialog";
import {
  getEffectiveWarmupDuration,
  type Plateforme,
} from "@/lib/compte-status";
import { warmupProgress, missedDays, lastCheck } from "@/lib/warmup";
import { useTranslations } from "next-intl";
import { useConvexError } from "@/lib/use-convex-error";

/**
 * P5 — section admin « Protocole de warmup » d'une fiche compte : keywords,
 * instructions (markdown), targetDays
 * (surcharge la durée plateforme) + compliance (checks récents, jours manqués,
 * dernière activité) + « Passer en actif ».
 *
 * Mots-clés, trois états (décision du 2026-12-10) :
 *  - le compte n'a pas les siens et le projet a une liste → la liste du projet,
 *    en lecture : c'est ce que le créateur voit déjà ;
 *  - le compte a les siens → ils remplacent la liste du projet pour lui seul ;
 *    « Revenir à la liste du projet » les vide ;
 *  - ni l'un ni l'autre → le créateur attend : on le dit, et on mène à la liste
 *    du projet (droit project.settings) ou aux mots-clés de ce compte.
 */
export function WarmupProtocolSection({ compte }: { compte: Compte }) {
  const showError = useConvexError();
  const tr = useTranslations("admin.accounts.WarmupProtocolSection");
  const updateProtocol = useProjectMutation(api.comptes.updateWarmupProtocol);
  const updateCompte = useProjectMutation(api.comptes.updateCompte);

  const protocol = compte.warmupProtocol;
  const [keywords, setKeywords] = useState<string[]>(protocol?.keywords ?? []);
  // « Personnaliser pour ce compte » cliqué : le bloc passe en édition même si
  // la liste du compte est encore vide.
  const [personnalise, setPersonnalise] = useState(false);
  const motsClesProjet = useProjectQuery(api.comptes.warmupKeywordsDuProjet, {});
  const tk = useTranslations("admin.accounts.WarmupKeywords");
  const droits = usePermissions();
  const [instructions, setInstructions] = useState(
    protocol?.instructions ?? "",
  );
  // Durée SERVIE par le serveur (barème du projet + surcharge du compte).
  // Aucun recalcul côté écran : ce serait une seconde source de vérité.
  const targetDefault = compte.targetDays;
  const [targetDays, setTargetDays] = useState(String(targetDefault));
  const [saving, setSaving] = useState(false);
  // Instant figé au montage (convention du dépôt, cf ActionDashboard) : `Date.now()`
  // en plein rendu est impur, et une valeur qui bouge à chaque rendu ferait
  // clignoter le compteur de jours manqués.
  const [now] = useState(() => Date.now());
  const [activating, setActivating] = useState(false);

  const dailyChecks = protocol?.dailyChecks ?? [];
  const target = Number(targetDays) || targetDefault;
  const progress =
    compte.warmupStartedAt !== undefined
      ? warmupProgress(dailyChecks.length, target)
      : null;
  const missed =
    compte.warmupStartedAt !== undefined
      ? missedDays(
          compte.warmupStartedAt,
          dailyChecks,
          target,
          now,
        )
      : 0;
  const last = lastCheck(dailyChecks);

  const projet = motsClesProjet ?? [];
  const etat: "compte" | "projet" | "vide" =
    keywords.length > 0 || personnalise ? "compte" : projet.length > 0 ? "projet" : "vide";

  async function handleSave() {
    const td = Number(targetDays);
    if (!Number.isInteger(td) || td < 1 || td > 60) {
      toast.error(tr("laDureeCibleDoitEtre"));
      return;
    }
    setSaving(true);
    try {
      await updateProtocol({
        id: compte._id,
        keywords,
        instructions,
        targetDays: td,
      });
      toast.success(tr("protocoleEnregistre"));
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    } finally {
      setSaving(false);
    }
  }

  async function passerEnActif() {
    setActivating(true);
    try {
      await updateCompte({
        id: compte._id,
        status: "actif",
        warmupStartedAt: null,
      });
      toast.success(tr("passeEnActif", { handle: compte.handle }));
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    } finally {
      setActivating(false);
    }
  }

  return (
    <section className="card">
      <div className="ch">
        <h2 className="cti">
          <FlameIcon className="i" aria-hidden />
          {tr("protocoleDeWarmup")}
        </h2>
        <div className="ca">
          <button
            type="button"
            className="ol"
            onClick={passerEnActif}
            disabled={activating}
          >
            {activating ? (
              <Loader2Icon className="animate-spin" aria-hidden />
            ) : (
              <CheckIcon aria-hidden />
            )}
            {tr("passerEnActif")}
          </button>
        </div>
      </div>

      {/* Conformité : la progression, les jours manqués, le dernier check. */}
      <div className="tiles">
        <Stat
          label={tr("progression")}
          value={progress ? tr("jour", { day: progress.day, targetDays: progress.targetDays }) : "—"}
        />
        <Stat
          label={tr("joursManques")}
          value={String(missed)}
          tone={missed > 0 ? "warn" : "ok"}
        />
        <Stat label={tr("dernierCheck")} value={last ?? "Aucun"} />
      </div>

      <div className="jv-createurs-form">
        {/* Mots-clés : liste du projet, liste du compte, ou rien encore. */}
        <div className="jv-createurs-f jv-createurs-full">
          <div className="flex flex-wrap items-center gap-2.5">
            <Label>{tr("motsCles")}</Label>
            {etat === "projet" && (
              <span className="tg jv-createurs-tn">{tk("listeDuProjet", { count: projet.length })}</span>
            )}
            {etat === "compte" && (
              <span className="tg v">{tk("propresACeCompte", { count: keywords.length })}</span>
            )}
            {etat === "projet" && (
              <button
                type="button"
                className="ol ml-auto"
                onClick={() => {
                  setKeywords([...projet]);
                  setPersonnalise(true);
                }}
              >
                <PencilIcon aria-hidden />
                {tk("personnaliser")}
              </button>
            )}
            {etat === "compte" && projet.length > 0 && (
              <button
                type="button"
                className="ol ml-auto"
                onClick={() => {
                  setKeywords([]);
                  setPersonnalise(false);
                }}
              >
                <Undo2Icon aria-hidden />
                {tk("revenirALaListe")}
              </button>
            )}
          </div>

          {motsClesProjet === undefined && keywords.length === 0 ? (
            <Skeleton className="h-9 w-full" />
          ) : etat === "projet" ? (
            <>
              <WarmupKeywordsEditor keywords={projet} />
              <p className="jv-createurs-help">{tk("aideListeProjet")}</p>
            </>
          ) : etat === "compte" ? (
            <>
              <WarmupKeywordsEditor keywords={keywords} onChange={setKeywords} />
              <p className="jv-createurs-help">{tk("aideListeCompte")}</p>
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-3 rounded-[14px] bg-[var(--jv-warn-bg)] px-4 py-3 text-[14px] text-[var(--jv-warn)]">
                <ClockIcon className="size-4 shrink-0" aria-hidden />
                <span className="min-w-0 flex-1">
                  <strong className="font-semibold">{tk("createurAttend")}</strong>{" "}
                  {droits.has("project.settings") ? tk("ecrisLaListe") : tk("ajouteLesPourCeCompte")}
                </span>
                <WarmupSettingsButton
                  trigger={
                    <button type="button" className="ol shrink-0">
                      <SlidersHorizontalIcon aria-hidden />
                      {tk("ecrireLaListe")}
                    </button>
                  }
                />
              </div>
              <WarmupKeywordsEditor
                keywords={keywords}
                onChange={setKeywords}
                placeholder={tk("ajouterPourCeCompte")}
              />
            </>
          )}
        </div>

        {/* Instructions */}
        <div className="jv-createurs-f jv-createurs-full">
          <Label htmlFor="warmup-instructions">{tr("instructionsMarkdown")}</Label>
          <Textarea
            id="warmup-instructions"
            rows={6}
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            placeholder={tr("routineQuotidienneComptesASuivre")}
            className="font-mono text-xs"
          />
        </div>

        {/* targetDays */}
        <div className="jv-createurs-f">
          <Label htmlFor="warmup-target">{tr("dureeCibleJours")}</Label>
          <Input
            id="warmup-target"
            type="number"
            min={1}
            max={60}
            value={targetDays}
            onChange={(e) => setTargetDays(e.target.value)}
            className="w-28"
          />
          <p className="jv-createurs-help">
            {tr("preRempliDepuisLaPlateforme")}
          </p>
        </div>
      </div>

      <div className="jv-createurs-save">
        <button
          type="button"
          className="wp pp jv-createurs-h44"
          onClick={handleSave}
          disabled={saving}
        >
          {saving && <Loader2Icon className="animate-spin" aria-hidden />}
          {tr("enregistrerLeProtocole")}
        </button>
      </div>
    </section>
  );
}

function Stat({
  label,
  value,
  tone = "default",
}: {
  label: string;
  value: string;
  tone?: "default" | "ok" | "warn";
}) {
  return (
    <div className="tile">
      <span className="tl">{label}</span>
      <span
        className={
          tone === "warn"
            ? "tv text-[var(--jv-warn)]"
            : tone === "ok"
              ? "tv text-[var(--jv-pos)]"
              : "tv"
        }
      >
        {value}
      </span>
    </div>
  );
}
