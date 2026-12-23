// `SORTIE_DE_ZONE` et `ENTREE_ZONE_INTERDITE` (TASKS.md 5.3, 5.7).
//
// Les deux garde-fous de PRD.md §2 F5 sont éprouvés séparément : l'hystérésis
// de 200 m — un véhicule à 150 m dehors ne sort pas — et la confirmation sur
// deux positions — un point aberrant isolé ne décide de rien. Un test où les
// deux protègent en même temps ne dirait pas laquelle a joué.

import { describe, expect, it } from 'vitest';

import { ZONE_CROSSING_DEFAULTS, entreeZoneInterditeRule, sortieDeZoneRule } from '../src/index';
import type { TrackPoint } from '../src/index';
import {
  ZONE_INTERDITE_ID,
  ZONE_OPS_ID,
  ctx,
  minutesFromNow,
  point,
  track,
  zone,
} from './rules-fixtures';

const params = ZONE_CROSSING_DEFAULTS;

/** Position lue à `minutes` dans le passé, à `signedDistanceM` de la zone autorisée. */
const inOps = (minutes: number, signedDistanceM: number): TrackPoint =>
  point({ deviceTime: minutesFromNow(-minutes) }, [zone({ signedDistanceM })]);

/** Idem, relativement à la zone interdite. */
const inForbidden = (
  minutes: number,
  signedDistanceM: number,
  geofenceId = ZONE_INTERDITE_ID,
): TrackPoint =>
  point({ deviceTime: minutesFromNow(-minutes) }, [
    zone({ geofenceId, kind: 'INTERDITE', name: 'Berge du fleuve', signedDistanceM }),
  ]);

const leaving = (recent: readonly TrackPoint[]) =>
  sortieDeZoneRule.onPosition?.(ctx, track(recent), params) ?? null;

const entering = (recent: readonly TrackPoint[]) =>
  entreeZoneInterditeRule.onPosition?.(ctx, track(recent), params) ?? null;

describe('SORTIE_DE_ZONE — cas nominal', () => {
  it('ne déclenche pas sur un véhicule au cœur de sa zone', () => {
    expect(leaving([inOps(0, 4_000), inOps(1, 4_100)])).toBeNull();
  });

  it('déclenche sur deux positions franchement dehors', () => {
    const decision = leaving([inOps(0, -800), inOps(1, -500)]);

    expect(decision?.type).toBe('SORTIE_DE_ZONE');
    expect(decision?.severity).toBe('HAUTE');
    expect(decision?.evidence['geofenceId']).toBe(ZONE_OPS_ID);
    expect(decision?.evidence['distanceOutsideM']).toBe(800);
  });

  /**
   * Le franchissement a lieu au premier des points confirmants ; la seconde
   * position ne fait que l'établir.
   */
  it("date l'alerte du premier point confirmant", () => {
    const decision = leaving([inOps(0, -800), inOps(4, -500)]);

    expect(decision?.triggeredAt).toEqual(minutesFromNow(-4));
  });

  /**
   * Le seed ne donne de zone autorisée qu'à une compagnie sur trois : sans
   * cette garde, toute la flotte du poste de commandement sortirait de zone en
   * permanence.
   */
  it('ne déclenche pas sans zone autorisée applicable', () => {
    expect(leaving([point({}, []), point({}, [])])).toBeNull();
  });

  /**
   * « Dehors » veut dire dehors de toutes les zones autorisées : passer de
   * l'une à l'autre reste dans le dispositif.
   */
  it("ne déclenche pas tant qu'une autre zone autorisée contient le véhicule", () => {
    const both = (far: number, near: number): TrackPoint =>
      point({}, [
        zone({ signedDistanceM: far }),
        zone({
          geofenceId: 'aaaaaaaa-0000-4000-8000-000000000001',
          name: 'Zone voisine',
          signedDistanceM: near,
        }),
      ]);

    expect(leaving([both(-3_000, 900), both(-2_800, 700)])).toBeNull();
  });
});

