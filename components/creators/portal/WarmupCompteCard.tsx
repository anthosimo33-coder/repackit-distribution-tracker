"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { PlatformBadge } from "@/components/VerdictBadge";
import { SimpleMarkdown } from "@/components/ui/SimpleMarkdown";
import { CheckCircle2Icon, CheckIcon, ClockIcon, CopyIcon, Loader2Icon, MapPinIcon } from "lucide-react";
import { toast } from "sonner";
import { useConvexError } from "@/lib/use-convex-error";
import { cn } from "@/lib/utils";
import { AccountBioPanel } from "@/components/creators/portal/AccountBioPanel";
import {
  getEffectiveStatus,
  getStatusBadge,
  getEffectiveWarmupDuration,
  type Plateforme,
} from "@/lib/compte-status";
import { warmupProgress, mustCheckToday } from "@/lib/warmup";
import { useLabel } from "@/lib/use-label";
import { useTranslations } from "next-intl";
import { celebrate } from "@/lib/celebrate";
import { haptic } from "@/lib/haptics";
import { countryFlag, countryName, type CountryCode } from "@/lib/countries";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { AudienceCountryPicker } from "./AudienceCountryPicker";

/**
 * P5 — carte d'un compte côté portail créateur. En warmup : mots-clés,
 * instructions (markdown), progression « Jour X / N » et bouton du check
 * quotidien (désactivé si déjà coché aujourd'hui ; la mutation refuse de toute
 * façon un 2e check). Sinon : carte simple.
 */
