import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";
import { CAREER_PAY } from "./roles";
import { NARRATIVE, type ChangesCalendar, type ViewsChart } from "./CareersMath";
import { CareersGem, CareersGrain } from "./CareersOrnaments";
import styles from "./careers.module.css";

/**
 * « How we work » : chaque principe montré par un composant de l'admin. Les
 * vues par jour et le calendrier des changements sont LIVE ; une source absente
 * retire son graphique (ou sa phrase), jamais de zéro ni de tiret.
 */
export function CareersCulture({
  chart,
  calendar,
  roleCount,
}: {
  chart: ViewsChart | null;
  calendar: ChangesCalendar | null;
  roleCount: number;
}) {
  return (
    <section id="culture" className={styles.sec} aria-labelledby="culture-t">
      <span className={styles.seam} aria-hidden="true" />
      <div className={styles.wrap}>
        <div className={styles.head}>
          <div className={styles.headTitle}>
            <span className={cn(styles.mono, styles.lab)}>How we work</span>
            <h2 id="culture-t" className={cn(styles.disp, styles.h2)}>
              Small team.
              <br />
              Everything measured.
            </h2>
          </div>
          <p className={styles.lead}>We built our own platform to run the studio. Here is how we work, shown with it.</p>
        </div>

        <div className={styles.bento}>
          <article className={cn(styles.card, styles.bViews)}>
            <div className={styles.viewsHead}>
              <div className={styles.stackSm}>
                <h3 className={styles.pt}>Every view is counted.</h3>
                <p className={styles.pb}>Every post of every creator, every day. Nobody guesses.</p>
              </div>
              {chart ? (
                <span className={styles.lg}>
                  <span>
                    <i className={styles.kHi} />
                    Measured
                  </span>
                  <span>
                    <i className={styles.kH} />
                    Estimated
                  </span>
                </span>
              ) : null}
            </div>
            {chart ? <ViewsPlot chart={chart} /> : null}
          </article>

          <article className={cn(styles.mesh, styles.bPay)}>
            <CareersGrain id="careers-grain-pay" />
            <div className={styles.payText}>
              <h3 className={styles.pt}>The pay is in the job post.</h3>
              <p className={styles.payNote}>
                Country Manager, in each of the {roleCount} {roleCount === 1 ? "country" : "countries"}.
              </p>
            </div>
            <div className={styles.payFig}>
              <div className={styles.payLine}>
                <span className={styles.mbig}>{CAREER_PAY.fixedPerMonth}</span>
                <span className={styles.payPer}>fixed per month</span>
              </div>
              <span className={cn(styles.mchip, styles.payChip)}>
                + {CAREER_PAY.perThousandViews} per 1,000 views made by your creators
              </span>
            </div>
          </article>

          <article className={cn(styles.card, styles.bShip)}>
            <div className={styles.stackSm}>
              <h3 className={styles.pt}>We ship all the time.</h3>
              {calendar ? (
                <p className={styles.pb}>
                  Jarvia, our platform, changed {calendar.total} times in the last {calendar.levels.length} days.
                </p>
              ) : null}
            </div>
            {calendar ? (
              <div className={styles.calBlock}>
                <div className={styles.cal} role="img" aria-label={calendar.label}>
                  {calendar.levels.map((d) => (
                    <i
                      key={d.key}
                      className={
                        d.level === "a"
                          ? styles.calA
                          : d.level === "b"
                            ? styles.calB
                            : d.level === "c"
                              ? styles.calC
                              : undefined
                      }
                    />
                  ))}
                </div>
                <div className={styles.calx}>
                  <span>{calendar.first}</span>
                  <span>{calendar.last}</span>
                </div>
              </div>
            ) : null}
          </article>

          <article className={cn(styles.card, styles.bHire)}>
            <h3 className={styles.huge}>
              Hire fast,
              <br />
              fire fast.
            </h3>
            <div className={styles.hireFoot}>
              <p className={styles.pb}>Long term, performance first. When the results are there, we pay very well.</p>
              <span className={styles.up}>
                <svg className={styles.icon} viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M7 17L17 7M8 7h9v9" />
                </svg>
                Up to equity
              </span>
            </div>
          </article>

          <article className={cn(styles.card, styles.bNarr)}>
            <h3 className={cn(styles.pt, styles.narrTitle)}>We chase views that sell.</h3>
            <p className={cn(styles.pb, styles.narrText)}>
              We measure which scripts bring customers, and the whole team sees it.
            </p>
            <div className={styles.lnw}>
              <svg viewBox="0 0 420 220" aria-hidden="true">
                <defs>
                  <pattern id="careers-dots" width="7" height="7" patternUnits="userSpaceOnUse">
                    <circle cx="3.5" cy="3.5" r="1.4" fill="#9D7FE8" />
                  </pattern>
                  <linearGradient id="careers-fade" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" stopColor="#FFFFFF" stopOpacity=".95" />
                    <stop offset="1" stopColor="#FFFFFF" stopOpacity="0" />
                  </linearGradient>
                  <mask id="careers-fade-mask">
                    <rect width="420" height="220" fill="url(#careers-fade)" />
                  </mask>
                  <filter id="careers-line-blur" x="-20%" y="-50%" width="140%" height="200%">
                    <feGaussianBlur stdDeviation="5" />
                  </filter>
                </defs>
                <path d={NARRATIVE.area} fill="url(#careers-dots)" mask="url(#careers-fade-mask)" />
                <path d={NARRATIVE.line} className={styles.lnGlow} filter="url(#careers-line-blur)" />
                <path d={NARRATIVE.line} className={styles.ln} />
              </svg>
              <span
                className={cn(styles.mk, styles.lnMk)}
                style={{ left: NARRATIVE.marker.left, top: NARRATIVE.marker.top }}
                aria-hidden="true"
              />
              <div className={styles.tip} style={{ right: NARRATIVE.tip.right, bottom: NARRATIVE.tip.bottom }}>
                <b>Our best script</b>
                <span className={styles.tipRow}>
                  <i className={styles.kHi} />3× the site visits per view
                </span>
              </div>
            </div>
          </article>

          <article className={cn(styles.card, styles.orbc, styles.bOrb)}>
            <CareersGem />
            <h3 className={cn(styles.pt, styles.orbTitle)}>Any tool you need, paid by us.</h3>
          </article>

          <article className={cn(styles.card, styles.bRemote)}>
            <div className={styles.seg} role="img" aria-label="Where you work: Remote">
              <span>Office</span>
              <span className={styles.segOn}>Remote</span>
            </div>
            <div className={styles.stackSm}>
              <h3 className={cn(styles.pt, styles.remoteTitle)}>Some time every day, not hours.</h3>
              <p className={styles.pb}>From your country, on your phone and your laptop.</p>
            </div>
          </article>
        </div>
      </div>
    </section>
  );
}

