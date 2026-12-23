import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { ApiClient } from '../lib/api/client';
import { ApiError, NetworkError } from '../lib/api/errors';
import { AccessTokenVault } from '../lib/session/vault';

const NOW = Date.parse('2026-08-24T10:00:00.000Z');
const BASE = 'http://localhost:4000';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function setup(
  responses: readonly Response[],
  renew?: () => Promise<{ token: string; expiresAt: number } | null>,
) {
  const queue = [...responses];
  const calls: Array<{ url: string; init: RequestInit }> = [];

  const fetchImpl = vi.fn((input: string | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    const next = queue.shift();
    if (next === undefined) throw new Error('appel réseau non prévu');
    return Promise.resolve(next);
  }) as unknown as typeof fetch;

  const vault = new AccessTokenVault({
    renew: renew ?? (() => Promise.resolve(null)),
    now: () => NOW,
  });
  vault.set({ token: 'jeton-1', expiresAt: NOW + 10 * 60_000 });

  return { client: new ApiClient({ baseUrl: BASE, vault, fetch: fetchImpl }), calls, vault };
}

describe('client HTTP', () => {
  it('joint le jeton et les identifiants de session', async () => {
    const { client, calls } = setup([jsonResponse(200, { ok: true })]);

    await client.request('/fleet/snapshot');

    expect(calls[0]?.url).toBe('http://localhost:4000/fleet/snapshot');
    expect(new Headers(calls[0]?.init.headers).get('Authorization')).toBe('Bearer jeton-1');
    // Sans cela, le cookie de rafraîchissement ne partirait pas en
    // inter-origine et la session ne survivrait pas au rechargement.
    expect(calls[0]?.init.credentials).toBe('include');
  });

  it('compose la requête sans écraser le chemin de base', async () => {
    const { client, calls } = setup([jsonResponse(200, {})]);

    await client.request('/positions', {
      query: { vehicleId: 'v1', limit: 50, absent: undefined },
    });

    expect(calls[0]?.url).toBe('http://localhost:4000/positions?vehicleId=v1&limit=50');
  });

  it('rejoue une seule fois après un jeton expiré', async () => {
    const renew = vi.fn().mockResolvedValue({ token: 'jeton-2', expiresAt: NOW + 900_000 });
    const { client, calls } = setup(
      [
        jsonResponse(401, { error: "jeton d'accès expiré", code: 'TOKEN_EXPIRED' }),
        jsonResponse(200, { ok: true }),
      ],
      renew,
    );

    await client.request('/fleet/snapshot');

    expect(renew).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(2);
    expect(new Headers(calls[1]?.init.headers).get('Authorization')).toBe('Bearer jeton-2');
  });

  it('ne rejoue pas sur une session révoquée', async () => {
    // `UNAUTHENTICATED` ne se répare pas par un rafraîchissement : celui-ci
    // échouerait pour la même raison, et la boucle serait sans fin.
    const renew = vi.fn();
    const { client, calls } = setup(
      [jsonResponse(401, { error: 'authentification requise', code: 'UNAUTHENTICATED' })],
      renew,
    );

    await expect(client.request('/fleet/snapshot')).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
    expect(renew).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
  });

  it('abandonne si le rafraîchissement échoue', async () => {
    const { client, calls } = setup(
      [jsonResponse(401, { error: "jeton d'accès expiré", code: 'TOKEN_EXPIRED' })],
      () => Promise.resolve(null),
    );

    await expect(client.request('/fleet/snapshot')).rejects.toBeInstanceOf(ApiError);
    expect(calls).toHaveLength(1);
  });

  it('remonte le code des refus métier tel quel', async () => {
    const { client } = setup([
      jsonResponse(403, { error: 'permission refusée', code: 'FORBIDDEN' }),
    ]);

    await expect(client.request('/admin/users')).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
      message: 'permission refusée',
    });
  });

  it('traduit une réponse d’erreur illisible sans perdre le statut', async () => {
    // Page HTML d'un proxy inverse : le corps ne dit rien, le statut si.
    const { client } = setup([new Response('<html>502</html>', { status: 502 })]);

    await expect(client.request('/fleet/snapshot')).rejects.toMatchObject({
      status: 502,
      code: 'INTERNAL',
    });
  });

  it('distingue une panne de transport d’un refus', async () => {
    const vault = new AccessTokenVault({ renew: () => Promise.resolve(null), now: () => NOW });
    vault.set({ token: 'jeton-1', expiresAt: NOW + 600_000 });
    const client = new ApiClient({
      baseUrl: BASE,
      vault,
      fetch: () => Promise.reject(new TypeError('failed to fetch')),
    });

    await expect(client.request('/fleet/snapshot')).rejects.toBeInstanceOf(NetworkError);
  });

  it('ne part pas sur le réseau sans session', async () => {
    const vault = new AccessTokenVault({ renew: () => Promise.resolve(null), now: () => NOW });
    const fetchImpl = vi.fn();
    const client = new ApiClient({ baseUrl: BASE, vault, fetch: fetchImpl });

    await expect(client.request('/fleet/snapshot')).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('rend `undefined` sur 204', async () => {
    const { client } = setup([new Response(null, { status: 204 })]);
    await expect(client.request('/messages/1', { method: 'PATCH' })).resolves.toBeUndefined();
  });

  it('refuse une réponse au bon statut mais à la mauvaise forme', async () => {
    const { client } = setup([jsonResponse(200, { user: 'une chaîne' })]);

    await expect(
      client.request('/auth/me', { schema: z.object({ user: z.object({ id: z.string() }) }) }),
    ).rejects.toMatchObject({ code: 'INTERNAL' });
  });
});
