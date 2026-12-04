import { describe, expect, it } from "vitest";
import { refusSuppression, usagesDesBriques, type SourcesUsage } from "../convex/briqueSuppression";
import { DOMAINE_SCRIPTS } from "../convex/mcpWritesScripts";
import { OUTILS_DEFAISABLES } from "../convex/mcpDefaire";

/**
 * `supprimer_briques` — la garde. Claude ne supprime qu'une brique désactivée
 * qui n'a servi nulle part : une mission ou un post porte ses statistiques, un
 * test A/B, un défi ou une graduation la référencent par son id. Ids à la forme
 * Convex, libellés de la prod (Kopycat, démo muette).
 */
const FLUX_3H = "kd73hdumat0000000000000000000000";
const FLUX_TENUE = "kd7tenue000000000000000000000000";
const FLUX_GARDE = "kd7garde000000000000000000000000";
const HOOK = "kd7hook0000000000000000000000000";
const CTA = "kd7cta00000000000000000000000000";
const AUTRE = "kd7autre000000000000000000000000";

const aucun: SourcesUsage = { missions: [], posts: [], tests: [], defis: [], graduations: [] };
const combo = (fluxBrickId: string, extra: Record<string, string> = {}) => ({
  scriptCombo: { hookBrickId: HOOK, fluxBrickId, ctaBrickId: CTA, ...extra },
});

describe("usagesDesBriques — où une brique a servi", () => {
  it("une brique jamais tirée : zéro partout, même si sa voisine a servi", () => {
    const u = usagesDesBriques([FLUX_3H, FLUX_GARDE], { ...aucun, missions: [combo(FLUX_GARDE)], posts: [combo(FLUX_GARDE)] });
    expect(u.get(FLUX_3H)).toEqual({ missions: 0, posts: 0, tests: 0, defis: 0, graduations: 0 });
    expect(u.get(FLUX_GARDE)).toMatchObject({ missions: 1, posts: 1 });
  });

  it("chaque champ du combo compte : notif, ancien corps — un document une fois", () => {
    const u = usagesDesBriques([FLUX_3H, FLUX_TENUE], {
      ...aucun,
      missions: [combo(FLUX_GARDE, { notifBrickId: FLUX_3H }), combo(FLUX_GARDE, { corpsBrickId: FLUX_TENUE }), combo(FLUX_TENUE, { corpsBrickId: FLUX_TENUE }), { scriptCombo: undefined }],
    });
    expect(u.get(FLUX_3H)!.missions).toBe(1);
    expect(u.get(FLUX_TENUE)!.missions).toBe(2);
  });

  it("test A/B, défi (ancien matériel), graduation source ou copie", () => {
    const u = usagesDesBriques([HOOK, FLUX_3H, CTA, AUTRE], {
      ...aucun,
      tests: [{ variantes: [{ hookBrickId: HOOK }, { hookBrickId: AUTRE }], fluxBrickId: FLUX_GARDE, ctaBrickId: CTA }],
      defis: [{ material: { hookBrickIds: [HOOK], fluxBrickId: FLUX_3H, ctaBrickId: CTA } }, { material: undefined }],
      graduations: [{ sourceBrickId: "kd7source00000000000000000000000", targetBrickId: AUTRE }],
    });
    expect(u.get(HOOK)).toMatchObject({ tests: 1, defis: 1 });
    expect(u.get(FLUX_3H)).toMatchObject({ tests: 0, defis: 1 });
    expect(u.get(CTA)).toMatchObject({ tests: 1, defis: 1 });
    expect(u.get(AUTRE)).toMatchObject({ tests: 1, graduations: 1 });
  });
});

describe("refusSuppression — la raison, ou null", () => {
  const zero = { missions: 0, posts: 0, tests: 0, defis: 0, graduations: 0 };

  it("désactivée et jamais servie : supprimable", () => {
    expect(refusSuppression({ kind: "flux", label: "3 H DU MAT", active: false }, zero)).toBeNull();
  });

  it("encore active : refusée, même sans usage", () => {
    expect(refusSuppression({ kind: "flux", label: "LE MASQUE", active: true }, zero)).toBe("flux « LE MASQUE » : encore active");
  });

  it("toutes les raisons à la fois, nommées", () => {
    const r = refusSuppression(
      { kind: "hook", label: "Il m'a remplacée en 3 jours", active: true },
      { missions: 3, posts: 2, tests: 1, defis: 1, graduations: 1 },
    );
    expect(r).toBe(
      "hook « Il m'a remplacée en 3 jours » : encore active, tirée dans 3 missions, dans 2 posts (ses statistiques y sont attachées), dans 1 test A/B, dans 1 défi, graduée (ouvertures prouvées)",
    );
  });
});

describe("supprimer_briques — déclaré, destructif, défaisable", () => {
  it("dans le domaine scripts, droit de l'écran, annoncé destructif, rangé parmi les défaisables", () => {
    const outil = DOMAINE_SCRIPTS.outils.find((t) => t.name === "supprimer_briques");
    expect(outil?.inputSchema.required).toEqual(["campagne", "briques"]);
    expect(outil?.annotations?.destructiveHint).toBe(true);
    expect(DOMAINE_SCRIPTS.droits.supprimer_briques).toBe("scripts.manage");
    expect(OUTILS_DEFAISABLES.has("supprimer_briques")).toBe(true);
  });
});
