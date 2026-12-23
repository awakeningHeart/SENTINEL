import { describe, expect, it } from 'vitest';

import {
  CIRCLE_STEPS,
  boundsOf,
  circleRing,
  destination,
  distanceM,
  midpoint,
  parseLngLat,
  ringSelfIntersects,
  segmentsIntersect,
} from '../lib/geofences/geometry';
import type { LngLat } from '../lib/geofences/geometry';

/** Niamey, la zone de référence du simulateur. */
const NIAMEY: LngLat = [2.11, 13.51];

describe('distanceM', () => {
  it('mesure un degré de latitude à une centaine de mètres près', () => {
    // Un degré de latitude vaut ~111,2 km partout : c'est le repère qui permet
    // de dire que la formule ne s'est pas trompée d'unité ni de rayon.
    const d = distanceM([2.11, 13], [2.11, 14]);

    expect(d).toBeGreaterThan(111_000);
    expect(d).toBeLessThan(111_400);
  });

  it('rend zéro entre un point et lui-même', () => {
    // Sans le plafond à 1 dans le `asin`, un arrondi flottant produirait ici
    // un `NaN` — et un rayon `NaN` partirait au serveur.
    expect(distanceM(NIAMEY, [2.11, 13.51])).toBe(0);
  });

  it('resserre les longitudes avec la latitude', () => {
    // Un degré de longitude vaut moins à 60° de latitude qu'à l'équateur.
    // C'est exactement ce qu'une approximation plane raterait, et c'est pour
    // cela que le rayon d'un cercle ne se calcule pas en degrés.
    expect(distanceM([0, 60], [1, 60])).toBeLessThan(distanceM([0, 0], [1, 0]) * 0.55);
  });
});

describe('destination', () => {
  it('atteint un point à la distance demandée', () => {
    const point = destination(NIAMEY, 1_000, 90);

    expect(distanceM(NIAMEY, point)).toBeCloseTo(1_000, 1);
  });

  it('part vers le nord au cap 0 et vers l’est au cap 90', () => {
    const nord = destination(NIAMEY, 1_000, 0);
    const est = destination(NIAMEY, 1_000, 90);

    expect(nord[1]).toBeGreaterThan(NIAMEY[1]);
    expect(nord[0]).toBeCloseTo(NIAMEY[0], 6);
    expect(est[0]).toBeGreaterThan(NIAMEY[0]);
    expect(est[1]).toBeCloseTo(NIAMEY[1], 6);
  });
});

describe('circleRing', () => {
  it('rend un anneau fermé', () => {
    const ring = circleRing(NIAMEY, 500);

    // Un anneau ouvert serait refusé par le schéma partagé, puis par PostGIS.
    expect(ring).toHaveLength(CIRCLE_STEPS + 1);
    expect(ring.at(-1)).toEqual(ring[0]);
  });

  it('pose tous ses points à la même distance du centre', () => {
    // C'est la propriété qui distingue un disque géodésique d'une ellipse
    // dessinée en degrés : à 13° de latitude, l'écart se verrait déjà.
    for (const point of circleRing(NIAMEY, 2_000, 16)) {
      expect(distanceM(NIAMEY, point)).toBeCloseTo(2_000, 1);
    }
  });
});

describe('segmentsIntersect', () => {
  it('voit une croix', () => {
    expect(segmentsIntersect([0, 0], [1, 1], [0, 1], [1, 0])).toBe(true);
  });

  it('ignore deux segments qui se touchent par une extrémité', () => {
    // Deux côtés consécutifs d'un anneau partagent toujours un sommet : les
    // compter déclarerait tout polygone auto-intersecté.
    expect(segmentsIntersect([0, 0], [1, 0], [1, 0], [1, 1])).toBe(false);
  });

  it('ignore deux segments disjoints', () => {
    expect(segmentsIntersect([0, 0], [1, 0], [0, 1], [1, 1])).toBe(false);
  });
});

describe('ringSelfIntersects', () => {
  it('accepte un carré', () => {
    expect(
      ringSelfIntersects([
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ]),
    ).toBe(false);
  });

  it('refuse un nœud papillon', () => {
    // Le cas qui rend `ST_Contains` imprévisible : l'alerte de sortie de zone
    // se déclencherait ou non selon le côté par lequel le véhicule passe.
    expect(
      ringSelfIntersects([
        [0, 0],
        [1, 1],
        [1, 0],
        [0, 1],
      ]),
    ).toBe(true);
  });

  it('ferme l’anneau lui-même', () => {
    // Le côté de retour — dernier sommet vers premier — fait partie du test.
    // Sans lui, un tracé dont seule la fermeture croise passerait ici pour être
    // refusé plus loin par le serveur.
    expect(
      ringSelfIntersects([
        [0, 0],
        [2, 0],
        [1, 1],
        [1, -1],
      ]),
    ).toBe(true);
  });

  it('laisse passer moins de quatre sommets', () => {
    // Un triangle ne peut pas se croiser.
    expect(
      ringSelfIntersects([
        [0, 0],
        [1, 0],
        [0, 1],
      ]),
    ).toBe(false);
  });
});

describe('boundsOf', () => {
  it('rend l’emprise dans l’ordre attendu par fitBounds', () => {
    expect(
      boundsOf([
        [2, 13],
        [3, 14],
        [1, 12],
      ]),
    ).toEqual([1, 12, 3, 14]);
  });

  it('rend null sans point', () => {
    expect(boundsOf([])).toBeNull();
  });
});

describe('midpoint', () => {
  it('tombe au milieu', () => {
    expect(midpoint([0, 0], [2, 4])).toEqual([1, 2]);
  });
});

describe('parseLngLat', () => {
  it('rend un point dans l’ordre GeoJSON à partir de latitude et longitude', () => {
    expect(parseLngLat('13.51', '2.11')).toEqual([2.11, 13.51]);
  });

  it('accepte les latitudes et longitudes négatives', () => {
    expect(parseLngLat('-13.51', '-2.11')).toEqual([-2.11, -13.51]);
  });

  it('tolère les espaces autour des nombres', () => {
    expect(parseLngLat(' 13.51 ', ' 2.11 ')).toEqual([2.11, 13.51]);
  });

  it('rejette un champ vide', () => {
    // `Number('')` vaut 0 : sans ce cas, un champ oublié validerait comme
    // l'équateur au méridien d'origine plutôt que comme une saisie manquante.
    expect(parseLngLat('', '2.11')).toBeNull();
    expect(parseLngLat('13.51', '')).toBeNull();
  });

  it('rejette un texte qui n’est pas un nombre', () => {
    expect(parseLngLat('nord', '2.11')).toBeNull();
  });

  it('rejette une latitude hors de [-90, 90]', () => {
    expect(parseLngLat('90.1', '2.11')).toBeNull();
    expect(parseLngLat('-90.1', '2.11')).toBeNull();
  });

  it('rejette une longitude hors de [-180, 180]', () => {
    expect(parseLngLat('13.51', '180.1')).toBeNull();
    expect(parseLngLat('13.51', '-180.1')).toBeNull();
  });

  it('accepte les bornes elles-mêmes', () => {
    expect(parseLngLat('90', '180')).toEqual([180, 90]);
    expect(parseLngLat('-90', '-180')).toEqual([-180, -90]);
  });
});
