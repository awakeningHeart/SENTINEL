// Composition de l'API avec ses dépendances réelles.
//
// Extrait de `index.ts`, qui ne fait plus qu'ouvrir le port : les tests
// d'intégration montent ainsi *le* service, et non une copie de son câblage
// qui dériverait sans que rien ne le signale.

import { randomBytes } from 'node:crypto';

import { hashSecret } from '@sentinel/shared/crypto';
import type { Express } from 'express';

import { createApp } from './app';
import type { RateLimitPolicy } from './app';
import { createAuthenticate } from './middleware/authenticate';
import { createAuditWriter } from './modules/audit/writer';
import { createAuthRepository } from './modules/auth/repository';
import { createFleetRepository } from './modules/fleet/repository';
import { createAnnotationsRepository } from './modules/annotations/repository';
import { createDirectoryRepository } from './modules/admin/repository';
import { createGeofencesRepository } from './modules/geofences/repository';
import { createHealthRepository } from './modules/admin/health';
import { createAlertsRepository } from './modules/alerts/repository';
import { createMessagesRepository } from './modules/messages/repository';
import { createPositionsRepository } from './modules/positions/repository';
import { createAuthService } from './modules/auth/service';
import { createTokenService } from './modules/auth/tokens';
import { descendantUnitIds } from './modules/scope/repository';
import { createUnitScopeResolver } from './modules/scope/visible-units';
import { createAlertPublisher } from './realtime/alert-publisher';
import type { AlertPublisher } from './realtime/alert-publisher';
import type { TokenService } from './modules/auth/tokens';
import type { UnitScopeResolver } from './modules/scope/visible-units';

/**
 * Le service assemblé.
 *
 * Rend plus que l'application Express depuis la phase 4 : le serveur temps réel
 * a besoin du **même** service de jetons et du **même** résolveur de portée. En
 * fabriquer une seconde paire donnerait deux caches d'arborescence, donc deux
 * instants de prise d'effet pour une réorganisation d'unités — et un
 * cloisonnement qui dépendrait du transport emprunté.
 */
export type ApiService = {
  app: Express;
  tokens: TokenService;
  scopeResolver: UnitScopeResolver;
  /**
   * Publieur d'alertes, créé ici et branché sur le serveur temps réel une fois
   * celui-ci monté.
   *
   * Il est fabriqué **avant** l'application parce que le routeur des alertes en
   * dépend, et le serveur Socket.IO **après** parce qu'il a besoin du serveur
   * HTTP, lui-même construit à partir de l'application. Le publieur est ce qui
   * casse ce cycle (voir `realtime/alert-publisher.ts`).
   */
  alertPublisher: AlertPublisher;
};

export type ServiceOptions = {
  jwtSecret: string;
  webOrigin: string;
  accessTtlMinutes: number;
  refreshTtlDays: number;
  lockoutThreshold: number;
  lockoutMinutes: number;
  unitScopeTtlMs: number;
  /** Plafonds de débit par adresse (TASKS.md 8.1). */
  rateLimit: RateLimitPolicy;
  /** Horloge du service. Injectable pour franchir une expiration sans attendre. */
  now?: () => Date;
};

/**
 * Empreinte comparée quand le nom de connexion ne correspond à aucun compte.
 *
 * Calculée une fois au démarrage, sur un secret aléatoire que personne ne
 * connaît — y compris nous : elle ne peut correspondre à rien. Son rôle est de
 * faire durer la réponse aussi longtemps qu'une vérification réelle, pour que
 * le chronomètre ne trahisse pas l'existence d'un compte.
 */
async function buildDecoyHash(): Promise<string> {
  return hashSecret(randomBytes(32).toString('base64url'));
}

export async function createApiService(options: ServiceOptions): Promise<ApiService> {
  const tokens = createTokenService({
    secret: options.jwtSecret,
    accessTtlMinutes: options.accessTtlMinutes,
    refreshTtlDays: options.refreshTtlDays,
    ...(options.now ? { now: options.now } : {}),
  });

  const scopeResolver = createUnitScopeResolver({
    descendantUnitIds,
    ttlMs: options.unitScopeTtlMs,
  });

  const audit = createAuditWriter();

  const alertPublisher = createAlertPublisher(options.now ? { now: options.now } : {});

  const authService = createAuthService({
    repository: createAuthRepository(),
    tokens,
    audit,
    lockoutThreshold: options.lockoutThreshold,
    lockoutMinutes: options.lockoutMinutes,
    decoyHash: await buildDecoyHash(),
    ...(options.now ? { now: options.now } : {}),
  });

  const app = createApp({
    authService,
    authenticate: createAuthenticate({ tokens, scopeResolver }),
    audit,
    fleet: createFleetRepository(),
    positions: createPositionsRepository(),
    geofences: createGeofencesRepository(),
    annotations: createAnnotationsRepository(),
    directory: createDirectoryRepository(),
    messages: createMessagesRepository(),
    alerts: createAlertsRepository(),
    systemHealth: createHealthRepository(),
    alertPublisher,
    webOrigin: options.webOrigin,
    rateLimit: options.rateLimit,
    ...(options.now ? { now: options.now } : {}),
  });

  return { app, tokens, scopeResolver, alertPublisher };
}
