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
 * Les deux dernières (palier, notifications) restent des mini-interfaces
 * dessinées en HTML : ce sont des moments de l'espace créateur, qui n'a pas
 * encore la refonte.
 */

const SHOTS = {
  fr: { missions: missionsFr, scripts: scriptsFr, views: viewsFr, earnings: earningsFr },
  en: { missions: missionsEn, scripts: scriptsEn, views: viewsEn, earnings: earningsEn },
} as const;

/** Largeurs affichées : carte étroite (4 colonnes), carte large (8), rail mobile. */
const SIZES_NARROW = "(min-width: 1024px) 345px, 280px";
const SIZES_WIDE = "(min-width: 1024px) 767px, 280px";

const INK = "text-[#0a0a0b]";
const MOCK =
  "rounded-[14px] border border-[#0a0a0b]/[.09] bg-white shadow-[0_12px_28px_rgba(10,10,11,.08)]";

function Mono({ children, className }: { children: React.ReactNode; className?: string }) {
  return <span className={cn(styles.mono, "text-[10px]", className)}>{children}</span>;
}

export async function BentoCards({ mobile = false }: { mobile?: boolean }) {
  const t = await getTranslations("home");
  const locale = await getLocale();
  const n = new Intl.NumberFormat(locale);
  const shots = locale === "fr" ? SHOTS.fr : SHOTS.en;

  const cards = [
    { key: "missions", span: "lg:col-span-4", title: t("brief.missions.title"), body: t("brief.missions.body"), visual: <Shot src={shots.missions} alt={t("brief.missions.alt")} sizes={SIZES_NARROW} crop /> },
    { key: "scripts", span: "lg:col-span-8", title: t("brief.scripts.title"), body: t("brief.scripts.body"), visual: <Shot src={shots.scripts} alt={t("brief.scripts.alt")} sizes={SIZES_WIDE} mobile={mobile} focus="0% 0%" /> },
    { key: "views", span: "lg:col-span-8", title: t("brief.views.title"), body: t("brief.views.body"), visual: <Shot src={shots.views} alt={t("brief.views.alt")} sizes={SIZES_WIDE} mobile={mobile} focus="57% 50%" /> },
    { key: "earnings", span: "lg:col-span-4", title: t("brief.earnings.title"), body: t("brief.earnings.body"), visual: <Shot src={shots.earnings} alt={t("brief.earnings.alt")} sizes={SIZES_NARROW} stage /> },
    { key: "tiers", span: "lg:col-span-4", title: t("bento.tiers.title"), body: t("bento.tiers.body"), visual: <TiersVisual t={t} n={n} /> },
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
  const frame =
    "overflow-hidden rounded-[22px] border border-white/[.07] bg-[#0f0f12] shadow-[0_24px_48px_rgba(10,10,11,.16)]";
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

/** Palier de bonus : la barre de progression et les deux pastilles. */
function TiersVisual({ t, n }: { t: T; n: Intl.NumberFormat }) {
  return (
    <div className={cn(MOCK, "flex flex-col gap-3.5 p-4")}>
      <div className="flex items-center gap-2.5">
        <span className="flex size-10 items-center justify-center rounded-xl bg-[#7c5cbf]/10 text-lg">🏆</span>
        <div className="flex flex-col gap-0.5">
          <Mono className="text-[#0a0a0b]/45">{t("mock.nextTier")}</Mono>
          <span className={cn(INK, "text-sm font-semibold")}>{t("mock.tierGoal")}</span>
        </div>
      </div>
      <div className="flex flex-col gap-2">
        <div className="h-2.5 overflow-hidden rounded-full bg-[#0a0a0b]/[.07]">
          <span className="block h-full w-[64%] rounded-full bg-gradient-to-r from-[#7c5cbf] to-[#b39bef]" />
        </div>
        <div className="flex justify-between text-[11px] text-[#0a0a0b]/55">
          <span>{n.format(192_000)}</span>
          <span>{n.format(0.64 * 100)} %</span>
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5">
        <span className={cn(styles.mono, "rounded-full border border-green-700/25 bg-green-700/[.08] px-2 py-1 text-[9px] text-green-700")}>
          {t("mock.tierUnlocked")}
        </span>
        <span className={cn(styles.mono, "rounded-full border border-[#7c5cbf]/25 bg-[#7c5cbf]/10 px-2 py-1 text-[9px] text-[#7c5cbf]")}>
          {t("mock.tierCurrent")}
        </span>
      </div>
    </div>
  );
}

/** Trois notifications empilées en escalier. */
function NotifVisual({ t }: { t: T }) {
  const notes = [
    { icon: "🚀", bg: "bg-[#7c5cbf]/10", who: t("mock.notifSender"), at: "14:02", body: t("mock.notifViews"), offset: "ml-0" },
    { icon: "✉️", bg: "bg-green-700/10", who: t("mock.reminderSender"), at: "07:30", body: t("mock.reminderBody"), offset: "ml-4" },
    { icon: "💸", bg: "bg-amber-500/12", who: t("mock.paymentSender"), at: "09:00", body: t("mock.paymentBody"), offset: "ml-8" },
  ];
  return (
    <div className="flex flex-col gap-3">
      {notes.map((note) => (
        <div key={note.who} className={cn(MOCK, "flex gap-2.5 px-3.5 py-3", note.offset)}>
          <span className={cn("flex size-[30px] shrink-0 items-center justify-center rounded-[9px] text-sm", note.bg)}>
            {note.icon}
          </span>
          <div className="flex min-w-0 flex-col gap-0.5">
            <div className="flex items-baseline gap-1.5">
              <span className={cn(INK, "text-xs font-semibold")}>{note.who}</span>
              <Mono className="text-[9px] text-[#0a0a0b]/40">{note.at}</Mono>
            </div>
            <span className="text-[12.5px] leading-snug text-[#0a0a0b]/70">{note.body}</span>
          </div>
        </div>
      ))}
    </div>
  );
}
