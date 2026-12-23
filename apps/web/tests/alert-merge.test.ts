import type { AlertStatusEvent, AlertView, AlertsPage } from '@sentinel/shared';
import { describe, expect, it } from 'vitest';

import { applyNewAlert, applyStatusChange, statusEventOf } from '../lib/alerts/merge';

function alert(over: Partial<AlertView> = {}): AlertView {
  return {
    id: '11111111-0000-4000-8000-000000000001',
    type: 'PERTE_COMM',
    vehicleId: '22222222-0000-4000-8000-000000000001',
    severity: 'HAUTE',
    status: 'ACTIVE',
    triggeredAt: '2026-08-30T10:00:00.000Z',
    context: { callSign: 'NIA-01' },
    ackById: null,
    ackAt: null,
    resolvedAt: null,
    resolution: null,
    ...over,
  };
}

const page = (alerts: readonly AlertView[], nextCursor: string | null = null): AlertsPage => ({
  alerts,
  nextCursor,
});

const ids = (result: AlertsPage): string[] => result.alerts.map((entry) => entry.id);

function statusEvent(over: Partial<AlertStatusEvent> = {}): AlertStatusEvent {
  return {
    at: '2026-08-30T10:05:00.000Z',
    id: '11111111-0000-4000-8000-000000000001',
    vehicleId: '22222222-0000-4000-8000-000000000001',
    status: 'ACQUITTEE',
    ackById: '33333333-0000-4000-8000-000000000001',
    ackAt: '2026-08-30T10:05:00.000Z',
    resolvedAt: null,
    resolution: null,
    ...over,
  };
}

describe('applyNewAlert', () => {
  it('insère une alerte ouverte', () => {
    const result = applyNewAlert(page([]), alert());

    expect(ids(result)).toEqual(['11111111-0000-4000-8000-000000000001']);
  });

  it('ne double pas une alerte reçue deux fois', () => {
    // Le doublon ferait sonner deux fois et compterait deux incidents là où il
    // n'y en a qu'un.
    const once = applyNewAlert(page([]), alert());
    const twice = applyNewAlert(once, alert());

    expect(twice.alerts).toHaveLength(1);
  });

  it('range par instant de déclenchement, pas par ordre d’arrivée', () => {
    /*
     * Un lot différé fait remonter des faits antérieurs à ce qui est déjà
     * affiché (scénario `rafale-differee`) : les poser en tête les présenterait
     * comme les plus récents.
     */
    const recent = alert({ id: 'a', triggeredAt: '2026-08-30T10:10:00.000Z' });
    const ancien = alert({ id: 'b', triggeredAt: '2026-08-30T09:00:00.000Z' });

    const result = applyNewAlert(applyNewAlert(page([]), recent), ancien);

    expect(ids(result)).toEqual(['a', 'b']);
  });

  it('écarte une alerte qui n’est plus à traiter', () => {
    // La page ne contient que ce qui appelle une action ; une alerte déjà
    // acquittée, reçue en retard, n'y a pas sa place.
    const result = applyNewAlert(page([]), alert({ status: 'ACQUITTEE' }));

    expect(result.alerts).toEqual([]);
  });

  it('coupe au-delà du plafond et rétablit le curseur', () => {
    // Le curseur dit « il y en a d'autres, plus anciennes » : le laisser nul
    // après avoir écarté la plus ancienne ferait croire à une liste complète.
    const existing = [
      alert({ id: 'a', triggeredAt: '2026-08-30T10:00:00.000Z' }),
      alert({ id: 'b', triggeredAt: '2026-08-30T09:00:00.000Z' }),
    ];

    const result = applyNewAlert(
      page(existing),
      alert({ id: 'c', triggeredAt: '2026-08-30T11:00:00.000Z' }),
      2,
    );

    expect(ids(result)).toEqual(['c', 'a']);
    expect(result.nextCursor).toBe('2026-08-30T10:00:00.000Z');
  });
});

describe('applyStatusChange', () => {
  it('retire une alerte acquittée de la liste à traiter', () => {
    // C'est ce qui fait disparaître le bandeau, y compris quand l'acquittement
    // vient d'un autre poste.
    const result = applyStatusChange(page([alert()]), statusEvent());

    expect(result.alerts).toEqual([]);
  });

  it('retire une alerte close', () => {
    const result = applyStatusChange(page([alert()]), statusEvent({ status: 'RESOLUE' }));

    expect(result.alerts).toEqual([]);
  });

  it('laisse la page intacte pour une alerte qu’elle ne connaît pas', () => {
    // La page est plafonnée : l'événement peut porter sur une alerte plus
    // ancienne, jamais chargée ici.
    const initial = page([alert()]);
    const result = applyStatusChange(initial, statusEvent({ id: 'inconnue' }));

    expect(result).toBe(initial);
  });

  it('met à jour sur place une alerte restée à traiter', () => {
    const result = applyStatusChange(
      page([alert()]),
      statusEvent({ status: 'ACTIVE', ackById: null, ackAt: null }),
    );

    expect(result.alerts[0]?.status).toBe('ACTIVE');
  });
});

describe('statusEventOf', () => {
  it('traduit une écriture locale dans la forme du fil', () => {
    // Une seule façon de retirer une alerte de la liste, qu'elle vienne du
    // socket ou de la réponse à notre propre acquittement.
    const acquittee = alert({
      status: 'ACQUITTEE',
      ackById: '33333333-0000-4000-8000-000000000001',
      ackAt: '2026-08-30T10:05:00.000Z',
    });

    const result = applyStatusChange(
      page([alert()]),
      statusEventOf(acquittee, '2026-08-30T10:05:00.000Z'),
    );

    expect(result.alerts).toEqual([]);
  });
});
