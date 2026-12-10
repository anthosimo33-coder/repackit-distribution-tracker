/**
 * SÉPARATEUR DE MILLIERS LISIBLE dans l'app interne (`html.jv-admin`).
 *
 * En français, `Intl` sépare les milliers par une ESPACE FINE insécable
 * (U+202F) : « 1 834,20 € ». Switzer, la police de l'admin, n'a PAS ce
 * caractère. Le moteur de mise en forme de Chrome (HarfBuzz) le fabrique alors
 * à partir de l'espace ordinaire, réduite de MOITIÉ : 0,1 em.
 * Entre deux chiffres tabulaires, ça ne se voit plus, et « 1 834,20 € » se lit
 * « 1834,20 € ».
 *
 * Le remède : remplacer, AU RENDU et seulement dans l'admin, l'espace fine
 * placée entre deux chiffres par une espace insécable ordinaire (U+00A0), que
 * Switzer possède (0,2 em). Elle reste insécable : un montant ne se coupe
 * toujours pas en fin de ligne.
 *
 * Pourquoi pas ailleurs :
 *  - dans la police : la licence de Switzer (ITF Free Font License, art. 02
 *    et 05) interdit toute modification du fichier, table cmap comprise ;
 *  - par une `@font-face` à `unicode-range: U+202F` : Switzer passe pour
 *    « avoir » le caractère (grâce à l'espace fabriquée), donc le navigateur ne
 *    consulte jamais la police de secours. Essayé, sans effet ;
 *  - dans les formateurs (`formatMoney`, `formatNumber`…) : ils servent aussi le
 *    portail créateur, les outils MCP et les exports, qui ne doivent pas
 *    changer, et l'admin les appelle à plus de 700 endroits.
 *
 * Seule l'espace fine ENTRE DEUX CHIFFRES change. Ailleurs (heure anglaise
 * « 6:30 PM », ponctuation), elle reste telle quelle.
 */

const NARROW_NO_BREAK_SPACE = "\u202F";
const DIGIT_GROUP = /(\d)\u202F(?=\d)/g;

/** Le texte, avec une espace insécable ordinaire entre les groupes de chiffres. */
export function widenDigitGroups(text: string): string {
  if (!text.includes(NARROW_NO_BREAK_SPACE)) return text;
  return text.replace(DIGIT_GROUP, "$1\u00A0");
}

/** Textes à ne jamais toucher : code, styles, et ce que l'on est en train de saisir. */
const UNTOUCHED_PARENTS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA"]);

function widenTextNode(node: Text) {
  const before = node.data;
  if (!before.includes(NARROW_NO_BREAK_SPACE)) return;
  const parent = node.parentElement;
  if (parent && (UNTOUCHED_PARENTS.has(parent.tagName) || parent.isContentEditable)) return;
  const after = widenDigitGroups(before);
  // Écrire seulement si ça change : l'écriture relance l'observateur, qui
  // trouve alors un texte déjà élargi et s'arrête là.
  if (after !== before) node.data = after;
}

function widenSubtree(root: Node) {
  if (root.nodeType === Node.TEXT_NODE) {
    widenTextNode(root as Text);
    return;
  }
  if (root.nodeType !== Node.ELEMENT_NODE) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) widenTextNode(n as Text);
}

/**
 * Élargit les séparateurs de milliers sous `root`, maintenant et à chaque
 * rendu suivant. Rend la fonction qui arrête la surveillance.
 *
 * Elle surveille `document.body` et non le seul conteneur de l'app : les
 * menus, infobulles et fenêtres de Base UI sont rendus dans <body>.
 *
 * Sans risque pour React : il ne relit jamais le texte du DOM. Il ne le
 * réécrit que quand SA valeur change, et l'observateur repasse derrière. Et
 * rien de l'admin n'est rendu côté serveur (tout est monté sous
 * `<Authenticated>`), donc aucun écart d'hydratation possible.
 */
export function keepDigitGroupsWide(root: HTMLElement): () => void {
  widenSubtree(root);
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "characterData") widenTextNode(record.target as Text);
      else record.addedNodes.forEach(widenSubtree);
    }
  });
  observer.observe(root, { childList: true, characterData: true, subtree: true });
  return () => observer.disconnect();
}
