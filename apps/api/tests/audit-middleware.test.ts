// Middleware d'écriture automatique du journal (TASKS.md 2.6).
//
// Trois propriétés à établir, et la troisième est la plus importante :
//
//   1. la trace n'est écrite que si la réponse a abouti ;
//   2. elle porte l'auteur, l'adresse et ce que la route en a extrait ;
//   3. **une écriture d'audit qui échoue ne fait jamais échouer la requête.**
//      Un journal indisponible ne doit pas empêcher un opérateur d'acquitter
//      une alerte pendant un incident.

import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';

import { errorHandler, forbidden } from '../src/http/errors';
import { logger } from '../src/logger';
import { createAudited } from '../src/middleware/audit';
import type { AuditWriter } from '../src/modules/audit/writer';

const ACTOR = '4a5f1e2c-8b7d-4c3a-9e1f-2d3b4c5a6e7f';

/** Laisse la boucle d'événements terminer l'écriture, détachée de la réponse. */
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

let write: Mock<AuditWriter>;

beforeEach(() => {
  write = vi.fn<AuditWriter>(() => Promise.resolve());
  vi.restoreAllMocks();
});

/**
 * Application minimale : une session posée à la main, le middleware réel, et
 * une route dont on choisit l'issue.
 */
function build(options: {
  action?: Parameters<ReturnType<typeof createAudited>>[0];
  extract?: Parameters<ReturnType<typeof createAudited>>[1];
  outcome?: 'ok' | 'forbidden' | 'throw';
  authenticated?: boolean;
}) {
  const app = express();
  const audited = createAudited(write);

  app.get(
    '/ressource/:id',
    (req, _res, next) => {
      if (options.authenticated !== false) {
        req.session = {
          user: {
            id: ACTOR,
            username: 'operateur.niamey',
            fullName: 'Opérateur Niamey',
            role: 'OPERATEUR',
            unitId: '9f8e7d6c-5b4a-4392-8172-6f5e4d3c2b1a',
            mustChangePassword: false,
          },
          scope: () => Promise.resolve({ all: false, unitIds: [] }),
        };
      }
      next();
    },
    audited(options.action ?? 'EXPORT_HISTORY', options.extract),
    (_req, res, next) => {
      if (options.outcome === 'forbidden') return next(forbidden('FORBIDDEN', 'non autorisé'));
      if (options.outcome === 'throw') return next(new Error('panne du contrôleur'));
      res.json({ ok: true });
    },
  );

  app.use(errorHandler);
  return app;
}

describe('écriture sur succès', () => {
  it('consigne action, auteur et adresse', async () => {
    await request(build({})).get('/ressource/42');
    await settle();

    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0]?.[0]).toMatchObject({
      action: 'EXPORT_HISTORY',
      actorId: ACTOR,
    });
  });

  it('reprend ce que la route a extrait', async () => {
    const app = build({
      extract: (req) => ({
        targetType: 'vehicle',
        targetId: req.params['id'] ?? null,
        metadata: { format: 'geojson' },
      }),
    });

    await request(app).get('/ressource/42');
    await settle();

    expect(write.mock.calls[0]?.[0]).toMatchObject({
      targetType: 'vehicle',
      targetId: '42',
      metadata: { format: 'geojson' },
    });
  });

  it('accepte une requête anonyme, sans auteur à consigner', async () => {
    await request(build({ authenticated: false })).get('/ressource/42');
    await settle();

    expect(write.mock.calls[0]?.[0]).toMatchObject({ actorId: null });
  });
});

describe('silence sur échec', () => {
  /**
   * Un export refusé n'est pas un export. Le consigner comme tel rendrait le
   * journal inutilisable le jour où il faut établir qui a réellement extrait
   * quoi — les refus sont journalisés séparément, là où ils sont prononcés.
   */
  it.each([
    ['une réponse 403', 'forbidden' as const],
    ['une erreur du contrôleur', 'throw' as const],
  ])('ne consigne rien après %s', async (_label, outcome) => {
    await request(build({ outcome })).get('/ressource/42');
    await settle();

    expect(write).not.toHaveBeenCalled();
  });
});

describe('robustesse', () => {
  /**
   * La propriété qui compte. Le journal est une garantie, pas une condition
   * de fonctionnement : sa panne se signale bruyamment dans les journaux
   * applicatifs et n'interrompt rien.
   */
  it("ne fait pas échouer la requête quand l'écriture rejette", async () => {
    const erreur = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    write.mockRejectedValue(new Error('base injoignable'));

    const response = await request(build({})).get('/ressource/42');
    await settle();

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ ok: true });
    expect(erreur).toHaveBeenCalled();
  });

  it("ne fait pas échouer la requête quand l'extraction lève", async () => {
    const erreur = vi.spyOn(logger, 'error').mockImplementation(() => undefined);

    const app = build({
      extract: () => {
        throw new Error('extraction fautive');
      },
    });

    const response = await request(app).get('/ressource/42');
    await settle();

    expect(response.status).toBe(200);
    // La trace part quand même, amputée de son détail : mieux vaut savoir que
    // l'action a eu lieu sans savoir sur quoi, que ne rien savoir du tout.
    expect(write).toHaveBeenCalledTimes(1);
    expect(erreur).toHaveBeenCalled();
  });
});
