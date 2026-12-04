import { localeOrDefault, type Locale } from "./locales";

/**
 * CATALOGUE DES E-MAILS — côté serveur, et il ne peut pas en être autrement.
 *
 * next-intl ne sert PAS les e-mails : ils partent du runtime Convex, qui
 * n'importe rien hors de `convex/` (règle A6) et n'a ni requête HTTP, ni cookie,
 * ni `Accept-Language`. La chaîne de résolution habituelle n'a donc aucun de ses
 * maillons ici — la langue arrive en argument, depuis la fiche du DESTINATAIRE,
 * et le défaut doit être explicite (`localeOrDefault`).
 *
 * Les e-mails sont traduits dans les QUATRE langues livrées (fr, en, es, pt) :
 * INVITE, PASSWORD_RESET, APPROVED, REJECTED, PAID, REVERTED, ASSIGNED, NUDGE,
 * REMINDER, CANCELLED, PUBLISH_DAY. Le type `Record<Locale, …>` refuse de compiler une langue oubliée.
 *
 * L'invitation compte double : c'est le premier contact d'un créateur étranger,
 * reçu AVANT sa première connexion — donc avant tout écran, avant tout
 * `NEXT_LOCALE`. En français, le parcours est perdu au premier geste.
 *
 * Les valeurs anglaises, espagnoles et portugaises sont de VRAIES traductions :
 * ces e-mails doivent être lisibles par quelqu'un qui ne parle pas français.
 *
 * ⚠️ RIEN NE SURVEILLE CE FICHIER. Il est hors de la clôture d'imports (le
 * runtime Convex n'est jamais importé côté client, règle A6), donc hors du
 * périmètre généré : le type impose une branche par langue, mais y recopier du
 * français ne casse AUCUN test et n'allume AUCUNE garde. Toute PR qui touche
 * ce fichier se relit langue par langue, à la main.
 * Voir `I18N_STATUS.md` §11.7 — dette identifiée : étendre les règles de
 * catalogue (parité des clés, `en` ≠ `fr`) à ces `Record<Locale, …>`.
 */

export interface InviteEmailCopy {
  subject: string;
  greeting: (name: string) => string;
  intro: string;
  linkHint: string;
  ctaLabel: string;
  footerNote: string;
}

const INVITE: Record<Locale, InviteEmailCopy> = {
  fr: {
    subject: "Bienvenue chez Jarvia 👋",
    greeting: (name) => `Salut ${name},`,
    intro:
      "Ton espace créateur est prêt. Tu y retrouveras tes missions, tes vidéos " +
      "et tes gains, tout au même endroit.",
    linkHint:
      "Le lien ci-dessous te permet de choisir ton mot de passe et de commencer.",
    ctaLabel: "Activer mon accès",
    footerNote:
      "Le lien est personnel et à usage unique. S'il a expiré, écris-moi et je t'en renvoie un.",
  },
  en: {
    subject: "Welcome to Jarvia 👋",
    greeting: (name) => `Hi ${name},`,
    intro:
      "Your creator space is ready. You'll find your assignments, your videos " +
      "and your earnings all in one place.",
    linkHint:
      "Use the link below to choose your password and get started.",
    ctaLabel: "Activate my access",
    footerNote:
      "This link is personal and can only be used once. If it has expired, just write to me and I'll send you a new one.",
  },
  es: {
    subject: "Te damos la bienvenida a Jarvia 👋",
    greeting: (name) => `Hola ${name}:`,
    intro:
      "Tu espacio de creador está listo. Ahí encontrarás tus misiones, tus vídeos " +
      "y tus ganancias, todo en un mismo lugar.",
    linkHint:
      "Con el enlace de abajo puedes elegir tu contraseña y empezar.",
    ctaLabel: "Activar mi acceso",
    footerNote:
      "El enlace es personal y de un solo uso. Si ha caducado, escríbeme y te envío uno nuevo.",
  },
  pt: {
    subject: "Boas-vindas à Jarvia 👋",
    greeting: (name) => `Oi ${name},`,
    intro:
      "Seu espaço de criador está pronto. Lá você encontra suas missões, seus vídeos " +
      "e seus ganhos, tudo no mesmo lugar.",
    linkHint:
      "Pelo link abaixo você escolhe sua senha e já pode começar.",
    ctaLabel: "Ativar meu acesso",
    footerNote:
      "O link é pessoal e só pode ser usado uma vez. Se ele expirou, me escreva que eu envio outro.",
  },
};

export function inviteEmailCopy(locale: unknown): InviteEmailCopy {
  return INVITE[localeOrDefault(locale)];
}

/** « Mot de passe oublié » — `name` null quand le compte n'a pas de fiche
 *  créatrice (admin, manager) : la formule de salut se passe alors du prénom. */
export interface PasswordResetEmailCopy {
  subject: string;
  greeting: (name: string | null) => string;
  intro: string;
  ctaLabel: string;
  footerNote: string;
}

