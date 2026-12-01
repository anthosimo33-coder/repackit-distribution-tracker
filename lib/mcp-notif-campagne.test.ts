import { describe, expect, it } from "vitest";
import { attentionNotif, DOMAINE_SCRIPTS } from "../convex/mcpWritesScripts";
import { OUTILS_DEFAISABLES } from "../convex/mcpDefaire";

/**
 * La notif d'une campagne par Claude (`activer_briques` role notif,
 * `allumer_notif`). Allumée sans notif active, le serveur refuse TOUTE
 * assignation de la campagne (ERR_NO_ACTIVE_NOTIF) : la réponse de l'outil doit
 * le dire, sinon Claude annonce « fait » sur une campagne qui ne s'assigne plus.
 * Notifs à la forme de la prod (emojis, guillemets, ids Convex).
 */
const notif = (_id: string, content: string, active: boolean) => ({
  _id,
  kind: "notif",
  active,
  content,
  createdAt: 1_764_590_000_000,
});
const YANIS_OFF = notif("kd7n1aaaaaaaaaaaaaaaaaaaaaaaaaaa", "Yanis : « t'es où ? » 👀", false);
const MAMAN_ON = notif("kd7n2bbbbbbbbbbbbbbbbbbbbbbbbbbb", "Maman : rappelle-moi stp", true);

describe("attentionNotif — ce que la réponse dit de la campagne après le geste", () => {
  it("allumée sans notif active : l'assignation refusée est dite, quel que soit le geste", () => {
    for (const notifsEnJeu of [true, false]) {
      const a = attentionNotif({ notifEnabled: true }, [YANIS_OFF], notifsEnJeu);
      expect(a).toContain("ERR_NO_ACTIVE_NOTIF");
      expect(a).toContain("`activer_briques`, role notif");
    }
  });

  it("allumée avec une notif active : rien à signaler", () => {
    expect(attentionNotif({ notifEnabled: true }, [YANIS_OFF, MAMAN_ON], true)).toBeUndefined();
  });

  it("éteinte : dit que les notifs ne partent pas, seulement quand le geste porte sur des notifs", () => {
    expect(attentionNotif({}, [MAMAN_ON], true)).toContain("`allumer_notif`");
    expect(attentionNotif({ notifEnabled: false }, [MAMAN_ON], false)).toBeUndefined();
  });
});

describe("allumer_notif — un outil d'écriture des scripts, défaisable", () => {
  it("déclaré dans le domaine scripts, avec le droit de l'écran de la campagne", () => {
    const outil = DOMAINE_SCRIPTS.outils.find((t) => t.name === "allumer_notif");
    expect(outil?.inputSchema.required).toEqual(["campagne", "allumee"]);
    expect(DOMAINE_SCRIPTS.droits.allumer_notif).toBe("scripts.manage");
    expect(OUTILS_DEFAISABLES.has("allumer_notif")).toBe(true);
  });

  it("activer_briques annonce le rôle notif à Claude", () => {
    const outil = DOMAINE_SCRIPTS.outils.find((t) => t.name === "activer_briques");
    const role = (outil?.inputSchema.properties as Record<string, { description: string }>).role;
    expect(role.description).toContain("notif");
  });
});
