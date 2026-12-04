import { describe, it, expect } from "vitest";
import {
  WARMUP_TARGET_DAYS_FALLBACK,
  warmupTargetDaysOf,
  defaultTargetDays,
  platformKey,
  todayKey,
  daysElapsed,
  warmupProgress,
  checkedToday,
  missedDays,
  lastCheck,
  effectiveTargetDays,
  checksCompleted,
  isWarmupComplete,
  isAccountAvailable,
  mustCheckToday,
} from "./warmup";

const DAY = 86_400_000;
// 2023-11-14T22:13:20Z — base déterministe (UTC).
const START = 1_700_000_000_000;
const at = (days: number) => START + days * DAY;

// Deux barèmes qui DIFFÈRENT, pour prouver que c'est celui du projet qui est lu.
// SNYTCH = la prod (3 jours TikTok et Instagram, comme tous les projets depuis
// le 2026-12-04). LONG = un projet qui chaufferait plus longtemps (l'ancien
// 7/14/7 de RepackIt) : sans lui, un global à 3 passerait pour le barème lu.
const LONG = { tiktok: 7, instagram: 14, youtube: 7, facebook: 7, snapchat: 7 };
const SNYTCH = { tiktok: 3, instagram: 3, youtube: 3, facebook: 7, snapchat: 7 };

describe("Barème : dernier recours et barème de projet", () => {
  it("dernier recours — tiktok=3, instagram=3 ; youtube, facebook, snapchat=7", () => {
    // Règle du 2026-12-04 : TOUS les projets chauffent 3 jours sur TikTok et
    // Instagram, y compris un projet créé demain sans barème.
    expect(WARMUP_TARGET_DAYS_FALLBACK).toEqual({
      youtube: 7,
      tiktok: 3,
      instagram: 3,
      facebook: 7,
      snapchat: 7,
    });
  });
  it("defaultTargetDays lit LE BARÈME REÇU, pas un global", () => {
    expect(defaultTargetDays("TikTok", LONG)).toBe(7);
    expect(defaultTargetDays("YouTube", LONG)).toBe(7);
    expect(defaultTargetDays("Instagram", LONG)).toBe(14);
  });

  it("projet sans barème → dernier recours", () => {
    expect(warmupTargetDaysOf({})).toEqual(WARMUP_TARGET_DAYS_FALLBACK);
    expect(warmupTargetDaysOf({ warmupTargetDays: null })).toEqual(
      WARMUP_TARGET_DAYS_FALLBACK,
    );
  });

  it("SNYTCH — 3 jours TikTok ET Instagram, contre 7 et 14 sur un barème long", () => {
    const d = warmupTargetDaysOf({ warmupTargetDays: SNYTCH });
    expect(defaultTargetDays("TikTok", d)).toBe(3);
    expect(defaultTargetDays("Instagram", d)).toBe(3);
    expect(defaultTargetDays("TikTok", LONG)).toBe(7);
    expect(defaultTargetDays("Instagram", LONG)).toBe(14);
  });
  it("platformKey", () => {
    expect(platformKey("TikTok")).toBe("tiktok");
    expect(platformKey("Instagram")).toBe("instagram");
    expect(platformKey("YouTube")).toBe("youtube");
  });
});

describe("todayKey", () => {
  it("YYYY-MM-DD UTC", () => {
    expect(todayKey(START, null)).toBe("2023-11-14");
    expect(todayKey(at(1), null)).toBe("2023-11-15");
  });
});

describe("daysElapsed", () => {
  it("floor des jours", () => {
    expect(daysElapsed(START, START)).toBe(0);
    expect(daysElapsed(START, START + 2 * DAY + DAY / 2)).toBe(2);
  });
});

describe("warmupProgress (fondé sur les CHECKS réels)", () => {
  it("day = checksDone+1 clampé à targetDays ; complete à N checks", () => {
    expect(warmupProgress(0, 3)).toEqual({
      day: 1,
      targetDays: 3,
      complete: false,
    });
    expect(warmupProgress(1, 3)).toEqual({
      day: 2,
      targetDays: 3,
      complete: false,
    });
    // 3 checks ≥ 3 → complet, day clampé à 3.
    expect(warmupProgress(3, 3)).toEqual({
      day: 3,
      targetDays: 3,
      complete: true,
    });
    // Au-delà reste complet, day reste clampé.
    expect(warmupProgress(9, 3)).toEqual({
      day: 3,
      targetDays: 3,
      complete: true,
    });
  });
  it("respecte un targetDays surchargé (override admin)", () => {
    expect(warmupProgress(2, 5)).toEqual({
      day: 3,
      targetDays: 5,
      complete: false,
    });
  });
});

