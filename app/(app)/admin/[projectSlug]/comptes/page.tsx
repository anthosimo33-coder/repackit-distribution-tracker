"use client";

import {
  Fragment,
  Suspense,
  useCallback,
  useMemo,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useProjectQueryEnVeille } from "@/components/project/use-project-convex";
import {
  useProject,
  useProjectPath,
  useProjectId,
} from "@/components/project/ProjectProvider";
import { api } from "@/convex/_generated/api";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import { countryLabel, countryName } from "@/lib/countries";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AlertCircleIcon,
  AtSignIcon,
  CheckCircle2Icon,
  PlusIcon,
  UsersIcon,
  TargetIcon,
  SearchIcon,
  ChevronUpIcon,
  ChevronDownIcon,
  ExternalLinkIcon,
  FlameIcon,
  XIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  getEffectiveStatus,
  getStatusBadge,
  WARMUP_DONE_CONFIG,
  type CompteStatus,
} from "@/lib/compte-status";
import { lastCheck } from "@/lib/warmup";
import { compteProfileUrl } from "@/lib/compte-profile-url";
import { isCreatorInactive } from "@/lib/creator-status";
import {
  buildCountryOptions,
  matchesCountryFilter,
  NO_COUNTRY,
} from "@/lib/country-filter";
import {
  warmupStateOf,
  compareUrgence,
  type WarmupState,
} from "@/lib/compte-warmup-state";
import {
  groupComptes,
  collisionsDeMesure,
  type GroupAxis,
  type SortKey,
  type SortDir,
} from "@/lib/compte-grouping";
import { PersonnesManagerSection } from "@/components/comptes/PersonnesManagerSection";
import { IcpsManagerSection } from "@/components/icps/IcpsManagerSection";
import { WarmupGuideButton } from "@/components/warmup/WarmupGuideButton";
import { WarmupSettingsButton } from "@/components/warmup/WarmupSettingsButton";
import CompteDialog, { type Compte } from "@/components/comptes/CompteDialog";
import { CompteAdminActions } from "@/components/comptes/CompteAdminActions";
import { ComptesAValiderSection } from "@/components/comptes/ComptesAValiderSection";
import {
  Drapeau,
  PdpCompte,
  initialeDe,
  teinteDe,
  usePhotosComptes,
} from "@/components/comptes/PdpCompte";
import { VisageAv } from "@/components/creators/VisageAv";
import { PlatformLabel, PlatformLogo } from "@/components/PlatformLogo";
import { useIsMobile } from "@/components/layout/use-is-mobile";
import type { FunctionReturnType } from "convex/server";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useLabel } from "@/lib/use-label";
import { formatDate, formatNumber } from "@/lib/format";
import { PLATEFORMES, type Plateforme } from "@/convex/platforms";

type StatusFilter = "all" | CompteStatus;

// Libellés : `admin.accounts.statusFilter.<valeur>`.
const STATUS_FILTER_OPTIONS = ["all", "actif", "warmup", "shadowban", "archived"] as const satisfies readonly StatusFilter[];

type PlateformeFilter = "all" | Plateforme;
// Seul « all » est un libellé : les trois autres sont des noms de plateformes.
const PLATEFORME_FILTER_OPTIONS = ["all", ...PLATEFORMES] as const satisfies readonly PlateformeFilter[];

// Libellés : `admin.accounts.groupBy.<valeur>`.
const GROUP_OPTIONS = ["creator", "pays", "plateforme", "none"] as const satisfies readonly GroupAxis[];

// "all" | "internal" (comptes sans créateur) | <creatorId>.
type CreatorFilter = string;

// "all" | NO_COUNTRY (comptes sans pays ciblé) | <code ISO>.
type PaysFilter = string;

/**
 * COLONNES FIXES de la table : Compte, État, Repères, Vues, Posts, Dernier
 * post, actions. Ce nombre pilote le `colSpan` des lignes de groupe : faux, le
 * titre de groupe n'occupe plus toute la largeur et la grille se désaligne
 * (même piège que l'écran Créateurs).
 */
const COLONNES = 7;

const JOUR = 86_400_000;

export default function ComptesPage() {
  return (
    <Suspense fallback={<Skeleton className="h-64 w-full rounded-[28px]" />}>
      <ComptesPageInner />
    </Suspense>
  );
}

/**
 * Admin — parc de comptes du projet.
 *
 * L'écran listait 33 lignes à plat, triées par handle : il ouvrait sur le plus
 * petit compte pendant que la créatrice qui porte 83 % des vues dormait plus
 * bas, sur trois lignes qu'aucun regroupement ne rassemblait. D'où les groupes
 * par créateur, le tri par vues, et — refonte du 10/12 — un écran « vivant » :
 * la PHOTO de chaque compte avec le logo de sa plateforme, la plateforme et le
 * pays sous le handle, des pilules d'état en couleur, un dernier post coloré
 * par son ancienneté, et cinq tuiles de comptage qui filtrent la liste.
 *
 * ⚠️ CE QUE LA REFONTE NE TOUCHE PAS, ET POURQUOI. La table reste une VRAIE
 * table, la cellule du compte est une `<td>` (rôle « cell ») qui commence par
 * le handle, les en-têtes triables restent des boutons nommés « Vues » /
 * « Posts » / « Dernier post », le filtre de statut reste un `Select` étiqueté
 * « Filtrer par statut » (les tuiles le pilotent, il le reflète), le menu de
 * ligne reste le DERNIER bouton de la ligne, et un compteur à zéro s'écrit
 * « 0 » et non « — ». Une vingtaine de specs e2e s'y appuient
 * (`getByRole("cell", { name: "@handle" })`, `getByRole("combobox", …)`,
 * `row.getByRole("button").last()`), et elles gardent des comportements
 * réels : réassignation, archivage, warmup par plateforme.
 */
