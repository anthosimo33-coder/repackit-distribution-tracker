"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQuery } from "convex/react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { PlusIcon, XIcon, CheckIcon } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { Plateforme } from "@/convex/platforms";
import { useMyComptes, useMyTerms } from "@/components/portal/creator-data";
import { usePortalBase, useReadOnly } from "@/components/portal/ViewAsContext";
import { portalHref } from "@/lib/view-as";
import { PlatformIcon } from "@/components/portal/PlatformGlyph";
import { useConvexError } from "@/lib/use-convex-error";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { extraPayKeys, extraPayRule } from "@/lib/extra-video-rule";
import { cn } from "@/lib/utils";

const MAX_SIZE_BYTES = 300 * 1024 * 1024; // 300 Mo, comme SendVideo
const ACCEPTED_TYPES = ["video/mp4", "video/quicktime", "video/webm"];
const HOOK_MAX = 200; // = EXTRA_VIDEO_HOOK_MAX côté serveur

type Step =
  | { k: "rule" }
  | { k: "form" }
  | { k: "sending"; loaded: number }
  | { k: "done" };

/**
 * « VIDÉO EN PLUS » (maquettes du 04/12/2026) — le créateur poste une vidéo hors
 * de nos missions : sans script, son hook en titre, validée par l'équipe comme
 * une mission. Un bouton dans l'en-tête de Missions ouvre une feuille en quatre
 * temps : la règle (ce qu'elle touche), la vidéo choisie avec son hook et ses
 * comptes, l'envoi (annulable), puis « C'est envoyé ».
 *
 * L'envoi : la vidéo part dans le stockage, PUIS une seule mutation crée la
 * vidéo en plus déjà « en validation » (convex/extraVideos.create).
 *
 * Masqué en lecture seule (vue admin de l'espace) et pour qui n'y a pas droit
 * (partenaire sous contrat seulement, cf `myEligibility`).
 */
export function ExtraVideoFlow({ projectId }: { projectId: Id<"projects"> }) {
  const readOnly = useReadOnly();
  const eligibility = useQuery(
    api.extraVideos.myEligibility,
    readOnly ? "skip" : { projectId },
  );
  const [open, setOpen] = useState(false);
  const t = useTranslations("portal.extra");
  if (readOnly || eligibility?.allowed !== true) return null;
  return (
    <>
      <button
        type="button"
        data-testid="extra-video-open"
        onClick={() => setOpen(true)}
        className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-xl border border-slate-300 bg-white pr-4 pl-3 text-[15px] font-semibold text-slate-900 transition-colors hover:bg-slate-50 md:h-12 md:pr-5 md:pl-4 md:text-base"
      >
        <PlusIcon className="size-5 text-primary" strokeWidth={2.4} aria-hidden />
        {t("button")}
      </button>
      {open && <ExtraVideoSheet projectId={projectId} onClose={() => setOpen(false)} />}
    </>
  );
}

