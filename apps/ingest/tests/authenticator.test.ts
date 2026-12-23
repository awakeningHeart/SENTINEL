import { hashSecret, generateDeviceKey, DEVICE_KEY_PREFIX_LENGTH } from '@sentinel/shared/crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { createDeviceAuthenticator } from '../src/devices/authenticator';
import type { DeviceRecord } from '../src/devices/authenticator';

const { key: VALID_KEY, prefix: VALID_PREFIX } = generateDeviceKey();
const { key: OTHER_KEY } = generateDeviceKey();

let keyHash: string;

beforeAll(async () => {
  keyHash = await hashSecret(VALID_KEY);
});

/** Horloge pilotée : le cache dure 60 s, aucun test n'a à les attendre. */
function clock(start = 1_000_000): { now: () => number; advance: (ms: number) => void } {
  let current = start;
  return { now: () => current, advance: (ms) => (current += ms) };
}

function device(overrides: Partial<DeviceRecord> = {}): DeviceRecord {
  return { id: 'device-1', keyHash, isRevoked: false, ...overrides };
}

function build(find: (prefix: string) => Promise<DeviceRecord | null>, time = clock()) {
  const findDeviceByPrefix = vi.fn(find);
  const authenticator = createDeviceAuthenticator({
    findDeviceByPrefix,
    prefixLength: DEVICE_KEY_PREFIX_LENGTH,
    now: time.now,
  });

  return { authenticator, findDeviceByPrefix, time };
}

describe('clé présentée', () => {
  it('accepte la clé du terminal et le rattache à la requête', async () => {
    const { authenticator } = build(() => Promise.resolve(device()));

    await expect(authenticator.authenticate(VALID_KEY)).resolves.toEqual({
      ok: true,
      deviceId: 'device-1',
      prefix: VALID_PREFIX,
    });
  });

  it('refuse une clé absente ou vide sans interroger la base', async () => {
    const { authenticator, findDeviceByPrefix } = build(() => Promise.resolve(device()));

    await expect(authenticator.authenticate(undefined)).resolves.toMatchObject({
      ok: false,
      reason: 'MISSING',
    });
    await expect(authenticator.authenticate('')).resolves.toMatchObject({
      ok: false,
      reason: 'MISSING',
    });
    expect(findDeviceByPrefix).not.toHaveBeenCalled();
  });

  /** Filtre de premier tri : un en-tête hors sujet ne doit rien coûter. */
  it('écarte une clé mal formée sans interroger la base', async () => {
    const { authenticator, findDeviceByPrefix } = build(() => Promise.resolve(device()));

    for (const malformed of ['trop-court', 'a'.repeat(300), 'clé avec espace', '../../etc']) {
      await expect(authenticator.authenticate(malformed)).resolves.toMatchObject({
        ok: false,
        reason: 'MALFORMED',
      });
    }
    expect(findDeviceByPrefix).not.toHaveBeenCalled();
  });

  it('refuse un préfixe inconnu', async () => {
    const { authenticator } = build(() => Promise.resolve(null));

    await expect(authenticator.authenticate(VALID_KEY)).resolves.toMatchObject({
      ok: false,
      reason: 'UNKNOWN',
    });
  });

  /**
   * Le cas le plus dangereux : un préfixe qui existe, mais pas la clé. Sans
   * vérification argon2id, connaître huit caractères suffirait à entrer.
   */
  it('refuse une clé dont seul le préfixe correspond', async () => {
    const { authenticator } = build(() => Promise.resolve(device()));

    await expect(
      authenticator.authenticate(VALID_PREFIX + OTHER_KEY.slice(DEVICE_KEY_PREFIX_LENGTH)),
    ).resolves.toMatchObject({ ok: false, reason: 'UNKNOWN' });
  });

  it('refuse un terminal révoqué', async () => {
    const { authenticator } = build(() => Promise.resolve(device({ isRevoked: true })));

    await expect(authenticator.authenticate(VALID_KEY)).resolves.toMatchObject({
      ok: false,
      reason: 'REVOKED',
    });
  });
});

describe('cache de vérification', () => {
  /**
   * Sans cache, chaque trame coûterait un argon2id complet — 19 MiB et deux
   * passes, soixante fois par minute et par terminal.
   */
  it("n'interroge la base qu'une fois par clé pendant la durée du cache", async () => {
    const { authenticator, findDeviceByPrefix, time } = build(() => Promise.resolve(device()));

    await authenticator.authenticate(VALID_KEY);
    time.advance(30_000);
    await authenticator.authenticate(VALID_KEY);

    expect(findDeviceByPrefix).toHaveBeenCalledTimes(1);
  });

  /** SECURITY.md §2 : une clé révoquée est refusée en moins de 60 s. */
  it('reprend contact avec la base passé 60 secondes', async () => {
    let revoked = false;
    const { authenticator, findDeviceByPrefix, time } = build(() =>
      Promise.resolve(device({ isRevoked: revoked })),
    );

    await expect(authenticator.authenticate(VALID_KEY)).resolves.toMatchObject({ ok: true });

    revoked = true;
    time.advance(59_000);
    await expect(authenticator.authenticate(VALID_KEY)).resolves.toMatchObject({ ok: true });

    time.advance(2_000);
    await expect(authenticator.authenticate(VALID_KEY)).resolves.toMatchObject({
      ok: false,
      reason: 'REVOKED',
    });
    expect(findDeviceByPrefix).toHaveBeenCalledTimes(2);
  });

  /**
   * Un échec se mémorise comme un succès : sinon, marteler le service avec une
   * mauvaise clé relancerait un argon2id à chaque tentative — un déni de
   * service offert.
   */
  it('mémorise aussi les refus', async () => {
    const { authenticator, findDeviceByPrefix } = build(() => Promise.resolve(device()));
    const wrongKey = VALID_PREFIX + OTHER_KEY.slice(DEVICE_KEY_PREFIX_LENGTH);

    await authenticator.authenticate(wrongKey);
    await authenticator.authenticate(wrongKey);
    await authenticator.authenticate(wrongKey);

    expect(findDeviceByPrefix).toHaveBeenCalledTimes(1);
  });

  it('conserve le motif exact du refus pendant toute la durée du cache', async () => {
    const { authenticator } = build(() => Promise.resolve(device({ isRevoked: true })));

    await authenticator.authenticate(VALID_KEY);

    await expect(authenticator.authenticate(VALID_KEY)).resolves.toMatchObject({
      ok: false,
      reason: 'REVOKED',
    });
  });

  /**
   * Deux clés partageant un préfixe ne doivent pas se confondre : c'est la clé
   * entière qui indexe le cache, pas ses huit premiers caractères.
   */
  it('ne confond pas deux clés de même préfixe', async () => {
    const { authenticator } = build(() => Promise.resolve(device()));
    const impostor = VALID_PREFIX + OTHER_KEY.slice(DEVICE_KEY_PREFIX_LENGTH);

    await expect(authenticator.authenticate(VALID_KEY)).resolves.toMatchObject({ ok: true });
    await expect(authenticator.authenticate(impostor)).resolves.toMatchObject({ ok: false });
  });
});
