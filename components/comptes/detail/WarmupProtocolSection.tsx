"use client";

import { useState } from "react";
import { useProjectMutation, useProjectQuery } from "@/components/project/use-project-convex";
import { usePermissions } from "@/components/project/use-permissions";
import { WarmupKeywordsEditor } from "@/components/warmup/WarmupKeywordsEditor";
import { WarmupSettingsButton } from "@/components/warmup/WarmupSettingsButton";
import { CountryChoice, useGroupesPaysVise } from "@/components/warmup/CountryChoice";
import { usePays } from "@/components/warmup/use-pays";
import type { CountryCode } from "@/lib/countries";
import { api } from "@/convex/_generated/api";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  CheckIcon,
  ChevronDownIcon,
  ClockIcon,
  FlameIcon,
  GlobeIcon,
  Loader2Icon,
  MapPinIcon,
  PencilIcon,
  Undo2Icon,
} from "lucide-react";
import { toast } from "sonner";
import type { Compte } from "@/components/comptes/CompteDialog";
import {
  getEffectiveWarmupDuration,
  type Plateforme,
} from "@/lib/compte-status";
import { warmupProgress, missedDays, lastCheck } from "@/lib/warmup";
import { useTranslations } from "next-intl";
import { useConvexError } from "@/lib/use-convex-error";

/**
 * P5 — section admin « Protocole de warmup » d'une fiche compte : keywords,
 * instructions (markdown), targetDays
 * (surcharge la durée plateforme) + compliance (checks récents, jours manqués,
 * dernière activité) + « Passer en actif ».
 *
 * Mots-clés, quatre états (décisions du 2026-12-10) :
 *  - le compte suit la liste du pays qu'il vise → elle s'affiche en lecture :
 *    c'est ce que le créateur voit déjà ; « Personnaliser » la recopie ici ;
 *  - le compte a ses propres mots-clés → ils remplacent la liste de son pays
 *    pour lui seul ; « Revenir à la liste … » les vide ;
 *  - il vise un pays qui n'a pas de liste → le créateur attend : on mène à
 *    l'écriture de cette liste (droit project.settings) ;
 *  - il ne vise aucun pays → le créateur attend : « Donner un pays » le règle
 *    sur place (le vrai pays visé du compte).
 *  Dans les deux derniers cas, des mots-clés pour ce compte seul restent
 *  possibles.
 */
/** « le Mexique » → « Le Mexique », en tête de phrase. */
const majuscule = (s: string) => s.charAt(0).toLocaleUpperCase() + s.slice(1);

