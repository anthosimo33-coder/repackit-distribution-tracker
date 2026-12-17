import { SiteFooter } from "@/components/careers/SiteFooter";
import { cn } from "@/lib/utils";
import { PrivacyContents, type PrivacySection } from "./PrivacyContents";
import styles from "./privacy.module.css";

/**
 * `/privacy` — ce que deviennent les données d'un visiteur du site, d'un
 * candidat, et d'un créateur dans son espace (`/app`, sur le web comme dans
 * l'app mobile, qui charge la même page). Maquette : canevas « Privacy policy ·
 * maquette » (14/12/2026). Sections créateur (05 à 07) ajoutées le 17/12/2026
 * avec les mêmes composants ; leurs tableaux n'ont pas de ligne d'en-tête
 * (`noHead`) pour que rien de nouveau ne descende sous 13 px.
 *
 * CE QUE LA PAGE AFFIRME, ET OÙ LE CODE LE TIENT — à relire à chaque changement
 * de ces fichiers :
 *
 * Visiteurs et candidats
 *  - champs du formulaire → `convex/careersMath.ts` (`APPLICATION_STEPS`) ;
 *  - base en Irlande → déploiement Convex (région aws-eu-west-1) ;
 *  - alerte Telegram sans e-mail ni téléphone → `buildJobApplicationMessage`
 *    (convex/notificationMessage.ts) et son test qui le vérifie ;
 *  - effacement deux ans après la candidature → `APPLICATION_RETENTION_DAYS`
 *    et la tâche quotidienne `careers.purgeOldApplications` ;
 *  - aucun outil de mesure d'audience sur les pages publiques ; le cookie de
 *    langue (i18n/locale-cookie.ts, 1 an) et l'animation d'ouverture
 *    (sessionStorage, components/public-home/EntranceGate.tsx).
 *
 * Créateurs (section 05, ACCOUNT)
 *  - nom et e-mail posés par l'équipe → table `creators` (convex/schema.ts),
 *    copie `portal.profil.identityHint` (messages/en.json) ;
 *  - mot de passe seulement haché → Convex Auth, fournisseur `Password`
 *    (Scrypt, @convex-dev/auth/providers/Password) ;
 *  - téléphone, moyen et coordonnées de paiement saisis par le créateur →
 *    `updateMyProfile` (convex/creators.ts), components/portal/screens/
 *    ProfilScreen.tsx ; vus par l'équipe → `getCreatorPayTerms`,
 *    `getProfileAsAdmin` (convex/creators.ts), convex/paymentsView.ts ;
 *  - langue et fuseau → `creators.locale` / `creators.timezone` ; rappels à
 *    l'heure locale → convex/emails.ts ;
 *  - comptes sociaux, photo de profil, warm-up → table `comptes` ;
 *  - contrat PDF déposé par l'équipe → convex/creatorContracts.ts ;
 *  - notes de l'équipe → `creators.adminNotes` ;
 *  - statistiques publiques des posts, paie qui en dépend → convex/
 *    tiktokInternal.ts, scrapeCreatorsViews.ts, apifyApi.ts
 *    (`fetchInstagramProfiles`), youtubeApi.ts ; paliers sur le cumul des vues
 *    (`creators.bonusPricingId`) ;
 *  - envoi raté : nom, taille, type du fichier, navigateur → `videoSendFailures`
 *    (convex/schema.ts), components/portal/use-report-send-failure.ts ;
 *  - vidéo effacée une fois le post en ligne → `confirmPublicationCore`
 *    (convex/assignments.ts) ; copie de lecture chez Cloudflare Stream →
 *    convex/cloudflareStream.ts ;
 *  - cookie de connexion de 90 jours → `SESSION_DURATION_MS` (convex/auth.ts)
 *    et `SESSION_COOKIE_MAX_AGE_S` (proxy.ts) ; projet ouvert en localStorage
 *    (components/portal/CreatorProjectProvider.tsx) ; aucun outil de mesure
 *    d'audience ni pixel chargé dans le navigateur ;
 *  - vidéos d'exemple lues au clic dans le lecteur de TikTok, Instagram ou
 *    YouTube → components/portal/ModelVideoEmbed.tsx,
 *    components/formats/VideoExample.tsx.
 *
 * Créateurs (section 06, CREATOR_SERVICES)
 *  - e-mails envoyés par Resend → convex/emailApi.ts (`RESEND_ENDPOINT`) ;
 *  - alerte Telegram : nom, missions, messages du créateur ; jamais d'e-mail ni
 *    de montant → convex/notificationMessage.ts et
 *    lib/notification-message.test.ts ;
 *  - Claude : images clés des vidéos (convex/mcpVideo.ts), fils de mission
 *    (convex/mcpFilMission.ts), messages du coach (convex/mcpCoach.ts) ; jamais
 *    les coordonnées de paiement → convex/mcpTools.ts ne sort que le TYPE de
 *    moyen ; « l'équipe relit avant envoi » → en-tête de mcpCoach.ts et
 *    consigne de l'outil `repondre_mission` (une consigne, pas une garde) ;
 *  - services de relevé : ils ne reçoivent que des liens publics →
 *    scrapeCreatorsViews.ts (URL du post), apifyApi.ts (URL du profil) ;
 *  - Google Drive pour le dépôt de fichiers, projet par projet →
 *    `projects.fileDropEnabled` (convex/fileDrop.ts, convex/snytchDrive.ts) ;
 *  - classement : le top 5, nom et gains du cycle ; hors du top 5, sa ligne ne
 *    sort pas → `TOP_VISIBLE` (convex/leaderboardView.ts), `projectLeaderboard`
 *    (convex/payments.ts) ;
 *  - lien de résultats pour une marque, nom facultatif, aucun montant →
 *    convex/publicShare.ts et lib/public-share.test.ts.
 *
 * Créateurs (section 07, suppression)
 *  - demande dans l'onglet Me, plus de mission, dernier paiement en fin de
 *    cycle, suppression sous 7 jours, annulation jusqu'au paiement →
 *    convex/accountDeletion.ts, convex/accountDeletionRules.ts
 *    (`DELETION_GRACE_MS`, `canCancelDeletion`), garde
 *    convex/accountDeletionGuard.ts, e2e/account-deletion.spec.ts ;
 *  - ce qui part et ce qui reste → `deleteCreator` (convex/creators.ts) :
 *    paiements au nom figé ; missions publiées, payées ou annulées
 *    (hors `DELETABLE_STATUSES`) avec leurs messages ; une mission annulée
 *    garde sa vidéo (`cancelAssignmentCore`, convex/assignments.ts) ;
 *    publications rattachées au pseudo ; connexion gardée si un autre projet
 *    l'utilise ; vidéos des missions non publiées en archive 30 jours →
 *    `DELETED_VIDEO_RETENTION_DAYS` (convex/assignmentVideo.ts).
 *
 * Une affirmation qui cesse d'être vraie se corrige ICI, et `UPDATED` change.
 */

