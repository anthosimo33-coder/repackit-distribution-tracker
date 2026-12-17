"use client";

import { useId, useState } from "react";
import { useProjectQuery, useProjectMutation } from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Loader2Icon, TimerIcon } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { useConvexError } from "@/lib/use-convex-error";
import { PlatformLabel } from "@/components/PlatformLogo";

/**
 * Durée de warmup DU PROJET, par plateforme.
 *
 * POURQUOI CET ÉCRAN EXISTE. Le 2026-06-23, changer la durée « de l'app » a
 * modifié la règle de Snytch en silence et fait attendre ses créatrices quatre
 * jours de trop par compte pendant deux mois. La durée est une règle PRODUIT,
 * elle doit se régler sans PR — et par projet.
 *
 * UN CHAMP VIDE N'EST PAS UN ZÉRO : il veut dire « ce projet ne définit pas
 * cette plateforme », et la durée retombe alors sur le défaut. C'est la
 * différence entre « Snytch chauffe 3 jours sur TikTok » et « Snytch ne fait
 * pas de YouTube » — deux faits qu'un nombre seul ne saurait pas distinguer.
 * L'écran affiche le défaut appliqué en dessous, pour qu'un champ vide ne soit
 * jamais une inconnue.
 *
 * NE TOUCHE PAS AUX CHAUFFES EN COURS : la durée est figée sur chaque compte à
 * son démarrage. C'est écrit à l'écran, pour qu'on ne l'attende pas en vain.
 */
// i18n-exempt: noms de plateformes, identiques dans toutes les langues
const PLATFORMS = [
  // i18n-exempt: nom de plateforme
  { key: "tiktok", label: "TikTok" },
  // i18n-exempt: nom de plateforme
  { key: "instagram", label: "Instagram" },
  // i18n-exempt: nom de plateforme
  { key: "youtube", label: "YouTube" },
  // i18n-exempt: nom de plateforme
  { key: "facebook", label: "Facebook" },
  // i18n-exempt: nom de plateforme
  { key: "snapchat", label: "Snapchat" },
] as const;

type PlatformKey = (typeof PLATFORMS)[number]["key"];

export function WarmupSettingsCard() {
  const showError = useConvexError();
  const tr = useTranslations("admin.accounts.WarmupSettingsCard");
  const settings = useProjectQuery(api.projects.getWarmupSettings, {});
  const save = useProjectMutation(api.projects.setWarmupSettings);
  const [draft, setDraft] = useState<Record<PlatformKey, string> | null>(null);
  const [saving, setSaving] = useState(false);
  const titreId = useId();

  if (settings === undefined) return <Skeleton className="h-48 w-full" />;

  const current: Record<PlatformKey, string> =
    draft ??
    (Object.fromEntries(
      PLATFORMS.map(({ key }) => [key, settings.defined[key]?.toString() ?? ""]),
    ) as Record<PlatformKey, string>);

  const parse = (v: string): number | null => {
    const t = v.trim();
    if (t === "") return null;
    const n = Number(t);
    return Number.isInteger(n) ? n : NaN;
  };
  const invalid = PLATFORMS.some(({ key }) => Number.isNaN(parse(current[key])));

  async function handleSave() {
    setSaving(true);
    try {
      await save({
        tiktok: parse(current.tiktok),
        instagram: parse(current.instagram),
        youtube: parse(current.youtube),
        facebook: parse(current.facebook),
        snapchat: parse(current.snapchat),
      });
      setDraft(null);
      toast.success(tr("dureesDeWarmupEnregistrees"));
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section
      aria-labelledby={titreId}
      className="space-y-4 rounded-[20px] bg-[var(--jv-sub)] p-5 ring-1 ring-inset ring-[var(--jv-sub-bd)]"
    >
      <div className="flex items-start gap-3">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-[var(--jv-ctl)] text-[var(--jv-tx2)]">
          <TimerIcon className="size-4" />
        </span>
        <div className="space-y-1">
          <h2 id={titreId} className="text-sm font-semibold text-[var(--jv-tx)]">
            {tr("dureeDeWarmupParPlateforme")}
          </h2>
          <p className="text-xs text-[var(--jv-tx2)]">
            {tr("leNombreDeChecksA")}{" "}<strong>{tr("laisseVide")}</strong>{" "}{tr("unePlateformeQueCeProjet")}
          </p>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {PLATFORMS.map(({ key, label }) => {
          const raw = current[key];
          const bad = Number.isNaN(parse(raw));
          return (
            <div key={key} className="space-y-1.5">
              <Label htmlFor={`warmup-${key}`}>
                <PlatformLabel plateforme={label} />
              </Label>
              <Input
                id={`warmup-${key}`}
                inputMode="numeric"
                placeholder={tr("defaut", { value: settings.effective[key] })}
                value={raw}
                aria-invalid={bad}
                onChange={(e) =>
                  setDraft({ ...current, [key]: e.target.value })
                }
              />
              <p className="text-xs text-[var(--jv-tx3)]">
                {raw.trim() === ""
                  ? tr("nonDefiniJoursAppliques", { value: settings.effective[key] })
                  : tr("jours", { value: raw.trim() })}
              </p>
            </div>
          );
        })}
      </div>

      <p className="rounded-[14px] bg-[var(--jv-warn-bg)] px-3 py-2 text-xs text-[var(--jv-warn)]">
        {tr("ceReglageNeChange")}{" "}<strong>{tr("queLesChauffesAVenir")}</strong>{tr("lesComptesDejaEnWarmup")}
      </p>

      <div className="flex justify-end">
        <Button onClick={handleSave} disabled={saving || invalid || draft === null}>
          {saving && <Loader2Icon className="mr-2 size-4 animate-spin" />}
          {tr("enregistrer")}
        </Button>
      </div>
    </section>
  );
}
