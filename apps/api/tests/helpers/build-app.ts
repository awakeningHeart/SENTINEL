// Montage d'une API complète pour les tests HTTP.
//
// Les seules pièces remplacées sont celles qui parlent à PostgreSQL : le dépôt
// des comptes et la lecture de l'arborescence. Tout le reste — service
// d'authentification, jetons, middlewares, routeurs, gestionnaire d'erreurs —
// est le code de production. Un montage de test qui recomposerait la chaîne à
// sa façon vérifierait sa propre plomberie.

import { REFRESH_COOKIE_NAME } from '@sentinel/shared';
import type { AuthResponse, Role } from '@sentinel/shared';
import type { Express } from 'express';
import type { Response } from 'supertest';
import { vi } from 'vitest';
import type { Mock } from 'vitest';

import { createApp } from '../../src/app';
import type { RateLimitPolicy } from '../../src/app';
import type { AuditWriter } from '../../src/modules/audit/writer';
import { createAuthenticate } from '../../src/middleware/authenticate';
import { createAuthService } from '../../src/modules/auth/service';
import { createTokenService } from '../../src/modules/auth/tokens';
import type { FleetRepository } from '../../src/modules/fleet/repository';
import type { AnnotationsRepository } from '../../src/modules/annotations/repository';
import type { DirectoryRepository } from '../../src/modules/admin/repository';
import type { GeofencesRepository } from '../../src/modules/geofences/repository';
import type { HealthRepository } from '../../src/modules/admin/health';
import type { AlertsRepository } from '../../src/modules/alerts/repository';
import type { MessagesRepository } from '../../src/modules/messages/repository';
import type { PositionsRepository } from '../../src/modules/positions/repository';
import { createUnitScopeResolver } from '../../src/modules/scope/visible-units';
import { createFakeAuthRepository } from './fake-auth-repository';
import type { FakeAuthRepository, FakeUserSeed } from './fake-auth-repository';
import {
  createFakeFleetRepository,
  createFakeAlertsRepository,
  createFakeAnnotationsRepository,
  createFakeDirectoryRepository,
  createFakeGeofencesRepository,
  createFakeHealthRepository,
  createFakeMessagesRepository,
  createFakePositionsRepository,
} from './fake-repositories';
import { UNIT_TREE } from './units';

export const SECRET = 'secret-de-test-suffisamment-long-pour-hs256';

// Réexportés : les fichiers de test de la phase 2 les importent d'ici, et
// déplacer leur déclaration (voir `units.ts`) ne doit pas les obliger à changer
// d'import.
export { CMD, NIA, TIL, UNIT_TREE } from './units';

/** Un identifiant stable par rôle, pour les jetons fabriqués par `tokenFor`. */
const ACTOR_IDS: Record<Role, string> = {
  ADMIN: '99999999-0001-4000-8000-000000000001',
  COMMANDANT: '99999999-0002-4000-8000-000000000002',
  OPERATEUR: '99999999-0003-4000-8000-000000000003',
  ANALYSTE: '99999999-0004-4000-8000-000000000004',
  TERMINAL: '99999999-0005-4000-8000-000000000005',
};

export type Harness = {
  app: Express;
  repository: FakeAuthRepository;
  audit: Mock<AuditWriter>;
  authenticate: ReturnType<typeof createAuthenticate>;
  tokens: ReturnType<typeof createTokenService>;
  scopeResolver: ReturnType<typeof createUnitScopeResolver>;
  // Propriétés-fonctions et non méthodes : les cas de test les déstructurent
  // (`const { setClock } = build()`), ce qu'une méthode ne supporte pas — elle
  // perdrait son `this`.
  setClock: (iso: string) => void;
  actions: () => string[];
  /**
   * Jeton d'accès signé pour un acteur, sans passer par `/auth/login`.
   *
   * Les tests de routes métier n'ont rien à vérifier de la connexion — elle a
   * son fichier. Passer par elle leur coûterait un hachage argon2id par cas et
   * les obligerait à déclarer un compte pour chaque rôle éprouvé. Le jeton
   * produit ici est signé par le vrai service de jetons et vérifié par le vrai
   * middleware : la chaîne d'autorisation reste entière.
   */
  tokenFor: (actor: {
    role: Role;
    unitId: string;
    username?: string;
    id?: string;
    mustChangePassword?: boolean;
  }) => Promise<string>;
};

export type HarnessOptions = {
  users: FakeUserSeed[];
  decoyHash: string;
  lockoutThreshold?: number;
  lockoutMinutes?: number;
  /**
   * Écrivain d'audit sous-jacent.
   *
   * Absent, les traces sont simplement comptées en mémoire — ce qui suffit à
   * la plupart des cas et évite d'exiger une base. Les tests d'intégration y
   * branchent le vrai écrivain pour vérifier ce qui atterrit réellement dans
   * `audit_log`. Dans les deux cas l'appel reste espionné : `harness.actions()`
   * fonctionne pareil.
   */
  audit?: AuditWriter;
  /**
   * Dépôts métier de la phase 3.
   *
   * Chacun est facultatif : un test de connexion n'a pas à connaître la flotte.
   * Le défaut est un dépôt vide, jamais une absence — une route montée sans son
   * dépôt échouerait en 500 et le test lirait ce 500 comme un refus.
   */
  fleet?: FleetRepository;
  positions?: PositionsRepository;
  geofences?: GeofencesRepository;
  annotations?: AnnotationsRepository;
  directory?: DirectoryRepository;
  messages?: MessagesRepository;
  alerts?: AlertsRepository;
  systemHealth?: HealthRepository;
  /**
   * Plafonds de débit (TASKS.md 8.1).
   *
   * Le défaut est volontairement hors d'atteinte : sept cents cas de test
   * partent tous de `127.0.0.1`, et une limite réaliste transformerait la
   * moitié d'entre eux en 429 selon l'ordre d'exécution. Le fichier qui
   * éprouve la limite passe ses propres valeurs — c'est le seul qui la
   * regarde, et il le dit.
   */
  rateLimit?: RateLimitPolicy;
};

