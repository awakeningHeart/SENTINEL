import { describe, expect, it } from 'vitest';

import { bearingDeg, createRandom, distanceM, jitter, move } from '../src/geo';

const NIAMEY = { lat: 13.51, lon: 2.11 };

describe('déplacement et distance', () => {
  it.each([
    ['nord', 0, 1],
    ['est', 90, 1],
    ['sud', 180, -1],
    ['ouest', 270, -1],
  ])('déplace de 1 km vers le %s', (_label, bearing) => {
    const moved = move(NIAMEY, bearing, 1_000);

    expect(distanceM(NIAMEY, moved)).toBeCloseTo(1_000, 0);
    expect(bearingDeg(NIAMEY, moved)).toBe(bearing);
  });

  /** Un degré de longitude rétrécit avec la latitude ; à 13,5° il vaut ~97 % d'un degré de latitude. */
  it('tient compte du rétrécissement des méridiens', () => {
    const nord = move(NIAMEY, 0, 1_000);
    const est = move(NIAMEY, 90, 1_000);

    expect(Math.abs(est.lon - NIAMEY.lon)).toBeGreaterThan(Math.abs(nord.lat - NIAMEY.lat));
  });

  it('revient au point de départ en faisant demi-tour', () => {
    const aller = move(NIAMEY, 42, 5_000);
    const retour = move(aller, 222, 5_000);

    expect(distanceM(NIAMEY, retour)).toBeLessThan(5);
  });

  it('rend un cap toujours dans [0, 359]', () => {
    for (let bearing = 0; bearing < 360; bearing += 17) {
      const cap = bearingDeg(NIAMEY, move(NIAMEY, bearing, 2_000));
      expect(cap).toBeGreaterThanOrEqual(0);
      expect(cap).toBeLessThanOrEqual(359);
    }
  });
});

describe('bruit GPS', () => {
  /** ±5 m attendus. Un bruit qui déborde fausserait les tests de zone. */
  it('reste dans le rayon demandé', () => {
    const random = createRandom(7);

    for (let i = 0; i < 500; i += 1) {
      expect(distanceM(NIAMEY, jitter(NIAMEY, 5, random))).toBeLessThanOrEqual(5.001);
    }
  });

  /** Un bruit tiré uniformément en rayon agglutinerait les points au centre. */
  it('se répartit sur le disque, pas seulement au centre', () => {
    const random = createRandom(7);
    const distances = Array.from({ length: 500 }, () =>
      distanceM(NIAMEY, jitter(NIAMEY, 5, random)),
    );
    const moyenne = distances.reduce((total, d) => total + d, 0) / distances.length;

    // Espérance théorique sur un disque : 2R/3 ≈ 3,33 m.
    expect(moyenne).toBeGreaterThan(2.8);
    expect(moyenne).toBeLessThan(3.9);
  });
});

describe('tirage déterministe', () => {
  /** Sans reproductibilité, un scénario qui échoue ne se rejoue pas. */
  it('rejoue la même suite à graine égale', () => {
    const a = createRandom(1234);
    const b = createRandom(1234);

    expect(Array.from({ length: 20 }, a)).toEqual(Array.from({ length: 20 }, b));
  });

  it('diverge à graine différente', () => {
    const a = createRandom(1);
    const b = createRandom(2);

    expect(Array.from({ length: 20 }, a)).not.toEqual(Array.from({ length: 20 }, b));
  });

  it('reste dans [0, 1[', () => {
    const random = createRandom(99);

    for (let i = 0; i < 1_000; i += 1) {
      const value = random();
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });
});
