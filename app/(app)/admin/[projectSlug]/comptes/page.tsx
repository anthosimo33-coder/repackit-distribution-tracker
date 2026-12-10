"use client";

import {
  Fragment,
  Suspense,
  useCallback,
  useMemo,
  useState,
  type MouseEvent,
} from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useProjectQuery } from "@/components/project/use-project-convex";
import { useProjectPath, useProjectId } from "@/components/project/ProjectProvider";
import { api } from "@/convex/_generated/api";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import { PlatformIcon } from "@/components/portal/PlatformGlyph";
import { StatutCompte } from "@/components/comptes/StatutCompte";
import { countryLabel } from "@/lib/countries";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AtSignIcon,
  PlusIcon,
  UsersIcon,
  TargetIcon,
  SearchIcon,
  ChevronUpIcon,
  ChevronDownIcon,
  ExternalLinkIcon,
  FlameIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { getEffectiveStatus, type CompteStatus } from "@/lib/compte-status";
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
import { useIsMobile } from "@/components/layout/use-is-mobile";
import type { FunctionReturnType } from "convex/server";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { formatNumber } from "@/lib/format";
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

function formatDateShort(ts: number | null, locale: string): string {
  return ts === null ? "—" : new Date(ts).toLocaleDateString(locale);
}

/**
 * COLONNES FIXES de la table : Handle, Plateforme, État, Créateur, Vues, Posts,
 * Dernier post, actions. Ce nombre pilote le `colSpan` des lignes de groupe :
 * faux, le titre de groupe n'occupe plus toute la largeur et la grille se
 * désaligne (même piège que l'écran Créateurs).
 */
