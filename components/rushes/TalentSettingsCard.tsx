"use client";

import { useState } from "react";
import {
  useProjectQuery,
  useProjectMutation,
} from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "sonner";
import { SlidersHorizontalIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useConvexError } from "@/lib/use-convex-error";

/**
 * ESPACE TALENT — les deux réglages qui le mettent en service : le dépôt de
 * fichiers, et le brief permanent que tous les talents du projet liront.
 *
 * Carte de la refonte (à côté de la file des Rushes) : trois réglages en
 * rangées sous filets — libellé, aide en gris, contrôle — et le formulaire du
 * nouveau brief dans un sous-bloc arrondi.
 *
 * ⚠️ AUCUNE ÉDITION DE BRIEF ICI, ET CE N'EST PAS UN OUBLI.
 *
 * Un brief modifié en place réécrit RÉTROACTIVEMENT ce que la personne a lu. Le
 * jour où un rush est refusé pour non-respect du brief, c'est la version qu'elle
 * avait sous les yeux au tournage qui fait foi — pas celle qu'on a réécrite
 * depuis. Un bouton « Modifier » rendrait cette version-là irrécupérable, et le
 * refus indéfendable.
 *
 * Réécrire un brief se fait donc en en CRÉANT un nouveau et en le désignant :
 * deux gestes au lieu d'un, et l'ancien reste intact, consultable, opposable.
 *
 * Si quelqu'un lit ce fichier en se disant qu'il manque un bouton « Modifier » :
 * c'est cette phrase-là qu'il faut relire avant de l'ajouter.
 */

