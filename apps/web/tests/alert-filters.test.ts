import type { AlertView } from '@sentinel/shared';
import { describe, expect, it } from 'vitest';

import {
  ACTIVE_ONLY,
  ALERTS_PAGE_SIZE,
  isFiltered,
  mostUrgent,
  sortForConsole,
  toQuery,
} from '../lib/alerts/filters';
import { alertKeys, isActiveListKey } from '../lib/api/alerts';

function alert(over: Partial<AlertView>): AlertView {
  return {
    id: 'a',
    type: 'PERTE_COMM',
    vehicleId: '22222222-0000-4000-8000-000000000001',
    severity: 'HAUTE',
    status: 'ACTIVE',
    triggeredAt: '2026-08-30T10:00:00.000Z',
    context: {},
    ackById: null,
    ackAt: null,
    resolvedAt: null,
    resolution: null,
    ...over,
  };
}

describe('toQuery', () => {
  it('n’envoie que les filtres choisis', () => {
    expect(toQuery(ACTIVE_ONLY)).toEqual({ status: 'ACTIVE', limit: ALERTS_PAGE_SIZE });
  });

  it('n’envoie aucun état pour « toutes »', () => {
    // « Toutes » est l'absence de filtre côté serveur, pas un état de plus.
    expect(toQuery({ status: 'TOUTES', severity: 'URGENTE', type: null })).toEqual({
      severity: 'URGENTE',
      limit: ALERTS_PAGE_SIZE,
    });
  });
});

describe('isFiltered', () => {
  it('distingue « rien à traiter » de « rien qui corresponde »', () => {
    expect(isFiltered(ACTIVE_ONLY)).toBe(false);
    expect(isFiltered({ ...ACTIVE_ONLY, type: 'PERTE_COMM' })).toBe(true);
    expect(isFiltered({ ...ACTIVE_ONLY, status: 'RESOLUE' })).toBe(true);
  });
});

describe('sortForConsole', () => {
  it('classe par urgence avant l’heure', () => {
    /*
     * Le serveur rend les plus récentes, ce qui est le bon ordre pour une page
     * et le mauvais pour une console : une entrée en zone interdite d'il y a
     * trois minutes passe avant une batterie faible d'il y a une minute.
     */
    const recent = alert({
      id: 'batterie',
      severity: 'BASSE',
      triggeredAt: '2026-08-30T10:09:00.000Z',
    });
    const grave = alert({
      id: 'zone',
      severity: 'URGENTE',
      triggeredAt: '2026-08-30T10:07:00.000Z',
    });

    expect(sortForConsole([recent, grave]).map((entry) => entry.id)).toEqual(['zone', 'batterie']);
  });

  it('à sévérité égale, la plus récente d’abord', () => {
    // C'est celle dont l'opérateur n'a pas encore connaissance.
    const vieille = alert({ id: 'vieille', triggeredAt: '2026-08-30T09:00:00.000Z' });
    const neuve = alert({ id: 'neuve', triggeredAt: '2026-08-30T10:00:00.000Z' });

    expect(sortForConsole([vieille, neuve]).map((entry) => entry.id)).toEqual(['neuve', 'vieille']);
  });

  it('ne modifie pas la liste reçue', () => {
    // Elle vient du cache de requêtes : la trier sur place réordonnerait la
    // donnée que d'autres écrans lisent.
    const alerts = [alert({ id: 'a', severity: 'BASSE' }), alert({ id: 'b', severity: 'URGENTE' })];
    sortForConsole(alerts);

    expect(alerts.map((entry) => entry.id)).toEqual(['a', 'b']);
  });
});

describe('mostUrgent', () => {
  it('rend l’alerte que le bandeau doit montrer', () => {
    const alerts = [
      alert({ id: 'a', severity: 'NORMALE' }),
      alert({ id: 'b', severity: 'URGENTE' }),
    ];

    expect(mostUrgent(alerts)?.id).toBe('b');
  });

  it('rend null sans alerte', () => {
    expect(mostUrgent([])).toBeNull();
  });
});

describe('clé de la liste à traiter', () => {
  it('reconnaît l’entrée partagée par le bandeau et la console', () => {
    // C'est elle que le pont temps réel met à jour trait pour trait, et qu'il
    // doit donc s'abstenir d'invalider juste après.
    expect(isActiveListKey(alertKeys.list(ACTIVE_ONLY))).toBe(true);
  });

  it('ne reconnaît aucune liste filtrée', () => {
    expect(isActiveListKey(alertKeys.list({ ...ACTIVE_ONLY, severity: 'URGENTE' }))).toBe(false);
    expect(isActiveListKey(alertKeys.list({ ...ACTIVE_ONLY, status: 'TOUTES' }))).toBe(false);
    expect(isActiveListKey(alertKeys.lists())).toBe(false);
  });
});
