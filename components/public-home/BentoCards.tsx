import { BanknoteIcon, BellRingIcon, CheckIcon, TrendingUpIcon, TrophyIcon } from "lucide-react";
import Image, { type StaticImageData } from "next/image";
import { getLocale, getTranslations } from "next-intl/server";
import { cn } from "@/lib/utils";
import missionsEn from "@/public/landing/studio/missions-en.webp";
import missionsFr from "@/public/landing/studio/missions-fr.webp";
import scriptsEn from "@/public/landing/studio/scripts-en.webp";
import scriptsFr from "@/public/landing/studio/scripts-fr.webp";
import viewsEn from "@/public/landing/studio/views-en.webp";
import viewsFr from "@/public/landing/studio/views-fr.webp";
import earningsEn from "@/public/landing/studio/earnings-en.webp";
import earningsFr from "@/public/landing/studio/earnings-fr.webp";
import styles from "./home.module.css";

/**
 * Les six cartes « Dans ton studio ».
 *
 * Les quatre premières (missions, scripts, vues, gains) montrent l'APP ELLE-MÊME :
 * des captures de l'admin dans sa refonte noire, prises sur le banc local
 * (export de la prod) à 2×. Les noms, handles et photos des créateurs y sont
 * remplacés par des prénoms fictifs et des initiales avant la capture — la page
 * et le dépôt sont publics. Une capture par langue d'admin : française pour
 * `fr`, anglaise pour les autres langues de la vitrine.
 *
 * Les deux dernières (palier, notifications) sont des moments de l'espace
 * créateur, que l'admin ne montre nulle part : elles restent dessinées en HTML,
 * mais dans la langue visuelle des captures — même cadre noir, mêmes jetons que
 * la refonte (`app/admin-theme.css`, thème noir) : carte en dégradé #121215 →
 * #0c0c0f, tuiles #17171b, étiquettes `.tg`, barre de progression `.pg`.
 */

const SHOTS = {
  fr: { missions: missionsFr, scripts: scriptsFr, views: viewsFr, earnings: earningsFr },
  en: { missions: missionsEn, scripts: scriptsEn, views: viewsEn, earnings: earningsEn },
} as const;

/** Largeurs affichées : carte étroite (4 colonnes), carte large (8), rail mobile. */
const SIZES_NARROW = "(min-width: 1024px) 345px, 280px";
const SIZES_WIDE = "(min-width: 1024px) 767px, 280px";

const INK = "text-[#0a0a0b]";

/** Le cadre de toutes les cartes : celui des captures, que les dessins reprennent. */
const FRAME =
  "overflow-hidden rounded-[22px] border border-white/[.07] bg-[#0f0f12] shadow-[0_24px_48px_rgba(10,10,11,.16)]";
/** Une carte de l'admin noir (`.jv .card`) : son dégradé et son liseré du haut. */
const PANEL = cn(
  FRAME,
  "bg-[linear-gradient(180deg,#121215_0%,#0c0c0f_100%)] shadow-[inset_0_1px_0_rgba(255,255,255,.05),0_24px_48px_rgba(10,10,11,.16)]",
);