describe("effectiveTargetDays / checksCompleted", () => {
  it("durée = surcharge protocole sinon barème plateforme", () => {
    expect(effectiveTargetDays({ plateforme: "TikTok" }, LONG)).toBe(7);
    expect(effectiveTargetDays({ plateforme: "Instagram" }, LONG)).toBe(14);
    expect(
      effectiveTargetDays(
        { plateforme: "TikTok", warmupProtocol: { targetDays: 5 } },
        LONG,
      ),
    ).toBe(5);
  });
  it("checksCompleted = nb de checks distincts", () => {
    expect(checksCompleted({ plateforme: "TikTok" })).toBe(0);
    expect(
      checksCompleted({
        plateforme: "TikTok",
        warmupProtocol: { dailyChecks: ["2023-11-14", "2023-11-16"] },
      }),
    ).toBe(2);
  });
});

describe("isWarmupComplete (par checks réels, pas calendaire)", () => {
  it("TikTok : 6/7 pas terminé, 7/7 terminé", () => {
    const c = (n: number) => ({
      plateforme: "TikTok" as const,
      warmupProtocol: { dailyChecks: Array.from({ length: n }, (_, i) => `d${i}`) },
    });
    expect(isWarmupComplete(c(6), LONG)).toBe(false);
    expect(isWarmupComplete(c(7), LONG)).toBe(true);
    expect(isWarmupComplete(c(8), LONG)).toBe(true);
  });
  it("Instagram terminé à 14 checks", () => {
    const checks = (n: number) =>
      Array.from({ length: n }, (_, i) => `d${i}`);
    expect(
      isWarmupComplete(
        { plateforme: "Instagram", warmupProtocol: { dailyChecks: checks(13) } },
        LONG,
      ),
    ).toBe(false);
    expect(
      isWarmupComplete(
        { plateforme: "Instagram", warmupProtocol: { dailyChecks: checks(14) } },
        LONG,
      ),
    ).toBe(true);
  });
  it("rater un jour n'avance pas : J1 puis (saut) J3 = 2 checks, pas terminé", () => {
    // 2 checks à des dates non consécutives → checksCompleted=2 < 7.
    expect(
      isWarmupComplete(
        {
          plateforme: "TikTok",
          warmupProtocol: { dailyChecks: ["2023-11-14", "2023-11-16"] },
        },
        LONG,
      ),
    ).toBe(false);
  });
});

describe("isAccountAvailable", () => {
  it("actif → disponible ; legacy actif=true → disponible", () => {
    expect(isAccountAvailable({ plateforme: "TikTok", status: "actif" }, LONG)).toBe(
      true,
    );
    expect(isAccountAvailable({ plateforme: "TikTok", actif: true }, LONG)).toBe(true);
  });
  it("warmup → disponible seulement si terminé (checks)", () => {
    const warm = (n: number) => ({
      plateforme: "TikTok" as const,
      status: "warmup" as const,
      warmupProtocol: { dailyChecks: Array.from({ length: n }, (_, i) => `d${i}`) },
    });
    expect(isAccountAvailable(warm(6), LONG)).toBe(false);
    expect(isAccountAvailable(warm(7), LONG)).toBe(true);
  });
  it("shadowban / archived → indisponible", () => {
    expect(
      isAccountAvailable({ plateforme: "TikTok", status: "shadowban" }, LONG),
    ).toBe(false);
    expect(isAccountAvailable({ plateforme: "TikTok", actif: false }, LONG)).toBe(
      false,
    );
  });

  // Gate STRICT (Snytch) — un warmup TERMINÉ n'est PLUS disponible tant que
  // l'admin ne l'a pas passé "actif". Seul "actif" débloque.
  describe("strict (gate actif Snytch)", () => {
    const warmDone = {
      plateforme: "TikTok" as const,
      status: "warmup" as const,
      warmupProtocol: {
        dailyChecks: Array.from({ length: 7 }, (_, i) => `d${i}`),
      },
        LONG,
    };
    it("warmup terminé → indisponible en strict (dispo en lenient)", () => {
      expect(isAccountAvailable(warmDone, LONG)).toBe(true); // lenient (défaut)
      expect(isAccountAvailable(warmDone, LONG, { strict: true })).toBe(false);
    });
    it("actif → disponible même en strict", () => {
      expect(
        isAccountAvailable(
          { plateforme: "TikTok", status: "actif" },
          LONG,
          { strict: true },
        ),
      ).toBe(true);
      expect(
        isAccountAvailable(
          { plateforme: "TikTok", actif: true },
          LONG,
          { strict: true },
        ),
      ).toBe(true);
    });
    it("warmup en cours → indisponible dans les deux régimes", () => {
      const warmInProgress = {
        plateforme: "TikTok" as const,
        status: "warmup" as const,
        warmupProtocol: { dailyChecks: ["d0", "d1"] },
      };
      expect(isAccountAvailable(warmInProgress, LONG)).toBe(false);
      expect(isAccountAvailable(warmInProgress, LONG, { strict: true })).toBe(false);
    });
  });
});

