"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import { Loader2Icon } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { projectPath } from "@/lib/project-path";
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

const DEFAULT_ACCENT = "#FF5200";
const DEFAULT_PAYOUT_DAY = 5;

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

/** Slugifie un nom : minuscules, alphanumérique + tirets, sans tirets aux bords. */
function slugify(name: string): string {
  // NFD puis suppression des diacritiques combinants (U+0300–U+036F) par
  // codepoint (évite un range de combining marks en littéral regex), puis
  // réduction à [a-z0-9-].
  const stripped = name
    .normalize("NFD")
    .toLowerCase()
    .split("")
    .filter((ch) => {
      const c = ch.codePointAt(0) ?? 0;
      return c < 0x300 || c > 0x36f;
    })
    .join("");
  return stripped.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

/**
 * P3 — modal de création d'un projet vierge (superadmin uniquement, la garde
 * réelle est côté Convex via superadminMutation). Nom + slug (auto-dérivé,
 * éditable) + couleur d'accent (#FF5200 par défaut) + jour de paie (5 par
 * défaut). Au succès : bascule sur le nouveau projet (/admin/<slug>/dashboard).
 */
export function CreateProjectDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const tr = useTranslations("admin.common.CreateProjectDialog");
  const router = useRouter();
  const createProject = useMutation(api.projects.createProject);

  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [accentColor, setAccentColor] = useState(DEFAULT_ACCENT);
  const [payoutDay, setPayoutDay] = useState(String(DEFAULT_PAYOUT_DAY));
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const effectiveSlug = slugTouched ? slug : slugify(name);

  function handleNameChange(value: string) {
    setName(value);
    if (!slugTouched) setSlug(slugify(value));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const result = await createProject({
        name: name.trim(),
        slug: effectiveSlug,
        accentColor,
        payoutDay: Number(payoutDay),
      });
      toast.success(tr("projetCree", { value: name.trim() }));
      onOpenChange(false);
      router.push(projectPath(result.slug, "/dashboard"));
    } catch (err) {
      setError(
        err instanceof ConvexError && typeof err.data === "string"
          ? err.data
          : tr("creationDuProjetImpossible"),
      );
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={FEN}>
        <form onSubmit={handleSubmit} className="flex min-w-0 flex-col gap-[18px]">
          <DialogHeader>
            <DialogTitle className={FEN_TITRE}>{tr("creerUnProjet")}</DialogTitle>
            <DialogDescription className={FEN_DESC}>
              {tr("unNouvelEspaceDeDistribution")}
            </DialogDescription>
          </DialogHeader>

          <div className="jv-reglages-form">
            <div className="jv-reglages-field">
              <Label htmlFor="project-name">{tr("nom")}</Label>
              <Input
                id="project-name"
                value={name}
                onChange={(e) => handleNameChange(e.target.value)}
                placeholder={tr("monProjet")}
                required
                autoFocus
                className={CHAMP}
              />
            </div>

            <div className="jv-reglages-field">
              <Label htmlFor="project-slug">{tr("slug")}</Label>
              <Input
                id="project-slug"
                value={effectiveSlug}
                onChange={(e) => {
                  setSlugTouched(true);
                  setSlug(e.target.value);
                }}
                placeholder={tr("slugPlaceholder")}
                required
                className={CHAMP}
              />
              <p className="jv-reglages-hint text-[13.5px]">
                {tr("urlDuProjet")}{" "}
                {/* i18n-exempt: chemin d'URL, pas du texte */}
                <code>/admin/{effectiveSlug || "…"}</code>
              </p>
            </div>

            <div className="jv-reglages-g2">
              <div className="jv-reglages-field">
                <Label htmlFor="project-accent">{tr("couleurDAccent")}</Label>
                <div className="flex items-center gap-2.5">
                  <input
                    id="project-accent"
                    type="color"
                    value={accentColor}
                    onChange={(e) => setAccentColor(e.target.value)}
                    className="jv-reglages-color"
                    aria-label={tr("couleurDAccent")}
                  />
                  <Input
                    value={accentColor}
                    onChange={(e) => setAccentColor(e.target.value)}
                    className={`${CHAMP} min-w-0 flex-1 font-mono`}
                  />
                </div>
              </div>

              <div className="jv-reglages-field">
                <Label htmlFor="project-payout">{tr("jourDePaie")}</Label>
                <Input
                  id="project-payout"
                  type="number"
                  min={1}
                  max={28}
                  value={payoutDay}
                  onChange={(e) => setPayoutDay(e.target.value)}
                  className={`${CHAMP} tabular-nums`}
                  required
                />
              </div>
            </div>

            {error && (
              <p role="alert" className="jv-reglages-note r">
                {error}
              </p>
            )}
          </div>

          <DialogFooter className={FEN_PIED}>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              className={BTN}
            >
              {tr("annuler")}
            </Button>
            <Button type="submit" disabled={submitting} className={BTN}>
              {submitting && <Loader2Icon className="size-4 animate-spin" />}
              {tr("creerLeProjet")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
