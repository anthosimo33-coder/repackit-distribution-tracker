"use client";

import {
  Suspense,
  memo,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useSearchParams } from "next/navigation";
import {
  useProjectQuery,
  useProjectMutation,
  useProjectQueryEnVeille,
} from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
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
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import {
  BanIcon,
  BellIcon,
  CalendarDaysIcon,
  CalendarIcon,
  ClapperboardIcon,
  ClipboardListIcon,
  FileTextIcon,
  ImagesIcon,
  ListIcon,
  Loader2Icon,
  LockIcon,
  RotateCcwIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  XIcon,
  Trash2Icon,
  TypeIcon,
  PlusIcon,
} from "lucide-react";
import { toast } from "sonner";
import type { Id } from "@/convex/_generated/dataModel";
import { AssignmentModelVideosDialog } from "@/components/admin/AssignmentModelVideosDialog";
import { AssignmentScriptDialog } from "@/components/admin/AssignmentScriptDialog";
import { EditScriptComboDialog } from "@/components/admin/EditScriptComboDialog";
import { EditBrickTextDialog } from "@/components/admin/EditBrickTextDialog";
import { LinkAssetFolderDialog } from "@/components/admin/LinkAssetFolderDialog";
import { AssignmentOverlayDialog } from "@/components/admin/AssignmentOverlayDialog";
import { AssignmentInstructionsDialog } from "@/components/admin/AssignmentInstructionsDialog";
import { AssignmentPostDateDialog } from "@/components/admin/AssignmentPostDateDialog";
import {
  CalendrierPublication,
  type CalendarStatusFilter,
} from "./_components/CalendrierPublication";
import { AssignmentAttachments } from "@/components/admin/AssignmentAttachments";
import { AssignmentDetailSheet } from "@/components/admin/AssignmentDetailSheet";
import {
  AssignmentsFilters,
  type AssignmentKindFilter,
} from "@/components/admin/AssignmentsFilters";
import {
  AssignmentMobileList,
  AssignmentRowMenu,
  MissionStatus,
  type AssignmentRowActions,
  type AssignmentRowGestures,
} from "@/components/admin/AssignmentMobileList";
import { ImposedComboBadge } from "@/components/admin/ImposedComboBadge";
import { CreatorAvatar } from "@/components/creators/CreatorAvatar";
import { PlatformLabel } from "@/components/PlatformLogo";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import { useProject } from "@/components/project/ProjectProvider";
import { useIsCompact } from "@/lib/use-media-query";
import {
  buildCampaignOptions,
  NO_CAMPAIGN,
  campaignTriggerLabel,
  matchesCampaignFilter,
  sanitizeCampaignSelection,
} from "@/lib/assignment-campaign-filter";
import { matchesSearch, searchTerms } from "@/lib/assignment-search";
import { buildCreatorOptions } from "@/lib/assignment-creator-filter";
import { debutDesMissionsRecentes, fusionnerPilotage } from "@/lib/pilotage-parts";
import {
  buildCountryOptions,
  matchesCountryFilter,
  NO_COUNTRY,
} from "@/lib/country-filter";
import { countryLabel } from "@/lib/countries";
import { canEditScriptCombo } from "@/lib/script-combo-edit";
import { canCancelAssignment, canDeleteAssignment } from "@/lib/assignment-delete";
import {
  AbandonMissionDialog,
  useRestoreAssignment,
} from "@/components/admin/AbandonMissionDialog";
import { DELETED_VIDEO_RETENTION_DAYS, hasSubmittedVideo } from "@/lib/assignment-video";
import {
  assignmentGroupKey,
  interleaveByGroup,
} from "@/lib/assignment-order";
import {
  assignmentUrgency,
  urgencyRank,
  type AssignmentStatus,
} from "@/lib/assignment-status";
import { useTranslations } from "next-intl";
import { CALENDAR_STATUS_META } from "@/components/calendar/calendar-status-meta";
import { useLabel } from "@/lib/use-label";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useConvexError } from "@/lib/use-convex-error";
import { sameContent } from "@/lib/same-content";
import { listPage } from "@/lib/list-page";
import { ListPager } from "@/components/admin/ListPager";

function formatDate(ts: number, locale: string = "fr-FR") {
  return new Date(ts).toLocaleDateString(locale);
}

/** Clé de mémorisation du dernier mode d'affichage (défaut = calendrier). */
const VIEW_MODE_KEY = "repackit.assignments.viewMode";

/**
 * Clé du filtre campagne — PAR PROJET. Une clé globale rapatrierait les ids de
 * campagne d'un projet dans l'autre : ils n'y matcheraient rien et la liste
 * paraîtrait vide sans cause visible. Le contenu est en plus repassé par
 * sanitizeCampaignSelection au chargement (campagne supprimée entre-temps).
 */
const campaignFilterKey = (slug: string) =>
  `repackit.assignments.campaignFilter.${slug}`;

/**
 * Wrapper Suspense pour `useSearchParams` (Next 16 le suspend) — même découpage
 * que app/admin/[projectSlug]/validation/page.tsx et inspirations/page.tsx.
 * Sans lui, le build échoue sur le rendu statique de la page.
 */
export default function AssignmentsPage() {
  return (
    <Suspense fallback={<Skeleton className="h-96 w-full" />}>
      <AssignmentsPageInner />
    </Suspense>
  );
}

