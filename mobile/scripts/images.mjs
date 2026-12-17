// Régénère les images natives de l'app : icône (iOS, Android) et écran de
// lancement (maquette « Main » : fond #FF5200, carré blanc « J », « Jarvia »,
// « Creator Studio » en bas).
//
// À lancer depuis la RACINE du dépôt, après `pnpm install` (sharp et
// Playwright viennent des dépendances du site) :
//   node mobile/scripts/images.mjs
//
// Source de l'icône : public/icon-512.png, la plus grande version de l'icône
// du site (app/apple-icon.png et app/icon.png sont la même image, plus
// petite). iOS exige 1024×1024 : l'image est donc AGRANDIE ×2. À remplacer par
// une source 1024 native dès qu'elle existe (constante ICON_SOURCE).
import { mkdir, writeFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { chromium } from "@playwright/test";

const MOBILE = join(dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = join(MOBILE, "..");
const ICON_SOURCE = join(ROOT, "public/icon-512.png");
const IOS_ASSETS = join(MOBILE, "ios/App/App/Assets.xcassets");
const ANDROID_RES = join(MOBILE, "android/app/src/main/res");

const ORANGE = "#FF5200";
const ANDROID_DENSITIES = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };

async function write(path, buffer) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, buffer);
}

// Le fond de l'icône est un dégradé sombre : on l'aplatit sur sa couleur de
// coin, iOS refuse la transparence sur l'icône de l'App Store.
const iconBase = () => sharp(ICON_SOURCE).flatten({ background: "#100e0e" });

async function iosIcon() {
  const png = await iconBase().resize(1024, 1024, { kernel: "lanczos3" }).removeAlpha().png().toBuffer();
  await write(join(IOS_ASSETS, "AppIcon.appiconset/AppIcon-512@2x.png"), png);
}

function roundedMask(size, radius) {
  return Buffer.from(
    `<svg width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="${radius}" ry="${radius}"/></svg>`,
  );
}

