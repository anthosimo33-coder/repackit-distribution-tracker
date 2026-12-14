"use client";

import { useId, useState, type ReactNode } from "react";
import Link from "next/link";
import { useMutation } from "convex/react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ArrowUpIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  groupByDay,
  lastTeamMessage,
  quickReplies,
  relativeDay,
  threadTail,
  type MissionThreadData as Thread,
  type ThreadMsg,
} from "@/lib/mission-thread";
import { emojiSeul } from "@/convex/emojiModel";
import { useConvexError } from "@/lib/use-convex-error";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { cn } from "@/lib/utils";

/**
 * LE FIL D'UNE MISSION — axe 6 de l'espace créatrice.
 *
 *  - `MissionThreadBlock` (maquette A1) : sur la fiche. Le dernier message de
 *    l'équipe (le motif d'un refus en premier), ce qu'elle a écrit depuis, les
 *    réponses rapides et le champ « Écrire à l'équipe ». L'en-tête ouvre le fil.
 *  - `MissionThreadView` (maquette A2) : le fil en plein écran, jour par jour.
 *
 * L'équipe peut réagir à ses messages avec un emoji (messagerie de l'admin) :
 * la réaction s'affiche sous la bulle, sans e-mail. Un message fait seulement
 * d'emojis s'affiche en grand, des deux côtés (maquette du 14/12/2026).
 *
 * Textes rendus en TEXTE BRUT (saisie libre d'un rôle à l'autre). En lecture
 * seule (admin « voir comme »), ni réponses rapides ni champ : l'observation
 * n'écrit jamais.
 */

const MAX = 1000;

function useTeamLabel(thread: Thread) {
  const t = useTranslations("portal.thread");
  const author = lastTeamMessage(thread.messages)?.author ?? null;
  const label = author
    ? t("team", { name: author, project: thread.projectName })
    : t("teamOnly", { project: thread.projectName });
  const initial = (author ?? thread.projectName).trim().charAt(0).toLocaleUpperCase() || "·";
  return { label, initial };
}

/** « hier », « 09:12 » (aujourd'hui), sinon « 3 déc. ». */
function useWhen() {
  const t = useTranslations("portal.thread");
  const loc = useIntlLocale();
  // Ancre temporelle stable au montage (`Date.now()` au rendu est impur).
  const [now] = useState(() => Date.now());
  return (at: number) => {
    const rel = relativeDay(at, now);
    if (rel === "today") return new Intl.DateTimeFormat(loc, { hour: "2-digit", minute: "2-digit" }).format(at);
    if (rel === "yesterday") return t("yesterday");
    return new Intl.DateTimeFormat(loc, { day: "numeric", month: "short" }).format(at);
  };
}

function useSend(
  projectId: Id<"projects">,
  assignmentId: Id<"assignments">,
) {
  const t = useTranslations("portal.thread");
  const send = useMutation(api.missionThread.sendMyMissionMessage);
  const showError = useConvexError();
  const [sending, setSending] = useState(false);
  return {
    sending,
    send: async (text: string) => {
      if (sending || text.trim() === "") return false;
      setSending(true);
      try {
        await send({ projectId, id: assignmentId, text });
        return true;
      } catch (e) {
        toast.error(showError(e, t("sendFailed")));
        return false;
      } finally {
        setSending(false);
      }
    },
  };
}

function QuickReplies({
  replies,
  disabled,
  onPick,
  className,
}: {
  replies: ReturnType<typeof quickReplies>;
  disabled: boolean;
  onPick: (text: string) => void;
  className?: string;
}) {
  const t = useTranslations("portal.thread");
  if (replies.length === 0) return null;
  return (
    <div role="group" aria-label={t("quickAria")} className={cn("flex flex-wrap gap-2", className)}>
      {replies.map((k) => (
        <button
          key={k}
          type="button"
          disabled={disabled}
          data-testid="thread-quick"
          onClick={() => onPick(t(`quick.${k}`))}
          className="h-10 rounded-full border border-[#d4d4d8] bg-white px-3.5 text-[15px] font-semibold text-slate-900 transition-colors hover:bg-slate-50 disabled:opacity-50"
        >
          {t(`quick.${k}`)}
        </button>
      ))}
    </div>
  );
}

