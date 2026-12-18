import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

/**
 * Crons Convex. Auto-découvert (convex/crons.ts) — pas de config supplémentaire.
 *
 * ⚠️ FUSEAU — Convex planifie en UTC ; il ne gère pas les fuseaux nativement.
 * Deux traitements coexistent dans ce fichier, et le choix dépend de l'enjeu :
 *   - heure UTC FIXE quand une heure « à peu près » suffit (les crons de
 *     nettoyage, les syncs d'API) : le décalage d'une heure au changement
 *     d'heure est sans conséquence ;
 *   - cron HORAIRE + garde sur l'heure de Paris quand l'heure est PROMISE à un
 *     humain ou porte du sens métier (bilan du soir, relevé de fin de journée).
 * Le second est le remède annoncé de longue date pour le premier ; ne pas le
 * généraliser par principe, il coûte 23 exécutions à vide par jour.
 */
const crons = cronJobs();

// RELEVÉ DE VUES NOCTURNE — 23h30 EUROPE/PARIS, YouTube ET TikTok/Instagram.
//
// HORAIRE et non quotidien, avec garde sur l'heure de Paris (cf
// convex/nightlyViewsSync.ts) : à heure UTC fixe, « le relevé de 23h30 »
// tomberait à 22h30 tout l'hiver, et le snapshot cesserait de fermer la journée
// qu'il mesure — c'est précisément ce qu'on vient corriger.
//
// REMPLACE les anciens `daily-youtube-views` (07:00 UTC) et
// `daily-tiktok-insta-views` (08:00 UTC). Les garder EN PLUS aurait été payer
// deux fois : la bucketisation par jour UTC (upsertApifySnapshot) fait que le
// relevé du soir ÉCRASE celui du matin dans la même journée UTC.
//
// minuteUTC:30 est imposé par l'heure voulue (23h30 Paris) et coïncide donc avec
// `whop-revenue-sync` — collision assumée : l'un est un appel d'API léger,
// l'autre ne fait que planifier une chaîne de lots.
crons.hourly(
  "nightly-views-sync",
  { minuteUTC: 30 },
  internal.nightlyViewsSync.runNightlySync,
  {},
);

// VEILLE DU RELEVÉ DE NUIT — toutes les 15 min. Une chaîne de lots arrêtée en
// route n'atteint jamais sa fin de run, donc jamais l'alerte « relevé en
// panne » : c'est cette veille qui la constate, sur le journal `nightlyRuns`
// (une alerte par run, cf convex/nightlyRunRules.ts). Hors de la nuit, une
// lecture du dernier run et rien d'autre.
crons.interval(
  "nightly-views-watchdog",
  { minutes: 15 },
  internal.nightlyRunLog.veillerReleveDeNuit,
  {},
);

// RELEVÉ RAPIDE — toutes les 30 min, aux minutes 5 et 35 UTC (donc Paris).
// Relève toutes les 2 h les posts TikTok/Instagram de moins de 36 h, pour que
// l'alerte « ce post décolle » ait de quoi s'évaluer : le relevé nocturne seul
// laissait un trou de plus de 30 h sur 15 % des posts (mesure du 2026-09-26).
//
// Un cron à 30 min pour une cadence de 2 h : le premier relevé d'un post part
// au plus 30 min après la saisie de son lien, au lieu d'attendre le prochain
// créneau de 2 h. La cadence elle-même est tenue post par post
// (cf convex/earlyTracking.ts), et un passage sans rien de dû ne fait qu'une
// lecture. `crons.cron` et non `crons.interval` : l'intervalle part de l'heure
// du déploiement, et la fenêtre de silence autour du relevé de 23 h 30 exige de
// savoir à quelles minutes on tombe. :05/:35 — clair des crons posés à :15, :30,
// :45 et :50.
crons.cron(
  "early-views-readings",
  "5,35 * * * *",
  internal.earlyReadings.runEarlyReadings,
  {},
);

