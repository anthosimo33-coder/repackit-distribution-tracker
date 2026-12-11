"use client";

import { useState } from "react";
import {
  FlameIcon,
  LockIcon,
  RocketIcon,
  TrophyIcon,
  VideoIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import {
  featuredVictories,
  victoryFamily,
  type ProgressionVictory,
} from "@/lib/progression";
import { useLabel } from "@/lib/use-label";
import { cn } from "@/lib/utils";
import { percentSuffix } from "@/lib/format";
import { useIntlLocale } from "@/lib/use-intl-locale";

/**
 * « TES VICTOIRES » — des badges dans Gains, là où elle regarde ce qu'elle gagne.
 *
 * POURQUOI. Elles vivaient sur un écran « Ma progression » qu'on n'atteignait
 * que par un lien en bas de carte, et qui répétait l'échelle des paliers déjà
 * montrée dans Gains. Ici : les victoires obtenues, et la PROCHAINE de chaque
 * famille avec son avancement dans l'anneau (« 1/5 », « 18 % ») — un but, pas
 * une liste. « Tout voir » déplie la liste complète, sur place.
 */
/** L'icône d'une victoire, par famille — un élément, pas un composant choisi au
 *  rendu (le compilateur React refuse `const Icon = …; <Icon />`). */
function VictoryIcon({ v }: { v: ProgressionVictory }) {
  const cls = "size-6";
  if (v.id === "views-1000000") return <RocketIcon aria-hidden className={cls} />;
  switch (victoryFamily(v)) {
    case "posts":
      return <VideoIcon aria-hidden className={cls} />;
    case "views":
      return <FlameIcon aria-hidden className={cls} />;
    default:
      return <TrophyIcon aria-hidden className={cls} />;
  }
}

export function VictoriesRow({ victories }: { victories: ProgressionVictory[] }) {
  const t = useTranslations("portal");
  const [all, setAll] = useState(false);
  const shown = all ? victories : featuredVictories(victories);
  if (victories.length === 0) return null;
  return (
    <section data-testid="gains-victories" className="space-y-4">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-[19px] font-bold text-slate-900">{t("progression.victories")}</h2>
        {victories.length > shown.length || all ? (
          <button
            type="button"
            aria-expanded={all}
            onClick={() => setAll((x) => !x)}
            className="h-11 text-[15px] font-semibold text-primary hover:underline"
          >
            {all ? t("gains.victoriesLess") : t("gains.victoriesAll")}
          </button>
        ) : null}
      </div>
      <ul className="grid grid-cols-4 gap-x-2 gap-y-5">
        {shown.map((v) => (
          <li key={v.id}>
            <Badge v={v} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function Badge({ v }: { v: ProgressionVictory }) {
  const tLabel = useLabel();
  const loc = useIntlLocale();
  const label = tLabel(v.labelKey, v.labelParams);
  const family = victoryFamily(v);
  // Ce qu'on lit dans l'anneau : des chiffres, aucun mot — mais le « % » suit
  // la langue (« 45 % » en français, « 45% » en anglais).
  const inside =
    family === "posts"
      ? v.hint
      : family === "views"
        ? `${Math.floor(v.progress * 100)}${percentSuffix(loc)}`
        : null;
  const R = 25;
  const C = 2 * Math.PI * R;
  return (
    <div
      data-testid="victory"
      data-achieved={v.achieved}
      className="flex flex-col items-center gap-2 text-center"
    >
      {v.achieved ? (
        <span className="flex size-14 items-center justify-center rounded-full bg-primary text-white">
          <VictoryIcon v={v} />
        </span>
      ) : (
        <span className="relative flex size-14 items-center justify-center">
          <svg aria-hidden viewBox="0 0 56 56" className="absolute inset-0 -rotate-90">
            <circle cx="28" cy="28" r={R} fill="none" strokeWidth="4" className="stroke-slate-200" />
            {v.progress > 0 && (
              <circle
                cx="28"
                cy="28"
                r={R}
                fill="none"
                strokeWidth="4"
                strokeLinecap="round"
                strokeDasharray={`${C * v.progress} ${C}`}
                className="stroke-primary"
              />
            )}
          </svg>
          {inside ? (
            <span className="relative text-[13px] font-extrabold text-slate-900 tabular-nums">
              {inside}
            </span>
          ) : (
            <LockIcon aria-hidden className="relative size-5 text-slate-400" />
          )}
        </span>
      )}
      <span
        className={cn(
          "text-[13px] leading-snug font-medium",
          v.achieved ? "text-slate-900" : "text-slate-600",
        )}
      >
        {label}
      </span>
    </div>
  );
}
