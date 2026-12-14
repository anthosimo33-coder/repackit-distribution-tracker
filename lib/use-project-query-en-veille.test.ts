// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { makeFunctionReference } from "convex/server";
import {
  DELAI_VEILLE_MS,
  useProjectQueryEnVeille,
  useProjectQuerySafeEnVeille,
} from "../components/project/use-project-convex";

/**
 * Les queries « en veille » (components/project/use-project-convex) : le VRAI
 * hook, rendu par le VRAI React, face à un faux client Convex qui compte les
 * abonnements comme le serveur les verrait.
 *
 * Ce qu'on tient :
 *  - onglet caché : l'abonnement tient jusqu'au délai, puis `"skip"` ;
 *  - pendant la coupure, l'écran garde la dernière valeur (jamais `undefined`) ;
 *  - au retour : UN réabonnement, l'ancienne valeur jusqu'à la nouvelle ;
 *  - `actif: false` coupe tout de suite (onglets du hub Analytics) ;
 *  - la valeur gardée ne survit pas à un changement d'arguments.
 */

// ── Faux client Convex ─────────────────────────────────────────────────────
// Un abonnement neuf n'a pas de valeur tant que le serveur n'a pas répondu, et
// une query désabonnée perd la sienne : c'est le comportement du client réel
// (il ne garde rien d'une query sans abonné).
const serveur = vi.hoisted(() => {
  const valeurs = new Map<string, unknown>();
  const ecouteurs = new Map<string, Set<() => void>>();
  return {
    valeurs,
    ecouteurs,
    /** Chaque DÉBUT d'abonnement : une exécution côté serveur. */
    abonnements: [] as string[],
    /** Abonnements vivants, toutes clés confondues. */
    actifs: () => [...ecouteurs.values()].reduce((n, s) => n + s.size, 0),
    /** Arguments reçus par Convex à chaque rendu (`"skip"` compris). */
    argsRecus: [] as unknown[],
    repondre(cle: string, valeur: unknown) {
      valeurs.set(cle, valeur);
      for (const e of ecouteurs.get(cle) ?? []) e();
    },
    reset() {
      valeurs.clear();
      ecouteurs.clear();
      this.abonnements.length = 0;
      this.argsRecus.length = 0;
    },
  };
});

vi.mock("convex/react", async () => {
  const React = await import("react");
  const cleDe = (args: unknown) =>
    args === "skip" ? null : JSON.stringify(args);
  return {
    useAction: () => () => Promise.resolve(undefined),
    useMutation: () => () => Promise.resolve(undefined),
    useQuery: () => undefined,
    useQuery_experimental: ({ args }: { args: unknown }) => {
      serveur.argsRecus.push(args);
      const cle = cleDe(args);
      const [, forcer] = React.useReducer((x: number) => x + 1, 0);
      React.useEffect(() => {
        if (cle === null) return;
        serveur.abonnements.push(cle);
        const ecouteur = () => forcer();
        const set = serveur.ecouteurs.get(cle) ?? new Set<() => void>();
        set.add(ecouteur);
        serveur.ecouteurs.set(cle, set);
        return () => {
          set.delete(ecouteur);
          if (set.size === 0) {
            serveur.ecouteurs.delete(cle);
            serveur.valeurs.delete(cle);
          }
        };
      }, [cle]);
      if (cle === null || !serveur.ecouteurs.has(cle) || !serveur.valeurs.has(cle)) {
        return { status: "pending" };
      }
      return { status: "success", data: serveur.valeurs.get(cle) };
    },
  };
});

vi.mock("../components/project/ProjectProvider", () => ({
  useProjectId: () => "kd7c2v9n4q8m1x5z3b6w0r2t7y4p9s1a",
}));


// ── Visibilité de l'onglet ─────────────────────────────────────────────────
let visibilite: DocumentVisibilityState = "visible";
function montrerOnglet(etat: DocumentVisibilityState) {
  visibilite = etat;
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}
function attendre(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}
function repondre(cle: string, valeur: unknown) {
  act(() => serveur.repondre(cle, valeur));
}

// ── Rendu ──────────────────────────────────────────────────────────────────
const listComptes = makeFunctionReference<"query">("comptes:listComptes");
const PROJET = "kd7c2v9n4q8m1x5z3b6w0r2t7y4p9s1a";
/** La clé sous laquelle le faux serveur voit la query (args + projet). */
const cleArgs = (args: Record<string, unknown>) =>
  JSON.stringify({ ...args, projectId: PROJET });

let racine: Root;
let rendus: unknown[];

type PropsSonde = {
  args: Record<string, unknown> | "skip";
  actif?: boolean;
  safe?: boolean;
};
function Sonde(props: PropsSonde) {
  rendus.push(useProjectQueryEnVeille(listComptes, props.args, { actif: props.actif }));
  return null;
}
function SondeSafe(props: PropsSonde) {
  rendus.push(
    useProjectQuerySafeEnVeille(listComptes, props.args, { actif: props.actif }),
  );
  return null;
}
function rendre(props: PropsSonde) {
  act(() =>
    racine.render(createElement(props.safe ? SondeSafe : Sonde, props)),
  );
}
const dernier = () => rendus[rendus.length - 1];

