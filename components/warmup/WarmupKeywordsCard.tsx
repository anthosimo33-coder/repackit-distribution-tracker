"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { useProjectQuery, useProjectMutation } from "@/components/project/use-project-convex";
import { useProjectPath } from "@/components/project/ProjectProvider";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { CountryCode } from "@/lib/countries";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  ClockIcon,
  GlobeIcon,
  Loader2Icon,
  MapPinIcon,
  PlusIcon,
  Trash2Icon,
  UsersIcon,
} from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { useConvexError } from "@/lib/use-convex-error";
import { warmupProgress } from "@/lib/warmup";
import { cn } from "@/lib/utils";
import { PlatformLabel } from "@/components/PlatformLogo";
import { WarmupKeywordsEditor } from "./WarmupKeywordsEditor";
import { CountryChoice, useGroupesPaysVise } from "./CountryChoice";
import { usePays } from "./use-pays";

type Liste = { country: string; keywords: string[] };

/**
 * Le BROUILLON des listes (non enregistré) et les pays ajoutés depuis.
 *
 * Il vit chez le PARENT qui ouvre le panneau, pas dans la carte : le panneau
 * démonte son contenu à la fermeture (Échap, croix, clic à côté), et le
 * brouillon partait avec, sans un mot (vu en prod le 11/12). Décision du
 * 11/12 : on ferme comme avant, mais on retrouve ses listes en rouvrant, le
 * bouton Enregistrer toujours actif. Un rechargement de page l'efface.
 */
export type BrouillonMotsCles = {
  draft: Liste[] | null;
  setDraft: (d: Liste[] | null) => void;
  ajoutees: string[];
  setAjoutees: (a: string[]) => void;
};

export function useBrouillonMotsCles(): BrouillonMotsCles {
  const [draft, setDraft] = useState<Liste[] | null>(null);
  const [ajoutees, setAjoutees] = useState<string[]>([]);
  return { draft, setDraft, ajoutees, setAjoutees };
}

/**
 * MOTS-CLÉS DU WARMUP, PAR PAYS (décisions du 2026-12-10). Une liste par pays
 * visé ; un compte reçoit celle du pays qu'il vise dès sa déclaration. Pas de
 * liste par défaut : les comptes EN CHAUFFE sans pays sont signalés en tête,
 * avec de quoi leur en donner un sur place. Les listes s'enregistrent ensemble
 * (« Enregistrer ») — retirer une liste n'a donc pas de confirmation : rien
 * n'est perdu avant l'enregistrement.
 *
 * `ajouterPays` : ouvert depuis la fiche d'un compte dont le pays n'a pas de
 * liste (« Écrire la liste Mexique »), le panneau arrive avec cette liste,
 * vide, prête à remplir.
 */