function AssignmentsPageInner() {
  const showError = useConvexError();
  const loc = useIntlLocale();
  const tr = useTranslations("admin.assignments.AssignmentsPageInner");
  const tf = useTranslations("admin.assignments.AssignmentsFilters");
  const tLabel = useLabel();
  // La liste en deux parts (cf lib/pilotage-parts) : une écriture ne relance
  // que la part de la mission touchée, presque toujours la récente.
  const [depuis] = useState(() => debutDesMissionsRecentes(Date.now()));
  const recentes = useProjectQueryEnVeille(api.assignments.listAssignmentsPilotagePart, { depuis, part: "recentes" });
  const anciennes = useProjectQueryEnVeille(api.assignments.listAssignmentsPilotagePart, { depuis, part: "anciennes" });
  const assignments = useMemo(
    () => (recentes === undefined || anciennes === undefined ? undefined : fusionnerPilotage(recentes, anciennes)),
    [recentes, anciennes],
  );
  const projectSlug = useProject().project.slug;
  // Ancre temporelle stable au montage (rang d'urgence de l'ordre + filtre
  // « en retard »). Impure au render sinon (cf react-hooks/purity, comme le
  // dashboard créateur) → l'ordre ne se réordonne pas à chaque re-render.
  const [nowMs] = useState(() => Date.now());
  // Filtre créateur MULTI (Set vide = tous) — partagé par la liste ET le
  // calendrier. Étendu depuis un mono-select : le calendrier a besoin du multi.
  //
  // Lien profond `?createur=<creatorId>` : c'est la cible des notifications de
  // retard (« un lien vers ses assignations filtrées »). Lu UNE FOIS, à
  // l'initialisation — pas dans un effet qui réécrirait le filtre à chaque
  // rendu, ce qui empêcherait l'admin de le modifier après avoir suivi le lien.
  const deepLinkCreator = useSearchParams().get("createur");
  const [creatorIds, setCreatorIds] = useState<Set<string>>(() =>
    deepLinkCreator ? new Set([deepLinkCreator]) : new Set(),
  );
  // Sous 768 px : le tableau à huit colonnes devient une liste de cartes, et les
  // filtres quittent la barre pour un panneau. Un seul des deux rendus est monté
  // (cf. lib/use-media-query) — rien n'est dupliqué dans le DOM.
  const compact = useIsCompact();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // Vue Liste (table) / Calendrier (pilotage) — mêmes filtres partagés. Le
  // CALENDRIER est la vue par DÉFAUT ; le dernier choix est mémorisé.
  const [viewMode, setViewMode] = useState<"list" | "calendar">("calendar");
  // Restaure le dernier choix APRÈS montage (aucun écart d'hydratation SSR ; le
  // défaut reste calendrier si rien de mémorisé ou localStorage indisponible).
  useEffect(() => {
    try {
      const saved = localStorage.getItem(VIEW_MODE_KEY);
      // Hydratation post-mount depuis localStorage (même pattern best-effort que
      // SidebarLayout) → pas de mismatch SSR ; setState post-mount assumé.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (saved === "list" || saved === "calendar") setViewMode(saved);
    } catch {
      // localStorage indisponible (mode privé strict) → on garde le défaut.
    }
  }, []);
  function changeViewMode(next: "list" | "calendar") {
    setViewMode(next);
    try {
      localStorage.setItem(VIEW_MODE_KEY, next);
    } catch {
      // idem : on tolère l'absence de persistance.
    }
  }
  // Filtre CAMPAGNE de scripts (Set vide = toutes) — remplace l'ancien « Tous
  // formats », qui ne filtrait que les assignations d'origine FORMAT : il n'en
  // existe AUCUNE en prod, son menu était donc vide. Partagé liste + calendrier.
  const [campaignIds, setCampaignIds] = useState<Set<string>>(new Set());
  // Filtre PAYS CIBLÉ (Set vide = tous) — le pays des comptes que vise
  // l'assignation. Partagé liste + calendrier, non persisté (comme le créateur).
  const [countryCodes, setCountryCodes] = useState<Set<string>>(new Set());
  // Verrou de restauration en REF (pas en state) : il ne doit rien re-rendre, et
  // ça laisse un seul setState dans l'effet ci-dessous.
  const campaignRestored = useRef(false);
  const [statusFilter, setStatusFilter] = useState("all");
  // Filtre de STATUT CALENDRIER (vue calendrier uniquement) — MÊME emplacement
  // que le filtre de statut de production, mais axe distinct (dérivé). On ne crée
  // pas un second contrôle : le Select s'adapte à la vue.
  const [calStatusFilter, setCalStatusFilter] =
    useState<CalendarStatusFilter>("all");
  const [overdueOnly, setOverdueOnly] = useState(false);
  // Origine : nos missions, ou les vidéos en plus des créateurs. Non persisté.
  const [kindFilter, setKindFilter] = useState<AssignmentKindFilter>("all");
  // Recherche TEXTE — le seul filtre qui ne demande pas de savoir d'avance ce
  // qu'on cherche. Volontairement NON persistée : un filtre catégoriel oublié
  // se remarque au libellé du déclencheur, une recherche oubliée ne se remarque
  // pas du tout. Elle est partagée par les deux vues (chercher une créatrice
  // puis basculer sur son calendrier est le geste naturel).
  const [search, setSearch] = useState("");
  // Le FILTRE suit une valeur DIFFÉRÉE : le champ affiche la frappe tout de
  // suite, le re-tri de ~800 lignes vient ensuite, en rendu interruptible —
  // une lettre de plus l'abandonne au lieu de s'empiler derrière lui.
  const deferredSearch = useDeferredValue(search);
  const terms = useMemo(() => searchTerms(deferredSearch), [deferredSearch]);
  // Vidéos modèles : gestion à chaud d'un assignment (dialog). On dérive la row
  // LIVE depuis `assignments` (réactif) → la liste se rafraîchit après ajout/retrait.
  const [manageId, setManageId] = useState<Id<"assignments"> | null>(null);
  const manageRow = manageId
    ? ((assignments ?? []).find((a) => a._id === manageId) ?? null)
    : null;
  // Voir le script monté (lecture seule) — assembledScript FIGÉ, non re-dérivé.
  const [scriptId, setScriptId] = useState<Id<"assignments"> | null>(null);
  const scriptRow = scriptId
    ? ((assignments ?? []).find((a) => a._id === scriptId) ?? null)
    : null;
  // Modifier le combo (1 brique, 1 fois, avant publication) — row dérivée live.
  const [editId, setEditId] = useState<Id<"assignments"> | null>(null);
  const editRow = editId
    ? ((assignments ?? []).find((a) => a._id === editId) ?? null)
    : null;
  // Éditer le texte d'une brique (fork) — MÊME verrou que "Modifier le combo".
  const [textEditId, setTextEditId] = useState<Id<"assignments"> | null>(null);
  const textEditRow = textEditId
    ? ((assignments ?? []).find((a) => a._id === textEditId) ?? null)
    : null;
  // Le COMBO de briques de la ligne éditée, demandé À L'OUVERTURE : la liste ne
  // le porte plus (cf listAssignmentsPilotage), comme elle ne porte plus le
  // texte du script. La modale s'ouvre quand il est arrivé.
  const editCombo = useProjectQuery(
    api.assignments.getAssignmentCombo,
    editId ? { id: editId } : "skip",
  );
  const textEditCombo = useProjectQuery(
    api.assignments.getAssignmentCombo,
    textEditId ? { id: textEditId } : "skip",
  );
  // Lier un dossier d'assets (images à télécharger) — row dérivée live.
  const [assetLinkId, setAssetLinkId] = useState<Id<"assignments"> | null>(null);
  const assetLinkRow = assetLinkId
    ? ((assignments ?? []).find((a) => a._id === assetLinkId) ?? null)
    : null;
  // Texte overlay à incruster (consigne admin) — row dérivée live.
  const [overlayId, setOverlayId] = useState<Id<"assignments"> | null>(null);
  const overlayRow = overlayId
    ? ((assignments ?? []).find((a) => a._id === overlayId) ?? null)
    : null;
  // Instructions libres pour la créatrice (consigne admin) — row dérivée live.
  const [instructionsId, setInstructionsId] = useState<Id<"assignments"> | null>(
    null,
  );
  const instructionsRow = instructionsId
    ? ((assignments ?? []).find((a) => a._id === instructionsId) ?? null)
    : null;
  // Date de publication planifiée — édition après coup (row dérivée live).
  // Hoistée au niveau page → réutilisable depuis la future vue calendrier (C).
  const [postDateId, setPostDateId] = useState<Id<"assignments"> | null>(null);
  const postDateRow = postDateId
    ? ((assignments ?? []).find((a) => a._id === postDateId) ?? null)
    : null;
  // Détail d'une assignation — panneau ouvert au clic sur un post du CALENDRIER
  // (script + publication + date éditable). Row dérivée LIVE → statut/pub à jour.
  const [detailId, setDetailId] = useState<Id<"assignments"> | null>(null);
  const detailRow = detailId
    ? ((assignments ?? []).find((a) => a._id === detailId) ?? null)
    : null;
  // Suppression (hard-delete) — confirmation obligatoire, libère le combo.
  const deleteAssignment = useProjectMutation(api.assignments.deleteAssignment);
  // Relance créateur (email du chantier B). La colonne « en retard » était
  // purement passive : on voyait le problème sans pouvoir le traiter.
  const nudge = useProjectMutation(api.assignments.nudgeAssignment);
  const [nudgingId, setNudgingId] = useState<Id<"assignments"> | null>(null);

  async function handleNudge(id: Id<"assignments">, creatorName: string) {
    setNudgingId(id);
    try {
      const res = await nudge({ assignmentId: id });
      if (res.sent) {
        toast.success(tr("relanceParEmail", { creatorName: creatorName }));
      } else {
        toast.info(tr("aDejaEteRelanceIl", { creatorName: creatorName }));
      }
    } catch (e) {
      toast.error(showError(e, tr("relanceImpossible")));
    } finally {
      setNudgingId(null);
    }
  }
  const [deleteId, setDeleteId] = useState<Id<"assignments"> | null>(null);
  const [deleting, setDeleting] = useState(false);
  // Abandon — confirmation (vidéo envoyée, email à la créatrice) ; la ligne
  // reste. « Rétablir » remet le statut d'avant l'abandon.
  const [abandonId, setAbandonId] = useState<Id<"assignments"> | null>(null);
  const abandonRow = abandonId !== null ? (assignments ?? []).find((a) => a._id === abandonId) : undefined;
  const { restore } = useRestoreAssignment();
  // Les gestes de ligne sont STABLES (lignes mémoïsées) : ils appellent la
  // dernière version par une ref, comme la relance.
  const restoreRef = useRef(restore);
  useEffect(() => {
    restoreRef.current = restore;
  });

  // Une ABANDONNÉE a déjà libéré son combo : la confirmation parle alors de ce
  // qui change vraiment — elle quitte la liste et l'historique.
  const deleteRow = deleteId !== null ? (assignments ?? []).find((a) => a._id === deleteId) : undefined;
  const deleteAbandoned = deleteRow?.status === "cancelled";
  // Une vidéo envoyée jointe : la confirmation dit qu'elle est gardée 30 jours.
  const deleteHasVideo = deleteRow !== undefined && hasSubmittedVideo(deleteRow);

  async function handleDelete() {
    if (!deleteId) return;
    setDeleting(true);
    try {
      await deleteAssignment({ id: deleteId });
      toast.success(
        deleteAbandoned
          ? tr("missionAbandonneeSupprimee")
          : tr("assignmentSupprimeLeComboEst"),
      );
      setDeleteId(null);
    } catch (e) {
      toast.error(showError(e));
    } finally {
      setDeleting(false);
    }
  }

  // Options du filtre CRÉATEUR : les créatrices sorties du parc (en pause,
  // parties, supprimées) forment une section REPLIÉE — cf
  // lib/assignment-creator-filter.
  const creatorOptionsRaw = useMemo(
    () => buildCreatorOptions(assignments ?? []),
    [assignments],
  );
  // Options du filtre CAMPAGNE : construites depuis les ASSIGNATIONS (une
  // campagne sans assignation n'a rien à filtrer), triées par effectif
  // décroissant, archivées en seconde section mais SÉLECTIONNABLES — elles
  // portent 23 % des livrables sur Snytch. Cf lib/assignment-campaign-filter.
  const campaignOptions = useMemo(
    () => buildCampaignOptions(assignments ?? []),
    [assignments],
  );

  // Options mises en forme pour <AssignmentsFilters> — calculées ICI et non dans
  // le rendu : les deux hôtes du composant (barre desktop / panneau mobile) les
  // reçoivent à l'identique, et le tableau ne se reconstruit pas à chaque frappe.
  const creatorOptions = useMemo(
    () =>
      creatorOptionsRaw.map((o) => ({
        ...o,
        muted: o.section === "inactive",
      })),
    [creatorOptionsRaw],
  );
  const nbInactives = creatorOptionsRaw.filter(
    (o) => o.section === "inactive",
  ).length;
  const creatorFolded = {
    section: "inactive",
    showLabel: tr("afficherInactives", { count: nbInactives }),
    hideLabel: tr("masquerInactives"),
  };
  const countryOptions = useMemo(
    () =>
      buildCountryOptions(
        (assignments ?? []).map((a) => a.targets.map((t) => t.country)),
      ).map((o) => ({
        value: o.value,
        label:
          o.value === NO_COUNTRY
            ? tr("sansPays")
            : (countryLabel(o.value, loc) ?? o.value),
        count: o.count,
      })),
    [assignments, loc, tr],
  );
  const filterCampaignOptions = useMemo(
    () =>
      campaignOptions.map((o) => ({
        value: o.value,
        // Le bucket « sans campagne » est le seul libellé du lot : il vient du
        // catalogue, les autres sont des noms de campagne.
        label: o.value === NO_CAMPAIGN ? tr("sansCampagne") : o.label,
        count: o.count,
        section: o.section,
        muted: o.section === "archived",
      })),
    [campaignOptions],
  );
  const campaignTrigger = campaignTriggerLabel(
    campaignIds,
    campaignOptions,
    tr("toutesCampagnes"),
  );

  // RESTAURATION du filtre campagne — après chargement, pour pouvoir purger les
  // ids devenus fantômes (campagne supprimée, ou clé d'un autre projet). Sans
  // cette purge, un id orphelin ne matcherait rien et la liste paraîtrait vide
  // sans cause visible. Une seule fois : ensuite l'utilisateur est maître.
  useEffect(() => {
    if (assignments === undefined || campaignRestored.current) return;
    campaignRestored.current = true;
    try {
      const raw = localStorage.getItem(campaignFilterKey(projectSlug));
      const saved: unknown = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(saved)) return;
      const clean = sanitizeCampaignSelection(
        saved.filter((v): v is string => typeof v === "string"),
        buildCampaignOptions(assignments),
      );
      // Hydratation post-mount depuis localStorage (même pattern best-effort que
      // le mode d'affichage ci-dessus) → pas de mismatch SSR ; setState assumé.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (clean.size > 0) setCampaignIds(clean);
    } catch {
      // localStorage indisponible ou JSON corrompu → aucun filtre restauré.
    }
  }, [assignments, projectSlug]);

  /** Change le filtre ET le mémorise (par projet). */
  function changeCampaignIds(next: Set<string>) {
    setCampaignIds(next);
    try {
      localStorage.setItem(
        campaignFilterKey(projectSlug),
        JSON.stringify([...next]),
      );
    } catch {
      // idem : on tolère l'absence de persistance.
    }
  }

  // Un filtre actif doit être VISIBLE au retour sur la page — le compteur
  // « 42 / 139 » est trop discret pour ça.
  const activeFilterCount =
    (creatorIds.size > 0 ? 1 : 0) +
    (campaignIds.size > 0 ? 1 : 0) +
    (countryCodes.size > 0 ? 1 : 0) +
    (statusFilter !== "all" && viewMode === "list" ? 1 : 0) +
    (calStatusFilter !== "all" && viewMode === "calendar" ? 1 : 0) +
    (overdueOnly ? 1 : 0) +
    (kindFilter !== "all" ? 1 : 0) +
    (terms.length > 0 ? 1 : 0);

  // Ce que retiennent les filtres actifs, en clair, pour l'en-tête de la
  // semaine (« Filtré sur Léa : 9 posts cette semaine ») — deux noms au plus
  // par filtre, puis « +N ».
  const filtreLibelle = (() => {
    const court = (noms: string[]) =>
      noms.length <= 2 ? noms.join(", ") : `${noms.slice(0, 2).join(", ")} +${noms.length - 2}`;
    const parts: string[] = [];
    if (creatorIds.size > 0)
      parts.push(court(creatorOptionsRaw.filter((o) => creatorIds.has(o.value)).map((o) => o.label)));
    if (countryCodes.size > 0)
      parts.push(court(countryOptions.filter((o) => countryCodes.has(o.value)).map((o) => o.label)));
    if (campaignIds.size > 0) parts.push(campaignTrigger);
    if (calStatusFilter !== "all") parts.push(tLabel(CALENDAR_STATUS_META[calStatusFilter].labelKey));
    if (overdueOnly) parts.push(tf("enRetardSeulement"));
    if (kindFilter !== "all") parts.push(tf(`kind.${kindFilter}`));
    if (terms.length > 0) parts.push(tr("filtreRecherche", { q: search.trim() }));
    return parts.join(" · ");
  })();

  function resetFilters() {
    setCreatorIds(new Set());
    changeCampaignIds(new Set());
    setCountryCodes(new Set());
    setStatusFilter("all");
    setCalStatusFilter("all");
    setOverdueOnly(false);
    setKindFilter("all");
    setSearch("");
  }

  const rows = useMemo(() => {
    const now = nowMs;
    const filtered = (assignments ?? []).filter((a) => {
      if (creatorIds.size > 0 && !creatorIds.has(a.creatorId)) return false;
      // Campagne — appliqué AVANT la bascule de vue, donc actif en liste ET en
      // calendrier (tous deux consomment `rows`) : changer de vue ne fait pas
      // sauter le filtre en silence.
      if (!matchesCampaignFilter(a, campaignIds)) return false;
      if (
        !matchesCountryFilter(
          a.targets.map((t) => t.country),
          countryCodes,
        )
      )
        return false;
      // Recherche texte — appliquée AVANT la bascule de vue, donc active en
      // liste ET en calendrier (cf lib/assignment-search).
      if (!matchesSearch(a, terms)) return false;
      if (kindFilter === "extra" && a.initiative !== "creator") return false;
      if (kindFilter === "missions" && a.initiative === "creator") return false;
      // Statut de PRODUCTION : filtre la LISTE. En vue calendrier, c'est le statut
      // CALENDRIER (calStatusFilter, appliqué dans CalendrierPublication) qui filtre.
      if (
        viewMode === "list" &&
        statusFilter !== "all" &&
        a.status !== statusFilter
      )
        return false;
      if (
        overdueOnly &&
        assignmentUrgency(a.dueDate, a.status as AssignmentStatus, now) !==
          "overdue"
      )
        return false;
      return true;
    });
    // Les FORMATS d'une créatrice ALTERNENT quelle que soit leur ÉCHÉANCE (fini
    // les blocs « 7 carrousels d'échéance 31/07 collés à la fin »). On groupe par
    // créatrice — dans l'ordre où elles apparaissent (listAssignments = createdAt
    // décroissant → activité la plus récente en tête) — puis on entrelace SES
    // missions PAR RANG D'URGENCE (en retard → < 48 h → dans les temps → non
    // actionnable ; formats alternés dans chaque rang). MÊME moteur que l'espace
    // créatrice (lib/assignment-order), seed = creatorId → ordre stable.
    const byCreator = new Map<string, typeof filtered>();
    for (const a of filtered) {
      const g = byCreator.get(a.creatorId);
      if (g) g.push(a);
      else byCreator.set(a.creatorId, [a]);
    }
    return [...byCreator.entries()].flatMap(([creatorId, group]) =>
      interleaveByGroup(group, {
        keyOf: (a) => assignmentGroupKey(a),
        tierOf: (a) =>
          urgencyRank(assignmentUrgency(a.dueDate, a.status as AssignmentStatus, now)),
        dueDateOf: (a) => a.dueDate,
        seed: creatorId,
      }),
    );
  }, [
    assignments,
    creatorIds,
    campaignIds,
    countryCodes,
    statusFilter,
    overdueOnly,
    kindFilter,
    terms,
    nowMs,
    viewMode,
  ]);

  // PAGE de la vue Liste, attachée à la combinaison de filtres qui l'a
  // produite : changer un filtre ou la recherche revient à la page 1 (la page 3
  // d'une autre sélection ne désigne rien). Une écriture — nouvelle version de
  // la query — ne touche pas cette clé : on reste sur sa page pendant qu'on y
  // travaille. Dérivée au rendu plutôt que remise à zéro dans un effet, donc
  // jamais un rendu intermédiaire sur la mauvaise page.
  const pageKey = [
    [...creatorIds].sort().join(","),
    [...campaignIds].sort().join(","),
    [...countryCodes].sort().join(","),
    statusFilter,
    overdueOnly ? "retard" : "",
    kindFilter,
    terms.join(" "),
  ].join("|");
  const [pageAt, setPageAt] = useState({ key: pageKey, page: 0 });
  const listView = listPage(rows, pageAt.key === pageKey ? pageAt.page : 0);
  const tableTopRef = useRef<HTMLElement>(null);
  function goToPage(page: number) {
    setPageAt({ key: pageKey, page });
    // Le pager est en BAS du tableau : on repart du haut de la nouvelle page,
    // juste sous la barre d'outils collante (scroll-mt).
    tableTopRef.current?.scrollIntoView({ block: "start" });
  }

  // Les gestes d'une ligne, en UN objet : la carte mobile et le menu de la ligne
  // desktop ouvrent EXACTEMENT les mêmes modales, tenues ici. Rassemblés plutôt
  // que passés un par un — onze `on…` en props, c'est onze occasions d'en
  // brancher un sur la mauvaise modale.
  // Hauteur RÉELLE de la barre d'outils, publiée en variable CSS pour que les
  // en-têtes de groupe de la liste mobile collent JUSTE EN DESSOUS. Une constante
  // en dur (« top-12 ») serait fausse dès que la barre passe sur deux lignes —
  // ce qu'elle fait précisément sur téléphone, où la recherche prend la sienne.
  // Écriture directe dans le style du nœud : aucun state, donc aucun re-rendu.
  useEffect(() => {
    const bar = toolbarRef.current;
    const root = rootRef.current;
    if (!bar || !root) return;
    const apply = () =>
      root.style.setProperty("--assignments-sticky-top", `${bar.offsetHeight}px`);
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(bar);
    return () => ro.disconnect();
  }, []);

  // Relance : la DERNIÈRE version de `handleNudge` (elle referme sur `nudge`,
  // `tr`, `showError`), lue au moment du clic. Sans ce relais, les gestes
  // ci-dessous changeraient d'identité à chaque rendu, et toutes les lignes du
  // tableau avec eux.
  const handleNudgeRef = useRef(handleNudge);
  useEffect(() => {
    handleNudgeRef.current = handleNudge;
  });
  // Gestes STABLES — le même objet d'un rendu à l'autre. C'est ce qui permet
  // aux lignes mémoïsées du tableau de NE PAS se re-rendre quand on ouvre une
  // modale ou qu'on tape dans la recherche : sur Snytch (787 lignes, ~70 000
  // nœuds), chacun de ces gestes bloquait l'écran ~500 ms. `nudgingId` n'en
  // fait pas partie : il change, lui, et la ligne le reçoit à part.
  const rowGestures = useMemo<AssignmentRowGestures>(
    () => ({
      onDetail: setDetailId,
      onScript: setScriptId,
      onEditCombo: setEditId,
      onEditText: setTextEditId,
      onModelVideos: setManageId,
      onAssets: setAssetLinkId,
      onOverlay: setOverlayId,
      onInstructions: setInstructionsId,
      onPostDate: setPostDateId,
      onNudge: (id, creatorName) =>
        void handleNudgeRef.current(id, creatorName),
      onCancel: setAbandonId,
      onRestore: (id) => void restoreRef.current(id),
      onDelete: setDeleteId,
    }),
    // Des setters de useState : stables, l'objet ne se reconstruit jamais.
    [
      setDetailId,
      setScriptId,
      setEditId,
      setTextEditId,
      setManageId,
      setAssetLinkId,
      setOverlayId,
      setInstructionsId,
      setPostDateId,
      setAbandonId,
      setDeleteId,
    ],
  );
  const rowActions = useMemo<AssignmentRowActions>(
    () => ({ ...rowGestures, nudgingId }),
    [rowGestures, nudgingId],
  );

  // Bascule Liste / Calendrier (mêmes filtres partagés) : le `.seg` de la
  // maquette, à droite du titre. Radios : c'est un choix exclusif.
  const viewToggle = (
    <div
      role="radiogroup"
      aria-label={tr("modeDAffichage")}
      className="seg jv-missions-seg"
    >
      {(
        [
          { value: "list", label: tr("liste"), Icon: ListIcon },
          { value: "calendar", label: tr("calendrier"), Icon: CalendarDaysIcon },
        ] as const
      ).map((opt) => (
        <button
          key={opt.value}
          type="button"
          role="radio"
          aria-checked={viewMode === opt.value}
          onClick={() => changeViewMode(opt.value)}
        >
          <opt.Icon />
          {opt.label}
        </button>
      ))}
    </div>
  );

  // RECHERCHE — les autres filtres sont tous catégoriels : pour retrouver une
  // ligne parmi 478 il fallait connaître d'avance sa créatrice ET sa campagne,
  // puis parcourir à l'œil. Elle prend la place du `.srch` de la maquette, dans
  // l'en-tête (la recherche globale n'y figure pas : deux champs de recherche
  // côte à côte se confondraient) ; pleine largeur sur téléphone.
  const searchField = (
    <div className="jv-missions-q">
      <SearchIcon aria-hidden />
      <input
        type="search"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder={tr("creatriceCampagneCompte")}
        aria-label={tr("rechercherUneAssignation")}
        // La croix native de `type="search"` (WebKit) doublonnerait avec
        // la nôtre : masquée en CSS, le type reste (clavier « rechercher »
        // sur mobile).
      />
      {search.length > 0 && (
        <button
          type="button"
          className="x"
          onClick={() => setSearch("")}
          aria-label={tr("effacerLaRecherche")}
        >
          <XIcon />
        </button>
      )}
    </div>
  );

  return (
    <div ref={rootRef} className="main">
      <AdminPageHeader
        title={tr("assignments")}
        subtitle={
          assignments === undefined
            ? tr("chargement")
            : tr("livrable", { count: rows.length, count2: assignments.length })
        }
        search={false}
        actions={
          <>
            {searchField}
            {viewToggle}
          </>
        }
      />

      {/* Barre d'outils COLLANTE. Sur une liste de plusieurs centaines de lignes
          — et plus encore sur un mois de calendrier — changer de filtre imposait
          de remonter jusqu'en haut de page. Elle colle au conteneur de
          défilement (<main>), pas à la fenêtre. */}
      <div ref={toolbarRef} className="jv-missions-bar">
        {/* Sous 768 px, cinq contrôles à largeur fixe s'empilent en cinq
            lignes : un écran entier de filtres avant la première donnée. Ils
            passent derrière un bouton unique, qui PORTE le compte de filtres
            actifs — sans quoi une liste restreinte se lit comme une liste
            vide. */}
        {compact ? (
          <button
            type="button"
            className={activeFilterCount > 0 ? "jv-missions-vp" : "ol"}
            onClick={() => setFiltersOpen(true)}
          >
            <SlidersHorizontalIcon className="size-4" />
            {tr("filtres")}
            {activeFilterCount > 0 && <span className="n">{activeFilterCount}</span>}
          </button>
        ) : (
          <AssignmentsFilters
            layout="inline"
            viewMode={viewMode}
            creatorIds={creatorIds}
            onCreatorIdsChange={setCreatorIds}
            creatorOptions={creatorOptions}
            creatorFolded={creatorFolded}
            countryCodes={countryCodes}
            onCountryCodesChange={setCountryCodes}
            countryOptions={countryOptions}
            campaignIds={campaignIds}
            onCampaignIdsChange={changeCampaignIds}
            campaignOptions={filterCampaignOptions}
            campaignTriggerLabel={campaignTrigger}
            statusFilter={statusFilter}
            onStatusFilterChange={setStatusFilter}
            calStatusFilter={calStatusFilter}
            onCalStatusFilterChange={setCalStatusFilter}
            overdueOnly={overdueOnly}
            onOverdueOnlyChange={setOverdueOnly}
            kindFilter={kindFilter}
            onKindFilterChange={setKindFilter}
            activeFilterCount={activeFilterCount}
            onReset={resetFilters}
          />
        )}
      </div>

      {/* Panneau de filtres (téléphone). Un seul des deux hôtes est monté à la
          fois : aucun libellé de filtre n'existe en double dans le DOM. */}
      {compact && (
        <Sheet open={filtersOpen} onOpenChange={setFiltersOpen}>
          <SheetContent
            side="bottom"
            className="jv jv-missions-dlg max-h-[85vh] gap-5 overflow-y-auto rounded-t-[28px] p-6"
          >
            <SheetHeader className="p-0">
              <SheetTitle>{tr("filtres")}</SheetTitle>
            </SheetHeader>
            <AssignmentsFilters
              layout="stacked"
              viewMode={viewMode}
              creatorIds={creatorIds}
              onCreatorIdsChange={setCreatorIds}
              creatorOptions={creatorOptions}
              creatorFolded={creatorFolded}
              countryCodes={countryCodes}
              onCountryCodesChange={setCountryCodes}
              countryOptions={countryOptions}
              campaignIds={campaignIds}
              onCampaignIdsChange={changeCampaignIds}
              campaignOptions={filterCampaignOptions}
              campaignTriggerLabel={campaignTrigger}
              statusFilter={statusFilter}
              onStatusFilterChange={setStatusFilter}
              calStatusFilter={calStatusFilter}
              onCalStatusFilterChange={setCalStatusFilter}
              overdueOnly={overdueOnly}
              onOverdueOnlyChange={setOverdueOnly}
              kindFilter={kindFilter}
              onKindFilterChange={setKindFilter}
              activeFilterCount={activeFilterCount}
              onReset={resetFilters}
            />
            <button
              type="button"
              className="wp pp w-full"
              onClick={() => setFiltersOpen(false)}
            >
              {tr("voirResultat", { count: rows.length })}
            </button>
          </SheetContent>
        </Sheet>
      )}

      {assignments === undefined ? (
        <Skeleton className="h-64 w-full rounded-[28px]" />
      ) : viewMode === "calendar" ? (
        <CalendrierPublication
          rows={rows}
          now={nowMs}
          onOpen={(id) => setDetailId(id)}
          statusFilter={calStatusFilter}
          filtre={
            activeFilterCount > 0 && filtreLibelle !== ""
              ? { libelle: filtreLibelle, onEffacer: resetFilters }
              : null
          }
        />
      ) : rows.length === 0 ? (
        <section className="card">
          <div className="jv-missions-empty">
            <span className="ic">
              <ClipboardListIcon />
            </span>
            {tr("aucunAssignment")}{assignments.length > 0 ? ` ${tr("pourCeFiltre")}` : ""}.
          </div>
        </section>
      ) : compact ? (
        <AssignmentMobileList
          rows={rows}
          now={nowMs}
          actions={rowActions}
          // Une recherche active DÉPLIE tout : on vient de restreindre la liste
          // à quelques lignes, les replier derrière un accordéon annulerait le
          // geste.
          expanded={terms.length > 0}
        />
      ) : (
        <section
          ref={tableTopRef}
          className="card scroll-mt-[var(--assignments-sticky-top)]"
        >
          <div className="ch">
            <span className="cti">
              <ClipboardListIcon className="size-5" />
              {tr("titreListe")}
            </span>
          </div>
          <div className="tw">
            <table className="tb jv-missions-tb">
              {/* Onze colonnes étaient devenues huit. « Soumis » a rejoint la
                  cellule Statut (c'est la date DU statut), et « Modèles /
                  Assets / Overlay » se sont regroupées sous « Brief » — quatre
                  gestes qui décrivent le même objet, la consigne envoyée au
                  créateur. */}
              <thead>
                <tr>
                  <th>{tr("createur")}</th>
                  <th>{tr("mission")}</th>
                  <th>{tr("compte")}</th>
                  <th>{tr("echeance")}</th>
                  <th>{tr("post")}</th>
                  <th>{tr("statut")}</th>
                  <th>{tr("brief")}</th>
                  <th className="nu">
                    <span className="sr-only">{tr("actions")}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {listView.items.map((a) => (
                  <AssignmentTableRow
                    key={a._id}
                    row={a}
                    gestures={rowGestures}
                    nudging={nudgingId === a._id}
                  />
                ))}
              </tbody>
            </table>
          </div>
          {/* 787 lignes d'un bloc = ~70 000 nœuds : ~0,9 s pour afficher la
              liste, ~0,5 s pour y revenir après une recherche. Par pages de
              100, la recherche et les filtres portant toujours sur TOUTES
              les lignes (ils s'appliquent avant le découpage). */}
          <ListPager view={listView} onPage={goToPage} />
        </section>
      )}

      {manageRow && (
        <AssignmentModelVideosDialog
          open
          onOpenChange={(o) => !o && setManageId(null)}
          assignmentId={manageRow._id}
          creatorName={manageRow.creatorName}
          modelVideos={manageRow.modelVideos ?? []}
        />
      )}

      {scriptRow?.hasAssembledScript && (
        <AssignmentScriptDialog
          open
          onOpenChange={(o) => !o && setScriptId(null)}
          assignmentId={scriptRow._id}
          comboSummary={scriptRow.comboSummary}
          creatorName={scriptRow.creatorName}
          platforms={scriptRow.targets.map((t) => t.platform)}
        />
      )}

      {editRow && editCombo && (
        <EditScriptComboDialog
          open
          onOpenChange={(o) => !o && setEditId(null)}
          assignmentId={editRow._id}
          campaignId={editCombo.campaignId}
          combo={{
            hookBrickId: editCombo.hookBrickId,
            fluxBrickId: editCombo.fluxBrickId,
            ctaBrickId: editCombo.ctaBrickId,
          }}
          creatorName={editRow.creatorName}
        />
      )}

      {textEditRow && textEditCombo && (
        <EditBrickTextDialog
          open
          onOpenChange={(o) => !o && setTextEditId(null)}
          assignmentId={textEditRow._id}
          campaignId={textEditCombo.campaignId}
          combo={{
            hookBrickId: textEditCombo.hookBrickId,
            fluxBrickId: textEditCombo.fluxBrickId,
            ctaBrickId: textEditCombo.ctaBrickId,
            notifBrickId: textEditCombo.notifBrickId,
          }}
          creatorName={textEditRow.creatorName}
        />
      )}

      {assetLinkRow && (
        <LinkAssetFolderDialog
          open
          onOpenChange={(o) => !o && setAssetLinkId(null)}
          assignmentId={assetLinkRow._id}
          currentFolderIds={assetLinkRow.linkedFolderIds}
          creatorName={assetLinkRow.creatorName}
        />
      )}

      {overlayRow && (
        <AssignmentOverlayDialog
          key={overlayRow._id}
          open
          onOpenChange={(o) => !o && setOverlayId(null)}
          assignmentId={overlayRow._id}
          creatorName={overlayRow.creatorName}
          currentOverlayText={overlayRow.overlayText}
        />
      )}

      {instructionsRow && (
        <AssignmentInstructionsDialog
          key={instructionsRow._id}
          open
          onOpenChange={(o) => !o && setInstructionsId(null)}
          assignmentId={instructionsRow._id}
          creatorName={instructionsRow.creatorName}
          currentInstructions={instructionsRow.instructions}
        />
      )}

      {postDateRow && (
        <AssignmentPostDateDialog
          key={postDateRow._id}
          open
          onOpenChange={(o) => !o && setPostDateId(null)}
          assignmentId={postDateRow._id}
          creatorName={postDateRow.creatorName}
          currentPostDate={postDateRow.postDate}
        />
      )}

      {detailRow && (
        <AssignmentDetailSheet
          key={detailRow._id}
          open
          onOpenChange={(o) => !o && setDetailId(null)}
          row={detailRow}
          now={nowMs}
        />
      )}

      <AlertDialog
        open={deleteId !== null}
        onOpenChange={(o) => {
          if (!o && !deleting) setDeleteId(null);
        }}
      >
        <AlertDialogContent className="jv jv-missions-dlg">
          <AlertDialogHeader>
            <AlertDialogTitle>{tr("supprimerCetAssignment")}</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteHasVideo ? (
                <span className="font-medium text-[var(--jv-warn)]" data-testid="delete-video-warning">
                  {tr("videoJointeConservee", { jours: DELETED_VIDEO_RETENTION_DAYS })}{" "}
                </span>
              ) : null}
              {deleteAbandoned
                ? tr("missionAbandonneeDisparaitra")
                : tr("leComboSeraLibereEt")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>{tr("annuler")}</AlertDialogCancel>
            {/* L'option SÛRE : la mission reste, et « Rétablir » la reprend. */}
            {deleteRow && canCancelAssignment(deleteRow.status as AssignmentStatus) && (
              <Button
                variant="outline"
                disabled={deleting}
                onClick={() => {
                  setAbandonId(deleteRow._id);
                  setDeleteId(null);
                }}
                data-testid="assignment-abandon-instead"
              >
                <BanIcon className="size-4" />
                {tr("abandonnerPlutot")}
              </Button>
            )}
            <AlertDialogAction
              variant="destructive"
              onClick={(e) => {
                // On gère la fermeture nous-mêmes (succès) pour afficher l'état
                // de chargement ; empêche la fermeture auto de l'AlertDialog.
                e.preventDefault();
                void handleDelete();
              }}
              disabled={deleting}
            >
              {deleting && <Loader2Icon className="mr-2 size-4 animate-spin" />}
              {tr("supprimer")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AbandonMissionDialog
        target={
          abandonRow
            ? {
                _id: abandonRow._id,
                creatorName: abandonRow.creatorName,
                label: abandonRow.scriptCampaignName ?? abandonRow.formatName ?? "—",
                postDate: abandonRow.postDate,
                status: abandonRow.status,
                hasVideo: hasSubmittedVideo(abandonRow),
              }
            : null
        }
        onClose={() => setAbandonId(null)}
      />
    </div>
  );
}