function ComptesPageInner() {
  const tr = useTranslations("admin.accounts.ComptesPageInner");
  const loc = useIntlLocale();
  const tStatus = useTranslations("admin.accounts.statusFilter");
  const tGroup = useTranslations("admin.accounts.groupBy");
  const etiquetteChauffe = useEtiquetteChauffe();
  const router = useRouter();
  const projectPath = useProjectPath();
  const projectId = useProjectId();
  const { project } = useProject();
  const searchParams = useSearchParams();
  const isMobile = useIsMobile();
  const comptes = useProjectQueryEnVeille(api.comptes.listComptes, {});
  const photos = usePhotosComptes();
  const [addOpen, setAddOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<Compte | null>(null);
  const [recherche, setRecherche] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [plateformeFilter, setPlateformeFilter] =
    useState<PlateformeFilter>("all");
  const [creatorFilter, setCreatorFilter] = useState<CreatorFilter>("all");
  const [paysFilter, setPaysFilter] = useState<PaysFilter>("all");
  const [groupe, setGroupe] = useState<GroupAxis>("creator");
  // Un écran d'exploitation ouvre sur ce qui pèse. L'alphabet reste à un clic.
  const [sortKey, setSortKey] = useState<SortKey>("vues");
  const [sortDir, setSortDir] = useState<SortDir>("desc");

  const viewParam = searchParams.get("view");
  const isPersonnesView = viewParam === "personnes";
  const isIcpsView = viewParam === "icps";

  function navigate(view: "personnes" | "icps" | null) {
    const params = new URLSearchParams(searchParams);
    if (view) params.set("view", view);
    else params.delete("view");
    const qs = params.toString();
    router.replace(projectPath(qs ? `/comptes?${qs}` : "/comptes"));
  }

  // Compteurs par statut (sur l'ensemble, hors filtre) pour les tuiles.
  const counts = useMemo(() => {
    const acc = { actif: 0, warmup: 0, shadowban: 0, archived: 0 };
    for (const c of comptes ?? []) acc[getEffectiveStatus(c)]++;
    return acc;
  }, [comptes]);

  // Options du filtre créateur : les créatrices EN ACTIVITÉ qui ont un compte.
  // Celles qui sont sorties du parc (en pause, parties) n'y figurent plus —
  // leurs comptes restent dans la table et la recherche les retrouve par nom.
  // Exception : celle qui est déjà sélectionnée, sinon le déclencheur
  // afficherait un filtre que le menu ne propose pas.
  const creatorOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of comptes ?? []) {
      if (!c.creatorId || !c.creator) continue;
      if (isCreatorInactive(c.creator.status) && c.creatorId !== creatorFilter)
        continue;
      map.set(c.creatorId, c.creator.name);
    }
    return [...map.entries()]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name, "fr"));
  }, [comptes, creatorFilter]);

  // Options du filtre pays : les pays ciblés présents, le plus fourni d'abord.
  const paysOptions = useMemo(
    () => buildCountryOptions((comptes ?? []).map((c) => [c.targetCountry])),
    [comptes],
  );
  // « 🇫🇷 France » dans la langue du lecteur ; le filtre ET les titres de
  // groupe le lisent.
  const libellePays = useCallback(
    (code: string | null) =>
      code === null || code === NO_COUNTRY
        ? tr("sansPays")
        : (countryLabel(code, loc) ?? code),
    [tr, loc],
  );

  function toggleSort(key: SortKey) {
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      // Perf : tri descendant par défaut (le plus performant d'abord) ;
      // handle : ascendant (ordre alphabétique).
      setSortDir(key === "handle" ? "asc" : "desc");
    }
  }

  function reinitialiserFiltres() {
    setRecherche("");
    setStatusFilter("all");
    setPlateformeFilter("all");
    setCreatorFilter("all");
    setPaysFilter("all");
  }

  // Filtres combinables (recherche × statut × plateforme × créateur × pays).
  const visibles = useMemo(() => {
    const q = recherche.trim().toLowerCase();
    return (comptes ?? []).filter((c) => {
      if (statusFilter !== "all" && getEffectiveStatus(c) !== statusFilter)
        return false;
      if (plateformeFilter !== "all" && c.plateforme !== plateformeFilter)
        return false;
      if (
        paysFilter !== "all" &&
        !matchesCountryFilter([c.targetCountry], new Set([paysFilter]))
      )
        return false;
      if (creatorFilter === "internal" && c.creatorId) return false;
      if (
        creatorFilter !== "all" &&
        creatorFilter !== "internal" &&
        c.creatorId !== creatorFilter
      )
        return false;
      if (q === "") return true;
      // Le handle ET le nom du créateur : on cherche un prénom aussi souvent
      // qu'un pseudo, et ses comptes ne le portent pas dans leur nom.
      return (
        c.handle.toLowerCase().includes(q) ||
        (c.creator?.name ?? "").toLowerCase().includes(q)
      );
    });
  }, [
    comptes,
    recherche,
    statusFilter,
    plateformeFilter,
    creatorFilter,
    paysFilter,
  ]);

  /** Total du PROJET — dénominateur des parts, insensible aux filtres. */
  const totalVuesProjet = useMemo(
    () => (comptes ?? []).reduce((s, c) => s + c.perf.vuesCumulees, 0),
    [comptes],
  );
  /**
   * Le plus gros compte du PROJET — longueur pleine de la barre de vues. Comme
   * les parts, insensible aux filtres : isoler une plateforme ne doit pas
   * gonfler les barres de ses comptes.
   */
  const vuesMax = useMemo(
    () => Math.max(0, ...(comptes ?? []).map((c) => c.perf.vuesCumulees)),
    [comptes],
  );

  const groupes = useMemo(
    () =>
      groupComptes(
        visibles,
        groupe,
        sortKey,
        sortDir,
        totalVuesProjet,
        tr("interne"),
        libellePays,
      ),
    [visibles, groupe, sortKey, sortDir, totalVuesProjet, tr, libellePays],
  );

  /**
   * Instant de référence, figé au montage. Un `Date.now()` dans le `useMemo`
   * serait impur (react-hooks/purity), et surtout le bandeau se recalculerait à
   * chaque rendu. Conséquence assumée : un onglet laissé ouvert toute la nuit
   * garde la journée de la veille jusqu'au rechargement.
   */
  const [maintenant] = useState(() => Date.now());

  /**
   * Chauffes qui réclament un geste, la plus en retard d'abord. Trois états
   * distincts au lieu d'un seul « warmup » : ce qui TRAÎNE ne se confond plus
   * avec le check ordinaire du jour.
   */
  const aTraiter = useMemo(() => {
    return (comptes ?? [])
      .map((c) => ({ compte: c, etat: warmupStateOf(c, maintenant) }))
      .filter(
        (x) => x.etat.kind === "enSouffrance" || x.etat.kind === "duJour",
      )
      .sort((a, b) => compareUrgence(a.etat, b.etat));
  }, [comptes, maintenant]);

  const enSouffrance = aTraiter.filter(
    (x) => x.etat.kind === "enSouffrance",
  ).length;

  /**
   * Comptes ACTIFS qui n'ont jamais rien publié — six sur vingt-sept en
   * production. Rien ne les distinguait d'un compte qui tourne.
   */
  const jamaisPublie = useMemo(
    () =>
      (comptes ?? []).filter(
        (c) => getEffectiveStatus(c) === "actif" && c.perf.nbPublies === 0,
      ).length,
    [comptes],
  );

  /** Plateformes et pays ciblés distincts du parc (tuile « Tous »). */
  const repartition = useMemo(() => {
    const plateformes = new Set<string>();
    const pays = new Set<string>();
    for (const c of comptes ?? []) {
      plateformes.add(c.plateforme);
      if (c.targetCountry) pays.add(c.targetCountry);
    }
    return { plateformes: plateformes.size, pays: pays.size };
  }, [comptes]);

  /** Deux comptes d'une même plateforme sur la même clé de mesure (cf #196). */
  const collisions = useMemo(
    () => collisionsDeMesure(comptes ?? []),
    [comptes],
  );

  if (isPersonnesView) {
    return (
      <div className="main jv-createurs">
        <PersonnesManagerSection onBack={() => navigate(null)} />
      </div>
    );
  }

  if (isIcpsView) {
    return (
      <div className="main jv-createurs">
        <IcpsManagerSection onBack={() => navigate(null)} />
      </div>
    );
  }

  const subtitle =
    comptes === undefined
      ? tr("chargement")
      : [
          project.name,
          tr("nbComptes", { count: comptes.length }),
          ...(totalVuesProjet > 0
            ? [tr("vuesCumulees", { value: formatVuesCompactes(totalVuesProjet, loc) })]
            : []),
        ].join(" · ");

  const filtreActif =
    recherche.trim() !== "" ||
    statusFilter !== "all" ||
    plateformeFilter !== "all" ||
    creatorFilter !== "all" ||
    paysFilter !== "all";

  return (
    <div className="main jv-comptes">
      <AdminPageHeader
        title={tr("comptes")}
        subtitle={subtitle}
        // Comme la maquette validée : pas de recherche globale ici, l'écran a
        // la sienne en tête de la liste (deux champs côte à côte, et l'en-tête
        // passait sur deux lignes).
        search={false}
        actions={
          <>
            <WarmupGuideButton projectId={projectId} admin />
            <WarmupSettingsButton />
            <button
              type="button"
              className="wp pp"
              onClick={() => setAddOpen(true)}
            >
              <PlusIcon aria-hidden />
              {tr("ajouterUnCompte")}
            </button>
          </>
        }
      />

      {comptes !== undefined && comptes.length > 0 && (
        <TuilesEtat
          counts={counts}
          total={comptes.length}
          jamaisPublie={jamaisPublie}
          enSouffrance={enSouffrance}
          repartition={repartition}
          actif={statusFilter}
          onChoisir={(s) =>
            setStatusFilter((cur) => (cur === s && s !== "all" ? "all" : s))
          }
        />
      )}

      {/* File de validation des comptes de clippeur — en tête parce qu'elle est
          bloquante pour eux : tant qu'un compte n'est pas validé, son compteur
          de phase n'a pas démarré et il ne peut rien publier. La section
          s'efface d'elle-même quand la file est vide. */}
      <ComptesAValiderSection />

      {/* Collision de mesure : deux comptes d'une même plateforme lisent le même
          total (cf lib/compte-grouping). Aucun cas en prod à ce jour — le
          bandeau existe pour que le premier ne passe pas inaperçu. */}
      {collisions.map((col) => (
        <div
          key={`${col.plateforme}-${col.handles.join("|")}`}
          className="ban"
          role="status"
        >
          <span className="bic">!</span>
          <p>
            <b>{tr("mesureDedoublee")}</b>{" "}
            {tr("collision", {
              plateforme: col.plateforme,
              handles: col.handles.map((h) => `« ${h} »`).join(tr("et")),
              count: col.handles.length,
            })}
          </p>
        </div>
      ))}

      {/* Le seul travail QUOTIDIEN de cet écran : les checks de chauffe. Une
          chauffe qui TRAÎNE n'est pas un check du jour : sur le parc réel, un
          compte tournait depuis 26 jours avec zéro check, en publiant déjà des
          posts rémunérés, et rien ne le disait plus fort qu'un compte démarré
          la veille. La carte cite donc l'ÂGE — que `missedDays`, plafonné à la
          durée cible, ne peut pas dire. Chaque ligne porte sa série de jours
          (`.streak`) : cochés, manqués en rouge, restants. */}
      {aTraiter.length > 0 && (
        <section className="card">
          <div className="ch">
            <h2 className="cti whitespace-normal">
              <FlameIcon className="i l" aria-hidden />
              {enSouffrance > 0
                ? tr("chauffeEnSouffrance", { enSouffrance: enSouffrance })
                : tr("checkDeWarmupAFaire", { count: aTraiter.length })}
            </h2>
          </div>
          <div className="row">
            {colonnesChauffe(aTraiter.slice(0, 6)).map((col, i) => (
              <ul key={i} className="lst jv-comptes-ch">
                {col.map(({ compte: c, etat }) => (
                  <li key={c._id} className="tx">
                    <PdpCompte
                      handle={c.handle}
                      plateforme={c.plateforme}
                      url={photos.get(c._id)}
                      taille={40}
                    />
                    <span className="txm">
                      <Link
                        href={projectPath(`/comptes/${c._id}`)}
                        prefetch={false}
                        className="n"
                      >
                        {c.handle}
                      </Link>
                      <span className="s">
                        {c.creator?.name ?? tr("interne")}
                      </span>
                    </span>
                    <SerieChauffe etat={etat} />
                    <span
                      className={cn(
                        "pl",
                        etat.kind === "enSouffrance" ? "r" : "w",
                      )}
                    >
                      {etiquetteChauffe(etat)}
                    </span>
                  </li>
                ))}
              </ul>
            ))}
          </div>
          {aTraiter.length > 6 && (
            <p className="text-[14px] text-[var(--jv-tx3)]">
              {tr("etAutre", { value: aTraiter.length - 6 })}
            </p>
          )}
        </section>
      )}

      <section className="card">
        {/* ── Recherche à gauche ; le regroupement et les deux référentiels du
               parc (personnes, ICPs) à droite. Les filtres en pilules dessous.
               Le filtre d'ÉTAT reste une pilule à part entière : les tuiles le
               pilotent, mais c'est lui que les specs interrogent. ── */}
        <div className="srow">
          <label className={cn("qq", recherche !== "" && "on")}>
            <SearchIcon aria-hidden />
            <input
              type="search"
              value={recherche}
              onChange={(e) => setRecherche(e.target.value)}
              placeholder={tr("rechercherUnHandleUnCreateur")}
              aria-label={tr("rechercherUnCompte")}
            />
          </label>
          <div className="ca flex-wrap">
            <Select
              value={groupe}
              onValueChange={(v) => v !== null && setGroupe(v as GroupAxis)}
            >
              <SelectTrigger className={SELECT_DD} aria-label={tr("grouperLesComptes")}>
                <SelectValue>{tGroup(groupe)}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {GROUP_OPTIONS.map((o) => (
                  <SelectItem key={o} value={o}>
                    {tGroup(o)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <button type="button" className="ol" onClick={() => navigate("personnes")}>
              <UsersIcon aria-hidden />
              {tr("personnes")}
            </button>
            <button type="button" className="ol" onClick={() => navigate("icps")}>
              <TargetIcon aria-hidden />
              {tr("icps")}
            </button>
          </div>
        </div>
        <div className="flt">
          <Select
            value={creatorFilter}
            onValueChange={(v) => v !== null && setCreatorFilter(v)}
          >
            <SelectTrigger className={SELECT_FP} aria-label={tr("filtrerParCreateur")}>
              <em>{tr("createur")}</em>
              <SelectValue>
                {creatorFilter === "all"
                  ? tr("tous")
                  : creatorFilter === "internal"
                    ? tr("interne")
                    : (creatorOptions.find((o) => o.id === creatorFilter)?.name ??
                      tr("createur"))}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{tr("tousCreateurs")}</SelectItem>
              <SelectItem value="internal">{tr("interne")}</SelectItem>
              {creatorOptions.map((o) => (
                <SelectItem key={o.id} value={o.id}>
                  {o.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            value={paysFilter}
            onValueChange={(v) => v !== null && setPaysFilter(v)}
          >
            <SelectTrigger className={SELECT_FP} aria-label={tr("filtrerParPays")}>
              <em>{tr("pays")}</em>
              <SelectValue>
                {paysFilter === "all" ? tr("tous") : libellePays(paysFilter)}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{tr("tousPays")}</SelectItem>
              {paysOptions.map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  <span className="flex w-full items-center justify-between gap-3">
                    <span>{libellePays(o.value)}</span>
                    <span className="text-xs tabular-nums text-[var(--jv-tx3)]">
                      {o.count}
                    </span>
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            value={plateformeFilter}
            onValueChange={(v) =>
              v !== null && setPlateformeFilter(v as PlateformeFilter)
            }
          >
            <SelectTrigger className={SELECT_FP} aria-label={tr("filtrerParPlateforme")}>
              <em>{tr("plateforme")}</em>
              <SelectValue>
                {plateformeFilter === "all" ? (
                  tr("toutes")
                ) : (
                  <PlatformLabel plateforme={plateformeFilter} />
                )}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {PLATEFORME_FILTER_OPTIONS.map((o) => (
                <SelectItem key={o} value={o}>
                  {o === "all" ? tr("toutes") : <PlatformLabel plateforme={o} />}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            value={statusFilter}
            onValueChange={(v) => v !== null && setStatusFilter(v as StatusFilter)}
          >
            <SelectTrigger className={SELECT_FP} aria-label={tr("filtrerParStatut")}>
              <em>{tr("etat")}</em>
              <SelectValue>{tStatus(statusFilter)}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {STATUS_FILTER_OPTIONS.map((o) => (
                <SelectItem key={o} value={o}>
                  {tStatus(o)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {comptes === undefined ? (
          <Skeleton className="h-64 w-full rounded-[20px]" />
        ) : comptes.length === 0 ? (
          <EmptyState onAdd={() => setAddOpen(true)} />
        ) : visibles.length === 0 ? (
          <div className="emp">
            <span className="ei">
              <SearchIcon aria-hidden />
            </span>
            <b>{tr("videTitre")}</b>
            <span>{tr("videTexte")}</span>
            {filtreActif && (
              <button type="button" className="ol" onClick={reinitialiserFiltres}>
                <XIcon aria-hidden />
                {tr("reinitialiser")}
              </button>
            )}
          </div>
        ) : isMobile ? (
          <div>
            {groupes.map((g) => (
              <section key={g.clef} className="jv-comptes-sec">
                {g.titre !== null && (
                  <EnteteGroupe
                    titre={g.titre}
                    effectif={g.lignes.length}
                    vues={g.vues}
                    posts={g.posts}
                    part={g.part}
                    avatar={<AvatarGroupe axe={groupe} premier={g.lignes[0]} />}
                  />
                )}
                <ul className="flex flex-col gap-2.5">
                  {g.lignes.map((c) => (
                    <CarteCompte
                      key={c._id}
                      compte={c}
                      photo={photos.get(c._id)}
                      href={projectPath(`/comptes/${c._id}`)}
                      maintenant={maintenant}
                      creatorRedondant={groupe === "creator"}
                      onEdit={() => setEditTarget(c)}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        ) : (
          <div className="tw">
            <table className="tb jv-comptes-tb">
              <colgroup>
                <col style={{ width: 253 }} />
                <col style={{ width: 212 }} />
                <col />
                <col style={{ width: 193 }} />
                <col style={{ width: 77 }} />
                <col style={{ width: 142 }} />
                <col style={{ width: 69 }} />
              </colgroup>
              <thead>
                <tr>
                  <SortHeader
                    label={tr("compte")}
                    sortKey="handle"
                    activeKey={sortKey}
                    dir={sortDir}
                    onSort={toggleSort}
                  />
                  <th>{tr("etat")}</th>
                  <th>{tr("reperes")}</th>
                  <SortHeader
                    label={tr("vues")}
                    sortKey="vues"
                    activeKey={sortKey}
                    dir={sortDir}
                    onSort={toggleSort}
                    align="right"
                  />
                  <SortHeader
                    label={tr("posts")}
                    sortKey="posts"
                    activeKey={sortKey}
                    dir={sortDir}
                    onSort={toggleSort}
                    align="right"
                  />
                  <SortHeader
                    label={tr("dernierPost")}
                    sortKey="dernierPost"
                    activeKey={sortKey}
                    dir={sortDir}
                    onSort={toggleSort}
                  />
                  <th className="nu" />
                </tr>
              </thead>
              <tbody>
                {groupes.map((g) => (
                  <Fragment key={g.clef}>
                    {g.titre !== null && (
                      <tr className="grp">
                        <td colSpan={COLONNES}>
                          <EnteteGroupe
                            titre={g.titre}
                            effectif={g.lignes.length}
                            vues={g.vues}
                            posts={g.posts}
                            part={g.part}
                            avatar={
                              <AvatarGroupe axe={groupe} premier={g.lignes[0]} />
                            }
                          />
                        </td>
                      </tr>
                    )}
                    {g.lignes.map((c) => (
                      <LigneCompte
                        key={c._id}
                        compte={c}
                        photo={photos.get(c._id)}
                        href={projectPath(`/comptes/${c._id}`)}
                        maintenant={maintenant}
                        vuesMax={vuesMax}
                        creatorRedondant={groupe === "creator"}
                        onEdit={() => setEditTarget(c)}
                      />
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <CompteDialog open={addOpen} onOpenChange={setAddOpen} mode="add" />
      <CompteDialog
        open={editTarget !== null}
        onOpenChange={(o) => !o && setEditTarget(null)}
        mode="edit"
        compte={editTarget ?? undefined}
      />
    </div>
  );
}

/**
 * Un nombre de vues, avec une espace insécable PLEINE entre les milliers.
 * `Intl` met en français une espace fine (U+202F) que Switzer n'a pas : la
 * police de repli la rend si étroite que « 1 856 919 » se lit « 1856919 ».
 */
function nombre(n: number, locale: string): string {
  return formatNumber(n, locale).replace(/\u202f/g, "\u00a0");
}

/** « 10,98 M vues cumulées » : le total du parc, lisible d'un coup d'œil. */
function formatVuesCompactes(n: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    notation: "compact",
    maximumFractionDigits: 2,
  }).format(n);
}

/** Deux colonnes équilibrées (la première prend l'impair). */
function colonnesChauffe<T>(items: T[]): T[][] {
  const moitie = Math.ceil(items.length / 2);
  return [items.slice(0, moitie), items.slice(moitie)].filter(
    (c) => c.length > 0,
  );
}

/** Base commune des déclencheurs en pilule (Select de components/ui). */
const SELECT_PILULE =
  "w-auto rounded-full border-0 font-medium text-[var(--jv-ctl-tx)] bg-[var(--jv-ctl)] shadow-[inset_0_0_0_1px_var(--jv-ctl-bd)] hover:bg-[var(--jv-ctl)] dark:bg-[var(--jv-ctl)] dark:hover:bg-[var(--jv-ctl)]";
/** Regroupement : le `.dd` de la maquette (44 px, chevron de 16). */
const SELECT_DD = `${SELECT_PILULE} data-[size=default]:h-11 gap-2.5 pl-[18px] pr-3.5 text-[14.5px] [&>svg]:size-4 [&>svg]:text-[var(--jv-ctl-tx)]`;
/** Filtres : le `.fp` de la maquette (40 px, libellé gris, chevron de 14). */
const SELECT_FP = `${SELECT_PILULE} data-[size=default]:h-10 gap-2 pl-4 pr-3.5 text-[14px] [&>em]:font-normal [&>em]:not-italic [&>em]:text-[var(--jv-tx3)] [&>svg]:size-3.5 [&>svg]:text-[var(--jv-tx3)]`;

type CompteRow = FunctionReturnType<typeof api.comptes.listComptes>[number];

/**
 * Les cinq tuiles de comptage, en couleur. Elles FILTRENT la liste : un clic
 * pose le filtre d'état (le même que la pilule « État », qu'elles pilotent),
 * un second clic sur la tuile active le retire. « Tous » le remet à zéro.
 */
function TuilesEtat({
  counts,
  total,
  jamaisPublie,
  enSouffrance,
  repartition,
  actif,
  onChoisir,
}: {
  counts: Record<CompteStatus, number>;
  total: number;
  jamaisPublie: number;
  enSouffrance: number;
  repartition: { plateformes: number; pays: number };
  actif: StatusFilter;
  onChoisir: (s: StatusFilter) => void;
}) {
  const tr = useTranslations("admin.accounts.TuilesEtat");
  const tPage = useTranslations("admin.accounts.ComptesPageInner");
  const tStatus = useTranslations("admin.accounts.statusFilter");
  const tuiles: {
    filtre: StatusFilter;
    teinte: "c-ok" | "c-w" | "c-r" | "c-n";
    libelle: string;
    valeur: number;
    sous: string;
  }[] = [
    {
      filtre: "actif",
      teinte: "c-ok",
      libelle: tStatus("actif"),
      valeur: counts.actif,
      sous:
        jamaisPublie > 0
          ? tr("dontSansPublication", { count: jamaisPublie })
          : tr("tousOntPublie"),
    },
    {
      filtre: "warmup",
      teinte: "c-w",
      libelle: tr("warmup"),
      valeur: counts.warmup,
      sous:
        enSouffrance > 0
          ? tr("enSouffrance", { count: enSouffrance })
          : tr("aucuneEnSouffrance"),
    },
    {
      filtre: "shadowban",
      teinte: "c-r",
      libelle: tStatus("shadowban"),
      valeur: counts.shadowban,
      sous: counts.shadowban > 0 ? tr("aRemettreEnChauffe") : tr("aucunSignale"),
    },
    {
      filtre: "archived",
      teinte: "c-n",
      libelle: tStatus("archived"),
      valeur: counts.archived,
      sous: tr("grises"),
    },
    {
      filtre: "all",
      teinte: "c-n",
      libelle: tStatus("all"),
      valeur: total,
      sous: tr("repartition", repartition),
    },
  ];
  return (
    <div className="kps" role="group" aria-label={tPage("comptesParEtat")}>
      {tuiles.map((t) => (
        <button
          key={t.filtre}
          type="button"
          aria-pressed={actif === t.filtre}
          className={cn("kp", t.teinte, actif === t.filtre && "on")}
          onClick={() => onChoisir(t.filtre)}
        >
          <span className="kh">
            <i />
            {t.libelle}
          </span>
          <span className="kv">{t.valeur}</span>
          <span className="ks">{t.sous}</span>
        </button>
      ))}
    </div>
  );
}

/**
 * Série d'une chauffe, un trait par jour de la durée cible : les checks posés
 * en plein, les jours manqués en rouge, ceux qui restent en creux. Décorative
 * (le libellé à côté dit la même chose en mots).
 */
function SerieChauffe({ etat }: { etat: WarmupState }) {
  const total = Math.max(etat.targetDays, 0);
  const faits = Math.min(etat.checks, total);
  const manques = Math.min(etat.manques, total - faits);
  return (
    <span className="streak max-sm:!hidden" aria-hidden>
      {Array.from({ length: total }, (_, i) => (
        <i
          key={i}
          className={i < faits ? "ok" : i < faits + manques ? "u" : undefined}
        />
      ))}
    </span>
  );
}

/**
 * Une ligne de compte. La cellule du COMPTE commence par le handle : son nom
 * accessible le contient, et une dizaine de specs font
 * `getByRole("cell", { name: "@handle" })` (correspondance par sous-chaîne).
 * La photo et la pastille de plateforme sont `aria-hidden`.
 */
function LigneCompte({
  compte: c,
  photo,
  href,
  maintenant,
  vuesMax,
  creatorRedondant,
  onEdit,
}: {
  compte: CompteRow;
  photo: string | undefined;
  href: string;
  /** Instant de référence, figé par l'écran (cf son commentaire). */
  maintenant: number;
  /** Vues du plus gros compte du projet : longueur pleine de la barre. */
  vuesMax: number;
  /**
   * Vrai quand le groupe porte déjà ce nom, juste au-dessus. On ne RETIRE pas
   * le nom pour autant : il reste le fait de la ligne, et la spec de
   * réassignation lit ce texte (`row.getByText(creatorName)`) pour prouver
   * qu'un compte a bien changé de propriétaire. On le rend aux lecteurs
   * d'écran seulement.
   */
  creatorRedondant: boolean;
  onEdit: () => void;
}) {
  const loc = useIntlLocale();
  const statut = getEffectiveStatus(c);
  const ouvrirFiche = useOuvrirFiche(href);

  return (
    <tr
      onClick={ouvrirFiche}
      className={cn("cursor-pointer", statut === "archived" && "arch")}
    >
      <td>
        <CelluleCompte compte={c} photo={photo} creatorRedondant={creatorRedondant} />
      </td>
      {/* ÉTAT : la pilule de statut, en couleur. Les textes restent au NIVEAU
          DE LA LIGNE, ce que les specs interrogent (« Warmup J+0/7 »,
          « À valider », « Actif »). */}
      <td>
        <PiluleEtat compte={c} />
      </td>
      <td>
        <Reperes compte={c} maintenant={maintenant} />
      </td>
      {/* « 0 » et non « — » : un compte sans publication a zéro vue, ce n'est
          pas une donnée absente — et une spec compte ces deux cellules. */}
      <td className="nu">
        <BarreVues vues={c.perf.vuesCumulees} vuesMax={vuesMax} locale={loc} />
      </td>
      <td className="nu">{c.perf.nbPublies}</td>
      <td>
        <DernierPost
          ts={c.perf.dernierPost}
          archive={statut === "archived"}
          maintenant={maintenant}
        />
      </td>
      <td className="nu" onClick={(e) => e.stopPropagation()}>
        <CompteAdminActions compte={c} onEdit={onEdit} ficheHref={href} />
      </td>
    </tr>
  );
}

/**
 * La même ligne, en CARTE — sous 768 px, où sept colonnes ne tiennent pas.
 * Même photo, mêmes pilules, mêmes chiffres : seule la disposition change.
 */
function CarteCompte({
  compte: c,
  photo,
  href,
  maintenant,
  creatorRedondant,
  onEdit,
}: {
  compte: CompteRow;
  photo: string | undefined;
  href: string;
  maintenant: number;
  creatorRedondant: boolean;
  onEdit: () => void;
}) {
  const tr = useTranslations("admin.accounts.ComptesPageInner");
  const loc = useIntlLocale();
  const statut = getEffectiveStatus(c);
  const ouvrirFiche = useOuvrirFiche(href);
  return (
    <li
      onClick={ouvrirFiche}
      className={cn("jv-comptes-cc cursor-pointer", statut === "archived" && "arch")}
    >
      <div className="hd">
        <CelluleCompte compte={c} photo={photo} creatorRedondant={creatorRedondant} />
        <div className="ml-auto shrink-0" onClick={(e) => e.stopPropagation()}>
          <CompteAdminActions compte={c} onEdit={onEdit} ficheHref={href} />
        </div>
      </div>
      <div className="mt">
        <PiluleEtat compte={c} />
        <Reperes compte={c} maintenant={maintenant} />
      </div>
      <div className="ft">
        <span className="min-w-0 truncate">
          <b>{nombre(c.perf.vuesCumulees, loc)}</b>{" "}
          {tr("vues").toLowerCase()} · {c.perf.nbPublies}{" "}
          {tr("posts").toLowerCase()}
        </span>
        <DernierPost
          ts={c.perf.dernierPost}
          archive={statut === "archived"}
          maintenant={maintenant}
        />
      </div>
    </li>
  );
}

/**
 * Cellule COMPTE : la photo ronde avec le logo de la plateforme, le handle,
 * et dessous « Plateforme · drapeau · pays ». Le nom du créateur suit quand le
 * regroupement ne le donne pas déjà.
 */
function CelluleCompte({
  compte: c,
  photo,
  creatorRedondant,
}: {
  compte: CompteRow;
  photo: string | undefined;
  creatorRedondant: boolean;
}) {
  const tr = useTranslations("admin.accounts.LigneCompte");
  const loc = useIntlLocale();
  const createur = c.creator?.name ?? tr("interne");
  return (
    <span className="acc">
      <PdpCompte handle={c.handle} plateforme={c.plateforme} url={photo} />
      <span className="t">
        <LienProfil compte={c} />
        <span className="s">
          <span>{c.plateforme}</span>
          {c.targetCountry && (
            <span title={tr("paysCible")}>
              <Drapeau code={c.targetCountry} />
              {countryName(c.targetCountry, loc) ?? c.targetCountry}
            </span>
          )}
          {creatorRedondant ? (
            <span className="sr-only">{createur}</span>
          ) : (
            <>
              <span aria-hidden>·</span>
              <span className="cr">{createur}</span>
            </>
          )}
        </span>
      </span>
    </span>
  );
}

/**
 * Le HANDLE ouvre le VRAI compte (sur sa plateforme) dans un nouvel
 * onglet — c'est ce qu'on veut voir en cliquant sur « @… ». La fiche interne
 * s'ouvre au clic sur le reste de la ligne, ou par « Voir la fiche » du menu.
 *
 * Le nom accessible du lien reste le handle SEUL (icône `aria-hidden`, pas
 * d'aria-label) : des specs repèrent le lien par
 * `getByRole("link", { name: "@handle" })`. Sans URL exploitable (ni lien
 * collé ni handle valide), le handle s'affiche en texte : pas de lien mort.
 */
function LienProfil({ compte: c }: { compte: CompteRow }) {
  const tr = useTranslations("admin.accounts.LigneCompte");
  const url = compteProfileUrl(c);
  if (url === null)
    return (
      <span className="h">
        <span>{c.handle}</span>
      </span>
    );
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      title={tr("ouvrirSur", { plateforme: c.plateforme })}
      onClick={(e) => e.stopPropagation()}
      className="h"
    >
      <span>{c.handle}</span>
      <ExternalLinkIcon aria-hidden />
    </a>
  );
}

/**
 * Clic sur la ligne → fiche du compte. Deux gardes : un clic qui termine une
 * SÉLECTION de texte (copier un handle) ne navigue pas, et un clic sur un
 * élément interactif de la ligne lui appartient.
 */
function useOuvrirFiche(href: string) {
  const router = useRouter();
  return (e: MouseEvent<HTMLElement>) => {
    if (window.getSelection()?.toString()) return;
    if ((e.target as HTMLElement).closest("a, button, [role='menuitem']")) return;
    router.push(href);
  };
}

/**
 * Pilule d'état, en couleur : Actif vert, Warmup ambre avec sa jauge, À valider
 * bleu, Shadowban rouge, Archivé gris. Même décision que `getStatusBadge`
 * (warmup J+x/N fondé sur les checks réels, « À valider » une fois au bout) —
 * seule la forme change par rapport à `StatutCompte`, que la fiche créateur et
 * la fiche compte gardent.
 */
function PiluleEtat({ compte: c }: { compte: CompteRow }) {
  const tLabel = useLabel();
  const badge = getStatusBadge(c);
  const libelle = tLabel(badge.labelKey, badge.params);
  if (badge === WARMUP_DONE_CONFIG) {
    return (
      <span className="pl i">
        <CheckCircle2Icon aria-hidden />
        {libelle}
      </span>
    );
  }
  switch (getEffectiveStatus(c)) {
    case "actif":
      return (
        <span className="pl ok">
          <i />
          {libelle}
        </span>
      );
    case "warmup": {
      const faits = Number(badge.params?.done ?? NaN);
      const cible = Number(badge.params?.target ?? NaN);
      const jauge =
        Number.isFinite(faits) && Number.isFinite(cible) && cible > 0
          ? Math.min(100, Math.round((faits / cible) * 100))
          : null;
      return (
        <span className="pl w">
          <FlameIcon aria-hidden />
          {libelle}
          {jauge !== null && (
            <span className="wpg" aria-hidden>
              <b style={{ width: `${jauge}%` }} />
            </span>
          )}
        </span>
      );
    }
    case "shadowban":
      return (
        <span className="pl r">
          <AlertCircleIcon aria-hidden />
          {libelle}
        </span>
      );
    default:
      return (
        <span className="pl n">
          <i />
          {libelle}
        </span>
      );
  }
}

/**
 * REPÈRES — ce qui distingue une ligne d'une autre de même état : une chauffe
 * qui traîne (son âge, en rouge), un compte actif qui n'a jamais publié, un
 * gestionnaire. Vide pour un compte qui tourne normalement.
 */
function Reperes({
  compte: c,
  maintenant,
}: {
  compte: CompteRow;
  maintenant: number;
}) {
  const tr = useTranslations("admin.accounts.LigneCompte");
  const etiquetteChauffe = useEtiquetteChauffe();
  const statut = getEffectiveStatus(c);
  const etat = warmupStateOf(c, maintenant);
  const last = lastCheck(c.warmupProtocol?.dailyChecks ?? []);
  const jamaisPublie = statut === "actif" && c.perf.nbPublies === 0;
  if (etat.kind !== "enSouffrance" && !jamaisPublie && !c.personne) return null;
  const gestionnaire = c.personne
    ? [c.personne.prenom, c.personne.nom].filter(Boolean).join(" ")
    : "";
  return (
    <span className="rps">
      {/* UNIQUEMENT la souffrance. La pilule d'état porte déjà
          « Warmup J+{done}/{target} » : ajouter « J1/7 » à côté aurait mis
          deux compteurs différents du même warmup sur la même ligne. Ce
          qu'elle ne sait pas dire, en revanche, c'est depuis QUAND ça
          traîne — et c'est ça qui décide de l'ordre des relances. */}
      {etat.kind === "enSouffrance" && (
        <span
          className="pl r"
          title={last ? tr("dernierCheck", { last: last }) : tr("aucunCheckPose")}
        >
          <FlameIcon aria-hidden />
          <span className="sr-only">{tr("enSouffrance")} · </span>
          {etiquetteChauffe(etat)}
        </span>
      )}
      {jamaisPublie && (
        <span className="pl n" title={tr("compteActifQuiNA")}>
          {tr("jamaisPublieTag")}
        </span>
      )}
      {c.personne && (
        <span className="pl v" title={`${tr("gestionnaire")} · ${gestionnaire}`}>
          {tr("gereePar", { nom: c.personne.prenom || gestionnaire })}
        </span>
      )}
    </span>
  );
}

/** Vues cumulées, et leur barre relative au plus gros compte du projet. */
function BarreVues({
  vues,
  vuesMax,
  locale,
}: {
  vues: number;
  vuesMax: number;
  locale: string;
}) {
  const pct = vuesMax > 0 && vues > 0 ? Math.max(1, Math.round((vues / vuesMax) * 100)) : 0;
  return (
    <span className="vw">
      <b>{nombre(vues, locale)}</b>
      <span className="vb" aria-hidden>
        <b style={{ width: `${pct}%` }} />
      </span>
    </span>
  );
}

/**
 * Dernier post, coloré par son ANCIENNETÉ : vert aujourd'hui et hier, ambre
 * jusqu'à six jours, rouge au-delà — un compte qui ne publie plus se voit
 * avant d'être compté. Un compte archivé garde la date, en gris : son silence
 * est normal.
 */
function DernierPost({
  ts,
  archive,
  maintenant,
}: {
  ts: number | null;
  archive: boolean;
  maintenant: number;
}) {
  const tr = useTranslations("admin.accounts.LigneCompte");
  const loc = useIntlLocale();
  if (ts === null) return <span className="rec n">—</span>;
  const complet = formatDate(ts, loc);
  const jours = joursEntre(ts, maintenant);
  if (archive || jours > 30) {
    const memeAnnee = new Date(ts).getFullYear() === new Date(maintenant).getFullYear();
    const court = new Date(ts).toLocaleDateString(loc, {
      day: "2-digit",
      month: "2-digit",
      ...(memeAnnee ? {} : { year: "2-digit" }),
    });
    return (
      <span className={cn("rec", archive ? "n" : "r")} title={complet}>
        {court}
      </span>
    );
  }
  const teinte = jours <= 1 ? "g" : jours <= 6 ? "a" : "r";
  const libelle =
    jours <= 0 ? tr("aujourdhui") : jours === 1 ? tr("hier") : tr("ilYA", { n: jours });
  return (
    <span className={cn("rec", teinte)} title={complet}>
      {libelle}
    </span>
  );
}

/** Jours calendaires (heure locale) entre deux instants : 0 = le même jour. */
function joursEntre(avant: number, apres: number): number {
  const a = new Date(avant);
  const b = new Date(apres);
  const da = new Date(a.getFullYear(), a.getMonth(), a.getDate()).getTime();
  const db = new Date(b.getFullYear(), b.getMonth(), b.getDate()).getTime();
  return Math.round((db - da) / JOUR);
}

/**
 * Le rond d'un en-tête de groupe : la photo du créateur (son initiale sans
 * photo), le logo de la plateforme, ou rien sur l'axe pays — le drapeau est
 * déjà dans le titre.
 */
function AvatarGroupe({
  axe,
  premier,
}: {
  axe: GroupAxis;
  premier: CompteRow | undefined;
}) {
  if (premier === undefined) return null;
  if (axe === "plateforme") {
    return (
      <PlatformLogo plateforme={premier.plateforme} size={32} className="rounded-[9px]" />
    );
  }
  if (axe !== "creator") return null;
  const nom = premier.creator?.name;
  if (!nom) {
    return (
      <span className="pdp s32 ini neutre" aria-hidden="true">
        <AtSignIcon aria-hidden />
      </span>
    );
  }
  return (
    <VisageAv nom={nom} className={cn("pdp s32 ini", teinteDe(nom))}>
      {initialeDe(nom)}
    </VisageAv>
  );
}

/**
 * En-tête d'un groupe : qui, combien de comptes, et surtout QUEL POIDS. La barre
 * de part est la seule chose de cet écran qui dise qu'un projet tient sur une
 * personne — sur le projet principal, une seule créatrice porte 83 % des vues.
 */
function EnteteGroupe({
  titre,
  effectif,
  vues,
  posts,
  part,
  avatar,
}: {
  titre: string;
  effectif: number;
  vues: number;
  posts: number;
  /** 0..1 — jamais NaN, la garde est dans groupComptes. */
  part: number;
  avatar: ReactNode;
}) {
  const tr = useTranslations("admin.accounts.EnteteGroupe");
  const loc = useIntlLocale();
  const pct = Math.round(part * 100);
  return (
    <div data-testid="entete-groupe" className="gh2">
      {avatar}
      <b>{titre}</b>
      <span>
        {tr("compte", { effectif: effectif })}
        {posts > 0 && <> · {tr("post", { posts: posts })}</>}
      </span>
      {vues > 0 && (
        <span className="m">
          <span>{tr("vues", { value: nombre(vues, loc) })}</span>
          <span className="pg" title={tr("partDesVuesDuProjet", { pct })}>
            <i style={{ width: `${Math.max(2, pct)}%` }} />
          </span>
          <span>{tr("pctPart", { pct })}</span>
        </span>
      )}
    </div>
  );
}

/**
 * Libellé court d'une chauffe. En souffrance, c'est l'ÂGE qui parle — « 26 j,
 * 0 check » — parce que c'est lui qui dit à qui téléphoner en premier. En
 * cours, la progression suffit.
 */
function useEtiquetteChauffe() {
  const t = useTranslations("admin.accounts.chauffe");
  /**
   * La carte annonce déjà « N chauffes en souffrance » dans son titre :
   * répéter les mots sur chaque pastille en dessous ne dit rien de plus. Sur la
   * ligne du tableau, la pilule rouge et son infobulle le portent.
   */
  return (etat: WarmupState, opts: { nommerLEtat?: boolean } = {}): string => {
    if (etat.kind === "enSouffrance") {
      const mesure = t("mesure", { age: etat.age ?? 0, checks: etat.checks });
      return opts.nommerLEtat ? t("enSouffrance", { mesure }) : mesure;
    }
    if (etat.kind === "aValider") return t("aValider");
    return t("progression", { day: etat.day, target: etat.targetDays });
  };
}

function SortHeader({
  label,
  sortKey,
  activeKey,
  dir,
  onSort,
  align = "left",
}: {
  label: string;
  sortKey: SortKey;
  activeKey: SortKey;
  dir: SortDir;
  onSort: (k: SortKey) => void;
  align?: "left" | "right";
}) {
  const active = activeKey === sortKey;
  return (
    <th
      className={cn(align === "right" && "nu", active && "on")}
      aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : undefined}
    >
      {/* Pas d'aria-label : le texte visible EST le nom accessible. Un
          aria-label contenant le libellé (ex. « Handle ») collisionnerait avec
          les nombreux specs qui font getByLabel('Handle') (match en substring)
          dès que la table est rendue. */}
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={cn(
          "so uppercase tracking-[.07em] hover:text-[var(--jv-tx)]",
          align === "right" && "flex-row-reverse",
        )}
      >
        {label}
        {active &&
          (dir === "asc" ? (
            <ChevronUpIcon className="size-3" aria-hidden />
          ) : (
            <ChevronDownIcon className="size-3" aria-hidden />
          ))}
      </button>
    </th>
  );
}

function EmptyState({ onAdd }: { onAdd: () => void }) {
  const tr = useTranslations("admin.accounts.EmptyState");
  return (
    <div className="emp">
      <span className="ei">
        <AtSignIcon aria-hidden />
      </span>
      <b>{tr("titre")}</b>
      <span>{tr("texte")}</span>
      <button type="button" className="wp pp" onClick={onAdd}>
        <PlusIcon aria-hidden />
        {tr("ajouterUnCompte")}
      </button>
    </div>
  );
}
