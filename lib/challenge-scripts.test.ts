/**
 * DÉFIS — scripts au choix.
 *
 * Ce que ces tests verrouillent, et qui n'est PAS évident :
 *   - un défi d'AVANT (seulement `script`) se lit comme un défi à un script,
 *     d'id « s0 » — l'id que garde sa conversion ;
 *   - `scripts: []` gagne sur un vieux `script` : l'admin a tout retiré, on ne
 *     ressuscite pas l'ancien texte ;
 *   - la limite par jour compte des CRÉATEURS, pas des vidéos : celle qui a
 *     déjà pris le script aujourd'hui peut en refaire une ;
 *   - le jour est celui de Paris, et une mission annulée libère sa place ;
 *   - un id de script n'est jamais réutilisé, même après une suppression.
 */
import { describe, expect, it } from "vitest";
import {
  creatorsTodayByScript,
  effectiveScripts,
  LEGACY_SCRIPT_ID,
  nextScriptId,
  normalizeDailyLimit,
  offeredScripts,
  scriptFullFor,
} from "../convex/challengeScriptRules";

// 12/12/2026 à 10 h, heure de Paris (UTC+1 en hiver).
const NOW = Date.UTC(2026, 11, 12, 9, 0);
const HOUR = 3_600_000;

describe("effectiveScripts", () => {
  it("lit un défi d'avant comme un script d'id s0, au nom vide", () => {
    expect(effectiveScripts({ script: "Le texte", createdAt: 5 })).toEqual([
      { id: LEGACY_SCRIPT_ID, name: "", text: "Le texte", addedAt: 5 },
    ]);
  });

  it("préfère `scripts`, même vide, à l'ancien texte", () => {
    expect(effectiveScripts({ scripts: [], script: "Ancien", createdAt: 5 })).toEqual([]);
  });

  it("un défi sans aucun texte n'a aucun script", () => {
    expect(effectiveScripts({ script: "   ", createdAt: 5 })).toEqual([]);
    expect(effectiveScripts({ createdAt: 5 })).toEqual([]);
  });
});

describe("offeredScripts", () => {
  it("écarte les scripts retirés et garde l'ordre", () => {
    const list = [
      { id: "s1", withdrawnAt: undefined },
      { id: "s2", withdrawnAt: 10 },
      { id: "s3", withdrawnAt: undefined },
    ];
    expect(offeredScripts(list).map((s) => s.id)).toEqual(["s1", "s3"]);
  });
});

describe("nextScriptId", () => {
  it("prend le plus grand numéro + 1, sans combler les trous", () => {
    expect(nextScriptId([])).toBe("s1");
    expect(nextScriptId([{ id: "s0" }])).toBe("s1");
    expect(nextScriptId([{ id: "s1" }, { id: "s4" }])).toBe("s5");
  });
});

describe("creatorsTodayByScript + scriptFullFor", () => {
  const missions = [
    { challengeScriptId: "s1", creatorId: "a", createdAt: NOW - HOUR, status: "assigned" },
    { challengeScriptId: "s1", creatorId: "a", createdAt: NOW - 2 * HOUR, status: "published" },
    { challengeScriptId: "s1", creatorId: "b", createdAt: NOW - 3 * HOUR, status: "assigned" },
    // Annulée : ne compte pas.
    { challengeScriptId: "s1", creatorId: "c", createdAt: NOW - HOUR, status: "cancelled" },
    // Hier soir 23 h 30 à Paris (22 h 30 UTC le 11) : ne compte pas aujourd'hui.
    { challengeScriptId: "s1", creatorId: "d", createdAt: Date.UTC(2026, 11, 11, 22, 30), status: "assigned" },
    // Aujourd'hui 0 h 30 à Paris (23 h 30 UTC le 11) : compte.
    { challengeScriptId: "s2", creatorId: "e", createdAt: Date.UTC(2026, 11, 11, 23, 30), status: "assigned" },
    // Mission d'un défi d'avant, sans script : ignorée.
    { challengeScriptId: undefined, creatorId: "f", createdAt: NOW, status: "assigned" },
  ];
  const today = creatorsTodayByScript(missions, NOW);

  it("compte des créateurs distincts, au jour de Paris, annulées exclues", () => {
    expect([...(today.get("s1") ?? [])].sort()).toEqual(["a", "b"]);
    expect([...(today.get("s2") ?? [])]).toEqual(["e"]);
    expect(today.size).toBe(2);
  });

  it("complet quand la limite est atteinte par d'autres", () => {
    expect(scriptFullFor({ limit: 2, creatorsToday: today.get("s1"), creatorId: "z" })).toBe(true);
    expect(scriptFullFor({ limit: 3, creatorsToday: today.get("s1"), creatorId: "z" })).toBe(false);
  });

  it("jamais complet pour celle qui est déjà comptée dessus", () => {
    expect(scriptFullFor({ limit: 2, creatorsToday: today.get("s1"), creatorId: "a" })).toBe(false);
  });

  it("jamais complet sans limite ou sans personne", () => {
    expect(scriptFullFor({ limit: undefined, creatorsToday: today.get("s1"), creatorId: "z" })).toBe(false);
    expect(scriptFullFor({ limit: 1, creatorsToday: undefined, creatorId: "z" })).toBe(false);
  });
});

describe("normalizeDailyLimit", () => {
  it("null retire la limite, 1 à 20 passent, le reste est refusé", () => {
    expect(normalizeDailyLimit(null)).toBeUndefined();
    expect(normalizeDailyLimit(1)).toBe(1);
    expect(normalizeDailyLimit(20)).toBe(20);
    expect(normalizeDailyLimit(0)).toBe("invalid");
    expect(normalizeDailyLimit(21)).toBe("invalid");
    expect(normalizeDailyLimit(1.5)).toBe("invalid");
  });
});
