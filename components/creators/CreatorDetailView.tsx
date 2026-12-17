"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation, useQuery } from "convex/react";
import {
  useProjectMutation,
  useProjectQuery,
  useProjectQueryEnVeille,
} from "@/components/project/use-project-convex";
import {
  useProject,
  useProjectPath,
  useProjectSlug,
} from "@/components/project/ProjectProvider";
import { viewAsBase } from "@/lib/view-as";
import { formatMoney } from "@/lib/format-rate";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  ActivityIcon,
  EyeIcon,
  FolderPlusIcon,
  KeyRoundIcon,
  LinkIcon,
  Loader2Icon,
  RefreshCwIcon,
  Trash2Icon,
  WalletIcon,
} from "lucide-react";
import {
  CREATOR_KINDS,
  resolveCreatorKind,
  type CreatorKind,
} from "@/convex/roles";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import {
  CREATOR_STATUS_ORDER,
  PAYMENT_METHOD_KEYS,
  creatorStatusBadge,
  type CreatorStatus,
} from "@/lib/creator-status";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui/tabs";
import { formatDateFr } from "@/convex/dateFr";
import { CreatorContractsSection } from "@/components/creators/CreatorContractsSection";
import { CreatorAvatar } from "@/components/creators/CreatorAvatar";
import { localTimeIn, shortZoneLabel } from "@/lib/creator-region";
import { EMPTY_ACTIVITY } from "@/convex/creatorActivity";
import { CopyableLink } from "./CopyableLink";
import { CreatorComptesSection } from "./CreatorComptesSection";
import { DeleteCreatorDialog } from "./DeleteCreatorDialog";
import { VideoReviewSkipCard } from "./VideoReviewSkipCard";
import {
  LOCALES,
  LOCALE_LABELS,
  DEFAULT_LOCALE,
  normalizeLocale,
  type Locale,
} from "@/i18n/locales";
import { utcOffsetLabel, zoneLabelWith, zoneLabelKey } from "@/lib/timezone-choices";
import { TimezonePicker, TZ_NONE } from "@/components/creators/TimezonePicker";
import { usePermissions } from "@/components/project/use-permissions";
import { canObserveCreatorSpace } from "@/lib/view-as-access";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useConvexError } from "@/lib/use-convex-error";

type Creator = NonNullable<FunctionReturnType<typeof api.creators.getCreator>>;
/** Conditions de rémunération — SECONDE lecture, gardée par `creators.pay_terms`.
 *  `null` = fiche introuvable côté serveur (même contrat que `getCreator`). */
type PayTerms = FunctionReturnType<typeof api.creators.getCreatorPayTerms>;

const PAYMENT_METHODS = ["sepa", "paypal", "usdt", "autre"] as const;
type PaymentMethod = (typeof PAYMENT_METHODS)[number];
const NONE = "__none__";

