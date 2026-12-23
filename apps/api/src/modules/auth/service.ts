// Cas d'usage de l'authentification (TASKS.md 2.1 et 2.5).
//
// Sans Express : les entrées sont des valeurs, les sorties aussi. Le routeur
// traduit en HTTP. Cette séparation n'est pas une coquetterie — elle permet
// d'éprouver le verrouillage de compte, la rotation et la détection de rejeu
// sans monter de serveur, et elle fera que le handshake Socket.IO de la phase
// 4 réutilisera exactement le même code de vérification.

import { hashSecret, verifySecret } from '@sentinel/shared/crypto';
import { canOpenSession, createChangePasswordSchema } from '@sentinel/shared';
import type { LoginInput, SessionUser } from '@sentinel/shared';

import { forbidden, unauthenticated, HttpError } from '../../http/errors';
import type { AuditWriter } from '../audit/writer';
import type { AuthRepository, AuthUserRecord } from './repository';
import type { IssuedToken, TokenService } from './tokens';

export type AuthServiceOptions = {
  repository: AuthRepository;
  tokens: TokenService;
  audit: AuditWriter;
  lockoutThreshold: number;
  lockoutMinutes: number;
  now?: () => Date;
  /**
   * Empreinte factice comparée quand le compte n'existe pas.
   *
   * Sans elle, un nom inconnu répondrait sans vérifier de mot de passe : la
   * différence de durée (argon2id, 19 MiB et deux passes, se compte en dizaines
   * de millisecondes) suffirait à trier les comptes existants. Injectable pour
   * que les tests n'aient pas à la recalculer.
   */
  decoyHash: string;
};

/** Contexte de la requête, tel que le journal doit le consigner. */
export type RequestContext = { ip: string | null };

export type Session = {
  user: SessionUser;
  access: IssuedToken;
  refresh: IssuedToken;
};

export type AuthService = {
  login(input: LoginInput, context: RequestContext): Promise<Session>;
  refresh(token: string | undefined, context: RequestContext): Promise<Session>;
  logout(token: string | undefined, context: RequestContext): Promise<void>;
  changePassword(userId: string, body: unknown, context: RequestContext): Promise<void>;
};

/** Vue publique d'un compte : ni empreinte, ni compteur de verrouillage. */
function toSessionUser(record: AuthUserRecord): SessionUser {
  return {
    id: record.id,
    username: record.username,
    fullName: record.fullName,
    role: record.role,
    unitId: record.unitId,
    mustChangePassword: record.mustChangePassword,
  };
}

/**
 * Réponse unique à un identifiant inconnu comme à un mot de passe erroné.
 *
 * La distinction n'apporterait rien à l'utilisateur légitime — qui ne sait pas
 * davantage lequel des deux il a manqué — et donnerait à un attaquant la liste
 * des comptes existants.
 */
const invalidCredentials = (logDetail: string): HttpError =>
  unauthenticated('INVALID_CREDENTIALS', 'identifiants invalides', logDetail);

