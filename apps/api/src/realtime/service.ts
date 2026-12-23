// Composition de la couche temps réel avec ses dépendances réelles.
//
// Même partage qu'entre `app.ts` et `service.ts` côté REST : `server.ts`
// assemble des dépendances injectées et se teste sans base, ce fichier fabrique
// les dépendances qui parlent à PostgreSQL. Les tests montent donc *le* serveur
// temps réel, et non une copie de son câblage.
//
// Le service de jetons et le résolveur de portée ne sont pas recréés ici : ils
// arrivent de `createApiService`. Deux instances tiendraient deux caches
// d'arborescence, et une réorganisation d'unités prendrait effet à des instants
// différents selon qu'on interroge l'API ou qu'on écoute le flux.

import type { Server as HttpServer } from 'node:http';

import { createAlertEngine } from '../modules/alerts/engine';
import type { AlertEngine } from '../modules/alerts/engine';
import { createEvaluationRepository } from '../modules/alerts/evaluation-repository';
import type { TokenService } from '../modules/auth/tokens';
import type { UnitScopeResolver } from '../modules/scope/visible-units';
import type { AlertPublisher } from './alert-publisher';
import { createVehicleDirectory } from './directory';
import { createHandshakeAuthenticator } from './handshake';
import { createPositionListener } from './listener';
import { createPositionFeed } from './position-feed';
import { createPresenceRegistry } from './presence';
import { createRealtimeRepository } from './repository';
import { createRealtimeServer } from './server';
import type { RealtimeIo } from './server';
import { createSyncHandler } from './sync';

export type RealtimeServiceOptions = {
  httpServer: HttpServer;
  tokens: TokenService;
  scopeResolver: UnitScopeResolver;
  webOrigin: string;
  /** Connexion dédiée à `LISTEN`, distincte du pool de Prisma. */
  databaseUrl: string;
  /**
   * Publieur d'alertes fabriqué par `createApiService`, à brancher ici.
   *
   * Le même objet sert au routeur REST — qui diffuse les acquittements — et au
   * moteur de règles, qui diffuse les ouvertures. Un second publieur donnerait
   * deux chemins vers les mêmes rooms, et le jour où l'un des deux changerait
   * de convention de nommage, la moitié des alertes partirait dans le vide.
   */
  alertPublisher: AlertPublisher;
  /**
   * Journalisation des pannes de la couche temps réel.
   *
   * Sans ce point de sortie, une base injoignable ou une charge illisible
   * échoueraient en silence : le flux s'arrêterait sans que rien ne le dise, et
   * la carte se figerait en donnant l'air d'une flotte à l'arrêt.
   */
  onError?: (error: Error) => void;
};

export type RealtimeService = {
  io: RealtimeIo;
  /**
   * Le moteur d'alertes, alimenté par le même flux de positions que la
   * diffusion.
   *
   * Exposé parce que l'ordonnanceur pg-boss doit pouvoir appeler son balayage
   * périodique — et parce que les tests d'intégration le déclenchent à la main
   * plutôt que d'attendre une minute.
   */
  alerts: AlertEngine;
  /** Arrête la diffusion, l'écoute, puis les sockets. */
  close(): Promise<void>;
};

export async function createRealtimeService(
  options: RealtimeServiceOptions,
): Promise<RealtimeService> {
  const repository = createRealtimeRepository();
  const directory = createVehicleDirectory({ repository });
  const presence = createPresenceRegistry();

  const server = createRealtimeServer({
    httpServer: options.httpServer,
    authenticateHandshake: createHandshakeAuthenticator({
      tokens: options.tokens,
      scopeResolver: options.scopeResolver,
    }),
    presence,
    sync: createSyncHandler({ repository }),
    webOrigin: options.webOrigin,
    ...(options.onError ? { onError: options.onError } : {}),
  });

  // Enveloppées plutôt que passées telles quelles : détacher une méthode de son
  // objet la prive de son `this`. Ni l'une ni l'autre ne s'en sert aujourd'hui,
  // mais rien ne le garantit demain, et la panne serait silencieuse.
  const feed = createPositionFeed({
    directory,
    emit: (rooms, batch) => server.emitPositions(rooms, batch),
    ...(options.onError ? { onError: options.onError } : {}),
  });

  // Branché maintenant que le serveur existe : le routeur REST tient déjà ce
  // publieur depuis `createApiService`, et ses émissions ne partaient nulle
  // part jusqu'ici.
  options.alertPublisher.connect(server);

  const alerts = createAlertEngine({
    repository: createEvaluationRepository(),
    publish: (unitId, alert) => options.alertPublisher.opened(unitId, alert),
    ...(options.onError ? { onError: options.onError } : {}),
  });

  const listener = createPositionListener({
    connectionString: options.databaseUrl,
    onPosition: (position) => {
      feed.accept(position);
      // Le **même** flux nourrit la carte et le moteur (ARCHITECTURE.md §2,
      // étapes 6 et 7). Une seconde écoute `pg_notify` aurait doublé la
      // connexion permanente, et une file intermédiaire aurait pu prendre du
      // retard sur l'une sans qu'on le voie sur l'autre — un marqueur à jour et
      // une alerte de zone en retard de plusieurs minutes.
      alerts.accept(position.vehicleId);
    },
    ...(options.onError ? { onError: options.onError } : {}),
  });

  feed.start();
  alerts.start();
  await listener.start();

  return {
    io: server.io,
    alerts,

    async close(): Promise<void> {
      // Dans cet ordre : ne plus recevoir, puis ne plus évaluer ni diffuser,
      // puis couper. L'inverse laisserait une position arriver après la
      // fermeture des sockets et provoquerait une émission sur un serveur clos.
      await listener.stop();
      feed.stop();
      alerts.stop();
      options.alertPublisher.disconnect();
      await server.close();
    },
  };
}
