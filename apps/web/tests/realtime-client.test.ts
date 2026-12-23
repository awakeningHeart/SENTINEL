import { SYNC_MAX_WINDOW_MS } from '@sentinel/shared';
import type { RealtimeErrorCode } from '@sentinel/shared';
import { describe, expect, it, vi } from 'vitest';

import { RealtimeLink } from '../lib/realtime/client';

const NOW = Date.parse('2026-08-29T12:00:00.000Z');

type Listener = (...args: unknown[]) => void;

/**
 * Faux socket.
 *
 * Reproduit la seule surface dont `RealtimeLink` se sert : poser des écouteurs,
 * émettre, se déconnecter. `fire` joue le rôle du serveur.
 */
function fakeSocket() {
  const listeners = new Map<string, Listener[]>();
  const emitted: { event: string; payload: unknown }[] = [];
  let disconnected = 0;

  const socket = {
    on(event: string, listener: Listener) {
      const held = listeners.get(event) ?? [];
      held.push(listener);
      listeners.set(event, held);
      return socket;
    },
    emit(event: string, payload: unknown) {
      emitted.push({ event, payload });
      return socket;
    },
    disconnect() {
      disconnected += 1;
      return socket;
    },
    removeAllListeners() {
      listeners.clear();
      return socket;
    },
  };

  return {
    socket,
    emitted,
    get disconnected() {
      return disconnected;
    },
    fire(event: string, ...args: unknown[]) {
      for (const listener of listeners.get(event) ?? []) listener(...args);
    },
  };
}

type AuthCallback = (cb: (data: Record<string, unknown>) => void) => void;

function setup(options: { token?: () => Promise<string | null> } = {}) {
  const fake = fakeSocket();
  const captured: { auth?: AuthCallback } = {};

  const handlers = {
    onBatch: vi.fn(),
    onSync: vi.fn(),
    onAlert: vi.fn(),
    onAlertStatus: vi.fn(),
    onStatus: vi.fn(),
    onSessionLost: vi.fn(),
  };

  const connect = vi.fn((_url: string, init: { auth?: AuthCallback }) => {
    captured.auth = init.auth;
    return fake.socket;
  });

  const link = new RealtimeLink({
    url: 'http://api',
    token: options.token ?? (() => Promise.resolve('jeton-1')),
    handlers,
    connect: connect as never,
    now: () => NOW,
  });

  return { link, fake, handlers, captured, connect };
}

const statuses = (handlers: { onStatus: ReturnType<typeof vi.fn> }): unknown[] =>
  handlers.onStatus.mock.calls.map((call): unknown => call[0]);

const refusal = (code: RealtimeErrorCode): Error =>
  Object.assign(new Error('refusé'), { data: { code } });

describe('ouverture du lien', () => {
  it('annonce la connexion avant même de joindre le serveur', () => {
    const { link, handlers } = setup();
    link.start();

    expect(statuses(handlers)).toEqual(['connexion']);
  });

  it('demande un jeton frais à chaque tentative', async () => {
    // Socket.IO rejouerait sinon le jeton fourni à la création ; or il ne dure
    // que quinze minutes et le serveur coupe la connexion à son expiration.
    const token = vi.fn().mockResolvedValue('jeton-2');
    const { link, captured } = setup({ token });
    link.start();

    const received = await new Promise<Record<string, unknown>>((resolve) => {
      captured.auth?.(resolve);
    });

    expect(token).toHaveBeenCalled();
    expect(received).toEqual({ token: 'jeton-2' });
  });

  it('tente quand même sa chance si le coffre ne rend rien', async () => {
    const { link, captured } = setup({ token: () => Promise.resolve(null) });
    link.start();

    const received = await new Promise<Record<string, unknown>>((resolve) => {
      captured.auth?.(resolve);
    });

    // Le serveur refusera proprement, et la boucle réessaiera : c'est mieux
    // que de ne jamais tenter et de rester muet.
    expect(received).toEqual({ token: '' });
  });
});

describe('rattrapage après reconnexion', () => {
  it('ne rattrape pas à la première connexion', () => {
    // La carte vient de charger l'instantané complet, plus riche qu'un
    // rattrapage et déjà à jour.
    const { link, fake } = setup();
    link.start();
    fake.fire('connect');

    expect(fake.emitted).toHaveLength(0);
  });

  it('rattrape depuis le dernier instant connu du serveur', () => {
    const { link, fake } = setup();
    link.start();
    fake.fire('connect');

    const at = new Date(NOW - 30_000).toISOString();
    fake.fire('position:update', { at, positions: [] });

    fake.fire('disconnect', 'transport close');
    fake.fire('connect');

    expect(fake.emitted).toEqual([{ event: 'sync:request', payload: { since: at } }]);
  });

  it('ne demande jamais au-delà de la fenêtre acceptée', () => {
    // Demander une fenêtre qu'on sait refusée coûte un aller-retour pour rien.
    const { link, fake } = setup();
    link.start();
    fake.fire('connect');

    const vieux = new Date(NOW - 3 * SYNC_MAX_WINDOW_MS).toISOString();
    fake.fire('position:update', { at: vieux, positions: [] });

    fake.fire('disconnect', 'transport close');
    fake.fire('connect');

    const payload = fake.emitted[0]?.payload as { since: string };
    expect(Date.parse(payload.since)).toBe(NOW - SYNC_MAX_WINDOW_MS);
  });

  it('rattrape la fenêtre maximale quand rien n’a encore été reçu', () => {
    const { link, fake } = setup();
    link.start();
    fake.fire('connect');
    fake.fire('disconnect', 'transport close');
    fake.fire('connect');

    const payload = fake.emitted[0]?.payload as { since: string };
    expect(Date.parse(payload.since)).toBe(NOW - SYNC_MAX_WINDOW_MS);
  });

  it('ne fait pas reculer sa borne sur un lot dans le désordre', () => {
    const { link, fake } = setup();
    link.start();
    fake.fire('connect');

    const recent = new Date(NOW - 10_000).toISOString();
    fake.fire('position:update', { at: recent, positions: [] });
    fake.fire('sync:response', {
      at: new Date(NOW - 90_000).toISOString(),
      status: 'ok',
      since: null,
      positions: [],
    });

    expect(link.since).toBe(recent);
  });
});

