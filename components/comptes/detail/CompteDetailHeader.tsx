"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  PencilIcon,
  CheckIcon,
  ExternalLinkIcon,
  MapPinIcon,
} from "lucide-react";
import { toast } from "sonner";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import { PlatformIcon } from "@/components/portal/PlatformGlyph";
import { StatutCompte } from "@/components/comptes/StatutCompte";
import { useProjectPath } from "@/components/project/ProjectProvider";
import { SnapshotAgeSelector } from "@/components/snapshot-age-selector/SnapshotAgeSelector";
import CompteDialog, { type Compte } from "@/components/comptes/CompteDialog";
import { CompteAdminActions } from "@/components/comptes/CompteAdminActions";
import {
  getEffectiveStatus,
  isWarmupCompleteForCompte,
} from "@/lib/compte-status";
import { RestartWarmupButton } from "./RestartWarmupButton";
import type { CountryCode } from "@/lib/countries";
import { CountryChoice, useGroupesPaysVise } from "@/components/warmup/CountryChoice";
import { usePays } from "@/components/warmup/use-pays";
import { usePermissions } from "@/components/project/use-permissions";
import { useProjectMutation, useProjectQuery } from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import { useConvexError } from "@/lib/use-convex-error";
import { compteProfileUrl } from "@/lib/compte-profile-url";
import { useTranslations } from "next-intl";

/**
 * Header de la vue détail compte : retour /comptes, handle + plateforme +
 * rattachement (créatrice propriétaire / gestionnaire), sélecteur de période
 * (global, pilote les Vues/Likes affichés), bouton d'édition (réouvre le
 * CompteDialog en mode edit) et menu ⋯ admin (réassigner / archiver /
 * supprimer, partagé avec la table /comptes).
 */
export function CompteDetailHeader({ compte }: { compte: Compte }) {
  const tr = useTranslations("admin.accounts.CompteDetailHeader");
  const [editOpen, setEditOpen] = useState(false);
  const projectPath = useProjectPath();
  const router = useRouter();

  const effStatus = getEffectiveStatus(compte);
  // Même lien que la table /comptes : le handle ouvre le VRAI compte.
  const profilUrl = compteProfileUrl(compte);
  const warmupComplete =
    effStatus === "warmup" &&
    compte.warmupStartedAt != null &&
    isWarmupCompleteForCompte(compte);
  // « Relancer le warmup » : pertinent pour un compte sorti d'échauffement
  // (actif), à valider (warmup terminé) ou shadowban. Masqué pendant un warmup
  // EN COURS (déjà en chauffe) et pour un compte archivé (réactiver d'abord).
  const canRestartWarmup =
    effStatus === "actif" || effStatus === "shadowban" || warmupComplete;

  return (
    <>
      <Link
        href={projectPath("/comptes")}
        aria-label={tr("retourAuxComptes")}
        className="jv-createurs-back"
      >
        <ChevronLeftIcon aria-hidden />
        {tr("comptes")}
      </Link>
      <AdminPageHeader
        className="jv-createurs-top"
        title={
          profilUrl === null ? (
            compte.handle
          ) : (
            <a
              href={profilUrl}
              target="_blank"
              rel="noopener noreferrer"
              title={tr("ouvrirSur", { plateforme: compte.plateforme })}
              className="group inline-flex max-w-full items-center gap-2.5 hover:underline hover:decoration-2 hover:underline-offset-[6px]"
            >
              <span className="truncate">{compte.handle}</span>
              <ExternalLinkIcon
                aria-hidden
                className="size-6 shrink-0 text-[var(--jv-tx3)] transition-colors group-hover:text-[var(--jv-tx)]"
              />
            </a>
          )
        }
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <span className="tg jv-createurs-tn gap-1.5">
              <PlatformIcon plateforme={compte.plateforme} size={13} />
              {compte.plateforme}
            </span>
            <StatutCompte compte={compte} />
            <PaysVise compte={compte} enChauffe={effStatus === "warmup"} />
            {/* Rattachement : propriétaire (créateur ou interne) + gestionnaire.
                Rendu lisible ici parce que c'est ce que « Réassigner… » (menu ⋯)
                modifie. */}
            <span className="ml-1" data-testid="compte-owner">
              {compte.creator ? (
                <>
                  {tr("creatrice")}{" "}
                  <span className="font-medium text-[var(--jv-tx)]">
                    {compte.creator.name}
                  </span>
                </>
              ) : (
                tr("compteInterne")
              )}
            </span>
            {compte.personne && (
              <span>
                · {tr("gerePar")}{" "}
                <span className="font-medium text-[var(--jv-tx)]">
                  {compte.personne.prenom} {compte.personne.nom}
                </span>
              </span>
            )}
            {warmupComplete && (
              <button
                type="button"
                className="sp go"
                onClick={() => setEditOpen(true)}
              >
                <CheckIcon aria-hidden />
                {tr("passerEnActif")}
              </button>
            )}
          </span>
        }
        actions={
          <>
            <SnapshotAgeSelector compact />
            {canRestartWarmup && (
              <RestartWarmupButton
                compteId={compte._id}
                plateforme={compte.plateforme}
              />
            )}
            <button
              type="button"
              className="ol"
              onClick={() => setEditOpen(true)}
            >
              <PencilIcon aria-hidden />
              {tr("modifierLeCompte")}
            </button>
            {/* Réassigner / Archiver / Supprimer — même menu que la table /comptes.
                Après suppression la fiche n'existe plus → retour à la liste. */}
            <CompteAdminActions
              compte={compte}
              onEdit={() => setEditOpen(true)}
              onDeleted={() => router.replace(projectPath("/comptes"))}
            />
          </>
        }
      />

      <CompteDialog
        mode="edit"
        compte={compte}
        open={editOpen}
        onOpenChange={setEditOpen}
      />
    </>
  );
}

