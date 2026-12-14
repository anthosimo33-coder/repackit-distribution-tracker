"use client";

import { useId, useImperativeHandle, useMemo, useRef, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import {
  useProjectQuery,
  useProjectMutation,
  useProjectQueryEnVeille,
} from "@/components/project/use-project-convex";
import {
  useProject,
  useProjectPath,
} from "@/components/project/ProjectProvider";
import { usePermissions } from "@/components/project/use-permissions";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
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
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SimpleMarkdown } from "@/components/ui/SimpleMarkdown";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { formatNumber } from "@/lib/format";
import {
  ArrowLeftIcon,
  PlusIcon,
  Trash2Icon,
  DownloadIcon,
  EyeIcon,
  Loader2Icon,
  SendIcon,
  BarChart3Icon,
  GraduationCapIcon,
  SearchIcon,
  BellIcon,
  SlidersHorizontalIcon,
  ShuffleIcon,
  PencilLineIcon,
  CheckIcon,
} from "lucide-react";
import {
  assembleScript,
  type AssembleInput,
  countCombinations,
  editableKinds,
  KIND_LABEL_KEYS,
  SCRIPT_KINDS,
  usefulShortLabel,
  type BrickKind,
  type ScriptKind,
} from "@/lib/scriptAssembly";
import { isNotifEnabled, notifBloqueAssignation } from "@/convex/scriptNotif";
import { enDur, VARIABLES, variablesDe, variablesInconnues } from "@/convex/scenarioFiche";
import { ScriptNotifCard } from "@/components/scripts/ScriptNotifCard";
import { NotifBackfill } from "@/components/scripts/NotifBackfill";
import { InfoHint } from "@/components/scripts/InfoHint";
import { CampaignModelVideos } from "@/components/scripts/CampaignModelVideos";
import {
  BRICK_MODE_OPTIONS,
  resolveBrickMode,
  brickModeDisplay,
  type BrickMode,
} from "@/lib/script-mode";
import {
  ScriptDestinationZones,
  ScriptInstructionList,
} from "@/components/scripts/ScriptDestinationZones";
import { ScriptText } from "@/components/scripts/HookLibreBlock";
import {
  hookLibreDuTexte,
  hookLibreOf,
  MAX_AUTRES_EXEMPLES,
  type BriqueHook,
} from "@/convex/hookLibre";
import { GraduateHookDialog } from "@/components/admin/GraduateHookDialog";
import { HookAvailabilityBadge } from "@/components/admin/HookAvailabilityBadge";
import { BrickSparkline } from "@/components/admin/BrickSparkline";
import {
  hookAvailabilityFor,
  isHookAvailable,
  type HookAvailability,
} from "@/convex/hookAvailability";
import { COMBO_COOLDOWN_DAYS_FALLBACK } from "@/convex/comboCooldown";
import { campaignNameMatches, LAB_CAMPAIGN_NAME } from "@/convex/graduation";
import { AssignScriptCampaignDialog } from "@/components/admin/AssignScriptCampaignDialog";
import type { FunctionReturnType } from "convex/server";
import { useLabel } from "@/lib/use-label";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useConvexError } from "@/lib/use-convex-error";

/**
 * BANC DE MONTAGE — l'écran d'une campagne de scripts.
 *
 * Le modèle n'a pas changé (une vidéo = 1 hook + 1 flux + 1 cta) ; la manière de
 * le manipuler, si. Trois sections empilées obligeaient à dépasser cinquante
 * hooks au doigt pour atteindre les quatre flux, et chaque correction de texte
 * passait par une modale à ouvrir puis refermer.
 *
 * Ici : on choisit un TYPE (onglets), on CHERCHE, on clique une ligne, on écrit
 * dans le volet de droite — la liste reste visible pendant l'édition, et
 * l'aperçu montre en permanence le bloc tel qu'il arrivera dans la fiche de la
 * créatrice, consigne comprise.
 *
 * Mise en page (refonte de décembre 2026, système de la maquette) : en tête,
 * la carte dégradée du TIRAGE (combinaisons possibles + « Assigner ») et la
 * carte des réglages de la campagne (notif, vidéos exemples) ; dessous, la
 * liste des briques (onglets, recherche, filtres) et le volet d'édition.
 */

type CampaignDetail = NonNullable<
  FunctionReturnType<typeof api.scripts.getCampaign>
>;
type Brick = CampaignDetail["bricks"][number];

/**
 * Pluriel d'affichage des types, pour les onglets et les compteurs. KIND_LABELS
 * reste la source du NOM d'un type (« Hook », « Flux », « Description ») ; ici
 * on ne fait que le mettre au pluriel — « 3 sur 5 hook » se lit mal, et « Flux »
 * est déjà invariable.
 */
const KIND_PLURAL: Record<BrickKind, string> = {
  hook: "hooks",
  flux: "flux",
  cta: "descriptions",
  notif: "notifs",
};

/** Valeur du select « aucune créatrice » (Select n'accepte pas ""). */
const NO_CREATOR = "__none__";
/** Cible d'édition = une brique à CRÉER (le volet sert aussi de formulaire). */
const NEW_BRICK = "__new__";

/**
 * Clé de comparaison pour la recherche : minuscules, accents pliés. « PARDON »
 * doit se trouver en tapant « pardon », et « vérif » en tapant « verif » — un
 * champ de recherche qui exige les accents ne sert à rien sur des hooks écrits
 * en majuscules accentuées.
 */
function fold(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
}

