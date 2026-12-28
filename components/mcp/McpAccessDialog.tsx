"use client";

import { useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { ArrowUpRightIcon, KeyRoundIcon, Loader2Icon, PlugIcon } from "lucide-react";
import Link from "next/link";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { CopyButton } from "@/components/ui/CopyButton";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useConvexError } from "@/lib/use-convex-error";
import { cn } from "@/lib/utils";

/*
 * Fenêtre à la maquette. Des UTILITAIRES : seuls à passer devant ceux des
 * composants partagés (couche `utilities` > couche `components`).
 */
const FEN =
  "jv gap-[18px] rounded-[28px] p-[26px] text-[15px] [&>[data-slot=dialog-close]]:top-[18px] [&>[data-slot=dialog-close]]:right-[18px]";
const FEN_TITRE = "pr-10 text-[22px] leading-[1.2] font-semibold tracking-[-0.025em]";
const FEN_DESC = "text-[14.5px] leading-relaxed text-[var(--jv-tx2)]";
const BTN = "h-10 rounded-full px-[18px] text-[14.5px] font-semibold";
const CHAMP = "h-10 px-4 text-[15px] md:text-[14.5px]";
const COPIE = "h-[34px] shrink-0 rounded-full px-3.5 text-[13.5px] font-semibold";
/** Rail de l'interrupteur visible aussi en clair quand il est éteint. */
const INTER =
  "data-unchecked:bg-[color-mix(in_srgb,var(--jv-tx3)_38%,transparent)] dark:data-unchecked:bg-[color-mix(in_srgb,var(--jv-tx3)_32%,transparent)]";

/**
 * CONNECTER CLAUDE — deux voies vers le serveur MCP de l'app.
 *
 * LE CONNECTEUR (claude.ai, Claude Desktop, mobile) : une adresse à coller dans
 * Claude, qui lance ensuite la connexion OAuth et renvoie la personne sur la
 * page de consentement de l'app (convex/mcpOAuth.ts). Rien à copier d'autre.
 * Les accès ainsi accordés sont listés ici, et révocables.
 *
 * LA CLÉ PERSONNELLE (Claude Code, scripts) :
 *
 * La clé en clair n'existe qu'au moment de sa création (seule son empreinte est
 * stockée) : l'écran la montre ALORS, avec les commandes prêtes à coller, et ne
 * pourra plus jamais la réafficher. La liste ne montre que le début de chaque
 * clé, pour la reconnaître et la révoquer.
 */
export function McpAccessDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={cn(FEN, "max-h-[90vh] overflow-y-auto sm:max-w-2xl")}>
        {/* Monté à l'ouverture : une clé affichée ne survit pas à la fermeture. */}
        {open && <Contenu />}
      </DialogContent>
    </Dialog>
  );
}

