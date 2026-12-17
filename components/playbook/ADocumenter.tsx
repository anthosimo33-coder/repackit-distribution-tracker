"use client";

import { useTranslations } from "next-intl";
import { ArrowUpRightIcon, SparklesIcon } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { useProjectQuery } from "@/components/project/use-project-convex";
import { formatDate, formatNumber } from "@/lib/format";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { A_DOCUMENTER_MIN_VUES } from "@/convex/playbookFiche";
import { PlatformLabel } from "@/components/PlatformLogo";

/** Initiales d'un compte (« @alice.demo » → « AL ») pour la pastille ronde. */
const initiales = (compte: string) => compte.replace(/^@/, "").slice(0, 2).toUpperCase();

/**
 * À DOCUMENTER — les posts des 30 derniers jours qui sortent du lot et
 * qu'aucune fiche ne cite encore : la file qui tient le playbook à jour. On les
 * range en collant leur lien dans une fiche, ou Claude le fait
 * (`documenter_format`). Rien quand la file est vide.
 *
 * Rendu en tableau `.tb` de la maquette (comme « Posts des 48 h » du Dashboard).
 */
export function ADocumenter() {
  const tr = useTranslations("admin.scripts.PlaybookADocumenter");
  const loc = useIntlLocale();
  const file = useProjectQuery(api.playbook.listADocumenter, {});
  if (!file || file.total === 0) return null;

  return (
    <section className="card" data-testid="playbook-a-documenter">
      <div className="ch">
        <h2 className="cti">
          <SparklesIcon className="size-5 text-[var(--jv-v-tx)]" aria-hidden />
          {tr("titre", { n: file.total })}
        </h2>
      </div>
      <p className="jv-contenu-aide max-w-4xl">{tr("aide", { seuil: formatNumber(A_DOCUMENTER_MIN_VUES, loc) })}</p>
      <div className="tw">
        <table className="tb">
          <thead>
            <tr>
              <th scope="col">{tr("colCompte")}</th>
              <th scope="col">{tr("colPlateforme")}</th>
              <th scope="col">{tr("colCampagne")}</th>
              <th scope="col">{tr("colDate")}</th>
              <th scope="col" className="nu">
                {tr("colVues")}
              </th>
              <th scope="col" aria-hidden />
            </tr>
          </thead>
          <tbody>
            {file.posts.map((p) => (
              <tr key={p.publicationId} data-testid="playbook-a-documenter-post">
                <th scope="row">
                  <span className="who">
                    <span className="av bg-[linear-gradient(180deg,#8E6FDB_0%,#5B3FA8_100%)]" aria-hidden>
                      {initiales(p.compte)}
                    </span>
                    {p.compte}
                  </span>
                </th>
                <td>
                  <PlatformLabel
                    plateforme={p.plateforme}
                    className="tg bg-[var(--jv-ctl)] font-medium text-[var(--jv-tx2)]"
                  />
                </td>
                <td className="max-w-[340px] truncate text-[var(--jv-tx2)]">{p.campagne ?? tr("sansCampagne")}</td>
                <td className="cy">{formatDate(p.datePubli, loc)}</td>
                <td className="nu font-semibold">{formatNumber(p.vues ?? 0, loc)}</td>
                <td className="nu w-14">
                  {p.url && (
                    <a
                      href={p.url}
                      target="_blank"
                      rel="noreferrer"
                      className="ib sm jv-contenu-b"
                      aria-label={tr("ouvrir")}
                    >
                      <ArrowUpRightIcon className="size-4" aria-hidden />
                    </a>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {file.total > file.posts.length && (
        <p className="foot">{tr("autres", { n: file.total - file.posts.length })}</p>
      )}
    </section>
  );
}
