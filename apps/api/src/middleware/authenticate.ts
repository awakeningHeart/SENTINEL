// Authentification des requêtes (TASKS.md 2.2).
//
// Le jeton d'accès voyage dans l'en-tête `Authorization`, jamais dans un
// cookie : les appels métier ne doivent porter aucune donnée de session
// envoyée automatiquement par le navigateur, faute de quoi ils seraient
// exposés à la falsification de requête inter-site. Seul le rafraîchissement,
// restreint à `/auth`, utilise un cookie (SECURITY.md §1).

import type { NextFunction, Request, RequestHandler, Response } from 'express';

import { forbidden, unauthenticated } from '../http/errors';
import type { TokenService } from '../modules/auth/tokens';
import type { UnitScope, UnitScopeResolver } from '../modules/scope/visible-units';

export type AuthenticateDependencies = {
  tokens: TokenService;
  scopeResolver: UnitScopeResolver;
};

export type AuthenticateOptions = {
  /**
   * Laisse passer un compte devant changer de mot de passe.
   *
   * Réservé aux routes qui permettent précisément ce changement. Partout
   * ailleurs, un compte dans cet état est arrêté ici : c'est ce qui donne son
   * sens au « changement obligatoire à la première connexion » de
   * SECURITY.md §1. Sans ce contrôle, l'obligation ne serait qu'un drapeau
   * affiché par l'interface, contournable en appelant l'API directement.
   */
  allowPasswordChangePending?: boolean;
};

/** Extrait le jeton de `Authorization: Bearer <jeton>`. */
function bearerToken(req: Request): string | undefined {
  const header = req.get('authorization');
  if (header === undefined) return undefined;

  const [scheme, ...rest] = header.split(' ');
  if (scheme?.toLowerCase() !== 'bearer') return undefined;

  const token = rest.join(' ').trim();
  return token.length > 0 ? token : undefined;
}

export function createAuthenticate(deps: AuthenticateDependencies) {
  return function authenticate(options: AuthenticateOptions = {}): RequestHandler {
    return (req: Request, _res: Response, next: NextFunction): void => {
      const token = bearerToken(req);

      if (token === undefined) {
        next(unauthenticated('UNAUTHENTICATED', 'authentification requise'));
        return;
      }

      void deps.tokens
        .verifyAccess(token)
        .then((verified) => {
          if (!verified.ok) {
            // Le client distingue les deux sur le code : `TOKEN_EXPIRED`
            // déclenche un rafraîchissement silencieux, `UNAUTHENTICATED`
            // renvoie à l'écran de connexion.
            next(
              verified.reason === 'EXPIRED'
                ? unauthenticated('TOKEN_EXPIRED', "jeton d'accès expiré")
                : unauthenticated(
                    'UNAUTHENTICATED',
                    "jeton d'accès invalide",
                    'signature ou forme',
                  ),
            );
            return;
          }

          const claims = verified.claims;

          if (claims.pwd && options.allowPasswordChangePending !== true) {
            next(
              forbidden(
                'PASSWORD_CHANGE_REQUIRED',
                'changement de mot de passe requis',
                `compte ${claims.username} en attente de changement`,
              ),
            );
            return;
          }

          const user = {
            id: claims.sub,
            username: claims.username,
            // `fullName` n'est pas dans le jeton : il n'entre dans aucune
            // décision et n'a pas à grossir un en-tête envoyé à chaque appel.
            // Les routes qui l'affichent lisent le compte.
            fullName: claims.username,
            role: claims.role,
            unitId: claims.unitId,
            mustChangePassword: claims.pwd,
          };

          // Mémorisée pour la durée de la requête : deux appels à `scope()`
          // dans un même contrôleur ne déclenchent qu'une résolution.
          let pending: Promise<UnitScope> | undefined;

          req.session = {
            user,
            scope(): Promise<UnitScope> {
              pending ??= deps.scopeResolver.visibleUnitIds(user);
              return pending;
            },
          };

          next();
        })
        .catch(next);
    };
  };
}

/**
 * Session de la requête, ou une erreur franche.
 *
 * Un contrôleur atteint sans session est un défaut de montage des
 * middlewares, pas une requête fautive : mieux vaut une erreur 500 explicite
 * qu'un `req.session?.user.id` qui laisse filer la requête sans contrôle.
 */
export function sessionOf(req: Request): NonNullable<Request['session']> {
  const session = req.session;
  if (!session) throw new Error('route atteinte sans le middleware `authenticate`');
  return session;
}
