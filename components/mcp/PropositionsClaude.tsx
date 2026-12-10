"use client";

import { useState } from "react";
import { useAction, useMutation } from "convex/react";
import { BotIcon, Loader2Icon } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useProjectQuerySafe } from "@/components/project/use-project-convex";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useConvexError } from "@/lib/use-convex-error";

/**
 * PROPOSITIONS DE CLAUDE — ce que Claude a préparé sans pouvoir l'écrire (une
 * routine, une connexion en lecture seule). « Appliquer » appelle l'outil
 * d'écriture proposé AU NOM de la personne qui clique (mêmes règles, même
 * journal, même Défaire) ; « Écarter » le refuse — Claude ne le reproposera pas
 * avant 14 jours.
 *
 * Ne s'affiche que s'il y a quelque chose à trancher ; une liste en échec ne
 * fait jamais tomber l'accueil (`useProjectQuerySafe`).
 */
/** Au-delà, la liste se replie : l'accueil reste lisible même avec 50 propositions. */
const VISIBLES = 5;

export function PropositionsClaude() {
  const tr = useTranslations("admin.common.PropositionsClaude");
  const outils = useTranslations("admin.common.McpAccessDialog");
  const loc = useIntlLocale();
  const showError = useConvexError();
  const r = useProjectQuerySafe(api.mcpPropositions.listPropositions, {});
  const appliquer = useAction(api.mcpPropositions.appliquerProposition);
  const ecarter = useMutation(api.mcpPropositions.ecarterProposition);
  const [enCours, setEnCours] = useState<Id<"mcpPropositions"> | null>(null);
  const [voirDecisions, setVoirDecisions] = useState(false);
  const [toutVoir, setToutVoir] = useState(false);

  if (r.status !== "ok" || r.data.enAttente.length === 0) return null;
  const { enAttente, decidees } = r.data;
  const quand = (ts: number) =>
    new Intl.DateTimeFormat(loc, { timeZone: "Europe/Paris", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(ts);
  const libelle = (outil: string) => {
    const cle = `outil.${outil}` as "outil.relancer";
    return outils.has(cle) ? outils(cle) : outil;
  };

  async function handleAppliquer(id: Id<"mcpPropositions">) {
    setEnCours(id);
    try {
      const res = await appliquer({ propositionId: id });
      if (res.ok) toast.success(tr("appliquee", { fait: res.message }));
      else toast.error(tr("refusee", { message: res.message }));
    } catch (err) {
      toast.error(showError(err, tr("impossible")));
    } finally {
      setEnCours(null);
    }
  }

  async function handleEcarter(id: Id<"mcpPropositions">) {
    try {
      await ecarter({ propositionId: id });
      toast.success(tr("ecarteeToast"));
    } catch (err) {
      toast.error(showError(err, tr("impossible")));
    }
  }

  return (
    <article className="card" data-testid="propositions-claude">
      <div className="ch">
        <h2 className="cti">
          <BotIcon className="i l" aria-hidden />
          {tr("titre", { count: enAttente.length })}
        </h2>
      </div>
      <p className="mut -mt-2">{tr("aide")}</p>
      <ul className="jv-dashboard-props">
        {(toutVoir ? enAttente : enAttente.slice(0, VISIBLES)).map((p) => (
          <li key={p._id} className="jv-dashboard-prop" data-testid="proposition">
            <div className="h">
              <span className="tg v">{libelle(p.outil)}</span>
              {p.lot && <span>{p.lot}</span>}
              <span>{tr("par", { via: p.via, date: quand(p.creeLe) })}</span>
            </div>
            <p className="r">{p.resume}</p>
            <p className="y">{p.pourquoi}</p>
            {p.apercu && (
              <div className="ap" data-testid="proposition-apercu">
                <p className="k">{p.apercu.genre === "fiche" ? tr("apercuFiche") : tr("apercuMessage")}</p>
                <p className="o">{p.apercu.objet}</p>
                <p className="m">{p.apercu.message}</p>
              </div>
            )}
            {p.refus && <p className="ko">{tr("dernierRefus", { message: p.refus })}</p>}
            <div className="bt">
              <button
                type="button"
                className="sp go"
                disabled={enCours !== null || p.statut === "en_cours"}
                onClick={() => void handleAppliquer(p._id)}
              >
                {enCours === p._id && <Loader2Icon className="size-3.5 animate-spin" aria-hidden />}
                {tr("appliquer")}
              </button>
              <button
                type="button"
                className="sp"
                disabled={enCours !== null || p.statut === "en_cours"}
                onClick={() => void handleEcarter(p._id)}
              >
                {tr("ecarter")}
              </button>
            </div>
          </li>
        ))}
      </ul>
      {enAttente.length > VISIBLES && (
        <button
          type="button"
          className="more jv-dashboard-more"
          onClick={() => setToutVoir((v) => !v)}
          aria-expanded={toutVoir}
        >
          {toutVoir ? tr("voirMoins") : tr("voirLesAutres", { count: enAttente.length - VISIBLES })}
        </button>
      )}
      {decidees.length > 0 && (
        <div className="jv-dashboard-dec">
          <button
            type="button"
            className="lnk self-start"
            onClick={() => setVoirDecisions((v) => !v)}
            aria-expanded={voirDecisions}
          >
            {voirDecisions ? tr("masquerDecisions") : tr("voirDecisions", { count: decidees.length })}
          </button>
          {voirDecisions && (
            <ul className="flex flex-col gap-1">
              {decidees.map((p) => (
                <li key={p._id}>
                  <span className={p.statut === "appliquee" ? "pos" : undefined}>
                    {p.statut === "appliquee" ? tr("statutAppliquee") : tr("statutEcartee")}
                  </span>{" "}
                  — {p.resume}
                  {p.decidePar ? ` · ${p.decidePar}` : ""}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </article>
  );
}
