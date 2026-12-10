"use client";

import { useState } from "react";
import {
  LOCALES,
  LOCALE_LABELS,
  DEFAULT_LOCALE,
  type Locale,
} from "@/i18n/locales";
import { moduleLocale } from "@/convex/guideModuleLocale";
import { useProjectQuery, useProjectMutation } from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Skeleton } from "@/components/ui/skeleton";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  GuideModuleEditDialog,
  type GuideModuleDraft,
} from "./GuideModuleEditDialog";
import {
  BookOpenIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  Loader2Icon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { useConvexError } from "@/lib/use-convex-error";

/**
 * Section admin « Comment ça marche » — CRUD + réordonnancement des modules
 * markdown du projet (scopé projet côté serveur). Liste verticale dense :
 * monter/descendre (échange d'order), badge statut, éditer, supprimer (avec
 * AlertDialog). Tri serveur par order (listModulesForAdmin).
 *
 * UN BLOC PAR LANGUE, les deux jeux visibles en même temps. Grouper plutôt que
 * filtrer est le point : le seul moyen de voir d'un coup d'œil ce qui manque en
 * anglais, c'est d'avoir les deux colonnes sous les yeux. Chaque bloc a son
 * bouton de création (langue pré-réglée) et ses propres flèches — les bornes
 * haut/bas sont celles DU JEU, cohérentes avec le réordonnancement serveur, qui
 * n'échange qu'entre pairs de même langue.
 */
export function GuideModulesManager() {
  const showError = useConvexError();
  const tr = useTranslations("admin.library.GuideModulesManager");
  const modules = useProjectQuery(api.guideModules.listModulesForAdmin, {});
  const moveModule = useProjectMutation(api.guideModules.moveModule);
  const deleteModule = useProjectMutation(api.guideModules.deleteModule);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogMode, setDialogMode] = useState<"create" | "edit">("create");
  const [editing, setEditing] = useState<GuideModuleDraft | null>(null);
  const [createLocale, setCreateLocale] = useState<Locale>(DEFAULT_LOCALE);
  const [dialogKey, setDialogKey] = useState(0);

  const [deleteTarget, setDeleteTarget] = useState<{
    id: Id<"guideModules">;
    title: string;
  } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [movingId, setMovingId] = useState<Id<"guideModules"> | null>(null);

  function openCreate(locale: Locale = DEFAULT_LOCALE) {
    setDialogMode("create");
    setEditing(null);
    setCreateLocale(locale);
    setDialogKey((k) => k + 1);
    setDialogOpen(true);
  }

  function openEdit(m: GuideModuleDraft) {
    setDialogMode("edit");
    setEditing(m);
    setDialogKey((k) => k + 1);
    setDialogOpen(true);
  }

  async function handleMove(
    id: Id<"guideModules">,
    direction: "up" | "down",
  ) {
    setMovingId(id);
    try {
      await moveModule({ id, direction });
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    } finally {
      setMovingId(null);
    }
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deleteModule({ id: deleteTarget.id });
      toast.success(tr("moduleSupprime"));
      setDeleteTarget(null);
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="main">
      <AdminPageHeader className="jv-contenu-top" title={tr("commentCaMarche")} subtitle={<span className="jv-contenu-st">{tr("lesModulesDeFormationAffiches")}</span>} />

      {modules === undefined ? (
        <div className="row">
          {Array.from({ length: 2 }).map((_, i) => (
            <Skeleton key={i} className="h-80 min-w-[min(100%,420px)] flex-[1_1_0%] rounded-[28px]" />
          ))}
        </div>
      ) : modules.length === 0 ? (
        <section className="card">
          <div className="jv-contenu-empty">
            <span className="ic">
              <BookOpenIcon className="size-6" aria-hidden />
            </span>
            <b>{tr("aucunModule")}</b>
            <p className="max-w-md">{tr("creeTonPremierModulePour")}</p>
            <button type="button" className="wp pp jv-contenu-b jv-contenu-h mt-2" onClick={() => openCreate()}>
              <PlusIcon className="size-[18px]" aria-hidden />
              {tr("nouveauModule")}
            </button>
          </div>
        </section>
      ) : (
        // UNE CARTE PAR LANGUE, deux par rangée : ce qui manque dans une langue
        // se voit à côté de ce qu'a l'autre.
        <div className="row items-start">
          {LOCALES.map((loc) => {
            // Le JEU de cette langue, dans l'ordre servi au lecteur. Les bornes
            // des flèches sont celles du jeu, pas du projet : elles reflètent
            // exactement ce que fait `moveModule` côté serveur.
            const set = modules.filter((m) => moduleLocale(m) === loc);
            const label = LOCALE_LABELS[loc];
            return (
              <section key={loc} className="card min-w-[min(100%,420px)] flex-[1_1_calc(50%-8px)]">
                <div className="ch">
                  <h2 className="cti">{tr("guide", { label: label })}</h2>
                  <span className="gp m-0">
                    {set.length === 0 ? tr("aucunModule2") : tr("module", { count: set.length })}
                  </span>
                  <div className="ca">
                    <button
                      type="button"
                      className="ol jv-contenu-b"
                      aria-label={tr("nouveauModuleGuide", { label: label })}
                      onClick={() => openCreate(loc)}
                    >
                      <PlusIcon className="size-4" aria-hidden />
                      {tr("nouveauModule")}
                    </button>
                  </div>
                </div>

                {set.length === 0 ? (
                  <p className="jv-contenu-dash">
                    {loc === DEFAULT_LOCALE
                      ? tr("aucunModuleDansCetteLangue")
                      : tr("aucunModuleDansCetteLangue2", { label: label })}
                  </p>
                ) : (
                  <ul className="jv-contenu-rows">
                    {set.map((m, idx) => (
                      <li key={m._id} className="jv-contenu-row flex-wrap gap-3 sm:flex-nowrap">
                        <span className="flex shrink-0 flex-col">
                          <button
                            type="button"
                            className="jv-contenu-ib h-6"
                            aria-label={tr("monter", { title: m.title })}
                            disabled={idx === 0 || movingId !== null}
                            onClick={() => handleMove(m._id, "up")}
                          >
                            <ChevronUpIcon aria-hidden />
                          </button>
                          <button
                            type="button"
                            className="jv-contenu-ib h-6"
                            aria-label={tr("descendre", { title: m.title })}
                            disabled={idx === set.length - 1 || movingId !== null}
                            onClick={() => handleMove(m._id, "down")}
                          >
                            <ChevronDownIcon aria-hidden />
                          </button>
                        </span>
                        <span className="jv-contenu-code sm shrink-0" aria-hidden>
                          {idx + 1}
                        </span>
                        <p className="n min-w-0 flex-1 basis-[calc(100%-96px)] whitespace-normal sm:basis-0">{m.title}</p>
                        {/* Sur téléphone, l'état et les actions passent sous le titre, calés à droite. */}
                        <span className="ml-auto flex shrink-0 items-center gap-3">
                          {m.slot === "warmup" && <span className="tg a shrink-0">{tr("guideWarmup")}</span>}
                          <span className={m.status === "published" ? "st ok shrink-0" : "st n shrink-0"}>
                            <i aria-hidden />
                            {m.status === "published" ? tr("publie") : tr("brouillon")}
                          </span>
                          <span className="flex shrink-0 gap-1">
                            <button
                              type="button"
                              className="jv-contenu-ib"
                              aria-label={tr("modifier", { title: m.title })}
                              onClick={() =>
                                openEdit({
                                  _id: m._id,
                                  title: m.title,
                                  contentMarkdown: m.contentMarkdown,
                                  status: m.status,
                                  locale: m.locale,
                                  slot: m.slot,
                                })
                              }
                            >
                              <PencilIcon aria-hidden />
                            </button>
                            <button
                              type="button"
                              className="jv-contenu-ib neg"
                              aria-label={tr("supprimer3", { title: m.title })}
                              onClick={() => setDeleteTarget({ id: m._id, title: m.title })}
                            >
                              <Trash2Icon aria-hidden />
                            </button>
                          </span>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
      )}

      <GuideModuleEditDialog
        key={dialogKey}
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        mode={dialogMode}
        initialModule={editing}
        initialLocale={createLocale}
      />

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(o) => {
          if (!o) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {tr("supprimer", { title: deleteTarget?.title ?? "" })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {tr("actionIrreversibleLeModuleSera")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>{tr("annuler")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={handleDelete}
              disabled={deleting}
            >
              {deleting && <Loader2Icon className="mr-2 size-4 animate-spin" />}
              {tr("supprimer2")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