const PASSWORD_RESET: Record<Locale, PasswordResetEmailCopy> = {
  fr: {
    subject: "Réinitialise ton mot de passe Jarvia",
    greeting: (name) => (name ? `Salut ${name},` : "Salut,"),
    intro:
      "Tu as demandé à changer ton mot de passe. Le bouton ci-dessous te " +
      "permet d'en choisir un nouveau.",
    ctaLabel: "Choisir un nouveau mot de passe",
    footerNote:
      "Le lien est valable 1 heure et ne sert qu'une fois. Si tu n'as rien " +
      "demandé, ignore ce message : ton mot de passe actuel reste valable.",
  },
  en: {
    subject: "Reset your Jarvia password",
    greeting: (name) => (name ? `Hi ${name},` : "Hi,"),
    intro:
      "You asked to change your password. Use the button below to choose a " +
      "new one.",
    ctaLabel: "Choose a new password",
    footerNote:
      "This link is valid for 1 hour and can only be used once. If you didn't " +
      "ask for this, ignore this email: your current password still works.",
  },
  es: {
    subject: "Restablece tu contraseña de Jarvia",
    greeting: (name) => (name ? `Hola ${name}:` : "Hola:"),
    intro:
      "Pediste cambiar tu contraseña. Con el botón de abajo puedes elegir una " +
      "nueva.",
    ctaLabel: "Elegir una nueva contraseña",
    footerNote:
      "El enlace es válido durante 1 hora y solo se puede usar una vez. Si no " +
      "lo pediste, ignora este correo: tu contraseña actual sigue funcionando.",
  },
  pt: {
    subject: "Redefina sua senha da Jarvia",
    greeting: (name) => (name ? `Oi ${name},` : "Oi,"),
    intro:
      "Você pediu para trocar sua senha. Pelo botão abaixo você escolhe uma " +
      "nova.",
    ctaLabel: "Escolher uma nova senha",
    footerNote:
      "O link vale por 1 hora e só pode ser usado uma vez. Se você não pediu " +
      "isso, ignore este e-mail: sua senha atual continua valendo.",
  },
};

export function passwordResetEmailCopy(locale: unknown): PasswordResetEmailCopy {
  return PASSWORD_RESET[localeOrDefault(locale)];
}

// ─── Mise en forme, côté serveur ─────────────────────────────────────────────

/**
 * Date COURTE et déterministe, sans `Intl` : le runtime Convex n'a ni fuseau de
 * requête ni garantie d'ICU complet, et ces dates partent dans des e-mails qui
 * doivent être identiques d'un run à l'autre. UTC délibéré (cf convex/dateFr.ts,
 * dont c'est aussi la règle pour les e-mails).
 *
 * ⚠️ L'ORDRE DES CHAMPS CHANGE avec la langue, et c'est tout l'enjeu :
 * « 03/09/2026 » se lit 3 septembre en français et 9 mars en anglais US. Les
 * deux sont plausibles, aucune erreur n'est visible — une créatrice US pouvait
 * rendre sa vidéo six mois trop tard sans que personne ne comprenne pourquoi.
 */
export function emailDate(ms: number, locale: unknown): string {
  const d = new Date(ms);
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const yyyy = d.getUTCFullYear();
  // Seul l'anglais US met le mois en tête ; es et pt s'écrivent comme le français.
  return localeOrDefault(locale) === "en"
    ? `${mm}/${dd}/${yyyy}`
    : `${dd}/${mm}/${yyyy}`;
}

/**
 * Montant. Le SYMBOLE vient de la TRANSACTION, jamais de la langue : c'est la
 * devise de la row payée (celle de la créatrice — cf convex/payCurrency). Absente
 * ⇒ le dollar, seule devise de paie avant les barèmes en devise. Seule la mise en
 * forme suit la langue : « 1 234,56 $ » contre « $1,234.56 ».
 */
export function emailAmount(
  n: number,
  locale: unknown,
  currency?: string | null,
): string {
  const rounded = Math.round(n * 100) / 100;
  const [int, dec] = rounded.toFixed(2).split(".");
  const l = localeOrDefault(locale);
  const code = currency?.trim().toLowerCase() || "usd";
  if (code === "eur") {
    // L'euro s'écrit de la même façon partout en Europe, symbole après le
    // nombre ; seul l'anglais le met devant.
    if (l === "en") {
      const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
      return dec === "00" ? `€${grouped}` : `€${grouped}.${dec}`;
    }
    const sep = l === "fr" ? " " : ".";
    const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, sep);
    return dec === "00" ? `${grouped} €` : `${grouped},${dec} €`;
  }
  if (code !== "usd") {
    // Une autre devise : le code ISO, sans deviner de symbole.
    const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, l === "en" ? "," : " ");
    const sepDec = l === "en" ? "." : ",";
    return `${dec === "00" ? grouped : `${grouped}${sepDec}${dec}`} ${code.toUpperCase()}`;
  }
  if (l === "en") {
    const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return dec === "00" ? `$${grouped}` : `$${grouped}.${dec}`;
  }
  if (l === "es" || l === "pt") {
    // « US$ » : en espagnol comme en portugais du Brésil, « $ » seul se lit
    // aussi comme la devise locale (peso, real). Groupement par point.
    const dotted = int.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
    const n = dec === "00" ? dotted : `${dotted},${dec}`;
    return l === "pt" ? `US$ ${n}` : `${n} US$`;
  }
  const spaced = int.replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  return dec === "00" ? `${spaced} $` : `${spaced},${dec} $`;
}

// ─── Les six autres e-mails ──────────────────────────────────────────────────
//
// Chaque copie reçoit des fragments DÉJÀ ÉCHAPPÉS (nom, libellé de mission) et
// rend du HTML : c'est la convention de convex/emails.ts, conservée telle quelle.

export interface ApprovedCopy {
  subject: string;
  greeting: (name: string) => string;
  body: (missionStrong: string | null) => string;
  ctaLabel: string;
}