export function WarmupKeywordsCard({
  ajouterPays,
  brouillon,
}: { ajouterPays?: string; brouillon?: BrouillonMotsCles } = {}) {
  const showError = useConvexError();
  const tr = useTranslations("admin.accounts.WarmupKeywords");
  const pays = usePays();
  const projectPath = useProjectPath();
  const data = useProjectQuery(api.projects.getWarmupKeywordLists, {});
  const groupesPaysVise = useGroupesPaysVise(data);
  const save = useProjectMutation(api.projects.setWarmupKeywordLists);
  const donner = useProjectMutation(api.comptes.donnerUnPays);
  const brouillonLocal = useBrouillonMotsCles();
  const { draft, setDraft, ajoutees, setAjoutees } = brouillon ?? brouillonLocal;
  const [saving, setSaving] = useState(false);
  const [voirPropres, setVoirPropres] = useState(false);
  const [voirSansPays, setVoirSansPays] = useState(true);
  const titreId = useId();

  if (data === undefined) return <Skeleton className="h-64 w-full" />;

  const enregistrees: Liste[] = data.listes.map((l) => ({ country: l.country, keywords: l.keywords }));
  const arrivee =
    ajouterPays !== undefined && !enregistrees.some((l) => l.country === ajouterPays)
      ? ajouterPays
      : undefined;
  const listes: Liste[] =
    draft ?? (arrivee ? [...enregistrees, { country: arrivee, keywords: [] }] : enregistrees);
  const nouvelles = new Set(arrivee ? [...ajoutees, arrivee] : ajoutees);
  const portee = new Map(data.pays.map((p) => [p.country, p]));
  const avecListe = new Set(listes.map((l) => l.country));

  function changer(country: string, keywords: string[]) {
    setDraft(listes.map((l) => (l.country === country ? { country, keywords } : l)));
  }

  function ajouterListe(country: string) {
    if (avecListe.has(country)) return;
    setDraft([...listes, { country, keywords: [] }]);
    setAjoutees([...ajoutees, country]);
  }

  async function handleSave() {
    setSaving(true);
    try {
      await save({
        listes: listes.map((l) => ({ country: l.country as CountryCode, keywords: l.keywords })),
      });
      setDraft(null);
      setAjoutees([]);
      toast.success(tr("listeEnregistree"));
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    } finally {
      setSaving(false);
    }
  }

  async function donnerUnPays(id: Id<"comptes">, handle: string, country: string) {
    try {
      await donner({ id, country: country as CountryCode });
      toast.success(tr("paysDonne", { handle }));
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    }
  }

  // Sélecteur « Donner un pays » : les listes ENREGISTRÉES (pas le brouillon :
  // c'est elles que le compte recevra).
  const groupesDonner = groupesPaysVise;

  // Sélecteur « Ajouter une liste » : les pays des comptes sans liste d'abord
  // (les plus représentés en tête), puis ceux qui ont déjà la leur, grisés.
  const groupesAjout = [
    {
      heading: tr("paysDeTesComptes"),
      items: [
        ...data.pays
          .filter((p) => !avecListe.has(p.country))
          .map((p) => ({ code: p.country, right: tr("comptesPays", { count: p.comptes }) })),
        ...listes.map((l) => ({
          code: l.country,
          disabled: true,
          right: (
            <span className="inline-flex items-center gap-1.5 text-[var(--jv-tx3)]">
              <CheckIcon className="size-3.5" aria-hidden />
              {tr("aSaListe")}
            </span>
          ),
        })),
      ],
    },
  ];

  const enAttente = data.enAttente;
  const nSansPays = enAttente.filter((c) => c.country === null).length;
  const nSansListe = enAttente.length - nSansPays;
  const [titreAlerte, suiteAlerte] =
    nSansListe === 0
      ? [tr("sansPaysNombre", { count: nSansPays }), tr("sansPaysSuite", { count: nSansPays })]
      : nSansPays === 0
        ? [tr("paysSansListeNombre", { count: nSansListe }), tr("sansPaysSuite", { count: nSansListe })]
        : [tr("enAttenteNombre", { count: enAttente.length }), tr("enAttenteSuite")];
  const propres = data.comptesPropres;

  return (
    <section
      aria-labelledby={titreId}
      className="space-y-4 rounded-[20px] bg-[var(--jv-sub)] p-5 ring-1 ring-inset ring-[var(--jv-sub-bd)]"
    >
      <div className="flex items-start gap-3">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-[var(--jv-ctl)] text-[var(--jv-tx2)]">
          <GlobeIcon className="size-4" />
        </span>
        <div className="space-y-1">
          <h2 id={titreId} className="text-sm font-semibold text-[var(--jv-tx)]">
            {tr("titreProjet")}
          </h2>
          <p className="text-xs text-[var(--jv-tx2)]">{tr("aideProjet")}</p>
        </div>
      </div>

      {enAttente.length > 0 && (
        <div className="overflow-hidden rounded-[16px] bg-[var(--jv-warn-bg)]" data-testid="warmup-sans-pays">
          <div className="flex items-center gap-3 px-3.5 py-3 text-[13.5px] leading-[1.45] text-[var(--jv-warn)]">
            <ClockIcon className="size-[18px] shrink-0" aria-hidden />
            <span className="min-w-0 flex-1">
              <strong className="font-semibold">{titreAlerte}</strong>
              {suiteAlerte}
            </span>
            <button
              type="button"
              className="inline-flex shrink-0 items-center gap-1 font-semibold underline-offset-2 hover:underline"
              aria-expanded={voirSansPays}
              onClick={() => setVoirSansPays((v) => !v)}
            >
              {voirSansPays ? tr("masquer") : tr("voir")}
              {voirSansPays ? (
                <ChevronUpIcon className="size-4" aria-hidden />
              ) : (
                <ChevronDownIcon className="size-4" aria-hidden />
              )}
            </button>
          </div>
          {voirSansPays && (
            <ul className="mx-1.5 mb-1.5 divide-y divide-[var(--jv-line)] overflow-hidden rounded-[12px] bg-[var(--jv-card-solid)]">
              {enAttente.map((c) => {
                const jour = warmupProgress(c.checks, c.targetDays);
                return (
                  <li key={c._id} className="flex min-h-16 items-center gap-3 py-2 pr-2 pl-3.5 text-sm">
                    <span className="flex min-w-0 flex-col gap-1">
                      <Link
                        href={projectPath(`/comptes/${c._id}`)}
                        prefetch={false}
                        className="truncate font-semibold text-[var(--jv-tx)] underline-offset-2 hover:underline"
                      >
                        {c.handle}
                      </Link>
                      <span className="flex items-start gap-2 text-[13px] text-[var(--jv-tx2)]">
                        <PlatformLabel
                          plateforme={c.plateforme}
                          className="shrink-0 whitespace-nowrap rounded-md bg-[var(--jv-ctl)] px-1.5 py-px text-xs font-semibold"
                        />
                        {c.country ? (
                          <span className="min-w-0 leading-snug">
                            {c.createur ? `${c.createur} · ` : ""}
                            <span aria-hidden>{pays.drapeau(c.country)} </span>
                            {c.countrySource === "creator"
                              ? tr("paysChoisiParLeCreateur", { pays: pays.nom(c.country) })
                              : pays.nom(c.country)}
                          </span>
                        ) : (
                          <>
                            {c.createur ? `${c.createur} · ` : ""}
                            {tr("jour", { day: jour.day, targetDays: jour.targetDays })}
                          </>
                        )}
                      </span>
                    </span>
                    {c.country ? (
                      <Button
                        type="button"
                        variant="outline"
                        className="ml-auto h-[38px] shrink-0 rounded-full px-4"
                        disabled={avecListe.has(c.country)}
                        onClick={() => c.country && ajouterListe(c.country)}
                      >
                        <GlobeIcon className="mr-1.5 size-4" aria-hidden />
                        {tr("ecrireLaListe")}
                      </Button>
                    ) : (
                    <CountryChoice
                      align="end"
                      ariaLabel={tr("paysVise", { handle: c.handle })}
                      groups={groupesDonner}
                      autres={tr("autresPays")}
                      onSelect={(code) => donnerUnPays(c._id, c.handle, code)}
                      trigger={
                        <Button type="button" variant="outline" className="ml-auto h-[38px] shrink-0 rounded-full pr-3 pl-4">
                          <MapPinIcon className="mr-1.5 size-4" aria-hidden />
                          {tr("donnerUnPays")}
                          <ChevronDownIcon className="ml-1.5 size-4" aria-hidden />
                        </Button>
                      }
                    />
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {listes.length > 0 && (
        <div className="flex flex-col gap-3">
          {listes.map((l) => {
            const n = portee.get(l.country);
            const neuve = nouvelles.has(l.country);
            return (
              <div
                key={l.country}
                data-testid={"warmup-liste-" + l.country}
                className={cn(
                  "flex flex-col gap-3.5 rounded-[16px] bg-[var(--jv-card-solid)] p-4 ring-inset",
                  neuve ? "ring-[1.5px] ring-[var(--jv-tx)]" : "ring-1 ring-[var(--jv-card-bd)]",
                )}
              >
                <div className="flex min-w-0 items-center gap-3">
                  <span aria-hidden className="text-lg leading-none">{pays.drapeau(l.country)}</span>
                  {/* Le nom n'est JAMAIS tronqué (« États-… » le 11/12 dans un
                      panneau étroit) : faute de place, les compteurs passent
                      dessous, calés à gauche (justify-between sur une ligne
                      seule = début de ligne). */}
                  <div
                    data-testid={"warmup-liste-entete-" + l.country}
                    className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5"
                  >
                    <h3 className="min-w-0 text-[15.5px] font-semibold break-words text-[var(--jv-tx)]">
                      {pays.nom(l.country)}
                    </h3>
                    <span className="text-[13px] whitespace-nowrap text-[var(--jv-tx2)]">
                      {tr("comptesPays", { count: n?.comptes ?? 0 })} · {tr("enChauffe", { count: n?.enChauffe ?? 0 })}
                    </span>
                  </div>
                  <button
                    type="button"
                    aria-label={tr("supprimerLaListe", { pays: pays.nom(l.country) })}
                    onClick={() => setDraft(listes.filter((x) => x.country !== l.country))}
                    className="flex size-[34px] shrink-0 items-center justify-center rounded-full text-[var(--jv-tx3)] hover:bg-[var(--jv-ctl)] hover:text-[var(--jv-tx)]"
                  >
                    <Trash2Icon className="size-4" aria-hidden />
                  </button>
                </div>
                {l.keywords.length === 0 && (
                  <div className="flex items-center gap-2.5 rounded-[12px] bg-[var(--jv-sub)] px-3.5 py-3 text-[13.5px] leading-[1.45] text-[var(--jv-tx2)] ring-1 ring-inset ring-[var(--jv-sub-bd)]">
                    <ClockIcon className="size-4 shrink-0" aria-hidden />
                    <span>
                      <strong className="font-semibold text-[var(--jv-tx)]">{tr("listeVide")}</strong>{" "}
                      {tr("listeVideSuite", { pays: pays.avecArticle(l.country) })}
                    </span>
                  </div>
                )}
                <WarmupKeywordsEditor
                  keywords={l.keywords}
                  onChange={(k) => changer(l.country, k)}
                  autoFocus={neuve && l.keywords.length === 0}
                  label={pays.nom(l.country)}
                />
              </div>
            );
          })}
        </div>
      )}

      <CountryChoice
        ariaLabel={tr("paysDeLaNouvelleListe")}
        groups={groupesAjout}
        autres={tr("autresPays")}
        onSelect={ajouterListe}
        trigger={
          <button
            type="button"
            className="flex h-12 w-full items-center justify-center gap-2 rounded-[14px] text-[14.5px] font-medium text-[var(--jv-tx)] ring-[1.5px] ring-inset ring-[var(--jv-ctl-bd)] hover:bg-[var(--jv-ctl)] aria-expanded:bg-[var(--jv-ctl)] aria-expanded:ring-[var(--jv-tx)]"
          >
            <PlusIcon className="size-[17px]" aria-hidden />
            {tr("ajouterUneListe")}
          </button>
        }
      />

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
              aria-expanded={voirPropres}
              onClick={() => setVoirPropres((v) => !v)}
            >
              {voirPropres ? tr("masquer") : tr("voir")}
            </button>
          </div>
          {voirPropres && (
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
                  <PlatformLabel plateforme={c.plateforme} className="text-[var(--jv-tx3)]" />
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
