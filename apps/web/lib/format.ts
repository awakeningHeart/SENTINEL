const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * Âge lisible, au grain qui compte à l'échelle donnée.
 *
 * PRD.md §5 : « ne jamais afficher une donnée sans son âge ». Encore faut-il
 * que l'âge se lise d'un coup d'œil : `00:04:37` demande à être décodé,
 * `4 min` non. La précision décroît avec l'ancienneté, parce que la question
 * change — sous la minute on veut la seconde, au-delà du jour on veut le
 * nombre de jours.
 *
 * Toujours arrondi **vers le bas** : afficher « 5 min » pour une trame de
 * 4 min 40 s la ferait franchir le seuil de RETARD à l'écran avant que le
 * statut ne bascule, et la couleur contredirait le texte juste à côté.
 */
export function formatAge(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  if (ms < MINUTE) return `${Math.floor(ms / SECOND)} s`;
  if (ms < HOUR) return `${Math.floor(ms / MINUTE)} min`;

  if (ms < DAY) {
    const hours = Math.floor(ms / HOUR);
    const minutes = Math.floor((ms % HOUR) / MINUTE);
    return minutes === 0 ? `${hours} h` : `${hours} h ${String(minutes).padStart(2, '0')}`;
  }

  return `${Math.floor(ms / DAY)} j`;
}

/**
 * Cap en degrés, en trois chiffres.
 *
 * La convention aéronautique et maritime : `007°` et non `7°`. Sur une liste
 * de véhicules, l'alignement des chiffres rend la comparaison immédiate.
 */
export function formatHeading(deg: number | null): string {
  if (deg === null || !Number.isFinite(deg)) return '—';
  const normalized = ((Math.round(deg) % 360) + 360) % 360;
  return `${String(normalized).padStart(3, '0')}°`;
}

/** Vitesse entière : le dixième de km/h d'un GPS n'est pas une information. */
export function formatSpeed(kmh: number | null): string {
  if (kmh === null || !Number.isFinite(kmh)) return '—';
  return `${Math.round(kmh)} km/h`;
}

/**
 * Coordonnées en degrés décimaux, cinq décimales.
 *
 * Cinq décimales valent environ un mètre à cette latitude : au-delà, on
 * afficherait le bruit du GPS (±5 m) comme s'il était de
 * l'information. En deçà, on perdrait de quoi désigner un bâtiment.
 *
 * Degrés décimaux et non degrés-minutes-secondes : c'est la forme qui se
 * recopie dans un autre outil sans conversion, et le PRD n'impose aucun
 * format.
 */
export function formatLatLon(lat: number, lon: number): string {
  const format = (value: number, positive: string, negative: string): string =>
    `${Math.abs(value).toFixed(5)}° ${value >= 0 ? positive : negative}`;

  return `${format(lat, 'N', 'S')}, ${format(lon, 'E', 'O')}`;
}

/** Niveau de batterie en pourcentage entier, ou tiret. */
export function formatBattery(pct: number | null): string {
  if (pct === null || !Number.isFinite(pct)) return '—';
  return `${Math.round(pct)} %`;
}

/**
 * Nombre décimal à la française : virgule décimale, une seule décimale utile.
 *
 * Écrit à la main plutôt que par `toLocaleString` : le rendu de ce dernier
 * dépend des données de localisation embarquées dans le navigateur — un poste
 * dont l'ICU est réduite afficherait un point là où le reste de l'interface
 * met une virgule, et les tests ne pourraient pas s'en apercevoir.
 */
function decimal(value: number, digits: number): string {
  return value.toFixed(digits).replace('.', ',');
}

/**
 * Distance lisible : le mètre en deçà du kilomètre, le kilomètre au-delà.
 *
 * Sert au rayon d'un cercle en cours de tracé. Le mètre entier suffit — un
 * rayon dessiné à la souris n'a pas de décimale de sens — et le kilomètre en
 * garde une : entre 1,2 km et 1 km, l'écart compte pour une zone.
 */
export function formatDistance(m: number): string {
  if (!Number.isFinite(m) || m < 0) return '—';
  if (m < 1_000) return `${Math.round(m)} m`;

  return `${decimal(m / 1_000, 1)} km`;
}

