import type { ShowcasePulse } from "@/convex/showcasePulseMath";
import type { ShowcaseResults } from "@/convex/showcaseResultsMath";
import { cn } from "@/lib/utils";
import { PlatformLabel } from "@/components/PlatformLogo";
import teamAppDesktop from "@/public/careers/team-app-desktop.webp";
import teamAppPhone from "@/public/careers/team-app-phone.webp";
import { CAREER_ROLES } from "./roles";
import {
  changesCalendar,
  countriesSentence,
  formatCompactViews,
  formatMoney,
  viewsChart,
} from "./CareersMath";
import { CareersAppsRail } from "./CareersAppsRail";
import { CareersCulture } from "./CareersCulture";
import { CareersGem, CareersGrain } from "./CareersOrnaments";
import { CareersRoles } from "./CareersRoles";
import { SiteFooter } from "./SiteFooter";
import styles from "./careers.module.css";

/**
 * PAGE `/careers` — « We're hiring ». Fidèle aux maquettes validées
 * (ordinateur 1440, téléphone 390). Chiffres LIVE uniquement : vues, CPM et coût
 * d'acquisition de la vitrine ; vues par jour et changements de Jarvia ; paie
 * et nombre de postes depuis `roles.ts`. Une source absente retire son bloc.
 */