// RADAR : parti dans Kopycat (convex/radar/ du dépôt swarm-site) le 20/11/2026, avec ses tâches planifiées, son
// code et l'export /swarm/export. Plus rien ne le relève d'ici.

// Revenu Whop (rentabilité P2) — ingestion HORAIRE des paiements de chaque projet
// configuré (projects.whop) via l'API Whop. Un délai ~1h est acceptable (pas de
// temps réel, pas de webhook). Idempotent (dédup par whopId) → re-synchroniser ne
// duplique pas. minuteUTC:30 pour décaler des relevés de vues (07/08/09h UTC).
// Aucun arg → tous les projets configurés. Cf convex/whopSync.ts.
crons.hourly(
  "whop-revenue-sync",
  { minuteUTC: 30 },
  internal.whopSync.runHourlySync,
  {},
);

// Compta (onglet Compta) — import HORAIRE du grand livre Whop (GET
// /financial_activity) de chaque projet configuré, depuis 3 jours avant la
// dernière écriture vue, + coût des scans du mois (PostHog). Idempotent (dédup
// par id de ligne). minuteUTC:20 — clair de la sync Whop (:30), de PostHog
// (:45), des crons à :15 et :50. Cf convex/compta.ts.
crons.hourly(
  "compta-ledger-sync",
  { minuteUTC: 20 },
  internal.compta.syncCompta,
  { mode: "incremental" },
);

// Images des conversations Instagram que plus rien ne cite (ni conversation, ni
// journal MCP des 31 derniers jours) — cf convex/instaConvImages.ts. 04:25 UTC.
crons.daily(
  "purge-orphan-insta-conv-images",
  { hourUTC: 4, minuteUTC: 25 },
  internal.instaConvImages.purgerImagesOrphelines,
  {},
);

// Copie des vidéos vers Cloudflare R2, d'où elles sont servies (convex/r2.ts).
// Chaque passage copie la suivante et s'enchaîne tant qu'il en reste ; sans
// configuration R2, il ne fait rien. 5 min : une vidéo envoyée est servie par R2
// avant que la relecture commence, le plus souvent.
crons.interval("copie-videos-r2", { minutes: 5 }, internal.r2.copierSuivant, {});

// Copies R2 dont la vidéo a été supprimée de Convex — après les purges de 04:10
// à 04:25 UTC.
crons.daily("nettoyer-copies-r2", { hourUTC: 4, minuteUTC: 40 }, internal.r2.nettoyerR2, {});

// Vidéos des missions SUPPRIMÉES — gardées 30 jours en archive, puis purgées
// (fichier Convex + copie Stream). Cf convex/deletedVideos.ts. 04:10 UTC, heure
// creuse.
crons.daily(
  "purge-deleted-submitted-videos",
  { hourUTC: 4, minuteUTC: 10 },
  internal.deletedVideos.purgeExpired,
  {},
);

// Compta — relecture QUOTIDIENNE depuis le début du mois précédent : rattrape
// une écriture postée avec une date plus ancienne que la fenêtre horaire.
// 03:20 UTC, heure creuse.
crons.daily(
  "compta-ledger-recent",
  { hourUTC: 3, minuteUTC: 20 },
  internal.compta.syncCompta,
  { mode: "recent" },
);

// Agrégats PostHog (hub Analytics) — ingestion HORAIRE des métriques produit de
// chaque projet configuré (projects.posthog) via l'API HogQL. L'API est lente et
// rate-limitée : on ne l'appelle JAMAIS dans le rendu, les queries lisent le
// cache (posthogCache). Un délai ~1h est acceptable (pilotage, pas de temps
// réel) et un bouton « Actualiser » replanifie à la demande. Idempotent (upsert
// par (projet, key)). minuteUTC:45 pour décaler de la sync Whop (:30) et des
// relevés de vues (07/08/09h UTC). Aucun arg → tous les projets configurés.
// Cf convex/posthogSync.ts.
crons.hourly(
  "posthog-analytics-sync",
  { minuteUTC: 45 },
  internal.posthogSync.runHourlySync,
  {},
);

