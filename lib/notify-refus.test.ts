import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";
import { deliver } from "../convex/notifications";
import type { NotifyConfig } from "../convex/notifyApi";
import {
  alertePermise,
  alerterRefus,
  DELAI_ENTRE_ALERTES_MS,
  destinatairesAlerte,
  emailDeRefus,
  estUnRefus,
  expliquerRefus,
  rendreAlerte,
  reserverAlerte,
} from "../convex/notifyRefus";

/**
 * Telegram refuse un envoi → les superadmins reçoivent un email, un par 24 h au
 * plus. Fin décembre 2026, le bot supprimé répondait 401 à chaque envoi et rien
 * ne le disait hors des journaux.
 */

type Handler = { _handler: (ctx: unknown, args: unknown) => Promise<unknown> };
const handler = (f: unknown) => (f as Handler)._handler;

const CFG: NotifyConfig = {
  token: "jeton-secret",
  chatId: "-1",
  appBaseUrl: "https://jarvia.example",
  projectName: "Snytch",
  projectSlug: "snytch",
};
const CORPS_401 = '{"ok":false,"error_code":401,"description":"Unauthorized"}';
const REFUS = {
  projet: "Snytch",
  slug: "snytch",
  evenement: "video_submitted",
  status: 401,
  erreur: `HTTP 401 ${CORPS_401}`,
};

/** Base en mémoire : la seule ligne de `notifyRefusAlertes`, et les comptes. */
function base(users: { role?: string; email?: string }[]) {
  const etat = { ligne: null as { _id: string; envoyeeLe: number } | null };
  const db = {
    query: (table: string) => ({
      first: async () => (table === "notifyRefusAlertes" ? etat.ligne : null),
      collect: async () => (table === "users" ? users : []),
    }),
    insert: async (_t: string, d: { envoyeeLe: number }) => {
      etat.ligne = { _id: "l1", ...d };
      return "l1";
    },
    patch: async (_id: string, d: { envoyeeLe: number }) => {
      etat.ligne = { _id: "l1", ...d };
    },
    delete: async () => {
      etat.ligne = null;
    },
  };
  const fonctions: Record<string, unknown> = {
    "notifyRefus:reserverAlerte": reserverAlerte,
    "notifyRefus:rendreAlerte": rendreAlerte,
    "notifyRefus:destinatairesAlerte": destinatairesAlerte,
  };
  const appeler = (ref: never, args: unknown) =>
    handler(fonctions[getFunctionName(ref)])({ db }, args);
  return { etat, ctx: { runMutation: appeler, runQuery: appeler } };
}

/** Remplace fetch : Resend répond `status`, et on garde ce qui lui est envoyé. */
function resend(status: () => number) {
  const recus: { to: string[]; subject: string; html: string }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: { body: string }) => {
      recus.push(JSON.parse(init.body));
      return new Response("{}", { status: status() });
    }),
  );
  return recus;
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("RESEND_API_KEY", "cle");
  vi.stubEnv("RESEND_FROM", "Jarvia <jarvia@exemple.fr>");
  vi.stubEnv("APP_BASE_URL", "https://jarvia.example");
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("ce qui compte comme un refus", () => {
  it("jeton mort, bot retiré, groupe introuvable : oui", () => {
    for (const s of [400, 401, 403, 404]) expect(estUnRefus(s), String(s)).toBe(true);
  });
  it("panne passagère ou pas de réponse : non", () => {
    for (const s of [undefined, 200, 408, 429, 500, 502]) expect(estUnRefus(s), String(s)).toBe(false);
  });
});

describe("deliver — un refus planifie l'alerte", () => {
  const envoyer = async (reponse: () => Promise<Response>) => {
    vi.stubGlobal("fetch", vi.fn(reponse));
    const runAfter = vi.fn<(...args: unknown[]) => Promise<string>>(async () => "id");
    const res = await deliver({ scheduler: { runAfter } } as never, CFG, "video_submitted", "x");
    return { res, runAfter };
  };

  it("401 : alerte planifiée avec le projet, l'événement et la réponse, sans le jeton", async () => {
    const { res, runAfter } = await envoyer(async () => new Response(CORPS_401, { status: 401 }));
    expect(res.ok).toBe(false);
    expect(runAfter).toHaveBeenCalledTimes(1);
    const [delai, ref, args] = runAfter.mock.calls[0];
    expect(delai).toBe(0);
    expect(getFunctionName(ref as never)).toBe("notifyRefus:alerterRefus");
    expect(args).toEqual(REFUS);
    expect(JSON.stringify(args)).not.toContain(CFG.token);
  });

  it("envoi accepté, 502 ou coupure réseau : aucune alerte", async () => {
    expect((await envoyer(async () => new Response("{}", { status: 200 }))).runAfter).not.toHaveBeenCalled();
    expect((await envoyer(async () => new Response("", { status: 502 }))).runAfter).not.toHaveBeenCalled();
    const coupure = await envoyer(async () => {
      throw new Error("fetch failed");
    });
    expect(coupure.res.ok).toBe(false);
    expect(coupure.runAfter).not.toHaveBeenCalled();
  });

  it("planification impossible : deliver ne jette toujours pas", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(CORPS_401, { status: 401 })));
    const runAfter = vi.fn(async () => {
      throw new Error("planificateur en panne");
    });
    await expect(
      deliver({ scheduler: { runAfter } } as never, CFG, "video_submitted", "x"),
    ).resolves.toMatchObject({ ok: false, reason: "send-failed" });
  });
});

