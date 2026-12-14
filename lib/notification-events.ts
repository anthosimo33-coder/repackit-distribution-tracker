/**
 * CATALOGUE des événements notifiables hors-app — source unique des clés, de
 * leur libellé admin et de leur classement immédiat / digest.
 *
 * ⚠️ Règle A6 — un module `convex/` ne peut pas importer `lib/`. Ce fichier a un
 * JUMEAU STRICTEMENT IDENTIQUE en `convex/notificationEvents.ts` ; la parité est
 * verrouillée par `lib/notification-events.test.ts`, qui importe LES DEUX. Toute
 * modification ici doit être reportée là-bas (le test casse sinon).
 *
 * Côté lib : consommé par l'écran admin (rendu d'une bascule par événement).
 * Côté convex : consommé par la répartition (`convex/notifications.ts`) pour
 * savoir si un événement est activé sur le projet.
 */

/**
 * Clé STABLE d'un événement. Elle est PERSISTÉE dans
 * `projects.notify.enabledEvents` → ne JAMAIS renommer une clé existante sans
 * migration (un renommage éteint silencieusement l'événement).
 */
export type NotificationEventKey =
  | "video_submitted"
  | "video_resubmitted"
  | "video_approved"
  | "video_rejected"
  | "creator_message"
  | "publication_confirmed"
  | "publication_late"
  | "evening_unpublished"
  | "sync_failures"
  | "whop_dispute"
  | "whop_renewal_failed"
  | "digest_warmup_ready"
  | "digest_overdue_missions"
  | "digest_pay_cycles"
  | "digest_warmup_late"
  | "digest_clipper_sans_talent"
  | "digest_talent_solde_du"
  | "digest_recrues_a_trancher"
  | "claude_propositions"
  | "job_application";

/**
 * `immediate` = part dès la détection (garde-fou anti-flood en amont pour les
 * soumissions). `digest` = agrégé dans le message quotidien unique.
 * `scheduled` = envoi à une heure choisie, avec son propre message — ni réaction
 * à un geste, ni section du digest.
 */
export type NotificationEventKind = "immediate" | "digest" | "scheduled";

export interface NotificationEventDef {
  key: NotificationEventKey;
  kind: NotificationEventKind;
  /** Libellé de la bascule dans l'écran admin. */
  label: string;
  /** Une ligne d'explication sous la bascule. */
  hint: string;
}

