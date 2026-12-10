"use client";

import { useDeferredValue, useMemo, useState } from "react";
import Link from "next/link";
import { useParams, usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ArrowLeftIcon, CopyIcon, Loader2Icon, Trash2Icon } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useProjectMutation, useProjectQuery } from "@/components/project/use-project-convex";
import { useProjectPath } from "@/components/project/ProjectProvider";
import { usePermissions } from "@/components/project/use-permissions";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import { Button } from "@/components/ui/button";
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
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useConvexError } from "@/lib/use-convex-error";
import { codeValide, lireBible } from "@/convex/scenarioBible";
import { BibleErreurs } from "@/components/scenarios/BibleErreurs";
import { ScenarioTesteur, type TestAuto } from "@/components/scenarios/ScenarioTesteur";
import { ScenarioPerformance } from "@/components/scenarios/ScenarioPerformance";
import {
  StatutScenario,
  statutAffiche,
  type Statut,
  type StatutAffiche,
} from "@/components/scenarios/StatutScenario";

const STATUTS: StatutAffiche[] = ["actif", "archive"];

/**
 * Un SCÉNARIO : sa bible (éditeur JSON, vérifiée à chaque frappe), son thème,
 * son statut, et le banc d'essai « Tester ». Le texte saisi n'est enregistré
 * que valide ; le Tester, lui, marche aussi sur une saisie pas encore
 * enregistrée.
 */
export default function ScenarioPage() {
  const params = useParams<{ id: string }>();
  const id = params.id as Id<"scenarios">;
  const tr = useTranslations("admin.scripts.ScenarioPage");
  const projectPath = useProjectPath();
  const { has, chargement } = usePermissions();
  const scenario = useProjectQuery(
    api.scenarios.getScenario,
    has("scripts.manage") ? { id } : "skip",
  );

  if (chargement || scenario === undefined) return <Skeleton className="h-96 w-full rounded-[28px]" />;
  if (scenario === null) {
    return (
      <div className="main">
        <AdminPageHeader className="jv-contenu-top"
          title={tr("retour")}
          subtitle={
            <Link href={projectPath("/scenarios")} prefetch={false} className="jv-contenu-back">
              <ArrowLeftIcon aria-hidden />
              {tr("retour")}
            </Link>
          }
        />
        <section className="card">
          <p className="jv-contenu-empty">{tr("introuvable")}</p>
        </section>
      </div>
    );
  }
  /* Après un enregistrement, le texte en base REJOINT la saisie : rien à
     remonter. Remonter à chaque version perdrait une saisie en cours au
     moindre changement de statut. */
  return <Editeur key={scenario._id} scenario={scenario} />;
}

type Scenario = {
  _id: Id<"scenarios">;
  code: string;
  titre: string;
  theme: string;
  statut: Statut;
  bible: string;
};