export function TalentSettingsCard() {
  const showError = useConvexError();
  const tr = useTranslations("admin.validation.TalentSettingsCard");
  const reglages = useProjectQuery(api.projects.getTalentSettings, {});
  const formats = useProjectQuery(api.formats.listFormats, {});
  const setSettings = useProjectMutation(api.projects.setTalentSettings);
  const createFormat = useProjectMutation(api.formats.createFormat);

  const [creation, setCreation] = useState(false);
  const [nom, setNom] = useState("");
  const [brief, setBrief] = useState("");
  const [exemples, setExemples] = useState("");
  const [busy, setBusy] = useState(false);
  // Saisie du dossier Drive ; null = pas encore touchée → on affiche la valeur
  // enregistrée (évite de recopier la query dans un état au montage).
  const [dossier, setDossier] = useState<string | null>(null);

  if (reglages === undefined || formats === undefined) {
    return <Skeleton className="h-80 rounded-[28px]" style={{ flex: "5 1 380px" }} />;
  }

  const actifs = (formats ?? []).filter((f) => f.status !== "archived");
  const briefActuel = reglages.talentBriefFormatId;
  const depotActif = reglages.fileDropEnabled;

  const dossierEnregistre = reglages.driveRootFolderId;
  const dossierSaisi = dossier ?? dossierEnregistre ?? "";

  async function appliquer(patch: {
    fileDropEnabled?: boolean;
    talentBriefFormatId?: Id<"formats"> | null;
    driveRootFolderId?: string | null;
  }): Promise<boolean> {
    setBusy(true);
    try {
      await setSettings(patch);
      toast.success(tr("reglagesEnregistres"));
      return true;
    } catch (e) {
      toast.error(showError(e, tr("echecDeLEnregistrement")));
      return false;
    } finally {
      setBusy(false);
    }
  }

  /** Crée un format et le désigne DANS LA FOULÉE — c'est le geste attendu. */
  async function creerEtDesigner() {
    if (nom.trim().length === 0 || brief.trim().length === 0) return;
    setBusy(true);
    try {
      const formatId = await createFormat({
        name: nom.trim(),
        type: "custom",
        brief: brief.trim(),
        exampleVideos: exemples
          .split("\n")
          .map((l) => l.trim())
          .filter((l) => l.length > 0)
          .map((url) => ({
            kind: "url" as const,
            url,
            platform: url.includes("youtu")
              ? ("youtube" as const)
              : url.includes("instagram")
                ? ("instagram" as const)
                : ("tiktok" as const),
            // Aucun titre : il s'affichait sous chaque lecteur côté talent, où
            // « Exemple » n'apprend rien que la vignette ne dise déjà. Cf
            // lib/talent-brief.ts pour les briefs qui le portent déjà en base.
            title: "",
          })),
      });
      await setSettings({ talentBriefFormatId: formatId });
      toast.success(tr("briefCreeEtMisEn"));
      setCreation(false);
      setNom("");
      setBrief("");
      setExemples("");
    } catch (e) {
      toast.error(showError(e, tr("echecDeLaCreationDu")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card" style={{ flex: "5 1 380px" }}>
      <div className="ch">
        <h2 className="cti">
          <SlidersHorizontalIcon aria-hidden />
          {tr("espaceTalent")}
        </h2>
      </div>
      <div className="jv-validation-set">
        <div className="it">
          <div className="hd">
            <div className="min-w-0">
              <label htmlFor="depot" className="lb">
                {tr("depotDeFichiers")}
              </label>
              <p className="hp">{tr("sansLuiLesTalentsDe")}</p>
            </div>
            <Switch
              id="depot"
              checked={depotActif}
              disabled={busy}
              onCheckedChange={(v) => void appliquer({ fileDropEnabled: v })}
            />
          </div>
        </div>

        <div className="it">
          <div>
            <label htmlFor="dossier-drive" className="lb">
              {tr("dossierDrive")}
            </label>
            <p className="hp">{tr("dossierDriveAide")}</p>
          </div>
          {depotActif && !reglages.driveRootConfigured && (
            <p role="alert" className="wn">
              {tr("dossierDriveManquant")}
            </p>
          )}
          {dossierEnregistre === null && reglages.driveRootConfigured && (
            <p className="hp">{tr("dossierDriveLegacy")}</p>
          )}
          <div className="flex min-w-0 flex-wrap gap-2">
            <Input
              id="dossier-drive"
              className="h-10 min-w-0 flex-[1_1_200px] px-4"
              value={dossierSaisi}
              placeholder={tr("dossierDrivePlaceholder")}
              onChange={(e) => setDossier(e.target.value)}
            />
            <button
              type="button"
              className="sp go h-10"
              disabled={
                busy ||
                dossierSaisi.trim().length === 0 ||
                dossierSaisi.trim() === dossierEnregistre
              }
              onClick={async () => {
                // Saisie gardée en cas de refus (lien illisible) pour la corriger.
                if (await appliquer({ driveRootFolderId: dossierSaisi.trim() })) {
                  setDossier(null);
                }
              }}
            >
              {tr("enregistrerDossier")}
            </button>
            {dossierEnregistre !== null && (
              <button
                type="button"
                className="sp h-10"
                disabled={busy}
                onClick={async () => {
                  if (await appliquer({ driveRootFolderId: null })) {
                    setDossier(null);
                  }
                }}
              >
                {tr("retirerDossier")}
              </button>
            )}
          </div>
        </div>

        <div className="it">
          <div>
            <label htmlFor="brief" className="lb">
              {tr("briefPermanent")}
            </label>
            <p className="hp">{tr("luParTousLesTalents")}</p>
          </div>
          {actifs.length > 0 && (
            <Select
              value={briefActuel ?? "none"}
              onValueChange={(v) =>
                v &&
                void appliquer({
                  talentBriefFormatId:
                    v === "none" ? null : (v as Id<"formats">),
                })
              }
            >
              <SelectTrigger id="brief" aria-label={tr("briefPermanent")} className="h-10 w-full px-4">
                {/*
                  ENFANTS OBLIGATOIRES. `SelectPrimitive.Value` sans enfants rend
                  la VALEUR BRUTE — ici un id Convex. C'est la convention du
                  dépôt (tous les autres sélecteurs passent leur libellé) et le
                  seul endroit où l'oubli ne se voit pas en écrivant le code.
                */}
                <SelectValue placeholder={tr("aucunBrief")}>
                  {briefActuel === null
                    ? tr("aucunBrief")
                    : (actifs.find((f) => f._id === briefActuel)?.name ??
                      tr("briefIntrouvableSupprime"))}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">{tr("aucunBrief")}</SelectItem>
                {actifs.map((f) => (
                  <SelectItem key={f._id} value={f._id}>
                    {f.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}

          {!creation ? (
            <button
              type="button"
              className="ol self-start"
              onClick={() => setCreation(true)}
            >
              {actifs.length === 0 ? tr("ecrireLeBrief") : tr("ecrireUnNouveauBrief")}
            </button>
          ) : (
            <div className="fm">
              {/*
                Pas de champ d'édition : réécrire un brief, c'est en créer un
                nouveau (cf en-tête de ce fichier). L'ancien reste lisible et
                opposable — c'est lui que la talent avait sous les yeux.
              */}
              <div className="fd">
                <label htmlFor="brief-nom">{tr("nom")}</label>
                <Input
                  id="brief-nom"
                  className="h-10 px-4"
                  value={nom}
                  onChange={(e) => setNom(e.target.value)}
                  placeholder={tr("exBriefTournageAout")}
                />
              </div>
              <div className="fd">
                <label htmlFor="brief-texte">{tr("briefMarkdown")}</label>
                <Textarea
                  id="brief-texte"
                  rows={8}
                  value={brief}
                  onChange={(e) => setBrief(e.target.value)}
                  placeholder={tr("commentFilmerLumiereNaturellePlan")}
                />
              </div>
              <div className="fd">
                <label htmlFor="brief-exemples">
                  {tr("videosDExempleUneUrl")}
                </label>
                <Textarea
                  id="brief-exemples"
                  rows={3}
                  value={exemples}
                  onChange={(e) => setExemples(e.target.value)}
                  placeholder="https://www.tiktok.com/@compte/video/123"
                />
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="sp go h-10"
                  disabled={busy || !nom.trim() || !brief.trim()}
                  onClick={() => void creerEtDesigner()}
                >
                  {tr("creerEtMettreEnService")}
                </button>
                <button
                  type="button"
                  className="sp h-10"
                  onClick={() => setCreation(false)}
                >
                  {tr("annuler")}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
