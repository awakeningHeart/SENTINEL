import type { FleetVehicle, VehicleType } from '@sentinel/shared';
import { describe, expect, it } from 'vitest';

import {
  NO_FILTERS,
  applyFilters,
  countByStatus,
  isFiltered,
  normalize,
  sortForDisplay,
  toggle,
} from '../lib/fleet/filters';

const MINUTE = 60_000;

function vehicle(
  callSign: string,
  options: { ageMs?: number | null; type?: VehicleType; unitId?: string; isActive?: boolean } = {},
): FleetVehicle {
  const ageMs = options.ageMs === undefined ? 10_000 : options.ageMs;

  return {
    vehicleId: `id-${callSign}`,
    callSign,
    type: options.type ?? 'CAMION',
    unitId: options.unitId ?? 'unite-a',
    maxSpeedKmh: 90,
    isActive: options.isActive ?? true,
    // Volontairement faux : le filtre doit recalculer, pas croire l'instantané.
    status: 'EN_LIGNE',
    lastPosition:
      ageMs === null
        ? null
        : {
            lat: 13.51,
            lon: 2.11,
            deviceTime: '2026-08-29T10:00:00.000Z',
            serverTime: '2026-08-29T10:00:00.000Z',
            ageMs,
            receivedAgeMs: ageMs,
            speedKmh: 40,
            headingDeg: 90,
            batteryPct: 70,
            ignition: true,
          },
  };
}

const callSigns = (vehicles: readonly FleetVehicle[]): string[] => vehicles.map((v) => v.callSign);

describe('normalize', () => {
  it('efface accents, casse et espaces de bordure', () => {
    // Un opérateur qui tape vite ne met pas les accents.
    expect(normalize('  CITÉRNE ')).toBe('citerne');
    expect(normalize('Ambulance')).toBe('ambulance');
  });

  it('laisse intact un texte déjà réduit', () => {
    expect(normalize('nia-01')).toBe('nia-01');
  });
});

describe('applyFilters', () => {
  const fleet = [
    vehicle('NIA-01', { type: 'CAMION' }),
    vehicle('NIA-02', { type: 'CITERNE', ageMs: 7 * MINUTE }),
    vehicle('TIL-01', { type: 'AMBULANCE', unitId: 'unite-b' }),
    vehicle('TIL-02', { ageMs: null }),
  ];

  it('sans filtre, rend la flotte entière', () => {
    expect(applyFilters(fleet, NO_FILTERS, 0)).toHaveLength(4);
  });

  it('cherche dans l’indicatif, sans casse ni accent', () => {
    expect(callSigns(applyFilters(fleet, { ...NO_FILTERS, search: 'nia' }, 0))).toEqual([
      'NIA-01',
      'NIA-02',
    ]);
    expect(callSigns(applyFilters(fleet, { ...NO_FILTERS, search: '  TIL-01 ' }, 0))).toEqual([
      'TIL-01',
    ]);
  });

  it('filtre sur le statut **recalculé**, pas sur celui de l’instantané', () => {
    // Les quatre lignes portent `status: 'EN_LIGNE'`. Sans recalcul, filtrer
    // sur RETARD ne remonterait rien — et la liste divergerait de la carte.
    const retard = applyFilters(fleet, { ...NO_FILTERS, statuses: ['RETARD'] }, 0);
    expect(callSigns(retard)).toEqual(['NIA-02']);

    // Six minutes plus tard, tout ce qui roulait a basculé — et NIA-02, à
    // treize minutes, est toujours en RETARD : il lui en faut vingt pour être
    // déclaré perdu.
    const plusTard = applyFilters(fleet, { ...NO_FILTERS, statuses: ['RETARD'] }, 6 * MINUTE);
    expect(callSigns(plusTard)).toEqual(['NIA-01', 'NIA-02', 'TIL-01']);

    // Vingt-cinq minutes sans nouvelle réponse : la flotte entière est
    // déclarée perdue. Ce n'est pas un défaut, c'est la conduite honnête —
    // rien ne prouve qu'un de ces véhicules émet encore. C'est aussi ce qui
    // rend le flux temps réel de la tâche 7.6 nécessaire plutôt que confortable.
    const perdus = applyFilters(fleet, { ...NO_FILTERS, statuses: ['PERDU'] }, 25 * MINUTE);
    expect(callSigns(perdus)).toEqual(['NIA-01', 'NIA-02', 'TIL-01', 'TIL-02']);
  });

  it('classe en PERDU le véhicule jamais vu', () => {
    const perdus = applyFilters(fleet, { ...NO_FILTERS, statuses: ['PERDU'] }, 0);
    expect(callSigns(perdus)).toEqual(['TIL-02']);
  });

  it('filtre sur le type et sur l’unité', () => {
    expect(callSigns(applyFilters(fleet, { ...NO_FILTERS, types: ['CITERNE'] }, 0))).toEqual([
      'NIA-02',
    ]);
    expect(callSigns(applyFilters(fleet, { ...NO_FILTERS, unitIds: ['unite-b'] }, 0))).toEqual([
      'TIL-01',
    ]);
  });

  it('combine les critères', () => {
    const found = applyFilters(
      fleet,
      { ...NO_FILTERS, search: 'nia', types: ['CAMION'], statuses: ['EN_LIGNE'] },
      0,
    );
    expect(callSigns(found)).toEqual(['NIA-01']);
  });

  it('traite une liste vide comme « tout », jamais comme « rien »', () => {
    // Décocher le dernier statut doit rendre la flotte entière : l'inverse
    // produit un panneau vide qui se lit « aucun véhicule ».
    expect(applyFilters(fleet, { ...NO_FILTERS, statuses: [], types: [] }, 0)).toHaveLength(4);
  });
});

