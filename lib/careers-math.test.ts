import { describe, expect, it } from "vitest";
import {
  APPLICATION_RETENTION_DAYS,
  APPLICATION_STEPS,
  CAREER_ROLE_SLUGS,
  MAX_ACCOUNTS,
  applicationErrors,
  applicationPurgeBefore,
  isPlausibleEmail,
  isPlausiblePhone,
  normalizeHandle,
  type ApplicationInput,
} from "../convex/careersMath";

/**
 * Les règles d'une candidature Country Manager : la même source pour l'écran
 * (étape par étape) et pour la mutation publique (tout, à l'envoi).
 */

const COMPLETE: ApplicationInput = {
  role: "italy",
  name: "Giulia Rossi",
  email: "giulia.rossi@gmail.com",
  whatsapp: "+39 333 123 4567",
  livesInCountry: true,
  accounts: [{ platform: "tiktok", handle: "giulia.creates" }],
  managed: "a_few",
  managedFor: "",
  firstMonth: "5_8",
  exclusive: false,
  exclusiveWith: "",
  why: "I know thirty Italian creators by name.",
  consent: true,
};

const with_ = (patch: Partial<ApplicationInput>): ApplicationInput => ({ ...COMPLETE, ...patch });

describe("applicationErrors", () => {
  it("une candidature complète passe, poste compris", () => {
    expect(applicationErrors(COMPLETE, undefined, CAREER_ROLE_SLUGS)).toEqual([]);
  });

  it("chaque étape ne juge que ses champs : l'étape 1 ignore les comptes vides", () => {
    const vide = with_({ accounts: [], why: "" });
    expect(applicationErrors(vide, APPLICATION_STEPS[0])).toEqual([]);
    expect(applicationErrors(vide, APPLICATION_STEPS[1])).toEqual(["accounts"]);
    expect(applicationErrors(vide, APPLICATION_STEPS[3])).toEqual(["why"]);
  });

  it("les quatre étapes couvrent toutes les questions, chacune une fois", () => {
    const champs = APPLICATION_STEPS.flat();
    expect(new Set(champs).size).toBe(champs.length);
    expect(APPLICATION_STEPS).toHaveLength(4);
  });

  it("une adresse incomplète est refusée (« giulia.rossi@gmail »)", () => {
    expect(applicationErrors(with_({ email: "giulia.rossi@gmail" }), APPLICATION_STEPS[0])).toEqual(["email"]);
  });

  it("au moins un compte avec un pseudo — une ligne vide ne compte pas", () => {
    expect(
      applicationErrors(with_({ accounts: [{ platform: "instagram", handle: "   " }] }), APPLICATION_STEPS[1]),
    ).toEqual(["accounts"]);
  });

  it(`au plus ${MAX_ACCOUNTS} comptes`, () => {
    const trop = Array.from({ length: MAX_ACCOUNTS + 1 }, (_, i) => ({ platform: "tiktok" as const, handle: `a${i}` }));
    expect(applicationErrors(with_({ accounts: trop }), APPLICATION_STEPS[1])).toEqual(["accounts"]);
  });

  it("« Oui, laquelle ? » : le nom de l'app est demandé dès qu'on répond oui", () => {
    expect(applicationErrors(with_({ exclusive: true, exclusiveWith: "" }), APPLICATION_STEPS[2])).toEqual([
      "exclusiveWith",
    ]);
    expect(applicationErrors(with_({ exclusive: true, exclusiveWith: "Une App" }), APPLICATION_STEPS[2])).toEqual([]);
  });

  it("les choix non faits sont des erreurs, pas des « non » par défaut", () => {
    const rien = with_({ livesInCountry: null, managed: null, firstMonth: null, exclusive: null });
    expect(applicationErrors(rien)).toEqual(["livesInCountry", "managed", "firstMonth", "exclusive"]);
  });

  it("sans consentement, rien ne part", () => {
    expect(applicationErrors(with_({ consent: false }))).toEqual(["consent"]);
  });

  it("un poste inconnu est refusé par la mutation, même si tout le reste est juste", () => {
    expect(applicationErrors(with_({ role: "france" }), undefined, CAREER_ROLE_SLUGS)).toEqual(["role"]);
  });

  it("un texte trop long est refusé (la table n'est pas un dépôt)", () => {
    expect(applicationErrors(with_({ why: "x".repeat(2001) }))).toEqual(["why"]);
  });
});

describe("contacts", () => {
  it("e-mail : un @, un domaine avec un point", () => {
    expect(isPlausibleEmail("a@b.io")).toBe(true);
    expect(isPlausibleEmail(" a@b.io ")).toBe(true);
    expect(isPlausibleEmail("a@b")).toBe(false);
    expect(isPlausibleEmail("a b@c.io")).toBe(false);
  });

  it("WhatsApp : au moins 6 chiffres, ponctuation usuelle admise, pas de lettres", () => {
    expect(isPlausiblePhone("+39 333 123 4567")).toBe(true);
    expect(isPlausiblePhone("(212) 555-0100")).toBe(true);
    expect(isPlausiblePhone("12345")).toBe(false);
    expect(isPlausiblePhone("call me")).toBe(false);
  });
});

describe("normalizeHandle", () => {
  it("retire le @ de tête et les espaces", () => {
    expect(normalizeHandle("  @giulia.creates ")).toBe("giulia.creates");
  });

  it("réduit un lien de profil collé au pseudo", () => {
    expect(normalizeHandle("https://www.tiktok.com/@giulia.creates?lang=it")).toBe("giulia.creates");
    expect(normalizeHandle("instagram.com/giulia.cre/")).toBe("giulia.cre");
  });
});

describe("conservation des candidatures", () => {
  // /privacy promet « two years after you apply » : la tâche quotidienne efface
  // ce qui a été reçu avant cet instant.
  const NOW = Date.UTC(2026, 11, 14, 3, 35);
  const DAY = 24 * 60 * 60 * 1000;

  it("garde deux ans, pas un jour de plus", () => {
    expect(APPLICATION_RETENTION_DAYS).toBe(730);
    expect(applicationPurgeBefore(NOW)).toBe(NOW - 730 * DAY);
  });

  it("une candidature d'hier reste, une de plus de deux ans part", () => {
    const cutoff = applicationPurgeBefore(NOW);
    expect(NOW - DAY < cutoff).toBe(false);
    expect(NOW - 731 * DAY < cutoff).toBe(true);
  });
});
