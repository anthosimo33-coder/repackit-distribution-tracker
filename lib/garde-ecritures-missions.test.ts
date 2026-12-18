import { describe, expect, it } from "vitest";
import path from "node:path";
import ts from "typescript";

/**
 * GARDE — toute écriture de mission passe par le suivi de l'activité.
 *
 * L'écran Créateurs lit l'activité de chaque créatrice (publications, dernier
 * post) dans la table `creatorActivity`, tenue à l'écriture par
 * `insererMission` / `patcherMission` / `supprimerMission`
 * (convex/creatorActivity.ts). Une seule écriture de mission qui les
 * contournerait en changeant une date de publication, une créatrice ou un
 * projet laisserait une ligne fausse, et l'écran afficherait un chiffre
 * plausible mais faux, sans que rien ne casse.
 *
 * Cette garde lit `convex/` avec le vérificateur de types de TypeScript et
 * trouve chaque écriture par la méthode Convex qu'elle appelle vraiment (alias
 * `const db = ctx.db`, déstructuration et `ctx.db["patch"]` compris), puis
 * exige :
 *   1. aucune insertion, suppression ni remplacement de mission hors des trois
 *      helpers ;
 *   2. un `patch` de mission ailleurs : son type ne porte AUCUN des champs dont
 *      l'activité dépend — un type trop large (`Partial<Doc<"assignments">>`)
 *      est refusé comme une affectation directe ;
 *   3. une fiche créatrice supprimée : `oublierActivite` est appelée dans la
 *      même fonction, sinon sa ligne resterait relue à chaque ouverture ;
 *   4. pas de méthode d'écriture passée par référence (`.map(ctx.db.delete)`) :
 *      l'appel ne serait plus visible.
 * Une exception est un CLIQUET : elle doit toujours exister dans le code.
 */

const RACINE = path.resolve(__dirname, "..");
const MODULE = "convex/creatorActivity.ts";
const HELPERS = new Set(["insererMission", "patcherMission", "supprimerMission"]);
const CHAMPS = new Set(["projectId", "creatorId", "publishedAt", "targets"]);
const OPS = new Set(["insert", "patch", "replace", "delete"]);

/**
 * Écritures qui ne peuvent pas passer par les helpers, et pourquoi.
 * `table` : ce que la garde y voit ; `texte` : l'appel exact.
 */
const EXCEPTIONS = [
  {
    fichier: "convex/projectLifecycle.ts",
    texte: "ctx.db.delete(d._id)",
    // Suppression d'un projet : toutes ses tables, `creatorActivity` comprise
    // (étape dédiée), dans un ordre fixé. Les missions y passent par
    // `remplacer: purgeAndDeleteAssignment`, donc par `supprimerMission` ; ce
    // `delete` générique ne voit que des tables sans suivi, et les fiches d'un
    // projet qui disparaît avec toutes ses lignes.
  },
];

type Constat = { ou: string; quoi: string };

