import type { FleetVehicle, MessageStatus, MessageView } from '@sentinel/shared';
import { describe, expect, it } from 'vitest';

import {
  awaitsReading,
  broadcastsOf,
  buildThreads,
  chronological,
  filterThreads,
  pendingTotal,
  sortThreads,
} from '../lib/messages/threads';

const NIA_01 = '11111111-0000-4000-8000-000000000001';
const NIA_02 = '11111111-0000-4000-8000-000000000002';

function vehicle(vehicleId: string, callSign: string): FleetVehicle {
  return {
    vehicleId,
    callSign,
    type: 'LEGER',
    unitId: '22222222-0000-4000-8000-000000000001',
    maxSpeedKmh: 110,
    isActive: true,
    status: 'EN_LIGNE',
    lastPosition: null,
  };
}

function message(over: Partial<MessageView> = {}): MessageView {
  return {
    id: 'm1',
    code: 'RAS',
    body: null,
    direction: 'VEHICULE_VERS_PC',
    priority: 'BASSE',
    vehicleId: NIA_01,
    senderUserId: null,
    targetUnitId: null,
    deviceTime: '2026-08-30T10:00:00.000Z',
    serverTime: '2026-08-30T10:00:01.000Z',
    position: { lat: 13.5, lon: 2.1 },
    status: 'ENVOYE',
    readAt: null,
    handledAt: null,
    ...over,
  };
}

describe('awaitsReading', () => {
  it('ne compte que ce que le poste n’a pas encore lu', () => {
    const statuses: MessageStatus[] = ['ENVOYE', 'RECU', 'LU', 'TRAITE'];
    const attente = statuses.filter((status) => awaitsReading(message({ status })));

    expect(attente).toEqual(['ENVOYE', 'RECU']);
  });

  it('ignore les messages partis du poste', () => {
    /*
     * Un message envoyé attend un accusé du **terminal**, ce qui n'est pas un
     * travail pour l'opérateur : le compter dans la colonne ferait clignoter un
     * fil pour un ordre que le poste vient lui-même de transmettre.
     */
    expect(awaitsReading(message({ direction: 'PC_VERS_VEHICULE', status: 'ENVOYE' }))).toBe(false);
  });
});

describe('buildThreads', () => {
  const vehicles = [vehicle(NIA_01, 'NIA-01'), vehicle(NIA_02, 'NIA-02')];

  it('rattache à chaque véhicule son dernier message', () => {
    const threads = buildThreads(vehicles, [
      message({ id: 'a', deviceTime: '2026-08-30T09:00:00.000Z' }),
      message({ id: 'b', deviceTime: '2026-08-30T10:00:00.000Z' }),
    ]);

    expect(threads[0]?.last?.id).toBe('b');
  });

  it('choisit le plus récent, pas le premier reçu', () => {
    // Un lot différé remonte des messages antérieurs à ce qui est déjà connu :
    // l'ordre d'arrivée ne dit pas lequel est le dernier.
    const threads = buildThreads(vehicles, [
      message({ id: 'recent', deviceTime: '2026-08-30T10:00:00.000Z' }),
      message({ id: 'ancien', deviceTime: '2026-08-30T08:00:00.000Z' }),
    ]);

    expect(threads[0]?.last?.id).toBe('recent');
  });

  it('garde un fil pour un véhicule qui n’a jamais écrit', () => {
    // On ouvre un fil pour envoyer un ordre, pas seulement pour répondre.
    const threads = buildThreads(vehicles, []);

    expect(threads).toHaveLength(2);
    expect(threads[1]).toMatchObject({ callSign: 'NIA-02', last: null, pending: 0 });
  });

  it('compte les messages en attente de lecture', () => {
    const threads = buildThreads(vehicles, [
      message({ id: 'a', status: 'ENVOYE' }),
      message({ id: 'b', status: 'LU' }),
      message({ id: 'c', status: 'RECU' }),
    ]);

    expect(threads[0]?.pending).toBe(2);
    expect(pendingTotal(threads)).toBe(2);
  });

  it('n’attribue aucune diffusion à un véhicule', () => {
    // Une diffusion n'a pas de véhicule : la ranger dans un fil la ferait
    // apparaître comme un échange avec un équipage en particulier.
    const diffusion = message({ id: 'd', vehicleId: null, targetUnitId: 'u1' });
    const threads = buildThreads(vehicles, [diffusion]);

    expect(threads.every((thread) => thread.last === null)).toBe(true);
    expect(broadcastsOf([diffusion, message()])).toEqual([diffusion]);
  });
});