const APPROVED: Record<Locale, ApprovedCopy> = {
  fr: {
    subject: "Ta vidéo est validée ✅",
    greeting: (name) => `Salut ${name},`,
    body: (m) =>
      `${m === null ? "C'est bon, ta vidéo est validée." : `C'est bon pour ${m}, ta vidéo est validée.`} Tu peux passer à la publication depuis ton espace.`,
    ctaLabel: "Voir la mission",
  },
  en: {
    subject: "Your video is approved ✅",
    greeting: (name) => `Hi ${name},`,
    body: (m) =>
      `${m === null ? "All good, your video is approved." : `All good on ${m}, your video is approved.`} You can go ahead and publish it from your space.`,
    ctaLabel: "View the assignment",
  },
  es: {
    subject: "Tu vídeo está aprobado ✅",
    greeting: (name) => `Hola ${name}:`,
    body: (m) =>
      `${m === null ? "Todo bien, tu vídeo está aprobado." : `Todo bien con ${m}, tu vídeo está aprobado.`} Ya puedes publicarlo desde tu espacio.`,
    ctaLabel: "Ver la misión",
  },
  pt: {
    subject: "Seu vídeo foi aprovado ✅",
    greeting: (name) => `Oi ${name},`,
    body: (m) =>
      `${m === null ? "Tudo certo, seu vídeo foi aprovado." : `Tudo certo com ${m}, seu vídeo foi aprovado.`} Você já pode publicá-lo pelo seu espaço.`,
    ctaLabel: "Ver a missão",
  },
};

export interface RejectedCopy {
  subject: string;
  greeting: (name: string) => string;
  intro: (missionStrong: string | null) => string;
  closing: string;
  ctaLabel: string;
}

const REJECTED: Record<Locale, RejectedCopy> = {
  fr: {
    // Aucun emoji sur cet e-mail (consigne explicite, conservée en anglais).
    subject: "Petite correction sur ta vidéo",
    greeting: (name) => `Salut ${name},`,
    intro: (m) =>
      `${m === null ? "J'ai regardé ta dernière vidéo" : `J'ai regardé ta vidéo pour ${m}`}, il y a un ou deux trucs à ajuster avant de la publier :`,
    closing:
      "Rien de grave, tu corriges et tu re-soumets directement depuis ta mission.",
    ctaLabel: "Corriger ma vidéo",
  },
  en: {
    subject: "A small fix on your video",
    greeting: (name) => `Hi ${name},`,
    intro: (m) =>
      `${m === null ? "I watched your latest video" : `I watched your video for ${m}`} — there are one or two things to adjust before you publish it:`,
    closing:
      "Nothing serious. Fix it and resubmit straight from your assignment.",
    ctaLabel: "Fix my video",
  },
  es: {
    subject: "Un pequeño ajuste en tu vídeo",
    greeting: (name) => `Hola ${name}:`,
    intro: (m) =>
      `${m === null ? "He visto tu último vídeo" : `He visto tu vídeo para ${m}`} y hay una o dos cosas que ajustar antes de publicarlo:`,
    closing:
      "Nada grave: lo corriges y lo vuelves a enviar directamente desde tu misión.",
    ctaLabel: "Corregir mi vídeo",
  },
  pt: {
    subject: "Um pequeno ajuste no seu vídeo",
    greeting: (name) => `Oi ${name},`,
    intro: (m) =>
      `${m === null ? "Assisti ao seu último vídeo" : `Assisti ao seu vídeo para ${m}`} e tem uma ou duas coisas para ajustar antes de publicar:`,
    closing:
      "Nada grave: é só corrigir e reenviar direto pela sua missão.",
    ctaLabel: "Corrigir meu vídeo",
  },
};

export interface PaidCopy {
  subject: (money: string) => string;
  greeting: (name: string) => string;
  period: (from: string, to: string) => string;
  body: (periodStrong: string, moneyStrong: string) => string;
  detail: string;
  ctaLabel: string;
}

const PAID: Record<Locale, PaidCopy> = {
  fr: {
    subject: (money) => `${money} en route 💸`,
    greeting: (name) => `Salut ${name},`,
    // « du X au Y » plutôt qu'un tiret (aucun tiret cadratin dans les contenus).
    period: (from, to) => `${from} au ${to}`,
    body: (p, m) => `Ton cycle du ${p} est payé : ${m}.`,
    detail: "Le détail vidéo par vidéo est dans ton espace.",
    ctaLabel: "Voir mes paiements",
  },
  en: {
    subject: (money) => `${money} on its way 💸`,
    greeting: (name) => `Hi ${name},`,
    period: (from, to) => `${from} to ${to}`,
    body: (p, m) => `Your cycle from ${p} is paid: ${m}.`,
    detail: "The video-by-video breakdown is in your space.",
    ctaLabel: "View my payments",
  },
  es: {
    subject: (money) => `${money} en camino 💸`,
    greeting: (name) => `Hola ${name}:`,
    period: (from, to) => `${from} al ${to}`,
    body: (p, m) => `Tu ciclo del ${p} está pagado: ${m}.`,
    detail: "El detalle vídeo por vídeo está en tu espacio.",
    ctaLabel: "Ver mis pagos",
  },
  pt: {
    subject: (money) => `${money} a caminho 💸`,
    greeting: (name) => `Oi ${name},`,
    period: (from, to) => `${from} a ${to}`,
    body: (p, m) => `Seu ciclo de ${p} foi pago: ${m}.`,
    detail: "O detalhe vídeo por vídeo está no seu espaço.",
    ctaLabel: "Ver meus pagamentos",
  },
};

/**
 * ANNULATION d'un paiement posé par erreur. L'e-mail existe parce que celui du
 * paiement, lui, est DÉJÀ parti : laisser une créatrice sur « tu as été payée »
 * pendant qu'on lui redevient débiteur, c'est le pire des deux mondes. Ton
 * volontairement sobre et non alarmant — une erreur de saisie n'est pas un
 * litige, et le montant réapparaît dans son espace.
 */
export interface RevertedCopy {
  subject: string;
  greeting: (name: string) => string;
  period: (from: string, to: string) => string;
  body: (periodStrong: string, moneyStrong: string) => string;
  detail: string;
  ctaLabel: string;
}

