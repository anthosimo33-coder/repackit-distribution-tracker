"use client";

import type { Id } from "@/convex/_generated/dataModel";
import {
  collectAvailabilityLabel,
  showsMetric,
  type CollectAvailability,
} from "@/convex/collectAvailability";
import { PlatformBadge } from "@/components/VerdictBadge";
import { PostWarmupBadge } from "@/components/PostWarmupBadge";
import { formatNumber, formatPercent, formatDate } from "@/lib/format";
import type { FormatKey } from "@/lib/format-config";
import { engagementRate } from "@/lib/tracker-data";
import type {
  QuadrantQualification,
  QuadrantSnapshot,
} from "@/convex/quadrant";
import {
  ArrowDownIcon,
  ArrowUpDownIcon,
  ArrowUpIcon,
  ExternalLinkIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useFormatLabels } from "@/lib/use-format-labels";
import type { Plateforme } from "@/convex/platforms";

/**
 * Table PRÉSENTATIONNELLE des posts publiés (vues/likes/comments/engagement +
 * lien). Extraite de TrackerDataView pour être partagée : le tracker dashboard
 * l'utilise sur ses posts en latest ; le drill-down analytics scripts l'utilise
 * sur les posts d'une variable à la fenêtre J+X. Composant pur (posts + tri
 * fournis par le parent) — l'engagement est dérivé au rendu via engagementRate.
 */
export type TrackerPost = {
  _id: Id<"publications">;
  carouselId: string;
  label: string;
  plateforme: Plateforme;
  mediaType: FormatKey;
  compte: string;
  creatorId: Id<"creators"> | null;
  creatorName: string | null;
  formatId: Id<"formats"> | null;
  formatName: string | null;
  /** Campagne d'origine (nom INTERNE — écran admin). Optionnels : seul
   *  listTrackerPosts les renseigne ; les autres producteurs de TrackerPost
   *  (drill-down scripts) ne les fournissent pas. */
  campaignId?: string | null;
  campaignName?: string | null;
  datePubli: number;
  postUrl: string | null;
  vues: number;
  likes: number;
  comments: number;
  /** Flag warmup (PR #119) — post exclu de la paie. Optionnel : seul le
   *  producteur listTrackerPosts (dashboard) le renseigne ; le drill-down
   *  scripts (postsForBrick) l'omet → pas de pastille là-bas. */
  isWarmup?: boolean;
  /** Saves du dernier relevé. `null` = NON COLLECTÉ (jamais « 0 save ») :
   *  Instagram/YouTube n'exposent pas la métrique et les posts antérieurs à sa
   *  collecte n'en portent pas. Même optionalité que la campagne : seul
   *  listTrackerPosts la renseigne. */
  saves?: number | null;
  /** Pourquoi les saves manquent, quand elles manquent (cf savesAvailability). */
  savesAvailability?: "measured" | "collecting" | "unavailable";
  /**
   * STATUT DE COLLECTE des vues/likes/commentaires (cf collectAvailability).
   *
   * Absent = producteur qui ne le renseigne pas (drill-down scripts) : on
   * retombe alors sur l'ancien comportement, les chiffres s'affichent tels
   * quels. Seul `listTrackerPosts` le fournit.
   */
  collect?: {
    availability: CollectAvailability;
    reason: string | null;
    failureStreak: number;
    /** Compteur masqué sous ce seuil (Snapchat : 1 000) ; null sinon. */
    maskedBelow?: number | null;
  };
  /** Qualification éditoriale TRI-ÉTAT (warmup / promo / jamais qualifié).
   *  Distincte d'`isWarmup` ci-dessus, qui est un booléen et confond donc
   *  « promo » et « non qualifié ». Seul listTrackerPosts la renseigne. */
  qualification?: QuadrantQualification;
  /** Classement « Vues × Intent » écrit par le relevé nocturne. `null`/absent =
   *  jamais recalculé — c'est une ignorance, pas un post sous les seuils. */
  quadrant?: QuadrantSnapshot | null;
};


