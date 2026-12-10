"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { useProjectQuery, useProjectMutation } from "@/components/project/use-project-convex";
import { useProjectPath } from "@/components/project/ProjectProvider";
import { api } from "@/convex/_generated/api";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Loader2Icon, SearchIcon, UsersIcon } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { useConvexError } from "@/lib/use-convex-error";
import { WarmupKeywordsEditor } from "./WarmupKeywordsEditor";

/**
 * MOTS-CLÉS DU WARMUP — la liste du projet (décision du 2026-12-10). Le
 * créateur la voit dès qu'il déclare son compte, sur toutes les plateformes.
 * Les comptes qui ont leurs propres mots-clés les gardent : l'écran le dit et
 * les nomme, pour qu'on ne croie pas qu'ils suivront la liste.
 */
export function WarmupKeywordsCard() {
  const showError = useConvexError();
  const tr = useTranslations("admin.accounts.WarmupKeywords");
  const projectPath = useProjectPath();
  const data = useProjectQuery(api.projects.getWarmupKeywords, {});
  const save = useProjectMutation(api.projects.setWarmupKeywords);
  const [draft, setDraft] = useState<string[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [voir, setVoir] = useState(false);
  const titreId = useId();

  if (data === undefined) return <Skeleton className="h-48 w-full" />;

  const keywords = draft ?? data.keywords;
  const propres = data.comptesPropres;

  async function handleSave() {
    setSaving(true);
    try {
      await save({ keywords });
      setDraft(null);
      toast.success(tr("listeEnregistree"));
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
          <SearchIcon className="size-4" />
        </span>
        <div className="space-y-1">
          <h2 id={titreId} className="text-sm font-semibold text-[var(--jv-tx)]">
            {tr("titreProjet")}
          </h2>
          <p className="text-xs text-[var(--jv-tx2)]">{tr("aideProjet")}</p>
        </div>
      </div>

      <WarmupKeywordsEditor keywords={keywords} onChange={setDraft} />

      {propres.length > 0 && (
        <div className="rounded-[14px] bg-[var(--jv-ctl)] px-3 py-2.5 text-xs text-[var(--jv-tx2)] ring-1 ring-inset ring-[var(--jv-ctl-bd)]">
          <div className="flex items-center gap-2">
            <UsersIcon className="size-4 shrink-0 text-[var(--jv-tx3)]" aria-hidden />
            <span className="flex-1">
              <strong className="font-semibold text-[var(--jv-tx)]">
                {tr("comptesPropresNombre", { count: propres.length })}
              </strong>{" "}
              {tr("comptesPropresSuite", { count: propres.length })}
            </span>
            <button
              type="button"
              className="shrink-0 font-semibold text-[var(--jv-tx)] underline-offset-2 hover:underline"
              aria-expanded={voir}
              onClick={() => setVoir((v) => !v)}
            >
              {voir ? tr("masquer") : tr("voir")}
            </button>
          </div>
          {voir && (
            <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 pl-6">
              {propres.map((c) => (
                <li key={c._id}>
                  <Link
                    href={projectPath(`/comptes/${c._id}`)}
                    prefetch={false}
                    className="font-medium text-[var(--jv-tx)] underline-offset-2 hover:underline"
                  >
                    {c.handle}
                  </Link>{" "}
                  <span className="text-[var(--jv-tx3)]">{c.plateforme}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="flex justify-end">
        <Button onClick={handleSave} disabled={saving || draft === null}>
          {saving && <Loader2Icon className="mr-2 size-4 animate-spin" />}
          {tr("enregistrer")}
        </Button>
      </div>
    </section>
  );
}