export function CreatorDetailView({
  creator,
  payTerms,
  canEditPayTerms,
}: {
  creator: Creator;
  payTerms: PayTerms;
  /** La personne connectée porte-t-elle `creators.pay_terms` ? Faux ⇒ la carte
   *  « Moyen de paiement » et la grille de bonus ne sont pas rendues du tout.
   *  Ce n'est PAS la barrière (le serveur refuse de toute façon) : c'est ce qui
   *  évite d'afficher des champs vides qu'on ne pourrait ni lire ni enregistrer. */
  canEditPayTerms: boolean;
}) {
  const showError = useConvexError();
  const loc = useIntlLocale();
  const tA = useTranslations("admin.creators.CreatorDetailView");
  const tZoneNs = useTranslations("admin.creators.timezone");
  const tKind = useTranslations("admin.creators.kind");
  const tStatus = useTranslations("admin.creators.status");
  const tPaymentNs = useTranslations("admin.creators.paymentMethod");
  const tPayment = (key: string) => tPaymentNs(key as Parameters<typeof tPaymentNs>[0]);
  // La table des fuseaux porte des clés `string` (module pur) : même compromis
  // documenté que `lib/use-label`.
  const tZone = (key: string) => tZoneNs(key as Parameters<typeof tZoneNs>[0]);
  // La grille de bonus lit les BARÈMES (`pricing.manage`) : deux droits, pas un.
  // Un manager peut porter `creators.pay_terms` sans `pricing.manage`.
  const droits = usePermissions();
  // Le bouton d'observation lit le RÔLE, pas un bloc de droits (cf
  // lib/view-as-access) : c'est la seule action de cette page dans ce cas.
  const peutObserver = canObserveCreatorSpace(droits);
  const peutLireBaremesGrille = droits.has("pricing.manage");
  const peutSupprimer = droits.has("creators.delete");
  const peutGererValidation = droits.has("review.manage");
  // Population de la fiche — décide du tarif affiché (et de rien d'autre ici).
  const kind = resolveCreatorKind(creator.kind);
  const router = useRouter();
  const projectPath = useProjectPath();
  const projectSlug = useProjectSlug();
  // Devise de paie DE LA CRÉATRICE (la sienne, sinon celle du projet — résolue
  // serveur) : tous ses montants s'affichent dedans (cf convex/payCurrency).
  const projectPayCurrency = useProject().project.payCurrency;
  const payCurrency = creator.payCurrency ?? projectPayCurrency;
  const update = useProjectMutation(api.creators.updateCreator);
  // Seconde écriture, gardée par `creators.pay_terms`. Appelée UNIQUEMENT si un
  // champ d'argent a bougé (cf. handleSave) : éditer un nom ne doit pas traverser
  // la garde financière.
  const updatePayTerms = useProjectMutation(api.creators.updateCreatorPayTerms);
  const regenerate = useProjectMutation(api.creators.regenerateInvitation);
  const generateResetLink = useProjectMutation(
    api.passwordReset.generatePasswordResetLink,
  );
  const [deleteOpen, setDeleteOpen] = useState(false);

  const [name, setName] = useState(creator.name);
  const [phone, setPhone] = useState(creator.phone ?? "");
  const [status, setStatus] = useState<CreatorStatus>(creator.status);
  const [paymentMethod, setPaymentMethod] = useState<string>(
    payTerms?.paymentMethod ?? NONE,
  );
  const [paymentDetails, setPaymentDetails] = useState(
    payTerms?.paymentDetails ?? "",
  );
  const [adminNotes, setAdminNotes] = useState(creator.adminNotes ?? "");
  // Langue SERVIE (compte, sinon fiche — cf getCreator). `null` = français
  // implicite : le <Select> affiche le défaut du produit.
  const [locale, setLocale] = useState<Locale>(
    normalizeLocale(creator.locale) ?? DEFAULT_LOCALE,
  );
  const [refSlug, setRefSlug] = useState(creator.refSlug ?? "");
  // FUSEAU de la créatrice. "" = à définir (le champ est effacé en base, et la
  // déduction depuis le pays de ses comptes reprend la main). On garde la valeur
  // STOCKÉE et non la valeur résolue : afficher la déduction dans le <Select>
  // ferait croire qu'elle est enregistrée, et le premier « Enregistrer » la
  // figerait en « admin » — une supposition promue en fait sans que personne
  // ne l'ait décidé.
  const [timezone, setTimezone] = useState(creator.timezone ?? "");
  // Provenance RÉSOLUE par le serveur (fiche, sinon pays des comptes). Servie et
  // non recalculée ici : la déduction lit les comptes, que cet écran n'a pas.
  const zoneInfo = useProjectQuery(api.creators.getCreatorTimezone, {
    id: creator._id,
  });
  // ─── CE QU'ELLE FAIT — l'en-tête chiffré ──────────────────────────────────
  // `getCreatorActivity` passe par les index de SA fiche (by_project_creator /
  // by_creator) : elle ne balaie pas le projet entier comme le fait la liste.
  const activite = useProjectQuery(api.creators.getCreatorActivity, {
    id: creator._id,
  });
  // `null` = fiche introuvable côté serveur. Inatteignable ici (le parent ne
  // rend cette vue que sur une fiche chargée), mais le contrat de la query
  // l'autorise : on le traite comme une activité VIDE. Le confondre avec le
  // chargement laisserait les gabarits gris tourner pour toujours.
  const stats = activite === undefined ? undefined : (activite ?? EMPTY_ACTIVITY);
  // Gains du cycle EN COURS. Bloc `payments.manage`, distinct de
  // `creators.pay_terms` : voir ce qu'une créatrice a gagné et fixer son tarif
  // ne sont pas le même droit. Sans lui, la case n'est pas rendue.
  const peutVoirGains = droits.has("payments.manage");
  const cycle = useProjectQuery(
    api.payments.getCreatorCurrentCycle,
    droits.skipUnless("payments.manage", { creatorId: creator._id }),
  );
  // Heure qu'il est CHEZ ELLE. Figée au rendu (pas de minuterie) : sur une fiche
  // qu'on ouvre pour la modifier, une horloge qui bat n'apporte rien.
  const heureLocale = zoneInfo?.timezone
    ? localTimeIn(zoneInfo.timezone, undefined, loc)
    : null;
  // Rien de stocké : le champ dit « non défini » ET ce qui sert en attendant.
  // Sans ça, le sélecteur affiche « Non défini » pendant que la pastille dit
  // « déduit du pays » — les deux sont vrais, mais ça se lit comme une
  // contradiction, et on ne sait pas quelle heure fait foi.
  const timezoneLabel =
    timezone !== ""
      ? zoneLabelWith(tZone, timezone)
      : zoneInfo?.timezone
        ? tA("nonDefiniDeduit", { value: zoneLabelWith(tZone, zoneInfo.timezone) })
        : tA("nonDefini");
  // Tarif de la personne — un seul des deux selon sa population (cf bloc JSX).
  const [population, setPopulation] = useState<string>(kind);
  const [tarif, setTarif] = useState(
    kind === "clipper"
      ? (payTerms?.clipRate?.toString() ?? "")
      : kind === "talent"
        ? (payTerms?.monthlyRetainer?.toString() ?? "")
        : "",
  );
  const [handleTiktok, setHandleTiktok] = useState(
    creator.handlesToCreate?.tiktok ?? "",
  );
  const [handleYoutube, setHandleYoutube] = useState(
    creator.handlesToCreate?.youtube ?? "",
  );
  const [handleInstagram, setHandleInstagram] = useState(
    creator.handlesToCreate?.instagram ?? "",
  );
  const [handleFacebook, setHandleFacebook] = useState(
    creator.handlesToCreate?.facebook ?? "",
  );
  const [handleSnapchat, setHandleSnapchat] = useState(
    creator.handlesToCreate?.snapchat ?? "",
  );
  const [saving, setSaving] = useState(false);
  // Lien de reset généré (affiché dans un dialog à copier). null = dialog fermé.
  const [resetToken, setResetToken] = useState<string | null>(null);
  const [generatingReset, setGeneratingReset] = useState(false);

  // Rattachement multi-projets : projets vers lesquels l'admin peut ajouter CE
  // créateur (ses projets admin, hors ceux où le créateur est déjà membre).
  // Réservé à un compte DÉJÀ finalisé (userId posé) — sinon c'est /join.
  const addableProjects = useQuery(
    api.creators.listAddableProjectsForCreator,
    creator.userId ? { creatorUserId: creator.userId } : "skip",
  );
  const addToProject = useMutation(api.creators.addCreatorToProject);
  const [addTarget, setAddTarget] = useState<string>("");
  const [adding, setAdding] = useState(false);

  async function handleAddToProject() {
    if (!creator.userId || !addTarget) return;
    setAdding(true);
    try {
      await addToProject({
        projectId: addTarget as Id<"projects">,
        creatorUserId: creator.userId,
      });
      toast.success(tA("createurRattacheAuProjet"));
      setAddTarget("");
    } catch (e) {
      toast.error(showError(e, tA("echecDuRattachementAuProjet")));
    } finally {
      setAdding(false);
    }
  }

  async function handleSave() {
    setSaving(true);
    try {
      await update({
        id: creator._id,
        name: name.trim(),
        phone,
        status,
        adminNotes,
        locale,
        // Vide = retirer la ref → la créatrice repasse « pas de ref
        // configurée » dans la section conversion, jamais à zéro.
        refSlug: refSlug.trim() === "" ? null : refSlug,
        // Vide = effacer le fuseau (retour à « à définir »), jamais un repli
        // sur Paris. Écrire ici pose la provenance « admin » côté serveur.
        timezone: timezone === "" ? null : timezone,
        handlesToCreate: {
          tiktok: handleTiktok.trim() || undefined,
          youtube: handleYoutube.trim() || undefined,
          instagram: handleInstagram.trim() || undefined,
          facebook: handleFacebook.trim() || undefined,
          snapchat: handleSnapchat.trim() || undefined,
        },
        // Population — n'est envoyée QUE si elle change : le serveur refuse la
        // bascule sur une fiche qui a déjà des comptes, des publications ou des
        // lignes de paie, et l'envoyer inutilement ferait échouer une simple
        // édition de nom sur une fiche non vierge.
        ...(population !== kind
          ? { kind: population as "partner" | "talent" | "clipper" }
          : {}),
      });
      // ── SECONDE ÉCRITURE : la rémunération, derrière sa propre garde ────────
      // Envoyée UNIQUEMENT si un de ces champs a bougé. Deux raisons :
      //   1. éditer un nom ne doit pas traverser la garde financière — sinon un
      //      manager sans `creators.pay_terms` ne pourrait plus rien enregistrer ;
      //   2. les deux écritures ne sont pas atomiques (deux mutations Convex) :
      //      moins on déclenche la seconde, moins on expose une réussite
      //      partielle. Le prix du découpage, assumé.
      // Vide = retirer le tarif (null), pas « 0 » : un tarif absent et un tarif
      // nul ne veulent pas dire la même chose — sans tarif, aucune ligne de paie
      // n'est créée du tout.
      const methodeVoulue =
        paymentMethod === NONE ? undefined : (paymentMethod as PaymentMethod);
      const tarifVoulu = tarif.trim() === "" ? null : Number(tarif);
      const argentChange =
        canEditPayTerms &&
        methodeVoulue !== (payTerms?.paymentMethod ?? undefined) ||
        paymentDetails !== (payTerms?.paymentDetails ?? "") ||
        (kind === "clipper" && tarifVoulu !== (payTerms?.clipRate ?? null)) ||
        (kind === "talent" && tarifVoulu !== (payTerms?.monthlyRetainer ?? null));
      if (argentChange) {
        await updatePayTerms({
          id: creator._id,
          paymentMethod: methodeVoulue,
          paymentDetails,
          ...(kind === "clipper" ? { clipRate: tarifVoulu } : {}),
          ...(kind === "talent" ? { monthlyRetainer: tarifVoulu } : {}),
        });
      }
      toast.success(tA("createurMisAJour"));
    } catch (e) {
      toast.error(showError(e, tA("echecDeLaMiseA")));
    } finally {
      setSaving(false);
    }
  }

  async function handleRegenerate() {
    try {
      await regenerate({ creatorId: creator._id });
      toast.success(tA("nouveauLienGenereLAncien"));
    } catch (e) {
      toast.error(showError(e, tA("echecDeLaGenerationDu")));
    }
  }

  async function handleGenerateReset() {
    setGeneratingReset(true);
    try {
      const { token } = await generateResetLink({ creatorId: creator._id });
      setResetToken(token);
    } catch (e) {
      toast.error(showError(e, tA("echecDeLaGenerationDu2")));
    } finally {
      setGeneratingReset(false);
    }
  }

  // Fuseau : une heure n'a d'autorité que si la personne l'a confirmée. Sinon
  // la pastille passe en ambre et la provenance reste au survol (la fiche la
  // détaille en toutes lettres dans le formulaire, plus bas).
  const zoneConfirmee = zoneInfo?.source === "confirmed";
  const zoneCourte = zoneInfo?.timezone
    ? shortZoneLabel(
        zoneInfo.timezone,
        zoneLabelKey(zoneInfo.timezone) === null
          ? undefined
          : zoneLabelWith(tZone, zoneInfo.timezone),
      )
    : null;

  return (
    <>
      {/* ─── IDENTITÉ ───────────────────────────────────────────────────────
          Le nom en titre de page, l'adresse et l'ancienneté en ligne de
          contexte. « Voir son espace » — l'action la plus utilisée de cette
          page — vit sur la carte d'identité, comme le « Ouvrir » de la
          maquette. Les actions rares (mot de passe, autres projets) sont dans
          l'onglet « Accès ». */}
      <AdminPageHeader
        title={creator.name}
        subtitle={
          <span className="jv-createurs-sub">
            <span>{creator.email}</span>
            <span className="sep">·</span>
            <span>{tA("ajouteLe", { date: formatDateFr(creator.createdAt, loc) })}</span>
          </span>
        }
      />

      {creator.deletionRequest && (
        <DeletionRequestBanner request={creator.deletionRequest} />
      )}

      <section className="row">
        <article className="mesh jv-createurs-hero">
          <svg className="grain" aria-hidden="true">
            <filter id="jvCreateurGrain">
              <feTurbulence type="fractalNoise" baseFrequency=".85" numOctaves={3} stitchTiles="stitch" />
              <feColorMatrix type="saturate" values="0" />
            </filter>
            <rect width="100%" height="100%" filter="url(#jvCreateurGrain)" />
          </svg>
          <div className="mh">
            <span className="mic jv-createurs-face">
              <CreatorAvatar
                name={creator.name}
                avatarUrl={activite?.avatarUrl ?? null}
                className="size-full bg-transparent text-current"
              />
            </span>
            <div className="min-w-0">
              <h2>{tStatus(creatorStatusBadge(creator.status).key)}</h2>
              <p>
                {tKind(kind)} · {LOCALE_LABELS[locale]}
                {heureLocale ? tA("heureChezElle", { heure: heureLocale }) : ""}
              </p>
            </div>
          </div>
          <div className="mb">
            {/* Ligne d'état : l'heure qu'il est CHEZ LUI. Le fuseau décide de
                la date de ses checks de warmup — sa PROVENANCE l'accompagne,
                en ambre tant qu'il ne l'a pas confirmé. */}
            <div>
              <div className="mbig">
                {heureLocale ?? "—"}
                {zoneCourte && <em>{zoneCourte}</em>}
              </div>
              <div className="jv-createurs-tags mt-2.5">
                {zoneInfo?.timezone ? (
                  <span
                    className={cn("mchip", !zoneConfirmee && "w")}
                    title={
                      zoneConfirmee
                        ? zoneInfo.timezone + ` ${tA("confirmeParElle2")}`
                        : zoneInfo.timezone + ` ${tA("aConfirmer")}`
                    }
                  >
                    {zoneConfirmee ? tA("heureLocale") : tA("fuseauAConfirmer")}
                  </span>
                ) : (
                  <span className="mchip w">{tA("fuseauNonRenseigne")}</span>
                )}
              </div>
            </div>
            {/* Voir l'espace du créateur tel qu'il le voit, en LECTURE SEULE
                (scopé projet, vérifié serveur). N'agit jamais en son nom.

                Affiché à qui peut l'ouvrir : `creators.read`, le MÊME bloc que
                la garde serveur (`requireCreatorObservable`). Avant le
                12/09/2026 la garde lisait le RÔLE et le bouton n'avait aucune
                condition — une manageuse cliquait et tombait sur un refus. Les
                écrans de GAINS de l'espace observé restent, eux, derrière
                `payments.manage`. */}
            {peutObserver && (
              <Link
                href={viewAsBase(projectSlug, creator._id)}
                className="wp"
                data-testid="view-as-creator"
              >
                <EyeIcon aria-hidden className="size-[18px]" />
                {tA("voirSonEspace")}
              </Link>
            )}
          </div>
        </article>

        {/* ─── CE QU'IL FAIT ────────────────────────────────────────────────
            Ces chiffres viennent de `getCreatorActivity` (comptes,
            publications, dernier post) et de `getCreatorCurrentCycle` (gains
            du cycle, sous `payments.manage`) : le montant du cycle domine
            quand on a le droit de le voir. `null` = encore en chargement : un
            gabarit gris plutôt qu'un zéro, qui se lirait comme une réponse. */}
        <article className="card jv-createurs-stats">
          <div className="ch">
            <span className="cti">
              {peutVoirGains ? (
                <WalletIcon className="i" aria-hidden />
              ) : (
                <ActivityIcon className="i" aria-hidden />
              )}
              {peutVoirGains ? tA("cycleEnCours") : tA("activite")}
            </span>
          </div>
          {peutVoirGains && (
            <div className="kl">
              {cycle === undefined ? (
                <Skeleton className="h-14 w-56 rounded-2xl" />
              ) : (
                <span className="big">
                  {cycle === null
                    ? "—"
                    : formatMoney(cycle.totalDue, cycle.currency ?? payCurrency, loc)}
                </span>
              )}
              {cycle !== undefined && (
                <span className="mut">
                  {cycle
                    ? formatDateFr(cycle.cycleStart, loc) + " → " + formatDateFr(cycle.cycleEnd, loc)
                    : tA("aucunCycle")}
                </span>
              )}
            </div>
          )}
          <div className="tiles">
            <Chiffre
              libelle={tA("comptes")}
              valeur={stats === undefined ? null : String(stats.comptes)}
            />
            <Chiffre
              libelle={tA("publications")}
              valeur={stats === undefined ? null : String(stats.publications)}
            />
            <Chiffre
              libelle={tA("dernierPost")}
              valeur={
                stats === undefined
                  ? null
                  : stats.lastPostAt === null
                    ? "—"
                    : formatDateFr(stats.lastPostAt, loc)
              }
              detail={stats?.lastPostAt === null ? tA("jamaisPublie") : undefined}
            />
          </div>
        </article>
      </section>

      <Tabs defaultValue="profil" className="jv-createurs-tabs">
        <TabsList className="max-w-full flex-wrap justify-start group-data-horizontal/tabs:h-auto">
          <TabsTrigger value="profil">{tA("profil")}</TabsTrigger>
          <TabsTrigger value="activite">{tA("activite")}</TabsTrigger>
          {canEditPayTerms && (
            <TabsTrigger value="remuneration">{tA("remuneration")}</TabsTrigger>
          )}
          <TabsTrigger value="acces">{tA("accesProjets")}</TabsTrigger>
        </TabsList>

        {/* ── PROFIL ──────────────────────────────────────────────────────
            Deux colonnes : l'identité et ses notes à gauche, les réglages de
            flux (population, validation, @ à créer) à droite. Un seul
            « Enregistrer » pour les deux, sous la grille. */}
        <TabsContent value="profil" className="flex flex-col gap-4">
          <div className="row">
            <div className="jv-createurs-col jv-createurs-c1">
              <section className="card">
                <div className="ch">
                  <h2 className="cti">{tA("informations")}</h2>
                </div>
                <div className="jv-createurs-form">
                  <div className="jv-createurs-f">
                    <Label htmlFor="name">{tA("nom")}</Label>
                    <Input
                      id="name"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                    />
                  </div>
                  <div className="jv-createurs-f">
                    <Label htmlFor="email">{tA("email")}</Label>
                    <Input id="email" value={creator.email} readOnly disabled />
                  </div>
                  <div className="jv-createurs-f">
                    <Label htmlFor="phone">{tA("telephone")}</Label>
                    <Input
                      id="phone"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                    />
                  </div>
                  <div className="jv-createurs-f">
                    <Label htmlFor="status">{tA("statut")}</Label>
                    <Select
                      value={status}
                      onValueChange={(v) => v && setStatus(v as CreatorStatus)}
                    >
                      <SelectTrigger id="status" className="w-full" aria-label={tA("statut")}>
                        <SelectValue>
                          {tStatus(creatorStatusBadge(status).key)}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {CREATOR_STATUS_ORDER.map((s) => (
                          <SelectItem key={s} value={s}>
                            {tStatus(creatorStatusBadge(s).key)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {/*
                      Dit l'automatisme AVANT qu'il se produise : sans cette ligne,
                      un statut qu'on vient de poser à la main change tout seul
                      quelques minutes plus tard, et rien à l'écran ne dit pourquoi.
                      Affichée seulement en onboarding — c'est le seul statut que
                      la validation d'un compte fait bouger.
                    */}
                    {status === "onboarding" && (
                      <p className="jv-createurs-help">
                        {tA("passeEnActifAutomatiquementDes")}
                      </p>
                    )}
                  </div>
                  {/*
                    Langue de la fiche — le FILET quand une invitation est partie dans
                    la mauvaise langue. `updateCreator` acceptait déjà l'argument ;
                    aucun formulaire ne l'exposait, si bien qu'un créateur invité en
                    français par erreur ne pouvait être corrigé que par lui-même.

                    Elle sert AVANT que le compte existe (l'e-mail d'invitation part
                    quand `creators.userId` est encore undefined). Une fois le compte
                    créé, la changer ici change AUSSI la langue de son espace
                    (`updateCreator` réécrit `users.locale`). Le champ part de la
                    langue réellement servie (`getCreator`), si bien qu'enregistrer
                    un autre champ ne touche pas la langue qu'elle s'est choisie.
                  */}
                  <div className="jv-createurs-f">
                    <Label htmlFor="creator-locale">{tA("langue")}</Label>
                    <Select
                      value={locale}
                      onValueChange={(v) => v && setLocale(v as Locale)}
                    >
                      <SelectTrigger id="creator-locale" className="w-full" aria-label={tA("langue")}>
                        <SelectValue>{LOCALE_LABELS[locale]}</SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {LOCALES.map((l) => (
                          <SelectItem key={l} value={l}>
                            {LOCALE_LABELS[l]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <p className="jv-createurs-help">{tA("langueDesEMailsDe")}</p>
                  </div>
                  {/*
                    FUSEAU HORAIRE — « quel jour est-il pour elle ? ».

                    Ce champ ne décore pas : il décide de la date des checks de warmup,
                    donc du compteur de jours manqués. Avant lui, tout tournait sur la
                    journée UTC et une créatrice qui cochait à 21 h à New York perdait
                    un jour de chauffe (cf docs/diagnostic-fuseaux.md).

                    La PROVENANCE est affichée à côté de la valeur, exprès : dans six
                    mois, il faut pouvoir lire une fiche et savoir si America/New_York
                    est un FAIT (elle l'a confirmé) ou une SUPPOSITION (déduit du pays
                    de ses comptes). « à confirmer » tant que ce n'est pas elle.
                  */}
                  <div className="jv-createurs-f">
                    <div className="flex flex-wrap items-center gap-2">
                      <Label htmlFor="creator-timezone">{tA("fuseauHoraire")}</Label>
                      {zoneInfo && zoneInfo.timezone !== null && (
                        <span className={cn("tg", zoneConfirmee ? "g" : "a")}>
                          {zoneInfo.source === "confirmed"
                            ? tA("confirmeParElle")
                            : zoneInfo.source === "admin"
                              ? tA("saisiAConfirmer")
                              : zoneInfo.stored
                                ? tA("deduitPuisFigeAConfirmer")
                                : tA("deduitDuPaysAConfirmer")}
                        </span>
                      )}
                      {zoneInfo && zoneInfo.timezone === null && (
                        <span className="tg jv-createurs-tn">{tA("aDefinir")}</span>
                      )}
                    </div>
                    <TimezonePicker
                      id="creator-timezone"
                      value={timezone === "" ? TZ_NONE : timezone}
                      onChange={(v) => setTimezone(v === TZ_NONE ? "" : v)}
                    />
                    <p className="jv-createurs-help">
                      {tA("sertDeReferenceAuxDates")}
                      {/*
                        DEUX états très différents sous le même mot « déduit », et
                        l'admin doit savoir lequel : une valeur FIGÉE ne se corrigera
                        plus toute seule, il faut agir. Sans cette distinction, une
                        fiche gelée sur un mauvais fuseau ressemble à une fiche en
                        attente, et personne n'y touche jamais.
                      */}
                      {zoneInfo?.stored && zoneInfo.source === "inferred" && (
                        <>
                          {" "}
                          <strong>{zoneInfo.timezone}</strong>{" "}{tA("aEteDeduitDuPays")}{" "}<strong>{tA("fige")}</strong>{" "}{tA("aSonPremierCheckDe")}
                        </>
                      )}
                      {zoneInfo?.timezone && !zoneInfo.stored && (
                        <>
                          {" "}{tA("enAttendant")}{" "}<strong>{zoneInfo.timezone}</strong>{" "}{tA("estDeduitDuPaysDe")}
                        </>
                      )}
                    </p>
                  </div>
                </div>
              </section>

              <section className="card">
                <div className="ch">
                  <h2 className="cti">{tA("attributionSnytchCo")}</h2>
                </div>
                <div className="jv-createurs-f">
                  <Label htmlFor="ref-slug">{tA("refDuCheminCourt")}</Label>
                  <Input
                    id="ref-slug"
                    maxLength={64}
                    placeholder={tA("refPlaceholder")}
                    value={refSlug}
                    onChange={(e) => setRefSlug(e.target.value)}
                  />
                  <p className="jv-createurs-help">{tA("laCleDAttributionDes")}</p>
                </div>
              </section>

              <section className="card">
                <div className="ch">
                  <h2 className="cti">{tA("notesAdmin")}</h2>
                </div>
                <Textarea
                  value={adminNotes}
                  onChange={(e) => setAdminNotes(e.target.value)}
                  rows={4}
                  placeholder={tA("notesInternesNonVisiblesPar")}
                />
              </section>
            </div>

            <div className="jv-createurs-col jv-createurs-c2">
              <section className="card">
                <div className="ch">
                  <h2 className="cti">{tA("population")}</h2>
                </div>
                <p className="jv-createurs-desc">{tA("corrigeUneInvitationFaiteAvec")}</p>
                <div className="jv-createurs-f">
                  <Label htmlFor="population">{tA("population")}</Label>
                  <Select
                    value={population}
                    onValueChange={(v) => v && setPopulation(v)}
                  >
                    <SelectTrigger id="population" className="w-full" aria-label={tA("population")}>
                      <SelectValue>{tKind(population as CreatorKind)}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {CREATOR_KINDS.map((k) => (
                        <SelectItem key={k} value={k}>
                          {tKind(k)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {population !== kind && (
                    <p className="jv-createurs-help w">
                      {tA("changeraAussiLEspaceAuquel")}
                    </p>
                  )}
                </div>
              </section>

              {/* Publier sans validation : flux partenaire, et réservé à qui peut
                  valider (le serveur garde `review.manage` de toute façon). */}
              {kind === "partner" && peutGererValidation && (
                <VideoReviewSkipCard
                  creatorId={creator._id}
                  enabled={creator.skipVideoReview}
                />
              )}

              {/*
                BLOCS PARTENAIRE. Les @ à créer et la grille de paliers relèvent du flux
                partenaire : un talent ne crée aucun compte, un clippeur est payé au clip.
                Les afficher chez eux donnait des champs qui ne servent à rien et qui
                laissent croire qu'ils comptent.
              */}
              {kind === "partner" && (
                <section className="card">
                  <div className="ch">
                    <h2 className="cti">{tA("aCreerParReseau")}</h2>
                  </div>
                  <p className="jv-createurs-desc">{tA("leOuLesQueCe")}</p>
                  <div className="jv-createurs-form">
                    {(
                      [
                        ["handle-tiktok", tA("tiktokACreer"), handleTiktok, setHandleTiktok],
                        ["handle-youtube", tA("youtubeACreer"), handleYoutube, setHandleYoutube],
                        ["handle-instagram", tA("instagramACreer"), handleInstagram, setHandleInstagram],
                        ["handle-facebook", tA("facebookACreer"), handleFacebook, setHandleFacebook],
                        ["handle-snapchat", tA("snapchatACreer"), handleSnapchat, setHandleSnapchat],
                      ] as const
                    ).map(([id, libelle, valeur, poser]) => (
                      <div key={id} className="jv-createurs-f">
                        <Label htmlFor={id}>{libelle}</Label>
                        <Input
                          id={id}
                          maxLength={64}
                          placeholder="@…"
                          value={valeur}
                          onChange={(e) => poser(e.target.value)}
                        />
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Zone de danger — suppression définitive (cascade opérationnelle,
                  historique conservé sous le nom du créateur). */}
              {peutSupprimer && (
                <section className="card jv-createurs-danger">
                  <div className="ch">
                    <h2 className="cti">{tA("zoneDeDanger")}</h2>
                  </div>
                  <p className="jv-createurs-desc">
                    {tA("supprimeDefinitivementCeCreateurSes")}
                  </p>
                  <div>
                    <button
                      type="button"
                      className="ol jv-createurs-neg"
                      onClick={() => setDeleteOpen(true)}
                    >
                      <Trash2Icon aria-hidden />
                      {tA("supprimerLeCreateur")}
                    </button>
                  </div>
                </section>
              )}
            </div>
          </div>

          <div className="jv-createurs-save">
            <button
              type="button"
              className="wp pp"
              onClick={handleSave}
              disabled={saving}
            >
              {saving && <Loader2Icon className="size-4 animate-spin" aria-hidden />}
              {tA("enregistrer")}
            </button>
          </div>
        </TabsContent>

        {/* ── ACTIVITÉ ────────────────────────────────────────────────────
            Ses comptes, sous son nom. Les deux cartes « Bientôt disponible »
            (Assignments, Paiements) sont retirées : l'en-tête chiffré ci-dessus
            répond à ce qu'elles promettaient depuis des mois. */}
        <TabsContent value="activite" className="flex flex-col gap-4">
          <CreatorComptesSection creatorId={creator._id} />
        </TabsContent>

        {/* ── RÉMUNÉRATION ────────────────────────────────────────────────
            L'onglet EST le découpage du droit `creators.pay_terms`, qui a déjà
            sa propre query serveur. Sans le droit, il n'existe pas — plutôt
            qu'une carte manquante au milieu d'une pile. */}
        {canEditPayTerms && (
          <TabsContent value="remuneration" className="flex flex-col gap-4">
            <div className="row">
              <div className="jv-createurs-col jv-createurs-c1">
                <section className="card">
                  <div className="ch">
                    <h2 className="cti">{tA("moyenDePaiement")}</h2>
                  </div>
                  <div className="jv-createurs-form">
                    <div className="jv-createurs-f">
                      <Label htmlFor="paymentMethod">{tA("methode")}</Label>
                      <Select
                        value={paymentMethod}
                        onValueChange={(v) => v && setPaymentMethod(v)}
                      >
                        <SelectTrigger id="paymentMethod" className="w-full" aria-label={tA("methodeDePaiement")}>
                          <SelectValue>
                            {paymentMethod === NONE
                              ? tA("nonDefini")
                              : tPayment(PAYMENT_METHOD_KEYS[paymentMethod])}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={NONE}>{tA("nonDefini")}</SelectItem>
                          {PAYMENT_METHODS.map((m) => (
                            <SelectItem key={m} value={m}>
                              {tPayment(PAYMENT_METHOD_KEYS[m])}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="jv-createurs-f">
                      <Label htmlFor="paymentDetails">{tA("coordonnees")}</Label>
                      <Input
                        id="paymentDetails"
                        placeholder={tA("ibanEmailPaypalAdresseUsdt")}
                        value={paymentDetails}
                        onChange={(e) => setPaymentDetails(e.target.value)}
                      />
                    </div>
                    {/*
                      TARIF — par personne, donc ici, à côté de la façon dont ON LA PAIE.
                      Un seul champ, celui de sa population : un partenaire n'en a aucun
                      (il est au fixe/CPM/paliers, réglés par une grille de pricing).
                    */}
                    {(kind === "clipper" || kind === "talent") && (
                      <div className="jv-createurs-f">
                        <Label htmlFor="tarif">
                          {kind === "clipper"
                            ? tA("tarifParClip")
                            : tA("forfaitMensuel")}
                        </Label>
                        <Input
                          id="tarif"
                          type="number"
                          min={0}
                          step="0.01"
                          inputMode="decimal"
                          placeholder={tA("nonDefini")}
                          value={tarif}
                          onChange={(e) => setTarif(e.target.value)}
                        />
                        {/* La RÈGLE, écrite là où on règle le montant — pour pouvoir la
                            montrer à quelqu'un qui la conteste, sans avoir à retrouver
                            une conversation. Elle est vraie contre le moteur : les mois
                            dus se calculent dans convex/talentRetainer.monthsDue. */}
                        <p className="jv-createurs-help">
                          {kind === "clipper"
                            ? tA("figeSurChaqueClipAu")
                            : tA("forfaitMensuelMoisDEntree")}
                        </p>
                      </div>
                    )}
                  </div>
                </section>
                {kind === "partner" && peutLireBaremesGrille && (
                  <BonusGridSection
                    creatorId={creator._id}
                    current={payTerms?.bonusPricingId ?? null}
                    currency={payCurrency}
                  />
                )}
              </div>
              {/* Le contrat signé — rangé avec les conditions, pas avec l'identité :
                  il énonce le tarif négocié, il relève donc du même droit
                  (`creators.pay_terms`) que le reste de cet onglet. Toutes
                  populations : un talent et un clippeur signent aussi. */}
              <div className="jv-createurs-col jv-createurs-c2">
                <CreatorContractsSection creatorId={creator._id} />
              </div>
            </div>
          </TabsContent>
        )}

        {/* ── ACCÈS & PROJETS ─────────────────────────────────────────────
            Trois actions RARES rangées ensemble : lien d'activation, remise à
            zéro du mot de passe, rattachement à un autre projet. */}
        <TabsContent value="acces" className="flex flex-col gap-4">
          <div className="row">
            {/* Lien d'invitation — uniquement tant que le créateur est "invited". */}
            {creator.invitation && (
              <section className="card jv-createurs-acc">
                <div className="ch">
                  <h2 className="cti">
                    <LinkIcon className="i" aria-hidden />
                    {tA("lienDActivation")}
                  </h2>
                </div>
                <p className="jv-createurs-desc">
                  {tA("expireLeRegenereLeS", { date: new Date(creator.invitation.expiresAt).toLocaleDateString(
                    loc,
                  ) })}
                </p>
                <CopyableLink token={creator.invitation.token} />
                <div>
                  <button type="button" className="ol" onClick={handleRegenerate}>
                    <RefreshCwIcon aria-hidden />
                    {tA("regenererLeLien")}
                  </button>
                </div>
              </section>
            )}
            {/* Reset mot de passe — uniquement pour un compte DÉJÀ finalisé (userId
                posé). Pour un compte encore "invited", c'est le lien d'activation
                ci-dessus qui s'applique. */}
            {creator.userId && (
              <section className="card jv-createurs-acc">
                <div className="ch">
                  <h2 className="cti">
                    <KeyRoundIcon className="i" aria-hidden />
                    {tA("motDePasse")}
                  </h2>
                </div>
                <p className="jv-createurs-desc">{tA("leCreateurAPerduSon")}</p>
                <div className="mt-auto">
                  <button
                    type="button"
                    className="ol"
                    onClick={handleGenerateReset}
                    disabled={generatingReset}
                  >
                    {generatingReset ? (
                      <Loader2Icon className="animate-spin" aria-hidden />
                    ) : (
                      <KeyRoundIcon aria-hidden />
                    )}
                    {tA("reinitialiserLeMotDePasse")}
                  </button>
                </div>
              </section>
            )}
            {/* Multi-projets — rattacher CE compte créateur à un autre projet (même
                login). Uniquement pour un compte DÉJÀ finalisé (userId posé) : pour un
                créateur jamais inscrit, c'est le lien d'invitation /join qui crée le
                compte. */}
            {creator.userId && (
              <section className="card jv-createurs-acc">
                <div className="ch">
                  <h2 className="cti">
                    <FolderPlusIcon className="i" aria-hidden />
                    {tA("autresProjets")}
                  </h2>
                </div>
                <p className="jv-createurs-desc">{tA("rattacheCeCreateurMemeCompte")}</p>
                {addableProjects === undefined ? (
                  <p className="text-[14.5px] text-[var(--jv-tx3)]">{tA("chargement")}</p>
                ) : addableProjects.length === 0 ? (
                  <p className="text-[14.5px] text-[var(--jv-tx3)]">
                    {tA("aucunAutreProjetDisponibleDeja")}
                  </p>
                ) : (
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                    <div className="jv-createurs-f flex-1">
                      <Label htmlFor="add-project">{tA("projet")}</Label>
                      <Select
                        value={addTarget}
                        onValueChange={(v) => v && setAddTarget(v)}
                      >
                        <SelectTrigger id="add-project" className="w-full" aria-label={tA("projetCible")}>
                          <SelectValue placeholder={tA("choisirUnProjet")}>
                            {addTarget
                              ? addableProjects.find(
                                  (p) => p.projectId === addTarget,
                                )?.name
                              : tA("choisirUnProjet")}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          {addableProjects.map((p) => (
                            <SelectItem key={p.projectId} value={p.projectId}>
                              {p.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <button
                      type="button"
                      className="wp pp jv-createurs-h44 shrink-0"
                      onClick={handleAddToProject}
                      disabled={adding || !addTarget}
                    >
                      {adding ? (
                        <Loader2Icon className="animate-spin" aria-hidden />
                      ) : (
                        <FolderPlusIcon aria-hidden />
                      )}
                      {tA("ajouterAuProjet")}
                    </button>
                  </div>
                )}
              </section>
            )}
          </div>
        </TabsContent>
      </Tabs>

      <Dialog
        open={resetToken !== null}
        onOpenChange={(open) => !open && setResetToken(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{tA("lienDeReinitialisation")}</DialogTitle>
            <DialogDescription>
              {tA("envoieCeLienAuCreateur")}
            </DialogDescription>
          </DialogHeader>
          {resetToken && (
            <CopyableLink
              token={resetToken}
              // i18n-exempt: segment de route, pas du texte
              segment="reset-password"
              ariaLabel={tA("lienDeReinitialisation")}
            />
          )}
        </DialogContent>
      </Dialog>
      {/* Suppression = bloc `creators.delete`, décoché par défaut : le manager
          archive, il ne supprime pas. La zone de danger ET la modale partent
          ensemble — un bouton sans modale serait pire qu'aucun bouton. */}
      {peutSupprimer && <DeleteCreatorDialog
        creatorId={creator._id}
        creatorName={creator.name}
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        onDeleted={() => router.push(projectPath("/createurs"))}
      />}
    </>
  );
}

const NO_GRID = "__nogrid__";

/**
 * Grille de paliers de bonus du créateur (cumul de vues). L'admin choisit un
 * pricing dont les paliers s'appliquent ; voit le cumul + les paliers débloqués
 * (cash comptés, nature = récompenses dues).
 */
function BonusGridSection({
  creatorId,
  current,
  currency,
}: {
  creatorId: Id<"creators">;
  current: Id<"pricings"> | null;
  /** Devise de paie de la créatrice, threadée depuis CreatorDetailView. */
  currency?: string | null;
}) {
  const showError = useConvexError();
  const loc = useIntlLocale();
  const tr = useTranslations("admin.creators.BonusGridSection");
  // ⚠️ CES DEUX LECTURES SONT SOUS `pricing.manage`, PAS sous `creators.pay_terms`.
  // La section est rendue quand on peut éditer les conditions de rémunération —
  // mais lire la LISTE DES BARÈMES et le statut de paliers est un autre droit.
  // Sans cette garde, un manager qui aurait `creators.pay_terms` sans
  // `pricing.manage` verrait la fiche entière tomber.
  const droitsBonus = usePermissions();
  const pricings = useProjectQueryEnVeille(
    api.pricing.listPricings,
    droitsBonus.skipUnless("pricing.manage", {}),
  );
  const bonus = useProjectQuery(
    api.pricing.getCreatorBonusStatus,
    droitsBonus.skipUnless("pricing.manage", { creatorId }),
  );
  // La grille de bonus est de l'ARGENT : elle passe par la garde financière
  // (`creators.pay_terms`), jamais par `updateCreator`.
  const update = useProjectMutation(api.creators.updateCreatorPayTerms);
  const [saving, setSaving] = useState(false);

  async function setGrid(value: string) {
    setSaving(true);
    try {
      await update({
        id: creatorId,
        bonusPricingId: value === NO_GRID ? null : (value as Id<"pricings">),
      });
      toast.success(tr("grilleDeBonusMiseA"));
    } catch (e) {
      toast.error(showError(e, tr("echecDeLaMiseA")));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="card">
      <div className="ch">
        <h2 className="cti">{tr("bonusPaliersSurCumulDe")}</h2>
      </div>
      <p className="jv-createurs-desc">{tr("lesPaliersDuPricingChoisi")}</p>
      <div className="jv-createurs-f">
        <Label>{tr("grilleDePaliers")}</Label>
        <Select
          value={current ?? NO_GRID}
          onValueChange={(v) => v && !saving && setGrid(v)}
        >
          <SelectTrigger className="w-full" aria-label={tr("grilleDeBonus")}>
            <SelectValue>
              {current
                ? ((pricings ?? []).find((p) => p._id === current)?.name ??
                  tr("pricing"))
                : tr("aucune")}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NO_GRID}>{tr("aucune")}</SelectItem>
            {(pricings ?? []).map((p) => (
              <SelectItem key={p._id} value={p._id}>
                {/* Une grille dans une AUTRE devise que la créatrice se
                    signale : le serveur la refusera (une devise par
                    créatrice, cf convex/creatorPayCurrency). */}
                {p.currency && p.currency !== currency
                  ? `${p.name} · ${p.currency.toUpperCase()}`
                  : p.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {bonus && bonus.tiers.length > 0 && (
        <div className="jv-createurs-bonus">
          <p>
            {tr("cumul")}{" "}
            <b className="tabular-nums">
              {tr("vues", { value: bonus.cumulViews.toLocaleString(loc) })}
            </b>
          </p>
          {bonus.cashUnlockedTotal > 0 && (
            <p className="pos">
              {tr("cashDebloque", { amount: formatMoney(bonus.cashUnlockedTotal, currency, loc) })}
            </p>
          )}
          {bonus.natureUnlocked.length > 0 && (
            <p className="v">
              {tr("recompensesNatureDues", { value: bonus.natureUnlocked.map((r) => r.libelle).join(", ") })}
            </p>
          )}
          {bonus.nextTier && (
            <p>
              {tr("prochainPalierDansVues", { value: (bonus.viewsToNext ?? 0).toLocaleString(loc), value2: bonus.nextTier.rewardType === "cash"
                ? formatMoney(bonus.nextTier.montant ?? 0, currency, loc)
                : (bonus.nextTier.libelle ?? "") })}
            </p>
          )}
        </div>
      )}
    </section>
  );
}


/**
 * Une tuile de l'en-tête chiffré. `valeur === null` = encore en chargement : on
 * rend un gabarit gris plutôt qu'un zéro, qui se lirait comme une réponse.
 */
function Chiffre({
  libelle,
  valeur,
  detail,
}: {
  libelle: string;
  valeur: string | null;
  detail?: string;
}) {
  return (
    <div className="tile">
      <span className="tl">{libelle}</span>
      {valeur === null ? (
        <Skeleton className="h-7 w-16 rounded-lg" />
      ) : (
        <span className="tv">
          {valeur}
          {detail && <span className="tg jv-createurs-tn">{detail}</span>}
        </span>
      )}
    </div>
  );
}

/**
 * La créatrice a demandé la suppression de son compte depuis l'app (variante
 * B, cf convex/accountDeletion.ts) : plus de nouvelle mission, on lui verse
 * son dernier paiement, puis la fiche s'efface seule. Passé la date limite,
 * c'est qu'il reste un paiement à marquer payé : le cron attend.
 */
function DeletionRequestBanner({
  request,
}: {
  request: { requestedAt: number; payoutAt: number; deleteBy: number };
}) {
  const tA = useTranslations("admin.creators.CreatorDetailView");
  const loc = useIntlLocale();
  const [now] = useState(() => Date.now());
  const d = (ts: number) => formatDateFr(ts, loc);
  return (
    <div className="ban" role="status" data-testid="creator-deletion-banner">
      <span className="bic" aria-hidden="true">!</span>
      <p>
        {now > request.deleteBy
          ? tA("suppressionDemandeeEnRetard", {
              requested: d(request.requestedAt),
              deleteBy: d(request.deleteBy),
            })
          : tA("suppressionDemandee", {
              requested: d(request.requestedAt),
              payout: d(request.payoutAt),
              deleteBy: d(request.deleteBy),
            })}
      </p>
    </div>
  );
}
