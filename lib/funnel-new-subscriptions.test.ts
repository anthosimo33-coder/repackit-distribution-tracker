import { describe, it, expect } from "vitest";
import { buildQueries } from "../convex/posthogSync";
import { hogWindowClause } from "./hog-window";

/**
 * GARDE — l'étape « clients » d'un funnel compte des NOUVEAUX abonnements.
 *
 * `subscription_completed` est réémis à chaque cycle de facturation. Les
 * funnels le comptaient tel quel : une personne acquise avant la fenêtre qui
 * y renouvelait était un « client » de l'étape sans être passée par aucune
 * autre. Relevé du 2026-12-03 (Snytch, 90 j) : 1 063 « clients » au brut pour
 * 955 nouveaux ; par langue, « fr » passait de 501 à 210 une fois les
 * renouvellements retirés ; par pays, FR de 780 à 744 et « (inconnu) » de 70 à
 * 15.
 *
 * Le test porte sur le SQL réellement interpolé, au cron comme au recalcul
 * sur période : c'est à l'ajout d'une requête de funnel que l'oubli se refait.
 */
const FUNNELS = [
  "funnelGlobal",
  "funnelSequential",
  "funnelSource",
  "funnelLanguage",
  "funnelCountry",
  "countryPersons",
] as const;

const NC = "\n  AND NOT (toString(person.properties.is_internal) = 'true')";
const W = hogWindowClause("2026-10-10", "2026-10-16")!;
const WSUB = hogWindowClause("2026-10-10", "2026-10-16", "t_first_sub")!;
const variantes = [
  ["cron (90 j)", buildQueries(NC, "''")],
  ["recalcul sur période", buildQueries(NC, "''", W, WSUB)],
] as const;

const LECTURE = "event = 'subscription_completed'";
const FILTRE = " AND ifNull(toString(properties.is_renewal), '') != 'true'";

/** Ce qui suit chaque lecture de l'event de paiement (la liste `IN (...)` exclue). */
function suites(sql: string): string[] {
  const out: string[] = [];
  for (let i = sql.indexOf(LECTURE); i !== -1; i = sql.indexOf(LECTURE, i + 1)) {
    const after = i + LECTURE.length;
    out.push(sql.slice(after, after + FILTRE.length));
  }
  return out;
}

describe("funnels : l'étape « clients » exclut les renouvellements", () => {
  for (const [nom, q] of variantes) {
    for (const key of FUNNELS) {
      it(`${key} — ${nom}`, () => {
        const sql = (q as Record<string, string>)[key];
        const l = suites(sql);
        // L'étape existe : sans lecture, le test ne prouverait rien.
        expect(l.length, `${key} ne lit plus subscription_completed`).toBeGreaterThan(0);
        for (const suite of l) expect(suite).toBe(FILTRE);
      });
    }
  }
});