/**
 * Surface d'une zone : hectares, puis kilomètres carrés.
 *
 * L'hectare est l'unité dans laquelle se lisent les emprises de quelques
 * centaines de mètres — un carré de 100 m de côté en fait un — et le mètre
 * carré y produirait des nombres à six chiffres, illisibles d'un coup d'œil.
 * Au-delà du kilomètre carré, l'hectare a le défaut inverse.
 *
 * C'est un **repère d'échelle**, pas une mesure : deux décimales au plus, et
 * jamais de précision qui laisserait croire à un cadastre.
 */
export function formatArea(m2: number): string {
  if (!Number.isFinite(m2) || m2 < 0) return '—';
  if (m2 < 1_000_000) return `${decimal(m2 / 10_000, 1)} ha`;

  return `${decimal(m2 / 1_000_000, 2)} km²`;
}

/**
 * Heure locale d'un instant, à la seconde : `14:07:32`.
 *
 * Le curseur de rejeu s'y lit (TASKS.md 7.10). En heure **locale**, parce que
 * c'est l'heure à laquelle l'opérateur a vécu les faits qu'il relit ; et à la
 * seconde, parce qu'une trace se parcourt au point près et que deux points
 * peuvent être séparés de dix secondes.
 *
 * Composée à la main plutôt que par `toLocaleTimeString` : le rendu de ce
 * dernier dépend des données de localisation embarquées dans le navigateur — un
 * poste à l'ICU réduite afficherait « 2:07:32 PM » au milieu d'une interface
 * française.
 */
export function formatClock(ms: number): string {
  if (!Number.isFinite(ms)) return '—';

  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return '—';

  const pad = (value: number): string => String(value).padStart(2, '0');

  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * Date locale d'un instant : `30/08/2026`.
 *
 * Séparée de l'heure parce qu'elle ne change pas au même rythme : une trace
 * d'une heure porte une seule date et soixante minutes différentes, et répéter
 * la date à chaque battement du curseur serait du bruit.
 */
export function formatDay(ms: number): string {
  if (!Number.isFinite(ms)) return '—';

  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return '—';

  const pad = (value: number): string => String(value).padStart(2, '0');

  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()}`;
}

/**
 * Point cardinal d'un cap, sur seize secteurs : `ENE`, `SSO`.
 *
 * Le chiffre seul se lit mal en vitesse — `075°` demande un instant de calcul
 * mental, `075° ENE` non. Seize secteurs et non huit : c'est la précision d'une
 * rose des vents, et un cap qui bascule de `NE` à `ENE` dit quelque chose.
 *
 * Nomenclature française : `O` pour ouest, jamais `W`.
 */
const CARDINALS = [
  'N',
  'NNE',
  'NE',
  'ENE',
  'E',
  'ESE',
  'SE',
  'SSE',
  'S',
  'SSO',
  'SO',
  'OSO',
  'O',
  'ONO',
  'NO',
  'NNO',
] as const;

export function formatCardinal(deg: number | null): string {
  if (deg === null || !Number.isFinite(deg)) return '—';

  const normalized = ((deg % 360) + 360) % 360;
  return CARDINALS[Math.round(normalized / 22.5) % 16] as string;
}

/** Mois en français majuscules, pour la date d'en-tête. */
const MONTHS = [
  'JANVIER',
  'FÉVRIER',
  'MARS',
  'AVRIL',
  'MAI',
  'JUIN',
  'JUILLET',
  'AOÛT',
  'SEPTEMBRE',
  'OCTOBRE',
  'NOVEMBRE',
  'DÉCEMBRE',
] as const;

/**
 * Date longue de l'en-tête : `30 AOÛT 2026`.
 *
 * Composée à la main pour la même raison que `formatClock` : `toLocaleDateString`
 * dépend des données de localisation du navigateur, et un poste à l'ICU réduite
 * afficherait « August » en haut d'un écran français.
 */
export function formatLongDate(ms: number): string {
  if (!Number.isFinite(ms)) return '—';

  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return '—';

  return `${String(date.getDate()).padStart(2, '0')} ${MONTHS[date.getMonth()] as string} ${date.getFullYear()}`;
}

/** Heure courte, sans les secondes : `14:32`. */
export function formatHourMinute(ms: number): string {
  const full = formatClock(ms);
  return full === '—' ? full : full.slice(0, 5);
}