export function WarmupProtocolSection({ compte }: { compte: Compte }) {
  const showError = useConvexError();
  const tr = useTranslations("admin.accounts.WarmupProtocolSection");
  const updateProtocol = useProjectMutation(api.comptes.updateWarmupProtocol);
  const updateCompte = useProjectMutation(api.comptes.updateCompte);

  const protocol = compte.warmupProtocol;
  const [keywords, setKeywords] = useState<string[]>(protocol?.keywords ?? []);
  // « Personnaliser pour ce compte » cliqué : le bloc passe en édition même si
  // la liste du compte est encore vide.
  const [personnalise, setPersonnalise] = useState(false);
  const listes = useProjectQuery(api.comptes.warmupKeywordListsForCompte, {});
  const groupesPaysVise = useGroupesPaysVise(listes);
  const tk = useTranslations("admin.accounts.WarmupKeywords");
  const droits = usePermissions();
  const pays = usePays();
  const donner = useProjectMutation(api.comptes.donnerUnPays);
  const [instructions, setInstructions] = useState(
    protocol?.instructions ?? "",
  );
  // Durée SERVIE par le serveur (barème du projet + surcharge du compte).
  // Aucun recalcul côté écran : ce serait une seconde source de vérité.
  const targetDefault = compte.targetDays;
  const [targetDays, setTargetDays] = useState(String(targetDefault));
  const [saving, setSaving] = useState(false);
  // Instant figé au montage (convention du dépôt, cf ActionDashboard) : `Date.now()`
  // en plein rendu est impur, et une valeur qui bouge à chaque rendu ferait
  // clignoter le compteur de jours manqués.
  const [now] = useState(() => Date.now());
  const [activating, setActivating] = useState(false);

  const dailyChecks = protocol?.dailyChecks ?? [];
  const target = Number(targetDays) || targetDefault;
  const progress =
    compte.warmupStartedAt !== undefined
      ? warmupProgress(dailyChecks.length, target)
      : null;
  const missed =
    compte.warmupStartedAt !== undefined
      ? missedDays(
          compte.warmupStartedAt,
          dailyChecks,
          target,
          now,
        )
      : 0;
  const last = lastCheck(dailyChecks);

  const paysVise = compte.targetCountry;
  const listePays = paysVise
    ? listes?.listes.find((l) => l.country === paysVise)?.keywords
    : undefined;
  const comptesDuPays = paysVise
    ? (listes?.pays.find((p) => p.country === paysVise)?.comptes ?? 0)
    : 0;
  const etat: "compte" | "pays" | "pays-sans-liste" | "sans-pays" =
    keywords.length > 0 || personnalise
      ? "compte"
      : !paysVise
        ? "sans-pays"
        : listePays && listePays.length > 0
          ? "pays"
          : "pays-sans-liste";

  async function donnerUnPays(country: string) {
    try {
      await donner({ id: compte._id, country: country as CountryCode });
      toast.success(tk("paysDonne", { handle: compte.handle }));
    } catch (e) {
      toast.error(showError(e, tk("uneErreurEstSurvenue")));
    }
  }

  async function handleSave() {
    const td = Number(targetDays);
    if (!Number.isInteger(td) || td < 1 || td > 60) {
      toast.error(tr("laDureeCibleDoitEtre"));
      return;
    }
    setSaving(true);
    try {
      await updateProtocol({
        id: compte._id,
        keywords,
        instructions,
        targetDays: td,
      });
      toast.success(tr("protocoleEnregistre"));
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    } finally {
      setSaving(false);
    }
  }

  async function passerEnActif() {
    setActivating(true);
    try {
      await updateCompte({
        id: compte._id,
        status: "actif",
        warmupStartedAt: null,
      });
      toast.success(tr("passeEnActif", { handle: compte.handle }));
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    } finally {
      setActivating(false);
    }
  }

  return (
    <section className="card">
      <div className="ch">
        <h2 className="cti">
          <FlameIcon className="i" aria-hidden />
          {tr("protocoleDeWarmup")}
        </h2>
        <div className="ca">
          <button
            type="button"
            className="ol"
            onClick={passerEnActif}
            disabled={activating}
          >
            {activating ? (
              <Loader2Icon className="animate-spin" aria-hidden />
            ) : (
              <CheckIcon aria-hidden />
            )}
            {tr("passerEnActif")}
          </button>
        </div>
      </div>

      {/* Conformité : la progression, les jours manqués, le dernier check. */}
      <div className="tiles">
        <Stat
          label={tr("progression")}
          value={progress ? tr("jour", { day: progress.day, targetDays: progress.targetDays }) : "—"}
        />
        <Stat
          label={tr("joursManques")}
          value={String(missed)}
          tone={missed > 0 ? "warn" : "ok"}
        />
        <Stat label={tr("dernierCheck")} value={last ?? "Aucun"} />
      </div>

      <div className="jv-createurs-form">
        {/* Mots-clés : liste du pays, liste du compte, ou rien encore. */}
        <div className="jv-createurs-f jv-createurs-full">
          <div className="flex flex-wrap items-center gap-2.5">
            <Label>{tr("motsCles")}</Label>
            {etat === "pays" && paysVise && (
              <span className="tg jv-createurs-tn inline-flex items-center gap-1.5">
                <span aria-hidden>{pays.drapeau(paysVise)}</span>
                {tk("listePays", { pays: pays.nom(paysVise), count: listePays?.length ?? 0 })}
              </span>
            )}
            {etat === "pays-sans-liste" && paysVise && (
              <span className="tg jv-createurs-tn inline-flex items-center gap-1.5">
                <span aria-hidden>{pays.drapeau(paysVise)}</span>
                {tk("paysSansListe", { pays: pays.nom(paysVise) })}
              </span>
            )}
            {etat === "sans-pays" && <span className="tg a">{tk("aucuneListe")}</span>}
            {etat === "compte" && (
              <span className="tg v">{tk("propresACeCompte", { count: keywords.length })}</span>
            )}
            {etat === "pays" && listePays && (
              <button
                type="button"
                className="ol ml-auto"
                onClick={() => {
                  setKeywords([...listePays]);
                  setPersonnalise(true);
                }}
              >
                <PencilIcon aria-hidden />
                {tk("personnaliser")}
              </button>
            )}
            {etat === "compte" && paysVise && listePays && listePays.length > 0 && (
              <button
                type="button"
                className="ol ml-auto"
                onClick={() => {
                  setKeywords([]);
                  setPersonnalise(false);
                }}
              >
                <Undo2Icon aria-hidden />
                {tk("revenirALaListePays", { pays: pays.nom(paysVise) })}
              </button>
            )}
          </div>

          {listes === undefined && keywords.length === 0 ? (
            <Skeleton className="h-9 w-full" />
          ) : etat === "pays" && paysVise && listePays ? (
            <>
              <WarmupKeywordsEditor keywords={listePays} />
              <p className="jv-createurs-help">
                {tk("aideListePays", { pays: pays.nom(paysVise), article: pays.avecArticle(paysVise), count: comptesDuPays })}
              </p>
            </>
          ) : etat === "compte" ? (
            <>
              <WarmupKeywordsEditor keywords={keywords} onChange={setKeywords} />
              {paysVise && listePays && listePays.length > 0 ? (
                <div className="flex items-center gap-2.5 rounded-[12px] bg-[var(--jv-sub)] px-3.5 py-2.5 text-[13.5px] text-[var(--jv-tx2)] ring-1 ring-inset ring-[var(--jv-sub-bd)]">
                  <span aria-hidden>{pays.drapeau(paysVise)}</span>
                  <span>
                    {tk("rappelListe", { pays: pays.nom(paysVise) })}{" "}
                    <strong className="font-semibold text-[var(--jv-tx)]">{listePays.join(" · ")}</strong>
                  </span>
                </div>
              ) : (
                <p className="jv-createurs-help">{tk("aideListeCompte")}</p>
              )}
            </>
          ) : etat === "pays-sans-liste" && paysVise ? (
            <>
              <div className="flex flex-wrap items-center gap-3 rounded-[14px] bg-[var(--jv-warn-bg)] px-4 py-3 text-[13.5px] leading-[1.45] text-[var(--jv-warn)]">
                <ClockIcon className="size-[18px] shrink-0" aria-hidden />
                <span className="min-w-0 flex-1">
                  <strong className="font-semibold">{tk("createurAttend")}</strong>{" "}
                  {compte.targetCountrySource === "creator"
                    ? tk("aChoisiSansListe", { pays: pays.avecArticle(paysVise) })
                    : tk("paysNaPasDeListe", { pays: majuscule(pays.avecArticle(paysVise)) })}
                  {!droits.has("project.settings") && <> {tk("ajouteLesPourCeCompte")}</>}
                </span>
                <WarmupSettingsButton
                  ajouterPays={paysVise}
                  trigger={
                    <button type="button" className="ol shrink-0 bg-[var(--jv-card-solid)]">
                      <GlobeIcon aria-hidden />
                      {tk("ecrireLaListePays", { pays: pays.nom(paysVise) })}
                    </button>
                  }
                />
              </div>
              <WarmupKeywordsEditor
                keywords={keywords}
                onChange={setKeywords}
                placeholder={tk("ouPourCeCompte")}
              />
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-3 rounded-[14px] bg-[var(--jv-warn-bg)] px-4 py-3 text-[13.5px] leading-[1.45] text-[var(--jv-warn)]">
                <ClockIcon className="size-[18px] shrink-0" aria-hidden />
                <span className="min-w-0 flex-1">
                  <strong className="font-semibold">{tk("createurAttend")}</strong>{" "}
                  {tk("sansPaysExplication")}
                </span>
                <CountryChoice
                  align="end"
                  ariaLabel={tk("paysVise", { handle: compte.handle })}
                  groups={groupesPaysVise}
                  autres={tk("autresPays")}
                  onSelect={donnerUnPays}
                  trigger={
                    <button type="button" className="ol shrink-0 bg-[var(--jv-card-solid)] aria-expanded:ring-[1.5px] aria-expanded:ring-[var(--jv-tx)]">
                      <MapPinIcon aria-hidden />
                      {tk("donnerUnPays")}
                      <ChevronDownIcon aria-hidden />
                    </button>
                  }
                />
              </div>
              <div className="flex items-center gap-3.5 text-[13px] text-[var(--jv-tx3)] before:h-px before:flex-1 before:bg-[var(--jv-line)] after:h-px after:flex-1 after:bg-[var(--jv-line)]">
                {tk("ou")}
              </div>
              <WarmupKeywordsEditor
                keywords={keywords}
                onChange={setKeywords}
                placeholder={tk("ajouterPourCeCompte")}
              />
            </>
          )}
        </div>

        {/* Instructions */}
        <div className="jv-createurs-f jv-createurs-full">
          <Label htmlFor="warmup-instructions">{tr("instructionsMarkdown")}</Label>
          <Textarea
            id="warmup-instructions"
            rows={6}
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            placeholder={tr("routineQuotidienneComptesASuivre")}
            className="font-mono text-xs"
          />
        </div>

        {/* targetDays */}
        <div className="jv-createurs-f">
          <Label htmlFor="warmup-target">{tr("dureeCibleJours")}</Label>
          <Input
            id="warmup-target"
            type="number"
            min={1}
            max={60}
            value={targetDays}
            onChange={(e) => setTargetDays(e.target.value)}
            className="w-28"
          />
          <p className="jv-createurs-help">
            {tr("preRempliDepuisLaPlateforme")}
          </p>
        </div>
      </div>

      <div className="jv-createurs-save">
        <button
          type="button"
          className="wp pp jv-createurs-h44"
          onClick={handleSave}
          disabled={saving}
        >
          {saving && <Loader2Icon className="animate-spin" aria-hidden />}
          {tr("enregistrerLeProtocole")}
        </button>
      </div>
    </section>
  );
}

function Stat({
  label,
  value,
  tone = "default",
}: {
  label: string;
  value: string;
  tone?: "default" | "ok" | "warn";
}) {
  return (
    <div className="tile">
      <span className="tl">{label}</span>
      <span
        className={
          tone === "warn"
            ? "tv text-[var(--jv-warn)]"
            : tone === "ok"
              ? "tv text-[var(--jv-pos)]"
              : "tv"
        }
      >
        {value}
      </span>
    </div>
  );
}
