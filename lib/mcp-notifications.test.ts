import { describe, expect, it } from "vitest";
import {
  basculer,
  designerEvenement,
  DOMAINE_NOTIFICATIONS,
  etatDesNotifications,
  evenementDe,
  extraitTelegram,
  texteTelegram,
} from "../convex/mcpNotifications";
import { DOMAINES_ECRITURE } from "../convex/mcpWriteDomains";
import { NON_DEFAISABLE, OUTILS_DEFAISABLES } from "../convex/mcpDefaire";
import { TELEGRAM_MAX_CHARS, withProjectTag } from "../convex/notifyApi";
import { MCP_WRITE_SCOPES } from "../convex/functions";
import { NOTIFICATION_EVENTS, type NotificationEventDef } from "../convex/notificationEvents";

/**
 * `regler_notifications` — les notifications Telegram de l'équipe, par Claude.
 * Listes à la forme de la prod (lues le 04/12/2026) : Snytch a 13 événements
 * allumés, BLUSH 11 ; l'ordre en base est celui du catalogue.
 */
const SNYTCH = [
  "video_submitted",
  "video_resubmitted",
  "video_approved",
  "video_rejected",
  "publication_confirmed",
  "publication_late",
  "whop_dispute",
  "whop_renewal_failed",
  "digest_overdue_missions",
  "digest_warmup_ready",
  "digest_recrues_a_trancher",
  "evening_unpublished",
  "sync_failures",
];

describe("designer un événement — par sa clé ou son libellé d'écran", () => {
  it("par la clé, telle quelle", () => {
    const r = evenementDe("whop_dispute");
    expect(r.ok && r.evenement.label).toBe("Litige bancaire Whop");
  });

  it("par le libellé, sans accents ni casse, guillemets français compris", () => {
    for (const d of ["Recrues à trancher", "recrues a trancher", "« Recrues à trancher »"]) {
      const r = evenementDe(d);
      expect(r.ok && r.evenement.key, d).toBe("digest_recrues_a_trancher");
    }
  });

  it("un libellé exact l'emporte sur un libellé qui le contient (« Vidéo soumise » ≠ « Vidéo re-soumise »)", () => {
    const r = evenementDe("Vidéo soumise");
    expect(r.ok && r.evenement.key).toBe("video_submitted");
  });

  it("un morceau porté par plusieurs : refus qui cite les candidats, jamais deviné", () => {
    const r = evenementDe("vidéo");
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.refus).toContain("désigne plusieurs événements");
      expect(r.refus).toContain("« Vidéo re-soumise »");
    }
  });

  it("inconnu : refus qui liste tout le catalogue", () => {
    const r = evenementDe("Nouvelle vente");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.refus).toContain(`« ${NOTIFICATION_EVENTS[0].label} »`);
  });

  it("« Message d’un créateur » à l'apostrophe typographique désigne le libellé à l'apostrophe droite", () => {
    // Le vrai catalogue (depuis #581) : c'est la demande qui a fait naître l'outil.
    for (const d of ["Message d’un créateur", "« Message d'un créateur »", "creator_message"]) {
      const r = evenementDe(d);
      expect(r.ok && r.evenement.key, d).toBe("creator_message");
    }
    // Et sur un catalogue figé, pour que le test ne dépende pas du libellé du jour
    // (sans l'événement réel : il y serait en double, donc ambigu).
    const catalogue = [
      ...NOTIFICATION_EVENTS.filter((e) => e.key !== ("creator_message" as string)),
      {
        key: "creator_message",
        kind: "immediate",
        label: "Message d'une créatrice",
        hint: "Une créatrice écrit sur le fil d'une mission.",
      } as unknown as NotificationEventDef,
    ];
    for (const d of ["Message d’une créatrice", "message d'une creatrice", "creator_message"]) {
      const r = designerEvenement(catalogue, d);
      expect(r.ok && r.evenement.key, d).toBe("creator_message");
    }
  });
});