type AssignmentListRow =
  FunctionReturnType<typeof api.assignments.listAssignmentsPilotage>[number];

type AssignmentTableRowProps = {
  row: AssignmentListRow;
  gestures: AssignmentRowGestures;
  /** Relance en cours sur CETTE ligne (le spinner du bouton). */
  nudging: boolean;
};

/**
 * UNE ligne du tableau desktop, MÉMOÏSÉE.
 *
 * La page tient une dizaine de modales et la recherche dans son état : chaque
 * geste la re-rend. Tant que les lignes étaient écrites en ligne dans la page,
 * ouvrir une modale reconstruisait les 787 lignes de Snytch (~70 000 nœuds) et
 * gelait l'écran ~500 ms. Mémoïsée, une ligne ne se re-rend que si SA donnée,
 * ses gestes ou sa relance changent.
 *
 * La donnée se compare au CONTENU (`sameContent`), pas à la référence : chaque
 * écriture qui touche la query (une vidéo modèle ajoutée, un relevé de compte)
 * renvoie TOUTE la liste en objets neufs, et la comparaison par référence
 * re-rendrait les 787 lignes pour une seule qui a bougé.
 *
 * Libellés : ceux de la page (`AssignmentsPageInner`), dont la ligne est sortie
 * telle quelle.
 */
