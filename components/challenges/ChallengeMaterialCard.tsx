"use client";

import { useState } from "react";
import { useProjectMutation } from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { AlertTriangleIcon, Loader2Icon } from "lucide-react";
import type { Id } from "@/convex/_generated/dataModel";
import { useTranslations } from "next-intl";
import { useConvexError } from "@/lib/use-convex-error";

/** Ancien format encore porté par le défi (briques), s'il n'a pas de script. */
export type ChallengeLegacyMaterial = {
  hookCount: number;
  brouillon: string;
} | null;

/**
 * LE SCRIPT D'UN DÉFI — une page blanche, un texte, les mêmes mots pour toutes.
 *
 * ─── CE QUE CETTE CARTE A REMPLACÉ ───────────────────────────────────────────
 * Un défi devait emprunter une campagne, cocher des hooks (41 sur le défi de
 * production), choisir un flux et un cta. C'est l'outillage de la production EN
 * SÉRIE — rotation des accroches, anti-coordination, traçabilité par
 * combinaison — appliqué à son exact inverse : un défi est un coup et un texte.
 * Chacune de ces mécaniques devait alors être court-circuitée (`comboImposed`)
 * pour ne pas gêner, ce qui en dit long sur leur utilité ici.
 *
 * ─── CE QUI RESTE À CÔTÉ ─────────────────────────────────────────────────────
 * Les vidéos MODÈLES et les dossiers d'ASSETS ne bougent pas : ils ne sont pas
 * du script, ils l'accompagnent.
 *
 * ─── L'ANCIEN FORMAT ─────────────────────────────────────────────────────────
 * Un défi d'avant porte encore ses briques. On ne le convertit PAS en silence :
 * quarante-et-un hooks ne se replient pas sur un texte unique sans en perdre
 * quarante. La carte le DIT, propose le premier hook monté comme point de
 * départ, et laisse l'admin trancher.
 */
export function ChallengeMaterialCard({
  challengeId,
  script,
  legacy,
  instructions,
  className,
}: {
  challengeId: Id<"challenges">;
  script: string | null;
  legacy: ChallengeLegacyMaterial;
  instructions: string | null;
  className?: string;
}) {
  const showError = useConvexError();
  const tr = useTranslations("admin.challenges.ChallengeMaterialCard");
  const update = useProjectMutation(api.challenges.updateChallenge);
  const [texte, setTexte] = useState(script ?? legacy?.brouillon ?? "");
  const [instr, setInstr] = useState(instructions ?? "");
  const [saving, setSaving] = useState(false);

  const modifie = texte !== (script ?? "") || instr !== (instructions ?? "");

  async function handleSave() {
    if (saving) return;
    setSaving(true);
    try {
      await update({ id: challengeId, script: texte, instructions: instr });
      toast.success(tr("scriptEnregistre"));
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    } finally {
      setSaving(false);
    }
  }

  // Refonte : `.card` de la maquette, « Enregistrer le script » en pilule de
  // tête de carte ; l'avertissement d'ancien format en sous-bloc ambre.
  return (
    <article data-testid="challenge-material" className={cn("card", className)}>
      <div className="ch">
        <span className="cti">{tr("scriptDuDefi")}</span>
        <div className="ca">
          <button
            type="button"
            className="sp go inline-flex items-center gap-2 disabled:opacity-50"
            onClick={handleSave}
            disabled={saving || !modifie}
          >
            {saving && <Loader2Icon className="size-3.5 animate-spin" />}
            {tr("enregistrerLeScript")}
          </button>
        </div>
      </div>
      <p className="mut -mt-2 text-sm">{tr("unSeulTexteLeMeme")}</p>

      {legacy !== null && (
        <div className="jv-bibliotheque-warn">
          <AlertTriangleIcon />
          <div>
            <strong>{tr("ceDefiEstEncoreA")}</strong>{" "}
            {tr("hookEnRotationDepuisUne", { hookCount: legacy.hookCount })}{" "}
            <strong>{tr("premierHookMonte")}</strong>
            {tr("proposeCommePointDeDepart")}
          </div>
        </div>
      )}

      <div className="space-y-1.5">
        <div className="flex items-baseline justify-between">
          <Label htmlFor="challenge-script">{tr("script")}</Label>
          <span className="mut3 text-xs tabular-nums">
            {tr("caracteres", { count: texte.length })}
          </span>
        </div>
        <Textarea
          id="challenge-script"
          value={texte}
          onChange={(e) => setTexte(e.target.value)}
          rows={14}
          className="font-mono text-[13px] leading-relaxed"
          placeholder={tr("ecrisLeScriptDUne")}
        />
        <p className="mut text-xs leading-relaxed">{tr("tantQuIlEstVide")}</p>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="challenge-instructions">
          {tr("instructionsDeProduction")}
        </Label>
        <Textarea
          id="challenge-instructions"
          value={instr}
          onChange={(e) => setInstr(e.target.value)}
          rows={3}
          placeholder={tr("consignesDeTournagePasLe")}
        />
        <p className="mut text-xs leading-relaxed">
          {tr("recopieesSurChaqueVideoDu")}
        </p>
      </div>
    </article>
  );
}
