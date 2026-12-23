import type { ExportFormat } from '@sentinel/shared';

import type { Window } from './window';

/** Extensions, alignées sur celles que le serveur emploie. */
const EXTENSIONS: Record<ExportFormat, string> = {
  geojson: 'geojson',
  csv: 'csv',
  kml: 'kml',
};

/**
 * Nom de repli, quand la réponse n'a pas porté de `Content-Disposition`.
 *
 * Il imite celui du serveur sans prétendre l'égaler : l'indicatif n'est pas
 * connu ici avec certitude, et les bornes sont celles **demandées**, non celles
 * que le serveur a résolues. C'est un repli, et il n'intervient que si un proxy
 * a mangé l'en-tête — auquel cas un fichier nommé approximativement vaut mieux
 * qu'un « download » sans extension, que le système d'exploitation ne saura pas
 * ouvrir.
 *
 * Les caractères hors de l'alphabet sûr sont remplacés : ce nom devient un nom
 * de fichier, et un `/` ou un `:` y sont interdits sur au moins un des systèmes
 * qui liront cet export.
 */
export function fallbackFilename(callSign: string, window: Window, format: ExportFormat): string {
  const safe = callSign.replace(/[^A-Za-z0-9._-]/g, '_');
  const stamp = (iso: string): string => iso.slice(0, 19).replace(/[:]/g, '');

  return `sentinel-${safe}-${stamp(window.from)}-${stamp(window.to)}.${EXTENSIONS[format]}`;
}

/**
 * Remet un fichier à l'opérateur.
 *
 * Le seul chemin possible depuis une réponse authentifiée : le contenu est déjà
 * en mémoire, on lui fabrique une URL d'objet et on déclenche un lien de
 * téléchargement. Un `<a href>` pointant directement sur l'API aurait été plus
 * simple, mais il ne porte pas l'en-tête `Authorization` — et le jeton en
 * paramètre d'URL finirait dans les journaux du proxy (SECURITY.md §1).
 *
 * L'URL d'objet est **révoquée** aussitôt : elle retient le fichier entier en
 * mémoire tant qu'elle vit, et un export de plusieurs mégaoctets répété dix fois
 * dans une session finirait par se voir. Le délai laisse au navigateur le temps
 * d'engager le téléchargement, qui est asynchrone.
 */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);

  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';

  document.body.append(link);
  link.click();
  link.remove();

  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 10_000);
}