// Rappels de deadline créateur (email) — QUOTIDIEN. Relance les missions qui
// échoient sous 48 h (retards inclus) et jamais encore relancées. 10:00 UTC :
// clair des relevés de vues (07/08/09h) et de la sync Whop (:30), et heure
// ouvrée en Europe. Anti-spam : marqueur assignments.deadlineReminderSentAt →
// une mission ne génère qu'UN rappel. No-op complet si l'env Resend est absente
// (dev/preview). Cf convex/emails.ts.
crons.daily(
  "creator-deadline-reminders",
  { hourUTC: 10, minuteUTC: 0 },
  internal.emails.runDeadlineReminders,
  {},
);

// Rappels du JOUR DE PUBLICATION (email) — HORAIRE, parce que l'heure est celle
// de la créatrice : 9 h « aujourd'hui tu publies », 20 h « il manque le lien
// Instagram ». Chaque run ne retient que les créatrices qui sont à 9 h ou à
// 20 h chez elles. Un rappel de chaque sorte par mission (marqueurs
// assignments.publish*ReminderSentAt). No-op sans Resend. Cf
// convex/publishReminders.ts.
crons.hourly(
  "creator-publish-day-reminders",
  { minuteUTC: 0 },
  internal.emails.runPublishReminders,
  {},
);

// Digest quotidien des notifications hors-app — UN message par projet configuré,
// et AUCUN message s'il n'y a rien à signaler (trois sections vides → pas
// d'envoi). 06:00 UTC = 08:00 Europe/Paris en ÉTÉ, 07:00 en HIVER : le décalage
// DST est ici sans conséquence (c'est un point du matin, pas une heure exacte),
// même arbitrage que l'en-tête de ce fichier. Clair des relevés de vues
// (07/08/09h) et des rappels créateurs (10h). No-op complet si aucun projet n'a
// de canal configuré. Cf convex/notifications.ts.
crons.daily(
  "daily-ops-digest",
  { hourUTC: 6, minuteUTC: 0 },
  internal.notifications.runDailyDigest,
  {},
);

// BILAN DE FIN DE JOURNÉE — un message par créatrice ayant encore des posts
// prévus AUJOURD'HUI non publiés. HORAIRE, et c'est le point : chaque projet ne
// tire que lorsque l'heure de PARIS vaut son heure configurée (21 h par défaut).
//
// C'est exactement le remède annoncé dans l'en-tête de ce fichier : un cron
// quotidien à heure UTC fixe glisserait au changement d'heure d'octobre, et « le
// bilan de 21 h » arriverait à 20 h tout l'hiver. Pour un point de tracking de
// vues, une heure de décalage est sans conséquence ; pour un bilan de fin de
// journée annoncé à une heure précise, c'en est une.
//
// minuteUTC:15 — clair des crons horaires déjà posés (:30 Whop, :45 PostHog).
// L'action est un no-op complet pour tout projet dont ce n'est pas l'heure.
crons.hourly(
  "evening-unpublished-reports",
  { minuteUTC: 15 },
  internal.notifications.runEveningReports,
  {},
);

// Balayage des blobs orphelins du File Storage — QUOTIDIEN. Filet de sécurité
// pour les uploads ABANDONNÉS (blob POSTé, mutation d'attache jamais passée) :
// aucune suppression de row ne peut les rattraper, ils ne sont référencés nulle
// part. 04:15 UTC — creux de nuit, clair des relevés de vues (07/08/09h) et des
// crons horaires (:30 Whop, :45 PostHog). Fenêtre de grâce de 24 h côté
// mutation → un upload en cours n'est JAMAIS touché. Cf convex/storageCleanup.ts.
crons.daily(
  "purge-orphan-storage-blobs",
  { hourUTC: 4, minuteUTC: 15 },
  internal.storageCleanup.purgerBlobsOrphelins,
  {},
);