/**
 * PASTILLE DU PAYS VISÉ (maquette WarmupDeclaration, 2026-12-10) : le pays, et
 * « choisi par le créateur » quand c'est lui qui l'a posé. Un clic la corrige :
 * le menu montre les pays qui ont une liste (et leurs mots-clés), puis ceux qui
 * n'en ont pas. Un compte EN CHAUFFE sans pays le dit (il ne reçoit aucun
 * mot-clé) ; hors chauffe, rien ne s'affiche, comme avant.
 */
function PaysVise({ compte, enChauffe }: { compte: Compte; enChauffe: boolean }) {
  const tr = useTranslations("admin.accounts.CompteDetailHeader");
  const tk = useTranslations("admin.accounts.WarmupKeywords");
  const pays = usePays();
  const showError = useConvexError();
  const droits = usePermissions();
  const peutCorriger = droits.has("accounts.manage");
  const listes = useProjectQuery(api.comptes.warmupKeywordListsForCompte, peutCorriger ? {} : "skip");
  const donner = useProjectMutation(api.comptes.donnerUnPays);
  const actuel = compte.targetCountry as string | undefined;
  const groupes = useGroupesPaysVise(listes, actuel);
  if (!actuel && !enChauffe) return null;

  const contenu = actuel ? (
    <>
      <span aria-hidden>{pays.drapeau(actuel)}</span>
      <span>{pays.nom(actuel)}</span>
      {compte.targetCountrySource === "creator" && (
        <span className="font-normal text-[var(--jv-tx3)]">{tr("choisiParLeCreateur")}</span>
      )}
    </>
  ) : (
    <>
      <MapPinIcon aria-hidden className="size-[15px]" />
      <span>{tr("aucunPaysVise")}</span>
    </>
  );
  const classe = actuel
    ? "inline-flex h-[30px] items-center gap-2 rounded-[9px] bg-[var(--jv-ctl)] pr-2.5 pl-[9px] text-sm font-medium text-[var(--jv-tx)]"
    : "inline-flex h-[30px] items-center gap-2 rounded-[9px] bg-[var(--jv-warn-bg)] pr-2.5 pl-[9px] text-sm font-medium text-[var(--jv-warn)] ring-1 ring-inset ring-[var(--jv-warn)]/40";

  if (!peutCorriger) {
    return (
      <span data-testid="compte-country-badge" className={classe} title={tr("paysCibleLabelInterneInformatif")}>
        {contenu}
      </span>
    );
  }
  return (
    <CountryChoice
      ariaLabel={tr("paysVise")}
      groups={groupes}
      autres={tk("autresPays")}
      onSelect={async (code) => {
        if (code === actuel) return;
        try {
          await donner({ id: compte._id, country: code as CountryCode });
          toast.success(tk("paysDonne", { handle: compte.handle }));
        } catch (e) {
          toast.error(showError(e, tk("uneErreurEstSurvenue")));
        }
      }}
      trigger={
        <button
          type="button"
          data-testid="compte-country-badge"
          title={tr("paysCibleLabelInterneInformatif")}
          className={`${classe} hover:brightness-95 aria-expanded:ring-[1.5px] aria-expanded:ring-[var(--jv-tx)]`}
        >
          {contenu}
          <ChevronDownIcon aria-hidden className="size-[15px] text-[var(--jv-tx3)]" />
        </button>
      }
    />
  );
}
