import { test, expect } from "@playwright/test";
import { ConvexHttpClient } from "convex/browser";
import { createE2eClient } from "./helpers/authed-client";
import { api } from "../convex/_generated/api";
import { config } from "dotenv";

config({ path: ".env.local" });

const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!convexUrl) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const admin = createE2eClient(convexUrl);

/**
 * GHSA-8294-qrgq-r2pw — @convex-dev/auth < 0.0.99 ne comptait pas les échecs
 * de mot de passe passés par `flow: "signUp"`. Sur un compte EXISTANT, un
 * signUp avec le bon mot de passe CONNECTE (createAccountFromCredentials
 * vérifie le secret puis renvoie le compte) : on pouvait donc deviner un mot de
 * passe sans limite, en ne connaissant que l'email. Jarvia est exposé : provider
 * Password, signUp ouvert côté protocole (le refus d'inscription se fait dans
 * createOrUpdateUser, qui laisse passer un compte existant).
 *
 * Depuis 0.0.99 (Jarvia : 0.0.100), chaque échec de signUp sur un compte
 * existant consomme le même compteur que la connexion (10 par heure, défaut de
 * la lib). Ce test tient la montée : il est ROUGE en 0.0.94 (vu le 14/12/2026),
 * vert en 0.0.100.
 */
const MAX_ECHECS_PAR_HEURE = 10; // défaut de @convex-dev/auth, non surchargé dans convex/auth.ts

/** Vrai si l'appel ouvre une session (jetons rendus), faux s'il échoue. */
async function ouvreUneSession(
  email: string,
  password: string,
  flow: "signIn" | "signUp",
): Promise<boolean> {
  const client = new ConvexHttpClient(convexUrl!);
  try {
    const result = await client.action(api.auth.signIn, {
      provider: "password",
      params: { email, password, flow },
    });
    return result.tokens != null;
  } catch {
    return false;
  }
}

test.describe("Auth — force brute du mot de passe par signUp (GHSA-8294)", () => {
  test("les échecs de signUp sur un compte existant verrouillent le compte", async () => {
    test.setTimeout(120_000);
    const ts = Date.now();
    const email = `e2e-force-brute-${ts}@repackit.test`;
    const password = "force-brute-12345";

    // Compte réel, créé par le chemin de /join (invitation + signUp par token).
    const { token } = await admin.mutation(api.creators.inviteCreator, {
      name: `[E2E_TEST] Force brute ${ts}`,
      email,
    });
    await new ConvexHttpClient(convexUrl!).action(api.auth.signIn, {
      provider: "password",
      params: { email, password, flow: "signUp", inviteToken: token },
    });

    // Témoin : le bon mot de passe ouvre une session (sinon un refus plus bas
    // ne prouverait rien).
    expect(await ouvreUneSession(email, password, "signIn")).toBe(true);

    // L'attaque : des mots de passe faux par signUp, jusqu'au plafond.
    for (let i = 0; i < MAX_ECHECS_PAR_HEURE; i++) {
      expect(await ouvreUneSession(email, `mauvais-${i}-12345`, "signUp")).toBe(
        false,
      );
    }

    // Le compte est verrouillé : même le BON mot de passe est refusé, par
    // signUp (le trou d'avant 0.0.99) comme par signIn (compteur partagé).
    expect(await ouvreUneSession(email, password, "signUp")).toBe(false);
    expect(await ouvreUneSession(email, password, "signIn")).toBe(false);
  });
});