describe('sortThreads', () => {
  it('met en tête ce qui attend une lecture', () => {
    const muet = { vehicleId: 'a', callSign: 'AAA-01', last: null, pending: 0 };
    const attente = { vehicleId: 'b', callSign: 'ZZZ-99', last: null, pending: 1 };

    expect(sortThreads([muet, attente]).map((thread) => thread.callSign)).toEqual([
      'ZZZ-99',
      'AAA-01',
    ]);
  });

  it('classe ensuite par message le plus récent', () => {
    const vieux = {
      vehicleId: 'a',
      callSign: 'AAA-01',
      last: message({ deviceTime: '2026-08-30T08:00:00.000Z', status: 'LU' }),
      pending: 0,
    };
    const neuf = {
      vehicleId: 'b',
      callSign: 'BBB-02',
      last: message({ deviceTime: '2026-08-30T10:00:00.000Z', status: 'LU' }),
      pending: 0,
    };

    expect(sortThreads([vieux, neuf]).map((thread) => thread.vehicleId)).toEqual(['b', 'a']);
  });

  it('range les véhicules muets par indicatif, derrière les autres', () => {
    const b = { vehicleId: 'b', callSign: 'BBB-02', last: null, pending: 0 };
    const a = { vehicleId: 'a', callSign: 'AAA-01', last: null, pending: 0 };

    expect(sortThreads([b, a]).map((thread) => thread.callSign)).toEqual(['AAA-01', 'BBB-02']);
  });
});

describe('filterThreads', () => {
  const threads = [
    { vehicleId: 'a', callSign: 'NIA-01', last: null, pending: 0 },
    { vehicleId: 'b', callSign: 'TIL-07', last: null, pending: 0 },
  ];

  it('cherche par indicatif, sans se soucier de la casse', () => {
    expect(filterThreads(threads, 'til').map((thread) => thread.vehicleId)).toEqual(['b']);
  });

  it('rend tout pour une recherche vide', () => {
    expect(filterThreads(threads, '   ')).toHaveLength(2);
  });
});

describe('chronological', () => {
  it('remet le fil dans l’ordre de la conversation', () => {
    // L'API rend le plus récent d'abord — le bon ordre pour paginer vers le
    // passé, le mauvais pour lire une conversation.
    const fil = chronological([
      message({ id: 'b', deviceTime: '2026-08-30T10:00:00.000Z' }),
      message({ id: 'a', deviceTime: '2026-08-30T09:00:00.000Z' }),
    ]);

    expect(fil.map((entry) => entry.id)).toEqual(['a', 'b']);
  });

  it('ordonne sur l’instant du terminal, pas sur celui du serveur', () => {
    /*
     * `deviceTime` fait foi : un lot différé reprend ainsi sa
     * place dans la conversation au lieu de s'empiler à la fin, ce que
     * produirait un tri sur l'instant de réception.
     */
    const fil = chronological([
      message({
        id: 'tard',
        deviceTime: '2026-08-30T09:00:00.000Z',
        serverTime: '2026-08-30T11:00:00.000Z',
      }),
      message({
        id: 'direct',
        deviceTime: '2026-08-30T10:00:00.000Z',
        serverTime: '2026-08-30T10:00:01.000Z',
      }),
    ]);

    expect(fil.map((entry) => entry.id)).toEqual(['tard', 'direct']);
  });

  it('départage deux messages du même instant de façon stable', () => {
    // Sans départage, l'ordre dépendrait de celui de la réponse et pourrait
    // changer d'un rendu à l'autre sous les yeux de l'opérateur.
    const même = '2026-08-30T10:00:00.000Z';
    const fil = chronological([
      message({ id: 'b', deviceTime: même }),
      message({ id: 'a', deviceTime: même }),
    ]);

    expect(fil.map((entry) => entry.id)).toEqual(['a', 'b']);
  });

  it('ne modifie pas la liste reçue', () => {
    // Elle vient du cache de requêtes : la trier sur place réordonnerait la
    // donnée que d'autres écrans lisent.
    const source = [
      message({ id: 'b', deviceTime: '2026-08-30T10:00:00.000Z' }),
      message({ id: 'a', deviceTime: '2026-08-30T09:00:00.000Z' }),
    ];
    chronological(source);

    expect(source.map((entry) => entry.id)).toEqual(['b', 'a']);
  });
});
