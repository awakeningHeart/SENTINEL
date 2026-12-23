// Géométrie du dessin de zones (TASKS.md 7.7).
//
// Fonctions pures, sans MapLibre ni React : ce sont elles qui décident si un
// tracé tient debout, et elles doivent pouvoir être éprouvées sans navigateur.
//
// **Deux systèmes de mesure cohabitent, et les confondre est l'erreur du
// domaine.** Les distances — rayon d'un cercle, points d'un disque — sont
// calculées sur la sphère, en mètres : c'est la seule façon d'obtenir un rayon
// juste loin de l'équateur. Les tests de forme — auto-intersection, emprise —
// sont menés dans le plan des coordonnées, en degrés : à l'échelle d'une zone
// de quelques kilomètres, la déformation ne change aucun de leurs résultats, et
// les mener sur la sphère les rendrait lents et faux au premier arrondi.
//
// Rien ici ne remplace PostGIS. Le serveur reste juge (`ST_IsValid`) ; ce
// module sert à le dire **avant** l'aller-retour, à l'endroit où l'opérateur
// tient encore sa souris sur le sommet fautif.

/** Un point, dans l'ordre GeoJSON : longitude puis latitude (RFC 7946 §3.1.1). */
export type LngLat = readonly [number, number];

/** Emprise `[ouest, sud, est, nord]`, la forme qu'attend `fitBounds`. */
export type Bounds = [number, number, number, number];

/**
 * Rayon moyen de la Terre (IUGG), en mètres.
 *
 * L'écart avec le calcul ellipsoïdal que fera le serveur sur une `geography`
 * est de l'ordre de 0,3 % — très en dessous de la précision d'un tracé à la
 * souris, et sans effet sur des seuils de rayon qui se comptent en dizaines de
 * mètres.
 */
const EARTH_RADIUS_M = 6_371_008.8;

const toRad = (deg: number): number => (deg * Math.PI) / 180;
const toDeg = (rad: number): number => (rad * 180) / Math.PI;

/**
 * Distance orthodromique entre deux points, en mètres (haversine).
 *
 * Employée pour le rayon d'un cercle : c'est ce nombre qui part au serveur et
 * qui devient un `ST_Buffer` en mètres. Une approximation plane l'aurait faussé
 * d'autant plus qu'on s'éloigne de l'équateur — exactement le cas d'usage.
 */
export function distanceM(a: LngLat, b: LngLat): number {
  const lat1 = toRad(a[1]);
  const lat2 = toRad(b[1]);
  const dLat = lat2 - lat1;
  const dLon = toRad(b[0] - a[0]);

  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;

  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Point atteint depuis `origin` en parcourant `distance` mètres au cap `bearingDeg`.
 *
 * Formule sphérique de destination. Sert à tracer l'aperçu d'un cercle : une
 * translation en degrés constants donnerait une ellipse d'autant plus aplatie
 * qu'on monte en latitude, et l'opérateur dessinerait un disque en croyant en
 * dessiner un autre.
 */
export function destination(origin: LngLat, distance: number, bearingDeg: number): LngLat {
  const delta = distance / EARTH_RADIUS_M;
  const theta = toRad(bearingDeg);
  const lat1 = toRad(origin[1]);
  const lon1 = toRad(origin[0]);

  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(delta) + Math.cos(lat1) * Math.sin(delta) * Math.cos(theta),
  );

  const lon2 =
    lon1 +
    Math.atan2(
      Math.sin(theta) * Math.sin(delta) * Math.cos(lat1),
      Math.cos(delta) - Math.sin(lat1) * Math.sin(lat2),
    );

  return [toDeg(lon2), toDeg(lat2)];
}

/**
 * Nombre de côtés de l'aperçu d'un cercle.
 *
 * 64 : au-delà, l'œil ne distingue plus le polygone du disque à l'écran. Et ce
 * tracé n'est **qu'un aperçu** — ce n'est pas lui qui est enregistré. Le serveur
 * reçoit `{ center, radiusM }` et construit sa propre approximation
 * (`ST_Buffer`). La zone relue après enregistrement diffère donc très légèrement
 * de ce qui a été dessiné : c'est le prix de la conversion, assumé en amont
 * (`shared/geofences.ts`).
 */
export const CIRCLE_STEPS = 64;

/**
 * Anneau fermé approchant un cercle géodésique.
 *
 * Le dernier point répète le premier, comme l'exige la RFC 7946 §3.1.6 — et
 * comme l'exigerait le schéma partagé si ce tracé devait un jour partir tel quel.
 */
