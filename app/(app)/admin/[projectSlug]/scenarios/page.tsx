"use client";

import { useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ClapperboardIcon, FileUpIcon, Loader2Icon, MessageCircleHeartIcon, PlusIcon } from "lucide-react";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  useProjectMutation,
  useProjectQuery,
  useProjectQueryEnVeille,
} from "@/components/project/use-project-convex";
import { useProjectPath } from "@/components/project/ProjectProvider";
import { usePermissions } from "@/components/project/use-permissions";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useConvexError } from "@/lib/use-convex-error";
import { codeValide, lireBible, type ErreurBible } from "@/convex/scenarioBible";
import modele from "@/convex/scenarioModele.json";
import { BibleErreurs } from "@/components/scenarios/BibleErreurs";
import { StatutScenario, useTypeScenario } from "@/components/scenarios/StatutScenario";
import { VerdictScenario } from "@/components/scenarios/VerdictScenario";
import { formatNumber } from "@/lib/format";
import { useIntlLocale } from "@/lib/use-intl-locale";

type Creation = { mode: "nouveau" } | { mode: "import"; texte: string; nom: string };

/** Une médiane de vues s'affiche entière (la moyenne des deux du milieu peut tomber sur ,5). */
const arrondi = (x: number | null) => (x === null ? null : Math.round(x));

/**
 * SCÉNARIOS — les bibles des fausses conversations WhatsApp (BLUSH), rangées par
 * THÈME : la famille de campagne qu'elles servent (« La dispute »…), pour
 * qu'une campagne ne tire que des convs de son style.
 */
export default function ScenariosPage() {
  const tr = useTranslations("admin.scripts.ScenariosPage");
  const typeLabel = useTypeScenario();
  const projectPath = useProjectPath();
  const { has, chargement, skipUnless } = usePermissions();
  const loc = useIntlLocale();
  const scenarios = useProjectQuery(
    api.scenarios.listScenarios,
    has("scripts.manage") ? {} : "skip",
  );
  // PERFORMANCE à J+7, toutes campagnes confondues — bloc analytics : sans lui,
  // la liste reste là, sans les chiffres.
  const perf = useProjectQueryEnVeille(api.scenarioAnalytics.perfParScenario, skipUnless("content.analytics", {}));
  const perfParId = useMemo(
    () => new Map((perf?.scenarios ?? []).map((p) => [p.scenarioId as string, p])),
    [perf],
  );
  const [creation, setCreation] = useState<Creation | null>(null);
  const fichier = useRef<HTMLInputElement>(null);

  const parTheme = useMemo(() => {
    const groupes = new Map<string, NonNullable<typeof scenarios>>();
    for (const s of scenarios ?? []) {
      const k = s.theme.trim();
      groupes.set(k, [...(groupes.get(k) ?? []), s]);
    }
    return [...groupes.entries()].sort(([a], [b]) =>
      a === "" ? 1 : b === "" ? -1 : a.localeCompare(b, "fr"),
    );
  }, [scenarios]);
  const themes = useMemo(() => parTheme.map(([t]) => t).filter(Boolean), [parTheme]);

  if (chargement) return <Skeleton className="h-96 w-full rounded-[28px]" />;
  if (!has("scripts.manage")) {
    return (
      <div className="main">
        <AdminPageHeader className="jv-contenu-top" title={tr("titre")} />
        <section className="card">
          <p className="jv-contenu-empty">{tr("accesRefuse")}</p>
        </section>
      </div>
    );
  }

  return (
    <div className="main">
      <AdminPageHeader className="jv-contenu-top"
        title={tr("titre")}
        subtitle={<span className="jv-contenu-st">{tr("sousTitre")}</span>}
        actions={
          <>
            <Link
              href={projectPath("/scenarios/tournage")}
              prefetch={false}
              className="dd jv-contenu-b"
              data-testid="scenarios-tournage"
            >
              <ClapperboardIcon className="size-[18px]" aria-hidden />
              {tr("tournage")}
            </Link>
            <button type="button" className="dd jv-contenu-b" onClick={() => fichier.current?.click()}>
              <FileUpIcon className="size-[18px]" aria-hidden />
              {tr("importer")}
            </button>
            <input
              ref={fichier}
              type="file"
              accept=".json,application/json"
              className="hidden"
              data-testid="scenario-import-input"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) setCreation({ mode: "import", texte: await f.text(), nom: f.name });
              }}
            />
            <button
              type="button"
              className="wp pp jv-contenu-b jv-contenu-h"
              onClick={() => setCreation({ mode: "nouveau" })}
            >
              <PlusIcon className="size-[18px]" aria-hidden />
              {tr("nouveau")}
            </button>
          </>
        }
      />

      {scenarios === undefined ? (
        <Skeleton className="h-64 w-full rounded-[28px]" />
      ) : scenarios.length === 0 ? (
        <section className="card">
          <div className="jv-contenu-empty">
            <span className="ic">
              <MessageCircleHeartIcon className="size-6" aria-hidden />
            </span>
            <p className="max-w-md">{tr("aucun")}</p>
          </div>
        </section>
      ) : (
        parTheme.map(([theme, liste]) => (
          // Un thème = une carte : son nom en titre, le nombre de scénarios à côté.
          <section key={theme || "—"} className="card" data-testid="scenario-theme">
            <div className="ch">
              <h2 className="cti">{theme || tr("sansTheme")}</h2>
              <span className="gp m-0">{liste.length}</span>
            </div>
            <div className="jv-contenu-rows">
              {liste.map((s) => {
                const p = perfParId.get(s._id);
                return (
                  <Link
                    key={s._id}
                    href={projectPath(`/scenarios/${s._id}`)}
                    prefetch={false}
                    className="jv-contenu-row"
                    data-testid="scenario-row"
                  >
                    <span className="jv-contenu-code">{s.code}</span>
                    <span className="flex min-w-0 flex-1 flex-col gap-[3px]">
                      <span className="n">{s.titre}</span>
                      <span className="s">{typeLabel(s.type)}</span>
                    </span>
                    {perf && (
                      <span className="m jv-contenu-hide-sm w-44 shrink-0 text-right" data-testid="scenario-perf">
                        {p
                          ? tr("perf", {
                              posts: p.posts,
                              vues: formatNumber(arrondi(p.vuesMediane), loc),
                            })
                          : tr("perfAucune")}
                      </span>
                    )}
                    {perf && p && <VerdictScenario verdict={p.verdict} />}
                    <span className="flex w-[84px] shrink-0 justify-end">
                      <StatutScenario statut={s.statut} />
                    </span>
                  </Link>
                );
              })}
            </div>
          </section>
        ))
      )}

      <CreationDialog creation={creation} themes={themes} onClose={() => setCreation(null)} />
    </div>
  );
}

