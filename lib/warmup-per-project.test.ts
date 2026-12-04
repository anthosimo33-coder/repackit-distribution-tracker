import { describe, it, expect } from "vitest";
import {
  defaultTargetDays,
  warmupTargetDaysOf,
  isAccountAvailable,
  isWarmupComplete,
  WARMUP_TARGET_DAYS_FALLBACK,
} from "./warmup";

/**
 * DURÉE DE WARMUP PAR PROJET — le barème n'est plus une constante de l'app.
 *
 * Ce fichier verrouille les deux choses que le chantier a corrigées :
 *   1. chaque projet impose SA durée, et un chemin d'écriture qui l'ignorerait
 *      reposerait 7 en silence (ici on prouve que le barème passe bien) ;
 *   2. la publication reste gouvernée par le gate STRICT chez Snytch — la durée
 *      ne l'ouvre pas.
 *
 * SNYTCH est le barème de la prod (3 jours TikTok et Instagram, comme tous les
 * projets depuis le 2026-12-04). LONG est un projet qui chaufferait plus
 * longtemps (l'ancien 7/14/7 de RepackIt) : il faut deux barèmes qui diffèrent
 * pour prouver que c'est celui du projet qui est lu.
 */
const LONG = { tiktok: 7, instagram: 14, youtube: 7, facebook: 7, snapchat: 7 };
const SNYTCH = { tiktok: 3, instagram: 3, youtube: 3, facebook: 7, snapchat: 7 };

/** n checks distincts — seul leur NOMBRE compte pour la complétion. */
const checks = (n: number) => Array.from({ length: n }, (_, i) => `d${i}`);
const compte = (plateforme: "TikTok" | "Instagram", n: number) => ({
  plateforme,
  status: "warmup" as const,
  warmupProtocol: { dailyChecks: checks(n) },
});

describe("Le barème du projet gouverne la durée figée", () => {
  it("SNYTCH pose 3 sur TikTok ET Instagram", () => {
    const d = warmupTargetDaysOf({ warmupTargetDays: SNYTCH });
    expect(defaultTargetDays("TikTok", d)).toBe(3);
    expect(defaultTargetDays("Instagram", d)).toBe(3);
  });

  it("un barème LONG est servi tel quel : 7 / 14 / 7", () => {
    const d = warmupTargetDaysOf({ warmupTargetDays: LONG });
    expect(defaultTargetDays("TikTok", d)).toBe(7);
    expect(defaultTargetDays("Instagram", d)).toBe(14);
    expect(defaultTargetDays("YouTube", d)).toBe(7);
  });

  it("un projet SANS barème chauffe 3 jours sur TikTok et Instagram, jamais 7 ni 14", () => {
    // Règle du 2026-12-04 : 3 jours partout, y compris pour un projet créé
    // demain sans rien régler. Avant, ce projet aurait attendu 7 jours sur
    // TikTok et 14 sur Instagram.
    const d = warmupTargetDaysOf({});
    expect(d).toEqual(WARMUP_TARGET_DAYS_FALLBACK);
    expect(defaultTargetDays("TikTok", d)).toBe(3);
    expect(defaultTargetDays("Instagram", d)).toBe(3);
    // Hors TikTok et Instagram, rien n'a été décidé : le repli ne bouge pas.
    expect(defaultTargetDays("YouTube", d)).toBe(7);
  });

  it("la complétion suit le barème du projet, pas un global", () => {
    const trois = compte("Instagram", 3);
    // Chez Snytch : 3 checks suffisent. Sur un barème long : il en faut 14.
    expect(isWarmupComplete(trois, SNYTCH)).toBe(true);
    expect(isWarmupComplete(trois, LONG)).toBe(false);
  });
});