function analyser() {
  const cfg = ts.readConfigFile(path.join(RACINE, "tsconfig.json"), ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(cfg.config, ts.sys, RACINE);
  const fichiers = parsed.fileNames.filter(
    (f) => f.includes(`${path.sep}convex${path.sep}`) && !f.includes("_generated"),
  );
  const programme = ts.createProgram(fichiers, parsed.options);
  const tc = programme.getTypeChecker();

  /** Les tables d'un type littéral (ou union de littéraux) ; null = on ne sait pas. */
  const litteraux = (t: ts.Type): string[] | null => {
    const out: string[] = [];
    for (const x of t.isUnion() ? t.types : [t]) {
      if (!x.isStringLiteral()) return null;
      out.push(x.value);
    }
    return out;
  };
  /** Les tables d'un `Id<…>` (ou union d'Id). */
  const tablesDeLId = (t: ts.Type): string[] | null => {
    const out: string[] = [];
    for (const x of t.isUnion() ? t.types : [t]) {
      const p = x.getProperty("__tableName");
      const l = p ? litteraux(tc.getTypeOfSymbol(p)) : null;
      if (!l) return null;
      out.push(...l);
    }
    return out;
  };
  /** Les clés d'un patch ; null = type trop large pour savoir ce qu'il écrit. */
  const cles = (t: ts.Type): string[] | null => {
    const out: string[] = [];
    for (const x of t.isUnion() ? t.types : [t]) {
      if (x.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter)) return null;
      if (tc.getIndexInfosOfType(x).length > 0) return null;
      out.push(...x.getProperties().map((p) => p.name));
    }
    return out;
  };
  /** La méthode d'écriture Convex que désigne une déclaration, ou null. */
  const methodeEcriture = (d: ts.Declaration | undefined) => {
    if (!d || !ts.isMethodSignature(d) || !ts.isInterfaceDeclaration(d.parent)) return null;
    const nom = d.name.getText();
    const interfaceNom = d.parent.name.text;
    if (!OPS.has(nom) || !/^(GenericDatabaseWriter|BaseTableWriter)$/.test(interfaceNom)) return null;
    return { nom, interfaceNom, formeTable: d.parameters[0]?.name.getText() === "table" };
  };
  const fonctionEnglobante = (n: ts.Node) => {
    let p: ts.Node | undefined = n.parent;
    while (p && !ts.isFunctionLike(p)) p = p.parent;
    return p as ts.SignatureDeclaration | undefined;
  };
  const nomDeFonction = (f: ts.SignatureDeclaration | undefined) =>
    f && f.name && ts.isIdentifier(f.name) ? f.name.text : null;
  const appelle = (racine: ts.Node, nom: string) => {
    let trouve = false;
    const voir = (n: ts.Node) => {
      if (trouve) return;
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === nom) trouve = true;
      else ts.forEachChild(n, voir);
    };
    voir(racine);
    return trouve;
  };

  const violations: Constat[] = [];
  const exceptionsVues = new Map<string, number>();
  const stats = { ecritures: 0, patchsNeutres: 0, viaHelpers: 0, fichesSupprimees: 0 };

  for (const sf of programme.getSourceFiles()) {
    if (!fichiers.includes(sf.fileName)) continue;
    const rel = path.relative(RACINE, sf.fileName).split(path.sep).join("/");
    const ou = (n: ts.Node) => `${rel}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`;
    const texte = (n: ts.Node) => n.getText(sf).replace(/\s+/g, " ");
    const exception = (n: ts.Node) => {
      const e = EXCEPTIONS.find((x) => x.fichier === rel && x.texte === texte(n));
      if (e) exceptionsVues.set(`${e.fichier} ${e.texte}`, (exceptionsVues.get(`${e.fichier} ${e.texte}`) ?? 0) + 1);
      return Boolean(e);
    };

    const visiter = (n: ts.Node) => {
      // 4. Une méthode d'écriture citée hors d'un appel.
      if (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) {
        const sym = tc.getSymbolAtLocation(ts.isPropertyAccessExpression(n) ? n.name : n.argumentExpression);
        const m = methodeEcriture(sym?.declarations?.[0]);
        const estAppelee = ts.isCallExpression(n.parent) && n.parent.expression === n;
        if (m && !estAppelee) violations.push({ ou: ou(n), quoi: `méthode d'écriture passée par référence : ${texte(n)}` });
      }
      if (ts.isCallExpression(n)) {
        const sig = tc.getResolvedSignature(n);
        const m = methodeEcriture(sig?.declaration as ts.Declaration | undefined);
        if (m) {
          stats.ecritures += 1;
          const [a0] = n.arguments;
          const tables =
            m.formeTable || m.nom === "insert"
              ? litteraux(tc.getTypeAtLocation(a0))
              : tablesDeLId(tc.getTypeAtLocation(a0));
          const mission = tables === null || tables.includes("assignments");
          const fiche = m.nom === "delete" && (tables === null || tables.includes("creators"));
          if (m.interfaceNom === "BaseTableWriter") {
            violations.push({ ou: ou(n), quoi: `API \`db.table(…)\` non suivie par cette garde : ${texte(n)}` });
          } else if ((mission || fiche) && exception(n)) {
            // Cliquet : compté, vérifié plus bas.
          } else {
            if (mission) {
              const helper = rel === MODULE && HELPERS.has(nomDeFonction(fonctionEnglobante(n)) ?? "");
              if (helper) stats.viaHelpers += 1;
              else if (m.nom !== "patch") {
                violations.push({ ou: ou(n), quoi: `${m.nom} de mission hors des helpers de convex/creatorActivity.ts : ${texte(n)}` });
              } else {
                const valeur = n.arguments[n.arguments.length - 1];
                const k = cles(tc.getTypeAtLocation(valeur));
                if (k === null) {
                  violations.push({ ou: ou(n), quoi: `patch de mission au type trop large pour être vérifié : ${texte(n)}` });
                } else {
                  const touches = [...new Set(k.filter((x) => CHAMPS.has(x)))];
                  if (touches.length > 0) {
                    violations.push({ ou: ou(n), quoi: `patch de mission qui touche ${touches.join(", ")} sans passer par patcherMission : ${texte(n)}` });
                  } else stats.patchsNeutres += 1;
                }
              }
            }
            if (fiche) {
              stats.fichesSupprimees += 1;
              const f = fonctionEnglobante(n);
              if (!f || !appelle(f, "oublierActivite")) {
                violations.push({ ou: ou(n), quoi: `fiche supprimée sans oublierActivite dans la même fonction : ${texte(n)}` });
              }
            }
          }
        }
      }
      ts.forEachChild(n, visiter);
    };
    visiter(sf);
  }
  return { violations, exceptionsVues, stats };
}

describe("Garde : les écritures de missions tiennent l'activité des créatrices", () => {
  it("aucune écriture de mission ne contourne le suivi, aucune fiche ne part sans sa ligne", { timeout: 180_000 }, () => {
    const { violations, exceptionsVues, stats } = analyser();
    expect(violations).toEqual([]);
    // Cliquet : chaque exception existe encore, une fois.
    for (const e of EXCEPTIONS) {
      expect(exceptionsVues.get(`${e.fichier} ${e.texte}`), `exception disparue : ${e.fichier} ${e.texte}`).toBe(1);
    }
    // La garde a bien vu le code (sinon elle ne prouverait rien).
    expect(stats.ecritures).toBeGreaterThan(400);
    expect(stats.viaHelpers).toBe(3);
    expect(stats.patchsNeutres).toBeGreaterThan(30);
    expect(stats.fichesSupprimees).toBe(3);
  });
});
