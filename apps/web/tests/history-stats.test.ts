import type { PositionsStats, Stop } from '@sentinel/shared';
import { describe, expect, it } from 'vitest';

import { fallbackFilename } from '../lib/history/download';
import { coverageOf, isEmpty, stopStart } from '../lib/history/stats';
import { filenameFrom } from '../lib/api/client';

function stats(over: Partial<PositionsStats> = {}): PositionsStats {
  return {
    vehicleId: '11111111-0000-4000-8000-000000000001',
    from: '2026-08-30T00:00:00.000Z',
    to: '2026-08-31T00:00:00.000Z',
    pointCount: 120,
    firstAt: '2026-08-30T08:00:00.000Z',
    lastAt: '2026-08-30T10:00:00.000Z',
    distanceM: 42_000,
    avgSpeedKmh: 38,
    maxSpeedKmh: 92,
    stoppedMs: 1_800_000,
    movingMs: 5_400_000,
    stops: [],
    ...over,
  };
}

const stop: Stop = {
  from: '2026-08-30T09:00:00.000Z',
  to: '2026-08-30T09:20:00.000Z',
  durationMs: 1_200_000,
  lat: 13.51,
  lon: 2.11,
};

describe('coverageOf', () => {
  it('compare la trace à la fenêtre demandée', () => {
    /*
     * Deux heures de trace dans une fenêtre de vingt-quatre : le rapport doit
     * être écrit, sans quoi « 30 min à l'arrêt » se lirait comme un bilan de la
     * journée alors qu'il ne porte que sur les deux heures documentées.
     */
    const coverage = coverageOf(stats());

    expect(coverage.coveredMs).toBe(2 * 60 * 60 * 1_000);
    expect(coverage.windowMs).toBe(24 * 60 * 60 * 1_000);
    expect(coverage.partial).toBe(true);
  });

  it('ne crie pas au trou pour quelques secondes manquantes', () => {
    // Une trace qui commence dix secondes après le début d'une fenêtre d'une
    // heure la couvre, pour ce qui intéresse un lecteur.
    const coverage = coverageOf(
      stats({
        from: '2026-08-30T09:00:00.000Z',
        to: '2026-08-30T10:00:00.000Z',
        firstAt: '2026-08-30T09:00:10.000Z',
        lastAt: '2026-08-30T10:00:00.000Z',
      }),
    );

    expect(coverage.partial).toBe(false);
  });

  it('reste à zéro quand rien n’a été mesuré', () => {
    const coverage = coverageOf(stats({ firstAt: null, lastAt: null, pointCount: 0 }));

    expect(coverage.coveredMs).toBe(0);
    expect(coverage.ratio).toBe(0);
  });

  it('ne dépasse jamais la fenêtre', () => {
    // Le serveur résout la fenêtre à sa façon ; une trace qui déborderait d'une
    // milliseconde ne doit pas afficher « 101 % ».
    const coverage = coverageOf(
      stats({
        from: '2026-08-30T09:00:00.000Z',
        to: '2026-08-30T10:00:00.000Z',
        firstAt: '2026-08-30T08:00:00.000Z',
        lastAt: '2026-08-30T11:00:00.000Z',
      }),
    );

    expect(coverage.ratio).toBe(1);
  });
});

describe('isEmpty', () => {
  it('distingue « rien de mesuré » d’un véhicule immobile', () => {
    // Afficher « 0 km » et « 0 km/h » ferait passer un silence pour un
    // stationnement.
    expect(isEmpty(stats({ pointCount: 0 }))).toBe(true);
    expect(isEmpty(stats({ distanceM: 0, avgSpeedKmh: 0 }))).toBe(false);
  });
});

describe('stopStart', () => {
  it('rend l’instant de début, celui où placer le curseur', () => {
    expect(stopStart(stop)).toBe(Date.parse('2026-08-30T09:00:00.000Z'));
  });

  it('rend zéro sur un horodatage illisible plutôt qu’un NaN', () => {
    // Un `NaN` passé au curseur de rejeu contaminerait toute son arithmétique.
    expect(stopStart({ ...stop, from: 'jamais' })).toBe(0);
  });
});

describe('nom du fichier exporté', () => {
  it('lit le nom que le serveur a choisi', () => {
    // C'est lui qui connaît l'indicatif et les bornes réellement appliquées.
    expect(
      filenameFrom('attachment; filename="sentinel-NIA-01-20260830T080000-20260830T100000.csv"'),
    ).toBe('sentinel-NIA-01-20260830T080000-20260830T100000.csv');
  });

  it('préfère la forme encodée quand elle est présente', () => {
    // RFC 6266 : les serveurs ajoutent `filename*=` pour les caractères
    // accentués, et c'est la forme la plus fidèle.
    expect(
      filenameFrom('attachment; filename="trace.csv"; filename*=UTF-8\'\'trace-arri%C3%A8re.csv'),
    ).toBe('trace-arrière.csv');
  });

  it('rend null sans en-tête exploitable', () => {
    expect(filenameFrom(null)).toBeNull();
    expect(filenameFrom('attachment')).toBeNull();
  });

  it('construit un repli utilisable quand l’en-tête manque', () => {
    /*
     * Un proxy peut manger l'en-tête. Un fichier nommé approximativement vaut
     * mieux qu'un « download » sans extension, que le système d'exploitation ne
     * saura pas ouvrir.
     */
    const name = fallbackFilename(
      'NIA/01',
      { from: '2026-08-30T08:00:00.000Z', to: '2026-08-30T10:00:00.000Z' },
      'kml',
    );

    // Même forme que celle du serveur (`exportFilename`) : les deux-points sont
    // retirés, les tirets de date restent, et les caractères interdits dans un
    // nom de fichier sont remplacés.
    expect(name).toBe('sentinel-NIA_01-2026-08-30T080000-2026-08-30T100000.kml');
  });
});
