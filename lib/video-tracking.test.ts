import { describe, it, expect } from "vitest";
import { createTranslator } from "next-intl";
import fr from "../messages/fr.json";
import en from "../messages/en.json";
import {
  videoTrackingStatus,
  aggregateVideoStats,
  publishedAgo,
  videoGainShown,
  type TrackedVideoLike,
} from "./video-tracking";

describe("videoGainShown — le gain d'une vidéo compte son bonus", () => {
  it("forfait à 10 € + bonus de 10 € à 20 k vues : 20 €", () => {
    expect(videoGainShown(10, 10)).toBe(20);
  });
  it("sans bonus, le gain reste celui du moteur", () => {
    expect(videoGainShown(10, 0)).toBe(10);
  });
  it("le bonus passe au-dessus du plafond de 150 $", () => {
    expect(videoGainShown(150, 40)).toBe(190);
  });
  it("une vidéo en plus garde la part de fixe qu'elle reprend", () => {
    expect(videoGainShown(3.5, 10, 6.67)).toBe(20.17);
  });
  it("pas de gain (pas en ligne) : rien, même avec un bonus", () => {
    expect(videoGainShown(null, 10)).toBeNull();
  });
});

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 6, 15); // 2026-07-15

describe("videoTrackingStatus", () => {
  it("métriques remontées → suivi actif", () => {
    expect(videoTrackingStatus(true)).toBe("active");
  });
  it("aucune métrique (vidéo fraîche) → en cours de calcul", () => {
    expect(videoTrackingStatus(false)).toBe("pending");
  });
});

describe("aggregateVideoStats — récap (période)", () => {
  const inJuly = (ts: number) =>
    new Date(ts).toISOString().slice(0, 7) === "2026-07";
  const videos: TrackedVideoLike[] = [
    { publishedAt: Date.UTC(2026, 6, 2), views: 1000, gain: 12.5 },
    { publishedAt: Date.UTC(2026, 6, 10), views: null, gain: 1.67 }, // fraîche
    { publishedAt: Date.UTC(2026, 5, 20), views: 9999, gain: 150 }, // mois précédent
  ];

  it("compte / somme vues / somme gains sur la période uniquement", () => {
    const s = aggregateVideoStats(videos, inJuly);
    expect(s.onlineCount).toBe(2); // exclut la vidéo de juin
    expect(s.totalViews).toBe(1000); // vues nulles comptées 0
    expect(s.totalGain).toBe(14.17); // 12,5 + 1,67
  });

  it("aucune vidéo dans la période → zéros", () => {
    expect(aggregateVideoStats(videos, () => false)).toEqual({
      onlineCount: 0,
      totalViews: 0,
      totalGain: 0,
    });
  });

  it("somme des gains arrondie au centime", () => {
    const s = aggregateVideoStats(
      [
        { publishedAt: NOW, views: 1, gain: 0.1 },
        { publishedAt: NOW, views: 1, gain: 0.2 },
      ],
      () => true,
    );
    expect(s.totalGain).toBe(0.3);
  });
});

describe("publishedAgo", () => {
  it("aujourd'hui / hier / jours / semaines / mois / ans", () => {
    expect(publishedAgo(NOW, NOW)).toEqual({ unit: "today", count: 0 });
    expect(publishedAgo(NOW - DAY, NOW)).toEqual({ unit: "yesterday", count: 1 });
    expect(publishedAgo(NOW - 3 * DAY, NOW)).toEqual({ unit: "days", count: 3 });
    expect(publishedAgo(NOW - 8 * DAY, NOW)).toEqual({ unit: "weeks", count: 1 });
    expect(publishedAgo(NOW - 20 * DAY, NOW)).toEqual({ unit: "weeks", count: 2 });
    expect(publishedAgo(NOW - 45 * DAY, NOW)).toEqual({ unit: "months", count: 1 });
    expect(publishedAgo(NOW - 100 * DAY, NOW)).toEqual({ unit: "months", count: 3 });
    expect(publishedAgo(NOW - 800 * DAY, NOW)).toEqual({ unit: "years", count: 2 });
  });
  it("futur/clamp → aujourd'hui (jamais négatif)", () => {
    expect(publishedAgo(NOW + DAY, NOW)).toEqual({ unit: "today", count: 0 });
  });
});

describe("publishedAgo — la phrase, dans chaque langue", () => {
  // La phrase vit dans le catalogue : on la rend comme l'écran, par next-intl.
  // Avant, l'anglais lisait « Published il y a 3 jours ».
  const say = (locale: "fr" | "en", at: number) =>
    createTranslator({
      locale,
      messages: locale === "fr" ? fr : en,
      namespace: "portal.videos",
    })("publishedAgo", publishedAgo(at, NOW));

  it("en anglais, aucune unité ne retombe sur du français", () => {
    expect(say("en", NOW)).toBe("Published today");
    expect(say("en", NOW - DAY)).toBe("Published yesterday");
    expect(say("en", NOW - 3 * DAY)).toBe("Published 3 days ago");
    expect(say("en", NOW - 8 * DAY)).toBe("Published 1 week ago");
    expect(say("en", NOW - 45 * DAY)).toBe("Published 1 month ago");
    expect(say("en", NOW - 800 * DAY)).toBe("Published 2 years ago");
  });

  it("en français, la phrase d'avant est inchangée", () => {
    expect(say("fr", NOW)).toBe("Publié aujourd'hui");
    expect(say("fr", NOW - DAY)).toBe("Publié hier");
    expect(say("fr", NOW - 3 * DAY)).toBe("Publié il y a 3 jours");
    expect(say("fr", NOW - 20 * DAY)).toBe("Publié il y a 2 semaines");
    expect(say("fr", NOW - 100 * DAY)).toBe("Publié il y a 3 mois");
    expect(say("fr", NOW - 400 * DAY)).toBe("Publié il y a 1 an");
  });
});
