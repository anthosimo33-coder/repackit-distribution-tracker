import { cn } from "@/lib/utils";
import { PlatformLogo } from "@/components/PlatformLogo";
import { useTranslations } from "next-intl";
import type { Verdict } from "@/lib/verdict";

const STYLES: Record<NonNullable<Verdict>, string> = {
  WINNER: "bg-emerald-50 text-emerald-700 border-emerald-200 admin:border-transparent admin:bg-[color:var(--jv-pos-bg)] admin:text-[color:var(--jv-pos)]",
  MOYEN: "bg-amber-50 text-amber-700 border-amber-200 admin:border-transparent admin:bg-[color:var(--jv-warn-bg)] admin:text-[color:var(--jv-warn)]",
  FOLD: "bg-rose-50 text-rose-700 border-rose-200 admin:border-transparent admin:bg-[color:var(--jv-neg-bg)] admin:text-[color:var(--jv-neg)]",
};

const PENDING = "bg-slate-50 text-slate-500 border-slate-200 admin:border-transparent admin:bg-[color:var(--jv-ctl)] admin:text-[color:var(--jv-tx3)]";

const BASE =
  "inline-flex items-center rounded-full border px-3 py-0.5 text-xs font-semibold admin:rounded-[8px] admin:px-2 admin:py-[3px] admin:text-[12.5px]";

export function VerdictBadge({
  verdict,
  className,
}: {
  verdict: Verdict;
  className?: string;
}) {
  const t = useTranslations("portal");
  const label = verdict ?? t("verdict.pending");
  const style = verdict ? STYLES[verdict] : PENDING;
  return (
    <span className={cn(BASE, style, className)}>{label}</span>
  );
}

// Couleurs : TikTok = noir (signature de la marque), Instagram = pink/magenta
// (gradient officiel simplifié), YouTube = rouge (Material Red officiel YouTube),
// Facebook = bleu, Snapchat = jaune (couleurs de marque).
// Aucun conflit avec les couleurs verdict (emerald/amber/rose) : rose
// ≠ red 50/700 (rose est plus rosé, red plus chaud).
const PLATFORM_STYLES: Record<string, string> = {
  TikTok: "bg-slate-900 text-white border-slate-900 admin:border-transparent admin:bg-[color:var(--jv-sel-bg)] admin:text-[color:var(--jv-sel-tx)]",
  Instagram: "bg-pink-50 text-pink-700 border-pink-200 admin:border-transparent admin:bg-[color:var(--jv-ctl)] admin:text-[color:var(--jv-tx2)]",
  YouTube: "bg-red-50 text-red-700 border-red-200 admin:border-transparent admin:bg-[color:var(--jv-ctl)] admin:text-[color:var(--jv-tx2)]",
  Facebook: "bg-blue-50 text-blue-700 border-blue-200 admin:border-transparent admin:bg-[color:var(--jv-ctl)] admin:text-[color:var(--jv-tx2)]",
  Snapchat: "bg-yellow-50 text-yellow-800 border-yellow-300 admin:border-transparent admin:bg-[color:var(--jv-ctl)] admin:text-[color:var(--jv-tx2)]",
};

export function PlatformBadge({ plateforme }: { plateforme: string }) {
  return (
    <span
      className={cn(
        BASE,
        PLATFORM_STYLES[plateforme] ?? "bg-slate-50 text-slate-700 border-slate-200 admin:border-transparent admin:bg-[color:var(--jv-ctl)] admin:text-[color:var(--jv-tx2)]",
        "gap-1.5 admin:gap-1.5",
      )}
    >
      <PlatformLogo plateforme={plateforme} size={14} />
      {plateforme}
    </span>
  );
}
