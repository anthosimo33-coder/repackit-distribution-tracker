"use client";

import { useMemo, useState } from "react";
import { api } from "@/convex/_generated/api";
import {
  useProjectMutation,
  useProjectQuery,
} from "@/components/project/use-project-convex";
import type { Id } from "@/convex/_generated/dataModel";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { AlertTriangleIcon } from "lucide-react";
import { toast } from "sonner";
import { resolveCreatorKind } from "@/convex/roles";
import { CreatorAvatar } from "@/components/creators/CreatorAvatar";
import { useTranslations } from "next-intl";
import { useConvexError } from "@/lib/use-convex-error";

/** Valeur du sélecteur pour « aucun clippeur » — `null` n'est pas une valeur de Select. */
const AUCUN = "__aucun__";

/**
 * APPARIEMENT clippeur ↔ talent.
 *
 * Cardinalité : 1 talent → 1 clippeur, 1 clippeur → 1..N talents. Le champ vit
 * donc sur la fiche du TALENT (`creators.clipperId`) — aucune table de jointure.
 *
 * N'invente ni mutation ni query : `updateCreator({ clipperId })` existe déjà et
 * porte les deux invariants (la cible est un talent, le clippeur appartient au
 * projet), et `listCreators` diffuse déjà `kind` et `clipperId`.
 *
 * Un talent NON APPARIÉ est signalé, pas juste laissé vide : ses rushes ne sont
 * visibles d'aucun clippeur, donc son travail ne part nulle part.
 */
export function AppariementSection() {
  const showError = useConvexError();
  const tr = useTranslations("admin.creators.AppariementSection");
  const creators = useProjectQuery(api.creators.listCreators, {});
  const updateCreator = useProjectMutation(api.creators.updateCreator);
  const [busyId, setBusyId] = useState<string | null>(null);

  const { talents, clippeurs, talentsParClippeur } = useMemo(() => {
    const list = creators ?? [];
    const talents = list
      .filter((c) => resolveCreatorKind(c.kind) === "talent")
      .sort((a, b) => a.name.localeCompare(b.name, "fr"));
    const clippeurs = list
      .filter((c) => resolveCreatorKind(c.kind) === "clipper")
      .sort((a, b) => a.name.localeCompare(b.name, "fr"));
    const talentsParClippeur = new Map<string, number>();
    for (const t of talents) {
      if (!t.clipperId) continue;
      talentsParClippeur.set(
        t.clipperId,
        (talentsParClippeur.get(t.clipperId) ?? 0) + 1,
      );
    }
    return { talents, clippeurs, talentsParClippeur };
  }, [creators]);

  // Rien à apparier tant qu'il n'y a ni talent ni clippeur : la section
  // n'apparaît pas sur un projet qui n'a que des partenaires.
  if (creators === undefined || (talents.length === 0 && clippeurs.length === 0)) {
    return null;
  }

  async function apparier(talentId: Id<"creators">, value: string) {
    setBusyId(talentId);
    try {
      await updateCreator({
        id: talentId,
        clipperId: value === AUCUN ? null : (value as Id<"creators">),
      });
      toast.success(
        value === AUCUN ? tr("appariementRetire") : tr("talentApparie"),
      );
    } catch (e) {
      toast.error(showError(e, tr("appariementImpossible")));
    } finally {
      setBusyId(null);
    }
  }

  const nonApparies = talents.filter((t) => !t.clipperId).length;

  return (
    <section className="card">
      <div className="ch">
        <h2 className="cti">{tr("appariementClippeurTalent")}</h2>
        {nonApparies > 0 && (
          <span className="st w">
            <AlertTriangleIcon className="i" aria-hidden />
            {tr("talentNonApparie", { nonApparies: nonApparies })}
          </span>
        )}
      </div>

      {talents.length === 0 ? (
        <p className="text-[14.5px] text-[var(--jv-tx2)]">
          {tr("aucunTalentPourLInstant")}
        </p>
      ) : (
        <ul className="lst">
          {talents.map((t) => (
            <li key={t._id} className="tx flex-wrap py-2.5">
              <CreatorAvatar name={t.name} avatarUrl={null} jv />
              <div className="txm">
                <span className="n">{t.name}</span>
                {!t.clipperId && (
                  <span className="s text-[var(--jv-warn)]">
                    {tr("nonApparieSesRushesNe")}
                  </span>
                )}
              </div>
              <Select
                value={t.clipperId ?? AUCUN}
                onValueChange={(v) => v !== null && apparier(t._id, v)}
                disabled={busyId === t._id || clippeurs.length === 0}
              >
                <SelectTrigger
                  className="h-10 w-56 rounded-full px-4"
                  aria-label={tr("clippeurDe", { name: t.name })}
                >
                  <SelectValue>
                    {t.clipperId
                      ? (clippeurs.find((c) => c._id === t.clipperId)?.name ??
                        tr("clippeurInconnu"))
                      : tr("aucunClippeur")}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={AUCUN}>{tr("aucunClippeur")}</SelectItem>
                  {clippeurs.map((c) => (
                    <SelectItem key={c._id} value={c._id}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </li>
          ))}
        </ul>
      )}

      {clippeurs.length > 0 && (
        <div className="flex flex-col gap-2 border-t border-[var(--jv-line)] pt-4">
          <p className="jv-createurs-cap">{tr("coteClippeurs")}</p>
          <ul className="flex flex-col gap-1.5 text-[14.5px]">
            {clippeurs.map((c) => {
              const n = talentsParClippeur.get(c._id) ?? 0;
              return (
                <li key={c._id} className="flex justify-between gap-3">
                  <span className="truncate">{c.name}</span>
                  <span
                    className={
                      n === 0
                        ? "shrink-0 text-[var(--jv-warn)]"
                        : "shrink-0 text-[var(--jv-tx2)]"
                    }
                  >
                    {n === 0 ? tr("aucunTalent") : tr("talent", { n: n })}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