export function createAuthService(options: AuthServiceOptions): AuthService {
  const { repository, tokens, audit } = options;
  const now = options.now ?? ((): Date => new Date());

  /** Ouvre une session : nouvelle famille de jetons, accès et rafraîchissement. */
  async function issueSession(user: SessionUser): Promise<Session> {
    const familyId = tokens.newId();
    const jti = tokens.newId();

    const refresh = await tokens.signRefresh({ userId: user.id, jti, familyId });
    await repository.createRefreshToken({
      id: jti,
      familyId,
      userId: user.id,
      expiresAt: refresh.expiresAt,
    });

    return { user, access: await tokens.signAccess(user), refresh };
  }

  /** Prolonge une session existante : même famille, jeton suivant. */
  async function rotateSession(user: SessionUser, familyId: string): Promise<Session> {
    const jti = tokens.newId();

    const refresh = await tokens.signRefresh({ userId: user.id, jti, familyId });
    await repository.createRefreshToken({
      id: jti,
      familyId,
      userId: user.id,
      expiresAt: refresh.expiresAt,
    });

    return { user, access: await tokens.signAccess(user), refresh };
  }

  /**
   * Contrôles indépendants du mot de passe, appliqués à l'ouverture comme au
   * rafraîchissement : un compte désactivé pendant une session ne doit pas
   * pouvoir la prolonger sept jours durant.
   */
  function assertUsable(record: AuthUserRecord): void {
    if (!record.isActive) {
      throw forbidden(
        'ACCOUNT_DISABLED',
        'compte désactivé',
        `compte désactivé : ${record.username}`,
      );
    }

    if (!canOpenSession(record)) {
      throw forbidden(
        'FORBIDDEN',
        "ce compte n'ouvre pas de session sur la console",
        `rôle ${record.role} : compte machine`,
      );
    }
  }

  return {
    async login(input: LoginInput, context: RequestContext): Promise<Session> {
      const record = await repository.findByUsername(input.username);

      if (record === null) {
        // Toujours une vérification, même sans compte à vérifier : c'est la
        // durée de réponse qui est égalisée, pas le résultat.
        await verifySecret(options.decoyHash, input.password);

        await audit({
          action: 'LOGIN_FAILED',
          ip: context.ip,
          metadata: { username: input.username, reason: 'UNKNOWN_ACCOUNT' },
        });

        throw invalidCredentials(`compte inconnu : ${input.username}`);
      }

      const at = now();

      // Le verrou est constaté avant toute vérification : cinq minutes de
      // silence complet, et surtout pas d'argon2id offert à un attaquant qui
      // continuerait de frapper sur un compte déjà fermé.
      if (record.lockedUntil !== null && record.lockedUntil > at) {
        const retryAfterSeconds = Math.ceil((record.lockedUntil.getTime() - at.getTime()) / 1_000);

        await audit({
          action: 'LOGIN_FAILED',
          actorId: record.id,
          ip: context.ip,
          metadata: { reason: 'LOCKED', retryAfterSeconds },
        });

        // 423 et un motif explicite, contrairement au reste de cette fonction.
        // C'est un écart assumé à la règle de discrétion : la console dessert
        // une population fermée sur un réseau interne (SECURITY.md §4), et un
        // opérateur bloqué en plein incident doit comprendre en une seconde
        // qu'il s'agit d'un verrou et non d'une faute de frappe. Le prix — un
        // attaquant capable de provoquer un verrou apprend que le compte
        // existe — est payé pour un attaquant qui, l'ayant provoqué, le sait
        // déjà.
        throw new HttpError(423, 'ACCOUNT_LOCKED', 'compte temporairement verrouillé', {
          details: { retryAfterSeconds },
          logDetail: `compte verrouillé : ${record.username}`,
        });
      }

      if (!(await verifySecret(record.passwordHash, input.password))) {
        const failures = await repository.registerFailure(record.id);

        await audit({
          action: 'LOGIN_FAILED',
          actorId: record.id,
          ip: context.ip,
          metadata: { reason: 'BAD_PASSWORD', failures },
        });

        if (failures >= options.lockoutThreshold) {
          const until = new Date(at.getTime() + options.lockoutMinutes * 60_000);
          await repository.lock(record.id, until);

          await audit({
            action: 'ACCOUNT_LOCKED',
            actorId: record.id,
            ip: context.ip,
            metadata: { until: until.toISOString(), minutes: options.lockoutMinutes },
          });
        }

        throw invalidCredentials(`mot de passe erroné : ${record.username} (${failures} échecs)`);
      }

      try {
        assertUsable(record);
      } catch (error) {
        // Le mot de passe était bon : l'événement mérite sa propre entrée. Une
        // série de `LOGIN_DENIED` sur un compte désactivé signale que ses
        // identifiants circulent encore.
        await audit({
          action: 'LOGIN_DENIED',
          actorId: record.id,
          ip: context.ip,
          metadata: { reason: record.isActive ? 'MACHINE_ACCOUNT' : 'DISABLED' },
        });
        throw error;
      }

      await repository.registerSuccess(record.id, at);
      await audit({ action: 'LOGIN', actorId: record.id, ip: context.ip });

      return issueSession(toSessionUser(record));
    },

    async refresh(token: string | undefined, context: RequestContext): Promise<Session> {
      if (token === undefined) {
        throw unauthenticated(
          'UNAUTHENTICATED',
          'session absente',
          'cookie de rafraîchissement absent',
        );
      }

      const verified = await tokens.verifyRefresh(token);
      if (!verified.ok) {
        throw unauthenticated(
          'UNAUTHENTICATED',
          'session expirée',
          `jeton de rafraîchissement ${verified.reason}`,
        );
      }

      const at = now();
      const outcome = await repository.consumeRefreshToken(verified.claims.jti, at);

      if (outcome.status === 'REPLAYED') {
        // Le cas central de SECURITY.md §1. Deux détenteurs pour un même
        // secret : on ignore lequel est légitime, donc on n'en privilégie
        // aucun. Toute la famille tombe, les deux se reconnectent.
        await repository.revokeFamily(outcome.familyId, at);
        await audit({
          action: 'REFRESH_REPLAYED',
          actorId: verified.claims.sub,
          ip: context.ip,
          targetType: 'refresh_family',
          targetId: outcome.familyId,
        });

        throw unauthenticated(
          'UNAUTHENTICATED',
          'session révoquée',
          `rejeu détecté, famille ${outcome.familyId} révoquée`,
        );
      }

      if (outcome.status !== 'CONSUMED') {
        // Jeton inconnu, révoqué ou périmé. Un jeton signé par nous mais
        // absent de la base a perdu son état : traité comme révoqué, jamais
        // comme valide.
        throw unauthenticated(
          'UNAUTHENTICATED',
          'session expirée',
          `jeton de rafraîchissement ${outcome.status}`,
        );
      }

      // Le compte est relu à chaque rotation, jamais reconstruit depuis le
      // jeton : un changement de rôle, d'unité ou une désactivation prend
      // effet au rafraîchissement suivant, pas sept jours plus tard.
      const record = await repository.findById(outcome.userId);
      if (record === null) {
        await repository.revokeFamily(outcome.familyId, at);
        throw unauthenticated('UNAUTHENTICATED', 'session expirée', 'compte supprimé');
      }

      try {
        assertUsable(record);
      } catch (error) {
        await repository.revokeFamily(outcome.familyId, at);
        throw error;
      }

      return rotateSession(toSessionUser(record), outcome.familyId);
    },

    async logout(token: string | undefined, context: RequestContext): Promise<void> {
      // Une déconnexion réussit toujours du point de vue du client : le cookie
      // est effacé par le routeur quoi qu'il arrive. Sans jeton exploitable, il
      // n'y a simplement pas de famille à révoquer.
      if (token === undefined) return;

      const verified = await tokens.verifyRefresh(token);
      if (!verified.ok) return;

      await repository.revokeFamily(verified.claims.fam, now());
      await audit({ action: 'LOGOUT', actorId: verified.claims.sub, ip: context.ip });
    },

    async changePassword(userId: string, body: unknown, context: RequestContext): Promise<void> {
      const record = await repository.findById(userId);
      // Le jeton était valide : un compte introuvable ici signifie une
      // suppression entre l'émission et l'usage.
      if (record === null)
        throw unauthenticated('UNAUTHENTICATED', 'session expirée', 'compte supprimé');

      assertUsable(record);

      // Le schéma est construit avec le nom de connexion : la politique refuse
      // un mot de passe qui le contient (SECURITY.md §1).
      const parsed = createChangePasswordSchema(record.username).safeParse(body);
      if (!parsed.success) {
        throw new HttpError(422, 'VALIDATION_FAILED', 'mot de passe refusé', {
          details: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        });
      }

      if (!(await verifySecret(record.passwordHash, parsed.data.currentPassword))) {
        // Compté comme un échec de connexion : sans cela, la route offrirait
        // un oracle de mot de passe sans limite de tentatives à quiconque
        // détient un jeton d'accès de quinze minutes.
        const failures = await repository.registerFailure(record.id);

        await audit({
          action: 'LOGIN_FAILED',
          actorId: record.id,
          ip: context.ip,
          metadata: { reason: 'BAD_PASSWORD_ON_CHANGE', failures },
        });

        if (failures >= options.lockoutThreshold) {
          const until = new Date(now().getTime() + options.lockoutMinutes * 60_000);
          await repository.lock(record.id, until);
          await audit({
            action: 'ACCOUNT_LOCKED',
            actorId: record.id,
            ip: context.ip,
            metadata: { until: until.toISOString(), minutes: options.lockoutMinutes },
          });
        }

        throw invalidCredentials(`mot de passe courant erroné : ${record.username}`);
      }

      await repository.updatePassword(record.id, await hashSecret(parsed.data.newPassword));

      // Toutes les sessions tombent, y compris celle qui vient de changer le
      // mot de passe. C'est la seule réponse correcte quand on ignore pourquoi
      // le mot de passe est changé : s'il l'est parce qu'il a fuité, laisser
      // vivre les autres sessions annulerait l'opération. L'utilisateur se
      // reconnecte — un inconvénient de dix secondes, une fois.
      await repository.revokeAllForUser(record.id, now());
      await repository.registerSuccess(record.id, now());

      await audit({ action: 'PASSWORD_CHANGED', actorId: record.id, ip: context.ip });
    },
  };
}
