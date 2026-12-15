"use client";

import Image, { type StaticImageData } from "next/image";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { cueIndexAt, type Cue, type PaidVideoId } from "@/lib/paid-videos";
import styles from "./home.module.css";

/** Tout ce qu'il faut pour montrer un témoignage, déjà traduit par le serveur. */
export type PaidVideo = {
  id: PaidVideoId;
  name: string;
  src: string;
  poster: string;
  duration: string;
  seconds: number;
  cues: readonly Cue[];
  texts: string[];
  title: string;
  sub: string;
  quote: string;
  avatar: StaticImageData;
  face: string;
  payment: { image: StaticImageData; bg: string; alt: string; caption: string };
  watchLabel: string;
  dialogLabel: string;
  next: PaidVideoId;
  nextLabel: string;
};

export type PaidVideoLabels = {
  listen: string;
  pause: string;
  resume: string;
  replay: string;
  close: string;
  subtitles: string;
  sound: string;
};

type Phase = "loading" | "playing" | "paused" | "ended";

type Ctx = {
  videos: Record<PaidVideoId, PaidVideo>;
  labels: PaidVideoLabels;
  openId: PaidVideoId | null;
  open: (id: PaidVideoId) => void;
};

const PaidVideosContext = createContext<Ctx | null>(null);

function usePaidVideos(): Ctx {
  const ctx = useContext(PaidVideosContext);
  // i18n-exempt: erreur de programmation, jamais montrée au visiteur
  if (!ctx) throw new Error("PaidVideos: composant hors de <PaidVideosProvider>");
  return ctx;
}

const reducedMotion = () =>
  typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/**
 * Les témoignages vidéo de « Ce qu'ils ont perçu » : une carte dans le mur de
 * virements, une puce dans la liste des montants, et un seul lecteur pour les
 * deux. Le lecteur est une `<dialog>` native : piège du focus, Échap et
 * couche supérieure viennent du navigateur.
 *
 * La lecture démarre DANS le clic, sur une `<video>` toujours montée : Safari
 * ne lance le son que si `play()` part du geste lui-même.
 */
