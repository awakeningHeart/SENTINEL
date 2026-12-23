// Routes d'authentification (ARCHITECTURE.md §4).
//
// Le routeur ne décide rien : il lit la requête, appelle le service, pose ou
// efface le cookie, met en forme la réponse. Toute la logique — verrouillage,
// rotation, détection de rejeu — est dans `service.ts`, où elle s'éprouve sans
// serveur HTTP.
//
// Le jeton d'accès est renvoyé **dans le corps**, jamais dans un cookie : le
// client le garde en mémoire (SECURITY.md §1). Seul le jeton de
// rafraîchissement est un cookie, `httpOnly`, hors de portée de JavaScript.

import { REFRESH_COOKIE_NAME, loginSchema } from '@sentinel/shared';
import type { AuthResponse } from '@sentinel/shared';
import { Router } from 'express';
import type { Request, RequestHandler, Response } from 'express';

import { clearRefreshCookie, readCookie, setRefreshCookie } from '../../http/cookies';
import { jsonBody } from '../../http/body';
import { badRequest, handle } from '../../http/errors';
import { sessionOf } from '../../middleware/authenticate';
import { callerIp } from '../audit/writer';
import type { AuthService, Session } from './service';

function respondWithSession(res: Response, session: Session): void {
  setRefreshCookie(res, session.refresh.token, session.refresh.expiresAt);

  const body: AuthResponse = {
    user: session.user,
    accessToken: session.access.token,
    accessTokenExpiresAt: session.access.expiresAt.toISOString(),
  };

  res.json(body);
}

function refreshTokenOf(req: Request): string | undefined {
  return readCookie(req.get('cookie'), REFRESH_COOKIE_NAME);
}

export function createAuthRouter(deps: {
  service: AuthService;
  authenticate: (options?: { allowPasswordChangePending?: boolean }) => RequestHandler;
}): Router {
  const router = Router();
  const json = jsonBody('credentials');

  router.post(
    '/login',
    json,
    handle(async (req, res) => {
      const parsed = loginSchema.safeParse(req.body);
      // Un corps mal formé est une erreur du client, pas une tentative de
      // connexion : il ne compte pas dans le verrouillage et ne laisse pas de
      // trace d'échec — il n'y a aucun compte à qui l'attribuer.
      if (!parsed.success)
        throw badRequest('identifiants invalides', 'corps de connexion illisible');

      const session = await deps.service.login(parsed.data, { ip: callerIp(req) });
      respondWithSession(res, session);
    }),
  );

  router.post(
    '/refresh',
    handle(async (req, res) => {
      try {
        const session = await deps.service.refresh(refreshTokenOf(req), { ip: callerIp(req) });
        respondWithSession(res, session);
      } catch (error) {
        // Un rafraîchissement refusé laisse un cookie inutilisable dans le
        // navigateur : chaque tentative suivante rejouerait le même jeton mort
        // et, pire, ressemblerait à une réutilisation.
        clearRefreshCookie(res);
        throw error;
      }
    }),
  );

  router.post(
    '/logout',
    handle(async (req, res) => {
      await deps.service.logout(refreshTokenOf(req), { ip: callerIp(req) });
      clearRefreshCookie(res);
      res.status(204).end();
    }),
  );

  router.post(
    '/change-password',
    // La seule route ouverte à un compte en attente de changement : c'est
    // exactement ce qu'on lui demande de faire.
    deps.authenticate({ allowPasswordChangePending: true }),
    json,
    handle(async (req, res) => {
      const { user } = sessionOf(req);

      await deps.service.changePassword(user.id, req.body, { ip: callerIp(req) });

      // Toutes les sessions sont révoquées, celle-ci comprise : le cookie doit
      // partir avec elles, sans quoi le client rejouerait un jeton mort.
      clearRefreshCookie(res);
      res.status(204).end();
    }),
  );

  router.get(
    '/me',
    deps.authenticate({ allowPasswordChangePending: true }),
    handle(async (req, res) => {
      const session = sessionOf(req);
      const scope = await session.scope();

      res.json({
        user: session.user,
        // La portée est renvoyée telle que le serveur l'a calculée. Le
        // frontend s'en sert pour ses filtres ; elle ne lui accorde rien —
        // chaque requête est refiltrée côté serveur (SECURITY.md §3).
        scope: scope.all ? { all: true } : { all: false, unitIds: scope.unitIds },
      });
    }),
  );

  return router;
}
