"use client";

import { useState } from "react";
import { useProjectMutation } from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  CheckCircle2Icon,
  ClockIcon,
  Loader2Icon,
  TextQuoteIcon,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import type { Compte } from "@/components/comptes/CompteDialog";
import { bioStateLabel } from "@/lib/account-bio";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useConvexError } from "@/lib/use-convex-error";

const dtf = (locale: string) =>
  new Intl.DateTimeFormat(locale, {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });

/**
 * Admin — section « Bio à mettre » d'une fiche compte (compte lié à un créateur).
 * L'admin saisit la bio que le créateur doit recopier ; toute modification
 * repasse le compte en « à appliquer » (garanti serveur). L'état d'application
 * par le créateur est affiché ici (Appliquée + date / En attente).
 */
export function AccountBioSection({ compte }: { compte: Compte }) {
  const showError = useConvexError();
  const tr = useTranslations("admin.accounts.AccountBioSection");
  const tState = useTranslations("admin.accounts.bioState");
  const loc = useIntlLocale();
  const setBio = useProjectMutation(api.comptes.setAccountBio);
  const [draft, setDraft] = useState(compte.bioToApply ?? "");
  const [saving, setSaving] = useState(false);

  const state = bioStateLabel(compte);
  const dirty = draft !== (compte.bioToApply ?? "");

  async function handleSave() {
    setSaving(true);
    try {
      await setBio({ id: compte._id, bio: draft });
      toast.success(tr("bioEnregistree"));
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="card">
      <div className="ch">
        <h2 className="cti">
          <TextQuoteIcon className="i" aria-hidden />
          {tr("bioAMettre")}
        </h2>
        {state.tone !== "none" && (
          <div className="ca">
            <span
              data-testid="admin-bio-status"
              className={cn("st", state.tone === "applied" ? "ok" : "w")}
            >
              {state.tone === "applied" ? (
                <CheckCircle2Icon className="size-3.5" aria-hidden />
              ) : (
                <ClockIcon className="size-3.5" aria-hidden />
              )}
              {state.tone === "applied"
                ? compte.bioAppliedAt
                  ? tr("appliqueeLe", { value: dtf(loc).format(compte.bioAppliedAt) })
                  : tr("appliquee")
                : tr("enAttenteDApplication")}
            </span>
          </div>
        )}
      </div>
      <div className="jv-createurs-f">
        <Label htmlFor="account-bio">
          {tr("texteDeBioARecopier")}
        </Label>
        <Textarea
          id="account-bio"
          data-testid="admin-bio-textarea"
          rows={4}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={tr("bioAAfficherSurLe")}
        />
        <p className="jv-createurs-help">
          {tr("touteModificationRenotifieLeCreateur")}
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-[14px] text-[var(--jv-tx3)]">
          {compte.bioUpdatedAt
            ? tr("modifieeLe", { value: dtf(loc).format(compte.bioUpdatedAt) })
            : tr("aucuneBioDefiniePourL")}
        </span>
        <button
          type="button"
          className="wp pp jv-createurs-h44"
          onClick={handleSave}
          disabled={saving || !dirty}
        >
          {saving && <Loader2Icon className="animate-spin" aria-hidden />}
          {tr("enregistrerLaBio")}
        </button>
      </div>
    </section>
  );
}
