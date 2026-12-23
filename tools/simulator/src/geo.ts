// Géodésie minimale du simulateur.
//
// Approximation équirectangulaire : à l'échelle d'une agglomération — quelques
// dizaines de kilomètres — l'écart avec un calcul sur la sphère est de l'ordre
// du mètre, très en deçà du bruit GPS qu'on ajoute juste après. Inutile de
// sortir la formule de Vincenty pour faire rouler des camions.

export type Point = { lat: number; lon: number };

/** Longueur d'un degré de latitude, constante en pratique. */
const METERS_PER_DEGREE_LAT = 111_320;

/** Un degré de longitude rétrécit à mesure qu'on s'éloigne de l'équateur. */
export function metersPerDegreeLon(lat: number): number {
  return METERS_PER_DEGREE_LAT * Math.cos((lat * Math.PI) / 180);
}

/** Distance en mètres entre deux points proches. */
export function distanceM(from: Point, to: Point): number {
  const dLat = (to.lat - from.lat) * METERS_PER_DEGREE_LAT;
  const dLon = (to.lon - from.lon) * metersPerDegreeLon((from.lat + to.lat) / 2);

  return Math.hypot(dLat, dLon);
}

/** Cap de `from` vers `to`, en degrés entiers depuis le nord, sens horaire. */
export function bearingDeg(from: Point, to: Point): number {
  const dLat = (to.lat - from.lat) * METERS_PER_DEGREE_LAT;
  const dLon = (to.lon - from.lon) * metersPerDegreeLon((from.lat + to.lat) / 2);

  // `atan2(est, nord)` et non l'inverse : le cap se compte depuis le nord.
  const degrees = (Math.atan2(dLon, dLat) * 180) / Math.PI;

  // Ramené dans [0, 359] : un cap de -90° n'existe pas dans une trame.
  return (Math.round(degrees) + 360) % 360;
}

/** Déplace un point de `meters` selon un cap donné. */
export function move(from: Point, bearing: number, meters: number): Point {
  const radians = (bearing * Math.PI) / 180;

  return {
    lat: from.lat + (Math.cos(radians) * meters) / METERS_PER_DEGREE_LAT,
    lon: from.lon + (Math.sin(radians) * meters) / metersPerDegreeLon(from.lat),
  };
}

/**
 * Bruit GPS : déplacement aléatoire d'au plus `meters` (±5 m).
 *
 * Tiré dans un disque et non dans un carré : un bruit carré laisserait des
 * traces aux angles nets, visibles à l'œil sur une trace rejouée.
 */
export function jitter(point: Point, meters: number, random: () => number): Point {
  // `sqrt` du tirage : sans lui, les points s'agglutineraient au centre du
  // disque, la surface d'une couronne croissant avec son rayon.
  const radius = Math.sqrt(random()) * meters;

  return move(point, random() * 360, radius);
}

/**
 * Générateur pseudo-aléatoire déterministe (mulberry32).
 *
 * `Math.random` ne se rejoue pas : à graine égale, deux exécutions du
 * simulateur doivent produire exactement la même flotte, sans quoi un scénario
 * qui échoue n'est pas reproductible.
 */
export function createRandom(seed: number): () => number {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;

    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}
