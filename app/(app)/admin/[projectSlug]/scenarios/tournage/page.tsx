"use client";

import { useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { strToU8, zipSync } from "fflate";
import { ArrowLeftIcon, CheckCircle2Icon, ChevronDownIcon, ClapperboardIcon, DownloadIcon, Loader2Icon } from "lucide-react";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useProjectAction, useProjectMutation, useProjectQuery } from "@/components/project/use-project-convex";
import { useProjectPath } from "@/components/project/ProjectProvider";
import { usePermissions } from "@/components/project/use-permissions";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useConvexError } from "@/lib/use-convex-error";
import { enregistrer } from "@/components/scenarios/telechargement";
import { cn } from "@/lib/utils";

type Donnees = NonNullable<ReturnType<typeof useTournages>>;
type Createatrice = Donnees["createatrices"][number];
type Scenario = Donnees["scenarios"][number];
type Tournage = Createatrice["tournages"][number];

/** Au-delà, les cartes s'ouvrent une à une : la liste reste légère. */
const OUVERTES_JUSQUA = 6;

function useTournages(actif: boolean) {
  return useProjectQuery(api.scenarioTournage.tournagesDuProjet, actif ? {} : "skip");
}

/** Le nom du fichier pour l'équipe : « Kelly · A1 · Le mdr de 5h52.txt » (la créatrice, elle, reçoit le nom WhatsApp). */
const nomEquipe = (prenom: string, s: Scenario) => `${prenom} · ${s.code} · ${s.titre}.txt`.replace(/[/\\:]/g, "-");

async function texteDe(url: string | null): Promise<string> {
  if (!url) throw new Error("fichier absent"); // i18n-exempt: erreur interne, jamais affichée (toast générique)
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.text();
}

/**
 * MODE TOURNAGE BLUSH — pour chaque créatrice et chaque histoire : le fichier
 * FIGÉ à importer dans BLUSH, puis le lien de tournage à coller. La mission de la
 * créatrice sert ce fichier et ce lien, et rien tant que le lien manque (cf
 * convex/scenarioTournage).
 */
export default function TournagePage() {
  const tr = useTranslations("admin.scripts.TournagePage");
  const projectPath = useProjectPath();
  const { has, chargement } = usePermissions();
  const donnees = useTournages(has("scripts.manage"));

  if (chargement) return <Skeleton className="h-96 w-full rounded-[28px]" />;
  const retour = (
    <Link href={projectPath("/scenarios")} prefetch={false} className="jv-contenu-back">
      <ArrowLeftIcon aria-hidden />
      {tr("retour")}
    </Link>
  );
  if (!has("scripts.manage")) {
    return (
      <div className="main">
        <AdminPageHeader className="jv-contenu-top" title={tr("titre")} subtitle={retour} />
        <section className="card">
          <p className="jv-contenu-empty">{tr("accesRefuse")}</p>
        </section>
      </div>
    );
  }

  return (
    <div className="main">
      <AdminPageHeader className="jv-contenu-top" title={tr("titre")} subtitle={retour} />
      {/* Ce que fait l'écran, puis la marche à suivre : une carte, deux colonnes. */}
      <section className="card">
        <div className="row items-start gap-x-10 gap-y-5">
          <div className="flex min-w-[min(100%,300px)] flex-[1_1_0%] items-start gap-4">
            <span className="mic shrink-0 bg-[var(--jv-sel-bg)] text-[var(--jv-sel-tx)]">
              <ClapperboardIcon className="size-[22px]" aria-hidden />
            </span>
            <p className="mut pt-1 text-[15px] leading-relaxed">{tr("sousTitre")}</p>
          </div>
          <ol className="jv-contenu-steps min-w-[min(100%,340px)] flex-[1.2_1_0%]">
            {donnees?.apiBlush ? (
              <>
                <li>{tr("etapeAuto1")}</li>
                <li>{tr("etapeAuto2")}</li>
              </>
            ) : (
              <>
                <li>{tr("etape1")}</li>
                <li>{tr("etape2")}</li>
                <li>{tr("etape3")}</li>
              </>
            )}
          </ol>
        </div>
      </section>

      {donnees === undefined ? (
        <Skeleton className="h-64 w-full rounded-[28px]" />
      ) : donnees.createatrices.length === 0 || donnees.scenarios.length === 0 ? (
        <section className="card">
          <p className="jv-contenu-empty">{tr("rien")}</p>
        </section>
      ) : (
        donnees.createatrices.map((c) => (
          <CarteCreatrice
            key={c._id}
            createatrice={c}
            scenarios={donnees.scenarios}
            apiBlush={donnees.apiBlush}
            ouverteAuDepart={donnees.createatrices.length <= OUVERTES_JUSQUA}
          />
        ))
      )}
    </div>
  );
}