// Expiration des rushes jamais retenus — QUOTIDIEN. Un hook brut qui n'a pas
// servi en 60 jours n'a plus de valeur d'usage et son binaire encombre Drive :
// le rush passe `expired` et son fichier est purgé (métadonnées conservées).
// Ne touche QUE les rushes encore libres — un rush déjà retenu ne périme pas,
// la purge emporterait le binaire sous le clip en cours. 04:45 UTC : creux de
// nuit, juste après la purge des blobs orphelins (04:15) avec laquelle il partage
// la nature — du nettoyage — et clair de tous les relevés (07/08/09h) et des
// crons horaires (:30 Whop, :45 PostHog, sur d'autres heures). Idempotent :
// rejouer ne repasse pas sur ce qui est déjà expiré. Cf convex/rushes.ts.
crons.daily(
  "expire-unassigned-rushes",
  { hourUTC: 4, minuteUTC: 45 },
  internal.rushes.runExpiration,
  {},
);

// ATTRIBUTION DE CONVERSION par créatrice — QUOTIDIEN, juste après le relevé de
// vues de 23h30. HORAIRE gardé sur l'heure de PARIS (même remède que
// nightly-views-sync) ; l'action collecte LA VEILLE (jour Paris complet) et
// backfille 30 jours au premier run d'un projet. minuteUTC:50 — clair des
// crons horaires posés (:15 bilans, :30 Whop+vues, :45 PostHog).
crons.hourly(
  "creator-conversions-sync",
  { minuteUTC: 50 },
  internal.conversionSync.runConversionSync,
  {},
);

// ACCUEIL ADMIN PRÉ-CALCULÉ (décisions + total dû), CLASSEMENT DU PORTAIL et
// ÉCRAN PAIEMENTS (lignes + carte Rentabilité) — le cron tourne toutes les
// HEURES (30 min jusqu'au 2026-11-20 : le fondateur a choisi l'heure pour la
// facture, ~0,6 Go de lectures en moins par jour) ; depuis le 2026-12-14, il ne
// recalcule la paie et la rentabilité que toutes les 3 h (heures de Paris de
// PAY_REFRESH_HOURS_PARIS, cf convex/dashboardCache.ts), les décisions restant
// horaires. Une mutation d'argent, elle, fait recalculer la paie dans les 20 s,
// cf `invalidatePayCaches`. Ces vues
// relisaient tout le projet à chaque affichage et à chaque écriture de la
// journée. Le total dû et le classement sortent d'UN passage de paie (ils
// avaient chacun leur cron jusqu'au 2026-11-20). Intervalle, pas heure fixe :
// c'est ce qui borne leur retard, quel que soit ce qui a fait bouger un montant
// (relevé, publication, barème, bascule de cycle). N'écrit rien si le résultat
// n'a pas changé. Cf convex/dashboardCache.ts, convex/leaderboardCache.ts.
// RÉSULTATS DE LA VITRINE (section « Les résultats » de l'accueil public) —
// une fois par jour, 5 h 50 à Paris l'hiver : après le relevé du soir et le
// passage de paie de 4 h, dont il lit les deux lots de la carte Rentabilité.
// Un cumul depuis le lancement bouge peu en un jour ; les cœurs de l'onglet
// Analytics, eux, lisent plusieurs Mo. Cf convex/showcaseResults.ts.
crons.daily(
  "showcase-results-refresh",
  { hourUTC: 4, minuteUTC: 50 },
  internal.showcaseResults.refresh,
  {},
);

// POULS DU STUDIO (page carrières) — vues gagnées par jour sur deux semaines et
// changements livrés sur Jarvia par jour sur trente jours. Juste après les
// résultats : même projet, même rythme, une ligne de cache (convex/showcasePulse).
crons.daily(
  "showcase-pulse-refresh",
  { hourUTC: 4, minuteUTC: 55 },
  internal.showcasePulse.refresh,
  {},
);

// CANDIDATURES — effacées deux ans après leur envoi, comme /privacy le promet
// (convex/careers.ts, `purgeOldApplications`). Lit l'index, pas la table.
crons.daily(
  "job-applications-purge",
  { hourUTC: 3, minuteUTC: 35 },
  internal.careers.purgeOldApplications,
  {},
);