export default function ScriptCampaignDetailPage() {
  const tr = useTranslations("admin.scripts.ScriptCampaignDetailPage");
  const tKind = useTranslations("admin.scripts.brickKind");
  const params = useParams<{ id: string }>();
  const id = params.id as Id<"scriptCampaigns">;
  const projectPath = useProjectPath();
  const campaign = useProjectQuery(api.scripts.getCampaign, { id });
  const droits = usePermissions();

  const [importOpen, setImportOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [assignOpen, setAssignOpen] = useState(false);

  // ─── Barre d'outils : type, recherche, filtres ─────────────────────────────
  const [kind, setKind] = useState<BrickKind>("hook");
  const [search, setSearch] = useState("");
  const [onlyActive, setOnlyActive] = useState(false);
  const [onlyWithInstruction, setOnlyWithInstruction] = useState(false);
  // « Disponible pour » — savoir en un regard quels hooks sont assignables à une
  // créatrice AUJOURD'HUI.
  const [availableFor, setAvailableFor] = useState<string>(NO_CREATOR);
  const [onlyAvailable, setOnlyAvailable] = useState(false);

  // ─── Sélection ─────────────────────────────────────────────────────────────
  /** Brique éditée dans le volet droit (ou NEW_BRICK). null = la première. */
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** Cases cochées — sélection MULTIPLE, indépendante de la brique éditée. */
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [graduating, setGraduating] = useState<Id<"scriptBricks"> | null>(null);
  /** L'éditeur a des modifications non enregistrées (voir `pick`). */
  const [dirty, setDirty] = useState(false);
  /**
   * Enregistrement de l'éditeur, appelé AVANT de changer de ligne : quitter une
   * ligne modifiée ne doit jamais perdre la saisie.
   *
   * ⚠️ UN REF, PAS UN ÉTAT, et ce n'est pas un détail de style. L'éditeur
   * publiait sa fonction pendant son rendu (`registerSave(save)`), ce qui
   * (1) mettait à jour CE composant pendant le rendu d'un autre — l'erreur React
   * en console — et (2) ne publiait qu'au PREMIER rendu du montage : la fonction
   * gardée ici fermait sur les valeurs INITIALES des champs. Changer de ligne
   * réenregistrait donc le texte d'origine (l'édition disparaissait sans un mot),
   * et sur une brique neuve échouait sur « le nom court est requis » alors que le
   * nom était rempli. `useImperativeHandle` republie à chaque rendu, hors phase
   * de rendu : la fonction appelée ici est toujours celle de l'état affiché.
   */
  const editorRef = useRef<BrickEditorHandle | null>(null);

  const creators = useProjectQuery(api.creators.listCreators, {});
  const comptes = useProjectQuery(api.comptes.listComptesChoix, {});
  const hookUsages = useProjectQueryEnVeille(
    api.scripts.hookUsagesForCampaign,
    availableFor === NO_CREATOR ? "skip" : { campaignId: id },
  );
  // Fenêtre de cooldown DU PROJET (réglage produit). Le badge « Cooldown → JJ/MM »
  // doit annoncer la durée que le tirage applique réellement ; la lire dans une
  // constante du client la ferait mentir dès le premier réglage.
  //
  // ⚠️ `getComboCooldownDays` (bloc `scripts.manage`), PAS
  // `getComboCooldownSettings` (bloc « Réglages du projet »). Cette page lisait
  // la seconde : chez une manageuse, qui n'a pas ce bloc, la query levait et
  // emportait la PAGE ENTIÈRE — « Cette page n'a pas pu s'afficher », constaté
  // en production le 12/09/2026. Régler la durée reste fermé ; savoir laquelle
  // s'applique au tirage qu'on fait ici ne l'est pas.
  const cooldownDays = useProjectQuery(api.projects.getComboCooldownDays, {});
  // PERF PAR BRIQUE, fenêtre « latest » : la médiane des vues et le nombre de
  // runs à l'endroit où se prend la décision d'activer ou de couper. Fenêtre la
  // plus couvrante (dernier relevé de CHAQUE post) — les fenêtres J+X
  // normalisées restent le domaine de l'onglet Analytics. Query GARDÉE : un
  // gestionnaire sans le bloc analytics garde l'écran, sans les chiffres.
  const perf = useProjectQueryEnVeille(
    api.scriptAnalytics.perfByBrick,
    droits.skipUnless("content.analytics", {
      campaignId: id,
      window: "latest" as const,
    }),
  );
  const perfByBrick = useMemo(
    () => new Map((perf ?? []).map((p) => [p.brickId as string, p])),
    [perf],
  );
  // Date visée = MAINTENANT : la question posée est « assignable aujourd'hui ».
  const [now] = useState(() => Date.now());

  const bricks = useMemo(() => campaign?.bricks ?? [], [campaign]);

  // Plateformes réellement servies par cette créatrice : « déjà fait » se lit
  // PAR PLATEFORME, l'évaluer sur les trois en dur inventerait des passages.
  const creatorPlatforms = useMemo(
    () => [
      ...new Set(
        (comptes ?? [])
          .filter((c) => c.creatorId === availableFor)
          .map((c) => c.plateforme as string),
      ),
    ],
    [comptes, availableFor],
  );
  const availabilityOf = (brickId: string): HookAvailability | undefined => {
    if (availableFor === NO_CREATOR || hookUsages === undefined) return undefined;
    return hookAvailabilityFor({
      usages: hookUsages[brickId] ?? [],
      creatorId: availableFor,
      platforms: creatorPlatforms,
      targetAt: now,
      // Le repli sur le défaut ne dure que le temps du chargement de la query —
      // c'est la même valeur que le serveur appliquerait à un projet sans
      // réglage, donc le badge ne clignote jamais vers une durée inventée.
      cooldownMs:
        (cooldownDays ?? COMBO_COOLDOWN_DAYS_FALLBACK) * 86_400_000,
    });
  };

  const ofKind = bricks.filter((b) => b.kind === kind);
  const needle = fold(search.trim());
  const shown = ofKind.filter((b) => {
    if (onlyActive && !b.active) return false;
    if (onlyWithInstruction && !b.instruction) return false;
    if (needle && !fold(`${b.content} ${b.label}`).includes(needle)) return false;
    // La disponibilité n'a de sens que pour les HOOKS (le badge est posé sur
    // eux). Seul le cooldown masque : un hook déjà fait reste assignable.
    if (onlyAvailable && kind === "hook" && availableFor !== NO_CREATOR) {
      const a = availabilityOf(b._id as string);
      if (a !== undefined && !isHookAvailable(a)) return false;
    }
    return true;
  });

  const editing: Brick | "new" | null =
    selectedId === NEW_BRICK
      ? "new"
      : (shown.find((b) => b._id === selectedId) ??
        ofKind.find((b) => b._id === selectedId) ??
        shown[0] ??
        null);

  /** Change de cible d'édition — en enregistrant d'abord si la saisie a bougé. */
  async function pick(next: string | null) {
    if (dirty && editorRef.current) {
      const ok = await editorRef.current.save();
      if (!ok) return; // saisie invalide : on ne quitte pas la ligne
    }
    setSelectedId(next);
  }

  async function switchKind(k: BrickKind) {
    if (k === kind) return;
    if (dirty && editorRef.current) {
      const ok = await editorRef.current.save();
      if (!ok) return;
    }
    setKind(k);
    setSelectedId(null);
    setChecked(new Set());
  }

  const backLink = (
    <Link href={projectPath("/scripts")} className="jv-scripts-back">
      <ArrowLeftIcon />
      {tr("scripts")}
    </Link>
  );

  if (campaign === undefined) {
    return (
      <div className="main">
        {backLink}
        <Skeleton className="h-11 w-96 max-w-full rounded-full" />
        <div className="row">
          <Skeleton className="h-[236px] flex-[1_1_360px] rounded-[28px]" />
          <Skeleton className="h-[236px] flex-[2_1_520px] rounded-[28px]" />
        </div>
        <Skeleton className="h-96 w-full rounded-[28px]" />
      </div>
    );
  }
  if (campaign === null) {
    return (
      <div className="main">
        {backLink}
        <section className="card">
          <div className="jv-scripts-empty">{tr("campagneIntrouvable")}</div>
        </section>
      </div>
    );
  }

  const combos = countCombinations(bricks);
  const isLab = campaignNameMatches(campaign.name, LAB_CAMPAIGN_NAME);
  // NOTIF — brique optionnelle de la campagne. Allumée sans aucune notif
  // tirable, le serveur REFUSE l'assignation : on le dit ici, avant le clic.
  const notifOn = isNotifEnabled(campaign);
  const notifMissing = notifBloqueAssignation(campaign, bricks);
  const kinds = editableKinds(notifOn);
  // Briques actives qui écrivent une durée ou une relation en dur (tous onglets).
  const briquesEnDur = bricks.filter((b) => b.active && analyseConv(b).enDur.length > 0).length;
  const activeCount = ofKind.filter((b) => b.active).length;
  const checkedIds = [...checked].filter((cid) =>
    ofKind.some((b) => b._id === cid),
  ) as Id<"scriptBricks">[];
  const assignDisabled =
    combos.total === 0 || campaign.status === "archived" || notifMissing;

  return (
    <div className="main">
      <AdminPageHeader
        title={campaign.name}
        subtitle={backLink}
        actions={
          <>
            <Link
              href={projectPath(`/scripts/${campaign._id}/analytics`)}
              prefetch={false}
              className="jv-scripts-hb"
            >
              <BarChart3Icon />
              {tr("analytics")}
            </Link>
            <button
              type="button"
              className="jv-scripts-hb"
              onClick={() => setImportOpen(true)}
            >
              <DownloadIcon />
              {tr("importerDesHooks")}
            </button>
            <button
              type="button"
              className="jv-scripts-hb"
              onClick={() => setPreviewOpen(true)}
              disabled={combos.total === 0}
            >
              <EyeIcon />
              {tr("apercuDUnScript")}
            </button>
          </>
        }
      />

      {/* ─── Le tirage et les réglages ──────────────────────────────────── */}
      <section className="row">
        <ComboHero
          total={combos.total}
          byKind={combos.byKind}
          disabled={assignDisabled}
          disabledTitle={notifMissing ? tr("notifAucuneActive") : undefined}
          onAssign={() => setAssignOpen(true)}
        />
        <article className="card jv-scripts-set">
          <div className="ch">
            <h2 className="cti">
              <SlidersHorizontalIcon className="size-5" aria-hidden />
              {tr("reglagesCampagne")}
            </h2>
          </div>
          <div className="tiles">
            <NotifToggle
              campaignId={campaign._id}
              enabled={notifOn}
              missing={notifMissing}
              onDisabled={() => {
                if (kind === "notif") void switchKind("hook");
              }}
            />
            <CampaignModelVideos
              campaignId={campaign._id}
              campaignName={campaign.name}
              modelVideos={campaign.modelVideos ?? []}
            />
          </div>
        </article>
      </section>

      {briquesEnDur > 0 && (
        <div className="ban" role="status">
          <span className="bic">!</span>
          <p data-testid="campagne-en-dur">
            {tr("enDurBandeau", { count: briquesEnDur })}
          </p>
        </div>
      )}

      {/* ─── Les deux volets ───────────────────────────────────────────────── */}
      <div className="jv-scripts-cols">
        <section className="card" aria-label={tr("briquesDeLaCampagne")}>
          <div className="ch">
            <div
              className="seg jv-scripts-seg"
              role="tablist"
              aria-label={tr("typeDeBrique")}
            >
              {kinds.map((k) => (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={k === kind}
                  onClick={() => switchKind(k)}
                >
                  {tKind(KIND_LABEL_KEYS[k])}{" "}
                  <em>{bricks.filter((b) => b.kind === k).length}</em>
                </button>
              ))}
            </div>
            <div className="ca">
              <button
                type="button"
                className="sp go jv-scripts-i"
                onClick={() => pick(NEW_BRICK)}
              >
                <PlusIcon />
                {tr("ajouter")}
              </button>
            </div>
          </div>

          {/* ─── Recherche et filtres ─────────────────────────────────────── */}
          <div className="jv-scripts-tool">
            <label className="jv-scripts-srch">
              <SearchIcon aria-hidden />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={tr("chercherDansLeTexteDes", { value: KIND_PLURAL[kind] })}
                aria-label={tr("chercherUneBrique")}
              />
            </label>
            <FilterChip pressed={onlyActive} onClick={() => setOnlyActive((v) => !v)}>
              {tr("activesSeulement")}
            </FilterChip>
            <FilterChip
              pressed={onlyWithInstruction}
              onClick={() => setOnlyWithInstruction((v) => !v)}
            >
              {tr("avecConsigne")}
            </FilterChip>
            <Select
              value={availableFor}
              onValueChange={(v) => v && setAvailableFor(v)}
            >
              <SelectTrigger
                id="dispo-pour"
                className="jv-scripts-pill !h-9 w-52 max-w-full !text-[13.5px]"
                aria-label={tr("disponiblePour")}
              >
                <SelectValue>
                  {availableFor === NO_CREATOR
                    ? tr("dispoPour")
                    : tr("dispoPour2", { value: (creators ?? []).find((c) => c._id === availableFor)?.name ??
                        "?" })}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_CREATOR}>{tr("aucuneCreatrice")}</SelectItem>
                {(creators ?? []).map((c) => (
                  <SelectItem key={c._id} value={c._id}>
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {availableFor !== NO_CREATOR && (
              <FilterChip
                pressed={onlyAvailable}
                onClick={() => setOnlyAvailable((v) => !v)}
              >
                {tr("masquerLesIndisponibles")}
              </FilterChip>
            )}
            {availableFor !== NO_CREATOR && creatorPlatforms.length === 0 && (
              <span className="text-[13.5px] text-[var(--jv-warn)]">
                {tr("cetteCreatriceNAAucun")}
              </span>
            )}
          </div>

          <p className="text-[14px] text-[var(--jv-tx2)]" data-testid="brick-count">
            <b className="font-semibold text-[var(--jv-tx)]">{shown.length}</b>{" "}{tr("sur", { count: ofKind.length, value: KIND_PLURAL[kind] })}
            {activeCount !== ofKind.length && (
              <span className="text-[var(--jv-tx3)]">
                {" "}{tr("active", { activeCount: activeCount })}
              </span>
            )}
          </p>

          {checkedIds.length > 0 && (
            <BulkBar
              ids={checkedIds}
              onDone={() => setChecked(new Set())}
              kindLabel={KIND_PLURAL[kind]}
            />
          )}

          {shown.length === 0 ? (
            <div className="jv-scripts-empty !py-10">
              {ofKind.length === 0
                ? tr("aucuneBrique", { value: tKind(KIND_LABEL_KEYS[kind]).toLowerCase() })
                : tr("aucuneBriqueNeCorrespondAux")}
            </div>
          ) : (
            <div className="jv-scripts-bl" data-testid="brick-list">
              {shown.map((b) => (
                <BrickRow
                  key={b._id}
                  brick={b}
                  selected={editing !== "new" && editing?._id === b._id}
                  checked={checked.has(b._id as string)}
                  onCheck={(on) =>
                    setChecked((prev) => {
                      const next = new Set(prev);
                      if (on) next.add(b._id as string);
                      else next.delete(b._id as string);
                      return next;
                    })
                  }
                  onSelect={() => pick(b._id as string)}
                  perf={perfByBrick.get(b._id as string)}
                  availability={
                    b.kind === "hook" ? availabilityOf(b._id as string) : undefined
                  }
                />
              ))}
            </div>
          )}
        </section>

        <section
          className="jv-scripts-pane"
          aria-label={tr("editionDeLaBriqueSelectionnee")}
        >
          <BrickEditor
            key={editing === "new" ? `new:${kind}` : (editing?._id ?? "vide")}
            campaignId={campaign._id}
            kind={kind}
            brick={editing === "new" ? null : editing}
            creating={editing === "new"}
            bricks={bricks}
            isLab={isLab}
            onDirtyChange={setDirty}
            ref={editorRef}
            onCreated={(newId) => setSelectedId(newId as string)}
            onDeleted={() => setSelectedId(null)}
            onGraduate={(bid) => setGraduating(bid)}
          />
        </section>
      </div>

      <ImportHooksDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        campaignId={campaign._id}
      />
      <PreviewDialog
        open={previewOpen}
        onOpenChange={setPreviewOpen}
        campaign={campaign}
      />
      <AssignScriptCampaignDialog
        open={assignOpen}
        onOpenChange={setAssignOpen}
        campaignId={campaign._id}
        campaignName={campaign.name}
      />
      <GraduateHookDialog
        brickId={graduating}
        open={graduating !== null}
        onOpenChange={(o) => !o && setGraduating(null)}
      />
    </div>
  );
}

/**
 * LE TIRAGE — carte dégradée de la maquette : le nombre de combinaisons
 * possibles (le chiffre qui dit si la campagne est assignable) et l'action
 * « Assigner cette campagne ». `data-testid="combo-count"` porte le chiffre et
 * son détail par type, comme l'ancienne ligne d'en-tête.
 */
function ComboHero({
  total,
  byKind,
  disabled,
  disabledTitle,
  onAssign,
}: {
  total: number;
  byKind: Record<ScriptKind, number>;
  disabled: boolean;
  disabledTitle?: string;
  onAssign: () => void;
}) {
  const tr = useTranslations("admin.scripts.ScriptCampaignDetailPage");
  const loc = useIntlLocale();
  const grainId = useId();
  return (
    <article className="mesh jv-scripts-hero">
      <svg className="grain" aria-hidden="true">
        <filter id={grainId}>
          <feTurbulence
            type="fractalNoise"
            baseFrequency=".85"
            numOctaves={3}
            stitchTiles="stitch"
          />
          <feColorMatrix type="saturate" values="0" />
        </filter>
        <rect width="100%" height="100%" filter={`url(#${CSS.escape(grainId)})`} />
      </svg>
      <div className="mh">
        <span className="mic">
          <ShuffleIcon className="size-5" aria-hidden />
        </span>
        <div>
          <h2>{tr("combinaisons")}</h2>
          <p>{tr("hooksFluxCta", { hook: byKind.hook, flux: byKind.flux, cta: byKind.cta })}</p>
        </div>
      </div>
      <div className="mb">
        <div className="mbig" data-testid="combo-count">
          {formatNumber(total, loc)}
          <small>{tr("combinaisonPossible", { total })}</small>
        </div>
        <button
          type="button"
          className="wp"
          onClick={onAssign}
          disabled={disabled}
          title={disabledTitle}
        >
          <SendIcon className="size-[17px]" aria-hidden />
          {tr("assignerCetteCampagne")}
        </button>
      </div>
    </article>
  );
}

/**
 * Interrupteur NOTIF de la campagne (cf convex/scriptNotif). Allumé : un onglet
 * « Notif » apparaît et chaque vidéo assignée porte une notif, tirée en
 * rotation. Éteint : les notifs saisies restent, mais aucune ne part.
 */
function NotifToggle({
  campaignId,
  enabled,
  missing,
  onDisabled,
}: {
  campaignId: Id<"scriptCampaigns">;
  enabled: boolean;
  /** Allumée mais aucune notif tirable : l'assignation sera refusée. */
  missing: boolean;
  onDisabled: () => void;
}) {
  const showError = useConvexError();
  const tr = useTranslations("admin.scripts.ScriptCampaignDetailPage");
  const update = useProjectMutation(api.scripts.updateCampaign);
  const [busy, setBusy] = useState(false);

  async function toggle(next: boolean) {
    setBusy(true);
    try {
      await update({ id: campaignId, notifEnabled: next });
      if (!next) onDisabled();
    } catch (e) {
      toast.error(showError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="tile">
      <span className="tl">
        <BellIcon className="!size-[15px] !text-[var(--jv-tx2)]" aria-hidden />
        <label htmlFor="notif-toggle" className="cursor-pointer">
          {tr("notifToggle")}
        </label>
        <InfoHint text={tr("notifToggleHint")} />
      </span>
      {missing && (
        <p className="text-[13.5px] leading-[1.45] text-[var(--jv-warn)]" data-testid="notif-missing">
          {tr("notifAucuneActive")}
        </p>
      )}
      {enabled && !missing && <NotifBackfill campaignId={campaignId} />}
      <div className="jv-scripts-sw">
        <span className="tv">{enabled ? tr("notifAllumee") : tr("notifEteinte")}</span>
        <Switch
          id="notif-toggle"
          checked={enabled}
          onCheckedChange={toggle}
          disabled={busy}
          aria-label={tr("notifToggle")}
          data-testid="notif-toggle"
        />
      </div>
    </div>
  );
}

function FilterChip({
  pressed,
  onClick,
  children,
}: {
  pressed: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className="fc jv-scripts-fc"
    >
      {children}
    </button>
  );
}

/* ─── Une ligne de la liste ─────────────────────────────────────────────────
 * La ligne n'est PAS un bouton : elle porte une case à cocher et un
 * interrupteur, qu'un bouton ne peut pas englober (HTML invalide, et le clic
 * sur l'interrupteur sélectionnerait la ligne). C'est le bloc de TEXTE qui est
 * le bouton de sélection — la surface qu'on vise naturellement.
 */
/** Ce qu'une brique de script dit de la conv : variables, durées ou relations en dur, variables mal écrites. */
function analyseConv(b: { kind: string; content: string; direction?: string; autresExemples?: string[] }) {
  if (b.kind === "notif") return { variables: [] as string[], enDur: [] as string[], inconnues: [] as string[] };
  const textes = [b.content, b.direction ?? "", ...(b.autresExemples ?? [])];
  return {
    variables: [...new Set(textes.flatMap(variablesDe))],
    enDur: [...new Set(textes.flatMap(enDur))],
    inconnues: [...new Set(textes.flatMap(variablesInconnues))],
  };
}

function BrickRow({
  brick,
  selected,
  checked,
  onCheck,
  onSelect,
  perf,
  availability,
}: {
  brick: Brick;
  selected: boolean;
  checked: boolean;
  onCheck: (on: boolean) => void;
  onSelect: () => void;
  perf?: {
    viewsMedian: number | null;
    postCount: number;
    lastRunViews: number[];
  };
  /** Disponibilité pour la créatrice sélectionnée ; absent = aucune sélection. */
  availability?: HookAvailability;
}) {
  const showError = useConvexError();
  const loc = useIntlLocale();
  const tr = useTranslations("admin.scripts.BrickRow");
  const tLabel = useLabel();
  const update = useProjectMutation(api.scripts.updateBrick);
  // Réglage du projet, résolu serveur (convex/scriptZonesSetting) — la même
  // décision que la fiche créatrice.
  const zones = useProject().project.scriptZonesEnabled;
  const showMode = zones && (brick.kind === "hook" || brick.kind === "flux");
  const modeDisplay = brickModeDisplay(resolveBrickMode(brick.mode));

  async function setActive(active: boolean) {
    try {
      await update({ id: brick._id, active });
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    }
  }

  // content = le texte qui PART dans le script → principal. label n'est qu'un
  // « nom court » utile de façon occasionnelle (souvent un doublon du content ou
  // une ancienne version) → affiché en note SEULEMENT s'il apporte qqch.
  const note = usefulShortLabel(brick.label, brick.content);
  // VARIABLES et durées EN DUR (cf convex/scenarioFiche) : un script qui cite la
  // conv doit passer par {duree}, {relation}… sinon la conv tirée le contredit.
  const conv = analyseConv(brick);

  return (
    <div
      className={cn(
        "jv-scripts-brk",
        selected && "on",
        !brick.active && "off",
      )}
      data-testid="brick-row"
    >
      <Checkbox
        checked={checked}
        onCheckedChange={(v) => onCheck(v === true)}
        aria-label={tr("selectionnerLaBrique")}
      />
      <Switch
        checked={brick.active}
        onCheckedChange={setActive}
        aria-label={tr("activerLaBrique")}
      />
      <button type="button" onClick={onSelect}>
        <span className="jv-scripts-bt">{brick.content}</span>
        {(brick.instruction ||
          brick.libre ||
          note ||
          availability ||
          !brick.active ||
          conv.variables.length > 0 ||
          conv.enDur.length > 0 ||
          conv.inconnues.length > 0) && (
          <span className="jv-scripts-btags">
            {conv.variables.length > 0 && (
              <span
                className="tg jv-scripts-tg0 jv-scripts-tgs"
                data-testid="brick-variables-tag"
              >
                {tr("citeLaConv", { variables: conv.variables.map((x) => `{${x}}`).join(" ") })}
              </span>
            )}
            {conv.enDur.length > 0 && (
              <span
                className="tg a jv-scripts-tgs"
                data-testid="brick-en-dur-tag"
                title={tr("enDurAide")}
              >
                {tr("enDur", { texte: conv.enDur.join(", ") })}
              </span>
            )}
            {conv.inconnues.length > 0 && (
              <span
                className="tg r jv-scripts-tgs"
                data-testid="brick-variable-inconnue-tag"
              >
                {tr("variableInconnue", { variables: conv.inconnues.map((x) => `{${x}}`).join(" ") })}
              </span>
            )}
            {brick.kind === "hook" && brick.libre && (
              <span
                className="tg v jv-scripts-tgs"
                data-testid="brick-libre-tag"
              >
                {tr("libre")}
              </span>
            )}
            {brick.instruction && (
              <span
                className="tg v jv-scripts-tgs"
                data-testid="brick-instruction-tag"
              >
                {tr("consigne")}
              </span>
            )}
            {!brick.active && (
              <span className="tg jv-scripts-tg0 jv-scripts-tgs">
                {tr("inactive")}
              </span>
            )}
            {availability && <HookAvailabilityBadge availability={availability} />}
            {note && <span className="nt">{note}</span>}
          </span>
        )}
      </button>
      {showMode && (
        <span
          className="jv-scripts-mode"
          title={tLabel(modeDisplay.labelKey)}
          aria-label={tLabel(modeDisplay.labelKey)}
          data-testid="brick-mode-indicator"
        >
          {modeDisplay.icon}
        </span>
      )}
      {/* PERF — médiane des vues et nombre de runs, là où se prend la décision
          d'activer ou de couper. Absente tant que la query n'a pas répondu, ou
          si le bloc analytics n'est pas accordé. */}
      {perf && (
        <div
          className="jv-scripts-pf"
          title={tr("medianeDesVuesAuDernier")}
          data-testid="brick-perf"
        >
          {/* Aucun run : un « — » seul, sans « 0 run » sous chaque ligne — une
              colonne de zéros ne dit rien et alourdit la liste. */}
          <b>{perf.postCount === 0 ? "—" : formatNumber(perf.viewsMedian, loc)}</b>
          {perf.postCount > 0 && (
            <em>{tr("run", { postCount: perf.postCount })}</em>
          )}
          {/* La pente des derniers runs, sous la médiane : elle sépare le hook
              régulier de celui qui a explosé une fois avant de s'effondrer —
              deux profils que la médiane range côte à côte. */}
          <BrickSparkline values={perf.lastRunViews} />
        </div>
      )}
    </div>
  );
}

/* ─── Volet d'édition ─────────────────────────────────────────────────────── */

/**
 * Ce que l'écran peut demander à l'éditeur — une seule chose : enregistre, et
 * dis-moi si c'est passé (`false` = saisie invalide, on ne quitte pas la ligne).
 */
export type BrickEditorHandle = { save: () => Promise<boolean> };

function BrickEditor({
  campaignId,
  kind,
  brick,
  creating,
  bricks,
  isLab,
  onDirtyChange,
  ref,
  onCreated,
  onDeleted,
  onGraduate,
}: {
  campaignId: Id<"scriptCampaigns">;
  kind: BrickKind;
  brick: Brick | null;
  creating: boolean;
  bricks: Brick[];
  isLab: boolean;
  onDirtyChange: (d: boolean) => void;
  /** React 19 : le ref est une prop ordinaire, pas de forwardRef. */
  ref: React.Ref<BrickEditorHandle>;
  onCreated: (id: Id<"scriptBricks">) => void;
  onDeleted: () => void;
  onGraduate: (id: Id<"scriptBricks">) => void;
}) {
  const showError = useConvexError();
  const tr = useTranslations("admin.scripts.BrickEditor");
  const tKind = useTranslations("admin.scripts.brickKind");
  const tLabel = useLabel();
  const create = useProjectMutation(api.scripts.createBrick);
  const update = useProjectMutation(api.scripts.updateBrick);
  const remove = useProjectMutation(api.scripts.deleteBrick);
  // Réglage du projet, résolu serveur (convex/scriptZonesSetting) — la même
  // décision que la fiche créatrice.
  const zones = useProject().project.scriptZonesEnabled;
  const showMode = zones && (kind === "hook" || kind === "flux");

  const [label, setLabel] = useState(brick?.label ?? "");
  const [content, setContent] = useState(brick?.content ?? "");
  const [instruction, setInstruction] = useState(brick?.instruction ?? "");
  const [mode, setMode] = useState<BrickMode>(resolveBrickMode(brick?.mode));
  // HOOK LIBRE (cf convex/hookLibre.ts) — hook uniquement. Les autres exemples
  // se saisissent un par ligne ; le serveur les nettoie.
  const isHook = kind === "hook";
  const [libre, setLibre] = useState(brick?.libre === true);
  const [direction, setDirection] = useState(brick?.direction ?? "");
  const [autresExemples, setAutresExemples] = useState(
    (brick?.autresExemples ?? []).join("\n"),
  );
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);

  /** Marque la saisie comme modifiée en même temps qu'elle change. */
  function touch<T>(setter: (v: T) => void) {
    return (v: T) => {
      setter(v);
      if (!dirty) {
        setDirty(true);
        onDirtyChange(true);
      }
    };
  }

  async function save(): Promise<boolean> {
    if (label.trim().length === 0) {
      toast.error(tr("leNomCourtEstRequis"));
      return false;
    }
    setBusy(true);
    try {
      if (brick) {
        await update({
          id: brick._id,
          label,
          content,
          // Toujours envoyée : vider le champ EFFACE la consigne (le serveur
          // ramène une saisie blanche à l'absence).
          instruction,
          ...(showMode ? { mode } : {}),
          ...(isHook
            ? { libre, direction, autresExemples: autresExemples.split("\n") }
            : {}),
        });
        toast.success(tr("briqueMiseAJour"));
      } else {
        const newId = await create({
          campaignId,
          kind,
          label,
          content,
          ...(instruction.trim() ? { instruction } : {}),
          ...(showMode ? { mode } : {}),
          ...(isHook
            ? { libre, direction, autresExemples: autresExemples.split("\n") }
            : {}),
        });
        toast.success(tr("briqueAjoutee"));
        onCreated(newId);
      }
      setDirty(false);
      onDirtyChange(false);
      return true;
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
      return false;
    } finally {
      setBusy(false);
    }
  }

  // L'écran appelle `save` avant de changer de ligne : une saisie en cours ne
  // doit pas disparaître parce qu'on a cliqué ailleurs.
  //
  // ⚠️ SANS TABLEAU DE DÉPENDANCES, VOLONTAIREMENT : `save` ferme sur `label`,
  // `content`, `instruction` et `mode`, qui changent à chaque frappe. Republier
  // à chaque rendu est la seule façon que l'écran appelle la version qui voit ce
  // qui est affiché — figer la publication (une fois par montage, ou une liste
  // de dépendances incomplète) fait réenregistrer un état périmé, c'est-à-dire
  // perdre la saisie en silence.
  useImperativeHandle(ref, () => ({ save }));

  async function onDelete() {
    if (!brick) return;
    setBusy(true);
    try {
      await remove({ id: brick._id });
      toast.success(tr("briqueSupprimee"));
      onDeleted();
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    } finally {
      setBusy(false);
    }
  }

  if (!brick && !creating) {
    return (
      <article className="card">
        <div className="jv-scripts-empty">
          <PencilLineIcon />
          {tr("choisisUneBriqueDansLa")}
        </div>
      </article>
    );
  }

  return (
    <div
      className="contents"
      onKeyDown={(e) => {
        // Enregistrer au clavier (Cmd/Ctrl + S) — gardé, sans l'afficher.
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          if (dirty) void save();
        }
      }}
    >
      <article className="card">
        <div className="ch">
          <h2 className="cti">
            {creating ? tr("nouvelleBrique") : tr("modifier")} — {tKind(KIND_LABEL_KEYS[kind])}
          </h2>
          {dirty && (
            <div className="ca">
              <span className="tg a" data-testid="brick-dirty">
                {tr("modificationsNonEnregistrees")}
              </span>
            </div>
          )}
        </div>

        <div className="jv-scripts-form">
          {/* HOOK LIBRE — la brique devient une direction : la créatrice
              tourne sa propre formulation, les vues restent comptées ici. */}
          {isHook && (
            <div className="jv-scripts-sub jv-scripts-sw">
              <div>
                <Label htmlFor="brick-libre" className="text-[14.5px]">
                  {tr("hookLibre")}
                </Label>
                <InfoHint text={tr("hookLibreAide")} />
              </div>
              <Switch
                id="brick-libre"
                checked={libre}
                onCheckedChange={(v) => touch(setLibre)(v === true)}
              />
            </div>
          )}

          <div className="jv-scripts-f">
            <div className="jv-scripts-fl">
              <Label htmlFor="brick-content">
                {isHook && libre ? tr("exemplePrincipal") : tr("texte")}{" "}
                <span className="font-normal text-[var(--jv-tx3)]">
                  {kind === "notif"
                    ? tr("afficheALEcran")
                    : isHook && libre
                      ? tr("montreEnPremier")
                      : tr("partDansLeScript")}
                </span>
              </Label>
              {kind !== "notif" && (
                <InfoHint text={tr("variablesAide", { liste: VARIABLES.map((x) => `{${x}}`).join(", ") })} />
              )}
            </div>
            <Textarea
              id="brick-content"
              value={content}
              onChange={(e) => touch(setContent)(e.target.value)}
              rows={isHook && libre ? 2 : 6}
            />
            {kind !== "notif" && enDur(content).length > 0 && (
              <p className="w" data-testid="brick-editor-en-dur">
                {tr("enDurAvertissement", { texte: enDur(content).join(", ") })}
              </p>
            )}
          </div>

          {isHook && libre && (
            <>
              <div className="jv-scripts-f">
                <Label htmlFor="brick-direction">
                  {tr("direction")}{" "}
                  <span className="font-normal text-[var(--jv-tx3)]">
                    {tr("lIdeeAGarder")}
                  </span>
                </Label>
                <Textarea
                  id="brick-direction"
                  value={direction}
                  onChange={(e) => touch(setDirection)(e.target.value)}
                  rows={2}
                  placeholder={tr("exDirection")}
                />
              </div>
              <div className="jv-scripts-f">
                <Label htmlFor="brick-autres-exemples">
                  {tr("autresExemples")}{" "}
                  <span className="font-normal text-[var(--jv-tx3)]">
                    {tr("unParLigneAuPlus", { max: MAX_AUTRES_EXEMPLES })}
                  </span>
                </Label>
                <Textarea
                  id="brick-autres-exemples"
                  value={autresExemples}
                  onChange={(e) => touch(setAutresExemples)(e.target.value)}
                  rows={3}
                />
              </div>
            </>
          )}

          {/* CONSIGNE — texte libre OPTIONNEL, lu par la créatrice sous ce bloc
              dans sa fiche. Ce n'est PAS du script : rien n'en part dans la
              vidéo ni dans la description. */}
          <div className="jv-scripts-f ins">
            <div className="jv-scripts-fl">
              <Label htmlFor="brick-instruction">
                {tr("instruction")}{" "}
                <span className="font-normal text-[var(--jv-tx3)]">
                  {tr("optionnelleLueParLaCreatrice")}
                </span>
              </Label>
              <InfoHint text={tr("afficheeSousCeBlocDans")} />
            </div>
            <Textarea
              id="brick-instruction"
              value={instruction}
              onChange={(e) => touch(setInstruction)(e.target.value)}
              rows={2}
              placeholder={tr("exLElementPrecisQui")}
            />
          </div>

          <div className="jv-scripts-f2">
            <div className="jv-scripts-f">
              <Label htmlFor="brick-label">{tr("nomCourtInterne")}</Label>
              <Input
                id="brick-label"
                value={label}
                onChange={(e) => touch(setLabel)(e.target.value)}
                placeholder={tr("exFlux2ScanClone")}
              />
            </div>
            {/* DEUX ZONES (réglage du projet) — mode d'usage dans la vidéo (hook/flux) : dire / afficher
                / les deux. Ce que la créatrice verra étiqueté sur ce bloc. */}
            {showMode && (
              <div className="jv-scripts-f">
                <Label htmlFor="brick-mode">{tr("dansLaVideo")}</Label>
                <Select
                  value={mode}
                  onValueChange={(v) => v && touch(setMode)(v as BrickMode)}
                >
                  <SelectTrigger id="brick-mode" className="w-full">
                    {/* Sans enfants, le déclencheur rend la valeur brute
                        (« les_deux ») au lieu du libellé (« Les deux »). */}
                    <SelectValue>
                      {tLabel(
                        BRICK_MODE_OPTIONS.find((o) => o.value === mode)
                          ?.labelKey ?? "",
                      ) || mode}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {BRICK_MODE_OPTIONS.map((o) => (
                      <SelectItem key={o.value} value={o.value}>
                        {tLabel(o.labelKey)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>

          <div className="jv-scripts-foot">
            {/* Graduer n'a de sens que pour un hook ENCORE actif du LAB : un
                hook déjà désactivé a, en principe, déjà été gradué. */}
            {brick && isLab && brick.kind === "hook" && brick.active && (
              <button
                type="button"
                className="sp jv-scripts-i mr-auto"
                onClick={() => onGraduate(brick._id)}
              >
                <GraduationCapIcon />
                {tr("graduer")}
              </button>
            )}
            {brick && (
              <button
                type="button"
                className="ib sm neg jv-scripts-i"
                onClick={onDelete}
                disabled={busy}
                aria-label={tr("supprimer")}
                title={tr("supprimer")}
              >
                <Trash2Icon />
              </button>
            )}
            <button
              type="button"
              className="wp pp"
              onClick={() => save()}
              disabled={busy || !dirty}
            >
              {busy ? (
                <Loader2Icon className="size-4 animate-spin" aria-hidden />
              ) : (
                <CheckIcon className="size-4" aria-hidden />
              )}
              {creating ? tr("ajouter") : tr("enregistrer")}
            </button>
          </div>
        </div>
      </article>

      <CreatorPreview
        kind={kind}
        bricks={bricks}
        draft={{
          content,
          instruction,
          mode,
          libre,
          direction,
          autresExemples: autresExemples.split("\n"),
        }}
      />
    </div>
  );
}

/* ─── Aperçu créatrice, permanent ───────────────────────────────────────────
 * Le volet montre le bloc en cours d'édition DANS son script : la saisie
 * courante, complétée par la première brique active de chaque autre type.
 * C'est la seule surface où l'on voit si la consigne se lit bien — l'aperçu de
 * la modale, lui, sert à inspecter un combo précis.
 */
function CreatorPreview({
  kind,
  bricks,
  draft,
}: {
  kind: BrickKind;
  bricks: Brick[];
  draft: {
    content: string;
    instruction: string;
    mode: BrickMode;
    libre: boolean;
    direction: string;
    autresExemples: string[];
  };
}) {
  const tr = useTranslations("admin.scripts.CreatorPreview");
  const tKind = useTranslations("admin.scripts.brickKind");
  // Réglage du projet, résolu serveur (convex/scriptZonesSetting) — la même
  // décision que la fiche créatrice.
  const zones = useProject().project.scriptZonesEnabled;

  const empty = (
    <article className="card">
      <div className="jv-scripts-empty !py-8 !text-[14px]">
        <EyeIcon />
        {tr("lApercuSAfficheDes")}
      </div>
    </article>
  );

  // NOTIF — hors script : la créatrice la voit dans sa propre carte, c'est
  // donc CETTE carte qu'on prévisualise (même composant que la fiche).
  if (kind === "notif") {
    return draft.content.trim() ? (
      <article className="card" data-testid="editor-preview">
        <div className="ch">
          <h2 className="cti">{tr("ceQueVerraLaCreatrice")}</h2>
        </div>
        <ScriptNotifCard
          text={draft.content.trim()}
          instruction={draft.instruction.trim() || null}
        />
      </article>
    ) : (
      <div data-testid="editor-preview">{empty}</div>
    );
  }

  /** Texte + consigne d'un slot : la SAISIE EN COURS pour le slot édité, la
   *  première brique active sinon. Taper met l'aperçu à jour, sans enregistrer. */
  function slot(k: ScriptKind): {
    content: string;
    instruction: string;
    mode: BrickMode;
  } | null {
    if (k === kind) {
      return {
        content: draft.content,
        instruction: draft.instruction,
        mode: draft.mode,
      };
    }
    const b = bricks.find((x) => x.kind === k && x.active);
    if (!b) return null;
    return {
      content: b.content,
      instruction: b.instruction ?? "",
      mode: resolveBrickMode(b.mode),
    };
  }

  const hook = slot("hook");
  const flux = slot("flux");
  const cta = slot("cta");
  // Le hook de l'aperçu, mode LIBRE compris : la saisie en cours si c'est lui
  // qu'on édite, la première brique hook active sinon — comme son texte.
  const hookBrick: BriqueHook | null =
    kind === "hook"
      ? { kind: "hook", ...draft }
      : (bricks.find((x) => x.kind === "hook" && x.active) ?? null);
  if (
    !hook ||
    !flux ||
    !cta ||
    [hook, flux, cta].some((b) => b.content.trim().length === 0)
  ) {
    return empty;
  }

  const instructions = (
    [
      ["hook", hook],
      ["flux", flux],
      ["cta", cta],
    ] as const
  ).flatMap(([s, b]) => {
    const text = b.instruction.trim();
    return text ? [{ slot: s, text }] : [];
  });

  return (
    <article className="card" data-testid="editor-preview">
      <div className="ch">
        <h2 className="cti">{tr("ceQueVerraLaCreatrice")}</h2>
        <span className="gp !mt-0">
          {tr("enCoursDEdition", { value: tKind(KIND_LABEL_KEYS[kind]).toLowerCase() })}
        </span>
      </div>
      {zones ? (
        <ScriptDestinationZones
          videoBlocks={[
            { text: hook.content.trim(), mode: hook.mode },
            { text: flux.content.trim(), mode: flux.mode },
          ]}
          descriptionScript={cta.content.trim()}
          instructions={instructions}
          hookLibre={hookLibreOf(hookBrick)}
          variant="sheet"
        />
      ) : (
        <div className="jv-scripts-prev space-y-3">
          <SingleCardPreview
            input={{
              hook: hook.content,
              flux: flux.content,
              cta: cta.content,
            }}
            hookBrick={hookBrick}
          />
          <ScriptInstructionList items={instructions} />
        </div>
      )}
    </article>
  );
}

/**
 * CARTE UNIQUE des aperçus admin. Hook ordinaire : le script avec ses titres de
 * section (on veut voir la structure). Hook LIBRE : exactement la fiche
 * créatrice — bloc de direction puis la suite —, car un titre « Hook » posé
 * au-dessus d'une phrase qu'elle ne dira pas induirait en erreur.
 */
function SingleCardPreview({
  input,
  hookBrick,
}: {
  input: AssembleInput;
  hookBrick: BriqueHook | null;
}) {
  const naturel = assembleScript(input, { labels: false });
  const libre = hookLibreDuTexte(hookBrick, naturel);
  return libre ? (
    <ScriptText text={naturel} hookLibre={libre} />
  ) : (
    <SimpleMarkdown content={assembleScript(input)} />
  );
}

/* ─── Actions en lot ──────────────────────────────────────────────────────── */

function BulkBar({
  ids,
  onDone,
  kindLabel,
}: {
  ids: Id<"scriptBricks">[];
  onDone: () => void;
  kindLabel: string;
}) {
  const showError = useConvexError();
  const tr = useTranslations("admin.scripts.BulkBar");
  const setActive = useProjectMutation(api.scripts.setBricksActive);
  const setInstruction = useProjectMutation(api.scripts.setBricksInstruction);
  const removeMany = useProjectMutation(api.scripts.deleteBricks);
  const [busy, setBusy] = useState(false);
  const [instrOpen, setInstrOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [text, setText] = useState("");

  async function run(fn: () => Promise<unknown>, done: string) {
    setBusy(true);
    try {
      await fn();
      toast.success(done);
      onDone();
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="jv-scripts-bulk" data-testid="bulk-bar">
      <span>
        <b className="font-semibold">{ids.length}</b>{" "}{tr("selectionne", { kindLabel: kindLabel, count: ids.length })}
      </span>
      <div>
        <button
          type="button"
          className="sp jv-scripts-i"
          disabled={busy}
          onClick={() =>
            run(
              () => setActive({ ids, active: true }),
              `${ids.length} brique${ids.length > 1 ? tr("sActivees") : ` ${tr("activee")}`}`,
            )
          }
        >
          {tr("activer")}
        </button>
        <button
          type="button"
          className="sp jv-scripts-i"
          disabled={busy}
          onClick={() =>
            run(
              () => setActive({ ids, active: false }),
              `${ids.length} brique${ids.length > 1 ? tr("sDesactivees") : ` ${tr("desactivee")}`}`,
            )
          }
        >
          {tr("desactiver")}
        </button>
        <button
          type="button"
          className="sp jv-scripts-i"
          disabled={busy}
          onClick={() => {
            setText("");
            setInstrOpen(true);
          }}
        >
          {tr("consigne")}
        </button>
        <button
          type="button"
          className="sp neg jv-scripts-i"
          disabled={busy}
          onClick={() => setConfirmOpen(true)}
        >
          <Trash2Icon />
          {tr("supprimer")}
        </button>
      </div>

      <Dialog open={instrOpen} onOpenChange={setInstrOpen}>
        <DialogContent className="jv jv-scripts-dlg">
          <DialogHeader>
            <DialogTitle>
              {tr("consignePourBrique", { count: ids.length })}
            </DialogTitle>
            <DialogDescription>
              {tr("laMemeConsigneEstPosee")}
            </DialogDescription>
          </DialogHeader>
          <div className="jv-scripts-f ins">
            <Textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={3}
              aria-label={tr("consigne2")}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setInstrOpen(false)}>
              {tr("annuler")}
            </Button>
            <Button
              disabled={busy}
              onClick={async () => {
                await run(
                  () => setInstruction({ ids, instruction: text }),
                  text.trim() ? tr("consignePosee") : tr("consigneRetiree"),
                );
                setInstrOpen(false);
              }}
            >
              {tr("appliquer")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="jv jv-scripts-dlg">
          <DialogHeader>
            <DialogTitle>
              {tr("supprimerBrique", { count: ids.length })}
            </DialogTitle>
            <DialogDescription>
              {tr("irreversibleLesScriptsDejaAssignes")}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmOpen(false)}>
              {tr("annuler")}
            </Button>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={async () => {
                await run(
                  () => removeMany({ ids }),
                  `${ids.length} brique${ids.length > 1 ? tr("sSupprimees") : ` ${tr("supprimee")}`}`,
                );
                setConfirmOpen(false);
              }}
            >
              {tr("supprimer")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/* ─── Dialogues conservés ─────────────────────────────────────────────────── */

function ImportHooksDialog({
  open,
  onOpenChange,
  campaignId,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  campaignId: Id<"scriptCampaigns">;
}) {
  const showError = useConvexError();
  const tr = useTranslations("admin.scripts.ImportHooksDialog");
  const hooks = useProjectQuery(api.hooks.listHooks, open ? {} : "skip");
  const importHooks = useProjectMutation(api.scripts.importHooks);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  const [lastOpen, setLastOpen] = useState(false);
  if (open !== lastOpen) {
    setLastOpen(open);
    if (open) setSelected(new Set());
  }

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function onImport() {
    if (selected.size === 0) {
      toast.error(tr("selectionneAuMoinsUnHook"));
      return;
    }
    setBusy(true);
    try {
      const r = await importHooks({
        campaignId,
        hookIds: [...selected] as Id<"hooks">[],
      });
      toast.success(
        tr("hookImporte", { imported: r.imported }),
      );
      onOpenChange(false);
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="jv jv-scripts-dlg max-h-[80vh] overflow-hidden">
        <DialogHeader>
          <DialogTitle>{tr("importerDesHooks")}</DialogTitle>
          <DialogDescription>
            {tr("lesHooksSelectionnesSontCopies")}
          </DialogDescription>
        </DialogHeader>
        <div className="-mx-2 flex max-h-[50vh] flex-col gap-1 overflow-y-auto px-2">
          {hooks === undefined ? (
            <Skeleton className="h-40 w-full rounded-[18px]" />
          ) : hooks.length === 0 ? (
            <p className="jv-scripts-empty !py-8">
              {tr("laBibliothequeDeHooksEst")}
            </p>
          ) : (
            hooks.map((h) => (
              <button
                key={h._id}
                type="button"
                onClick={() => toggle(h._id)}
                aria-pressed={selected.has(h._id)}
                className={cn("jv-scripts-pick", selected.has(h._id) && "on")}
              >
                <span className="jv-scripts-box" aria-hidden>
                  {selected.has(h._id) && "✓"}
                </span>
                <span className="min-w-0 flex-1">{h.text}</span>
              </button>
            ))
          )}
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={busy}
          >
            {tr("annuler")}
          </Button>
          <Button onClick={onImport} disabled={busy || selected.size === 0}>
            {busy && <Loader2Icon className="mr-2 size-4 animate-spin" />}
            {tr("importer", { size: selected.size })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PreviewDialog({
  open,
  onOpenChange,
  campaign,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  campaign: CampaignDetail;
}) {
  const tr = useTranslations("admin.scripts.PreviewDialog");
  const tKind = useTranslations("admin.scripts.brickKind");
  // Choix d'une brique active par kind (défaut : la première active).
  const activeByKind = (kind: ScriptKind) =>
    campaign.bricks.filter((b) => b.kind === kind && b.active);

  const [picks, setPicks] = useState<Record<ScriptKind, string | null>>({
    hook: null,
    flux: null,
    cta: null,
  });

  // DEUX ZONES (réglage du projet) — l'aperçu montre les deux zones (ce que verra la
  // créatrice) ; réglage éteint, rendu classique (script enchaîné, titres visibles).
  // Réglage du projet, résolu serveur (convex/scriptZonesSetting) — la même
  // décision que la fiche créatrice.
  const zones = useProject().project.scriptZonesEnabled;

  function resolve(kind: ScriptKind): Brick | null {
    const actives = activeByKind(kind);
    if (actives.length === 0) return null;
    const picked = picks[kind]
      ? actives.find((b) => b._id === picks[kind])
      : null;
    return picked ?? actives[0];
  }

  const hook = resolve("hook");
  const flux = resolve("flux");
  const cta = resolve("cta");
  const ready = hook && flux && cta;

  // Les CONSIGNES des trois briques choisies, dans l'ordre de montage — même
  // rendu que côté créatrice (encart ambre sous le bloc), pour que l'aperçu
  // continue de tenir sa promesse : « ce que verra la créatrice ».
  const previewInstructions = (
    [
      ["hook", hook],
      ["flux", flux],
      ["cta", cta],
    ] as const
  ).flatMap(([slot, b]) => {
    const text = b?.instruction?.trim();
    return text ? [{ slot, text }] : [];
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="jv jv-scripts-dlg max-h-[85vh] overflow-hidden sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{tr("apercuDUnScriptMonte")}</DialogTitle>
          <DialogDescription>
            {zones
              ? tr("ceQueVerraLaCreatrice")
              : tr("leRenduFinalDUne")}
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {SCRIPT_KINDS.map((kind) => {
            const actives = activeByKind(kind);
            const cur = resolve(kind);
            return (
              <div key={kind} className="jv-scripts-f">
                <Label className="jv-scripts-cap block truncate">
                  {tKind(KIND_LABEL_KEYS[kind])}
                </Label>
                <Select
                  value={cur?._id ?? ""}
                  onValueChange={(v) =>
                    v && setPicks((p) => ({ ...p, [kind]: v }))
                  }
                >
                  <SelectTrigger className="w-full min-w-0">
                    <SelectValue>
                      <span className="block truncate">
                        {cur?.label ?? "—"}
                      </span>
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {actives.map((b) => (
                      <SelectItem key={b._id} value={b._id}>
                        {b.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            );
          })}
        </div>

        <div
          className="jv-scripts-prev max-h-[45vh] overflow-y-auto"
          data-testid="preview-output"
        >
          {ready ? (
            zones ? (
              <ScriptDestinationZones
                videoBlocks={[
                  {
                    text: hook.content.trim(),
                    mode: resolveBrickMode(hook.mode),
                  },
                  {
                    text: flux.content.trim(),
                    mode: resolveBrickMode(flux.mode),
                  },
                ]}
                descriptionScript={cta.content.trim()}
                instructions={previewInstructions}
                hookLibre={hookLibreOf(hook)}
                variant="sheet"
              />
            ) : (
              <div className="space-y-3">
                <SingleCardPreview
                  input={{
                    hook: hook.content,
                    flux: flux.content,
                    cta: cta.content,
                  }}
                  hookBrick={hook}
                />
                <ScriptInstructionList items={previewInstructions} />
              </div>
            )
          ) : (
            <p className="text-[14px] text-[var(--jv-tx2)]">
              {tr("activeAuMoinsUneBrique")}
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
