"use client";

import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ListPage } from "@/lib/list-page";

/**
 * Pied de liste paginée : la plage affichée (« 101–200 sur 787 ») et les deux
 * gestes Précédente / Suivante. Rien quand tout tient sur une page — un pager
 * « 1 / 1 » ne dirait rien.
 */
export function ListPager({
  view,
  onPage,
}: {
  view: Pick<ListPage<unknown>, "page" | "pageCount" | "from" | "to" | "total">;
  onPage: (page: number) => void;
}) {
  const tr = useTranslations("admin.assignments.ListPager");
  if (view.pageCount <= 1) return null;
  const isFirst = view.page === 0;
  const isLast = view.page >= view.pageCount - 1;
  return (
    // Pied de carte de la maquette : un filet, la plage en gris, deux pilules
    // `.ol`. Sans marge latérale : il se pose dans le `.card` qui le contient.
    <nav aria-label={tr("pagination")} className="jv-missions-pager">
      <span className="tabular-nums" data-testid="list-pager-range">
        {tr("plage", { from: view.from, to: view.to, total: view.total })}
      </span>
      <div className="pp">
        <button
          type="button"
          className="ol"
          disabled={isFirst}
          onClick={() => onPage(view.page - 1)}
        >
          <ChevronLeftIcon />
          {tr("precedente")}
        </button>
        <span className="px-2 tabular-nums" data-testid="list-pager-page">
          {tr("pageSur", { page: view.page + 1, pageCount: view.pageCount })}
        </span>
        <button
          type="button"
          className="ol"
          disabled={isLast}
          onClick={() => onPage(view.page + 1)}
        >
          {tr("suivante")}
          <ChevronRightIcon />
        </button>
      </div>
    </nav>
  );
}