export function WarmupCompteCard({
  compte,
  projectId,
  readOnly = false,
}: {
  compte: FunctionReturnType<typeof api.comptes.listMyComptes>[number];
  projectId: Id<"projects">;
  /** Admin view-as : masque les boutons d'action (check warmup, confirm bio). */
  readOnly?: boolean;
}) {
  const showError = useConvexError();
  const tw = useTranslations("portal.warmupCard");
  const tLabel = useLabel();
  const t = useTranslations("portal");
  const markCheck = useMutation(api.comptes.markWarmupCheck);
  const choisirPays = useMutation(api.comptes.choisirPaysDuCompte);
  const loc = useIntlLocale();
  const [submitting, setSubmitting] = useState(false);
  // Dernier mot-clé copié : sa pastille passe au vert deux secondes.
  const [copie, setCopie] = useState<string | null>(null);

  const status = getEffectiveStatus(compte);
  const badge = getStatusBadge(compte);
  // Compte GÉRÉ par l'équipe : la créatrice le SUIT (script + post + perfs) mais
  // ne coche ni ne publie rien. On masque toute action (check warmup, bio) et on
  // affiche un marqueur explicite « géré par l'équipe » (Q3=B).
  const managed = compte.managedByAdmin === true;
  const isWarmup = status === "warmup";
  const protocol = compte.warmupProtocol;
  const dailyChecks = protocol?.dailyChecks ?? [];
  // Durée RÉSOLUE PAR LE SERVEUR (barème du projet + surcharge du compte).
  // On la LIT, on ne la recalcule pas : un calcul ici redeviendrait une
  // seconde source de vérité, divergente le jour où le barème change.
  const targetDays = compte.targetDays;
  const progress =
    isWarmup && compte.warmupStartedAt !== undefined
      ? warmupProgress(dailyChecks.length, targetDays)
      : null;
  // Servi par le serveur (comme targetDays et dueToday) : le calculer ici le
  // ferait dans le fuseau du NAVIGATEUR, qui n'est pas forcément le sien.
  const doneToday = compte.doneToday;
  // Warmup à faire/rattraper aujourd'hui (non terminé ET pas coché aujourd'hui).
  // Servi par le serveur, comme la durée : aucun calcul de warmup côté écran.
  const dueToday = isWarmup && compte.dueToday;
  const warmupDone = progress?.complete ?? false;
  // Bio à mettre (indépendante du warmup) : présente ssi l'admin l'a définie.
  const hasBio = !!compte.bioToApply;
  const bioPending = hasBio && compte.bioStatus === "to_apply";

  // Mots-clés RÉSOLUS par le serveur : ceux du compte s'il en a, sinon la
  // liste du pays qu'il vise — visibles dès la déclaration du compte.
  const keywords = compte.warmupKeywords;
  // Sans mots-clés, le serveur dit pourquoi : un pays sans liste (l'équipe la
  // prépare) ou aucun pays (déclaré avant le choix du pays : il le choisit ici,
  // une seule fois).
  const sansPays = compte.warmupKeywordsSource === "sans-pays";
  const peutChoisirPays = isWarmup && sansPays && !readOnly && !managed;
  const pays = useQuery(
    api.comptes.paysPourDeclarer,
    peutChoisirPays ? { projectId } : "skip",
  );
  const paysPour = (code: string) => {
    const cle = `paysPour.${code}` as "paysPour.FR";
    return tw.has(cle) ? tw(cle) : tw("paysPourDefaut", { nom: countryName(code, loc) ?? code });
  };

  async function handleChoisirPays(code: string) {
    try {
      await choisirPays({ projectId, id: compte._id, country: code as CountryCode });
      haptic("tap");
      toast.success(tw("countrySaved"));
    } catch (e) {
      toast.error(showError(e, tw("error")));
    }
  }

  // Un toucher copie le mot-clé : le créateur le colle dans la recherche de
  // l'app au lieu de le retaper (et de le mal orthographier).
  async function copier(k: string) {
    try {
      await navigator.clipboard.writeText(k);
    } catch {
      toast.error(tw("copyFailed"));
      return;
    }
    haptic("tap");
    setCopie(k);
    toast.success(tw("copied", { k }));
    window.setTimeout(() => setCopie((c) => (c === k ? null : c)), 2000);
  }

  async function handleCheck() {
    setSubmitting(true);
    try {
      await markCheck({ projectId, id: compte._id });
      haptic("tap");
      // Le check qui TERMINE la chauffe est une étape franchie, pas un check de
      // plus : il se célèbre. Les autres gardent leur toast discret.
      if (isWarmup && dailyChecks.length + 1 >= targetDays) {
        celebrate({ kind: "warmupDone", handle: compte.handle });
      } else {
        toast.success(tw("checkDone"));
      }
    } catch (e) {
      toast.error(showError(e, tw("error")));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Card
      className={cn(
        (dueToday || bioPending) && "border-amber-300 ring-1 ring-amber-200",
      )}
    >
      <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0">
        <div className="flex min-w-0 items-center gap-2">
          <span className="shrink-0">
            <PlatformBadge plateforme={compte.plateforme} />
          </span>
          <span className="truncate font-mono font-medium text-slate-900">
            {compte.handle}
          </span>
          {compte.targetCountry && (
            <span
              className="shrink-0 text-base leading-none"
              title={countryName(compte.targetCountry, loc) ?? undefined}
              data-testid="compte-card-country"
            >
              {countryFlag(compte.targetCountry)}
            </span>
          )}
        </div>
        <span
          className={cn(
            "inline-flex shrink-0 items-center rounded-full border px-3 py-0.5 text-xs font-semibold",
            managed
              ? "border-slate-300 bg-slate-100 text-slate-600"
              : badge.className,
          )}
        >
          {managed ? t("dashboard.managedBadge") : tLabel(badge.labelKey, badge.params)}
        </span>
      </CardHeader>

      <CardContent className="space-y-4">
        {managed ? (
          <div
            data-testid="managed-account-notice"
            className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600"
          >
            <p className="font-medium text-slate-800">{tw("managedTitle")}</p>
            <p className="mt-0.5">
              {tw("managedBody")}
            </p>
          </div>
        ) : (
          <>
        {/* Bio à mettre (admin) — affichée quel que soit le statut du compte. */}
        {hasBio && (
          <AccountBioPanel
            compte={compte}
            projectId={projectId}
            readOnly={readOnly}
          />
        )}

        {isWarmup ? (
          <div className="space-y-4">
            {progress && (
            <div className="space-y-1.5">
              <div className="flex flex-col gap-1 text-sm sm:flex-row sm:items-center sm:justify-between sm:gap-2">
                <span className="shrink-0 font-medium text-slate-700">
                  {tw("dayOf", { day: progress.day, target: progress.targetDays })}
                </span>
                {warmupDone ? (
                  <span className="text-xs font-medium text-blue-600">{tw("warmupDone")}</span>
                ) : dueToday ? (
                  <span className="text-xs font-semibold text-amber-600">{tw("todoToday")}</span>
                ) : (
                  <span className="text-xs font-medium text-emerald-600">{tw("doneToday")}</span>
                )}
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                <div
                  className="h-full rounded-full bg-amber-400"
                  style={{
                    width: `${Math.round(
                      (Math.min(dailyChecks.length, progress.targetDays) /
                        progress.targetDays) *
                        100,
                    )}%`,
                  }}
                />
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">{tw("keywords")}</p>
            {keywords.length > 0 ? (
              <>
                <p className="text-[13px] leading-snug text-slate-500">
                  {tw("keywordsHelp", { platform: compte.plateforme })}
                </p>
                <div className="flex flex-wrap gap-2 pt-0.5">
                  {keywords.map((k) => {
                    const ok = copie === k;
                    return (
                      <button
                        key={k}
                        type="button"
                        onClick={() => copier(k)}
                        aria-label={tw("copyKeyword", { k })}
                        className={cn(
                          "inline-flex h-10 items-center gap-1.5 rounded-full border text-sm font-medium transition-colors",
                          ok
                            ? "border-emerald-300 bg-emerald-50 pr-3.5 pl-3 text-emerald-700"
                            : "border-slate-200 bg-slate-50 pr-3 pl-3.5 text-slate-900 hover:bg-slate-100",
                        )}
                      >
                        {ok && <CheckIcon className="size-3.5 text-emerald-600" aria-hidden />}
                        {k}
                        {!ok && <CopyIcon className="size-3.5 text-slate-400" aria-hidden />}
                      </button>
                    );
                  })}
                </div>
              </>
            ) : compte.warmupKeywordsSource === "pays-sans-liste" && compte.targetCountry ? (
              <p
                data-testid="warmup-keywords-prep"
                className="flex items-center gap-2.5 text-sm leading-snug text-slate-600"
              >
                <ClockIcon className="size-4 shrink-0 text-slate-400" aria-hidden />
                {tw("keywordsPrep", { pays: paysPour(compte.targetCountry) })}
              </p>
            ) : peutChoisirPays ? (
              <div
                data-testid="warmup-keywords-need-country"
                className="flex flex-col gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3.5"
              >
                <p className="text-sm leading-snug text-amber-800">{tw("keywordsNeedCountry")}</p>
                <AudienceCountryPicker
                  value={null}
                  onChange={handleChoisirPays}
                  plusChoisis={pays?.plusChoisis ?? []}
                  trigger={
                    <Button type="button" className="self-start">
                      <MapPinIcon className="mr-2 size-4" aria-hidden />
                      {tw("chooseCountry")}
                    </Button>
                  }
                />
              </div>
            ) : (
              <p className="text-sm text-slate-400">{tw("keywordsWait")}</p>
            )}
          </div>

          {protocol && protocol.instructions.trim().length > 0 && (
            <div className="space-y-1.5">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">{tw("instructions")}</p>
              <SimpleMarkdown content={protocol.instructions} />
            </div>
          )}

          {/* Bouton du check quotidien — masqué une fois le warmup terminé
              (plus de check à poser ; markWarmupCheck refuse de toute façon) et
              en lecture seule (admin view-as : aucune action exécutable). */}
          {!warmupDone && !readOnly && (
            <Button
              onClick={handleCheck}
              disabled={submitting || doneToday}
              className="w-full"
            >
              {submitting ? (
                <Loader2Icon className="mr-2 size-4 animate-spin" />
              ) : (
                <CheckCircle2Icon className="mr-2 size-4" />
              )}
              {doneToday ? tw("todayDoneBtn") : tw("todayBtn")}
            </Button>
          )}
          </div>
        ) : hasBio ? null : (
          <p className="text-sm text-slate-500">
            {t("comptes.nothingToday", {
              status: tLabel(badge.inlineKey, badge.params),
            })}
          </p>
        )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