const REVERTED: Record<Locale, RevertedCopy> = {
  fr: {
    subject: "Correction sur ton dernier paiement",
    greeting: (name) => `Salut ${name},`,
    period: (from, to) => `${from} au ${to}`,
    body: (p, m) =>
      `Petite erreur de ma part : j'avais marqué ton cycle du ${p} comme payé (${m}), alors qu'il ne l'était pas encore. Le montant redevient dû, rien n'est perdu.`,
    detail: "Il réapparaît dans ton espace, et je te le verse au prochain virement.",
    ctaLabel: "Voir mes paiements",
  },
  en: {
    subject: "A correction on your last payment",
    greeting: (name) => `Hi ${name},`,
    period: (from, to) => `${from} to ${to}`,
    body: (p, m) =>
      `My mistake: I marked your cycle from ${p} as paid (${m}) when it hadn't been paid yet. The amount is due again — nothing is lost.`,
    detail: "It's back in your space, and I'll send it with the next payout.",
    ctaLabel: "View my payments",
  },
  es: {
    subject: "Corrección en tu último pago",
    greeting: (name) => `Hola ${name}:`,
    period: (from, to) => `${from} al ${to}`,
    body: (p, m) =>
      `Un pequeño error por mi parte: marqué tu ciclo del ${p} como pagado (${m}) cuando todavía no lo estaba. El importe vuelve a estar pendiente, no se pierde nada.`,
    detail: "Vuelve a aparecer en tu espacio y te lo envío en la próxima transferencia.",
    ctaLabel: "Ver mis pagos",
  },
  pt: {
    subject: "Correção no seu último pagamento",
    greeting: (name) => `Oi ${name},`,
    period: (from, to) => `${from} a ${to}`,
    body: (p, m) =>
      `Um pequeno erro meu: marquei seu ciclo de ${p} como pago (${m}) quando ele ainda não tinha sido pago. O valor volta a ficar pendente, nada foi perdido.`,
    detail: "Ele aparece de novo no seu espaço, e eu envio no próximo pagamento.",
    ctaLabel: "Ver meus pagamentos",
  },
};

export interface AssignedCopy {
  subject: (count: number) => string;
  greeting: (name: string) => string;
  body: (count: number, missionStrong: string | null) => string;
  schedule: (dateStrong: string) => string;
  ctaLabel: (count: number) => string;
}

const ASSIGNED: Record<Locale, AssignedCopy> = {
  fr: {
    subject: (n) =>
      n > 1 ? `${n} nouvelles vidéos pour toi 🎬` : "Nouvelle mission pour toi 🎬",
    greeting: (name) => `Salut ${name},`,
    body: (n, m) =>
      `Tu as ${n > 1 ? `${n} nouvelles vidéos à produire` : "une nouvelle vidéo à produire"}${m === null ? "" : ` sur ${m}`}.`,
    schedule: (d) =>
      `Le script, les consignes et l'échéance (${d}) sont dans ton espace.`,
    ctaLabel: (n) => (n > 1 ? "Voir mes missions" : "Voir ma mission"),
  },
  en: {
    subject: (n) =>
      n > 1 ? `${n} new videos for you 🎬` : "New assignment for you 🎬",
    greeting: (name) => `Hi ${name},`,
    body: (n, m) =>
      `You have ${n > 1 ? `${n} new videos to shoot` : "a new video to shoot"}${m === null ? "" : ` on ${m}`}.`,
    schedule: (d) =>
      `The script, the brief and the due date (${d}) are in your space.`,
    ctaLabel: (n) => (n > 1 ? "View my assignments" : "View my assignment"),
  },
  es: {
    subject: (n) =>
      n > 1 ? `${n} vídeos nuevos para ti 🎬` : "Nueva misión para ti 🎬",
    greeting: (name) => `Hola ${name}:`,
    body: (n, m) =>
      `Tienes ${n > 1 ? `${n} vídeos nuevos por grabar` : "un vídeo nuevo por grabar"}${m === null ? "" : ` para ${m}`}.`,
    schedule: (d) =>
      `El guion, las indicaciones y la fecha límite (${d}) están en tu espacio.`,
    ctaLabel: (n) => (n > 1 ? "Ver mis misiones" : "Ver mi misión"),
  },
  pt: {
    subject: (n) =>
      n > 1 ? `${n} vídeos novos para você 🎬` : "Nova missão para você 🎬",
    greeting: (name) => `Oi ${name},`,
    body: (n, m) =>
      `Você tem ${n > 1 ? `${n} vídeos novos para gravar` : "um vídeo novo para gravar"}${m === null ? "" : ` para ${m}`}.`,
    schedule: (d) =>
      `O roteiro, as orientações e o prazo (${d}) estão no seu espaço.`,
    ctaLabel: (n) => (n > 1 ? "Ver minhas missões" : "Ver minha missão"),
  },
};

export interface NudgeCopy {
  subject: (rejected: boolean) => string;
  greeting: (name: string) => string;
  rejectedBody: (missionStrong: string) => string;
  rejectedClosing: string;
  pendingBody: (missionStrong: string, dateStrong: string) => string;
  pendingClosing: string;
  fallbackMission: string;
  ctaLabel: (rejected: boolean) => string;
}

