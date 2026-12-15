/**
 * ALLOWLIST des champs d'un assignment renvoyés À LA CRÉATRICE — logique INVERSÉE.
 *
 * Historique : `enrichForCreator`/`assignmentDetailFor` faisaient `{...admin, ...safe}`
 * (DENYLIST) → tout NOUVEAU champ du schéma fuyait PAR DÉFAUT. Deux PR de suite ont
 * introduit une fuite par ce mécanisme (replayVerbatim #167, publishedBy #169). On
 * inverse : on part de RIEN et on ajoute EXPLICITEMENT ce qui sort. Un champ ajouté
 * au schéma est donc INVISIBLE tant que personne ne le classe sciemment.
 *
 * Invariant (vérifié par lib/creator-assignment-fields.test.ts) : CHAQUE champ
 * top-level du schéma `assignments` figure dans CREATOR ou NON_CREATOR — sinon le
 * test casse, forçant une décision consciente à chaque nouveau champ.
 *
 * Module PUR (pas d'import runtime `_generated`) → importable côté client/tests
 * (cf convex/internalAccounts, même patron). Le typage `Pick<Doc>` vit côté
 * convex/assignments.ts (où `Doc` est dispo) → tsc attrape toute lecture d'un champ
 * NON exposé dans le portail créatrice.
 */

/** Les SEULS champs d'un assignment envoyés à la créatrice (+ `_id`/`_creationTime`
 *  système). `targets` en est ABSENT : il est renvoyé ENRICHI séparément. */
export const CREATOR_ASSIGNMENT_FIELDS = [
  "_id",
  "_creationTime",
  "status",
  "managedByAdmin",
  // Publie sans validation : la mission est « à publier » sans que sa vidéo ait
  // été validée — l'écran le lui DIT au lieu d'annoncer « ta vidéo est validée ».
  // Son propre circuit, rien d'interne (cf convex/videoReviewSkip).
  "reviewSkippedFrom",
  "dueDate",
  "postDate",
  // Plage horaire : la consigne « entre 21 h et 23 h » n'a de valeur que si la
  // créatrice la voit. Sans cette ligne le champ existe en base et n'atteint
  // jamais son espace — l'allowlist est ce qui expose, pas le schéma.
  "postWindow",
  "createdAt",
  "projectId",
  "creatorId",
  "formatId",
  "rateSnapshot",
  "pricingSnapshot",
  "overlayText",
  "instructions",
  "modelVideos",
  "assetFolderIds",
  "assetFolderId",
  "submittedVideoStorageId",
  "submittedVideoMimeType",
  "submittedVideoStreamUid",
  "submittedVideoStreamStatus",
  "videoReviewFeedback",
  "videoRejectedAt",
  // DÉFI — la créatrice doit savoir qu'une mission relève d'un défi : c'est ce
  // qui distingue « une vidéo de plus » de « une vidéo qui compte dans le
  // classement ». Un id seul ne dit rien de plus que l'appartenance.
  "challengeId",
  // VIDÉO EN PLUS — c'est lui qui l'a postée, à son initiative : son espace la
  // marque « En plus » et ne lui promet pas le fixe d'une mission.
  "initiative",
  // RETOUCHE validée (convex/videoRetouch) : son écran « à publier » lui dit
  // que sa vidéo a été coupée ou accélérée, de combien, et qu'il doit publier
  // CE fichier plutôt que celui de sa galerie.
  "retouchMode",
  "retouchStatus",
  "retouchSourceSec",
  "retouchOutputSec",
] as const;

/** Champs DÉLIBÉRÉMENT retirés de la sortie créatrice (admin-only / interne /
 *  remplacé). Présents ICI = décision explicite ; le test garantit qu'aucun champ
 *  du schéma n'échappe aux deux listes. */