// Lignes à la forme d'une ligne de listComptes (handle suffixé, vues réelles).
const V1 = [
  { _id: "jh71c0x9e2k4m8q3", handle: "@compte.essai_04", vues: 128_431, statut: "actif" },
  { _id: "jh72f5n1r7t0w3y6", handle: "@second.compte_17", vues: 9_806, statut: "warmup" },
];
const V2 = [{ ...V1[0], vues: 131_902 }, V1[1]];

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  visibilite = "visible";
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => visibilite,
  });
  serveur.reset();
  rendus = [];
  racine = createRoot(document.createElement("div"));
});

afterEach(() => {
  act(() => racine.unmount());
  vi.useRealTimers();
});

describe("useProjectQueryEnVeille — onglet du navigateur caché", () => {
  it("coupe après le délai, garde la valeur, se réabonne une fois au retour", () => {
    const args = { includeArchived: true };
    const cle = cleArgs(args);
    rendre({ args });
    expect(dernier()).toBeUndefined(); // premier chargement : rien à garder
    repondre(cle, V1);
    expect(dernier()).toBe(V1);
    expect(serveur.abonnements).toEqual([cle]);

    // Caché : rien ne bouge avant le délai.
    const depuis = rendus.length;
    montrerOnglet("hidden");
    attendre(DELAI_VEILLE_MS - 1);
    expect(serveur.actifs()).toBe(1);
    expect(serveur.argsRecus.at(-1)).not.toBe("skip");

    // Le délai passé : Convex reçoit "skip", plus aucun abonné…
    attendre(1);
    expect(serveur.argsRecus.at(-1)).toBe("skip");
    expect(serveur.actifs()).toBe(0);
    // …et l'écran garde la dernière valeur.
    expect(dernier()).toBe(V1);

    // Retour : un seul réabonnement, l'ancienne valeur jusqu'à la nouvelle.
    montrerOnglet("visible");
    expect(serveur.actifs()).toBe(1);
    expect(serveur.abonnements).toEqual([cle, cle]);
    expect(dernier()).toBe(V1);
    repondre(cle, V2);
    expect(dernier()).toBe(V2);
    expect(serveur.abonnements).toHaveLength(2);

    // Jamais repassé en chargement depuis que la valeur était là.
    expect(rendus.slice(depuis)).not.toContain(undefined);
  });

  it("un aller-retour plus court que le délai ne coupe rien", () => {
    const cle = cleArgs({});
    rendre({ args: {} });
    repondre(cle, V1);
    montrerOnglet("hidden");
    attendre(DELAI_VEILLE_MS / 2);
    montrerOnglet("visible");
    attendre(DELAI_VEILLE_MS * 2);
    expect(serveur.argsRecus).not.toContain("skip");
    expect(serveur.abonnements).toEqual([cle]);
    expect(dernier()).toBe(V1);
  });
});

describe("useProjectQueryEnVeille — écran inactif (onglet du hub)", () => {
  it("actif: false coupe tout de suite et garde la valeur ; actif: true relit une fois", () => {
    const args = { from: "2026-11-14", to: "2026-12-13" };
    const cle = cleArgs(args);
    rendre({ args, actif: true });
    repondre(cle, V1);

    rendre({ args, actif: false });
    expect(serveur.argsRecus.at(-1)).toBe("skip");
    expect(serveur.actifs()).toBe(0);
    expect(dernier()).toBe(V1);

    rendre({ args, actif: true });
    expect(serveur.abonnements).toEqual([cle, cle]);
    expect(dernier()).toBe(V1);
    repondre(cle, V2);
    expect(dernier()).toBe(V2);
  });

  it("une valeur gardée ne sert jamais sous d'autres arguments", () => {
    const avant = { from: "2026-11-14", to: "2026-12-13" };
    const apres = { from: "2026-12-01", to: "2026-12-13" };
    rendre({ args: avant, actif: true });
    repondre(cleArgs(avant), V1);
    expect(dernier()).toBe(V1);

    // La période change pendant que l'onglet est fermé.
    rendre({ args: apres, actif: false });
    expect(dernier()).toBeUndefined();
    rendre({ args: apres, actif: true });
    expect(dernier()).toBeUndefined();
    repondre(cleArgs(apres), V2);
    expect(dernier()).toBe(V2);
  });

  it("la variante Safe garde aussi la valeur, en « ok »", () => {
    const cle = cleArgs({});
    rendre({ args: {}, safe: true, actif: true });
    expect(dernier()).toEqual({ status: "loading", data: undefined, error: null });
    repondre(cle, V1);
    rendre({ args: {}, safe: true, actif: false });
    expect(serveur.actifs()).toBe(0);
    expect(dernier()).toEqual({ status: "ok", data: V1, error: null });
  });
});