export function buildHarness(options: HarnessOptions): Harness {
  let clock = new Date('2026-08-12T10:00:00.000Z');
  const now = (): Date => clock;

  const repository = createFakeAuthRepository(options.users);
  const audit = vi.fn<AuditWriter>(options.audit ?? ((): Promise<void> => Promise.resolve()));

  const tokens = createTokenService({
    secret: SECRET,
    accessTtlMinutes: 15,
    refreshTtlDays: 7,
    now,
  });

  const scopeResolver = createUnitScopeResolver({
    descendantUnitIds: (rootId) => Promise.resolve(UNIT_TREE[rootId] ?? []),
    ttlMs: 0,
  });

  const authService = createAuthService({
    repository,
    tokens,
    audit,
    lockoutThreshold: options.lockoutThreshold ?? 5,
    lockoutMinutes: options.lockoutMinutes ?? 15,
    decoyHash: options.decoyHash,
    now,
  });

  const authenticate = createAuthenticate({ tokens, scopeResolver });

  return {
    app: createApp({
      authService,
      authenticate,
      audit,
      fleet: options.fleet ?? createFakeFleetRepository([]),
      positions: options.positions ?? createFakePositionsRepository([]),
      geofences: options.geofences ?? createFakeGeofencesRepository([]),
      annotations: options.annotations ?? createFakeAnnotationsRepository([]),
      directory: options.directory ?? createFakeDirectoryRepository({}),
      messages: options.messages ?? createFakeMessagesRepository([]),
      alerts: options.alerts ?? createFakeAlertsRepository([], []),
      systemHealth: options.systemHealth ?? createFakeHealthRepository(),
      webOrigin: 'http://localhost:3000',
      rateLimit: options.rateLimit ?? {
        global: { ratePerMinute: 1_000_000, burst: 1_000_000 },
        login: { ratePerMinute: 1_000_000, burst: 1_000_000 },
      },
      now,
    }),
    repository,
    audit,
    authenticate,
    tokens,
    scopeResolver,
    setClock: (iso) => {
      clock = new Date(iso);
    },
    actions: () => audit.mock.calls.map(([record]) => record.action),
    tokenFor: async (actor) => {
      const issued = await tokens.signAccess({
        // `accessClaimsSchema` valide `sub` comme un UUID : un identifiant
        // fabriqué à partir du nom de rôle serait refusé par le middleware, et
        // le test lirait un 401 là où il attend une décision d'autorisation.
        id: actor.id ?? ACTOR_IDS[actor.role],
        username: actor.username ?? actor.role.toLowerCase(),
        fullName: actor.username ?? actor.role.toLowerCase(),
        role: actor.role,
        unitId: actor.unitId,
        mustChangePassword: actor.mustChangePassword ?? false,
      });

      return issued.token;
    },
  };
}

/**
 * Extrait le cookie de rafraîchissement d'une réponse.
 *
 * Lu à la main plutôt que confié à un agent supertest : le cookie porte
 * `Secure`, et un agent parlant en clair à `127.0.0.1` peut légitimement
 * refuser de le conserver. Le test perdrait alors ce qu'il vient précisément
 * vérifier.
 */
export function refreshCookieOf(response: Response): string | undefined {
  // `response.headers` est un sac de `any` : Node rend un tableau dès qu'il y
  // a plusieurs cookies, une chaîne sinon. La forme est nommée ici plutôt que
  // subie à chaque appel.
  const header = (response.headers as Record<string, string | string[] | undefined>)['set-cookie'];
  const cookies = Array.isArray(header) ? header : header === undefined ? [] : [header];

  return cookies.find((cookie) => cookie.startsWith(`${REFRESH_COOKIE_NAME}=`));
}

/**
 * Corps d'une réponse, typé.
 *
 * `supertest` déclare `response.body` en `any`, ce qui est proscrit ici :
 * un test qui lit `body.acessToken` (sans `c`) passerait sans
 * broncher et vérifierait `undefined === undefined`. Nommer la forme attendue
 * fait de l'assertion un contrat plutôt qu'une coïncidence.
 */
export function bodyOf<T>(response: Response): T {
  return response.body as T;
}

/** Forme d'une réponse d'erreur, telle que la produit `errorHandler`. */
export type ErrorBody = { error: string; code: string; details?: unknown };

export const errorBody = (response: Response): ErrorBody => bodyOf<ErrorBody>(response);

/** Forme d'une réponse de session, enrichie de la portée pour `/auth/me`. */
export type SessionBody = AuthResponse & {
  scope: { all: true } | { all: false; unitIds: string[] };
};

export const authBody = (response: Response): SessionBody => bodyOf<SessionBody>(response);

/** Valeur du cookie, telle qu'un navigateur la renverrait dans l'en-tête `Cookie`. */
export function refreshValueOf(response: Response): string | undefined {
  const cookie = refreshCookieOf(response);
  if (cookie === undefined) return undefined;

  const value = cookie.slice(`${REFRESH_COOKIE_NAME}=`.length).split(';')[0];
  return value !== undefined && value.length > 0 ? value : undefined;
}
