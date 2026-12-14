/**
 * Ce que touche une VIDÉO EN PLUS, dit au créateur — sur la feuille avant de
 * choisir sa vidéo, dans « Mon contrat » et sur ses lignes de Gains.
 *
 * Règle de paie (option B, 04/12/2026, cf lib/pricing-engine PayoutItem.extra) :
 * le fixe reste à nos missions ; une vidéo en plus n'y entre qu'à la place
 * d'une mission restée sous le minimum de vues. Sinon elle garde ce que son
 * contrat paie en dehors du fixe : les vues (CPM) et les bonus. La phrase doit
 * coller au contrat : promettre « tes bonus » à un contrat qui n'en a pas, ou
 * taire les vues à un contrat qui les paie, décrirait une autre paie.
 *
 * Le remplacement d'une mission sous le minimum n'est PAS écrit au créateur
 * (07/12/2026) : la règle joue dans la paie, la phrase dit seulement ce que la
 * vidéo touche hors du fixe.
 */

/** Ce que le contrat paie EN DEHORS du fixe. */
export type ExtraOutsidePay = "cpmBonus" | "cpm" | "bonus" | "none";

export type ExtraPayRule =
  /** Fixe + minimum par vidéo : elle peut remplacer une mission sous le minimum. */
  | { kind: "replace"; minViews: number; outside: ExtraOutsidePay }
  /** Fixe sans minimum : aucune mission ne perd sa place, le fixe lui est fermé. */
  | { kind: "kept"; outside: ExtraOutsidePay }
  /** Pas de fixe au contrat : elle est payée comme une mission. */
  | { kind: "same" };

export function extraOutsidePay(p: { tauxCPM: number; hasBonus: boolean }): ExtraOutsidePay {
  const cpm = p.tauxCPM > 0;
  if (cpm && p.hasBonus) return "cpmBonus";
  if (cpm) return "cpm";
  if (p.hasBonus) return "bonus";
  return "none";
}

export function extraPayRule(p: {
  montantFixe: number;
  minVuesParVideo: number;
  tauxCPM: number;
  hasBonus: boolean;
}): ExtraPayRule {
  if (p.montantFixe <= 0) return { kind: "same" };
  const outside = extraOutsidePay(p);
  if (p.minVuesParVideo > 0) return { kind: "replace", minViews: p.minVuesParVideo, outside };
  return { kind: "kept", outside };
}

/**
 * Les clés i18n (sous `portal.extra.pay`), dans l'ordre où elles se lisent.
 * Pure : l'écran les passe à `t`.
 */
export type ExtraPayKey = "same" | "kept" | `then.${ExtraOutsidePay}`;

export function extraPayKeys(rule: ExtraPayRule): { key: ExtraPayKey }[] {
  switch (rule.kind) {
    case "same":
      return [{ key: "same" }];
    case "kept":
      return [{ key: "kept" }, { key: `then.${rule.outside}` as const }];
    case "replace":
      return [{ key: `then.${rule.outside}` as const }];
  }
}

/**
 * Ce que la paie du cycle dit d'UNE vidéo, pour sa ligne dans « Mes vidéos ».
 *
 * - `replaces` : vidéo en plus entrée dans le fixe à la place d'une mission
 *   restée sous le minimum (`fixed` = la part qu'elle y touche).
 * - `outside` : vidéo en plus hors forfait (le fixe est resté aux missions).
 * - `underMin` : mission sous le minimum de vues, sans fixe.
 *
 * Lu sur les lignes `perAssignment` des cycles. Un cycle payé est gelé sans
 * elles : ses vidéos n'ont pas de note, l'écran dit seulement « En plus ».
 */
export type VideoPayNote =
  | { kind: "replaces"; replacedId: string; fixed: number }
  | { kind: "outside" }
  | { kind: "underMin" };

export function videoPayNotes(
  payments: readonly {
    pricingBreakdown: {
      perAssignment: readonly {
        assignmentId: string;
        fixed: number;
        sousMinimum: boolean;
        extra?: true;
        remplace?: string;
      }[];
    };
  }[],
): Map<string, VideoPayNote> {
  const out = new Map<string, VideoPayNote>();
  for (const p of payments) {
    for (const e of p.pricingBreakdown.perAssignment) {
      if (out.has(e.assignmentId)) continue;
      if (e.extra) {
        out.set(
          e.assignmentId,
          e.remplace !== undefined
            ? { kind: "replaces", replacedId: e.remplace, fixed: e.fixed }
            : { kind: "outside" },
        );
      } else if (e.sousMinimum) {
        out.set(e.assignmentId, { kind: "underMin" });
      }
    }
  }
  return out;
}
