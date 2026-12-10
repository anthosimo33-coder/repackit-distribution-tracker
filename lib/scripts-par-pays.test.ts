import { describe, expect, it } from "vitest";
import {
  campaignTitle,
  countryFromName,
  effectiveCampaignCountry,
} from "../convex/scriptCampaignCountry";
import {
  decouper,
  ecrireFiltres,
  lignesDe,
  lireFiltres,
  vueScripts,
  type CampagneEntree,
  type Filtres,
} from "./scripts-par-pays";

const NOMS: Record<string, string> = {
  FR: "France",
  ES: "Espagne",
  BR: "Brésil",
  US: "États-Unis",
  DE: "Allemagne",
};
const nomPays = (c: string) => NOMS[c] ?? c;

const A = "active" as const;
const R = "archived" as const;

function camp(
  name: string,
  status: "active" | "archived" = A,
  extra: Partial<CampagneEntree> = {},
): CampagneEntree {
  return { name, status, ...extra };
}

const tous: Filtres = { pays: null, tunnel: null, q: "" };

describe("pays d'une campagne", () => {
  it("se lit dans le drapeau du nom quand le champ est absent", () => {
    expect(countryFromName("Format parlé 🇧🇷")).toBe("BR");
    expect(countryFromName("🇫🇷 Collage 🇫🇷")).toBe("FR");
    expect(countryFromName("Test nouveau script")).toBeNull();
    // Deux pays dans le nom : ambigu, on ne choisit pas.
    expect(countryFromName("Reaction 🇫🇷 / 🇪🇸")).toBeNull();
  });

  it("le champ l'emporte sur le drapeau, et null veut dire « sans pays »", () => {
    expect(effectiveCampaignCountry({ name: "Format 🇫🇷", country: "US" })).toEqual({
      country: "US",
      source: "field",
    });
    expect(effectiveCampaignCountry({ name: "Format 🇫🇷", country: null })).toEqual({
      country: null,
      source: "field",
    });
    expect(effectiveCampaignCountry({ name: "Format 🇫🇷" })).toEqual({
      country: "FR",
      source: "flag",
    });
    expect(effectiveCampaignCountry({ name: "Format" })).toEqual({
      country: null,
      source: "none",
    });
  });

  it("le titre affiché perd le drapeau du pays connu, pas les autres", () => {
    expect(campaignTitle("Format parlé 🇧🇷", "BR")).toBe("Format parlé");
    expect(campaignTitle("Collage 🇫🇷 réaction", "FR")).toBe("Collage réaction");
    expect(campaignTitle("Format 🇫🇷", "US")).toBe("Format 🇫🇷");
    expect(campaignTitle("Format 🇫🇷", null)).toBe("Format 🇫🇷");
    // Un nom qui ne serait qu'un drapeau reste lisible.
    expect(campaignTitle("🇫🇷", "FR")).toBe("🇫🇷");
    // Drapeaux collés : la paire est lue dans l'ordre (🇺🇸 puis 🇫🇷), jamais à cheval.
    expect(campaignTitle("Format 🇺🇸🇫🇷", "FR")).toBe("Format 🇺🇸");
  });
});

describe("filtres dans l'URL", () => {
  const lire = (qs: string) => {
    const p = new URLSearchParams(qs);
    return lireFiltres((k) => p.get(k));
  };

  it("lit un pays, « Sans pays », le tunnel et la recherche", () => {
    expect(lire("pays=fr&tunnel=bofu&q=muet")).toEqual({
      pays: { code: "FR" },
      tunnel: "bofu",
      q: "muet",
    });
    expect(lire("pays=aucun").pays).toEqual({ code: null });
    // Une valeur inconnue ne filtre rien.
    expect(lire("pays=FRA&tunnel=mofu")).toEqual(tous);
  });

  it("écrit les filtres posés, et rien quand il n'y en a pas", () => {
    expect(ecrireFiltres(tous)).toBe("");
    expect(ecrireFiltres({ pays: { code: null }, tunnel: "tofu", q: "a b" })).toBe(
      "pays=aucun&tunnel=tofu&q=a+b",
    );
  });
});