/** Date de la dernière modification du texte. À changer avec lui. */
const UPDATED = "17 December 2026";

/** L'adresse des demandes (accès, effacement…). */
export const PRIVACY_EMAIL = "privacy@jarvia-creator-studio.com";
const [EMAIL_LOCAL, EMAIL_DOMAIN] = PRIVACY_EMAIL.split("@");

const SECTIONS: readonly PrivacySection[] = [
  { id: "who", n: "01", title: "Who we are" },
  { id: "apply", n: "02", title: "When you apply" },
  { id: "sees", n: "03", title: "Who else sees it" },
  { id: "keep", n: "04", title: "How long we keep it" },
  { id: "create", n: "05", title: "When you create", heading: "When you create with us" },
  {
    id: "handles",
    n: "06",
    title: "Who else handles it",
    heading: "Who else handles your account",
  },
  { id: "delete", n: "07", title: "Deleting your account" },
  { id: "visit", n: "08", title: "When you visit", heading: "When you visit the site" },
  { id: "rights", n: "09", title: "Your rights" },
  { id: "contact", n: "10", title: "Contact us" },
];

const ASKED = [
  ["Name, email, WhatsApp number", "To reply and set up a call."],
  ["Whether you live in the country", "The role is based there."],
  ["Your TikTok and Instagram accounts", "To watch the videos you've made."],
  ["Your experience managing creators", "To see where you'd start from."],
  [
    "Creators you'd bring, any exclusivity deal",
    "To plan your first month, and check you're free to take the role.",
  ],
  ["Why you", "To get to know you."],
] as const;

