"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ChevronLeftIcon,
  PencilIcon,
  CheckIcon,
  ExternalLinkIcon,
} from "lucide-react";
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
import { countryLabel } from "@/lib/countries";
import { compteProfileUrl } from "@/lib/compte-profile-url";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";

/**
 * Header de la vue détail compte : retour /comptes, handle + plateforme +
 * rattachement (créatrice propriétaire / gestionnaire), sélecteur de période
 * (global, pilote les Vues/Likes affichés), bouton d'édition (réouvre le
 * CompteDialog en mode edit) et menu ⋯ admin (réassigner / archiver /
 * supprimer, partagé avec la table /comptes).
 */
export function CompteDetailHeader({ compte }: { compte: Compte }) {
  const loc = useIntlLocale();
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
            {compte.targetCountry && (
              <span
                data-testid="compte-country-badge"
                className="tg jv-createurs-tn"
                title={tr("paysCibleLabelInterneInformatif")}
              >
                {countryLabel(compte.targetCountry, loc)}
              </span>
            )}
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
