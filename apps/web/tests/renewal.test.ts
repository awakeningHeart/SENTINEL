import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSessionRuntime } from '../lib/session/create';
import { TokenRenewal } from '../lib/session/renewal';

const NOW = Date.parse('2026-08-29T10:00:00.000Z');
const MINUTE = 60_000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('rafraîchissement anticipé', () => {
  it("renouvelle une minute avant l'expiration", async () => {
    const renew = vi.fn().mockResolvedValue(undefined);
    const renewal = new TokenRenewal({ renew, now: () => NOW });

    renewal.schedule({ token: 'jeton', expiresAt: NOW + 15 * MINUTE });

    // Une seconde avant l'échéance prévue : rien ne doit encore être parti.
    await vi.advanceTimersByTimeAsync(14 * MINUTE - 1_000);
    expect(renew).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1_000);
    expect(renew).toHaveBeenCalledTimes(1);
  });

  it('remplace la programmation précédente', async () => {
    // Deux jetons coup sur coup — une connexion suivie d'un rattrapage : la
    // première minuterie doit disparaître, sans quoi deux renouvellements
    // partiraient, et le second rejouerait un jeton déjà consommé.
    const renew = vi.fn().mockResolvedValue(undefined);
    const renewal = new TokenRenewal({ renew, now: () => NOW });

    renewal.schedule({ token: 'premier', expiresAt: NOW + 5 * MINUTE });
    renewal.schedule({ token: 'second', expiresAt: NOW + 15 * MINUTE });

    await vi.advanceTimersByTimeAsync(15 * MINUTE);
    expect(renew).toHaveBeenCalledTimes(1);
  });

  it('désarme quand il n’y a plus de session', async () => {
    const renew = vi.fn().mockResolvedValue(undefined);
    const renewal = new TokenRenewal({ renew, now: () => NOW });

    renewal.schedule({ token: 'jeton', expiresAt: NOW + 15 * MINUTE });
    renewal.schedule(null);

    expect(renewal.armed).toBe(false);
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    // Une minuterie survivant à la déconnexion rejouerait un cookie révoqué,
    // ce que le serveur compte comme une tentative de rejeu.
    expect(renew).not.toHaveBeenCalled();
  });

  it('ne tourne pas en boucle sur un jeton déjà expiré', async () => {
    // Horloge du poste en avance sur celle du serveur : le délai calculé est
    // négatif, et sans plancher la minuterie repartirait aussitôt.
    const renew = vi.fn().mockResolvedValue(undefined);
    const renewal = new TokenRenewal({ renew, now: () => NOW });

    renewal.schedule({ token: 'périmé', expiresAt: NOW - MINUTE });

    await vi.advanceTimersByTimeAsync(4_000);
    expect(renew).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1_000);
    expect(renew).toHaveBeenCalledTimes(1);
  });

  it('survit à un renouvellement en échec', async () => {
    const renew = vi.fn().mockRejectedValue(new Error('réseau'));
    const renewal = new TokenRenewal({ renew, now: () => NOW });

    renewal.schedule({ token: 'jeton', expiresAt: NOW + 15 * MINUTE });

    // Le rejet doit être absorbé : une promesse non rattrapée dans une
    // minuterie remonte en `unhandledRejection` et fait tomber le processus
    // sous Node. Ce test échoue par plantage, pas par assertion.
    await vi.advanceTimersByTimeAsync(14 * MINUTE);
    expect(renew).toHaveBeenCalledTimes(1);
  });
});

describe('rafraîchissement anticipé, câblé au runtime', () => {
  const USER = {
    id: '11111111-1111-4111-8111-111111111111',
    username: 'operateur',
    fullName: 'Amina Sow',
    role: 'OPERATEUR' as const,
    unitId: '22222222-2222-4222-8222-222222222222',
    mustChangePassword: false,
  };

  const json = (status: number, body: unknown): Response =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  function runtimeWith(onRefresh: () => Response) {
    const seen: string[] = [];

    const fetchImpl = vi.fn((input: string | URL, init?: RequestInit) => {
      const key = `${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`;
      seen.push(key);

      if (key === 'POST /auth/refresh') return Promise.resolve(onRefresh());
      if (key === 'GET /auth/me')
        return Promise.resolve(json(200, { user: USER, scope: { all: true } }));
      if (key === 'POST /auth/logout') return Promise.resolve(new Response(null, { status: 204 }));

      throw new Error(`route non prévue : ${key}`);
    }) as unknown as typeof fetch;

    return { ...createSessionRuntime({ baseUrl: 'http://api', fetch: fetchImpl }), seen };
  }

  const session = () =>
    json(200, {
      user: USER,
      accessToken: 'jeton',
      accessTokenExpiresAt: new Date(Date.now() + 15 * MINUTE).toISOString(),
    });

  it('s’arme dès qu’une session est ouverte, et se réarme seul', async () => {
    const { store, renewal, seen } = runtimeWith(session);

    await store.getState().restore();
    expect(renewal.armed).toBe(true);

    await vi.advanceTimersByTimeAsync(14 * MINUTE);

    // Deux rafraîchissements : celui de la restauration, puis l'anticipé. Et
    // le second a reprogrammé le suivant — c'est la boucle qui maintient un
    // socket vivant au-delà de quinze minutes (tâche 7.6).
    expect(seen.filter((call) => call === 'POST /auth/refresh')).toHaveLength(2);
    expect(renewal.armed).toBe(true);
  });

  it('se désarme à la déconnexion', async () => {
    const { store, renewal } = runtimeWith(session);

    await store.getState().restore();
    await store.getState().signOut();

    expect(renewal.armed).toBe(false);
  });

  it('se désarme quand le serveur refuse de renouveler', async () => {
    let revoked = false;
    const { store, renewal } = runtimeWith(() =>
      revoked ? json(401, { error: 'session expirée', code: 'UNAUTHENTICATED' }) : session(),
    );

    await store.getState().restore();
    revoked = true;

    await vi.advanceTimersByTimeAsync(14 * MINUTE);

    expect(store.getState().status).toBe('anonymous');
    expect(renewal.armed).toBe(false);
  });
});
