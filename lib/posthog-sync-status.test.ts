import { describe, expect, it } from "vitest";
import { syncCause, syncNotice, syncStatus, type SyncErrorRow } from "./posthog-sync-status";

const KEY_403 = "HTTP 403: Personal API key found in request Authorization header is invalid.";
const fmt = (ms: number) => `T${ms}`;

describe("syncCause", () => {
  it.each([
    [KEY_403, "cle"],
    [`abExperiment: ${KEY_403}`, "cle"],
    ["HTTP 401: Invalid personal API key.", "cle"],
    ["rate_limited (429)", "quota"],
    ["délai dépassé : la requête tournait encore chez PostHog après 60 s", "delai"],
    ["HTTP 504: Query exceeded max execution time", "delai"],
    ["network: fetch failed", "reseau"],
    ["HTTP 502 Bad Gateway", "panne"],
    ["shape: cannot read properties of undefined", "autre"],
    ["réponse PostHog illisible (JSON invalide)", "autre"],
  ])("%s → %s", (message, cause) => {
    expect(syncCause(message)).toBe(cause);
  });
});

describe("syncStatus", () => {
  it("aucune erreur : ok, pas de bandeau", () => {
    const s = syncStatus([], 38);
    expect(s.state).toBe("ok");
    expect(syncNotice(s, "POSTHOG_API_KEY_SNYTCH", fmt)).toBeNull();
  });

  it("cas du 09/12 : 38 agrégats en 403, dont 5 préfixés → UN groupe « clé », échec total", () => {
    const errors: SyncErrorRow[] = [
      ...Array.from({ length: 33 }, (_, i) => ({ key: `k${i}`, message: KEY_403, okAt: 1000 })),
      ...Array.from({ length: 5 }, (_, i) => ({
        key: `ab${i}`,
        message: `abExperiment: ${KEY_403}`,
        okAt: 1000,
      })),
    ];
    const s = syncStatus(errors, 38);
    expect(s.state).toBe("failed");
    expect(s.failures).toHaveLength(1);
    expect(s.failures[0].cause).toBe("cle");

    const n = syncNotice(s, "POSTHOG_API_KEY_SNYTCH", fmt)!;
    expect(n.titre).toBe("Synchro PostHog en échec");
    expect(n.groupes).toHaveLength(1);
    expect(n.groupes[0].titre).toBe("PostHog refuse la clé API");
    expect(n.groupes[0].portee).toBe("Les 38 agrégats PostHog datent du T1000.");
    expect(n.groupes[0].pourquoi).toContain("Query : Read");
    expect(n.groupes[0].quoiFaire).toBe(
      "Pour réparer : une nouvelle clé personnelle dans POSTHOG_API_KEY_SNYTCH, puis Actualiser.",
    );
    // La réponse brute, sans le préfixe d'agrégat.
    expect(n.groupes[0].detail).toBe(KEY_403);
    expect(n.aJour).not.toBeNull();
  });

  it("échec partiel : nomme les agrégats touchés, sur combien, et leur date", () => {
    const s = syncStatus(
      [
        { key: "abArms", message: "rate_limited (429)", okAt: 2000 },
        { key: "abOffers", message: "rate_limited (429)", okAt: 1500 },
      ],
      38,
    );
    expect(s.state).toBe("partial");
    const n = syncNotice(s, "POSTHOG_API_KEY_SNYTCH", fmt)!;
    expect(n.titre).toBe("Synchro PostHog partielle");
    // La date la plus ANCIENNE du groupe : on ne rajeunit jamais un chiffre.
    expect(n.groupes[0].portee).toBe("2 agrégats sur 38 datent du T1500 : abArms, abOffers.");
    expect(n.aJour).toBeNull();
  });

  it("une date inconnue dans le groupe : on ne date pas le groupe", () => {
    const s = syncStatus(
      [
        { key: "a", message: KEY_403, okAt: 1000 },
        { key: "b", message: KEY_403, okAt: null },
      ],
      2,
    );
    expect(s.oldestOkAt).toBeNull();
    const n = syncNotice(s, null, fmt)!;
    expect(n.groupes[0].portee).toBe(
      "Les 2 agrégats PostHog ne sont plus à jour (dernière lecture réussie inconnue).",
    );
  });

  it("deux causes : un groupe chacune, le plus gros d'abord", () => {
    const s = syncStatus(
      [
        { key: "a", message: "network: fetch failed", okAt: 1 },
        { key: "b", message: "HTTP 502 Bad Gateway", okAt: 1 },
        { key: "c", message: "HTTP 502 Bad Gateway", okAt: 1 },
      ],
      10,
    );
    expect(s.failures.map((f) => f.cause)).toEqual(["panne", "reseau"]);
    expect(s.failedCount).toBe(3);
  });
});