describe("basculer — seuls les événements demandés changent", () => {
  it("allumer : ajoute ce qui était éteint, à sa place dans l'ordre du catalogue", () => {
    const { apres, changes } = basculer(SNYTCH, ["digest_pay_cycles"], true);
    expect(changes).toEqual(["digest_pay_cycles"]);
    expect(apres).toHaveLength(14);
    expect(apres.indexOf("digest_pay_cycles")).toBe(apres.indexOf("digest_overdue_missions") + 1);
    // Rien d'autre n'a bougé.
    expect(apres.filter((k) => k !== "digest_pay_cycles")).toEqual(SNYTCH);
  });

  it("déjà dans l'état demandé : aucun changement (doublons demandés comptés une fois)", () => {
    expect(basculer(SNYTCH, ["video_submitted"], true).changes).toEqual([]);
    expect(basculer(SNYTCH, ["digest_pay_cycles", "digest_pay_cycles"], true).changes).toEqual(["digest_pay_cycles"]);
    expect(basculer(SNYTCH, ["digest_pay_cycles"], false).changes).toEqual([]);
  });

  it("éteindre : retire seulement ceux demandés", () => {
    const { apres, changes } = basculer(SNYTCH, ["sync_failures", "video_approved"], false);
    expect(changes).toEqual(["sync_failures", "video_approved"]);
    expect(apres).toEqual(SNYTCH.filter((k) => k !== "sync_failures" && k !== "video_approved"));
  });

  it("aller-retour : défaire (bascule inverse des changés) rend la liste d'avant", () => {
    const aller = basculer(SNYTCH, ["digest_pay_cycles", "video_submitted"], true);
    expect(basculer(aller.apres, aller.changes, false).apres).toEqual(SNYTCH);
  });

  it("une clé inconnue déjà en base est écartée, comme à l'écran", () => {
    expect(basculer(["video_submitted", "cle_retiree"], ["whop_dispute"], true).apres).toEqual([
      "video_submitted",
      "whop_dispute",
    ]);
  });
});

describe("état — chaque événement du catalogue, allumé ou non", () => {
  it("dans l'ordre de l'écran, avec son genre", () => {
    const etat = etatDesNotifications(SNYTCH);
    expect(etat).toHaveLength(NOTIFICATION_EVENTS.length);
    expect(etat.find((e) => e.cle === "video_submitted")).toEqual({
      evenement: "Vidéo soumise",
      cle: "video_submitted",
      genre: "immédiate",
      allumee: true,
    });
    expect(etat.find((e) => e.cle === "digest_pay_cycles")?.allumee).toBe(false);
    expect(etatDesNotifications(undefined).every((e) => !e.allumee)).toBe(true);
  });
});

describe("regler_notifications — un domaine d'écriture à lui, défaisable", () => {
  it("son propre interrupteur, le droit de l'écran Notifications", () => {
    expect(MCP_WRITE_SCOPES).toContain("notifications");
    expect(DOMAINES_ECRITURE).toContain(DOMAINE_NOTIFICATIONS);
    expect(DOMAINE_NOTIFICATIONS.scope).toBe("notifications");
    expect(DOMAINE_NOTIFICATIONS.droits.regler_notifications).toBe("notifications.manage");
    expect(OUTILS_DEFAISABLES.has("regler_notifications")).toBe(true);
    // Aucun autre domaine ne l'expose : ouvrir les missions n'ouvre pas les notifications.
    const ailleurs = DOMAINES_ECRITURE.filter((d) => d !== DOMAINE_NOTIFICATIONS && d.outils.some((t) => t.name === "regler_notifications"));
    expect(ailleurs).toEqual([]);
  });

  it("la description nomme chaque événement du catalogue", () => {
    const [outil] = DOMAINE_NOTIFICATIONS.outils;
    for (const e of NOTIFICATION_EVENTS) expect(outil.description).toContain(`« ${e.label} »`);
  });
});