function ExtraVideoSheet({
  projectId,
  onClose,
}: {
  projectId: Id<"projects">;
  onClose: () => void;
}) {
  const t = useTranslations("portal.extra");
  const tu = useTranslations("uploader");
  const tm = useTranslations("portal.mission");
  const loc = useIntlLocale();
  const showError = useConvexError();
  const comptes = useMyComptes(projectId);
  const terms = useMyTerms(projectId)?.pricing ?? null;
  const generateUploadUrl = useMutation(api.storage.generateUploadUrl);
  const create = useMutation(api.extraVideos.create);
  const inputRef = useRef<HTMLInputElement>(null);
  const xhrRef = useRef<XMLHttpRequest | null>(null);

  const [step, setStep] = useState<Step>({ k: "rule" });
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [seconds, setSeconds] = useState<number | null>(null);
  const [hook, setHook] = useState("");
  /** Un compte par plateforme au plus (règle des cibles). */
  const [picked, setPicked] = useState<Partial<Record<Plateforme, Id<"comptes">>>>({});

  // Comptes où il peut publier lui-même : disponibles, et pas gérés par l'équipe.
  const accounts = useMemo(
    () => (comptes ?? []).filter((c) => c.disponible && !c.managedByAdmin),
    [comptes],
  );
  // Par défaut, un compte coché par plateforme : le premier.
  const defaulted = useRef(false);
  useEffect(() => {
    if (defaulted.current || comptes === undefined) return;
    defaulted.current = true;
    const first: Partial<Record<Plateforme, Id<"comptes">>> = {};
    for (const c of accounts) {
      const p = c.plateforme as Plateforme;
      if (first[p] === undefined) first[p] = c._id;
    }
    // Hydratation unique depuis la liste chargée, pas une synchronisation.
    setPicked(first);
  }, [accounts, comptes]);

  useEffect(() => {
    if (!preview) return;
    return () => URL.revokeObjectURL(preview);
  }, [preview]);

  function choose(f: File) {
    if (!ACCEPTED_TYPES.includes(f.type)) {
      toast.error(tu("badFormat"));
      return;
    }
    if (f.size > MAX_SIZE_BYTES) {
      toast.error(tu("tooHeavy"));
      return;
    }
    setFile(f);
    setSeconds(null);
    setPreview(URL.createObjectURL(f));
    setStep({ k: "form" });
  }

  function upload(url: string, f: File): Promise<Id<"_storage">> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhrRef.current = xhr;
      xhr.open("POST", url);
      xhr.setRequestHeader("Content-Type", f.type);
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) setStep({ k: "sending", loaded: e.loaded });
      };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            resolve((JSON.parse(xhr.responseText) as { storageId: Id<"_storage"> }).storageId);
          } catch {
            reject(new Error(tu("badResponse")));
          }
        } else {
          reject(new Error(tu("httpFailed", { status: xhr.status })));
        }
      };
      xhr.onerror = () => reject(new Error(tu("interrupted")));
      xhr.onabort = () => reject(new DOMException("aborted", "AbortError"));
      xhr.send(f);
    });
  }

  const targets = (Object.entries(picked) as [Plateforme, Id<"comptes"> | undefined][])
    .filter((e): e is [Plateforme, Id<"comptes">] => e[1] !== undefined)
    .map(([platform, accountId]) => ({ platform, accountId }));
  const hookOk = hook.trim().length > 0;
  const canSend = file !== null && hookOk && targets.length > 0;

  async function send() {
    if (!file || !canSend) return;
    setStep({ k: "sending", loaded: 0 });
    try {
      const storageId = await upload(await generateUploadUrl(), file);
      await create({ projectId, hook, targets, storageId, mimeType: file.type });
      setStep({ k: "done" });
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") {
        toast(t("sending.cancelled"));
      } else {
        toast.error(showError(e, t("sending.failed")));
      }
      setStep({ k: "form" });
    } finally {
      xhrRef.current = null;
    }
  }

  const fmt = (n: number) => new Intl.NumberFormat(loc).format(n);
  const rule = terms
    ? extraPayRule({
        montantFixe: terms.montantFixe,
        minVuesParVideo: terms.minVuesParVideo,
        tauxCPM: terms.tauxCPM,
        hasBonus: terms.videoBonus !== null || terms.hasCumulTiers,
      })
    : null;
  const payLine = rule
    ? extraPayKeys(rule)
        .map((k) => t(`pay.${k.key}`, k.values ? { views: fmt(k.values.views) } : undefined))
        .join(" ")
    : null;
  const duration =
    seconds != null
      ? `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, "0")}`
      : null;
  const pct =
    step.k === "sending" && file ? Math.min(100, Math.round((step.loaded / file.size) * 100)) : 0;
  const closable = step.k !== "sending";

  const fileInput = (
    <input
      ref={inputRef}
      type="file"
      accept={ACCEPTED_TYPES.join(",")}
      className="hidden"
      data-testid="extra-video-input"
      onChange={(e) => {
        const f = e.target.files?.[0];
        e.target.value = "";
        if (f) choose(f);
      }}
    />
  );

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center md:items-center md:p-6">
      <div
        className="absolute inset-0 bg-slate-950/45"
        aria-hidden
        onClick={() => closable && onClose()}
      />
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="extra-video-title"
        data-testid="extra-video-sheet"
        data-step={step.k}
        className={cn(
          "relative flex max-h-[92dvh] w-full flex-col gap-6 overflow-y-auto rounded-t-3xl bg-white px-5 pt-2.5 pb-[calc(2rem+env(safe-area-inset-bottom))] md:rounded-3xl md:p-10",
          step.k === "form" ? "md:max-w-3xl" : step.k === "done" ? "md:max-w-md" : "md:max-w-xl",
        )}
      >
        <span className="mx-auto h-1.5 w-9 shrink-0 rounded-full bg-slate-300 md:hidden" aria-hidden />
        {fileInput}

        {step.k === "rule" && (
          <>
            <Header title={t("title")} onClose={onClose} closeLabel={t("close")} />
            <ul className="space-y-4 text-[17px] leading-relaxed text-slate-800" data-testid="extra-video-rules">
              <li>{t("rule.free")}</li>
              <li>{t("rule.review")}</li>
              {payLine && <li data-testid="extra-video-pay">{payLine}</li>}
            </ul>
            <button
              type="button"
              data-testid="extra-video-choose"
              onClick={() => inputRef.current?.click()}
              className="flex h-14 w-full items-center justify-center rounded-2xl bg-primary text-[19px] font-bold text-primary-foreground transition-colors hover:bg-primary/90"
            >
              {t("choose")}
            </button>
          </>
        )}

        {step.k === "form" && file && (
          <>
            <Header title={t("title")} onClose={onClose} closeLabel={t("close")} />
            <div className="flex flex-col gap-6 md:grid md:grid-cols-[220px_minmax(0,1fr)] md:items-start md:gap-10">
              <div className="flex items-center gap-4 md:flex-col md:items-stretch md:gap-3">
                <div className="relative h-[142px] w-[80px] shrink-0 overflow-hidden rounded-xl bg-slate-900 md:h-[390px] md:w-[220px] md:rounded-2xl">
                  {preview && (
                    <video
                      src={preview}
                      muted
                      playsInline
                      preload="metadata"
                      onLoadedMetadata={(e) => {
                        const d = e.currentTarget.duration;
                        if (Number.isFinite(d)) setSeconds(d);
                      }}
                      className="size-full object-cover"
                    />
                  )}
                  {duration && (
                    <span className="absolute right-2 bottom-2 rounded-md bg-black/60 px-1.5 py-0.5 text-xs font-bold text-white tabular-nums">
                      {duration}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => inputRef.current?.click()}
                  className="text-[15px] font-semibold text-orange-700 hover:text-orange-800 md:self-center"
                >
                  {t("change")}
                </button>
              </div>

              <div className="flex flex-col gap-7">
                <div className="flex flex-col gap-2.5">
                  <label htmlFor="extra-video-hook" className="text-base font-semibold text-slate-900">
                    {t("hook")}
                  </label>
                  <input
                    id="extra-video-hook"
                    data-testid="extra-video-hook"
                    type="text"
                    value={hook}
                    maxLength={HOOK_MAX}
                    placeholder={t("hookPlaceholder")}
                    onChange={(e) => setHook(e.target.value)}
                    className="h-14 rounded-xl border border-slate-300 px-4 text-[17px] text-slate-900 outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
                  />
                </div>

                <fieldset className="flex flex-col gap-2.5">
                  <legend className="mb-2.5 text-base font-semibold text-slate-900">{t("where")}</legend>
                  {accounts.length === 0 ? (
                    <p className="text-[15px] text-slate-600" data-testid="extra-video-no-account">
                      {t("noAccount")}
                    </p>
                  ) : (
                    accounts.map((c) => {
                      const p = c.plateforme as Plateforme;
                      const on = picked[p] === c._id;
                      return (
                        <label
                          key={c._id}
                          data-testid="extra-video-account"
                          className={cn(
                            "flex h-15 cursor-pointer items-center gap-3.5 rounded-xl border px-4 text-[17px] font-semibold text-slate-900",
                            on ? "border-primary/60 bg-orange-50/40" : "border-slate-200",
                          )}
                        >
                          <input
                            type="checkbox"
                            checked={on}
                            onChange={() =>
                              setPicked((cur) => ({ ...cur, [p]: on ? undefined : c._id }))
                            }
                            className="size-5 accent-primary"
                          />
                          <PlatformIcon plateforme={p} />
                          <span className="min-w-0 truncate">@{c.handle.replace(/^@/, "")}</span>
                        </label>
                      );
                    })
                  )}
                </fieldset>

                <button
                  type="button"
                  data-testid="extra-video-send"
                  disabled={!canSend}
                  onClick={() => void send()}
                  className="flex h-14 w-full items-center justify-center rounded-2xl bg-primary text-[19px] font-bold text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
                >
                  {t("send")}
                </button>
              </div>
            </div>
          </>
        )}

        {step.k === "sending" && file && (
          <>
            <div className="flex items-center gap-5">
              <div className="h-[114px] w-[64px] shrink-0 overflow-hidden rounded-xl bg-slate-900">
                {preview && <video src={preview} muted playsInline preload="metadata" className="size-full object-cover" />}
              </div>
              <div className="min-w-0 flex-1 space-y-2">
                <h2 id="extra-video-title" className="text-[24px] font-bold tracking-tight text-slate-900">
                  {t("sending.title")}
                </h2>
                <p className="text-base text-slate-700">{tm("quoted", { hook: hook.trim() })}</p>
              </div>
            </div>
            <div className="space-y-2.5">
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-base font-semibold text-slate-700">{t("sending.keepOpen")}</span>
                <span className="text-lg font-bold tabular-nums text-slate-900">{pct} %</span>
              </div>
              <div
                role="progressbar"
                aria-valuenow={pct}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label={t("sending.title")}
                className="h-2.5 overflow-hidden rounded-full bg-slate-100"
              >
                <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${pct}%` }} />
              </div>
            </div>
            <button
              type="button"
              disabled={pct >= 100}
              onClick={() => xhrRef.current?.abort()}
              className="h-13 rounded-2xl border border-slate-300 bg-white text-base font-semibold text-slate-900 transition-colors hover:bg-slate-50 disabled:opacity-50 md:self-end md:px-6"
            >
              {t("sending.cancel")}
            </button>
          </>
        )}

        {step.k === "done" && (
          <div className="flex flex-col items-center gap-3 pt-4 text-center" data-testid="extra-video-done">
            <span className="flex size-22 items-center justify-center rounded-full bg-emerald-50" aria-hidden>
              <CheckIcon className="size-10 text-emerald-700" strokeWidth={2.6} />
            </span>
            <h2 id="extra-video-title" className="mt-4 text-[32px] font-bold tracking-tight text-slate-900">
              {t("done.title")}
            </h2>
            <p className="max-w-sm text-[17px] leading-relaxed text-slate-700">{t("done.body")}</p>
            <button
              type="button"
              onClick={onClose}
              className="mt-6 flex h-14 w-full items-center justify-center rounded-2xl bg-primary text-[19px] font-bold text-primary-foreground transition-colors hover:bg-primary/90"
            >
              {t("done.ok")}
            </button>
          </div>
        )}
      </section>
    </div>
  );
}

function Header({ title, onClose, closeLabel }: { title: string; onClose: () => void; closeLabel: string }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <h2 id="extra-video-title" className="text-[30px] leading-tight font-bold tracking-tight text-slate-900 md:text-[36px]">
        {title}
      </h2>
      <button
        type="button"
        aria-label={closeLabel}
        onClick={onClose}
        className="flex size-11 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-700 hover:bg-slate-200"
      >
        <XIcon className="size-5" />
      </button>
    </div>
  );
}

/**
 * « Retirer cette vidéo » — sur la fiche d'une vidéo en plus refusée : il y
 * renonce au lieu de la refaire. Confirmation dans la page (elle ne sera ni
 * publiée ni payée), puis retour à ses missions.
 */
export function WithdrawExtraVideo({
  projectId,
  assignmentId,
}: {
  projectId: Id<"projects">;
  assignmentId: Id<"assignments">;
}) {
  const t = useTranslations("portal.extra.withdraw");
  const showError = useConvexError();
  const router = useRouter();
  const base = usePortalBase();
  const withdraw = useMutation(api.extraVideos.withdraw);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  async function go() {
    setBusy(true);
    try {
      await withdraw({ projectId, id: assignmentId });
      toast.success(t("done"));
      router.push(portalHref(base, "/missions"));
    } catch (e) {
      toast.error(showError(e));
      setBusy(false);
    }
  }

  if (!confirming) {
    return (
      <button
        type="button"
        data-testid="extra-video-withdraw"
        onClick={() => setConfirming(true)}
        className="flex h-12 w-full items-center justify-center rounded-xl text-base font-semibold text-slate-700 transition-colors hover:bg-slate-100"
      >
        {t("button")}
      </button>
    );
  }
  return (
    <div
      role="alertdialog"
      aria-labelledby="extra-withdraw-title"
      data-testid="extra-video-withdraw-confirm"
      className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5"
    >
      <p id="extra-withdraw-title" className="text-base leading-relaxed text-slate-900">
        <span className="font-semibold">{t("confirmTitle")}</span> {t("confirmBody")}
      </p>
      <div className="flex flex-col gap-2 sm:flex-row-reverse">
        <button
          type="button"
          data-testid="extra-video-withdraw-yes"
          disabled={busy}
          onClick={() => void go()}
          className="flex h-12 flex-1 items-center justify-center rounded-xl bg-red-600 text-base font-semibold text-white transition-colors hover:bg-red-700 disabled:opacity-50"
        >
          {t("yes")}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => setConfirming(false)}
          className="flex h-12 flex-1 items-center justify-center rounded-xl border border-slate-300 bg-white text-base font-semibold text-slate-900 transition-colors hover:bg-slate-50"
        >
          {t("keep")}
        </button>
      </div>
    </div>
  );
}
