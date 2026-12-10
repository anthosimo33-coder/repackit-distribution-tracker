"use client";

import { useMemo, useState } from "react";
import { api } from "@/convex/_generated/api";
import {
  useProjectAction,
  useProjectMutation,
  useProjectQuery,
} from "@/components/project/use-project-convex";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "sonner";
import { convexErrorMessage } from "@/lib/convex-error";
import {
  NOTIFICATION_EVENTS,
  type NotificationEventKey,
  type NotificationEventKind,
} from "@/lib/notification-events";
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  Loader2Icon,
  SendIcon,
} from "lucide-react";

/**
 * Écran de configuration des notifications hors-app (Telegram), PAR PROJET.
 *
 * Tout ce qui est réglable ici l'est SANS redéploiement — c'est l'exigence du
 * chantier : changer le destinataire ou éteindre un événement est un geste
 * admin, pas une livraison.
 *
 * Le JETON du bot ne se règle PAS ici (et ne s'affiche jamais) : il vit en
 * variable d'environnement Convex. L'écran se contente de dire s'il est présent
 * sur ce déploiement, et rappelle la commande pour le poser.
 */

const SECTIONS: { kind: NotificationEventKind; title: string; blurb: string }[] =
  [
    {
      kind: "immediate",
      title: "Notifications immédiates",
      blurb:
        "Envoyées dès la détection. Plusieurs soumissions rapprochées sont regroupées en un seul message.",
    },
    {
      kind: "digest",
      title: "Digest quotidien",
      blurb:
        "Un seul message par jour, le matin — et aucun message s'il n'y a rien à signaler.",
    },
    {
      kind: "scheduled",
      title: "Bilan de fin de journée",
      blurb:
        "Envoyé à l'heure choisie ci-dessous, en heure de Paris. Un message par créateur concerné, et rien du tout si tout est publié.",
    },
  ];

/**
 * Interrupteur à la taille de la maquette (44 × 24, pastille de 20 px). Des
 * UTILITAIRES : seuls à passer devant ceux du composant partagé.
 */
const INTER =
  "px-0.5 data-[size=default]:h-6 data-[size=default]:w-11 [&>[data-slot=switch-thumb]]:size-5 data-unchecked:bg-[color-mix(in_srgb,var(--jv-tx3)_38%,transparent)] dark:data-unchecked:bg-[color-mix(in_srgb,var(--jv-tx3)_32%,transparent)]";

type Settings = NonNullable<
  ReturnType<typeof useProjectQuery<typeof api.notifications.getNotifySettings>>
>;

export function NotificationSettings() {
  const settings = useProjectQuery(api.notifications.getNotifySettings, {});

  if (settings === undefined) {
    return (
      <>
        <Skeleton className="h-44 w-full rounded-[28px]" />
        <div className="grid gap-4 lg:grid-cols-2">
          <Skeleton className="h-96 w-full rounded-[28px]" />
          <Skeleton className="h-96 w-full rounded-[28px]" />
        </div>
      </>
    );
  }
  // Le formulaire n'est monté qu'UNE fois la config chargée : son état part des
  // valeurs serveur à l'initialisation, sans effet de synchronisation. Sans ce
  // découpage, la réactivité Convex réécrirait la saisie en cours à chaque
  // invalidation (et setState dans un effet est proscrit ici).
  return <SettingsForm settings={settings} />;
}

