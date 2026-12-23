import { describe, expect, it } from 'vitest';

import {
  createPositionFrameSchema,
  POSITION_MAX_AGE_MS,
  POSITION_MAX_SKEW_MS,
} from '../src/positions';

const NOW = new Date('2026-08-10T12:00:00.000Z');
const schema = createPositionFrameSchema({ now: () => NOW });

/** Trame nominale ; chaque test n'altère que ce qu'il éprouve. */
function frame(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    deviceTime: '2026-08-10T11:59:30.000Z',
    lat: 13.51,
    lon: 2.11,
    speedKmh: 42.5,
    headingDeg: 90,
    hdop: 1.2,
    batteryPct: 80,
    ignition: true,
    seq: 17,
    ...overrides,
  };
}

describe('trame nominale', () => {
  it('accepte une trame complète et convertit son horodatage', () => {
    const parsed = schema.safeParse(frame());

    expect(parsed.success).toBe(true);
    expect(parsed.data?.deviceTime).toEqual(new Date('2026-08-10T11:59:30.000Z'));
  });

  /** Un terminal d'entrée de gamme ne mesure ni le cap ni la dilution. */
  it("n'exige que l'horodatage et la position", () => {
    const parsed = schema.safeParse({
      deviceTime: '2026-08-10T11:59:30.000Z',
      lat: 13.51,
      lon: 2.11,
    });

    expect(parsed.success).toBe(true);
  });

  it('tolère les champs absents renvoyés à null', () => {
    expect(schema.safeParse(frame({ speedKmh: null, batteryPct: null })).success).toBe(true);
  });

  it('accepte un décalage horaire explicite', () => {
    const parsed = schema.safeParse(frame({ deviceTime: '2026-08-10T13:59:30.000+02:00' }));

    expect(parsed.success).toBe(true);
    expect(parsed.data?.deviceTime.toISOString()).toBe('2026-08-10T11:59:30.000Z');
  });

  /** Sans fuseau, l'horodatage est ambigu — donc inexploitable. */
  it('refuse un horodatage sans fuseau', () => {
    expect(schema.safeParse(frame({ deviceTime: '2026-08-10T11:59:30' })).success).toBe(false);
  });
});

describe('fenêtre de fraîcheur (PRD.md §2 F1)', () => {
  it('accepte une trame de 47 heures — une coupure longue reste rattrapable', () => {
    const old = new Date(NOW.getTime() - 47 * 3_600_000).toISOString();

    expect(schema.safeParse(frame({ deviceTime: old })).success).toBe(true);
  });

  it('refuse au-delà de 48 heures', () => {
    const tooOld = new Date(NOW.getTime() - POSITION_MAX_AGE_MS - 1_000).toISOString();

    expect(schema.safeParse(frame({ deviceTime: tooOld })).success).toBe(false);
  });

  it('tolère une horloge en avance de quelques minutes', () => {
    const slightlyAhead = new Date(NOW.getTime() + 4 * 60_000).toISOString();

    expect(schema.safeParse(frame({ deviceTime: slightlyAhead })).success).toBe(true);
  });

  /**
   * Au-delà, l'horodatage ne fait plus foi : il fausserait l'ordre de
   * l'historique et le cache de dernière position, que rien ne pourrait ensuite
   * corriger.
   */
  it('refuse une trame franchement dans le futur', () => {
    const ahead = new Date(NOW.getTime() + POSITION_MAX_SKEW_MS + 60_000).toISOString();

    expect(schema.safeParse(frame({ deviceTime: ahead })).success).toBe(false);
  });
});

describe('plausibilité', () => {
  it.each([
    ['latitude hors bornes', { lat: 91 }],
    ['longitude hors bornes', { lon: 181 }],
    ['latitude absente', { lat: undefined }],
    ['coordonnée textuelle', { lat: '13.51' }],
  ])('refuse une %s', (_label, overrides) => {
    expect(schema.safeParse(frame(overrides)).success).toBe(false);
  });

  /** 0,0 est la valeur qu'émet un récepteur sans fix, pas une position. */
  it('refuse la position nulle', () => {
    expect(schema.safeParse(frame({ lat: 0, lon: 0 })).success).toBe(false);
    expect(schema.safeParse(frame({ lat: 0, lon: 2.11 })).success).toBe(true);
  });

  it('refuse une vitesse au-delà de 300 km/h ou négative', () => {
    expect(schema.safeParse(frame({ speedKmh: 301 })).success).toBe(false);
    expect(schema.safeParse(frame({ speedKmh: -1 })).success).toBe(false);
    expect(schema.safeParse(frame({ speedKmh: 299 })).success).toBe(true);
  });

  it.each([
    ['cap', { headingDeg: 360 }],
    ['batterie', { batteryPct: 101 }],
    ['dilution', { hdop: -0.1 }],
    ['numéro de séquence', { seq: -1 }],
  ])('refuse un %s hors bornes', (_label, overrides) => {
    expect(schema.safeParse(frame(overrides)).success).toBe(false);
  });

  /**
   * Un champ inconnu trahit une faute de frappe (`lattitude`) ou un firmware
   * qui ne parle pas le même protocole. Mieux vaut le voir en `dead_letter`
   * que d'écrire une position amputée sans le savoir.
   */
  it('refuse un champ inconnu', () => {
    expect(schema.safeParse(frame({ lattitude: 13.5 })).success).toBe(false);
  });

  it('nomme le champ fautif, pour que le rebut soit exploitable', () => {
    const parsed = schema.safeParse(frame({ batteryPct: 300 }));

    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.path).toEqual(['batteryPct']);
  });
});

describe('fenêtre glissante', () => {
  /**
   * L'horloge est relue à chaque validation : figée à l'import, la fenêtre
   * dériverait d'une heure par heure de service.
   */
  it('suit le temps qui passe', () => {
    let clock = new Date('2026-08-10T12:00:00.000Z');
    const sliding = createPositionFrameSchema({ now: () => clock });
    const trame = frame({ deviceTime: '2026-08-10T11:00:00.000Z' });

    expect(sliding.safeParse(trame).success).toBe(true);

    clock = new Date('2026-08-13T12:00:00.000Z');
    expect(sliding.safeParse(trame).success).toBe(false);
  });
});
