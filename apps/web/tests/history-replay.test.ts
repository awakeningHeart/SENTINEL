import type { PositionPoint } from '@sentinel/shared';
import { describe, expect, it } from 'vitest';

import {
  REPLAY_MAX_GAP_MS,
  SPEEDS,
  advance,
  buildTrack,
  frameAt,
  progress,
} from '../lib/history/replay';

const T0 = Date.parse('2026-08-30T10:00:00.000Z');

function point(offsetMs: number, over: Partial<PositionPoint> = {}): PositionPoint {
  return {
    deviceTime: new Date(T0 + offsetMs).toISOString(),
    serverTime: new Date(T0 + offsetMs + 1_000).toISOString(),
    lat: 13.5,
    lon: 2.1,
    speedKmh: 40,
    headingDeg: 90,
    hdop: 1,
    batteryPct: 80,
    ignition: true,
    seq: null,
    ...over,
  };
}

/** Une trace de deux points distants de dix secondes et de 0,1° en longitude. */
function pair(gapMs = 10_000) {
  const track = buildTrack([point(0, { lon: 2.0 }), point(gapMs, { lon: 2.1 })]);
  if (track === null) throw new Error('trace vide');

  return track;
}

describe('buildTrack', () => {
  it('rétablit l’ordre chronologique', () => {
    /*
     * L'API rend bien la trace par `device_time` croissant, mais tout le rejeu
     * repose sur cette propriété : une seule inversion suffirait à faire
     * reculer le marqueur, et le rejeu deviendrait faux sans planter.
     */
    const track = buildTrack([point(20_000), point(0), point(10_000)]);

    expect(track?.points.map((entry) => entry.atMs)).toEqual([T0, T0 + 10_000, T0 + 20_000]);
    expect(track?.startMs).toBe(T0);
    expect(track?.endMs).toBe(T0 + 20_000);
  });

  it('écarte un horodatage illisible', () => {
    // Un `NaN` contaminerait toute l'arithmétique du curseur.
    const track = buildTrack([point(0), point(10_000, { deviceTime: 'jamais' })]);

    expect(track?.points).toHaveLength(1);
  });

  it('rend null pour une fenêtre sans trame', () => {
    // Ce n'est pas une erreur : c'est un véhicule qui n'a rien émis.
    expect(buildTrack([])).toBeNull();
  });
});

describe('frameAt', () => {
  it('interpole entre deux trames rapprochées', () => {
    // Deux positions séparées de dix secondes décrivent un déplacement continu :
    // les relier donne un mouvement fidèle.
    const frame = frameAt(pair(), T0 + 5_000);

    expect(frame.lon).toBeCloseTo(2.05, 6);
    expect(frame.holding).toBe(false);
    expect(frame.index).toBe(0);
  });

  it('n’interpole pas à travers un trou de liaison', () => {
    /*
     * La décision centrale du module : faire glisser le marqueur à travers une
     * demi-heure de silence montrerait un véhicule suivi pendant une coupure,
     * c'est-à-dire une trajectoire inventée.
     */
    const track = pair(REPLAY_MAX_GAP_MS * 10);
    const frame = frameAt(track, T0 + REPLAY_MAX_GAP_MS * 5);

    expect(frame.lon).toBe(2.0);
    expect(frame.holding).toBe(true);
    expect(frame.ageMs).toBe(REPLAY_MAX_GAP_MS * 5);
  });

  it('ne crie pas au trou pour une avance de quelques secondes', () => {
    // Un marqueur annoncé « figé » deux secondes après chaque trame ne voudrait
    // plus rien dire.
    const track = pair(REPLAY_MAX_GAP_MS * 10);

    expect(frameAt(track, T0 + 3_000).holding).toBe(false);
  });

  it('ne moyenne jamais un cap', () => {
    /*
     * Le cap est celui du point de départ du segment : interpoler entre 350° et
     * 10° donnerait 180°, l'exact opposé du mouvement.
     */
    const track = buildTrack([point(0, { headingDeg: 350 }), point(10_000, { headingDeg: 10 })]);
    const frame = frameAt(track as NonNullable<typeof track>, T0 + 5_000);

    expect(frame.headingDeg).toBe(350);
  });

  it('tient les bornes sans faire disparaître le marqueur', () => {
    // Une fenêtre d'une heure peut ne contenir que dix minutes de trames : le
    // véhicule était bien quelque part le reste du temps.
    const track = pair();

    expect(frameAt(track, T0 - 60_000).lon).toBe(2.0);
    expect(frameAt(track, T0 + 3_600_000).lon).toBe(2.1);
  });

  it('marque la fin de trace comme figée passé le seuil', () => {
    // Le véhicule a cessé d'émettre avant la fin de la fenêtre : la position
    // n'est plus mesurée, elle est maintenue.
    const track = pair();
    const frame = frameAt(track, T0 + 10_000 + REPLAY_MAX_GAP_MS + 1);

    expect(frame.holding).toBe(true);
  });

  it('trouve le bon segment sur une trace longue', () => {
    // La recherche est dichotomique : un décalage d'un rang se verrait ici.
    const points = Array.from({ length: 500 }, (_, index) => point(index * 10_000));
    const track = buildTrack(points);

    expect(frameAt(track as NonNullable<typeof track>, T0 + 250 * 10_000 + 4_000).index).toBe(250);
  });
});

describe('advance', () => {
  it('multiplie le temps réel par la vitesse', () => {
    const { atMs } = advance(T0, 100, 60, T0 + 3_600_000);

    expect(atMs).toBe(T0 + 6_000);
  });

  it('s’arrête net sur la fin', () => {
    // Jamais au-delà : un curseur qui dépasse la borne rendrait un pourcentage
    // supérieur à cent et un marqueur collé hors de la trace.
    const result = advance(T0, 10_000, 60, T0 + 1_000);

    expect(result).toEqual({ atMs: T0 + 1_000, finished: true });
  });

  it('ignore un temps écoulé négatif', () => {
    // Une horloge qui recule — mise à l'heure du poste — ne doit pas faire
    // reculer le rejeu.
    expect(advance(T0, -5_000, 1, T0 + 1_000).atMs).toBe(T0);
  });

  it('couvre les vitesses du PRD, de ×1 à ×60', () => {
    expect(SPEEDS[0]).toBe(1);
    expect(SPEEDS.at(-1)).toBe(60);
  });
});

describe('progress', () => {
  it('rend une fraction bornée', () => {
    expect(progress(T0 + 500, T0, T0 + 1_000)).toBe(0.5);
    expect(progress(T0 - 100, T0, T0 + 1_000)).toBe(0);
    expect(progress(T0 + 5_000, T0, T0 + 1_000)).toBe(1);
  });

  it('rend zéro sur une trace instantanée', () => {
    // Un seul point : la division par la durée serait une division par zéro.
    expect(progress(T0, T0, T0)).toBe(0);
  });
});