const NUDGE: Record<Locale, NudgeCopy> = {
  fr: {
    subject: (r) => (r ? "Tu as un retour à traiter" : "Où en es-tu ? 🙂"),
    greeting: (name) => `Salut ${name},`,
    rejectedBody: (m) =>
      `J'ai laissé un retour sur ta vidéo pour ${m}, tu peux la corriger et la re-soumettre quand tu veux.`,
    rejectedClosing: "Si quelque chose n'est pas clair, réponds-moi, on en parle.",
    pendingBody: (m, d) => `Je fais un point sur ${m}, attendue pour le ${d}.`,
    pendingClosing:
      "Si tu as besoin de quoi que ce soit pour avancer ou de plus de temps, réponds-moi, on trouvera une solution.",
    fallbackMission: "ta mission",
    ctaLabel: (r) => (r ? "Corriger ma vidéo" : "Ouvrir ma mission"),
  },
  en: {
    subject: (r) => (r ? "You have feedback to handle" : "How's it going? 🙂"),
    greeting: (name) => `Hi ${name},`,
    rejectedBody: (m) =>
      `I left feedback on your video for ${m} — you can fix it and resubmit whenever you're ready.`,
    rejectedClosing: "If anything is unclear, just reply and we'll talk it through.",
    pendingBody: (m, d) => `Checking in on ${m}, due on ${d}.`,
    pendingClosing:
      "If you need anything to move forward, or more time, reply to me and we'll sort it out.",
    fallbackMission: "your assignment",
    ctaLabel: (r) => (r ? "Fix my video" : "Open my assignment"),
  },
  es: {
    subject: (r) => (r ? "Tienes un comentario pendiente" : "¿Cómo vas? 🙂"),
    greeting: (name) => `Hola ${name}:`,
    rejectedBody: (m) =>
      `Te dejé un comentario sobre tu vídeo para ${m}: puedes corregirlo y volver a enviarlo cuando quieras.`,
    rejectedClosing: "Si algo no está claro, respóndeme y lo hablamos.",
    pendingBody: (m, d) => `Te escribo para ver cómo va ${m}, prevista para el ${d}.`,
    pendingClosing:
      "Si necesitas cualquier cosa para avanzar o más tiempo, respóndeme y encontraremos una solución.",
    fallbackMission: "tu misión",
    ctaLabel: (r) => (r ? "Corregir mi vídeo" : "Abrir mi misión"),
  },
  pt: {
    subject: (r) => (r ? "Você tem um retorno para ver" : "Como estão as coisas? 🙂"),
    greeting: (name) => `Oi ${name},`,
    rejectedBody: (m) =>
      `Deixei um retorno sobre seu vídeo para ${m}: você pode corrigir e reenviar quando quiser.`,
    rejectedClosing: "Se algo não ficou claro, me responda e a gente conversa.",
    pendingBody: (m, d) => `Passando para saber como está ${m}, com prazo em ${d}.`,
    pendingClosing:
      "Se precisar de qualquer coisa para avançar ou de mais tempo, me responda que a gente encontra uma solução.",
    fallbackMission: "sua missão",
    ctaLabel: (r) => (r ? "Corrigir meu vídeo" : "Abrir minha missão"),
  },
};

/**
 * MISSION ANNULÉE — la case « Prévenir la créatrice par email » de l'abandon.
 * La mission disparaît de son espace : sans ce mot, elle la cherche (ou la
 * tourne quand même). Si une vidéo était déjà envoyée, on lui dit qu'elle est
 * gardée — elle n'a rien à refaire.
 */
export interface CancelledCopy {
  subject: string;
  greeting: (name: string) => string;
  body: (missionStrong: string, dateStrong: string) => string;
  videoKept: string;
  closing: string;
  ctaLabel: string;
}

const CANCELLED: Record<Locale, CancelledCopy> = {
  fr: {
    subject: "Une de tes missions est annulée",
    greeting: (name) => `Salut ${name},`,
    body: (m, d) =>
      `Ta mission ${m} prévue le ${d} est annulée : tu n'as rien à tourner ni à publier pour elle, et elle n'apparaît plus dans ton espace.`,
    videoKept: "La vidéo que tu avais envoyée est bien conservée de notre côté.",
    closing: "Si tu as une question, réponds simplement à cet email.",
    ctaLabel: "Voir mes missions",
  },
  en: {
    subject: "One of your assignments is cancelled",
    greeting: (name) => `Hi ${name},`,
    body: (m, d) =>
      `Your assignment ${m} planned for ${d} is cancelled: there's nothing to shoot or post for it, and it no longer shows in your space.`,
    videoKept: "The video you sent is safely kept on our side.",
    closing: "If you have any question, just reply to this email.",
    ctaLabel: "View my assignments",
  },
  es: {
    subject: "Una de tus misiones está cancelada",
    greeting: (name) => `Hola ${name}:`,
    body: (m, d) =>
      `Tu misión ${m} prevista para el ${d} está cancelada: no tienes nada que grabar ni publicar para ella, y ya no aparece en tu espacio.`,
    videoKept: "El vídeo que enviaste se conserva sin problema de nuestro lado.",
    closing: "Si tienes alguna pregunta, simplemente responde a este correo.",
    ctaLabel: "Ver mis misiones",
  },
  pt: {
    subject: "Uma das suas missões foi cancelada",
    greeting: (name) => `Oi ${name},`,
    body: (m, d) =>
      `Sua missão ${m} prevista para ${d} foi cancelada: você não precisa gravar nem publicar nada para ela, e ela não aparece mais no seu espaço.`,
    videoKept: "O vídeo que você enviou está guardado do nosso lado.",
    closing: "Se tiver alguma dúvida, é só responder a este e-mail.",
    ctaLabel: "Ver minhas missões",
  },
};

export interface ReminderCopy {
  subject: (late: boolean) => string;
  greeting: (name: string) => string;
  lateBody: (missionStrong: string, dateStrong: string) => string;
  lateClosing: string;
  upcomingBody: (missionStrong: string, dateStrong: string) => string;
  upcomingClosing: string;
  /** Repli EN TÊTE DE PHRASE : majuscule (« Ta mission était attendue… »). */
  fallbackMissionLead: string;
  /** Repli EN MILIEU DE PHRASE : minuscule (« rappel : ta mission est… »). */
  fallbackMissionInline: string;
  ctaLabel: string;

