import { describe, expect, it } from "vitest";
import { syncCause, syncStatus, type SyncErrorRow } from "../convex/posthogSyncStatus";

const KEY_403 = "HTTP 403: Personal API key found in request Authorization header is invalid.";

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
  it("aucune erreur : ok", () => {
    const s = syncStatus([], 38);
    expect(s.state).toBe("ok");
    expect(s.failures).toEqual([]);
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

    expect(s.failures[0].keys).toHaveLength(38);
    expect(s.failures[0].oldestOkAt).toBe(1000);
    // La réponse brute, sans le préfixe d'agrégat.
    expect(s.failures[0].detail).toBe(KEY_403);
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
    expect(s.failures).toHaveLength(1);
    expect(s.failures[0].keys).toEqual(["abArms", "abOffers"]);
    // La date la plus ANCIENNE du groupe : on ne rajeunit jamais un chiffre.
    expect(s.failures[0].oldestOkAt).toBe(1500);
    expect(s.total).toBe(38);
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
    expect(s.failures[0].oldestOkAt).toBeNull();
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
