import { defineSchema, defineTable } from "convex/server";
import { authTables } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { countryValidator } from "./countries";
import { plateformeValidator } from "./platforms";
import { annulationValidator } from "./mcpAnnulation";
import { networkSearchValidator } from "./radarNetworkSearch";

/**
 * P2 Multi-tenant — rollout terminé (2 phases, à cause du deploy atomique
 * TD-006 qui pousse le schéma AVANT toute migration data) :
 *
 *  Phase 1 (commit feat(multi-tenant)) — projectId v.optional + tables
 *  projects/memberships + indexes ; migration setupRepackitProject backfille
 *  projectId partout et unset vuesJ1/J3/J7. Exécutée en prod le 2026-06-12.
 *
 *  Phase 2 (CE commit) — la prod étant backfillée, on RESSERRE projectId en
 *  v.id("projects") (non-optional) sur les 9 tables métier et on RETIRE
 *  vuesJ1/J3/J7 du schéma. Le succès du push (build npx convex deploy) prouve
 *  qu'aucun doc prod ne viole ce schéma resserré.
 *
 *  Reste différé : TD-017 (comptes.actif) — encore lu par lib/compte-status.ts
 *  et ~12 specs e2e.
 */
/**
 * UNE LIGNE de paie. Extrait de la table `payments` parce qu'un SECOND endroit
 * en a besoin : le reçu d'annulation (`undo`), qui garde l'état exact d'avant le
 * paiement. Deux copies de ce validateur, c'est la certitude qu'un jour l'une
 * acceptera un `kind` que l'autre refuse — et l'annulation échouerait alors sur
 * une ligne parfaitement valide.
 */
const paymentLineItem = v.object({
  // Optionnel : un palier de bonus CUMULÉ (bonus_tier) n'est lié à aucun
  // assignment précis (récompense créateur-niveau).
  assignmentId: v.optional(v.id("assignments")),
  // PHRASE FIGÉE au paiement, en français. Historique : ne jamais la
  // réécrire. Elle reste le REPLI d'affichage des lignes écrites avant
  // `detail`.
  label: v.string(),
  // Données STRUCTURÉES de la ligne, pour recomposer le libellé À
  // L'AFFICHAGE, dans la langue du lecteur. Une créatrice US voyait
  // « Fixe — 3 vidéos publiées » sur son écran de paie, et aucune
  // extraction ne pouvait le corriger : c'est de la donnée, pas de
  // l'interface. Optionnel → 0 migration ; absent ⇒ on rend `label`.
  detail: v.optional(
    v.object({
      /** kind « fixed » : nombre de vidéos publiées du groupe. */
      videoCount: v.optional(v.number()),
      /** kind « cpm » : vues retenues pour le calcul. */
      views: v.optional(v.number()),
      /** kind « retainer » : index de cycle, 1-indexé à l'affichage. */
      cycleIndex: v.optional(v.number()),
      /** kind « challenge » : nom du défi gagné, figé au paiement. Le
       *  libellé se recompose autour dans la langue de la lectrice. */
      challengeName: v.optional(v.string()),
      /** kind « video_bonus » : COMPLÉMENT reporté — le bonus d'une vidéo d'un
       *  cycle déjà payé, franchi après ce paiement (cf convex/videoBonusCarry).
       *  Absent = bonus de la vidéo dans son propre cycle. */
      carriedOver: v.optional(v.boolean()),
    }),
  ),
  amount: v.number(),
  // base/bonus = LEGACY (accrual à l'écriture ; bonus = bonus PAR VIDÉO v1).
  // fixed/cpm = pricing par vidéo, GELÉS au paiement. bonus_tier = palier
  // de bonus CASH sur cumul (v2), GELÉ au paiement — DISJOINT de `bonus`
  // (aucune période ne peut double-compter les deux).
  // clip = montant fixe par clip d'un CLIPPEUR (accru à la publication,
  // 1 ligne par clip et non par cible). retainer = forfait de cycle d'un
  // TALENT (gelé au paiement du cycle). Les deux sont ADDITIFS : quatre
  // modèles de rémunération, quatre kinds lisibles dans le grand livre.
  // Réutiliser `clip` pour un talent ferait mentir l'écran et tout export ;
  // réutiliser `base` mettrait un forfait dans le seau de l'accrual legacy
  // par post, et « base = une vidéo publiée » deviendrait faux pour une
  // population qui ne publie rien.
  // challenge = PRIME d'une victoire de défi. Un kind À PART, et non un
  // `bonus_tier` recyclé : une prime de défi n'est pas un palier de
  // cumul, elle ne se déclenche pas sur les mêmes faits, et le grand
  // livre doit pouvoir les distinguer six mois plus tard. C'est la règle
  // que ce même commentaire pose déjà pour `clip` et `retainer`.
  //
  // ⚠️ UNE LIGNE PAR VICTOIRE, jamais agrégée — à la différence de
  // `bonus_tier`, gelé en une ligne unique dont le commentaire d'origine
  // reconnaît qu'« aucun détail par palier n'est récupérable », ce qui
  // force `unlockIsFrozen` à raisonner par fenêtre. Ici chaque ligne
  // nomme son défi : l'annulation reste vérifiable, et l'écran lisible.
  kind: v.union(
    v.literal("base"),
    v.literal("bonus"),
    v.literal("fixed"),
    v.literal("cpm"),
    v.literal("bonus_tier"),
    v.literal("clip"),
    v.literal("retainer"),
    v.literal("challenge"),
    // video_bonus = BONUS PAR VIDÉO (seuils de vues d'UNE vidéo, cf
    // pricings.videoBonus), GELÉ au paiement. Un kind À PART : ni `bonus` (le
    // bonus par vidéo v1, accru à l'écriture dans le seau legacy), ni
    // `bonus_tier` (cumul créatrice-niveau). UNE LIGNE PAR VIDÉO, avec son
    // assignmentId et `detail.views` = l'assiette retenue — même règle que
    // `challenge` : le grand livre doit pouvoir dire quelle vidéo a touché quoi.
    v.literal("video_bonus"),
  ),
  // Chantier C — plateforme du post (paiement PAR POST : N lineItems base
  // par assignment, 1 par cible). Optional : le bonus (1/assignment) et
  // les lineItems legacy n'en portent pas.
  platform: v.optional(
    plateformeValidator,
  ),
});

/** Une ligne de « ce qui sort du lot » : vidéos jugées et celles à 3× la normale. */
const insightBucketValidator = v.object({ key: v.string(), label: v.optional(v.string()), n: v.number(), wins: v.number() });

