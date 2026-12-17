"use client";

import { Fragment, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { CalendarRangeIcon, ChevronDownIcon, Loader2Icon, RotateCcwIcon, XIcon } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { useProjectMutation, useProjectQuery } from "@/components/project/use-project-convex";
import { usePermissions } from "@/components/project/use-permissions";
import { FilterMultiSelect } from "@/components/filters/FilterMultiSelect";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import { CreatorAvatar } from "@/components/creators/CreatorAvatar";
import { PlatformLogo } from "@/components/PlatformLogo";
import { Button } from "@/components/ui/button";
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
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { useConvexError } from "@/lib/use-convex-error";
import { formatNumber } from "@/lib/format";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { choixNouveau, PILOTE, type Etage } from "@/convex/pilotePlan";
import { pct } from "@/lib/percent";

type Plan = FunctionReturnType<typeof api.pilote.proposer>;
type PlanCreatrice = Plan["createatrices"][number];
type CreneauPlan = PlanCreatrice["creneaux"][number];
type Exclusion = {
  creatorId: Id<"creators">;
  campaignId: Id<"scriptCampaigns">;
  cle: string;
};

const JOURS = [7, 14] as const;
const EXPLORATIONS = [0, 0.2, 0.3, 0.5] as const;
const CADENCES = [1, 2, 3] as const;

const demainParis = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(new Date(Date.now() + 24 * 3_600_000));

/**
 * PILOTE DES MISSIONS — la semaine de chaque créatrice, proposée depuis ce qui
 * a marché : chaque jour un parlé à midi et un muet le soir, ses gagnants
 * rejoués à l'identique, une part de nouveaux scripts. On retire, on change,
 * puis « Assigner » crée tout — un email par créatrice. Les règles :
 * convex/pilotePlan.
 */
export default function PilotePage() {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.assignments.PilotePage");
  const { has, chargement } = usePermissions();
  const peut = has("assignments.manage");
  const creators = useProjectQuery(api.assignments.listAssignableCreators, peut ? {} : "skip");

  const [cadences, setCadences] = useState<Map<string, number>>(new Map());
  const [du, setDu] = useState(demainParis);
  const [jours, setJours] = useState<number>(7);
  const [exploration, setExploration] = useState<number>(PILOTE.explorationDefaut);
  const [retires, setRetires] = useState<string[]>([]);
  const [choix, setChoix] = useState<Record<string, string>>({});
  const [exclusions, setExclusions] = useState<Exclusion[]>([]);
  const [confirmer, setConfirmer] = useState(false);

  const args = useMemo(
    () => ({
      createatrices: [...cadences].map(([creatorId, cadence]) => ({ creatorId: creatorId as Id<"creators">, cadence })),
      du,
      jours,
      exploration,
      seuil: PILOTE.seuilDefaut,
      retires,
      choix: Object.entries(choix).map(([creneau, source]) => ({ creneau, source })),
      exclusions,
    }),
    [cadences, du, jours, exploration, retires, choix, exclusions],
  );
  const plan = useProjectQuery(api.pilote.proposer, peut && cadences.size > 0 ? args : "skip");

  const remettreAZero = () => {
    setRetires([]);
    setChoix({});
    setExclusions([]);
  };

  if (chargement) {
    return (
      <div className="main">
        <AdminPageHeader title={tr("titre")} subtitle={tr("sousTitre")} />
        <Skeleton className="h-96 w-full rounded-[28px]" />
      </div>
    );
  }
  if (!peut) {
    return (
      <div className="main">
        <AdminPageHeader title={tr("titre")} subtitle={tr("sousTitre")} />
        <section className="card items-center py-16 text-center text-[15px] text-[var(--jv-tx2)]">{tr("accesRefuse")}</section>
      </div>
    );
  }

  const aAssigner = (plan?.createatrices ?? []).filter((c) => c.bloquee === null);
  const missions = aAssigner.reduce((n, c) => n + c.creneaux.filter((x) => x.source !== null).length, 0);
  const avecMissions = aAssigner.filter((c) => c.creneaux.some((x) => x.source !== null)).length;

  return (
    <div className="main">
      <AdminPageHeader title={tr("titre")} subtitle={tr("sousTitre")} />

      {/* Réglages du plan : créateurs, départ, durée, part d'exploration. */}
      <section className="card">
        <div className="jv-missions-set">
          <div>
            <FilterMultiSelect
              label={tr("createatrices")}
              allLabel={tr("aucune")}
              searchable
              selectedValues={new Set(cadences.keys())}
              onChange={(next) => {
                setCadences((prev) => new Map([...next].map((id) => [id, prev.get(id) ?? PILOTE.cadenceDefaut])));
                remettreAZero();
              }}
              options={(creators ?? []).map((c) => ({ value: c._id, label: c.name }))}
            />
          </div>
          <label className="jv-missions-fx">
            <span className="l">{tr("aPartirDu")}</span>
            <input
              type="date"
              value={du}
              onChange={(e) => {
                setDu(e.target.value);
                remettreAZero();
              }}
              className="jv-missions-date"
              data-testid="pilote-du"
            />
          </label>
          <Segments
            label={tr("jours")}
            valeurs={JOURS}
            valeur={jours}
            libelle={(n) => tr("nJours", { n })}
            onChange={(n) => {
              setJours(n);
              remettreAZero();
            }}
          />
          <Segments
            label={tr("exploration")}
            aide={tr("explorationAide")}
            valeurs={EXPLORATIONS}
            valeur={exploration}
            libelle={(x) => pct(Math.round(x * 100), loc)}
            onChange={(x) => {
              setExploration(x);
              remettreAZero();
            }}
          />
        </div>
      </section>

      {cadences.size === 0 ? (
        <section className="card">
          <div className="jv-missions-empty">
            <span className="ic" aria-hidden>
              <CalendarRangeIcon />
            </span>
            <p>{tr("choisisDesCreatrices")}</p>
          </div>
        </section>
      ) : plan === undefined ? (
        <Skeleton className="h-64 w-full rounded-[28px]" />
      ) : (
        <>
          <Campagnes campagnes={plan.campagnes} />
          {plan.createatrices.map((c) => (
            <PlanDeCreatrice
              key={c.creatorId}
              c={c}
              cadence={cadences.get(c.creatorId) ?? PILOTE.cadenceDefaut}
              setCadence={(n) => {
                setCadences((prev) => new Map(prev).set(c.creatorId, n));
                remettreAZero();
              }}
              retires={retires}
              setRetires={setRetires}
              setChoix={setChoix}
              setExclusions={setExclusions}
            />
          ))}
        </>
      )}

      {plan && missions > 0 && (
        // Barre d'action collée en bas du contenu : le récapitulatif et l'unique bouton plein.
        <div className="jv-missions-dock">
          <p>{tr("resume", { missions, createatrices: avecMissions })}</p>
          <button type="button" className="wp pp" onClick={() => setConfirmer(true)} data-testid="pilote-assigner">
            {tr("assigner", { n: missions })}
          </button>
        </div>
      )}

      {plan && (
        <ConfirmerAssignation
          open={confirmer}
          onClose={() => setConfirmer(false)}
          createatrices={aAssigner}
          missions={missions}
          onDone={remettreAZero}
        />
      )}
    </div>
  );
}

function Segments<T extends number>({
  label,
  aide,
  valeurs,
  valeur,
  libelle,
  onChange,
}: {
  label: string;
  aide?: string;
  valeurs: readonly T[];
  valeur: number;
  libelle: (v: T) => string;
  onChange: (v: T) => void;
}) {
  return (
    <div className="jv-missions-fx" title={aide}>
      <span className="l">{label}</span>
      <div className="seg jv-missions-seg sm w-fit" role="radiogroup" aria-label={label}>
        {valeurs.map((v) => (
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={v === valeur}
            onClick={() => onChange(v)}
            className="tabular-nums"
          >
            {libelle(v)}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Les campagnes en jeu : parlé, muet ou hors du pilote. */
function Campagnes({ campagnes }: { campagnes: Plan["campagnes"] }) {
  const tr = useTranslations("admin.assignments.PilotePage");
  const { has } = usePermissions();
  const showError = useConvexError();
  const classer = useProjectMutation(api.pilote.classerCampagne);
  const [ouvert, setOuvert] = useState(false);
  const nonClassees = campagnes.filter((c) => c.etage === null).length;
  if (campagnes.length === 0) return null;
  const visible = ouvert || nonClassees > 0;
  const options: { etage: Etage | null; label: string }[] = [
    { etage: "tofu", label: tr("parle") },
    { etage: "bofu", label: tr("muet") },
    { etage: null, label: tr("horsPilote") },
  ];

  return (
    <section className="card" data-testid="pilote-campagnes">
      <button type="button" onClick={() => setOuvert((o) => !o)} className="ch w-full flex-nowrap text-left">
        <span className="cti min-w-0 flex-wrap gap-y-1 whitespace-normal">
          {tr("campagnes")}
          {nonClassees > 0 && <span className="tg a">{tr("aClasser", { n: nonClassees })}</span>}
        </span>
        <span className="ca">
          <span className="ib sm" aria-hidden>
            <ChevronDownIcon className={`size-4 transition-transform ${visible ? "rotate-180" : ""}`} />
          </span>
        </span>
      </button>
      {visible && (
        <>
          <p className="-mt-1 text-[14px] text-[var(--jv-tx2)]">{tr("campagnesAide")}</p>
          <ul>
            {campagnes.map((c) => (
              <li key={c.id} className="jv-missions-camp" data-testid="pilote-campagne">
                <span className="n">{c.nom}</span>
                {has("scripts.manage") ? (
                  <div className="seg jv-missions-seg sm" role="radiogroup" aria-label={c.nom}>
                      {options.map((o) => (
                        <button
                          key={o.label}
                          type="button"
                          role="radio"
                          aria-checked={c.etage === o.etage}
                          onClick={async () => {
                            try {
                              await classer({ campaignId: c.id, etage: o.etage });
                            } catch (e) {
                              toast.error(showError(e));
                            }
                          }}
                        >
                          {o.label}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <span className="text-[13.5px] text-[var(--jv-tx2)]">
                      {c.etage === "tofu" ? tr("parle") : c.etage === "bofu" ? tr("muet") : tr("horsPilote")}
                    </span>
                  )}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function PlanDeCreatrice({
  c,
  cadence,
  setCadence,
  retires,
  setRetires,
  setChoix,
  setExclusions,
}: {
  c: PlanCreatrice;
  cadence: number;
  setCadence: (n: number) => void;
  retires: string[];
  setRetires: React.Dispatch<React.SetStateAction<string[]>>;
  setChoix: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  setExclusions: React.Dispatch<React.SetStateAction<Exclusion[]>>;
}) {
  const tr = useTranslations("admin.assignments.PilotePage");
  const loc = useIntlLocale();
  const jourLong = useMemo(
    () => new Intl.DateTimeFormat(loc, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }),
    [loc],
  );
  const libelleJour = (j: string) => jourLong.format(new Date(`${j}T00:00:00Z`));
  const parJour = new Map<string, CreneauPlan[]>();
  for (const x of c.creneaux) parJour.set(x.jour, [...(parJour.get(x.jour) ?? []), x]);

  return (
    <section className="card" data-testid="pilote-createatrice">
      <div className="jv-missions-ph">
        <div className="whob">
          <CreatorAvatar jv name={c.nom} avatarUrl={null} />
          <div className="min-w-0">
            <h2>{c.nom}</h2>
            <p className="meta">
              {c.comptes.length === 0
                ? tr("sansCompte")
                : c.comptes.map((x, i) => (
                    <Fragment key={`${x.plateforme}-${x.handle}`}>
                      {i > 0 && " · "}
                      {x.handle} (
                      <PlatformLogo plateforme={x.plateforme} className="mr-[0.4em]" />
                      {x.plateforme})
                    </Fragment>
                  ))}
              {" — "}
              {c.bareme ?? tr("sansBareme")}
              {" — "}
              {`${c.contenu.type === "promo" ? tr("promo") : tr("warmup")} · ${c.contenu.remuneree ? tr("remuneree") : tr("nonRemuneree")}`}
            </p>
            {c.medianes.length > 0 && (
              <p className="med">
                {tr("medianes")}{" "}
                {c.medianes.map((m, i) => (
                  <Fragment key={`${m.etage}-${m.plateforme}`}>
                    {i > 0 && " · "}
                    {m.etage === "tofu" ? tr("parle") : tr("muet")}{" "}
                    <PlatformLogo plateforme={m.plateforme} className="mr-[0.4em]" />
                    {m.plateforme}{" "}
                    {m.valeur === null ? tr("pasAssez") : formatNumber(m.valeur, loc)}
                  </Fragment>
                ))}
              </p>
            )}
          </div>
        </div>
        <Segments
          label={tr("parJour")}
          valeurs={CADENCES}
          valeur={cadence}
          libelle={(n) => String(n)}
          onChange={setCadence}
        />
      </div>

      {c.bloquee !== null && (
        <p className="jv-missions-al r">
          {c.bloquee === "sansCompte" ? tr("bloqueeSansCompte") : tr("bloqueeSansBareme")}
        </p>
      )}
      {c.nonClassees.length > 0 && (
        <p className="jv-missions-al a">
          {tr("nonClassees", { campagnes: c.nonClassees.map((x) => x.nom).join(", ") })}
        </p>
      )}
      {c.dejaPrevus.length > 0 && (
        <p className="text-[13.5px] text-[var(--jv-tx2)]">
          {tr("dejaPrevus")}{" "}
          {c.dejaPrevus.map((d) => tr("dejaPrevusJour", { jour: libelleJour(d.jour), n: d.missions })).join(" · ")}
        </p>
      )}

      {c.creneaux.length === 0 ? (
        <p className="text-[14px] text-[var(--jv-tx3)]">{tr("riendARemplir")}</p>
      ) : (
        <div>
          {[...parJour].map(([jour, creneaux]) => (
            <div key={jour} className="jv-missions-dy">
              <span className="dl">{libelleJour(jour)}</span>
              <div className="sl">
                  {creneaux.map((x) => (
                    <LigneCreneau
                      key={x.id}
                      x={x}
                      creatorId={c.creatorId}
                      retire={retires.includes(x.id)}
                      setRetires={setRetires}
                      setChoix={setChoix}
                      setExclusions={setExclusions}
                    />
                  ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function LigneCreneau({
  x,
  creatorId,
  retire,
  setRetires,
  setChoix,
  setExclusions,
}: {
  x: CreneauPlan;
  creatorId: Id<"creators">;
  retire: boolean;
  setRetires: React.Dispatch<React.SetStateAction<string[]>>;
  setChoix: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  setExclusions: React.Dispatch<React.SetStateAction<Exclusion[]>>;
}) {
  const tr = useTranslations("admin.assignments.PilotePage");
  const tPlage = useTranslations("postWindow.short");
  const loc = useIntlLocale();
  const s = x.source;
  const vues = (n: number, plateforme: string, ratio: number | null) =>
    ratio === null
      ? tr("vues", { vues: formatNumber(n, loc), plateforme })
      : tr("vuesRatio", {
          vues: formatNumber(n, loc),
          plateforme,
          ratio: new Intl.NumberFormat(loc, { maximumFractionDigits: 1 }).format(ratio),
        });
  const choisir = (source: string) => {
    setChoix((prev) => ({ ...prev, [x.id]: source }));
    setRetires((prev) => prev.filter((id) => id !== x.id));
  };

  return (
    <div className={`jv-missions-cr ${retire ? "off" : ""}`} data-testid="pilote-creneau">
      <div className="pl">
        <span>{tPlage(x.plage)}</span>
        {/* Parlé = accent, muet = neutre : l'étage se lit d'un coup d'œil. */}
        <span className={x.etage === "tofu" ? "tg v" : "tg jv-missions-tgn"}>
          {x.etage === "tofu" ? tr("parle") : tr("muet")}
        </span>
      </div>
      <div className="src">
        {s === null ? (
          <p className="text-[var(--jv-tx2)]">
            {x.vide === "retire"
              ? tr("videRetire")
              : x.vide === "aCourt"
                ? tr("aCourt")
                : x.vide === "aucuneCampagne"
                  ? tr("videAucuneCampagne")
                  : tr("videAucunGagnant")}
          </p>
        ) : s.kind === "rejeu" ? (
          <>
            <p>
              {s.propre ? tr("rejeuPropre") : tr("rejeuEquipe", { createatrice: s.createatrice })}{" "}
              {s.lien ? (
                <a href={s.lien} target="_blank" rel="noreferrer" className="m">
                  {vues(s.vues, s.plateforme, s.ratio)}
                </a>
              ) : (
                <span className="m">{vues(s.vues, s.plateforme, s.ratio)}</span>
              )}
            </p>
            <p className="c">{s.campagne}</p>
            {s.texte && <p className="x">{s.texte}</p>}
          </>
        ) : (
          <>
            <p>
              {tr("nouveau")} <span className="m">· {s.campagne}</span>{" "}
              <span className="text-[13px] text-[var(--jv-tx3)]">{x.exploration ? tr("enExploration") : tr("aucunGagnantLibre")}</span>
            </p>
            {s.apercu ? (
              <p className="x">{s.apercu.texte}</p>
            ) : (
              <p className="a">{tr("aCourt")}</p>
            )}
          </>
        )}
      </div>
      <div className="ac">
        <DropdownMenu>
          <DropdownMenuTrigger render={<button type="button" className="sp" data-testid="pilote-changer" />}>
            {tr("changer")}
            <ChevronDownIcon className="size-3.5" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="jv max-w-sm rounded-[18px] p-1.5">
            {x.alternatives.length > 0 && <DropdownMenuLabel>{tr("autresGagnants")}</DropdownMenuLabel>}
            {x.alternatives.map((alt) => (
              <DropdownMenuItem key={alt.comboKey} onClick={() => choisir(alt.comboKey)} className="flex-col items-start">
                <span className="text-sm">
                  {alt.propre ? tr("rejeuPropre") : tr("rejeuEquipe", { createatrice: alt.createatrice })} ·{" "}
                  {vues(alt.vues, alt.plateforme, alt.ratio)}
                </span>
                {alt.texte && <span className="line-clamp-1 text-[12.5px] text-[var(--jv-tx3)]">{alt.texte}</span>}
              </DropdownMenuItem>
            ))}
            {(x.alternatives.length > 0 || x.campagnes.length > 0) && <DropdownMenuSeparator />}
            {s?.kind === "nouveau" && s.apercu && (
              <DropdownMenuItem
                onClick={() =>
                  setExclusions((prev) => [...prev, { creatorId, campaignId: s.campaignId, cle: s.apercu!.cle }])
                }
              >
                {tr("autreScript")}
              </DropdownMenuItem>
            )}
            {x.campagnes
              .filter((cp) => !(s?.kind === "nouveau" && s.campaignId === cp.id))
              .map((cp) => (
                <DropdownMenuItem key={cp.id} onClick={() => choisir(choixNouveau(cp.id))}>
                  {tr("nouveauDans", { campagne: cp.nom })}
                </DropdownMenuItem>
              ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <button
          type="button"
          className="jv-missions-gb del"
          aria-label={retire ? tr("remettre") : tr("retirer")}
          title={retire ? tr("remettre") : tr("retirer")}
          onClick={() => setRetires((prev) => (retire ? prev.filter((id) => id !== x.id) : [...prev, x.id]))}
          data-testid="pilote-retirer"
        >
          {retire ? <RotateCcwIcon className="size-4" /> : <XIcon className="size-4" />}
        </button>
      </div>
    </div>
  );
}

/** Une mutation par créatrice, comme l'assignation en masse : un refus n'emporte pas les autres. */
function ConfirmerAssignation({
  open,
  onClose,
  createatrices,
  missions,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  createatrices: PlanCreatrice[];
  missions: number;
  onDone: () => void;
}) {
  const tr = useTranslations("admin.assignments.PilotePage");
  const showError = useConvexError();
  const assigner = useProjectMutation(api.pilote.assigner);
  const [busy, setBusy] = useState(false);
  const avec = createatrices.filter((c) => c.creneaux.some((x) => x.source !== null));

  async function valider() {
    setBusy(true);
    let creees = 0;
    for (const c of avec) {
      const lignes = c.creneaux.flatMap((x) =>
        x.source === null
          ? []
          : [
              {
                jour: x.jour,
                plage: x.plage,
                source:
                  x.source.kind === "rejeu"
                    ? { kind: "rejeu" as const, assignmentId: x.source.assignmentId }
                    : {
                        kind: "nouveau" as const,
                        campaignId: x.source.campaignId,
                        exclusions: [] as string[],
                      },
              },
            ],
      );
      try {
        const r = await assigner({ creatorId: c.creatorId, lignes });
        creees += r.creees;
        for (const m of r.manques) toast.warning(tr("manque", { createatrice: c.nom, campagne: m.campagne, creees: m.creees, demandees: m.demandees }));
      } catch (e) {
        toast.error(`${c.nom} : ${showError(e)}`);
      }
    }
    setBusy(false);
    if (creees > 0) toast.success(tr("assignees", { n: creees }));
    onDone();
    onClose();
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="jv gap-5 rounded-[28px] p-6 sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-[22px] leading-tight font-medium tracking-[-0.02em]">{tr("confirmerTitre", { n: missions })}</DialogTitle>
          <DialogDescription className="text-[14.5px] leading-normal text-[var(--jv-tx2)]">{tr("confirmerAide", { createatrices: avec.length })}</DialogDescription>
        </DialogHeader>
        <ul className="jv-missions-ul">
          {avec.map((c) => (
            <li key={c.creatorId}>
              {tr("confirmerLigne", { createatrice: c.nom, n: c.creneaux.filter((x) => x.source !== null).length })}
            </li>
          ))}
        </ul>
        <DialogFooter className="mx-0 mb-0 rounded-none border-0 bg-transparent p-0 pt-1">
          <Button variant="outline" onClick={onClose} disabled={busy}>
            {tr("annuler")}
          </Button>
          <Button onClick={valider} disabled={busy} data-testid="pilote-confirmer">
            {busy && <Loader2Icon className="mr-2 size-4 animate-spin" />}
            {tr("assigner", { n: missions })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
