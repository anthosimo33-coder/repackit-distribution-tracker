/** Le pseudo tel qu'il s'affiche : UN seul « @ », qu'il soit enregistré avec
 *  ou sans (« @lea.snytch » s'affichait « @@lea.snytch »). */
export function displayHandle(handle: string): string {
  return `@${handle.trim().replace(/^@+/, "")}`;
}
