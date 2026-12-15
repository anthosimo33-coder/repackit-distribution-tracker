import Image, { type StaticImageData } from "next/image";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { cn } from "@/lib/utils";
import { Reveal } from "./Reveal";
import styles from "./home.module.css";
import payLorena1080 from "@/public/landing/paiements/pay-lorena-1080.webp";
import payRegle1 from "@/public/landing/paiements/pay-regle-1.webp";
import payKelly956 from "@/public/landing/paiements/pay-kelly-956.webp";
import payQuentin320 from "@/public/landing/paiements/pay-quentin-320.webp";
import payJuliette400 from "@/public/landing/paiements/pay-juliette-400.webp";
import payJuliette1008 from "@/public/landing/paiements/pay-juliette-1008.webp";
import payKelly342 from "@/public/landing/paiements/pay-kelly-342.webp";
import paySarah760 from "@/public/landing/paiements/pay-sarah-760.webp";
import payListe from "@/public/landing/paiements/pay-liste-virements.webp";
import payRegle2 from "@/public/landing/paiements/pay-regle-2.webp";
import payKelly335 from "@/public/landing/paiements/pay-kelly-335.webp";
import payKelly235 from "@/public/landing/paiements/pay-kelly-235.webp";
import payIlona300 from "@/public/landing/paiements/pay-ilona-300.webp";
import payClara277 from "@/public/landing/paiements/pay-clara-277.webp";
import avatarLorena from "@/public/landing/videos/lorena-168k.jpg";
import avatarJuliette from "@/public/landing/videos/juliette-78k.jpg";
import avatarSarah from "@/public/landing/videos/sarah-121k.jpg";
import avatarKelly from "@/public/landing/videos/kelly-582k.jpg";
import posterKelly from "@/public/landing/temoignages/kelly.webp";
import posterJuliette from "@/public/landing/temoignages/juliette.webp";
import posterLorena from "@/public/landing/temoignages/lorena.webp";
import { PAID_VIDEO_CUES, PAID_VIDEO_FILES, PAID_VIDEO_IDS, cueTexts, type PaidVideoId } from "@/lib/paid-videos";
import { PaidLedgerVideo, PaidVideosProvider, PaidWallVideo, type PaidVideo } from "./PaidVideos";

/** Fond des captures d'application bancaire : la couleur de leur propre fond,
 *  pour que le cadre ne se voie pas pendant le chargement. */
const BANK = "#131b1e";
const BANK_DARK = "#1a1a1a";

type Payment = { kind: "payment"; src: StaticImageData; bg: string; name: string; amount: number; date: string };
type Shot =
  | Payment
  | { kind: "statement"; src: StaticImageData; bg: string }
  | { kind: "list"; src: StaticImageData }
  | { kind: "video"; id: PaidVideoId };

// i18n-exempt: prénoms, montants et dates lus sur les captures (données, pas interface)
const PAY_LORENA_1080: Payment = { kind: "payment", src: payLorena1080, bg: BANK, name: "Lorena", amount: 1080, date: "2026-11-10" };
// i18n-exempt: prénoms, montants et dates lus sur les captures (données, pas interface)
const PAY_KELLY_956: Payment = { kind: "payment", src: payKelly956, bg: BANK, name: "Kelly", amount: 956, date: "2026-10-06" };
// i18n-exempt: prénoms, montants et dates lus sur les captures (données, pas interface)
const PAY_JULIETTE_1008: Payment = { kind: "payment", src: payJuliette1008, bg: BANK, name: "Juliette", amount: 1008.33, date: "2026-11-05" };

