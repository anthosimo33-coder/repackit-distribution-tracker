# App Jarvia (iPhone et Android)

Coque [Capacitor](https://capacitorjs.com) autour du site de production : l'app
ouvre `https://jarvia-creator-studio.com/app` et n'embarque aucune copie du site.
Elle est réservée aux créateurs ; les autres rôles y voient un écran qui les
renvoie vers le site (`components/layout/NativeAppGate.tsx`, côté site).

Projet npm à part : `pnpm install` à la racine ne le touche pas, et il est exclu
de `tsconfig.json` et d'eslint.

## Installer

Node 24 (voir `.nvmrc` ; la CLI Capacitor 9 le demande), puis dans `mobile/` :

```sh
npm install
npm run sync        # recopie la config et les plugins dans ios/ et android/
```

À relancer après chaque changement de `capacitor.config.ts`, de `www/` ou des
plugins.

## iPhone

Il faut Xcode (pas de CocoaPods : les dépendances passent par Swift Package
Manager).

- Simulateur, en ligne de commande : `npm run build:ios:sim`.
- Appareil ou App Store : `npm run open:ios`, puis dans Xcode, cible **App** →
  *Signing & Capabilities* → choisir l'équipe Apple (Team).

## Android

Pas encore compilé. Il faut installer Android Studio, avec un JDK 21 et le SDK
Android 37 (compileSdk et targetSdk 37, minSdk 26), puis `npm run open:android`.

## Icône et écran de lancement

Générés depuis le site, à lancer depuis la **racine** du dépôt (sharp et
Playwright de la racine) :

```sh
node mobile/scripts/images.mjs
```

L'icône part de `public/icon-512.png`, agrandie à 1024 px : il n'existe pas de
source plus grande. Une source 1024 px donnerait une icône plus nette.

## Deux réglages à ne pas retirer

- `server.allowNavigation` : sur iOS, Capacitor ne garde dans l'app que les
  pages dont le chemin commence par `/app`. Sans cette ligne, `/login` partirait
  dans Safari. Les autres domaines (TikTok, Instagram…) sortent de l'app.
- `ios.contentInset: "always"` : le site ne déclare pas `viewport-fit=cover` ;
  sans ce réglage, son haut passe sous l'heure et l'encoche.

`www/index.html` est la page affichée quand le site ne charge pas (pas de
réseau).