/**
 * Affiche un chiffre, ou un TIRET quand il n'y a pas de mesure derrière.
 *
 * C'est le point unique où l'écran refuse de peindre « 0 » sur une ignorance.
 * Sept publications Snytch cumulant 78 476 vues réelles se sont affichées
 * « 0 vue » pendant des semaines faute de cette distinction. Le motif exact
 * (« visible par son autrice uniquement », « HTTP 429 »…) est porté par
 * l'attribut `title`, donc au survol, sans alourdir le tableau.
 *
 * Sans `collect` (producteurs qui ne le renseignent pas), le comportement est
 * EXACTEMENT l'ancien : on affiche l'enfant.
 *
 * Compteur MASQUÉ (Snapchat sous 1 000) : la cellule des VUES dit « < 1 000 » —
 * c'est tout ce qu'on sait, et c'est plus qu'un tiret. Les autres cellules
 * (likes, commentaires, engagement) gardent le tiret : rien n'a été relevé.
 */
function Mesure({
  post,
  vues = false,
  children,
}: {
  post: TrackerPost;
  /** Cellule des vues : la seule où un compteur masqué a quelque chose à dire. */
  vues?: boolean;
  children: React.ReactNode;
}) {
  const tr = useTranslations("admin.common.Mesure");
  const loc = useIntlLocale();
  const c = post.collect;
  if (c === undefined || showsMetric(c.availability)) return <>{children}</>;
  const below =
    c.availability === "masked" && c.maskedBelow != null
      ? formatNumber(c.maskedBelow, loc)
      : undefined;
  const label = collectAvailabilityLabel(
    c.availability,
    c.reason ?? undefined,
    {
      pending: tr("pending"),
      failed: tr("failed"),
      failedWithReason: (reason) => tr("failedWithReason", { reason }),
      masked: (n) => tr("masked", { below: n }),
    },
    below,
  );
  return (
    <span className="text-muted-foreground admin:text-[color:var(--jv-tx3)]" title={label ?? undefined}>
      {vues && below !== undefined ? tr("maskedCell", { below }) : "—"}
    </span>
  );
}

/** Portée des en-têtes de colonne (attribut technique, pas du texte). */
const COL = "col";

export type SortKey = "vues" | "date" | "likes" | "engagement";
export type SortDir = "asc" | "desc";

function sortValue(p: TrackerPost, key: SortKey): number | null {
  switch (key) {
    case "vues":
      return p.vues;
    case "date":
      return p.datePubli;
    case "likes":
      return p.likes;
    case "engagement":
      return engagementRate(p.likes, p.comments, p.vues);
  }
}

/**
 * Tri stable partagé (tracker + drill-down). Nulls (engagement sans vues)
 * TOUJOURS en fin ; tiebreak = plus récent d'abord. Ne mute pas l'entrée.
 */
export function sortTrackerPosts(
  posts: readonly TrackerPost[],
  sortKey: SortKey,
  sortDir: SortDir,
): TrackerPost[] {
  const list = [...posts];
  list.sort((a, b) => {
    const va = sortValue(a, sortKey);
    const vb = sortValue(b, sortKey);
    let cmp: number;
    if (va === null && vb === null) cmp = 0;
    else if (va === null) cmp = 1;
    else if (vb === null) cmp = -1;
    else cmp = va - vb;
    const directional = sortDir === "asc" ? cmp : -cmp;
    if (directional !== 0) return directional;
    return b.datePubli - a.datePubli; // tiebreak: plus récent d'abord
  });
  return list;
}

