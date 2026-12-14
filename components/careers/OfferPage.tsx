import Link from "next/link";
import { BrandMark } from "@/components/brand/BrandMark";
import { CAREER_PAY, type CareerRole } from "./roles";
import { ApplyForm } from "./ApplyForm";
import s from "./offer.module.css";

/**
 * L'OFFRE Country Manager d'un pays — le texte validé le 14/12/2026, le même
 * pour les quatre pays (seuls le pays et la langue changent), mis en page
 * comme la maquette (planches Main et OffreMobile).
 *
 * Composant SERVEUR, sans état : la seule valeur vivante est `views` (les vues
 * de l'app en vitrine, lues au prérendu par la page). Sans elle, la phrase
 * perd sa proposition « : 16.6M views so far » et reste juste — jamais un zéro.
 *
 * Postuler : sur ordinateur, le formulaire est en bas de cette page (#apply) ;
 * sur téléphone, c'est un parcours plein écran (`/careers/<poste>/apply`).
 */
export function OfferPage({ role, views }: { role: CareerRole; views: string | null }) {
  const applyPath = `/careers/${role.slug}/apply`;
  return (
    <div className={s.offer}>
      <span aria-hidden className={s.dots} />
      <span aria-hidden className={s.glow} />

      <main className={s.main}>
        <header className={s.header}>
          <div className={s.chips}>
            <span className={s.chip}>
              <span aria-hidden className={s.flag} data-flag={role.flag} />
              Remote, from {role.countryPhrase}
            </span>
            <span className={s.chip}>
              <span aria-hidden className={s.open} />
              Open now
            </span>
          </div>
          <h1 className={`${s.disp} ${s.title}`}>
            <span className={s.titleLine}>Country</span>{" "}
            <span className={s.titleLine}>Manager</span>{" "}
            <span className={s.titleLine}>· {role.countryName}</span>
          </h1>

          <div className={s.headGrid}>
            <p className={s.lead}>
              Jarvia is an app studio. We build apps and grow them with our own creators on TikTok and Instagram
              {views !== null ? (
                <>
                  :{" "}
                  <b>
                    <span aria-hidden className={s.liveDot} />
                    {views} views
                  </b>{" "}
                  so far.
                </>
              ) : (
                "."
              )}{" "}
              In France, we know what works. In {role.countryPhrase}, we need you.
            </p>

            <article className={s.mesh} aria-labelledby="offer-pay">
              <Grain id="offer-grain" />
              <div className={s.mh}>
                <span className={s.mic} aria-hidden>
                  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M3 7a2 2 0 0 1 2-2h12v4M3 7v11a2 2 0 0 0 2 2h15V9H5a2 2 0 0 1-2-2zM16 14.5h.01" />
                  </svg>
                </span>
                <h2 id="offer-pay">Pay</h2>
              </div>
              <div className={s.pay}>
                <p className={s.payMain}>
                  <span className={s.payFixed}>{CAREER_PAY.fixedPerMonth}</span>
                  <span className={s.payUnit}>fixed per month,</span>
                </p>
                <p className={s.payPlus}>plus {CAREER_PAY.perThousandViews} per 1,000 views made by your creators.</p>
              </div>
              <ApplyLinks path={applyPath} wide />
            </article>
          </div>
        </header>

        <section className={`${s.cardRow} ${s.cardRowFirst}`}>
          <article className={`${s.card} ${s.grow7}`} aria-labelledby="offer-do">
            <h2 id="offer-do" className={s.ttl}>
              What you&apos;ll do
            </h2>
            <div className={s.doGrid}>
              <ol className={s.rows}>
                {DO.map((text, i) => (
                  <li key={text} className={s.row}>
                    <span className={s.num}>{String(i + 1).padStart(2, "0")}</span>
                    <p>{text}</p>
                  </li>
                ))}
              </ol>
              <div className={s.tile} aria-hidden>
                <div className={s.dm}>
                  {DOTS.map((k, i) => (
                    <i key={i} data-k={k} />
                  ))}
                </div>
              </div>
            </div>
          </article>

          <article className={`${s.card} ${s.grow5}`} aria-labelledby="offer-get">
            <h2 id="offer-get" className={s.ttl}>
              What you get
            </h2>
            <ul className={s.rows}>
              <li className={s.row}>
                <span className={s.ico} aria-hidden>
                  <BrandMark size={28} className="rounded-[8px]" />
                </span>
                <p>Jarvia, our platform to run your whole team: missions, scripts, view tracking, payouts.</p>
              </li>
              <li className={s.row}>
                <span className={s.ico} aria-hidden>
                  <svg viewBox="0 0 24 24">
                    <path d="M5 20V11M12 20V5M19 20v-6" />
                  </svg>
                </span>
                <p>All our data on what works and what doesn&apos;t, with the scripts proven in France.</p>
              </li>
              <li className={s.row}>
                <span className={s.ico} aria-hidden>
                  <svg viewBox="0 0 24 24">
                    <path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3.5 17.5l3 3 5.8-5.8a4 4 0 0 0 5.4-5.4l-2.4 2.4-2.6-.6-.6-2.6z" />
                  </svg>
                </span>
                <p>Any extra tool you need, paid by us.</p>
              </li>
            </ul>
          </article>
        </section>

        <section className={s.cardRow}>
          <article className={`${s.card} ${s.contract} ${s.grow5c}`} aria-label="Contract">
            <h3>A first month, then 3 months renewable, terms renegotiated if needed.</h3>
            <div className={s.seg2} aria-hidden>
              <span />
              <span />
            </div>
            <p className={s.equity}>
              For someone who really delivers:
              <span className={s.up}>
                <svg viewBox="0 0 24 24" aria-hidden>
                  <path d="M7 17L17 7M8 7h9v9" />
                </svg>
                up to equity.
              </span>
            </p>
          </article>

          <article className={`${s.card} ${s.grow7}`} aria-labelledby="offer-you">
            <h2 id="offer-you" className={s.ttl}>
              You
            </h2>
            <ul className={s.rows}>
              {[
                `Live in ${role.countryPhrase} and speak ${role.language} natively.`,
                "Know TikTok and Instagram there: the trends, the humour, how people talk.",
                "Know creators, or know where to find them.",
                "Like numbers as much as videos.",
              ].map((text) => (
                <li key={text} className={`${s.row} ${s.rowCheck}`}>
                  <span className={s.ok} aria-hidden>
                    <svg viewBox="0 0 24 24">
                      <path d="M5 12.5l4.5 4.5L19 7.5" />
                    </svg>
                  </span>
                  <p>{text}</p>
                </li>
              ))}
              <li className={`${s.row} ${s.rowCheck}`}>
                <span className={`${s.ok} ${s.okBonus}`} aria-hidden>
                  <svg viewBox="0 0 24 24">
                    <path d="M12 5v14M5 12h14" />
                  </svg>
                </span>
                <p>
                  <b className={s.bonus}>Bonus:</b>{" "}
                  you&apos;ve managed creators before.
                </p>
              </li>
            </ul>
          </article>
        </section>

        <div className={s.ban} role="note">
          <span className={s.bic} aria-hidden>
            <svg viewBox="0 0 24 24">
              <path d="M7 17L17 7M8 7h9v9" />
            </svg>
          </span>
          <p>Long term, performance first: hire fast, fire fast. When the results are there, we pay very well.</p>
          <ApplyLinks path={applyPath} wide />
        </div>
      </main>

      {/* Le formulaire, en bas de l'offre — ordinateur seulement : le téléphone
          a son parcours plein écran. */}
      <div className="hidden lg:block">
        <ApplyForm role={role} variant="embedded" />
      </div>
    </div>
  );
}

