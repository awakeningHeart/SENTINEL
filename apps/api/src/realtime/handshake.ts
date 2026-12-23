// Authentification du handshake Socket.IO (TASKS.md 4.1).
//
// Le pendant de `middleware/authenticate.ts`, sur l'autre transport. Les mêmes
// jetons, le même résolveur de portée, les mêmes codes de refus : un client
// authentifié en REST doit l'être en temps réel avec les mêmes règles, et deux
// implémentations divergeraient sur le détail qui compte — un jeton de
// rafraîchissement accepté comme jeton d'accès, un compte en attente de
// changement de mot de passe laissé passer.
//
// Trois refus possibles, dans cet ordre, et l'ordre a un sens :
//
//   1. le jeton est absent, illisible ou expiré → `UNAUTHENTICATED` /
//      `TOKEN_EXPIRED` ;
//   2. le compte doit changer son mot de passe → `PASSWORD_CHANGE_REQUIRED` ;
//   3. le rôle n'a pas droit au temps réel → `FORBIDDEN`.
//
// Le troisième mérite son explication : PRD.md §1 refuse le temps réel à
// l'`ANALYSTE`, et la matrice de permissions le traduit par l'absence de
// `read position` (`permissions.ts`, commentaire du rôle). Le vérifier ici et
// non à chaque émission est ce qui rend la règle vraie sur ce transport : un
// socket ouvert est un abonnement permanent, il n'y a pas de « requête
// suivante » où contrôler.
//
// Enfin, un jeton d'accès dure quinze minutes (SECURITY.md §1) et un socket
// des heures. Sans précaution, le premier ne bornerait plus le second : la
// connexion est donc coupée à l'expiration du jeton, à charge pour le client
// de rafraîchir et de reconnecter — ce que fait déjà sa boucle de reconnexion.

import { can, handshakeAuthSchema } from '@sentinel/shared';
import type { RealtimeErrorCode, SessionUser } from '@sentinel/shared';
import type { ExtendedError } from 'socket.io';

import type { TokenService } from '../modules/auth/tokens';
import type { UnitScope, UnitScopeResolver } from '../modules/scope/visible-units';

/**
 * Ce que le serveur retient d'un client connecté, attaché à `socket.data`.
 *
 * La portée est résolue une fois, au handshake, et non à chaque émission : la
 * diffusion passe par les rooms, qui sont l'expression matérialisée de cette
 * portée. Elle vaut donc pour la durée de la connexion — bornée à quinze
 * minutes par l'expiration du jeton, ce qui plafonne aussi le retard d'une
 * réorganisation d'unités.
 */
export type SocketState = {
  user: SessionUser;
  scope: UnitScope;
  connectedAt: Date;
  /** Expiration du jeton d'accès, si le jeton la porte. */
  expiresAt: Date | null;
};

export type HandshakeDependencies = {
  tokens: TokenService;
  scopeResolver: UnitScopeResolver;
  now?: () => Date;
};

/**
 * Refus de handshake.
 *
 * `err.data` est le seul canal que Socket.IO transmet au client en même temps
 * que le message : sans lui, le client ne pourrait pas distinguer « rafraîchis
 * ton jeton » de « ton rôle n'a pas le droit », et retenterait indéfiniment un
 * refus définitif.
 */
function refuse(code: RealtimeErrorCode, message: string): ExtendedError {
  const error = new Error(message) as ExtendedError;
  error.data = { code };
  return error;
}

/** Jeton du handshake, ou `undefined` si le client n'en a pas fourni. */
function handshakeToken(auth: unknown): string | undefined {
  const parsed = handshakeAuthSchema.safeParse(auth);
  return parsed.success ? parsed.data.token : undefined;
}

/**
 * Middleware d'authentification à brancher sur `io.use(...)`.
 *
 * Rend l'état à attacher plutôt que de le poser lui-même : la pose dépend du
 * typage de `socket.data`, qui appartient au serveur. Ici on décide, là-bas on
 * range.
 */
export function createHandshakeAuthenticator(deps: HandshakeDependencies) {
  const now = deps.now ?? ((): Date => new Date());

  return async function authenticateHandshake(auth: unknown): Promise<SocketState> {
    const token = handshakeToken(auth);
    if (token === undefined) throw refuse('UNAUTHENTICATED', 'authentification requise');

    const verified = await deps.tokens.verifyAccess(token);

    if (!verified.ok) {
      throw verified.reason === 'EXPIRED'
        ? refuse('TOKEN_EXPIRED', "jeton d'accès expiré")
        : refuse('UNAUTHENTICATED', "jeton d'accès invalide");
    }

    const claims = verified.claims;

    if (claims.pwd) {
      throw refuse('PASSWORD_CHANGE_REQUIRED', 'changement de mot de passe requis');
    }

    const user: SessionUser = {
      id: claims.sub,
      username: claims.username,
      // Comme côté REST : le nom complet n'est pas dans le jeton, il n'entre
      // dans aucune décision et se lit sur le compte quand il faut l'afficher.
      fullName: claims.username,
      role: claims.role,
      unitId: claims.unitId,
      mustChangePassword: claims.pwd,
    };

    // La vérification de permission explicite, au seul endroit où elle peut
    // avoir lieu sur ce transport.
    if (!can(user, 'read', 'position')) {
      throw refuse('FORBIDDEN', 'ce rôle n’a pas accès au flux temps réel');
    }

    const scope = await deps.scopeResolver.visibleUnitIds(user);

    return {
      user,
      scope,
      connectedAt: now(),
      // `exp` est en secondes epoch et déclaré facultatif par le schéma : un
      // jeton sans expiration ne devrait pas exister, mais s'il en arrivait un,
      // mieux vaut ne pas programmer une coupure à `NaN`.
      expiresAt: claims.exp === undefined ? null : new Date(claims.exp * 1_000),
    };
  };
}
