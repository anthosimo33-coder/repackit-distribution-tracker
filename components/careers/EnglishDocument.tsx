import { NextIntlClientProvider } from "next-intl";

/**
 * Le document des pages publiques EN ANGLAIS (`/careers…`, `/privacy`) : chacune
 * a son propre layout racine, et les deux rendent ceci.
 *
 * La langue est fixée, pas lue dans la requête — c'est ce qui garde ces pages
 * prérendues : ni cookie, ni en-tête, ni Convex ici. Aucun catalogue envoyé au
 * navigateur : les libellés du menu sont calculés par le serveur et passés en
 * props ; le fournisseur n'est là que pour `useLocale`.
 *
 * Le layout appelle `setRequestLocale("en")` AVANT de rendre ceci, et importe
 * lui-même `globals.css`.
 */
export function EnglishDocument({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="min-h-full bg-[#050506]">
        <NextIntlClientProvider locale="en" messages={{}} timeZone="Europe/Paris">
          {children}
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
