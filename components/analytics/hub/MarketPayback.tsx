"use client";

import { cn } from "@/lib/utils";
import { largeurRemboursement } from "@/lib/market-plot";
import type { MarketDerived } from "@/lib/market-aggregate";

/**
 * REMBOURSÉ EN COMBIEN DE TEMPS — une barre par marché.
 *
 * Le tableau donne le jour ; ici on le VOIT, et surtout on voit les trois états
 * qui ne sont pas des jours : remboursé d'emblée, jamais remboursé dans la
 * fenêtre mesurée, et pas de verdict du tout.
 *
 * ⚠️ « JAMAIS » REMPLIT LA PISTE, IL NE LA LAISSE PAS VIDE. Une barre courte se
 * lirait comme un bon résultat, et une piste vide comme une donnée manquante.
 * C'est le MOTIF hachuré qui dit « hors mesure », jamais la longueur — la règle
 * vit dans `lib/market-plot`, avec son test.
 */
export function MarketPayback({
  marches,
  selection,
  onSelect,
}: {
  marches: MarketDerived[];
  selection: string | null;
  onSelect: (key: string) => void;
}) {
  // Les marchés sans client NI coût n'ont rien à dire ici : ils ne sont ni
  // remboursés ni non remboursés, ils sont absents du sujet.
  const lignes = marches.filter((m) => m.clients > 0 || m.cost > 0);
  if (lignes.length === 0) {
    return (
      <div className="jv-analytics-empty sm">
        <p>Aucun marché à comparer sur cette période.</p>
      </div>
    );
  }

  const ordonnees = [...lignes].sort((a, b) => {
    // Du plus vite remboursé au moins. Les états sans jour passent après, ce
    // qui range naturellement « jamais » et « inconnu » en bas.
    const va = a.payback.day ?? 999;
    const vb = b.payback.day ?? 999;
    return va - vb || b.clients - a.clients;
  });

  return (
    <div className="flex flex-col">
      {ordonnees.map((m) => {
        const { state, day } = m.payback;
        const largeur = largeurRemboursement(m.payback) * 100;
        const horsMesure = state === "jamais" || state === "inconnu";
        const texte =
          state === "gratuit"
            ? "immédiat"
            : state === "jamais"
              ? "jamais"
              : state === "inconnu"
                ? "pas de verdict"
                : `J+${day}`;
        return (
          <button
            key={m.key}
            type="button"
            onClick={() => onSelect(m.key)}
            aria-pressed={selection === m.key}
            className={cn(
              "jv-analytics-pays-pb",
              selection === m.key && "on",
            )}
          >
            <span className="truncate text-[14px]">{m.label}</span>
            <span className="jv-analytics-hbar h-3">
              <i
                className={horsMesure ? "jv-analytics-pays-hors" : "g"}
                style={{ width: `${largeur.toFixed(0)}%` }}
              />
            </span>
            <span
              className={cn(
                "text-right text-[14px] font-semibold tabular-nums",
                state === "jamais"
                  ? "neg"
                  : state === "inconnu"
                    ? "dim2"
                    : "pos",
              )}
            >
              {texte}
            </span>
          </button>
        );
      })}
    </div>
  );
}
