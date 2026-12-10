"use client";

import { Fragment, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  useProjectQuery,
  useProjectMutation,
} from "@/components/project/use-project-convex";
import { useProjectPath } from "@/components/project/ProjectProvider";
import { api } from "@/convex/_generated/api";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import { COUNTRY_NONE, CountryPicker } from "@/components/comptes/CountryPicker";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import {
  ArchiveIcon,
  ArrowRightIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  ClapperboardIcon,
  Loader2Icon,
  MoreHorizontalIcon,
  PlusIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { ComboCooldownSettingsButton } from "@/components/scripts/ComboCooldownSettingsButton";
import type { FunctionReturnType } from "convex/server";
import { useTranslations } from "next-intl";
import { useConvexError } from "@/lib/use-convex-error";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { countryFlag, countryName } from "@/lib/countries";
import { effectiveCampaignCountry } from "@/convex/scriptCampaignCountry";
import {
  decouper,
  ecrireFiltres,
  lignesDe,
  lireFiltres,
  vueScripts,
  type Filtres,
  type Ligne,
  type Tunnel,
} from "@/lib/scripts-par-pays";

type Campaign = FunctionReturnType<typeof api.scripts.listCampaigns>[number];
type CampaignCountry = Campaign["country"];

/**
 * SCRIPTS — les campagnes du projet, classées par PAYS.
 *
 * Sous l'en-tête, une pastille par pays (choix UNIQUE : on regarde un marché à
 * la fois). Dans la carte des actives, l'étage du tunnel et une recherche. Les
 * trois filtres vivent dans l'URL (?pays= ?tunnel= ?q=, cf lib/scripts-par-pays),
 * pour qu'un lien partagé rouvre la même vue.
 *
 * Le pays d'une campagne est son champ `country`, sinon le drapeau emoji de son
 * nom (convex/scriptCampaignCountry) ; le drapeau quitte alors le titre affiché,
 * le nom stocké ne change pas. Sous « Tous les pays », un groupe par pays ; les
 * archivées restent repliées, limitées au pays choisi.
 */
export default function ScriptsPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <ScriptsPageInner />
    </Suspense>
  );
}

function PageSkeleton() {
  return (
    <div className="main">
      <Skeleton className="h-[88px] w-full rounded-[28px] bg-[var(--jv-card-solid)]" />
      <CardSkeleton />
    </div>
  );
}

function CardSkeleton() {
  return (
    <section className="card">
      <Skeleton className="h-6 w-40 rounded-full" />
      <div className="jv-sc-grid">
        {Array.from({ length: 8 }).map((_, i) => (
          <Skeleton key={i} className="h-[108px] rounded-[20px]" />
        ))}
      </div>
    </section>
  );
}

/** Drapeau d'un pays ; un rectangle pointillé pour « Sans pays ». */
function Drapeau({ code, className }: { code: string | null; className?: string }) {
  if (code === null) return <span className={cn("jv-sc-fl nofl", className)} aria-hidden />;
  return (
    <span className={cn("jv-sc-fl", className)} aria-hidden>
      {countryFlag(code)}
    </span>
  );
}

type Dialogue =
  | { mode: "create"; country: string | null }
  | { mode: "edit"; campaign: Campaign };

