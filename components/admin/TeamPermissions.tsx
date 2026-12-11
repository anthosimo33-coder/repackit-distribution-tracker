"use client";

import { useMemo, useState } from "react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";

import {
  useProjectMutation,
  useProjectQuery,
} from "@/components/project/use-project-convex";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { CopyableLink } from "@/components/creators/CopyableLink";
import { toast } from "sonner";
import { useProject } from "@/components/project/ProjectProvider";
import { ManagerPayReport } from "@/components/admin/ManagerPayReport";
import {
  MANAGER_CPM_MAX,
  currentCpmEntries,
  managerCpmProblem,
  parisDayOf,
  type ManagerCpmProblem,
} from "@/convex/managerCpm";
import { convexErrorMessage } from "@/lib/convex-error";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { FunctionReturnType } from "convex/server";
import type { Id } from "@/convex/_generated/dataModel";
import {
  AlertTriangleIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  CoinsIcon,
  EyeIcon,
  Loader2Icon,
  PencilIcon,
  SearchIcon,
  ShieldCheckIcon,
  UserXIcon,
} from "lucide-react";

/*
 * Fenêtres et champs à la maquette. Des UTILITAIRES, pas des classes de
 * app/refonte/reglages.css : seuls les utilitaires passent devant ceux des
 * composants partagés (couche `utilities` > couche `components`).
 */
const ALERTE =
  "jv gap-[18px] rounded-[28px] p-[26px] text-[15px] data-[size=default]:max-w-[calc(100%-2rem)] data-[size=default]:sm:max-w-[30rem]";
const ALERTE_TETE = "place-items-start text-left";
const ALERTE_TITRE = "text-[20px] leading-[1.25] font-semibold tracking-[-0.02em]";
const ALERTE_DESC = "text-[14.5px] leading-relaxed text-pretty text-[var(--jv-tx2)]";
const ALERTE_PIED =
  "-mx-[26px] -mb-[26px] mt-1 gap-2.5 rounded-b-[28px] border-[var(--jv-line)] bg-transparent px-[26px] pt-[18px] pb-[22px]";
const BTN = "h-10 rounded-full px-[18px] text-[14.5px] font-semibold";
const CHAMP = "h-10 px-4 text-[15px] md:text-[14.5px]";

/** Initiale d'une adresse, pour la pastille de tête de ligne. */
function initiale(email: string): string {
  return (email.trim()[0] ?? "?").toUpperCase();
}

/**
 * Gestion des rôles et des droits d'un projet — SUPERADMIN uniquement.
 *
 * ── CE QUI SE CONSTRUIT TOUT SEUL ────────────────────────────────────────────
 * L'écran ne connaît AUCUN bloc. Il rend ce que `team.getCatalogue` lui donne,
 * groupé par la section que le catalogue déclare. Un bloc ajouté demain à
 * `convex/permissions.ts` apparaît ici sans qu'on touche à ce fichier — et c'est
 * la seule façon d'éviter qu'une case existe côté serveur sans exister à l'écran,
 * ou l'inverse.
 *
 * Le marqueur « Lecture » / « Lecture + modification » vient de
 * `convex/permissionCoverage.ts`, GÉNÉRÉ depuis le code. Sans lui, on coche sans
 * savoir si on autorise à consulter ou à modifier — et ce marqueur changerait
 * tout seul à la première mutation ajoutée dans un bloc, donc il ne peut pas être
 * écrit à la main.
 *
 * ── AUCUNE SAISIE LIBRE ──────────────────────────────────────────────────────
 * Uniquement des cases issues du catalogue. L'écriture en base est permissive
 * (la CLI stocke verbatim, pour qu'un nom périmé survive à un renommage), donc un
 * champ de texte permettrait d'« accorder » un droit qui n'ouvre rien. Les
 * valeurs déjà stockées dans ce cas sont affichées comme IGNORÉES plutôt que
 * masquées : sinon on lirait « 4 droits » là où trois fonctionnent.
 */

type Catalogue = FunctionReturnType<typeof api.team.getCatalogue>;
type Bloc = Catalogue["blocs"][number];
type Membre = FunctionReturnType<typeof api.team.listMembers>[number];

const ROLE_LABELS: Record<string, string> = {
  admin: "Administrateur",
  manager: "Manager",
  creator: "Créateur partenaire",
  talent: "Talent",
  clipper: "Clippeur",
};

export function TeamPermissions() {
  // `useQuery` brut, PAS `useProjectQuery` : le catalogue ne dépend d'aucun
  // projet, et `useProjectQuery` injecterait un `projectId` que la query
  // n'accepte pas — l'écran entier tomberait sur une erreur de validation.
  const catalogue = useQuery(api.team.getCatalogue, {});
  const membres = useProjectQuery(api.team.listMembers, {});

  if (catalogue === undefined || membres === undefined) {
    return (
      <>
        <Skeleton className="h-44 w-full rounded-[28px]" />
        <Skeleton className="h-96 w-full rounded-[28px]" />
      </>
    );
  }
  // Une personne = UNE ligne, plusieurs étiquettes. La partition porte sur
  // « porte-t-il le rôle manager ? », pas sur « son rôle EST manager » : une
  // créatrice-manager appartient aux deux mondes, et c'est le sujet de l'étape.
  const managers = membres.filter((m) => m.roles.includes("manager"));
  const autres = membres.filter((m) => !m.roles.includes("manager"));
  // Combien d'administrateurs RÉELS reste-t-il ? Le superadmin n'en est pas un :
  // son accès ne vient pas du projet, et le décompter ferait taire l'avertissement
  // exactement quand il compte — au dernier admin du projet.
  const nbAdmins = membres.filter(
    (m) => m.roles.includes("admin") && !m.isSuperadmin,
  ).length;
  // Le socle qu'une rétrogradation repose. Compté sur le CATALOGUE, jamais écrit
  // en dur : un bloc marqué par défaut demain change ce nombre tout seul.
  const nbDefauts = catalogue.blocs.filter((b) => b.defaultForManager).length;

  return (
    <>
      <AjoutMembre nbDefauts={nbDefauts} />

      {managers.length === 0 && (
        <section className="card">
          <p className="jv-reglages-empty">
            Aucun manager sur ce projet. Ajoute quelqu&apos;un ci-dessus, ou
            choisis un membre ci-dessous et passe-le manager pour lui ouvrir des
            droits.
          </p>
        </section>
      )}

      {managers.map((m) => (
        <CarteManager key={m.membershipId} membre={m} catalogue={catalogue} />
      ))}

      <section className="card" aria-labelledby="equipe-autres-membres">
        <h2 id="equipe-autres-membres" className="cti">
          Autres membres
        </h2>
        {autres.length === 0 ? (
          <p className="jv-reglages-hint">Aucun autre membre.</p>
        ) : (
          <div className="lst jv-reglages-lines -mt-2.5">
            {autres.map((m) => (
              <LigneAutreMembre
                key={m.membershipId}
                membre={m}
                dernierAdmin={nbAdmins <= 1}
                nbDefauts={nbDefauts}
              />
            ))}
          </div>
        )}
      </section>
    </>
  );
}