const COLONNES = 8;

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
 * L'écran listait 33 lignes à plat, triées par handle : il ouvrait donc sur
 * `@ang_creates` et ses 2 764 vues pendant que Kelly, 83 % des vues du projet,
 * dormait plus bas sur trois lignes qu'aucun regroupement ne rassemblait. Trois
 * colonnes sur dix étaient quasi constantes — « Actif » 27 fois sur 33, un
 * gestionnaire 5 fois, un warmup 4 fois — et mangeaient un tiers de la largeur.
 * Sept contrôles se disputaient l'en-tête, au point que « Ajouter un compte »
 * passait à la ligne. Il n'y avait pas de recherche.
 *
 * ⚠️ CE QUE LA REFONTE NE TOUCHE PAS, ET POURQUOI. La table reste une VRAIE
 * table, la cellule du handle ne contient QUE le handle, les en-têtes triables
 * restent des boutons nommés « Vues » / « Posts » / « Dernier post », le filtre
 * de statut reste un `Select` étiqueté « Filtrer par statut », et un compteur à
 * zéro s'écrit « 0 » et non « — ». Une vingtaine de specs e2e s'y appuient
 * (`getByRole("cell", { name: "@handle" })`, `getByRole("combobox", …)`), et
 * elles gardent des comportements réels : réassignation, archivage, warmup par
 * plateforme.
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
  const searchParams = useSearchParams();
  const isMobile = useIsMobile();
  const comptes = useProjectQuery(api.comptes.listComptes, {});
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

  // Compteurs par statut (sur l'ensemble, hors filtre) pour le sous-titre.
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

  // Filtres combinables (recherche × statut × plateforme × créateur).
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
      // Le handle ET le nom du créateur : on cherche « Kelly » aussi souvent
      // qu'un pseudo, et ses trois comptes ne le portent pas dans leur nom.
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

  const subtitle = (() => {
    if (comptes === undefined) return tr("chargement");
    const parts = [tr("actifs", { count: counts.actif })];
    if (counts.warmup > 0) parts.push(tr("enWarmup", { count: counts.warmup }));
    if (counts.shadowban > 0) parts.push(tr("enShadowban", { count: counts.shadowban }));
    if (counts.archived > 0)
      parts.push(tr("archive", { archived: counts.archived }));
    if (jamaisPublie > 0)
      // Invariable : la ligne est une suite de compteurs (« 27 actifs · 4
      // warmup · 6 sans publication »), pas une phrase.
      parts.push(tr("sansPublication", { count: jamaisPublie }));
    if (totalVuesProjet > 0)
      parts.push(tr("vuesCumulees", { value: formatNumber(totalVuesProjet, loc) }));
    return parts.join(" · ");
  })();

  return (
    <div className="main jv-createurs">
      <AdminPageHeader
        title={tr("comptes")}
        subtitle={subtitle}
        actions={
          <>
            <WarmupGuideButton projectId={projectId} admin />
            <WarmupSettingsButton />
            <button
              type="button"
              className="wp pp jv-createurs-h44"
              onClick={() => setAddOpen(true)}
            >
              <PlusIcon aria-hidden />
              {tr("ajouterUnCompte")}
            </button>
          </>
        }
      />

      {/* File de validation des comptes de clippeur — juste sous le titre
          parce qu'elle est bloquante pour eux : tant qu'un compte n'est pas
          validé, son compteur de phase n'a pas démarré et il ne peut rien
          publier. La section s'efface d'elle-même quand la file est vide. */}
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
          chauffe qui TRAÎNE n'est pas un check du jour : sur le parc réel,
          @sofiamatcha22 tournait depuis 26 jours avec zéro check, en publiant
          déjà des posts rémunérés, et rien ne le disait plus fort qu'un compte
          démarré la veille. La carte passe donc au rouge dès qu'une chauffe
          a dépassé sa durée, et cite l'ÂGE — que `missedDays`, plafonné à la
          durée cible, ne peut pas dire. Chaque ligne porte sa série de jours
          (`.streak`) : cochés, manqués en rouge, restants. */}
      {aTraiter.length > 0 && (
        <section className="card">
          <div className="ch">
            <h2 className="cti whitespace-normal">
              <FlameIcon
                className={cn("i", enSouffrance > 0 && "text-[var(--jv-neg)]")}
                aria-hidden
              />
              {enSouffrance > 0
                ? tr("chauffeEnSouffrance", { enSouffrance: enSouffrance })
                : tr("checkDeWarmupAFaire", { count: aTraiter.length })}
            </h2>
          </div>
          <div className="jv-createurs-board">
            {colonnesChauffe(aTraiter.slice(0, 6))
              .map((col, i) => (
                <ul key={i} className="lst">
                  {col.map(({ compte: c, etat }) => (
                    <li key={c._id} className="tx">
                      <span className="jv-createurs-ic">
                        <PlatformIcon plateforme={c.plateforme} />
                      </span>
                      <span className="txm">
                        <Link
                          href={projectPath(`/comptes/${c._id}`)}
                          prefetch={false}
                          className="n jv-createurs-name"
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
                          "st",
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

      <section className="card jv-createurs-dir">
        {/* ── En-tête de carte : la recherche ; les deux référentiels du
               parc (personnes, ICPs) et le regroupement à droite. Les
               quatre filtres en dessous, en pilules. ── */}
        <div className="ch">
          <label className="jv-createurs-q">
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
              <SelectTrigger className={SELECT_PILULE} aria-label={tr("grouperLesComptes")}>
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
        <div className="jv-createurs-tools">
          <Select
            value={creatorFilter}
            onValueChange={(v) => v !== null && setCreatorFilter(v)}
          >
            <SelectTrigger className={SELECT_PILULE} aria-label={tr("filtrerParCreateur")}>
              <span className="font-normal text-[var(--jv-tx3)]">{tr("createur")}</span>
              <SelectValue>
                {creatorFilter === "all"
                  ? tr("tousCreateurs")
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
            <SelectTrigger className={SELECT_PILULE} aria-label={tr("filtrerParPays")}>
              <span className="font-normal text-[var(--jv-tx3)]">{tr("pays")}</span>
              <SelectValue>
                {paysFilter === "all" ? tr("tousPays") : libellePays(paysFilter)}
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
            <SelectTrigger className={SELECT_PILULE} aria-label={tr("filtrerParPlateforme")}>
              <span className="font-normal text-[var(--jv-tx3)]">{tr("plateforme")}</span>
              <SelectValue>
                {plateformeFilter === "all" ? tr("toutes") : plateformeFilter}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {PLATEFORME_FILTER_OPTIONS.map((o) => (
                <SelectItem key={o} value={o}>
                  {o === "all" ? tr("toutes") : o}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            value={statusFilter}
            onValueChange={(v) => v !== null && setStatusFilter(v as StatusFilter)}
          >
            <SelectTrigger className={SELECT_PILULE} aria-label={tr("filtrerParStatut")}>
              <span className="font-normal text-[var(--jv-tx3)]">{tr("etat")}</span>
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
          <div className="jv-createurs-empty">
            <SearchIcon aria-hidden />
            <p>{tr("aucunComptePourCeFiltre")}</p>
          </div>
        ) : isMobile ? (
          <div>
            {groupes.map((g) => (
              <section key={g.clef} className="jv-createurs-sec">
                {g.titre !== null && (
                  <EnteteGroupe
                    titre={g.titre}
                    effectif={g.lignes.length}
                    vues={g.vues}
                    posts={g.posts}
                    part={g.part}
                  />
                )}
                <ul className="flex flex-col gap-2.5">
                  {g.lignes.map((c) => (
                    <CarteCompte
                      key={c._id}
                      compte={c}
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
            <table className="tb">
              <thead>
                <tr>
                  <SortHeader
                    label={tr("handle")}
                    sortKey="handle"
                    activeKey={sortKey}
                    dir={sortDir}
                    onSort={toggleSort}
                  />
                  <th>{tr("plateforme")}</th>
                  <th>{tr("etat")}</th>
                  <th>{tr("createur")}</th>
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
                  <th className="w-12" />
                </tr>
              </thead>
              <tbody>
                {groupes.map((g) => (
                  <Fragment key={g.clef}>
                    {g.titre !== null && (
                      <tr className="jv-createurs-grp">
                        <td colSpan={COLONNES}>
                          <EnteteGroupe
                            titre={g.titre}
                            effectif={g.lignes.length}
                            vues={g.vues}
                            posts={g.posts}
                            part={g.part}
                          />
                        </td>
                      </tr>
                    )}
                    {g.lignes.map((c) => (
                      <LigneCompte
                        key={c._id}
                        compte={c}
                        href={projectPath(`/comptes/${c._id}`)}
                        maintenant={maintenant}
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

/** Deux colonnes équilibrées (la première prend l'impair). */
function colonnesChauffe<T>(items: T[]): T[][] {
  const moitie = Math.ceil(items.length / 2);
  return [items.slice(0, moitie), items.slice(moitie)].filter(
    (c) => c.length > 0,
  );
}

/** Filtre en pilule (`.dd` de la maquette) — même hauteur que la recherche. */
const SELECT_PILULE =
  "h-10 w-auto min-w-36 gap-2 rounded-full px-4 text-[14.5px] font-medium";

type CompteRow = FunctionReturnType<typeof api.comptes.listComptes>[number];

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
          className={
            i < faits ? "jv-createurs-ok" : i < faits + manques ? "u" : undefined
          }
        />
      ))}
    </span>
  );
}

/**
 * Une ligne de compte. La cellule du HANDLE ne contient que le handle : c'est
 * son nom accessible, et une dizaine de specs font
 * `getByRole("cell", { name: "@handle" })`, qui compare le nom ENTIER. Le
 * logo de la plateforme qui le précède est `aria-hidden`.
 */
function LigneCompte({
  compte: c,
  href,
  maintenant,
  creatorRedondant,
  onEdit,
}: {
  compte: CompteRow;
  href: string;
  /** Instant de référence, figé par l'écran (cf son commentaire). */
  maintenant: number;
  /**
   * Vrai quand le groupe porte déjà ce nom, juste au-dessus. On ne RETIRE pas
   * la cellule pour autant : elle reste le fait de la ligne, et la spec de
   * réassignation lit ce texte (`row.getByText(creatorName)`) pour prouver
   * qu'un compte a bien changé de propriétaire. On l'éteint, c'est tout.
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
      className={cn("cursor-pointer", statut === "archived" && "opacity-50")}
    >
      <td>
        <span className="who">
          <span className="jv-createurs-ic sm" aria-hidden>
            <PlatformIcon plateforme={c.plateforme} size={15} />
          </span>
          <LienProfil compte={c} />
        </span>
      </td>
      <td>
        <PastillesPlateforme compte={c} />
      </td>
      {/* ÉTAT — trois anciennes colonnes en une. Statut, gestionnaire et
          progression de warmup étaient trois colonnes remplies 27, 5 et 4 fois
          sur 33 : un tiers de la largeur pour presque rien. Les textes restent
          au NIVEAU DE LA LIGNE, ce que les specs interrogent. */}
      <td>
        <PastillesEtat compte={c} maintenant={maintenant} />
      </td>
      <td>
        <NomCreateur compte={c} redondant={creatorRedondant} />
      </td>
      {/* « 0 » et non « — » : un compte sans publication a zéro vue, ce n'est
          pas une donnée absente — et une spec compte ces deux cellules. */}
      <td className="nu font-semibold tabular-nums">
        {formatNumber(c.perf.vuesCumulees, loc)}
      </td>
      <td className="nu tabular-nums text-[var(--jv-tx2)]">{c.perf.nbPublies}</td>
      <td className="text-[14.5px] text-[var(--jv-tx2)]">
        {formatDateShort(c.perf.dernierPost, loc)}
      </td>
      <td className="nu" onClick={(e) => e.stopPropagation()}>
        <CompteAdminActions compte={c} onEdit={onEdit} ficheHref={href} />
      </td>
    </tr>
  );
}

/**
 * La même ligne, en CARTE — sous 768 px, où sept colonnes ne tiennent pas.
 * Mêmes pastilles, même nom, mêmes chiffres : seule la disposition change.
 */
function CarteCompte({
  compte: c,
  href,
  maintenant,
  creatorRedondant,
  onEdit,
}: {
  compte: CompteRow;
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
      className={cn(
        "jv-createurs-cc cursor-pointer",
        statut === "archived" && "opacity-50",
      )}
    >
      <div className="hd">
        <span className="jv-createurs-ic" aria-hidden>
          <PlatformIcon plateforme={c.plateforme} />
        </span>
        <span className="txm">
          <span className="n">
            <LienProfil compte={c} />
          </span>
          <span className="s">
            <NomCreateur compte={c} redondant={creatorRedondant} />
          </span>
        </span>
        <div className="ml-auto shrink-0" onClick={(e) => e.stopPropagation()}>
          <CompteAdminActions compte={c} onEdit={onEdit} ficheHref={href} />
        </div>
      </div>
      <div className="mt">
        <PastillesPlateforme compte={c} />
        <PastillesEtat compte={c} maintenant={maintenant} />
      </div>
      <div className="ft">
        <span>
          <b className="font-semibold text-[var(--jv-tx)] tabular-nums">
            {formatNumber(c.perf.vuesCumulees, loc)}
          </b>{" "}
          {tr("vues").toLowerCase()} · {c.perf.nbPublies}{" "}
          {tr("posts").toLowerCase()}
        </span>
        <span className="dim2">{formatDateShort(c.perf.dernierPost, loc)}</span>
      </div>
    </li>
  );
}

/**
 * Le HANDLE ouvre le VRAI compte (sur sa plateforme) dans un nouvel
 * onglet — c'est ce qu'on veut voir en cliquant sur « @… ». La fiche interne
 * s'ouvre au clic sur le reste de la ligne, ou par « Voir la fiche » du menu.
 *
 * Le nom accessible du lien reste le handle SEUL (icône `aria-hidden`, pas
 * d'aria-label) : une dizaine de specs repèrent la ligne par
 * `getByRole("cell", { name: "@handle" })`. Sans URL exploitable (ni lien
 * collé ni handle valide), le handle s'affiche en texte : pas de lien mort.
 */
function LienProfil({ compte: c }: { compte: CompteRow }) {
  const tr = useTranslations("admin.accounts.LigneCompte");
  const url = compteProfileUrl(c);
  if (url === null) return <span className="truncate">{c.handle}</span>;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      title={tr("ouvrirSur", { plateforme: c.plateforme })}
      onClick={(e) => e.stopPropagation()}
      className="group inline-flex min-w-0 max-w-full items-center gap-1.5 hover:underline hover:underline-offset-[3px]"
    >
      <span className="truncate">{c.handle}</span>
      <ExternalLinkIcon
        aria-hidden
        className="size-3.5 shrink-0 text-[var(--jv-tx3)] transition-colors group-hover:text-[var(--jv-tx)]"
      />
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

function PastillesPlateforme({ compte: c }: { compte: CompteRow }) {
  const tr = useTranslations("admin.accounts.LigneCompte");
  const loc = useIntlLocale();
  return (
    <div className="flex items-center gap-1.5">
      <span className="tg jv-createurs-tn">{c.plateforme}</span>
      {/* Pays ciblé (label informatif #110) — masqué si non défini. */}
      {c.targetCountry && (
        <span className="tg jv-createurs-tn" title={tr("paysCible")}>
          {countryLabel(c.targetCountry, loc)}
        </span>
      )}
    </div>
  );
}

function PastillesEtat({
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
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <StatutCompte compte={c} />
      {/* UNIQUEMENT la souffrance. La pastille de statut porte déjà
          « Warmup J+{done}/{target} » : ajouter « J1/7 » à côté aurait mis
          deux compteurs différents du même warmup sur la même ligne. Ce
          qu'elle ne sait pas dire, en revanche, c'est depuis QUAND ça
          traîne — et c'est ça qui décide de l'ordre des relances. */}
      {etat.kind === "enSouffrance" && (
        <span
          className="st r"
          title={last ? tr("dernierCheck", { last: last }) : tr("aucunCheckPose")}
        >
          {etiquetteChauffe(etat, { nommerLEtat: true })}
        </span>
      )}
      {/* Six comptes actifs sur vingt-sept n'ont jamais rien publié : ils
          étaient indistinguables d'un compte qui tourne. */}
      {jamaisPublie && (
        <span className="tg jv-createurs-tn" title={tr("compteActifQuiNA")}>
          {tr("jamaisPublie")}
        </span>
      )}
      {c.personne && (
        <span className="tg v" title={tr("gestionnaire")}>
          {c.personne.prenom} {c.personne.nom}
        </span>
      )}
    </div>
  );
}

function NomCreateur({
  compte: c,
  redondant,
}: {
  compte: CompteRow;
  redondant: boolean;
}) {
  const tr = useTranslations("admin.accounts.LigneCompte");
  return c.creator ? (
    <span
      className={
        redondant
          ? "text-[14px] text-[var(--jv-tx3)]"
          : "text-[14.5px] font-medium"
      }
    >
      {c.creator.name}
    </span>
  ) : (
    <span className="text-[14px] text-[var(--jv-tx3)]">{tr("interne")}</span>
  );
}

/**
 * En-tête d'un groupe : qui, combien de comptes, et surtout QUEL POIDS. La barre
 * de part est la seule chose de cet écran qui dise qu'un projet tient sur une
 * personne — sur Snytch, Kelly porte 83 % des vues.
 */
function EnteteGroupe({
  titre,
  effectif,
  vues,
  posts,
  part,
}: {
  titre: string;
  effectif: number;
  vues: number;
  posts: number;
  /** 0..1 — jamais NaN, la garde est dans groupComptes. */
  part: number;
}) {
  const tr = useTranslations("admin.accounts.EnteteGroupe");
  const loc = useIntlLocale();
  const pct = Math.round(part * 100);
  return (
    <div data-testid="entete-groupe" className="jv-createurs-gh">
      <b>{titre}</b>
      <span>{tr("compte", { effectif: effectif })}</span>
      {posts > 0 && <span>{tr("post", { posts: posts })}</span>}
      {vues > 0 && (
        <span className="m inline-flex items-center gap-2.5">
          <span className="tabular-nums">
            {tr("vues", { value: formatNumber(vues, loc) })}
          </span>
          <span
            className="pg jv-createurs-part"
            title={tr("partDesVuesDuProjet", { pct })}
          >
            <i style={{ width: `${Math.max(2, pct)}%` }} />
          </span>
          <span className="w-10 text-right tabular-nums text-[var(--jv-tx3)]">
            {tr("pctPart", { pct })}
          </span>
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
   * ligne du tableau, en revanche, rien ne les porte — il les faut.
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
    <th className={cn(align === "right" && "nu", active && "on")}>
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
            <ChevronUpIcon className="i" aria-hidden />
          ) : (
            <ChevronDownIcon className="i" aria-hidden />
          ))}
      </button>
    </th>
  );
}

function EmptyState({ onAdd }: { onAdd: () => void }) {
  const tr = useTranslations("admin.accounts.EmptyState");
  return (
    <div className="jv-createurs-empty">
      <AtSignIcon aria-hidden />
      <p>{tr("aucunCompteAjouteTonPremier")}</p>
      <button type="button" className="wp pp" onClick={onAdd}>
        <PlusIcon aria-hidden className="size-[18px]" />
        {tr("ajouterUnCompte")}
      </button>
    </div>
  );
}