describe('alertes', () => {
  it('transmet une alerte ouverte et un changement d’état', () => {
    const { link, fake, handlers } = setup();
    link.start();
    fake.fire('connect');

    const event = { at: new Date(NOW).toISOString(), alert: { id: 'a' } };
    fake.fire('alert:new', event);
    fake.fire('alert:update', { at: new Date(NOW).toISOString(), id: 'a', status: 'ACQUITTEE' });

    expect(handlers.onAlert).toHaveBeenCalledWith(event);
    expect(handlers.onAlertStatus).toHaveBeenCalledTimes(1);
  });

  it('n’avance pas la borne de rattrapage', () => {
    /*
     * `lastServerAt` sert à redemander les **positions** manquées. Une alerte
     * est publiée à l'instant où elle est décidée, tandis que les positions
     * voyagent par lots de 500 ms : retenir son instant avancerait la borne
     * au-delà de positions pas encore envoyées, et la reconnexion sauterait
     * par-dessus elles.
     */
    const { link, fake } = setup();
    link.start();
    fake.fire('connect');

    const lot = new Date(NOW - 30_000).toISOString();
    fake.fire('position:update', { at: lot, positions: [] });
    fake.fire('alert:new', { at: new Date(NOW).toISOString(), alert: { id: 'a' } });

    expect(link.since).toBe(lot);
  });
});

describe('refus du serveur', () => {
  it('abandonne définitivement sur FORBIDDEN', () => {
    // Ce rôle n'a pas le temps réel (PRD.md §1) : retenter toutes les secondes
    // ne ferait que remplir le journal d'audit.
    const { link, fake, handlers } = setup();
    link.start();
    fake.fire('connect_error', refusal('FORBIDDEN'));

    expect(fake.disconnected).toBe(1);
    expect(handlers.onStatus).toHaveBeenLastCalledWith('refuse', 'FORBIDDEN');
    expect(handlers.onSessionLost).not.toHaveBeenCalled();
  });

  it('signale la session perdue sur UNAUTHENTICATED', () => {
    const { link, fake, handlers } = setup();
    link.start();
    fake.fire('connect_error', refusal('UNAUTHENTICATED'));

    expect(handlers.onSessionLost).toHaveBeenCalledTimes(1);
    expect(fake.disconnected).toBe(1);
  });

  it('laisse la boucle tourner sur un jeton expiré', () => {
    // La tentative suivante redemandera un jeton, que le coffre renouvellera.
    const { link, fake, handlers } = setup();
    link.start();
    fake.fire('connect_error', refusal('TOKEN_EXPIRED'));

    expect(fake.disconnected).toBe(0);
    expect(handlers.onStatus).toHaveBeenLastCalledWith('connexion');
    expect(handlers.onSessionLost).not.toHaveBeenCalled();
  });

  it('traite une panne de transport comme une reconnexion', () => {
    const { link, fake, handlers } = setup();
    link.start();
    fake.fire('connect');
    fake.fire('connect_error', new Error('serveur injoignable'));

    expect(fake.disconnected).toBe(0);
    expect(handlers.onStatus).toHaveBeenLastCalledWith('reconnexion');
  });
});

describe('fermeture', () => {
  it('annonce une reconnexion quand le lien tombe', () => {
    const { link, fake, handlers } = setup();
    link.start();
    fake.fire('connect');
    fake.fire('disconnect', 'transport close');

    expect(handlers.onStatus).toHaveBeenLastCalledWith('reconnexion');
  });

  it('ne promet pas de reconnexion quand c’est nous qui raccrochons', () => {
    const { link, fake, handlers } = setup();
    link.start();
    fake.fire('connect');

    const before = handlers.onStatus.mock.calls.length;
    fake.fire('disconnect', 'io client disconnect');

    expect(handlers.onStatus.mock.calls).toHaveLength(before);
  });

  it('oublie la connexion établie une fois arrêté', () => {
    // Après `stop()`, un nouveau `start()` est une première connexion : il ne
    // doit pas partir en rattrapage.
    const { link, fake } = setup();
    link.start();
    fake.fire('connect');
    link.stop();

    link.start();
    fake.fire('connect');

    expect(fake.emitted).toHaveLength(0);
  });
});
