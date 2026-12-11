"use client";

import { useMemo, useState } from "react";
import type { FunctionReturnType } from "convex/server";
import {
  BanIcon,
  BellIcon,
  CircleCheckIcon,
  ClockIcon,
  CalendarIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClapperboardIcon,
  ClipboardListIcon,
  FileTextIcon,
  ImagesIcon,
  Loader2Icon,
  LockIcon,
  MoreHorizontalIcon,
  PanelRightOpenIcon,
  PencilIcon,
  RotateCcwIcon,
  Trash2Icon,
  TriangleAlertIcon,
  TypeIcon,
} from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { CreatorAvatarDe } from "@/components/creators/VisageAv";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { countryFlag } from "@/lib/countries";
import { canCancelAssignment, canDeleteAssignment } from "@/lib/assignment-delete";
import { canEditScriptCombo } from "@/lib/script-combo-edit";
import { useLabel } from "@/lib/use-label";
import {
  ASSIGNMENT_STATUS,
  assignmentUrgency,
  type AssignmentStatus,
} from "@/lib/assignment-status";
import { cn } from "@/lib/utils";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";

type AssignmentRow =
  FunctionReturnType<typeof api.assignments.listAssignmentsPilotage>[number];

const formatDay = (ts: number, locale: string) =>
  new Date(ts).toLocaleDateString(locale, { day: "2-digit", month: "2-digit" });

/**
 * Au-delà de ce nombre de livrables, les groupes s'ouvrent FERMÉS. En dessous,
 * tout est déplié — ouvrir trois accordéons pour voir neuf lignes serait une
 * cérémonie sans objet. Sur Snytch (478 livrables), le premier écran passe ainsi
 * de « une carte et demie » à la liste complète des créatrices.
 */
const COLLAPSE_ABOVE = 60;

/** Lignes affichées par groupe avant le bouton « voir les N restantes ». */
const PAGE_SIZE = 25;

/**
 * Les gestes d'une ligne, injectés par la page (qui tient les modales). La page
 * les garde STABLES d'un rendu à l'autre : les lignes mémoïsées du tableau
 * desktop en dépendent.
 */
export type AssignmentRowGestures = {
  onDetail: (id: Id<"assignments">) => void;
  onScript: (id: Id<"assignments">) => void;
  onEditCombo: (id: Id<"assignments">) => void;
  onEditText: (id: Id<"assignments">) => void;
  onModelVideos: (id: Id<"assignments">) => void;
  onAssets: (id: Id<"assignments">) => void;
  onOverlay: (id: Id<"assignments">) => void;
  onInstructions: (id: Id<"assignments">) => void;
  onPostDate: (id: Id<"assignments">) => void;
  onNudge: (id: Id<"assignments">, creatorName: string) => void;
  /** Ouvre la confirmation d'abandon (la ligne reste, statut « Abandonné »). */
  onCancel: (id: Id<"assignments">) => void;
  /** Remet une abandonnée dans son statut d'avant l'abandon. */
  onRestore: (id: Id<"assignments">) => void;
  onDelete: (id: Id<"assignments">) => void;
};

/** Les gestes + la relance en cours — ce que reçoit la liste mobile. */
export type AssignmentRowActions = AssignmentRowGestures & {
  nudgingId: Id<"assignments"> | null;
};

/**
 * Vue LISTE sur téléphone : des cartes GROUPÉES PAR CRÉATRICE, à la place du
 * tableau.
 *
 * Deux problèmes distincts, deux réponses :
 *
 *  1. Le tableau desktop ne rentre pas sous 768 px. Son `overflow-x-auto` le
 *     sauvait techniquement en laissant à l'écran les deux premières colonnes,
 *     pendant que l'échéance, le statut et TOUTES les actions vivaient hors
 *     champ — atteignables par un défilement horizontal qu'aucune affordance
 *     n'annonce. D'où la carte : ce qui décide (retard, statut, échéance) se lit
 *     sans geste, les gestes rares partent dans un menu.
 *
 *  2. Une carte lisible ne suffit pas à 478 exemplaires. À ~215 px pièce,
 *     c'était 100 000 px de défilement sans repère, et aucun moyen de retrouver
 *     UNE ligne. La carte est donc redescendue à deux lignes (~90 px), les
 *     cartes sont groupées par créatrice sous un en-tête COLLANT qui annonce
 *     l'effectif et les retards, chaque groupe s'ouvre et se ferme, et le
 *     champ de recherche de la barre d'outils (lib/assignment-search) filtre
 *     l'ensemble.
 *
 * L'ordre entrant est déjà contigu par créatrice (la page groupe puis entrelace
 * les formats, cf lib/assignment-order) : le regroupement ci-dessous ne
 * RÉORDONNE rien, il ne fait que poser les frontières là où elles sont déjà.
 */