function ScriptsPageInner() {
  const tr = useTranslations("admin.scripts.ScriptsPage");
  const loc = useIntlLocale();
  const router = useRouter();
  const projectPath = useProjectPath();
  const searchParams = useSearchParams();
  const campaigns = useProjectQuery(api.scripts.listCampaigns, {});
  const [dialogue, setDialogue] = useState<Dialogue | null>(null);

  const urlFiltres = lireFiltres((k) => searchParams.get(k));

  // La RECHERCHE se tape en local (le filtre suit chaque frappe) et rejoint
  // l'URL 250 ms plus tard. Une URL changée d'ailleurs (lien, retour arrière)
  // la remplace — sauf quand c'est notre propre écriture qui revient.
  const [q, setQ] = useState(urlFiltres.q);
  const [ecrit, setEcrit] = useState(urlFiltres.q);
  const [qUrlVue, setQUrlVue] = useState(urlFiltres.q);
  if (urlFiltres.q !== qUrlVue) {
    setQUrlVue(urlFiltres.q);
    if (urlFiltres.q !== ecrit) setQ(urlFiltres.q);
  }

  // Clé stable du pays pour la mémoïsation (« * » = tous, « » = sans pays).
  const paysCle = urlFiltres.pays === null ? "*" : (urlFiltres.pays.code ?? "");
  const tunnel = urlFiltres.tunnel;
  const filtres: Filtres = useMemo(
    () => ({
      pays: paysCle === "*" ? null : { code: paysCle === "" ? null : paysCle },
      tunnel,
      q,
    }),
    [paysCle, tunnel, q],
  );

  const lien = useCallback(
    (patch: Partial<Filtres>) => {
      const qs = ecrireFiltres({ ...filtres, ...patch });
      return projectPath(qs ? `/scripts?${qs}` : "/scripts");
    },
    [filtres, projectPath],
  );

  useEffect(() => {
    if (q === urlFiltres.q) return;
    const t = setTimeout(() => {
      setEcrit(q);
      router.replace(lien({ q }), { scroll: false });
    }, 250);
    return () => clearTimeout(t);
  }, [q, urlFiltres.q, lien, router]);

  const nomPays = useCallback((code: string) => countryName(code, loc) ?? code, [loc]);
  const nomDe = (code: string | null) => (code === null ? tr("sansPays") : nomPays(code));
  // « la France », « les États-Unis » : l'article fait partie de la phrase. Un
  // pays absent de la liste se dit « ce pays » (son nom est juste à côté).
  const paysAvecArticle = (code: string) => {
    const cle = `paysAvecArticle.${code}` as "paysAvecArticle.FR";
    return tr.has(cle) ? tr(cle) : tr("cePays");
  };

  const lignes = useMemo(() => lignesDe(campaigns ?? [], loc), [campaigns, loc]);
  const vue = useMemo(() => vueScripts(lignes, filtres, nomPays), [lignes, filtres, nomPays]);
  const suggestions = useMemo(
    () => [...new Set(lignes.map((l) => l.pays).filter((c): c is string => c !== null))],
    [lignes],
  );

  const paysChoisi = filtres.pays;
  const filtre = filtres.tunnel !== null || filtres.q.trim() !== "";
  const nouvelle = (country: string | null) => setDialogue({ mode: "create", country });
  const modifier = (c: Campaign) => setDialogue({ mode: "edit", campaign: c });

  return (
    <div className="main">
      <AdminPageHeader
        title={tr("scripts")}
        subtitle={tr("campagnesCombinatoiresHookFluxCta")}
        search={false}
        actions={
          <>
            <ComboCooldownSettingsButton />
            <button
              type="button"
              className="jv-scripts-hb go"
              onClick={() => nouvelle(paysChoisi?.code ?? null)}
            >
              <PlusIcon />
              {tr("nouvelleCampagne")}
            </button>
          </>
        }
      />

      {campaigns === undefined ? (
        <CardSkeleton />
      ) : campaigns.length === 0 ? (
        <section className="card">
          <div className="jv-scripts-empty">
            <ClapperboardIcon />
            <p>{tr("aucuneCampagneCreeTaPremiere")}</p>
          </div>
        </section>
      ) : (
        <>
          <nav className="jv-sc-pays" aria-label={tr("paysDesScripts")}>
            <Link
              href={lien({ pays: null })}
              replace
              scroll={false}
              prefetch={false}
              className={cn("jv-sc-p all", paysChoisi === null && "on")}
              aria-current={paysChoisi === null ? "page" : undefined}
            >
              <span>{tr("tousLesPays")}</span>
              <b>{vue.totalActives}</b>
            </Link>
            {vue.pastilles.map((p) => {
              const on = paysChoisi !== null && paysChoisi.code === p.code;
              return (
                <Link
                  key={p.code ?? "_"}
                  href={lien({ pays: { code: p.code } })}
                  replace
                  scroll={false}
                  prefetch={false}
                  className={cn("jv-sc-p", on && "on", p.n === 0 && !on && "z")}
                  aria-current={on ? "page" : undefined}
                >
                  <Drapeau code={p.code} />
                  <span>{nomDe(p.code)}</span>
                  <b>{p.n}</b>
                </Link>
              );
            })}
          </nav>

          <section className="card jv-sc-card">
            <div className="ch">
              <h2 className="cti">
                {paysChoisi !== null && <Drapeau code={paysChoisi.code} />}
                {paysChoisi === null
                  ? tr("sectionActives")
                  : tr("titreAvecPays", {
                      titre: tr("sectionActives"),
                      pays: nomDe(paysChoisi.code),
                    })}
                <span className="gp">{vue.actives.length}</span>
              </h2>
              <div className="jv-sc-tools">
                <div
                  className="seg jv-scripts-seg jv-sc-seg"
                  role="group"
                  aria-label={tr("etageDuTunnel")}
                >
                  {([null, "tofu", "bofu"] as const).map((k) => (
                    <button
                      key={k ?? "tout"}
                      type="button"
                      aria-pressed={filtres.tunnel === k}
                      onClick={() =>
                        router.replace(lien({ tunnel: k as Tunnel | null }), { scroll: false })
                      }
                    >
                      {k === null ? tr("toutLeTunnel") : tr(k)}
                    </button>
                  ))}
                </div>
                <label className={cn("jv-sc-q", q.trim() !== "" && "on")}>
                  <SearchIcon aria-hidden />
                  <input
                    type="text"
                    value={q}
                    onChange={(e) => setQ(e.target.value)}
                    placeholder={tr("rechercherUnScript")}
                    aria-label={tr("rechercherUnScript")}
                  />
                  {q !== "" && (
                    <button
                      type="button"
                      className="x"
                      aria-label={tr("effacerLaRecherche")}
                      onClick={() => setQ("")}
                    >
                      <XIcon />
                    </button>
                  )}
                </label>
              </div>
            </div>

            {paysChoisi === null ? (
              vue.totalActives === 0 ? (
                filtre && <p className="jv-sc-none">{tr("aucunScriptNeCorrespond")}</p>
              ) : (
                vue.groupes.map((g) => (
                  <div key={g.code ?? "_"} className="jv-sc-grp">
                    <div className="jv-sc-gh">
                      <Drapeau code={g.code} />
                      <b>{nomDe(g.code)}</b>
                      <span className="gp">{g.lignes.length}</span>
                      <i className="jv-sc-rule" aria-hidden />
                      {g.code !== null ? (
                        <Link
                          href={lien({ pays: { code: g.code } })}
                          replace
                          scroll={false}
                          prefetch={false}
                          className="jv-sc-only"
                        >
                          {tr("voirSeulement", { pays: paysAvecArticle(g.code) })}
                          <ArrowRightIcon aria-hidden />
                        </Link>
                      ) : (
                        // Sans pays : ouvre la première campagne à classer ; une
                        // fois classée, elle part dans son pays et la suivante
                        // prend sa place.
                        <button
                          type="button"
                          className="jv-sc-only"
                          onClick={() => modifier(g.lignes[0].campagne)}
                        >
                          {tr("donnerUnPays")}
                          <ArrowRightIcon aria-hidden />
                        </button>
                      )}
                    </div>
                    <Grille lignes={g.lignes} q={filtres.q} onEdit={modifier} />
                  </div>
                ))
              )
            ) : vue.actives.length > 0 ? (
              <Grille lignes={vue.actives} q={filtres.q} onEdit={modifier} />
            ) : filtre ? (
              <p className="jv-sc-none">{tr("aucunScriptNeCorrespond")}</p>
            ) : (
              <div className="jv-sc-emp">
                <Drapeau code={paysChoisi.code} className="big" />
                <h3>
                  {paysChoisi.code === null
                    ? tr("aucunScriptActifSansPays")
                    : tr("aucunScriptActifPour", { pays: paysAvecArticle(paysChoisi.code) })}
                </h3>
                <p>
                  {vue.archivees.length > 0
                    ? tr("videArchivees", { n: vue.archivees.length })
                    : paysChoisi.code === null
                      ? tr("videJamaisSansPays")
                      : tr("videJamais", { pays: paysAvecArticle(paysChoisi.code) })}
                </p>
                {paysChoisi.code !== null && (
                  <button
                    type="button"
                    className="jv-scripts-hb go"
                    onClick={() => nouvelle(paysChoisi.code)}
                  >
                    <PlusIcon />
                    {tr("nouvelleCampagnePour", { pays: paysAvecArticle(paysChoisi.code) })}
                  </button>
                )}
              </div>
            )}

            {vue.ailleurs.total > 0 && (
              <div className="jv-sc-else">
                <SearchIcon aria-hidden />
                <span>
                  <b>{tr("autresResultats", { n: vue.ailleurs.total })}</b>{" "}
                  {tr("autresResultatsSuite", { n: vue.ailleurs.total })}
                </span>
                {vue.ailleurs.parPays.map((p) => (
                  <Link
                    key={p.code ?? "_"}
                    href={lien({ pays: { code: p.code } })}
                    replace
                    scroll={false}
                    prefetch={false}
                    className="jv-sc-mini"
                  >
                    <Drapeau code={p.code} />
                    {nomDe(p.code)}
                    <b>{p.n}</b>
                  </Link>
                ))}
                <Link
                  href={lien({ pays: null })}
                  replace
                  scroll={false}
                  prefetch={false}
                  className="jv-sc-btn"
                >
                  {tr("chercherDansTousLesPays")}
                </Link>
              </div>
            )}
          </section>

          {vue.archivees.length > 0 && (
            <Archivees
              // Une vue par pays : changer de pays repart de l'état par défaut.
              key={paysCle}
              titre={
                paysChoisi === null
                  ? tr("sectionArchivees")
                  : tr("titreAvecPays", {
                      titre: tr("sectionArchivees"),
                      pays: nomDe(paysChoisi.code),
                    })
              }
              lignes={vue.archivees}
              // Un pays sans active ouvre ses archives : c'est là qu'on réactive.
              ouverte={paysChoisi !== null && vue.actives.length === 0 && !filtre}
              avecDrapeau={paysChoisi === null}
              q={filtres.q}
              onEdit={modifier}
            />
          )}
        </>
      )}

      <CampaignDialog
        dialogue={dialogue}
        onClose={() => setDialogue(null)}
        suggestions={suggestions}
      />
    </div>
  );
}