export default defineSchema({
  // ─── Remédiation sécurité — tables Convex Auth ───────────────────────────
  // authSessions / authAccounts / authRefreshTokens / authVerificationCodes /
  // authVerifiers / authRateLimits viennent du spread. `users` est redéfinie
  // ci-dessous (champs standard de authTables.users À L'IDENTIQUE + extension
  // `role`) — pattern documenté Convex Auth pour étendre la table users.
  ...authTables,
  users: defineTable({
    name: v.optional(v.string()),
    image: v.optional(v.string()),
    email: v.optional(v.string()),
    emailVerificationTime: v.optional(v.number()),
    phone: v.optional(v.string()),
    phoneVerificationTime: v.optional(v.number()),
    isAnonymous: v.optional(v.boolean()),
    // Extension RepackIt : rôle global. "superadmin" = créé via la fenêtre
    // bootstrap (1er compte) ; "member" = futurs comptes invités (P4).
    // Optional par sécurité (un user créé par un chemin librairie sans rôle
    // reste valide) — traiter undefined comme "member" côté checks.
    role: v.optional(v.union(v.literal("superadmin"), v.literal("member"))),
    // ─── LANGUE D'INTERFACE (i18n) ────────────────────────────────────────────
    // Code de langue ("fr" | "en"). ABSENT ⇒ "fr" : aucune migration, tout
    // compte existant reste en français. Ce champ FAIT FOI une fois le compte
    // créé ; il est matérialisé dans le cookie NEXT_LOCALE pour que le rendu
    // serveur n'ait pas à attendre Convex.
    locale: v.optional(v.string()),
  })
    .index("email", ["email"])
    .index("phone", ["phone"]),

  // ─── P2 Multi-tenant — projets ───────────────────────────────────────────
  // Un projet = un espace de distribution isolé (RepackIt, et futures apps).
  // TOUTES les tables métier sont scopées par projectId. slug unique (imposé
  // côté mutation). accentColor = hex pour le theming P10. payoutDay 1-28.
  projects: defineTable({
    name: v.string(),
    slug: v.string(),
    // Adresses QUITTÉES (Modifier le projet) : un lien `/admin/<ancienne>/…`
    // déjà partagé mène à l'adresse actuelle, et aucun autre projet ne peut les
    // reprendre. ABSENT = le projet n'a jamais changé d'adresse.
    previousSlugs: v.optional(v.array(v.string())),
    accentColor: v.string(),
    payoutDay: v.number(),
    status: v.union(v.literal("active"), v.literal("archived")),
    createdAt: v.number(),
    // Branding configurable PAR PROJET (aucun hardcode slug). Tout optionnel →
    // 0 migration ; un projet sans ces champs garde le comportement actuel
    // (initiale colorée dans le switcher, aucune section "Outils").
    //
    // logoUrl : image affichée à la place de l'initiale+accent dans le
    // ProjectSwitcher (URL publique, ex. /brand/snytch-logo.jpeg ou une URL
    // externe). Absent ⇒ fallback initiale + accentColor.
    logoUrl: v.optional(v.string()),
    // Fichier du logo quand il a été TÉLÉVERSÉ depuis l'app (« Modifier le
    // projet »). `logoUrl` porte alors son URL de service ; ce pointeur ne sert
    // qu'à effacer le blob au remplacement, au retrait et à la suppression du
    // projet. Absent pour un logo posé en chemin statique (/brand/…).
    logoStorageId: v.optional(v.id("_storage")),
    // sidebarLinks : liens externes propres au projet, rendus dans la sidebar
    // (section "Outils") et ouverts dans un nouvel onglet. icon = nom optionnel
    // d'icône lucide (cf lib/sidebar-link-icon.ts), fallback "lien externe".
    sidebarLinks: v.optional(
      v.array(
        v.object({
          label: v.string(),
          url: v.string(),
          icon: v.optional(v.string()),
        }),
      ),
    ),
    // ─── Dépôt de fichiers (Drive) — ouvert sur ce projet ? ───────────────────
    // Remplace le gate `slug === "snytch"` en dur du chemin Drive. ABSENT ⇒
    // repli EXACT sur le comportement d'avant : Snytch ouvert, tout le reste
    // fermé (cf convex/fileDrop.isFileDropEnabled) → 0 migration, Snytch
    // inchangé. Un booléen explicite l'emporte dans les deux sens.
    //
    // ⚠️ NE COMMANDE QUE LE DÉPÔT. Le régime STRICT de disponibilité des comptes
    // (isAccountAvailable({strict}), appelé par validateTargets et
    // confirmPublicationCore) reste sur `projects.isSnytchProject` et n'est PAS
    // concerné : les fusionner ferait cesser silencieusement d'être vrai
    // l'invariant « un compte non validé ne peut rien publier » (risque 8 du
    // diagnostic). Posé via projects.setTalentSettings (gardée par bloc).
    //
    // Le portail PARTENAIRE (« Mes fichiers ») lit la MÊME décision, servie
    // résolue par le serveur (getMyCreatorProjects / projectForClient) — plus
    // aucun écran ne compare le slug.
    // Durée de warmup DU PROJET, par plateforme (jours). Absent ⇒ barème de
    // dernier recours (lib/warmup.WARMUP_TARGET_DAYS_FALLBACK).
    //
    // POURQUOI PAR PROJET. C'est une règle PRODUIT, pas une constante technique :
    // depuis le 2026-12-04, tous les projets chauffent 3 jours sur TikTok et
    // Instagram, mais chacun peut régler la sienne. Le
    // 2026-06-23 (d1265cb), porter TikTok de 3 à 7 « pour l'app » a changé la
    // règle de Snytch en silence et fait attendre ses créatrices quatre jours de
    // trop par compte pendant deux mois.
    //
    // La durée reste FIGÉE sur comptes.warmupProtocol.targetDays au démarrage :
    // modifier ce barème n'affecte QUE les warmups à venir.
    // Chaque plateforme est FACULTATIVE : un projet ne définit que celles de
    // son périmètre. Snytch ne fait pas de YouTube — lui donner une valeur
    // serait affirmer une règle qui n'existe pas. Une plateforme non définie
    // retombe, champ par champ, sur le dernier recours.
    warmupTargetDays: v.optional(
      v.object({
        tiktok: v.optional(v.number()),
        instagram: v.optional(v.number()),
        youtube: v.optional(v.number()),
        facebook: v.optional(v.number()),
        snapchat: v.optional(v.number()),
      }),
    ),
    fileDropEnabled: v.optional(v.boolean()),
    // Dossier Drive RACINE du projet : les dossiers de ses créatrices y sont
    // créés. ABSENT ⇒ Snytch retombe sur l'env SNYTCH_DRIVE_ROOT_FOLDER_ID
    // (0 migration), tout autre projet n'a PAS de racine → aucun dossier créé.
    // Il n'existe plus de racine globale : elle créait les dossiers de n'importe
    // quel projet dans le Drive de Snytch (cf convex/fileDrop.resolveDriveRootFolder).
    // Le service account doit avoir accès en écriture à ce dossier.
    driveRootFolderId: v.optional(v.string()),
    // ─── Validation des comptes — règle de PUBLICATION du projet ──────────────
    // "strict" : un compte ne reçoit de mission et ne publie qu'une fois validé
    // « actif » par l'admin. "lenient" : un warmup terminé suffit. ABSENT ⇒
    // repli exact sur l'ancien test de slug : Snytch strict, le reste souple
    // (0 migration). Lu par UN SEUL point (projects.isStrictAccountValidationFor,
    // cf convex/accountValidation.ts) : attribution et publication doivent lire
    // la même règle, sinon un compte non validé passe entre les deux.
    accountValidation: v.optional(
      v.union(v.literal("strict"), v.literal("lenient")),
    ),
    // ─── Script en deux zones (🎬 dans la vidéo / 📝 en description) ─────────
    // AFFICHAGE seulement (le texte figé des missions n'est jamais réécrit).
    // ABSENT ⇒ repli exact sur l'ancien test de slug : Snytch en deux zones, le
    // reste en bloc unique (0 migration). Lu par convex/scriptZonesSetting.
    scriptZonesEnabled: v.optional(v.boolean()),
    // ─── COOLDOWN de combo de script, en jours (règle ÉDITORIALE du projet) ───
    // Un comboKey programmé (ou publié) à moins de N jours d'une date visée n'est
    // pas réattribuable à cette date, quel que soit le compte ou la créatrice.
    // Absent ⇒ dernier recours (convex/comboCooldown.COMBO_COOLDOWN_DAYS_FALLBACK
    // = 1 jour). `0` est une valeur DÉFINIE : elle désactive le cooldown — d'où
    // la lecture par `comboCooldownDaysOf` et jamais par `?? FALLBACK` en place.
    //
    // MÊME NATURE que `warmupTargetDays` ci-dessus : une règle produit qui se
    // règle à l'usage, sans PR, et qui n'a pas à être la même d'un projet à
    // l'autre. Édité par projects.setComboCooldownDays (gardée par bloc, écran
    // /scripts).
    //
    // C'est la seule règle qui interdit un script : depuis le 11/11/2026 un
    // script déjà fait peut revenir chez la même créatrice (le tirage préfère
    // seulement ce qu'elle n'a jamais fait, cf convex/comboRecency). Le délai
    // vaut aussi entre ses propres vidéos.
    //
    // N'agit que sur les tirages À VENIR : un combo déjà attribué est figé sur
    // son assignation et n'est jamais rejugé.
    comboCooldownDays: v.optional(v.number()),
    // ─── BRIEF PERMANENT du talent — quel format lui sert de consigne ─────────
    // Le talent n'a pas d'assignation : son brief est PERMANENT, le même à chaque
    // dépôt (« voilà comment on filme un hook chez nous »). Plutôt qu'un champ
    // texte de plus, il pointe un `formats` existant — l'admin l'édite avec
    // l'outil qu'il connaît déjà, exemples vidéo compris.
    // ⚠️ Seuls `brief` et `exampleVideos` de ce format sortent côté talent (cf
    // convex/talentBriefFields.ts) : les `hooks` sont des textes de SCRIPT et
    // `rateModel` est de la paie. Absent = aucun brief affiché (état honnête,
    // jamais un écran vide inexpliqué). Posé via projects.setTalentSettings.
    talentBriefFormatId: v.optional(v.id("formats")),
    // ─── Grille de bonus par DÉFAUT du projet (paliers cumul de vues) ──────────
    // Grille (pricings) héritée par toute créatrice SANS grille perso
    // (creators.bonusPricingId). Sert l'AFFICHAGE (progression) ET la PAIE
    // (déblocages) via effectiveBonusPricing → cohérence garantie. La grille
    // perso PRIME. undefined = pas de défaut (comportement historique : une
    // créatrice sans grille perso n'a aucun palier). Optional → 0 migration.
    defaultBonusPricingId: v.optional(v.id("pricings")),
    // ─── Ingestion revenu Whop (rentabilité P2) — mapping projet ↔ compte Whop ─
    // Chaque projet Jarvia peut être relié à UN compte Whop (company) et,
    // optionnellement, à des plans/produits précis. La CLÉ API Whop n'est JAMAIS
    // stockée ici (secret) : `apiKeyEnvVar` NOMME la variable d'environnement
    // (Convex env) qui la porte — la clé vit uniquement dans l'env, jamais en base
    // ni en dur. companyId (ex. Snytch "biz_e1zcXWKzcgHgt9") et planIds ne sont
    // pas secrets. Absent = pas d'ingestion Whop pour ce projet. Posé via
    // whopSync.setWhopConfigBySlug (interne, `npx convex run`).
    whop: v.optional(
      v.object({
        companyId: v.string(),
        // Restreint l'import à ces plans/produits (anti-mélange si une même
        // company sert plusieurs projets). Vide/absent = tous les paiements.
        planIds: v.optional(v.array(v.string())),
        // NOM de la variable d'env portant la clé API (jamais la clé elle-même).
        apiKeyEnvVar: v.string(),
      }),
    ),
    // ─── Ingestion PostHog (hub Analytics) — mapping projet ↔ projet PostHog ──
    // MÊME contrat de secret que `whop` ci-dessus : la clé API personnelle
    // PostHog n'est JAMAIS stockée ici — `apiKeyEnvVar` NOMME la variable d'env
    // (Convex env) qui la porte. `posthogProjectId` (numérique côté PostHog,
    // conservé en string) et `host` ne sont pas secrets. Absent = AUCUN appel
    // PostHog pour ce projet et section Analytics en état « non configuré ».
    // Posé via posthogSync.setPosthogConfigBySlug (interne, `npx convex run`).
    posthog: v.optional(
      v.object({
        posthogProjectId: v.string(),
        // Région d'hébergement du projet PostHog → base d'URL de l'API.
        host: v.union(v.literal("eu"), v.literal("us")),
        apiKeyEnvVar: v.string(),
      }),
    ),
    // ─── Devises — le produit en a DEUX (jamais un défaut) ──────────────────
    // La PAIE créatrices (fixe, CPM, bonus, paliers, dû, cycles) est en DOLLARS ;
    // le REVENU Whop est en euros (sa devise vient de whopPayments.currency).
    // `payCurrency` code ISO de la paie (ex. "usd"). ABSENT ⇒ les montants de paie
    // s'affichent SANS symbole (jamais inventer une devise). Posé via
    // projects.setProjectCurrencyBySlug (interne, `npx convex run`).
    // Depuis les barèmes en devise (2026-10-03), c'est la devise de paie PAR
    // DÉFAUT et de RÉFÉRENCE : celle d'un barème, d'une vidéo ou d'une créatrice
    // qui n'en porte pas, et celle dans laquelle les écrans d'analyse ramènent
    // les paies des autres devises (cf convex/payCurrency).
    payCurrency: v.optional(v.string()),
    // Taux de change pour EXPRIMER la paie dans la devise du revenu, UNIQUEMENT
    // pour les métriques qui croisent les deux (marge = revenu − coût, marge %).
    // 1 unité de payCurrency = fxRateToRevenue unités de la devise du revenu (ex.
    // 1 $ = 0,92 €). ABSENT ⇒ la marge combinée n'est PAS calculée (ni inventée).
    fxRateToRevenue: v.optional(v.number()),
    // Taux des AUTRES devises encaissées (hors paie), vers la devise du revenu :
    // 1 unité de `currency` = `rate` unités du revenu. Le catalogue Whop vend en
    // euros, en dollars et, depuis le 13/09/2026, en dinars serbes (RSD) : sans
    // un taux par devise, une seule vente en dinars remettait tous les montants
    // à zéro. Posé via projects.setProjectFxRateBySlug.
    fxRatesToRevenue: v.optional(
      v.array(v.object({ currency: v.string(), rate: v.number() })),
    ),
    // ─── Refs d'INFLUENCEUSES (chemin court snytch.co) ──────────────────────
    // Des refs qui appartiennent à quelqu'un de NOMMÉ sans être des créatrices :
    // elles n'entrent ni dans le moteur de paie, ni dans le portail, ni dans les
    // assignations. Leur seule existence dans le produit est la ligne
    // d'attribution du bloc « Ce que ça a rapporté ».
    //
    // POURQUOI ICI et pas une fiche `creators` : leur créer une fiche les ferait
    // apparaître dans les écrans de paie, les cycles et le portail créateur pour
    // une seule ligne d'attribution. Relevé en prod : `gio`, `asly`, `paredes`,
    // `sabrina` et `hilary` ont du trafic et des ventes sans aucune fiche, et
    // l'écran les étiquetait « ref sans créatrice rattachée » — ce qui se lit
    // comme une donnée à corriger alors que c'est une catégorie normale.
    //
    // Une ref ne peut appartenir qu'à UNE personne : le croisement avec
    // `creators.refSlug` est refusé à l'écriture (cf conversionAttribution.refConflicts).
    // Posé par projects.setInfluencerRefsBySlug (interne, `npx convex run`).
    influencerRefs: v.optional(
      v.array(v.object({ ref: v.string(), name: v.string() })),
    ),
    // ─── Notifications hors-app (Telegram) — canal PAR PROJET ─────────────────
    // MÊME contrat de secret que `whop` et `posthog` ci-dessus : le JETON du bot
    // n'est JAMAIS stocké ici — `tokenEnvVar` NOMME la variable d'env (Convex env)
    // qui le porte. `chatId` (destinataire : conversation ou groupe, négatif pour
    // un groupe) n'est pas un secret et vit en base — c'est précisément ce qui
    // rend le destinataire modifiable depuis l'écran admin SANS redéploiement.
    // Absent = AUCUNE notification pour ce projet. Édité par
    // notifications.setNotifySettings (gardée par bloc, écran /notifications).
    notify: v.optional(
      v.object({
        // Union d'un seul membre AUJOURD'HUI : le transport est isolé dans
        // convex/notifyApi.ts, ajouter "slack" = un second sendX, pas une refonte.
        channel: v.literal("telegram"),
        chatId: v.string(),
        tokenEnvVar: v.string(),
        // LISTE D'AUTORISATION des événements actifs (clés de
        // convex/notificationEvents.ts). Ce qui n'y figure pas est ÉTEINT.
        // Un tableau plutôt qu'un objet de 7 booléens : ajouter un 8e événement
        // plus tard ne demande alors aucune migration, et il arrive éteint.
        enabledEvents: v.array(v.string()),
        // ─── Heure du BILAN DE FIN DE JOURNÉE, en heure de PARIS (0-23) ───────
        // Absent ⇒ 21 h. Le cron est HORAIRE et chaque projet ne tire que lorsque
        // l'heure de Paris vaut cette valeur : une heure UTC fixe glisserait d'une
        // heure au changement d'heure d'octobre, et « le bilan de 21 h » arriverait
        // à 20 h tout l'hiver. Un entier, pas un timestamp — c'est une intention
        // d'horloge murale (même raisonnement que assignments.postWindow).
        eveningHourParis: v.optional(v.number()),
      }),
    ),
  }).index("by_slug", ["slug"]),

  // Appartenance d'un user à un projet, avec rôle par-projet. Le superadmin
  // (users.role) a accès implicite à TOUS les projets sans membership (cf
  // requireProjectAccess dans convex/functions.ts). La séparation admin vs
  // creator par fonction arrive en P4+ ; ici tout membre du projet passe.
  memberships: defineTable({
    userId: v.id("users"),
    // Requis (greenfield, pas de migration) — NE PAS rendre optional.
    projectId: v.id("projects"),
    // "creator" = créateur PARTENAIRE historique (flux inchangé). "talent" et
    // "clipper" sont deux populations AJOUTÉES À CÔTÉ, avec des littéraux
    // DISTINCTS — et c'est précisément ce qui rend l'ajout sûr : requireCreator
    // (convex/functions.ts) exige role === "creator", donc un talent ou un
    // clippeur est rejeté MÉCANIQUEMENT de toutes les fonctions créateur
    // existantes, sans qu'aucune d'elles soit modifiée. Le littéral dérive de
    // `creators.kind` au signup (cf convex/roles.roleForKind + convex/auth.ts).
    // "manager" = ADMIN RESTREINT. Littéral AJOUTÉ à côté des autres, jamais
    // en remplacement : les memberships existants gardent "admin" et donc leurs
    // accès actuels, d'où ZÉRO migration. Même patron que l'ajout de "talent" et
    // "clipper" en 2026. Ce que peut un manager est décidé par `permissions`
    // ci-dessous ; "admin" reste « tout », sans permissions à écrire.
    //
    // ⚠️ CHAMP D'HÉRITAGE, EN LECTURE SEULE DEPUIS LE MULTI-RÔLES. La vérité est
    // `roles` ci-dessous. Ce champ est devenu `optional` pour qu'une écriture
    // puisse l'EFFACER en posant `roles` : un document ne doit jamais porter les
    // deux, sans quoi on aurait deux sources de vérité qui divergent en silence.
    // Les documents d'avant, eux, ne portent que lui — `rolesOf` les lit comme un
    // ensemble d'un élément, d'où ZÉRO migration ici aussi.
    // NE PAS écrire ce champ dans du code neuf : passer par `roles`.
    role: v.optional(
      v.union(
        v.literal("admin"),
        v.literal("manager"),
        v.literal("creator"),
        v.literal("talent"),
        v.literal("clipper"),
      ),
    ),
    // ─── LES RÔLES DE CETTE PERSONNE SUR CE PROJET (convex/roles.ts) ──────────
    // Une personne peut être manager ET créatrice : c'est le modèle de promotion
    // interne. Une LISTE sur la ligne existante, et pas une seconde ligne de
    // membership — `memberships` se lit par `.first()` sur `by_user_project` à 22
    // endroits, et deux lignes y rendraient une ligne ARBITRAIRE. En liste, chaque
    // comparaison scalaire cesse de compiler : l'oubli ferme la porte au lieu de
    // produire du hasard (cf l'en-tête de convex/roles.ts).
    //
    // ⚠️ Les combinaisons ne sont PAS libres — `roleSetProblem` refuse les trois
    // cumuls de populations (structurels : `creators.kind` pilote la chauffe et la
    // paie) ainsi qu'admin + autre chose. La règle vit dans convex/roles.ts, et
    // toute écriture y passe.
    //
    // Une valeur hors liste fermée n'ouvre RIEN (cf. isMembershipRole), et un
    // ensemble vide n'ouvre rien non plus : le défaut est le refus.
    roles: v.optional(
      v.array(
        v.union(
          v.literal("admin"),
          v.literal("manager"),
          v.literal("creator"),
          v.literal("talent"),
          v.literal("clipper"),
        ),
      ),
    ),
    // ─── DROITS D'UN MANAGER (convex/permissions.ts) ──────────────────────────
    // Blocs du catalogue accordés à CETTE personne SUR CE PROJET. Le grain est
    // celui du membership, et ce n'est pas un hasard : un droit vaut pour une
    // personne × un projet, et ce document est DÉJÀ lu à chaque requête gardée
    // (requireProjectAdmin) — les droits arrivent donc sans lecture de plus, là
    // où une table dédiée en ajouterait une sur chacune des 212 fonctions.
    //
    // ⚠️ Ignoré pour "admin" (qui a tout) et pour les rôles de portail.
    // ABSENT ⇒ AUCUN droit : un manager fraîchement créé ne peut rien tant que
    // rien n'est coché. C'est le défaut voulu — le champ est optional pour que
    // les documents existants restent valides, pas pour ouvrir une porte.
    // Une valeur hors catalogue n'autorise RIEN (cf. isPermissionId).
    permissions: v.optional(v.array(v.string())),
    // ─── PÉRIMÈTRE DE CRÉATRICES D'UN MANAGER (convex/creatorScope.ts) ────────
    // Les blocs disent QUOI, ce champ dit SUR QUI. Un manager de marché coche
    // « Assignments » mais ne l'exerce que sur ses créatrices.
    //
    // ⚠️ ABSENT = TOUTES, et c'est l'inverse du défaut de `permissions` : le jour
    // du déploiement ne change rien pour les managers en place. `[]` = AUCUNE,
    // un choix explicite — ne jamais confondre les deux.
    // Ignoré pour "admin" et le superadmin, comme `permissions`.
    creatorScope: v.optional(v.array(v.id("creators"))),
    // ─── RÉMUNÉRATION D'UN MANAGER AU CPM (convex/managerCpm.ts) ─────────────
    // HISTORIQUE DATÉ des taux PAR CRÉATRICE, en devise de paie du projet pour
    // 1 000 vues payables de ses vidéos assignées. Chaque changement AJOUTE une
    // entrée `from` (jamais de réécriture) : une vidéo est payée au taux en
    // vigueur à sa publication (`cpmAt`). `from` absent = premier taux, couvre
    // tout le passé. `cpm` 0 = arrêtée à partir de `from`. Aucune entrée = elle
    // ne rapporte rien au manager (le défaut est zéro, jamais un taux deviné).
    // Indépendant de `creatorScope` : le périmètre dit sur qui il AGIT, cette
    // liste sur qui il est PAYÉ. Écrit par le superadmin seul (team.setManagerCpms).
    // Ignoré pour tout membre qui n'a pas le rôle manager. Optional ⇒ 0 migration.
    managerCpms: v.optional(
      v.array(
        v.object({
          creatorId: v.id("creators"),
          cpm: v.number(),
          from: v.optional(v.number()),
        }),
      ),
    ),
  })
    .index("by_user", ["userId"])
    .index("by_project", ["projectId"])
    .index("by_user_project", ["userId", "projectId"]),

  // ─── TRACE DES CHANGEMENTS DE DROITS — EN AJOUT SEUL ──────────────────────
  // Une ligne par (personne, bloc, sens). Jamais de patch, jamais de delete :
  // c'est un journal, pas un état. L'état effectif vit sur `memberships`, et
  // rejouer ce journal pour le reconstruire serait une lecture de plus à chaque
  // requête — exactement ce qu'on a refusé en posant `permissions` sur le
  // membership.
  //
  // Écrit par TOUT chemin qui change des droits, y compris les provisionnements
  // en ligne de commande : un droit accordé hors écran doit laisser la même
  // trace qu'un droit accordé à l'écran, sinon le journal ment par omission.
  // ─── TRACE DES DRAPEAUX DE PAIE D'UN POST — EN AJOUT SEUL ─────────────────
  // Jumelle de `permissionChanges`, et SÉPARÉE d'elle à dessein : le sujet n'est
  // pas du même type (une publication, pas une personne), les index diffèrent, et
  // les durées de vie aussi — ce registre-ci se relit avec un CYCLE DE PAIE.
  //
  // POURQUOI IL EXISTE. `setPublicationWarmup` et `setPublicationRemuneration`
  // décident si une vidéo est PAYÉE. Le geste est quotidien, il est désormais
  // délégable à un manager (bloc `tracker.manage`), et jusqu'ici il ne laissait
  // aucune trace : on pouvait constater qu'un post n'était plus payé sans pouvoir
  // dire qui l'avait décidé ni quand.
  //
  // Jamais de patch, jamais de delete : c'est un journal, pas un état. L'état
  // vit sur `publications` (isWarmup / remunere).
  publicationFlagChanges: defineTable({
    projectId: v.id("projects"),
    publicationId: v.id("publications"),
    // "warmup"      — le fait ÉDITORIAL (le post ne mentionne pas l'app) ;
    // "remunerated" — le fait FINANCIER (ce post est-il payé ?).
    // Une bascule warmup écrit les DEUX quand elle change aussi la paie : sans
    // la seconde ligne, il faudrait re-dériver la conséquence pour la lire.
    flag: v.union(v.literal("warmup"), v.literal("remunerated")),
    before: v.boolean(),
    after: v.boolean(),
    // Qui. Toujours présent : ces mutations sont gardées, donc il y a une session.
    actorUserId: v.id("users"),
    at: v.number(),
  })
    .index("by_publication", ["publicationId"])
    .index("by_project_at", ["projectId", "at"]),

  // ─── Journal des CORRECTIONS de lien de suivi ────────────────────────────
  // Une ligne par lien de post corrigé après coup par l'admin (la créatrice
  // s'était trompée de vidéo). Ce n'est pas un confort d'audit : la correction
  // SUPPRIME les relevés de vues accumulés sur la mauvaise vidéo — un geste
  // destructeur, sur une donnée qui alimente la paie. Sans journal, personne ne
  // peut plus expliquer six semaines plus tard pourquoi un post est passé de
  // 423 000 vues à 35 000 en une nuit.
  publicationUrlChanges: defineTable({
    projectId: v.id("projects"),
    publicationId: v.optional(v.id("publications")),
    assignmentId: v.id("assignments"),
    platform: plateformeValidator,
    /** Les deux liens, VERBATIM. L'ancien reste lisible : c'est lui qui permet
     *  de retrouver la vidéo réellement suivie par erreur. */
    beforeUrl: v.string(),
    afterUrl: v.string(),
    /** Combien de relevés ont été effacés avec l'ancien lien (0 = aucun encore
     *  collecté). Le chiffre qui explique la chute des vues. */
    deletedSnapshots: v.number(),
    /** Dernières vues connues AVANT correction — ce que l'écran affichait. */
    viewsBefore: v.optional(v.number()),
    actorUserId: v.id("users"),
    at: v.number(),
  })
    .index("by_publication", ["publicationId"])
    .index("by_project_at", ["projectId", "at"]),

  permissionChanges: defineTable({
    projectId: v.id("projects"),
    // La personne DONT les droits changent.
    subjectUserId: v.id("users"),
    // Le bloc. `v.string()` et non une union : un bloc retiré du catalogue doit
    // rester LISIBLE dans l'historique. Un journal qui refuse de relire le passé
    // parce que le présent a changé n'est pas un journal.
    permission: v.string(),
    // true = accordé, false = retiré.
    granted: v.boolean(),
    // Qui a fait le geste. ABSENT = hors session (ligne de commande, migration).
    actorUserId: v.optional(v.id("users")),
    // Étiquette lisible de l'auteur ("cli", ou l'e-mail de l'admin).
    actorLabel: v.string(),
    at: v.number(),
  })
    .index("by_project_subject", ["projectId", "subjectUserId"])
    .index("by_at", ["at"]),

  hooks: defineTable({
    // P2 — projectId optional (phase migration) → resserré en required après
    // backfill. La biblio hooks est PAR PROJET (une autre app a ses hooks).
    projectId: v.id("projects"),
    text: v.string(),
    mecanique: v.union(
      v.literal("Erreur"),
      v.literal("Volume"),
      v.literal("Comparaison"),
      v.literal("Contradiction"),
      v.literal("Universalité"),
      v.literal("Question"),
    ),
    niveau: v.union(
      v.literal("Broad-A"),
      v.literal("Broad-B"),
      v.literal("Niché"),
    ),
    langue: v.union(v.literal("FR"), v.literal("EN")),
  })
    .index("by_langue", ["langue"])
    .index("by_mecanique", ["mecanique"])
    .index("by_niveau", ["niveau"])
    .index("by_project", ["projectId"])
    .index("by_project_langue", ["projectId", "langue"]),

  publications: defineTable({
    // P2 — scope projet (optional pendant migration, resserré ensuite).
    projectId: v.id("projects"),
    carouselId: v.string(),
    hookId: v.union(v.id("hooks"), v.null()),
    hookText: v.string(),
    mecanique: v.union(
      v.literal("Erreur"),
      v.literal("Volume"),
      v.literal("Comparaison"),
      v.literal("Contradiction"),
      v.literal("Universalité"),
      v.literal("Question"),
    ),
    niveau: v.union(
      v.literal("Broad-A"),
      v.literal("Broad-B"),
      v.literal("Niché"),
    ),
    // Batch 1 Shorts — mediaType discriminant. Optional pour rétro-compat :
    // les rows pré-Shorts ont mediaType undefined (= "carousel" via helper
    // getMediaType dans lib/media-type.ts). Aucun composant ne doit faire la
    // coercion inline.
    // Batch D — ajout "screenrecorder" (capture d'écran avec titre + image).
    mediaType: v.optional(
      v.union(
        v.literal("carousel"),
        v.literal("short"),
        v.literal("screenrecorder"),
      ),
    ),
    // Batch D — ScreenRecorder uniquement (carousel/short ignorent ces
    // champs). titre et image sont optional au schéma ; leur exigence est
    // imposée serveur dans createPublication selon le mediaType.
    titre: v.optional(v.string()),
    image: v.optional(v.id("_storage")),
    // Refinement ScreenRecorder — recordingDevice et isRepackaging sont
    // required pour les nouveaux SR (validation handler createPublication),
    // mais restent optional côté schéma pour ne pas casser les SR pré-
    // existants potentiels (créés en Batch D sans ces champs). UI gère le
    // case undefined gracieusement (afficher "—"). Édition draft permet de
    // les renseigner rétroactivement.
    recordingDevice: v.optional(
      v.union(v.literal("phone"), v.literal("desktop")),
    ),
    isRepackaging: v.optional(v.boolean()),
    // Carousel-only. Passé en optional avec ajout des Shorts (concept non
    // applicable aux vidéos verticales). Rows pré-Shorts ont la valeur set
    // (A-H), elles continuent de fonctionner identiquement. v.string() au
    // lieu d'union literal pour préparer une éventuelle évolution des
    // formats sans migration.
    format: v.optional(v.string()),
    nbSlides: v.optional(v.number()),
    slides: v.optional(
      v.array(
        v.object({
          position: v.number(),
          texte: v.string(),
        }),
      ),
    ),
    // Short-only. Texte continu (pas slides découpées). Le hook reste
    // pré-rempli en haut du script côté UI (cf Batch 2 /nouveau).
    script: v.optional(v.string()),
    angleTonal: v.union(
      v.literal("Psycho"),
      v.literal("Accusatoire"),
      v.literal("Pédagogique"),
      v.literal("Observation"),
      v.literal("Provocant"),
    ),
    langue: v.union(v.literal("FR"), v.literal("EN")),
    // Plateforme étendue à YouTube pour les Shorts. La cohérence
    // mediaType/plateforme (carousel ne peut pas vivre sur YouTube) est
    // validée serveur via isFormatAllowedOnPlatform — pas via le schéma.
    plateforme: plateformeValidator,
    compte: v.string(),
    datePubli: v.number(),
    // TD-016 — vuesJ1/J3/J7 SUPPRIMÉS (phase 2). Les métriques temporelles
    // vivent en metricSnapshots ; le backfill les a unset sur tous les docs.
    saves: v.union(v.number(), v.null()),
    commentsTotal: v.union(v.number(), v.null()),
    commentsAudit: v.union(v.number(), v.null()),
    profileVisits: v.union(v.number(), v.null()),
    // Métriques Shorts (likes, abonnés gagnés). Nullable comme les autres
    // métriques (n/a pour les Carrousels existants ; null tant que pas
    // saisi pour les Shorts).
    likes: v.optional(v.union(v.number(), v.null())),
    subsGained: v.optional(v.union(v.number(), v.null())),
    notes: v.string(),
    // Lien public TikTok ou Instagram du post une fois publié.
    // Définit l'état "publié" via lib/publication-status.ts → isPublished().
    // Optional pour permettre les rows existantes de coexister sans migration.
    postUrl: v.optional(v.string()),
    // Modif 2 : ancre du groupe de variantes. Pointe TOUJOURS vers le carrousel
    // ORIGINAL (pas vers un duplicat intermédiaire). Permet à un groupe de
    // duplicats de partager un seul point d'ancrage. undefined = carrousel
    // original (pas de parent). Optional pour les rows pré-Modif 2.
    parentCarouselId: v.optional(v.string()),
    // Refinement Shorts — ICP ciblé (audience). Required à la création d'un
    // Short (validé dans createPublication), optional côté schéma pour la
    // rétro-compat des Shorts pré-existants + des carousel/SR qui l'ignorent.
    // Unset via patch { icpId: undefined } (cascade deleteIcp).
    icpId: v.optional(v.id("icps")),
    // Anti-shadowban Shorts — identifiant de la vidéo source (ex: nom de
    // fichier Drive "short_042"). Cross-format au schéma (v.optional) mais la
    // contrainte d'unicité (sourceId, plateforme) n'est imposée QUE pour les
    // Shorts côté serveur (createPublication / updateDraft / duplicateCarousel).
    // Stocké NORMALISÉ (trim + strip extension vidéo + lowercase, cf
    // normalizeSourceId). undefined = pas de source (S007/S008 pré-fix +
    // carousel/SR). AUCUN index : collect()+filter trivial au volume (TD).
    sourceId: v.optional(v.string()),
    // Modification compte post-publication : undefined/false = jamais modifié
    // (modification possible 1 fois), true = déjà modifié une fois (lecture
    // seule désormais). Cf updatePublishedAccount.
    accountModified: v.optional(v.boolean()),
    // ─── Warmup — post EXCLU de la rémunération (rentabilité P1) ────────────
    // Un post "warmup" est publié et TRACKÉ normalement (ses vues restent
    // relevées + affichées dans le tracker et « Mes vidéos ») mais EXCLU de
    // TOUTE paie : ni fixe/vidéo, ni CPM sur ses vues, ni cumul de vues pour
    // les paliers bonus (cf convex/pricing.assignmentViewsAndMetrics →
    // payableViews / hasPayablePost). Posé/retiré par l'ADMIN seul
    // (setPublicationWarmup), VERROUILLÉ dès que le CYCLE du post est payé — le
    // gel de paie garde alors sa valeur historique (garde serveur, pas juste
    // l'UI). N'AGIT que sur le calcul en cours / futur (les cycles déjà payés
    // lisent leurs lineItems gelées, jamais recalculées → inchangés).
    // ⚠️ DISTINCT du warmup COMPTE (comptes.status "warmup" / warmupProtocol,
    // rodage d'un compte) : ici c'est un flag PAR POST, aucune parenté.
    // Optional → 0 migration ; absent/undefined = false (post payant normal).
    isWarmup: v.optional(v.boolean()),
    // ─── Rémunéré — post PAYÉ (fait FINANCIER), INDÉPENDANT de isWarmup ──────
    // LOT 2 (séparation des flags). `isWarmup` = fait ÉDITORIAL (le contenu ne
    // mentionne pas l'app) ; `remunere` = fait FINANCIER (ce post est payé).
    // Le moteur de paie lit `remunere` (via isRemunerated → payableViews /
    // hasPayablePost). Optional → 0 migration ; absent/undefined retombe sur
    // l'ancienne règle « payé ssi pas warmup » (isRemunerated) → paie
    // STRICTEMENT inchangée tant que le champ n'est pas backfillé. Cas Kelly :
    // isWarmup=true + remunere=true → PAYÉ (remunere) mais HORS promo (isWarmup,
    // cf vues_promo LOT 3/4). Posé par l'ADMIN ; même verrou de paie que isWarmup.
    remunere: v.optional(v.boolean()),
    // POST POUSSÉ EN PUB (spark ad) — minuit Paris du jour de lancement, posé
    // par l'admin. À partir de là l'assiette de paie (CPM, paliers, CPM manager)
    // et le score de défi sont figés au dernier relevé AVANT (cf
    // convex/payWindow.payCutoffAt). Le relevé, lui, continue : on garde la
    // mesure. Absent = post organique, paie inchangée. Même verrou que isWarmup.
    sparkAdLaunchedAt: v.optional(v.number()),
    // ─── S3 — Raccord combo de script ↔ publication ────────────────────────
    // Copié depuis assignment.scriptCombo + comboKey À LA MATÉRIALISATION d'un
    // post de SCRIPT validé (validateAssignment, branche script). C'EST le lien
    // qui permet de joindre les vues (metricSnapshots de cette publication) aux
    // briques du combo → analytics par variable (convex/scriptAnalytics.ts).
    // Absent sur toute publication NON issue d'un script (interne, format) →
    // champ optionnel, 0 migration. Pas d'assembledScript ici (il reste figé
    // sur l'assignment) : seules les ids + comboKey + campaignId servent au join.
    // Les publications d'UNE campagne se lisent par l'index
    // by_project_scriptCampaign (champ imbriqué `scriptCombo.campaignId`) : lire
    // tout le projet pour filtrer en mémoire a dépassé la limite de 32 000
    // documents lus le 2026-11-08 (cf scriptAnalytics.gatherCampaignViews).
    scriptCombo: v.optional(
      v.object({
        campaignId: v.id("scriptCampaigns"),
        hookBrickId: v.id("scriptBricks"),
        // Refonte 3 briques — corpsBrickId LEGACY, optional : présent sur les
        // pubs figées AVANT la refonte (combo 4 kinds), absent après (combo
        // hook/flux/cta). Conservé en lecture pour ne pas casser l'historique
        // (les analytics ne le lisent plus). Resserrage = suppression ultérieure.
        corpsBrickId: v.optional(v.id("scriptBricks")),
        fluxBrickId: v.id("scriptBricks"),
        ctaBrickId: v.id("scriptBricks"),
        comboKey: v.string(),
        // NOTIF (brique optionnelle, cf convex/scriptNotif) — copiée depuis
        // l'assignation pour que l'analytics range les vues PAR NOTIF. HORS
        // comboKey : absente = vidéo sans notif (campagne sans notif, ou
        // publication d'avant la brique).
        notifBrickId: v.optional(v.id("scriptBricks")),
        // SCÉNARIO de la conversation (cf convex/scriptConversation) — copié
        // depuis `assignments.scenarioId`, pour ranger les vues PAR SCÉNARIO.
        scenarioId: v.optional(v.id("scenarios")),
      }),
    ),
    // ─── Refactor multi-snapshots — valeurs dénormalisées "latest known" ───
    // Copie du snapshot le plus récent (capturedAt max) maintenue par
    // recomputeLatestMetrics à chaque create/update/delete de metricSnapshot.
    // Optional : une publication sans aucun snapshot n'a pas de latest.
    // L'UI affiche `displayMetrics` (résolu par snapshotAge dans les queries) ;
    // ces champs servent de défaut "Latest" + lecture rapide sans join.
    vuesLatest: v.optional(v.number()),
    likesLatest: v.optional(v.number()),
    savesLatest: v.optional(v.number()),
    subsGainedLatest: v.optional(v.number()),
    commentsLatest: v.optional(v.number()),
    latestSnapshotId: v.optional(v.id("metricSnapshots")),
    latestSnapshotAt: v.optional(v.number()),
    // daysSincePublication STOCKÉ du snapshot latest (copie verbatim, pas
    // recalculé) → permet de servir la vue "latest" sans lire les snapshots
    // tout en restant EXACTEMENT égal à l'ancien calcul, y compris si datePubli
    // a été édité a posteriori (updatePublication ne recalcule pas le daysSince
    // des snapshots existants). undefined = aucun snapshot OU row pas encore
    // reprocessée (fallback recalcul depuis datePubli côté lecture).
    latestSnapshotDaysSince: v.optional(v.number()),
    // ─── ÉCHEC DE COLLECTE — persisté, parce qu'un console.warn ne compte pas ──
    // Jusqu'ici, un post qu'Apify n'arrivait pas à relever produisait un
    // `console.warn` agrégé et RIEN d'autre. Conséquence mesurée le 2026-08-31 :
    // 10 publications Snytch n'avaient jamais été relevées — l'une depuis 26
    // jours, à 39 000 vues réelles — sans qu'aucune alerte ne parte. L'alerte
    // existante (`failedComptes`) ne se déclenche que si TOUTES les vidéos d'un
    // compte échouent ; ces comptes avaient des vidéos qui marchaient.
    //
    // Ces trois champs rendent l'échec DURABLE et donc comptable. Absents = la
    // publication n'a jamais échoué (ou a réussi depuis : la réussite les efface,
    // cf recordApifySnapshot).
    /** Instant du dernier échec de collecte (Apify ET repli maison). */
    lastCollectFailureAt: v.optional(v.number()),
    /** Échecs CONSÉCUTIFS. Remis à zéro par le premier relevé réussi. */
    collectFailureStreak: v.optional(v.number()),
    /**
     * Motif du dernier échec, en clair et destiné à être LU par un humain
     * (ex. « visible par son autrice uniquement », « HTTP 429 »). C'est ce qui
     * permet à l'écran de dire pourquoi, au lieu d'afficher « 0 vue ».
     */
    lastCollectFailureReason: v.optional(v.string()),
    /**
     * COMPTEUR MASQUÉ par la plateforme : on sait seulement qu'il y a MOINS de
     * ce nombre de vues. Posé par le dernier échec quand il le sait (Snapchat
     * masque sous 1 000, cf `SNAPCHAT_VIEWS_MASKED_BELOW`), effacé par tout
     * autre échec et par le premier relevé réussi. L'écran dit « < 1 000 » au
     * lieu d'un tiret ; la paie, elle, n'y voit toujours aucune mesure.
     */
    viewsMaskedBelow: v.optional(v.number()),
    // ─── LIEN D'UN AUTRE COMPTE — le post collé n'est pas à elle ─────────────
    // Posé quand le relevé rend, pour ce lien Instagram ou TikTok, un auteur
    // PROUVÉ étranger au compte (cf convex/postOwner.ts) : le relevé n'écrit
    // alors RIEN — ni snapshot, ni relevé rapide —, donc ni paie, ni paliers, ni
    // analytics, ni alerte de hit. C'est ce drapeau que l'admin voit, et qu'il
    // lève en corrigeant le lien (`retrackPublication` l'efface). Cas réel du
    // 18/10/2026 : un reel de @princiaconfort collé par @quentin.snytch.
    // Absent = aucun auteur étranger constaté.
    foreignOwner: v.optional(
      v.object({
        /** @ du vrai propriétaire, normalisé (minuscules, sans @). */
        username: v.string(),
        /** Instant du relevé qui l'a constaté. */
        at: v.number(),
      }),
    ),
    // ─── IDENTITÉ DU POST — la vidéo derrière le lien ────────────────────────
    // Clé de la VIDÉO (id TikTok, shortcode Instagram, id YouTube, sinon
    // l'adresse sans paramètres), calculée par `postKeyOf` (convex/postUrlShape)
    // à chaque écriture de `postUrl`. C'est elle, et jamais le texte collé ni
    // l'id de publication, qui dit « même post » : deux liens courts TikTok
    // différents mènent à la même vidéo (constat du 19/11/2026 : 14 doublons
    // sur 19 collés avec des codes courts distincts). Absente = publication
    // écrite avant la clé, remplie par la tâche `backfillPostKeys`.
    postKey: v.optional(v.string()),
    // ─── LIEN EN DOUBLE — la vidéo est déjà celle d'une autre publication ─────
    // Posé quand la clé de post est déjà portée par une autre publication du
    // projet (`publicationId` = celle qui GARDE les vues). Sur le modèle de
    // `foreignOwner` : le relevé n'écrit plus rien, les relevés d'avant sont
    // retirés (copies de ceux de la gardée), et la publication ne paie plus —
    // ni fixe, ni CPM, ni palier (cf `payFlagsOfPublication`). Arbitrage du
    // fondateur, 19/11/2026 : « lien à corriger, non payée ». Le geste qui le
    // lève est « Corriger le lien » (`retrackPublication` l'efface).
    duplicateOf: v.optional(
      v.object({
        publicationId: v.id("publications"),
        /** Instant où le doublon a été constaté. */
        at: v.number(),
      }),
    ),
    // ─── QUADRANT « Vues × Intent » — classement DÉRIVÉ, recalculé la nuit ────
    // Même nature que les champs `*Latest` ci-dessus : une valeur dénormalisée
    // qu'aucune saisie ne produit, écrite par un job et relue telle quelle par
    // l'écran. Ici le job est le RELEVÉ NOCTURNE (cf convex/quadrantSync.ts,
    // appelé en fin de chaîne par finishNightlyRun) : le classement se rafraîchit
    // exactement quand les vues et les saves qu'il lit se rafraîchissent, jamais
    // entre deux — il n'est donc jamais plus vieux que la donnée qu'il décrit.
    //
    // Le calcul lui-même vit dans le module PUR convex/quadrant.ts, importé à
    // l'identique par le recalcul et par la carte du tracker.
    //
    // Absent = jamais recalculé (post créé depuis le dernier relevé, ou projet
    // dont la nuit n'est pas encore passée) → la carte l'affiche « en attente du
    // prochain relevé », jamais comme un post sous les seuils. Optional ⇒ 0
    // migration : aucune lecture existante ne change, et le champ apparaît au
    // premier run nocturne.
    //
    // ⚠️ AUCUN lien avec la paie. `isWarmup` n'entre ici que comme couleur de
    // point ; ni ce champ ni ses seuils ne sont lus par le moteur de paie, la
    // graduation LAB ou le moteur de décision.
    quadrant: v.optional(
      v.object({
        computedAt: v.number(),
        status: v.union(
          v.literal("classified"),
          v.literal("pending"),
          v.literal("not_measured"),
          v.literal("no_baseline"),
          v.literal("no_intent"),
        ),
        /** Renseigné UNIQUEMENT quand status === "no_intent". */
        reason: v.optional(
          v.union(
            v.literal("saves_unavailable"),
            v.literal("saves_collecting"),
            v.literal("no_views"),
          ),
        ),
        /** Médiane du compte sur la fenêtre. Absente = pas de référence. */
        baselineViews: v.optional(v.number()),
        /** Taille de l'échantillon derrière la médiane (0 = aucun post éligible). */
        baselineSample: v.number(),
        scoreDistribution: v.optional(v.number()),
        scoreIntent: v.optional(v.number()),
        /** La case, UNIQUEMENT quand status === "classified". */
        key: v.optional(
          v.union(
            v.literal("scale"),
            v.literal("intent_faible"),
            v.literal("distribution_faible"),
            v.literal("archiver"),
          ),
        ),
        breakoutWindow: v.boolean(),
      }),
    ),
    // Tracking auto YouTube — horodatage du dernier relevé réussi par le cron
    // (API Data v3). Présent ⇒ publication YouTube synchronisée automatiquement
    // (indicateur admin "vues synchronisées auto"). undefined pour TikTok/Insta
    // et les pubs YouTube jamais encore relevées.
    lastYouTubeSyncAt: v.optional(v.number()),
    // Tracking auto TikTok/Instagram — horodatage du dernier relevé réussi par le
    // cron Apify. Pendant Apify de lastYouTubeSyncAt. undefined tant qu'aucun
    // relevé Apify n'a abouti (post non rapprochable, image Insta, token absent).
    lastApifySyncAt: v.optional(v.number()),
    // Titre du POST tel que sur la plateforme, capturé/rafraîchi par les syncs
    // (YouTube : snippet.title ; TikTok/Instagram : la LÉGENDE, qui tient lieu de
    // titre). Propriété du post (pas une série temporelle) → patchée à chaque
    // relevé, pas stockée dans les snapshots. undefined tant qu'aucun relevé n'a
    // abouti → l'affichage retombe sur hookText/titre puis « (sans titre) ».
    postTitle: v.optional(v.string()),
    // LEGACY (vuesJ1/J3/J7 ci-dessus + saves/likes/subsGained/commentsTotal/
    // commentsAudit/profileVisits) : conservés temporairement. Les vues J1/J3/J7
    // sont migrées en metricSnapshots puis supprimées dans un commit séparé
    // (TD-016) après validation prod. commentsAudit/profileVisits restent
    // publication-level (hors modèle snapshot).
  })
    .index("by_carouselId", ["carouselId"])
    .index("by_plateforme", ["plateforme"])
    .index("by_datePubli", ["datePubli"])
    .index("by_hookId", ["hookId"])
    .index("by_parentCarouselId", ["parentCarouselId"])
    // P2 — index scopés projet (A1/A2/A3). carouselId n'est plus unique
    // globalement → résolution (projectId, carouselId).
    .index("by_project", ["projectId"])
    .index("by_project_datePubli", ["projectId", "datePubli"])
    // Publications JAMAIS relevées (`latestSnapshotAt` absent) : le digest du
    // matin les lit seules, au lieu de tout le projet et de ses relevés.
    .index("by_project_latestSnapshotAt", ["projectId", "latestSnapshotAt"])
    .index("by_project_carouselId", ["projectId", "carouselId"])
    .index("by_project_plateforme", ["projectId", "plateforme"])
    .index("by_project_hookId", ["projectId", "hookId"])
    .index("by_project_parentCarouselId", ["projectId", "parentCarouselId"])
    // Analytics d'une campagne de scripts : ses seules publications.
    .index("by_project_scriptCampaign", ["projectId", "scriptCombo.campaignId"])
    .index("by_project_postKey", ["projectId", "postKey"]),

  // ─── Refactor métriques temporelles — historique de mesures par row ──────
  // Greenfield. 1 metricSnapshot = une relève de métriques à une date donnée
  // pour UNE publication (= 1 row = 1 plateforme). `daysSincePublication` est
  // dénormalisé (floor((capturedAt - datePubli)/jour)) pour le matching par
  // période côté query/UI. `vues` et `likes` requis ; saves (carousel) /
  // subsGained (short/SR) / comments optionnels selon le format. `source`
  // distingue saisie manuelle, import, et migration one-shot (legacy J1/J3/J7).
  metricSnapshots: defineTable({
    // P2 — scope projet dénormalisé (= projectId de la publication parente).
    // Permet aggregateTimeseries / le chargement "tous les snapshots du projet"
    // sans charger d'abord les publications. by_publication reste valable.
    projectId: v.id("projects"),
    publicationId: v.id("publications"),
    capturedAt: v.number(),
    daysSincePublication: v.number(),
    vues: v.number(),
    likes: v.number(),
    saves: v.optional(v.number()),
    subsGained: v.optional(v.number()),
    comments: v.optional(v.number()),
    createdAt: v.number(),
    source: v.union(
      v.literal("manual"),
      v.literal("import"),
      v.literal("migration"),
      // Relevé AUTO via le cron YouTube (API Data v3). Distingue les snapshots
      // synchronisés des saisies manuelles. Cf convex/youtubeSync.
      v.literal("youtube"),
      // Relevés AUTO via le cron Apify (TikTok/Instagram). Un par plateforme
      // pour distinguer/dédupliquer le snapshot du jour. Cf convex/apifySync.
      v.literal("tiktok"),
      v.literal("instagram"),
      // Relevé AUTO par la page publique du Spotlight (cf convex/snapchatInternal).
      v.literal("snapchat"),
      // Relevé AUTO via l'actor Apify officiel (cf convex/facebookApify).
      v.literal("facebook"),
    ),
  })
    .index("by_publication", ["publicationId"])
    .index("by_publication_and_capturedAt", ["publicationId", "capturedAt"])
    .index("by_capturedAt", ["capturedAt"])
    .index("by_project", ["projectId"])
    .index("by_project_capturedAt", ["projectId", "capturedAt"]),

  // ─── RELEVÉ RAPIDE — toutes les 2 h sur les 36 premières heures d'un post ──
  // TikTok et Instagram, hors posts de chauffe (cf convex/earlyTracking.ts).
  // Une ligne par relevé : c'est une SÉRIE, jamais écrasée.
  //
  // ⚠️ DISTINCTE de metricSnapshots, et c'est voulu : cette dernière ne garde
  // qu'un relevé par post et par jour UTC. En été, un relevé entre minuit et 2 h
  // de Paris tomberait dans le jour UTC du relevé de 23 h 30 et l'écraserait —
  // décalant les colonnes J+X et relançant les paliers de bonus. Ici, rien de
  // tout ça : AUCUNE lecture de paie, de J+X ou d'analytics ne lit cette table.
  //
  // Compteurs optionnels : absent = non fourni par la plateforme (likes masqués
  // sur Instagram), jamais un zéro mesuré.
  earlyReadings: defineTable({
    projectId: v.id("projects"),
    publicationId: v.id("publications"),
    capturedAt: v.number(),
    /**
     * Instant de mise en ligne retenu pour calculer l'âge du post au relevé :
     * lu dans l'URL (id TikTok, code Instagram), sinon `datePubli`. Figé ici
     * pour que l'âge d'un relevé ne bouge pas si `datePubli` est corrigé ensuite.
     */
    postedAt: v.number(),
    postedAtSource: v.union(v.literal("url"), v.literal("datePubli")),
    vues: v.number(),
    likes: v.optional(v.number()),
    comments: v.optional(v.number()),
    saves: v.optional(v.number()),
    shares: v.optional(v.number()),
    source: v.union(v.literal("tiktok"), v.literal("instagram")),
  })
    .index("by_publication_capturedAt", ["publicationId", "capturedAt"])
    .index("by_project_capturedAt", ["projectId", "capturedAt"]),

  // DERNIÈRE TENTATIVE du relevé rapide, une ligne par publication (réécrite à
  // chaque tentative). C'est elle qui porte la cadence de 2 h, PAS la dernière
  // ligne d'earlyReadings : un post qui échoue (privé, non rendu par Apify)
  // n'écrit aucun relevé, et serait sinon retenté à chaque passage — toutes les
  // 30 min au lieu de toutes les 2 h, soit 4 fois plus de pages TikTok et de
  // résultats Apify pour des posts qui ne rendront rien.
  earlyReadingAttempts: defineTable({
    projectId: v.id("projects"),
    publicationId: v.id("publications"),
    at: v.number(),
    outcome: v.union(
      v.literal("read"),
      v.literal("refused"),
      v.literal("unreadable"),
      v.literal("missing"),
      // Lu, mais reel d'un autre compte : rien d'écrit (cf foreignOwner).
      v.literal("foreign_owner"),
    ),
  })
    .index("by_publication", ["publicationId"])
    .index("by_project", ["projectId"]),

  // Journal des PASSAGES du relevé rapide — un par passage du cron, même vide.
  // Sert trois choses : le coupe-circuit TikTok persistant (un passage qui l'a
  // déclenché suspend TikTok pendant 6 h), le coût réel (pages lues, résultats
  // Apify facturés) et la couverture (reportés, refusés). Sans projectId : un
  // passage couvre tous les projets. Purgé au-delà de 30 jours.
  earlyReadingRuns: defineTable({
    startedAt: v.number(),
    finishedAt: v.number(),
    /** Passage sauté entièrement, et pourquoi. */
    skipped: v.optional(
      v.union(v.literal("nightly-quiet"), v.literal("paris-clock-unavailable")),
    ),
    candidates: v.number(),
    tiktok: v.object({
      targets: v.number(),
      pages: v.number(),
      read: v.number(),
      refused: v.number(),
      unreadable: v.number(),
      deferred: v.number(),
      /** Motif du coupe-circuit, s'il s'est déclenché PENDANT ce passage. */
      breakerTripped: v.optional(v.string()),
      /** TikTok non tenté : coupe-circuit récent encore actif. */
      suspended: v.boolean(),
    }),
    instagram: v.object({
      targets: v.number(),
      read: v.number(),
      missing: v.number(),
      /** Runs Apify lancés. Le coût est au RÉSULTAT rendu (`read`). */
      runs: v.number(),
      deferred: v.number(),
      error: v.optional(v.string()),
      /** Relevés lus mais non écrits : reel d'un autre compte. */
      foreign: v.optional(v.number()),
    }),
  }).index("by_startedAt", ["startedAt"]),

  // ─── Relevés de PROFIL d'un compte (abonnés & co.) ────────────────────────
  // Historisé — c'est tout l'objet : un compteur d'abonnés seul ne dit rien, le
  // DELTA dit si le compte monte. Une ligne par compte et par relevé nocturne.
  //
  // Provenance selon la plateforme, et c'est asymétrique :
  //  - TikTok    : `authorMeta` arrive AVEC chaque vidéo du relevé de posts →
  //                aucun appel supplémentaire, donc aucun coût Apify en plus.
  //  - Instagram : demande un run de PROFIL dédié (l'item de post ne porte pas
  //                les compteurs du compte) → +1 run par nuit.
  //  - YouTube   : channels.list de l'API Data v3, gratuit dans le quota.
  //  - Snapchat  : page publique du profil (`snapchat.com/add/<user>`), gratuite.
  //
  // Tous les compteurs sont OPTIONNELS : selon la plateforme et la forme réelle
  // du payload, l'un peut manquer. Absent ≠ zéro — un écran qui lit ces valeurs
  // doit distinguer « pas encore collecté » de « mesuré à zéro ».
  accountProfileSnapshots: defineTable({
    projectId: v.id("projects"),
    compteId: v.id("comptes"),
    /** Handle au moment du relevé (le compte peut être renommé ensuite). */
    handle: v.string(),
    plateforme: plateformeValidator,
    capturedAt: v.number(),
    followers: v.optional(v.number()),
    following: v.optional(v.number()),
    /** Likes CUMULÉS du compte (TikTok `heart`). */
    totalLikes: v.optional(v.number()),
    source: v.union(
      v.literal("tiktok"),
      v.literal("instagram"),
      v.literal("youtube"),
      v.literal("snapchat"),
      v.literal("facebook"),
    ),
  })
    .index("by_compte_capturedAt", ["compteId", "capturedAt"])
    .index("by_project_capturedAt", ["projectId", "capturedAt"]),

  // ─── Conversion par créatrice (ref du site snytch.co) ────────────────────
  // AGRÉGATS quotidiens par ref de chemin court (snytch.co/kelly → ref posée
  // sur la personne PostHog et propagée au checkout Whop). Une ligne par
  // (projet, jour PARIS, ref) ; `ref` ABSENT = ligne « sans source » (trafic et
  // ventes non attribués). AUCUNE donnée personnelle : uniquement des compteurs.
  //
  // Champ ABSENT = source jamais collectée ce jour (différent d'un 0 mesuré) :
  // la fusion par source vit dans convex/conversionAttribution.ts
  // (mergeDayRows), le re-run d'un jour écrase proprement sans doubler.
  //
  // Le creatorId n'est PAS stocké : la créatrice est résolue AU READ via
  // creators.refSlug — configurer une ref après coup rattache tout l'historique.
  creatorConversions: defineTable({
    projectId: v.id("projects"),
    /** Jour calendaire EUROPE/PARIS, "YYYY-MM-DD" (cf convex/viewsDaily). */
    date: v.string(),
    ref: v.optional(v.string()),
    visitors: v.optional(v.number()),
    signups: v.optional(v.number()),
    sales: v.optional(v.number()),
    revenue: v.optional(v.number()),
    currency: v.optional(v.string()),
    updatedAt: v.number(),
  }).index("by_project_date", ["projectId", "date"]),

  comptes: defineTable({
    // P2 — scope projet.
    projectId: v.id("projects"),
    handle: v.string(),
    plateforme: plateformeValidator,
    notes: v.string(),
    // Statut opérationnel (4 états). Optional au schéma + exigence imposée
    // côté handler (createCompte défaut "actif" ; updateCompte mappe le legacy
    // `actif`), pattern repo (mediaType/sourceId/icpId/postUrl) : on peut
    // pousser le schéma sans casser les rows existantes dépourvues de `status`,
    // puis backfill via migrateComptesStatus. Resserrage en requis = TD futur.
    status: v.optional(
      v.union(
        v.literal("warmup"),
        v.literal("actif"),
        v.literal("shadowban"),
        v.literal("archived"),
      ),
    ),
    // Timestamp ms du début de warmup. Requis (côté handler) si status ===
    // "warmup", unset sinon (transition warmup → autre). Décompte adaptatif
    // par plateforme côté UI (lib/compte-status, WARMUP_DURATION_BY_PLATFORM).
    warmupStartedAt: v.optional(v.number()),
    // ─── ANCRE de la phase des comptes de CLIPPEUR ───────────────────────────
    // Timestamp ms de la VALIDATION par l'admin (entrée en "actif"). C'est
    // l'origine du compteur de jours dont dérivent la phase et le quota de posts
    // (cf convex/accountPhase.ts) — jusqu'ici la transition warmup → actif
    // n'écrivait AUCUNE date.
    //
    // FIGÉE À LA PREMIÈRE VALIDATION, jamais réécrite — sauf par `restartWarmup`
    // qui l'EFFACE. Les deux moitiés de cette règle protègent contre un bug
    // opposé : sans le gel, un simple aller-retour d'archivage remettrait un
    // clippeur en phase de chauffe et lui couperait toute publication ; sans
    // l'effacement, un compte remis en chauffe puis revalidé repartirait
    // directement à 2 posts/jour sur un compte fraîchement réchauffé.
    // `restartWarmup` est le SEUL événement qui signifie « ce compte repart de
    // zéro », donc le seul qui remet le compteur à zéro.
    //
    // ABSENT ⇒ compte non validé ⇒ quota 0 (fermé par défaut). N'a AUCUN effet
    // sur les comptes de créateurs partenaires : la garde de quota ne s'applique
    // qu'aux comptes dont le propriétaire est un clippeur (D3 — coexistence, pas
    // remplacement : leur warmup par checks réels reste intact).
    validatedAt: v.optional(v.number()),
    // ─── REFUS d'un compte déclaré (file de validation clippeur) ──────────────
    // Refuser ARCHIVE le compte : le statut reste `archived`, aucune union n'est
    // touchée, donc AUCUN impact sur le chemin partenaire (effectiveStatus,
    // badges, filtres, isAccountAvailable, isSelectableForPublication).
    //
    // Ces deux champs existent pour une seule raison : sans eux, un compte refusé
    // est indistinguable d'un compte archivé pour une autre raison, et personne
    // ne sait plus POURQUOI il est mort. Le motif est obligatoire à l'écriture
    // (refuseCompte), jamais vide.
    //
    // Effacés si le compte est réactivé : un compte remis en service n'est plus
    // un compte refusé, et laisser le motif traîner ferait mentir l'affichage.
    refusedAt: v.optional(v.number()),
    refusedReason: v.optional(v.string()),
    // LEGACY rétro-compat : passé en optional (était v.boolean()). Maintenu
    // synchronisé par les mutations (actif === (status === "actif")) le temps
    // que les callers e2e/UI migrent vers `status`. Suppression = TD-017.
    actif: v.optional(v.boolean()),
    // Gestionnaire optionnel (1-to-1 vers personnes). Absent = aucun
    // gestionnaire. Unset via patch { personneId: undefined } (cf
    // updateCompte + cascade deletePersonne) — pattern folderId d'inspirations.
    personneId: v.optional(v.id("personnes")),
    // ─── P5 Comptes créateurs + protocole de warmup ──────────────────────
    // Propriétaire créateur. absent = compte INTERNE (équipe RepackIt). Posé
    // à la déclaration par le créateur (creatorMutation declareCompte). NE
    // remplace PAS personneId (gestionnaire interne) : deux axes distincts.
    creatorId: v.optional(v.id("creators")),
    // URL publique du compte, saisie à la déclaration (plateforme/handle/URL).
    url: v.optional(v.string()),
    // IDENTITÉ INSTAGRAM CONFIRMÉE — ids numériques (`ownerId` Apify) appris
    // sur un post de ce compte dont le propriétaire était le @ du compte
    // lui-même. L'id survit à un changement de @ ; c'est lui qui permet de
    // PROUVER qu'un reel collé est à quelqu'un d'autre (cf
    // convex/postOwner.ts). Absent = compte jamais confirmé : aucun reel
    // n'y est refusé. Appris par le relevé, jamais saisi.
    instagramOwnerIds: v.optional(v.array(v.string())),
    // IDENTITÉ TIKTOK CONFIRMÉE — même rôle, pour un compte TikTok : ids
    // d'auteur (`author.id` de la page publique, `authorMeta.id` chez Apify)
    // appris sur une vidéo dont l'auteur était le @ du compte lui-même. Le @ de
    // l'URL n'y suffit pas : TikTok sert la vidéo par son id, quel que soit le
    // @ écrit devant.
    tiktokOwnerIds: v.optional(v.array(v.string())),
    // Protocole de warmup défini par l'admin + checks quotidiens du créateur.
    // Complète status/warmupStartedAt (décompte) : keywords UNIQUES par compte
    // (imposé serveur), instructions markdown, targetDays (surcharge la durée
    // plateforme par défaut, cf lib/warmup), dailyChecks = dates "YYYY-MM-DD"
    // (1 max/jour, imposé serveur). Optional → aucune migration.
    warmupProtocol: v.optional(
      v.object({
        keywords: v.array(v.string()),
        instructions: v.string(),
        targetDays: v.number(),
        dailyChecks: v.array(v.string()),
        // ─── JOURNAL D'AUDIT des checks — PREUVE, jamais règle (AT-002) ───────
        // `dailyChecks` reste la SOURCE DE VÉRITÉ du décompte et de la garde
        // « 1 check par jour ». Ce journal ne fait que conserver, à côté, ce que
        // la clé de jour perd : l'INSTANT exact et le FUSEAU retenu.
        //
        // Pourquoi il existe : une chaîne « 2026-08-31 » peut aussi bien être
        // « le 30 au soir » que « le 31 au matin ». Quand le bug de fuseau a été
        // découvert, cette ambiguïté a rendu tout recalcul rétroactif IMPOSSIBLE
        // — `warmupProtocol.updatedAt` ne bouge pas au check (vérifié sur
        // l'export de prod du 2026-08-31 : il ne coïncide avec le dernier check
        // que dans 10 cas sur 25, par pure coïncidence), et Convex ne conserve
        // pas de date de modification. Le prochain défaut de datation, lui, sera
        // rejouable.
        //
        // ⚠️ AUCUNE logique métier ne doit le lire. S'il devenait un second
        // prédicat, il faudrait le garder en phase avec `dailyChecks` — et deux
        // vérités qui doivent rester d'accord finissent toujours par diverger.
        //
        // `tz` absent = fuseau de la créatrice inconnu au moment du check (le
        // calcul est alors en UTC, cf creatorDay.zoneOrNeutral). Optional →
        // 0 migration : les checks d'avant ce champ n'ont simplement pas de
        // trace, ce qui est exactement leur situation actuelle.
        checkLog: v.optional(
          v.array(
            v.object({
              day: v.string(),
              at: v.number(),
              tz: v.optional(v.string()),
            }),
          ),
        ),
        updatedAt: v.number(),
      }),
    ),
    // ─── Bio à mettre (par compte) ───────────────────────────────────────
    // L'admin définit la bio que le CRÉATEUR propriétaire doit recopier sur son
    // vrai compte social. Le créateur ne fait que LIRE (copier) puis CONFIRMER
    // l'application. Tous optional → aucune migration (absent = pas de bio).
    // Pertinent uniquement pour les comptes liés à un créateur (creatorId).
    // bioToApply = texte courant à appliquer (absent/"" = pas de bio définie).
    bioToApply: v.optional(v.string()),
    // État courant : "to_apply" (admin a posé/modifié → le créateur doit
    // (re)confirmer) ; "applied" (le créateur a confirmé). Absent = pas de bio.
    bioStatus: v.optional(
      v.union(v.literal("to_apply"), v.literal("applied")),
    ),
    // Quand l'admin a défini/modifié la bio (ms). Sert à dater le « modifiée le ».
    bioUpdatedAt: v.optional(v.number()),
    // Quand le créateur a confirmé l'avoir appliquée (ms). Pour l'affichage admin
    // « Appliquée le … ». Réinitialisé (unset) à chaque retour en "to_apply".
    bioAppliedAt: v.optional(v.number()),
    // ─── Compte GÉRÉ PAR L'ADMIN (SOURCE DE VÉRITÉ) ──────────────────────────
    // true = compte tenu PHYSIQUEMENT par l'équipe (l'admin coche le warmup,
    // soumet, publie, met le lien) MAIS rattaché à une créatrice (creatorId) qui
    // voit scripts + posts publiés + perfs SANS jamais publier ni déposer.
    // NE change PAS l'appartenance : creatorId reste la créatrice assignée (c'est
    // ce qui lui donne Mes comptes / Mes vidéos / perfs). N'ajoute qu'un MODE
    // opératoire. absent/false = compte créateur classique (elle gère et publie).
    // Dénormalisé sur assignments.managedByAdmin à la création de l'assignment.
    // Optional → 0 migration.
    managedByAdmin: v.optional(v.boolean()),
    // ─── Pays CIBLÉ (label INFORMATIF, admin only) ───────────────────────────
    // Code pays de la liste FERMÉE partagée (convex/countries.countryValidator,
    // même liste que le sélecteur Radar Tendances). PUREMENT descriptif : ne
    // pilote RIEN (ni scraping, ni proxy, ni filtre, ni affichage créatrice).
    // Édité uniquement par l'admin (updateCompte). Optional → 0 migration ;
    // absent = « non défini ».
    targetCountry: v.optional(countryValidator),
    /**
     * PHOTO DE PROFIL du compte, RECOPIÉE dans le storage — jamais un lien
     * TikTok servi tel quel.
     *
     * Pourquoi un miroir plutôt qu'une URL en cache, comme `inspirations`
     * le fait pour ses vignettes : les liens du CDN TikTok sont SIGNÉS et
     * datés (`x-expires`). Une vignette d'inspiration qui casse, on la
     * remplace ; dix-neuf visages qui deviennent des carrés gris sur l'écran
     * Créateurs, personne ne va les recoller à la main. Le blob pèse quelques
     * dizaines de Ko et ne bouge qu'au rythme où la créatrice change de photo.
     *
     * `sourceUrl` est le lien D'OÙ VIENT le blob : il sert uniquement à
     * savoir, au relevé suivant, si la photo a changé — sinon on ne
     * retélécharge rien. Il n'alimente aucun `<img>`.
     *
     * Absent = jamais collectée. Ça vaut pour tout compte non-TikTok (seul
     * l'item TikTok porte l'avatar sans run supplémentaire) et pour tout
     * compte qui n'a pas encore de publication relevée — un compte sans post
     * n'entre pas dans le relevé, donc sa photo n'arrive jamais. L'écran
     * retombe sur les initiales, et c'est un état normal, pas une panne.
     */
    avatar: v.optional(
      v.object({
        storageId: v.id("_storage"),
        sourceUrl: v.string(),
        fetchedAt: v.number(),
      }),
    ),
  })
    .index("by_plateforme", ["plateforme"])
    .index("by_actif", ["actif"])
    .index("by_project", ["projectId"])
    .index("by_project_plateforme", ["projectId", "plateforme"])
    .index("by_project_creator", ["projectId", "creatorId"]),

  // Gestionnaires de comptes (greenfield). Lien 1-to-1 optionnel depuis
  // comptes.personneId. Dedupe insensible à la casse sur le couple
  // (prenom, nom) imposé côté mutations.
  personnes: defineTable({
    // P2 — scope projet (l'équipe peut différer d'un projet à l'autre).
    projectId: v.id("projects"),
    prenom: v.string(),
    nom: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_nom", ["nom"])
    .index("by_project", ["projectId"])
    .index("by_project_nom", ["projectId", "nom"]),

  // ICPs (Ideal Customer Profiles) — audiences ciblées par les Shorts.
  // Greenfield, admin via /comptes?view=icps. Lien Short → ICP via
  // publications.icpId (required à la création d'un Short). color = clé
  // palette FOLDER_COLORS (lib/folder-colors), pas un hex direct.
  icps: defineTable({
    // P2 — scope projet.
    projectId: v.id("projects"),
    nom: v.string(),
    description: v.optional(v.string()),
    color: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_nom", ["nom"])
    .index("by_project", ["projectId"])
    .index("by_project_nom", ["projectId", "nom"]),

  // Presets de filtres pour le tracker. schemaVersion permet de strip les
  // anciens presets si la struct des filtres évolue (cf décision MVP : strip
  // silencieux côté client). filters dupliquent volontairement le shape des
  // useState de TrackerListSection — toute évolution de filtres tracker
  // demande de bumper schemaVersion + d'updater le shape ici.
  //
  // Batch B (v4) : split tracker en pages /carrousels et /shorts. Le champ
  // top-level filters.mediaType disparaît (devient implicite par la page).
  // Ajout de mediaTypeScope au niveau preset : chaque preset appartient à
  // un format unique et n'est listé que sur sa page de référence.
  filterPresets: defineTable({
    // P2 — scope projet (les presets de tracker sont propres à un projet).
    projectId: v.id("projects"),
    name: v.string(),
    schemaVersion: v.number(),
    mediaTypeScope: v.union(
      v.literal("carousel"),
      v.literal("short"),
      v.literal("screenrecorder"),
    ),
    filters: v.object({
      search: v.string(),
      plateforme: v.string(),
      statut: v.string(),
      // Multi-select v2 : 4 champs en array (Set vide = "tous").
      compte: v.array(v.string()),
      mecanique: v.array(v.string()),
      format: v.array(v.string()),
      verdict: v.array(v.string()),
    }),
    sort: v.object({
      // Batch 2 Modif 7 (v3) — sort.key étendu aux 6 axes. Inchangé en v4.
      key: v.union(
        v.literal("date"),
        v.literal("saveRate"),
        v.literal("vues"),
        v.literal("likes"),
        v.literal("comments"),
        v.literal("subsGained"),
      ),
      dir: v.union(v.literal("asc"), v.literal("desc")),
    }),
  })
    .index("by_name", ["name"])
    .index("by_mediaTypeScope", ["mediaTypeScope"])
    .index("by_project", ["projectId"])
    .index("by_project_name", ["projectId", "name"])
    .index("by_project_mediaTypeScope", ["projectId", "mediaTypeScope"]),

  // Batch F — pilier VEILLE / Inspirations. Bibliothèque manuelle d'URLs
  // (vidéos ou comptes) sur TikTok / Instagram / YouTube, organisée par
  // dossiers + tags + favoris. Greenfield, pas de migration data.
  //
  // type est détecté côté client via lib/inspiration-url.ts mais l'override
  // manuel reste possible (fallback Selects si l'autodétection échoue).
  // thumbnail réutilise le pattern Convex storage du Batch D
  // (generateUploadUrl + getPreviewUrl).
  inspirations: defineTable({
    // P2 — scope projet (la veille est propre à chaque app).
    projectId: v.id("projects"),
    url: v.string(),
    type: v.union(v.literal("video"), v.literal("account")),
    plateforme: v.union(
      v.literal("TikTok"),
      v.literal("Instagram"),
      v.literal("YouTube"),
    ),
    thumbnail: v.optional(v.id("_storage")),
    // Vignette AUTO récupérée à la création (YouTube img.* / TikTok oEmbed /
    // Insta oEmbed) et mise en CACHE ici — URL externe, pas un blob storage.
    // Le `thumbnail` (upload manuel) prime à l'affichage ; autoThumbnailUrl
    // sert de fallback. Status évite de re-fetcher en boucle un échec.
    autoThumbnailUrl: v.optional(v.string()),
    thumbnailFetchedAt: v.optional(v.number()),
    thumbnailStatus: v.optional(
      v.union(v.literal("ok"), v.literal("failed")),
    ),
    titre: v.optional(v.string()),
    notes: v.optional(v.string()),
    // Stats manuelles capturées au moment de la saisie. Toutes optional —
    // l'utilisateur peut skipper l'accordéon entièrement. capturedAt est
    // utile pour Produit A futur (timeseries) si on décide d'élargir.
    stats: v.optional(
      v.object({
        views: v.optional(v.number()),
        likes: v.optional(v.number()),
        followers: v.optional(v.number()),
        comments: v.optional(v.number()),
        capturedAt: v.optional(v.number()),
        // Provenance RADAR (ajout depuis l'onglet Outliers) — ratio de
        // surperformance et handle du compte source. Optionnels : nuls pour
        // toute inspiration saisie hors Radar, n'invalident rien d'existant.
        outlierRatio: v.optional(v.number()),
        authorHandle: v.optional(v.string()),
      }),
    ),
    folderId: v.optional(v.id("folders")),
    isFavorite: v.boolean(),
    tags: v.array(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_folder", ["folderId"])
    .index("by_plateforme", ["plateforme"])
    .index("by_favorite", ["isFavorite"])
    .index("by_createdAt", ["createdAt"])
    .index("by_project", ["projectId"])
    .index("by_project_createdAt", ["projectId", "createdAt"]),

  // ─── P1 Créateurs — gestion des créateurs + onboarding par invitation ─────
  // Un créateur = une personne externe à qui on confie la publication. NE PAS
  // confondre avec `personnes` (annuaire interne des gestionnaires de comptes).
  // userId est optional tant que l'invitation n'est pas acceptée (le créateur
  // n'a pas encore de compte). Posé + status "onboarding" à l'acceptation du
  // lien d'invitation (cf convex/auth.ts createOrUpdateUser, branche token).
  creators: defineTable({
    projectId: v.id("projects"),
    // Lien vers le compte de connexion. undefined = invité, pas encore inscrit.
    userId: v.optional(v.id("users")),
    name: v.string(),
    email: v.string(),
    phone: v.optional(v.string()),
    // PREMIERS PAS (axe 8) : 1re ouverture du guide par la créatrice — l'étape
    // « Comment tu es payée » est faite. Absent = jamais ouvert.
    guideSeenAt: v.optional(v.number()),
    // ─── LANGUE D'INTERFACE (i18n) ────────────────────────────────────────────
    // Posée par l'admin à la création de la fiche. ABSENT ⇒ "fr".
    // Pourquoi ici EN PLUS de users.locale : l'e-mail d'INVITATION part AVANT
    // que le compte existe (creators.userId est encore undefined), donc il n'y
    // a pas d'users.locale à lire. Une fois le compte créé, users.locale hérite
    // de cette valeur puis fait foi.
    locale: v.optional(v.string()),
    // ─── FUSEAU HORAIRE (IANA) — « quel jour est-il pour elle ? » ──────────────
    // SUR LA CRÉATRICE, et nulle part ailleurs. Volontairement PAS sur le compte :
    // `comptes.targetCountry` décrit le MARCHÉ VISÉ, pas le domicile de la
    // personne (une créatrice à Madrid peut animer un compte US), et le warmup
    // est une routine humaine — elle regarde ses vidéos le soir, chez elle, une
    // fois par jour, quels que soient ses comptes. Deux horloges concurrentes,
    // c'est précisément le défaut qu'on élimine (cf docs/diagnostic-fuseaux.md).
    //
    // Identifiant IANA ("America/New_York"), JAMAIS un décalage ("UTC-4") : un
    // décalage ne porte pas de règle de changement d'heure et dérive deux fois
    // par an — les US et l'Europe ne basculent même pas le même week-end.
    // Validé à l'écriture par creatorDay.isSupportedTimezone.
    //
    // ⚠️ ABSENT ⇒ fuseau INCONNU, et c'est un état LÉGITIME et VISIBLE, jamais
    // un repli silencieux sur Paris. Une créatrice sans fuseau s'affiche comme
    // telle dans l'admin ; les calculs de jour retombent sur UTC (le repère
    // neutre historique), pas sur l'heure de l'équipe. Optional → 0 migration.
    timezone: v.optional(v.string()),
    // PROVENANCE du champ ci-dessus, par confiance décroissante :
    //   "confirmed" — la créatrice l'a validé elle-même (pré-rempli depuis son
    //                 navigateur à la première connexion, puis confirmé) ;
    //   "admin"     — saisi à la main sur sa fiche ;
    //   "inferred"  — déduit du pays de ses comptes en attendant mieux.
    // Stockée À CÔTÉ de la valeur pour qu'on puisse, dans six mois, regarder une
    // fiche et savoir si "America/New_York" est un FAIT ou une SUPPOSITION.
    // L'admin affiche « à confirmer » tant que ce n'est pas "confirmed".
    // Absent alors que `timezone` est présent ⇒ traité comme "admin" (une valeur
    // stockée sans provenance a forcément été posée à la main ; la dire
    // "confirmed" ferait passer une supposition pour un fait).
    timezoneSource: v.optional(
      v.union(
        v.literal("confirmed"),
        v.literal("admin"),
        v.literal("inferred"),
      ),
    ),
    // ─── POPULATION de la fiche — partenaire / talent / clippeur ───────────────
    // ABSENT = "partner" (créateur partenaire historique) ⇒ 0 migration : toutes
    // les fiches existantes restent des partenaires, au comportement inchangé.
    // Cette fiche est la SOURCE DE VÉRITÉ du rôle : le littéral `memberships.role`
    // en DÉRIVE au signup (convex/roles.roleForKind, appelé dans convex/auth.ts)
    // plutôt que d'être recopié sur l'invitation — régénérer un lien d'invitation
    // ne peut donc pas dériver du rôle réel de la personne.
    kind: v.optional(
      v.union(
        v.literal("partner"),
        v.literal("talent"),
        v.literal("clipper"),
      ),
    ),
    // ─── TALENT uniquement — le clippeur qui exploite ses rushes ───────────────
    // Q3 : 1 talent → 1 clippeur, 1 clippeur → 1..N talents. Un champ sur la fiche
    // du TALENT suffit donc (pas de table de jointure). Absent = pas encore
    // apparié ⇒ ses rushes ne sont visibles d'AUCUN clippeur. Posé par l'écran
    // d'appariement admin (chantier C2). Ignoré pour les autres populations.
    clipperId: v.optional(v.id("creators")),
    status: v.union(
      v.literal("invited"),
      v.literal("onboarding"),
      v.literal("active"),
      v.literal("paused"),
      v.literal("churned"),
    ),
    paymentMethod: v.optional(
      v.union(
        v.literal("sepa"),
        v.literal("paypal"),
        v.literal("usdt"),
        v.literal("autre"),
      ),
    ),
    paymentDetails: v.optional(v.string()),
    adminNotes: v.optional(v.string()),
    // ─── DEVISE DE PAIE de la créatrice ───────────────────────────────────────
    // UNE seule par créatrice : tous ses barèmes, ses paliers, ses primes, son
    // forfait et ses acomptes sont dans cette devise, et le serveur refuse de
    // lui assigner un barème d'une autre (convex/creatorPayCurrency). ABSENT ⇒
    // devise du projet, 0 migration. Posée automatiquement au premier barème
    // d'une fiche vierge ; ensuite, la changer suppose de re-tarifer ses vidéos
    // non payées (convex/payCurrencyMigration).
    payCurrency: v.optional(v.string()),
    // Pricing v2 — grille de paliers de bonus du créateur (son "deal"). Les
    // paliers (tiers du pricing désigné) s'évaluent sur le CUMUL de ses vues.
    // FIXE/CPM restent par vidéo (pricingSnapshot par assignment) ; les paliers
    // sont créateur-niveau. undefined = aucun palier pour ce créateur.
    bonusPricingId: v.optional(v.id("pricings")),
    // ─── @ (handles) à CRÉER par réseau — consigne d'onboarding/warmup ─────────
    // Définis LIBREMENT par l'admin, PAR CRÉATEUR : le ou les @ que ce créateur
    // doit créer sur ses réseaux (en complément des mots-clés de warmup, par
    // compte). Saisie libre, chaque réseau optionnel (un réseau sans @ n'affiche
    // rien). Affichés au créateur dans « Mes comptes ». undefined/absent = aucune
    // consigne (onboarding inchangé). 0 migration (optional).
    handlesToCreate: v.optional(
      v.object({
        tiktok: v.optional(v.string()),
        youtube: v.optional(v.string()),
        instagram: v.optional(v.string()),
        facebook: v.optional(v.string()),
        snapchat: v.optional(v.string()),
      }),
    ),
    // ─── Dépôt de fichiers Snytch — dossier Google Drive du créateur ──────────
    // SNYTCH UNIQUEMENT. Id du sous-dossier Drive (dans le dossier racine
    // "Snytch Créateurs", cf SNYTCH_DRIVE_ROOT_FOLDER_ID) créé par l'app à la
    // création du créateur (ou par le backfill). Le service account gère ce
    // dossier ; le créateur y dépose ses vidéos/photos (upload direct
    // navigateur → Drive). undefined = pas encore créé (créateur pré-feature,
    // env Drive absent au moment de la création, ou projet ≠ Snytch). Optional
    // → 0 migration. Cf convex/snytchDrive.ts (ensureCreatorFolder, idempotent).
    driveFolderId: v.optional(v.string()),
    // ─── ANCRE du cycle de paie J+30 GLISSANT ─────────────────────────────────
    // Date (ms) du TOUT PREMIER post publié du créateur. FIGÉE une seule fois (à
    // la 1re transition `published`, cf confirmPublicationCore + backfill), JAMAIS
    // réécrite → ancre stable. Le cycle courant = [firstPostAt + 30j·k, +30j·(k+1)),
    // k = floor((now − firstPostAt)/30j) (cf lib/pay-cycle.calcCycle). undefined =
    // aucun post publié → pas de cycle (« prochaine paie » non applicable). Optional
    // → 0 migration. N'affecte AUCUN montant (regroupement seulement).
    firstPostAt: v.optional(v.number()),
    // ─── DÉBUT DE PAIE D'UN TALENT ────────────────────────────────────────────
    // Un talent ne publie JAMAIS : `firstPostAt` reste vide chez lui à vie, donc
    // sans autre repère il serait invisible de la paie. Cette date est posée à sa
    // PREMIÈRE activation (passage en `active`), figée, jamais réécrite — même
    // convention que `firstPostAt`.
    //
    // C'est le début du PREMIER MOIS DÛ : le mois d'entrée est payé en entier
    // quel que soit le jour (cf convex/talentRetainer.ts).
    //
    // ⚠️ POSÉE UNIQUEMENT SUR UN TALENT (`resolveCreatorKind === "talent"`). Un
    // partenaire n'en a jamais : ses cycles restent ancrés sur `firstPostAt`, et
    // rien du chemin partenaire ne lit ce champ.
    payStartAt: v.optional(v.number()),
    // Fin de paie d'un talent — posée quand il quitte `active` (paused/churned),
    // EFFACÉE s'il redevient actif. Le mois de SORTIE est dû en entier lui aussi.
    // Absente = toujours actif ⇒ les mois courent jusqu'au mois en cours.
    //
    // Sans ce champ, un talent arrêté continuerait d'accumuler un forfait
    // indéfiniment : rien ne planterait, le total grossirait tout seul.
    payEndAt: v.optional(v.number()),
    // ─── TARIFS des deux nouvelles populations (chantier pricing) ─────────────
    // Scalaires et non entités `pricings` : ni palier, ni CPM, ni bonus. Surtout,
    // le chemin clip ne doit JAMAIS toucher le moteur v2 — une ligne `pricings`
    // pour les clips ouvrirait la porte à ce qu'on y câble un `pricingId` et
    // réintroduise le double paiement que `clipRateSnapshot` existe pour éviter.
    //
    // clipRate : montant fixe PAR CLIP d'un clippeur, figé sur l'assignation
    // (`assignments.clipRateSnapshot`) au moment où le travail est commandé.
    // Le plafond MAX_PAY_PER_VIDEO_EUR NE S'Y APPLIQUE PAS : il protège d'une
    // dérive du CPM, il n'y a aucun calcul de vues derrière un tarif unitaire.
    clipRate: v.optional(v.number()),
    // monthlyRetainer : forfait d'un talent PAR MOIS CALENDAIRE (arbitrage B3 —
    // et NON par cycle J+30, qui produirait 12,17 échéances par an, soit un mois
    // offert chaque année). Les mois dus se calculent entre `payStartAt` et
    // `payEndAt` dans `convex/talentRetainer.ts`, en mois de PARIS.
    //
    // Lu LIVE tant que le mois n'est pas payé, GELÉ en `kind: "retainer"` au
    // paiement (ligne écrite dans `payments.lineItems`, relue verbatim ensuite) :
    // augmenter le forfait s'applique au mois courant encore dû et aux suivants,
    // jamais à un mois déjà payé. Même principe que `pricingSnapshot`.
    //
    // AUCUNE condition de livraison dans le calcul — le mois est dû, l'admin
    // décide en voyant le nombre de rushes déposés à côté du montant.
    monthlyRetainer: v.optional(v.number()),
    /**
     * REF du chemin court snytch.co (« kelly » pour snytch.co/kelly) — la clé
     * d'attribution de conversion. Optionnelle : sans elle, la créatrice
     * apparaît « pas de ref configurée » dans la section conversion (jamais un
     * zéro — l'attribution repose entièrement sur ce chemin, le trafic in-app
     * TikTok ne transmettant pas de referrer). Normalisée par normalizeRef.
     */
    refSlug: v.optional(v.string()),
    /**
     * DÉCISION DE FIN DE TEST — « garder » ou « arrêter », cliquée depuis la
     * carte « Recrues à trancher » du Dashboard (cf convex/recruitTrial.ts).
     * Un ENREGISTREMENT, rien de plus : ni le statut, ni les missions, ni la
     * paie n'en dépendent. Absente = pas encore tranchée ; posée, la créatrice
     * sort de la liste pour de bon. Optional → 0 migration.
     */
    trialDecision: v.optional(
      v.object({
        decision: v.union(v.literal("keep"), v.literal("stop")),
        decidedAt: v.number(),
        decidedBy: v.id("users"),
      }),
    ),
    /**
     * CRÉATRICE DE CONFIANCE — ses vidéos ne passent plus par la Validation :
     * ses missions sont créées (ou basculées) DIRECTEMENT en `to_publish`, elle
     * publie le jour prévu et colle ses liens. Les gardes du lien (post de SON
     * compte, bonne plateforme, compte publiable) restent entières. Partenaires
     * seulement. Absente = validation comme avant. Cf convex/videoReviewSkip.ts.
     */
    skipVideoReview: v.optional(v.boolean()),
    createdAt: v.number(),
  })
    .index("by_project", ["projectId"])
    .index("by_user", ["userId"]),

  // ─── CONTRATS — le PDF signé entre le projet et la créatrice ───────────────
  // 1 row = 1 PDF déposé par l'admin sur la fiche d'une créatrice. Le blob vit
  // dans Convex file storage (pas sur Drive comme les rushes : ces fichiers-là
  // sont lourds et transitent par le navigateur de la créatrice, un contrat est
  // léger et ne sort jamais de l'app).
  //
  // PAR PROJET SANS LE DIRE : une row `creators` est DÉJÀ scopée projet — une
  // même personne présente sur deux projets a deux fiches, donc deux contrats
  // distincts. `projectId` est recopié ici pour pouvoir filtrer sans jointure,
  // et il doit toujours valoir celui de la fiche.
  //
  // UNE LISTE, PAS UN CHAMP. Un avenant ne remplace pas le contrat d'origine :
  // il s'ajoute. Un `contractStorageId` sur `creators` aurait forcé l'admin à
  // écraser — et la créatrice à perdre — le document qu'elle avait signé.
  // L'écran affiche le plus récent en tête ; le plus souvent il n'y en a qu'un.
  //
  // ⚠️ Lecture GATÉE `creators.pay_terms` côté admin : un contrat énonce le
  // tarif négocié, il n'a rien à faire sous les yeux d'un manager à qui on
  // cache ce même tarif sur la fiche. Côté créatrice, aucune garde à ajouter :
  // elle ne lit que les siens (scopés par ctx.creatorId).
  creatorContracts: defineTable({
    projectId: v.id("projects"),
    creatorId: v.id("creators"),
    // Résolu en URL signée SERVEUR (ctx.storage.getUrl) — ni l'admin ni la
    // créatrice ne manipulent jamais le storageId.
    storageId: v.id("_storage"),
    // Nom du fichier tel que déposé. C'est le SEUL libellé : pas de titre saisi
    // à côté, qui ne ferait que diverger du contenu du PDF.
    fileName: v.string(),
    size: v.number(),
    uploadedAt: v.number(),
    // Qui a déposé. Traçabilité seule (affichée nulle part aujourd'hui) : sur un
    // document contractuel, « qui l'a mis là » est la question qu'on se pose six
    // mois plus tard, et elle ne se reconstitue pas après coup.
    uploadedBy: v.id("users"),
  })
    .index("by_creator", ["creatorId"])
    .index("by_project", ["projectId"]),

  // ─── Dépôt de fichiers Snytch — métadonnées des fichiers déposés ──────────
  // SNYTCH UNIQUEMENT. 1 row = 1 fichier (vidéo ou photo) déposé par un créateur
  // dans SON dossier Google Drive. Le FICHIER lui-même vit sur Drive (jamais
  // dans Convex/Vercel) : cette table ne stocke QUE des métadonnées légères pour
  // afficher la liste « ce que tu as déposé » sans rescanner Drive. Écrite par
  // snytchDrive.confirmUpload (creatorMutation) après un upload direct
  // navigateur → Drive réussi. Scopée par creatorId (un créateur ne voit que ses
  // fichiers, cf listMyDriveFiles). Aucune vue admin in-app (le fondateur accède
  // aux fichiers directement via son Google Drive). driveFileId = id Drive du
  // fichier (clé de dédup idempotente de confirmUpload). webViewLink/
  // thumbnailLink = liens éventuels renvoyés par Drive (non requis).
  snytchDriveFiles: defineTable({
    creatorId: v.id("creators"),
    projectId: v.id("projects"),
    driveFileId: v.string(),
    fileName: v.string(),
    mimeType: v.string(),
    sizeBytes: v.number(),
    uploadedAt: v.number(),
    webViewLink: v.optional(v.string()),
    thumbnailLink: v.optional(v.string()),
  }).index("by_creator", ["creatorId"]),

  // ─── RUSHES — les prises brutes déposées par un TALENT ─────────────────────
  // 1 row = 1 fichier vidéo brut. Le BINAIRE vit sur Google Drive (jamais dans
  // Convex, cf risque de quota) ; cette table porte les métadonnées ET la
  // MACHINE À ÉTATS, ce qui la distingue de `snytchDriveFiles` (liste plate du
  // créateur partenaire, sans cycle de vie). Les deux tables ne se mélangent
  // jamais : un dépôt de talent n'écrit QUE ici.
  //
  // ÉTATS (cf convex/rushStatus.ts, source unique des transitions) :
  //   deposited → assigned → published, plus rejected et expired (terminaux).
  //   `assigned` = un script a été monté dessus (chantier PR 4) ; le talent, lui,
  //   lit « Validé » — il ne connaît ni script, ni clippeur, ni appariement.
  //
  // BINAIRE : purgé au rejet et à l'expiration (60 j sans être retenu), les
  // métadonnées restant en base pour l'historique. `binaryPurgedAt` n'est posé
  // QUE si la suppression Drive a réellement eu lieu — un faux « purgé » sur un
  // fichier encore présent serait pire que pas de champ du tout.
  //
  // `sizeBytes` est une donnée OPÉRATIONNELLE (savoir si un talent filme en 4K60
  // quand 1080p suffirait), jamais une variable de décision : rien n'arbitre
  // dessus.
  rushes: defineTable({
    projectId: v.id("projects"),
    // Fiche `creators` du talent (kind "talent"). Le portail filtre TOUJOURS
    // dessus côté serveur : un talent ne voit jamais le rush d'un autre.
    talentId: v.id("creators"),
    // Référence Drive du binaire. Clé de dédup idempotente de confirmDeposit.
    driveFileId: v.string(),
    fileName: v.string(),
    mimeType: v.string(),
    sizeBytes: v.number(),
    status: v.union(
      v.literal("deposited"),
      v.literal("assigned"),
      v.literal("published"),
      v.literal("rejected"),
      v.literal("expired"),
    ),
    depositedAt: v.number(),
    webViewLink: v.optional(v.string()),
    thumbnailLink: v.optional(v.string()),
    // ─── Jalons du cycle de vie (posés à la transition, jamais réécrits) ──────
    // L'assignation script→rush est le chantier PR 4 : ces deux champs sont
    // écrits là-bas, jamais ici.
    assignmentId: v.optional(v.id("assignments")),
    assignedAt: v.optional(v.number()),
    publishedAt: v.optional(v.number()),
    rejectedAt: v.optional(v.number()),
    // ⚠️ CE TEXTE EST LU PAR LE TALENT (allowlist convex/talentRushFields.ts).
    // Écrit par un admin, affiché tel quel dans l'espace du talent : ce n'est PAS
    // un champ de note interne, et il est rendu en TEXTE BRUT côté écran (jamais
    // en markdown — c'est de la saisie libre répétée qui franchit une frontière
    // de rôle, pas du contenu éditorial). Borné serveur, cf rushes.rejectRush.
    rejectionReason: v.optional(v.string()),
    expiredAt: v.optional(v.number()),
    // Horodatage de la suppression EFFECTIVE du binaire sur Drive. Absent = le
    // fichier est (ou peut être) encore là — y compris sur un déploiement sans
    // env Drive, où la purge no-ope et ne ment pas.
    binaryPurgedAt: v.optional(v.number()),
  })
    .index("by_talent", ["talentId"])
    .index("by_project_status", ["projectId", "status"])
    // Sens INVERSE du lien rush ↔ assignation. Un index plutôt qu'un champ
    // `rushId` sur `assignments` : tout nouveau champ là-bas doit être classé
    // dans les DEUX allowlists (créatrice et clippeur), contrainte voulue qu'il
    // n'y a aucune raison de payer ici. Consommé par l'espace clippeur.
    .index("by_assignment", ["assignmentId"]),

  // ─── Reset mot de passe admin (Voie B) — lien à usage unique sans email ────
  // Un admin génère un lien /reset-password/<token> qu'il transmet au créateur
  // (WhatsApp). Pas de flux self-service "mot de passe oublié" (aucun service
  // email). Token aléatoire long, à usage unique (usedAt), expiration courte.
  // Lié au userId (compte déjà finalisé) + projectId (scope + branding page).
  // Stratégie : générer un nouveau lien SUPPRIME les anciens du même user
  // (un seul lien actif à la fois). Cf convex/passwordReset.ts.
  passwordResetTokens: defineTable({
    token: v.string(),
    userId: v.id("users"),
    projectId: v.id("projects"),
    expiresAt: v.number(),
    usedAt: v.optional(v.number()),
  })
    .index("by_token", ["token"])
    .index("by_user", ["userId"]),

  // Clés d'accès PERSONNELLES au serveur MCP (convex/mcpHttp.ts) : Claude
  // (Desktop, Code) interroge l'app au nom de la personne, avec SES droits.
  // Seule l'EMPREINTE SHA-256 est stockée — la clé en clair n'est montrée qu'une
  // fois, à la création. `prefix` = début de la clé, pour la reconnaître dans la
  // liste. Pas de projectId : la clé suit la PERSONNE, les droits se vérifient
  // projet par projet à chaque appel. Révoquer = supprimer la ligne.
  mcpTokens: defineTable({
    userId: v.id("users"),
    name: v.string(),
    tokenHash: v.string(),
    prefix: v.string(),
    createdAt: v.number(),
    lastUsedAt: v.optional(v.number()),
    /**
     * Domaines que la clé peut MODIFIER (« compta »). Absent = lecture seule :
     * c'est l'état de toute clé à sa création, et de toutes celles d'avant.
     * Ne s'ouvre que depuis l'app (jamais depuis Claude).
     */
    writeScopes: v.optional(v.array(v.string())),
  })
    .index("by_hash", ["tokenHash"])
    .index("by_user", ["userId"]),

  // JOURNAL des modifications faites par Claude (outils MCP d'écriture). Une
  // ligne par écriture réussie : qui (personne + clé ou application), où, quoi.
  // Montré dans « Connecter Claude » ; chaque ligne dit où la défaire à l'écran.
  mcpWriteLog: defineTable({
    userId: v.id("users"),
    projectId: v.id("projects"),
    via: v.object({
      kind: v.union(v.literal("token"), v.literal("oauth"), v.literal("proposition")),
      name: v.string(),
    }),
    tool: v.string(),
    summary: v.string(),
    /** Section de l'écran où la modification se voit et se défait. */
    section: v.string(),
    month: v.optional(v.string()),
    /**
     * Écran où elle se défait, sous `/admin/<projet>/` (« assignments »,
     * « scripts/<campagne> »…). Absent = la Compta, seul domaine d'avant.
     */
    path: v.optional(v.string()),
    /**
     * De quoi DÉFAIRE la modification (état d'avant + ce qui a été écrit), cf
     * convex/mcpAnnulation. Absent = elle ne se défait pas par Claude.
     */
    annulation: v.optional(annulationValidator),
    /**
     * Les documents TOUCHÉS, en entier, avant et après (JSON) — de quoi défaire
     * ET reconstruire ce que la modification a écrit (une mission supprimée
     * depuis se relit ici : script, notif, consigne, comptes, dates…). `avant`
     * null = créé ; `apres` null = supprimé. Absent sur les lignes d'avant le
     * 05/10/2026.
     */
    etats: v.optional(
      v.array(
        v.object({
          table: v.string(),
          id: v.string(),
          avant: v.union(v.string(), v.null()),
          apres: v.union(v.string(), v.null()),
        }),
      ),
    ),
    /** Défaite par l'outil `defaire`, à cet instant. */
    defaiteLe: v.optional(v.number()),
    at: v.number(),
  })
    .index("by_user_at", ["userId", "at"])
    .index("by_project", ["projectId"]),

  // VIDÉOS DES MISSIONS SUPPRIMÉES (convex/assignmentVideo) : supprimer une
  // mission n'efface plus la vidéo envoyée — ses références partent ici avec la
  // mission en JSON, récupérables 30 jours, puis purgées par le cron
  // `purge-deleted-submitted-videos`. Ids en texte : la mission (et parfois la
  // créatrice) n'existent plus.
  deletedSubmittedVideos: defineTable({
    projectId: v.id("projects"),
    assignmentId: v.string(),
    creatorId: v.string(),
    storageId: v.optional(v.id("_storage")),
    streamUid: v.optional(v.string()),
    mimeType: v.optional(v.string()),
    /** La mission entière au moment de la suppression (JSON). */
    mission: v.string(),
    deletedAt: v.number(),
    /** Qui a supprimé (absent : archive d'avant ce champ). */
    deletedBy: v.optional(v.id("users")),
    // Ce que l'écran « Vidéos supprimées » affiche, FIGÉ à la suppression : la
    // cascade d'une créatrice supprimée efface aussi sa fiche et ses comptes.
    creatorName: v.optional(v.string()),
    comptes: v.optional(v.array(v.object({ platform: v.string(), handle: v.string() }))),
    campaignName: v.optional(v.string()),
    /**
     * RATTACHÉE à une autre mission (écran « Vidéos supprimées ») : le fichier
     * appartient désormais à cette mission, la ligne ne le référence plus — la
     * purge à 30 jours n'efface que la ligne, jamais la vidéo rattachée.
     */
    reattachedTo: v.optional(v.string()),
    reattachedAt: v.optional(v.number()),
    reattachedBy: v.optional(v.id("users")),
    purgeAfter: v.number(),
  })
    .index("by_purgeAfter", ["purgeAfter"])
    .index("by_project", ["projectId", "deletedAt"])
    .index("by_assignment", ["assignmentId"]),

  // ABANDONS ET RÉTABLISSEMENTS d'une mission (convex/missionAbandon) — la trace
  // de la fiche : qui, quand, depuis quel statut, créatrice prévenue ou non. À
  // part de la mission : `defaire` la remet à l'identique sans effacer la trace,
  // et « Rétablir » y lit le statut d'avant le dernier abandon. Supprimée avec
  // la mission.
  assignmentStatusEvents: defineTable({
    projectId: v.id("projects"),
    assignmentId: v.id("assignments"),
    action: v.union(v.literal("cancelled"), v.literal("restored")),
    from: v.string(),
    to: v.string(),
    at: v.number(),
    by: v.optional(v.id("users")),
    /** Fait par Claude (outil MCP) plutôt qu'à l'écran. */
    via: v.optional(v.literal("claude")),
    /** Abandon : la créatrice a été prévenue par email. */
    emailed: v.optional(v.boolean()),
  })
    .index("by_assignment", ["assignmentId", "at"])
    .index("by_project", ["projectId"]),

  // DÉCISIONS DE LA VALIDATION (convex/videoReviews) — une ligne par « Valider »
  // ou « Refuser », de quoi mesurer le temps de réponse de l'équipe (convex/
  // reviewDelay). `submittedAt` = l'entrée de la vidéo dans la file
  // (`assignments.inReviewSince`), `decidedAt` = le clic. Seules les vidéos
  // entrées dans la file APRÈS la mise en place de la mesure en ont une : avant,
  // l'heure d'envoi n'était écrite nulle part. Supprimée avec la mission.
  videoReviews: defineTable({
    projectId: v.id("projects"),
    assignmentId: v.id("assignments"),
    creatorId: v.id("creators"),
    submittedAt: v.number(),
    decidedAt: v.number(),
    decision: v.union(v.literal("approved"), v.literal("rejected")),
    by: v.optional(v.id("users")),
    /** Fait par Claude (outil MCP) plutôt qu'à l'écran. */
    via: v.optional(v.literal("claude")),
  })
    .index("by_project_decidedAt", ["projectId", "decidedAt"])
    .index("by_assignment", ["assignmentId"]),

  // MESSAGES DE L'ÉQUIPE À UNE CRÉATRICE (le coach, convex/mcpCoach.ts) : écrits
  // par Claude, relus, envoyés par email (convex/emails.sendTeamMessage). Gardés
  // pour l'historique et le délai entre deux messages (convex/messageEquipe).
  creatorMessages: defineTable({
    projectId: v.id("projects"),
    creatorId: v.id("creators"),
    objet: v.string(),
    message: v.string(),
    locale: v.union(v.string(), v.null()),
    envoyePar: v.id("users"),
    via: v.object({
      kind: v.union(v.literal("token"), v.literal("oauth"), v.literal("proposition")),
      name: v.string(),
    }),
    envoyeLe: v.number(),
  })
    .index("by_creator_envoye", ["creatorId", "envoyeLe"])
    .index("by_project", ["projectId"]),

  // FIL D'UNE MISSION (convex/missionThread.ts, axe 6 de l'espace créatrice) —
  // la créatrice et l'équipe s'écrivent SUR une mission. Le motif d'un refus y
  // entre comme le premier message de l'équipe (`kind: "rejection"`). L'équipe
  // répond par Claude (outil `repondre_mission`) ; chaque réponse part aussi par
  // email. Le texte est saisi librement et franchit une frontière de rôle : il
  // est rendu en TEXTE BRUT des deux côtés. Supprimé avec la mission.
  missionMessages: defineTable({
    projectId: v.id("projects"),
    assignmentId: v.id("assignments"),
    creatorId: v.id("creators"),
    from: v.union(v.literal("creator"), v.literal("team")),
    kind: v.union(v.literal("message"), v.literal("rejection")),
    text: v.string(),
    /** Qui a écrit côté équipe (absent pour la créatrice). */
    authorUserId: v.optional(v.id("users")),
    /** Écrit par Claude (outil MCP) plutôt qu'à l'écran. */
    via: v.optional(v.literal("claude")),
    at: v.number(),
  })
    .index("by_assignment", ["assignmentId", "at"])
    .index("by_project_at", ["projectId", "at"]),

  // CONVERSATIONS INSTAGRAM (convex/instaConversations.ts) — brouillons de
  // captures de DM, écrits à l'écran ou par Claude (MCP, convex/mcpConversations).
  // `data` = la conversation en JSON (forme de convex/instaConvModel, relue par
  // `parseConversation`) : la forme évolue avec les éléments dessinés, sans
  // migration de schéma. La photo du contact y est (data URL réduite, ~30 Ko).
  instaConversations: defineTable({
    projectId: v.id("projects"),
    titre: v.string(),
    data: v.string(),
    createdBy: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_project", ["projectId", "updatedAt"]),

  // SCÉNARIOS (convex/scenarios.ts) — les bibles des fausses conversations
  // WhatsApp que les créatrices importent dans l'app analysée (BLUSH). `bible` =
  // le TEXTE JSON tel que saisi (relu par convex/scenarioBible.lireBible) ; le
  // moteur (convex/scenarioEngine) en tire l'export au prénom de la créatrice.
  // `code` = l'`id` de la bible (« C2 »), unique dans le projet ; `titre` et
  // `type` en sont recopiés pour la liste. `theme` range les scénarios par
  // famille de campagne (« La dispute ») : une campagne ne tirera que dans le
  // sien.
  scenarios: defineTable({
    projectId: v.id("projects"),
    code: v.string(),
    titre: v.string(),
    type: v.string(),
    theme: v.string(),
    statut: v.union(v.literal("brouillon"), v.literal("actif"), v.literal("archive")),
    bible: v.string(),
    createdBy: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_project", ["projectId"])
    .index("by_project_code", ["projectId", "code"]),

  // PLAYBOOK (convex/playbook.ts, règles dans convex/playbookFiche.ts) — une
  // fiche par FORMAT qui a gagné : recette, preuves, contre-preuve, règles, à
  // tester, et un statut (hypothèse → en test → prouvé → en usure → retiré).
  // `posts` = les publications qui prouvent, relues EN DIRECT à l'affichage
  // (vues du dernier relevé) : on ne recopie jamais un chiffre qui vieillit.
  playbookFiches: defineTable({
    projectId: v.id("projects"),
    titre: v.string(),
    statut: v.union(
      v.literal("prouve"),
      v.literal("en_test"),
      v.literal("hypothese"),
      v.literal("en_usure"),
      v.literal("retire"),
    ),
    recette: v.string(),
    preuves: v.string(),
    contrePreuve: v.string(),
    regles: v.string(),
    aTester: v.string(),
    posts: v.array(v.id("publications")),
    createdBy: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_project", ["projectId"]),

  // JOURNAL du playbook — une ligne par geste sur une fiche (création,
  // modification, post ajouté ou retiré). `avant` / `apres` = les valeurs des
  // `champs` modifiés (JSON) : de quoi défaire, et dire ce qui a bougé
  // (« En test → Prouvé »).
  // `motif` = le pourquoi, écrit par la personne (« A/B tour 2 lu à J+7 »).
  playbookRevisions: defineTable({
    projectId: v.id("projects"),
    ficheId: v.id("playbookFiches"),
    nature: v.union(
      v.literal("creation"),
      v.literal("modification"),
      v.literal("postAjoute"),
      v.literal("postRetire"),
    ),
    champs: v.array(v.string()),
    avant: v.optional(v.string()),
    apres: v.optional(v.string()),
    motif: v.optional(v.string()),
    /** Le post ajouté ou retiré : sa publication et son lien à ce moment-là. */
    post: v.optional(v.object({ publicationId: v.id("publications"), url: v.string() })),
    par: v.id("users"),
    /** Écrit par Claude (`documenter_format`, `defaire`) : le nom de la connexion. Absent = à l'écran. */
    via: v.optional(v.string()),
    le: v.number(),
  })
    .index("by_fiche", ["ficheId", "le"])
    .index("by_project", ["projectId"]),

  // MODE TOURNAGE BLUSH (convex/scenarioTournage.ts) — pour une créatrice et une
  // histoire : le fichier FIGÉ que l'équipe a importé dans BLUSH (storage) et le
  // lien de tournage que BLUSH a créé pour lui. BLUSH rejoue le rapport de CET
  // import : la créatrice doit importer exactement ce fichier, jamais une version
  // régénérée. `prenom`, `graine`, `finLe` = de quoi il a été fait.
  scenarioTournages: defineTable({
    projectId: v.id("projects"),
    scenarioId: v.id("scenarios"),
    creatorId: v.id("creators"),
    prenom: v.string(),
    graine: v.number(),
    finLe: v.string(),
    fichierId: v.id("_storage"),
    nomFichier: v.string(),
    messages: v.number(),
    lien: v.optional(v.string()),
    // API BLUSH (convex/scenarioTournageBlush) : la demande de lien en cours ou
    // finie. `ref` = ce que Jarvia envoie (même ref = même lien, sans relire) ;
    // `version` monte à chaque nouvelle demande (réessai, lien remplacé).
    blush: v.optional(
      v.object({
        ref: v.string(),
        version: v.number(),
        id: v.optional(v.string()),
        statut: v.union(v.literal("demande"), v.literal("en_lecture"), v.literal("pret"), v.literal("echec")),
        erreur: v.optional(v.string()),
        // Échec qui se REPREND sans nouvelle lecture (même ref) : délai dépassé, BLUSH injoignable.
        reprise: v.optional(v.boolean()),
        demandeLe: v.number(),
      }),
    ),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_project", ["projectId"])
    .index("by_creator_scenario", ["creatorId", "scenarioId"])
    .index("by_scenario", ["scenarioId"]),

  // IMAGES DES CONVERSATIONS (convex/instaConvImages.ts) — photo/vidéo envoyée,
  // reel, story partagée… : le fichier est dans le storage, la conversation ne
  // porte que l'id de cette ligne (jamais d'URL). `checkedAt` fait tourner le
  // ramassage des orphelines (une image gardée repasse en fin de file).
  instaConvImages: defineTable({
    projectId: v.id("projects"),
    storageId: v.id("_storage"),
    w: v.number(),
    h: v.number(),
    createdBy: v.id("users"),
    createdAt: v.number(),
    checkedAt: v.number(),
  })
    .index("by_project", ["projectId"])
    .index("by_storage", ["storageId"])
    .index("by_checked", ["checkedAt"]),

  // EXPÉRIENCES DE HOOKS (convex/mcpExperiences.ts) — un test A/B : chaque
  // créatrice tourne TOUTES les variantes (hooks), en carré latin sur les jours,
  // même flux et même cta. Le verdict se lit à J+7 (convex/experienceStats).
  hookExperiments: defineTable({
    projectId: v.id("projects"),
    nom: v.string(),
    campaignId: v.id("scriptCampaigns"),
    variantes: v.array(v.object({ hookBrickId: v.id("scriptBricks"), label: v.string() })),
    fluxBrickId: v.id("scriptBricks"),
    ctaBrickId: v.id("scriptBricks"),
    /** Une cellule = une créatrice × un jour → une mission, une variante. */
    cellules: v.array(
      v.object({
        creatorId: v.id("creators"),
        assignmentId: v.id("assignments"),
        variante: v.number(),
        jour: v.string(),
      }),
    ),
    creePar: v.id("users"),
    creeLe: v.number(),
    statut: v.union(v.literal("en_cours"), v.literal("annulee")),
  }).index("by_project", ["projectId"]),

  // PROPOSITIONS DE CLAUDE (convex/mcpPropositions.ts) — une écriture que Claude
  // PROPOSE au lieu de la faire (outil `proposer`, même en lecture seule) ; une
  // personne de l'équipe l'APPLIQUE ou l'ÉCARTE dans l'app. Appliquer passe par
  // l'outil d'écriture lui-même : mêmes cœurs, même journal, même Défaire.
  mcpPropositions: defineTable({
    projectId: v.id("projects"),
    /** La personne dont la connexion a proposé, et laquelle. */
    proposePar: v.id("users"),
    via: v.object({ kind: v.union(v.literal("token"), v.literal("oauth")), name: v.string() }),
    /** L'outil d'écriture proposé, son domaine, ses arguments (JSON). */
    outil: v.string(),
    scope: v.string(),
    argumentsJson: v.string(),
    /** Ce qui changera, en une ligne ; pourquoi, chiffres à l'appui. */
    resume: v.string(),
    pourquoi: v.string(),
    /** Regroupement (« Routine du 03/10 »). */
    lot: v.optional(v.string()),
    statut: v.union(
      v.literal("en_attente"),
      v.literal("en_cours"),
      v.literal("appliquee"),
      v.literal("ecartee"),
    ),
    creeLe: v.number(),
    expireLe: v.number(),
    /** Réservation pendant l'application (verrou : un seul clic l'applique). */
    jeton: v.optional(v.string()),
    reserveLe: v.optional(v.number()),
    decidePar: v.optional(v.id("users")),
    decideLe: v.optional(v.number()),
    /** Ce que l'outil a fait, ou le dernier refus (la proposition reste en attente). */
    resultat: v.optional(v.string()),
    refus: v.optional(v.string()),
    /** Résumé Telegram déjà parti pour cette proposition. */
    notifiee: v.boolean(),
  })
    .index("by_project_statut", ["projectId", "statut", "creeLe"])
    .index("by_project_notifiee", ["projectId", "notifiee"]),

  // CONNECTEUR OAuth du serveur MCP (convex/mcpOAuth.ts) — la voie de claude.ai,
  // Claude Desktop et mobile, qui n'acceptent pas de clé collée. Trois tables,
  // aucune ne porte de projectId (comme mcpTokens : l'accès suit la PERSONNE).
  //
  // Clients enregistrés dynamiquement (RFC 7591) : un par connexion lancée
  // depuis Claude. `clientSecretHash` seulement pour un client confidentiel.
  mcpOAuthClients: defineTable({
    clientId: v.string(),
    clientSecretHash: v.optional(v.string()),
    authMethod: v.union(
      v.literal("none"),
      v.literal("client_secret_post"),
      v.literal("client_secret_basic"),
    ),
    clientName: v.string(),
    redirectUris: v.array(v.string()),
    createdAt: v.number(),
  })
    .index("by_client_id", ["clientId"])
    .index("by_created", ["createdAt"]),
  // Codes d'autorisation : 10 min, usage unique (supprimés à l'échange, même raté).
  mcpOAuthCodes: defineTable({
    codeHash: v.string(),
    clientId: v.string(),
    userId: v.id("users"),
    redirectUri: v.string(),
    codeChallenge: v.string(),
    scope: v.string(),
    resource: v.optional(v.string()),
    expiresAt: v.number(),
  }).index("by_hash", ["codeHash"]),
  // Un accès accordé = une ligne. Révoquer = supprimer la ligne. Rotation du
  // jeton de rafraîchissement : le PRÉCÉDENT reste valable tant que le nouveau
  // n'a pas servi (une réponse perdue ne déconnecte pas Claude).
  mcpOAuthGrants: defineTable({
    userId: v.id("users"),
    clientId: v.string(),
    clientName: v.string(),
    redirectHost: v.string(),
    scope: v.string(),
    accessTokenHash: v.string(),
    accessExpiresAt: v.number(),
    refreshTokenHash: v.string(),
    previousRefreshTokenHash: v.optional(v.string()),
    refreshExpiresAt: v.number(),
    createdAt: v.number(),
    lastUsedAt: v.optional(v.number()),
    /** Domaines que l'application peut MODIFIER — comme `mcpTokens.writeScopes`. */
    writeScopes: v.optional(v.array(v.string())),
  })
    .index("by_access", ["accessTokenHash"])
    .index("by_refresh", ["refreshTokenHash"])
    .index("by_previous_refresh", ["previousRefreshTokenHash"])
    .index("by_user", ["userId"]),

  // Invitations à token (uuid). Une invitation = un lien /join/<token> à usage
  // unique, lié à un créateur. expiresAt défaut +14 j ; usedAt posé à la
  // consommation (la mutation de signup la marque). by_token = résolution du
  // lien public (pré-session, cf creators.getInvitationPreview / auth.ts).
  invitations: defineTable({
    token: v.string(),
    creatorId: v.id("creators"),
    projectId: v.id("projects"),
    email: v.string(),
    expiresAt: v.number(),
    usedAt: v.optional(v.number()),
  })
    .index("by_token", ["token"])
    .index("by_creator", ["creatorId"]),

  // Liens PUBLICS vers une partie d'un dashboard (`/s/<token>`, sans compte).
  // Tout ce qui décide de ce qui sort est dans convex/publicShare.ts ; cette
  // table ne stocke que la CONFIGURATION, jamais de données : les chiffres sont
  // relus à chaque ouverture, dans le périmètre figé ici.
  //   - audience "creator" ⇒ creatorId obligatoire, et le périmètre est
  //     verrouillé sur elle au READ (effectiveFilters), pas seulement ici ;
  //   - blocks = sous-ensemble de SHARE_BLOCKS (le quadrant n'y figure pas) ;
  //   - revokedAt / expiresAt : lien mort, même réponse qu'un lien inconnu.
  publicShares: defineTable({
    projectId: v.id("projects"),
    token: v.string(),
    dashboard: v.literal("tracker"),
    name: v.string(),
    audience: v.union(v.literal("brand"), v.literal("creator")),
    creatorId: v.optional(v.id("creators")),
    perimeter: v.object({
      period: v.union(
        v.object({ kind: v.literal("rolling"), days: v.number() }),
        v.object({ kind: v.literal("fixed"), from: v.number(), to: v.number() }),
        v.object({ kind: v.literal("all") }),
      ),
      creatorIds: v.optional(v.array(v.id("creators"))),
      comptes: v.optional(v.array(v.string())),
      plateformes: v.optional(
        v.array(
          plateformeValidator,
        ),
      ),
      campaignIds: v.optional(v.array(v.id("scriptCampaigns"))),
      warmup: v.union(
        v.literal("exclude"),
        v.literal("all"),
        v.literal("only"),
      ),
    }),
    blocks: v.array(v.string()),
    showCreatorNames: v.boolean(),
    postLinks: v.boolean(),
    // Vidéo lisible sur la page, sans @handle. Absent = liens créés avant
    // l'option : pas de vidéo (on n'ajoute rien à un lien déjà envoyé).
    playableVideos: v.optional(v.boolean()),
    expiresAt: v.optional(v.number()),
    revokedAt: v.optional(v.number()),
    createdBy: v.id("users"),
    createdAt: v.number(),
    openCount: v.number(),
    lastOpenedAt: v.optional(v.number()),
  })
    .index("by_token", ["token"])
    .index("by_project", ["projectId"]),

  // Cache des MINIATURES des vidéos TikTok montrées par un lien public (top 3).
  // Clé = id de la vidéo, jamais l'URL du post : rien ici ne nomme le compte.
  // Rempli par publicShares.getShareThumbnails ; une entrée sert jusqu'à
  // `reuseUntil` (12 h, bien avant l'expiration signée de l'image, ~48 h).
  shareVideoThumbs: defineTable({
    videoId: v.string(),
    url: v.string(),
    reuseUntil: v.number(),
  }).index("by_videoId", ["videoId"]),

  // Dossiers de classement pour les inspirations. color = clé palette
  // (lib/folder-colors.ts à créer en Batch G), pas un hex direct.
  folders: defineTable({
    // P2 — scope projet.
    projectId: v.id("projects"),
    name: v.string(),
    description: v.optional(v.string()),
    color: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_name", ["name"])
    .index("by_project", ["projectId"])
    .index("by_project_name", ["projectId", "name"]),

  // ─── P6 Formats — bibliothèque de briefs par projet ──────────────────────
  // Un format = brief auto-suffisant consommé par le créateur (chantier
  // suivant) : description (markdown), hooks EMBARQUÉS (textes copiés depuis la
  // biblio — le créateur ne voit jamais la biblio complète), do/don't, vidéos
  // exemples regardables in-app (fichier storage NON publié OU lien embed) et
  // grille de rémunération. Table neuve → 0 migration.
  formats: defineTable({
    projectId: v.id("projects"),
    name: v.string(),
    // Aligné sur les mediaType publications ; "custom" = format sans
    // matérialisation publication (géré au chantier validation).
    type: v.union(
      v.literal("carousel"),
      v.literal("short"),
      v.literal("screenrecorder"),
      v.literal("custom"),
    ),
    brief: v.string(), // markdown
    // Hooks embarqués = TEXTES (auto-suffisant : pas de jointure vers `hooks`).
    hooks: v.array(v.string()),
    guidelines: v.object({
      do: v.array(v.string()),
      dont: v.array(v.string()),
    }),
    // Exemples vidéo : fichier (storage, jamais téléchargeable) OU lien embed.
    // L'URL publique d'un fichier est résolue SERVEUR dans les queries (jamais
    // exposée brute en DB), cf pattern publications → imageUrl.
    exampleVideos: v.array(
      v.union(
        v.object({
          kind: v.literal("file"),
          storageId: v.id("_storage"),
          title: v.string(),
          mimeType: v.string(),
        }),
        v.object({
          kind: v.literal("url"),
          url: v.string(),
          platform: v.union(
            v.literal("tiktok"),
            v.literal("youtube"),
            v.literal("instagram"),
          ),
          title: v.string(),
        }),
      ),
    ),
    // ─── GRILLE DE RÉMUNÉRATION — ABSENTE ⇔ JAMAIS RENSEIGNÉE ────────────────
    // OPTIONNEL depuis que poser la grille est un geste à part
    // (`setFormatRateModel`, bloc `pricing.manage`). L'absence n'est PAS un
    // zéro : elle dit que personne n'a encore décidé combien ce format paie, et
    // `assignFormat` REFUSE d'assigner dans cet état — sans quoi la mission
    // figerait un `rateSnapshot` à 0 et la créatrice travaillerait gratuitement.
    // Un format volontairement GRATUIT reste possible : on pose explicitement
    // `{ basePerPost: 0 }`, et les deux cas cessent de se ressembler.
    //
    // Aucune migration : le champ était REQUIS jusqu'ici, donc tout format
    // existant en porte une et se lit « renseignée ». Seuls les formats créés
    // après ce changement naissent sans.
    rateModel: v.optional(
      v.object({
        basePerPost: v.number(),
        viewBonusPer1k: v.optional(v.number()),
        bounties: v.optional(
          v.array(
            v.object({
              thresholdViews: v.number(),
              amount: v.number(),
            }),
          ),
        ),
      }),
    ),
    status: v.union(v.literal("active"), v.literal("archived")),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_project", ["projectId"]),

  // ─── P7 Portail créateur — assignments (1 row = 1 livrable) ───────────────
  // « 3 posts » = 3 rows (suivi + payé à l'unité, pas de qty). rateSnapshot =
  // COPIE du rateModel du format au moment de l'assignation (les tarifs du
  // format peuvent changer, pas ceux d'un assignment déjà donné). Table neuve.
  /**
   * TEXTE MONTÉ d'une assignation « script » (hook + flux + CTA, figé à
   * l'assignation) — sorti du document `assignments` le 05/10/2026.
   *
   * Pourquoi : le texte faisait 32 % des octets de la table (588 Kio sur
   * 1 863), et chaque query qui parcourt les missions d'un projet (écran,
   * paie, classement, accueil, analytics, connecteur) le relisait pour rien —
   * Convex lit les documents ENTIERS, et la lecture en base est l'essentiel de
   * la facture. Il ne se lit plus qu'à l'ouverture d'UNE mission.
   *
   * Une ligne par assignation (1:1), écrite et lue UNIQUEMENT par
   * convex/assignmentScriptText. Le script libre d'un DÉFI (`freeScript`)
   * reste sur l'assignation (aucune ligne en prod au 05/10/2026).
   */
  assignmentScripts: defineTable({
    projectId: v.id("projects"),
    assignmentId: v.id("assignments"),
    text: v.string(),
  })
    .index("by_assignment", ["assignmentId"])
    .index("by_project", ["projectId"]),

  assignments: defineTable({
    projectId: v.id("projects"),
    creatorId: v.id("creators"),
    // Approche C — nom du créateur FIGÉ sur les assignments CONSERVÉS
    // (published/paid) au moment de la suppression du créateur (deleteCreator).
    // Le creatorId reste (référence morte mais utile pour regrouper l'historique)
    // ; ce snapshot rend la vue historique lisible quand la fiche n'existe plus.
    // undefined tant que le créateur existe (on lit son nom vivant).
    creatorNameSnapshot: v.optional(v.string()),
    // P7 : assignment "format". S2 : optional — un assignment a SOIT un formatId
    // SOIT un scriptCombo (assignment "script"). Champ assoupli → 0 migration.
    formatId: v.optional(v.id("formats")),
    // S2 — combo de script CAPTURÉ à l'assignation. assembledScript FIGÉ (comme
    // rateSnapshot) : ne bouge pas si une brick est éditée ensuite.
    scriptCombo: v.optional(
      v.object({
        campaignId: v.id("scriptCampaigns"),
        hookBrickId: v.id("scriptBricks"),
        // Refonte 3 briques — corpsBrickId LEGACY, optional : présent sur les
        // assignments figés AVANT la refonte (combo 4 kinds), absent après.
        // assembledScript reste du TEXTE autonome (corps + démo déjà cuits
        // dedans) → l'historique livré aux créateurs est intact.
        corpsBrickId: v.optional(v.id("scriptBricks")),
        fluxBrickId: v.id("scriptBricks"),
        ctaBrickId: v.id("scriptBricks"),
        // ⚠️ ANCIEN EMPLACEMENT du texte monté — il vit désormais dans
        // `assignmentScripts` (une ligne par assignation, hors du document :
        // 32 % des octets de cette table, relus par chaque query qui la
        // parcourt). Optional le temps de la migration
        // `migrations:sortirTextesDesScripts`, qui le copie puis le retire ;
        // champ à supprimer du schéma ensuite. Ne JAMAIS l'écrire : passer par
        // convex/assignmentScriptText.
        assembledScript: v.optional(v.string()),
        // TRACEUR « corrigé au moins une fois » : posé (true) par editScriptCombo/
        // editScriptBrickText à chaque correction. N'EST PLUS UN VERROU depuis
        // « éditer jusqu'à la publication » (le seul verrou est la publication,
        // cf representativePostedAt) — conservé pour l'historique. Optional →
        // 0 migration (absent = jamais corrigé).
        editedOnce: v.optional(v.boolean()),
        // NOTIF — brique OPTIONNELLE tirée à part du combo (cf
        // convex/scriptNotif) : n'entre NI dans assembledScript NI dans
        // comboKey, donc « déjà fait », cooldown et découpage en zones sont
        // inchangés. `notifText` = texte FIGÉ à l'assignation, comme
        // assembledScript : éditer la brique ensuite ne réécrit pas la fiche
        // d'une créatrice qui a déjà tourné. Absents = vidéo sans notif.
        notifBrickId: v.optional(v.id("scriptBricks")),
        notifText: v.optional(v.string()),
      }),
    ),
    // SCÉNARIO de la conversation de la vidéo (cf convex/scriptConversation) —
    // tiré à l'assignation parmi les scénarios du thème choisi. HORS de
    // `scriptCombo`, volontairement :
    // les nombreux chemins qui réécrivent le combo (correction de brique, rejeu,
    // outils MCP) ne peuvent pas l'effacer en silence, comme c'est arrivé à la
    // notif. La conv se génère au téléchargement (convex/scenarioMission).
    // Absent = sans conv.
    scenarioId: v.optional(v.id("scenarios")),
    /**
     * SCRIPT LIBRE — le texte figé d'une vidéo de DÉFI.
     *
     * Un défi n'a plus de campagne ni de briques : son script est un texte, et
     * il est RECOPIÉ ici à la création de la vidéo. Il est donc figé comme
     * l'était `scriptCombo.assembledScript` — corriger le script du défi ne
     * réécrit pas le brief d'une créatrice qui a déjà commencé.
     *
     * Exclusif de `scriptCombo` : une assignation porte l'un ou l'autre, jamais
     * les deux. Les projections serveur rendent le premier des deux sous le même
     * nom (`assembledScript`), pour qu'aucun écran n'ait à connaître la
     * différence.
     */
    freeScript: v.optional(v.string()),
    /**
     * HOOK — le premier paragraphe du texte FIGÉ du combo, ramené sur une ligne
     * (cf `hookDuTexte`). C'est le TITRE de la mission dans les listes de la
     * créatrice : toutes ses missions d'une campagne portaient le même nom.
     *
     * Une copie dérivée, posée par `convex/assignmentScriptText` à CHAQUE
     * écriture du texte (le seul module qui l'écrit) : lire le texte entier par
     * mission pour en tirer une ligne coûterait la lecture que la sortie des
     * textes (#361) a supprimée. Absent = mission d'avant le champ
     * (`migrations:poserLesHooks`) ou sans combo : la liste retombe sur le nom
     * de campagne. Un défi le tire de `freeScript`, déjà dans le document.
     */
    scriptHook: v.optional(v.string()),
    // S2 — signature top-level du combo. Refonte : "hook:flux:cta" (3 segments)
    // pour les nouveaux ; "hook:corps:flux:cta" (4 segments) pour l'historique.
    // Espaces de clés DISJOINTS → index by_creator_combo pour l'anti-coordination
    // (un créateur ne reçoit jamais deux fois le même combo).
    comboKey: v.optional(v.string()),
    // Rejeu — combinaison IMPOSÉE à l'assignation (« Rejouer ce script » ou mode
    // « Combinaison choisie »), au lieu du tirage auto anti-coordination. true
    // UNIQUEMENT dans ce cas ; absent = combo auto (0 bruit sur les lignes
    // existantes). Analytics : compté SANS distinction (perfByCombo/perfByBrick
    // lisent comboKey/brickIds, jamais ce flag). Anti-coordination : les lignes
    // imposées ne comptent pas dans ce qu'elle a « déjà fait » → le triplet
    // reste neuf pour le tirage auto (« un choix manuel ne retire rien de la
    // rotation »).
    comboImposed: v.optional(v.boolean()),
    // Lignage de rejeu — assignation SOURCE d'où ce combo a été rejoué. Posé pour
    // les entrées tracker/détail ; absent depuis l'entrée analytics (agrégat, pas
    // de source unique) et en mode « from scratch ». Relie même une VARIANTE
    // (comboKey différent après changement d'une brique) à son origine → permet de
    // comparer plus tard les reprises d'une même combinaison. (Carte de comparaison
    // = plus tard ; ici on POSE juste le champ.)
    replayedFrom: v.optional(v.id("assignments")),
    // Rejeu À L'IDENTIQUE — l'assignation porte le texte FIGÉ de la source
    // (`replayedFrom`), PAS une reconstruction depuis les briques vivantes. true =
    // « le texte qui a réellement marché » ; absent = texte actuel (reconstruction)
    // OU pas un rejeu. Posé pour comparer plus tard les deux modes de reprise à
    // combinaison égale (même comboKey). Cf assignScriptCampaign (branche verbatim).
    replayVerbatim: v.optional(v.boolean()),
    accountId: v.optional(v.id("comptes")),
    dueDate: v.number(),
    // ─── Date de PUBLICATION planifiée (« poste-la ce jour-là ») ───────────────
    // DISTINCTE de dueDate (échéance de PRODUCTION = « la vidéo doit être prête »).
    // Les deux coexistent. Optionnelle → additif, 0 migration : les assignments
    // existants restent sans date de post. Stockée en ms (minuit local du jour
    // choisi) ; le statut calendrier (à l'heure/en retard/manqué/prévu, brique B)
    // se calcule en la comparant à la date de publication réelle. NE remplace PAS
    // le statut de production (deux notions séparées).
    postDate: v.optional(v.number()),
    // ─── PLAGE HORAIRE de publication — INTENTION D'HORLOGE MURALE ────────────
    // « Publie entre 21 h et 23 h » : le process repose sur des créneaux (promo le
    // soir, warmup le midi). Accompagne `postDate` (le JOUR) sans le modifier.
    //
    // ⚠️ Stockée en MINUTES DEPUIS MINUIT LOCAL, pas en timestamps, et c'est le
    // cœur du choix : une plage est une intention d'horloge murale, pas un
    // instant. `postDate` vaut minuit PARIS = 22:00 UTC la veille en été ; deux
    // timestamps rejoueraient le défaut de fuseau corrigé par #51/#52/#54 —
    // « 21 h-23 h » s'afficherait 19 h-21 h, et glisserait d'une heure au
    // changement d'heure d'octobre. Deux entiers ne peuvent pas dériver.
    //
    // 0 ≤ startMin < endMin ≤ 1440 (validé à l'écriture, cf lib/postWindow).
    // ABSENTE = aucune consigne d'heure : les 191 assignments d'avant ce champ
    // restent valides et s'affichent « À publier le JJ/MM », sans plage vide.
    // Le COOLDOWN (#55) ignore ce champ : il raisonne au JOUR, sur postDate.
    postWindow: v.optional(
      v.object({ startMin: v.number(), endMin: v.number() }),
    ),
    // ─── QUALIFICATION STRATÉGIQUE — ADMIN UNIQUEMENT ─────────────────────────
    // INTENTION posée à l'assignation, qui PRÉ-REMPLIT la publication à sa
    // matérialisation. La SOURCE DE VÉRITÉ de la paie reste
    // `publications.isWarmup` / `publications.remunere` — ces deux champs-ci ne
    // sont pas un second prédicat, ils sont l'amont du même :
    //   contentType "warmup" → publications.isWarmup = true  (fait ÉDITORIAL)
    //   contentType "promo"  → publications.isWarmup = false
    //   remunerated          → publications.remunere (fait FINANCIER),
    //                          via normalizeRemunere (cf convex/remunerate).
    // Deux champs SÉPARÉS, jamais un enum combiné : un promo peut être non
    // rémunéré et un warmup rémunéré (cas Kelly, cf schema publications).
    //
    // ⚠️ JAMAIS exposés à la créatrice ni au clippeur — c'est de la taxonomie
    // interne. Classés EXCLUS dans les deux allowlists, et les tests
    // d'exhaustivité échouent si quelqu'un les y remonte.
    // Optionnels → 0 migration, comportement inchangé quand absents.
    contentType: v.optional(
      v.union(v.literal("warmup"), v.literal("promo")),
    ),
    remunerated: v.optional(v.boolean()),
    // ─── Compte GÉRÉ PAR L'ADMIN — flag DÉNORMALISÉ (copié du compte cible) ────
    // Posé à la CRÉATION de l'assignment (assignFormat) en copiant
    // comptes.managedByAdmin de la/les cible(s). FIGÉ ensuite (snapshot, comme
    // rateSnapshot/creatorNameSnapshot) : retoucher le compte ne réécrit pas les
    // assignments déjà créés. Permet aux surfaces ACTIONNABLES créatrice de lire
    // le mode SANS jointure vers le compte. true → l'admin soumet/publie
    // (confirmPublicationAsAdmin) et l'assignment est créé DIRECT en to_publish ;
    // la créatrice ne le voit qu'en LECTURE (script + post + perfs). Optional →
    // 0 migration (absent/false = mission créatrice classique).
    managedByAdmin: v.optional(v.boolean()),
    // ─── PASSÉE « À PUBLIER » SANS VALIDATION (créatrice de confiance) ────────
    // Posé quand la mission entre en `to_publish` parce que sa créatrice porte
    // `creators.skipVideoReview` — à la création, ou à la bascule de la fiche.
    // La VALEUR est le statut d'où elle venait : retirer la confiance remet
    // chaque mission encore « à publier » exactement là où elle était (une
    // vidéo soumise retourne dans la file Validation). Conservé après la
    // publication : c'est la trace « personne n'a vu cette vidéo avant sa mise
    // en ligne ». Absent = mission passée par la Validation (ou compte géré).
    reviewSkippedFrom: v.optional(
      v.union(
        v.literal("todo"),
        v.literal("in_progress"),
        v.literal("video_submitted"),
        v.literal("video_rejected"),
      ),
    ),
    // Machine à états WORKFLOW MP4 (chantier vidéo-avant-publication) :
    //   todo → in_progress → video_submitted → [reject] video_rejected →
    //   (re-upload) video_submitted → [approve] to_publish → published → paid.
    // Le paiement + la matérialisation se déclenchent à `published` (pas à la
    // revue vidéo). Les littéraux LEGACY (submitted/validated/rejected) sont
    // conservés UNIQUEMENT pour que le déploiement valide les rows antérieures ;
    // migrateAssignmentStatuses les réécrit. Retrait = resserrage ultérieur.
    status: v.union(
      v.literal("todo"),
      v.literal("in_progress"),
      v.literal("video_submitted"),
      v.literal("video_rejected"),
      v.literal("to_publish"),
      v.literal("published"),
      v.literal("paid"),
      // ABANDON — terminal, l'assignation ne sera jamais publiée. Distinct de
      // video_rejected (vidéo refusée, mission toujours en cours). C'est le SEUL
      // statut qui libère le comboKey : contenu jamais vu, rien à protéger.
      v.literal("cancelled"),
      // LEGACY (migrés) :
      v.literal("submitted"),
      v.literal("validated"),
      v.literal("rejected"),
    ),
    // MP4 soumis (NON publié) : présent de video_submitted à published, PURGÉ du
    // storage à published. mimeType pour le <source type> de <VideoExample>.
    submittedVideoStorageId: v.optional(v.id("_storage")),
    submittedVideoMimeType: v.optional(v.string()),
    // ─── Cloudflare Stream — transcoding HEVC de la vidéo soumise ──────────────
    // La soumission Convex (submittedVideoStorageId, ci-dessus) reste la SOURCE
    // et le fallback (bouton télécharger #56). En plus, on copie la vidéo vers
    // Cloudflare Stream qui la TRANSCODE → un player lisible partout (.mov HEVC
    // iPhone inclus). UID Cloudflare + état du transcoding, posés HORS du chemin
    // critique (scheduler) par convex/cloudflareStream.ts. Optional → 0 migration
    // de schéma ; absent = pas de Stream (env Cloudflare manquant, copie échouée,
    // ou ancienne vidéo non migrée) → l'UI retombe sur le <video> Convex.
    submittedVideoStreamUid: v.optional(v.string()),
    submittedVideoStreamStatus: v.optional(
      v.union(
        v.literal("processing"),
        v.literal("ready"),
        v.literal("error"),
      ),
    ),
    // Feedback admin au REFUS d'une vidéo (visible créateur). Remplace le rôle de
    // l'ancien adminFeedback (migré).
    videoReviewFeedback: v.optional(v.string()),
    // ENTRÉE DANS LA FILE VALIDATION — posée quand la mission passe en
    // `video_submitted` (envoi, renvoi après refus, mission rétablie, confiance
    // retirée), retirée à la décision. Le départ du temps de réponse (cf
    // convex/reviewDelay) et « envoyée il y a » sur la carte. Absent sur les
    // vidéos entrées avant la mesure : leur heure d'envoi n'est connue nulle part.
    inReviewSince: v.optional(v.number()),
    // Anti-spam du rappel de deadline par email (cf convex/emails.ts) : posé au
    // 1er rappel ENVOYÉ, jamais réécrit → une mission ne génère qu'un rappel.
    // Optional : aucune migration, les assignments existants valent "jamais relancé".
    deadlineReminderSentAt: v.optional(v.number()),
    // Rappels du JOUR DE PUBLICATION (e-mail, cf convex/publishReminders.ts) :
    // le matin (9 h, heure de la créatrice) et à 20 h s'il manque un lien. Posés
    // au 1er envoi réussi, jamais réécrits → un rappel de chaque, par mission.
    publishDayReminderSentAt: v.optional(v.number()),
    publishEveningReminderSentAt: v.optional(v.number()),
    // Horodatage du REFUS vidéo (posé par reviewVideoReject). Sert à repérer les
    // refus qui STAGNENT (créateur qui n'a pas re-soumis depuis X jours) dans la
    // file « à traiter ». Optional : les refus antérieurs n'en ont pas et ne
    // remontent donc pas tant qu'ils ne sont pas re-refusés (dégradation assumée,
    // aucune migration).
    videoRejectedAt: v.optional(v.number()),
    // Anti-spam des relances MANUELLES admin (bouton « Relancer ») : 1 relance
    // par mission et par fenêtre de 24 h. Même approche que deadlineReminderSentAt.
    lastNudgeAt: v.optional(v.number()),
    // URL du post publié, fournie à l'étape `published` (= ancien submittedUrl,
    // migré). datePubli de la publication matérialisée = publishedAt.
    publishedUrl: v.optional(v.string()),
    publishedAt: v.optional(v.number()),
    // Traçabilité : QUI a saisi le lien de publication — "creator" (geste normal
    // depuis son espace) ou "admin" (secours, l'admin colle à sa place). ABSENT sur
    // tout l'historique d'avant ce champ → l'UI affiche « inconnu » (tiret), JAMAIS
    // "créatrice" par défaut (inventerait une info). Posé par confirmPublicationCore.
    publishedBy: v.optional(
      v.union(v.literal("creator"), v.literal("admin")),
    ),
    // submittedPlatform RÉUTILISÉ : plateforme du post publié (détectée à
    // publish). submittedUrl/submittedAt/adminFeedback = LEGACY (migrés).
    submittedUrl: v.optional(v.string()),
    submittedAt: v.optional(v.number()),
    submittedPlatform: v.optional(
      plateformeValidator,
    ),
    // Posé à `published` (matérialisation publication).
    publicationId: v.optional(v.id("publications")),
    // ─── Chantier C — CIBLES multi-plateformes (1 vidéo → N posts) ───────────
    // 1 à 5 cibles FIGÉES à la création : 1 compte par plateforme, choisi parmi
    // les comptes DISPONIBLES (warmup terminé) du créateur. Chaque cible reçoit
    // son URL + sa publication à la publication (confirmPublication, le même
    // jour pour toutes). Les champs legacy ci-dessus
    // (accountId/publishedUrl/publishedAt/submittedPlatform/publicationId) sont
    // CONSERVÉS le temps de la migration migrateAssignmentsToTargets (resserrage
    // ultérieur documenté). `targets` optional → 0 crash de déploiement.
    // accountId de cible optional UNIQUEMENT pour les rows legacy migrées ; la
    // création neuve le pose toujours.
    targets: v.optional(
      v.array(
        v.object({
          platform: plateformeValidator,
          accountId: v.optional(v.id("comptes")),
          publishedUrl: v.optional(v.string()),
          publishedAt: v.optional(v.number()),
          publicationId: v.optional(v.id("publications")),
        }),
      ),
    ),
    adminFeedback: v.optional(v.string()),
    // ─── Vidéos MODÈLES (liens) à reproduire ──────────────────────────────────
    // Liste de LIENS (pas de fichiers — l'hébergement d'assets est un autre
    // chantier) vers des vidéos existantes (TikTok/YouTube/Instagram) que le
    // créateur doit reproduire avec le script donné. Ajoutables/supprimables à
    // l'unité APRÈS l'assignation (addModelVideoToAssignment/removeModel…).
    // Array embarqué (pas de table dédiée) : petite liste bornée appartenant à
    // UN assignment, comme `targets` — patch unique, 0 jointure, exposée telle
    // quelle au créateur. `id` = clé stable (crypto.randomUUID) pour le retrait
    // à l'unité. La plateforme est dérivée de l'URL CÔTÉ UI (lib/inspiration-url)
    // → pas stockée. Optional → 0 migration.
    modelVideos: v.optional(
      v.array(
        v.object({
          id: v.string(),
          url: v.string(),
          title: v.optional(v.string()),
          note: v.optional(v.string()),
          addedAt: v.number(),
        }),
      ),
    ),
    // ─── Assets — N dossiers d'images/vidéos liés (à télécharger par le créateur)
    // assetFolderIds = lien MULTI (≠ modelVideos = liens vidéo à reproduire).
    // Modifiable/retirable (pas de verrou). Les fichiers vivent en Convex file
    // storage. Lecture DUAL : assetFolderIds prime ; sinon fallback sur le legacy
    // assetFolderId (single) tant que migrateAssetFolderToArray n'a pas tourné.
    assetFolderIds: v.optional(v.array(v.id("assetFolders"))),
    // LEGACY (single) — conservé optional le temps de la migration single→array
    // (deploy atomique : le schéma vit avant la migration data). Unset par
    // migrateAssetFolderToArray + setAssetFolders. Retrait = resserrage ultérieur.
    assetFolderId: v.optional(v.id("assetFolders")),
    // ─── Texte OVERLAY à incruster en haut de la vidéo (consigne visuelle) ─────
    // Une phrase OPTIONNELLE, saisie par l'admin AU NIVEAU DE L'ASSIGNMENT (peut
    // varier d'un créateur à l'autre pour un même script/format). Affichée au
    // créateur AU-DESSUS du hook comme « à incruster en haut de la vidéo » (pas un
    // texte à lire). S'applique à tous les mediaTypes. undefined/absent = aucun
    // overlay (comportement inchangé). 0 migration (optional).
    overlayText: v.optional(v.string()),
    // ─── INSTRUCTIONS libres de l'admin POUR la créatrice (par assignment) ─────
    // Consigne multi-ligne OPTIONNELLE, PROPRE À CETTE assignation (deux
    // créatrices sur le même script peuvent recevoir des instructions
    // différentes). DISTINCTE de overlayText (texte à incruster À L'ÉCRAN) et du
    // script (texte à publier) : ici c'est du « comment faire » — ex. « filme en
    // extérieur », « accent sur le hook les 2 premières secondes ». Affichée au
    // créateur dans son brief, encart distinct près du script/des vidéos modèles.
    // undefined/absent = aucun bloc (comme overlayText). 0 migration (optional).
    instructions: v.optional(v.string()),
    rateSnapshot: v.object({
      basePerPost: v.number(),
      viewBonusPer1k: v.optional(v.number()),
      bounties: v.optional(
        v.array(v.object({ thresholdViews: v.number(), amount: v.number() })),
      ),
    }),
    // ─── Pricing — barème FIGÉ à l'attribution (snapshot, jamais réécrit) ─────
    // Présent ⇔ l'assignment relève du NOUVEAU modèle de paie (fixe mensuel/vidéo
    // unique + CPM multi-plateforme + bonus seuil, cf lib/pricing-engine.ts).
    // Absent ⇔ legacy (rateSnapshot + lineItems base/bonus accruées à l'écriture).
    // Les deux populations sont DISJOINTES (Guard A/B/C) → 0 double paiement.
    // Optionnel → 0 migration. Modifier un pricing n'affecte QUE les futures
    // attributions ; supprimer/archiver un pricing ne casse pas les vidéos déjà
    // attribuées (elles ont leur snapshot).
    pricingSnapshot: v.optional(
      v.object({
        pricingId: v.id("pricings"),
        /**
         * Devise du barème, FIGÉE à l'attribution comme le reste. Absente sur
         * les snapshots d'avant ⇒ devise du projet (convex/payCurrency).
         */
        currency: v.optional(v.string()),
        montantFixe: v.number(),
        nbVideosCible: v.number(),
        tauxCPM: v.number(),
        /**
         * Seuil de vues conditionnant le fixe, FIGÉ comme le reste du barème.
         * Absent sur les snapshots d'avant ⇒ aucune condition, comportement
         * strictement inchangé.
         */
        seuilVuesFixe: v.optional(v.number()),
        /**
         * Minimum de vues par vidéo pour toucher le fixe, FIGÉ comme le reste.
         * Absent ⇒ aucun minimum, comportement strictement inchangé.
         */
        minVuesParVideo: v.optional(v.number()),
        seuilBonusVues: v.number(),
        montantBonus: v.number(),
      }),
    ),
    // ─── TARIF DU CLIP, figé à l'assignation ─────────────────────────────────
    // Montant fixe dû au clippeur pour CE clip, copié de `creators.clipRate` au
    // moment où le travail est commandé (convention du dépôt : rateSnapshot,
    // pricingSnapshot, assembledScript). Modifier le tarif d'un clippeur ne
    // réécrit aucun clip déjà commandé.
    //
    // ⚠️ STRICTEMENT DISJOINT de `pricingSnapshot` — une assignation porte l'un
    // OU l'autre, jamais les deux : c'est ce qui rend le double paiement
    // clip + CPM impossible par construction. `accrueBaseLineItem` no-ope quand
    // ce champ est présent (Guard D, symétrique de Guard C) et
    // `computeLivePricingBreakdown` ne ramasse que les porteurs de
    // `pricingSnapshot` — les trois modèles sont mutuellement exclusifs.
    clipRateSnapshot: v.optional(v.number()),
    // ─── DÉFI — cette vidéo a été produite DANS LE CADRE d'un défi ────────────
    // Marqueur posé à la création de l'assignation, jamais réécrit. C'est LUI
    // qui définit le périmètre du score (« uniquement les vidéos publiées dans
    // le cadre de ce défi ») : sans ce champ, il faudrait deviner par la date ou
    // par la campagne, et les deux seraient faux.
    //
    // ⚠️ TROIS CONSÉQUENCES, toutes voulues :
    //  1. Les lignes de défi n'occupent PAS la fenêtre de cooldown du projet
    //     (cf cooldownAnchorOf) : toutes les participantes reçoivent le MÊME
    //     script le même jour, c'est le principe. Sans cette exclusion, un défi
    //     stériliserait son combo pour toute la production normale.
    //  2. Elles sont créées avec `comboImposed: true` — une créatrice soumet
    //     autant de vidéos qu'elle veut sur le même script.
    //  3. Elles portent le pricing DÉDIÉ du défi (montantFixe 0) : groupe de
    //     paie séparé, le budget fixe des vidéos ordinaires est intouchable.
    challengeId: v.optional(v.id("challenges")),
    // Retirée du défi par l'admin : la vidéo reste PUBLIÉE, PAYÉE et TRACKÉE,
    // seul son apport au score disparaît. Distinct de `cancelled` (statut) et de
    // `isWarmup`/`remunere` (paie) : trois retraits de natures différentes, qu'on
    // ne fait jamais jouer l'un pour l'autre.
    challengeRemovedAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_project", ["projectId"])
    .index("by_creator", ["creatorId"])
    .index("by_format", ["formatId"])
    .index("by_project_status", ["projectId", "status"])
    // S2 — anti-coordination : (créateur, signature de combo).
    .index("by_creator_combo", ["creatorId", "comboKey"])
    // Les missions d'une campagne (Radar › Tes adaptations), sans lire tout le projet.
    .index("by_campaign", ["scriptCombo.campaignId"])
    // Défis — le score lit toutes les vidéos d'un défi, toutes créatrices.
    .index("by_challenge", ["challengeId"]),

  // ─── P7 — « Comment ça marche » (guide projet, éditable admin) ────────────
  // Un seul guide markdown par projet (le SYSTÈME, pas un format). Lu par les
  // créateurs (creatorQuery), édité par l'admin. Upsert (≤ 1 row/projet).
  // LEGACY : conservé comme FALLBACK du nouveau système de modules (guideModules)
  // tant qu'aucun module published n'existe — la page « Comment ça marche » n'est
  // jamais vide pendant la transition (cf convex/guideModules.ts).
  projectGuide: defineTable({
    projectId: v.id("projects"),
    content: v.string(),
    updatedAt: v.number(),
  }).index("by_project", ["projectId"]),

  // ─── « Comment ça marche » v2 — modules markdown par projet ───────────────
  // Base de connaissance / centre de formation : liste PLATE de modules par
  // projet (pas de hiérarchie). L'admin crée/édite/réordonne/supprime des
  // modules (markdown) ; le créateur lit les modules `published` rendus,
  // triés par `order`. Les `draft` ne sont JAMAIS visibles côté créateur.
  // Strictement scopé projet (un module ∈ un seul projet). Tri en mémoire par
  // (order, createdAt) — pas d'index composite (≤ qq dizaines de modules/projet).
  guideModules: defineTable({
    projectId: v.id("projects"),
    title: v.string(),
    contentMarkdown: v.string(),
    order: v.number(),
    status: v.union(v.literal("published"), v.literal("draft")),
    // Langue du module — UN JEU DE MODULES PAR LANGUE (cf
    // convex/guideModuleLocale.ts), pas de champs bilingues par module : le
    // guide est de la DONNÉE éditée par l'admin, un module ne peut pas être « à
    // moitié traduit ». La lecture sert le jeu de la langue du lecteur et se
    // replie sur le français, jamais l'inverse.
    //
    // `optional` + `v.string()` (pas une union de littéraux) : même parti pris
    // que `users.locale` / `creators.locale` — la liste des langues livrées vit
    // dans convex/locales.ts, la coupler au schéma obligerait une migration à
    // chaque langue ajoutée. Absente ⇒ français (état des modules antérieurs au
    // champ ; `migrations:setGuideModuleLocaleFr` les rend explicites).
    locale: v.optional(v.string()),
    // Marqueur de RÔLE d'un module, pour les rares cas où l'app doit en
    // désigner un précisément. Aujourd'hui un seul : "warmup", que le bouton
    // de l'écran comptes ouvre sans quitter le tracker.
    //
    // Un marqueur plutôt qu'une recherche par titre : le titre appartient à
    // l'admin, qui peut le renommer sans savoir qu'un écran en dépend.
    slot: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_project", ["projectId"]),

  // ─── Pricing — barèmes de rémunération réutilisables (scopés projet) ───────
  // Un pricing = un barème nommé attribuable à des vidéos (assignments). Modèle
  // à 3 composantes (cf lib/pricing-engine.ts) : FIXE mensuel (montantFixe pour
  // nbVideosCible vidéos uniques publiées, proratisé/plafonné), CPM (tauxCPM $
  // par 1000 vues, toutes plateformes sommées), BONUS (montantBonus au-delà de
  // seuilBonusVues, par vidéo). À l'attribution les valeurs sont FIGÉES sur
  // l'assignment (pricingSnapshot) → modifier/archiver un pricing n'affecte que
  // les futures attributions. deletePricing si non utilisé, sinon archivePricing.
  pricings: defineTable({
    projectId: v.id("projects"),
    name: v.string(),
    /**
     * DEVISE DU BARÈME — code ISO en minuscules ("usd", "eur"). Tous les
     * montants du barème (fixe, CPM, paliers cash, coût réel, bonus par vidéo)
     * sont exprimés dedans, et le plafond par vidéo (150) aussi.
     *
     * ABSENT ⇒ devise du projet (`projects.payCurrency`) : les barèmes d'avant
     * gardent exactement leur sens, 0 migration. Figée sur chaque vidéo par
     * `pricingSnapshot.currency`. Cf convex/payCurrency pour les règles.
     */
    currency: v.optional(v.string()),
    montantFixe: v.number(),
    nbVideosCible: v.number(), // >= 1 (imposé serveur, anti division par zéro)
    tauxCPM: v.number(), // par 1000 vues, dans la devise du barème
    /**
     * SEUIL DE VUES QUI CONDITIONNE LE FIXE — absent ou 0 = aucune condition.
     *
     * « 700 $ pour 60 vidéos, à condition de 100 000 vues cumulées sur le mois. »
     * Sous la barre, le fixe du mois vaut ZÉRO — le seuil est ABSOLU, jamais
     * pro-raté sur les vidéos livrées : un forfait qui s'adapte à la
     * sous-livraison n'est plus une condition.
     *
     * ⚠️ NE TOUCHE QUE LE FIXE. Le CPM et les paliers de bonus ne bougent pas :
     * ils paient la vue, pas le forfait.
     *
     * Optional ⇒ 0 migration, et les huit barèmes existants sont strictement
     * inchangés.
     */
    seuilVuesFixe: v.optional(v.number()),
    /**
     * MINIMUM DE VUES PAR VIDÉO pour toucher le fixe — absent = aucun.
     *
     * « Une vidéo doit faire au moins 200 vues pour être payée à son prix. »
     * Chaque vidéo est jugée seule, sur ses vues payables (celles du CPM). Sous
     * la barre, sa part fixe vaut 0 et elle ne prend pas de place dans le
     * forfait ; le CPM et les bonus ne bougent pas. Une vidéo non mesurée n'est
     * pas jugée. FIGÉ dans `pricingSnapshot` comme le reste du barème.
     * Optional ⇒ 0 migration, barèmes existants inchangés.
     */
    minVuesParVideo: v.optional(v.number()),
    // LEGACY (pricing v1, seuil de bonus UNIQUE par vidéo) — conservés en
    // lecture pour les pricings/snapshots existants ; `tiersOf()` les convertit
    // en 1 palier cash. 0 migration.
    seuilBonusVues: v.optional(v.number()),
    montantBonus: v.optional(v.number()),
    // Pricing v2 — PALIERS de bonus (0..N), évalués sur le CUMUL TOTAL À VIE des
    // vues du créateur (cf lib/pricing-engine.ts). Chaque palier récompense en
    // CASH (montant $, compté dans le total) ou en NATURE (libelle, ex.
    // "iPhone" — hors total $, suivi comme récompense due).
    bonusTiers: v.optional(
      v.array(
        v.object({
          seuilVues: v.number(),
          rewardType: v.union(v.literal("cash"), v.literal("nature")),
          montant: v.optional(v.number()),
          libelle: v.optional(v.string()),
          // NATURE uniquement — ce que l'objet nous COÛTE (prix d'achat négocié),
          // jamais son prix public. Fait entrer les récompenses en nature dans le
          // coût complet du moteur. Absent ⇒ la valeur s'affiche en tiret, jamais
          // à 0 (un 0 se lirait comme « gratuit »). JAMAIS montré à la créatrice.
          coutReel: v.optional(v.number()),
        }),
      ),
    ),
    // MODÈLE d'origine de l'échelle de paliers — TRAÇABILITÉ SEULE. Aucun calcul
    // ne le lit : les paliers qui font foi restent `bonusTiers` ci-dessus, sur le
    // pricing. Il sert à dire à l'écran « cette échelle vient du modèle M » et à
    // signaler qu'elle en a divergé depuis. Un modèle supprimé laisse un id
    // pendant : l'écran le traite alors comme « aucun modèle », jamais comme une
    // erreur. Optional ⇒ 0 migration.
    bonusTemplateId: v.optional(v.id("bonusTemplates")),
    // ─── BONUS PAR VIDÉO — grille de seuils sur les vues d'UNE vidéo ─────────
    // « 50 000 vues → 10 $, 100 000 → 20 $ » : chaque vidéo du barème est jugée
    // SEULE, sur ses propres vues (≠ bonusTiers, jugés sur le CUMUL à vie de la
    // créatrice). `cumulative` : les paliers franchis s'additionnent (true) ou
    // seul le plus haut atteint paie (false). CASH uniquement.
    //
    // ⚠️ LU EN DIRECT, comme bonusTiers — AUCUN snapshot sur l'assignation. La
    // poser sur un barème déjà utilisé vaut pour toutes ses vidéos dont le cycle
    // n'est pas encore payé ; les cycles payés relisent leurs lignes gelées
    // (kind `video_bonus`) et ne bougent pas. Assiette = vues rémunérées ET en
    // promo (bonusTierViews), HORS plafond 150 $/vidéo. Cf lib/pricing-engine
    // (evaluateVideoBonus) et sa réplique convex/pricing (A6).
    // Absent ⇒ aucun bonus par vidéo : les barèmes existants sont inchangés.
    videoBonus: v.optional(
      v.object({
        tiers: v.array(v.object({ seuilVues: v.number(), montant: v.number() })),
        cumulative: v.boolean(),
      }),
    ),
    // Provenance de la grille par vidéo — TRAÇABILITÉ SEULE, même contrat que
    // `bonusTemplateId` (aucun calcul ne le lit ; un modèle supprimé laisse un
    // id pendant, lu « aucun modèle »).
    videoBonusTemplateId: v.optional(v.id("bonusTemplates")),
    status: v.union(v.literal("active"), v.literal("archived")),
    createdAt: v.number(),
  }).index("by_project", ["projectId"]),

  // ─── Modèles d'échelle de bonus (bibliothèque, par projet) ─────────────────
  // POURQUOI. Les mêmes six paliers étaient recopiés à la main dans chaque
  // barème — d'où, en production, un sommet à 100 000 001 vues sur la grille FR
  // face à 100 000 000 sur l'US. Un modèle se saisit UNE fois et se pique dans
  // n'importe quel barème.
  //
  // ⚠️ AUCUN RÔLE À L'EXÉCUTION. Un modèle n'est jamais lu par le moteur de paie,
  // ni par effectiveBonusPricing, ni par syncBonusUnlocks : appliquer un modèle
  // RECOPIE ses paliers dans le barème, et c'est le barème qui paie. La clé
  // d'idempotence des unlocks reste (creatorId, pricingId, seuilVues) — elle ne
  // bouge pas. Conséquence assumée : modifier un modèle ne change RIEN tant qu'on
  // ne le réapplique pas, et la réapplication annonce d'abord combien de
  // créatrices elle touche. Supprimer un modèle ne doit jamais coûter un dollar.
  bonusTemplates: defineTable({
    projectId: v.id("projects"),
    name: v.string(),
    // TYPE de modèle, choisi à la création et jamais converti ensuite :
    //   "cumulative" — paliers sur le CUMUL à vie de la créatrice, recopiés dans
    //                  pricings.bonusTiers (le comportement historique) ;
    //   "per_video"  — seuils sur les vues d'UNE vidéo, recopiés dans
    //                  pricings.videoBonus (paliers CASH seulement).
    // ABSENT ⇒ "cumulative" : tous les modèles existants le sont, 0 migration.
    kind: v.optional(v.union(v.literal("cumulative"), v.literal("per_video"))),
    // "per_video" uniquement — les paliers franchis s'additionnent-ils ? Recopié
    // tel quel dans pricings.videoBonus.cumulative à l'application.
    cumulative: v.optional(v.boolean()),
    tiers: v.array(
      v.object({
        seuilVues: v.number(),
        rewardType: v.union(v.literal("cash"), v.literal("nature")),
        montant: v.optional(v.number()),
        libelle: v.optional(v.string()),
        coutReel: v.optional(v.number()),
      }),
    ),
    createdAt: v.number(),
  }).index("by_project", ["projectId"]),

  // ─── Pricing v2 — paliers de bonus DÉBLOQUÉS (cumul de vues créateur) ───────
  // 1 row = UN palier débloqué par UN créateur, IMMUABLE. La récompense est
  // FIGÉE au déblocage (rewardType/montant/libelle) → éditer la grille n'altère
  // pas les unlocks passés. `attributionPeriod` est figée à la sync (avec
  // rollover si la période d'origine est déjà payée → la récompense cash n'est
  // jamais perdue). Idempotence : (creatorId, pricingId, seuilVues) unique.
  bonusUnlocks: defineTable({
    projectId: v.id("projects"),
    creatorId: v.id("creators"),
    pricingId: v.id("pricings"),
    seuilVues: v.number(),
    rewardType: v.union(v.literal("cash"), v.literal("nature")),
    montant: v.optional(v.number()),
    libelle: v.optional(v.string()),
    // Devise du barème de la grille, FIGÉE au déblocage avec le montant et le
    // coût réel. Absente ⇒ devise du projet (convex/payCurrency).
    currency: v.optional(v.string()),
    // Coût réel FIGÉ au déblocage, comme le reste de la récompense : renégocier
    // le prix d'un iPhone ne doit pas réécrire ce qu'a coûté celui déjà dû.
    coutReel: v.optional(v.number()),
    unlockedAt: v.number(),
    cumulAtUnlock: v.number(),
    // "YYYY-MM" — période où la récompense cash compte (cf periodOf). Jamais une
    // période déjà payée (rollover sur la période ouverte courante).
    attributionPeriod: v.string(),
    // ─── Marqueur "célébration vue" (progression créateur) ────────────────────
    // UI SEULE : timestamp (ms) où la créatrice a vu l'overlay de célébration de
    // CE palier. N'entre dans AUCUN calcul $ (ni totalDue, ni breakdown) — seul
    // le portail progression le lit. undefined = pas encore vu → candidat à la
    // célébration (borné à CELEBRATION_MAX_AGE_MS pour ne pas rejouer l'historique
    // au 1er déploiement). Optional → 0 migration. Cf convex/progression.ts.
    celebrationSeenAt: v.optional(v.number()),
  })
    .index("by_creator", ["creatorId"])
    .index("by_project", ["projectId"])
    .index("by_creator_pricing_seuil", ["creatorId", "pricingId", "seuilVues"]),

  /**
   * CLASSEMENT DU CYCLE PRÉ-CALCULÉ — une row par projet, lue par le portail.
   *
   * `projectLeaderboard` était monté dans le LAYOUT du portail (RankUpWatcher) :
   * chaque page de chaque créatrice le recalculait en relisant tout le projet
   * (~2 MB), et toute écriture sur une assignation le relançait chez toutes les
   * créatrices connectées. Le 2026-09-15 : 2 432 exécutions, 45 % de la bande
   * passante base facturée. Ici on lit UNE row.
   *
   * Écrite par convex/leaderboardCache.ts, UNIQUEMENT quand le classement a
   * changé : une réécriture à l'identique relancerait chez toutes les
   * créatrices la query qu'on cherche justement à ne plus relancer.
   * `changedAt` = dernier changement, pas dernier calcul (même raison).
   */
  leaderboardCache: defineTable({
    projectId: v.id("projects"),
    rows: v.array(
      v.object({
        creatorId: v.id("creators"),
        name: v.string(),
        rank: v.number(),
        totalDue: v.number(),
        // Devise de `totalDue` (celle du cycle de la créatrice). Absente sur
        // les rows d'avant les barèmes en devise ⇒ devise du projet.
        currency: v.optional(v.union(v.string(), v.null())),
        // Taux de cette devise vers celle du projet (écart au classement).
        rate: v.optional(v.number()),
        cycleStart: v.number(),
        cycleEnd: v.number(),
      }),
    ),
    changedAt: v.number(),
  }).index("by_project", ["projectId"]),

  /**
   * ACCUEIL ADMIN PRÉ-CALCULÉ — une row par (projet, vue).
   *
   * `decisions` et `dueTotal` sont montées sur l'accueil admin et relisaient
   * tout le projet à chaque écriture de la journée (689 et 504 MB le
   * 2026-09-19). Écrite par convex/dashboardCache.ts, UNIQUEMENT quand le
   * résultat change. JSON plutôt qu'une forme figée dans le schéma : ce sont
   * des agrégats d'affichage, pas des entités (même choix que `posthogCache`).
   */
  dashboardCache: defineTable({
    projectId: v.id("projects"),
    // Les deux lots de la carte Rentabilité (cf convex/dashboardCache
    // `PROFIT_COSTS_LOTS`) : une row par lot, comme la carte fait une query par lot.
    key: v.union(
      v.literal("decisions"),
      v.literal("dueTotal"),
      v.literal("profitCosts:0/2"),
      v.literal("profitCosts:1/2"),
    ),
    json: v.string(),
    changedAt: v.number(),
  }).index("by_project_key", ["projectId", "key"]),

  // ─── Lignes de l'écran Paiements PRÉ-CALCULÉES (cf convex/dashboardCache) ──
  // `listPayments` déroulait tous les cycles de toutes les créatrices (5,6 Mo
  // sur Snytch le 2026-11-20) à chaque écriture d'une publication ou d'une
  // assignation tant que l'écran était ouvert. Le tableau JSON trié est coupé
  // en parts (une row ≤ 1 Mo) ; `of` = nombre de parts du même passage, écrites
  // ensemble par une seule mutation.
  paymentRowsCache: defineTable({
    projectId: v.id("projects"),
    part: v.number(),
    of: v.number(),
    json: v.string(),
    changedAt: v.number(),
  }).index("by_project_part", ["projectId", "part"]),

  // Compteur d'INVALIDATIONS de la paie d'un projet : chaque mutation d'argent
  // l'avance. Un recalcul lu AVANT une invalidation ne range rien après elle —
  // sinon il réécrirait un montant que le paiement vient de rendre faux.
  payCacheEpochs: defineTable({
    projectId: v.id("projects"),
    epoch: v.number(),
  }).index("by_project", ["projectId"]),

  // ─── P8 — Paiements (accrual par période) ─────────────────────────────────
  // 1 row = la rémunération d'UN créateur pour UNE période "YYYY-MM". Alimentée
  // par la validation admin (lineItem "base" figé sur rateSnapshot.basePerPost)
  // et par le calcul de bonus de vues (lineItem "bonus", 1 max/assignment,
  // recalcul = remplacement). totalDue = somme des lineItems (recalculée à
  // chaque écriture). Table neuve → 0 migration. La vue paiements complète +
  // le portail gains créateur sont P9 (hors scope ici).
  payments: defineTable({
    projectId: v.id("projects"),
    creatorId: v.id("creators"),
    // Approche C — nom du créateur FIGÉ au moment de la suppression du créateur
    // (deleteCreator). Le paiement est CONSERVÉ (historique financier) ; ce
    // snapshot rend la liste paiements/CSV lisible quand la fiche n'existe plus.
    // undefined tant que le créateur existe (on lit son nom vivant).
    creatorNameSnapshot: v.optional(v.string()),
    // Période d'accrual, "YYYY-MM" (UTC, cf periodOf dans convex/payments.ts).
    period: v.string(),
    lineItems: v.array(paymentLineItem),
    totalDue: v.number(),
    /**
     * DEVISE de la row — celle de la créatrice au moment du gel. Toutes ses
     * lignes, son total et ses acomptes sont dedans. Absente sur les rows
     * d'avant ⇒ devise du projet, qui était alors la seule (convex/payCurrency).
     */
    currency: v.optional(v.string()),
    status: v.union(
      v.literal("accruing"),
      v.literal("scheduled"),
      v.literal("paid"),
    ),
    scheduledDate: v.optional(v.number()),
    paidAt: v.optional(v.number()),
    // ─── ACOMPTES — versements PARTIELS sur un cycle encore ouvert ────────────
    // « Je vire 100 $ maintenant, le reste plus tard. » Chaque versement est une
    // ligne : le cumul se déduit, l'historique reste lisible (« acompte 10 $ le
    // 04/10 »), et deux acomptes du même jour ne se confondent pas.
    //
    // ⚠️ Un acompte NE FIGE RIEN : le cycle reste `accruing`, son montant
    // continue de suivre les vues, et le reste dû est TOUJOURS recalculé
    // (« dû du jour − déjà versé »). C'est l'arbitrage produit : un reste ferme
    // exigerait de geler le cycle au premier versement, ce qui reviendrait à
    // payer d'avance des vues pas encore faites.
    advances: v.optional(
      v.array(
        v.object({
          amount: v.number(),
          at: v.number(),
          actorUserId: v.optional(v.id("users")),
          note: v.optional(v.string()),
        }),
      ),
    ),
    // ─── REÇU D'ANNULATION — l'état exact d'AVANT le paiement ────────────────
    // Posé par le marquage payé, CONSOMMÉ par l'annulation. Sa présence est ce
    // qui autorise l'annulation : une fois consommé, le bouton n'existe plus.
    // C'est aussi ce qui rend l'annulation FIDÈLE — le paiement ne se contente
    // pas d'ajouter des lignes, il en DÉPLACE depuis les rows d'autres périodes
    // (lineItems legacy du cycle) ; sans savoir d'où elles venaient, une
    // annulation les laisserait orphelines et le total de l'autre période
    // resterait faux.
    undo: v.optional(
      v.object({
        previousStatus: v.union(v.literal("accruing"), v.literal("scheduled")),
        previousLineItems: v.array(paymentLineItem),
        previousTotalDue: v.number(),
        /** Lignes RETIRÉES d'autres rows au paiement, à leur rendre. */
        movedFrom: v.array(
          v.object({
            paymentId: v.id("payments"),
            lineItems: v.array(paymentLineItem),
          }),
        ),
        paidAt: v.number(),
        paidTotal: v.number(),
      }),
    ),
    /** Quand l'annulation a été utilisée (elle ne l'est qu'une fois). */
    revertedAt: v.optional(v.number()),
    // ─── DÛ EFFACÉ — le cycle ne sera pas payé, et rien n'est marqué payé ─────
    // Arbitrage du fondateur (25/11/2026, une créatrice qui a manqué à son
    // contrat) : effacer cycle par cycle, motif obligatoire, rétablir à tout
    // moment, rentabilité inchangée, aucun e-mail. Présent = le cycle de cette
    // période vaut 0 et sort de « À payer ». Le statut reste `accruing` (rien
    // n'a été versé) : ce champ seul fait foi (cf `cyclePaymentsForCreator`).
    // « Rétablir » le retire, et le cycle se recalcule alors en direct.
    cancellation: v.optional(
      v.object({
        at: v.number(),
        by: v.optional(v.id("users")),
        reason: v.string(),
        /** Ce que valait le cycle à l'effacement (dû du jour, acomptes non déduits). */
        amount: v.number(),
        /** Ce qui restait à verser à l'effacement (acomptes déduits) : l'argent non versé. */
        remaining: v.number(),
        currency: v.optional(v.string()),
        /** Le détail de ce qui a été effacé (fixe, CPM, paliers…), relu tel quel ensuite. */
        lineItems: v.array(paymentLineItem),
      }),
    ),
    /** Journal des effacements et des rétablissements du cycle, du plus ancien au plus récent. */
    cancellationLog: v.optional(
      v.array(
        v.object({
          kind: v.union(v.literal("cancel"), v.literal("restore")),
          at: v.number(),
          by: v.optional(v.id("users")),
          reason: v.optional(v.string()),
          amount: v.optional(v.number()),
        }),
      ),
    ),
    createdAt: v.number(),
  })
    .index("by_project_period", ["projectId", "period"])
    .index("by_creator", ["creatorId"]),

  // ─── VERSEMENTS À UN MANAGER (rémunération au CPM, convex/managerCpm.ts) ────
  // 1 row = UN versement fait à UN manager pour UN mois de publication. Le dû,
  // lui, n'est JAMAIS stocké : il se recalcule (vues × CPM en direct). Le reste
  // à payer = dû du jour − Σ versements actifs du mois. Même doctrine que les
  // acomptes créatrices (`payments.advances`) : un versement ne fige rien — si
  // les vues du mois montent encore, un complément réapparaît en « reste ».
  //
  // Jamais de delete : une annulation pose `cancelledAt` et sort le versement
  // des sommes, la ligne reste lisible. Table neuve → 0 migration.
  managerPayouts: defineTable({
    projectId: v.id("projects"),
    /** Le manager payé — l'utilisateur, stable même si son membership change. */
    managerUserId: v.id("users"),
    /** Mois de publication "YYYY-MM" (UTC), cf managerPayPeriodOf. */
    period: v.string(),
    /** Montant versé, au centime, en devise de paie du projet. */
    amount: v.number(),
    /** Devise de paie au moment du versement (`projects.payCurrency`). */
    currency: v.optional(v.string()),
    /** Photo du dû par créatrice au moment du versement — TRAÇABILITÉ seule. */
    lines: v.array(
      v.object({
        creatorId: v.id("creators"),
        payableViews: v.number(),
        due: v.number(),
      }),
    ),
    paidAt: v.number(),
    actorUserId: v.id("users"),
    cancelledAt: v.optional(v.number()),
    cancelledBy: v.optional(v.id("users")),
  }).index("by_project_manager", ["projectId", "managerUserId"]),

  // ─── Revenu Whop importé (rentabilité P2) — 1 row = 1 paiement Whop ─────────
  // Alimentée par le cron horaire (convex/whopSync) qui interroge l'API Whop du
  // compte rattaché au projet (projects.whop). DÉDUPLIQUÉE par whopId (idempotent :
  // re-synchroniser MET À JOUR statut/montants — ex. paid→refunded — sans jamais
  // créer de doublon). Rattachée au bon projet via le mapping (jamais de mélange).
  // Le NET (montant qui arrive réellement sur le solde après frais Whop) est le
  // champ de PILOTAGE ; brut + frais conservés pour la transparence. Un
  // remboursement (statut "refunded" et/ou refundedAmount > 0) FAIT BAISSER le net
  // effectif ; un paiement échoué/pending ne compte pas (cf lib/whop-revenue).
  whopPayments: defineTable({
    projectId: v.id("projects"),
    // ID Whop du paiement — clé de DÉDUP (unique côté Whop).
    whopId: v.string(),
    // Statut NORMALISÉ (cf lib/whop-revenue.normalizeWhopStatus) ; rawStatus garde
    // la valeur brute de l'API pour l'audit/debug.
    status: v.union(
      v.literal("paid"),
      v.literal("refunded"),
      v.literal("failed"),
      v.literal("pending"),
      v.literal("disputed"),
      v.literal("other"),
    ),
    rawStatus: v.string(),
    currency: v.string(),
    // Montants dans l'unité de la devise (nombre décimal, ex. USD). grossAmount =
    // brut encaissé ; feeAmount = frais Whop ; netAmount = net réellement settlé
    // (brut − frais) ; refundedAmount = montant remboursé (0 si aucun) → diminue
    // le net EFFECTIF (netContribution). Le net est le chiffre de pilotage.
    grossAmount: v.number(),
    feeAmount: v.number(),
    netAmount: v.number(),
    refundedAmount: v.number(),
    // TVA (taxe de vente) prélevée par Whop, marchand de référence, et reversée
    // à l'État — comprise dans grossAmount quand le prix est TTC. Elle sépare la
    // TVA des frais Whop : brut − TVA − net = frais. Absente = aucune taxe (ou
    // compte ancien qui ne la fournit pas). Optional → 0 migration : la synchro
    // horaire la pose sur les paiements existants au passage suivant.
    taxAmount: v.optional(v.number()),
    // Date du paiement (ms epoch) — quand l'argent est entré (ou a été tenté).
    paidAt: v.number(),
    // Produit/plan + membership Whop (rattachement fin + affichage) si l'API les
    // fournit. planId sert AUSSI au filtrage anti-mélange (projects.whop.planIds).
    planId: v.optional(v.string()),
    membershipId: v.optional(v.string()),
    // MOTIF de facturation Whop : `subscription_create` = premier paiement d'un
    // abonnement (client NOUVEAU), `subscription_cycle` = échéance suivante
    // (RENOUVELLEMENT). C'est le SEUL champ qui sépare acquisition et rétention
    // dans le revenu : sans lui, une journée entièrement faite de
    // renouvellements affiche « 0 client payant » sans rien pour l'expliquer.
    // Valeur BRUTE (pas un booléen) : une valeur future inconnue reste lisible.
    // Optionnel : absent des rows importées avant sa capture.
    billingReason: v.optional(v.string()),
    // CAUSE de l'échec (`failure_message` Whop) : « fonds insuffisants », « carte
    // expirée »… Un renouvellement raté pour fonds insuffisants se relance ; un
    // désabonnement, non. Sans la cause, les deux se lisent pareil.
    failureMessage: v.optional(v.string()),
    // Whop RELANCERA-T-IL ce paiement ? Sépare une échéance ENCORE EN JEU
    // (retryable) d'un échec DÉFINITIF (relances épuisées) — c'est ce qui permet
    // au taux de renouvellement de trancher au lieu de tout ranger « en attente ».
    retryable: v.optional(v.boolean()),
    // Pseudo Whop du client (username) — pour identifier un litige à traiter.
    // Optionnel : peuplé à partir de la re-synchro (rows anciennes = absent).
    /**
     * PAYS DE FACTURATION, valeur BRUTE de `billing_address.country` (API Whop).
     * Whop est marchand de référence et collecte l'adresse pour la TVA. Format
     * NON documenté côté API (`string | null`, sans exemple) : on stocke tel
     * quel, sans normaliser — un code ISO et un nom complet doivent rester
     * distinguables. Porté par le PAIEMENT, jamais par le client : ni `user`, ni
     * `member`, ni `membership` n'exposent de pays.
     *
     * ⚠️ Pays de FACTURATION — à ne JAMAIS mélanger avec le pays de CONNEXION
     * de PostHog (`$geoip_country_name`) : deux notions, deux populations.
     * Absent = adresse non fournie par Whop pour ce paiement.
     */
    billingCountry: v.optional(v.string()),
    memberName: v.optional(v.string()),
    // LITIGE (chargeback) EN COURS : échéance de réponse (needs_response_by, ms) et
    // motif. Le délai restant est URGENT (frais de litige > abonnement). Optionnels :
    // présents seulement sur un paiement en litige, dès que la synchro les a lus.
    disputeDueAt: v.optional(v.number()),
    disputeReason: v.optional(v.string()),
    importedAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_project", ["projectId"])
    .index("by_whopId", ["whopId"])
    .index("by_project_paidAt", ["projectId", "paidAt"]),

  // Libellés des offres Whop (cache d'un appel /plans). L'ID `plan_22OfkN5xAE13m`
  // ne dit rien ; « Hebdo 3 cibles » oui. Récupéré au cron whopSync, tolérant à
  // l'échec (on garde le prix, dérivé des paiements, si l'appel échoue). Champs
  // optionnels : l'API Whop ne fournit pas toujours un nom.
  whopPlans: defineTable({
    projectId: v.id("projects"),
    // ID Whop du plan (clé de jointure avec whopPayments.planId).
    planId: v.string(),
    // Libellé lisible fourni par Whop (title/name/internal_notes) si présent.
    name: v.optional(v.string()),
    // Prix et cadence si l'API les fournit (jamais fabriqués).
    price: v.optional(v.number()),
    currency: v.optional(v.string()),
    interval: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index("by_project", ["projectId"])
    .index("by_project_planId", ["projectId", "planId"]),

  /**
   * DERNIER PASSAGE D'UNE SYNCHRO — une row par (projet, source).
   *
   * La synchro Whop n'écrit plus que les lignes qui changent (chaque réécriture
   * à l'identique relançait les écrans analytics ouverts, 20 fois par heure).
   * Sa fraîcheur ne peut donc plus se lire sur `max(updatedAt)` des paiements :
   * ce max ne bouge pas quand rien de neuf n'arrive. Ce marqueur date le
   * passage lui-même. Lu via `lastWhopSyncMs` (convex/changedFields.ts).
   */
  syncMarkers: defineTable({
    projectId: v.id("projects"),
    source: v.literal("whop"),
    lastSyncAt: v.number(),
  }).index("by_project_source", ["projectId", "source"]),

  // État des ABONNEMENTS Whop (memberships) — source qui FAIT FOI pour le churn.
  // whopPayments dit qui a payé ; whopMemberships dit qui a encore accès, qui a
  // résilié (annulé mais accès valide) et qui a expiré (accès perdu = vrai churn).
  // Alimenté par le cron whopSync (fetchWhopMemberships), dédup par whopMembershipId.
  whopMemberships: defineTable({
    projectId: v.id("projects"),
    whopMembershipId: v.string(),
    // ID de l'UTILISATEUR Whop — une personne peut avoir PLUSIEURS memberships
    // (contrôle de cohérence « N abonnements pour M personnes »).
    whopUserId: v.optional(v.string()),
    planId: v.optional(v.string()),
    // Statut brut Whop (active/canceled/expired/trialing/past_due…) — normalisé au calcul.
    status: v.string(),
    // L'utilisateur a-t-il ENCORE accès (résilié ≠ expiré tant que valid = true).
    valid: v.optional(v.boolean()),
    // Début de l'abonnement (ms). canceledAt = annulation (ms) si résilié.
    createdAt: v.number(),
    canceledAt: v.optional(v.number()),
    // Fin d'accès / de la période courante (ms) — passée = expiré si non renouvelé.
    accessEndsAt: v.optional(v.number()),
    // ─── Test A/B : la metadata Whop RATTACHE le revenu à un bras ────────────
    // Posée par l'app au checkout, donc avant tout dénouement de paiement — un
    // litige ultérieur ne la modifie pas. ⚠️ L'app emploie le camelCase ici
    // (`abVariant`) et le snake_case côté PostHog (`experiment_variant`) :
    // chercher l'un dans l'autre ne rend rien. Cf convex/whopApi.
    abVariant: v.optional(v.string()),
    abExperiment: v.optional(v.string()),
    // Bras FORCÉ en QA : à écarter du revenu comme il l'est déjà des events.
    abForced: v.optional(v.boolean()),
    // Personne PostHog — voie de REPLI si abVariant manque sur un abonnement.
    distinctId: v.optional(v.string()),
    // REF d'attribution créatrice (metadata.ref, posée par le site au checkout
    // — même canal que abVariant). Absente sur les memberships nés avant la
    // pose de la ref ; le sync horaire PATCHE tous les champs, donc elle se
    // backfille seule au run suivant.
    ref: v.optional(v.string()),
    importedAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_project", ["projectId"])
    .index("by_whopMembershipId", ["whopMembershipId"]),

  // ─── COMPTA (onglet Compta) — grand livre Whop + charges ──────────────────
  // Cf convex/compta.ts (import, lectures, écritures) et convex/comptaMath.ts
  // (classement des lignes, conversions, seuils).

  /**
   * UNE LIGNE DU GRAND LIVRE WHOP (GET /financial_activity) — chaque mouvement
   * d'argent du compte : encaissement, frais, remboursement, litige, retrait…
   * Importée telle quelle, DÉDUPLIQUÉE par `whopId` : une ligne de grand livre
   * ne change pas après écriture (une correction est une NOUVELLE ligne,
   * `…_reversal`), l'import n'écrit donc que les lignes absentes.
   *
   * Aucune donnée personnelle du client (nom, e-mail) n'est conservée.
   *
   * `parts` : VENTILATION d'un RETRAIT (`withdrawal`) par l'équipe — à quoi a
   * servi chaque part. Une part « Charges de l'activité » peut être comptée en
   * charge : elle crée alors une `comptaCharges` liée (`transferLineId`).
   * `usage` / `note` : l'annotation d'avant la ventilation (tout le virement),
   * lue comme une part unique. Rien de tout ça n'est réécrit par l'import (qui
   * n'écrit que des lignes absentes).
   */
  whopLedgerLines: defineTable({
    projectId: v.id("projects"),
    whopId: v.string(),
    lineType: v.string(),
    /** Signé, en unités pleines de `currency` (9.99, pas 999000000). */
    amount: v.number(),
    currency: v.string(),
    postedAt: v.number(),
    paymentId: v.optional(v.string()),
    label: v.optional(v.string()),
    sourceId: v.optional(v.string()),
    destination: v.optional(v.string()),
    sourceStatus: v.optional(v.string()),
    usage: v.optional(v.string()),
    note: v.optional(v.string()),
    parts: v.optional(
      v.array(
        v.object({
          id: v.string(),
          amount: v.number(),
          usage: v.string(),
          note: v.optional(v.string()),
          countedAs: v.optional(v.string()),
          /** Part « Rémunération » : l'associé qui l'a reçue (`comptaState.partners[].id`). */
          partnerId: v.optional(v.string()),
        }),
      ),
    ),
    annotatedAt: v.optional(v.number()),
    annotatedBy: v.optional(v.id("users")),
    importedAt: v.number(),
  })
    .index("by_project_whop", ["projectId", "whopId"])
    .index("by_project_posted", ["projectId", "postedAt"])
    .index("by_project_type_posted", ["projectId", "lineType", "postedAt"]),

  /**
   * AGRÉGAT MENSUEL de la compta, un document par (projet, mois de Paris).
   *
   * `days` : le grand livre du mois réduit en cases jour × type × devise
   * (montants en devise d'origine). Reconstruit depuis `whopLedgerLines` après
   * chaque import qui touche le mois. Il existe parce qu'une année de lignes
   * (≈ 36 000 pour Snytch) dépasse ce qu'une query peut lire : l'écran lit
   * douze documents, pas trente-six mille. Le classement (règles) et la
   * conversion (taux) s'appliquent À LA LECTURE : changer une règle ou un taux
   * ne demande aucune reconstruction.
   *
   * `scan` : coût des scans du mois (PostHog `cost_usd`, en dollars). `frozen`
   * une fois le mois clos depuis deux jours : il n'est plus recalculé.
   */
  comptaMonths: defineTable({
    projectId: v.id("projects"),
    month: v.string(),
    days: v.array(
      v.object({
        day: v.string(),
        lineType: v.string(),
        currency: v.string(),
        amount: v.number(),
        count: v.number(),
      }),
    ),
    ledgerRebuiltAt: v.optional(v.number()),
    scan: v.optional(
      v.object({
        lightUsd: v.number(),
        fullUsd: v.number(),
        otherUsd: v.number(),
        runs: v.number(),
        withCost: v.number(),
        computedAt: v.number(),
        frozen: v.boolean(),
      }),
    ),
  }).index("by_project_month", ["projectId", "month"]),

  /**
   * ÉTAT DE LA COMPTA d'un projet (un document) : dernier import du grand livre,
   * erreur éventuelle, devise de référence, RÈGLES de classement choisies depuis
   * la page, et journal des exports (pour prévenir qu'une règle changerait un
   * mois déjà envoyé au comptable).
   */
  comptaState: defineTable({
    projectId: v.id("projects"),
    lastSyncAt: v.optional(v.number()),
    /** Dernière date d'écriture vue — l'import suivant repart 3 jours avant. */
    lastPostedAt: v.optional(v.number()),
    lastError: v.optional(v.string()),
    /** L'historique complet a-t-il été lu au moins une fois sans coupure ? */
    historyComplete: v.optional(v.boolean()),
    /** Devise de référence (la seule rencontrée sans taux), cf comptaMath. */
    referenceCurrency: v.optional(v.string()),
    scanError: v.optional(v.string()),
    rules: v.array(
      v.object({
        lineType: v.string(),
        bucket: v.string(),
        at: v.number(),
        by: v.id("users"),
      }),
    ),
    exports: v.array(
      v.object({
        month: v.string(),
        kind: v.string(),
        at: v.number(),
        by: v.id("users"),
      }),
    ),
    /**
     * ASSOCIÉS et leurs parts (en %, 100 au total) : ce qu'il manque à chacun
     * par rapport à sa part se calcule sur les parts « Rémunération » des
     * virements qui leur sont attribuées (cf comptaMath.partnersView).
     */
    partners: v.optional(v.array(v.object({ id: v.string(), name: v.string(), share: v.number() }))),
  }).index("by_project", ["projectId"]),

  /**
   * AUTRES CHARGES saisies à la main (hébergement, outils, abonnements).
   * Montant TTC dans la devise de la facture, converti au taux du projet à la
   * lecture.
   *
   * RÉCURRENCE : `seriesId` relie une charge à ses recopies (absent sur la
   * première, qui fait office d'identifiant de série). Les mois suivants sont
   * PRÉVUS par le calcul (comptaMath.plannedOccurrences), jamais écrits tout
   * seuls : on les confirme, ou on arrête la série en décochant « chaque mois »
   * sur sa dernière charge.
   */
  comptaCharges: defineTable({
    projectId: v.id("projects"),
    /** Jour de la facture, "YYYY-MM-DD". */
    day: v.string(),
    month: v.string(),
    label: v.string(),
    category: v.string(),
    amount: v.number(),
    currency: v.string(),
    recurring: v.boolean(),
    seriesId: v.optional(v.id("comptaCharges")),
    /**
     * Charge née de la VENTILATION d'un virement (part « comptée en charge ») :
     * elle se modifie depuis le virement, jamais directement.
     */
    transferLineId: v.optional(v.id("whopLedgerLines")),
    transferPartId: v.optional(v.string()),
    createdAt: v.number(),
    createdBy: v.id("users"),
    updatedAt: v.optional(v.number()),
  })
    .index("by_project_month", ["projectId", "month"])
    .index("by_project_recurring", ["projectId", "recurring"])
    .index("by_project_transfer", ["projectId", "transferLineId"]),

  /**
   * TRÉSORERIE — les comptes où l'argent sorti de Whop arrive (banque, Revolut,
   * wallet). Jarvia ne lit aucune banque : on RELÈVE un solde de temps en temps
   * (comptaAccountReadings), et les virements Whop vers les `destinations` du
   * compte, arrivés APRÈS le dernier relevé, s'y ajoutent jusqu'au suivant.
   */
  comptaAccounts: defineTable({
    projectId: v.id("projects"),
    name: v.string(),
    currency: v.string(),
    /** Libellés de destination Whop (`whopLedgerLines.destination`) qui arrivent ici. */
    destinations: v.array(v.string()),
    createdAt: v.number(),
  }).index("by_project", ["projectId"]),

  /** Un solde relevé : ce que la banque affichait ce jour-là (devise du compte). */
  comptaAccountReadings: defineTable({
    projectId: v.id("projects"),
    accountId: v.id("comptaAccounts"),
    /** Jour du relevé, "YYYY-MM-DD" (Paris). */
    day: v.string(),
    amount: v.number(),
    createdAt: v.number(),
    createdBy: v.id("users"),
  })
    .index("by_project", ["projectId"])
    .index("by_account_day", ["accountId", "day"]),

  /**
   * Argent MIS DE CÔTÉ utilisé (impôts, URSSAF payés) : il sort du « mis de
   * côté », qui est le cumul des parts « Mise de côté » des virements moins
   * ces paiements. Montant dans la devise de référence de la compta.
   */
  comptaProvisionUses: defineTable({
    projectId: v.id("projects"),
    day: v.string(),
    amount: v.number(),
    currency: v.string(),
    note: v.optional(v.string()),
    createdAt: v.number(),
    createdBy: v.id("users"),
  }).index("by_project", ["projectId"]),

  /**
   * MARCHÉS COMPOSÉS — « Serbie + Croatie » lus comme un seul marché.
   *
   * Un regroupement de PILOTAGE, pas une donnée de facturation : il ne change
   * rien à ce qui est encaissé ni à ce qui est payé, seulement à la maille de
   * lecture de l'onglet Pays. Il vit donc en base et non dans un stockage local,
   * parce que l'équipe doit lire les mêmes marchés que la personne qui les a
   * composés.
   *
   * ⚠️ UN PAYS N'APPARTIENT QU'À UN SEUL MARCHÉ. La règle est tenue par
   * `lib/market-groups` ET par la mutation : sans elle, un pays compté dans deux
   * marchés doublerait son coût, et la ligne « tous marchés » cesserait d'être
   * un total. Aucun index ne peut l'exprimer (c'est une contrainte entre
   * lignes) : elle est vérifiée à l'écriture, sur les marchés du projet.
   */
  marketGroups: defineTable({
    projectId: v.id("projects"),
    name: v.string(),
    /** Codes pays, tels que le revenu et le coût les portent. */
    countries: v.array(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_project", ["projectId"]),

  // Journal des CHANGEMENTS D'OFFRE — horodaté, saisi par l'admin. Sans lui, deux
  // cohortes ne sont pas comparables (un prix change, le plan gratuit apparaît, un
  // webhook tombe…). Alimenté via analyticsHub.addOfferChange.
  offerChanges: defineTable({
    projectId: v.id("projects"),
    // Horodatage du changement (ms epoch).
    at: v.number(),
    title: v.string(),
    detail: v.optional(v.string()),
    createdAt: v.number(),
  }).index("by_project", ["projectId"]),

  // ─── Cache des agrégats PostHog (hub Analytics) ────────────────────────────
  // L'API PostHog est LENTE et limitée en débit → elle n'est JAMAIS appelée dans
  // le chemin de rendu. Le cron horaire (posthogSync.runHourlySync) écrit ici un
  // agrégat par `key` ; les queries admin lisent UNIQUEMENT ce cache. `json` =
  // payload sérialisé : les formes sont hétérogènes d'une key à l'autre, un
  // validator par métrique figerait le schéma à chaque nouvelle carte.
  // `error` porte le DERNIER échec pour cette key SANS effacer la dernière
  // valeur connue → l'UI peut servir la donnée périmée en l'horodatant.
  posthogCache: defineTable({
    projectId: v.id("projects"),
    // Identifiant de l'agrégat (cf POSTHOG_CACHE_KEYS dans convex/posthogSync).
    key: v.string(),
    json: v.string(),
    computedAt: v.number(),
    error: v.optional(v.string()),
  }).index("by_project_key", ["projectId", "key"]),

  /**
   * Cache des agrégats PostHog RECALCULÉS SUR UNE PLAGE LIBRE (sélecteur de
   * période du hub). Table DISTINCTE de `posthogCache`, et c'est délibéré : le
   * hub lit `posthogCache` avec un `.collect()` de TOUTES ses lignes du projet
   * (34 lignes, ~1 Mo aujourd'hui). Y ranger une entrée par période consultée
   * ferait grossir cette lecture-là à chaque plage choisie — on aurait accéléré
   * un écran en ralentissant les autres.
   *
   * POURQUOI CE CACHE EXISTE. `getWindowedAnalytics` lance QUINZE requêtes HogQL
   * en direct. Mesuré en production le 2026-09-08 : p95 38,6 s, pointe 44,4 s,
   * et HUIT échecs sur `rate_limited (429)` — PostHog refusant la volée. Le hook
   * client mémorise déjà les plages vues, mais en mémoire de SESSION : un
   * rechargement, un autre onglet ou un autre administrateur repayaient tout.
   *
   * `key` = « <from>|<to> » (jours parisiens du sélecteur).
   */
  posthogWindowCache: defineTable({
    projectId: v.id("projects"),
    key: v.string(),
    json: v.string(),
    computedAt: v.number(),
  }).index("by_project_key", ["projectId", "key"]),

  // ─── S1 — Système de scripts combinatoire ─────────────────────────────────
  // Refonte 3 briques — une vidéo = 1 hook + 1 flux + 1 cta. Une "campagne de
  // scripts" regroupe la banque de bricks (hooks par tier + flux + cta) d'un
  // angle de test. Le kind "corps" et le socle DÉMO ont été retirés du montage
  // (corps reclassés en hooks ; démo = répétition du flux). Tables neuves.
  scriptCampaigns: defineTable({
    projectId: v.id("projects"),
    name: v.string(),
    // Nom d'affichage EXPOSÉ aux créatrices et aux clippeurs. `name` est le nom
    // INTERNE (« Format Warmup LAB ») : il fuitait tel quel dans l'espace
    // créatrice via missionLabelFor et révélait la taxonomie de production.
    // Absent → repli sur `name` : comportement actuel, 0 migration. Côté ADMIN
    // c'est toujours `name` qui s'affiche.
    displayName: v.optional(v.string()),
    // Défauts de qualification pré-remplis dans la modale d'assignation, et
    // surchargeables au cas par cas. Absents → aucune pré-sélection.
    defaultContentType: v.optional(
      v.union(v.literal("warmup"), v.literal("promo")),
    ),
    defaultRemunerated: v.optional(v.boolean()),
    // ÉTAGE DU TUNNEL pour le pilote des missions (convex/pilotePlan) :
    // « tofu » = parlé (haut du tunnel, midi), « bofu » = réaction + démo muette
    // (bas du tunnel, soir). Absent = campagne hors du pilote, 0 migration.
    funnelStage: v.optional(v.union(v.literal("tofu"), v.literal("bofu"))),
    // NOTIF — la campagne a-t-elle une brique « notif » (texte de la notif
    // affichée à l'écran) ? true = chaque vidéo assignée en porte une, tirée
    // en rotation équilibrée hors combo (convex/scriptNotif). Absent = non :
    // les campagnes existantes sont inchangées, 0 migration.
    notifEnabled: v.optional(v.boolean()),
    // VIDÉOS EXEMPLES de la campagne — même forme que assignments.modelVideos.
    // Posées UNE fois ici, RECOPIÉES sur chaque mission que la campagne crée
    // (assignScriptCampaignCore), comme le matériel d'un défi : la créatrice
    // les lit dans son brief (« Vidéos à reproduire »). Recopiées, pas lues en
    // direct : en retirer une ici ne réécrit aucun brief déjà assigné. Absent =
    // aucune, 0 migration.
    modelVideos: v.optional(
      v.array(
        v.object({
          id: v.string(),
          url: v.string(),
          title: v.optional(v.string()),
          note: v.optional(v.string()),
          addedAt: v.number(),
        }),
      ),
    ),
    // LEGACY (13/10/2026, plus lus) — la conversation se réglait sur la
    // campagne ; le thème se choisit désormais à l'assignation (argument
    // `conversationTheme`, cf convex/scriptConversation). Gardés : des
    // campagnes BLUSH les portent encore. Suppression = resserrage ultérieur.
    conversationEnabled: v.optional(v.boolean()),
    conversationThemes: v.optional(v.array(v.string())),
    // LEGACY (refonte 3 briques) — socle démo, plus monté ni édité côté UI.
    // Conservé (required, défaut "") pour 0 migration sur scriptCampaigns ;
    // suppression = resserrage ultérieur.
    demoBlock: v.string(),
    status: v.union(v.literal("active"), v.literal("archived")),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_project", ["projectId"]),

  // Une brique = un fragment combinable, discriminé par `kind`. Refonte : les
  // kinds COMBINABLES sont hook/flux/cta. "corps" est LEGACY — gardé dans
  // l'union pour que les rows pré-migration valident le schéma ; la mutation
  // migrateCorpsToHooks les reclasse en hook (tier A) et le CRUD ne crée plus
  // de corps. Resserrage (retrait de "corps") une fois la migration confirmée.
  // `tier` (S/A/B) UNIQUEMENT pour les hooks (undefined sinon). `active` : une
  // brique désactivée ne sera pas combinée. Les hooks importés depuis la
  // bibliothèque sont COPIÉS ici (bricks indépendants), la biblio reste intacte.
  scriptBricks: defineTable({
    projectId: v.id("projects"),
    campaignId: v.id("scriptCampaigns"),
    kind: v.union(
      v.literal("hook"),
      v.literal("corps"), // LEGACY — reclassé en "hook" par migrateCorpsToHooks
      v.literal("flux"),
      v.literal("cta"),
      // NOTIF — brique OPTIONNELLE, hors combo (cf scriptCampaigns.notifEnabled).
      v.literal("notif"),
    ),
    label: v.string(),
    content: v.string(),
    // LEGACY — TIER de hook (« Argent »/« Autre »), RETIRÉ du produit : plus
    // jamais écrit, plus jamais lu par aucun écran ni aucun agrégat. Le champ
    // reste DÉCLARÉ le temps que `scripts:stripBrickTaxonomy` le retire des
    // documents en base : un `convex deploy` refuse tout document portant un
    // champ absent du schéma. Retrait de ces deux lignes = PR de resserrage,
    // une fois la migration passée en prod.
    tier: v.optional(v.union(v.literal("S"), v.literal("A"), v.literal("B"))),
    // SNYTCH — mode d'usage du texte DANS LA VIDÉO (zone 🎬), PAR BRIQUE (hook /
    // flux) : "dire" = à dire à l'oral ; "afficher" = à afficher en texte à
    // l'écran ; "les_deux" = les deux. Optional → défaut "les_deux" au READ
    // (rétrocompat : briques existantes rendues à l'identique, 0 migration).
    // Ignoré pour cta (zone description) et corps (legacy). Lu LIVE par
    // splitScriptZones — ORTHOGONAL à assembledScript (la garde anti-divergence,
    // fondée sur le contenu, reste inchangée : changer le mode ne casse pas le
    // découpage d'un combo déjà assigné).
    mode: v.optional(
      v.union(v.literal("dire"), v.literal("afficher"), v.literal("les_deux")),
    ),
    // LEGACY — FAMILLE D'ANGLE du hook, RETIRÉE du produit en même temps que
    // `tier` (même raison de survie : la migration doit passer avant le retrait
    // du champ). Cf. le commentaire de `tier` ci-dessus.
    angleFamily: v.optional(v.string()),
    // INSTRUCTION de tournage attachée à la brique — texte LIBRE et OPTIONNEL,
    // écrit par l'admin, LU PAR LA CRÉATRICE sous le bloc correspondant de sa
    // fiche (« l'élément précis qui justifie la vérification »). Vaut pour les
    // trois kinds (hook / flux / cta) : chaque bloc peut porter sa consigne.
    //
    // ORTHOGONALE au texte du script : elle n'entre PAS dans `assembledScript`
    // (donc ni dans la garde anti-divergence de splitScriptZones, ni dans
    // l'unicité de combo) et se lit LIVE à l'affichage — la corriger met à jour
    // les missions déjà assignées, ce qui est bien l'intention (« la consigne
    // était fausse, je la répare »). Absente ou vide = aucun encart affiché.
    instruction: v.optional(v.string()),
    // HOOK LIBRE (hook uniquement, cf convex/hookLibre.ts) — la brique est une
    // DIRECTION : `content` devient l'exemple principal, la créatrice tourne sa
    // propre formulation. Lus LIVE comme la consigne, hors du texte figé et du
    // comboKey : les stats restent agrégées par brique, donc par direction.
    // Absent = hook ordinaire, dit tel quel.
    libre: v.optional(v.boolean()),
    direction: v.optional(v.string()),
    autresExemples: v.optional(v.array(v.string())),
    // DOSSIERS D'ASSETS que la brique EXIGE — le cas d'origine : le flux d'un
    // Collage « FOND C. … la vidéo de Lorena passe en entier » ne se tourne pas
    // sans cette vidéo de fond à télécharger. À l'ASSIGNATION, ils sont liés à
    // chaque mission qui tire la brique (en plus des dossiers choisis à la main
    // et de ceux de la mission source d'un rejeu) : la mission les porte ensuite
    // comme n'importe quel lien, retirables à la main. Changer ceux de la brique
    // ne touche pas les missions déjà assignées. Absent = aucun. 0 migration.
    assetFolderIds: v.optional(v.array(v.id("assetFolders"))),
    active: v.boolean(),
    order: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_campaign", ["campaignId"])
    .index("by_campaign_kind", ["campaignId", "kind"])
    // S2 — résumé combo côté admin (charge les bricks du projet pour les labels).
    .index("by_project", ["projectId"]),

  // ─── Journal des GRADUATIONS de hooks ────────────────────────────────────
  // Une ligne par graduation réussie : quel hook du LAB est parti dans les
  // ouvertures prouvées, quand, et avec QUELS SCORES. Les scores sont FIGÉS au
  // moment du geste — c'est tout l'intérêt d'un journal d'audit : six mois plus
  // tard, les vues du post auront bougé et les seuils auront changé, mais on
  // doit pouvoir répondre « sur quoi s'est-on appuyé pour graduer celui-là ? ».
  //
  // Ne sert PAS à l'idempotence (celle-ci compare les TEXTES présents dans la
  // campagne cible, cf hookIdentityKey) : un journal peut être purgé sans
  // rouvrir la porte au doublon.
  hookGraduations: defineTable({
    projectId: v.id("projects"),
    /** Brique d'origine, dans le LAB (désactivée par la graduation). */
    sourceBrickId: v.id("scriptBricks"),
    sourceCampaignId: v.id("scriptCampaigns"),
    /** Copie créée dans les ouvertures prouvées. */
    targetBrickId: v.id("scriptBricks"),
    targetCampaignId: v.id("scriptCampaigns"),
    /** Texte AU MOMENT de la graduation (les briques peuvent être éditées après). */
    content: v.string(),
    graduatedAt: v.number(),
    /** Scores du run qui a justifié la graduation. `saves` absent = non collecté. */
    scores: v.object({
      vues: v.number(),
      likes: v.number(),
      saves: v.optional(v.number()),
      /** Nombre de runs observés pour ce hook au moment du geste. */
      runs: v.number(),
    }),
  })
    .index("by_project", ["projectId"])
    .index("by_source", ["sourceBrickId"]),

  // ─── Assets — bibliothèque de FICHIERS en dossiers (matériel à télécharger) ──
  // IMAGES (jpg/png/webp) + VIDÉOS courtes (mp4/mov/webm), hébergées en Convex
  // file storage. Un dossier (assetFolders) regroupe des fichiers (assets) ; on
  // lie UN OU PLUSIEURS dossiers à un assignment (assignments.assetFolderIds)
  // pour que le créateur les télécharge. Scopé projet. ≠ inspirations (veille) et
  // ≠ modelVideos (liens vidéo à reproduire) : ici ce sont de VRAIS FICHIERS.
  assetFolders: defineTable({
    projectId: v.id("projects"),
    name: v.string(),
    createdAt: v.number(),
    /**
     * « Contenu à publier » : les IMAGES déposées dans ce dossier sont
     * post-traitées à l'ingestion (retrait C2PA/EXIF/XMP + ré-encodage, cf.
     * lib/image-postprocess.ts).
     *
     * OPT-IN, absent = false. Assets mélange deux natures de fichiers : du
     * matériel de campagne final (à traiter) et du matériel SOURCE que les
     * créatrices retravaillent — le pipeline est destructif (recompression
     * JPEG irréversible), il ne doit jamais s'appliquer par défaut. Un dossier
     * non marqué reste donc intact, y compris tout le stock antérieur au flag.
     */
    postprocessImages: v.optional(v.boolean()),
  }).index("by_project", ["projectId"]),

  assets: defineTable({
    projectId: v.id("projects"),
    folderId: v.id("assetFolders"),
    // Référence Convex file storage (le blob image). Résolu en URL signée
    // SERVEUR (ctx.storage.getUrl) — le client ne manipule jamais le storageId.
    storageId: v.id("_storage"),
    fileName: v.string(),
    // contentType/size validés (image jpg/png/webp, ≤ max) à la création.
    contentType: v.string(),
    size: v.number(),
    createdAt: v.number(),
    /**
     * Durée d'une VIDÉO, en secondes, lue dans l'en-tête du fichier (MP4/MOV :
     * `moov › mvhd`, cf convex/videoDuration.ts) la première fois que l'outil MCP
     * `assets` la montre, puis gardée : le fichier ne change jamais. Absent =
     * pas encore lue, ou illisible (WebM, en-tête atypique) — jamais 0.
     */
    durationSec: v.optional(v.number()),
    /**
     * Horodatage du post-traitement, posé par la route d'ingestion ET par le
     * script de migration. Marqueur PERSISTÉ, et pas une détection : le
     * pipeline corrigé n'écrit AUCUNE métadonnée (c'est tout l'intérêt d'avoir
     * supprimé `withMetadata`), il ne reste donc rien d'intrinsèque à
     * reconnaître — et l'absence d'EXIF ne prouve rien (un PNG exporté n'en a
     * jamais eu). Sans ce champ, une 2ᵉ passe de migration recompresserait une
     * image déjà recompressée.
     */
    postprocessedAt: v.optional(v.number()),
    /**
     * SAUVEGARDE de l'original, posée UNIQUEMENT par le script de rattrapage du
     * stock (scripts/postprocess-existing-assets.ts) : le blob d'origine n'est
     * pas purgé mais mis de côté, avec ses métadonnées de row, pour permettre un
     * retour arrière (`--restore`) tant que le rendu n'est pas validé.
     *
     * ⚠️ Ces blobs CONSERVENT les métadonnées de provenance qu'on cherche à
     * retirer — c'est une rétention TEMPORAIRE, à purger (`--purge-backups`) une
     * fois le rendu validé. Ils doublent aussi l'espace de stockage occupé.
     *
     * L'ingestion normale, elle, ne sauvegarde RIEN : l'admin a encore le
     * fichier en local, et garder l'original annulerait l'intérêt du nettoyage.
     */
    postprocessBackup: v.optional(
      v.object({
        storageId: v.id("_storage"),
        fileName: v.string(),
        contentType: v.string(),
        size: v.number(),
      }),
    ),
  })
    .index("by_folder", ["folderId"])
    .index("by_project", ["projectId"]),

  // ─── Embed des vidéos MODÈLES (cache résolution shortlink + vignette) ───────
  // Les « vidéos à reproduire » (assignments.modelVideos) sont des LIENS. Pour
  // les afficher en lecteur intégré (VideoExample) on doit : résoudre les
  // shortlinks TikTok (vm./vt.tiktok.com → URL canonique /@user/video/ID, requis
  // par l'oEmbed) et récupérer une vignette (oEmbed TikTok/IG, vignette YouTube
  // directe). Ces deux opérations sont des I/O réseau (action). CACHE read-through
  // keyé par l'URL D'ORIGINE → on ne re-résout jamais le même lien. Aucune donnée
  // sensible (URL publique). Découplé de modelVideos (le modèle « liens » et le
  // flux admin d'ajout sont inchangés) ; partagé entre missions citant la même URL.
  modelVideoEmbeds: defineTable({
    url: v.string(), // URL d'origine (clé de cache)
    canonicalUrl: v.optional(v.string()), // shortlink résolu, sinon = url
    thumbnailUrl: v.optional(v.string()),
    status: v.union(v.literal("ok"), v.literal("failed")),
    fetchedAt: v.number(),
  }).index("by_url", ["url"]),

  // ─── RADAR — veille TikTok (Brique 1 : comptes favoris + leurs vidéos) ───────
  // Module ADMIN UNIQUEMENT, SILO séparé : aucun lien avec creators/publications/
  // comptes (le tracking créateurs est un autre module). Scopé projet via
  // des gardes de bloc (un créateur n'atteint AUCUNE fonction Radar). Source
  // de données : Apify (clockworks/tiktok-scraper) avec un COMPTE Apify DISTINCT
  // (clé APIFY_RADAR_TOKEN) pour isoler les quotas du tracking créateurs.

  // Comptes TikTok mis en favori et suivis. Unicité (projet, handle) via
  // by_project_handle (refus des doublons à l'ajout).
  radarAccounts: defineTable({
    projectId: v.id("projects"),
    handle: v.string(), // @ normalisé, SANS le « @ » (ex. "khaby.lame")
    platform: v.literal("tiktok"), // extensible plus tard (IG/YT)
    note: v.optional(v.string()), // tag/note libre du fondateur
    authorFansSnapshot: v.optional(v.number()), // abonnés au dernier sync
    lastSyncAt: v.optional(v.number()), // dernier sync RÉUSSI (même si 0 vidéo)
    addedAt: v.number(),
  })
    .index("by_handle", ["handle"])
    .index("by_project", ["projectId"])
    .index("by_project_handle", ["projectId", "handle"]),

  // Vidéos récupérées d'un compte favori. Upsert idempotent par
  // (radarAccountId, tiktokId) : une vidéo déjà connue est MISE À JOUR (stats
  // fraîches), jamais dupliquée.
  radarVideos: defineTable({
    projectId: v.id("projects"),
    radarAccountId: v.id("radarAccounts"),
    tiktokId: v.string(), // id numérique de la vidéo (clé d'upsert)
    url: v.string(), // webVideoUrl canonique (/@user/video/<id>)
    publishedAt: v.number(), // createTimeISO → ms
    caption: v.optional(v.string()),
    views: v.number(),
    likes: v.number(),
    comments: v.number(),
    shares: v.number(),
    saves: v.number(),
    durationSec: v.optional(v.number()),
    coverUrl: v.optional(v.string()), // miniature TikTok (peut expirer → fallback UI)
    musicName: v.optional(v.string()),
    hashtags: v.array(v.string()),
    authorHandle: v.optional(v.string()),
    isAd: v.boolean(),
    isPinned: v.boolean(),
    isSlideshow: v.boolean(),
    // Bucket d'affichage : true = dans le top vues (sorting "popular") au dernier
    // sync ; false/absent = candidate « dernières vidéos ». Règle de dédup :
    // populaire prioritaire (une vidéo récente ET populaire est marquée populaire).
    // Optional → 0 migration (anciennes lignes = non populaires).
    isPopular: v.optional(v.boolean()),
    lastSeenAt: v.number(), // dernier sync où la vidéo est réapparue
  })
    .index("by_radarAccount", ["radarAccountId"])
    .index("by_account_tiktok", ["radarAccountId", "tiktokId"])
    .index("by_project", ["projectId"]),

  // ─── RADAR Brique 2 — Tendances (hashtags qui montent par pays → vidéos) ─────
  // Silo séparé, ADMIN ONLY, cache GLOBAL (cross-projet : la veille tendances est
  // partagée par tous les projets, clé = pays seul). Source : data_xplorer/tiktok-
  // trends (hashtags tendance par pays, Creative Center) puis clockworks (vidéos
  // d'un hashtag, filtrées < 14 j côté serveur). Chargement À LA DEMANDE (pas de
  // cron) : le cache d'un pays est REMPLACÉ à chaque actualisation.
  // `projectId` est VESTIGIAL (optional, plus écrit) — voir TD-RADAR-projectId-drop.

  // Cache des hashtags tendance d'un pays. `videosFetchedAt`/`videosError` portent
  // l'état du fetch des vidéos de CE hashtag (chargement paresseux au clic).
  radarTrendHashtags: defineTable({
    projectId: v.optional(v.id("projects")), // VESTIGIAL — cache global, plus écrit
    countryCode: v.string(), // "US","FR",...
    hashtag: v.string(), // tel que renvoyé, ex. "#nbadraft"
    hashtagId: v.optional(v.string()),
    rank: v.number(),
    posts: v.optional(v.number()),
    videoViews: v.optional(v.number()),
    trendDirection: v.optional(v.string()), // "up" | "down" | "stable"
    topCreators: v.optional(
      v.array(
        v.object({
          handle: v.string(),
          nickname: v.optional(v.string()),
          country: v.optional(v.string()),
          followers: v.optional(v.number()),
        }),
      ),
    ),
    tiktokUrl: v.optional(v.string()),
    period: v.optional(v.string()),
    fetchedAt: v.number(), // dernier fetch des hashtags du pays
    videosFetchedAt: v.optional(v.number()), // dernier fetch RÉUSSI des vidéos (null=jamais)
    videosError: v.optional(v.boolean()), // dernier fetch vidéos en échec ?
  })
    .index("by_country", ["countryCode"])
    .index("by_country_hashtag", ["countryCode", "hashtag"]),

  // Vidéos d'un hashtag tendance (rattachées à hashtag+pays, PAS à un compte
  // favori → table séparée de radarVideos). Déjà filtrées < 14 j. Remplacées à
  // chaque fetch (les vues bougent). Même shape vidéo que radarVideos.
  radarTrendVideos: defineTable({
    projectId: v.optional(v.id("projects")), // VESTIGIAL — cache global, plus écrit
    countryCode: v.string(),
    hashtag: v.string(),
    tiktokId: v.string(),
    url: v.string(),
    publishedAt: v.number(),
    caption: v.optional(v.string()),
    views: v.number(),
    likes: v.number(),
    comments: v.number(),
    shares: v.number(),
    saves: v.number(),
    durationSec: v.optional(v.number()),
    coverUrl: v.optional(v.string()),
    musicName: v.optional(v.string()),
    hashtags: v.array(v.string()),
    authorHandle: v.optional(v.string()),
    isAd: v.boolean(),
    isPinned: v.boolean(),
    isSlideshow: v.boolean(),
    fetchedAt: v.number(),
  }).index("by_country_hashtag", ["countryCode", "hashtag"]),

  // ─── RADAR Brique 3 — Recherche d'outliers (mot-clé → vidéos scorées) ────────
  // Silo séparé, ADMIN ONLY, cache GLOBAL (cross-projet : la même recherche depuis
  // n'importe quel projet partage l'entrée, clé = mot-clé seul). Source :
  // clockworks/tiktok-scraper en mode RECHERCHE par mot-clé (proxy US). Le lot
  // récupéré est filtré (anglophone), scoré (outlierRatio = vues/abonnés) et trié
  // côté serveur, puis MIS EN CACHE par mot-clé normalisé. CACHE 24 H (garde-fou
  // budget : l'appel est pay-per-result + add-ons) : une même recherche dans la
  // fenêtre resert le cache, AUCUN appel Apify. Une ligne = un mot-clé ; les vidéos
  // scorées sont stockées inline (lot borné). Remplacée au rafraîchissement.
  // `projectId` est VESTIGIAL (optional, plus écrit) — voir TD-RADAR-projectId-drop.
  radarSearches: defineTable({
    projectId: v.optional(v.id("projects")), // VESTIGIAL — cache global, plus écrit
    keyword: v.string(), // mot-clé NORMALISÉ (trim + lowercase) — clé de cache
    rawKeyword: v.string(), // saisie d'origine (affichage)
    fetchedAt: v.number(), // dernier run Apify RÉUSSI (base de la fraîcheur cache)
    totalFetched: v.number(), // taille du lot brut Apify (avant filtre/scoring)
    // Vidéos déjà filtrées (anglophone), scorées (outlierRatio) et triées
    // décroissant, avec les flags de récurrence par compte (calculés au fetch).
    videos: v.array(
      v.object({
        tiktokId: v.string(),
        url: v.string(),
        authorId: v.union(v.string(), v.null()), // id numérique stable (groupage)
        authorHandle: v.union(v.string(), v.null()),
        publishedAt: v.number(),
        caption: v.union(v.string(), v.null()),
        coverUrl: v.union(v.string(), v.null()),
        views: v.number(),
        fans: v.union(v.number(), v.null()), // abonnés du compte
        likes: v.number(),
        comments: v.number(),
        shares: v.number(),
        durationSec: v.union(v.number(), v.null()),
        outlierRatio: v.number(), // vues / abonnés
        accountOutlierCount: v.number(), // nb de vidéos outlier de ce compte
        isRecurringAccount: v.boolean(), // ≥ 2 vidéos outlier du même compte
      }),
    ),
  }).index("by_keyword", ["keyword"]),

  // ─── NOUVEAU RADAR — signaux (vidéos qui sortent du lot, toutes apps) ────────
  // Source : ScrapeCreators (clé SCRAPECREATORS_API_KEY, jamais loguée), recherches
  // TikTok par langue + relevés de courbe H+6/H+24/H+48. Cache GLOBAL cross-projet
  // (la veille est la même pour Snytch et BLUSH) ; seul le STATUT posé par une
  // équipe (enregistrée, adaptée, ignorée) est par projet. Calculs purs :
  // convex/radarSignalsMath.ts.

  // Une vidéo gardée par la découverte (assez de vues, assez au-dessus de son
  // compte). Upsert par (plateforme, videoId) : une vidéo revue est MISE À JOUR.
  radarSignals: defineTable({
    // Les Reels Instagram viennent des comptes suivis dont la bio donne l'Instagram
    // (videoId « ig:<code> », pas de courbe).
    platform: v.union(v.literal("tiktok"), v.literal("instagram")),
    videoId: v.string(), // aweme_id
    url: v.string(),
    authorId: v.string(),
    authorHandle: v.string(),
    authorFans: v.number(), // abonnés du compte au dernier relevé
    caption: v.string(),
    lang: v.string(), // fr | pt | es-am | es-es | en | autre (cf langBucket)
    region: v.optional(v.string()), // région TikTok de la vidéo
    publishedAt: v.number(),
    durationSec: v.optional(v.number()),
    coverUrl: v.optional(v.string()), // signée, peut expirer → repli UI
    views: v.number(),
    likes: v.number(),
    comments: v.number(),
    shares: v.number(),
    saves: v.number(),
    ratio: v.number(), // vues ÷ max(abonnés, 100) au dernier relevé
    // Relevés successifs (découverte + courbe), bornés : la courbe de la vidéo.
    snapshots: v.array(v.object({ at: v.number(), views: v.number() })),
    // Prochain relevé de courbe ; absent = hors courbe (pas candidate, ou finie).
    nextCheckAt: v.optional(v.number()),
    // Admise dans la courbe à cette date : une vidéo n'y entre qu'UNE fois.
    curveStartedAt: v.optional(v.number()),
    competitor: v.optional(v.string()), // ANCIEN champ (phase 1) : concurrent reconnu au motif
    // App poussée (réseaux, convex/radarNetworks) et les projets dont elle est
    // concurrente : « Concurrent » se lit par projet, au moment de l'affichage.
    appId: v.optional(v.id("radarApps")),
    appName: v.optional(v.string()),
    appRivalOf: v.optional(v.array(v.string())),
    // Vidéo d'un compte suivi : son compte, et ses vues ÷ la médiane du compte.
    trackedAccountId: v.optional(v.id("radarTracked")),
    multiplier: v.optional(v.number()),
    hook: v.optional(v.string()), // texte à l'écran (réponses non allégées)
    musicTitle: v.optional(v.string()),
    transcript: v.optional(v.string()), // ce qui est dit (3 000 caractères au plus)
    transcribedAt: v.optional(v.number()), // posé même sans texte : on ne repaie pas
    // Projets déjà prévenus sur Telegram qu'elle part tôt (radarNetworkMath.isEarlyHit).
    earlyAlerted: v.optional(v.array(v.string())),
    foundBy: v.array(v.string()), // recherches qui l'ont remontée (« cette app·fr »)
    firstSeenAt: v.number(),
    lastSeenAt: v.number(),
    // Devenue invisible sur TikTok (convex/radarAvailability) : le motif, et la date du
    // premier constat. Absent : visible, ou jamais contrôlée.
    unavailable: v.optional(
      v.object({
        reason: v.union(v.literal("private"), v.literal("region"), v.literal("removed"), v.literal("review"), v.literal("restricted"), v.literal("other")),
        at: v.number(),
      }),
    ),
    // Dernier contrôle de visibilité, quel qu'en soit le résultat.
    checkedAt: v.optional(v.number()),
  })
    .index("by_video", ["platform", "videoId"])
    .index("by_published", ["publishedAt"])
    .index("by_next_check", ["nextCheckAt"])
    // Contrôle de visibilité : les vidéos d'un compte (le privé vaut pour toutes), et celles déjà invisibles.
    .index("by_author", ["authorHandle"])
    .index("by_unavailable", ["unavailable.reason"])
    // Les vidéos d'un compte suivi (fiche d'un créateur) : son pseudo peut avoir changé, pas ce lien.
    .index("by_tracked", ["trackedAccountId"]),

  // Statut posé par une équipe sur un signal. Absent = « nouvelle ».
  radarSignalMarks: defineTable({
    projectId: v.id("projects"),
    signalId: v.id("radarSignals"),
    status: v.union(v.literal("enregistre"), v.literal("adapte"), v.literal("ignore")),
    // « À adapter » : la campagne du projet qui la reprend (convex/radarAdaptations).
    campaignId: v.optional(v.id("scriptCampaigns")),
    updatedAt: v.number(),
    updatedBy: v.id("users"),
  })
    .index("by_project", ["projectId"])
    .index("by_project_signal", ["projectId", "signalId"])
    // L'onglet Gardées lit les seules vidéos gardées, pas toutes celles qu'on a passées.
    .index("by_project_status", ["projectId", "status"]),

  // Réglages du Radar : UN document (key « global »). Budget mensuel, postes,
  // ordre de coupure, alerte, et l'état des tâches (curseur de rotation des
  // recherches, admissions du jour dans la courbe, crédits restants vus).
  radarSettings: defineTable({
    key: v.literal("global"),
    capUsd: v.number(),
    postes: v.array(v.object({ key: v.string(), qty: v.number(), on: v.boolean() })),
    cutOrder: v.array(v.string()),
    alert80: v.boolean(),
    budgetVersion: v.optional(v.number()), // cf radarSignalsMath.BUDGET_VERSION
    alertProjectId: v.optional(v.id("projects")), // canal Telegram de l'alerte
    alertedMonth: v.optional(v.string()), // « 2026-11 » : alerte 80 % déjà partie
    discoveryCursor: v.number(), // prochaine recherche de la rotation
    storeCursor: v.optional(v.number()), // prochaine liste des classements App Store (convex/radarStore)
    lastStoreChartsAt: v.optional(v.number()),
    lastStoreChecksAt: v.optional(v.number()),
    lastStoreStop: v.optional(v.string()), // pourquoi le dernier contrôle s'est arrêté avant la fin (TikTok ne répondait plus)
    // Relevé gratuit des comptes (convex/radarFreeMath) : relevés faits sur les pages publiques depuis le début,
    // replis sur le relevé payant, et le dernier passage (un arrêt = TikTok ne servait plus les profils).
    freeReads: v.optional(v.number()),
    freeFallbacks: v.optional(v.number()),
    lastFreeAt: v.optional(v.number()),
    lastFreeOk: v.optional(v.number()),
    lastFreeFallback: v.optional(v.number()),
    // Les comptes ratés au dernier passage, par raison (radarFreeMath.FreeWhy) : profil absent, privé ou vide (erreur
    // de relevé sans crédit), refusé, page de vidéo illisible, liste trouée (au payant).
    lastFreeWhy: v.optional(v.record(v.string(), v.number())),
    lastFreeStop: v.optional(v.string()),
    // Comptes que la voie gratuite n'a pas eu le temps de prendre au dernier passage, et qui attendent le suivant
    // (au lieu d'être relevés en payant, cf radarFreeMath.overflowToPay).
    lastFreeWaiting: v.optional(v.number()),
    // Place de marché de campagnes (convex/radarMarket) : campagnes connues, lues, jugées ; dernier passage et son arrêt.
    marketSeen: v.optional(v.number()),
    marketRead: v.optional(v.number()),
    marketJudged: v.optional(v.number()),
    lastMarketAt: v.optional(v.number()),
    lastMarketStop: v.optional(v.string()),
    storeSeen: v.optional(v.number()), // apps vues dans les classements depuis le début
    storeChecked: v.optional(v.number()), // contrôles TikTok faits depuis le début
    curveDay: v.optional(v.string()), // jour (Paris) du compteur d'admissions
    curveAdmitted: v.number(), // vidéos admises dans la courbe ce jour-là
    creditsRemaining: v.optional(v.number()), // solde ScrapeCreators au dernier appel
    creditsSeenAt: v.optional(v.number()),
    lowCreditsAlertDay: v.optional(v.string()), // jour (Paris) de la dernière alerte « moins de 3 jours de crédits »
    reserveAlertDay: v.optional(v.string()), // jour (Paris) de la dernière alerte « réserve atteinte »
    economieAlertDay: v.optional(v.string()), // jour (Paris) de la dernière alerte « palier économie » (radarSignalsMath.creditTier)
    survieAlertDay: v.optional(v.string()), // jour (Paris) de la dernière alerte « palier survie »
    accountsLeaseUntil: v.optional(v.number()), // un passage de relevé de comptes tourne jusqu'à cette heure (verrou)
    accountsRerun: v.optional(v.boolean()), // un passage a été demandé pendant qu'un autre tournait : relancé à sa fin
    rejudgeCursor: v.optional(v.string()), // où reprend le rejugement des comptes en pause (convex/radarNetworks)
    judgeCursor: v.optional(v.string()), // où reprend le jugement IA des comptes à preuve faible (convex/radarJudge)
    judgeCursorV: v.optional(v.number()), // la version du parcours en cours ; une autre version repart du début
    judgeApplyOn: v.optional(v.boolean()), // ancien interrupteur (#519) : plus lu, seuls les verdicts relus agissent
    reviewV: v.optional(v.number()), // version de la liste relue parcourue (radarJudgeReview.REVIEW_VERSION)
    reviewAt: v.optional(v.number()), // où en est le parcours de la liste relue
    judgeChainAt: v.optional(v.number()), // dernier passage enchaîné du jugement (radarJudgeMath.chainNext) ; la tâche de 30 min lui cède
    // La reprise des marques à slogan dans la file des contrôles (radarStore.requeueRetagged) : où elle en est, et sa fin.
    storeRetagCursor: v.optional(v.string()),
    storeRetagDoneAt: v.optional(v.number()),
    // La reprise des apps des classements « preuve insuffisante » pour l'essai (radarAuto.requeueTrialCandidates).
    trialRequeueCursor: v.optional(v.string()),
    trialRequeueDoneAt: v.optional(v.number()),
    lastDiscoveryAt: v.optional(v.number()),
    lastCurveAt: v.optional(v.number()),
    lastAccountsAt: v.optional(v.number()),
    lastNetworkAt: v.optional(v.number()),
    lastInstaAt: v.optional(v.number()),
    lastTranscriptAt: v.optional(v.number()),
    lastAdsAt: v.optional(v.number()),
    lastError: v.optional(v.string()),
    updatedAt: v.number(),
  }).index("by_key", ["key"]),

  // Une app dont on suit le réseau de comptes : concurrente (rivalOf) ou non.
  // Règles de rattachement (strong/weak/context) : convex/radarNetworkMath.
  radarApps: defineTable({
    slug: v.string(),
    name: v.string(),
    rivalOf: v.array(v.string()), // slugs de projets
    // Ce que l'équipe d'un projet a décidé à la main (« concurrente » ou non) : `rivalOf` en
    // tient compte, et la liste de départ ne l'écrase pas (radarNetworkMath.effectiveRivalOf).
    rivalByHand: v.optional(v.array(v.object({ project: v.string(), rival: v.boolean() }))),
    strong: v.array(v.string()),
    weak: v.array(v.string()),
    context: v.array(v.string()),
    // Tournures courantes qui contiennent le nom sans le citer (radarNetworkMath.AppRule.not).
    not: v.optional(v.array(v.string())),
    searches: v.array(v.string()), // mots-clés, « #hashtag »
    status: v.union(v.literal("active"), v.literal("paused")),
    // Mise en pause d'office parce qu'elle n'est ni une app, ni un SaaS, ni un jeu mobile (radarJudgeMath.outOfScope,
    // définition du 14/11/2026). Remise en route à la main : `scopeByHand`, plus jamais remise en pause pour ce motif.
    // « essai » : suivie à l'essai (radarAutoMath.trialDecision), sa recherche n'a pas prouvé assez de comptes créateurs.
    pausedReason: v.optional(v.union(v.literal("perimetre"), v.literal("essai"))),
    scopeByHand: v.optional(v.boolean()),
    // Suivie À L'ESSAI depuis (15/11/2026) : une app des classements à deux comptes créateurs, que sa recherche de
    // réseau doit prouver avant qu'elle compte. Effacé quand elle est gardée ; Swarm ne la voit pas avant.
    trialSince: v.optional(v.number()),
    source: v.union(v.literal("seed"), v.literal("manual")),
    networkSearchedAt: v.optional(v.number()),
    // Sa recherche COMPLÈTE est faite (radarNetworkMath.needsDeepSearch) : les suivantes sont courtes.
    deepSearchedAt: v.optional(v.number()),
    // La recherche du réseau en cours, ou la dernière (cf radarNetworkMath.NetworkSearchState).
    networkSearch: v.optional(networkSearchValidator),
    adsSearchedAt: v.optional(v.number()), // bibliothèques de pubs TikTok et Meta
    trackedCount: v.optional(v.number()), // comptes de son réseau (cf radarSignals.attachAccount)
    // Le résumé de son réseau pour l'onglet Comptes suivis (radarNetworkMath.appNet), refait quand ses
    // comptes changent puis chaque heure : l'écran ne relit plus tous les comptes suivis.
    net: v.optional(
      v.object({
        accounts: v.number(),
        active: v.number(),
        // Comptes en pause « hors sujet » : ils ne comptent pas dans le plafond de comptes de l'app.
        offTopic: v.optional(v.number()),
        posts7d: v.number(),
        best: v.optional(v.object({ handle: v.string(), url: v.string(), views: v.number(), multiplier: v.number(), publishedAt: v.number() })),
        countries: v.optional(v.array(v.object({ code: v.string(), accounts: v.number() }))),
        at: v.number(),
      }),
    ),
    // ── La fiche de l'app (13/11/2026), pour Swarm ──────────────────────────────────────────────────────────────
    // Sa niche et ce qu'elle fait en une phrase : posées à la main (radarNicheMath.NICHE_BY_HAND) ou par l'IA.
    niche: v.optional(v.string()),
    pitch: v.optional(v.string()),
    nicheBy: v.optional(v.union(v.literal("hand"), v.literal("ai"))),
    nicheAt: v.optional(v.number()),
    // Ce qu'est le produit, jugé par l'IA (convex/radarJudge, phase A du lot 4 : rangé, RIEN ne le lit pour décider).
    nature: v.optional(
      v.object({
        digital: v.boolean(),
        kind: v.union(v.literal("app"), v.literal("saas"), v.literal("jeu_mobile"), v.literal("jeu"), v.literal("ecommerce"), v.literal("marque"), v.literal("media"), v.literal("autre")),
        aboutIt: v.union(v.literal("oui"), v.literal("non"), v.literal("incertain")),
        why: v.string(),
      }),
    ),
    natureAt: v.optional(v.number()),
    natureV: v.optional(v.number()), // version des définitions de son jugement (radarJudgeMath.NATURE_VERSION)
    // Dernière fois que ses apps sœurs (les autres apps de son éditeur) ont été demandées à l'App Store (radarStore).
    siblingsAt: v.optional(v.number()),
    // Sa fiche App Store, quand elle vient des classements.
    store: v.optional(v.object({ storeId: v.string(), artist: v.string(), genre: v.string(), released: v.string() })),
    // Ce qu'elle paie aux créateurs, quand elle vient d'une place de marché de campagnes.
    market: v.optional(
      v.object({
        source: v.string(),
        productKind: v.union(v.literal("app"), v.literal("software")),
        org: v.string(),
        campaignUrl: v.string(),
        campaigns: v.number(),
        creators: v.number(),
        views: v.number(),
        spentCents: v.number(),
        rateCents: v.optional(v.number()),
        about: v.optional(v.string()),
      }),
    ),
    // Doublon fondu dans une autre app (radarNetworkMath.SeedApp.formerSlugs) : ses comptes
    // l'ont rejointe, elle n'est plus listée ; elle reste pour ce qui la désigne encore.
    mergedInto: v.optional(v.id("radarApps")),
    // Réseau passé en privé (radarAvailabilityMath.darkStep) : comptes privés annoncés à la dernière alerte,
    // et comptés au passage précédent (on ne prévient que d'un nombre stable).
    darkAlerted: v.optional(v.number()),
    darkSeen: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_slug", ["slug"])
    .index("by_status", ["status"]),

  // Un compte TikTok qui pousse une app, relevé à son rythme (nextReadAt).
  radarTracked: defineTable({
    platform: v.literal("tiktok"),
    handle: v.string(),
    appId: v.id("radarApps"),
    status: v.union(v.literal("active"), v.literal("paused")),
    // caption : une légende cite l'app ; manual : ajouté dans l'écran ; seed :
    // ambassadrice vérifiée du sourcing (convex/radarSeedAccounts).
    matchedBy: v.union(v.literal("caption"), v.literal("manual"), v.literal("seed")),
    // Mis en pause automatiquement. « offTopic » : ses vidéos lues ne citent pas (assez) l'app. « vetting » : trouvé
    // par une recherche, il attend le filtre d'entrée (convex/radarVet) — ni relevé, ni montré.
    pausedReason: v.optional(v.union(v.literal("offTopic"), v.literal("vetting"))),
    // Prouvé (filtre d'entrée, contrôle des classements, ajout à la main). Sans cette date, un compte jamais
    // relevé est jugé à son premier relevé : pas assez de vidéos qui citent l'app → en pause.
    proofAt: v.optional(v.number()),
    // Depuis quand il attend le filtre d'entrée. Son prochain relevé (`nextReadAt`) n'est pas touché par l'attente :
    // un compte revérifié reprend son rythme, il n'est pas relevé d'office à sa sortie.
    vetAt: v.optional(v.number()),
    // Réactivé à la main après une telle pause : plus jamais remis en pause pour ce motif.
    keptByHand: v.optional(v.boolean()),
    fans: v.number(),
    bio: v.optional(v.string()), // au dernier relevé
    // Le pays d'où il publie : le plus fréquent parmi ses vidéos relevées (radarNetworkMath.accountCountry).
    country: v.optional(v.string()),
    // Son Instagram, lu dans sa bio (cf radarNetworkMath.igHandleFromBio), relevé à part.
    igHandle: v.optional(v.string()),
    lang: v.optional(v.string()), // langue de ses vidéos TikTok, reprise pour ses Reels
    igFans: v.optional(v.number()),
    igMedianViews: v.optional(v.number()),
    igReadAt: v.optional(v.number()),
    igNextReadAt: v.optional(v.number()),
    igReadErrors: v.optional(v.number()),
    igPosts7d: v.optional(v.number()),
    igBest7d: v.optional(v.object({ code: v.string(), url: v.string(), views: v.number(), multiplier: v.number(), publishedAt: v.number() })),
    medianViews: v.optional(v.number()),
    videosSeen: v.number(),
    lastPostAt: v.optional(v.number()),
    readAt: v.optional(v.number()),
    nextReadAt: v.number(),
    readErrors: v.number(),
    // La vidéo la plus récente qu'on avait de lui, qu'un relevé payant « trou » n'a pas retrouvée (supprimée) : elle
    // ne déclenche plus de relevé payant (radarFreeMath.listGap).
    gapChecked: v.optional(v.string()),
    // Créateur généraliste payé une ou deux fois pour l'app (jugement de l'IA, radarJudgeMath.verdictAction) : pas un
    // créateur de l'app, mais sa vidéo compte dans ses vues, étiquetée « placement payé ». Il reste relevé.
    placement: v.optional(v.boolean()),
    // Agrégats tenus à chaque relevé : l'écran lit les comptes, jamais leurs vidéos.
    posts7d: v.optional(v.number()),
    best7d: v.optional(
      v.object({ videoId: v.string(), url: v.string(), views: v.number(), multiplier: v.number(), publishedAt: v.number(), hook: v.optional(v.string()) }),
    ),
    addedAt: v.number(),
  })
    .index("by_handle", ["platform", "handle"])
    .index("by_app", ["appId"])
    .index("by_due", ["status", "nextReadAt"])
    .index("by_ig_due", ["status", "igNextReadAt"])
    // L'onglet Créateurs lit les comptes d'une langue, jamais tous les comptes suivis.
    .index("by_lang", ["lang", "status"])
    // La file du filtre d'entrée : les comptes « vetting », les plus anciens d'abord.
    .index("by_paused", ["pausedReason", "nextReadAt"]),

  // Comptes que le filtre d'entrée a écartés pour une app (convex/radarVet) : pas revérifiés avant 30 jours.
  radarRejected: defineTable({
    handle: v.string(),
    appId: v.id("radarApps"),
    at: v.number(),
  })
    .index("by_handle_app", ["handle", "appId"])
    .index("by_at", ["at"]),

  // Toutes les vidéos relevées d'un compte suivi (sa médiane en vient) ; celles
  // qui sortent du lot sont aussi promues dans radarSignals.
  // Le jugement de l'IA sur un compte à preuve faible (convex/radarJudge, phase A du lot 4 du dig, 14/11/2026) :
  // pousse-t-il CE produit ? Rangé à part, le compte ne change pas ; sert à mesurer avant de décider.
  radarAccountJudgments: defineTable({
    accountId: v.id("radarTracked"),
    appId: v.id("radarApps"),
    handle: v.string(),
    weak: v.string(), // pourquoi sa preuve est faible (radarJudgeMath.WeakWhy)
    proof: v.object({ by: v.union(v.string(), v.null()), cites: v.number(), of: v.number() }),
    verdict: v.union(v.literal("pousse"), v.literal("autre_app"), v.literal("sans_rapport"), v.literal("placement"), v.literal("incertain")),
    other: v.optional(v.string()), // l'autre produit qu'il pousse (« autre_app »)
    why: v.string(),
    at: v.number(),
    v: v.optional(v.number()), // version des définitions (radarJudgeMath.JUDGE_VERSION) ; absent = v1, qui ne compte plus
    // Le verdict de l'IA quand le Radar ne l'a pas gardé tel quel (radarJudgeMath.settledVerdict).
    aiVerdict: v.optional(v.union(v.literal("pousse"), v.literal("autre_app"), v.literal("sans_rapport"), v.literal("placement"), v.literal("incertain"))),
    // Appliqué (phase B) : ce qui a été fait (radarJudgeMath.VerdictAction.kind) et quand.
    appliedAt: v.optional(v.number()),
    applied: v.optional(v.string()),
    // Le verdict RELU appliqué (radarJudgeReview) ; absent = appliqué avant la relecture, ou jamais.
    reviewed: v.optional(v.union(v.literal("pousse"), v.literal("autre_app"), v.literal("sans_rapport"), v.literal("placement"), v.literal("incertain"))),
    reviewedOther: v.optional(v.string()),
  })
    .index("by_account", ["accountId"])
    .index("by_applied", ["appliedAt"]),

  // La mesure du premier relevé GRATUIT (radarFreeMath, « LA MESURE DU PREMIER RELEVÉ GRATUIT ») : le premier relevé
  // payant d'un compte sur 4, et à côté le même compte relevé gratuitement. Rien n'en sert : on compare, puis on
  // décide (14/11/2026). Au plus 400 lignes.
  radarFirstReadTrials: defineTable({
    accountId: v.id("radarTracked"),
    handle: v.string(),
    state: v.union(v.literal("pending"), v.literal("done")),
    paidAt: v.number(),
    paid: v.array(v.object({ videoId: v.string(), publishedAt: v.number(), views: v.number(), caption: v.optional(v.string()), hook: v.optional(v.string()), musicId: v.optional(v.string()), region: v.optional(v.string()), lang: v.optional(v.string()) })),
    freeAt: v.optional(v.number()),
    free: v.optional(
      v.object({
        ok: v.boolean(),
        why: v.optional(v.string()),
        listed: v.number(), // vidéos de la liste du profil
        pages: v.number(),
        // La liste du profil (vues, date de l'identifiant) et ce que les pages des vidéos ont donné.
        list: v.array(v.object({ videoId: v.string(), publishedAt: v.number(), views: v.number() })),
        videos: v.array(v.object({ videoId: v.string(), publishedAt: v.number(), views: v.number(), caption: v.optional(v.string()), hook: v.optional(v.string()), musicId: v.optional(v.string()), region: v.optional(v.string()), lang: v.optional(v.string()) })),
      }),
    ),
  })
    .index("by_state_paid", ["state", "paidAt"])
    .index("by_paid", ["paidAt"]),

  radarTrackedVideos: defineTable({
    accountId: v.id("radarTracked"),
    appId: v.id("radarApps"),
    platform: v.optional(v.literal("instagram")), // absent = TikTok ; videoId « ig:<code> »
    videoId: v.string(),
    publishedAt: v.number(),
    views: v.number(),
    snapshots: v.array(v.object({ at: v.number(), views: v.number() })),
    lastSeenAt: v.number(),
    caption: v.optional(v.string()), // 300 caractères au plus
    hook: v.optional(v.string()), // texte à l'écran
    hookKey: v.optional(v.string()), // GABARIT du hook, cf radarNetworkMath.hookTemplate
    musicId: v.optional(v.string()),
    musicTitle: v.optional(v.string()),
    region: v.optional(v.string()), // pays de création de la vidéo d'après TikTok (« FR »)
    // Miniature au dernier relevé : URL signée par TikTok, qui expire. Swarm la
    // recopie chez lui pendant sa synchronisation (convex/swarmExport.ts).
    coverUrl: v.optional(v.string()),
  })
    .index("by_account_published", ["accountId", "publishedAt"])
    // L'export vers Swarm par groupes d'apps (`/swarm/export?…&apps=…`, 15/11/2026).
    .index("by_app", ["appId"])
    .index("by_video", ["videoId"])
    .index("by_hook", ["hookKey"])
    .index("by_music", ["musicId"]),

  // Un format qui circule : le même hook (texte à l'écran) ou le même son, repris
  // par au moins deux comptes suivis. Tenu à chaque relevé ; n'existe que partagé.
  radarFormats: defineTable({
    kind: v.union(v.literal("hook"), v.literal("sound")),
    key: v.string(), // hookKey, ou id du son
    label: v.string(), // le hook tel qu'écrit, ou le titre du son
    members: v.array(
      v.object({
        accountId: v.id("radarTracked"),
        handle: v.string(),
        appId: v.id("radarApps"),
        videoId: v.string(),
        publishedAt: v.number(),
        views: v.number(),
        multiplier: v.optional(v.number()),
        hook: v.optional(v.string()), // sa variante du gabarit
        platform: v.optional(v.literal("instagram")),
      }),
    ),
    accountCount: v.number(), // comptes distincts
    appIds: v.array(v.id("radarApps")),
    maxViews: v.number(),
    lastPostAt: v.number(), // dernière publication d'un membre
    firstSeenAt: v.number(),
    alertedProjects: v.optional(v.array(v.string())), // slugs déjà prévenus sur Telegram
    // Sa famille d'une langue à l'autre (hooks seulement), rangée par Claude Haiku
    // (convex/radarFamilies) ; `familyCheckedAt` : déjà rangé, on ne repaie pas.
    familyId: v.optional(v.id("radarHookFamilies")),
    familyCheckedAt: v.optional(v.number()),
    lang: v.optional(v.string()), // langue de la majorité de ses comptes, au rangement
  })
    .index("by_key", ["kind", "key"])
    .index("by_shared", ["accountCount", "lastPostAt"])
    .index("by_last", ["lastPostAt"]),

  // Une famille de hooks : la même idée d'une langue à l'autre (convex/radarFamiliesMath).
  radarHookFamilies: defineTable({
    label: v.string(), // l'idée, en français, 8 mots au plus
    examples: v.array(v.object({ text: v.string(), lang: v.string() })),
    createdAt: v.number(),
    lastSeenAt: v.number(), // dernière variante rangée dedans
  }).index("by_last", ["lastSeenAt"]),

  // CE QUI SORT DU LOT chez les concurrents d'un projet (slug), tenu toutes les
  // 6 h par convex/radarInsights : part des vidéos à 3× la normale de leur
  // compte, par langue, par app et par façon de faire (convex/radarInsightsMath).
  radarInsights: defineTable({
    project: v.string(),
    computedAt: v.number(),
    n: v.number(),
    wins: v.number(),
    byLang: v.array(insightBucketValidator),
    byApp: v.array(insightBucketValidator),
    attrs: v.array(
      v.object({
        key: v.union(v.literal("texte"), v.literal("son"), v.literal("longueur")),
        a: insightBucketValidator,
        b: insightBucketValidator,
        verdict: v.union(v.literal("ecart"), v.literal("pasEcart"), v.literal("pasAssez")),
        better: v.union(v.literal("a"), v.literal("b"), v.null()),
        gapPts: v.number(),
      }),
    ),
  }).index("by_project", ["project"]),

  // Une pub d'une app suivie, relevée dans les bibliothèques TikTok et Meta. Une pub
  // qui tourne longtemps est un format que l'app paie pour pousser : gagnant prouvé.
  radarAds: defineTable({
    platform: v.union(v.literal("tiktok"), v.literal("meta")),
    adId: v.string(),
    appId: v.id("radarApps"),
    advertiser: v.string(),
    text: v.optional(v.string()),
    firstShownAt: v.optional(v.number()),
    lastShownAt: v.optional(v.number()),
    active: v.boolean(),
    audience: v.optional(v.string()),
    variants: v.optional(v.number()),
    platforms: v.array(v.string()),
    url: v.string(),
    videoUrl: v.optional(v.string()),
    coverUrl: v.optional(v.string()),
    firstSeenAt: v.number(),
    lastSeenAt: v.number(),
  })
    .index("by_ad", ["platform", "adId"])
    .index("by_app", ["appId"])
    .index("by_last", ["lastSeenAt"]),

  // Une app possible, citée par les comptes suivis ou découverts : un compte
  // mentionné (@…) ou un domaine (« stalkie.io »). Proposée à l'équipe dès que
  // deux comptes la citent ; suivie, elle devient une radarApps.
  radarAppCandidates: defineTable({
    key: v.string(), // « @<id TikTok> », le domaine, « store:<id App Store> » ou « market:<produit> »
    // « store » : une app des classements App Store dont le hashtag porte des comptes créateurs (convex/radarStore).
    // « market » : une app ou un logiciel qui paie des créateurs sur une place de marché de campagnes (convex/radarMarket).
    // « hashtag » : le hashtag d'une vidéo de produit web (« ce site », « diese Seite »…, radarDiscoveryQueries.WEB_QUERIES).
    // « ia » : une app que des comptes suivis poussent à la place de la leur, d'après le jugement de l'IA (radarJudge).
    kind: v.union(v.literal("mention"), v.literal("domain"), v.literal("store"), v.literal("market"), v.literal("hashtag"), v.literal("ia"), v.literal("liste")),
    label: v.string(),
    authors: v.array(v.string()), // pseudos qui la citent (50 au plus)
    authorCount: v.number(),
    fromApps: v.array(v.id("radarApps")), // apps des comptes suivis qui la citent
    examples: v.array(v.object({ handle: v.string(), url: v.string() })),
    status: v.union(v.literal("new"), v.literal("ignored"), v.literal("followed")),
    firstSeenAt: v.number(),
    lastSeenAt: v.number(),
    // Le suivi d'office l'a regardée (convex/radarAuto) : suivie, ou laissée proposée avec la raison.
    autoAt: v.optional(v.number()),
    autoNote: v.optional(v.string()),
    // App d'une liste importée (radarAuto.importListCandidates, 15/11/2026) : la liste d'où elle vient, sa catégorie.
    liste: v.optional(v.object({ source: v.string(), category: v.optional(v.string()) })),
    // Mention ou site trié par l'IA (radarAutoMath.triageAnswer, 15/11/2026) : ce que c'est, et le nom du produit.
    triage: v.optional(v.object({ at: v.number(), kind: v.union(v.literal("app"), v.literal("software"), v.literal("game"), v.literal("other")), name: v.string() })),
    // L'app suivie qu'elle est devenue : sa fiche (App Store, campagne) y est recopiée, et tenue à jour.
    appId: v.optional(v.id("radarApps")),
    ficheAt: v.optional(v.number()),
    // Une app des classements : sa fiche, le hashtag qui la prouve, et pourquoi chaque compte est un compte créateur.
    store: v.optional(
      v.object({
        storeId: v.string(),
        artist: v.string(),
        genre: v.string(),
        released: v.string(),
        tag: v.string(),
        tagVideos: v.number(),
        tagViews: v.number(),
        creators: v.array(v.object({ handle: v.string(), why: v.union(v.literal("handle"), v.literal("bio"), v.literal("half")) })),
      }),
    ),
    // Un produit payé à la vue : sa nature, ses campagnes additionnées, et la campagne où le lire.
    market: v.optional(
      v.object({
        source: v.string(),
        productKind: v.union(v.literal("app"), v.literal("software")),
        handle: v.string(), // son pseudo, quand une campagne le donne
        org: v.string(), // la marque ou l'agence qui paie
        campaignUrl: v.string(),
        campaigns: v.number(),
        creators: v.number(),
        views: v.number(),
        spentCents: v.number(),
        rateCents: v.optional(v.number()), // ce que rapportent 1 000 vues
        about: v.optional(v.string()), // la description de sa campagne la plus vue
      }),
    ),
  })
    .index("by_key", ["key"])
    .index("by_status_count", ["status", "authorCount"])
    .index("by_kind_status_count", ["kind", "status", "authorCount"])
    // Les apps repérées jamais regardées par le suivi d'office (`autoAt` absent), les plus prouvées d'abord.
    .index("by_kind_status_auto", ["kind", "status", "autoAt", "authorCount"])
    .index("by_last", ["lastSeenAt"]),

  // Les petits réseaux (convex/radarNaming) : par jour, ce que les recherches des tournures qui nomment un produit
  // ont rendu — le témoin de la méthode (les apps déjà suivies qu'elles retrouvent).
  radarNamingStats: defineTable({
    day: v.string(), // « 2026-11-13 », jour de Paris
    videos: v.number(), // vidéos lues
    small: v.number(), // dont celles de petits comptes
    known: v.array(v.object({ slug: v.string(), videos: v.number(), authors: v.array(v.string()) })),
  }).index("by_day", ["day"]),

  // Campagnes d'une place de marché où des marques paient des créateurs à la vue (convex/radarMarket). Chacune est
  // lue sur sa page publique (`nextReadAt` range la file), puis une IA dit quel produit elle promeut (`stage`).
  radarMarketCampaigns: defineTable({
    source: v.string(),
    campaignId: v.string(),
    url: v.string(),
    firstSeenAt: v.number(),
    nextReadAt: v.number(),
    // new : pas encore lue ; read : lue, pas encore jugée ; judged : son produit est dit.
    stage: v.union(v.literal("new"), v.literal("read"), v.literal("judged")),
    readAt: v.optional(v.number()),
    name: v.optional(v.string()),
    org: v.optional(v.string()),
    description: v.optional(v.string()),
    launchedAt: v.optional(v.number()),
    rateCents: v.optional(v.number()),
    creators: v.optional(v.number()),
    views: v.optional(v.number()),
    spentCents: v.optional(v.number()),
    handles: v.optional(v.array(v.string())), // comptes TikTok de ses meilleurs clips
    judgedAt: v.optional(v.number()),
    kind: v.optional(v.union(v.literal("app"), v.literal("software"), v.literal("game"), v.literal("other"))),
    product: v.optional(v.string()),
    productHandle: v.optional(v.string()),
    // La clé de l'app repérée qu'elle nourrit (radarMarketMath.marketCandidateKey), pour une app ou un logiciel.
    candidateKey: v.optional(v.string()),
  })
    .index("by_campaign", ["source", "campaignId"])
    .index("by_due", ["nextReadAt"])
    .index("by_stage", ["stage"])
    .index("by_candidate", ["candidateKey"]),

  // Apps vues dans les classements App Store (convex/radarStore). Chacune attend son contrôle TikTok : `nextCheckAt`
  // range la file (les apps récentes d'abord), `outcome` dit ce que le dernier contrôle a conclu.
  radarStoreApps: defineTable({
    storeId: v.string(),
    name: v.string(),
    artist: v.string(),
    genre: v.string(),
    released: v.string(), // « 2025-08-14 », vide si le classement ne la donne pas
    countries: v.array(v.string()),
    firstSeenAt: v.number(),
    lastSeenAt: v.number(),
    nextCheckAt: v.number(),
    checkedAt: v.optional(v.number()),
    outcome: v.optional(v.union(v.literal("network"), v.literal("none"), v.literal("known"), v.literal("unreadable"))),
    tag: v.optional(v.string()),
    tagVideos: v.optional(v.number()),
    creators: v.optional(v.number()),
  })
    .index("by_store", ["storeId"])
    .index("by_due", ["nextCheckAt"]),

  // Crédits consommés, par jour (Paris) et par poste : la dépense du mois.
  radarUsage: defineTable({
    day: v.string(), // « 2026-11-06 »
    month: v.string(), // « 2026-11 »
    poste: v.string(),
    credits: v.number(),
    calls: v.number(),
    errors: v.number(),
    usd: v.optional(v.number()), // dépense en dollars (l'analyse IA), hors crédits
    // Crédits par motif (relevés de comptes : premier, repli, trou, retard, coupure, sonde ; cf radarFreeMath.PaidReason).
    reasons: v.optional(v.record(v.string(), v.number())),
  })
    .index("by_month", ["month"])
    .index("by_day_poste", ["day", "poste"]),

  // ─── Garde-fou ANTI-FLOOD des notifications ────────────────────────────────
  // Une fenêtre de groupage OUVERTE, par (projet, type d'événement). Table de
  // TRAVAIL, pas d'historique : un document naît au front montant et est
  // SUPPRIMÉ par son flush.
  //
  // C'est l'EXISTENCE du document qui fait foi, jamais une comparaison de temps :
  // le flush lit et supprime dans la MÊME transaction (notifications.claimWindow),
  // donc une soumission qui arrive pile à la fermeture est soit incluse dans le
  // message groupé, soit à l'origine d'une nouvelle fenêtre — jamais perdue entre
  // les deux. La démonstration des deux ordonnancements est dans
  // lib/notification-window.test.ts. Logique pure : convex/notificationWindow.ts.
  notificationWindows: defineTable({
    projectId: v.id("projects"),
    // Type d'événement groupé. "submission" couvre soumission ET re-soumission :
    // c'est le même geste côté lecteur (une vidéo entre dans la file de validation).
    kind: v.string(),
    openedAt: v.number(),
    // ÉCHANTILLON des lignes tamponnées (plafonné, cf PENDING_CAP)…
    pending: v.array(v.string()),
    // …et le total RÉEL, jamais plafonné : le message annonce le vrai nombre et
    // n'affiche qu'un échantillon. Un décompte tronqué se lirait comme un total.
    pendingCount: v.number(),
  }).index("by_project_kind", ["projectId", "kind"]),

  // ─── DÉFIS — opérations exceptionnelles, limitées dans le temps ────────────
  // Un défi est attribué NOMINATIVEMENT (challengeParticipants) à un
  // sous-ensemble de créatrices, avec son propre matériel et son propre
  // compteur. Il ne remplace RIEN : les vidéos d'un défi sont des assignations
  // ordinaires (assignments.challengeId), validées par la même file et payées
  // par le même cycle. Le défi ajoute une PRIME par-dessus, jamais un régime à
  // part.
  //
  // ⚠️ Le score part de ZÉRO à l'ouverture et ne compte QUE les vidéos publiées
  // dans le cadre du défi. Aucun report d'historique — cf convex/challengeScore.
  challenges: defineTable({
    projectId: v.id("projects"),
    name: v.string(),
    /** Consigne libre affichée à la créatrice sous le titre. */
    description: v.optional(v.string()),
    /**
     * Objectif de vues — VALEUR LIBRE. Aucune valeur n'est privilégiée dans le
     * code : ni palier prédéfini, ni seuil « rond » traité à part. Le seul
     * contrôle est > 0 (une barre à 0 serait franchie par tout le monde à
     * l'ouverture, y compris par qui n'a rien publié).
     */
    targetViews: v.number(),
    /**
     * CUMULÉ : somme des vues de ses vidéos du défi.
     * UNIQUE : sa MEILLEURE vidéo doit atteindre la barre à elle seule.
     */
    mode: v.union(v.literal("cumulative"), v.literal("single")),
    /**
     * Récompense PAR GAGNANTE — jamais partagée entre elles (200 € × 3 = 600 €).
     * `cash` : `amount` est dû à CHAQUE gagnante.
     * `nature` : `libelle` (ex. « iPhone ») + `coutReel` = ce que l'objet nous
     * COÛTE, jamais son prix public et JAMAIS montré à la créatrice — copie
     * exacte du précédent bonusUnlocks, y compris l'absence de `coutReel` qui
     * s'affiche en tiret (un 0 se lirait « gratuit »).
     */
    reward: v.object({
      type: v.union(v.literal("cash"), v.literal("nature")),
      amount: v.optional(v.number()),
      libelle: v.optional(v.string()),
      coutReel: v.optional(v.number()),
    }),
    /**
     * Combien de gagnantes : la première (1), les N premières, ou toutes celles
     * qui franchissent. Objet discriminé plutôt qu'un nombre avec des sentinelles
     * (0 = toutes ?) — trois intentions distinctes, trois formes distinctes.
     */
    winnerRule: v.union(
      v.object({ kind: v.literal("first") }),
      v.object({ kind: v.literal("topN"), n: v.number() }),
      v.object({ kind: v.literal("all") }),
    ),
    /** Passée, plus aucune victoire n'est actée. Rien n'est versé si personne
     *  n'a franchi. Borne INCLUSIVE (cf challengeScore.newWinnersAt). */
    deadline: v.number(),
    /**
     * `draft` : en préparation, INVISIBLE des créatrices.
     * `active` : ouvert, visible des participantes, le score tourne.
     * `closed` : clos à la main par l'admin. La fin « de fait » (deadline
     * dépassée ou places prises) est DÉRIVÉE, pas stockée — un statut persisté
     * se désynchronise du jour où plus personne ne fait tourner le job.
     */
    status: v.union(
      v.literal("draft"),
      v.literal("active"),
      v.literal("closed"),
    ),
    /**
     * MATÉRIEL — la campagne de scripts dont le défi tire son texte, et les
     * briques IMPOSÉES. Toutes les participantes reçoivent le MÊME matériel :
     * le tirage anti-coordination est donc court-circuité (comboImposed), comme
     * pour « Rejouer ce script ». `hookBrickIds` accepte PLUSIEURS hooks (le
     * script d'un défi en propose souvent 2-3) ; ils sont servis en ROTATION,
     * par index de soumission. Un seul hook ⇒ combo unique, cas dégénéré.
     * Absent = défi sans script (vidéos modèles + instructions seulement).
     */
    /**
     * LE SCRIPT DU DÉFI — un seul texte, écrit d'une traite, le même pour toutes.
     *
     * Un défi empruntait une campagne et composait des briques (hooks en
     * rotation, flux, cta) : l'outillage de la production EN SÉRIE appliqué à
     * son exact inverse. Un défi est un coup et un texte ; il n'a ni rotation à
     * organiser, ni anti-coordination à contourner, ni combinaison à tracer.
     *
     * Absent = défi sans script (vidéos modèles + instructions seulement) : cas
     * réel, et la production y est refusée tant qu'il manque.
     */
    script: v.optional(v.string()),
    /**
     * ⚠️ HÉRITAGE — l'ancien matériel par briques. PLUS JAMAIS ÉCRIT.
     *
     * Conservé en LECTURE seule pour les défis créés avant la bascule : leur
     * script est reconstitué à la volée depuis ces briques (cf `getChallenge`)
     * et persisté dans `script` à la première sauvegarde. Le champ part au
     * resserrage, quand plus aucun document ne le porte — le retirer maintenant
     * ferait échouer la poussée de schéma sur les documents existants.
     */
    material: v.optional(
      v.object({
        campaignId: v.id("scriptCampaigns"),
        hookBrickIds: v.array(v.id("scriptBricks")),
        fluxBrickId: v.id("scriptBricks"),
        ctaBrickId: v.id("scriptBricks"),
      }),
    ),
    /**
     * MASQUÉ AUX CRÉATRICES — un défi qu'on ne peut pas supprimer.
     *
     * Un défi qui porte des vidéos publiées ou des victoires ne se supprime pas
     * (ses vidéos sont payées, le lien casserait). Mais on doit pouvoir le faire
     * DISPARAÎTRE de l'espace des créatrices et de la liste admin. Masquer ne
     * touche à aucun fait : ni vidéo, ni paie, ni victoire.
     */
    hiddenAt: v.optional(v.number()),
    /** Vidéos MODÈLES (liens) — même forme que assignments.modelVideos. */
    modelVideos: v.optional(
      v.array(
        v.object({
          id: v.string(),
          url: v.string(),
          title: v.optional(v.string()),
          note: v.optional(v.string()),
          addedAt: v.number(),
        }),
      ),
    ),
    /** Consignes de production, recopiées sur chaque assignation du défi. */
    instructions: v.optional(v.string()),
    /** Dossiers d'assets liés, recopiés sur chaque assignation du défi. */
    assetFolderIds: v.optional(v.array(v.id("assetFolders"))),
    /**
     * BARÈME des vidéos du défi. Distinct de celui de la production normale, et
     * c'est le point : `montantFixe` y vaut 0, donc les vidéos du défi forment
     * leur PROPRE groupe de paie (payoutGroupKey inclut montantFixe/
     * nbVideosCible/tauxCPM) et ne peuvent pas consommer le budget fixe des
     * vidéos ordinaires. Elles touchent CPM + paliers + la prime.
     */
    pricingId: v.id("pricings"),
    createdAt: v.number(),
    /** Horodatage de l'ouverture (draft → active) : borne basse du score. */
    openedAt: v.optional(v.number()),
    /**
     * Clôture MANUELLE par l'admin. Distinct de `deadline` : un défi peut être
     * clos AVANT son échéance. La fin RÉELLE est donc le premier des deux qui
     * arrive — c'est cette date qui ouvre la fenêtre de 7 jours pendant laquelle
     * la créatrice continue de voir le résultat.
     */
    closedAt: v.optional(v.number()),
    /**
     * CLASSEMENT D'ARRIVÉE — figé une seule fois, quand le défi se termine.
     *
     * ⚠️ Sans ce gel, le « classement final » continuerait de bouger après la
     * fin : les vues d'un post montent encore pendant des semaines, et une
     * créatrice pourrait remonter d'une place trois jours après la clôture. Un
     * classement d'arrivée qui change n'est pas un classement d'arrivée.
     *
     * Écrit par l'évaluation nocturne (ou la clôture manuelle) au premier
     * passage où le défi est terminé, puis JAMAIS réécrit. Absent = défi encore
     * en cours, l'écran rend le classement vivant.
     */
    finalRanking: v.optional(
      v.array(
        v.object({
          creatorId: v.id("creators"),
          name: v.string(),
          score: v.number(),
          videoCount: v.number(),
          rank: v.number(),
          crossed: v.boolean(),
        }),
      ),
    ),
    /** Instant du gel du classement d'arrivée. */
    finalRankingAt: v.optional(v.number()),
  })
    .index("by_project", ["projectId"])
    .index("by_project_status", ["projectId", "status"]),

  // ─── Qui VOIT le défi — le ciblage nominatif ──────────────────────────────
  // Table de jointure et non un tableau d'ids sur `challenges` : un défi doit
  // être visible AVANT qu'une participante ait produit quoi que ce soit, donc la
  // liste ne peut pas être dérivée des assignations. 1 row = 1 créatrice invitée.
  // Idempotence : (challengeId, creatorId) unique, imposée serveur.
  challengeParticipants: defineTable({
    projectId: v.id("projects"),
    challengeId: v.id("challenges"),
    creatorId: v.id("creators"),
    addedAt: v.number(),
  })
    .index("by_challenge", ["challengeId"])
    .index("by_creator", ["creatorId"])
    .index("by_challenge_creator", ["challengeId", "creatorId"]),

  // ─── VICTOIRES actées — 1 row = 1 gagnante d'1 défi ───────────────────────
  // Même nature que `bonusUnlocks` : la récompense est FIGÉE au moment où la
  // victoire est actée (type/montant/libellé/coût réel), si bien qu'éditer le
  // défi ensuite ne réécrit pas ce qui est dû.
  //
  // ⚠️ UNE VICTOIRE NE SE DÉ-ACQUIERT PAS TOUTE SEULE. Le score peut baisser
  // (vidéo retirée du défi), la barre peut être dépassée par une autre : rien de
  // tout cela ne reprend une victoire actée. Seul un geste ADMIN explicite
  // (`cancelledAt` + motif) le peut, et il est VERROUILLÉ dès que la prime est
  // versée — même règle que setPublicationWarmup, et pour la même raison :
  // annuler après versement ferait diverger l'écran de ce qui a été payé.
  challengeWins: defineTable({
    projectId: v.id("projects"),
    challengeId: v.id("challenges"),
    creatorId: v.id("creators"),
    /** Instant du RELEVÉ qui a constaté le franchissement (pas Date.now()). */
    wonAt: v.number(),
    /** Score AU MOMENT de la victoire — figé, c'est la preuve du départage. */
    scoreAtWin: v.number(),
    /** Rang d'attribution, 1-based, dans l'ordre où les places ont été prises. */
    position: v.number(),
    /** Récompense FIGÉE (copie du défi au moment de l'acte). */
    reward: v.object({
      type: v.union(v.literal("cash"), v.literal("nature")),
      amount: v.optional(v.number()),
      libelle: v.optional(v.string()),
      coutReel: v.optional(v.number()),
    }),
    /**
     * Devise de la prime — celle du barème du défi, FIGÉE à la victoire.
     * Absente ⇒ devise du projet (convex/payCurrency).
     */
    currency: v.optional(v.string()),
    /** Annulation ADMIN : la place est libérée, la prime n'est plus due. */
    cancelledAt: v.optional(v.number()),
    /** Motif OBLIGATOIRE à l'annulation (imposé serveur, pas au schéma). */
    cancelReason: v.optional(v.string()),
    /** Période "YYYY-MM" où la prime cash est due (cf periodOf). */
    attributionPeriod: v.string(),
    /** Marqueur « célébration vue » — UI seule, aucun euro (cf bonusUnlocks). */
    celebrationSeenAt: v.optional(v.number()),
  })
    .index("by_challenge", ["challengeId"])
    .index("by_creator", ["creatorId"])
    .index("by_project", ["projectId"])
    .index("by_challenge_creator", ["challengeId", "creatorId"]),
});
