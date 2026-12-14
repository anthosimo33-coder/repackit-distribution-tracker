"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery } from "convex/react";
import {
  useProjectQuery,
  useProjectMutation,
  useProjectQueryEnVeille,
} from "@/components/project/use-project-convex";
import { useProjectPath } from "@/components/project/ProjectProvider";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { VerdictBadge, PlatformBadge } from "@/components/VerdictBadge";
import { FilterSelect } from "@/components/filters/FilterSelect";
import { formatNumber, formatPercent } from "@/lib/format";
import {
  useSnapshotAge,
  snapshotQueryArgs,
} from "@/components/snapshot-age-selector/SnapshotAgeContext";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import { GitBranchIcon, RotateCcwIcon, SearchIcon, LibraryIcon, PlusIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";

// P10 — mécanique/niveau (outillage éditorial interne) ne sont plus exposés
// dans l'UI : ni filtres, ni regroupement, ni badges. Les champs restent en
// base sur la table hooks ; cette page ne fait que ne plus les afficher.
const LANGUES = ["FR", "EN"] as const;

type Langue = (typeof LANGUES)[number];

type HookWithUsage = FunctionReturnType<
  typeof api.hooks.listHooksWithUsage
>[number];

const ALL = "all";

function useDebounced<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(t);
  }, [value, delay]);
  return debounced;
}

/**
 * Bibliothèque Hooks (Batch B — ex /hooks renommée /biblio-hooks).
 *
 * Reprend tel quel l'ancienne page /hooks. Seul changement fonctionnel :
 * HookVariantsPopover route désormais vers /carrousels?carouselId= ou
 * /shorts?carouselId= selon le mediaType de la variante (vs /tracker?
 * carouselId=). Évite un double-redirect via /p/[carouselId].
 */