describe("mustCheckToday", () => {
  const TODAY = todayKey(START, null); // "2023-11-14"
  it("dû si warmup non terminé ET pas coché aujourd'hui", () => {
    expect(
      mustCheckToday({ plateforme: "TikTok", warmupProtocol: { dailyChecks: [] } }, LONG, START, null),
    ).toBe(true);
  });
  it("non dû si déjà coché aujourd'hui", () => {
    expect(
      mustCheckToday(
        { plateforme: "TikTok", warmupProtocol: { dailyChecks: [TODAY] } },
        LONG,
        START,
        null,
      ),
    ).toBe(false);
  });
  it("dû à nouveau le lendemain si pas terminé (jour manqué reste à faire)", () => {
    // Coché hier seulement, pas terminé (1/7) → dû aujourd'hui.
    expect(
      mustCheckToday(
        { plateforme: "TikTok", warmupProtocol: { dailyChecks: ["2023-11-13"] } },
        LONG,
        START,
        null,
      ),
    ).toBe(true);
  });
  it("non dû si warmup terminé (même sans check aujourd'hui)", () => {
    expect(
      mustCheckToday(
        {
          plateforme: "TikTok",
          warmupProtocol: {
            dailyChecks: ["d0", "d1", "d2", "d3", "d4", "d5", "d6"],
          },
        },
        LONG,
        START,
        null,
      ),
    ).toBe(false);
  });
});

describe("checkedToday", () => {
  it("vrai si todayKey présent", () => {
    expect(checkedToday(["2023-11-14"], START, null)).toBe(true);
    expect(checkedToday(["2023-11-13"], START, null)).toBe(false);
    expect(checkedToday([], START, null)).toBe(false);
  });
});

describe("missedDays", () => {
  it("jours pleins écoulés moins checks, capé targetDays, clampé 0", () => {
    // J+0, aucun check → 0 (jour en cours, rien de manqué).
    expect(missedDays(START, [], 3, at(0))).toBe(0);
    // J+2, 0 check → 2 jours pleins manqués.
    expect(missedDays(START, [], 3, at(2))).toBe(2);
    // J+2, 2 checks → 0.
    expect(missedDays(START, ["2023-11-14", "2023-11-15"], 3, at(2))).toBe(0);
    // J+2, 1 check → 1 manqué.
    expect(missedDays(START, ["2023-11-14"], 3, at(2))).toBe(1);
    // Au-delà de targetDays : capé (J+10, target 3, 1 check → 3-1=2).
    expect(missedDays(START, ["2023-11-14"], 3, at(10))).toBe(2);
    // Plus de checks que de jours pleins → clampé 0.
    expect(
      missedDays(START, ["2023-11-14", "2023-11-15", "2023-11-16"], 3, at(1)),
    ).toBe(0);
  });
});

describe("lastCheck", () => {
  it("dernier check chronologique ou null", () => {
    expect(lastCheck([])).toBeNull();
    expect(lastCheck(["2023-11-14", "2023-11-16", "2023-11-15"])).toBe(
      "2023-11-16",
    );
  });
});

// ─── Chantier FUSEAUX — le check du soir d'une créatrice américaine ──────────