export async function BentoCards({ mobile = false }: { mobile?: boolean }) {
  const t = await getTranslations("home");
  const locale = await getLocale();
  const num = new Intl.NumberFormat(locale);
  const pct = new Intl.NumberFormat(locale, { style: "percent" });
  // Switzer n'a pas l'espace fine insécable (U+202F) d'Intl en français : elle
  // sortirait à 0,1 em et « 192 000 » se lirait « 192000 ». Même remède que
  // l'admin (`lib/admin-digit-groups.ts`) : l'espace insécable ordinaire.
  const fmt = {
    num: (v: number) => num.format(v).replace(/\u202F/g, "\u00A0"),
    pct: (v: number) => pct.format(v).replace(/\u202F/g, "\u00A0"),
  };
  const shots = locale === "fr" ? SHOTS.fr : SHOTS.en;

  const cards = [
    { key: "missions", span: "lg:col-span-4", title: t("brief.missions.title"), body: t("brief.missions.body"), visual: <Shot src={shots.missions} alt={t("brief.missions.alt")} sizes={SIZES_NARROW} crop /> },
    { key: "scripts", span: "lg:col-span-8", title: t("brief.scripts.title"), body: t("brief.scripts.body"), visual: <Shot src={shots.scripts} alt={t("brief.scripts.alt")} sizes={SIZES_WIDE} mobile={mobile} focus="0% 0%" /> },
    { key: "views", span: "lg:col-span-8", title: t("brief.views.title"), body: t("brief.views.body"), visual: <Shot src={shots.views} alt={t("brief.views.alt")} sizes={SIZES_WIDE} mobile={mobile} focus="57% 50%" /> },
    { key: "earnings", span: "lg:col-span-4", title: t("brief.earnings.title"), body: t("brief.earnings.body"), visual: <Shot src={shots.earnings} alt={t("brief.earnings.alt")} sizes={SIZES_NARROW} stage /> },
    { key: "tiers", span: "lg:col-span-4", title: t("bento.tiers.title"), body: t("bento.tiers.body"), visual: <TiersVisual t={t} fmt={fmt} /> },
    { key: "notif", span: "lg:col-span-8", title: t("bento.notif.title"), body: t("bento.notif.body"), visual: <NotifVisual t={t} /> },
  ] as const;

  return (
    <>
      {cards.map(({ key, span, title, body, visual }, i) => (
        <article
          key={key}
          data-hover=""
          className={cn(
            styles.card,
            mobile && styles.railItem,
            "flex flex-col justify-between gap-7 overflow-hidden rounded-3xl border border-[#0a0a0b]/[.08] bg-white p-5 shadow-[0_1px_2px_rgba(10,10,11,.04),0_24px_48px_rgba(10,10,11,.05)] md:p-7",
            mobile ? "w-[322px] shrink-0" : span,
          )}
          style={mobile ? undefined : { transitionDelay: `${i * 60}ms` }}
        >
          <div className="flex flex-1 flex-col justify-center">{visual}</div>
          <div className="flex flex-col gap-2.5">
            <h3 className={cn(styles.display, INK, "m-0 text-[22px] leading-tight md:text-[26px]")}>
              {title}
            </h3>
            <p className="m-0 text-[15px] leading-relaxed text-[#0a0a0b]/65 md:text-base">
              {body}
            </p>
          </div>
        </article>
      ))}
    </>
  );
}

type T = Awaited<ReturnType<typeof getTranslations<"home">>>;

/**
 * Une capture de l'app.
 *
 *   - par défaut : une carte entière de l'admin, coins déjà détourés dans
 *     l'image (transparents) — affichée telle quelle, avec son ombre ;
 *   - `crop` : un extrait haut et étroit (le calendrier) — cadre fixe 4/5,
 *     calé en haut, le bas de la colonne coupé par le cadre ;
 *   - `stage` : un extrait plus petit que la zone (les gains) — posé au centre
 *     d'un fond du même noir que la carte capturée, qui remplit la hauteur de
 *     la rangée pour ne pas laisser l'image flotter ;
 *   - `focus` (rail mobile seulement) : une carte LARGE réduite à 280 px
 *     deviendrait illisible ; elle passe dans le même cadre 4/5 que le
 *     calendrier, recadrée sur `focus` (object-position) à une taille lisible.
 */
function Shot({
  src,
  alt,
  sizes,
  crop = false,
  stage = false,
  mobile = false,
  focus,
}: {
  src: StaticImageData;
  alt: string;
  sizes: string;
  crop?: boolean;
  stage?: boolean;
  mobile?: boolean;
  focus?: string;
}) {
  const frame = FRAME;
  if (crop || (mobile && focus)) {
    return (
      <div className={cn(frame, "relative aspect-[4/5] w-full")}>
        <Image
          src={src}
          alt={alt}
          sizes={crop ? sizes : "750px"}
          fill
          className={cn("object-cover", crop && "object-top")}
          style={crop ? undefined : { objectPosition: focus }}
        />
      </div>
    );
  }
  if (stage) {
    return (
      <div className={cn(frame, "flex flex-1 items-center")}>
        <Image src={src} alt={alt} sizes={sizes} className="h-auto w-full" />
      </div>
    );
  }
  return (
    <Image
      src={src}
      alt={alt}
      sizes={sizes}
      className="h-auto w-full drop-shadow-[0_24px_40px_rgba(10,10,11,.18)]"
    />
  );
}