/**
 * AJOUTER UN MEMBRE D'ÉQUIPE — un e-mail, un rôle, et c'est tout.
 *
 * Compte existant : il trouve le projet à sa prochaine page. Pas de compte : le
 * serveur le crée et rend un lien (48 h) pour choisir son mot de passe, que
 * l'écran AFFICHE et que le superadmin transmet lui-même. Rien ne part tout
 * seul — ni e-mail, ni notification (cf `team.addMember`).
 *
 * « Administrateur » passe par une confirmation qui dit ce que le rôle ouvre :
 * c'est le même pouvoir que « Passer administrateur », et il ne se relit plus
 * dans l'interface une fois posé (aucune case).
 */
function AjoutMembre({ nbDefauts }: { nbDefauts: number }) {
  const { project } = useProject();
  const ajouter = useProjectMutation(api.team.addMember);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"manager" | "admin">("manager");
  const [busy, setBusy] = useState(false);
  const [confirmAdmin, setConfirmAdmin] = useState(false);
  const [lien, setLien] = useState<{ email: string; token: string } | null>(null);
  const saisie = email.trim();

  async function go() {
    setBusy(true);
    try {
      const res = await ajouter({ email: saisie, role });
      setEmail("");
      setRole("manager");
      if (res.link !== null) {
        setLien({ email: res.email, token: res.link.token });
      } else {
        toast.success(
          `${res.email} est ${res.role === "admin" ? "administrateur" : "manager"} de ${project.name}`,
        );
      }
    } catch (e) {
      toast.error(convexErrorMessage(e, "Échec de l'ajout"));
    } finally {
      setBusy(false);
      setConfirmAdmin(false);
    }
  }

  return (
    <section className="card" aria-labelledby="equipe-ajout-membre">
        <h2 id="equipe-ajout-membre" className="cti">
          Ajouter un membre d&apos;équipe
        </h2>
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (saisie === "" || busy) return;
            if (role === "admin") setConfirmAdmin(true);
            else void go();
          }}
        >
          <div className="jv-reglages-field min-w-0 flex-1 basis-64">
            <Label htmlFor="ajout-membre-email">E-mail</Label>
            <Input
              id="ajout-membre-email"
              type="email"
              autoComplete="off"
              placeholder="prenom.nom@exemple.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className={CHAMP}
            />
          </div>
          <div role="radiogroup" aria-label="Rôle" className="jv-reglages-seg">
            {(["manager", "admin"] as const).map((r) => (
              <button
                key={r}
                type="button"
                role="radio"
                aria-checked={role === r}
                onClick={() => setRole(r)}
              >
                {r === "admin" ? "Administrateur" : "Manager"}
              </button>
            ))}
          </div>
          <button
            type="submit"
            className="jv-reglages-hb go h-10"
            disabled={busy || saisie === ""}
          >
            {busy && <Loader2Icon className="animate-spin" aria-hidden />}
            Ajouter
          </button>
        </form>
        <p className="jv-reglages-hint">
          {role === "manager"
            ? `Un manager démarre avec les ${nbDefauts} droits par défaut (aucun de la section Argent), sur tous les créateurs. `
            : "Un administrateur peut tout faire sur ce projet. "}
          S&apos;il a déjà un compte, il trouve le projet à sa prochaine
          connexion. Sinon, un compte est créé et tu reçois un lien pour qu&apos;il
          choisisse son mot de passe — rien ne lui est envoyé automatiquement.
        </p>

      <AlertDialog open={confirmAdmin} onOpenChange={setConfirmAdmin}>
        <AlertDialogContent className={ALERTE}>
          <AlertDialogHeader className={ALERTE_TETE}>
            <AlertDialogTitle className={ALERTE_TITRE}>
              Ajouter {saisie} comme administrateur ?
            </AlertDialogTitle>
            <AlertDialogDescription className={ALERTE_DESC}>
              Il pourra <strong>tout</strong>{" "}faire sur {project.name}{" "}—
              paiements, barèmes, revenus, réglages, suppressions. Aucune case
              ne le limite : un administrateur passe avant l&apos;endroit où les
              droits se lisent.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className={ALERTE_PIED}>
            <AlertDialogCancel className={BTN}>Annuler</AlertDialogCancel>
            <Button className={BTN} disabled={busy} onClick={() => void go()}>
              {busy && <Loader2Icon className="size-3.5 animate-spin" />}
              Ajouter comme administrateur
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={lien !== null} onOpenChange={(o) => !o && setLien(null)}>
        <DialogContent className="jv gap-[18px] rounded-[28px] p-[26px] text-[15px] sm:max-w-[30rem] [&>[data-slot=dialog-close]]:top-[18px] [&>[data-slot=dialog-close]]:right-[18px]">
          <DialogHeader>
            <DialogTitle className={`pr-10 ${ALERTE_TITRE}`}>
              Compte créé pour {lien?.email}
            </DialogTitle>
            <DialogDescription className={ALERTE_DESC}>
              Il fait partie de l&apos;équipe de {project.name}. Envoie-lui ce lien
              pour qu&apos;il choisisse son mot de passe : il est valable 48 h et ne
              sert qu&apos;une fois. Rien ne lui a été envoyé. Passé ce délai, il
              pourra utiliser « Mot de passe oublié ? » sur la page de connexion.
            </DialogDescription>
          </DialogHeader>
          {lien && (
            <CopyableLink
              token={lien.token}
              // i18n-exempt: segment de route, pas du texte
              segment="reset-password"
              ariaLabel="Lien pour choisir son mot de passe"
            />
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}

/** Les rôles de portail, tels que `listMembers` les rend. */
const ROLES_DE_PORTAIL = ["creator", "talent", "clipper"];

/**
 * PASSER UN MANAGER ADMINISTRATEUR — le geste qui n'existait qu'en ligne de
 * commande.
 *
 * ⚠️ IL FAUT RECOPIER L'E-MAIL. Ce n'est pas de la cérémonie : « admin » passe
 * AVANT l'endroit où les droits se lisent, donc aucune case cochée ne le borne
 * plus, et le geste ne se relit nulle part dans l'interface — la carte de droits
 * disparaît. C'est la même exigence que `convex-prod.sh`, qui fait recopier le
 * nom du déploiement avant de toucher la production, et c'est ce qui distingue
 * une décision d'un clic distrait.
 */
function PromotionAdmin({ membre }: { membre: Membre }) {
  const echanger = useProjectMutation(api.team.setTeamRole);
  const [ouvert, setOuvert] = useState(false);
  const [saisie, setSaisie] = useState("");
  const [busy, setBusy] = useState(false);
  // Un espace créateur INTERDIT la promotion — la règle vit dans
  // `roleSetProblem`, côté serveur. On ne propose donc pas la porte, et on dit
  // pourquoi : un bouton qui lève au clic ne renseigne personne.
  const portail = membre.roles.find((r) => ROLES_DE_PORTAIL.includes(r));

  if (portail !== undefined) {
    return (
      <p className="max-w-sm text-[13px] leading-normal text-[var(--jv-tx3)]">
        Non promouvable : le cumul administrateur + espace créateur n&apos;est
        pas ouvert. Un administrateur franchit toutes les gardes, y compris
        celles qui décident de sa propre paie.
      </p>
    );
  }

  async function go() {
    setBusy(true);
    try {
      await echanger({ membershipId: membre.membershipId, role: "admin" });
      toast.success(`${membre.email} est administrateur de ce projet`);
      setOuvert(false);
      setSaisie("");
    } catch (e) {
      toast.error(convexErrorMessage(e, "Échec de la promotion"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className="sp jv-reglages-i"
        onClick={() => setOuvert(true)}
      >
        <ArrowUpIcon aria-hidden />
        Passer administrateur
      </button>
      <AlertDialog
        open={ouvert}
        onOpenChange={(o) => {
          setOuvert(o);
          if (!o) setSaisie("");
        }}
      >
        <AlertDialogContent className={ALERTE}>
          <AlertDialogHeader className={ALERTE_TETE}>
            <AlertDialogTitle className={ALERTE_TITRE}>
              Passer {membre.email} administrateur ?
            </AlertDialogTitle>
            <AlertDialogDescription className={ALERTE_DESC}>
              Ses cases disparaissent : un administrateur n&apos;en a pas. Il
              pourra <strong>tout</strong>{" "}faire sur ce projet — paiements,
              barèmes, revenus, réglages, suppressions. Ses droits actuels
              restent stockés et lui reviennent tels quels s&apos;il est
              rétrogradé plus tard.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="jv-reglages-field">
            <Label htmlFor="confirm-promo">
              Recopie son e-mail pour confirmer
            </Label>
            <Input
              id="confirm-promo"
              value={saisie}
              autoComplete="off"
              placeholder={membre.email}
              onChange={(e) => setSaisie(e.target.value)}
              className={CHAMP}
            />
          </div>
          <AlertDialogFooter className={ALERTE_PIED}>
            <AlertDialogCancel className={BTN}>Annuler</AlertDialogCancel>
            <Button
              className={BTN}
              disabled={busy || saisie.trim() !== membre.email}
              onClick={() => void go()}
            >
              {busy && <Loader2Icon className="size-3.5 animate-spin" />}
              Promouvoir
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/**
 * RÉTROGRADER UN ADMINISTRATEUR EN MANAGER.
 *
 * Le geste retire du pouvoir : pas de recopie d'e-mail ici, une confirmation
 * suffit. Elle DOIT dire deux choses qu'on ne devine pas depuis la ligne : avec
 * quels droits il repart, et s'il reste un administrateur sur le projet après
 * coup.
 */
function Retrogradation({
  membre,
  dernierAdmin,
  nbDefauts,
}: {
  membre: Membre;
  dernierAdmin: boolean;
  nbDefauts: number;
}) {
  const echanger = useProjectMutation(api.team.setTeamRole);
  const [ouvert, setOuvert] = useState(false);
  const [busy, setBusy] = useState(false);
  // Ce qu'il retrouvera : ses droits stockés s'il en a (la promotion ne les a
  // pas effacés), le socle par défaut sinon. Même règle que le serveur.
  const reprend = membre.effective.length > 0 ? membre.effective.length : nbDefauts;

  async function go() {
    setBusy(true);
    try {
      await echanger({ membershipId: membre.membershipId, role: "manager" });
      toast.success(`${membre.email} est maintenant manager`);
      setOuvert(false);
    } catch (e) {
      toast.error(convexErrorMessage(e, "Échec de la rétrogradation"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className="sp jv-reglages-i"
        onClick={() => setOuvert(true)}
      >
        <ArrowDownIcon aria-hidden />
        Rétrograder en manager
      </button>
      <AlertDialog open={ouvert} onOpenChange={setOuvert}>
        <AlertDialogContent className={ALERTE}>
          <AlertDialogHeader className={ALERTE_TETE}>
            <AlertDialogTitle className={ALERTE_TITRE}>
              Rétrograder {membre.email} en manager ?
            </AlertDialogTitle>
            <AlertDialogDescription className={ALERTE_DESC}>
              Il perd l&apos;accès à tout ce qui n&apos;est pas coché pour lui.
              Il repart avec{" "}
              <strong>
                {reprend} droit{reprend > 1 ? "s" : ""}
              </strong>
              {membre.effective.length > 0
                ? " — ceux qu'il avait avant sa promotion, restés stockés."
                : " — le socle par défaut, aucun droit de la section Argent."}{" "}
              Le changement prend effet à la prochaine page chargée, sans
              reconnexion.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {dernierAdmin && (
            <div className="jv-reglages-note">
              <AlertTriangleIcon aria-hidden />
              <div>
                C&apos;est le <strong>dernier administrateur</strong> de ce
                projet. Après ce geste, seul le superadmin pourra encore tout y
                faire.
              </div>
            </div>
          )}
          <AlertDialogFooter className={ALERTE_PIED}>
            <AlertDialogCancel className={BTN}>Annuler</AlertDialogCancel>
            <AlertDialogAction className={BTN} disabled={busy} onClick={() => void go()}>
              {busy && <Loader2Icon className="size-3.5 animate-spin" />}
              Rétrograder
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** A-t-il un espace créateur sur ce projet ? */
function aUnEspace(membre: Membre): boolean {
  return membre.roles.some((r) => ROLES_DE_PORTAIL.includes(r));
}

/**
 * Le geste de retrait le concerne-t-il ? (cf `RetraitDuProjet`) Qui n'a qu'un
 * espace créateur s'archive depuis Créateurs ; manager + espace se retire de
 * l'ÉQUIPE seule (décision du 11/12), son espace reste.
 */
function peutPartir(membre: Membre): boolean {
  return !membre.isSuperadmin && (!aUnEspace(membre) || membre.roles.includes("manager"));
}

/**
 * Pourquoi ce membre ne se retire pas, quand l'écran le sait d'avance — `null`
 * sinon. Reflet d'AFFICHAGE de `memberRemovalProblem` (convex/roles.ts) : le
 * serveur reste juge, ceci évite seulement un bouton qui lève au clic.
 */
function retraitBloque(membre: Membre, dernierAdmin: boolean): string | null {
  if (membre.roles.includes("admin") && dernierAdmin) {
    return "C'est le dernier administrateur de ce projet : après lui, seul le superadmin pourrait encore tout y faire. Nomme d'abord un autre administrateur.";
  }
  const paye = [...currentCpmEntries(membre.managerCpms).values()].some((e) => e.cpm > 0);
  if (membre.roles.includes("manager") && paye) {
    return "Il est encore payé au CPM sur ce projet, et son relevé ne se lit que tant qu'il en est membre. Arrête d'abord ses taux (et règle ce qui reste dû), puis retire-le.";
  }
  return null;
}

/**
 * RETIRER DU PROJET — sa ligne sur CE projet, et rien d'autre.
 *
 * ⚠️ IL FAUT RECOPIER L'E-MAIL, comme pour la promotion. Le geste ferme tout son
 * accès d'un coup, et AUCUN écran ne sait faire revenir un membre d'équipe : il
 * n'existe que le provisionnement en ligne de commande. Ce qui rend le geste
 * délibéré, c'est la saisie, pas la couleur du bouton.
 *
 * Proposé seulement à qui peut partir : ni à un superadmin (son accès ne vient
 * pas du projet), ni à qui n'a qu'un espace créateur (on archive sa fiche, depuis
 * l'écran Créateurs). Manager + espace créateur : le geste devient « Retirer le
 * rôle manager » — il quitte l'équipe, son espace reste (11/12). Les refus connus d'avance — dernier administrateur,
 * manager encore payé au CPM — sont DITS dans la fenêtre, à la place du champ.
 */
function RetraitDuProjet({
  membre,
  bloque,
}: {
  membre: Membre;
  bloque: string | null;
}) {
  const { project } = useProject();
  const retirer = useProjectMutation(api.team.removeMember);
  // Manager + espace créateur : on lui retire le rôle manager, pas le projet.
  const espace = aUnEspace(membre);
  const geste = espace ? "Retirer le rôle manager" : "Retirer du projet";
  const [ouvert, setOuvert] = useState(false);
  const [saisie, setSaisie] = useState("");
  const [busy, setBusy] = useState(false);

  async function go() {
    setBusy(true);
    try {
      await retirer({ membershipId: membre.membershipId });
      toast.success(
        espace
          ? `${membre.email} n'est plus manager de ${project.name} ; son espace créateur reste`
          : `${membre.email} n'est plus membre de ${project.name}`,
      );
      setOuvert(false);
      setSaisie("");
    } catch (e) {
      toast.error(convexErrorMessage(e, espace ? "Échec du retrait du rôle manager" : "Échec du retrait du projet"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className="sp jv-reglages-i neg"
        // Le libellé visible, ET la personne : une page en porte un par membre.
        aria-label={`${geste} : ${membre.email}`}
        onClick={() => setOuvert(true)}
      >
        <UserXIcon aria-hidden />
        {geste}
      </button>
      <AlertDialog
        open={ouvert}
        onOpenChange={(o) => {
          setOuvert(o);
          if (!o) setSaisie("");
        }}
      >
        <AlertDialogContent className={ALERTE}>
          <AlertDialogHeader className={ALERTE_TETE}>
            <AlertDialogTitle className={ALERTE_TITRE}>
              {espace
                ? `Retirer le rôle manager de ${membre.email} ?`
                : `Retirer ${membre.email} de ${project.name} ?`}
            </AlertDialogTitle>
            {espace ? (
              <AlertDialogDescription className={ALERTE_DESC}>
                Il quitte l&apos;équipe de {project.name} : rôle manager, droits
                cochés, périmètre. <strong>Son espace créateur reste</strong>,
                avec sa fiche, ses publications et sa paie. Le retrait est
                inscrit au journal des droits.
              </AlertDialogDescription>
            ) : (
            <AlertDialogDescription className={ALERTE_DESC}>
              Sa ligne sur ce projet disparaît : rôle, droits cochés, périmètre.
              Il perd l&apos;accès à {project.name} dès la prochaine page
              chargée ; ses accès aux <strong>autres projets</strong>{" "}ne
              changent pas. Le retrait est inscrit au journal des droits. Aucun
              écran ne sait encore faire revenir un membre d&apos;équipe.
            </AlertDialogDescription>
            )}
          </AlertDialogHeader>
          {bloque !== null ? (
            <div className="jv-reglages-note">
              <AlertTriangleIcon aria-hidden />
              <div>{bloque}</div>
            </div>
          ) : (
            <div className="jv-reglages-field">
              <Label htmlFor={`confirm-retrait-${membre.membershipId}`}>
                Recopie son e-mail pour confirmer
              </Label>
              <Input
                id={`confirm-retrait-${membre.membershipId}`}
                value={saisie}
                autoComplete="off"
                placeholder={membre.email}
                onChange={(e) => setSaisie(e.target.value)}
                className={CHAMP}
              />
            </div>
          )}
          <AlertDialogFooter className={ALERTE_PIED}>
            <AlertDialogCancel className={BTN}>
              {bloque !== null ? "Fermer" : "Annuler"}
            </AlertDialogCancel>
            {bloque === null && (
              <Button
                className={BTN}
                variant="destructive"
                disabled={busy || saisie.trim() !== membre.email}
                onClick={() => void go()}
              >
                {busy && <Loader2Icon className="size-3.5 animate-spin" />}
                {geste}
              </Button>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** Un membre sans le rôle manager : ses rôles, et le geste qui le concerne. */
function LigneAutreMembre({
  membre,
  dernierAdmin,
  nbDefauts,
}: {
  membre: Membre;
  dernierAdmin: boolean;
  nbDefauts: number;
}) {
  const ajouter = useProjectMutation(api.team.addRole);
  const [busy, setBusy] = useState(false);
  // Un ADMIN a tout par construction (la cascade l'autorise avant de lire une
  // permission). Lui ajouter des cases ne le limiterait pas, ça le prétendrait :
  // le serveur refuse ce cumul, on ne propose donc pas le geste. En revanche il
  // se RÉTROGRADE, et c'est le seul chemin qui existe pour ça.
  const estAdmin = membre.roles.includes("admin");

  async function go() {
    setBusy(true);
    try {
      await ajouter({ membershipId: membre.membershipId, role: "manager" });
      toast.success(`${membre.email} a maintenant le rôle manager`);
    } catch (e) {
      toast.error(convexErrorMessage(e, "Échec de l'ajout du rôle manager"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="tx jv-reglages-mb">
      <span className="jv-reglages-ic n jv-reglages-ini" aria-hidden>
        {initiale(membre.email)}
      </span>
      <div className="txm">
        <span className="n">{membre.email}</span>
        <EtiquettesDeRole membre={membre} />
      </div>
      <div className="ca flex-wrap justify-end">
        {membre.isSuperadmin ? (
          <span className="tg v">tous les droits</span>
        ) : estAdmin ? (
          <Retrogradation
            membre={membre}
            dernierAdmin={dernierAdmin}
            nbDefauts={nbDefauts}
          />
        ) : (
          <button
            type="button"
            className="sp jv-reglages-i"
            onClick={go}
            disabled={busy}
          >
            {busy && <Loader2Icon className="animate-spin" aria-hidden />}
            Ajouter le rôle manager
          </button>
        )}
        {peutPartir(membre) && (
          <RetraitDuProjet
            membre={membre}
            bloque={retraitBloque(membre, dernierAdmin)}
          />
        )}
      </div>
    </div>
  );
}

/**
 * LES RÔLES D'UNE PERSONNE, tous affichés. Une créatrice-manager en porte deux,
 * et n'en montrer qu'un rendrait l'écran faux là où il sert précisément à savoir
 * qui peut quoi.
 */
function EtiquettesDeRole({ membre }: { membre: Membre }) {
  if (membre.isSuperadmin) {
    return (
      <span className="text-[13.5px] text-[var(--jv-tx3)]">
        Superadmin — accès à tout, sur tous les projets
      </span>
    );
  }
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {membre.roles.length === 0 ? (
        <span className="text-[13.5px] text-[var(--jv-tx3)]">Aucun rôle</span>
      ) : (
        membre.roles.map((r) => (
          <span key={r} className="tg jv-reglages-tg0 jv-reglages-tgs">
            {ROLE_LABELS[r] ?? r}
          </span>
        ))
      )}
    </span>
  );
}

/** La carte d'un manager : ses 21 cases, groupées par section. */
function CarteManager({
  membre,
  catalogue,
}: {
  membre: Membre;
  catalogue: Catalogue;
}) {
  const enregistrer = useProjectMutation(api.team.setMemberPermissions);
  const [choix, setChoix] = useState<Bloc["id"][]>(membre.effective);
  const [busy, setBusy] = useState(false);
  // Confirmation AVANT d'accorder un bloc de la section Argent, et avant de tout
  // retirer. Ce sont les deux gestes qu'on ne veut pas faire par inadvertance.
  const [aConfirmer, setAConfirmer] = useState<Bloc | null>(null);
  const [videConfirm, setVideConfirm] = useState(false);

  const parSection = useMemo(() => {
    const m = new Map<string, Bloc[]>();
    for (const s of catalogue.sections) m.set(s, []);
    for (const b of catalogue.blocs) m.get(b.section)?.push(b);
    return [...m.entries()].filter(([, v]) => v.length > 0);
  }, [catalogue]);

  const modifie =
    choix.length !== membre.effective.length ||
    choix.some((c) => !membre.effective.includes(c));

  function bascule(b: Bloc, coche: boolean) {
    if (!coche) {
      setChoix((c) => c.filter((x) => x !== b.id));
      return;
    }
    // Argent : on demande confirmation AVANT de cocher, pas au moment
    // d'enregistrer — c'est le geste lui-même qu'on veut rendre délibéré.
    if (b.section === "Argent") {
      setAConfirmer(b);
      return;
    }
    setChoix((c) => [...c, b.id]);
  }

  async function go(cible = choix) {
    setBusy(true);
    try {
      await enregistrer({ membershipId: membre.membershipId, permissions: cible });
      setChoix(cible);
      toast.success(`Droits de ${membre.email} mis à jour`);
    } catch (e) {
      toast.error(convexErrorMessage(e, "Échec de la mise à jour des droits"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card">
        <div className="ch items-start">
          <span className="jv-reglages-ic n jv-reglages-ini" aria-hidden>
            {initiale(membre.email)}
          </span>
          <div className="txm basis-60">
            <span className="n text-[17px] font-semibold tracking-[-0.01em]">
              {membre.email}
            </span>
            <span className="s flex-wrap whitespace-normal">
              <EtiquettesDeRole membre={membre} />
              <span>
                {choix.length} droit{choix.length > 1 ? "s" : ""} sur{" "}
                {catalogue.blocs.length}
              </span>
            </span>
          </div>
          <div className="ca jv-reglages-caw flex-wrap justify-end">
            <PromotionAdmin membre={membre} />
            {peutPartir(membre) && (
              <RetraitDuProjet membre={membre} bloque={retraitBloque(membre, false)} />
            )}
            {choix.length > 0 && (
              <button
                type="button"
                className="sp jv-reglages-i"
                onClick={() => setVideConfirm(true)}
                disabled={busy}
              >
                Tout retirer
              </button>
            )}
            <button
              type="button"
              className="sp go jv-reglages-i"
              onClick={() => go()}
              disabled={busy || !modifie}
            >
              {busy && <Loader2Icon className="animate-spin" aria-hidden />}
              Enregistrer
            </button>
          </div>
        </div>

        {membre.ignored.length > 0 && (
          <div className="jv-reglages-note">
            <AlertTriangleIcon aria-hidden />
            <div>
              <strong>
                {membre.ignored.length} valeur
                {membre.ignored.length > 1 ? "s" : ""} stockée
                {membre.ignored.length > 1 ? "s" : ""}{" "}
                n&apos;ouvre
                {membre.ignored.length > 1 ? "nt" : ""} rien.
              </strong>{" "}
              Un bloc renommé, retiré du catalogue, ou une faute de frappe :{" "}
              {membre.ignored.map((i) => `« ${i} »`).join(", ")}. Ces valeurs sont
              ignorées à chaque requête — enregistrer les effacera.
            </div>
          </div>
        )}

        {/* La matrice : une section du catalogue = un groupe de lignes. */}
        <div className="tw">
          <table className="tb jv-reglages-mx">
            {parSection.map(([section, blocs]) => (
              <tbody key={section}>
                <tr className="jv-reglages-mxs">
                  <th colSpan={3} scope="colgroup">
                    <span className="jv-reglages-cap">
                      {section === "Argent" && (
                        <CoinsIcon className="text-[var(--jv-warn)]" aria-hidden />
                      )}
                      {section}
                    </span>
                  </th>
                </tr>
                {blocs.map((b) => (
                  <CaseBloc
                    key={b.id}
                    bloc={b}
                    membershipId={membre.membershipId}
                    coche={choix.includes(b.id)}
                    onChange={(v) => bascule(b, v)}
                  />
                ))}
              </tbody>
            ))}
          </table>
        </div>

        <PerimetreCreatrices membre={membre} />

        <RemunerationCpm membre={membre} />

      <AlertDialog
        open={aConfirmer !== null}
        onOpenChange={(o) => !o && setAConfirmer(null)}
      >
        <AlertDialogContent className={ALERTE}>
          <AlertDialogHeader className={ALERTE_TETE}>
            <AlertDialogTitle className={ALERTE_TITRE}>
              Accorder « {aConfirmer?.label} » ?
            </AlertDialogTitle>
            <AlertDialogDescription className={ALERTE_DESC}>
              C&apos;est un droit de la section Argent. {aConfirmer?.description}{" "}
              {membre.email} y aura accès dès la prochaine page chargée, sans
              avoir à se reconnecter.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className={ALERTE_PIED}>
            <AlertDialogCancel className={BTN}>Annuler</AlertDialogCancel>
            <AlertDialogAction
              className={BTN}
              onClick={() => {
                if (aConfirmer) setChoix((c) => [...c, aConfirmer.id]);
                setAConfirmer(null);
              }}
            >
              Accorder
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={videConfirm} onOpenChange={setVideConfirm}>
        <AlertDialogContent className={ALERTE}>
          <AlertDialogHeader className={ALERTE_TETE}>
            <AlertDialogTitle className={ALERTE_TITRE}>
              Retirer tous les droits ?
            </AlertDialogTitle>
            <AlertDialogDescription className={ALERTE_DESC}>
              {membre.email} restera manager mais ne pourra plus RIEN faire sur ce
              projet — ni consulter, ni modifier. Le geste est enregistré
              immédiatement.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className={ALERTE_PIED}>
            <AlertDialogCancel className={BTN}>Annuler</AlertDialogCancel>
            <AlertDialogAction
              className={BTN}
              onClick={() => {
                setVideConfirm(false);
                void go([]);
              }}
            >
              Tout retirer
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

/**
 * SUR QUI — les créatrices sur lesquelles ce manager exerce ses droits.
 *
 * Deux états, et la différence est tout le sujet : « Toutes » (rien d'écrit,
 * l'état de départ de chaque manager) et « Seulement celles-ci » (une liste,
 * MÊME VIDE). Une liste vide ne revient pas à « toutes » : elle ferme tout le
 * nominatif, d'où l'avertissement.
 *
 * Enregistré À PART des droits : ce sont deux mutations, deux lignes de journal,
 * et cocher une créatrice ne doit pas renvoyer au serveur les blocs en cours de
 * modification (ni l'inverse).
 */
function PerimetreCreatrices({ membre }: { membre: Membre }) {
  const candidates = useProjectQuery(api.team.listScopeCandidates, {});
  const enregistrer = useProjectMutation(api.team.setMemberCreatorScope);
  const stocke = membre.creatorScope;
  const [toutes, setToutes] = useState(stocke === null);
  const [choix, setChoix] = useState<Id<"creators">[]>(stocke ?? []);
  const [recherche, setRecherche] = useState("");
  const [busy, setBusy] = useState(false);

  // Ids cochés dont la fiche n'existe plus (créatrice supprimée depuis) : ils
  // ne s'affichent pas, ne comptent pas, et partent au prochain enregistrement.
  const supprimees =
    candidates === undefined
      ? []
      : choix.filter((id) => !candidates.some((c) => c._id === id));
  const choixValides = choix.filter((id) => !supprimees.includes(id));
  const modifie =
    toutes !== (stocke === null) ||
    (!toutes &&
      (supprimees.length > 0 ||
        choix.length !== (stocke ?? []).length ||
        choix.some((c) => !(stocke ?? []).includes(c))));

  const visibles = useMemo(() => {
    const q = recherche.trim().toLowerCase();
    return (candidates ?? []).filter(
      (c) => q === "" || c.name.toLowerCase().includes(q),
    );
  }, [candidates, recherche]);

  async function go() {
    setBusy(true);
    try {
      const res = await enregistrer({
        membershipId: membre.membershipId,
        creatorScope: toutes ? null : choixValides,
      });
      setChoix(choixValides);
      toast.success(
        `Créateurs de ${membre.email} mises à jour` +
          (res.retirees > 0 || supprimees.length > 0
            ? ` — fiche supprimée retirée de sa liste`
            : ""),
      );
    } catch (e) {
      toast.error(convexErrorMessage(e, "Échec de la mise à jour des créateurs"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="jv-reglages-sec" aria-label="Créateurs gérés">
      <div className="jv-reglages-sech">
        <span className="jv-reglages-secti">Créateurs</span>
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="jv-reglages-seg">
            <button
              type="button"
              aria-pressed={toutes}
              onClick={() => setToutes(true)}
              disabled={busy}
            >
              Tous
            </button>
            <button
              type="button"
              aria-pressed={!toutes}
              onClick={() => setToutes(false)}
              disabled={busy}
            >
              Seulement ceux-ci
            </button>
          </div>
          <button
            type="button"
            className="sp go jv-reglages-i"
            onClick={go}
            disabled={busy || !modifie}
          >
            {busy && <Loader2Icon className="animate-spin" aria-hidden />}
            Enregistrer les créateurs
          </button>
        </div>
      </div>

      {toutes ? (
        <p className="jv-reglages-hint">
          Ce manager exerce ses droits sur tous les créateurs du projet, y
          compris ceux qui arriveront.
        </p>
      ) : (
        <>
          <p className="jv-reglages-hint">
            Hors de cette liste, un créateur est invisible pour lui (fiche,
            comptes, assignments, validation, rushes) et le serveur refuse tout
            geste sur ce créateur. Le Dashboard et le Tracker restent à l&apos;échelle du
            projet. Un créateur qu&apos;il invite lui-même s&apos;ajoute ici.
          </p>
          {supprimees.length > 0 && (
            <div className="jv-reglages-note">
              <AlertTriangleIcon aria-hidden />
              <div>
                <strong>
                  {supprimees.length === 1
                    ? "1 créateur de sa liste a été supprimé"
                    : `${supprimees.length} créateurs de sa liste ont été supprimés`}
                </strong>{" "}
                (sa fiche n&apos;existe plus, il ne peut donc pas s&apos;afficher ici).
                Il sera retiré de sa liste au prochain enregistrement.
              </div>
            </div>
          )}
          {choixValides.length === 0 && (
            <div className="jv-reglages-note">
              <AlertTriangleIcon aria-hidden />
              <div>
                <strong>Aucun créateur coché.</strong> Ce n&apos;est pas « tous » :
                il ne verra aucune fiche, aucun compte, aucun assignment.
              </div>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <label className="jv-reglages-srch">
              <SearchIcon aria-hidden />
              <input
                value={recherche}
                onChange={(e) => setRecherche(e.target.value)}
                placeholder="Rechercher un créateur"
                aria-label="Rechercher un créateur"
              />
            </label>
            <span className="jv-reglages-hint">
              {choixValides.length} cochée{choixValides.length > 1 ? "s" : ""}
            </span>
          </div>
          {candidates === undefined ? (
            <Skeleton className="h-24 w-full rounded-[18px]" />
          ) : (
            <div className="jv-reglages-sub grid max-h-72 gap-0.5 overflow-y-auto p-1.5 sm:grid-cols-2">
              {visibles.map((c) => {
                const id = `perimetre-${membre.membershipId}-${c._id}`;
                const coche = choix.includes(c._id);
                return (
                  <label
                    key={c._id}
                    htmlFor={id}
                    className="jv-reglages-chk items-center py-2"
                  >
                    <Checkbox
                      id={id}
                      checked={coche}
                      onCheckedChange={(v) =>
                        setChoix((prev) =>
                          v === true
                            ? [...prev, c._id]
                            : prev.filter((x) => x !== c._id),
                        )
                      }
                    />
                    <span className="n min-w-0 flex-1">{c.name}</span>
                    {(c.status === "paused" || c.status === "churned") && (
                      <span className="tg jv-reglages-tg0 jv-reglages-tgs">
                        {c.status === "paused" ? "en pause" : "parti"}
                      </span>
                    )}
                  </label>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}

const CPM_PROBLEME: Record<ManagerCpmProblem, string> = {
  not_a_number: "Un CPM se saisit en chiffres",
  not_positive: "Un CPM doit être supérieur à zéro",
  too_high: `Un CPM ne dépasse pas ${MANAGER_CPM_MAX} pour 1 000 vues`,
};

/** Une ligne de saisie : taux (texte) et date d'effet ("YYYY-MM-DD", "" = depuis toujours). */
type Saisie = { cpm: string; jour: string };

/** Saisie d'un CPM → nombre, virgule acceptée. `null` = champ vide. */
function lireCpm(saisie: string): number | null {
  const t = saisie.trim().replace(",", ".");
  if (t === "") return null;
  return Number(t);
}

/**
 * COMBIEN — la rémunération du manager au CPM, un taux par créatrice
 * (convex/managerCpm.ts).
 *
 * La liste proposée = son périmètre (toutes les créatrices s'il n'est pas
 * restreint), plus celles qui ont déjà un taux : un CPM posé ne disparaît pas de
 * l'écran parce que le périmètre a bougé. Champ vide = elle ne lui rapporte rien.
 *
 * Enregistré À PART des droits et du périmètre, comme eux entre eux : trois
 * mutations, trois sujets, trois lignes de journal.
 */
function RemunerationCpm({ membre }: { membre: Membre }) {
  const { project } = useProject();
  const candidates = useProjectQuery(api.team.listScopeCandidates, {});
  const enregistrer = useProjectMutation(api.team.setManagerCpms);
  const [voirReleve, setVoirReleve] = useState(false);
  const releve = useProjectQuery(
    api.managerPay.getManagerPay,
    voirReleve ? { membershipId: membre.membershipId } : "skip",
  );
  // Figé au montage : « aujourd'hui » à Paris, borne haute des dates d'effet.
  const [aujourdhui] = useState(() => parisDayOf(Date.now()));
  // L'HISTORIQUE est stocké ; on édite l'entrée EN VIGUEUR : son taux et sa date
  // d'effet. Une créatrice arrêtée (entrée à 0) a un taux vide mais reste listée :
  // ses vidéos déjà publiées lui rapportent encore.
  const enVigueur = useMemo(
    () => currentCpmEntries(membre.managerCpms),
    [membre.managerCpms],
  );
  const stocke = useMemo(
    () =>
      new Map<string, Saisie>(
        [...enVigueur.values()].map((e) => [
          e.creatorId,
          {
            cpm: e.cpm > 0 ? String(e.cpm).replace(".", ",") : "",
            // "" = depuis toujours (premier taux sans date).
            jour: e.from !== undefined ? parisDayOf(e.from) : "",
          },
        ]),
      ),
    [enVigueur],
  );
  const [saisies, setSaisies] = useState<Map<string, Saisie>>(stocke);
  const [pourToutes, setPourToutes] = useState("");
  const [jourPourToutes, setJourPourToutes] = useState(aujourdhui);
  const [recherche, setRecherche] = useState("");
  const [busy, setBusy] = useState(false);

  const devise = project.payCurrency ? project.payCurrency.toUpperCase() : "";
  const perimetre = useMemo(
    () => (membre.creatorScope === null ? null : new Set<string>(membre.creatorScope)),
    [membre.creatorScope],
  );

  const listees = useMemo(() => {
    const q = recherche.trim().toLowerCase();
    return (candidates ?? []).filter(
      (c) =>
        (perimetre === null || perimetre.has(c._id) || enVigueur.has(c._id)) &&
        (q === "" || c.name.toLowerCase().includes(q)),
    );
  }, [candidates, perimetre, enVigueur, recherche]);

  const erreurs = [...saisies.entries()].flatMap(([id, s]) => {
    const n = lireCpm(s.cpm);
    if (n === null) return [];
    const p = managerCpmProblem(n);
    return p === null ? [] : [{ id, p }];
  });
  // Comparé en NOMBRES au centime : « 0.2 » saisi et « 0,2 » relu sont le même taux.
  const norme = (val: string | undefined) => {
    const n = lireCpm(val ?? "");
    return n === null ? null : Math.round(n * 100) / 100;
  };
  const vide: Saisie = { cpm: "", jour: "" };
  const modifie = [...new Set([...saisies.keys(), ...stocke.keys()])].some((id) => {
    const a = saisies.get(id) ?? vide;
    const b = stocke.get(id) ?? vide;
    return norme(a.cpm) !== norme(b.cpm) || (norme(a.cpm) !== null && a.jour !== b.jour);
  });
  const nbTaux = [...saisies.values()].filter((v) => lireCpm(v.cpm) !== null).length;

  /** Nouveau taux tapé : s'il change, il vaut à partir d'AUJOURD'HUI par défaut. */
  function changerTaux(id: string, cpm: string) {
    setSaisies((prev) => {
      const next = new Map(prev);
      const cur = prev.get(id) ?? vide;
      const avant = stocke.get(id) ?? vide;
      const change = norme(cpm) !== norme(avant.cpm);
      const jour = change && cur.jour === avant.jour ? aujourdhui : cur.jour;
      next.set(id, { cpm, jour });
      return next;
    });
  }

  function changerJour(id: string, jour: string) {
    setSaisies((prev) => new Map(prev).set(id, { ...(prev.get(id) ?? vide), jour }));
  }

  /**
   * « Appliquer » : le taux (s'il est saisi) ET la date d'effet à toutes les
   * créatrices listées. Taux vide = on ne change que la date des taux déjà posés
   * (« en fait, ces taux valent depuis hier »).
   */
  function appliquerPartout() {
    const n = lireCpm(pourToutes);
    if (n !== null) {
      const p = managerCpmProblem(n);
      if (p !== null) {
        toast.error(CPM_PROBLEME[p]);
        return;
      }
    }
    setSaisies((prev) => {
      const next = new Map(prev);
      for (const c of listees) {
        const cur = prev.get(c._id) ?? vide;
        const cpm = n !== null ? pourToutes.trim() : cur.cpm;
        if (lireCpm(cpm) === null) continue;
        next.set(c._id, { cpm, jour: jourPourToutes });
      }
      return next;
    });
  }

  async function go() {
    setBusy(true);
    try {
      const entries = [...saisies.entries()].flatMap(([creatorId, s]) => {
        const cpm = lireCpm(s.cpm);
        return cpm === null
          ? []
          : [{ creatorId: creatorId as Id<"creators">, cpm, fromDay: s.jour === "" ? null : s.jour }];
      });
      await enregistrer({ membershipId: membre.membershipId, entries });
      toast.success(`Rémunération de ${membre.email} mise à jour`);
    } catch (e) {
      toast.error(convexErrorMessage(e, "Échec de la mise à jour de la rémunération"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="jv-reglages-sec" aria-label="Rémunération au CPM">
      <div className="jv-reglages-sech">
        <span className="jv-reglages-secti inline-flex items-center gap-2">
          <CoinsIcon className="size-4 text-[var(--jv-tx3)]" aria-hidden />
          Rémunération au CPM
        </span>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            className="sp jv-reglages-i"
            onClick={() => setVoirReleve((v) => !v)}
          >
            {voirReleve ? "Masquer le relevé" : "Voir son relevé"}
          </button>
          <button
            type="button"
            className="sp go jv-reglages-i"
            onClick={go}
            disabled={busy || !modifie || erreurs.length > 0}
          >
            {busy && <Loader2Icon className="animate-spin" aria-hidden />}
            Enregistrer la rémunération
          </button>
        </div>
      </div>
      <p className="jv-reglages-hint">
        Pour chaque créateur : ce que le manager touche pour 1 000 vues rémunérées
        de ses vidéos assignées{devise ? ` (en ${devise})` : ""}, et{" "}
        <strong>à partir de quelle date</strong> (vidéos publiées à partir de ce
        jour, minuit heure de Paris). Taux vide = il ne lui rapporte rien. Un
        nouveau taux prend la date du jour par défaut ; les vidéos publiées avant
        gardent leur ancien taux. Changer seulement la date corrige le taux en
        cours. Date vide = depuis toujours (premier taux seulement). Il voit ses
        chiffres dans « Ma rémunération ».
      </p>

      <div className="jv-reglages-sub flex flex-wrap items-center gap-2.5 px-3 py-3">
        <Input
          value={pourToutes}
          onChange={(e) => setPourToutes(e.target.value)}
          placeholder="ex. 0,20"
          inputMode="decimal"
          aria-label="CPM pour tous les créateurs listés"
          className="h-10 w-28 px-4 text-[15px] tabular-nums md:text-[14.5px]"
        />
        <span className="jv-reglages-hint">à partir du</span>
        <Input
          type="date"
          value={jourPourToutes}
          max={aujourdhui}
          onChange={(e) => setJourPourToutes(e.target.value)}
          aria-label="Date d'effet pour tous les créateurs listés"
          className="h-10 w-44 px-4 text-[15px] md:text-[14.5px]"
        />
        <button
          type="button"
          className="sp jv-reglages-i h-10"
          onClick={appliquerPartout}
          disabled={listees.length === 0 || (lireCpm(pourToutes) === null && nbTaux === 0)}
        >
          Appliquer aux {listees.length} créateur{listees.length > 1 ? "s" : ""} listé
          {listees.length > 1 ? "s" : ""}
        </button>
        <span className="flex flex-1 basis-60 flex-wrap items-center justify-end gap-3">
          <label className="jv-reglages-srch">
            <SearchIcon aria-hidden />
            <input
              value={recherche}
              onChange={(e) => setRecherche(e.target.value)}
              placeholder="Rechercher un créateur"
              aria-label="Rechercher un créateur (CPM)"
            />
          </label>
          <span className="jv-reglages-hint">
            {nbTaux} taux posé{nbTaux > 1 ? "s" : ""}
          </span>
        </span>
      </div>

      {erreurs.length > 0 && (
        <div className="jv-reglages-note">
          <AlertTriangleIcon aria-hidden />
          <div>
            {CPM_PROBLEME[erreurs[0].p]} (entre 0,01 et {MANAGER_CPM_MAX}, champ vide
            pour aucun taux).
          </div>
        </div>
      )}

      {candidates === undefined ? (
        <Skeleton className="h-24 w-full rounded-[18px]" />
      ) : listees.length === 0 ? (
        <p className="jv-reglages-hint">
          {recherche.trim() !== ""
            ? "Aucun créateur ne correspond à la recherche."
            : perimetre === null
              ? "Aucun créateur sur ce projet pour l'instant."
              : "Aucun créateur dans son périmètre : coche d'abord ceux qu'il gère."}
        </p>
      ) : (
        <div className="grid max-h-96 gap-2 overflow-y-auto lg:grid-cols-2">
          {listees.map((c) => {
            const id = `cpm-${membre.membershipId}-${c._id}`;
            const s = saisies.get(c._id) ?? vide;
            const aUnTaux = lireCpm(s.cpm) !== null;
            const cur = enVigueur.get(c._id);
            const horsPerimetre = perimetre !== null && !perimetre.has(c._id);
            return (
              <div
                key={c._id}
                className="jv-reglages-cpm"
                data-on={aUnTaux || undefined}
              >
                <label htmlFor={id} className="min-w-0 flex-1 basis-32">
                  <span className="n">{c.name}</span>
                  {cur !== undefined && cur.cpm === 0 && cur.from !== undefined && (
                    <span className="s">arrêtée le {formatDate(cur.from)}</span>
                  )}
                </label>
                {horsPerimetre && (
                  <span className="tg a jv-reglages-tgs">hors périmètre</span>
                )}
                <span className="flex flex-wrap items-center gap-2">
                  <Input
                    id={id}
                    value={s.cpm}
                    onChange={(e) => changerTaux(c._id, e.target.value)}
                    placeholder="—"
                    inputMode="decimal"
                    className="h-9 w-[4.5rem] px-3 text-right text-[15px] tabular-nums md:text-[14.5px]"
                  />
                  <span className="shrink-0 text-[13px] text-[var(--jv-tx3)]">/ 1k dès le</span>
                  <Input
                    type="date"
                    value={s.jour}
                    max={aujourdhui}
                    disabled={!aUnTaux}
                    onChange={(e) => changerJour(c._id, e.target.value)}
                    aria-label={`Date d'effet du taux (${c.name})`}
                    title={s.jour === "" ? "Vide = depuis toujours" : undefined}
                    className="h-9 w-[9.5rem] px-3 text-[14px]"
                  />
                  {aUnTaux && s.jour === "" && (
                    <span className="shrink-0 text-[13px] text-[var(--jv-tx3)]">depuis toujours</span>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {voirReleve &&
        (releve === undefined ? (
          <Skeleton className="h-48 w-full" />
        ) : releve === null || releve.creators.length === 0 ? (
          <p className="jv-reglages-hint">
            Aucun taux enregistré : rien à relever pour l&apos;instant.
          </p>
        ) : (
          <ManagerPayReport
            data={releve}
            admin={{ membershipId: membre.membershipId, managerLabel: membre.email }}
          />
        ))}
    </div>
  );
}

/** Une case : libellé, phrase d'explication, et ce que le droit permet vraiment. */
function CaseBloc({
  bloc,
  membershipId,
  coche,
  onChange,
}: {
  bloc: Bloc;
  membershipId: Membre["membershipId"];
  coche: boolean;
  onChange: (v: boolean) => void;
}) {
  const ecrit = bloc.writes > 0;
  // Un id PAR MEMBRE : deux managers à l'écran portaient le même `bloc-…`, et
  // le libellé du second cochait la case du premier.
  const id = `bloc-${membershipId}-${bloc.id}`;
  const portee = (
    <span
      className={cn("tg jv-reglages-tg0 jv-reglages-tgs", ecrit && "jv-reglages-w")}
      title={`${bloc.reads} lecture(s), ${bloc.writes} modification(s)`}
    >
      {ecrit ? <PencilIcon aria-hidden /> : <EyeIcon aria-hidden />}
      {ecrit ? "Lecture + modification" : "Lecture"}
    </span>
  );
  return (
    <tr data-on={coche || undefined}>
      <td>
        <Checkbox
          id={id}
          checked={coche}
          onCheckedChange={(v) => onChange(v === true)}
          className="mt-0.5"
        />
      </td>
      <th scope="row">
        <label htmlFor={id}>
          <span className="n">{bloc.label}</span>
          {/* Sur téléphone, la portée passe sous le libellé (une colonne de moins). */}
          <span className="jv-reglages-mxm">{portee}</span>
          <span className="s">{bloc.description}</span>
        </label>
      </th>
      <td className="nu jv-reglages-mxt">{portee}</td>
    </tr>
  );
}

/** Bandeau d'en-tête — rappelle que masquer n'est pas protéger. */
export function TeamPermissionsIntro() {
  return (
    <div className="jv-reglages-note v">
      <ShieldCheckIcon aria-hidden />
      <div>
        Un <strong>administrateur</strong> peut déjà tout : ces cases ne
        concernent que les <strong>managers</strong>. Un droit décoché n&apos;est
        pas seulement masqué à l&apos;écran — le serveur refuse l&apos;appel, à
        chaque requête. Cocher ou décocher prend effet immédiatement, sans
        reconnexion.
      </div>
    </div>
  );
}