export function circleRing(center: LngLat, radiusM: number, steps = CIRCLE_STEPS): LngLat[] {
  const ring: LngLat[] = [];

  for (let i = 0; i < steps; i += 1) {
    ring.push(destination(center, radiusM, (i * 360) / steps));
  }

  const first = ring[0];
  if (first !== undefined) ring.push(first);

  return ring;
}

/** Milieu de deux points. Sert aux poignées d'insertion de sommet. */
export function midpoint(a: LngLat, b: LngLat): LngLat {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

/** Produit vectoriel des vecteurs `oa` et `ob` : le signe donne l'orientation du triplet. */
function cross(o: LngLat, a: LngLat, b: LngLat): number {
  return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}

/**
 * Vrai si deux segments se croisent **franchement**.
 *
 * « Franchement » veut dire : chacun sépare strictement les extrémités de
 * l'autre. Les contacts par une extrémité et les recouvrements colinéaires
 * rendent `false`, et c'est voulu — deux côtés consécutifs d'un anneau
 * partagent toujours un sommet, et un test qui les compterait déclarerait tout
 * polygone auto-intersecté.
 *
 * Reste hors de portée le cas où un sommet tombe **exactement** sur un côté
 * opposé : invalide pour PostGIS, accepté ici. Le tracé part alors au serveur,
 * qui le refuse avec son motif — un aller-retour dans un cas que la souris ne
 * produit à peu près jamais, contre un test bien plus fragile.
 */
export function segmentsIntersect(p1: LngLat, p2: LngLat, p3: LngLat, p4: LngLat): boolean {
  const d1 = cross(p3, p4, p1);
  const d2 = cross(p3, p4, p2);
  const d3 = cross(p1, p2, p3);
  const d4 = cross(p1, p2, p4);

  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/**
 * Vrai si l'anneau formé par ces sommets se croise lui-même.
 *
 * `vertices` est **ouvert** : le côté de retour, du dernier sommet au premier,
 * est ajouté par la fonction. C'est la forme dans laquelle le dessin travaille —
 * répéter le premier sommet dans la liste de travail obligerait chaque geste
 * (déplacer, supprimer, insérer) à lui réserver un cas particulier.
 *
 * Les paires de côtés **adjacents** sont écartées : ils se touchent par
 * construction. Le coût quadratique ne se voit pas sur un tracé à la main de
 * quelques dizaines de sommets, et `GEOFENCE_MAX_VERTICES` borne le reste.
 */
export function ringSelfIntersects(vertices: readonly LngLat[]): boolean {
  const n = vertices.length;
  if (n < 4) return false;

  for (let i = 0; i < n; i += 1) {
    const a1 = vertices[i];
    const a2 = vertices[(i + 1) % n];
    if (a1 === undefined || a2 === undefined) continue;

    for (let j = i + 1; j < n; j += 1) {
      // Adjacents : ils partagent un sommet. `(i, i+1)` par nature, et
      // `(0, n-1)` parce que le côté de retour touche le premier côté.
      if (j === i + 1 || (i === 0 && j === n - 1)) continue;

      const b1 = vertices[j];
      const b2 = vertices[(j + 1) % n];
      if (b1 === undefined || b2 === undefined) continue;

      if (segmentsIntersect(a1, a2, b1, b2)) return true;
    }
  }

  return false;
}

/**
 * Emprise d'un ensemble de points, ou `null` s'il est vide.
 *
 * Aucun traitement de l'antiméridien, pour la même raison qu'en flotte : une
 * zone de géorepérage tient dans une région, et un cas qui ne se produira pas
 * serait faux sans qu'on puisse s'en apercevoir.
 */
export function boundsOf(points: readonly LngLat[]): Bounds | null {
  if (points.length === 0) return null;

  let west = 180;
  let south = 90;
  let east = -180;
  let north = -90;

  for (const [lon, lat] of points) {
    west = Math.min(west, lon);
    east = Math.max(east, lon);
    south = Math.min(south, lat);
    north = Math.max(north, lat);
  }

  return [west, south, east, north];
}

/**
 * Un point saisi au clavier, plutôt que cliqué sur la carte.
 *
 * `null` pour tout ce qu'une souris ne peut pas produire : un texte qui n'est
 * pas un nombre, ou un nombre hors de ce qu'un point du globe peut valoir.
 * La carte, elle, n'a jamais ce problème — un clic tombe toujours dans les
 * bornes de la projection.
 */
export function parseLngLat(latText: string, lonText: string): LngLat | null {
  const latInput = latText.trim();
  const lonInput = lonText.trim();
  // `Number('')` vaut 0, pas `NaN` : un champ vide validerait sinon comme
  // l'équateur au méridien d'origine.
  if (latInput === '' || lonInput === '') return null;

  const lat = Number(latInput);
  const lon = Number(lonInput);

  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;

  return [lon, lat];
}