function Composer({
  onSend,
  sending,
  tone,
  className,
}: {
  onSend: (text: string) => Promise<boolean>;
  sending: boolean;
  /** `card` = sur la fiche (A1), `bar` = barre du bas de l'écran plein (A2). */
  tone: "card" | "bar";
  className?: string;
}) {
  const t = useTranslations("portal.thread");
  const id = useId();
  const [text, setText] = useState("");
  return (
    <form
      className={cn("relative", className)}
      onSubmit={async (e) => {
        e.preventDefault();
        if (await onSend(text)) setText("");
      }}
    >
      <label htmlFor={id} className="sr-only">
        {t("placeholder")}
      </label>
      <input
        id={id}
        type="text"
        value={text}
        maxLength={MAX}
        enterKeyHint="send"
        autoComplete="off"
        placeholder={t("placeholder")}
        onChange={(e) => setText(e.target.value)}
        data-testid="thread-input"
        className={cn(
          "h-12 w-full rounded-full border border-[#d4d4d8] pr-14 pl-4 text-base text-slate-900 placeholder:text-slate-500 focus:border-slate-400 focus:outline-none",
          tone === "card" ? "bg-white" : "bg-[#f7f7f8]",
        )}
      />
      <button
        type="submit"
        aria-label={t("send")}
        disabled={sending || text.trim() === ""}
        data-testid="thread-send"
        className={cn(
          // Pleine couleur même champ vide, comme la maquette : le bouton est
          // seulement inactif tant qu'il n'y a rien à envoyer.
          "absolute top-1 right-1 flex size-10 items-center justify-center rounded-full text-white transition-opacity",
          tone === "card" ? "bg-[#111114]" : "bg-primary",
          sending && "opacity-60",
        )}
      >
        <ArrowUpIcon className="size-[18px]" strokeWidth={2.2} />
      </button>
    </form>
  );
}

function Bubble({ m, size }: { m: ThreadMsg; size: "lg" | "md" }) {
  if (emojiSeul(m.text)) {
    return (
      <p
        data-testid={m.from === "team" ? "thread-team" : "thread-me"}
        data-kind={m.kind}
        data-big="true"
        className={cn(
          "relative px-0.5 text-[46px] leading-[1.1]",
          m.from === "team" ? "self-start" : "self-end",
          m.reactions?.length && "mb-3",
        )}
      >
        {m.text}
        {m.from === "creator" && <Reactions m={m} />}
      </p>
    );
  }
  return m.from === "team" ? (
    <p
      data-testid="thread-team"
      data-kind={m.kind}
      className={cn(
        "self-start rounded-[4px_18px_18px_18px] border border-[#e7e7ea] bg-white leading-[1.45] break-words whitespace-pre-wrap text-slate-900",
        size === "lg" ? "w-full px-4 py-3.5 text-[17px]" : "max-w-[290px] px-3.5 py-3 text-base",
      )}
    >
      {m.text}
    </p>
  ) : (
    <p
      data-testid="thread-me"
      className={cn(
        "relative max-w-[260px] self-end rounded-[18px_4px_18px_18px] bg-[#111114] px-3.5 py-3 text-base leading-[1.45] break-words whitespace-pre-wrap text-white",
        m.reactions?.length && "mb-3",
      )}
    >
      {m.text}
      <Reactions m={m} />
    </p>
  );
}

/**
 * Les réactions de l'équipe, posées en bas à gauche de sa bulle. Le liseré
 * prend la couleur du fond (`--fil-fond`) : gris dans le fil, blanc sur la fiche.
 */
function Reactions({ m }: { m: ThreadMsg }) {
  const t = useTranslations("portal.thread");
  if (!m.reactions?.length) return null;
  return (
    <span className="absolute -bottom-[15px] -left-2.5 flex gap-1">
      {m.reactions.map((r) => (
        <span
          key={r.emoji}
          role="img"
          aria-label={t("reactionAria", { emoji: r.emoji })}
          data-testid="thread-reaction"
          className="inline-flex h-7 min-w-[30px] items-center justify-center gap-1 rounded-full bg-white px-[7px] text-base leading-none text-slate-900 shadow-[0_0_0_3px_var(--fil-fond,#f7f7f8),inset_0_0_0_1px_#e7e7ea]"
        >
          {r.emoji}
          {r.n > 1 && <b className="text-xs font-semibold text-slate-500">{r.n}</b>}
        </span>
      ))}
    </span>
  );
}

/**
 * Sur la fiche (A1). Fil vide : seulement le champ, pour écrire à l'équipe sur
 * cette mission.
 */
export function MissionThreadBlock({
  thread,
  projectId,
  assignmentId,
  redo,
  readOnly,
  threadHref,
  className,
}: {
  thread: Thread;
  projectId: Id<"projects">;
  assignmentId: Id<"assignments">;
  redo: boolean;
  readOnly: boolean;
  threadHref: string;
  className?: string;
}) {
  const t = useTranslations("portal.thread");
  const { label, initial } = useTeamLabel(thread);
  const when = useWhen();
  const { send, sending } = useSend(projectId, assignmentId);
  const tail = threadTail(thread.messages);
  const last = thread.messages[thread.messages.length - 1];
  if (readOnly && !last) return null;
  return (
    <section
      aria-label={t("aria")}
      data-testid="mission-thread"
      className={cn("flex flex-col [--fil-fond:var(--card)]", className)}
    >
      {last && (
        <>
          <Link
            href={threadHref}
            prefetch={false}
            data-testid="thread-open"
            className="flex min-h-11 items-center gap-2.5 rounded-lg"
          >
            <span
              aria-hidden
              className="flex size-8 shrink-0 items-center justify-center rounded-full border border-[#e7e7ea] bg-white text-sm font-bold text-slate-900"
            >
              {initial}
            </span>
            <span className="min-w-0 truncate text-[15px] font-semibold text-slate-900">{label}</span>
            <span className="ml-auto shrink-0 text-sm text-slate-500">{when(last.at)}</span>
          </Link>
          <div className="mt-2.5 flex flex-col gap-2">
            {tail.map((m) => (
              <Bubble key={m.id} m={m} size={m.from === "team" ? "lg" : "md"} />
            ))}
          </div>
        </>
      )}
      {!readOnly && (
        <>
          <QuickReplies
            replies={quickReplies(redo, thread.messages)}
            disabled={sending}
            onPick={(text) => void send(text)}
            className="mt-4"
          />
          <Composer onSend={send} sending={sending} tone="card" className={last ? "mt-3" : undefined} />
        </>
      )}
    </section>
  );
}

