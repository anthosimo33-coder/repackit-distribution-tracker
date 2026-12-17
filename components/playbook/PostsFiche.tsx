"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ArrowUpRightIcon, Loader2Icon, PlusIcon, XIcon } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useProjectMutation } from "@/components/project/use-project-convex";
import { Input } from "@/components/ui/input";
import { useConvexError } from "@/lib/use-convex-error";
import { formatDate, formatNumber } from "@/lib/format";
import { useIntlLocale } from "@/lib/use-intl-locale";
import type { FunctionReturnType } from "convex/server";
import { PlatformLabel } from "@/components/PlatformLogo";

type PostDeFiche = NonNullable<FunctionReturnType<typeof api.playbook.getFiche>>["posts"][number];

/**
 * Les POSTS qui prouvent la fiche, relus à chaque ouverture (vues, likes et
 * saves du dernier relevé). On en ajoute un en collant son lien : le serveur
 * retrouve la publication du projet, et une même vidéo publiée sur deux comptes
 * n'entre qu'une fois.
 */
export function PostsFiche({ ficheId, posts }: { ficheId: Id<"playbookFiches">; posts: PostDeFiche[] }) {
  const tr = useTranslations("admin.scripts.PlaybookPosts");
  const showError = useConvexError();
  const loc = useIntlLocale();
  const ajouter = useProjectMutation(api.playbook.ajouterPostFiche);
  const retirer = useProjectMutation(api.playbook.retirerPostFiche);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);

  async function valider() {
    if (url.trim() === "") return;
    setBusy(true);
    try {
      await ajouter({ id: ficheId, url });
      setUrl("");
      toast.success(tr("ajoute"));
    } catch (e) {
      toast.error(showError(e));
    } finally {
      setBusy(false);
    }
  }

  async function enlever(publicationId: Id<"publications">) {
    try {
      await retirer({ id: ficheId, publicationId });
    } catch (e) {
      toast.error(showError(e));
    }
  }

  return (
    <section className="card">
      <div className="ch">
        <h2 className="cti">{tr("titre")}</h2>
        {posts.length > 0 && <span className="gp m-0">{posts.length}</span>}
      </div>
      <p className="jv-contenu-aide">{tr("aide")}</p>
      <div className="flex gap-2">
        <Input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void valider()}
          placeholder={tr("lienExemple")}
          aria-label={tr("lien")}
          className="h-11 min-w-0 flex-1 rounded-full px-4"
          data-testid="playbook-post-url"
        />
        <button
          type="button"
          className="wp pp jv-contenu-b jv-contenu-h px-5"
          onClick={valider}
          disabled={busy || url.trim() === ""}
          data-testid="playbook-post-ajouter"
        >
          {busy ? <Loader2Icon className="size-4 animate-spin" aria-hidden /> : <PlusIcon className="size-4" aria-hidden />}
          {tr("ajouter")}
        </button>
      </div>
      {posts.length === 0 ? (
        <p className="jv-contenu-dash">{tr("aucun")}</p>
      ) : (
        <ul className="lst -my-1" data-testid="playbook-posts">
          {posts.map((p) => (
            <li key={p.publicationId} className="tx items-start py-2.5" data-testid="playbook-post">
              <div className="txm">
                <div className="flex min-w-0 items-center gap-2">
                  <PlatformLabel
                    plateforme={p.plateforme}
                    className="tg shrink-0 bg-[var(--jv-ctl)] font-medium text-[var(--jv-tx2)]"
                  />
                  <span className="n">{p.compte}</span>
                  <span className="shrink-0 text-[13px] text-[var(--jv-tx3)]">{formatDate(p.datePubli, loc)}</span>
                </div>
                <p className="s block truncate">{p.campagne ?? tr("sansCampagne")}</p>
                <p className="text-[14px] font-semibold" data-testid="playbook-post-chiffres">
                  {p.vues === null
                    ? tr("nonReleve")
                    : [
                        tr("vues", { n: formatNumber(p.vues, loc) }),
                        ...(p.likes !== null ? [tr("likes", { n: formatNumber(p.likes, loc) })] : []),
                        ...(p.saves !== null ? [tr("saves", { n: formatNumber(p.saves, loc) })] : []),
                      ].join(" · ")}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {p.url && (
                  <a
                    href={p.url}
                    target="_blank"
                    rel="noreferrer"
                    className="jv-contenu-ib"
                    aria-label={tr("ouvrir")}
                  >
                    <ArrowUpRightIcon aria-hidden />
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => void enlever(p.publicationId)}
                  className="jv-contenu-ib neg"
                  aria-label={tr("retirer")}
                  data-testid="playbook-post-retirer"
                >
                  <XIcon aria-hidden />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