function Archivees({
  titre,
  lignes,
  ouverte,
  avecDrapeau,
  q,
  onEdit,
}: {
  titre: string;
  lignes: Ligne<Campaign>[];
  ouverte: boolean;
  avecDrapeau: boolean;
  q: string;
  onEdit: (c: Campaign) => void;
}) {
  const tr = useTranslations("admin.scripts.ScriptsPage");
  const [open, setOpen] = useState(ouverte);
  return (
    <section className={cn("card", open ? "jv-sc-card" : "jv-sc-arch")}>
      <div className="ch">
        <h2 className="cti">
          <ArchiveIcon aria-hidden />
          {titre}
          <span className="gp">{lignes.length}</span>
        </h2>
        <button
          type="button"
          className="jv-sc-btn"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          {open ? tr("masquer") : tr("afficher")}
          {open ? <ChevronUpIcon aria-hidden /> : <ChevronDownIcon aria-hidden />}
        </button>
      </div>
      {open && <Grille lignes={lignes} q={q} avecDrapeau={avecDrapeau} onEdit={onEdit} />}
    </section>
  );
}

function Grille({
  lignes,
  q,
  avecDrapeau = false,
  onEdit,
}: {
  lignes: Ligne<Campaign>[];
  q: string;
  avecDrapeau?: boolean;
  onEdit: (c: Campaign) => void;
}) {
  return (
    <div className="jv-sc-grid">
      {lignes.map((l) => (
        <CampaignCard
          key={l.campagne._id}
          ligne={l}
          q={q}
          avecDrapeau={avecDrapeau}
          onEdit={() => onEdit(l.campagne)}
        />
      ))}
    </div>
  );
}