/** « Apply » : ancre vers le formulaire sur ordinateur, parcours plein écran sur téléphone. */
function ApplyLinks({ path, wide = false }: { path: string; wide?: boolean }) {
  const arrow = (
    <svg viewBox="0 0 24 24" aria-hidden>
      <path d="M12 5v14M6 13l6 6 6-6" />
    </svg>
  );
  return (
    <>
      <a href="#apply" className={`${s.wp} ${s.onDesktop}`}>
        Apply
        {arrow}
      </a>
      <Link href={path} prefetch className={`${s.wp} ${s.onPhone} ${wide ? s.wpWide : ""}`}>
        Apply
        {arrow}
      </Link>
    </>
  );
}

/** Le grain de la carte « mesh » (bruit fractal en surimpression). */
function Grain({ id }: { id: string }) {
  return (
    <svg className={s.grain} aria-hidden>
      <filter id={id}>
        <feTurbulence type="fractalNoise" baseFrequency=".85" numOctaves="3" stitchTiles="stitch" />
        <feColorMatrix type="saturate" values="0" />
      </filter>
      <rect width="100%" height="100%" filter={`url(#${id})`} />
    </svg>
  );
}

const DO = [
  "Recruit 5 to 8 creators in your first month and get them posting for at least 15 days.",
  "Manage them day to day. It takes some time every day, not hours.",
  "Build posting calendars from the data, and decide who stays and who joins.",
  "Go after views that sell. We measure which ones do, and you get those numbers.",
];

/** 8 rangées de 15 : les 5 premières pleines (l'équipe du premier mois), 3 à venir. */
const DOTS = Array.from({ length: 120 }, (_, i) => (i < 75 ? "a" : "p"));
