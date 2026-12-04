"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useMutation } from "convex/react";
import { useTranslations } from "next-intl";
import { CheckIcon, ClipboardPasteIcon, Loader2Icon } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import type { Plateforme } from "@/convex/platforms";
import { publishUrlIssue, type PostUrlPlatform } from "@/convex/postUrlShape";
import { PlatformGlyph } from "@/components/portal/PlatformGlyph";
import { usePortalBase } from "@/components/portal/ViewAsContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { isPlannedToday } from "@/lib/calendar-status";
import { suggestedPostUrl } from "@/lib/clipboard-post-url";
import { haptic } from "@/lib/haptics";
import { isRecognizedPostUrl } from "@/lib/post-url-recognized";
import { useConvexError } from "@/lib/use-convex-error";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { usePostLinkResolver } from "@/lib/use-post-link-resolver";
import { portalHref } from "@/lib/view-as";

/**
 * PUBLIER, UNE PLATEFORME À LA FOIS — une ligne par compte, un geste par lien.
 *
 * POURQUOI. Le formulaire demandait TOUS les liens avant d'envoyer quoi que ce
 * soit : la créatrice qui publie sur TikTok à 18 h et sur Instagram le soir
 * gardait l'onglet ouvert, ou revenait tout recoller. Ici chaque lien part dès
 * qu'il est collé (`publishOneTarget`) : la ligne passe « Publiée à 18:02 », et
 * le titre dit ce qui reste (« Plus qu'Instagram »).
 *
 * « Coller le lien » lit le presse-papiers : un lien reconnu de CETTE
 * plateforme part tout de suite ; sinon (lecture refusée, profil, autre
 * plateforme, lien non reconnu) le champ s'ouvre, prérempli, avec la raison.
 * La vidéo ne compte pour la paie qu'au dernier lien (règle serveur).
 */

export type PublishTarget = {
  platform: Plateforme;
  accountHandle: string | null;
  publishedUrl: string | null;
  publishedAt: number | null;
};

const PASTE_BTN =
  "inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-orange-50 px-3.5 text-[15px] font-bold whitespace-nowrap text-orange-700 transition-colors hover:bg-orange-100 disabled:opacity-60";
const LATER_BTN =
  "inline-flex h-11 items-center justify-center rounded-xl border border-slate-300 bg-white px-3.5 text-[15px] font-semibold text-slate-900 transition-colors hover:bg-slate-50";

/** « 18:02 » aujourd'hui, « 3 déc. » + heure un autre jour. */
export function useLinkedWhen() {
  const loc = useIntlLocale();
  return (ts: number, now: number) => {
    const time = new Intl.DateTimeFormat(loc, { hour: "2-digit", minute: "2-digit" }).format(ts);
    const sameDay = new Date(ts).toDateString() === new Date(now).toDateString();
    return sameDay
      ? { time, date: null }
      : { time, date: new Intl.DateTimeFormat(loc, { day: "numeric", month: "short" }).format(ts) };
  };
}