function SettingsForm({ settings }: { settings: Settings }) {
  const save = useProjectMutation(api.notifications.setNotifySettings);
  const sendTest = useProjectAction(api.notifications.sendTestNotification);

  const [chatId, setChatId] = useState(settings.chatId);
  const [enabled, setEnabled] = useState<Set<NotificationEventKey>>(
    () => new Set(settings.enabledEvents as NotificationEventKey[]),
  );
  const [eveningHour, setEveningHour] = useState(settings.eveningHourParis);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);

  // Comparé à la version SERVEUR, qui se rafraîchit après enregistrement → le
  // bouton retombe inactif tout seul, sans recopier l'état à la main.
  const dirty = useMemo(() => {
    if (chatId.trim() !== settings.chatId) return true;
    if (eveningHour !== settings.eveningHourParis) return true;
    const saved = new Set(settings.enabledEvents);
    if (saved.size !== enabled.size) return true;
    for (const k of enabled) if (!saved.has(k)) return true;
    return false;
  }, [settings, chatId, enabled, eveningHour]);

  const channelReady =
    settings.tokenPresent &&
    settings.appBaseUrlPresent &&
    chatId.trim().length > 0;

  function toggle(key: NotificationEventKey, on: boolean) {
    setEnabled((prev) => {
      const next = new Set(prev);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  async function handleSave() {
    setSaving(true);
    try {
      const res = await save({
        chatId,
        enabledEvents: [...enabled],
        eveningHourParis: eveningHour,
      });
      toast.success(
        res.cleared
          ? "Canal désactivé (destinataire vidé)."
          : "Configuration enregistrée.",
      );
    } catch (e) {
      toast.error(convexErrorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  async function handleTest() {
    setTesting(true);
    try {
      const res = await sendTest({});
      if (res.ok) toast.success("Message de test envoyé — vérifie Telegram.");
      else toast.error(res.error ?? "Envoi impossible.");
    } catch (e) {
      toast.error(convexErrorMessage(e));
    } finally {
      setTesting(false);
    }
  }

  /**
   * Une carte par urgence : titre, phrase, puis une ligne par événement. Une
   * fonction de rendu, pas un composant : déclaré ici, un composant changerait
   * d'identité à chaque frappe et remonterait ses interrupteurs (focus perdu).
   */
  const renderSection = (section: (typeof SECTIONS)[number]) => (
      <section className="card" aria-labelledby={`notify-section-${section.kind}`}>
        <div>
          <h2 id={`notify-section-${section.kind}`} className="cti">
            {section.title}
          </h2>
          <p className="jv-reglages-hint mt-1.5">{section.blurb}</p>
        </div>
        <div className="jv-reglages-lines -mt-1.5">
          {NOTIFICATION_EVENTS.filter((e) => e.kind === section.kind).map((evt) => (
            <div key={evt.key} className="jv-reglages-sw">
              <Label
                htmlFor={`notify-${evt.key}`}
                className="cursor-pointer text-[15px] leading-snug font-medium"
              >
                {evt.label}
              </Label>
              <Switch
                id={`notify-${evt.key}`}
                checked={enabled.has(evt.key)}
                onCheckedChange={(v) => toggle(evt.key, v)}
                className={INTER}
              />
              <p className="s">{evt.hint}</p>
            </div>
          ))}
          {/* Heure d'envoi — n'a de sens que pour la section planifiée. En
              heure de PARIS, pas UTC : le cron est horaire et ne tire que
              lorsque l'heure de Paris correspond, pour que « 21 h » reste
              21 h au changement d'heure d'octobre. */}
          {section.kind === "scheduled" && (
            <div className="jv-reglages-sw">
              <Label
                htmlFor="notify-evening-hour"
                className="text-[15px] leading-snug font-medium"
              >
                Heure d&apos;envoi
              </Label>
              <select
                id="notify-evening-hour"
                value={eveningHour}
                onChange={(e) => setEveningHour(Number(e.target.value))}
                className="jv-reglages-ctl jv-reglages-native"
              >
                {Array.from({ length: 24 }, (_, h) => (
                  <option key={h} value={h}>
                    {String(h).padStart(2, "0")}:00
                  </option>
                ))}
              </select>
              <p className="s">Heure de Paris, été comme hiver.</p>
            </div>
          )}
        </div>
      </section>
  );

  return (
    <>
      {/* ── État du canal : ce qui manque, et la commande pour le poser ───── */}
      <section className="card" aria-labelledby="notify-canal">
        <div className="ch">
          <h2 id="notify-canal" className="cti">
            État du canal
          </h2>
          {channelReady ? (
            <span className="st ok">
              <CheckCircle2Icon className="i" aria-hidden /> Prêt
            </span>
          ) : (
            <span className="st w">
              <AlertTriangleIcon className="i" aria-hidden /> Incomplet
            </span>
          )}
          <div className="ca">
            <button
              type="button"
              className="ol jv-reglages-i"
              onClick={handleTest}
              disabled={testing || !channelReady || dirty}
            >
              {testing ? (
                <Loader2Icon className="animate-spin" aria-hidden />
              ) : (
                <SendIcon aria-hidden />
              )}
              Envoyer un test
            </button>
          </div>
        </div>

        {(!settings.tokenPresent || !settings.appBaseUrlPresent) && (
          <div className="flex flex-col gap-2.5">
            {!settings.tokenPresent && (
              <div className="jv-reglages-note">
                <AlertTriangleIcon aria-hidden />
                <p className="min-w-0">
                  Le jeton du bot est absent de ce déploiement (variable{" "}
                  <code>{settings.tokenEnvVar}</code>). Il ne se règle pas ici —
                  pose-le en variable d&apos;environnement :
                  <br />
                  <code className="mt-1.5 inline-block break-all">
                    {settings.envHint}
                  </code>
                </p>
              </div>
            )}
            {!settings.appBaseUrlPresent && (
              <div className="jv-reglages-note">
                <AlertTriangleIcon aria-hidden />
                <p className="min-w-0">
                  <code>APP_BASE_URL</code> est absente : sans elle les liens des
                  messages seraient cassés, donc rien ne part.
                </p>
              </div>
            )}
          </div>
        )}

        <div className="grid gap-x-8 gap-y-3 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)] lg:items-end">
          <div className="jv-reglages-field">
            <Label htmlFor="notify-chat-id">Destinataire (chat ID)</Label>
            <Input
              id="notify-chat-id"
              value={chatId}
              onChange={(e) => setChatId(e.target.value)}
              placeholder="-1001234567890"
              className="h-11 px-4 font-mono text-[15px] md:text-[14.5px]"
            />
          </div>
          <p className="jv-reglages-hint">
            Ajoute le bot au groupe, envoie <code>/start</code> dedans, puis
            ouvre <code>api.telegram.org/bot&lt;jeton&gt;/getUpdates</code> et
            relève <code>result[].message.chat.id</code> (négatif pour un
            groupe). Vider ce champ désactive le canal.
          </p>
        </div>
      </section>

      {/* ── Une bascule par événement, groupées par urgence ───────────────── */}
      <div className="grid items-start gap-4 lg:grid-cols-2">
        {renderSection(SECTIONS[0])}
        <div className="flex min-w-0 flex-col gap-4">
          {renderSection(SECTIONS[1])}
          {renderSection(SECTIONS[2])}
        </div>
      </div>

      <div className="jv-reglages-save" data-dirty={dirty || undefined}>
        {dirty && (
          <span className="jv-reglages-hint">Modifications non enregistrées.</span>
        )}
        <button
          type="button"
          className="jv-reglages-hb go"
          onClick={handleSave}
          disabled={saving || !dirty}
        >
          {saving && <Loader2Icon className="animate-spin" aria-hidden />}
          Enregistrer
        </button>
      </div>
    </>
  );
}