function CampaignCard({
  ligne,
  q,
  avecDrapeau,
  onEdit,
}: {
  ligne: Ligne<Campaign>;
  q: string;
  avecDrapeau: boolean;
  onEdit: () => void;
}) {
  const tr = useTranslations("admin.scripts.ScriptsPage");
  const projectPath = useProjectPath();
  const campaign = ligne.campagne;
  const archived = campaign.status === "archived";
  const etage = campaign.funnelStage;
  return (
    <article className={cn("jv-scripts-camp jv-sc-c", archived && "off")}>
      {/* Le nom est LE lien de la carte : son ::after la couvre en entier. */}
      <Link
        href={projectPath(`/scripts/${campaign._id}`)}
        prefetch={false}
        className="jv-scripts-cn"
      >
        {avecDrapeau && <Drapeau code={ligne.pays} />}
        {decouper(ligne.titre, q).map((m, i) =>
          m.marque ? <mark key={i}>{m.texte}</mark> : <Fragment key={i}>{m.texte}</Fragment>,
        )}
      </Link>
      <div className="jv-scripts-cf">
        {archived ? (
          <span className="st n">{tr("archivee")}</span>
        ) : (
          <span className="st ok">
            <i />
            {tr("active")}
          </span>
        )}
        {etage && <span className={cn("jv-sc-tg", etage)}>{tr(etage)}</span>}
        <CampaignActions campaign={campaign} onEdit={onEdit} />
      </div>
    </article>
  );
}

