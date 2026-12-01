/**
 * SUPPRIMER UNE BRIQUE PAR CLAUDE (`supprimer_briques`) — la garde.
 *
 * L'écran supprime n'importe quelle brique (une confirmation, aucune garde
 * serveur). Claude est PLUS strict : il ne supprime qu'une brique DÉSACTIVÉE
 * qui n'a servi NULLE PART. Une brique tirée dans une mission ou un post porte
 * des statistiques (vues par brique, cf scriptAnalytics) ; une brique d'un test
 * A/B, d'un défi ou d'une graduation y est référencée par son id. La supprimer
 * laisserait ces références pendantes ; elle se désactive, elle ne se supprime pas.
 *
 * Module PUR (aucun import `_generated`) : la mutation lit les documents, ce
 * module compte et décide. Garde : lib/mcp-supprimer-briques.test.ts.
 */

/** Les briques d'un script figé (mission ou post) — `corpsBrickId` : l'ancien format. */
type ComboBriques =
  | {
      hookBrickId?: string;
      corpsBrickId?: string;
      fluxBrickId?: string;
      ctaBrickId?: string;
      notifBrickId?: string;
    }
  | null
  | undefined;

/** Où une brique a servi — chaque document compte une fois par brique. */
export interface UsageBrique {
  missions: number;
  posts: number;
  tests: number;
  defis: number;
  graduations: number;
}

export interface SourcesUsage {
  missions: readonly { scriptCombo?: ComboBriques }[];
  posts: readonly { scriptCombo?: ComboBriques }[];
  tests: readonly { variantes: readonly { hookBrickId: string }[]; fluxBrickId: string; ctaBrickId: string }[];
  defis: readonly {
    material?: { hookBrickIds: readonly string[]; fluxBrickId: string; ctaBrickId: string } | null;
  }[];
  graduations: readonly { sourceBrickId: string; targetBrickId: string }[];
}

const idsDuCombo = (c: ComboBriques): string[] =>
  c ? [c.hookBrickId, c.corpsBrickId, c.fluxBrickId, c.ctaBrickId, c.notifBrickId].filter((x): x is string => !!x) : [];

/** L'usage de chacune des briques `ids`, dans les documents lus par la mutation. */
export function usagesDesBriques(ids: readonly string[], s: SourcesUsage): Map<string, UsageBrique> {
  const out = new Map<string, UsageBrique>(
    ids.map((id) => [id, { missions: 0, posts: 0, tests: 0, defis: 0, graduations: 0 }]),
  );
  const compter = (champ: keyof UsageBrique, refs: readonly string[]) => {
    for (const id of new Set(refs)) {
      const u = out.get(id);
      if (u) u[champ]++;
    }
  };
  for (const m of s.missions) compter("missions", idsDuCombo(m.scriptCombo));
  for (const p of s.posts) compter("posts", idsDuCombo(p.scriptCombo));
  for (const t of s.tests) compter("tests", [...t.variantes.map((v) => v.hookBrickId), t.fluxBrickId, t.ctaBrickId]);
  for (const d of s.defis) {
    if (d.material) compter("defis", [...d.material.hookBrickIds, d.material.fluxBrickId, d.material.ctaBrickId]);
  }
  for (const g of s.graduations) compter("graduations", [g.sourceBrickId, g.targetBrickId]);
  return out;
}

const pluriel = (n: number, mot: string) => `${n} ${mot}${n > 1 ? "s" : ""}`;

/**
 * Pourquoi cette brique ne se supprime pas — `null` = supprimable. Toutes les
 * raisons à la fois : Claude corrige en une fois, sans deviner la suivante.
 */
export function refusSuppression(
  b: { kind: string; label: string; active: boolean },
  u: UsageBrique,
): string | null {
  const raisons: string[] = [];
  if (b.active) raisons.push("encore active");
  if (u.missions > 0) raisons.push(`tirée dans ${pluriel(u.missions, "mission")}`);
  if (u.posts > 0) raisons.push(`dans ${pluriel(u.posts, "post")} (ses statistiques y sont attachées)`);
  if (u.tests > 0) raisons.push(`dans ${pluriel(u.tests, "test")} A/B`);
  if (u.defis > 0) raisons.push(`dans ${pluriel(u.defis, "défi")}`);
  if (u.graduations > 0) raisons.push("graduée (ouvertures prouvées)");
  return raisons.length === 0 ? null : `${b.kind} « ${b.label} » : ${raisons.join(", ")}`;
}