export function CareersPage({
  results,
  pulse,
}: {
  results: ShowcaseResults | null;
  pulse: ShowcasePulse | null;
}) {
  const roles = CAREER_ROLES;
  const count = roles.length;
  const roleWord = count === 1 ? "role" : "roles";
  const chart = pulse?.views ? viewsChart(pulse.views) : null;
  const calendar = pulse?.changes ? changesCalendar(pulse.changes) : null;
  const views = results ? formatCompactViews(results.views) : null;

  return (
    <div className={styles.page}>
      {/* 1 · haut de page : le titre, et le tableau de bord du studio */}
      <header className={styles.wrap}>
        <span className={styles.dots} aria-hidden="true" />
        <span className={styles.heroGlow} aria-hidden="true" />
        <div className={cn(styles.hero, !results && styles.heroSolo)}>
          <div className={styles.heroText}>
            <span className={cn(styles.mono, styles.lab)}>
              We&apos;re hiring · {count} {roleWord}
            </span>
            <h1 className={cn(styles.disp, styles.h1)}>Take Jarvia to your country.</h1>
            <p className={cn(styles.lead, styles.heroLead)}>
              Jarvia is an app studio. We build apps and grow them with our own creators on TikTok and Instagram
              {views ? `: ${views} views so far` : ""}. In France, we know what works. Now we need people in{" "}
              {countriesSentence(roles)}.
            </p>
            <div className={cn(styles.btns, styles.heroBtns)}>
              <a className={styles.btn} href="#roles">
                {count === 1 ? "See the role" : `See the ${count} roles`}
                <svg className={styles.ic} viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M12 5v14M6 13l6 6 6-6" />
                </svg>
              </a>
              <a className={cn(styles.btn, styles.btnGhost)} href="#culture">
                How we work
              </a>
            </div>
          </div>

          {results && views ? (
            <div className={styles.cockpitCol}>
              <div className={styles.cock}>
                <article className={cn(styles.mesh, styles.cockMesh)}>
                  <CareersGrain id="careers-grain-hero" />
                  <div className={styles.mh}>
                    <span className={styles.mic} aria-hidden="true">
                      <svg className={styles.icon} viewBox="0 0 24 24">
                        <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z" />
                      </svg>
                    </span>
                    <div>
                      <h2 className={styles.mhTitle}>Views so far</h2>
                      <p className={styles.mhSub}>Every creator, TikTok and Instagram</p>
                    </div>
                  </div>
                  <div className={styles.mb}>
                    <div>
                      <div className={styles.mbig}>{views}</div>
                      <span className={styles.mchip}>Live</span>
                    </div>
                  </div>
                </article>
                <article className={cn(styles.card, styles.cockCard)}>
                  <span className={styles.tl}>Average CPM</span>
                  <span className={styles.fig}>{formatMoney(results.cpm, results.currency)}</span>
                  <span className={styles.unit}>per 1,000 views</span>
                </article>
                <article className={cn(styles.card, styles.cockCard)}>
                  <span className={styles.tl}>Acquisition cost</span>
                  <span className={styles.fig}>{formatMoney(results.cac, results.currency)}</span>
                  <span className={styles.unit}>per paying customer</span>
                </article>
              </div>
              <span className={cn(styles.mono, styles.src)}>
                <i aria-hidden="true" />
                Snytch, our own app · recalculated every morning
              </span>
            </div>
          ) : null}
        </div>
      </header>

      {/* 2 · la culture */}
      <CareersCulture chart={chart} calendar={calendar} roleCount={count} />

      {/* 3 · l'outil : le tableau de bord de l'admin, en perspective (équipe fictive en Italie) */}
      <section className={cn(styles.sec, styles.toolSec)} aria-labelledby="tool-t">
        <span className={styles.seam} aria-hidden="true" />
        <div className={styles.wrap}>
          <div className={styles.toolHead}>
            <span className={cn(styles.mono, styles.lab)}>What you get</span>
            <h2 id="tool-t" className={cn(styles.disp, styles.h2)}>
              Your whole team, in one app.
            </h2>
            <p className={styles.lead}>
              Jarvia, our platform to run your whole team: missions, scripts, view tracking, payouts.
            </p>
          </div>
        </div>
        <div className={styles.shot}>
          <div className={styles.scr}>
            <picture>
              <source
                media="(max-width: 767px)"
                srcSet={teamAppPhone.src}
                width={teamAppPhone.width}
                height={teamAppPhone.height}
              />
              {/* Rendu figé de l'admin à 2x, déjà en WebP : le passer par l'optimiseur le recompresserait et flouterait le texte. */}
              <img
                src={teamAppDesktop.src}
                width={teamAppDesktop.width}
                height={teamAppDesktop.height}
                loading="lazy"
                decoding="async"
                alt="Jarvia's dashboard for a team in Italy: six videos to review, $2,140 to pay to seven creators, each creator's views over the last 48 hours, and the scripts that sell."
              />
            </picture>
          </div>
        </div>
      </section>

      {/* 4 · les apps du studio */}
      <section className={cn(styles.sec, styles.appsSec)} aria-labelledby="apps-t">
        <div className={styles.wrap}>
          <div className={styles.head}>
            <div className={styles.headTitle}>
              <span className={cn(styles.mono, styles.lab)}>The studio</span>
              <h2 id="apps-t" className={cn(styles.disp, styles.h2)}>
                Apps we build.
              </h2>
            </div>
            <p className={styles.lead}>
              Jarvia is an app studio. Every app in the studio has its own campaign, scripts and rates.
            </p>
          </div>
          <CareersAppsRail label="Apps we build">
            <AppCard
              icon="/careers/snytch.webp"
              iconClass={styles.icoSnytch}
              meta="Web app · social"
              name="Snytch"
              text="See who anyone follows and unfollows on Instagram, without ever logging into their account."
            />
            <AppCard
              icon="/careers/blush.webp"
              iconClass={styles.icoBlush}
              meta="Web app · dating"
              name="BLUSH"
              text="Import a conversation and find out what the other person really thinks."
            />
            <article className={cn(styles.card, styles.orbc, styles.app, styles.appNext)}>
              <CareersGem second={false} />
              <div className={styles.nextText}>
                <span className={cn(styles.mono, styles.appMeta)}>Next app</span>
                <h3 className={cn(styles.appName, styles.nextTitle)}>In the works at the studio.</h3>
              </div>
            </article>
          </CareersAppsRail>
        </div>
      </section>

      {/* 5 · les postes */}
      <CareersRoles />

      <SiteFooter current="careers" />
    </div>
  );
}

function AppCard({
  icon,
  iconClass,
  meta,
  name,
  text,
}: {
  icon: string;
  iconClass: string;
  meta: string;
  name: string;
  text: string;
}) {
  return (
    <article className={cn(styles.card, styles.app)}>
      <div className={styles.appTop}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className={cn(styles.ico, iconClass)} src={icon} alt="" width={76} height={76} loading="lazy" />
        <span className={cn(styles.st, styles.stTop)}>
          <i aria-hidden="true" />
          Campaign open
        </span>
      </div>
      <div className={styles.stackSm}>
        <span className={cn(styles.mono, styles.appMeta)}>{meta}</span>
        <h3 className={styles.appName}>{name}</h3>
        <p className={styles.pb}>{text}</p>
      </div>
      <div className={styles.appFt}>
        <span className={styles.chips}>
          <PlatformLabel plateforme="TikTok" className={styles.fc} />
          <PlatformLabel plateforme="Instagram" className={styles.fc} />
        </span>
        <span className={cn(styles.st, styles.stFoot)}>
          <i aria-hidden="true" />
          Campaign open
        </span>
      </div>
    </article>
  );
}