export const NOTIFICATION_EVENTS: readonly NotificationEventDef[] = [
  {
    key: "video_submitted",
    kind: "immediate",
    label: "Vidéo soumise",
    hint: "Un créateur dépose une vidéo à valider.",
  },
  {
    key: "video_resubmitted",
    kind: "immediate",
    label: "Vidéo re-soumise",
    hint: "Une vidéo repart en validation après une demande de correction.",
  },
  {
    key: "video_approved",
    kind: "immediate",
    label: "Vidéo validée",
    hint: "Une vidéo passe la revue. Notifié même si c'est toi qui valides — le groupe sert de journal.",
  },
  {
    key: "video_rejected",
    kind: "immediate",
    label: "Vidéo refusée",
    hint: "Une vidéo est renvoyée à son créateur, avec le motif complet.",
  },
  {
    key: "creator_message",
    kind: "immediate",
    label: "Message d'un créateur",
    hint: "Un créateur écrit sur le fil d'une mission ; le message est en entier, Claude y répond.",
  },
  {
    key: "publication_confirmed",
    kind: "immediate",
    label: "Publication confirmée",
    hint: "Un lien de publication est saisi — par le créateur ou par l'admin en secours. Les publications rapprochées sont regroupées.",
  },
  {
    key: "publication_late",
    kind: "immediate",
    label: "Publication en retard",
    hint: "Un post sort APRÈS sa date prévue — avec le nombre de jours. Publier en avance ne déclenche rien.",
  },
  {
    key: "whop_dispute",
    kind: "immediate",
    label: "Litige bancaire Whop",
    hint: "Un client conteste un paiement — avec le délai de réponse restant.",
  },
  {
    key: "whop_renewal_failed",
    kind: "immediate",
    label: "Renouvellement échoué",
    hint: "Uniquement quand Whop ne relancera plus le paiement ; les échecs encore relançables partent dans le digest.",
  },
  {
    key: "digest_overdue_missions",
    kind: "digest",
    label: "Deadlines de production dépassées",
    hint: "Section du digest quotidien.",
  },
  {
    key: "digest_pay_cycles",
    kind: "digest",
    label: "Cycles de paiement dus",
    hint: "Section du digest quotidien. Nombre uniquement, jamais de montant.",
  },
  {
    key: "digest_warmup_ready",
    kind: "digest",
    label: "Warmups terminés, en attente de validation",
    hint: "Section du digest quotidien. Un compte qui a fini sa chauffe n'est PAS publiable tant qu'un admin ne l'a pas repassé en actif : sans ce rappel, le délai de validation annule le gain de la chauffe.",
  },
  {
    key: "digest_warmup_late",
    kind: "digest",
    label: "Comptes en warmup en retard",
    hint: "Section du digest quotidien. Créateurs partenaires uniquement — les comptes de clippeur suivent un autre modèle.",
  },
  {
    key: "digest_clipper_sans_talent",
    kind: "digest",
    label: "Comptes en chauffe sans talent apparié",
    hint: "Section du digest quotidien. Alerte PENDANT la chauffe : après, les trois jours sont perdus.",
  },
  {
    key: "digest_talent_solde_du",
    kind: "digest",
    label: "Talents arrêtés avec un forfait non payé",
    hint: "Section du digest quotidien. Un solde dû à quelqu'un qui part est ce qu'on oublie, puisqu'il cesse d'apparaître.",
  },
  {
    key: "digest_recrues_a_trancher",
    kind: "digest",
    label: "Recrues à trancher",
    hint: "Section du digest quotidien. Créateurs dont le test des 10 premières vidéos rend un verdict (garder, arrêter, ou suspendu faute de relevé) — la décision se prend sur la carte du Dashboard.",
  },
  {
    key: "evening_unpublished",
    kind: "scheduled",
    label: "Bilan de fin de journée",
    hint: "Le soir, un message par créateur ayant encore des posts prévus AUJOURD'HUI non publiés. Rien si tout est sorti. Les manqués des jours précédents n'y figurent pas.",
  },
  {
    key: "claude_propositions",
    kind: "immediate",
    label: "Propositions de Claude",
    hint: "Claude a préparé des modifications (une routine, une connexion en lecture seule) : un seul message par vague, avec le lien pour les appliquer ou les écarter.",
  },
  {
    key: "sync_failures",
    kind: "immediate",
    label: "Relevé de vues en panne",
    hint: "Envoyé quand PLUS DE LA MOITIÉ des comptes du projet échouent sur le relevé nocturne — token expiré, plateforme qui bloque —, ou quand le relevé s'arrête avant la fin. Un run normal, même avec quelques vidéos indisponibles, reste silencieux.",
  },
  {
    key: "job_application",
    kind: "immediate",
    label: "Candidature reçue",
    hint: "Quelqu'un postule à une offre de la page carrières du site (Country Manager). Une candidature, un message — sans son e-mail ni son numéro, à lire en entier avec Claude (outil candidatures). Part par le projet en vitrine du site : à allumer sur celui-là.",
  },
] as const;

/** Toutes les clés, dans l'ordre d'affichage du catalogue. */
export const NOTIFICATION_EVENT_KEYS: readonly NotificationEventKey[] =
  NOTIFICATION_EVENTS.map((e) => e.key);

/**
 * `enabledEvents` est une LISTE D'AUTORISATION : ce qui n'y figure pas est
 * éteint. Conséquences voulues — un projet sans config ne notifie rien, et un
 * événement ajouté plus tard au catalogue arrive ÉTEINT (il faut un geste admin
 * explicite pour l'allumer, jamais une surprise après déploiement).
 */
export function isEventEnabled(
  enabledEvents: readonly string[] | undefined,
  key: NotificationEventKey,
): boolean {
  return enabledEvents !== undefined && enabledEvents.includes(key);
}

/** Filtre une saisie quelconque sur les clés connues (dédupliquée, ordre du catalogue). */
export function sanitizeEnabledEvents(
  input: readonly string[],
): NotificationEventKey[] {
  return NOTIFICATION_EVENT_KEYS.filter((k) => input.includes(k));
}