function CampaignActions({
  campaign,
  onEdit,
}: {
  campaign: Campaign;
  onEdit: () => void;
}) {
  const showError = useConvexError();
  const tr = useTranslations("admin.scripts.CampaignActions");
  const tPage = useTranslations("admin.scripts.ScriptsPage");
  const update = useProjectMutation(api.scripts.updateCampaign);
  const remove = useProjectMutation(api.scripts.deleteCampaign);
  const isArchived = campaign.status === "archived";

  async function toggleArchive() {
    try {
      await update({
        id: campaign._id,
        status: isArchived ? "active" : "archived",
      });
      toast.success(isArchived ? tr("reactivee") : tr("archivee"));
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    }
  }

  async function onDelete() {
    try {
      await remove({ id: campaign._id });
      toast.success(tr("campagneSupprimee"));
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            className="ib sm jv-scripts-i"
            aria-label={tPage("actionsCampagne")}
          >
            <MoreHorizontalIcon />
          </button>
        }
      />
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={onEdit}>{tr("modifier")}</DropdownMenuItem>
        <DropdownMenuItem onClick={toggleArchive}>
          {isArchived ? tr("reactiver") : tr("archiver")}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onClick={onDelete}>
          {tr("supprimer")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function CampaignDialog({
  dialogue,
  onClose,
  suggestions,
}: {
  dialogue: Dialogue | null;
  onClose: () => void;
  /** Pays déjà portés par des campagnes du projet, remontés en tête du sélecteur. */
  suggestions: readonly string[];
}) {
  const showError = useConvexError();
  const tr = useTranslations("admin.scripts.CampaignDialog");
  const create = useProjectMutation(api.scripts.createCampaign);
  const update = useProjectMutation(api.scripts.updateCampaign);
  // La dernière ouverture reste affichée pendant l'animation de fermeture.
  const [dernier, setDernier] = useState<Dialogue | null>(null);
  const campaign = dernier?.mode === "edit" ? dernier.campaign : null;
  const [name, setName] = useState("");
  const [pays, setPays] = useState<string>(COUNTRY_NONE);
  const [paysInitial, setPaysInitial] = useState<string>(COUNTRY_NONE);
  const [busy, setBusy] = useState(false);

  // Réinitialise les champs à chaque ouverture : création (pays du filtre) ou
  // modification (pays EFFECTIF de la campagne, lu dans le champ ou le drapeau).
  const [vu, setVu] = useState<Dialogue | null>(null);
  if (dialogue !== vu) {
    setVu(dialogue);
    if (dialogue) {
      setDernier(dialogue);
      const initial =
        dialogue.mode === "create"
          ? dialogue.country
          : effectiveCampaignCountry(dialogue.campaign).country;
      setName(dialogue.mode === "edit" ? dialogue.campaign.name : "");
      setPays(initial ?? COUNTRY_NONE);
      setPaysInitial(initial ?? COUNTRY_NONE);
    }
  }

  async function onSubmit() {
    if (name.trim().length === 0) {
      toast.error(tr("leNomEstRequis"));
      return;
    }
    const code = (pays === COUNTRY_NONE ? null : pays) as CampaignCountry;
    setBusy(true);
    try {
      if (campaign) {
        // Le pays n'est ÉCRIT que s'il a changé : une campagne dont le pays se
        // lit dans le drapeau du nom le garde ainsi tant qu'on n'y touche pas.
        await update({
          id: campaign._id,
          name,
          ...(pays !== paysInitial ? { country: code } : {}),
        });
        toast.success(tr("campagneMiseAJour"));
      } else {
        await create({ name, ...(code ? { country: code } : {}) });
        toast.success(tr("campagneCreee"));
      }
      onClose();
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={dialogue !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="jv jv-scripts-dlg jv-sc-dlg sm:max-w-[540px]">
        <DialogHeader>
          <DialogTitle>
            {campaign ? tr("modifierLaCampagne") : tr("nouvelleCampagne")}
          </DialogTitle>
          <DialogDescription>
            {tr("uneCampagneRegroupeLesHooks")}
          </DialogDescription>
        </DialogHeader>
        <div className="jv-scripts-f">
          <Label htmlFor="campaign-name">{tr("nom")}</Label>
          <Input
            id="campaign-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={tr("exAngleGainDeTemps")}
          />
        </div>
        <div className="jv-scripts-f jv-sc-pays-f">
          <Label>{tr("pays")}</Label>
          <CountryPicker
            value={pays}
            onChange={setPays}
            suggestions={suggestions}
            ariaLabel={tr("pays")}
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            {tr("annuler")}
          </Button>
          <Button onClick={onSubmit} disabled={busy}>
            {busy && <Loader2Icon className="mr-2 size-4 animate-spin" />}
            {campaign ? tr("enregistrer") : tr("creer")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
