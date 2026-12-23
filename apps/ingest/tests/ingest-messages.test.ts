// Ingestion d'un message de terminal (TASKS.md 3.6, PRD.md §2 F4).
//
// Le principe est celui des positions : **un message n'est jamais perdu en
// silence**. Écrit, écarté comme rejeu, ou rangé en `dead_letter` avec son
// motif — il n'y a pas de quatrième issue, et chaque cas de ce fichier vérifie
// laquelle a été empruntée.

import { createIngestMessageSchema } from '@sentinel/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';

import { createMessageIngestor } from '../src/messages/ingest-messages';
import type { StorableMessage, StoreMessageResult } from '../src/messages/repository';
import type { RejectedFrame } from '../src/positions/repository';

const NOW = new Date('2026-08-12T10:00:00.000Z');
const DEVICE = { id: '11111111-1111-4111-8111-111111111111', keyPrefix: 'ABCD1234' };

const ago = (minutes: number): string => new Date(NOW.getTime() - minutes * 60_000).toISOString();

let storeMessage: Mock<(message: StorableMessage) => Promise<StoreMessageResult>>;
let recordDeadLetters: Mock<(frames: RejectedFrame[]) => Promise<void>>;

function build(): ReturnType<typeof createMessageIngestor> {
  return createMessageIngestor({
    messageSchema: createIngestMessageSchema({ now: () => NOW }),
    storeMessage,
    recordDeadLetters,
    now: () => NOW,
  });
}

const valid = {
  code: 'RENFORT',
  deviceTime: ago(1),
  lat: 13.51,
  lon: 2.11,
};

beforeEach(() => {
  storeMessage = vi.fn(() => Promise.resolve({ stored: 1, duplicates: 0 }));
  recordDeadLetters = vi.fn(() => Promise.resolve());
});

describe('message valide', () => {
  it('écrit le message et rend son résultat', async () => {
    const outcome = await build()(valid, DEVICE);

    expect(outcome).toEqual({ stored: 1, duplicates: 0, rejected: 0 });
    // Aucun rebut à écrire : le service ne touche pas la table pour rien.
    expect(recordDeadLetters).not.toHaveBeenCalled();
  });

  /**
   * Le terminal ne se nomme pas : c'est sa clé qui l'identifie. Le véhicule,
   * lui, n'est pas de notre ressort — la base le dérive de l'affectation en
   * vigueur (SECURITY.md §2).
   */
  it('rattache le message au terminal authentifié, jamais au corps', async () => {
    await build()({ ...valid, deviceTime: ago(2) }, DEVICE);

    expect(storeMessage).toHaveBeenCalledWith(
      expect.objectContaining({ deviceId: DEVICE.id, code: 'RENFORT', body: null }),
    );
  });

  it('conserve la position d’émission', async () => {
    await build()(valid, DEVICE);

    expect(storeMessage.mock.calls[0]?.[0]).toMatchObject({ lat: 13.51, lon: 2.11 });
  });

  it('accepte un message libre avec son texte', async () => {
    await build()({ ...valid, code: 'LIBRE', body: 'Pont coupé au sud' }, DEVICE);

    expect(storeMessage.mock.calls[0]?.[0]).toMatchObject({
      code: 'LIBRE',
      body: 'Pont coupé au sud',
    });
  });

  it('horodate la réception avec l’horloge du serveur', async () => {
    await build()(valid, DEVICE);

    expect(storeMessage.mock.calls[0]?.[0]?.serverTime).toEqual(NOW);
    expect(storeMessage.mock.calls[0]?.[0]?.deviceTime).toEqual(new Date(ago(1)));
  });
});

describe('rejeu', () => {
  /**
   * Un terminal qui vide sa file locale après une coupure rejoue les messages
   * dont il n'a pas reçu l'accusé. Ce n'est pas un doublon, c'est un
   * non-événement — et surtout pas un rebut.
   */
  it('compte un rejeu sans le ranger en rebut', async () => {
    storeMessage.mockResolvedValueOnce({ stored: 0, duplicates: 1 });

    const outcome = await build()(valid, DEVICE);

    expect(outcome).toEqual({ stored: 0, duplicates: 1, rejected: 0 });
    expect(recordDeadLetters).not.toHaveBeenCalled();
  });
});

describe('message refusé', () => {
  async function reject(body: unknown): Promise<RejectedFrame> {
    const outcome = await build()(body, DEVICE);

    expect(outcome).toEqual({ stored: 0, duplicates: 0, rejected: 1 });
    expect(storeMessage).not.toHaveBeenCalled();

    const frames = recordDeadLetters.mock.calls[0]?.[0] ?? [];
    const frame = frames[0];
    if (frame === undefined) throw new Error('aucun rebut enregistré');

    return frame;
  }

  it('range un code inconnu en rebut, avec son motif', async () => {
    const frame = await reject({ ...valid, code: 'BONJOUR' });

    expect(frame.reason).toContain('INVALID_MESSAGE');
    expect(frame.reason).toContain('code');
    expect(frame.deviceKeyPrefix).toBe(DEVICE.keyPrefix);
  });

  /** « Un message porte toujours la position au moment de l'envoi. » */
  it('refuse un message sans position', async () => {
    const frame = await reject({ code: 'RAS', deviceTime: ago(1) });

    expect(frame.reason).toContain('lat');
  });

  it('refuse une position nulle, signature d’un récepteur sans fix', async () => {
    const frame = await reject({ ...valid, lat: 0, lon: 0 });

    expect(frame.reason).toContain('position nulle');
  });

  it('refuse un message LIBRE sans texte, et un code avec texte', async () => {
    expect((await reject({ ...valid, code: 'LIBRE' })).reason).toContain('doit porter un texte');

    recordDeadLetters.mockClear();
    expect((await reject({ ...valid, body: 'et vite' })).reason).toContain(
      'seul un message LIBRE porte un texte',
    );
  });

  it('refuse un texte de plus de 200 caractères', async () => {
    const frame = await reject({ ...valid, code: 'LIBRE', body: 'x'.repeat(201) });

    expect(frame.reason).toContain('body');
  });

  /**
   * Mêmes bornes que pour une trame de position. Un horodatage en avance
   * placerait le message en tête de fil indéfiniment, où il masquerait tout ce
   * qui arrive ensuite.
   */
  it('refuse un horodatage trop ancien ou dans le futur', async () => {
    expect((await reject({ ...valid, deviceTime: ago(49 * 60) })).reason).toContain('trop ancien');

    recordDeadLetters.mockClear();
    expect((await reject({ ...valid, deviceTime: ago(-10) })).reason).toContain('futur');
  });

  it('refuse un lot : un message s’envoie seul', async () => {
    const frame = await reject([valid]);

    expect(frame.reason).toContain('INVALID_MESSAGE');
  });

  it('conserve la charge brute pour diagnostic', async () => {
    const payload = { ...valid, code: 'BONJOUR' };
    const frame = await reject(payload);

    expect(frame.rawPayload).toEqual(payload);
  });
});
