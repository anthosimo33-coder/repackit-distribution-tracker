/**
 * COPIE des « i » explicatifs du hub Analytics — SOURCE UNIQUE.
 *
 * Un dashboard qu'on doit faire interpréter par quelqu'un n'est pas terminé :
 * chaque carte et chaque colonne au nom insuffisant porte une explication courte,
 * ouverte au clic sur l'icône « i ».
 *
 * Règles de rédaction NON négociables (vérifiées par explanations.test.ts) :
 *  - français simple, comme pour quelqu'un qui découvre le produit ;
 *  - trois phrases maximum ;
 *  - aucun tiret cadratin, aucun jargon, aucun terme anglais non traduit
 *    (« checkout » est toléré : c'est le mot employé partout dans l'app) ;
 *  - toujours dire À QUOI SERT le chiffre, pas seulement ce qu'il mesure.
 *
 * Centralisé ici (et non inline) pour rester relisable d'un bloc et testable.
 */

export const EXPLAIN = {
  // ─── Vue d'ensemble ────────────────────────────────────────────────────────
  clientsPayants:
    "Le nombre de personnes qui paient pour la première fois sur la période, compté chez Whop qui encaisse vraiment l'argent. Une personne qui reprend un abonnement après en avoir eu un n'est pas un nouveau client, mais son abonnement compte dans les abonnements. Les comptes de test de l'équipe en sont retirés.",
  valeurClient:
    "Tout ce qu'ont payé les abonnements pris sur ces semaines, renouvellements compris, divisé par les nouveaux clients. La valeur projetée ajoute les renouvellements à venir au taux observé chez ces mêmes abonnés. C'est ce qu'un client rapporte, à comparer à ce qu'il a coûté.",
  retourAcquisition:
    "Combien rapporte chaque euro payé aux créateurs pour gagner des clients : la valeur d'un client divisée par son coût d'acquisition. Sous 1, l'acquisition perd de l'argent. Il se lit sur quatre semaines au moins, parce qu'une vidéo coûte le jour où elle sort et que ses clients paient les jours suivants.",
  revenuNet:
    "L'argent qui reste une fois retirés les frais de Whop et de la banque, additionné sur toute la période. C'est ce que le projet gagne réellement, pas le prix affiché au client. Le symbole de la monnaie vient des paiements, il n'est jamais fixé à la main.",
  vuesPromoClient:
    "Combien de vues des vidéos promo il faut en moyenne pour obtenir un client payant. On n'utilise que les vidéos promo, car ce sont les seules qui parlent de l'app. Sert à mesurer l'efficacité de l'acquisition, pas à payer les créateurs.",
  margeNette:
    "Ce qui reste une fois les créateurs payés : le revenu net encaissé chez Whop, moins le coût créateurs converti dans la devise du revenu. C'est le seul chiffre qui répond à « est-ce que ça rapporte ». Il suit la période choisie en haut de page.",
  coutAcquisition:
    "Ce qu'on paie pour les vidéos promo divisé par le nombre de clients payants : le vrai coût pour gagner un client. Il additionne le fixe et le CPM des publications promo, plus la totalité du bonus de paliers. Le bonus y entre en entier parce qu'un palier ne se gagne que sur des vues promo : une vidéo de chauffe ne fait plus avancer le compteur, donc tout bonus débloqué a bien été gagné par de la promo.",
  coutComplet:
    "Toute la paie créateurs, plus les récompenses en nature déjà gagnées, divisées par le nombre de clients payants. Le warmup est inclus, parce que sans lui aucun compte ne peut publier de promo : c'est le vrai coût du système. Les récompenses promises mais pas encore gagnées n'y sont pas, ce sont des engagements et non des dépenses ; on les voit dans l'onglet Acquisition.",
  revenuParClient:
    "Le revenu net encaissé, divisé par le nombre de clients payants. Ce chiffre monte avec le temps parce que l'abonnement se renouvelle, alors que le coût d'acquisition n'est payé qu'une seule fois. Il est en euros et les deux coûts en dollars : on les regarde côte à côte, jamais soustraits.",
  rpmPromo:
    "Ce que mille vues promo rapportent, ce qu'elles coûtent, et l'écart entre les deux, qui est la marge par millier de vues. Les vues promo excluent les vidéos de chauffe, parce que les vidéos promo sont les seules qui mentionnent l'app. Ce chiffre monte avec le temps sans aucune vue nouvelle, puisque chaque renouvellement s'ajoute au même stock de vues déjà acquises : ce n'est pas un RPM publicitaire figé une fois la vue passée.",
  completionCheckout:
    "Sur cent personnes qui ouvrent l'écran de paiement, combien vont au bout et paient. Un taux bas veut dire que le paiement bloque quelque part. Ne compte que les personnes qui ont suivi toutes les étapes dans l'ordre.",
  visiteurs:
    "Le nombre de personnes qui ont ouvert le site sur la période choisie. Chaque personne n'est comptée qu'une fois par jour. Suit le sélecteur 7, 30 ou 90 jours en haut de page.",
  inscrits:
    "Le nombre de personnes qui ont créé un compte sur la période choisie. Chaque personne n'est comptée qu'une fois par jour. Suit le sélecteur 7, 30 ou 90 jours en haut de page.",
  detailParJour:
    "Une ligne par jour avec les chiffres clés, du plus récent au plus ancien. Sert à repérer d'un coup d'œil un pic ou un creux, comme la journée du 27 juillet. Les visiteurs, inscrits et checkouts viennent de PostHog (le funnel) ; les clients payants, les échecs de paiement et le revenu viennent de Whop, qui encaisse vraiment l'argent.",

  // ─── Parcours ──────────────────────────────────────────────────────────────
  tunnelVsAtteinte:
    "Le tunnel ne compte que les gens ayant franchi toutes les étapes dans l'ordre. L'atteinte brute compte tous ceux qui ont atteint une étape, même sans avoir franchi les précédentes. L'écart entre les deux révèle les visiteurs anonymes et les défauts de mesure.",
  ecartPaye:
    "L'atteinte brute compte tous les nouveaux abonnés de la période. Le tunnel ne garde que ceux dont chaque étape, de la visite au checkout, est mesurée dans la période : l'écart, ce sont surtout des clients inscrits avant son début ou dont une étape n'a pas été mesurée. Les renouvellements ne sont comptés ni d'un côté ni de l'autre, et le nombre de clients qui fait foi reste celui de Whop.",
  ouSePerdentCheckouts:
    "Ce que deviennent les personnes qui ouvrent le paiement sans payer. Chaque personne compte dans une seule ligne, donc le total est bien celui des non payeurs. Sert à voir si on perd les gens par abandon, par bascule vers le gratuit ou par échec de paiement.",
  parAppareil:
    "Compare le taux de paiement selon que la personne est dans un vrai navigateur ou dans une vue intégrée à une autre app. Une vue intégrée casse souvent le paiement. La comparaison ne porte que sur les checkouts où l'information est connue.",
  delaiPaiement:
    "Le temps entre l'ouverture du paiement et l'abonnement, chez ceux qui vont au bout. On le compare à l'ancien délai au bout duquel l'app abandonnait. Un abandon réglé sous la médiane coupe la majorité des paiements encore en cours.",
  whopSansAcces:
    "Chaque paiement encaissé doit donner un accès dans l'app. Ce compteur montre les paiements reçus chez Whop qui n'ont pas leur accès applicatif sur la fenêtre. Le webhook fonctionne bien aujourd'hui, donc un petit écart vient plutôt d'un décalage de synchro ou d'un paiement tout récent : c'est un contrôle de cohérence à garder, pas une alarme.",
  activation:
    "Ce que font les gens après leur inscription : chercher un compte, ajouter une cible, recevoir une alerte. Un client payant et un inscrit gratuit ne s'activent pas pareil, donc on les sépare. Ces étapes ne sont pas sur le chemin du paiement.",
  inscritsSansAcces:
    "Des personnes inscrites qui n'ont ni le plan gratuit ni un abonnement payant. Beaucoup se sont inscrites quand seul le paywall bloquant existait : elles ont vu le prix et n'ont jamais eu accès au produit. C'est le plus gros groupe du tableau, il mérite d'être suivi de près.",

  // ─── Santé produit ─────────────────────────────────────────────────────────
  premiereRecherche:
    "Parmi les gens qui ont payé, la part qui obtient un vrai résultat à sa toute première recherche. C'est le moment où un client neuf décide de rester ou de partir : s'il tombe sur un compte privé, introuvable ou une erreur, il a payé pour rien. Le délai dit combien de temps s'écoule entre l'accès ouvert et cette première recherche.",
  fiabiliteScans:
    "Sur tous les scans lancés, la part qui a échoué. Le scan est ce qui donne sa valeur au produit : s'il échoue en silence, la personne croit qu'il ne s'est rien passé. Le détail par raison est plus parlant que le taux global.",
  resultatsRecherche:
    "Ce que les gens obtiennent quand ils cherchent un compte : trouvé, privé, introuvable ou erreur. « Bloqués par le paywall » sont des gens qui ont saisi un nom et à qui l'app a demandé de payer avant de rien leur montrer : c'est un choix produit, pas un bug. Aide à voir combien butent sur le paywall avant tout résultat.",
  latencePercue:
    "Le temps d'attente ressenti pendant un scan, selon la taille du compte scanné. Si l'attente n'augmente pas avec la taille du compte, c'est de la file d'attente et pas du calcul. Regardez la médiane et le 9 sur 10 pour l'attente typique et le mauvais cas.",
  medianeP90:
    "La médiane, c'est l'expérience typique : la moitié des gens sont plus rapides, l'autre moitié plus lents. Le 9 sur 10, c'est le mauvais cas encore fréquent : neuf personnes sur dix vivent mieux que ça, une sur dix vit pire. Sur les scans de 1 000 à 10 000 abonnés, la médiane est de 8 secondes mais une personne sur dix attend plus de deux minutes.",
  pointsFriction:
    "Quelqu'un qui clique plusieurs fois de suite au même endroit en quelques secondes, comme on martèle un bouton d'ascenseur qui ne répond pas. C'est le signal de frustration le plus fiable, parce que personne ne clique cinq fois quand tout fonctionne.",

  // ─── Offres & tests ────────────────────────────────────────────────────────
  litigesRemboursements:
    "Un litige, c'est quand un client demande à sa banque d'annuler un paiement déjà encaissé, et un remboursement, c'est un paiement rendu volontairement. Ces montants sont déjà retirés du revenu net, parce qu'on ne les touchera pas. Répondre à un litige avant la date limite est prioritaire, car les frais de litige coûtent souvent plus cher que l'abonnement lui-même.",
  typesPaywall:
    "Les deux sortes de paywall que l'app affiche aujourd'hui, ce ne sont pas les variantes d'un test. Le paywall bloquant empêche d'accéder tant qu'on n'a pas payé. Le paywall d'appoint propose un supplément sans bloquer.",
  testAB:
    "Un test A/B compare deux offres pour décider laquelle garder ; les assignés sont les personnes tirées au sort dans un bras, pas celles qui ont vu le paywall, car une bonne moitié ne le verra jamais, les sessions dont le bras a été forcé à la main sont écartées ; les personnes dont le bras a changé en cours de route, parce que le bras était tiré deux fois, une fois par le navigateur avant la création du compte et une fois par le serveur au moment de la créer, sont rattachées à l'offre qu'elles ont réellement ouverte au moment de payer, et à défaut au seul bras des paywalls qu'elles ont vus, car ce sont surtout des acheteurs et les retirer faussait la comparaison au détriment d'un bras ; seules restent écartées celles qui ont ouvert les deux offres, vu les deux paywalls sans payer ou rien vu du tout, et leur nombre est affiché sous le tableau plutôt que retranché en silence. La complétion se lit sur les checkouts ouverts et sur eux seuls, jamais sur les assignés : c'est la part des gens qui, une fois le paiement ouvert, sont allés au bout ; les nouveaux clients excluent les renouvellements, puisque l'abonnement se resignale à chaque cycle et qu'un réabonné n'a rien décidé devant ce paywall ; les cibles par client ne comptent que celles ajoutées par un client après son paiement, donc ni le plan gratuit, ni ce qui précède l'abonnement, ni les gens qui n'ont jamais payé, et un bras qui n'envoie aucune cible affiche un tiret plutôt qu'un zéro, faute d'être mesuré. Le net par personne assignée rattache l'argent au bras grâce à la donnée déposée sur l'abonnement au moment du paiement, avec un second chemin par l'identifiant de la personne si la première manque, et se divise par les assignés parce que c'est le tirage au sort qui rend les deux bras comparables ; un net à 0,00 € peut signaler un paiement parti en litige, donc exclu tant que la banque n'a pas tranché ; ce net compte l'argent encaissé à date, ce qui avantage une offre payée en une fois tant que les renouvellements d'un abonnement ne sont pas tombés : le revenu projeté à J28 et J42 multiplie donc la conversion du bras par ce que rapporte en moyenne un abonnement de son offre à cette échéance, mesuré sur les abonnements assez anciens pour l'avoir atteinte, n'est pas calculé tant qu'il y en a moins de dix, et affiche ce nombre à côté, et un contrôle vérifie enfin que chaque taux reste sous 100 % et vaut bien le rapport des colonnes affichées, sachant que ce défaut de tirage a été corrigé côté serveur le 8 août 2026 à 10 h 24 UTC, si bien que les données d'avant ne se comparent pas à celles d'après, et que ce correctif a beaucoup réduit les bascules sans les supprimer, le compteur affiché sous le tableau disant combien il en reste aujourd'hui, seul chiffre à lire ici puisqu'un nombre figé dans cette note se périme sans que personne ne s'en aperçoive.",
  conversionParPaywall:
    "L'app a sept emplacements de paywall, mais la donnée actuelle n'en distingue que deux. Six sont subis (l'app bloque tant qu'on n'a pas payé), un seul est volontaire (un clic depuis le menu) et ne se compare jamais aux autres. Tant que l'app n'envoie pas l'identifiant de chaque paywall, on préfère un tiret à une conversion inventée.",
  economieOffre:
    "Pour chaque offre, ce qu'il reste après les frais sur un paiement, et par client sur un mois. Le taux de frais est mesuré, prix payé moins argent reçu, jamais supposé. Sert à comparer la rentabilité des offres entre elles.",
  planGratuit:
    "Les personnes qui prennent le plan gratuit, celles qui s'en servent vraiment, et celles qui passent ensuite au payant. « En ont fait usage » veut dire au moins une recherche, un scan ou une cible ajoutée. Un délai négatif veut dire que la personne avait déjà ouvert le paiement avant de prendre le gratuit.",
  coutCibles:
    "Ce que coûte réellement un scan, séparé entre le scan léger et le scan complet. Une cible gratuite ne déclenche que des scans légers, donc son coût suit ce tarif, en dollars, pas celui du scan complet réservé aux cibles payantes. Le chiffre vient du coût réel émis par l'app, pas d'une supposition.",

  // ─── Fiabilité ─────────────────────────────────────────────────────────────
  comptesInternes:
    "Les comptes de l'équipe, retirés de tous les chiffres pour ne pas gonfler les résultats. On les compte quand même ici, par transparence. L'exclusion vaut des deux côtés, côté PostHog et côté Whop.",
  gardeFous:
    "Des vérifications lancées à chaque synchro pour repérer un chiffre qui se contredit. Si deux sources donnent un total trop différent, le chiffre est masqué au lieu d'être montré faux. Un chiffre absent vaut mieux qu'un chiffre faux.",

  // ─── Acquisition ───────────────────────────────────────────────────────────
  troisCompteurs:
    "Quatre compteurs différents qu'il ne faut jamais additionner. Les totales servent à l'affichage et au suivi, les payables au fixe et au CPM, les promo à tous les taux de conversion parce que ce sont les seules vidéos qui mentionnent l'app, et les paliers au cumul qui débloque les bonus. Paliers et payables diffèrent sur une vidéo de chauffe quand même rémunérée : elle est payée, mais elle ne fait pas avancer le palier, parce qu'un bonus de vues ne se gagne que sur des vues de promo.",
  joursSolo:
    "Les jours où un seul créateur a publié : les seuls où on sait à qui attribuer un client, faute de lien tracké par créateur. Cette limite ne concerne que l'attribution PAR créateur. Les coûts globaux de la Vue d'ensemble, eux, divisent la paie par tous les clients et n'ont pas besoin d'attribuer chacun.",
  recompensesNature:
    "Les récompenses qui ne sont pas de l'argent : un téléphone, un ordinateur, une voiture. « Déjà dû » veut dire que le palier est franchi et que l'objet est à livrer, c'est une vraie dépense, comptée dans le coût complet du moteur mais jamais dans le coût par client. « Engagé » veut dire que la promesse existe mais que le palier n'est pas atteint : ce n'est pas encore une dépense, et les montants affichés sont ce que l'objet nous coûte, pas son prix en magasin.",
  efficaciteCreatrice:
    "La médiane prédit la prochaine vidéo, le taux de vidéos à succès prédit le volume du mois. La moyenne, elle, ne prédit rien, donc on ne l'affiche pas. Sert à repérer les créateurs réguliers plutôt que ceux à un seul coup de chance.",

  // ─── Rétention / churn ─────────────────────────────────────────────────────
  churnResilieExpire:
    "Résilié : la personne a annulé mais garde l'accès jusqu'à la fin de la période payée, elle peut encore revenir. Expiré : la période est finie, l'accès est perdu, c'est le vrai départ. On les sépare parce qu'une résiliation n'est pas encore une perte.",
  tauxResiliation:
    "Sur cent clients payants, combien ont annulé sur la période. Un taux qui monte annonce une perte de revenu à venir. Il ne compte que les annulations, pas encore les accès perdus.",
  delaiResiliation:
    "Le temps entre le premier paiement et l'annulation. Une médiane courte veut dire que les gens partent vite, souvent déçus dès le début. Le 9 sur 10 montre les départs les plus tardifs.",
  tauxRenouvellement:
    "Parmi les abonnements arrivés au bout d'une période, combien ont repayé. C'est ce qui dit si le produit retient vraiment. Sans ce chiffre, aucune projection de revenu ne tient.",
  churnParOffre:
    "Les annulations et les expirations par offre. Sert à voir si un prix retient mieux qu'un autre. À ne lire que quand chaque offre a assez d'abonnements arrivés à échéance.",
  churnAVenir:
    "Les clients qui vont perdre l'accès bientôt : ils ont annulé mais gardent l'accès jusqu'à la fin de leur période payée. Le chiffre projeté montre combien de clients payants il restera après ces départs. Tant que leur accès est valide, ils sont encore récupérables.",
  churnDetail:
    "Le détail de chaque annulation, du délai le plus court au plus long. Une annulation en quelques minutes veut dire que la personne a payé, n'a rien vu et a annulé, c'est un bug ; après des heures ou des jours, elle a eu accès et est partie quand même. L'accès exact côté app n'est pas mesuré ici, donc c'est le délai qui tranche.",
  projectionLtv:
    "Ce qu'un client rapporte sur toute sa vie : le net par paiement multiplié par le nombre moyen de paiements. C'est ce chiffre, comparé au coût d'acquisition, qui dit si le moteur est viable. Il reste un tiret tant que le renouvellement n'est pas mesurable.",
  // ─── Pays : ce qu'un client vaut, par marché ───────────────────────────────
  marcheClients:
    "Les personnes dont le tout premier paiement tombe dans la période choisie. Un renouvellement ne compte pas comme un client de plus. Chaque client reste rattaché au pays de son premier paiement, même s'il paie ensuite depuis ailleurs.",
  marcheCoutClient:
    "Ce que coûtent les créateurs qui visent ce marché, divisé par les clients gagnés dessus. Sert à savoir combien on paie pour gagner un client ici. Le marché visé est celui du compte et non le pays du créateur : un créateur serbe qui vise la France compte dans le coût de la France.",
  marchePanier:
    "Le revenu net divisé par le nombre de paiements encaissés. Ce n'est pas le prix du plan : un marché qui prend surtout l'offre la moins chère a un panier plus bas sans que rien n'aille mal.",
  marcheCycles:
    "Le nombre de paiements divisé par le nombre de clients gagnés, c'est à dire combien de fois un client paie en moyenne. Un chiffre proche de 1 veut dire que personne ne renouvelle. Les clients arrivés récemment n'ont pas eu le temps de renouveler et tirent ce chiffre vers le bas.",
  marcheValeur30:
    "Ce qu'un client gagné sur ce marché a rapporté 30 jours après son premier paiement. Elle ne compte que les clients qui ont vraiment cet âge, parce qu'un client de dix jours ne peut rien en dire. Le petit nombre gris à côté est l'effectif sur lequel elle est calculée.",
  marcheValeur90:
    "La même chose à 90 jours, l'horizon le plus loin que l'historique permette. C'est un plancher et non la valeur totale d'un client : un marché qui retient bien vaut davantage, mais on ne peut pas encore le prouver. Elle porte sur tous les clients du marché et pas seulement sur ceux de la période.",
  marcheSurvie:
    "La part des clients encore abonnés 30, 60 et 90 jours après leur arrivée. Elle explique pourquoi la valeur d'un marché décroche. Une résiliation ne compte que le jour où l'accès s'arrête vraiment, pas le jour où elle est demandée.",
  marcheCout:
    "Ce que les vidéos publiées sur ce marché ont coûté pendant la période, fixe et CPM compris. Le CPM continue de courir tant que le relevé ajoute des vues, donc une vidéo publiée il y a trois jours n'a pas fini de coûter. Le coût est en dollars et le revenu en euros, la conversion utilise le taux réglé sur le projet.",
  marcheRevenuNet:
    "L'argent qui reste une fois retirés les frais de Whop et les remboursements. Il est rattaché au pays de facturation du premier paiement du client. Un litige en cours n'est déduit que le jour où il est tranché.",
  marcheRetour:
    "Le revenu net divisé par le coût des créateurs : au dessus de 1, le marché rend plus qu'il ne prend. C'est un rapport sur la période et non une rentabilité à vie, car le revenu des clients gagnés maintenant continuera d'arriver après. Un marché sans aucune dépense n'a pas de retour et sa case reste vide.",
  marcheRemboursement:
    "Le nombre de jours avant qu'un client rapporte ce qu'il a coûté à gagner. C'est le chiffre qui tranche entre pousser un marché et l'arrêter. Jamais veut dire pas dans les 90 jours mesurés, pas jamais au sens absolu.",
  marcheQuadrant:
    "Chaque bulle est un marché, placé sur ce qu'un client y coûte et sur ce qu'il y rapporte à 90 jours. La diagonale est le seuil : au dessus, un client rapporte plus qu'il n'a coûté. Un marché sans aucun client n'y figure pas, faute d'avoir une valeur à porter en hauteur.",
  marcheCourbe:
    "Le revenu cumulé d'un client depuis son premier paiement, et en pointillé ce qu'il a coûté à gagner. La courbe franchit le pointillé le jour du remboursement. Chaque point a son propre effectif, donc la courbe n'est pas un groupe de clients suivi dans le temps mais la meilleure lecture possible à chaque âge.",
  marcheVuesPromo:
    "Les vues des posts promo publiés sur ce marché pendant la période. Le warmup est exclu : il ne parle pas de l'app et n'est pas payé, le compter gonflerait les vues sans rien vendre. Le marché est celui visé par le compte qui a publié.",
  marcheCout1000:
    "Ce que coûtent 1 000 vues promo sur ce marché : le coût promo des créateurs divisé par les vues promo, converti en euros au taux du projet. Il continue de bouger tant que le relevé ajoute des vues aux vidéos récentes.",
  marcheRpmAcquisition:
    "Ce que valent les clients gagnés sur la période, pour 1 000 vues promo. Chaque nouveau client compte pour la valeur à 30 jours d'un client de ce marché ; quand trop peu de clients ont cet âge, le panier moyen la remplace et la case est marquée comme estimée. C'est le chiffre à comparer au coût pour 1 000 vues.",
  marcheRpmEncaisse:
    "Le revenu net encaissé pendant la période, pour 1 000 vues promo. Il compte aussi les renouvellements de clients gagnés avant : il avantage les marchés anciens, et ne sert donc pas seul à décider.",
  marcheRetourAcquisition:
    "La valeur des clients gagnés divisée par le coût promo des créateurs. Au dessus de 1, les vues rapportent plus qu'elles ne coûtent. Au dessus de 2 avec au moins 20 clients, le marché est à accélérer ; sous 0,5, à couper, sauf si c'est le paiement qui casse.",
  marcheOuCaCasse:
    "La part des visiteurs qui ouvrent le checkout, puis la part des checkouts qui deviennent des clients, mesurées par PostHog sur le pays de connexion. Un marché dont l'audience ouvre le checkout mais ne paie pas a un problème de paiement, pas de marché : il passe en « Réparer » plutôt qu'en « Couper ».",
  paysResumeCout1000:
    "Ce que tu paies aux créateurs pour obtenir 1 000 vues promo, tous marchés confondus. Plus il est bas, moins les vues coûtent cher. Le warmup n'est compté ni dans le coût ni dans les vues, et le coût en dollars est converti en euros.",
  paysResumeRpmAcquisition:
    "Ce que valent les nouveaux clients gagnés sur la période, ramené à 1 000 vues promo. Chaque nouveau client compte pour ce qu'un client de son marché rapporte en moyenne pendant ses 30 premiers jours. C'est le chiffre à comparer au coût pour 1 000 vues : s'il est plus haut, les vues rapportent plus qu'elles ne coûtent.",
  paysResumeRetour:
    "Combien rapporte chaque euro donné aux créateurs : la valeur des nouveaux clients divisée par le coût promo. À ×1 on rentre dans ses frais, au dessus on gagne de l'argent, en dessous on en perd. Par exemple ×4 veut dire qu'un euro dépensé ramène quatre euros de clients.",
  paysResumeRpmEncaisse:
    "L'argent réellement encaissé sur la période (après frais Whop et remboursements), ramené à 1 000 vues promo, renouvellements de clients plus anciens compris : il n'est donc pas entièrement dû aux vidéos de la période. Il se lit à côté du RPM acquisition, qui ne regarde que les nouveaux clients, et ne se compare pas au « RPM business » de la page Paiements, qui divise le même revenu par les seules vues facturées (arrêtées à J+30 et plafonnées à 150 $ par vidéo) là où ce chiffre-ci prend toutes les vues de promo, payées ou non. Ici « que vaut mon audience », là-bas « que vaut ma dépense ».",
  paysDecision:
    "Chaque marché est rangé selon des règles fixes, écrites en haut de chaque colonne. Accélérer veut dire y mettre plus de créateurs, Réparer veut dire que les gens arrivent jusqu'au paiement mais ne paient pas, Couper veut dire que les vues coûtent bien plus qu'elles ne rapportent. Sous 30 euros dépensés, il est trop tôt pour juger.",
  marcheComposeur:
    "Un marché composé additionne le coût et le revenu de ses pays, et se lit ensuite comme une seule ligne. Un pays ne peut appartenir qu'à un seul marché, sinon son coût serait compté deux fois. Les marchés sont partagés par toute l'équipe, la bascule par pays ou par marché reste propre à votre écran.",
} as const;

export type ExplainKey = keyof typeof EXPLAIN;