const SERVICES = [
  ["Convex", "Stores applications", "Ireland (EU)"],
  ["Vercel", "Runs this website", "United States"],
  ["Telegram", "Sends the team alert", "United Arab Emirates"],
  ["Anthropic", "Runs Claude", "United States"],
] as const;

/** Ce que garde l'espace créateur, et pourquoi. */
const ACCOUNT = [
  ["Your name and email", "Set by our team when we invite you. To sign you in and write to you."],
  ["Your password", "Stored only as a hash: nobody can read it, not even us."],
  ["Your phone number, if you add it", "So our team can reach you."],
  [
    "Your language and time zone",
    "To show the app in your language and send reminders at the right time of day.",
  ],
  [
    "How you want to be paid",
    "IBAN and account holder, PayPal email or wallet address. Our team sees them to pay you.",
  ],
  [
    "Your social accounts",
    "Handles, profile links and photos, and your warm-up progress. To plan your missions.",
  ],
  [
    "Your missions",
    "Scripts, dates, the videos you send, our feedback and your messages with us.",
  ],
  [
    "Your posts and their public stats",
    "Views, likes and other public counts, read from each platform. They set your pay and bonuses.",
  ],
  ["Your pay", "What you earn each cycle, and every payout we make."],
  ["Your contract", "The signed PDF, if we add one to your space."],
  ["Our notes", "Short notes our team keeps on your profile."],
  [
    "Uploads that fail",
    "The file's name, size and type, and the browser and device you used. To fix the problem.",
  ],
] as const;

const CREATOR_SERVICES = [
  ["Convex", "Stores your account, videos and contract", "Ireland (EU)"],
  ["Vercel", "Runs the site and your creator space", "United States"],
  ["Cloudflare", "Prepares your videos for playback", "United States"],
  ["Resend", "Sends our emails", "United States"],
  ["Telegram", "Sends our team alerts", "United Arab Emirates"],
  ["Anthropic", "Runs Claude", "United States"],
  ["ScrapeCreators", "Reads the public stats of your posts", "United States"],
  ["Apify", "Reads your public Instagram profile", "Czech Republic (EU)"],
  ["Google", "YouTube stats, and file drops on projects that use them", "United States"],
] as const;

/** Ce qui reste après la suppression d'un compte (cf `deleteCreator`). */
const KEPT = [
  [
    "Your payouts",
    "Each payout and what it paid for, under your name. Accounting law requires us to keep them.",
  ],
  [
    "Missions published, paid or cancelled",
    "With their script and messages, under your name. A cancelled mission also keeps the video you sent for it.",
  ],
  [
    "Your posts and their stats",
    "They're public posts, and stay listed under the account's handle.",
  ],
] as const;

const STORED = [
  ["Language cookie", "Remembers the language you chose, if you change it", "1 year"],
  ["Opening animation", "Your browser remembers you've already seen it", "Until you close the tab"],
  [
    "Server logs",
    "Vercel records your IP address and browser to keep the site secure",
    "A few days",
  ],
] as const;

const RIGHTS = [
  {
    label: "Show you the data we hold",
    icon: (
      <>
        <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
        <circle cx="12" cy="12" r="3" />
      </>
    ),
  },
  { label: "Correct it", icon: <path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4" /> },
  { label: "Delete it", icon: <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /> },
  { label: "Send you a copy", icon: <path d="M12 4v11M7 10l5 5 5-5M5 20h14" /> },
  {
    label: "Stop or limit using it",
    icon: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M8 12h8" />
      </>
    ),
  },
  { label: "Withdraw your application", icon: <path d="M9 14l-5-5 5-5M4 9h11a5 5 0 010 10h-3" /> },
] as const;

const SHORT = [
  "No trackers on this site.",
  "Our database is in the EU.",
  "A person reads every application. Software never decides.",
  "Ask, and we delete your application.",
  "Delete your creator account from the app.",
] as const;

function Check() {
  return (
    <span className={styles.ok} aria-hidden>
      <svg viewBox="0 0 24 24">
        <path d="M5 12.5l4.5 4.5L19 7.5" />
      </svg>
    </span>
  );
}