describe("vue de l'écran", () => {
  const lignes = lignesDe(
    [
      camp("Reaction + Demo MUET 🇫🇷", A, { funnelStage: "bofu" }),
      camp("Muet · Nouvelle obsession 🇫🇷", A, { funnelStage: "bofu" }),
      camp("Format parlé 🇫🇷", A, { funnelStage: "tofu" }),
      camp("Format parlé España 🇪🇸", A, { funnelStage: "tofu" }),
      camp("Muet · Nouvelle obsession 🇪🇸", A),
      camp("Reaction + Demo MUET 🇧🇷", A),
      camp("When X says Y", A, { country: "US" }),
      camp("Test nouveau script", A),
      camp("Format 2 - POV DEMO 🇺🇸", R),
      camp("Format parlé Deutschland 🇩🇪", R),
      camp("Ancien muet 🇫🇷", R),
    ],
    "fr",
  );

  it("« Tous les pays » : pastilles et groupes du plus fourni au moins, « Sans pays » en dernier", () => {
    const v = vueScripts(lignes, tous, nomPays);
    expect(v.pastilles).toEqual([
      { code: "FR", n: 3 },
      { code: "ES", n: 2 },
      { code: "BR", n: 1 },
      { code: "US", n: 1 },
      // Que des archives : la pastille reste, à 0.
      { code: "DE", n: 0 },
      { code: null, n: 1 },
    ]);
    expect(v.totalActives).toBe(8);
    expect(v.groupes.map((g) => [g.code, g.lignes.length])).toEqual([
      ["FR", 3],
      ["ES", 2],
      ["BR", 1],
      ["US", 1],
      [null, 1],
    ]);
    // Le drapeau a quitté les titres.
    expect(v.groupes[0].lignes.map((l) => l.titre)).toEqual([
      "Format parlé",
      "Muet · Nouvelle obsession",
      "Reaction + Demo MUET",
    ]);
    expect(v.archivees).toHaveLength(3);
    expect(v.ailleurs.total).toBe(0);
  });

  it("un pays choisi : ses actives, ses archives seulement", () => {
    const v = vueScripts(lignes, { ...tous, pays: { code: "FR" } }, nomPays);
    expect(v.groupes).toHaveLength(1);
    expect(v.actives).toHaveLength(3);
    expect(v.archivees.map((l) => l.titre)).toEqual(["Ancien muet"]);
  });

  it("le tunnel filtre sur l'étage, sans réordonner les pastilles", () => {
    const v = vueScripts(lignes, { ...tous, tunnel: "tofu" }, nomPays);
    expect(v.pastilles.map((p) => p.code)).toEqual(["FR", "ES", "BR", "US", "DE", null]);
    expect(v.pastilles.map((p) => p.n)).toEqual([1, 1, 0, 0, 0, 0]);
    expect(v.totalActives).toBe(2);
  });

  it("une recherche dans un pays compte ce qu'elle trouve ailleurs", () => {
    const v = vueScripts(lignes, { ...tous, pays: { code: "FR" }, q: "muet" }, nomPays);
    expect(v.actives.map((l) => l.titre)).toEqual([
      "Muet · Nouvelle obsession",
      "Reaction + Demo MUET",
    ]);
    expect(v.ailleurs).toEqual({
      total: 2,
      parPays: [
        { code: "BR", n: 1 },
        { code: "ES", n: 1 },
      ],
    });
    expect(v.archivees.map((l) => l.titre)).toEqual(["Ancien muet"]);
  });

  it("un pays sans aucune campagne a quand même sa pastille quand on le choisit", () => {
    const v = vueScripts(lignes, { ...tous, pays: { code: "IT" } }, nomPays);
    expect(v.pastilles.some((p) => p.code === "IT" && p.n === 0)).toBe(true);
    expect(v.actives).toHaveLength(0);
    expect(v.archivees).toHaveLength(0);
  });

  it("« Sans pays » rassemble les campagnes sans drapeau ni champ", () => {
    const v = vueScripts(lignes, { ...tous, pays: { code: null } }, nomPays);
    expect(v.actives.map((l) => l.titre)).toEqual(["Test nouveau script"]);
  });
});

describe("surlignage de la recherche", () => {
  it("trouve sans tenir compte des accents ni de la casse, et garde le titre d'origine", () => {
    expect(decouper("Réaction + Démo", "reaction")).toEqual([
      { texte: "Réaction", marque: true },
      { texte: " + Démo", marque: false },
    ]);
    expect(decouper("Reaction + Demo MUET", "muet")).toEqual([
      { texte: "Reaction + Demo ", marque: false },
      { texte: "MUET", marque: true },
    ]);
    expect(decouper("Format", "")).toEqual([{ texte: "Format", marque: false }]);
  });
});