/** Palier de bonus : l'objectif, la barre `.pg` de l'admin et les deux étiquettes. */
function TiersVisual({ t, fmt }: { t: T; fmt: { num: (v: number) => string; pct: (v: number) => string } }) {
  return (
    <div className={cn(PANEL, "flex flex-1 flex-col justify-center gap-6 p-5 md:p-6")}>
      <div className="flex items-center gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-[12px] bg-[rgba(157,127,232,.16)] text-[#c9b8f2]">
          <TrophyIcon className="size-[18px]" strokeWidth={1.8} aria-hidden />
        </span>
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-[11px] font-medium tracking-[.08em] text-[#8a8a95] uppercase">
            {t("mock.nextTier")}
          </span>
          <span className="text-[18px] leading-tight font-semibold tracking-[-0.02em] text-[#f4f4f5]">
            {t("mock.tierGoal")}
          </span>
        </div>
      </div>
      <div>
        <div className="h-2.5 overflow-hidden rounded-full bg-white/[.07]">
          <span className="block h-full w-[64%] rounded-full bg-[linear-gradient(90deg,#4B2E9E_0%,#9D7FE8_62%,#E6DCFF_100%)] shadow-[0_0_14px_rgba(157,127,232,.55)]" />
        </div>
        <div className="mt-2.5 flex justify-between gap-3 text-[13px] text-[#a6a6b0] tabular-nums">
          <span className="font-semibold text-[#f4f4f5]">{fmt.num(192_000)}</span>
          <span>{fmt.pct(0.64)}</span>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <span className="inline-flex items-center gap-1 rounded-[7px] bg-[rgba(74,222,128,.12)] px-2 py-[3px] text-[12px] font-semibold text-[#4ade80]">
          <CheckIcon className="size-3.5" strokeWidth={2.4} aria-hidden />
          {t("mock.tierUnlocked")}
        </span>
        <span className="rounded-[7px] bg-[rgba(157,127,232,.16)] px-2 py-[3px] text-[12px] font-semibold text-[#c9b8f2]">
          {t("mock.tierCurrent")}
        </span>
      </div>
    </div>
  );
}

/** Trois notifications, la plus récente en haut, en tuiles de l'admin (`.jv .tile`). */
function NotifVisual({ t }: { t: T }) {
  const notes = [
    { Icon: TrendingUpIcon, tone: "bg-[rgba(74,222,128,.12)] text-[#4ade80]", who: t("mock.notifSender"), at: "14:02", body: t("mock.notifViews") },
    { Icon: BellRingIcon, tone: "bg-[rgba(157,127,232,.16)] text-[#c9b8f2]", who: t("mock.reminderSender"), at: "11:30", body: t("mock.reminderBody") },
    { Icon: BanknoteIcon, tone: "bg-[rgba(251,191,92,.13)] text-[#fbc064]", who: t("mock.paymentSender"), at: "09:00", body: t("mock.paymentBody") },
  ];
  return (
    <div className={cn(PANEL, "flex flex-1 flex-col justify-center gap-2.5 p-4 md:p-5")}>
      {notes.map(({ Icon, tone, who, at, body }) => (
        <div
          key={who}
          className="flex items-center gap-3 rounded-[16px] border border-white/[.06] bg-[#17171b] px-3.5 py-3"
        >
          <span className={cn("flex size-9 shrink-0 items-center justify-center rounded-[11px]", tone)}>
            <Icon className="size-[17px]" strokeWidth={1.8} aria-hidden />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-[13.5px] font-semibold text-[#f4f4f5]">{who}</span>
              <span className="text-[12px] text-[#8a8a95] tabular-nums">{at}</span>
            </div>
            <span className="text-[13px] leading-snug text-[#a6a6b0]">{body}</span>
          </div>
        </div>
      ))}
    </div>
  );
}