const AssignmentTableRow = memo(function AssignmentTableRow({
  row: a,
  gestures,
  nudging,
}: AssignmentTableRowProps) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.assignments.AssignmentsPageInner");
  const overdue =
    assignmentUrgency(a.dueDate, a.status as AssignmentStatus) ===
    "overdue";
  const editable = canEditScriptCombo({ postedAt: a.postedAt });
  const canNudge =
    overdue &&
    (a.status === "todo" ||
      a.status === "in_progress" ||
      a.status === "video_rejected");
  return (
    <tr className={cn(overdue && "late")}>
      {/* Cellule (td) et non en-tête de ligne : les specs ciblent le créateur
          par `getByRole("cell")`. */}
      <td>
        <span className="who">
          <CreatorAvatar jv name={a.creatorName} avatarUrl={null} />
          {a.creatorName}
        </span>
      </td>
      <td className="mis">
        {/* Largeurs BORNÉES : un nom de campagne ou un résumé de combo long
            poussait la moitié du tableau hors de l'écran, et les colonnes de
            droite (statut, brief, actions) ne se voyaient plus qu'au
            défilement horizontal. */}
        <div className="jv-missions-mi">
          {a.initiative === "creator" ? (
            // VIDÉO EN PLUS : ni script ni format — le badge et son hook.
            <div className="jv-missions-mi" data-testid="assignment-extra">
              <span className="tg v jv-missions-tgi">
                <PlusIcon strokeWidth={2.6} />
                {tr("videoEnPlus")}
              </span>
              {a.scriptHook && <span className="q">« {a.scriptHook} »</span>}
            </div>
          ) : a.origin === "script" ? (
            <>
              <span className="n">{a.scriptCampaignName}</span>
              {a.comboImposed && <ImposedComboBadge />}
              <span className="s">{a.comboSummary}</span>
              {a.hasAssembledScript && (
                <span className="lr">
                  {/* Le seul geste de LECTURE reste en clair ; « modifier le
                      combo » et « éditer le texte » sont partis dans le menu de
                      ligne. Trois boutons empilés par ligne, sur 480 lignes,
                      doublaient la hauteur du tableau pour des gestes qu'on
                      fait une fois sur cent. */}
                  <button
                    type="button"
                    className="jv-missions-lk"
                    onClick={() => gestures.onScript(a._id)}
                  >
                    <FileTextIcon />
                    {tr("voirLeScript")}
                  </button>
                  {!editable && (
                    // Publié → verrouillé (même règle que le panneau) : on
                    // l'explicite, pas d'absence muette.
                    <span className="jv-missions-lock">
                      <LockIcon />
                      {tr("publieVerrouille")}
                    </span>
                  )}
                </span>
              )}
            </>
          ) : (
            <span className="n">{a.formatName}</span>
          )}
          {/* Assets + vidéos modèles rattachés — compact, visible seulement
              s'il y en a (mêmes données que le brief). */}
          <AssignmentAttachments
            variant="list"
            assetFolderNames={a.assetFolderNames}
            assetFolderCount={a.assetFolderCount}
            modelVideos={a.modelVideos ?? []}
          />
        </div>
      </td>
      <td>
        {a.targets.length === 0 ? (
          <span className="text-[var(--jv-tx3)]">—</span>
        ) : (
          <div className="jv-missions-acc">
            {a.targets.map((t) => (
              <span key={t.platform}>
                <em>
                  <PlatformLabel plateforme={t.platform} />
                </em>
                <b title={t.accountHandle ?? undefined}>
                  {t.accountHandle ?? "—"}
                </b>
              </span>
            ))}
          </div>
        )}
      </td>
      <td>
        <div className="jv-missions-due">
          <span className={cn("dt", overdue && "rd")}>
            {formatDate(a.dueDate, loc)}
          </span>
          {overdue && <em>{tr("retard")}</em>}
          {/* Relance, SOUS la date et non à côté : en ligne, ce bouton
              ajoutait ~90 px à la colonne pour TOUTES les lignes, y compris
              celles qui ne l'affichent pas. Uniquement sur les statuts où la
              balle est au créateur (cf nudgeAssignment côté serveur) :
              to_publish, géré par l'équipe, en est exclu. */}
          {canNudge && (
            <button
              type="button"
              className="jv-missions-nudge"
              onClick={() => gestures.onNudge(a._id, a.creatorName)}
              disabled={nudging}
              data-testid={`nudge-${a._id}`}
            >
              {nudging ? (
                <Loader2Icon className="animate-spin" />
              ) : (
                <BellIcon />
              )}
              {tr("relancer")}
            </button>
          )}
        </div>
      </td>
      <td>
        <button
          type="button"
          className={cn("jv-missions-pd", !a.postDate && "empty")}
          onClick={() => gestures.onPostDate(a._id)}
          aria-label={tr("modifierLaDateDePublication")}
        >
          <CalendarIcon />
          {a.postDate ? formatDate(a.postDate, loc) : "—"}
        </button>
      </td>
      <td>
        <div className="jv-missions-stc">
          <MissionStatus status={a.status as AssignmentStatus} />
          {/* Ancienne colonne « Soumis » : c'est la DATE de ce statut, elle se
              lit collée à lui, pas six colonnes plus loin. */}
          {a.submittedAt && (
            <span className="sub">
              {tr("soumis", { date: formatDate(a.submittedAt, loc) })}
            </span>
          )}
        </div>
      </td>
      <td>
        {/* BRIEF — les quatre gestes qui composent la consigne envoyée au
            créateur, groupés. Le compteur (ou le point) dit lesquels sont
            renseignés ; une consigne posée passe en violet. */}
        <div className="jv-missions-brief">
          <button
            type="button"
            className={cn(
              "jv-missions-bf",
              a.modelVideos && a.modelVideos.length > 0 && "on",
            )}
            onClick={() => gestures.onModelVideos(a._id)}
            aria-label={tr("gererLesVideosModeles")}
            title={tr("videosModeles")}
          >
            <ClapperboardIcon />
            {a.modelVideos && a.modelVideos.length > 0
              ? a.modelVideos.length
              : "+"}
          </button>
          <button
            type="button"
            className={cn("jv-missions-bf", a.linkedFolderIds.length > 0 && "on")}
            onClick={() => gestures.onAssets(a._id)}
            aria-label={tr("lierDesDossiersDAssets")}
            title={tr("dossiersDAssets")}
          >
            <ImagesIcon />
            {a.linkedFolderIds.length > 0 ? a.assetFolderCount : "+"}
          </button>
          <button
            type="button"
            className={cn("jv-missions-bf", a.overlayText && "on")}
            onClick={() => gestures.onOverlay(a._id)}
            aria-label={tr("texteAIncrusterEnHaut")}
            title={a.overlayText ?? tr("ajouterUnTexteOverlay")}
          >
            <TypeIcon />
            {a.overlayText ? "•" : "+"}
          </button>
          {/* Instructions libres pour le créateur (consigne). */}
          <button
            type="button"
            className={cn("jv-missions-bf", a.instructions && "on")}
            onClick={() => gestures.onInstructions(a._id)}
            aria-label={tr("instructionsPourLaCreatrice")}
            title={a.instructions ?? tr("ajouterDesInstructions")}
          >
            <ClipboardListIcon />
            {a.instructions ? "•" : "+"}
          </button>
        </div>
      </td>
      <td className="nu">
        <div className="jv-missions-acts">
          {/* Abandonner (la ligne reste) ou Rétablir — à côté de la corbeille. */}
          {canCancelAssignment(a.status as AssignmentStatus) ? (
            <button
              type="button"
              className="jv-missions-gb warn"
              onClick={() => gestures.onCancel(a._id)}
              aria-label={tr("abandonnerCetteMission")}
              title={tr("abandonnerCetteMission")}
            >
              <BanIcon />
            </button>
          ) : a.status === "cancelled" ? (
            <button
              type="button"
              className="jv-missions-gb"
              onClick={() => gestures.onRestore(a._id)}
              aria-label={tr("retablirCetteMission")}
              title={tr("retablirCetteMission")}
            >
              <RotateCcwIcon />
            </button>
          ) : null}
          {canDeleteAssignment(a.status as AssignmentStatus) ? (
            <button
              type="button"
              className="jv-missions-gb del"
              onClick={() => gestures.onDelete(a._id)}
              aria-label={tr("supprimerCetAssignment2")}
            >
              <Trash2Icon />
            </button>
          ) : (
            <button
              type="button"
              className="jv-missions-gb"
              disabled
              aria-label={tr("suppressionIndisponibleAssignmentPublieO")}
              title={tr("unAssignmentPublieOuPaye")}
            >
              <Trash2Icon />
            </button>
          )}
          {/* Même menu que la carte mobile — les gestes rares (détail, combo,
              texte) y vivent une seule fois. Le rond `.ib.sm` en bout de
              ligne, comme dans la maquette. */}
          <AssignmentRowMenu
            row={a}
            actions={gestures}
            editable={editable}
            hasScript={a.hasAssembledScript}
            variant="row"
          />
        </div>
      </td>
    </tr>
  );
}, sameRowProps);

function sameRowProps(
  prev: AssignmentTableRowProps,
  next: AssignmentTableRowProps,
): boolean {
  return (
    prev.gestures === next.gestures &&
    prev.nudging === next.nudging &&
    sameContent(prev.row, next.row)
  );
}