function Editeur({ scenario }: { scenario: Scenario }) {
  const tr = useTranslations("admin.scripts.ScenarioPage");
  const tStatut = useTranslations("admin.scripts.scenarioStatut");
  const projectPath = useProjectPath();
  const showError = useConvexError();
  const modifier = useProjectMutation(api.scenarios.modifierScenario);
  const changerStatut = useProjectMutation(api.scenarios.changerStatutScenario);
  const [texte, setTexte] = useState(scenario.bible);
  const [theme, setTheme] = useState(scenario.theme);
  const [busy, setBusy] = useState(false);
  const [duplication, setDuplication] = useState(false);
  const [suppression, setSuppression] = useState(false);
  const auto = useTestAuto();

  // La vérification suit la frappe sans la ralentir (une bible fait ~1 000 lignes).
  const texteDiffere = useDeferredValue(texte);
  const lue = useMemo(() => lireBible(texteDiffere, { ficheRequise: true }), [texteDiffere]);
  const modifie = texte !== scenario.bible || theme.trim() !== scenario.theme;

  async function enregistrer() {
    if (!lue.ok) return;
    setBusy(true);
    try {
      await modifier({
        id: scenario._id,
        ...(texte !== scenario.bible ? { bible: texte } : {}),
        ...(theme.trim() !== scenario.theme ? { theme } : {}),
      });
      toast.success(tr("enregistre"));
    } catch (e) {
      toast.error(showError(e));
    } finally {
      setBusy(false);
    }
  }

  async function statut(s: StatutAffiche) {
    try {
      await changerStatut({ id: scenario._id, statut: s });
    } catch (e) {
      toast.error(showError(e));
    }
  }

  return (
    <div className="main">
      <AdminPageHeader className="jv-contenu-top"
        title={
          <>
            {scenario.code} · {scenario.titre}
          </>
        }
        subtitle={
          <span className="jv-contenu-meta">
            <Link href={projectPath("/scenarios")} prefetch={false} className="jv-contenu-back">
              <ArrowLeftIcon aria-hidden />
              {tr("retour")}
            </Link>
            <span className="dot" aria-hidden />
            <StatutScenario statut={scenario.statut} />
          </span>
        }
        actions={
          <>
            <Select
              value={statutAffiche(scenario.statut)}
              onValueChange={(v) => v && v !== statutAffiche(scenario.statut) && void statut(v as StatutAffiche)}
            >
              <SelectTrigger
                className="h-11 w-36 rounded-full px-4 text-[14.5px] font-medium"
                aria-label={tr("statut")}
                data-testid="scenario-statut-select"
              >
                <SelectValue>{tStatut(statutAffiche(scenario.statut))}</SelectValue>
              </SelectTrigger>
              <SelectContent align="start">
                {STATUTS.map((s) => (
                  <SelectItem key={s} value={s}>
                    {tStatut(s)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <button type="button" className="dd jv-contenu-b" onClick={() => setDuplication(true)}>
              <CopyIcon className="size-[18px]" aria-hidden />
              {tr("dupliquer")}
            </button>
            <button
              type="button"
              className="dd jv-contenu-b neg"
              onClick={() => setSuppression(true)}
              data-testid="scenario-supprimer"
            >
              <Trash2Icon className="size-[18px]" aria-hidden />
              {tr("supprimer")}
            </button>
            <button
              type="button"
              className="wp pp jv-contenu-b jv-contenu-h"
              onClick={enregistrer}
              disabled={!lue.ok || !modifie || busy}
              data-testid="scenario-enregistrer"
            >
              {busy && <Loader2Icon className="size-4 animate-spin" aria-hidden />}
              {tr("enregistrer")}
            </button>
          </>
        }
      />

      <div className="row items-start">
        {/* La bible : son thème, l'éditeur JSON vérifié à chaque frappe, les erreurs. */}
        <section className="card min-w-[min(100%,420px)] flex-[1.2_1_0%]" aria-label={tr("bible")}>
          <div className="ch">
            <Label htmlFor="scenario-bible" className="cti text-[20px] leading-tight tracking-[-0.02em]">
              {tr("bible")}
            </Label>
            {modifie && (
              <div className="ca">
                <span className="st w">{tr("nonEnregistre")}</span>
              </div>
            )}
          </div>
          <div className="jv-contenu-field">
            <Label htmlFor="scenario-theme-edit" className="jv-contenu-lbl">
              {tr("theme")}
            </Label>
            <Input
              id="scenario-theme-edit"
              value={theme}
              onChange={(e) => setTheme(e.target.value)}
              placeholder={tr("themeExemple")}
              className="h-11 rounded-full px-4"
            />
          </div>
          <Textarea
            id="scenario-bible"
            value={texte}
            onChange={(e) => setTexte(e.target.value)}
            spellCheck={false}
            className="h-[60vh] min-h-80 rounded-[18px] p-4 font-mono text-xs leading-relaxed"
            data-testid="scenario-bible"
          />
          <BibleErreurs erreurs={lue.ok ? [] : lue.erreurs} />
        </section>
        {/* Performance et banc d'essai : restent à l'écran pendant qu'on fait défiler la bible. */}
        <section
          className="flex min-w-[min(100%,360px)] flex-[1_1_0%] flex-col gap-4 lg:sticky lg:top-4"
          aria-label={tr("tester")}
        >
          <ScenarioPerformance scenarioId={scenario._id} />
          <ScenarioTesteur bible={lue.ok ? lue.bible : null} auto={auto.test} onAutoFait={auto.fait} />
        </section>
      </div>

      <DuplicationDialog
        scenarioId={scenario._id}
        open={duplication}
        onOpenChange={setDuplication}
      />
      <SuppressionDialog
        scenario={scenario}
        open={suppression}
        onOpenChange={setSuppression}
      />
    </div>
  );
}

/**
 * Le test demandé par un lien de l'outil MCP `tester_scenario` :
 * `?tester=<prénom>&graine=<n>[&dates=bible][&telecharger=txt|zip]`. Une
 * fois fait, `telecharger` quitte l'adresse : recharger ne retélécharge pas.
 */
function useTestAuto(): { test: TestAuto | null; fait: () => void } {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const prenom = params.get("tester");
  const quoi = params.get("telecharger");
  // Figé à l'ouverture : retirer `telecharger` de l'adresse ne relance rien.
  const [test] = useState<TestAuto | null>(() =>
    prenom
      ? {
          prenom,
          graine: Math.max(0, Math.trunc(Number(params.get("graine") ?? 7)) || 0),
          datesBible: params.get("dates") === "bible",
          telecharger: quoi === "txt" || quoi === "zip" ? quoi : null,
        }
      : null,
  );
  return {
    test,
    fait: () => {
      if (!quoi) return;
      const reste = new URLSearchParams(params.toString());
      reste.delete("telecharger");
      router.replace(`${pathname}?${reste.toString()}`);
    },
  };
}

/**
 * Supprimer un scénario : seulement s'il n'a été donné à aucune mission — sinon
 * le serveur refuse (elles en génèrent encore leur conv) et dit d'archiver.
 */
function SuppressionDialog({
  scenario,
  open,
  onOpenChange,
}: {
  scenario: Scenario;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const tr = useTranslations("admin.scripts.ScenarioPage");
  const showError = useConvexError();
  const router = useRouter();
  const projectPath = useProjectPath();
  const supprimer = useProjectMutation(api.scenarios.supprimerScenario);
  const [busy, setBusy] = useState(false);

  async function valider() {
    setBusy(true);
    try {
      await supprimer({ id: scenario._id });
      onOpenChange(false);
      toast.success(tr("supprime"));
      router.push(projectPath("/scenarios"));
    } catch (e) {
      toast.error(showError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent data-testid="scenario-supprimer-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>{tr("supprimerTitre", { code: scenario.code })}</AlertDialogTitle>
          <AlertDialogDescription>{tr("supprimerTexte")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{tr("annuler")}</AlertDialogCancel>
          <AlertDialogAction
            onClick={(e) => {
              e.preventDefault();
              void valider();
            }}
            disabled={busy}
            variant="destructive"
          >
            {busy && <Loader2Icon className="mr-2 size-4 animate-spin" />}
            {tr("supprimer")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function DuplicationDialog({
  scenarioId,
  open,
  onOpenChange,
}: {
  scenarioId: Id<"scenarios">;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const tr = useTranslations("admin.scripts.ScenarioPage");
  const showError = useConvexError();
  const router = useRouter();
  const projectPath = useProjectPath();
  const dupliquer = useProjectMutation(api.scenarios.dupliquerScenario);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);

  async function valider() {
    setBusy(true);
    try {
      const id = await dupliquer({ id: scenarioId, code: code.trim() });
      onOpenChange(false);
      setCode("");
      toast.success(tr("duplique"));
      router.push(projectPath(`/scenarios/${id}`));
    } catch (e) {
      toast.error(showError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{tr("dupliquerTitre")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="duplication-code">{tr("nouveauCode")}</Label>
          <Input id="duplication-code" value={code} onChange={(e) => setCode(e.target.value)} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tr("annuler")}
          </Button>
          <Button onClick={valider} disabled={!codeValide(code.trim()) || busy}>
            {busy && <Loader2Icon className="mr-2 size-4 animate-spin" />}
            {tr("dupliquer")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