function CarteCreatrice({
  createatrice: c,
  scenarios,
  ouverteAuDepart,
  apiBlush,
}: {
  createatrice: Createatrice;
  scenarios: Scenario[];
  ouverteAuDepart: boolean;
  apiBlush: boolean;
}) {
  const tr = useTranslations("admin.scripts.TournagePage");
  const showError = useConvexError();
  const preparer = useProjectAction(api.scenarioTournage.preparerTournages);
  const demander = useProjectMutation(api.scenarioTournage.demanderLiensTournage);
  const [busy, setBusy] = useState<"preparer" | "zip" | "liens" | null>(null);
  const [ouverte, setOuverte] = useState(ouverteAuDepart);
  const parScenario = new Map(c.tournages.map((t) => [t.scenarioId as string, t]));
  const manquants = scenarios.filter((s) => !parScenario.has(s._id)).length;
  const liens = c.tournages.filter((t) => t.lien).length;
  const enCours = (t: Tournage) => t.blush?.statut === "demande" || t.blush?.statut === "en_lecture";
  // Le bouton de la carte ne relance pas un VRAI échec (lecture payée) : seul « Réessayer » sur sa ligne.
  const sansLien = c.tournages.filter(
    (t) => !t.lien && !enCours(t) && !(t.blush?.statut === "echec" && !t.blush.reprise),
  ).length;

  async function demanderLiens(scenarioIds?: Id<"scenarios">[]) {
    setBusy("liens");
    try {
      const r = await demander({ creatorId: c._id, ...(scenarioIds ? { scenarioIds } : {}) });
      toast.success(tr("liensDemandes", { n: r.demandes }));
    } catch (e) {
      toast.error(showError(e, tr("echec")));
    } finally {
      setBusy(null);
    }
  }

  async function lancerPreparation(scenarioIds?: Id<"scenarios">[]) {
    setBusy("preparer");
    try {
      const r = await preparer({ creatorId: c._id, ...(scenarioIds ? { scenarioIds } : {}) });
      toast.success(tr("prepares", { n: r.prepares, nom: c.prenom }));
    } catch (e) {
      toast.error(showError(e, tr("echec")));
    } finally {
      setBusy(null);
    }
  }

  async function toutTelecharger() {
    setBusy("zip");
    try {
      const fichiers: Record<string, Uint8Array> = {};
      for (const s of scenarios) {
        const t = parScenario.get(s._id);
        if (t) fichiers[nomEquipe(c.prenom, s)] = strToU8(await texteDe(t.url));
      }
      enregistrer(new Blob([zipSync(fichiers) as BlobPart], { type: "application/zip" }), tr("nomZip", { prenom: c.prenom }));
    } catch {
      toast.error(tr("echecTelechargement"));
    } finally {
      setBusy(null);
    }
  }

  const initiales = c.nom
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((m) => m[0]?.toUpperCase())
    .join("");
  const part = scenarios.length > 0 ? Math.round((liens / scenarios.length) * 100) : 0;

  return (
    <section className="card" data-testid="tournage-createatrice">
      <div className="ch">
        <button
          type="button"
          onClick={() => setOuverte((o) => !o)}
          aria-expanded={ouverte}
          className="flex min-w-0 flex-[1_1_260px] items-center gap-3.5 text-left"
        >
          <ChevronDownIcon
            className={cn("size-[18px] shrink-0 text-[var(--jv-tx3)] transition-transform", !ouverte && "-rotate-90")}
            aria-hidden
          />
          <span className="av bg-[linear-gradient(180deg,#8E6FDB_0%,#5B3FA8_100%)]" aria-hidden>
            {initiales}
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-1.5">
            <span className="cti block truncate">{c.nom}</span>
            <span className="flex items-center gap-3">
              <span className="pg w-28 shrink-0" aria-hidden>
                <i style={{ width: `${part}%` }} />
              </span>
              <span className="mut text-sm" data-testid="tournage-progression">
                {tr("progression", { liens, total: scenarios.length })}
              </span>
            </span>
          </span>
        </button>
        <div className="ca flex-wrap">
          {manquants > 0 && (
            <button
              type="button"
              className="sp go jv-contenu-b"
              onClick={() => lancerPreparation()}
              disabled={busy !== null}
              data-testid="tournage-preparer"
            >
              {busy === "preparer" && <Loader2Icon className="animate-spin" aria-hidden />}
              {tr("preparer", { n: manquants })}
            </button>
          )}
          {apiBlush && sansLien > 0 && (
            <button
              type="button"
              className="sp go jv-contenu-b"
              onClick={() => demanderLiens()}
              disabled={busy !== null}
              data-testid="tournage-creer-liens"
            >
              {busy === "liens" && <Loader2Icon className="animate-spin" aria-hidden />}
              {tr("creerLiens", { n: sansLien })}
            </button>
          )}
          {c.tournages.length > 0 && (
            <button type="button" className="sp jv-contenu-b" onClick={toutTelecharger} disabled={busy !== null}>
              {busy === "zip" ? <Loader2Icon className="animate-spin" aria-hidden /> : <DownloadIcon aria-hidden />}
              {tr("toutTelecharger")}
            </button>
          )}
        </div>
      </div>
      {ouverte && (
        <div className="flex flex-col border-t border-[var(--jv-line)] pt-2">
          {scenarios.map((s) => (
            <LigneTournage
              key={s._id}
              prenom={c.prenom}
              scenario={s}
              tournage={parScenario.get(s._id) ?? null}
              preparer={busy === null ? () => lancerPreparation([s._id as Id<"scenarios">]) : null}
              reessayer={apiBlush && busy === null ? () => demanderLiens([s._id as Id<"scenarios">]) : null}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function LigneTournage({
  prenom,
  scenario: s,
  tournage: t,
  preparer,
  reessayer,
}: {
  prenom: string;
  scenario: Scenario;
  tournage: Tournage | null;
  /** Préparer CE fichier seul ; null pendant une préparation. */
  preparer: (() => void) | null;
  /** Redemander son lien à BLUSH ; null sans API ou pendant une demande. */
  reessayer: (() => void) | null;
}) {
  const tr = useTranslations("admin.scripts.TournagePage");
  const showError = useConvexError();
  const poser = useProjectMutation(api.scenarioTournage.poserLienTournage);
  const [saisie, setSaisie] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const valeur = saisie ?? t?.lien ?? "";
  const change = saisie !== null && saisie.trim() !== (t?.lien ?? "");

  async function enregistrerLien() {
    if (!t) return;
    setBusy(true);
    try {
      await poser({ id: t._id as Id<"scenarioTournages">, lien: valeur });
      setSaisie(null);
      toast.success(valeur.trim() ? tr("lienEnregistre") : tr("lienRetire"));
    } catch (e) {
      toast.error(showError(e, tr("echec")));
    } finally {
      setBusy(false);
    }
  }

  async function telecharger() {
    if (!t) return;
    try {
      enregistrer(new Blob([await texteDe(t.url)], { type: "text/plain;charset=utf-8" }), nomEquipe(prenom, s));
    } catch {
      toast.error(tr("echecTelechargement"));
    }
  }

  return (
    <div className="flex flex-col gap-3 py-3 lg:min-h-[62px] lg:flex-row lg:items-center lg:py-2" data-testid="tournage-ligne">
      <div className="flex min-w-0 items-center gap-3.5 lg:w-80 lg:shrink-0">
        <span className="jv-contenu-code sm">{s.code}</span>
        <span className="min-w-0 truncate text-[15px] font-medium">{s.titre}</span>
      </div>
      {!t ? (
        <button
          type="button"
          className="sp jv-contenu-b w-fit"
          onClick={() => preparer?.()}
          disabled={preparer === null}
          aria-label={tr("preparerUn", { code: s.code, prenom })}
        >
          {tr("aPreparer")}
        </button>
      ) : (
        <form
          className="flex min-w-0 flex-1 flex-col gap-2.5 sm:flex-row sm:items-center"
          onSubmit={(e) => {
            e.preventDefault();
            void enregistrerLien();
          }}
        >
          <button
            type="button"
            onClick={telecharger}
            className="sp jv-contenu-b shrink-0"
            title={tr("messages", { n: t.messages })}
          >
            <DownloadIcon aria-hidden />
            {tr("fichier")}
          </button>
          {!t.lien && (t.blush?.statut === "demande" || t.blush?.statut === "en_lecture") && (
            <span className="st v shrink-0" data-testid="tournage-en-creation">
              <Loader2Icon className="i animate-spin" aria-hidden />
              {tr("enCreation")}
            </span>
          )}
          {!t.lien && t.blush?.statut === "echec" && (
            <span className="flex shrink-0 items-center gap-2" data-testid="tournage-echec">
              <span className="st r max-w-64 truncate" title={t.blush.erreur ?? undefined}>
                {tr("echecLien", { erreur: t.blush.erreur ?? "" })}
              </span>
              {reessayer && (
                <button
                  type="button"
                  className="sp jv-contenu-b"
                  onClick={reessayer}
                  title={t.blush.reprise ? tr("reprendreAide") : tr("relancerAide")}
                >
                  {tr("reessayer")}
                </button>
              )}
            </span>
          )}
          <Input
            value={valeur}
            onChange={(e) => setSaisie(e.target.value)}
            placeholder={tr("lienPlaceholder")}
            aria-label={tr("lienLabel", { code: s.code, prenom })}
            className="h-10 min-w-0 flex-1 rounded-full px-4"
            inputMode="url"
          />
          {change ? (
            <button type="submit" className="sp go jv-contenu-b shrink-0" disabled={busy}>
              {tr("enregistrer")}
            </button>
          ) : t.lien ? (
            <CheckCircle2Icon className="size-5 shrink-0 text-[var(--jv-pos)]" aria-label={tr("pret")} />
          ) : null}
        </form>
      )}
    </div>
  );
}