/**
 * `envoyer_telegram` — un texte libre dans le groupe de l'équipe (le bilan du
 * lundi de la routine, 14/12/2026). Récap fictif, à la forme de celui que la
 * routine produit (montants compris).
 */
const RECAP = [
  "**Bilan — semaine du 02/02 au 08/02**",
  "Revenu net 1 234,56 € (+12,5 %), marge 789,01 € (+20,3 %).",
  "Léa : 41 % des vues ; son post du 03/02 fait 120 000 vues.",
  "Porte ouverte : Nina (@nina.demo), 9 000 vues.",
  "À couper : le marché test (retour 0,40×) & le hook « regarde ça ».",
].join("\n");

describe("envoyer_telegram — le texte tel qu'il part", () => {
  it("le récap passe : gras rendu, & < > échappés, pseudos gardés", () => {
    const r = texteTelegram(RECAP, "Snytch");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.texte.startsWith("<b>Bilan — semaine du 02/02 au 08/02</b>\n")).toBe(true);
    expect(r.texte).toContain("(@nina.demo)");
    expect(r.texte).toContain("le marché test (retour 0,40×) &amp; le hook");
    expect(texteTelegram("si a < b > c", "Snytch")).toEqual({ ok: true, texte: "si a &lt; b &gt; c" });
  });

  it("une adresse email ne part jamais", () => {
    const r = texteTelegram("Écrire à prenom.nom@example.com pour la paie", "Snytch");
    expect(r.ok).toBe(false);
    expect(!r.ok && r.refus).toContain("adresse email");
    expect(texteTelegram("Compte @compte_demo, voir « @lea.demo »", "Snytch").ok).toBe(true);
  });

  it("vide : refusé", () => {
    expect(texteTelegram("  \n ", "Snytch").ok).toBe(false);
  });

  it("trop long, nom du projet compris : refusé (jamais tronqué en silence)", () => {
    const tag = withProjectTag("Snytch", "").length;
    const pile = "x".repeat(TELEGRAM_MAX_CHARS - tag);
    expect(texteTelegram(pile, "Snytch").ok).toBe(true);
    const r = texteTelegram(pile + "x", "Snytch");
    expect(r.ok).toBe(false);
    expect(!r.ok && r.refus).toContain(`${TELEGRAM_MAX_CHARS + 1} caractères`);
    // L'échappement compte : « & » pèse 5 caractères une fois mis en forme.
    expect(texteTelegram("&".repeat(Math.floor((TELEGRAM_MAX_CHARS - tag) / 5) + 1), "Snytch").ok).toBe(false);
  });

  it("l'extrait du journal : la 1re ligne, sans gras, 90 caractères au plus", () => {
    expect(extraitTelegram(RECAP)).toBe("Bilan — semaine du 02/02 au 08/02");
    expect(extraitTelegram("a".repeat(200))).toHaveLength(88);
  });
});

describe("envoyer_telegram — dans le domaine Notifications, non défaisable", () => {
  it("même interrupteur et même droit que l'écran Notifications", () => {
    expect(DOMAINE_NOTIFICATIONS.outils.map((t) => t.name)).toContain("envoyer_telegram");
    expect(DOMAINE_NOTIFICATIONS.droits.envoyer_telegram).toBe("notifications.manage");
    const ailleurs = DOMAINES_ECRITURE.filter((d) => d !== DOMAINE_NOTIFICATIONS && d.outils.some((t) => t.name === "envoyer_telegram"));
    expect(ailleurs).toEqual([]);
  });

  it("ne se défait pas, avec sa raison", () => {
    expect(OUTILS_DEFAISABLES.has("envoyer_telegram")).toBe(false);
    expect(NON_DEFAISABLE.envoyer_telegram).toContain("ne se reprend pas");
  });
});