/**
 * LE défaut que ce chantier corrige, rejoué sur les fonctions RÉELLES.
 *
 * Scénario vécu en prod : une créatrice à New York coche son warmup le soir. À
 * 21 h chez elle, la journée UTC du LENDEMAIN a déjà commencé — son check
 * partait donc sur J+1, et le check du lendemain matin était refusé (« le check
 * du jour est déjà fait »). Elle perdait un jour de chauffe à chaque fois.
 *
 * ⚠️ Les instants sont écrits en UTC explicite : une ISO nue serait relue dans
 * le fuseau du runner et le test mentirait. Ce bloc est vert sous n'importe
 * quel TZ (vérifié sous UTC, Europe/Paris, America/New_York, Asia/Kolkata).
 */
describe("Check du soir — fuseau de la créatrice", () => {
  const NY = "America/New_York";
  const LA = "America/Los_Angeles";
  /** Mardi 2 sept 2026, 21:00 à New York (EDT) = mercredi 3, 01:00 UTC. */
  const MARDI_21H_NY = Date.parse("2026-09-03T01:00:00Z");
  /** Mercredi 3 sept 2026, 09:00 à New York = 13:00 UTC — le lendemain matin. */
  const MERCREDI_9H_NY = Date.parse("2026-09-03T13:00:00Z");

  it("le check de 21 h est daté du JOUR VÉCU, pas du lendemain UTC", () => {
    expect(todayKey(MARDI_21H_NY, NY)).toBe("2026-09-02");
    // Sans fuseau (comportement d'avant), il partait sur le 3 :
    expect(todayKey(MARDI_21H_NY, null)).toBe("2026-09-03");
  });

  it("RÉGRESSION — le lendemain matin n'est plus refusé", () => {
    // Elle a coché mardi soir : son historique porte le 2.
    const apresLeSoir = [todayKey(MARDI_21H_NY, NY)];
    // Mercredi 9 h, le check du jour NE DOIT PAS être considéré comme fait.
    expect(checkedToday(apresLeSoir, MERCREDI_9H_NY, NY)).toBe(false);
    // ...alors qu'avec l'ancienne clé UTC, il l'était — c'est le jour perdu.
    const ancienHistorique = [todayKey(MARDI_21H_NY, null)];
    expect(checkedToday(ancienHistorique, MERCREDI_9H_NY, null)).toBe(true);
  });

  it("le check reste refusé DEUX FOIS dans la même journée locale", () => {
    const checks = [todayKey(MARDI_21H_NY, NY)];
    // Mardi 22 h, une heure plus tard : toujours le même jour chez elle.
    const mardi22h = Date.parse("2026-09-03T02:00:00Z");
    expect(checkedToday(checks, mardi22h, NY)).toBe(true);
  });

  it("mustCheckToday suit la même horloge", () => {
    const compte = {
      plateforme: "TikTok" as const,
      warmupProtocol: { targetDays: 3, dailyChecks: [todayKey(MARDI_21H_NY, NY)] },
    };
    expect(mustCheckToday(compte, SNYTCH, MARDI_21H_NY, NY)).toBe(false);
    expect(mustCheckToday(compte, SNYTCH, MERCREDI_9H_NY, NY)).toBe(true);
  });

  it("Los Angeles perd encore plus large — 17 h locales suffisent à basculer", () => {
    // 2 sept 17:00 PDT (UTC−7) = 3 sept 00:00 UTC : déjà « demain » en UTC.
    const at = Date.parse("2026-09-03T00:00:00Z");
    expect(todayKey(at, LA)).toBe("2026-09-02");
    expect(todayKey(at, null)).toBe("2026-09-03");
  });

  it("une créatrice française n'est PAS affectée par le correctif", () => {
    // 2 sept 21 h à Paris = 19:00 UTC : même jour des deux côtés, avant comme
    // après. Le chantier ne doit rien déplacer pour l'équipe ni pour Kelly.
    const at = Date.parse("2026-09-02T19:00:00Z");
    expect(todayKey(at, "Europe/Paris")).toBe("2026-09-02");
    expect(todayKey(at, null)).toBe("2026-09-02");
  });

  it("fuseau inconnu ⇒ comportement STRICTEMENT inchangé (UTC, pas Paris)", () => {
    for (const at of [MARDI_21H_NY, MERCREDI_9H_NY, Date.parse("2026-01-15T23:30:00Z")]) {
      expect(todayKey(at, null)).toBe(new Date(at).toISOString().slice(0, 10));
    }
  });
});
