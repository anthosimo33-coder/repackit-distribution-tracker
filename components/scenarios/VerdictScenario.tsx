"use client";

import { useTranslations } from "next-intl";
import { MinusIcon, TrendingDownIcon, TrendingUpIcon } from "lucide-react";

export type Verdict = "en_test" | "a_pousser" | "a_couper" | "neutre";

/**
 * Le verdict d'un scénario — mêmes mots que ceux des briques (analytics de
 * campagne), en étiquettes `.tg` de la maquette : vert à pousser, rouge à
 * couper, ambre en test, gris neutre.
 */
export function VerdictScenario({ verdict }: { verdict: Verdict }) {
  const tr = useTranslations("admin.scripts.VerdictBadge");
  switch (verdict) {
    case "a_pousser":
      return (
        <span className="tg g inline-flex shrink-0 items-center gap-1" data-testid="scenario-verdict">
          <TrendingUpIcon className="size-3.5" aria-hidden />
          {tr("aPousser")}
        </span>
      );
    case "a_couper":
      return (
        <span className="tg r inline-flex shrink-0 items-center gap-1" data-testid="scenario-verdict">
          <TrendingDownIcon className="size-3.5" aria-hidden />
          {tr("aCouper")}
        </span>
      );
    case "neutre":
      return (
        <span
          className="tg inline-flex shrink-0 items-center gap-1 bg-[var(--jv-ctl)] text-[var(--jv-tx2)]"
          data-testid="scenario-verdict"
        >
          <MinusIcon className="size-3.5" aria-hidden />
          {tr("neutre")}
        </span>
      );
    default:
      return (
        <span className="tg a shrink-0" data-testid="scenario-verdict">
          {tr("enTest")}
        </span>
      );
  }
}