export function AssignmentMobileList({
  rows,
  now,
  actions,
  /** Vrai quand une recherche est active : les groupes s'ouvrent tous. */
  expanded = false,
}: {
  rows: AssignmentRow[];
  now: number;
  actions: AssignmentRowActions;
  expanded?: boolean;
}) {
  const tr = useTranslations("admin.assignments.AssignmentMobileList");
  const groups = useMemo(() => {
    const out: { creatorId: string; creatorName: string; rows: AssignmentRow[] }[] =
      [];
    for (const a of rows) {
      const last = out[out.length - 1];
      if (last && last.creatorId === a.creatorId) last.rows.push(a);
      else
        out.push({
          creatorId: a.creatorId,
          creatorName: a.creatorName,
          rows: [a],
        });
    }
    return out;
  }, [rows]);

  // Ouverture PAR EXCEPTION : on mémorise ce que l'utilisateur a basculé, pas
  // l'état de chaque groupe. Le défaut peut donc changer (recherche active,
  // volume) sans écraser un choix explicite.
  const [toggled, setToggled] = useState<Set<string>>(new Set());
  const [shown, setShown] = useState<Map<string, number>>(new Map());

  const openByDefault = expanded || rows.length <= COLLAPSE_ABOVE;

  return (
    <div className="jv-missions-ml" data-testid="assignments-mobile-list">
      {groups.map((g) => {
        const isOpen = toggled.has(g.creatorId) ? !openByDefault : openByDefault;
        const late = g.rows.filter(
          (a) =>
            assignmentUrgency(a.dueDate, a.status as AssignmentStatus, now) ===
            "overdue",
        ).length;
        const limit = shown.get(g.creatorId) ?? PAGE_SIZE;
        const visible = g.rows.slice(0, limit);
        const rest = g.rows.length - visible.length;
        return (
          // Un groupe = une carte de la maquette ; ses livrables, des lignes
          // séparées d'un filet (`.lst`), pas des cartes dans la carte.
          <section key={g.creatorId} className="jv-missions-mg">
            <button
              type="button"
              aria-expanded={isOpen}
              onClick={() =>
                setToggled((prev) => {
                  const next = new Set(prev);
                  if (next.has(g.creatorId)) next.delete(g.creatorId);
                  else next.add(g.creatorId);
                  return next;
                })
              }
              // COLLANT, juste sous la barre d'outils (dont la hauteur est publiée
              // en variable CSS par la page) : sur un groupe de trente cartes, savoir
              // de qui on lit les livrables est ce qu'on perd en premier.
              className={cn("jv-missions-mgh", !isOpen && "rounded-[24px]")}
            >
              <CreatorAvatarDe jv creatorId={g.creatorId} name={g.creatorName} />
              <span className="n">{g.creatorName}</span>
              {late > 0 && (
                <span className="tg r">{tr("enRetard", { late: late })}</span>
              )}
              <span className="c">{g.rows.length}</span>
              {isOpen ? (
                <ChevronDownIcon className="size-4 shrink-0 text-[var(--jv-tx3)]" />
              ) : (
                <ChevronRightIcon className="size-4 shrink-0 text-[var(--jv-tx3)]" />
              )}
            </button>

            {isOpen && (
              <ul>
                {visible.map((a) => (
                  <li key={a._id}>
                    <AssignmentCard row={a} now={now} actions={actions} />
                  </li>
                ))}
                {rest > 0 && (
                  <li className="jv-missions-mmore">
                    <button
                      type="button"
                      className="ol"
                      onClick={() =>
                        setShown((prev) => {
                          const next = new Map(prev);
                          next.set(g.creatorId, limit + PAGE_SIZE);
                          return next;
                        })
                      }
                    >
                      {tr("voirLesRestantes", { rest: rest })}
                    </button>
                  </li>
                )}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}

/**
 * Une ligne = DEUX niveaux. En haut, ce qu'on lit : la mission. En dessous, ce
 * qui décide : statut, échéance (rouge si dépassée), date de post, compte ciblé.
 * Le combo, le script et les pièces jointes ne sont plus sur la ligne — ils
 * sont dans le panneau de détail, à un tap, et les répéter 478 fois coûtait
 * plus de la moitié de la hauteur de la liste.
 */
function AssignmentCard({
  row,
  now,
  actions,
}: {
  row: AssignmentRow;
  now: number;
  actions: AssignmentRowActions;
}) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.assignments.AssignmentCard");
  const status = row.status as AssignmentStatus;
  const overdue = assignmentUrgency(row.dueDate, status, now) === "overdue";
  const editable = canEditScriptCombo({ postedAt: row.postedAt });
  const hasScript = row.hasAssembledScript;
  // Relance : uniquement quand la balle est au créateur (même règle que le garde
  // serveur nudgeAssignment — `to_publish`, géré par l'équipe, en est exclu).
  const canNudge =
    overdue &&
    (status === "todo" ||
      status === "in_progress" ||
      status === "video_rejected");
  const nudging = actions.nudgingId === row._id;
  const mission =
    row.origin === "script" ? row.scriptCampaignName : row.formatName;
  const modelCount = row.modelVideos?.length ?? 0;
  const target = row.targets[0];

  return (
    // Le retard se voit au FOND de la ligne, pas seulement dans le texte : en
    // balayant la liste au pouce, c'est la marque qui survit à la vitesse.
    <div className={cn("jv-missions-mc", overdue && "late")}>
      <div className="h">
        <button
          type="button"
          onClick={() => actions.onDetail(row._id)}
          className="flex min-w-0 flex-1 flex-col gap-2 text-left"
        >
          <span className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-[15px] font-medium">
              {mission ?? "—"}
            </span>
            {row.comboImposed && (
              <span
                className="size-2 shrink-0 rounded-full bg-[var(--jv-v-tx)]"
                title={tr("combinaisonImposee")}
                aria-hidden
              />
            )}
            {modelCount > 0 && (
              <ClapperboardIcon className="size-3.5 shrink-0 text-[var(--jv-tx3)]" />
            )}
            {row.linkedFolderIds.length > 0 && (
              <ImagesIcon className="size-3.5 shrink-0 text-[var(--jv-tx3)]" />
            )}
            {row.instructions && (
              <ClipboardListIcon className="size-3.5 shrink-0 text-[var(--jv-v-tx)]" />
            )}
          </span>
          <span className="m">
            <MissionStatus status={status} />
            <span className={cn(overdue && "font-semibold text-[var(--jv-neg)]")}>
              {formatDay(row.dueDate, loc)}
              {overdue && ` ${tr("enRetard")}`}
            </span>
            {row.postDate != null && (
              <span>
                <CalendarIcon />
                {formatDay(row.postDate, loc)}
              </span>
            )}
            {target && (
              <span className="min-w-0">
                {countryFlag(target.country) && (
                  <span aria-hidden>{countryFlag(target.country)}</span>
                )}
                <span className="truncate">
                  {target.accountHandle ?? target.platform}
                </span>
                {row.targets.length > 1 && (
                  <span className="shrink-0">+{row.targets.length - 1}</span>
                )}
              </span>
            )}
          </span>
        </button>

        <div className="flex shrink-0 items-center gap-1">
          {canNudge && (
            <button
              type="button"
              className="jv-missions-gb del text-[var(--jv-neg)]"
              onClick={() => actions.onNudge(row._id, row.creatorName)}
              disabled={nudging}
              aria-label={tr("relancer")}
              data-testid={`nudge-${row._id}`}
            >
              {nudging ? (
                <Loader2Icon className="animate-spin" />
              ) : (
                <BellIcon />
              )}
            </button>
          )}

          <AssignmentRowMenu
            row={row}
            actions={actions}
            editable={editable}
            hasScript={hasScript}
          />
        </div>
      </div>
    </div>
  );
}

/**
 * Statut d'une mission dans le langage de la maquette (`.st`) : un point gris
 * pour ce qui attend, une pastille teintée pour ce qui demande un geste
 * (violet = à valider, ambre = à publier, rouge = refusé), le vert pour ce qui
 * est fait. Partagé par la liste, la carte téléphone et la fiche de détail.
 */
const STATUS_TONE: Record<
  AssignmentStatus,
  { cls: string; Icon: typeof ClockIcon | null }
> = {
  todo: { cls: "st n", Icon: null },
  in_progress: { cls: "st n jv-missions-prog", Icon: null },
  video_submitted: { cls: "st v", Icon: ClockIcon },
  video_rejected: { cls: "st r", Icon: TriangleAlertIcon },
  to_publish: { cls: "st w", Icon: ClockIcon },
  published: { cls: "st ok", Icon: CircleCheckIcon },
  paid: { cls: "st ok", Icon: CircleCheckIcon },
  cancelled: { cls: "st n jv-missions-off", Icon: BanIcon },
  submitted: { cls: "st v", Icon: ClockIcon },
  validated: { cls: "st w", Icon: ClockIcon },
  rejected: { cls: "st r", Icon: TriangleAlertIcon },
};

export function MissionStatus({
  status,
  className,
}: {
  status: AssignmentStatus;
  className?: string;
}) {
  const tLabel = useLabel();
  const tone = STATUS_TONE[status] ?? STATUS_TONE.todo;
  const st = ASSIGNMENT_STATUS[status] ?? ASSIGNMENT_STATUS.todo;
  return (
    <span className={cn(tone.cls, className)}>
      {tone.Icon ? <tone.Icon className="size-3.5 shrink-0" strokeWidth={2.2} /> : <i />}
      {tLabel(st.labelKey)}
    </span>
  );
}

/**
 * Menu des gestes ADMIN d'une ligne, PARTAGÉ par la carte mobile et la ligne du
 * tableau desktop.
 *
 * Sur téléphone (`variant="full"`) il porte TOUT, libellés compris : une icône
 * de 32 px sans texte se devine, elle ne se lit pas. Sur desktop
 * (`variant="row"`) les quatre gestes de brief (modèles, assets, overlay,
 * instructions) restent des boutons visibles dans la colonne « Brief » — les
 * répéter ici ne ferait qu'allonger le menu de doublons.
 */
export function AssignmentRowMenu({
  row,
  actions,
  editable,
  hasScript,
  variant = "full",
}: {
  row: AssignmentRow;
  actions: AssignmentRowGestures;
  editable: boolean;
  hasScript: boolean;
  variant?: "full" | "row";
}) {
  const tr = useTranslations("admin.assignments.AssignmentRowMenu");
  const deletable = canDeleteAssignment(row.status as AssignmentStatus);
  const modelCount = row.modelVideos?.length ?? 0;
  const withBriefItems = variant === "full";

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          // Le bouton rond `.ib.sm` des lignes de la maquette.
          <button type="button" className="ib sm" aria-label={tr("actions")}>
            <MoreHorizontalIcon className="size-[18px]" strokeWidth={2.6} />
          </button>
        }
      />
      <DropdownMenuContent align="end" className="jv w-60 rounded-[18px] p-1.5">
        <DropdownMenuItem onClick={() => actions.onDetail(row._id)}>
          <PanelRightOpenIcon className="size-4" />
          {tr("ouvrirLeDetail")}
        </DropdownMenuItem>
        {withBriefItems && hasScript && (
          <DropdownMenuItem onClick={() => actions.onScript(row._id)}>
            <FileTextIcon className="size-4" />
            {tr("voirLeScript")}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onClick={() => actions.onPostDate(row._id)}>
          <CalendarIcon className="size-4" />
          {tr("dateDePublication")}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {hasScript &&
          (editable ? (
            <>
              <DropdownMenuItem onClick={() => actions.onEditCombo(row._id)}>
                <PencilIcon className="size-4" />
                {tr("modifierLeCombo")}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => actions.onEditText(row._id)}>
                <TypeIcon className="size-4" />
                {tr("editerLeTexte")}
              </DropdownMenuItem>
            </>
          ) : (
            // Publié → verrouillé. On l'explicite au lieu de faire disparaître
            // les entrées : une absence muette se lit comme un bug.
            <DropdownMenuItem disabled>
              <LockIcon className="size-4" />
              {tr("scriptPublieVerrouille")}
            </DropdownMenuItem>
          ))}
        {withBriefItems && (
          <>
            <DropdownMenuItem onClick={() => actions.onModelVideos(row._id)}>
              <ClapperboardIcon className="size-4" />
              {tr("videosModeles")}{modelCount > 0 ? ` (${modelCount})` : ""}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => actions.onAssets(row._id)}>
              <ImagesIcon className="size-4" />
              {tr("dossiersDAssets")}
              {row.linkedFolderIds.length > 0 ? ` (${row.assetFolderCount})` : ""}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => actions.onOverlay(row._id)}>
              <TypeIcon className="size-4" />
              {tr("texteOverlay")}{row.overlayText ? " ·" : ""}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => actions.onInstructions(row._id)}>
              <ClipboardListIcon className="size-4" />
              {tr("instructions")}{row.instructions ? " ·" : ""}
            </DropdownMenuItem>
          </>
        )}
        <DropdownMenuSeparator />
        {/* Abandonner (l'option sûre : la ligne reste) ou Rétablir — à côté de
            Supprimer. */}
        {canCancelAssignment(row.status as AssignmentStatus) && (
          <DropdownMenuItem onClick={() => actions.onCancel(row._id)}>
            <BanIcon className="size-4" />
            {tr("abandonner")}
          </DropdownMenuItem>
        )}
        {row.status === "cancelled" && (
          <DropdownMenuItem onClick={() => actions.onRestore(row._id)}>
            <RotateCcwIcon className="size-4" />
            {tr("retablir")}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          variant="destructive"
          disabled={!deletable}
          onClick={() => deletable && actions.onDelete(row._id)}
        >
          <Trash2Icon className="size-4" />
          {deletable ? tr("supprimer") : tr("suppressionIndisponible")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