export function PaidVideosProvider({
  videos,
  labels,
  children,
}: {
  videos: Record<PaidVideoId, PaidVideo>;
  labels: PaidVideoLabels;
  children: React.ReactNode;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const [openId, setOpenId] = useState<PaidVideoId | null>(null);
  const [phase, setPhase] = useState<Phase>("loading");
  const [t, setT] = useState(0);
  const [captions, setCaptions] = useState(true);
  const [muted, setMuted] = useState(false);
  const [length, setLength] = useState(0);

  const open = useCallback(
    (id: PaidVideoId) => {
      const v = videoRef.current;
      const d = dialogRef.current;
      if (!v || !d) return;
      const item = videos[id];
      // La source se pose à la main : liée au rendu, React la réécrirait et
      // relancerait le chargement au milieu de la lecture.
      if (v.getAttribute("src") !== item.src) v.setAttribute("src", item.src);
      v.muted = false;
      try {
        v.currentTime = 0;
      } catch {
        // Métadonnées pas encore chargées : la vidéo part de 0 de toute façon.
      }
      setOpenId(id);
      setPhase("loading");
      setT(0);
      setMuted(false);
      setLength(item.seconds);
      if (!d.open) {
        returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        d.showModal();
        document.documentElement.style.overflow = "hidden";
      }
      v.play().catch(() => setPhase("paused"));
    },
    [videos],
  );

  const close = useCallback(() => dialogRef.current?.close(), []);

  // Échap, le bouton fermer et le clic hors du lecteur passent tous par ici.
  const onClose = useCallback(() => {
    videoRef.current?.pause();
    document.documentElement.style.overflow = "";
    setOpenId(null);
    returnFocus.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => () => {
    document.documentElement.style.overflow = "";
  }, []);

  const toggle = () => {
    const v = videoRef.current;
    if (!v || !openId) return;
    if (phase === "ended") return open(openId);
    if (v.paused) {
      v.play().catch(() => setPhase("paused"));
      setPhase("playing");
    } else {
      v.pause();
      setPhase("paused");
    }
  };

  const toggleSound = () => {
    const v = videoRef.current;
    if (!v) return;
    v.muted = !v.muted;
    setMuted(v.muted);
  };

  const item = openId ? videos[openId] : null;
  const cue = item && captions && (phase === "playing" || phase === "paused") ? item.texts[cueIndexAt(item.cues, t)] : "";
  const progress = item ? Math.min(100, (t / (length || item.seconds)) * 100) : 0;
  const dim = phase === "loading" ? "bg-[#0a0a0b]/30" : phase === "paused" ? "bg-[#0a0a0b]/30" : phase === "ended" ? "bg-[#0a0a0b]/60" : "bg-transparent";
  const nextItem = item ? videos[item.next] : null;

  return (
    <PaidVideosContext.Provider value={{ videos, labels, openId, open }}>
      {children}
      <dialog
        ref={dialogRef}
        aria-label={item?.dialogLabel}
        onClose={onClose}
        onClick={(e) => {
          // Un clic sur le fond (la dialog elle-même) ferme, comme Échap.
          if (e.target === e.currentTarget) close();
        }}
        className="fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none overflow-hidden bg-transparent p-0 text-[#f4f4f5] backdrop:bg-[#060608]/85 backdrop:backdrop-blur-xl"
      >
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) close();
          }}
          className="flex size-full items-center justify-center transition-[opacity,transform] duration-300 ease-[cubic-bezier(.16,1,.3,1)] motion-reduce:transition-none lg:gap-20 starting:scale-[.97] starting:opacity-0"
        >
          <div className="relative size-full shrink-0 overflow-hidden bg-black lg:aspect-[9/16] lg:h-[min(760px,calc(100dvh-140px))] lg:w-auto lg:rounded-3xl lg:shadow-[0_40px_120px_rgba(0,0,0,.55),0_0_0_1px_rgba(255,255,255,.08)]">
            <video
              ref={videoRef}
              poster={item?.poster}
              playsInline
              preload="none"
              onTimeUpdate={(e) => setT(e.currentTarget.currentTime)}
              onLoadedMetadata={(e) => setLength(e.currentTarget.duration || 0)}
              onPlaying={() => setPhase("playing")}
              onWaiting={() => setPhase((p) => (p === "playing" ? "loading" : p))}
              // Une pause venue d'ailleurs (casque, écran de verrouillage) doit se voir aussi.
              onPause={() => setPhase((p) => (p === "playing" ? "paused" : p))}
              onEnded={() => setPhase("ended")}
              className="absolute inset-0 size-full object-cover object-[50%_30%] lg:object-center"
            />
            <span aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-40 bg-gradient-to-b from-black/55 to-transparent lg:hidden" />
            <span aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-[46%] bg-gradient-to-b from-transparent to-black/70 lg:h-[38%] lg:to-black/55" />
            <span aria-hidden className={cn("pointer-events-none absolute inset-0 transition-colors duration-300", dim)} />

            <button
              type="button"
              aria-label={phase === "playing" ? labels.pause : phase === "ended" ? labels.replay : labels.resume}
              onClick={toggle}
              className="peer absolute inset-0 z-[2] cursor-pointer"
            />

            <span
              aria-hidden
              className="absolute inset-x-3 top-[max(10px,env(safe-area-inset-top))] z-[3] h-[3px] overflow-hidden rounded-full bg-white/30 lg:inset-x-0 lg:top-auto lg:bottom-0 lg:h-1 lg:rounded-none lg:bg-white/20"
            >
              <span className="block h-full bg-white transition-[width] duration-300 ease-linear lg:bg-[#9d7fe8]" style={{ width: `${progress}%` }} />
            </span>

            {item && (
              <div className="absolute inset-x-0 top-[max(22px,calc(env(safe-area-inset-top)+12px))] z-[3] flex items-center justify-between gap-2 pr-1.5 pl-4 lg:hidden">
                <div className="flex min-w-0 items-center gap-2.5">
                  <Image
                    src={item.avatar}
                    alt=""
                    sizes="36px"
                    className="size-9 shrink-0 rounded-full object-cover shadow-[0_0_0_2px_#000,0_0_0_3.5px_#9d7fe8]"
                    style={{ objectPosition: item.face }}
                  />
                  <div className="min-w-0">
                    <div className="text-base leading-tight font-semibold text-white">{item.name}</div>
                    <div className="truncate text-[13px] text-white/75">{item.sub}</div>
                  </div>
                </div>
                <div className="flex shrink-0">
                  <CaptionsButton on={captions} label={labels.subtitles} onClick={() => setCaptions((c) => !c)} />
                  <SoundButton muted={muted} label={labels.sound} onClick={toggleSound} />
                  <button type="button" aria-label={labels.close} onClick={close} className="flex size-11 cursor-pointer items-center justify-center">
                    <CloseIcon className="size-[22px]" />
                  </button>
                </div>
              </div>
            )}
            <div className="absolute top-4 right-4 z-[3] hidden gap-2 lg:flex">
              <CaptionsButton on={captions} label={labels.subtitles} onClick={() => setCaptions((c) => !c)} glass />
              <SoundButton muted={muted} label={labels.sound} onClick={toggleSound} glass />
            </div>

            {cue && (
              <div aria-hidden className="pointer-events-none absolute inset-x-[22px] bottom-[max(132px,calc(env(safe-area-inset-bottom)+124px))] z-[1] text-center lg:inset-x-6 lg:bottom-[52px]">
                <Caption className="text-lg lg:text-xl">{cue}</Caption>
              </div>
            )}
            {item && (
              <div aria-hidden className="pointer-events-none absolute inset-x-5 bottom-[max(40px,calc(env(safe-area-inset-bottom)+24px))] z-[1] lg:hidden">
                {/* L'espace de Clash fait 0,15 em : sans `word-spacing`, « 1 080 € » se lit « 1080 € ». */}
                <div className={cn(styles.display, "text-[28px] leading-[1.05] text-balance text-white [word-spacing:.12em]")}>
                  {item.title}
                </div>
              </div>
            )}

            {phase === "loading" && item && (
              <span aria-hidden className="pointer-events-none absolute top-1/2 left-1/2 z-[3] flex size-16 -translate-1/2 items-center justify-center rounded-full bg-[#0a0a0b]/45 backdrop-blur-md">
                <svg viewBox="0 0 32 32" fill="none" className="size-9 animate-spin motion-reduce:animate-none">
                  <circle cx="16" cy="16" r="13" stroke="rgba(255,255,255,.22)" strokeWidth="3" />
                  <path d="M16 3a13 13 0 0 1 13 13" stroke="#b39bef" strokeWidth="3" strokeLinecap="round" />
                </svg>
              </span>
            )}
            {phase === "paused" && (
              <Pill className="pointer-events-none absolute top-1/2 left-1/2 z-[3] -translate-1/2" icon="play">
                {labels.resume}
              </Pill>
            )}
            {phase === "playing" && (
              <Pill className="pointer-events-none absolute top-1/2 left-1/2 z-[3] hidden -translate-1/2 opacity-0 transition-opacity duration-200 lg:flex lg:peer-hover:opacity-100" icon="pause">
                {labels.pause}
              </Pill>
            )}
            {phase === "ended" && nextItem && item && (
              <div className="absolute inset-x-8 top-1/2 z-[3] flex -translate-y-1/2 flex-col items-stretch gap-3 lg:items-center">
                <button
                  type="button"
                  onClick={() => open(item.next)}
                  className="flex h-14 cursor-pointer items-center justify-center gap-3 rounded-full bg-[#f4f4f5] pr-6 pl-2 text-base font-semibold text-[#0a0a0b]"
                >
                  <Image
                    src={nextItem.avatar}
                    alt=""
                    sizes="40px"
                    className="size-10 rounded-full object-cover shadow-[0_0_0_2px_#f4f4f5,0_0_0_4px_#9d7fe8]"
                    style={{ objectPosition: nextItem.face }}
                  />
                  {item.nextLabel}
                </button>
                <button
                  type="button"
                  onClick={() => open(item.id)}
                  className="flex h-[52px] cursor-pointer items-center justify-center gap-2 rounded-full border border-white/40 bg-[#0a0a0b]/35 px-5 text-[15px] font-semibold text-white backdrop-blur-md lg:h-12"
                >
                  <ReplayIcon className="size-4" />
                  {labels.replay}
                </button>
              </div>
            )}
          </div>

          {item && (
            <div className="hidden max-h-[calc(100dvh-80px)] w-[440px] flex-col gap-8 overflow-y-auto lg:flex">
              <div className="flex items-center gap-4">
                <Image
                  src={item.avatar}
                  alt=""
                  sizes="52px"
                  className="size-[52px] rounded-full object-cover shadow-[0_0_0_2px_#0b0b0e,0_0_0_4px_#9d7fe8]"
                  style={{ objectPosition: item.face }}
                />
                <div>
                  <div className={cn(styles.display, "text-[26px] leading-tight")}>{item.name}</div>
                  <div className="mt-0.5 text-[15px] text-[#f4f4f5]/60">{item.sub}</div>
                </div>
              </div>
              <p className={cn(styles.display, "m-0 text-[30px] leading-[1.12] text-pretty")}>{item.quote}</p>
              <figure className="m-0 overflow-hidden rounded-2xl border border-white/10" style={{ background: item.payment.bg }}>
                <Image src={item.payment.image} alt={item.payment.alt} sizes="440px" className="block h-auto w-full" />
                <figcaption className={cn(styles.mono, "border-t border-white/10 bg-[#111114] px-4 py-3 text-[#f4f4f5]/60")}>
                  {item.payment.caption}
                </figcaption>
              </figure>
            </div>
          )}

          <button
            type="button"
            aria-label={labels.close}
            onClick={close}
            className="fixed top-8 right-8 hidden size-12 cursor-pointer items-center justify-center rounded-full border border-white/15 bg-white/5 transition-colors hover:bg-white/10 lg:flex"
          >
            <CloseIcon className="size-[18px]" />
          </button>
        </div>
      </dialog>
    </PaidVideosContext.Provider>
  );
}

