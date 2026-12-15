"use client";

import { useIsMobile } from "@/components/layout/use-is-mobile";
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import type { FunctionReturnType } from "convex/server";
import {
  useProjectQuery,
  useProjectQueryEnVeille,
  useProjectMutation,
} from "@/components/project/use-project-convex";
import { useProject, useProjectPath, useProjectSlug } from "@/components/project/ProjectProvider";
import { usePermissions } from "@/components/project/use-permissions";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Skeleton } from "@/components/ui/skeleton";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  FilterMultiSelect,
  type FilterMultiSelectOption,
} from "@/components/filters/FilterMultiSelect";
import {
  ChevronDownIcon,
  DownloadIcon,
  LayoutGridIcon,
  Link2Icon,
  ListIcon,
  MailIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  Trash2Icon,
  UsersIcon,
} from "lucide-react";
import { toast } from "sonner";
import { creatorStatusBadge, CREATOR_STATUS_ORDER, type CreatorStatus } from "@/lib/creator-status";
import { formatMoney } from "@/lib/format-rate";
import {
  formatMoneyByCurrency,
  hasAmount,
  sumByCurrency,
  type MoneyByCurrency,
} from "@/lib/money-by-currency";
import { formatDateFr } from "@/convex/dateFr";
import { CreatorAvatar } from "@/components/creators/CreatorAvatar";
import { StatutCreateur, TEINTE_STATUT } from "@/components/creators/StatutCreateur";
import { EquipeApercu } from "@/components/creators/EquipeApercu";
import { cn } from "@/lib/utils";
import { LOCALES, LOCALE_LABELS, type Locale } from "@/i18n/locales";
import {
  CREATOR_KINDS,
  resolveCreatorKind,
  type CreatorKind,
} from "@/convex/roles";
import {
  REGION_LABEL_KEYS,
  REGION_ORDER,
  creatorRegion,
  localTimeIn,
  shortZoneLabel,
  type RegionKey,
} from "@/lib/creator-region";
import { zoneLabelKey } from "@/lib/timezone-choices";
import { joinUrl } from "./CopyableLink";
import { CycleLeaderStrip } from "./CycleLeaderStrip";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useConvexError } from "@/lib/use-convex-error";

/**
 * ANNUAIRE DES CRÉATRICES — recherche, filtres, regroupement, liste.
 *
 * ─── CE QUI A CHANGÉ, ET POURQUOI ────────────────────────────────────────────
 * L'écran précédent ouvrait sur ~470 px de podium, puis deux rangées de sept
 * pastilles pour deux axes, puis un tableau sans recherche, sans tri, sans
 * sélection, et dont la seule colonne temporelle était « Ajouté le ». On ne
 * pouvait ni trouver quelqu'un, ni voir qui travaille, ni savoir où sont les
 * gens — alors même que le fuseau, lui, était déjà en base.
 *
 * ─── L'AXE « RÉGION » NE COÛTE AUCUNE DONNÉE NOUVELLE ────────────────────────
 * Il se dérive du fuseau EFFECTIF servi par `listCreatorActivity` (fiche, sinon
 * pays des comptes) — le MÊME que celui sur lequel le warmup compte les jours.
 * Cf `lib/creator-region.ts`.
 *
 * ─── LES COMPTEURS SONT CROISÉS ──────────────────────────────────────────────
 * Invariant repris de l'écran précédent et ÉLARGI à quatre axes : le compteur
 * d'une option compte sur la liste déjà filtrée par TOUS LES AUTRES axes, et par
 * la recherche. Un compteur qui annonce autre chose que ce qu'il va produire est
 * pire que pas de compteur.
 */

type CreatorRow = FunctionReturnType<typeof api.creators.listCreators>[number];
type ActivityRow = FunctionReturnType<
  typeof api.creators.listCreatorActivity
>[number];
type LeaderRow = FunctionReturnType<typeof api.payments.leaderboard>[number];

/** Ligne d'écran : la fiche, son activité, ses gains du cycle. */
type Ligne = CreatorRow & {
  activite: Omit<ActivityRow, "creatorId">;
  region: RegionKey;
  /** Gains du cycle en cours. `null` = pas de cycle (jamais publié) ou droit absent. */
  gains: number | null;
  /** Devise de `gains` — celle de la créatrice (cf convex/payCurrency). */
  gainsCurrency: string | null;
  /** Taux de cette devise vers celle du projet : le TRI compare des valeurs converties. */
  gainsRate: number;
};

const AXES = ["kind", "locale", "region", "status"] as const;
type Axe = (typeof AXES)[number];

const GROUPES = ["region", "status", "locale", "kind", "none"] as const;
type Groupe = (typeof GROUPES)[number];

// Libellés : `admin.creators.groupBy.<valeur>`.

const TRIS = ["recent", "name", "gains", "lastPost", "publications"] as const;
type Tri = (typeof TRIS)[number];

// Libellés : `admin.creators.sortBy.<valeur>`.

/** Valeur de chaque axe pour une ligne — la seule définition, filtres et groupes. */
const VALEUR_AXE: Record<Axe, (l: Ligne) => string> = {
  kind: (l) => resolveCreatorKind(l.kind),
  locale: (l) => l.locale,
  region: (l) => l.region,
  status: (l) => l.status,
};

// ─── Persistance par projet ─────────────────────────────────────────────────
// Même patron best-effort que le filtre de campagne des Assignments : clé par
// PROJET, restauration APRÈS montage (aucun écart d'hydratation), et une valeur
// illisible ou un localStorage indisponible n'empêchent jamais l'écran de
// s'afficher. Le filtre restauré reste VISIBLE dans la barre d'outils — un état
// qui cache des lignes sans le dire est le défaut qu'on évite.
const cle = (slug: string, quoi: string) => `createurs:${quoi}:${slug}`;

