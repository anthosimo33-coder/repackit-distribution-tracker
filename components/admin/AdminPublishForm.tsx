"use client";

import { useState } from "react";
import type { FunctionArgs } from "convex/server";
import { Loader2Icon, SendIcon } from "lucide-react";
import { useProjectMutation } from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { convexErrorCode } from "@/lib/convex-error";
import { ERR } from "@/convex/errorCodes";
import {
  accountUrlCheck,
  type UrlPlateforme,
} from "@/lib/post-url-account";
import { useTranslations } from "next-intl";
import { useConvexError } from "@/lib/use-convex-error";
import { usePostLinkResolver } from "@/lib/use-post-link-resolver";
import { PlatformLabel } from "@/components/PlatformLogo";

/** Plateforme attendue par la mutation de publication (dérivée → toujours en phase). */
type Plateforme =
  FunctionArgs<
    typeof api.assignments.confirmPublicationAsAdmin
  >["urls"][number]["platform"];

export type AdminPublishTarget = {
  platform: Plateforme;
  accountHandle: string | null;
};

/** Jour local au format yyyy-mm-dd (valeur/max de l'input date). */
export function todayLocal(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Statut de cohérence URL↔compte sous un champ — jamais silencieux. */
export function AccountCheckLine({
  url,
  platform,
  expected,
}: {
  url: string;
  platform: Plateforme;
  expected: string | null;
}) {
  const tr = useTranslations("admin.assignments.AccountCheckLine");
  if (url.trim() === "") return null;
  const check = accountUrlCheck(url, platform as UrlPlateforme, expected);
  if (check.status === "match") {
    return (
      <p className="text-[12.5px] text-[var(--jv-pos)]">
        {tr("compteCoherent", { detected: check.detected ?? "" })}
      </p>
    );
  }
  if (check.status === "mismatch") {
    return (
      <p className="text-[12.5px] font-medium text-[var(--jv-warn)]">
        {tr("lUrlPointeVersPas", { detected: check.detected ?? "" })}{" "}{expected ? `@${expected}` : tr("leCompteAttendu")}{" "}{tr("verifieAvantDePublier")}
      </p>
    );
  }
  // unverifiable — EXPLICITE (un silence se lirait comme une validation).
  const why =
    check.reason === "shortlink"
      ? tr("lienRaccourciCompteNonVerifiable")
      : check.reason === "no-handle-in-url"
        ? tr("compteNonPresentDansL")
        : null;
  return why ? <p className="text-[12.5px] text-[var(--jv-tx3)]">{why}</p> : null;
}

/**
 * PUBLICATION (ADMIN) — l'admin colle le(s) lien(s) à la place de la créatrice.
 * DEUX cas : compte GÉRÉ par l'équipe (nominal) et compte de CRÉATRICE en SECOURS
 * (`managed=false` : elle a oublié). MÊME mutation `confirmPublicationAsAdmin`
 * (accrual/horodatage/passage `published` identiques). Ajoute :
 *  - un contrôle URL↔compte par champ (avertissement, JAMAIS blocage) ;
 *  - une DATE de publication réelle corrigeable (défaut aujourd'hui) — évite de
 *    décaler l'ancre de paie quand le lien est collé après-coup.
 */
export function AdminPublishForm({
  assignmentId,
  targets,
  managed,
  notReady,
  buttonTestId,
  onPublished,
}: {
  assignmentId: Id<"assignments">;
  targets: AdminPublishTarget[];
  /** true = compte géré (nominal) ; false = compte créatrice (secours). */
  managed: boolean;
  /** Statut de production ≠ to_publish (À faire / en cours / en revue / à refaire) :
   *  la saisie passera l'assignation DIRECTEMENT en publiée → avertir, pas bloquer. */
  notReady?: boolean;
  buttonTestId?: string;
  onPublished?: () => void;
}) {
  const showError = useConvexError();
  const tr = useTranslations("admin.assignments.AdminPublishForm");
  const publish = useProjectMutation(api.assignments.confirmPublicationAsAdmin);
  const resolveLinks = usePostLinkResolver();
  const [urls, setUrls] = useState<Record<string, string>>({});
  const today = todayLocal();
  const [dateStr, setDateStr] = useState<string>(today);
  const [busy, setBusy] = useState(false);
  /** Message du serveur quand la date précède la création (porte les 2 horodatages). */
  const [backdate, setBackdate] = useState<string | null>(null);

  async function onPublish(allowBackdate = false) {
    const payload = targets.map((t) => ({
      platform: t.platform,
      url: (urls[t.platform] ?? "").trim(),
    }));
    if (payload.some((u) => u.url.length === 0)) {
      toast.error(tr("colleLUrlDuPost"));
      return;
    }
    // Date réelle envoyée UNIQUEMENT si antérieure à aujourd'hui (correction). Le
    // jour même = pas d'override → le serveur pose `now` (évite un faux « futur »).
    const publishedAt =
      dateStr && dateStr < today
        ? new Date(`${dateStr}T12:00:00`).getTime()
        : undefined;
    setBusy(true);
    try {
      await publish({
        id: assignmentId,
        urls: await resolveLinks.urls(payload),
        ...(publishedAt !== undefined ? { publishedAt } : {}),
        ...(allowBackdate ? { allowBackdate: true } : {}),
      });
      toast.success(tr("publieLaCreatriceVoitLe"));
      setUrls({});
      setBackdate(null);
      onPublished?.();
    } catch (e) {
      const msg = showError(e, tr("echecDeLaPublication"));
      // Date antérieure à la création : ce n'est pas une saisie fautive, c'est une
      // RÉGULARISATION (post publié hors de l'app). On montre les deux horodatages
      // rendus par le serveur et on laisse l'admin trancher — jamais un mur.
      if (convexErrorCode(e) === ERR.PUBLISHED_AT_BEFORE_CREATION) setBackdate(msg);
      else toast.error(msg);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {!managed && (
        <p className="text-[13.5px] leading-normal text-[var(--jv-tx2)]">
          {tr("normalementLaCreatriceColleLe")}
        </p>
      )}
      {notReady && (
        <p
          className="jv-missions-warn block"
          data-testid="admin-publish-not-ready"
        >
          {tr("cetteVideoNEstPas")}{" "}<strong>{tr("publiee")}</strong>.
        </p>
      )}
      <div className="flex flex-col gap-3">
        {targets.map((t) => {
          const val = urls[t.platform] ?? "";
          return (
            <div key={t.platform} className="flex flex-col gap-1.5">
              <Label
                htmlFor={`admin-url-${assignmentId}-${t.platform}`}
                className="flex-wrap gap-x-1.5 pl-1 text-[13px] font-medium text-[var(--jv-tx2)]"
              >
                <PlatformLabel plateforme={t.platform} className="shrink-0" />
                {t.accountHandle ? (
                  <span className="min-w-0 font-normal text-[var(--jv-tx3)]">
                    {t.accountHandle}
                  </span>
                ) : null}
              </Label>
              <Input
                className="h-10 rounded-full px-4"
                id={`admin-url-${assignmentId}-${t.platform}`}
                placeholder="https://…"
                value={val}
                onChange={(e) =>
                  setUrls((u) => ({ ...u, [t.platform]: e.target.value }))
                }
              />
              <AccountCheckLine
                url={val}
                platform={t.platform}
                expected={t.accountHandle}
              />
            </div>
          );
        })}
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`admin-date-${assignmentId}`} className="pl-1 text-[13px] font-medium text-[var(--jv-tx2)]">
          {tr("dateDePublicationReelle")}
        </Label>
        <Input
          id={`admin-date-${assignmentId}`}
          className="h-10 rounded-full px-4"
          type="date"
          value={dateStr}
          max={today}
          onChange={(e) => {
            setDateStr(e.target.value);
            setBackdate(null);
          }}
        />
        <p className="pl-1 text-[12.5px] leading-normal text-[var(--jv-tx3)]">
          {tr("parDefautAujourdHuiCorrige")}
        </p>
      </div>
      {backdate && (
        <div
          className="jv-missions-warn flex-col items-stretch gap-2"
          data-testid="admin-publish-backdate-warning"
        >
          <p className="font-medium">⚠️ {backdate}</p>
          <p className="font-normal">
            {tr("normalSiTuRegularisesUn")}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void onPublish(true)}
            data-testid="admin-publish-backdate-confirm"
          >
            {tr("publierQuandMemeACette")}
          </Button>
        </div>
      )}
      <Button
        onClick={() => void onPublish()}
        disabled={busy}
        className="h-11 w-full"
        data-testid={buttonTestId}
      >
        {busy ? (
          <Loader2Icon className="mr-2 size-4 animate-spin" />
        ) : (
          <SendIcon className="mr-2 size-4" />
        )}
        {managed ? tr("publierCollerLeLien") : tr("publierALaPlaceDe")}
      </Button>
    </div>
  );
}