  // ─── Variante GROUPÉE : plusieurs missions dans UN message ─────────────────
  // Un lot d'assignation partage une échéance, donc ses N missions deviennent
  // éligibles le même jour. Sans ces libellés, c'était N e-mails identiques.
  // La formulation change selon qu'il y a du retard ou non : « on attend » et
  // « petit rappel » ne se disent pas dans le même ton.
  /** Objet du message groupé. `lateCount` > 0 ⇒ ton de relance. */
  groupSubject: (count: number, lateCount: number) => string;
  /** Phrase d'introduction, avant la liste des missions. */
  groupIntro: (count: number, lateCount: number) => string;
  /** Marqueur accolé à une ligne dont l'échéance est dépassée. */
  groupLateTag: string;
  groupClosing: string;
  groupCtaLabel: string;
}

const REMINDER: Record<Locale, ReminderCopy> = {
  fr: {
    subject: (late) =>
      late ? "On attend ta vidéo 👀" : "Ta mission arrive à échéance",
    greeting: (name) => `Salut ${name},`,
    lateBody: (m, d) =>
      `${m} était attendue pour le ${d} et on ne l'a pas encore reçue.`,
    lateClosing:
      "Si tu as un souci ou besoin de plus de temps, réponds-moi directement, on trouvera une solution.",
    upcomingBody: (m, d) => `Petit rappel : ${m} est attendue pour le ${d}.`,
    upcomingClosing: "Tu peux déposer ta vidéo directement depuis ton espace.",
    fallbackMissionLead: "Ta mission",
    fallbackMissionInline: "ta mission",
    ctaLabel: "Ouvrir ma mission",
    groupSubject: (n, late) =>
      late > 0
        ? `On attend ${late > 1 ? `${late} vidéos` : "une vidéo"} 👀`
        : `${n} missions arrivent à échéance`,
    groupIntro: (n, late) =>
      late > 0
        ? `Tu as <strong>${n} missions</strong> en cours, dont <strong>${late}</strong> dont l'échéance est déjà passée :`
        : `Petit rappel : <strong>${n} missions</strong> arrivent à échéance.`,
    groupLateTag: "en retard",
    groupClosing:
      "Tu peux déposer tes vidéos directement depuis ton espace. Si tu as un souci ou besoin de plus de temps, réponds-moi.",
    groupCtaLabel: "Voir mes missions",
  },
  en: {
    subject: (late) =>
      late ? "We're waiting on your video 👀" : "Your assignment is due soon",
    greeting: (name) => `Hi ${name},`,
    lateBody: (m, d) => `${m} was due on ${d} and we haven't received it yet.`,
    lateClosing:
      "If something is in the way or you need more time, just reply to me and we'll sort it out.",
    upcomingBody: (m, d) => `Quick reminder: ${m} is due on ${d}.`,
    upcomingClosing: "You can upload your video straight from your space.",
    fallbackMissionLead: "Your assignment",
    fallbackMissionInline: "your assignment",
    ctaLabel: "Open my assignment",
    groupSubject: (n, late) =>
      late > 0
        ? `We're waiting on ${late > 1 ? `${late} videos` : "a video"} 👀`
        : `${n} assignments are due soon`,
    groupIntro: (n, late) =>
      late > 0
        ? `You have <strong>${n} assignments</strong> open, <strong>${late}</strong> of them already past due:`
        : `Quick reminder: <strong>${n} assignments</strong> are coming due.`,
    groupLateTag: "past due",
    groupClosing:
      "You can upload your videos straight from your space. If something is in the way or you need more time, just reply to me.",
    groupCtaLabel: "See my assignments",
  },
  es: {
    subject: (late) =>
      late ? "Estamos esperando tu vídeo 👀" : "Tu misión está por vencer",
    greeting: (name) => `Hola ${name}:`,
    lateBody: (m, d) =>
      `${m} estaba prevista para el ${d} y todavía no la hemos recibido.`,
    lateClosing:
      "Si tienes algún problema o necesitas más tiempo, respóndeme directamente y encontraremos una solución.",
    upcomingBody: (m, d) => `Un pequeño recordatorio: ${m} está prevista para el ${d}.`,
    upcomingClosing: "Puedes subir tu vídeo directamente desde tu espacio.",
    fallbackMissionLead: "Tu misión",
    fallbackMissionInline: "tu misión",
    ctaLabel: "Abrir mi misión",
    groupSubject: (n, late) =>
      late > 0
        ? `Estamos esperando ${late > 1 ? `${late} vídeos` : "un vídeo"} 👀`
        : `${n} misiones están por vencer`,
    groupIntro: (n, late) =>
      late > 0
        ? `Tienes <strong>${n} misiones</strong> en curso, y <strong>${late}</strong> ya han pasado su fecha límite:`
        : `Un pequeño recordatorio: <strong>${n} misiones</strong> están por vencer.`,
    groupLateTag: "con retraso",
    groupClosing:
      "Puedes subir tus vídeos directamente desde tu espacio. Si tienes algún problema o necesitas más tiempo, respóndeme.",
    groupCtaLabel: "Ver mis misiones",
  },
  pt: {
    subject: (late) =>
      late ? "Estamos esperando seu vídeo 👀" : "Sua missão está perto do prazo",
    greeting: (name) => `Oi ${name},`,
    lateBody: (m, d) =>
      `${m} tinha prazo em ${d} e ainda não recebemos.`,
    lateClosing:
      "Se tiver algum problema ou precisar de mais tempo, me responda direto que a gente encontra uma solução.",
    upcomingBody: (m, d) => `Só um lembrete: ${m} tem prazo em ${d}.`,
    upcomingClosing: "Você pode enviar seu vídeo direto pelo seu espaço.",
    fallbackMissionLead: "Sua missão",
    fallbackMissionInline: "sua missão",
    ctaLabel: "Abrir minha missão",
    groupSubject: (n, late) =>
      late > 0
        ? `Estamos esperando ${late > 1 ? `${late} vídeos` : "um vídeo"} 👀`
        : `${n} missões estão perto do prazo`,
    groupIntro: (n, late) =>
      late > 0
        ? `Você tem <strong>${n} missões</strong> em andamento, e <strong>${late}</strong> já passaram do prazo:`
        : `Só um lembrete: <strong>${n} missões</strong> estão perto do prazo.`,
    groupLateTag: "atrasada",
    groupClosing:
      "Você pode enviar seus vídeos direto pelo seu espaço. Se tiver algum problema ou precisar de mais tempo, me responda.",
    groupCtaLabel: "Ver minhas missões",
  },
};