// i18n-exempt: prénoms, montants et dates lus sur les captures (données, pas interface)
const COLUMNS: { down: boolean; seconds: number; shots: Shot[] }[] = [
  {
    down: false,
    seconds: 164,
    shots: [
      { kind: "payment", src: payClara277, bg: BANK_DARK, name: "Clara", amount: 276.67, date: "2026-12-04" },
      { kind: "video", id: "lorena" },
      PAY_LORENA_1080,
      { kind: "list", src: payRegle1 },
      { kind: "payment", src: payKelly235, bg: BANK_DARK, name: "Kelly", amount: 235.29, date: "2026-12-03" },
      { kind: "payment", src: payQuentin320, bg: BANK, name: "Quentin", amount: 320, date: "2026-10-21" },
      { kind: "video", id: "kelly" },
      PAY_KELLY_956,
      { kind: "payment", src: payJuliette400, bg: BANK, name: "Juliette", amount: 400, date: "2026-10-08" },
    ],
  },
  {
    down: true,
    seconds: 128,
    shots: [
      { kind: "payment", src: payIlona300, bg: BANK_DARK, name: "Ilona", amount: 300, date: "2026-12-03" },
      PAY_JULIETTE_1008,
      { kind: "video", id: "juliette" },
      { kind: "payment", src: payKelly342, bg: "#1c1c1c", name: "Kelly", amount: 341.84, date: "2026-11-24" },
      { kind: "payment", src: paySarah760, bg: BANK, name: "Sarah", amount: 760, date: "2026-11-05" },
      { kind: "statement", src: payListe, bg: "#232c2f" },
      { kind: "list", src: payRegle2 },
      { kind: "payment", src: payKelly335, bg: BANK, name: "Kelly", amount: 334.92, date: "2026-11-03" },
    ],
  },
];

// i18n-exempt: prénoms des créatrices (données, pas interface)
const LEDGER: {
  name: string;
  age: number | null;
  amount: number;
  period: "first" | "second" | "september";
  avatar: StaticImageData;
  face: string;
  video?: PaidVideoId;
}[] = [
  { name: "Lorena", age: 19, amount: 1080, period: "first", avatar: avatarLorena, face: "50% 40%", video: "lorena" },
  { name: "Juliette", age: null, amount: 1008, period: "second", avatar: avatarJuliette, face: "50% 35%", video: "juliette" },
  { name: "Sarah", age: 19, amount: 768, period: "first", avatar: avatarSarah, face: "50% 30%" },
  { name: "Kelly", age: 21, amount: 956, period: "september", avatar: avatarKelly, face: "45% 40%", video: "kelly" },
];

/** Chaque témoignage vidéo : son affiche, son virement, et celui qu'on propose ensuite. */
const VIDEOS: Record<PaidVideoId, { poster: StaticImageData; payment: Payment; next: PaidVideoId }> = {
  // Dans l'ordre de la liste : Lorena, Juliette, puis Kelly, qui renvoie à Lorena.
  lorena: { poster: posterLorena, payment: PAY_LORENA_1080, next: "juliette" },
  juliette: { poster: posterJuliette, payment: PAY_JULIETTE_1008, next: "kelly" },
  kelly: { poster: posterKelly, payment: PAY_KELLY_956, next: "lorena" },
};

const FACTS = ["delay", "transfer", "start"] as const;

/**
 * « Ce qu'elles ont perçu » : des paiements réels, en capture, à côté de ce
 * que chaque créatrice a touché. Remplace l'ancienne vitrine de l'espace
 * créateur (captures de l'app).
 *
 * Sur ordinateur, le texte et la liste à gauche, le mur à droite ; sur
 * téléphone, le mur passe entre le titre et la liste. Une seule source :
 * la grille place les trois blocs, le DOM garde l'ordre de lecture.
 */