/**
 * Carte vidéo du mur de virements : tourne sans le son, sous-titrée, tant
 * qu'on la voit (et jamais avec « réduire les animations »). Un clic ouvre le
 * lecteur avec le son. La copie qui boucle le défilement est muette pour les
 * lecteurs d'écran et sort de l'ordre de tabulation.
 */
export function PaidWallVideo({ id, duplicate }: { id: PaidVideoId; duplicate: boolean }) {
  const { videos, labels, openId, open } = usePaidVideos();
  const item = videos[id];
  const boxRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [seen, setSeen] = useState(false);
  const [live, setLive] = useState(false);
  const [t, setT] = useState(0);

  useEffect(() => {
    const el = boxRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([entry]) => setSeen(!!entry?.isIntersecting), { threshold: 0.25 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    if (seen && !openId && !reducedMotion()) {
      v.muted = true;
      v.play()
        .then(() => setLive(true))
        .catch(() => setLive(false));
    } else {
      v.pause();
    }
  }, [seen, openId]);

  const cue = live ? item.texts[cueIndexAt(item.cues, t)] : "";

  return (
    <div
      ref={boxRef}
      aria-hidden={duplicate || undefined}
      className="group/video relative mb-3 aspect-[2/3] overflow-hidden rounded-[14px] bg-black shadow-[0_0_0_1px_rgba(255,255,255,.12)] transition-shadow duration-300 hover:shadow-[0_0_0_2px_#9d7fe8,0_24px_60px_rgba(0,0,0,.5)] md:mb-5 md:aspect-[4/5] md:rounded-[20px]"
    >
      <video
        ref={videoRef}
        src={item.src}
        poster={item.poster}
        muted
        loop
        playsInline
        preload="none"
        aria-hidden
        onTimeUpdate={(e) => setT(e.currentTarget.currentTime)}
        className="absolute inset-0 size-full object-cover object-[50%_30%]"
      />
      <span aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-[58%] bg-gradient-to-b from-transparent to-black/80" />
      <span
        aria-hidden
        className="absolute top-2.5 right-2.5 flex size-7 items-center justify-center rounded-full bg-[#0a0a0b]/45 backdrop-blur-md md:top-3.5 md:right-3.5 md:size-[34px]"
      >
        <MutedIcon className="size-3.5 md:size-4" />
      </span>
      {cue && (
        <div aria-hidden className="pointer-events-none absolute inset-x-5 bottom-[104px] hidden text-center md:block">
          <Caption className="text-base">{cue}</Caption>
        </div>
      )}
      <div aria-hidden className="pointer-events-none absolute inset-x-2.5 bottom-2.5 flex items-end justify-between gap-2.5 md:inset-x-[18px] md:bottom-[18px]">
        <div className="min-w-0">
          <div className={cn(styles.display, "text-[17px] leading-[1.1] text-white md:text-[22px]")}>{item.name}</div>
          <div className="mt-1 hidden text-[15px] leading-snug text-white/80 md:block">{item.title}</div>
          <div className={cn(styles.mono, "mt-0.5 text-white/75 md:hidden")}>{item.duration}</div>
        </div>
        <span className="flex h-10 shrink-0 items-center gap-2.5 rounded-full bg-[#f4f4f5] p-[5px] text-[#0a0a0b] shadow-[0_8px_24px_rgba(0,0,0,.3)] transition-[padding,box-shadow] duration-300 md:h-12 md:p-[7px] md:group-hover/video:pr-[18px] md:group-hover/video:shadow-[0_0_0_4px_rgba(157,127,232,.45),0_12px_30px_rgba(0,0,0,.35)] md:group-focus-within/video:pr-[18px]">
          <span className="flex size-[30px] items-center justify-center rounded-full bg-[#0a0a0b] md:size-[34px]">
            <PlayIcon className="size-3.5" />
          </span>
          <span className="hidden items-baseline gap-2.5 whitespace-nowrap md:group-hover/video:flex md:group-focus-within/video:flex">
            <span className="text-[15px] font-semibold">{labels.listen}</span>
            <span className={cn(styles.mono, "text-[#0a0a0b]/60")}>{item.duration}</span>
          </span>
        </span>
      </div>
      <button
        type="button"
        aria-label={item.watchLabel}
        tabIndex={duplicate ? -1 : undefined}
        onClick={() => open(id)}
        className="absolute inset-0 z-[2] cursor-pointer rounded-[inherit] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#b39bef]"
      />
    </div>
  );
}

/** Ligne de la liste des montants qui a une vidéo : toute la ligne l'ouvre. */
export function PaidLedgerVideo({ id, children }: { id: PaidVideoId; children: React.ReactNode }) {
  const { videos, open } = usePaidVideos();
  return (
    <button
      type="button"
      aria-label={videos[id].watchLabel}
      onClick={() => open(id)}
      className="group/row -mx-3 flex w-[calc(100%+1.5rem)] cursor-pointer items-center gap-3.5 rounded-2xl px-3 py-3 text-left transition-colors duration-200 hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-[#b39bef] md:gap-4 md:py-[14px]"
    >
      {children}
    </button>
  );
}

function Caption({ className, children }: { className?: string; children: React.ReactNode }) {
  return (
    <span
      className={cn(
        "rounded-[7px] bg-[#0a0a0b]/60 px-2.5 py-1 leading-[1.75] font-semibold text-white [box-decoration-break:clone] [-webkit-box-decoration-break:clone]",
        className,
      )}
    >
      {children}
    </span>
  );
}

function Pill({ icon, className, children }: { icon: "play" | "pause"; className?: string; children: React.ReactNode }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex h-[52px] items-center gap-2.5 rounded-full bg-[#f4f4f5] pr-[22px] pl-2 whitespace-nowrap text-[#0a0a0b] shadow-[0_14px_36px_rgba(0,0,0,.35)]",
        className,
      )}
    >
      <span className="flex size-9 items-center justify-center rounded-full bg-[#0a0a0b]">
        {icon === "play" ? <PlayIcon className="size-[15px]" /> : <PauseIcon className="size-3.5" />}
      </span>
      <span className="text-base font-semibold">{children}</span>
    </span>
  );
}