// ─── Jour de publication : le matin, puis 20 h s'il manque un lien ───────────
// Cf convex/publishReminders.ts. `missionStrong` et `platforms` arrivent déjà
// échappés et mis en forme (« TikTok et Instagram », dans la langue).

export interface PublishDayCopy {
  greeting: (name: string) => string;
  /** Repli quand la mission n'a pas de nom lisible. */
  fallbackMission: string;
  /** Le nom de la mission entre les guillemets de la langue. */
  quote: (mission: string) => string;
  morningSubject: (count: number, mission: string | null) => string;
  morningBody: (missionStrong: string, platforms: string) => string;
  morningHint: (platformCount: number) => string;
  morningIntro: string;
  eveningSubject: (count: number, platforms: string, platformCount: number) => string;
  eveningBody: (missionStrong: string, platforms: string, platformCount: number) => string;
  eveningHint: string;
  eveningIntro: string;
  ctaLabel: (count: number) => string;
}

const PUBLISH_DAY: Record<Locale, PublishDayCopy> = {
  fr: {
    greeting: (name) => `Salut ${name},`,
    fallbackMission: "ta vidéo",
    quote: (m) => `« ${m} »`,
    morningSubject: (n, m) =>
      n > 1
        ? `Aujourd'hui, tu publies ${n} vidéos`
        : m === null
          ? "Aujourd'hui, tu publies ta vidéo"
          : `Aujourd'hui, tu publies « ${m} »`,
    morningBody: (m, pl) => `Aujourd'hui tu publies ${m} sur ${pl}.`,
    morningHint: (k) =>
      k > 1
        ? "Colle chaque lien dès que la vidéo est en ligne : l'une maintenant, l'autre plus tard si tu veux."
        : "Colle le lien dès que la vidéo est en ligne.",
    morningIntro: "Aujourd'hui tu publies :",
    eveningSubject: (n, pl, k) =>
      n > 1
        ? `${n} vidéos attendent leur lien`
        : k > 1
          ? `Il manque les liens ${pl}`
          : `Il manque le lien ${pl}`,
    eveningBody: (m, pl, k) =>
      k > 1
        ? `${m} est prévue aujourd'hui, et les liens ${pl} ne sont pas encore là.`
        : `${m} est prévue aujourd'hui, et le lien ${pl} n'est pas encore là.`,
    eveningHint:
      "Colle-le dès que la vidéo est en ligne : la vidéo compte quand tous ses liens sont là.",
    eveningIntro: "Ces vidéos sont prévues aujourd'hui, et il leur manque un lien :",
    ctaLabel: (n) => (n > 1 ? "Voir mes missions" : "Coller le lien"),
  },
  en: {
    greeting: (name) => `Hi ${name},`,
    fallbackMission: "your video",
    quote: (m) => `“${m}”`,
    morningSubject: (n, m) =>
      n > 1
        ? `Today you post ${n} videos`
        : m === null
          ? "Today you post your video"
          : `Today you post “${m}”`,
    morningBody: (m, pl) => `Today you post ${m} on ${pl}.`,
    morningHint: (k) =>
      k > 1
        ? "Paste each link as soon as the video is live: one now, the other later if you like."
        : "Paste the link as soon as the video is live.",
    morningIntro: "Today you post:",
    eveningSubject: (n, pl, k) =>
      n > 1
        ? `${n} videos are waiting for their link`
        : k > 1
          ? `The ${pl} links are missing`
          : `The ${pl} link is missing`,
    eveningBody: (m, pl, k) =>
      k > 1
        ? `${m} is planned for today, and the ${pl} links aren't in yet.`
        : `${m} is planned for today, and the ${pl} link isn't in yet.`,
    eveningHint:
      "Paste it as soon as the video is live: the video counts once all its links are in.",
    eveningIntro: "These videos are planned for today, and each is missing a link:",
    ctaLabel: (n) => (n > 1 ? "View my assignments" : "Paste the link"),
  },
  es: {
    greeting: (name) => `Hola ${name}:`,
    fallbackMission: "tu vídeo",
    quote: (m) => `«${m}»`,
    morningSubject: (n, m) =>
      n > 1
        ? `Hoy publicas ${n} vídeos`
        : m === null
          ? "Hoy publicas tu vídeo"
          : `Hoy publicas «${m}»`,
    morningBody: (m, pl) => `Hoy publicas ${m} en ${pl}.`,
    morningHint: (k) =>
      k > 1
        ? "Pega cada enlace en cuanto el vídeo esté publicado: una ahora y la otra más tarde si quieres."
        : "Pega el enlace en cuanto el vídeo esté publicado.",
    morningIntro: "Hoy publicas:",
    eveningSubject: (n, pl, k) =>
      n > 1
        ? `${n} vídeos esperan su enlace`
        : k > 1
          ? `Faltan los enlaces de ${pl}`
          : `Falta el enlace de ${pl}`,
    eveningBody: (m, pl, k) =>
      k > 1
        ? `${m} está previsto para hoy y todavía faltan los enlaces de ${pl}.`
        : `${m} está previsto para hoy y todavía falta el enlace de ${pl}.`,
    eveningHint:
      "Pégalo en cuanto el vídeo esté publicado: el vídeo cuenta cuando están todos sus enlaces.",
    eveningIntro: "Estos vídeos están previstos para hoy y a cada uno le falta un enlace:",
    ctaLabel: (n) => (n > 1 ? "Ver mis misiones" : "Pegar el enlace"),
  },
  pt: {
    greeting: (name) => `Oi ${name},`,
    fallbackMission: "seu vídeo",
    quote: (m) => `“${m}”`,
    morningSubject: (n, m) =>
      n > 1
        ? `Hoje você publica ${n} vídeos`
        : m === null
          ? "Hoje você publica seu vídeo"
          : `Hoje você publica “${m}”`,
    morningBody: (m, pl) => `Hoje você publica ${m} no ${pl}.`,
    morningHint: (k) =>
      k > 1
        ? "Cole cada link assim que o vídeo estiver no ar: um agora, o outro depois se quiser."
        : "Cole o link assim que o vídeo estiver no ar.",
    morningIntro: "Hoje você publica:",
    eveningSubject: (n, pl, k) =>
      n > 1
        ? `${n} vídeos estão esperando o link`
        : k > 1
          ? `Faltam os links do ${pl}`
          : `Falta o link do ${pl}`,
    eveningBody: (m, pl, k) =>
      k > 1
        ? `${m} está previsto para hoje, e os links do ${pl} ainda não estão aqui.`
        : `${m} está previsto para hoje, e o link do ${pl} ainda não está aqui.`,
    eveningHint:
      "Cole assim que o vídeo estiver no ar: o vídeo conta quando todos os links estiverem aqui.",
    eveningIntro: "Estes vídeos estão previstos para hoje, e falta um link em cada um:",
    ctaLabel: (n) => (n > 1 ? "Ver minhas missões" : "Colar o link"),
  },
};