// FERMETURES DE COMPTE demandées depuis l'app : efface les créatrices dont le
// dernier paiement est passé et qui n'ont plus rien à recevoir
// (convex/accountDeletion.ts). Lit l'index des demandes en cours, rien d'autre
// quand il n'y en a pas.
crons.daily(
  "account-deletions",
  { hourUTC: 3, minuteUTC: 40 },
  internal.accountDeletion.processDueDeletions,
  {},
);

crons.interval(
  "admin-dashboard-cache-refresh",
  { minutes: 60 },
  internal.dashboardCache.refreshAll,
  {},
);

// CLÉ DE POST des publications qui n'en ont pas — toutes les heures, minute 17.
// Sans clé, une publication échappe à la garde « lien déjà rattaché à une autre
// mission » (convex/postDuplicateGuard). Toutes les écritures de lien la posent ;
// cette tâche rattrape celles d'avant la clé (≈ 2 400 au déploiement, par lots
// de 200 qui s'enchaînent) puis tout chemin qui l'oublierait. Lit l'index des
// lignes SANS clé : vide, elle ne coûte rien. Cf convex/postDuplicates.ts.
crons.hourly(
  "backfill-post-keys",
  { minuteUTC: 17 },
  internal.postDuplicates.backfillPostKeys,
  {},
);

// ACTIVITÉ TENUE DES CRÉATRICES (table `creatorActivity`) — toutes les heures,
// minute 53. Pose la ligne des fiches qui n'en ont pas encore (≈ toutes au
// déploiement, par lots de 20 qui s'enchaînent ; ensuite, les fiches créées
// dans l'heure). Une fois à jour : une ligne et une plage vide lues. Tant
// qu'une fiche n'a pas de ligne, l'écran Créateurs la recalcule — la sortie
// est la même, seule la lecture coûte plus. Cf convex/creatorActivity.ts.
crons.hourly(
  "activite-createurs-remplissage",
  { minuteUTC: 53 },
  internal.creators.remplirActiviteCreatrices,
  {},
);

// NUMÉRO DANS LE COMPTEUR D'ID (`publications.idNum`) des publications qui ne
// l'ont pas — toutes les heures, minute 23. Rattrape celles d'avant le champ
// (lots de 500 qui s'enchaînent) puis tout chemin qui l'oublierait. Lit les
// plages SANS numéro de l'index : vides, elles ne coûtent rien. Le prochain id
// est juste avant comme après (cf publications.prochainIdPublication). :23 —
// clair des crons horaires posés à :00, :15, :17, :20, :30, :41, :45 et :50.
crons.hourly(
  "backfill-publication-id-num",
  { minuteUTC: 23 },
  internal.publications.remplirIdNum,
  {},
);

// LIEN PUBLICATION → MISSION (`publications.assignmentId`) des publications qui
// ne l'ont pas — toutes les heures, minute 41. Rattrape celles d'avant le champ
// (≈ 3 200 au déploiement, par lots de 1 000 qui s'enchaînent, un projet à la
// fois) puis tout chemin qui l'oublierait. Lit l'index des lignes SANS lien :
// vide, elle ne coûte rien. :41 — clair des crons posés à :05/:35, :15, :17,
// :20, :30, :45 et :50. Cf convex/publicationLinks.ts.
crons.hourly(
  "backfill-publication-assignments",
  { minuteUTC: 41 },
  internal.publicationLinks.remplir,
  {},
);

// TOTAUX DE L'ÉCRAN « CONVERSION » (all-time) — tous les jours à 05:10 UTC.
// Démarre le remplissage des projets qui n'en ont pas, relance une chaîne de
// remplissage restée en plan, refait la partie Whop si les comptes internes ont
// changé. Rempli, il lit une ligne d'état par projet. Cf convex/conversionSync.ts,
// « Totaux all-time ».
crons.daily(
  "totaux-conversion",
  { hourUTC: 5, minuteUTC: 10 },
  internal.conversionSync.relancerTotaux,
  {},
);

export default crons;