export async function PaidWall() {
  const t = await getTranslations("home.paid");
  const locale = await getLocale();
  // Les sous-titres sont une liste : `t()` ne rend qu'une chaîne, on lit le catalogue de la langue.
  const cueCatalog = (await getMessages()).home.paid.videos;

  // L'espace fine insécable du français (U+202F) n'existe pas dans Clash
  // Display et sort de la police de secours, encore plus étroite. L'espace
  // insécable ordinaire reste dans Clash et prend le `word-spacing` du montant.
  const money = (value: number) =>
    new Intl.NumberFormat(locale, {
      style: "currency",
      // currency-hardcode-exempt: montants lus sur des virements bancaires en euros, la devise est celle de la capture
      currency: "EUR",
      minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
      maximumFractionDigits: 2,
    })
      .format(value)
      .replace(/ /g, " ");
  const day = (iso: string) =>
    new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: "Europe/Paris" }).format(
      new Date(`${iso}T12:00:00Z`),
    );
  const altOf = (shot: Exclude<Shot, { kind: "video" }>) =>
    shot.kind === "payment"
      ? t("altPayment", { amount: money(shot.amount), name: shot.name, date: day(shot.date) })
      : shot.kind === "statement"
        ? t("altStatement")
        : t("altList");
  const subOf = (row: (typeof LEDGER)[number]) => (row.age === null ? t("student") : t("studentAge", { age: row.age }));

  // Le serveur traduit tout : le client reçoit les sous-titres de la langue de la page.
  const videos = Object.fromEntries(
    PAID_VIDEO_IDS.map((id): [PaidVideoId, PaidVideo] => {
      const meta = VIDEOS[id];
      const row = LEDGER.find((r) => r.video === id)!;
      const next = LEDGER.find((r) => r.video === meta.next)!;
      return [
        id,
        {
          id,
          name: row.name,
          src: PAID_VIDEO_FILES[id].src,
          poster: meta.poster.src,
          duration: PAID_VIDEO_FILES[id].duration,
          seconds: PAID_VIDEO_FILES[id].seconds,
          cues: PAID_VIDEO_CUES[id],
          texts: cueTexts(cueCatalog[id].cues),
          title: t(`videos.${id}.title`, { amount: money(row.amount) }),
          sub: subOf(row),
          quote: t(`videos.${id}.quote`),
          avatar: row.avatar,
          face: row.face,
          payment: {
            image: meta.payment.src,
            bg: meta.payment.bg,
            alt: altOf(meta.payment),
            caption: t("videos.received", { date: day(meta.payment.date) }),
          },
          watchLabel: t("videos.watch", { name: row.name }),
          dialogLabel: t("videos.dialog", { name: row.name }),
          next: meta.next,
          nextLabel: t("videos.listenTo", { name: next.name }),
        },
      ];
    }),
  ) as Record<PaidVideoId, PaidVideo>;
  const labels = {
    listen: t("videos.listen"),
    pause: t("videos.pause"),
    resume: t("videos.resume"),
    replay: t("videos.replay"),
    close: t("videos.close"),
    subtitles: t("videos.subtitles"),
    sound: t("videos.sound"),
  };

  return (
    <section aria-labelledby="paid-title" className="relative overflow-hidden px-[var(--gutter)] py-[var(--section-y)]">
      <span aria-hidden className={styles.seam} />
      <span aria-hidden className={styles.seamGlow} />
      <span
        aria-hidden
        className="pointer-events-none absolute top-[30%] -right-40 size-[900px] rounded-full bg-[radial-gradient(closest-side,rgba(124,92,191,.26),rgba(124,92,191,0))]"
      />
      <PaidVideosProvider videos={videos} labels={labels}>
        <div className="relative mx-auto flex w-full max-w-[1248px] flex-col gap-12 md:gap-24">
          <div className="grid gap-8 lg:grid-cols-[400px_minmax(0,1fr)] lg:grid-rows-[auto_1fr] lg:gap-x-16 lg:gap-y-10">
            <Reveal className="flex flex-col gap-4 md:gap-6 lg:col-start-1 lg:row-start-1 lg:pt-6">
              <span className={cn(styles.mono, "text-[#b39bef]")}>{t("label")}</span>
              <h2 id="paid-title" className={cn(styles.display, "m-0 text-[length:var(--step3)] leading-[.98]")}>
                {t("title")}
              </h2>
              <p className="m-0 text-[length:var(--step0)] leading-relaxed text-[#f4f4f5]/70">{t("body")}</p>
            </Reveal>

            <Reveal
              delay={120}
              className="lg:col-start-2 lg:row-span-2 lg:row-start-1"
            >
              <div
                role="region"
                aria-label={t("wallLabel")}
                className={cn(styles.payWall, "grid h-[520px] grid-cols-2 gap-3 overflow-hidden md:h-[640px] md:gap-5 lg:h-[780px]")}
              >
                {COLUMNS.map((col, c) => (
                  <div key={c} className="min-w-0">
                    <div
                      className={cn(styles.payTrack, col.down && styles.payTrackDown)}
                      style={{ "--pay": `${col.seconds}s` } as React.CSSProperties}
                    >
                      {/* Deux fois la même colonne : la seconde, décorative, boucle le
                          défilement. Les lecteurs d'écran n'en lisent qu'une. */}
                      {[0, 1].flatMap((copy) =>
                        col.shots.map((shot, i) =>
                          shot.kind === "video" ? (
                            <PaidWallVideo key={`${copy}-${i}`} id={shot.id} duplicate={copy === 1} />
                          ) : (
                            <figure
                              key={`${copy}-${i}`}
                              aria-hidden={copy === 1 || undefined}
                              className="m-0 mb-3 overflow-hidden rounded-xl border border-white/10 md:mb-5 md:rounded-2xl"
                              style={{ background: shot.kind === "list" ? "#ffffff" : shot.bg }}
                            >
                              <Image
                                src={shot.src}
                                alt={copy === 1 ? "" : altOf(shot)}
                                sizes="(min-width: 1024px) 382px, 46vw"
                                className="block h-auto w-full"
                              />
                              {shot.kind === "list" && (
                                <figcaption
                                  className={cn(
                                    styles.mono,
                                    // `!` : la classe `mono` (module CSS, hors couche) fixe
                                    // sa propre taille et battrait la classe Tailwind.
                                    "border-t border-white/10 bg-[#111114] px-2.5 py-2 text-[9px]! text-[#f4f4f5]/60 md:px-4 md:py-3 md:text-[11px]!",
                                  )}
                                >
                                  {t("listCaption")}
                                </figcaption>
                              )}
                            </figure>
                          ),
                        ),
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </Reveal>

            <Reveal as="div" delay={80} className="lg:col-start-1 lg:row-start-2">
              <ul className="m-0 list-none border-b border-white/10 p-0">
                {LEDGER.map((row) => {
                  const content = (
                    <>
                      <Image
                        src={row.avatar}
                        alt=""
                        sizes="44px"
                        className={cn(
                          "size-10 shrink-0 rounded-full object-cover md:size-11",
                          // L'anneau des stories : cette ligne a une vidéo.
                          row.video &&
                            "shadow-[0_0_0_2px_#0a0a0b,0_0_0_4px_#9d7fe8] transition-shadow duration-200 group-hover/row:shadow-[0_0_0_2px_#0a0a0b,0_0_0_4.5px_#b39bef]",
                        )}
                        style={{ objectPosition: row.face }}
                      />
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="flex items-center gap-2.5">
                          <span className={cn(styles.display, "text-xl md:text-[22px]")}>{row.name}</span>
                          {row.video && (
                            <span
                              aria-hidden
                              className="inline-flex h-[22px] items-center gap-[5px] rounded-full pr-2 pl-[7px] font-[family-name:var(--font-plex)] text-xs font-medium tracking-[.04em] text-[#b39bef] ring-1 ring-[#b39bef]/45 transition-colors duration-200 ring-inset group-hover/row:bg-[#9d7fe8] group-hover/row:text-[#0a0a0b] group-hover/row:ring-[#9d7fe8]"
                            >
                              <svg viewBox="0 0 8 9" className="h-[9px] w-2">
                                <path d="M0 .8v7.4a.6.6 0 0 0 .9.5l6.4-3.7a.6.6 0 0 0 0-1L.9.3A.6.6 0 0 0 0 .8Z" fill="currentColor" />
                              </svg>
                              {PAID_VIDEO_FILES[row.video].duration}
                            </span>
                          )}
                        </span>
                        <span className="text-[13px] text-[#f4f4f5]/60">{subOf(row)}</span>
                      </span>
                      <span className="flex flex-col items-end gap-0.5 text-right">
                        {/* L'espace de Clash fait 0,15 em : sans `word-spacing`,
                            « 1 080 € » se lit « 1080 € ». */}
                        <span className={cn(styles.display, "text-[26px] tabular-nums [word-spacing:.12em] md:text-[30px]")}>
                          {money(row.amount)}
                        </span>
                        <span className="text-[13px] text-[#f4f4f5]/60">{t(`period.${row.period}`)}</span>
                      </span>
                    </>
                  );
                  return row.video ? (
                    <li key={row.name} className="border-t border-white/10 py-1">
                      <PaidLedgerVideo id={row.video}>{content}</PaidLedgerVideo>
                    </li>
                  ) : (
                    <li key={row.name} className="flex items-center gap-3.5 border-t border-white/10 py-4 md:gap-4 md:py-[18px]">
                      {content}
                    </li>
                  );
                })}
              </ul>
            </Reveal>
          </div>

          <ul className="m-0 grid list-none gap-0 p-0 md:grid-cols-3 md:gap-16 md:border-t md:border-white/10 md:pt-10">
            {FACTS.map((k, i) => (
              <Reveal
                as="li"
                key={k}
                delay={i * 70}
                className="flex flex-col gap-2 border-t border-white/10 py-5 md:gap-3 md:border-t-0 md:py-0"
              >
                <span className={cn(styles.display, "text-[32px] leading-none md:text-[44px]")}>{t(`facts.${k}.title`)}</span>
                <span className="text-[15px] leading-relaxed text-[#f4f4f5]/65 md:text-base">{t(`facts.${k}.body`)}</span>
              </Reveal>
            ))}
          </ul>
        </div>
      </PaidVideosProvider>
    </section>
  );
}
