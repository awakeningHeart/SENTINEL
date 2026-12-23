// Sérialisation des exports d'historique (TASKS.md 3.4).
//
// « En flux, pas en mémoire. » Chaque format est un générateur asynchrone qui
// consomme les positions une par une et rend des fragments de texte : la mémoire
// occupée ne dépend pas de la taille de l'export, seulement de la tranche de
// lecture. Trente jours de trace font quelques centaines de milliers de points ;
// les assembler en une chaîne avant d'écrire le premier octet ferait tenir tout
// l'export en mémoire, et deux exports simultanés suffiraient à faire tomber le
// service.
//
// Aucune bibliothèque : les trois formats sont des grammaires simples, et les
// échappements qui comptent (guillemet CSV, `&` et `<` en XML) tiennent en trois
// lignes chacun. Ajouter une dépendance pour cela n'apporterait rien de plus
// simple.
//
// **Fidélité plutôt que commodité.** GeoJSON et CSV rendent un enregistrement
// par position, avec toutes ses colonnes. Une seule `LineString` serait plus
// légère et se dessinerait plus vite, mais perdrait vitesse, cap, batterie et
// contact point par point — or un export est une pièce d'analyse, pas un fond de
// carte. Le KML, lui, est destiné à Google Earth : il rend un `gx:Track`, la
// seule construction du format qui porte le temps.

import type { ExportFormat, PositionPoint } from '@sentinel/shared';

/** Ce que l'en-tête d'un export doit rappeler : quel véhicule, quelle fenêtre. */
export type ExportContext = {
  callSign: string;
  vehicleId: string;
  from: Date;
  to: Date;
};

export type ExportSerializer = (
  points: AsyncIterable<PositionPoint>,
  context: ExportContext,
) => AsyncIterable<string>;

export const EXPORT_CONTENT_TYPES: Record<ExportFormat, string> = {
  // `application/geo+json` est le type enregistré (RFC 7946).
  geojson: 'application/geo+json; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  kml: 'application/vnd.google-earth.kml+xml; charset=utf-8',
};

const EXPORT_EXTENSIONS: Record<ExportFormat, string> = {
  geojson: 'geojson',
  csv: 'csv',
  kml: 'kml',
};

/**
 * Nom du fichier proposé au téléchargement.
 *
 * L'indicatif est réduit aux caractères sûrs : il finit dans un en-tête HTTP,
 * où un guillemet ou un retour chariot permettrait d'en injecter un second.
 */
export function exportFilename(context: ExportContext, format: ExportFormat): string {
  const callSign = context.callSign.replace(/[^A-Za-z0-9._-]/g, '_');
  const from = context.from.toISOString().slice(0, 19).replace(/[:]/g, '');
  const to = context.to.toISOString().slice(0, 19).replace(/[:]/g, '');

  return `sentinel-${callSign}-${from}-${to}.${EXPORT_EXTENSIONS[format]}`;
}

/**
 * Échappement CSV (RFC 4180).
 *
 * Les colonnes exportées sont numériques ou horodatées et n'ont, en principe,
 * rien à échapper. « En principe » ne suffit pas : le format est aussi lu par des
 * tableurs, où une valeur non protégée contenant un point-virgule ou un saut de
 * ligne décale toutes les colonnes suivantes sans le moindre avertissement.
 */
function csvCell(value: string | number | boolean | null): string {
  if (value === null) return '';

  const text = String(value);
  if (!/[",;\r\n]/.test(text)) return text;

  return `"${text.replace(/"/g, '""')}"`;
}

/** Échappement XML minimal, suffisant pour du contenu textuel et des attributs. */
function xml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * GeoJSON : une `FeatureCollection` de points.
 *
 * Écrite à la main plutôt que par `JSON.stringify` sur un tableau complet —
 * c'est précisément ce qu'il faut éviter. Les virgules entre éléments sont
 * portées par un drapeau : le premier point n'en reçoit pas, les suivants oui.
 * Chaque `feature` est, elle, sérialisée par `JSON.stringify`, qui garantit
 * l'échappement des chaînes.
 */
const serializeGeoJson: ExportSerializer = async function* (points, context) {
  yield '{"type":"FeatureCollection",';
  // Métadonnées hors norme GeoJSON mais tolérées par les lecteurs : elles
  // rendent le fichier auto-descriptif, ce qui compte pour une pièce qu'on
  // retrouvera dans un dossier six mois plus tard.
  yield `"properties":${JSON.stringify({
    vehicleId: context.vehicleId,
    callSign: context.callSign,
    from: context.from.toISOString(),
    to: context.to.toISOString(),
    generator: 'SENTINEL',
  })},`;
  yield '"features":[';

  let first = true;
  for await (const point of points) {
    const feature = {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [point.lon, point.lat] },
      properties: {
        deviceTime: point.deviceTime,
        serverTime: point.serverTime,
        speedKmh: point.speedKmh,
        headingDeg: point.headingDeg,
        hdop: point.hdop,
        batteryPct: point.batteryPct,
        ignition: point.ignition,
        seq: point.seq,
      },
    };

    yield `${first ? '' : ','}${JSON.stringify(feature)}`;
    first = false;
  }

  yield ']}';
};

const CSV_COLUMNS = [
  'deviceTime',
  'serverTime',
  'lat',
  'lon',
  'speedKmh',
  'headingDeg',
  'hdop',
  'batteryPct',
  'ignition',
  'seq',
] as const;

const serializeCsv: ExportSerializer = async function* (points) {
  yield `${CSV_COLUMNS.join(',')}\r\n`;

  for await (const point of points) {
    yield `${CSV_COLUMNS.map((column) => csvCell(point[column])).join(',')}\r\n`;
  }
};

/**
 * KML : un `gx:Track`.
 *
 * `when` et `gx:coord` alternent, un couple par position — c'est la forme
 * documentée de l'extension, et la seule qui permette à Google Earth de rejouer
 * un déplacement dans le temps. Une simple `LineString` donnerait un trait sans
 * chronologie, ce qui perdrait l'essentiel de ce qu'on exporte.
 *
 * L'altitude est écrite à zéro : le système ne la collecte pas (trame de
 * PRD.md §2 F1). La convention `clampToGround` évite que le tracé ne flotte.
 */
const serializeKml: ExportSerializer = async function* (points, context) {
  yield '<?xml version="1.0" encoding="UTF-8"?>\n';
  yield '<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2">\n';
  yield '  <Document>\n';
  yield `    <name>${xml(`SENTINEL — ${context.callSign}`)}</name>\n`;
  yield `    <description>${xml(
    `${context.from.toISOString()} → ${context.to.toISOString()}`,
  )}</description>\n`;
  yield '    <Placemark>\n';
  yield `      <name>${xml(context.callSign)}</name>\n`;
  yield '      <gx:Track>\n';
  yield '        <altitudeMode>clampToGround</altitudeMode>\n';

  for await (const point of points) {
    yield `        <when>${point.deviceTime}</when>\n`;
    yield `        <gx:coord>${point.lon} ${point.lat} 0</gx:coord>\n`;
  }

  yield '      </gx:Track>\n';
  yield '    </Placemark>\n';
  yield '  </Document>\n';
  yield '</kml>\n';
};

const SERIALIZERS: Record<ExportFormat, ExportSerializer> = {
  geojson: serializeGeoJson,
  csv: serializeCsv,
  kml: serializeKml,
};

export function serializerFor(format: ExportFormat): ExportSerializer {
  return SERIALIZERS[format];
}
