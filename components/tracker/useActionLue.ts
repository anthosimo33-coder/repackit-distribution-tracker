"use client";

import { useEffect, useState } from "react";
import type { FunctionArgs, FunctionReference, FunctionReturnType } from "convex/server";
import { useProjectAction, type WithoutProject } from "@/components/project/use-project-convex";
import { convexErrorMessage } from "@/lib/convex-error";

type Lu<R> = { cle: string; data: R; error: null } | { cle: string; data: undefined; error: string };

/**
 * Une ACTION de lecture lue comme une query : le résultat des arguments
 * courants, et l'échec rendu comme un état (jamais levé) — une lecture lente ne
 * doit pas emporter l'écran entier.
 *
 * Pour les lectures trop grosses pour une query (la courbe du Tracker lit ses
 * relevés par pages, cf `convex/trackerCourbe.ts`). Pas réactive : relire se
 * fait en changeant d'arguments, ou par `retry` après un échec.
 */
export function useActionLue<A extends FunctionReference<"action">>(
  action: A,
  args: WithoutProject<FunctionArgs<A>> | "skip",
  messageEchec: string,
): { data: FunctionReturnType<A> | undefined; error: string | null; retry: () => void } {
  const run = useProjectAction(action);
  // La clé EST les arguments : l'appel les relit depuis elle (des ids, des
  // nombres et des chaînes — rien que JSON ne rende à l'identique).
  const cle = args === "skip" ? null : JSON.stringify(args);
  const [lu, setLu] = useState<Lu<FunctionReturnType<A>> | null>(null);
  const [essai, setEssai] = useState(0);

  useEffect(() => {
    if (cle === null) return;
    let actif = true;
    run(JSON.parse(cle) as WithoutProject<FunctionArgs<A>>).then(
      (data) => {
        if (actif) setLu({ cle, data, error: null });
      },
      (e: unknown) => {
        if (actif) setLu({ cle, data: undefined, error: convexErrorMessage(e, messageEchec) });
      },
    );
    return () => {
      actif = false;
    };
  }, [cle, essai, run, messageEchec]);

  const courant = lu !== null && lu.cle === cle ? lu : null;
  return {
    data: courant?.data,
    error: courant?.error ?? null,
    retry: () => {
      setLu(null);
      setEssai((n) => n + 1);
    },
  };
}
