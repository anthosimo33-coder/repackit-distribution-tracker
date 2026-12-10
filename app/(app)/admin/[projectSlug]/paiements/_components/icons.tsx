/**
 * Pictogrammes de la maquette Paiements, tracés à l'identique (`svg.i`, trait
 * 1,8, bouts ronds). Décoratifs : `aria-hidden`, le nom est porté par le
 * bouton ou le texte voisin.
 */
import type { ReactNode } from "react";

function I({ d, className = "i", children }: { d?: string; className?: string; children?: ReactNode }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
      {d ? <path d={d} /> : children}
    </svg>
  );
}

type P = { className?: string };

export const IcWallet = ({ className = "i l" }: P) => (
  <I className={className} d="M3 7a2 2 0 0 1 2-2h12v4M3 7v11a2 2 0 0 0 2 2h15V9H5a2 2 0 0 1-2-2zM16 14.5h.01" />
);
export const IcCheckCircle = ({ className = "i l" }: P) => (
  <I className={className} d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8.5 12.5l2.4 2.4 4.6-5" />
);
export const IcInfo = ({ className = "i" }: P) => (
  <I className={className} d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16v-4M12 8h.01" />
);
export const IcClock = ({ className = "i" }: P) => (
  <I className={className} d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2" />
);
export const IcWarn = ({ className = "i" }: P) => (
  <I
    className={className}
    // i18n-exempt: tracé SVG, pas du texte
    d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01"
  />
);
export const IcArrowRight = ({ className = "i" }: P) => <I className={className} d="M5 12h14M13 6l6 6-6 6" />;
export const IcArrowDown = ({ className = "i" }: P) => <I className={className} d="M12 5v14M6 13l6 6 6-6" />;
export const IcArrowUp = ({ className = "i" }: P) => <I className={className} d="M12 19V5M6 11l6-6 6 6" />;
export const IcSort = ({ className = "i" }: P) => <I className={className} d="M8 9l4-4 4 4M8 15l4 4 4-4" />;
export const IcChevronDown = ({ className = "i s" }: P) => <I className={className} d="M6 9l6 6 6-6" />;
export const IcDotsH = ({ className = "i k" }: P) => <I className={className} d="M6 12h.01M12 12h.01M18 12h.01" />;
export const IcDownload = ({ className = "i" }: P) => <I className={className} d="M12 4v11M7 10l5 5 5-5M5 20h14" />;
/** Gomme : effacer un dû. */
export const IcErase = ({ className = "i" }: P) => (
  <I className={className} d="M7 21h10M5.6 15.4l8.5-8.5a2 2 0 0 1 2.8 0l2.2 2.2a2 2 0 0 1 0 2.8L12 19H8.4l-2.8-2.8a1.2 1.2 0 0 1 0-.8zM10 11l5 5" />
);
/** Retour : annuler un paiement, rétablir un dû. */
export const IcUndo = ({ className = "i" }: P) => <I className={className} d="M9 14L4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />;
export const IcCheck = ({ className = "i" }: P) => <I className={className} d="M5 12.5l4.5 4.5L19 7.5" />;
export const IcBan = ({ className = "i" }: P) => (
  <I className={className} d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM5.7 5.7l12.6 12.6" />
);
export const IcGauge = ({ className = "i" }: P) => (
  <I className={className} d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 12l4-3M7.5 16h9" />
);
export const IcRefresh = ({ className = "i" }: P) => (
  <I className={className} d="M20 11a8 8 0 0 0-14.6-4.5L4 8M4 4v4h4M4 13a8 8 0 0 0 14.6 4.5L20 16M20 20v-4h-4" />
);
export const IcTrend = ({ className = "i l" }: P) => <I className={className} d="M3 17l6-6 4 4 8-8M15 7h6v6" />;
export const IcLock = ({ className = "i" }: P) => (
  <I className={className} d="M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3" />
);
export const IcUsers = ({ className = "i l" }: P) => (
  <I
    className={className}
    // i18n-exempt: tracé SVG, pas du texte
    d="M16 20v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 18.5V20M10 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM20 20v-1.5a3.5 3.5 0 0 0-2.5-3.35M15.5 4.15a3.5 3.5 0 0 1 0 6.7"
  />
);
export const IcExternal = ({ className = "i s" }: P) => (
  <I className={className} d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
);
export const IcSpinner = ({ className = "i s animate-spin" }: P) => <I className={className} d="M12 3a9 9 0 1 0 9 9" />;
