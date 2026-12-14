import styles from "./careers.module.css";

/** Le grain des cartes maillées (bruit fractal, en incrustation). Un id par carte : les filtres SVG sont globaux. */
export function CareersGrain({ id }: { id: string }) {
  return (
    <svg className={styles.grain} aria-hidden="true">
      <filter id={id}>
        <feTurbulence type="fractalNoise" baseFrequency=".85" numOctaves={3} stitchTiles="stitch" />
        <feColorMatrix type="saturate" values="0" />
      </filter>
      <rect width="100%" height="100%" filter={`url(#${id})`} />
    </svg>
  );
}

const SPARK = "M12 0c.6 6 5.4 11.4 12 12-6.6.6-11.4 6-12 12-.6-6-5.4-11.4-12-12C6.6 11.4 11.4 6 12 0z";

/** L'orbe violette et sa pierre : l'illustration de l'admin, purement décorative. */
export function CareersGem({ second = true }: { second?: boolean }) {
  return (
    <div className={styles.orb} aria-hidden="true">
      <svg className={styles.gem} viewBox="0 0 24 24">
        <path d="M12 3l7 6-7 12-7-12zM5 9h14M12 3L9.5 9 12 21M12 3l2.5 6L12 21" />
      </svg>
      <svg className={`${styles.spk} ${styles.spk1}`} viewBox="0 0 24 24">
        <path d={SPARK} />
      </svg>
      {second ? (
        <svg className={`${styles.spk} ${styles.spk2}`} viewBox="0 0 24 24">
          <path d={SPARK} />
        </svg>
      ) : null}
    </div>
  );
}