/** Le fil en plein écran (A2). */
export function MissionThreadView({
  thread,
  projectId,
  assignmentId,
  redo,
  readOnly,
  backHref,
  mission,
}: {
  thread: Thread;
  projectId: Id<"projects">;
  assignmentId: Id<"assignments">;
  redo: boolean;
  readOnly: boolean;
  backHref: string;
  /** La ligne de la mission, sous l'en-tête : pastille d'étape + hook. */
  mission: ReactNode;
}) {
  const t = useTranslations("portal.thread");
  const loc = useIntlLocale();
  const { label, initial } = useTeamLabel(thread);
  const { send, sending } = useSend(projectId, assignmentId);
  const days = groupByDay(thread.messages);
  // Ancre temporelle stable au montage (`Date.now()` au rendu est impur).
  const [now] = useState(() => Date.now());
  const dayLabel = (at: number) => {
    const rel = relativeDay(at, now);
    const time = new Intl.DateTimeFormat(loc, { hour: "2-digit", minute: "2-digit" }).format(at);
    const day =
      rel === "today"
        ? t("today")
        : rel === "yesterday"
          ? t("yesterdayCap")
          : new Intl.DateTimeFormat(loc, { weekday: "short", day: "numeric", month: "short" }).format(at);
    return `${day.charAt(0).toLocaleUpperCase(loc)}${day.slice(1)} · ${time}`;
  };
  return (
    <div
      data-testid="thread-screen"
      className="fixed inset-0 z-50 flex flex-col bg-[#f7f7f8] md:static md:z-auto md:mx-auto md:min-h-[calc(100dvh-8rem)] md:max-w-2xl md:overflow-hidden md:rounded-2xl md:border md:border-[#e7e7ea]"
    >
      <header className="flex h-14 shrink-0 items-center gap-1 bg-white pr-5 pl-2">
        <Link
          href={backHref}
          prefetch={false}
          aria-label={t("back")}
          className="flex size-11 items-center justify-center text-slate-900"
        >
          <ChevronLeftIcon className="size-6" />
        </Link>
        <span
          aria-hidden
          className="flex size-[34px] shrink-0 items-center justify-center rounded-full border border-[#e7e7ea] bg-[#f7f7f8] text-sm font-bold text-slate-900"
        >
          {initial}
        </span>
        <h1 className="ml-2 min-w-0 truncate text-[17px] font-bold text-slate-900">{label}</h1>
      </header>
      <Link
        href={backHref}
        prefetch={false}
        data-testid="thread-mission"
        className="flex h-14 shrink-0 items-center gap-2.5 border-y border-[#e7e7ea] bg-white px-5 text-slate-900"
      >
        {mission}
        <ChevronRightIcon className="size-5 shrink-0 text-[#a1a1aa]" />
      </Link>

      <section
        aria-label={t("messagesAria")}
        className="flex min-h-0 flex-1 flex-col justify-end gap-2 overflow-y-auto p-5"
      >
        {days.length === 0 && <p className="text-center text-[15px] text-slate-500">{t("empty")}</p>}
        {days.map((d, i) => (
          <div key={d.day} className={cn("flex flex-col gap-2", i > 0 && "mt-4")}>
            <p className="text-center text-[13px] font-semibold text-[#6b6b76]">{dayLabel(d.at)}</p>
            <div className="mt-1 flex flex-col gap-2">
              {d.messages.map((m) => (
                <Bubble key={m.id} m={m} size="md" />
              ))}
            </div>
          </div>
        ))}
      </section>

      {!readOnly && (
        <div
          className="flex shrink-0 flex-col gap-3 border-t border-[#e7e7ea] bg-white px-5 pt-3"
          style={{ paddingBottom: "max(12px, env(safe-area-inset-bottom))" }}
        >
          <QuickReplies
            replies={quickReplies(redo, thread.messages)}
            disabled={sending}
            onPick={(text) => void send(text)}
          />
          <Composer onSend={send} sending={sending} tone="bar" />
        </div>
      )}
    </div>
  );
}
