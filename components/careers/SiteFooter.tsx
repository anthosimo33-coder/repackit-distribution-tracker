import Link from "next/link";
import { CAREERS_PATH, PRIVACY_PATH } from "@/lib/careers-roles";
import styles from "./footer.module.css";

/**
 * Le pied des pages publiques en anglais (`/careers`, `/privacy`) : la marque,
 * les deux pages, la société. Pas sur l'offre ni sur la candidature, qui
 * tiennent sur un écran.
 */
export function SiteFooter({ current }: { current: "careers" | "privacy" }) {
  return (
    <footer className={styles.wrap}>
      <div className={styles.foot}>
        <span className={styles.brand}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/jarvia-logo.png" alt="" width={28} height={28} />
          JARVIA
        </span>
        <nav aria-label="Footer" className={styles.links}>
          <Link
            href={CAREERS_PATH}
            prefetch={false}
            aria-current={current === "careers" ? "page" : undefined}
          >
            Careers
          </Link>
          <Link
            href={PRIVACY_PATH}
            prefetch={false}
            aria-current={current === "privacy" ? "page" : undefined}
          >
            Privacy
          </Link>
        </nav>
        <span>Jarvia Studio SAS</span>
      </div>
    </footer>
  );
}