describe('SORTIE_DE_ZONE — hystérésis et bruit GPS', () => {
  /**
   * Un véhicule stationné sur la limite oscille de quelques mètres à chaque
   * trame. Sans marge, il franchirait la frontière des dizaines de fois par
   * heure.
   */
  it('ne déclenche pas sur une dérive de quelques mètres', () => {
    expect(leaving([inOps(0, -8), inOps(1, -3)])).toBeNull();
  });

  it("ne déclenche pas juste en deçà de l'hystérésis", () => {
    expect(leaving([inOps(0, -199), inOps(1, -199)])).toBeNull();
  });

  it("ne déclenche pas à l'hystérésis exacte", () => {
    expect(leaving([inOps(0, -200), inOps(1, -200)])).toBeNull();
  });

  it("déclenche un mètre au-delà de l'hystérésis", () => {
    expect(leaving([inOps(0, -201), inOps(1, -201)])).not.toBeNull();
  });

  /**
   * Le second garde-fou : réflexion multitrajet, saut de constellation — une
   * position aberrante projette le véhicule à des kilomètres le temps d'une
   * trame. Un point isolé ne décide de rien.
   */
  it('ne déclenche pas sur un point aberrant isolé', () => {
    expect(leaving([inOps(0, -5_000), inOps(1, 3_200)])).toBeNull();
  });

  it("s'abstient quand la trace est plus courte que la confirmation demandée", () => {
    expect(leaving([inOps(0, -5_000)])).toBeNull();
  });

  it('respecte une confirmation reconfigurée', () => {
    const recent = [inOps(0, -900), inOps(1, -800), inOps(2, 400)];

    expect(
      sortieDeZoneRule.onPosition?.(ctx, track(recent), { ...params, confirmations: 3 }),
    ).toBeNull();
    expect(
      sortieDeZoneRule.onPosition?.(ctx, track(recent), { ...params, confirmations: 2 }),
    ).not.toBeNull();
  });
});

describe('SORTIE_DE_ZONE — trames en retard', () => {
  /**
   * La fenêtre est ordonnée par `deviceTime` décroissant, jamais par ordre
   * d'arrivée : un lot différé qui remonte des points hors zone vieux d'une
   * demi-heure ne doit pas passer pour la position courante.
   *
   * Ici la trace, remise dans l'ordre, montre un véhicule rentré dans sa zone :
   * les points hors zone sont derrière lui.
   */
  it('ne déclenche pas sur des points anciens remontés après coup', () => {
    expect(leaving([inOps(0, 2_500), inOps(30, -4_000), inOps(31, -3_900)])).toBeNull();
  });

  /**
   * Symétrique : deux points hors zone consécutifs restent une sortie, même
   * arrivés en retard. Elle est simplement datée de quand elle a eu lieu.
   */
  it('reconnaît une sortie ancienne et la date correctement', () => {
    const decision = leaving([inOps(30, -4_000), inOps(31, -3_900)]);

    expect(decision?.triggeredAt).toEqual(minutesFromNow(-31));
  });
});

describe('ENTREE_ZONE_INTERDITE', () => {
  it('ne déclenche pas hors de la zone', () => {
    expect(entering([inForbidden(0, -1_200), inForbidden(1, -900)])).toBeNull();
  });

  it('déclenche sur deux positions franchement dedans', () => {
    const decision = entering([inForbidden(0, 450), inForbidden(1, 320)]);

    expect(decision?.type).toBe('ENTREE_ZONE_INTERDITE');
    expect(decision?.severity).toBe('URGENTE');
    expect(decision?.evidence['depthInsideM']).toBe(450);
  });

  /** L'hystérésis joue des deux côtés : il faut être à 200 m dedans, pas sur le bord. */
  it("ne déclenche pas à l'hystérésis exacte", () => {
    expect(entering([inForbidden(0, 200), inForbidden(1, 200)])).toBeNull();
  });

  it("déclenche un mètre au-delà de l'hystérésis", () => {
    expect(entering([inForbidden(0, 201), inForbidden(1, 201)])).not.toBeNull();
  });

  it('ne déclenche pas sur un point aberrant isolé', () => {
    expect(entering([inForbidden(0, 900), inForbidden(1, -600)])).toBeNull();
  });

  /**
   * Deux zones interdites mitoyennes, franchies l'une après l'autre, ne se
   * confirment pas l'une l'autre : sans égalité d'identifiant, longer une
   * frontière commune déclencherait sans qu'aucune zone ait été pénétrée.
   */
  it('exige que la confirmation porte sur la même zone', () => {
    const other = 'bbbbbbbb-0000-4000-8000-000000000002';

    expect(entering([inForbidden(0, 400), inForbidden(1, 400, other)])).toBeNull();
  });

  it('ne déclenche pas sur un véhicule retiré du service', () => {
    const recent = [inForbidden(0, 900), inForbidden(1, 900)];

    expect(
      entreeZoneInterditeRule.onPosition?.(ctx, track(recent, { isActive: false }), params),
    ).toBeNull();
  });
});