function CaptionsButton({ on, label, onClick, glass }: { on: boolean; label: string; onClick: () => void; glass?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={on}
      onClick={onClick}
      className={cn(
        "flex cursor-pointer items-center justify-center transition-opacity",
        glass ? "size-10 rounded-full bg-[#0a0a0b]/40 backdrop-blur-md" : "size-11",
        !on && "opacity-45",
      )}
    >
      <svg viewBox="0 0 22 16" fill="none" aria-hidden className="h-4 w-[22px]">
        <rect x="1" y="1" width="20" height="14" rx="3" stroke="#fff" strokeWidth="1.6" />
        <path d="M9.4 6.1a2.4 2.4 0 1 0 0 3.8M16.4 6.1a2.4 2.4 0 1 0 0 3.8" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    </button>
  );
}

function SoundButton({ muted, label, onClick, glass }: { muted: boolean; label: string; onClick: () => void; glass?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={!muted}
      onClick={onClick}
      className={cn(
        "flex cursor-pointer items-center justify-center",
        glass ? "size-10 rounded-full bg-[#0a0a0b]/40 backdrop-blur-md" : "size-11",
      )}
    >
      {muted ? <MutedIcon className="size-5 lg:size-[18px]" /> : <SoundIcon className="size-5 lg:size-[18px]" />}
    </button>
  );
}

function PlayIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={className}>
      <path d="M8 5.5v13a1 1 0 0 0 1.52.85l10.4-6.5a1 1 0 0 0 0-1.7L9.52 4.65A1 1 0 0 0 8 5.5Z" fill="#fff" />
    </svg>
  );
}

function PauseIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={className}>
      <rect x="5" y="4" width="5" height="16" rx="1.5" fill="#fff" />
      <rect x="14" y="4" width="5" height="16" rx="1.5" fill="#fff" />
    </svg>
  );
}

function SoundIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden className={className}>
      <path d="M11 5 6 9H3v6h3l5 4V5Z" fill="#fff" />
      <path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" />
    </svg>
  );
}

function MutedIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden className={className}>
      <path d="M11 5 6 9H3v6h3l5 4V5Z" fill="#fff" />
      <path d="m16 9 6 6M22 9l-6 6" />
    </svg>
  );
}

function CloseIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" aria-hidden className={className}>
      <path d="M6 6l12 12M18 6 6 18" />
    </svg>
  );
}

function ReplayIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden className={className}>
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5" />
    </svg>
  );
}
