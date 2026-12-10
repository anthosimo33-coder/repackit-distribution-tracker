"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/convex/_generated/api";
import { useProjectAction } from "@/components/project/use-project-convex";
import { convexErrorMessage } from "@/lib/convex-error";
import type { AnalyticsWindow } from "@/lib/analytics-window";
import type { FunctionReturnType } from "convex/server";
import { useTranslations } from "next-intl";

/**
 * « VUES GAGNÉES » de la période du hub (carte de tête de la Vue d'ensemble).
 *
 * La lecture des relevés est paginée côté serveur (cf convex/refonteAnalytics) :
 * c'est une ACTION, pas une query réactive. Mêmes gardes que
 * `useWindowedAnalytics`, pour les mêmes raisons :
 *  - cache par plage, le temps de la session (un aller-retour entre deux
 *    périodes ne relit rien) ;
 *  - un seul appel en vol (la période choisie pendant le vol part à son retour) ;
 *  - aucune relance seule après un échec : seuls un changement de période ou
 *    « Relancer » relancent.
 */

const DEBOUNCE_MS = 400;

/** Le type vient de la fonction elle-même : pas d'import du module serveur. */
type VuesGagneesRefonte = FunctionReturnType<typeof api.refonteAnalytics.vuesGagnees>;

export interface VuesGagneesState {
  data: VuesGagneesRefonte | undefined;
  loading: boolean;
  error: string | null;
  retry: () => void;
}

export function useVuesGagnees(window: AnalyticsWindow | null): VuesGagneesState {
  const t = useTranslations("admin.analytics.Refonte.vues");
  const run = useProjectAction(api.refonteAnalytics.vuesGagnees);
  const [cache, setCache] = useState<ReadonlyMap<string, VuesGagneesRefonte>>(
    () => new Map(),
  );
  const [enVol, setEnVol] = useState<string | null>(null);
  const [echec, setEchec] = useState<{ key: string; message: string } | null>(null);

  const from = window?.from ?? null;
  const to = window?.to ?? null;
  const key = from === null || to === null ? null : `${from}|${to}`;
  const data = key === null ? undefined : cache.get(key);
  const error = key !== null && echec?.key === key ? echec.message : null;
  const aLire = key !== null && data === undefined && error === null;

  const repli = t("lectureImpossible");

  useEffect(() => {
    if (!aLire || enVol !== null || from === null || to === null) return;
    const k = `${from}|${to}`;
    const timer = setTimeout(() => {
      setEnVol(k);
      setEchec(null);
      void run({ du: from, au: to })
        .then((res) => setCache((prev) => new Map(prev).set(k, res)))
        .catch((e: unknown) =>
          setEchec({ key: k, message: convexErrorMessage(e, repli) }),
        )
        .finally(() => setEnVol(null));
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [aLire, enVol, from, to, run, repli]);

  const retry = useCallback(() => setEchec(null), []);

  return { data, loading: aLire, error, retry };
}