export const NON_CREATOR_ASSIGNMENT_FIELDS = [
  // Sans objet chez une partenaire : elle est payée au fixe/CPM/paliers, jamais
  // au clip. Le champ ne sera jamais posé sur une de ses assignations.
  "clipRateSnapshot",
  // ─── QUALIFICATION STRATÉGIQUE — TAXONOMIE INTERNE, JAMAIS EXPOSÉE ────────
  // Savoir qu'une vidéo est du « warmup » ou qu'elle n'est pas rémunérée est une
  // décision de pilotage. L'exposer dirait à la créatrice quelles vidéos comptent
  // moins — et le clippeur n'a pas davantage à le lire. Classés ici EXPLICITEMENT
  // pour que le test d'exhaustivité les voie classés, et le test d'exclusion
  // vérifie leur ABSENCE des payloads.
  "contentType",
  "remunerated",
  // Retrait d'une vidéo du défi : décision de pilotage, du même ordre que
  // `contentType`. L'écran du défi rend le score CALCULÉ côté serveur — la
  // créatrice n'a pas besoin de ce champ pour lire un total juste. (À arbitrer :
  // faut-il le lui DIRE explicitement plutôt que de le taire ? cf rapport.)
  "challengeRemovedAt",
  // Le script du défi choisi : un id interne au défi. Son TEXTE est déjà servi
  // sous `assembledScript` (via `freeScript`) ; l'id ne lui apprend rien.
  "challengeScriptId",
  // Décomposition script / rejeu / traçabilité admin — JAMAIS côté créatrice.
  // SCRIPT LIBRE d'un défi — sorti du champ brut, comme `scriptCombo`. Il est
  // servi à part sous `assembledScript` (cf enrichForCreator) : passer le champ
  // ici en plus le rendrait DEUX FOIS, et le jour où l'un des deux chemins se
  // met à filtrer, l'autre ne filtrerait pas.
  "freeScript",
  // HOOK dérivé du texte figé : servi à part sous `hook` (cf enrichForCreator),
  // avec le repli du défi (`freeScript`) — même raison que ci-dessus.
  "scriptHook",
  "scriptCombo",
  // SCÉNARIO de la conversation — servi à part sous `scriptConversation` (la
  // conv se génère au téléchargement), jamais l'id : même règle que la notif.
  "scenarioId",
  "comboKey",
  "comboImposed",
  "replayedFrom",
  "replayVerbatim",
  "publishedBy",
  // Interne / bookkeeping admin.
  "creatorNameSnapshot",
  "deadlineReminderSentAt",
  "publishDayReminderSentAt",
  "publishEveningReminderSentAt",
  "lastNudgeAt",
  "adminFeedback",
  // Entrée dans la file Validation : mesure du temps de réponse DE L'ÉQUIPE.
  "inReviewSince",
  // Cuisine de la retouche : le passage en cours, le fichier en attente de
  // décision (son URL n'a de sens que pour l'équipe), le détail des coupes.
  "retouchStartedAt",
  "retouchStorageId",
  "retouchBlanksRemoved",
  "retouchNoBlanks",
  // Legacy mono-cible : l'info vit désormais sur les cibles ENRICHIES.
  "accountId",
  "publishedUrl",
  "publishedAt",
  "submittedUrl",
  "submittedAt",
  "submittedPlatform",
  "publicationId",
  // Remplacé par les targets ENRICHIES (jamais le brut du doc).
  "targets",
] as const;

/**
 * ALLOWLIST (pas denylist) : ne garde QUE les champs de CREATOR_ASSIGNMENT_FIELDS.
 * Générique + pur (testable). Le caller (convex/assignments.ts) caste vers le
 * `Pick<Doc<"assignments">>` précis → tsc valide que le portail ne lit rien d'autre.
 */
export function pickCreatorAssignment<T extends object>(a: T): Partial<T> {
  const out: Partial<T> = {};
  for (const k of CREATOR_ASSIGNMENT_FIELDS) {
    const key = k as unknown as keyof T;
    if (a[key] !== undefined) out[key] = a[key];
  }
  return out;
}
