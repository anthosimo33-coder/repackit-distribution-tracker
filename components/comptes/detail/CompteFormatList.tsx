"use client";

import { useMemo, useState } from "react";
import { VerdictBadge } from "@/components/VerdictBadge";
import { computeVerdict } from "@/lib/verdict";
import { formatNumber, formatDate } from "@/lib/format";
import { isLate, isPublished } from "@/lib/publication-status";
import type { FormatKey } from "@/lib/format-config";
import { cn } from "@/lib/utils";
import { ArrowDownIcon, ArrowUpDownIcon, ArrowUpIcon } from "lucide-react";
import type { PublicationWithImage } from "@/components/PublicationDetailDialog";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useFormatLabels } from "@/lib/use-format-labels";
import { PlatformLabel } from "@/components/PlatformLogo";

type SortKey = "date" | "vues" | "likes";
type SortDir = "asc" | "desc";

/**
 * Liste slim des publications d'un format pour un compte. Ne réutilise pas
 * TrackerListSection (trop lourd : filtres, presets, analytics, son propre
 * sélecteur de période) — table minimale, tri date/vues/likes, click row →
 * dialog détail. Vues/Likes suivent la période globale (displayMetrics).
 */
export function CompteFormatList({
  publications,
  mediaType,
  onView,
}: {
  publications: PublicationWithImage[];
  mediaType: FormatKey;
  onView: (p: PublicationWithImage) => void;
}) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.accounts.CompteFormatList");
  const fmt = useFormatLabels();
  const [sortKey, setSortKey] = useState<SortKey>("date");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const isCarousel = mediaType === "carousel";

  const sorted = useMemo(() => {
    const arr = [...publications];
    arr.sort((a, b) => {
      let cmp: number;
      if (sortKey === "date") {
        cmp = a.datePubli - b.datePubli;
      } else {
        const av = a.displayMetrics?.[sortKey] ?? null;
        const bv = b.displayMetrics?.[sortKey] ?? null;
        if (av === null && bv === null) cmp = 0;
        else if (av === null) cmp = -1;
        else if (bv === null) cmp = 1;
        else cmp = av - bv;
      }
      return sortDir === "asc" ? cmp : -cmp;
    });
    return arr;
  }, [publications, sortKey, sortDir]);

  function toggleSort(key: SortKey) {
    if (key === sortKey) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("desc");
    }
  }

  if (publications.length === 0) {
    return (
      <div className="jv-createurs-empty">
        <p>{tr("aucunPourCeCompte", { value: fmt.singular(mediaType).toLowerCase() })}</p>
      </div>
    );
  }

  return (
    <div className="tw">
      <table className="tb">
        <thead>
          <tr>
            <SortHeader
              label={tr("date")}
              active={sortKey === "date"}
              dir={sortDir}
              onClick={() => toggleSort("date")}
            />
            <th>{tr("id")}</th>
            <th>{tr("hook")}</th>
            <th>{tr("plateforme")}</th>
            <th>{tr("statut")}</th>
            <SortHeader
              label={tr("vues")}
              active={sortKey === "vues"}
              dir={sortDir}
              onClick={() => toggleSort("vues")}
              align="right"
            />
            <SortHeader
              label={tr("likes")}
              active={sortKey === "likes"}
              dir={sortDir}
              onClick={() => toggleSort("likes")}
              align="right"
            />
            {isCarousel && <th>{tr("verdict")}</th>}
          </tr>
        </thead>
        <tbody>
          {sorted.map((p) => {
            const label = p.titre?.trim() || p.hookText || "—";
            return (
              <tr
                key={p._id}
                className="cursor-pointer"
                onClick={() => onView(p)}
              >
                <td className="text-[var(--jv-tx2)]">
                  {formatDate(p.datePubli, loc)}
                </td>
                <td className="font-mono text-xs text-[var(--jv-tx3)]">
                  {p.carouselId}
                </td>
                <td className="max-w-xs truncate font-medium">{label}</td>
                <td>
                  <PlatformLabel plateforme={p.plateforme} className="tg jv-createurs-tn" />
                </td>
                <td>
                  <StatusBadge pub={p} />
                </td>
                <td className="nu font-semibold">
                  {formatNumber(p.displayMetrics?.vues ?? null, loc)}
                </td>
                <td className="nu text-[var(--jv-tx2)]">
                  {formatNumber(p.displayMetrics?.likes ?? null, loc)}
                </td>
                {isCarousel && (
                  <td>
                    <VerdictBadge verdict={computeVerdict(p.displayMetrics)} />
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function StatusBadge({ pub }: { pub: PublicationWithImage }) {
  const tr = useTranslations("admin.accounts.StatusBadge");
  if (isPublished(pub)) {
    return (
      <span className="st ok">
        <i />
        {tr("publie")}
      </span>
    );
  }
  if (isLate(pub)) {
    return <span className="st r">{tr("enRetard")}</span>;
  }
  return (
    <span className="st n">
      <i />
      {tr("aVenir")}
    </span>
  );
}

function SortHeader({
  label,
  active,
  dir,
  onClick,
  align = "left",
}: {
  label: string;
  active: boolean;
  dir: SortDir;
  onClick: () => void;
  align?: "left" | "right";
}) {
  const Icon = !active ? ArrowUpDownIcon : dir === "asc" ? ArrowUpIcon : ArrowDownIcon;
  return (
    <th className={cn(align === "right" && "nu", active && "on")}>
      <button
        type="button"
        onClick={onClick}
        className={cn(
          "so uppercase tracking-[.07em] hover:text-[var(--jv-tx)]",
          align === "right" && "flex-row-reverse",
        )}
      >
        {label}
        <Icon className="i" aria-hidden />
      </button>
    </th>
  );
}