export function PublishTargets({
  assignment,
  targets,
  projectId,
  onBeforeLast,
  onComplete,
}: {
  assignment: Doc<"assignments">;
  targets: PublishTarget[];
  projectId: Id<"projects">;
  /** Juste avant d'envoyer le DERNIER lien : l'appelant note le gain d'avant. */
  onBeforeLast: () => void;
  /** Le dernier lien est passé : la vidéo est publiée partout. */
  onComplete: () => void;
}) {
  const t = useTranslations("portal.publish");
  const tp = useTranslations("portal");
  const loc = useIntlLocale();
  const base = usePortalBase();
  const showError = useConvexError();
  const publishOne = useMutation(api.assignments.publishOneTarget);
  const resolveLinks = usePostLinkResolver();
  const when = useLinkedWhen();
  const [now] = useState(() => Date.now());

  const [open, setOpen] = useState<Plateforme | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState<Plateforme | null>(null);
  const [clipSuggest, setClipSuggest] = useState<Partial<Record<Plateforme, string>>>({});

  const linked = targets.filter((x) => x.publishedUrl);
  const pending = targets.filter((x) => !x.publishedUrl);

  // « C'EST CE LIEN ? » — au retour sur l'écran (elle revient de TikTok), on
  // regarde le presse-papiers et on propose le lien qui s'y trouve.
  //
  // ⚠️ SEULEMENT SI LA LECTURE EST DÉJÀ AUTORISÉE. Lire sans permission ferait
  // surgir une demande du navigateur à chaque retour sur l'onglet — une
  // interruption, pas une aide. La première autorisation se donne en touchant
  // « Coller le lien » (un geste explicite) ; ensuite, la suggestion arrive seule.
  const pendingKey = pending.map((x) => x.platform).join(",");
  useEffect(() => {
    const platforms = pendingKey ? (pendingKey.split(",") as Plateforme[]) : [];
    if (platforms.length === 0) return;
    let alive = true;
    async function probe() {
      try {
        const perm = await navigator.permissions?.query({
          name: "clipboard-read" as PermissionName,
        });
        if (!perm || perm.state !== "granted") return;
        const text = await navigator.clipboard.readText();
        if (!alive) return;
        const next: Partial<Record<Plateforme, string>> = {};
        for (const p of platforms) {
          const found = suggestedPostUrl(text, p);
          if (found) next[p] = found;
        }
        setClipSuggest(next);
      } catch {
        /* navigateur sans API de permission, ou lecture refusée : pas de suggestion */
      }
    }
    void probe();
    const onBack = () => {
      if (document.visibilityState === "visible") void probe();
    };
    document.addEventListener("visibilitychange", onBack);
    window.addEventListener("focus", onBack);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", onBack);
      window.removeEventListener("focus", onBack);
    };
  }, [pendingKey]);

  async function send(platform: Plateforme, raw: string) {
    const last = pending.length === 1 && pending[0].platform === platform;
    setBusy(platform);
    try {
      // Liens courts TikTok résolus AVANT l'envoi : la garde « déjà rattaché à
      // une autre mission » ne reconnaît la vidéo que sur l'URL canonique.
      const url = await resolveLinks.url(raw.trim());
      if (last) onBeforeLast();
      const r = await publishOne({ projectId, id: assignment._id, platform, url });
      haptic(r.complete ? "celebrate" : "success");
      setOpen(null);
      setDraft("");
      setClipSuggest((prev) => ({ ...prev, [platform]: undefined }));
      if (r.complete && !r.alreadyLinked) onComplete();
    } catch (e) {
      toast.error(showError(e, t("failed")));
      setOpen(platform);
      setDraft(raw);
    } finally {
      setBusy(null);
    }
  }

  /** « Coller le lien » : le geste qui autorise la lecture du presse-papiers. */
  async function paste(platform: Plateforme) {
    haptic("tap");
    let text = "";
    try {
      text = await navigator.clipboard.readText();
    } catch {
      /* lecture refusée : le champ s'ouvre, à remplir à la main */
    }
    // Lien reconnu → on le garde propre ; sinon le texte brut, que la
    // vérification du champ commentera (profil, mauvaise plateforme).
    const value = suggestedPostUrl(text, platform) ?? text.trim();
    if (
      value !== "" &&
      publishUrlIssue(value, platform as PostUrlPlatform) === null &&
      isRecognizedPostUrl(value, platform)
    ) {
      await send(platform, value);
      return;
    }
    setOpen(platform);
    setDraft(value);
  }

  // Le titre dit ce qui reste ; le texte, ce qui est fait et quand on relance.
  const doneList = new Intl.ListFormat(loc, { type: "conjunction" }).format(
    linked.map((x) => x.platform),
  );
  const leftList = new Intl.ListFormat(loc, { type: "conjunction" }).format(
    pending.map((x) => x.platform),
  );
  // Le rappel de 20:00 ne part que pour une mission prévue AUJOURD'HUI : ne
  // l'annoncer qu'à ce moment-là, et avant 20 h.
  const tonight =
    assignment.postDate !== undefined &&
    isPlannedToday(assignment.postDate, now, Intl.DateTimeFormat().resolvedOptions().timeZone) &&
    new Date(now).getHours() < 20;
  const title =
    linked.length === 0
      ? t("title", { count: targets.length })
      : pending.length === 1
        ? t("leftOne", { platform: pending[0].platform })
        : t("leftMany", { count: pending.length });
  const body =
    linked.length === 0
      ? t("body", { count: targets.length })
      : t(tonight ? "partialTonight" : "partial", {
          done: doneList,
          doneCount: linked.length,
          left: leftList,
          leftCount: pending.length,
        });
  // Après un premier lien, « Plus tard » : la suite peut attendre, et le dire
  // vaut mieux qu'un écran qui semble exiger tout de suite.
  const partial = linked.length > 0;
  const missionsHref = portalHref(base, "/missions");

  return (
    <section data-testid="publish-targets" data-linked={linked.length} className="space-y-4">
      <div className="space-y-1.5">
        <h2 className="text-xl font-bold tracking-tight text-slate-900">{title}</h2>
        <p className="text-[15px] leading-relaxed text-slate-700">{body}</p>
        {assignment.reviewSkippedFrom !== undefined && (
          <p data-testid="publish-no-review" className="text-[15px] leading-relaxed text-slate-700">
            {t("noReview")}
          </p>
        )}
      </div>

      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
        {targets.map((target, i) => {
          const p = target.platform;
          const divider = i > 0 ? <div aria-hidden className="ml-[70px] h-px bg-slate-200" /> : null;

          if (target.publishedUrl) {
            const w = target.publishedAt !== null ? when(target.publishedAt, now) : null;
            return (
              <div key={p}>
                {divider}
                <a
                  href={target.publishedUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={tp("assignment.seePostOn", { platform: p })}
                  data-testid={`publish-linked-${p}`}
                  className="flex items-center gap-3.5 p-4 transition-colors hover:bg-slate-50"
                >
                  <PlatformGlyph plateforme={p} />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="text-base font-semibold text-slate-900">{p}</span>
                    {w && (
                      <span className="text-sm font-medium text-emerald-700">
                        {w.date ? t("linkedOn", { date: w.date, time: w.time }) : t("linkedAt", { time: w.time })}
                      </span>
                    )}
                  </span>
                  {isRecognizedPostUrl(target.publishedUrl, p) && (
                    <span className="inline-flex h-[26px] shrink-0 items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 text-[13px] font-semibold text-emerald-700">
                      <CheckIcon aria-hidden className="size-3.5" strokeWidth={3} />
                      {t("recognized")}
                    </span>
                  )}
                </a>
              </div>
            );
          }

          const isOpen = open === p;
          const issue = isOpen ? publishUrlIssue(draft.trim(), p as PostUrlPlatform) : null;
          const unknown =
            isOpen && issue === null && draft.trim() !== "" && !isRecognizedPostUrl(draft, p);
          const suggestion = !isOpen ? clipSuggest[p] : undefined;
          const sending = busy === p;
          // A3 : la dernière plateforme qui reste porte « Plus tard » à côté du
          // bouton, sur sa propre ligne. Sinon le bouton se range à droite.
          const stacked = partial && pending.length === 1;
          const pasteBtn = (
            <button
              type="button"
              onClick={() => void paste(p)}
              disabled={busy !== null}
              data-testid={`paste-url-${p}`}
              className={PASTE_BTN}
            >
              {sending ? (
                <Loader2Icon aria-hidden className="size-[18px] animate-spin" />
              ) : (
                <ClipboardPasteIcon aria-hidden className="size-[18px]" />
              )}
              {t("paste")}
            </button>
          );
          return (
            <div key={p}>
              {divider}
              <div className="space-y-3.5 p-4" data-testid={`publish-pending-${p}`}>
                <div className="flex items-center gap-3.5">
                  <PlatformGlyph plateforme={p} />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="text-base font-semibold text-slate-900">{p}</span>
                    {target.accountHandle && (
                      <span className="truncate text-sm text-slate-500">{target.accountHandle}</span>
                    )}
                  </span>
                  {!stacked && !isOpen && pasteBtn}
                </div>
                {stacked && !isOpen && (
                  <div className="grid grid-cols-2 gap-2.5">
                    {pasteBtn}
                    <Link href={missionsHref} className={LATER_BTN}>
                      {t("later")}
                    </Link>
                  </div>
                )}
                {suggestion && (
                  <button
                    type="button"
                    data-testid={`clip-suggest-${p}`}
                    disabled={busy !== null}
                    onClick={() => void send(p, suggestion)}
                    className="flex w-full items-center gap-3 rounded-xl border border-primary/30 bg-primary/5 px-3.5 py-2.5 text-left transition-colors hover:bg-primary/10 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-top-1"
                  >
                    <ClipboardPasteIcon aria-hidden className="size-5 shrink-0 text-primary" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-semibold text-primary">
                        {tp("publishFlow.suggestion")}
                      </span>
                      <span className="block truncate font-mono text-sm text-slate-600">
                        {suggestion}
                      </span>
                    </span>
                    <span className="shrink-0 text-sm font-semibold text-primary">
                      {tp("publishFlow.use")}
                    </span>
                  </button>
                )}
                {isOpen && (
                  <form
                    className="space-y-2.5"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (issue === null && draft.trim() !== "") void send(p, draft);
                    }}
                  >
                    <label htmlFor={`url-${p}`} className="sr-only">
                      {t("linkLabel", { platform: p })}
                    </label>
                    <Input
                      id={`url-${p}`}
                      type="url"
                      inputMode="url"
                      autoFocus
                      placeholder={t("placeholder")}
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      className="h-11 text-base"
                    />
                    {issue !== null && (
                      <p className="text-[15px] text-rose-700" data-testid={`url-issue-${p}`}>
                        {issue === "account-url"
                          ? tp("assignment.profileLink")
                          : tp("assignment.wrongLink", { platform: p })}
                      </p>
                    )}
                    {unknown && (
                      <p className="text-[15px] text-amber-700" data-testid={`url-unknown-${p}`}>
                        {tp("assignment.unknownLink")}
                      </p>
                    )}
                    <div className="grid grid-cols-2 gap-2.5">
                      <Button
                        type="submit"
                        disabled={busy !== null || issue !== null || draft.trim() === ""}
                        data-testid={`save-url-${p}`}
                        className="h-11 text-[15px] font-bold"
                      >
                        {sending && <Loader2Icon aria-hidden className="mr-2 size-4 animate-spin" />}
                        {t("save")}
                      </Button>
                      <button
                        type="button"
                        onClick={() => {
                          setOpen(null);
                          setDraft("");
                        }}
                        className={LATER_BTN}
                      >
                        {t("cancel")}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {partial && pending.length > 1 && (
        <Link href={missionsHref} className={`${LATER_BTN} w-full`}>
          {t("later")}
        </Link>
      )}
    </section>
  );
}