/**
 * Créer : un code et un thème, puis la bible — le modèle à compléter, ou le
 * fichier importé, vérifié AVANT l'envoi (les erreurs s'affichent ici).
 */
function CreationDialog({
  creation,
  themes,
  onClose,
}: {
  creation: Creation | null;
  themes: string[];
  onClose: () => void;
}) {
  const tr = useTranslations("admin.scripts.ScenariosPage");
  const showError = useConvexError();
  const router = useRouter();
  const projectPath = useProjectPath();
  const creer = useProjectMutation(api.scenarios.creerScenario);
  const [code, setCode] = useState("");
  const [theme, setTheme] = useState("");
  const [busy, setBusy] = useState(false);
  const listeThemes = useId();

  const lue = creation?.mode === "import" ? lireBible(creation.texte, { ficheRequise: true }) : null;
  const erreurs: ErreurBible[] | null = lue ? (lue.ok ? [] : lue.erreurs) : null;
  const pret = creation?.mode === "import" ? lue?.ok === true : codeValide(code.trim());

  async function valider() {
    if (!creation || !pret) return;
    setBusy(true);
    try {
      const bible =
        creation.mode === "import"
          ? creation.texte
          : `${JSON.stringify({ ...modele, id: code.trim() }, null, 2)}\n`;
      const id: Id<"scenarios"> = await creer({ bible, theme });
      toast.success(tr("cree"));
      onClose();
      setCode("");
      setTheme("");
      router.push(projectPath(`/scenarios/${id}`));
    } catch (e) {
      toast.error(showError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={creation !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{creation?.mode === "import" ? tr("importerTitre") : tr("nouveauTitre")}</DialogTitle>
          <DialogDescription>
            {creation?.mode === "import" ? creation.nom : tr("nouveauAide")}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          {creation?.mode === "nouveau" && (
            <div className="space-y-1.5">
              <Label htmlFor="scenario-code">{tr("code")}</Label>
              <Input
                id="scenario-code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder={tr("codeExemple")}
                aria-invalid={code.length > 0 && !codeValide(code.trim())}
              />
              <p className="text-[13px] leading-snug text-[var(--jv-tx3)]">{tr("codeAide")}</p>
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="scenario-theme">{tr("theme")}</Label>
            <Input
              id="scenario-theme"
              value={theme}
              onChange={(e) => setTheme(e.target.value)}
              list={listeThemes}
              placeholder={tr("themeExemple")}
            />
            <datalist id={listeThemes}>
              {themes.map((t) => (
                <option key={t} value={t} />
              ))}
            </datalist>
            <p className="text-[13px] leading-snug text-[var(--jv-tx3)]">{tr("themeAide")}</p>
          </div>
          {creation?.mode === "import" && <BibleErreurs erreurs={erreurs} />}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {tr("annuler")}
          </Button>
          <Button onClick={valider} disabled={!pret || busy}>
            {busy && <Loader2Icon className="mr-2 size-4 animate-spin" />}
            {tr("creer")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