describe("alerterRefus — un email par 24 h au plus, aux superadmins", () => {
  const COMPTES = [
    { role: "superadmin", email: "patron@exemple.fr" },
    { role: "member", email: "equipe@exemple.fr" },
    { email: "sans-role@exemple.fr" },
    { role: "superadmin", email: "e2e@repackit.test" },
    { role: "superadmin" },
  ];
  const alerter = (ctx: unknown) => handler(alerterRefus)(ctx, REFUS);

  it("n'écrit qu'aux superadmins, jamais à l'équipe ni aux comptes de test", async () => {
    const recus = resend(() => 200);
    expect(await alerter(base(COMPTES).ctx)).toEqual({ envoyes: 1 });
    expect(recus.map((m) => m.to)).toEqual([["patron@exemple.fr"]]);
  });

  it("dix refus de suite : un seul email ; 24 h plus tard, un deuxième", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-30T12:00:00Z"));
    const recus = resend(() => 200);
    const { ctx } = base(COMPTES);
    for (let i = 0; i < 10; i++) await alerter(ctx);
    expect(recus).toHaveLength(1);
    vi.setSystemTime(Date.now() + DELAI_ENTRE_ALERTES_MS - 1);
    await alerter(ctx);
    expect(recus).toHaveLength(1);
    vi.setSystemTime(Date.now() + 1);
    await alerter(ctx);
    expect(recus).toHaveLength(2);
  });

  it("email non parti : la réservation est rendue, le refus suivant réessaie", async () => {
    let status = 500;
    const recus = resend(() => status);
    const { ctx, etat } = base(COMPTES);
    expect(await alerter(ctx)).toEqual({ envoyes: 0 });
    expect(etat.ligne).toBeNull();
    status = 200;
    expect(await alerter(ctx)).toEqual({ envoyes: 1 });
    expect(recus).toHaveLength(2);
  });

  it("emails non configurés (dev, CI) : rien ne part, rien n'est réservé", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    const recus = resend(() => 200);
    const { ctx, etat } = base(COMPTES);
    expect(await alerter(ctx)).toEqual({ envoyes: 0 });
    expect(recus).toHaveLength(0);
    expect(etat.ligne).toBeNull();
  });

  it("jamais d'alerte avant : permise", () => {
    expect(alertePermise(null, 0)).toBe(true);
  });
});

describe("l'email dit quoi faire", () => {
  it("jeton refusé ou mal collé : @BotFather et la commande de prod", () => {
    for (const s of [401, 404]) {
      const { remede } = expliquerRefus(s, "");
      expect(remede).toContain("@BotFather");
      expect(remede).toContain("npx convex env set TELEGRAM_BOT_TOKEN --prod");
    }
  });

  it("bot retiré, groupe introuvable, message refusé : trois remèdes distincts", () => {
    const remedes = [
      expliquerRefus(403, "Forbidden: bot was kicked from the group chat"),
      expliquerRefus(400, "Bad Request: chat not found"),
      expliquerRefus(400, "Bad Request: can't parse entities"),
    ].map((r) => r.remede);
    expect(remedes[0]).toContain("Remets le bot dans le groupe");
    expect(remedes[1]).toContain("identifiant du groupe");
    expect(remedes[2]).toContain("Envoie un test");
  });

  it("lien vers l'écran du projet, contenu échappé, pas de signature d'Anthony", () => {
    const { html } = emailDeRefus({ ...REFUS, projet: "A&B <x>" }, "https://jarvia.example");
    expect(html).toContain('href="https://jarvia.example/admin/snytch/notifications"');
    expect(html).toContain("A&amp;B &lt;x&gt;");
    expect(html).toContain("&quot;error_code&quot;:401");
    expect(html).not.toContain(">Anthony<");
  });
});
