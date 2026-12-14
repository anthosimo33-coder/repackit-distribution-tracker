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
import { derniereReaction, etatDuFil, plafonner, trierFils, type EtatFil, type MessageDate } from "../convex/inboxModel";

const H = 3_600_000;
const c = (at: number) => ({ from: "creator" as const, at });
const t = (at: number) => ({ from: "team" as const, at });
/** Un message du créateur sur lequel l'équipe a réagi à `le`. */
const cr = (at: number, le: number) => ({ from: "creator" as const, at, reactions: [{ at: le }] });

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

describe("etatDuFil — une réaction compte comme une réponse (maquette des emojis, 14/12)", () => {
  it("un 👍 sur le message du créateur : le fil n'attend plus, la réaction date le fil", () => {
    // Maya attend depuis 3 jours ; l'équipe réagit à son message.
    expect(etatDuFil([c(0), t(48 * H), cr(72 * H, 150 * H)])).toEqual({
      aRepondre: false,
      depuis: null,
      dernierLe: 150 * H,
    });
  });

  it("une réaction couvre aussi les messages d'AVANT celui qu'elle marque", () => {
    expect(etatDuFil([c(72 * H), cr(73 * H, 80 * H)]).aRepondre).toBe(false);
  });

  it("le créateur réécrit après le message marqué : le fil attend de nouveau, depuis ce message", () => {
    const e = etatDuFil([c(0), t(48 * H), cr(72 * H, 150 * H), c(151 * H)]);
    expect(e).toEqual({ aRepondre: true, depuis: 151 * H, dernierLe: 151 * H });
  });

  it("une réaction sur un message ANCIEN ne répond pas au message d'après", () => {
    // Question jeudi, relance dimanche ; on réagit lundi à la question de jeudi.
    const e = etatDuFil([cr(0, 100 * H), c(72 * H)]);
    expect(e).toEqual({ aRepondre: true, depuis: 72 * H, dernierLe: 100 * H });
  });

  it("sans réaction (retirée) : le fil attend comme avant", () => {
    const e = etatDuFil([c(0), t(48 * H), { from: "creator" as const, at: 72 * H, reactions: [] }]);
    expect(e).toEqual({ aRepondre: true, depuis: 72 * H, dernierLe: 72 * H });
  });
});

describe("derniereReaction — ce que la ligne de la liste montre", () => {
  it("la réaction est plus récente que le dernier message : la ligne la montre, avec le message marqué", () => {
    const marque = cr(72 * H, 150 * H);
    const r = derniereReaction<MessageDate>([c(0), t(48 * H), marque]);
    expect(r?.message).toBe(marque);
    expect(r?.reaction.at).toBe(150 * H);
  });

  it("un message est arrivé depuis : la ligne montre le message, pas la réaction", () => {
    expect(derniereReaction<MessageDate>([cr(72 * H, 150 * H), c(151 * H)])).toBeNull();
  });

  it("aucune réaction : rien", () => {
    expect(derniereReaction<MessageDate>([c(0), t(1 * H)])).toBeNull();
  });
});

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