describe('countByStatus', () => {
  it('compte la flotte entière, statut recalculé', () => {
    const fleet = [
      vehicle('A'),
      vehicle('B', { ageMs: 7 * MINUTE }),
      vehicle('C', { ageMs: null }),
      vehicle('D', { isActive: false }),
    ];

    expect(countByStatus(fleet, 0)).toEqual({ EN_LIGNE: 1, RETARD: 1, PERDU: 1, PANNE: 1 });
  });

  it('rend un zéro pour chaque statut absent', () => {
    // Les compteurs servent à retrouver ce qu'on ne voit plus : une clé
    // manquante afficherait « undefined » à côté d'un filtre.
    expect(countByStatus([], 0)).toEqual({ EN_LIGNE: 0, RETARD: 0, PERDU: 0, PANNE: 0 });
  });
});

describe('sortForDisplay', () => {
  it('trie les indicatifs en tenant compte des nombres', () => {
    // Un tri de chaînes placerait NIA-10 avant NIA-2.
    const sorted = sortForDisplay([vehicle('NIA-10'), vehicle('NIA-2'), vehicle('NIA-1')]);
    expect(callSigns(sorted)).toEqual(['NIA-1', 'NIA-2', 'NIA-10']);
  });

  it('ne modifie pas la liste reçue', () => {
    const fleet = [vehicle('B'), vehicle('A')];
    sortForDisplay(fleet);
    expect(callSigns(fleet)).toEqual(['B', 'A']);
  });
});

describe('état des filtres', () => {
  it('reconnaît un filtre actif', () => {
    expect(isFiltered(NO_FILTERS)).toBe(false);
    expect(isFiltered({ ...NO_FILTERS, search: '   ' })).toBe(false);
    expect(isFiltered({ ...NO_FILTERS, search: 'nia' })).toBe(true);
    expect(isFiltered({ ...NO_FILTERS, statuses: ['PERDU'] })).toBe(true);
  });

  it('ajoute puis retire une valeur', () => {
    expect(toggle<string>([], 'a')).toEqual(['a']);
    expect(toggle(['a', 'b'], 'a')).toEqual(['b']);
  });
});