function Contenu() {
  const tr = useTranslations("admin.common.McpAccessDialog");
  const loc = useIntlLocale();
  const showError = useConvexError();
  const cles = useQuery(api.mcpTokens.listMyMcpTokens, {});
  const endpoint = useQuery(api.mcpTokens.getMcpEndpoint, {});
  const oauth = useQuery(api.mcpOAuth.getOAuthStatus, {});
  const applications = useQuery(api.mcpOAuth.listMyOAuthGrants, {});
  const creer = useAction(api.mcpTokens.createMcpToken);
  const revoquer = useMutation(api.mcpTokens.revokeMcpToken);
  const couperAcces = useMutation(api.mcpOAuth.revokeOAuthGrant);
  const ecritureCle = useMutation(api.mcpTokens.setMcpTokenWriteScope);
  const ecritureApp = useMutation(api.mcpOAuth.setOAuthGrantWriteScope);
  const journal = useQuery(api.mcpTokens.listMyMcpWrites, {});
  const [nom, setNom] = useState("Claude");
  const [creation, setCreation] = useState(false);
  const [nouvelle, setNouvelle] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleCreer(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setCreation(true);
    try {
      const { token } = await creer({ name: nom });
      setNouvelle(token);
    } catch (err) {
      setError(showError(err, tr("creationImpossible")));
    } finally {
      setCreation(false);
    }
  }

  async function handleRevoquer(id: Id<"mcpTokens">, nomCle: string) {
    try {
      await revoquer({ tokenId: id });
      toast.success(tr("cleRevoquee", { name: nomCle }));
    } catch (err) {
      toast.error(showError(err, tr("revocationImpossible")));
    }
  }

  /**
   * Autoriser ou couper les modifications d'UN domaine pour une connexion —
   * seulement d'ici, jamais depuis Claude. Les autres domaines restent tels quels.
   */
  async function handleEcriture(
    cible: { kind: "token"; id: Id<"mcpTokens"> } | { kind: "oauth"; id: Id<"mcpOAuthGrants"> },
    nomCible: string,
    domaine: Domaine,
    autorise: boolean,
  ) {
    try {
      if (cible.kind === "token") await ecritureCle({ tokenId: cible.id, scope: domaine, on: autorise });
      else await ecritureApp({ grantId: cible.id, scope: domaine, on: autorise });
      const quoi = tr(`domaine.${domaine}.objet`);
      toast.success(
        autorise
          ? tr("ecritureOuverte", { name: nomCible, domaine: quoi })
          : tr("ecritureCoupee", { name: nomCible, domaine: quoi }),
      );
    } catch (err) {
      toast.error(showError(err, tr("ecritureImpossible")));
    }
  }

  async function handleCouper(id: Id<"mcpOAuthGrants">, nomApp: string) {
    try {
      await couperAcces({ grantId: id });
      toast.success(tr("accesCoupe", { name: nomApp }));
    } catch (err) {
      toast.error(showError(err, tr("revocationImpossible")));
    }
  }

  const url = endpoint ?? "";
  // Les deux façons de brancher Claude, avec LA clé qu'on vient de créer.
  // Claude Desktop passe par mcp-remote, qui relaie un serveur distant et son
  // en-tête ; la clé y vit dans une variable d'environnement, pour ne pas
  // dépendre de la façon dont chaque système découpe les arguments.
  const commandes =
    nouvelle === null
      ? null
      : {
          // i18n-exempt: commande shell à coller telle quelle, pas du texte d'interface
          code: `claude mcp add --transport http jarvia ${url} --header "Authorization: Bearer ${nouvelle}"`,
          desktop: JSON.stringify(
            {
              mcpServers: {
                jarvia: {
                  command: "npx",
                  args: ["-y", "mcp-remote", url, "--header", "Authorization:${AUTH_HEADER}"],
                  env: { AUTH_HEADER: `Bearer ${nouvelle}` },
                },
              },
            },
            null,
            2,
          ),
        };
  const date = (ts: number) => new Date(ts).toLocaleDateString(loc);
  const instant = (ts: number) =>
    new Intl.DateTimeFormat(loc, { timeZone: "Europe/Paris", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(ts);
  const mois = (m: string) =>
    new Intl.DateTimeFormat(loc, { timeZone: "UTC", month: "long", year: "numeric" }).format(new Date(`${m}-01T00:00:00Z`));

  return (
    <>
      <DialogHeader>
        <DialogTitle className={FEN_TITRE}>{tr("titre")}</DialogTitle>
        <DialogDescription className={FEN_DESC}>{tr("description")}</DialogDescription>
      </DialogHeader>

      <div className="flex min-w-0 flex-col gap-[18px]">
        {oauth !== undefined && (
          <section className="jv-reglages-sec" aria-label={tr("connecteurTitre")}>
            <p className="jv-reglages-secti">{tr("connecteurTitre")}</p>
            {oauth.pret ? (
              <>
                <p className="jv-reglages-hint">{tr("connecteurAide")}</p>
                <div className="jv-reglages-code">
                  <code data-testid="mcp-adresse-connecteur">{url}</code>
                  <CopyButton
                    text={url}
                    label={tr("copier")}
                    copiedLabel={tr("copie")}
                    className={COPIE}
                  />
                </div>
              </>
            ) : (
              <p className="jv-reglages-hint">{tr("connecteurIndisponible")}</p>
            )}
          </section>
        )}

        <div className="jv-reglages-sec">
          <p className="jv-reglages-secti">{tr("cleTitre")}</p>
          {nouvelle === null || commandes === null ? (
            <form onSubmit={handleCreer} className="jv-reglages-field">
              <Label htmlFor="mcp-key-name">{tr("nomDeLaCle")}</Label>
              <div className="flex flex-wrap gap-2.5">
                <Input
                  id="mcp-key-name"
                  value={nom}
                  maxLength={60}
                  onChange={(e) => setNom(e.target.value)}
                  placeholder={tr("nomPlaceholder")}
                  className={cn(CHAMP, "min-w-0 flex-1 basis-56")}
                />
                <Button type="submit" disabled={creation} className={BTN}>
                  {creation ? (
                    <Loader2Icon className="size-4 animate-spin" />
                  ) : (
                    <KeyRoundIcon className="size-4" />
                  )}
                  {tr("creerUneCle")}
                </Button>
              </div>
              <p className="jv-reglages-hint text-[13.5px]">{tr("aideDroits")}</p>
            </form>
          ) : (
            <div className="flex flex-col gap-4">
              <div role="status" className="jv-reglages-note flex flex-col gap-2.5 px-4 py-3.5">
                <p className="font-semibold">{tr("copieMaintenant")}</p>
                <div className="jv-reglages-code bg-[var(--jv-card-solid)]">
                  <code data-testid="mcp-cle-en-clair">{nouvelle}</code>
                  <CopyButton
                    text={nouvelle}
                    label={tr("copier")}
                    copiedLabel={tr("copie")}
                    className={COPIE}
                  />
                </div>
              </div>

              <Bloc
                titre={tr("claudeCode")}
                texte={commandes.code}
                copier={tr("copier")}
                copie={tr("copie")}
              />
              <Bloc
                titre={tr("claudeDesktop")}
                aide={tr("aideDesktop")}
                texte={commandes.desktop}
                copier={tr("copier")}
                copie={tr("copie")}
              />

              <Button
                type="button"
                variant="outline"
                onClick={() => setNouvelle(null)}
                className={cn(BTN, "self-start")}
              >
                {tr("termine")}
              </Button>
            </div>
          )}

          {error && (
            <p role="alert" className="jv-reglages-note r">
              {error}
            </p>
          )}
        </div>

        <div className="jv-reglages-sec">
          <p className="jv-reglages-secti">{tr("applicationsConnectees")}</p>
          {applications === undefined ? null : applications.length === 0 ? (
            <p className="jv-reglages-hint">{tr("aucuneApplication")}</p>
          ) : (
            <ul
              aria-label={tr("applicationsConnectees")}
              className="jv-reglages-sub jv-reglages-lines px-4 py-1"
            >
              {applications.map((a) => {
                const nomApp = a.clientName || tr("sansNom");
                return (
                  <li key={a._id} className="flex flex-col gap-2.5 py-3">
                    <div className="flex items-center gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[15px] font-medium">
                          {nomApp}{" "}
                          <span className="font-normal text-[var(--jv-tx2)]">· {a.hote}</span>
                        </p>
                        <p className="mt-0.5 text-[13px] text-[var(--jv-tx2)]">
                          {tr("connecteeLe", { date: date(a.createdAt) })}
                          {" · "}
                          {a.lastUsedAt === null
                            ? tr("jamaisUtilisee")
                            : tr("utiliseeLe", { date: date(a.lastUsedAt) })}
                        </p>
                      </div>
                      <button
                        type="button"
                        className="sp jv-reglages-i neg"
                        onClick={() => void handleCouper(a._id, nomApp)}
                      >
                        {tr("couper")}
                      </button>
                    </div>
                    <Ecritures
                      actuels={a.writeScopes}
                      nom={nomApp}
                      onChange={(d, v) => void handleEcriture({ kind: "oauth", id: a._id }, nomApp, d, v)}
                    />
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="jv-reglages-sec">
          <p className="jv-reglages-secti">{tr("mesCles")}</p>
          {cles === undefined ? null : cles.length === 0 ? (
            <p className="jv-reglages-hint">{tr("aucuneCle")}</p>
          ) : (
            <ul className="jv-reglages-sub jv-reglages-lines px-4 py-1">
              {cles.map((c) => (
                <li key={c._id} className="flex flex-col gap-2.5 py-3">
                  <div className="flex items-center gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[15px] font-medium">{c.name}</p>
                      <p className="mt-0.5 text-[13px] text-[var(--jv-tx2)]">
                        <span className="font-mono">{c.prefix}…</span>
                        {" · "}
                        {tr("creeeLe", { date: date(c.createdAt) })}
                        {" · "}
                        {c.lastUsedAt === null
                          ? tr("jamaisUtilisee")
                          : tr("utiliseeLe", { date: date(c.lastUsedAt) })}
                      </p>
                    </div>
                    <button
                      type="button"
                      className="sp jv-reglages-i neg"
                      onClick={() => void handleRevoquer(c._id, c.name)}
                    >
                      {tr("revoquer")}
                    </button>
                  </div>
                  <Ecritures
                    actuels={c.writeScopes}
                    nom={c.name}
                    onChange={(d, v) => void handleEcriture({ kind: "token", id: c._id }, c.name, d, v)}
                  />
                </li>
              ))}
            </ul>
          )}
          <p className="jv-reglages-hint text-[13.5px]">{tr("ecritureAide")}</p>
        </div>

        <div className="jv-reglages-sec" data-testid="mcp-journal">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="jv-reglages-secti">{tr("journalTitre")}</p>
            <span className="text-[13px] text-[var(--jv-tx3)]">{tr("journalPeriode")}</span>
          </div>
          {journal === undefined ? null : journal.length === 0 ? (
            <p className="jv-reglages-hint">{tr("journalVide")}</p>
          ) : (
            <ul className="jv-reglages-sub jv-reglages-lines px-4 py-1">
              {journal.map((l) => (
                <li
                  key={l._id}
                  className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-start gap-x-3 gap-y-1 py-2.5 sm:grid-cols-[6.5rem_minmax(0,1fr)_auto]"
                >
                  <span className="pt-0.5 text-[12.5px] text-[var(--jv-tx3)] tabular-nums">
                    {instant(l.at)}
                  </span>
                  <div className="min-w-0">
                    <p
                      className={
                        l.defaiteLe === null
                          ? "text-[14.5px]"
                          : "text-[14.5px] text-[var(--jv-tx3)] line-through"
                      }
                    >
                      <span className="font-medium">{tr(`outil.${l.tool as OutilEcriture}`)}</span>
                      <span className="text-[var(--jv-tx2)]"> — {l.summary}</span>
                    </p>
                    {l.defaiteLe !== null && (
                      <p className="text-[12px] font-medium text-[var(--jv-warn)]">
                        {tr("defaiteLe", { date: instant(l.defaiteLe) })}
                      </p>
                    )}
                    <p className="truncate text-[12px] text-[var(--jv-tx3)]">
                      {l.via.name}
                      {l.project ? ` · ${l.project.name}` : ""}
                    </p>
                  </div>
                  {/* Une ligne du Radar (parti le 20/11/2026) n'a plus d'écran où mener. */}
                  {l.project && l.section !== "radar" ? (
                    <Link
                      href={`/admin/${l.project.slug}/${l.path}`}
                      prefetch={false}
                      className="inline-flex items-center gap-1 pt-0.5 text-[13px] font-medium text-[var(--jv-v-tx)] hover:underline max-sm:col-start-2"
                    >
                      {l.month
                        ? tr(`section.${l.section as "transfers"}`, { mois: mois(l.month) })
                        : tr(`section.${l.section as "treasury"}`)}
                      <ArrowUpRightIcon className="size-3" />
                    </Link>
                  ) : (
                    <span />
                  )}
                </li>
              ))}
            </ul>
          )}
          <p className="text-[12.5px] leading-normal text-[var(--jv-tx3)]">{tr("journalAide")}</p>
        </div>
      </div>
    </>
  );
}

/** Les domaines qu'une connexion peut être autorisée à modifier (convex/functions MCP_WRITE_SCOPES). */
const DOMAINES = ["compta", "missions", "scripts", "publications", "veille", "messages", "conversations", "baremes", "notifications"] as const;
type Domaine = (typeof DOMAINES)[number];
type OutilEcriture =
  | "ventiler_virement"
  | "relever_solde"
  | "marquer_mis_de_cote_paye"
  | "ajouter_charge"
  | "supprimer_charge"
  | "classer_type_whop"
  | "assigner_scripts"
  | "rejouer_script"
  | "piloter_missions"
  | "replanifier_mission"
  | "consigne_mission"
  | "annuler_mission"
  | "reecrire_mission"
  | "lier_assets"
  | "videos_exemples_mission"
  | "ajouter_hooks"
  | "activer_briques"
  | "allumer_notif"
  | "supprimer_briques"
  | "graduer_hook"
  | "classer_campagne"
  | "confirmer_publication"
  | "marquer_warmup"
  | "deplacer_posts"
  | "marquer_doublons"
  | "publier_sans_validation"
  | "valider_video"
  | "refuser_video"
  | "defaire"
  | "ajouter_flux_cta"
  | "creer_campagne"
  | "changer_compte_cible"
  | "ajouter_plateforme"
  | "relancer"
  // Outils du Radar, parti le 20/11/2026 : plus rien ne les appelle, mais le
  // journal (30 jours) garde leurs lignes écrites avant, qu'il faut savoir nommer.
  | "suivre_compte"
  | "ne_plus_suivre"
  | "noter_compte_suivi"
  | "ajouter_inspiration"
  | "lancer_experience"
  | "envoyer_message_createatrice"
  | "repondre_mission"
  | "creer_conversation"
  | "modifier_conversation"
  | "supprimer_conversation"
  | "changer_bareme"
  | "regler_taux"
  | "regler_notifications"
  | "regler_releves"
  | "envoyer_telegram"
  | "ajouter_notifs"
  | "creer_scenario"
  | "modifier_scenario"
  | "activer_scenario"
  | "supprimer_scenario"
  | "modifier_briques"
  | "preparer_tournages"
  | "liens_tournage"
  | "documenter_format";

/**
 * « Peut modifier : Compta · Missions · Scripts · Publications » — un
 * interrupteur par domaine, tous éteints par défaut, qui ne s'allument que d'ici.
 */
function Ecritures({
  actuels,
  nom,
  onChange,
}: {
  actuels: readonly string[];
  nom: string;
  onChange: (domaine: Domaine, v: boolean) => void;
}) {
  const tr = useTranslations("admin.common.McpAccessDialog");
  return (
    <div className="flex flex-col gap-2">
      <p className="text-[13px] text-[var(--jv-tx2)]">
        {actuels.length === 0 ? tr("lectureSeule") : tr("peutModifier")}
      </p>
      <div className="flex flex-wrap items-center gap-1.5">
        {DOMAINES.map((d) => {
          const on = actuels.includes(d);
          return (
            <label key={d} className="jv-reglages-dom" data-on={on || undefined}>
              <Switch
                checked={on}
                onCheckedChange={(v) => onChange(d, v)}
                aria-label={tr(`domaine.${d}.aria`, { name: nom })}
                className={INTER}
              />
              {tr(`domaine.${d}.titre`)}
            </label>
          );
        })}
      </div>
    </div>
  );
}

function Bloc({
  titre,
  aide,
  texte,
  copier,
  copie,
}: {
  titre: string;
  aide?: string;
  texte: string;
  copier: string;
  copie: string;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[14.5px] font-semibold">{titre}</p>
        <CopyButton text={texte} label={copier} copiedLabel={copie} className={COPIE} />
      </div>
      {aide && <p className="jv-reglages-hint text-[13.5px]">{aide}</p>}
      <pre className="jv-reglages-pre max-h-48 overflow-auto break-all whitespace-pre-wrap">
        {texte}
      </pre>
    </div>
  );
}

/**
 * Entrée du pied de barre latérale. Le bouton porte son dialog : la barre n'a
 * qu'une ligne à ajouter, et rien à savoir des clés.
 */
export function ConnecterClaudeBouton({ collapsed }: { collapsed: boolean }) {
  const tr = useTranslations("admin.common.McpAccessDialog");
  const [open, setOpen] = useState(false);
  const bouton = (
    <Button
      variant="ghost"
      size="sm"
      onClick={() => setOpen(true)}
      className={
        collapsed
          ? "w-full justify-center px-0 text-slate-600 hover:text-slate-900"
          : "w-full justify-start gap-2 text-slate-600 hover:text-slate-900"
      }
      aria-label={tr("connecterClaude")}
    >
      <PlugIcon className="size-4" />
      {!collapsed && <span>{tr("connecterClaude")}</span>}
    </Button>
  );
  return (
    <>
      {collapsed ? (
        <Tooltip>
          <TooltipTrigger render={bouton} />
          <TooltipContent side="right" sideOffset={8}>
            {tr("connecterClaude")}
          </TooltipContent>
        </Tooltip>
      ) : (
        bouton
      )}
      <McpAccessDialog open={open} onOpenChange={setOpen} />
    </>
  );
}
