"use client";

import { useEffect, useRef, useState } from "react";
import { useMutation } from "convex/react";
import { ImageIcon, Loader2Icon, Trash2Icon, XIcon } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  LOGO_MAX_BYTES,
  isSlugLocked,
  logoRefusal,
  normalizeAccentColor,
  normalizeProjectSlug,
  PROJECT_NAME_MAX,
} from "@/convex/projectLifecycleRules";
import { useProject } from "@/components/project/ProjectProvider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { useConvexError } from "@/lib/use-convex-error";

/*
 * Fenêtre à la maquette. Des UTILITAIRES : seuls à passer devant ceux du
 * composant partagé (couche `utilities` > couche `components`).
 */
const FEN =
  "jv gap-[18px] rounded-[28px] p-[26px] text-[15px] sm:max-w-[30rem] [&>[data-slot=dialog-close]]:top-[18px] [&>[data-slot=dialog-close]]:right-[18px]";
const FEN_TITRE = "pr-10 text-[22px] leading-[1.2] font-semibold tracking-[-0.025em]";
const FEN_DESC = "text-[14.5px] leading-relaxed text-[var(--jv-tx2)]";
const FEN_PIED =
  "-mx-[26px] -mb-[26px] mt-1 gap-2.5 border-[var(--jv-line)] bg-transparent px-[26px] pt-[18px] pb-[22px]";
const BTN = "h-10 rounded-full px-[18px] text-[14.5px] font-semibold";
const CHAMP = "h-10 px-4 text-[15px] md:text-[14.5px]";

/**
 * MODIFIER LE PROJET COURANT (superadmin) : nom, logo, couleur d'accent,
 * adresse. La garde réelle est côté Convex (`superadminMutation`).
 *
 * L'adresse (slug) se change : l'ancienne reste connue du serveur et les liens
 * déjà partagés y mènent encore — c'est le ProjectProvider qui, voyant l'URL
 * courante devenue ancienne, saute à la nouvelle. Seuls les projets que le code
 * nomme (`isSlugLocked`) gardent la leur, affichée sans champ. La suppression
 * vit en bas, dans une zone à part, et ouvre sa propre confirmation (`onDelete`).
 */