export function PostsList({
  posts,
  sortKey,
  sortDir,
  onToggleSort,
  onRowClick,
}: {
  posts: TrackerPost[];
  sortKey: SortKey;
  sortDir: SortDir;
  onToggleSort: (k: SortKey) => void;
  /** Optionnel — rend chaque ligne cliquable (ouvre le détail du post).
   *  Fourni par le dashboard tracker pour atteindre le toggle warmup ;
   *  omis par le drill-down analytics scripts (lignes non cliquables). */
  onRowClick?: (id: Id<"publications">) => void;
}) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.common.PostsList");
  const fmt = useFormatLabels();
  return (
    <div className="tw">
      <table className="tb">
        <thead>
          <tr>
            <SortableHead
              active={sortKey === "date"}
              dir={sortDir}
              onClick={() => onToggleSort("date")}
            >
              {tr("post")}
            </SortableHead>
            <SortableHead
              active={sortKey === "vues"}
              dir={sortDir}
              onClick={() => onToggleSort("vues")}
              className="nu"
            >
              {tr("vues")}
            </SortableHead>
            <SortableHead
              active={sortKey === "likes"}
              dir={sortDir}
              onClick={() => onToggleSort("likes")}
              className="nu"
            >
              {tr("likes")}
            </SortableHead>
            <th scope={COL} className="nu">{tr("comm")}</th>
            <SortableHead
              active={sortKey === "engagement"}
              dir={sortDir}
              onClick={() => onToggleSort("engagement")}
              className="nu"
            >
              {tr("engagement")}
            </SortableHead>
            <th scope={COL} className="nu">{tr("lien")}</th>
          </tr>
        </thead>
        <tbody>
          {posts.map((p) => {
            const eng = engagementRate(p.likes, p.comments, p.vues);
            const clickable = onRowClick !== undefined;
            return (
              <tr
                key={p._id}
                className={clickable ? "jv-dashboard-click" : undefined}
                onClick={clickable ? () => onRowClick(p._id) : undefined}
              >
                <td>
                  <div className="jv-dashboard-tp">
                    <div className="t">
                      <span title={p.label}>
                        {p.label || <span className="it">{tr("sansTitre")}</span>}
                      </span>
                      {p.isWarmup === true && (
                        <PostWarmupBadge className="shrink-0" />
                      )}
                    </div>
                    <div className="m">
                      <PlatformBadge plateforme={p.plateforme} />
                      <span>{p.creatorName ?? tr("sansCreateur")}</span>
                      <span aria-hidden>·</span>
                      <span>
                        {p.formatName ?? fmt.singular(p.mediaType)}
                      </span>
                      <span aria-hidden>·</span>
                      <span className="whitespace-nowrap">
                        {formatDate(p.datePubli, loc)}
                      </span>
                    </div>
                  </div>
                </td>
                <td className="nu tabular-nums">
                  <Mesure post={p} vues>
                    {formatNumber(p.vues, loc)}
                  </Mesure>
                </td>
                <td className="nu tabular-nums">
                  <Mesure post={p}>{formatNumber(p.likes, loc)}</Mesure>
                </td>
                <td className="nu tabular-nums">
                  <Mesure post={p}>{formatNumber(p.comments, loc)}</Mesure>
                </td>
                <td className="nu tabular-nums">
                  <Mesure post={p}>{formatPercent(eng, 2, loc)}</Mesure>
                </td>
                <td className="nu">
                  {p.postUrl ? (
                    <a
                      href={p.postUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      // Le lien externe ne doit pas déclencher l'ouverture du
                      // détail quand la ligne est cliquable (dashboard).
                      onClick={(e) => e.stopPropagation()}
                      className="jv-dashboard-ext"
                      aria-label={tr("ouvrirLePostSur", { carouselId: p.carouselId, plateforme: p.plateforme })}
                      title={tr("ouvrirLePost")}
                    >
                      <ExternalLinkIcon />
                    </a>
                  ) : (
                    <span className="dim2">—</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function SortableHead({
  children,
  active,
  dir,
  onClick,
  className,
}: {
  children: React.ReactNode;
  active: boolean;
  dir: SortDir;
  onClick: () => void;
  className?: string;
}) {
  return (
    <th
      scope={COL}
      className={[className, active ? "on" : undefined].filter(Boolean).join(" ") || undefined}
      aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : undefined}
    >
      <button type="button" onClick={onClick} className="so">
        {children}
        {active ? (
          dir === "asc" ? (
            <ArrowUpIcon className="i" />
          ) : (
            <ArrowDownIcon className="i" />
          )
        ) : (
          <ArrowUpDownIcon className="i opacity-50" />
        )}
      </button>
    </th>
  );
}
