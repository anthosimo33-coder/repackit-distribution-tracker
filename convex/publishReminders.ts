import { escapeHtml, p as para } from "./emailApi";
import type { PublishDayCopy } from "./emailMessages";
import { localeOrDefault } from "./locales";

/**
 * RAPPELS DU JOUR DE PUBLICATION — e-mail, à l'heure de la créatrice.
 *
 *  - 9 h : « Aujourd'hui tu publies « … » sur TikTok et Instagram » ;
 *  - 20 h : s'il manque encore un lien, « il manque le lien Instagram ».
 *
 * POURQUOI 20 H. La publication se fait une plateforme à la fois
 * (`publishOneTarget`) : TikTok à 18 h, Instagram « ce soir ». L'écran le
 * promet (« on te le rappelle à 20:00 si le lien n'est pas là ») ; c'est ce
 * rappel qui tient la promesse — et la vidéo ne compte pour la paie qu'au
 * dernier lien, donc un lien oublié est de l'argent qui attend.
 *
 * Seules les missions `to_publish` prévues AUJOURD'HUI (jour de la créatrice)
 * sont concernées : une vidéo pas encore validée n'est pas publiable, et le
 * retard a déjà son rappel (deadline). Un rappel de chaque sorte par mission
 * (marqueurs `publishDayReminderSentAt` / `publishEveningReminderSentAt`).
 *
 * Module PUR (aucun import `_generated`) : testé en vitest
 * (lib/publish-reminders.test.ts).
 */

export type PublishReminderKind = "morning" | "evening";

export const MORNING_HOUR = 9;
export const EVENING_HOUR = 20;

/** Fuseau d'une créatrice qui n'en a aucun : celui de l'équipe. */
export const FALLBACK_ZONE = "Europe/Paris";

/**
 * Heure (0-23) d'un instant dans un fuseau, ou `null` si le runtime ne sait pas
 * la calculer. `null` plutôt qu'un repli : le cron horaire envoie quand l'heure
 * correspond ; en cas de doute, on n'envoie pas (cf `parisHour`).
 */
export function localHour(ms: number, timeZone: string): number | null {
  try {
    const h = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour: "2-digit",
      hour12: false,
    }).format(new Date(ms));
    const n = Number(h);
    // « 24 » existe chez certains moteurs pour minuit.
    if (n === 24) return 0;
    return Number.isInteger(n) && n >= 0 && n <= 23 ? n : null;
  } catch {
    return null;
  }
}

/** Le rappel que cette heure déclenche, ou aucun. */
export function reminderKindAt(hour: number | null): PublishReminderKind | null {
  if (hour === MORNING_HOUR) return "morning";
  if (hour === EVENING_HOUR) return "evening";
  return null;
}

export interface PublishReminderTarget {
  /** `Id<"assignments">`, typé en string : ce module ne lit pas `_generated`. */
  assignmentId: string;
  email: string;
  name: string;
  locale: string | null;
  missionLabel: string | null;
  /** Plateformes SANS lien, dans l'ordre des cibles. */
  missing: string[];
  kind: PublishReminderKind;
}

export interface PublishReminderGroup<T extends PublishReminderTarget> {
  email: string;
  name: string;
  locale: string | null;
  kind: PublishReminderKind;
  items: T[];
}

/**
 * UN e-mail par créatrice et par sorte de rappel : trois missions du jour,
 * c'est un message qui les liste, pas trois. Clé d'e-mail insensible à la casse.
 */
export function groupPublishReminders<T extends PublishReminderTarget>(
  targets: readonly T[],
): PublishReminderGroup<T>[] {
  const out = new Map<string, PublishReminderGroup<T>>();
  for (const t of targets) {
    const key = `${t.kind}:${t.email.trim().toLowerCase()}`;
    const g = out.get(key);
    if (g) g.items.push(t);
    else out.set(key, { email: t.email, name: t.name, locale: t.locale, kind: t.kind, items: [t] });
  }
  return [...out.values()];
}

/** « TikTok et Instagram », dans la langue de la créatrice. */
export function joinPlatforms(platforms: readonly string[], locale: unknown): string {
  try {
    return new Intl.ListFormat(localeOrDefault(locale), { type: "conjunction" }).format(platforms);
  } catch {
    return platforms.join(", ");
  }
}

export interface PublishReminderEmail {
  subject: string;
  bodyHtml: string;
  ctaLabel: string;
  ctaUrl: string;
}

export function buildPublishReminderEmail<T extends PublishReminderTarget>(
  g: PublishReminderGroup<T>,
  copy: PublishDayCopy,
  appBaseUrl: string,
): PublishReminderEmail {
  const n = g.items.length;
  const greeting = para(copy.greeting(escapeHtml(g.name)));
  const ctaUrl =
    n > 1 ? `${appBaseUrl}/app/missions` : `${appBaseUrl}/app/assignments/${g.items[0].assignmentId}`;
  const strong = (t: T) =>
    `<strong>${escapeHtml(t.missionLabel === null ? copy.fallbackMission : copy.quote(t.missionLabel))}</strong>`;
  const platformsOf = (t: T) => escapeHtml(joinPlatforms(t.missing, g.locale));

  if (n === 1) {
    const t = g.items[0];
    const k = t.missing.length;
    if (g.kind === "morning") {
      return {
        subject: copy.morningSubject(1, t.missionLabel),
        bodyHtml: greeting + para(copy.morningBody(strong(t), platformsOf(t))) + para(copy.morningHint(k)),
        ctaLabel: copy.ctaLabel(1),
        ctaUrl,
      };
    }
    return {
      subject: copy.eveningSubject(1, joinPlatforms(t.missing, g.locale), k),
      bodyHtml: greeting + para(copy.eveningBody(strong(t), platformsOf(t), k)) + para(copy.eveningHint),
      ctaLabel: copy.ctaLabel(1),
      ctaUrl,
    };
  }

  const lignes = g.items
    .map((t) => `<li style="margin:0 0 6px">${strong(t)} — ${platformsOf(t)}</li>`)
    .join("");
  const list = `<ul style="margin:0 0 12px;padding-left:20px">${lignes}</ul>`;
  return g.kind === "morning"
    ? {
        subject: copy.morningSubject(n, null),
        bodyHtml: greeting + para(copy.morningIntro) + list + para(copy.morningHint(2)),
        ctaLabel: copy.ctaLabel(n),
        ctaUrl,
      }
    : {
        subject: copy.eveningSubject(n, "", 0),
        bodyHtml: greeting + para(copy.eveningIntro) + list + para(copy.eveningHint),
        ctaLabel: copy.ctaLabel(n),
        ctaUrl,
      };
}