/**
 * Les barres : le repère et l'infobulle se placent sur la barre la plus haute,
 * en tenant compte de l'écart entre barres (`--g`, 12 px ou 5 px selon
 * l'écran). L'infobulle part à gauche de la barre, sauf si la barre est dans
 * la première moitié : elle part alors à droite.
 */
function ViewsPlot({ chart }: { chart: ViewsChart }) {
  const n = chart.bars.length;
  const sel = chart.sel;
  const h = chart.bars[sel].height.toFixed(1);
  const span = `(100% - ${n - 1} * var(--g))`;
  const cols: CSSProperties = { gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` };
  const tipLeft = sel >= n / 2;
  const tipStyle: CSSProperties = tipLeft
    ? {
        left: `calc(${span} * ${(sel / n).toFixed(4)} + ${sel} * var(--g) - var(--tip-gap))`,
        bottom: `calc(${h}% - var(--tip-dy))`,
        transform: "translateX(-100%)",
      }
    : {
        left: `calc(${span} * ${((sel + 1) / n).toFixed(4)} + ${sel} * var(--g) + var(--tip-gap))`,
        bottom: `calc(${h}% - var(--tip-dy))`,
      };
  return (
    <>
      <div className={styles.plot}>
        <div className={styles.yax} aria-hidden="true">
          {chart.ticks.map((t) => (
            <span key={t.label} style={{ bottom: `${t.bottom}%` }}>
              {t.label}
            </span>
          ))}
        </div>
        <div className={styles.bars} style={cols}>
          {chart.bars.map((b) => (
            <div
              key={b.key}
              className={cn(
                styles.bar,
                b.tone === "sel" ? styles.barSel : b.tone === "hi" ? styles.barHi : styles.barDim,
              )}
              style={{ height: `${b.height.toFixed(1)}%` }}
            >
              <span className={styles.es} style={{ height: `${b.estimated.toFixed(1)}%` }} />
            </div>
          ))}
          <span
            className={styles.mk}
            style={{
              left: `calc(${span} * ${((sel + 0.5) / n).toFixed(4)} + ${sel} * var(--g))`,
              bottom: `calc(${h}% + 12px)`,
            }}
            aria-hidden="true"
          />
          <div className={styles.tip} style={tipStyle}>
            <b>{chart.tooltip.title}</b>
            <span className={styles.tipRow}>
              <i className={styles.kSel} />
              {chart.tooltip.views}
            </span>
            {chart.tooltip.estimated ? (
              <span className={styles.tipRow}>
                <i className={styles.kH} />
                {chart.tooltip.estimated}
              </span>
            ) : null}
          </div>
        </div>
      </div>
      <div className={styles.xl} style={cols} aria-hidden="true">
        {chart.bars.map((b, i) => (
          <span key={b.key} className={i === sel ? styles.xlOn : undefined}>
            {b.label}
          </span>
        ))}
      </div>
    </>
  );
}