async function androidIcons() {
  const source = await iconBase().png().toBuffer();
  // Icône adaptative (Android 8+) : le système ne montre que le centre (72 dp)
  // d'un carré de 108 dp, parfois en cercle. On pose l'image, bords fondus,
  // dans ce centre, sur la couleur de fond de l'icône (@color/ic_launcher_background,
  // #100E0E), pour que le pendentif entier reste visible.
  const size = 512;
  const pad = Math.round((size * 18) / 72); // 18 dp de marge de chaque côté
  const feather = 24;
  const fade = await sharp({ create: { width: size, height: size, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([
      {
        input: { create: { width: size - 2 * feather, height: size - 2 * feather, channels: 4, background: "#ffffff" } },
        left: feather,
        top: feather,
      },
    ])
    .png()
    .toBuffer();
  const faded = await sharp(source)
    .ensureAlpha()
    .composite([{ input: await sharp(fade).blur(feather / 2).png().toBuffer(), blend: "dest-in" }])
    .png()
    .toBuffer();
  const extended = await sharp({
    create: { width: size + 2 * pad, height: size + 2 * pad, channels: 4, background: "#100e0e" },
  })
    .composite([{ input: faded, left: pad, top: pad }])
    .png()
    .toBuffer();
  for (const [density, scale] of Object.entries(ANDROID_DENSITIES)) {
    const dir = join(ANDROID_RES, `mipmap-${density}`);
    const fg = Math.round(108 * scale);
    await write(join(dir, "ic_launcher_foreground.png"), await sharp(extended).resize(fg, fg, { kernel: "lanczos3" }).png().toBuffer());
    // Icônes classiques (lanceurs qui ignorent l'icône adaptative).
    const legacy = Math.round(48 * scale);
    const resized = await sharp(source).resize(legacy, legacy, { kernel: "lanczos3" }).png().toBuffer();
    const square = await sharp(resized)
      .composite([{ input: roundedMask(legacy, Math.round(legacy * 0.2)), blend: "dest-in" }])
      .png()
      .toBuffer();
    const round = await sharp(resized)
      .composite([{ input: roundedMask(legacy, legacy / 2), blend: "dest-in" }])
      .png()
      .toBuffer();
    await write(join(dir, "ic_launcher.png"), square);
    await write(join(dir, "ic_launcher_round.png"), round);
  }
}

// Les pièces de l'écran de lancement, rendues depuis le HTML de la maquette
// (Inter, mêmes tailles, même ombre), sur fond transparent.
const FONT = `<link href="https://fonts.googleapis.com/css2?family=Inter:wght@600;800&display=swap" rel="stylesheet">`;
const BASE_CSS = `html,body{margin:0;background:transparent}body{font-family:Inter,sans-serif;-webkit-font-smoothing:antialiased}
.mark{width:104px;height:104px;border-radius:26px;background:#FFF;display:flex;align-items:center;justify-content:center;font-size:58px;font-weight:800;color:${ORANGE};letter-spacing:-0.03em;box-shadow:0 12px 30px rgba(120,30,0,0.25)}`;
const PIECES = {
  // Carré + nom, avec une marge égale de chaque côté (l'ombre déborde) pour que
  // le centre de l'image reste le centre de la colonne de la maquette.
  launchMark: `<div id="p" style="display:inline-flex;flex-direction:column;align-items:center;gap:20px;padding:48px;color:#FFF">
    <div class="mark">J</div><div style="font-size:30px;font-weight:800;letter-spacing:-0.02em;line-height:36px">Jarvia</div></div>`,
  launchFoot: `<div id="p" style="display:inline-block;padding:0 4px;color:#FFF;font-size:15px;font-weight:600;line-height:20px">Creator Studio</div>`,
  // Android 12+ : le système n'affiche qu'une icône centrée (288 dp, visible
  // dans un cercle de 192 dp). Le carré « J » seul, ombre comprise.
  splashIcon: `<div id="p" style="width:288px;height:288px;display:flex;align-items:center;justify-content:center"><div class="mark">J</div></div>`,
};

async function renderPieces() {
  const browser = await chromium.launch();
  const out = {};
  try {
    for (const scale of [1, 1.5, 2, 3, 4]) {
      const page = await browser.newPage({ deviceScaleFactor: scale });
      for (const [name, html] of Object.entries(PIECES)) {
        await page.setContent(`<!doctype html><html><head>${FONT}<style>${BASE_CSS}</style></head><body>${html}</body></html>`, {
          waitUntil: "networkidle",
        });
        const fontOk = await page.evaluate(async () => {
          await Promise.all([document.fonts.load("800 30px Inter"), document.fonts.load("600 15px Inter")]);
          return document.fonts.check("800 30px Inter") && document.fonts.check("600 15px Inter");
        });
        if (!fontOk) throw new Error("Police Inter non chargée (réseau ?) : rendu refusé.");
        out[`${name}@${scale}`] = await page.locator("#p").screenshot({ omitBackground: true });
      }
      await page.close();
    }
  } finally {
    await browser.close();
  }
  return out;
}

async function iosLaunch(pieces) {
  for (const name of ["launchMark", "launchFoot"]) {
    const set = name === "launchMark" ? "LaunchMark" : "LaunchFoot";
    const dir = join(IOS_ASSETS, `${set}.imageset`);
    const images = [];
    for (const scale of [1, 2, 3]) {
      const file = `${set}@${scale}x.png`;
      await write(join(dir, file), pieces[`${name}@${scale}`]);
      images.push({ idiom: "universal", filename: file, scale: `${scale}x` });
    }
    await write(join(dir, "Contents.json"), JSON.stringify({ images, info: { author: "xcode", version: 1 } }, null, 2) + "\n");
  }
  // Le modèle Capacitor posait une grande image « Splash » : remplacée par le
  // storyboard (fond orange + LaunchMark centré + LaunchFoot en bas).
  await rm(join(IOS_ASSETS, "Splash.imageset"), { recursive: true, force: true });
}

async function androidLaunch(pieces) {
  for (const [density, scale] of Object.entries(ANDROID_DENSITIES)) {
    const dir = join(ANDROID_RES, `drawable-${density}`);
    await write(join(dir, "splash_mark.png"), pieces[`launchMark@${scale}`]);
    await write(join(dir, "splash_foot.png"), pieces[`launchFoot@${scale}`]);
    await write(join(dir, "splash_icon.png"), pieces[`splashIcon@${scale}`]);
  }
  // Les images plein écran du modèle Capacitor (étirées selon l'écran) sont
  // remplacées par drawable/splash.xml.
  for (const density of Object.keys(ANDROID_DENSITIES)) {
    for (const orientation of ["port", "land"]) {
      await rm(join(ANDROID_RES, `drawable-${orientation}-${density}/splash.png`), { force: true });
      await rm(join(ANDROID_RES, `drawable-${orientation}-${density}`), { recursive: true, force: true });
    }
  }
  await rm(join(ANDROID_RES, "drawable/splash.png"), { force: true });
}

await iosIcon();
await androidIcons();
const pieces = await renderPieces();
await iosLaunch(pieces);
await androidLaunch(pieces);
console.log("Images de l'app régénérées.");
