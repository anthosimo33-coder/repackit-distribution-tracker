import Link from "next/link";
import { CAREERS_PATH } from "@/lib/careers-roles";
import { cn } from "@/lib/utils";
import { CAREER_PAY, CAREER_ROLES, type CareerRole } from "./roles";
import { careersMap, MAP_H, MAP_W } from "./CareersMath";
import styles from "./careers.module.css";

const FLAG_CLASS: Record<CareerRole["flag"] | "fr", string> = {
  fr: styles.flFr,
  de: styles.flDe,
  it: styles.flIt,
  es: styles.flEs,
  us: styles.flUs,
};

/**
 * Le pays mis en avant au chargement, comme dans la maquette validée (l'Italie,
 * celle de l'aperçu de l'outil). Le survol ou le focus d'un autre pays prend
 * sa place, dans la liste et sur la carte. Poste fermé → le premier ouvert.
 */
function defaultFlag(roles: readonly CareerRole[]): CareerRole["flag"] | undefined {
  return roles.find((r) => r.flag === "it")?.flag ?? roles[0]?.flag;
}

/**
 * « One country, one manager. » — ordinateur : la carte en points depuis la
 * France et la liste des postes ; téléphone : la France en tête et une ligne
 * vers chaque pays. Une seule liste de liens dans les deux cas.
 */
export function CareersRoles() {
  const roles = CAREER_ROLES;
  const count = roles.length;
  const on = defaultFlag(roles);
  const map = careersMap(roles.map((r) => r.flag));

  return (
    <section id="roles" className={cn(styles.sec, styles.rolesSec)} aria-labelledby="roles-t">
      <div className={styles.wrap}>
        <div className={styles.head}>
          <div className={styles.headTitle}>
            <span className={cn(styles.mono, styles.lab)}>We&apos;re hiring</span>
            <h2 id="roles-t" className={cn(styles.disp, styles.h2)}>
              One country, one manager.
            </h2>
          </div>
          <p className={styles.lead}>
            France is the market we know inside out. Every other country has its own codes, its own humour and its own
            creators. We&apos;re looking for the people who know them.
          </p>
        </div>

        <article className={cn(styles.card, styles.rolesCard)}>
          <div className={styles.ch}>
            <span className={styles.cti}>Country Manager</span>
            <span className={styles.lg} aria-hidden="true">
              <span>
                <i className={styles.kStudio} />
                The studio
              </span>
              <span>
                <i className={styles.kOpen} />
                Open now
              </span>
            </span>
            <div className={styles.ca}>
              <span className={cn(styles.tg, styles.tgG)}>
                {count} {count === 1 ? "role" : "roles"} · Remote
              </span>
            </div>
          </div>

          <div className={styles.rolesG}>
            <div className={styles.map} aria-hidden="true">
              <svg viewBox={`0 0 ${MAP_W} ${MAP_H}`}>
                <defs>
                  <filter id="careers-glow-fr" x="-50%" y="-50%" width="200%" height="200%">
                    <feDropShadow dx="0" dy="0" stdDeviation="4.5" floodColor="#C9B8F2" floodOpacity=".95" />
                  </filter>
                  <filter id="careers-glow-open" x="-50%" y="-50%" width="200%" height="200%">
                    <feDropShadow dx="0" dy="0" stdDeviation="3.2" floodColor="#9D7FE8" floodOpacity=".85" />
                  </filter>
                  <filter id="careers-glow-sel" x="-50%" y="-50%" width="200%" height="200%">
                    <feDropShadow dx="0" dy="0" stdDeviation="5.2" floodColor="#EAF2F5" floodOpacity=".95" />
                  </filter>
                </defs>
                <path d={map.land} className={styles.dLand} />
                <path d={map.france} className={styles.dFr} />
                {map.countries.map((c) => (
                  <path
                    key={c.flag}
                    d={c.dots}
                    data-c={c.flag}
                    className={cn(styles.dOpen, c.flag === on && styles.on)}
                  />
                ))}
                {map.countries.map((c) => (
                  <g key={c.flag} data-c={c.flag} className={c.flag === on ? styles.on : undefined}>
                    <path d={c.arc} className={styles.arcGlow} />
                    <path d={c.arc} className={styles.arc} />
                  </g>
                ))}
              </svg>
              <span className={styles.pin} style={{ left: map.home.left, top: map.home.top }}>
                <span className={cn(styles.fl, FLAG_CLASS.fr)} />
                France<em>The studio</em>
              </span>
            </div>

            <div className={styles.route}>
              <span className={styles.home}>
                <span className={cn(styles.fl, FLAG_CLASS.fr)} aria-hidden="true" />
                France<em>The studio</em>
              </span>
              <nav className={styles.roles} aria-label="Open roles">
                {roles.map((role) => (
                  <Link
                    key={role.slug}
                    href={`${CAREERS_PATH}/${role.slug}`}
                    // Offres statiques (generateStaticParams, dynamicParams = false) :
                    // le prefetch par défaut sert le CDN, sans invocation serveur.
                    prefetch="auto"
                    data-c={role.flag}
                    className={cn(styles.cr, role.flag === on && styles.on)}
                  >
                    <span className={cn(styles.fl, FLAG_CLASS[role.flag])} aria-hidden="true" />
                    {role.countryName}
                    <b>
                      Apply
                      <svg className={styles.ic} viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M5 12h14M13 6l6 6-6 6" />
                      </svg>
                    </b>
                  </Link>
                ))}
              </nav>
            </div>
          </div>

          <div className={styles.tiles}>
            <div className={styles.tile}>
              <span className={styles.tl}>Fixed</span>
              <span className={styles.tv}>
                {CAREER_PAY.fixedPerMonth}
                <span className={cn(styles.tg, styles.tgV)}>per month</span>
              </span>
            </div>
            <div className={styles.tile}>
              <span className={styles.tl}>Made by your creators</span>
              <span className={styles.tv}>
                {CAREER_PAY.perThousandViews}
                <span className={cn(styles.tg, styles.tgV)}>per 1,000 views</span>
              </span>
            </div>
            <div className={cn(styles.tile, styles.tileWide)}>
              <span className={styles.tl}>Contract</span>
              <span className={cn(styles.tv, styles.tvText)}>A first month, then 3 months renewable</span>
            </div>
          </div>
        </article>
      </div>
    </section>
  );
}
