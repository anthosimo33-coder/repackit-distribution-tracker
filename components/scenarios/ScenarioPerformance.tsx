"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { BarChart3Icon } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useProjectQueryEnVeille } from "@/components/project/use-project-convex";
import { useProjectPath } from "@/components/project/ProjectProvider";
import { usePermissions } from "@/components/project/use-permissions";
import { formatNumber } from "@/lib/format";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { VerdictScenario } from "@/components/scenarios/VerdictScenario";

const arrondi = (x: number | null) => (x === null ? null : Math.round(x));

/**
 * La PERFORMANCE d'un scénario à J+7, toutes campagnes confondues, avec le
 * détail par campagne (lien vers l'analytics de chacune). Bloc analytics : sans
 * lui, la carte n'apparaît pas.
 */
export function ScenarioPerformance({ scenarioId }: { scenarioId: Id<"scenarios"> }) {
  const tr = useTranslations("admin.scripts.ScenarioPerformance");
  const loc = useIntlLocale();
  const projectPath = useProjectPath();
  const { skipUnless } = usePermissions();
  const perf = useProjectQueryEnVeille(api.scenarioAnalytics.perfParScenario, skipUnless("content.analytics", {}));
  if (!perf) return null;
  const moi = perf.scenarios.find((s) => s.scenarioId === scenarioId);

  return (
    <section className="card" data-testid="scenario-performance">
      <div className="ch">
        <h2 className="cti">
          <BarChart3Icon className="size-5 text-[var(--jv-tx2)]" aria-hidden />
          {tr("titre")}
        </h2>
        {moi && (
          <div className="ca">
            <VerdictScenario verdict={moi.verdict} />
          </div>
        )}
      </div>
      {!moi ? (
        <p className="mut text-sm leading-relaxed">{tr("aucunPost")}</p>
      ) : (
        <>
          {/* Le chiffre qui domine : la médiane des vues à J+7 ; la phrase dit sur combien de posts. */}
          <div className="kl">
            <span className="big m">{formatNumber(arrondi(moi.vuesMediane), loc)}</span>
            <p className="mut text-[15px]">
              {tr("resume", { posts: moi.posts, vues: formatNumber(arrondi(moi.vuesMediane), loc) })}
            </p>
            {moi.posts < perf.seuil && (
              <p className="jv-contenu-hint">{tr("enTest", { posts: moi.posts, seuil: perf.seuil })}</p>
            )}
          </div>
          <ul className="lst border-t border-[var(--jv-line)] pt-2">
            {moi.campagnes.map((c) => (
              <li key={c.campaignId} className="tx min-h-[48px]" data-testid="scenario-perf-campagne">
                <Link
                  href={projectPath(`/scripts/${c.campaignId}/analytics`)}
                  prefetch={false}
                  className="min-w-0 flex-1 truncate text-[15px] font-medium hover:underline"
                >
                  {c.nom ?? tr("campagneSupprimee")}
                </Link>
                <span className="mut shrink-0 text-sm">
                  {tr("ligne", { posts: c.posts, vues: formatNumber(arrondi(c.vuesMediane), loc) })}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