export default function BiblioHooksPage() {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.library.BiblioHooksPage");
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebounced(search, 300);
  const [langue, setLangue] = useState<string>("FR");
  const [hideUsed, setHideUsed] = useState(false);
  const [hideDraft, setHideDraft] = useState(false);

  const hooks = useProjectQueryEnVeille(api.hooks.listHooksWithUsage, {
    search: debouncedSearch || undefined,
    langue: langue === ALL ? undefined : (langue as Langue),
    hideUsed: hideUsed || undefined,
    hideDraft: hideDraft || undefined,
  });
  const totalCount = useProjectQuery(api.hooks.countHooks, {});

  const reset = () => {
    setSearch("");
    setLangue("FR");
    setHideUsed(false);
    setHideDraft(false);
  };

  return (
    <div className="main">
      <AdminPageHeader
        title={tr("bibliothequeHooks")}
        subtitle={
          hooks === undefined || totalCount === undefined
            ? tr("chargement")
            : hooks.length === totalCount
              ? tr("hooks", { count: formatNumber(totalCount, loc) })
              : tr("surHooks", { count: formatNumber(hooks.length, loc), count2: formatNumber(totalCount, loc) })
        }
      />

      <section className="card">
        <div className="jv-scripts-filters">
          <div className="flex min-w-[220px] flex-1 flex-col gap-[7px]">
            <label htmlFor="hook-search" className="jv-scripts-cap pl-1 leading-tight">
              {tr("recherche")}
            </label>
            <div className="jv-scripts-srch">
              <SearchIcon aria-hidden />
              <input
                id="hook-search"
                placeholder={tr("texteDuHook")}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
          </div>
          <FilterSelect
            label={tr("langue")}
            value={langue}
            onChange={setLangue}
            options={[...LANGUES]}
            allLabel={tr("toutes")}
            width="w-[120px]"
          />
          <label className="jv-scripts-tog">
            <Switch
              id="hide-used"
              checked={hideUsed}
              onCheckedChange={setHideUsed}
            />
            {tr("masquerPublies")}
          </label>
          <label className="jv-scripts-tog">
            <Switch
              id="hide-draft"
              checked={hideDraft}
              onCheckedChange={setHideDraft}
            />
            {tr("masquerLesAVenir")}
          </label>
          <button type="button" className="jv-scripts-hb" onClick={reset}>
            <RotateCcwIcon />
            {tr("resetFiltres")}
          </button>
        </div>

        {hooks === undefined ? (
          <LoadingSkeleton />
        ) : hooks.length === 0 ? (
          <EmptyState onReset={reset} />
        ) : (
          // P10 — regroupement par mécanique retiré : liste plate des hooks.
          <div className="jv-scripts-hooks">
            {hooks.map((h) => (
              <HookCard key={h._id} hook={h} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

/**
 * Badge condensé pour publications publiées sur 1, 2 ou 3 formats.
 * Couleurs : emerald=carousel only, red=short only, indigo=SR only,
 * slate=multi-formats. Pluriel cohérent avec l'usage des autres badges.
 */
// Refinement Shorts — biblio hooks = carrousel only (SR puis Short retirés
// du comptage). Les badges ne reflètent plus que les carrousels.
function PublishedBadge({ carousels }: { carousels: number }) {
  const tr = useTranslations("admin.library.PublishedBadge");
  return (
    <span className="tg g">{tr("utiliseFois", { carousels: carousels })}</span>
  );
}

function DraftBadge({ carousels }: { carousels: number }) {
  const tr = useTranslations("admin.library.DraftBadge");
  return (
    <span className="tg a">{tr("carrAVenir", { carousels: carousels })}</span>
  );
}

function HookCard({ hook }: { hook: HookWithUsage }) {
  const tr = useTranslations("admin.library.HookCard");
  const projectPath = useProjectPath();
  // Refinement Shorts — biblio hooks = exclusivement carrousel (SR puis
  // Short retirés du comptage). Les badges/variantes Short et SR ne sont
  // plus affichés ; un hook utilisé uniquement en Short apparaît donc
  // comme "non utilisé" ici, ce qui est le comportement voulu.
  const used = hook.publishedCarouselsCount > 0;
  const totalDraft = hook.draftCarouselsCount;

  return (
    <article className="jv-scripts-hook">
      <div>
        <p>{hook.text}</p>
        <div className="flex flex-wrap gap-1.5">
          {/* P10 — mécanique/niveau retirés ; on garde la langue + usage. */}
          <span className="tg jv-scripts-tg0">{hook.langue}</span>
          {used && (
            <PublishedBadge carousels={hook.publishedCarouselsCount} />
          )}
          {totalDraft > 0 && (
            <DraftBadge carousels={hook.draftCarouselsCount} />
          )}
          {hook.variantsCountCarousel > 0 && (
            <span className="tg v">
              {tr("varianteCarrousel", { variantsCountCarousel: hook.variantsCountCarousel })}
            </span>
          )}
        </div>
        {used && <UsageDetail hook={hook} />}
        {hook.variantsCountCarousel > 0 && (
          <HookVariantsPopover
            hookId={hook._id}
            count={hook.variantsCountCarousel}
            mediaType="carousel"
          />
        )}
      </div>
      <Link
        href={projectPath(
          `/dashboard?nouveau=open&format=carousel&hookId=${hook._id}`,
        )}
        prefetch={false}
        className="sp go jv-scripts-i shrink-0"
      >
        <PlusIcon />
        {tr("creerCarrousel")}
      </Link>
    </article>
  );
}

/**
 * Modif 5 — Popover compact listant les variantes d'un hook.
 *
 * Batch B : route directement vers /carrousels?carouselId= ou /shorts?
 * carouselId= selon mediaType (vs ancien /tracker?carouselId=). Évite le
 * double-hop par la route catch-all /p/[carouselId].
 */
function HookVariantsPopover({
  hookId,
  count,
  mediaType,
}: {
  hookId: Id<"hooks">;
  count: number;
  mediaType: "carousel" | "short" | "screenrecorder";
}) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.library.HookVariantsPopover");
  const [open, setOpen] = useState(false);
  // Cohérence biblio-hooks ↔ tracker : les verdicts des variantes suivent la
  // période d'âge globale (SnapshotAgeSelector), comme le tracker.
  const { age, customDay } = useSnapshotAge();
  const variants = useProjectQuery(
    api.hooks.getHookVariants,
    open
      ? { hookId, mediaType, ...snapshotQueryArgs({ age, customDay }) }
      : "skip",
  );
  const router = useRouter();
  const projectPath = useProjectPath();

  function go(carouselId: string) {
    setOpen(false);
    const route =
      mediaType === "carousel"
        ? "/carrousels"
        : mediaType === "screenrecorder"
          ? "/screenrecorder"
          : "/shorts";
    router.push(projectPath(`${route}?carouselId=${carouselId}`));
  }

  const isShort = mediaType === "short";
  const isScreenRecorder = mediaType === "screenrecorder";
  const triggerLabel = `Voir les ${count} variantes ${
    isScreenRecorder
      ? "ScreenRecorder"
      : isShort
        ? "Shorts"
        : "carrousel"
  }`;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button type="button" className="jv-scripts-more !text-[var(--jv-v-tx)]">
            <GitBranchIcon aria-hidden />
            {triggerLabel}
          </button>
        }
      />
      <PopoverContent
        className="jv max-h-96 w-[420px] max-w-[calc(100vw-2rem)] overflow-y-auto rounded-[18px] p-1.5"
        align="start"
      >
        {variants === undefined ? (
          <div className="space-y-2 p-2">
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className="h-14 w-full rounded-[14px]" />
            ))}
          </div>
        ) : variants.length === 0 ? (
          <p className="px-3 py-4 text-center text-[13.5px] text-[var(--jv-tx3)]">
            {tr("aucuneVariante")}
          </p>
        ) : (
          <ul className="space-y-0.5">
            {variants.map((v, i) => (
              <li key={`${v.carouselId}-${v.plateforme}-${i}`}>
                <button
                  type="button"
                  onClick={() => go(v.carouselId)}
                  className="flex w-full flex-col gap-1 rounded-[14px] px-3 py-2 text-left hover:bg-[var(--jv-row-hov)]"
                >
                  <div className="flex items-center gap-2 text-[14px] text-[var(--jv-tx)]">
                    <span className="font-mono">{v.carouselId}</span>
                    <span className="text-[var(--jv-tx3)]">·</span>
                    <span className="font-mono text-xs text-[var(--jv-tx2)]">
                      {v.compte}
                    </span>
                    <span className="text-[var(--jv-tx3)]">·</span>
                    <PlatformBadge plateforme={v.plateforme} />
                  </div>
                  <div className="flex items-center gap-2 text-xs text-[var(--jv-tx2)]">
                    {!isShort && !isScreenRecorder && (
                      <>
                        <VerdictBadge verdict={v.verdict} />
                        <span className="tabular-nums">
                          {v.saveRate === null
                            ? "—"
                            : formatPercent(v.saveRate, undefined, loc)}
                        </span>
                        <span className="text-[var(--jv-tx3)]">·</span>
                      </>
                    )}
                    <span>{formatShortDate(v.datePubli, loc)}</span>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}

function formatShortDate(timestamp: number, locale: string): string {
  return new Date(timestamp).toLocaleDateString(locale, {
    day: "2-digit",
    month: "short",
  });
}

function UsageDetail({ hook }: { hook: HookWithUsage }) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.library.UsageDetail");
  const accounts = hook.accountsUsed;
  const visibleAccounts = accounts.slice(0, 3);
  const extraAccounts = accounts.length - visibleAccounts.length;

  return (
    <div className="u">
      {accounts.length > 0 && (
        <div>
          <span className="font-mono">{visibleAccounts.join(" · ")}</span>
          {extraAccounts > 0 && (
            <span className="ml-1 text-[var(--jv-tx3)]">
              {tr("autre", { extraAccounts: extraAccounts })}
            </span>
          )}
        </div>
      )}
      {hook.lastPublishedAt !== null && (
        <div>{tr("dernierePubli", { date: formatLongDate(hook.lastPublishedAt, loc) })}</div>
      )}
    </div>
  );
}

function formatLongDate(timestamp: number, locale: string): string {
  return new Date(timestamp).toLocaleDateString(locale, {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

function LoadingSkeleton() {
  return (
    <div className="jv-scripts-hooks">
      {Array.from({ length: 6 }).map((_, i) => (
        <Skeleton key={i} className="h-28 rounded-[20px]" />
      ))}
    </div>
  );
}

function EmptyState({ onReset }: { onReset: () => void }) {
  const tr = useTranslations("admin.library.EmptyState");
  return (
    <div className="jv-scripts-empty">
      <LibraryIcon />
      <p>{tr("aucunHookNeCorrespondA")}</p>
      <button type="button" className="jv-scripts-hb" onClick={onReset}>
        <RotateCcwIcon />
        {tr("resetLesFiltres")}
      </button>
    </div>
  );
}
