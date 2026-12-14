import { SiteFooter } from "@/components/careers/SiteFooter";
import { cn } from "@/lib/utils";
import { PrivacyContents, type PrivacySection } from "./PrivacyContents";
import styles from "./privacy.module.css";

/**
 * `/privacy` — ce que deviennent les données d'un visiteur du site et d'un
 * candidat. Maquette : canevas « Privacy policy · maquette » (14/12/2026).
 *
 * CE QUE LA PAGE AFFIRME, ET OÙ LE CODE LE TIENT — à relire à chaque changement
 * de ces fichiers :
 *  - champs du formulaire → `convex/careersMath.ts` (`APPLICATION_STEPS`) ;
 *  - base en Irlande → déploiement Convex (région aws-eu-west-1) ;
 *  - alerte Telegram sans e-mail ni téléphone → `buildJobApplicationMessage`
 *    (convex/notificationMessage.ts) et son test qui le vérifie ;
 *  - effacement deux ans après la candidature → `APPLICATION_RETENTION_DAYS`
 *    et la tâche quotidienne `careers.purgeOldApplications` ;
 *  - aucun outil de mesure d'audience sur les pages publiques ; le cookie de
 *    langue (i18n/locale-cookie.ts, 1 an) et l'animation d'ouverture
 *    (sessionStorage, components/public-home/EntranceGate.tsx).
 * Une affirmation qui cesse d'être vraie se corrige ICI, et `UPDATED` change.
 */

/** Date de la dernière modification du texte. À changer avec lui. */
const UPDATED = "14 December 2026";

/** L'adresse des demandes (accès, effacement…). */
export const PRIVACY_EMAIL = "privacy@jarvia-creator-studio.com";
const [EMAIL_LOCAL, EMAIL_DOMAIN] = PRIVACY_EMAIL.split("@");

const SECTIONS: readonly PrivacySection[] = [
  { id: "who", n: "01", title: "Who we are" },
  { id: "apply", n: "02", title: "When you apply" },
  { id: "sees", n: "03", title: "Who else sees it" },
  { id: "keep", n: "04", title: "How long we keep it" },
  { id: "visit", n: "05", title: "When you visit", heading: "When you visit the site" },
  { id: "rights", n: "06", title: "Your rights" },
  { id: "contact", n: "07", title: "Contact us" },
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
  "Your application is stored in the EU.",
  "A person reads it. Software never decides.",
  "Ask, and we delete it.",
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

export function PrivacyPage() {
  const [who, apply, sees, keep, visit, rights, contact] = SECTIONS;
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
                This page covers what happens to your personal data when you visit this website or
                apply for a job with us.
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
                Write to us from the address you applied with, so we know it&apos;s you. We answer
                within one month. You can also complain to the CNIL, the French data protection
                authority, at{" "}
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