export const publishDayEmailCopy = (l: unknown): PublishDayCopy =>
  PUBLISH_DAY[localeOrDefault(l)];

export const approvedEmailCopy = (l: unknown): ApprovedCopy =>
  APPROVED[localeOrDefault(l)];
export const rejectedEmailCopy = (l: unknown): RejectedCopy =>
  REJECTED[localeOrDefault(l)];
export const paidEmailCopy = (l: unknown): PaidCopy => PAID[localeOrDefault(l)];
export const revertedEmailCopy = (l: unknown): RevertedCopy =>
  REVERTED[localeOrDefault(l)];
export const assignedEmailCopy = (l: unknown): AssignedCopy =>
  ASSIGNED[localeOrDefault(l)];
export const nudgeEmailCopy = (l: unknown): NudgeCopy => NUDGE[localeOrDefault(l)];
export const cancelledEmailCopy = (l: unknown): CancelledCopy => CANCELLED[localeOrDefault(l)];
export const reminderEmailCopy = (l: unknown): ReminderCopy =>
  REMINDER[localeOrDefault(l)];

// ─── Message de l'équipe (le coach) ──────────────────────────────────────────
// Le corps est écrit pour la créatrice, dans SA langue (cf convex/mcpCoach) ;
// seul le bouton vient d'ici.

export interface TeamMessageCopy {
  ctaLabel: string;
}

const TEAM_MESSAGE: Record<Locale, TeamMessageCopy> = {
  fr: { ctaLabel: "Ouvrir mon espace" },
  en: { ctaLabel: "Open my space" },
  es: { ctaLabel: "Abrir mi espacio" },
  pt: { ctaLabel: "Abrir meu espaço" },
};

export const teamMessageCopy = (l: unknown): TeamMessageCopy => TEAM_MESSAGE[localeOrDefault(l)];

// ─── Réponse de l'équipe sur le fil d'une mission (axe 6) ────────────────────
// Le message est écrit pour la créatrice, dans SA langue ; d'ici viennent
// l'objet, la phrase d'amorce et le bouton, qui ouvre le fil de la mission.

export interface MissionReplyCopy {
  /** `who` = prénom de qui a répondu ; `null` = « l'équipe ». */
  subject: (who: string | null) => string;
  greeting: (name: string) => string;
  /** `hook` = le hook de la mission, déjà échappé et cité ; `null` = sans hook. */
  intro: (hook: string | null) => string;
  ctaLabel: string;
}

const MISSION_REPLY: Record<Locale, MissionReplyCopy> = {
  fr: {
    subject: (who) => (who ? `${who} t'a répondu` : "L'équipe t'a répondu"),
    greeting: (name) => `Salut ${name},`,
    intro: (hook) => (hook === null ? "Sur ta mission :" : `Sur ta mission ${hook} :`),
    ctaLabel: "Répondre",
  },
  en: {
    subject: (who) => (who ? `${who} replied to you` : "The team replied to you"),
    greeting: (name) => `Hi ${name},`,
    intro: (hook) => (hook === null ? "On your assignment:" : `On your assignment ${hook}:`),
    ctaLabel: "Reply",
  },
  es: {
    subject: (who) => (who ? `${who} te ha respondido` : "El equipo te ha respondido"),
    greeting: (name) => `Hola ${name}:`,
    intro: (hook) => (hook === null ? "Sobre tu misión:" : `Sobre tu misión ${hook}:`),
    ctaLabel: "Responder",
  },
  pt: {
    subject: (who) => (who ? `${who} te respondeu` : "A equipe te respondeu"),
    greeting: (name) => `Oi ${name},`,
    intro: (hook) => (hook === null ? "Sobre a sua missão:" : `Sobre a sua missão ${hook}:`),
    ctaLabel: "Responder",
  },
};

export const missionReplyEmailCopy = (l: unknown): MissionReplyCopy =>
  MISSION_REPLY[localeOrDefault(l)];
