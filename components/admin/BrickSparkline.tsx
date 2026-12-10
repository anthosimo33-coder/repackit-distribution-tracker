
import { useId } from "react";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useTranslations } from "next-intl";/**
 * COURBE MINIATURE d'une brique de script — les vues de ses derniers runs, dans
 * l'ordre de publication.
 *
 * Ce qu'elle ajoute à la médiane affichée juste à côté : la médiane range à
 * égalité un hook régulier et un hook qui a explosé une fois avant de
 * s'effondrer. La pente, elle, les sépare d'un coup d'œil — c'est la question
 * qu'on se pose devant la liste (« est-ce que ça tient encore ? »), pas celle
 * du niveau absolu.
 *
 * DÉLIBÉRÉMENT MUETTE : ni axes, ni graduations, ni valeurs. Elle ne sert pas à
 * lire un chiffre (il est à côté) mais à repérer une forme. Le détail chiffré
 * vit dans l'onglet Analytics, qui a la place de le rendre honnêtement.
 *
 * Rien à rendre sous deux points : un point unique n'a pas de pente, et une
 * courbe plate inventée serait un mensonge visuel.
 */
export function BrickSparkline({
  values,
  className,
}: {
  /** Vues des derniers runs, du plus ancien au plus récent. */
  values: readonly number[];
  className?: string;
}) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.scripts.BrickSparkline");
  const gradId = useId().replaceAll(":", "");
  if (values.length < 2) return null;

  const width = 64;
  const height = 20;
  const pad = 2.5;
  const max = Math.max(...values);
  const min = Math.min(...values);
  // Une série constante (span 0) diviserait par zéro : on la trace à plat, au
  // milieu — c'est exactement ce qu'elle dit.
  const span = max - min || 1;

  const points = values.map((v, i) => {
    const x = pad + (i / (values.length - 1)) * (width - pad * 2);
    const y = height - pad - ((v - min) / span) * (height - pad * 2);
    return [x, y] as const;
  });
  const last = points[points.length - 1];
  // Le DERNIER run porte la lecture (« et maintenant ? ») : il est le seul point
  // marqué. Sans lui, on ne sait pas de quel côté la courbe se lit.
  const dernier = values[values.length - 1];

  const line = points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  // Aire sous la courbe, fondue vers le bas : la courbe violette de la maquette.
  const area = `M${points[0][0].toFixed(1)},${height} L${line.replaceAll(" ", " L")} L${last[0].toFixed(1)},${height} Z`;

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className={className}
      role="img"
      aria-label={tr("derniersRunsDuPlusAncien", { count: values.length, value: dernier.toLocaleString(loc) })}
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="currentColor" stopOpacity={0.28} />
          <stop offset="1" stopColor="currentColor" stopOpacity={0} />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#${gradId})`} />
      <polyline
        points={line}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle
        cx={last[0].toFixed(1)}
        cy={last[1].toFixed(1)}
        r={2.2}
        fill="currentColor"
      />
    </svg>
  );
}
