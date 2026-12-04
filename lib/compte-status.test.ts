import { describe, it, expect } from "vitest";
import {
  WARMUP_DURATION_FALLBACK,
  getWarmupDuration,
  isSelectableForPublication,
  getEffectiveStatus,
  getEffectiveWarmupDuration,
  isWarmupCompleteForCompte,
  getStatusBadge,
} from "./compte-status";

/** n checks distincts (dates factices, seul le compte importe pour la complétion). */
const checks = (n: number) => Array.from({ length: n }, (_, i) => `d${i}`);

describe("WARMUP_DURATION_FALLBACK", () => {
  // Barème de DERNIER RECOURS, pas « le barème de l'app » : chaque projet a le
  // sien (projects.warmupTargetDays). Depuis le 2026-12-04, 3 jours sur TikTok
  // et Instagram, ici comme dans les quatre projets de la prod.
  it("TikTok=3, Instagram=3, YouTube=7, Facebook=7, Snapchat=7", () => {
    expect(WARMUP_DURATION_FALLBACK).toEqual({
      TikTok: 3,
      Instagram: 3,
      YouTube: 7,
      Facebook: 7,
      Snapchat: 7,
    });
  });
  it("getWarmupDuration reflète la map", () => {
    expect(getWarmupDuration("TikTok")).toBe(3);
    expect(getWarmupDuration("Instagram")).toBe(3);
    expect(getWarmupDuration("YouTube")).toBe(7);
  });
});

describe("getEffectiveWarmupDuration", () => {
  it("défaut plateforme sans protocole", () => {
    expect(getEffectiveWarmupDuration({ plateforme: "TikTok" })).toBe(3);
    expect(getEffectiveWarmupDuration({ plateforme: "Instagram" })).toBe(3);
  });
  it("surcharge admin via warmupProtocol.targetDays", () => {
    expect(
      getEffectiveWarmupDuration({
        plateforme: "TikTok",
        warmupProtocol: { targetDays: 5 },
      }),
    ).toBe(5);
  });
});

describe("isSelectableForPublication", () => {
  it("seul actif est sélectionnable", () => {
    expect(isSelectableForPublication("actif")).toBe(true);
    expect(isSelectableForPublication("warmup")).toBe(false);
    expect(isSelectableForPublication("shadowban")).toBe(false);
    expect(isSelectableForPublication("archived")).toBe(false);
  });
});

describe("isWarmupCompleteForCompte (par CHECKS réels, ≠ calendaire)", () => {
  it("terminé seulement quand assez de checks (TikTok=3)", () => {
    expect(
      isWarmupCompleteForCompte({
        plateforme: "TikTok",
        warmupStartedAt: 1,
        warmupProtocol: { dailyChecks: checks(2) },
      }),
    ).toBe(false);
    expect(
      isWarmupCompleteForCompte({
        plateforme: "TikTok",
        warmupStartedAt: 1,
        warmupProtocol: { dailyChecks: checks(3) },
      }),
    ).toBe(true);
  });
  it("surcharge targetDays respectée", () => {
    expect(
      isWarmupCompleteForCompte({
        plateforme: "TikTok",
        warmupStartedAt: 1,
        warmupProtocol: { targetDays: 5, dailyChecks: checks(4) },
      }),
    ).toBe(false);
  });
  it("sans warmupStartedAt → false", () => {
    expect(
      isWarmupCompleteForCompte({
        plateforme: "TikTok",
        warmupProtocol: { dailyChecks: checks(3) },
      }),
    ).toBe(false);
  });
});

describe("getEffectiveStatus", () => {
  it("status explicite prioritaire", () => {
    expect(getEffectiveStatus({ status: "shadowban", actif: true })).toBe(
      "shadowban",
    );
    expect(getEffectiveStatus({ status: "warmup" })).toBe("warmup");
  });
  it("fallback legacy actif quand status absent", () => {
    expect(getEffectiveStatus({ actif: true })).toBe("actif");
    expect(getEffectiveStatus({ actif: false })).toBe("archived");
    expect(getEffectiveStatus({})).toBe("actif"); // edge: actif undefined
  });
});

describe("getStatusBadge (décompte par CHECKS réels, durée du SERVEUR)", () => {
  it("warmup en cours → 'Warmup J+<checks>/N' ambre", () => {
    const b = getStatusBadge({
      status: "warmup",
      warmupStartedAt: 1,
      warmupProtocol: { dailyChecks: checks(2) },
      targetDays: 14,
    });
    expect(b.labelKey).toBe("status.compte.warmupProgress");
    expect(b.params).toEqual({ done: 2, target: 14 });
    expect(b.className).toContain("amber");
  });
  it("compte passé en warmup SANS durée figée → la durée du serveur, pas le repli de l'app", () => {
    // Un compte actif remis en warmup par la fenêtre n'a pas de durée figée :
    // le serveur compte avec le barème du projet (7 ici), le repli de l'app
    // vaut 3 sur TikTok. Forme réelle d'une ligne de listComptes, plateforme
    // comprise : c'est elle qui faisait retomber le badge sur le repli.
    const ligne = {
      status: "warmup" as const,
      plateforme: "TikTok" as const,
      warmupStartedAt: 1,
      targetDays: 7,
    };
    expect(getStatusBadge(ligne).params).toEqual({ done: 0, target: 7 });
    // Et pas « À valider » au 3e jour coché.
    const auJour3 = getStatusBadge({
      ...ligne,
      warmupProtocol: { dailyChecks: checks(3) },
    });
    expect(auJour3.labelKey).toBe("status.compte.warmupProgress");
    expect(auJour3.params).toEqual({ done: 3, target: 7 });
  });
  it("warmup terminé (checks ≥ durée du serveur) → 'À valider' bleu", () => {
    const b = getStatusBadge({
      status: "warmup",
      warmupStartedAt: 1,
      warmupProtocol: { dailyChecks: checks(7) },
      targetDays: 7,
    });
    expect(b.labelKey).toBe("status.compte.aValider");
    expect(b.className).toContain("blue");
  });
  it("statuts simples", () => {
    expect(
      getStatusBadge({ status: "actif", targetDays: 3 }).labelKey,
    ).toBe("status.compte.actif");
    expect(
      getStatusBadge({ status: "shadowban", targetDays: 3 }).className,
    ).toContain("rose");
    expect(
      getStatusBadge({ status: "archived", targetDays: 3 }).className,
    ).toContain("slate");
  });
  it("rows legacy sans status → dérivé de actif", () => {
    expect(
      getStatusBadge({ actif: true, targetDays: 3 }).labelKey,
    ).toBe("status.compte.actif");
    expect(
      getStatusBadge({ actif: false, targetDays: 3 }).labelKey,
    ).toBe("status.compte.archive");
  });
});