describe("Publication — projet non strict : la durée décide", () => {
  it("3 checks sur une cible de 3 → DISPONIBLE", () => {
    const troisJours = { tiktok: 3, instagram: 3, youtube: 3, facebook: 7, snapchat: 7 };
    expect(isAccountAvailable(compte("TikTok", 3), troisJours)).toBe(true);
  });

  it("2 checks sur une cible de 3 → INDISPONIBLE", () => {
    const troisJours = { tiktok: 3, instagram: 3, youtube: 3, facebook: 7, snapchat: 7 };
    expect(isAccountAvailable(compte("TikTok", 2), troisJours)).toBe(false);
  });

  it("le même compte à 3 checks reste indisponible sur un barème à 7", () => {
    // C'est la régression que le chantier corrige : le compte était bloqué non
    // par la règle produit, mais par un barème qui n'était pas le sien.
    expect(isAccountAvailable(compte("TikTok", 3), LONG)).toBe(false);
  });
});

describe("Publication — SNYTCH (gate strict #98) : la durée n'ouvre RIEN", () => {
  it("3 checks, warmup terminé, et pourtant PAS publiable", () => {
    const c = compte("TikTok", 3);
    // Le warmup est bien terminé…
    expect(isWarmupComplete(c, SNYTCH)).toBe(true);
    // …mais publier exige que l'admin repasse le compte en « actif ».
    expect(isAccountAvailable(c, SNYTCH, { strict: true })).toBe(false);
  });

  it("2 checks non plus, évidemment", () => {
    expect(isAccountAvailable(compte("TikTok", 2), SNYTCH, { strict: true })).toBe(
      false,
    );
  });

  it("CONTRÔLE DE PRÉSENCE — en « actif », il devient publiable", () => {
    // Sans ce contre-test, les deux assertions d'absence ci-dessus passeraient
    // aussi si `isAccountAvailable` rendait toujours false.
    expect(
      isAccountAvailable(
        { plateforme: "TikTok", status: "actif" },
        SNYTCH,
        { strict: true },
      ),
    ).toBe(true);
  });
});

describe("Un projet ne définit QUE ses plateformes", () => {
  it("SNYTCH ne définit pas YouTube — il retombe sur le dernier recours", () => {
    // Hors périmètre Snytch : lui donner une valeur affirmerait une règle qui
    // n'existe pas. Le repli est CHAMP PAR CHAMP.
    const d = warmupTargetDaysOf({ warmupTargetDays: { tiktok: 3, instagram: 3 } });
    expect(d.tiktok).toBe(3);
    expect(d.instagram).toBe(3);
    expect(d.youtube).toBe(WARMUP_TARGET_DAYS_FALLBACK.youtube);
    expect(d.youtube).not.toBe(3);
  });

  it("Facebook et Snapchat, jamais réglés, retombent chacun sur leur repli", () => {
    // Tous les projets existants ont été enregistrés AVANT leur arrivée : leur
    // barème en base n'a que trois clés.
    const d = warmupTargetDaysOf({
      warmupTargetDays: { tiktok: 3, instagram: 3, youtube: 3 },
    });
    expect(d.facebook).toBe(WARMUP_TARGET_DAYS_FALLBACK.facebook);
    expect(d.snapchat).toBe(WARMUP_TARGET_DAYS_FALLBACK.snapchat);
    expect(defaultTargetDays("Snapchat", d)).toBe(WARMUP_TARGET_DAYS_FALLBACK.snapchat);
    expect(
      defaultTargetDays(
        "Facebook",
        warmupTargetDaysOf({ warmupTargetDays: { facebook: 4 } }),
      ),
    ).toBe(4);
  });

  it("un barème partiel ne contamine pas les autres plateformes", () => {
    const d = warmupTargetDaysOf({ warmupTargetDays: { instagram: 5 } });
    expect(d.instagram).toBe(5);
    expect(d.tiktok).toBe(WARMUP_TARGET_DAYS_FALLBACK.tiktok);
    expect(d.youtube).toBe(WARMUP_TARGET_DAYS_FALLBACK.youtube);
  });
});
