import { describe, expect, it } from "vitest";
import {
  bilanDuJour,
  cleJour,
  genreDuJour,
  hauteurMinRangee,
  joursDeLaSemaine,
  prochainJourAvecPosts,
  trierProblemesEnTete,
  type PostSemaine,
} from "./calendrier-semaine";

const p = (o: Partial<PostSemaine> & { id?: string }): PostSemaine & { id?: string } => ({
  teinte: "ok",
  decalage: null,
  publie: true,
  gere: false,
  ...o,
});

describe("joursDeLaSemaine", () => {
  it("rend lundi → dimanche de la semaine du jour donné", () => {
    const jours = joursDeLaSemaine(new Date(2026, 11, 10, 15)).map(cleJour);
    expect(jours).toEqual([
      "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13",
    ]);
  });

  it("enjambe deux mois sans perdre de jour", () => {
    const jours = joursDeLaSemaine(new Date(2026, 11, 2)).map(cleJour);
    expect(jours[0]).toBe("2026-11-30");
    expect(jours[6]).toBe("2026-12-06");
  });

  it("un dimanche appartient à la semaine qui finit ce jour-là", () => {
    const jours = joursDeLaSemaine(new Date(2026, 11, 13, 23)).map(cleJour);
    expect(jours[0]).toBe("2026-12-07");
  });
});

describe("genreDuJour", () => {
  it("passé, aujourd'hui, à venir", () => {
    expect(genreDuJour("2026-12-09", "2026-12-10")).toBe("passe");
    expect(genreDuJour("2026-12-10", "2026-12-10")).toBe("aujourdhui");
    expect(genreDuJour("2027-01-02", "2026-12-10")).toBe("avenir");
  });
});

describe("trierProblemesEnTete", () => {
  it("manqués, puis hors date, puis à l'heure — ordre de la journée gardé à rang égal", () => {
    const jour = [
      p({ id: "a" }),
      p({ id: "b", teinte: "ko", publie: false }),
      p({ id: "c", decalage: 1 }),
      p({ id: "d" }),
      p({ id: "e", teinte: "ko", publie: false }),
      p({ id: "f", decalage: -1 }),
    ];
    expect(trierProblemesEnTete(jour).map((x) => x.id)).toEqual(["b", "e", "c", "f", "a", "d"]);
  });

  it("ne touche pas au tableau reçu", () => {
    const jour = [p({ id: "a" }), p({ id: "b", teinte: "ko" })];
    trierProblemesEnTete(jour);
    expect(jour.map((x) => x.id)).toEqual(["a", "b"]);
  });
});

describe("bilanDuJour", () => {
  it("jour passé avec un manqué : le manqué l'emporte sur le hors date", () => {
    const b = bilanDuJour([p({}), p({ decalage: 1 }), p({ teinte: "ko", publie: false })], "passe");
    expect(b).toMatchObject({ total: 3, aLHeure: 1, horsDate: 1, manques: 1, verdict: "manque" });
  });

  it("jour passé sans manqué mais avec un hors date", () => {
    expect(bilanDuJour([p({}), p({ decalage: -2 })], "passe").verdict).toBe("horsDate");
  });

  it("jour passé dont un post attend encore (fuseau du créateur) : pas « à l'heure »", () => {
    expect(bilanDuJour([p({}), p({ teinte: "due", publie: false })], "passe").verdict).toBe("prevu");
  });

  it("jour passé tout à l'heure", () => {
    expect(bilanDuJour([p({}), p({})], "passe").verdict).toBe("aLHeure");
  });

  it("jour à venir : prévus et part de l'équipe", () => {
    const b = bilanDuJour(
      [p({ teinte: "plan", publie: false, gere: true }), p({ teinte: "plan", publie: false })],
      "avenir",
    );
    expect(b).toMatchObject({ total: 2, prevus: 2, parToi: 1, verdict: "prevu" });
  });

  it("aujourd'hui : à publier et publiés", () => {
    const b = bilanDuJour([p({ teinte: "due", publie: false }), p({})], "aujourdhui");
    expect(b).toMatchObject({ aPublier: 1, aLHeure: 1 });
  });

  it("aucun post", () => {
    expect(bilanDuJour([], "passe").verdict).toBe("vide");
    expect(bilanDuJour([], "avenir").verdict).toBe("vide");
  });
});

describe("hauteurMinRangee", () => {
  it("une semaine chargée plafonne à 620 px (au-delà, on défile)", () => {
    expect(hauteurMinRangee(40)).toBe(620);
  });

  it("une semaine filtrée garde un plancher de 380 px", () => {
    expect(hauteurMinRangee(1)).toBe(380);
    expect(hauteurMinRangee(0)).toBe(380);
  });

  it("entre les deux, juste ce qu'il faut pour tout montrer", () => {
    // 112 px de chrome + 10 lignes de 30 px + 9 écarts de 4 px.
    expect(hauteurMinRangee(10)).toBe(112 + 300 + 36);
  });
});

describe("prochainJourAvecPosts", () => {
  it("le premier jour strictement après", () => {
    expect(prochainJourAvecPosts(["2026-12-08", "2026-12-14", "2026-12-11"], "2026-12-10")).toBe("2026-12-11");
  });

  it("rien après", () => {
    expect(prochainJourAvecPosts(["2026-12-08"], "2026-12-10")).toBeNull();
  });
});