function lire(k: string): string | null {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
function ecrire(k: string, v: string) {
  try {
    localStorage.setItem(k, v);
  } catch {
    // localStorage indisponible (mode privé strict) : on tolère l'absence de
    // persistance, jamais une erreur à l'écran.
  }
}

/**
 * L'ancienneté d'un post, en JOURS DE PARIS (0 = aujourd'hui). La phrase
 * (« il y a 4 j » / « 4d ago ») vit dans le catalogue : `admin.creators.anciennete`.
 *
 * Le repère est épinglé sur Europe/Paris comme partout ailleurs dans ce dépôt :
 * le runtime Convex est en UTC et `postDate` est stocké à minuit Paris, si bien
 * qu'un décompte en heure locale du navigateur ferait basculer une partie des
 * posts d'un jour (cf convex/calendarStatus.ts).
 */
function joursDepuis(ts: number, maintenant: number): number {
  const jour = (t: number) =>
    Math.floor(
      Date.parse(
        new Intl.DateTimeFormat("en-CA", {
          timeZone: "Europe/Paris",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).format(new Date(t)) + "T00:00:00Z",
      ) / 86_400_000,
    );
  return Math.max(0, jour(maintenant) - jour(ts));
}

/**
 * Teinte de « Dernier post » selon l'ancienneté (maquette du 10/12) : vert tant
 * qu'elle publie (aujourd'hui, hier), ambre dans la semaine, rouge au-delà —
 * la liste dit d'un coup d'œil qui décroche.
 */
function teinteAnciennete(jours: number): "g" | "a" | "r" {
  if (jours <= 1) return "g";
  if (jours <= 7) return "a";
  return "r";
}

/** Fiches sorties du parc : leur ligne est grisée (`.dimr` de la maquette). */
const ETEINTES: ReadonlySet<CreatorStatus> = new Set(["paused", "churned"]);

export function CreatorsDirectory({
  title,
  actions,
  onInvite,
  onDelete,
}: {
  /** Titre de la page (`AdminPageHeader`), rendu ici : la ligne de contexte
   *  sous le titre porte l'effectif, que seul l'annuaire connaît. */
  title: ReactNode;
  /** Actions de l'en-tête (invitation). */
  actions?: ReactNode;
  onInvite: () => void;
  onDelete: (cible: { id: Id<"creators">; name: string }) => void;
}) {
  const showError = useConvexError();
  const loc = useIntlLocale();
  const tr = useTranslations("admin.creators.CreatorsDirectory");
  const tRegionNs = useTranslations("admin.creators.region");
  const tStatus = useTranslations("admin.creators.status");
  const tKindPluralNs = useTranslations("admin.creators.kindPlural");
  const tKindPlural = (key: string) => tKindPluralNs(key as Parameters<typeof tKindPluralNs>[0]);
  const tRegion = (key: string) => tRegionNs(key as Parameters<typeof tRegionNs>[0]);
  const tGroup = useTranslations("admin.creators.CreatorsDirectory.groupBy");
  const tSort = useTranslations("admin.creators.CreatorsDirectory.sortBy");
  const tKind = useTranslations("admin.creators.kind");
  const droits = usePermissions();
  const projectPath = useProjectPath();
  const projectSlug = useProjectSlug();
  const { payCurrency, name: projectName } = useProject().project;

  const creators = useProjectQuery(api.creators.listCreators, {});
  // Lectures lourdes (missions entières, classement) : en veille, coupées quand
  // l'onglet du navigateur est caché depuis une minute.
  const activite = useProjectQueryEnVeille(api.creators.listCreatorActivity, {});
  // UNE SEULE lecture du classement pour DEUX usages : le bandeau de tête et la
  // colonne « Gains du cycle ». Gardée par `payments.manage` — sans le droit, la
  // colonne n'existe pas, et l'écran tient debout quand même.
  const classement = useProjectQueryEnVeille(
    api.payments.leaderboard,
    droits.skipUnless("payments.manage", {}),
  );
  const regenerate = useProjectMutation(api.creators.regenerateInvitation);
  // Raccourci de STATUT du menu « … » : la même écriture que la fiche
  // (`updateCreator`, gardée par `creators.manage`), donc les mêmes effets —
  // ancre de cycle à la première activation, fin de paie d'un talent qui sort.
  const updateCreator = useProjectMutation(api.creators.updateCreator);
  const peutChangerStatut = droits.has("creators.manage");

  const [recherche, setRecherche] = useState("");
  const [groupe, setGroupe] = useState<Groupe>("region");
  const [tri, setTri] = useState<Tri>("recent");
  const [vue, setVue] = useState<"list" | "cards">("list");
  // Le choix mémorisé n'est PAS réécrit sur téléphone : reposé sur un écran
  // large, l'écran retrouve la vue qu'on y avait choisie.
  const isMobile = useIsMobile();
  const vueEffective = isMobile ? "cards" : vue;
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [filtres, setFiltres] = useState<Record<Axe, Set<string>>>({
    kind: new Set(),
    locale: new Set(),
    region: new Set(),
    status: new Set(),
  });

  // Heure locale des créatrices — rafraîchie chaque minute. Sans ça, l'écran
  // affiche l'heure du chargement : à 23:59 dans son fuseau, une créatrice
  // apparaît encore la veille pendant toute la session.
  const [maintenant, setMaintenant] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setMaintenant(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);

  // Restauration post-montage, une seule fois.
  const restaure = useRef(false);
  useEffect(() => {
    if (restaure.current) return;
    restaure.current = true;
    const g = lire(cle(projectSlug, "groupe"));
    const t = lire(cle(projectSlug, "tri"));
    const v = lire(cle(projectSlug, "vue"));
    const f = lire(cle(projectSlug, "filtres"));
    /* eslint-disable react-hooks/set-state-in-effect -- hydratation post-mount
       best-effort depuis localStorage, même patron que SidebarLayout. */
    if (g && (GROUPES as readonly string[]).includes(g)) setGroupe(g as Groupe);
    if (t && (TRIS as readonly string[]).includes(t)) setTri(t as Tri);
    if (v === "list" || v === "cards") setVue(v);
    if (f) {
      try {
        const brut: unknown = JSON.parse(f);
        if (brut && typeof brut === "object") {
          // i18n-exempt: génériques TypeScript (`new Set<string>()`), pas du texte
          const prochain = { kind: new Set<string>(), locale: new Set<string>(), region: new Set<string>(), status: new Set<string>() };
          for (const a of AXES) {
            const vals = (brut as Record<string, unknown>)[a];
            if (Array.isArray(vals)) {
              for (const x of vals) if (typeof x === "string") prochain[a].add(x);
            }
          }
          setFiltres(prochain);
        }
      } catch {
        // JSON corrompu → aucun filtre restauré, l'écran s'ouvre complet.
      }
    }
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [projectSlug]);

  function changerGroupe(g: Groupe) {
    setGroupe(g);
    ecrire(cle(projectSlug, "groupe"), g);
  }
  function changerTri(t: Tri) {
    setTri(t);
    ecrire(cle(projectSlug, "tri"), t);
  }
  function changerVue(v: "list" | "cards") {
    setVue(v);
    ecrire(cle(projectSlug, "vue"), v);
  }
  function changerFiltre(axe: Axe, valeurs: Set<string>) {
    const prochain = { ...filtres, [axe]: valeurs };
    setFiltres(prochain);
    ecrire(
      cle(projectSlug, "filtres"),
      JSON.stringify(
        Object.fromEntries(AXES.map((a) => [a, [...prochain[a]]])),
      ),
    );
  }

  // ─── Lignes enrichies ─────────────────────────────────────────────────────
  const gainsParId = useMemo(() => {
    const m = new Map<string, { amount: number; currency: string | null; rate: number }>();
    for (const e of (classement ?? []) as LeaderRow[]) {
      m.set(e.creatorId, { amount: e.totalDue, currency: e.currency, rate: e.rate });
    }
    return m;
  }, [classement]);

  const activiteParId = useMemo(() => {
    const m = new Map<string, ActivityRow>();
    for (const a of activite ?? []) m.set(a.creatorId, a);
    return m;
  }, [activite]);

  const lignes = useMemo<Ligne[]>(() => {
    return (creators ?? []).map((c) => {
      const a = activiteParId.get(c._id);
      return {
        ...c,
        activite: {
          comptes: a?.comptes ?? 0,
          publications: a?.publications ?? 0,
          lastPostAt: a?.lastPostAt ?? null,
          // Le fuseau EFFECTIF vient de l'activité ; tant qu'elle charge, on
          // retombe sur celui de la fiche plutôt que d'annoncer « non
          // renseigné » à tout le monde pendant une demi-seconde.
          zone: a?.zone ?? c.timezone ?? null,
          zoneSource: a?.zoneSource ?? c.timezoneSource ?? null,
          zoneStored: a?.zoneStored ?? c.timezone !== undefined,
          // Sa photo TikTok. `null` tant que l'activité charge : on n'affiche
          // jamais un visage à moitié — les initiales tiennent la place, et la
          // photo les remplace quand elle arrive.
          avatarUrl: a?.avatarUrl ?? null,
        },
        // La région suit le fuseau EFFECTIF, pas celui de la fiche : une
        // créatrice dont le fuseau se déduit du pays de ses comptes a une
        // région parfaitement connue, et n'a rien à faire dans « non
        // renseigné » — ce groupe-là est une file de travail.
        region: creatorRegion(a?.zone ?? c.timezone),
        gains: gainsParId.get(c._id)?.amount ?? null,
        gainsCurrency: gainsParId.get(c._id)?.currency ?? payCurrency ?? null,
        gainsRate: gainsParId.get(c._id)?.rate ?? 1,
      };
    });
  }, [creators, activiteParId, gainsParId, payCurrency]);

  // ─── Recherche, puis filtres croisés ──────────────────────────────────────
  const cherchees = useMemo(() => {
    const q = recherche.trim().toLowerCase();
    if (q === "") return lignes;
    return lignes.filter((l) => {
      const h = l.handlesToCreate;
      const foin = [
        l.name,
        l.email,
        l.refSlug ?? "",
        h?.tiktok ?? "",
        h?.youtube ?? "",
        h?.instagram ?? "",
        h?.facebook ?? "",
        h?.snapchat ?? "",
      ]
        .join(" ")
        .toLowerCase();
      return foin.includes(q);
    });
  }, [lignes, recherche]);

  /** Lignes retenues par tous les axes SAUF `sauf` (undefined = tous). */
  const passe = useMemo(
    () => (l: Ligne, sauf?: Axe) =>
      AXES.every((a) => {
        if (a === sauf) return true;
        const sel = filtres[a];
        return sel.size === 0 || sel.has(VALEUR_AXE[a](l));
      }),
    [filtres],
  );

  const visibles = useMemo(
    () => cherchees.filter((l) => passe(l)),
    [cherchees, passe],
  );

  /** Effectifs d'un axe, comptés sur la liste filtrée par TOUS LES AUTRES. */
  function effectifs(axe: Axe): Map<string, number> {
    const m = new Map<string, number>();
    for (const l of cherchees) {
      if (!passe(l, axe)) continue;
      const v = VALEUR_AXE[axe](l);
      m.set(v, (m.get(v) ?? 0) + 1);
    }
    return m;
  }

  // ─── Population : un axe qui ne dit rien ne s'affiche pas ─────────────────
  // Sur un projet 100 % partenaires, la colonne rend dix-sept pastilles
  // identiques et le filtre a une seule option : une colonne entière et un menu
  // pour zéro information. La règle est DÉRIVÉE de la donnée, pas codée en dur —
  // ils reviennent le jour où un talent ou un clippeur existe.
  const populations = useMemo(() => {
    const s = new Set<CreatorKind>();
    for (const l of lignes) s.add(resolveCreatorKind(l.kind));
    return s;
  }, [lignes]);
  const montrerPopulation = populations.size > 1;
  const montrerGains = droits.has("payments.manage");

  // ─── Regroupement ─────────────────────────────────────────────────────────
  const groupes = useMemo(() => {
    const compare = (a: Ligne, b: Ligne) => {
      switch (tri) {
        case "name":
          return a.name.localeCompare(b.name, "fr");
        case "gains":
          // Valeurs RAMENÉES dans la devise du projet : 400 € et 400 $ ne
          // pèsent pas pareil.
          return (
            (b.gains === null ? -1 : b.gains * b.gainsRate) -
              (a.gains === null ? -1 : a.gains * a.gainsRate) ||
            a.name.localeCompare(b.name, "fr")
          );
        case "lastPost":
          return (
            (b.activite.lastPostAt ?? 0) - (a.activite.lastPostAt ?? 0) ||
            a.name.localeCompare(b.name, "fr")
          );
        case "publications":
          return (
            b.activite.publications - a.activite.publications ||
            a.name.localeCompare(b.name, "fr")
          );
        default:
          return b.createdAt - a.createdAt;
      }
    };
    const triees = [...visibles].sort(compare);
    if (groupe === "none") {
      return [{ clef: "all", titre: null, lignes: triees }];
    }
    const ordre: string[] =
      groupe === "region"
        ? REGION_ORDER
        : groupe === "status"
          ? CREATOR_STATUS_ORDER
          : groupe === "locale"
            ? [...LOCALES]
            : [...CREATOR_KINDS];
    const parClef = new Map<string, Ligne[]>();
    for (const l of triees) {
      const k = VALEUR_AXE[groupe as Axe](l);
      const liste = parClef.get(k) ?? [];
      liste.push(l);
      parClef.set(k, liste);
    }
    // L'ordre déclaré d'abord, puis toute clé imprévue (une locale ajoutée, un
    // statut inconnu) — jamais silencieusement perdue.
    const clefs = [
      ...ordre.filter((k) => parClef.has(k)),
      ...[...parClef.keys()].filter((k) => !ordre.includes(k)),
    ];
    return clefs.map((k) => ({
      clef: k,
      titre: titreGroupe(groupe, k, {
        region: tRegion,
        status: (key) => tStatus(key as CreatorStatus),
        kind: (key) => tKindPlural(key as CreatorKind),
      }),
      lignes: parClef.get(k)!,
    }));
  }, [visibles, groupe, tri]);

  // ─── Sélection ────────────────────────────────────────────────────────────
  const idsVisibles = useMemo(() => visibles.map((l) => String(l._id)), [visibles]);
  const selectionVisible = useMemo(
    () => idsVisibles.filter((id) => selection.has(id)),
    [idsVisibles, selection],
  );
  const toutSelectionne =
    idsVisibles.length > 0 && selectionVisible.length === idsVisibles.length;

  function basculerTout() {
    setSelection(toutSelectionne ? new Set() : new Set(idsVisibles));
  }
  function basculerUn(id: string) {
    const s = new Set(selection);
    if (s.has(id)) s.delete(id);
    else s.add(id);
    setSelection(s);
  }

  const selectionnees = visibles.filter((l) => selection.has(String(l._id)));
  // « Copier les e-mails » et « Exporter en CSV » restent dans la barre des
  // filtres (maquette du 10/12) : ils portent sur la SÉLECTION quand il y en a
  // une, sinon sur toute la liste affichée (filtres et recherche compris).
  const cibles = selectionnees.length > 0 ? selectionnees : visibles;

  async function copierEmails() {
    try {
      await navigator.clipboard.writeText(
        cibles.map((l) => l.email).join(", "),
      );
      toast.success(
        tr("eMailCopie", { count: cibles.length }),
      );
    } catch {
      toast.error(tr("copieImpossible"));
    }
  }

  function exporterCsv() {
    // Export LOCAL : rien ne quitte le navigateur, aucune query de plus. Les
    // colonnes sont celles de l'écran — pas un champ de plus, surtout aucun
    // champ de rémunération (ils ne sortent pas de `listCreators`, cf sa
    // projection explicite).
    const entetes = [
      "Nom",
      "Email",
      "Population",
      "Statut",
      "Langue",
      "Region",
      "Fuseau",
      "Comptes",
      "Publications",
      tr("dernierPost"),
      tr("ajouteLe"),
    ];
    const echappe = (v: string) => `"${v.replace(/"/g, '""')}"`;
    const corps = cibles.map((l) =>
      [
        l.name,
        l.email,
        tKind(resolveCreatorKind(l.kind)),
        tStatus(creatorStatusBadge(l.status).key),
        LOCALE_LABELS[l.locale as Locale] ?? l.locale,
        tRegion(REGION_LABEL_KEYS[l.region]),
        l.activite.zone ?? "",
        String(l.activite.comptes),
        String(l.activite.publications),
        l.activite.lastPostAt ? formatDateFr(l.activite.lastPostAt, loc) : "",
        formatDateFr(l.createdAt, loc),
      ]
        .map(echappe)
        .join(";"),
    );
    // BOM UTF-8 : sans lui, Excel rend « Créateur » en « CrÃ©ateur ».
    const blob = new Blob(["﻿" + [entetes.map(echappe).join(";"), ...corps].join("\r\n")], {
      type: "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `createurs-${projectSlug}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function copierLien(token: string) {
    try {
      await navigator.clipboard.writeText(joinUrl(token));
      toast.success(tr("lienCopie"));
    } catch {
      toast.error(tr("copieImpossible"));
    }
  }

  /**
   * Un clic, sans fenêtre de confirmation : le geste se défait depuis le
   * message qui suit (« Annuler » remet le statut d'avant). Le statut d'avant
   * est celui de la LIGNE au moment du clic, pas une relecture : c'est ce que
   * l'utilisateur voyait quand il a choisi.
   */
  async function changerStatut(
    l: { _id: Id<"creators">; name: string; status: CreatorStatus },
    status: CreatorStatus,
  ) {
    if (status === l.status) return;
    const avant = l.status;
    try {
      await updateCreator({ id: l._id, status });
      toast(tr("statutChange", { name: l.name, status }), {
        duration: 8000,
        action: {
          label: tr("annulerLeChangement"),
          onClick: () => void retablirStatut(l._id, l.name, avant),
        },
      });
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    }
  }

  async function retablirStatut(
    id: Id<"creators">,
    name: string,
    status: CreatorStatus,
  ) {
    try {
      await updateCreator({ id, status });
      toast.success(tr("statutChange", { name, status }));
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    }
  }

  async function regenerer(creatorId: Id<"creators">) {
    try {
      const { token } = await regenerate({ creatorId });
      await copierLien(token);
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    }
  }

  // Ligne de contexte de l'en-tête : le projet, puis l'effectif (« 38
  // créateurs », ou « 12 sur 38 créateurs » quand un filtre retient).
  const effectif =
    creators === undefined
      ? null
      : visibles.length === lignes.length
        ? tr("createur", { count: lignes.length })
        : tr("surCreateur", { count: visibles.length, count2: lignes.length });
  const entete = (
    <AdminPageHeader
      title={title}
      subtitle={
        effectif === null ? projectName : `${projectName} · ${effectif}`
      }
      actions={actions}
    />
  );

  if (creators === undefined) {
    return (
      <>
        {entete}
        <section className="row">
          <Skeleton className="jv-createurs-equipe h-[305px] rounded-[28px]" />
          {montrerGains && (
            <Skeleton className="jv-createurs-tete h-[305px] rounded-[28px]" />
          )}
        </section>
        <Skeleton className="h-[460px] w-full rounded-[28px]" />
      </>
    );
  }

  // Aucun créateur du tout : ni répartition, ni podium, ni outils de liste —
  // une seule carte qui dit quoi faire (maquette du 10/12, état vide).
  if (lignes.length === 0) {
    return (
      <>
        {entete}
        <section className="card">
          <div className="jv-createurs-vide">
            <span className="ei">
              <UsersIcon className="i" aria-hidden />
            </span>
            <b>{tr("aucunCreateurPourLInstant")}</b>
            <span>{tr("inviteTonPremierCreateur")}</span>
            <button type="button" className="wp pp" onClick={onInvite}>
              <PlusIcon className="i s" aria-hidden />
              {tr("inviterUnCreateur")}
            </button>
          </div>
        </section>
      </>
    );
  }

  // Colonnes FIXES : case, Créateur (visage, nom, e-mail), Statut, Langue,
  // Heure locale, Comptes, Publis, Dernier post, actions. « Gains du cycle »
  // s'y ajoute avec le droit `payments.manage`. Ce nombre pilote le `colSpan`
  // des lignes de groupe : faux, le titre de groupe n'occupe plus toute la
  // largeur et la grille se désaligne.
  const colonnes = 9 + (montrerGains ? 1 : 0);

  const totauxDe = (g: { lignes: Ligne[] }) =>
    montrerGains
      ? sumByCurrency(
          g.lignes.map((l) => ({
            amount: l.gains ?? 0,
            currency: l.gainsCurrency,
          })),
        )
      : null;

  return (
    <>
      {entete}

      {/* ── Rangée de tête : l'équipe par statut, puis le podium du cycle
             (et, ouvert, le classement complet en pleine largeur dessous). ── */}
      <section className="row">
        <EquipeApercu statuts={lignes.map((l) => l.status)} />
        {montrerGains && (
          <CycleLeaderStrip
            data={classement}
            currency={payCurrency}
            avatarDe={(id) => activiteParId.get(id)?.avatarUrl ?? null}
            postsDe={(id) => activiteParId.get(id)?.publications ?? null}
          />
        )}
      </section>

      <section className="card jv-createurs-annu">
        {/* ── Recherche à gauche ; regroupement, tri et vue à droite. ── */}
        <div className="jv-createurs-outils">
          <label className="jv-createurs-champ">
            <SearchIcon className="i s" aria-hidden />
            <input
              type="search"
              value={recherche}
              onChange={(e) => setRecherche(e.target.value)}
              placeholder={tr("chercherUnNomUnE")}
              aria-label={tr("chercherUnCreateur")}
            />
          </label>

          <div className="ca">
            <MenuPilule
              label={tr("grouperPar")}
              value={groupe}
              onChange={(v) => changerGroupe(v as Groupe)}
              testId="grouper-par"
              options={GROUPES.filter((g) => g !== "kind" || montrerPopulation).map(
                (g) => ({ value: g, label: tGroup(g) }),
              )}
            />
            <MenuPilule
              label={tr("trierPar")}
              value={tri}
              onChange={(v) => changerTri(v as Tri)}
              options={TRIS.filter((t) => t !== "gains" || montrerGains).map((t) => ({
                value: t,
                label: tSort(t),
              }))}
            />
            {/* Sur téléphone, la liste n'est pas proposée : le tableau ne tient
                pas, les cartes s'imposent (cf `vueEffective`). */}
            <div className="seg jv-createurs-vues max-md:!hidden">
              <ViewButton actif={vue === "list"} onClick={() => changerVue("list")} label={tr("vueListe")}>
                <ListIcon className="i s" />
              </ViewButton>
              <ViewButton actif={vue === "cards"} onClick={() => changerVue("cards")} label={tr("vueCartes")}>
                <LayoutGridIcon className="i s" />
              </ViewButton>
            </div>
          </div>
        </div>

        {/* ── Les axes de filtre en pilules ; à droite, ce qu'on fait de la
               liste (ou de la sélection quand il y en a une). ── */}
        <div className="jv-createurs-filtres">
          {/* Enveloppes `data-testid` : le déclencheur de FilterMultiSelect
              n'est pas atteignable par `getByRole("combobox")` (le `render`
              de base-ui écrase le rôle), et son libellé visible est le même
              pour plusieurs menus (« Toutes »). Sans ancre stable, les specs
              visent au jugé. */}
          {montrerPopulation && (
            <div data-testid="filtre-population" className="jv-createurs-filtre">
              <FilterMultiSelect
                label={tr("population")}
                allLabel={tr("toutes")}
                selectedValues={filtres.kind}
                onChange={(v) => changerFiltre("kind", v)}
                options={optionsDe(CREATOR_KINDS, effectifs("kind"), (k) => tKind(k))}
                width={DECLENCHEUR_PILULE}
              />
            </div>
          )}
          <div data-testid="filtre-langue" className="jv-createurs-filtre">
            <FilterMultiSelect
              label={tr("langue")}
              allLabel={tr("toutes")}
              selectedValues={filtres.locale}
              onChange={(v) => changerFiltre("locale", v)}
              options={optionsDe(LOCALES, effectifs("locale"), (l) => LOCALE_LABELS[l])}
              width={DECLENCHEUR_PILULE}
            />
          </div>
          <div data-testid="filtre-region" className="jv-createurs-filtre">
            <FilterMultiSelect
              label={tr("region")}
              allLabel={tr("toutes")}
              selectedValues={filtres.region}
              onChange={(v) => changerFiltre("region", v)}
              options={optionsDe(REGION_ORDER, effectifs("region"), (r) => tRegion(REGION_LABEL_KEYS[r]))}
              width={DECLENCHEUR_PILULE}
            />
          </div>
          <div data-testid="filtre-statut" className="jv-createurs-filtre">
            <FilterMultiSelect
              label={tr("statut")}
              allLabel={tr("tous")}
              selectedValues={filtres.status}
              onChange={(v) => changerFiltre("status", v)}
              options={optionsDe(
                CREATOR_STATUS_ORDER,
                effectifs("status"),
                (s) => tStatus(creatorStatusBadge(s).key),
              )}
              width={DECLENCHEUR_PILULE}
            />
          </div>

          <div className="ca">
            {selectionnees.length > 0 && (
              <>
                <span className="st v">
                  {tr("selectionne", { count: selectionnees.length })}
                </span>
                <button
                  type="button"
                  onClick={() => setSelection(new Set())}
                  className="lnk jv-createurs-desel"
                >
                  {tr("toutDeselectionner")}
                </button>
              </>
            )}
            <button
              type="button"
              className="ol"
              onClick={copierEmails}
              disabled={cibles.length === 0}
            >
              <MailIcon className="i s" aria-hidden />
              {tr("copierLesEMails")}
            </button>
            <button
              type="button"
              className="ol"
              onClick={exporterCsv}
              disabled={cibles.length === 0}
            >
              <DownloadIcon className="i s" aria-hidden />
              {tr("exporterEnCsv")}
            </button>
          </div>
        </div>

        {visibles.length === 0 ? (
          <div className="jv-createurs-vide">
            <span className="ei">
              <SearchIcon className="i" aria-hidden />
            </span>
            <span>{tr("aucunCreateurNeCorrespondRetire")}</span>
          </div>
        ) : vueEffective === "list" ? (
          <div className="tw">
            <table className="tb">
              <thead>
                <tr>
                  <th className="jv-createurs-c0">
                    <input
                      type="checkbox"
                      checked={toutSelectionne}
                      onChange={basculerTout}
                      aria-label={tr("toutSelectionner")}
                      className="jv-createurs-case"
                    />
                  </th>
                  <th className={cn(tri === "name" && "on")}>{tr("createurCol")}</th>
                  <th>{tr("statut")}</th>
                  <th>{tr("langue")}</th>
                  <th>{tr("heureLocale")}</th>
                  <th className="nu">{tr("comptes")}</th>
                  <th className={cn("nu", tri === "publications" && "on")}>
                    {tr("publis")}
                  </th>
                  <th className={cn(tri === "lastPost" && "on")}>{tr("dernierPost")}</th>
                  {montrerGains && (
                    <th className={cn("nu", tri === "gains" && "on")}>
                      {tr("gainsDuCycle")}
                    </th>
                  )}
                  <th className="nu" />
                </tr>
              </thead>
              <tbody>
                {groupes.map((g) => (
                  <Fragment key={g.clef}>
                    {g.titre && (
                      <tr className="jv-createurs-lgrp">
                        <td colSpan={colonnes}>
                          <EnteteGroupe
                            titre={g.titre}
                            alerte={groupe === "region" && g.clef === "unknown"}
                            effectif={g.lignes.length}
                            totals={totauxDe(g)}
                          />
                        </td>
                      </tr>
                    )}
                    {g.lignes.map((l) => (
                      <tr
                        key={String(l._id)}
                        className={cn(ETEINTES.has(l.status) && "jv-createurs-eteinte")}
                      >
                        <td>
                          <input
                            type="checkbox"
                            checked={selection.has(String(l._id))}
                            onChange={() => basculerUn(String(l._id))}
                            // ⚠️ JAMAIS le nom de la ligne dans un aria-label :
                            // le nom accessible remonte sur la CELLULE, et
                            // `getByRole("cell", { name })` — qui matche par
                            // sous-chaîne — en trouve alors trois au lieu
                            // d'une. Les specs visent le testid, scopé à la
                            // ligne.
                            aria-label={tr("selectionnerCeCreateur")}
                            data-testid="row-select"
                            className="jv-createurs-case"
                          />
                        </td>
                        <td className="jv-createurs-cid">
                          <Identite
                            ligne={l}
                            href={projectPath(`/createurs/${l._id}`)}
                            montrerPopulation={montrerPopulation}
                          />
                        </td>
                        <td>
                          <StatutCreateur status={l.status} />
                        </td>
                        {/* Langue RÉSOLUE (users.locale → creators.locale → fr),
                            servie par le serveur. Sans cette colonne, on filtre
                            à l'aveugle : rien ne dirait que le filtre a raison. */}
                        <td>{LOCALE_LABELS[l.locale as Locale] ?? l.locale}</td>
                        <td>
                          <HeureLocale
                            zone={l.activite.zone}
                            source={l.activite.zoneSource}
                            maintenant={maintenant}
                          />
                        </td>
                        <td data-testid="cell-comptes" className="nu">
                          {l.activite.comptes === 0 ? "—" : l.activite.comptes}
                        </td>
                        <td className="nu">
                          {l.activite.publications === 0 ? "—" : l.activite.publications}
                        </td>
                        <td>
                          <DernierPost lastPostAt={l.activite.lastPostAt} maintenant={maintenant} />
                        </td>
                        {montrerGains && (
                          <td className="nu jv-createurs-mny">
                            {l.gains === null
                              ? "—"
                              : formatMoney(l.gains, l.gainsCurrency ?? payCurrency, loc)}
                          </td>
                        )}
                        <td className="nu">
                          <ActionsLigne
                            ligne={l}
                            onStatut={
                              peutChangerStatut ? (st) => void changerStatut(l, st) : null
                            }
                            onCopier={copierLien}
                            onRegenerer={regenerer}
                            onDelete={onDelete}
                          />
                        </td>
                      </tr>
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div>
            {groupes.map((g) => (
              <section key={g.clef} className="jv-createurs-sec">
                {g.titre && (
                  <EnteteGroupe
                    titre={g.titre}
                    alerte={groupe === "region" && g.clef === "unknown"}
                    effectif={g.lignes.length}
                    totals={totauxDe(g)}
                  />
                )}
                <div className="jv-createurs-cards">
                  {g.lignes.map((l) => (
                    <CarteCreatrice
                      key={String(l._id)}
                      ligne={l}
                      href={projectPath(`/createurs/${l._id}`)}
                      maintenant={maintenant}
                      currency={payCurrency}
                      montrerGains={montrerGains}
                      montrerPopulation={montrerPopulation}
                      selectionnee={selection.has(String(l._id))}
                      onToggle={() => basculerUn(String(l._id))}
                    />
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}
      </section>
    </>
  );
}

/**
 * Déclencheur des filtres partagés (FilterMultiSelect), posé DANS la pilule
 * `.jv-createurs-filtre` : nu, sans fond ni bordure — la pilule porte le fond.
 * Passé par la prop `width`, seule entrée de classes du composant partagé ;
 * variantes `admin:` pour remplacer les siennes (tailwind-merge).
 */
const DECLENCHEUR_PILULE =
  "admin:h-10 admin:gap-2 admin:rounded-full admin:border-transparent admin:bg-transparent admin:pr-3.5 admin:pl-2 admin:text-[14px] admin:font-medium admin:text-[var(--jv-ctl-tx)] admin:shadow-none admin:hover:bg-transparent admin:hover:shadow-none aria-expanded:bg-transparent dark:border-transparent dark:bg-transparent dark:hover:bg-transparent";

/**
 * Menu déroulant en pilule (`.dd` de la maquette) : « Grouper par  Région ⌄ ».
 *
 * Reste un vrai `<select>` (clavier, roue native du téléphone, et les specs
 * gardent `toHaveValue` / `option[value=…]`) : il est posé, transparent, sur
 * TOUTE la pilule, si bien qu'un clic n'importe où l'ouvre. La valeur affichée
 * est un texte à nous, masqué aux lecteurs d'écran (le `<select>` la dit déjà).
 */
function MenuPilule({
  label,
  value,
  options,
  onChange,
  testId,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (v: string) => void;
  testId?: string;
}) {
  const courant = options.find((o) => o.value === value)?.label ?? value;
  return (
    <label className="dd jv-createurs-menu">
      <span className="mut3">{label}</span>
      <span aria-hidden>{courant}</span>
      <ChevronDownIcon className="i s" aria-hidden />
      <select value={value} onChange={(e) => onChange(e.target.value)} data-testid={testId}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

const MENU_TITRE =
  "px-3 pt-2.5 pb-1 text-[11.5px] font-semibold tracking-[.08em] uppercase text-[var(--jv-tx3)]";
const MENU_LIGNE =
  "h-10 gap-2.5 rounded-xl px-3 text-[14.5px] font-medium whitespace-nowrap focus:bg-[var(--jv-ctl)]";

/**
 * Menu « … » d'une ligne : statut, lien d'invitation, suppression.
 *
 * Le menu prenait la LARGEUR DU BOUTON (`w-(--anchor-width)` du composant,
 * plancher de 128 px) : « Supprimer le créateur » s'y cassait sur trois
 * lignes. Il a désormais sa propre largeur, et chaque entrée tient sur une.
 */
function ActionsLigne({
  ligne: l,
  onStatut,
  onCopier,
  onRegenerer,
  onDelete,
}: {
  ligne: Ligne;
  /** null = pas le droit `creators.manage` : le groupe Statut n'existe pas. */
  onStatut: ((status: CreatorStatus) => void) | null;
  onCopier: (token: string) => void;
  onRegenerer: (id: Id<"creators">) => void;
  onDelete: (cible: { id: Id<"creators">; name: string }) => void;
}) {
  const tr = useTranslations("admin.creators.CreatorsDirectory");
  const tStatus = useTranslations("admin.creators.status");
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            className="ib sm"
            aria-label={tr("actions")}
            data-testid="row-actions"
          >
            {/* Les trois points de la maquette (traits ronds épais), plus
                ronds que ceux de lucide. */}
            <svg className="i k" viewBox="0 0 24 24" aria-hidden>
              <path d="M6 12h.01M12 12h.01M18 12h.01" />
            </svg>
          </button>
        }
      />
      <DropdownMenuContent align="end" className="w-auto min-w-64 rounded-[18px] p-1.5">
        {onStatut && (
          <>
            <DropdownMenuGroup>
              <DropdownMenuLabel className={MENU_TITRE}>{tr("statut")}</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={l.status}
                onValueChange={(v) => onStatut(v as CreatorStatus)}
              >
                {CREATOR_STATUS_ORDER.map((s) => (
                  <DropdownMenuRadioItem
                    key={s}
                    value={s}
                    closeOnClick
                    data-testid={`row-status-${s}`}
                    className={cn(MENU_LIGNE, "pr-10 data-[checked]:font-semibold")}
                  >
                    {/* Teinte de sa pilule et de l'anneau du visage. */}
                    <i aria-hidden className={cn("jv-createurs-point", TEINTE_STATUT[s])} />
                    {tStatus(creatorStatusBadge(s).key)}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
            <DropdownMenuSeparator className="mx-1.5 my-1.5" />
          </>
        )}
        {l.invitation ? (
          <>
            <DropdownMenuGroup>
              <DropdownMenuLabel className={MENU_TITRE}>{tr("invitation")}</DropdownMenuLabel>
              <DropdownMenuItem
                className={MENU_LIGNE}
                onClick={() => onCopier(l.invitation!.token)}
              >
                <Link2Icon className="text-[var(--jv-tx2)]" aria-hidden />
                {tr("copierLeLien")}
              </DropdownMenuItem>
              <DropdownMenuItem className={MENU_LIGNE} onClick={() => onRegenerer(l._id)}>
                <RefreshCwIcon className="text-[var(--jv-tx2)]" aria-hidden />
                {tr("regenererLeLien")}
              </DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator className="mx-1.5 my-1.5" />
          </>
        ) : null}
        <DropdownMenuItem
          onClick={() => onDelete({ id: l._id, name: l.name })}
          data-testid="row-delete"
          className={cn(
            MENU_LIGNE,
            "text-[var(--jv-neg)] focus:bg-[var(--jv-neg-bg)] focus:text-[var(--jv-neg)]",
          )}
        >
          <Trash2Icon className="size-[17px] text-[var(--jv-neg)]" aria-hidden />
          {tr("supprimerLeCreateur")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Options d'un menu de filtre, effectif compris. Une option à zéro reste
 *  affichée : la faire disparaître ferait croire que la valeur n'existe pas. */
function optionsDe<T extends string>(
  valeurs: readonly T[],
  compte: Map<string, number>,
  label: (v: T) => string,
): FilterMultiSelectOption[] {
  return valeurs.map((v) => ({
    value: v,
    label: label(v),
    count: compte.get(v) ?? 0,
    muted: (compte.get(v) ?? 0) === 0,
  }));
}

/** Titre d'un groupe — les libellés viennent du catalogue, via l'écran. */
function titreGroupe(
  groupe: Groupe,
  clef: string,
  t: { region: (k: string) => string; status: (k: string) => string; kind: (k: string) => string },
): string {
  switch (groupe) {
    case "region":
      return t.region(REGION_LABEL_KEYS[clef as RegionKey]) ?? clef;
    case "status":
      return t.status(creatorStatusBadge(clef as CreatorStatus).key);
    case "locale":
      return LOCALE_LABELS[clef as Locale] ?? clef;
    case "kind":
      return t.kind(clef) ?? clef;
    default:
      return clef;
  }
}

function EnteteGroupe({
  titre,
  effectif,
  totals,
  alerte,
}: {
  titre: string;
  effectif: number;
  /**
   * Gains du groupe PAR DEVISE (jamais fondus : cf lib/money-by-currency), ou
   * `null` sans le droit `payments.manage`.
   */
  totals: MoneyByCurrency | null;
  /** Groupe « fuseau non renseigné » : une file de travail, pas une région. */
  alerte?: boolean;
}) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.creators.EnteteGroupe");
  return (
    <div data-testid="entete-groupe" className="jv-createurs-groupe">
      <b className={cn(alerte && "w")}>{titre}</b>
      <span>{tr("createur", { effectif: effectif })}</span>
      {totals !== null && hasAmount(totals) && (
        <span className="m">
          {tr("ceCycle", {
            amount: formatMoneyByCurrency(
              totals.filter((t) => t.amount > 0),
              loc,
            ),
          })}
        </span>
      )}
    </div>
  );
}

/**
 * Le visage (anneau de la couleur du statut), le nom — lien vers la fiche —,
 * l'étiquette Talent / Clippeur, et l'e-mail en dessous.
 *
 * L'étiquette ne se montre que sur un projet qui MÉLANGE les populations, et
 * pas pour les partenaires (le cas courant) : sur un projet 100 % partenaires,
 * dix-sept étiquettes identiques ne disent rien.
 */
function Identite({
  ligne: l,
  href,
  montrerPopulation,
}: {
  ligne: Ligne;
  href: string;
  montrerPopulation: boolean;
}) {
  const tKindShort = useTranslations("admin.creators.kindShort");
  const kind = resolveCreatorKind(l.kind);
  return (
    <span className="jv-createurs-ident">
      <CreatorAvatar
        name={l.name}
        avatarUrl={l.activite.avatarUrl}
        jv
        className={cn("jv-createurs-anneau", TEINTE_STATUT[l.status] ?? "n")}
      />
      <span className="t">
        <b>
          <Link href={href} prefetch={false}>
            {l.name}
          </Link>
          {montrerPopulation && kind !== "partner" && (
            <span className="tg v" data-testid="etiquette-population">
              {tKindShort(kind)}
            </span>
          )}
        </b>
        {/* TRONQUÉ (240 px) : un e-mail de créatrice fait facilement quarante
            caractères. La valeur entière reste au survol. */}
        <span title={l.email}>{l.email}</span>
      </span>
    </span>
  );
}

/** « hier » en vert, « il y a 3 j » en ambre, « il y a 18 j » en rouge. */
function DernierPost({
  lastPostAt,
  maintenant,
}: {
  lastPostAt: number | null;
  maintenant: number;
}) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.creators.CreatorsDirectory");
  const tCreators = useTranslations("admin.creators");
  if (lastPostAt === null) {
    return <span className="jv-createurs-anc n">{tr("jamaisPublie")}</span>;
  }
  const jours = joursDepuis(lastPostAt, maintenant);
  return (
    <span
      className={cn("jv-createurs-anc", teinteAnciennete(jours))}
      title={formatDateFr(lastPostAt, loc)}
    >
      {tCreators("anciennete", { n: jours })}
    </span>
  );
}

/**
 * « São Paulo 09:20 » — l'heure QU'IL EST CHEZ ELLE.
 *
 * Un fuseau non confirmé porte une pastille ambre : c'est la distinction que la
 * fiche fait déjà entre un FAIT (elle l'a validé) et une SUPPOSITION (saisi à la
 * main, ou déduit du pays de ses comptes). Sans elle, l'écran donne à toutes ces
 * heures la même autorité. Un fuseau confirmé garde la place de la pastille,
 * pour que les villes restent alignées.
 */
function HeureLocale({
  zone,
  source,
  maintenant,
}: {
  zone: string | null;
  source: string | null;
  maintenant: number;
}) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.creators.HeureLocale");
  const tZoneNs = useTranslations("admin.creators.timezone");
  const tZone = (key: string) => tZoneNs(key as Parameters<typeof tZoneNs>[0]);
  if (!zone) {
    return <span className="jv-createurs-anc n">{tr("nonRenseigne")}</span>;
  }
  const heure = localTimeIn(zone, maintenant, loc);
  const confirme = source === "confirmed";
  return (
    <span
      className="jv-createurs-heure"
      title={
        confirme
          ? tr("confirmeParElle", { zone: zone })
          : tr("aConfirmer", {
              zone,
              source: source === "inferred" ? "inferred" : "manual",
            })
      }
    >
      <i aria-hidden className={cn(confirme && "off")} />
      <span>
        {shortZoneLabel(zone, zoneLabelKey(zone) === null ? undefined : tZone(zoneLabelKey(zone)!))}
      </span>
      {heure && <em>{heure}</em>}
    </span>
  );
}

function ViewButton({
  actif,
  onClick,
  label,
  children,
}: {
  actif: boolean;
  onClick: () => void;
  label: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={actif}
      aria-label={label}
    >
      {children}
    </button>
  );
}

function CarteCreatrice({
  ligne,
  href,
  maintenant,
  currency,
  montrerGains,
  montrerPopulation,
  selectionnee,
  onToggle,
}: {
  ligne: Ligne;
  href: string;
  maintenant: number;
  currency?: string | null;
  montrerGains: boolean;
  montrerPopulation: boolean;
  selectionnee: boolean;
  onToggle: () => void;
}) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.creators.CarteCreatrice");
  return (
    <div
      className={cn(
        "jv-createurs-cc",
        selectionnee && "on",
        ETEINTES.has(ligne.status) && "jv-createurs-eteinte",
      )}
    >
      <div className="hd">
        <input
          type="checkbox"
          checked={selectionnee}
          onChange={onToggle}
          aria-label={tr("selectionnerCeCreateur")}
          className="jv-createurs-case"
        />
        <Identite ligne={ligne} href={href} montrerPopulation={montrerPopulation} />
      </div>

      <div className="mt">
        <StatutCreateur status={ligne.status} />
        <span>{LOCALE_LABELS[ligne.locale as Locale] ?? ligne.locale}</span>
        <HeureLocale
          zone={ligne.activite.zone}
          source={ligne.activite.zoneSource}
          maintenant={maintenant}
        />
      </div>

      <div className="ft">
        <span>
          {tr("comptePubli", { comptes: ligne.activite.comptes, publications: ligne.activite.publications })}
        </span>
        <DernierPost lastPostAt={ligne.activite.lastPostAt} maintenant={maintenant} />
      </div>
      {montrerGains && ligne.gains !== null && (
        <div className="g">
          {formatMoney(ligne.gains, ligne.gainsCurrency ?? currency, loc)}
          <em>{tr("ceCycle")}</em>
        </div>
      )}
    </div>
  );
}