function Arrow() {
  return (
    <svg className={styles.arr} viewBox="0 0 24 24" aria-hidden>
      <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  );
}

function Section({ s, children }: { s: PrivacySection; children: React.ReactNode }) {
  return (
    <section id={s.id} className={styles.sec} aria-labelledby={`${s.id}-t`}>
      <p className={cn(styles.mono, styles.num)} aria-hidden>
        {s.n}
      </p>
      <h2 id={`${s.id}-t`} className={cn(styles.disp, styles.h2)}>
        {s.heading ?? s.title}
      </h2>
      {children}
    </section>
  );
}

/** Un tableau à deux colonnes, sans ligne d'en-tête : la donnée, puis pourquoi. */
function Pairs({ rows }: { rows: readonly (readonly [string, string])[] }) {
  return (
    <dl className={cn(styles.tbl, styles.noHead)}>
      {rows.map(([what, why]) => (
        <div key={what} className={styles.row}>
          <dt className={styles.k}>{what}</dt>
          <dd className={styles.v}>{why}</dd>
        </div>
      ))}
    </dl>
  );
}

export function PrivacyPage() {
  const [who, apply, sees, keep, create, handles, del, visit, rights, contact] = SECTIONS;
  return (
    <div className={styles.page}>
      <div className={styles.wrap}>
        <header className={styles.hero}>
          <div>
            <p className={cn(styles.mono, styles.lab)}>Privacy · Updated {UPDATED}</p>
            <h1 className={cn(styles.disp, styles.h1)}>Privacy, in plain words.</h1>
            <p className={styles.lead}>
              What we collect, why, who sees it, and how to have it deleted.
            </p>
          </div>
          <ul className={styles.short} aria-label="The short version">
            {SHORT.map((line) => (
              <li key={line}>
                <Check />
                {line}
              </li>
            ))}
          </ul>
        </header>

        <div className={styles.body}>
          <PrivacyContents sections={SECTIONS} />

          <div className={styles.text}>
            <Section s={who}>
              <p className={styles.txt}>
                Jarvia is an app studio: we build apps and grow them with a network of creators.
                This page covers what happens to your personal data when you visit this website,
                apply for a job with us, or create with us from your creator space, on the web or
                in our mobile app.
              </p>
              <p className={styles.txt}>
                The company responsible for it is <b>Jarvia Studio SAS</b>, registered in France.
              </p>
            </Section>

            <Section s={apply}>
              <p className={styles.txt}>
                The form asks for the following, and we use it for one thing only: reviewing your
                application.
              </p>
              <dl className={styles.tbl}>
                <div className={cn(styles.row, styles.head)} aria-hidden>
                  <span>What we ask</span>
                  <span>Why</span>
                </div>
                {ASKED.map(([what, why]) => (
                  <div key={what} className={styles.row}>
                    <dt className={styles.k}>{what}</dt>
                    <dd className={styles.v}>{why}</dd>
                  </div>
                ))}
              </dl>
              <p className={styles.txt}>
                Legal basis: you asked us to consider you for a role, a step towards a possible
                contract (GDPR, Article 6(1)(b)). No marketing emails, no mailing lists.
              </p>
            </Section>

            <Section s={sees}>
              <p className={styles.txt}>
                Your application goes straight into our database, and from there to the people who
                hire.
              </p>
              <div className={styles.flow}>
                <div className={styles.node}>
                  <p className={styles.nt}>Your application</p>
                  <p className={styles.ns}>Sent from this site</p>
                </div>
                <Arrow />
                <div className={styles.node}>
                  <p className={styles.nt}>Our database</p>
                  <p className={styles.ns}>Convex · Ireland, EU</p>
                </div>
                <Arrow />
                <div className={cn(styles.node, styles.me)}>
                  <p className={styles.nt}>Our team</p>
                  <p className={styles.ns}>The people who hire</p>
                </div>
              </div>
              <div className={styles.branch}>
                <div className={styles.note}>
                  <p className={cn(styles.mono, styles.lbl)}>Telegram alert</p>
                  <p>
                    A short message in our private team group: your name, the role, your accounts
                    and your multiple-choice answers. <b>Never your email or phone number.</b>
                  </p>
                </div>
                <div className={styles.note}>
                  <p className={cn(styles.mono, styles.lbl)}>Claude, by Anthropic</p>
                  <p>
                    An AI assistant that helps us read and sort applications.{" "}
                    <b>A person on our team makes every decision.</b>
                  </p>
                </div>
              </div>
              <dl className={styles.tbl}>
                <div className={cn(styles.row, styles.c3, styles.head)} aria-hidden>
                  <span>Service</span>
                  <span>What it does</span>
                  <span>Based in</span>
                </div>
                {SERVICES.map(([name, does, where]) => (
                  <div key={name} className={cn(styles.row, styles.c3)}>
                    <dt className={styles.k}>{name}</dt>
                    <dd className={styles.v}>{does}</dd>
                    <dd className={cn(styles.v, styles.where)}>{where}</dd>
                  </div>
                ))}
              </dl>
              <p className={styles.txt}>
                We never sell your data or use it for advertising. Services outside the EU get only
                what they need, under the European Commission&apos;s standard contractual clauses.
              </p>
            </Section>

            <Section s={keep}>
              <div className={styles.time}>
                {/* La frise est dessinée par les étapes elles-mêmes (points et traits en CSS). */}
                <ol className={styles.steps}>
                  <li>
                    <p className={styles.mono}>Day 0</p>
                    <p>You apply</p>
                  </li>
                  <li>
                    <p className={styles.mono}>Within 24 hours</p>
                    <p>We reply</p>
                  </li>
                  <li>
                    <p className={styles.mono}>2 years after you apply</p>
                    <p>Deleted for good</p>
                  </li>
                </ol>
              </div>
              <p className={styles.txt}>
                We keep your application for two years after you apply, in case another role fits
                you. Then it&apos;s deleted automatically. Want it gone sooner? Ask, and we delete it
                within a month.
              </p>
            </Section>

            <Section s={create}>
              <p className={styles.txt}>
                Your creator space is where you get your missions, send your videos and follow your
                pay. It works the same on the web and in our mobile app. Here is what it keeps, and
                why.
              </p>
              <Pairs rows={ACCOUNT} />
              <p className={styles.txt}>
                Your video stays with us only until your post is live. Once it&apos;s published, we
                delete the file: the public post is what counts.
              </p>
              <p className={styles.txt}>
                On your phone or computer, we keep only what the app needs to work: a sign-in cookie
                that lasts 90 days, your language, and the project you last opened.{" "}
                <b>No analytics, no advertising trackers.</b> If you play an example video from
                TikTok, Instagram or YouTube, it plays in that platform&apos;s own player, under
                its own rules.
              </p>
              <p className={styles.txt}>
                Legal basis: our agreement with you. We need this to give you missions and pay you
                (GDPR, Article 6(1)(b)). Pay records are also kept because accounting law requires
                it (Article 6(1)(c)).
              </p>
            </Section>

            <Section s={handles}>
              <p className={styles.txt}>
                Your account lives in our database. A few services help us run it, and each gets
                only what its job needs.
              </p>
              <dl className={cn(styles.tbl, styles.noHead)}>
                {CREATOR_SERVICES.map(([name, does, where]) => (
                  <div key={name} className={cn(styles.row, styles.c3)}>
                    <dt className={styles.k}>{name}</dt>
                    <dd className={styles.v}>{does}</dd>
                    <dd className={cn(styles.v, styles.where)}>{where}</dd>
                  </div>
                ))}
              </dl>
              <p className={styles.txt}>
                Telegram carries short alerts to our private team group: your name, your missions
                and how they&apos;re going, and the messages you send us on a mission.{" "}
                <b>Never your email or what you&apos;re paid.</b>
              </p>
              <p className={styles.txt}>
                Claude, an AI assistant by Anthropic, helps us review your videos and messages and
                draft our replies. <b>Our team reads every message before it goes out</b>, and
                Claude never sees your payment details.
              </p>
              <p className={styles.txt}>
                The services that read your stats only receive links to your public posts and
                profiles. We never sell your data or use it for advertising.
              </p>
              <p className={styles.txt}>
                Other creators on your project see a ranking for the current pay cycle: the top
                five, with each name and what they earned. Below the top five, nobody else sees your
                line. We may also show a brand we work for how its videos perform, through a private
                link: the posts and their views, with or without your name.{" "}
                <b>Never what you&apos;re paid.</b>
              </p>
            </Section>

            <Section s={del}>
              <p className={styles.txt}>
                You can delete your account yourself, from the Me tab. Here&apos;s what happens.
              </p>
              <div className={styles.flow}>
                <div className={styles.node}>
                  <p className={styles.nt}>You ask</p>
                  <p className={styles.ns}>In the Me tab</p>
                </div>
                <Arrow />
                <div className={styles.node}>
                  <p className={styles.nt}>Your last payout</p>
                  <p className={styles.ns}>At the end of your pay cycle</p>
                </div>
                <Arrow />
                <div className={cn(styles.node, styles.me)}>
                  <p className={styles.nt}>Account deleted</p>
                  <p className={styles.ns}>Within 7 days of that payout</p>
                </div>
              </div>
              <p className={styles.txt}>
                From the moment you ask, you get no new missions. We pay what you&apos;re owed at
                the end of your current pay cycle, as usual. Changed your mind? You can cancel until
                the day of that payout.
              </p>
              <p className={styles.txt}>
                Then your account and your data are deleted: your profile, payment details, social
                accounts, contract, and the missions you never published. Videos from those missions
                are kept 30 days in case of a mistake, then deleted for good. If you also work on
                another project with us, your login stays for that one.
              </p>
              <p className={styles.txt}>A few things stay, and here&apos;s why:</p>
              <Pairs rows={KEPT} />
            </Section>

            <Section s={visit}>
              <p className={styles.txt}>
                No analytics, no ad pixels, no third-party cookies. Only three small things, all
                needed for the site to work:
              </p>
              <dl className={styles.tbl}>
                <div className={cn(styles.row, styles.c3, styles.head)} aria-hidden>
                  <span>What</span>
                  <span>Why</span>
                  <span>How long</span>
                </div>
                {STORED.map(([what, why, howLong]) => (
                  <div key={what} className={cn(styles.row, styles.c3)}>
                    <dt className={styles.k}>{what}</dt>
                    <dd className={styles.v}>{why}</dd>
                    <dd className={cn(styles.v, styles.when)}>{howLong}</dd>
                  </div>
                ))}
              </dl>
              <p className={styles.txt}>
                That&apos;s why there&apos;s no cookie banner: nothing here tracks you.
              </p>
            </Section>

            <Section s={rights}>
              <p className={styles.txt}>Wherever you live, you can ask us to:</p>
              <ul className={styles.rights}>
                {RIGHTS.map((r) => (
                  <li key={r.label} className={styles.right}>
                    <svg viewBox="0 0 24 24" aria-hidden>
                      {r.icon}
                    </svg>
                    {r.label}
                  </li>
                ))}
              </ul>
              <p className={styles.txt}>
                Write to us from the address you applied with, or the one on your creator account,
                so we know it&apos;s you. We answer within one month. You can also complain to the
                CNIL, the French data protection authority, at{" "}
                <a className={styles.inline} href="https://www.cnil.fr" rel="noreferrer">
                  cnil.fr
                </a>
                .
              </p>
            </Section>

            <Section s={contact}>
              <div className={styles.mail}>
                <div className={styles.mailText}>
                  <p className={cn(styles.mono, styles.lbl)}>Questions, requests, mistakes</p>
                  {/* Coupure permise après « @ » : sur téléphone, l'adresse tient en deux lignes nettes. */}
                  <p className={styles.addr}>
                    {EMAIL_LOCAL}@<wbr />
                    {EMAIL_DOMAIN}
                  </p>
                </div>
                <a className={styles.btn} href={`mailto:${PRIVACY_EMAIL}`}>
                  Email us
                  <svg viewBox="0 0 24 24" aria-hidden>
                    <path d="M5 12h14M13 6l6 6-6 6" />
                  </svg>
                </a>
              </div>
              <p className={styles.txt}>When we change this page, the date at the top changes too.</p>
            </Section>
          </div>
        </div>
      </div>
      <SiteFooter current="privacy" />
    </div>
  );
}