export function EditProjectDialog({
  open,
  onOpenChange,
  onDelete,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onDelete: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={FEN}>
        {/* Monté à l'ouverture : le formulaire repart toujours des valeurs
            ACTUELLES du projet, jamais d'une saisie abandonnée. */}
        {open && (
          <FormulaireProjet
            onClose={() => onOpenChange(false)}
            onDelete={onDelete}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function FormulaireProjet({
  onClose,
  onDelete,
}: {
  onClose: () => void;
  onDelete: () => void;
}) {
  const tr = useTranslations("admin.common.EditProjectDialog");
  const showError = useConvexError();
  const { project } = useProject();
  const updateProject = useMutation(api.projectLifecycle.updateProject);
  const generateUploadUrl = useMutation(api.storage.generateUploadUrl);
  const fichierRef = useRef<HTMLInputElement>(null);

  const [name, setName] = useState(project.name);
  const slugFige = isSlugLocked(project.slug);
  const [slugSaisi, setSlugSaisi] = useState(project.slug);
  const [accent, setAccent] = useState(project.accentColor || "#ff5200");
  // Logo : fichier choisi (pas encore envoyé), ou demande de retrait.
  const [fichier, setFichier] = useState<File | null>(null);
  const [apercu, setApercu] = useState<string | null>(null);
  const [retirerLogo, setRetirerLogo] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // L'aperçu local est libéré dès qu'il est remplacé, et à la fermeture.
  useEffect(() => {
    return () => {
      if (apercu) URL.revokeObjectURL(apercu);
    };
  }, [apercu]);

  const logoAffiche = apercu ?? (retirerLogo ? null : project.logoUrl);
  const couleur = normalizeAccentColor(accent);
  // `null` = saisie invalide. Une adresse figée n'est jamais envoyée.
  const slug = slugFige ? project.slug : normalizeProjectSlug(slugSaisi);
  const slugChange = slug !== null && slug !== project.slug;

  function choisirFichier(f: File | undefined) {
    if (!f) return;
    const refus = logoRefusal({ contentType: f.type, size: f.size });
    if (refus !== null) {
      setError(
        refus === "too_large"
          ? tr("logoTropLourd", { maxMb: LOGO_MAX_BYTES / (1024 * 1024) })
          : tr("logoPasUneImage"),
      );
      return;
    }
    setError(null);
    setFichier(f);
    setApercu(URL.createObjectURL(f));
    setRetirerLogo(false);
  }

  function retirer() {
    setFichier(null);
    setApercu(null);
    setRetirerLogo(true);
    if (fichierRef.current) fichierRef.current.value = "";
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (couleur === null) {
      setError(tr("couleurInvalide"));
      return;
    }
    setSubmitting(true);
    try {
      let logo: Id<"_storage"> | null | undefined;
      if (fichier) {
        const uploadUrl = await generateUploadUrl();
        const res = await fetch(uploadUrl, {
          method: "POST",
          headers: { "Content-Type": fichier.type },
          body: fichier,
        });
        if (!res.ok) throw new Error("upload");
        const { storageId } = (await res.json()) as {
          storageId: Id<"_storage">;
        };
        logo = storageId;
      } else if (retirerLogo) {
        logo = null;
      }
      await updateProject({
        projectId: project._id,
        name,
        accentColor: couleur,
        ...(slugChange ? { slug } : {}),
        ...(logo !== undefined ? { logo } : {}),
      });
      toast.success(tr("projetMisAJour"));
      onClose();
    } catch (err) {
      setError(showError(err, tr("enregistrementImpossible")));
      setSubmitting(false);
    }
  }

  const initiale = name.trim().charAt(0).toUpperCase() || "?";

  return (
    <form onSubmit={handleSubmit} className="flex min-w-0 flex-col gap-[18px]">
      <DialogHeader>
        <DialogTitle className={FEN_TITRE}>{tr("modifierLeProjet")}</DialogTitle>
        <DialogDescription className={FEN_DESC}>{tr("description")}</DialogDescription>
      </DialogHeader>

      <div className="jv-reglages-form">
        {/* LOGO — l'aperçu est l'avatar réel du switcher, en plus grand. */}
        <div className="jv-reglages-field">
          <Label>{tr("logo")}</Label>
          <div className="jv-reglages-sub flex items-center gap-3.5 px-3 py-3">
            {logoAffiche ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={logoAffiche}
                alt={tr("apercuDuLogo")}
                className="size-14 shrink-0 rounded-[16px] object-cover shadow-[0_0_0_1px_var(--jv-line)]"
              />
            ) : (
              <span
                aria-label={tr("apercuDuLogo")}
                role="img"
                className="flex size-14 shrink-0 items-center justify-center rounded-[16px] text-xl font-bold text-white"
                style={{ backgroundColor: couleur ?? "var(--jv-tx3)" }}
              >
                {initiale}
              </span>
            )}
            <div className="flex flex-wrap gap-2">
              <input
                ref={fichierRef}
                type="file"
                accept="image/*"
                className="sr-only"
                aria-label={tr("choisirUneImage")}
                onChange={(e) => choisirFichier(e.target.files?.[0])}
              />
              <button
                type="button"
                className="sp jv-reglages-i"
                onClick={() => fichierRef.current?.click()}
              >
                <ImageIcon aria-hidden />
                {logoAffiche ? tr("remplacer") : tr("ajouterUnLogo")}
              </button>
              {logoAffiche && (
                <button type="button" className="sp jv-reglages-i" onClick={retirer}>
                  <XIcon aria-hidden />
                  {tr("retirer")}
                </button>
              )}
            </div>
          </div>
          <p className="jv-reglages-hint text-[13.5px]">
            {tr("aideLogo", { maxMb: LOGO_MAX_BYTES / (1024 * 1024) })}
          </p>
        </div>

        <div className="jv-reglages-field">
          <Label htmlFor="edit-project-name">{tr("nom")}</Label>
          <Input
            id="edit-project-name"
            value={name}
            maxLength={PROJECT_NAME_MAX}
            onChange={(e) => setName(e.target.value)}
            required
            className={CHAMP}
          />
        </div>

        <div className="jv-reglages-field">
          <Label htmlFor="edit-project-accent">{tr("couleurDAccent")}</Label>
          <div className="flex items-center gap-2.5">
            <input
              id="edit-project-accent"
              type="color"
              value={couleur ?? "#000000"}
              onChange={(e) => setAccent(e.target.value)}
              className="jv-reglages-color"
              aria-label={tr("couleurDAccent")}
            />
            <Input
              value={accent}
              onChange={(e) => setAccent(e.target.value)}
              className={`${CHAMP} w-36 font-mono`}
              aria-label={tr("codeCouleur")}
              aria-invalid={couleur === null}
            />
          </div>
        </div>

        {slugFige ? (
          <div className="jv-reglages-field">
            <span className="text-sm font-medium text-[var(--jv-tx2)]">{tr("slug")}</span>
            <p className="jv-reglages-hint text-[13.5px]">
              {/* i18n-exempt: chemin d'URL, pas du texte */}
              <code>/admin/{project.slug}</code>{" "}
              — {tr("slugFige")}
            </p>
          </div>
        ) : (
          <div className="jv-reglages-field">
            <Label htmlFor="edit-project-slug">{tr("slug")}</Label>
            <div className="flex min-w-0 items-center gap-2">
              {/* i18n-exempt: chemin d'URL, pas du texte */}
              <span className="font-mono text-[14px] text-[var(--jv-tx3)]">/admin/</span>
              <Input
                id="edit-project-slug"
                value={slugSaisi}
                onChange={(e) => setSlugSaisi(e.target.value)}
                className={`${CHAMP} min-w-0 font-mono`}
                spellCheck={false}
                aria-invalid={slug === null}
                aria-describedby="edit-project-slug-aide"
              />
            </div>
            <p
              id="edit-project-slug-aide"
              className={
                slug === null
                  ? "text-[13.5px] leading-normal text-[var(--jv-neg)]"
                  : "jv-reglages-hint text-[13.5px]"
              }
            >
              {slug === null
                ? tr("slugInvalide")
                : slugChange
                  ? tr("slugAncienRedirige", { ancien: project.slug })
                  : tr("slugAide")}
            </p>
          </div>
        )}

        {error && (
          <p role="alert" className="jv-reglages-note r">
            {error}
          </p>
        )}

        {/* ZONE DE DANGER — séparée, et elle n'efface rien d'elle-même : elle
            ouvre une confirmation qui exige le nom du projet. */}
        <div className="jv-reglages-danger">
          <div className="min-w-0 flex-1 basis-52">
            <p className="text-[15px] font-semibold text-[var(--jv-neg)]">
              {tr("supprimerCeProjet")}
            </p>
            <p className="mt-0.5 text-[13.5px] leading-normal text-[var(--jv-tx2)]">
              {tr("aideSuppression")}
            </p>
          </div>
          <button
            type="button"
            className="sp jv-reglages-i neg"
            onClick={onDelete}
          >
            <Trash2Icon aria-hidden />
            {tr("supprimer")}
          </button>
        </div>
      </div>

      <DialogFooter className={FEN_PIED}>
        <Button type="button" variant="outline" onClick={onClose} className={BTN}>
          {tr("annuler")}
        </Button>
        <Button
          type="submit"
          disabled={submitting || couleur === null || slug === null}
          className={BTN}
        >
          {submitting && <Loader2Icon className="size-4 animate-spin" />}
          {tr("enregistrer")}
        </Button>
      </DialogFooter>
    </form>
  );
}
