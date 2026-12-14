/**
 * MESSAGERIE DE L'ADMIN — règles pures (`convex/inboxModel.ts`).
 *
 * Le cas d'origine (14/12/2026) : une créatrice a écrit deux fois sur le fil de
 * ses missions, une question le jeudi, une réponse à un refus le dimanche.
 * Personne ne l'a vu. Ces tests figent ce que le compteur doit montrer : un fil
 * dont le dernier message vient du créateur attend, depuis son PREMIER message
 * resté sans réponse, et passe en tête de la liste.
 */
import { describe, it, expect } from "vitest";
import { etatDuFil, plafonner, trierFils, type EtatFil } from "../convex/inboxModel";

const H = 3_600_000;
const c = (at: number) => ({ from: "creator" as const, at });
const t = (at: number) => ({ from: "team" as const, at });

describe("etatDuFil — un fil attend-il l'équipe, et depuis quand", () => {
  it("fil vide : rien n'attend", () => {
    expect(etatDuFil([])).toEqual({ aRepondre: false, depuis: null, dernierLe: null });
  });

  it("le dernier mot est à l'équipe : le fil n'attend pas", () => {
    expect(etatDuFil([c(1 * H), t(2 * H)])).toEqual({ aRepondre: false, depuis: null, dernierLe: 2 * H });
  });

  it("un refus seul (message de l'équipe) n'allume pas le compteur", () => {
    expect(etatDuFil([t(5 * H)]).aRepondre).toBe(false);
  });

  it("deux messages du créateur d'affilée : il attend depuis le PREMIER", () => {
    // Question jeudi, refus samedi, réponse au refus dimanche puis relance.
    const e = etatDuFil([c(0), t(48 * H), c(72 * H), c(73 * H)]);
    expect(e).toEqual({ aRepondre: true, depuis: 72 * H, dernierLe: 73 * H });
  });

  it("aucune réponse de l'équipe depuis le début : il attend depuis le tout premier message", () => {
    expect(etatDuFil([c(10 * H), c(80 * H)])).toEqual({ aRepondre: true, depuis: 10 * H, dernierLe: 80 * H });
  });
});

const fil = (nom: string, e: EtatFil) => ({ nom, ...e });

describe("trierFils — l'ordre de la liste", () => {
  it("ceux qui attendent d'abord, le plus ancien en tête ; puis les autres, le plus récent d'abord", () => {
    const fils = [
      fil("répondu hier", { aRepondre: false, depuis: null, dernierLe: 50 * H }),
      fil("attend depuis 40 min", { aRepondre: true, depuis: 99 * H, dernierLe: 99 * H }),
      fil("répondu la semaine dernière", { aRepondre: false, depuis: null, dernierLe: 10 * H }),
      fil("attend depuis 3 jours", { aRepondre: true, depuis: 30 * H, dernierLe: 97 * H }),
    ];
    expect(trierFils(fils).map((f) => f.nom)).toEqual([
      "attend depuis 3 jours",
      "attend depuis 40 min",
      "répondu hier",
      "répondu la semaine dernière",
    ]);
  });

  it("ne modifie pas la liste reçue", () => {
    const fils = [
      fil("b", { aRepondre: false, depuis: null, dernierLe: 1 }),
      fil("a", { aRepondre: true, depuis: 1, dernierLe: 1 }),
    ];
    trierFils(fils);
    expect(fils.map((f) => f.nom)).toEqual(["b", "a"]);
  });
});

describe("plafonner — une liste longue ne cache jamais un fil qui attend", () => {
  it("garde tous les fils qui attendent, même au-delà du plafond", () => {
    const attendent = Array.from({ length: 5 }, (_, i) => fil(`a${i}`, { aRepondre: true, depuis: i, dernierLe: i }));
    const autres = Array.from({ length: 5 }, (_, i) => fil(`r${i}`, { aRepondre: false, depuis: null, dernierLe: 10 - i }));
    expect(plafonner([...attendent, ...autres], 3).map((f) => f.nom)).toEqual(["a0", "a1", "a2", "a3", "a4"]);
  });

  it("complète avec les autres jusqu'au plafond", () => {
    const fils = [
      fil("a", { aRepondre: true, depuis: 1, dernierLe: 1 }),
      fil("r1", { aRepondre: false, depuis: null, dernierLe: 3 }),
      fil("r2", { aRepondre: false, depuis: null, dernierLe: 2 }),
    ];
    expect(plafonner(fils, 2).map((f) => f.nom)).toEqual(["a", "r1"]);
  });
});
