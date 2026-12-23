// Assemblage de l'API.
//
// Séparé de `index.ts`, qui ouvre le port, et de `service.ts`, qui fabrique
// les dépendances réelles : une application construite à partir de dépendances
// injectées se teste sans réseau et, pour l'essentiel, sans base de données.
//
// L'ordre de montage n'est pas indifférent. `/auth/login` est la seule route
// joignable sans jeton ; tout ce qui la précède s'applique donc à un anonyme,
// et tout ce qui la suit doit passer par `authenticate`.

import cors from 'cors';
import express from 'express';
import type { Express, RequestHandler } from 'express';
import helmet from 'helmet';

import { contentLengthGuard } from './http/body';
import { errorHandler } from './http/errors';
import { createRateLimit } from './middleware/rate-limit';
import { createAuthRouter } from './modules/auth/router';
import type { AuthService } from './modules/auth/service';
import { createAuditRouter } from './modules/audit/router';
import { createAnnotationsRouter } from './modules/annotations/router';
import { createDirectoryRouter } from './modules/admin/router';
import type { DirectoryRepository } from './modules/admin/repository';
import type { AnnotationsRepository } from './modules/annotations/repository';
import type { AuditWriter } from './modules/audit/writer';
import { createFleetRouter } from './modules/fleet/router';
import type { FleetRepository } from './modules/fleet/repository';
import { createGeofencesRouter } from './modules/geofences/router';
import type { GeofencesRepository } from './modules/geofences/repository';
import { createHealthRouter } from './modules/admin/health';
import type { HealthRepository } from './modules/admin/health';
import { createAlertsRouter } from './modules/alerts/router';
import type { AlertsRepository } from './modules/alerts/repository';
import { createMessagesRouter } from './modules/messages/router';
import type { MessagesRepository } from './modules/messages/repository';
import { createPositionsRouter } from './modules/positions/router';
import type { PositionsRepository } from './modules/positions/repository';
import type { AlertPublisher } from './realtime/alert-publisher';

export type AppDependencies = {
  authService: AuthService;
  authenticate: (options?: { allowPasswordChangePending?: boolean }) => RequestHandler;
  audit: AuditWriter;
  /**
   * Dépôts des modules métier (phase 3).
   *
   * Injectés plutôt qu'importés par les routeurs : la matrice de tests exigée
   * par TASKS.md 3.9 — nominal, 401, 403, 422 sur chaque route — doit tourner
   * sans PostgreSQL, tandis que le SQL lui-même s'éprouve dans les fichiers
   * `*.db.test.ts` contre la base seedée.
   */
  fleet: FleetRepository;
  positions: PositionsRepository;
  geofences: GeofencesRepository;
  annotations: AnnotationsRepository;
  /** Répertoire d'administration : unités, comptes, véhicules, terminaux. */
  directory: DirectoryRepository;
  messages: MessagesRepository;
  alerts: AlertsRepository;
  systemHealth: HealthRepository;
  /**
   * Diffusion des changements d'état d'alerte (TASKS.md 5.6).
   *
   * Facultative : l'application se monte sans couche temps réel dans les tests
   * de routes, et l'exiger les obligerait à ouvrir un port pour vérifier une
   * réponse HTTP.
   */
  alertPublisher?: AlertPublisher;
  /** Origine autorisée en CORS. Jamais `*` (SECURITY.md §4). */
  webOrigin: string;
  /**
   * Plafonds de débit par adresse (TASKS.md 8.1).
   *
   * Obligatoire, contrairement aux autres options : une API sans limite est une
   * API dont on épuise la base de données avec une boucle de trois lignes. Le
   * rendre facultatif aurait créé un chemin où l'oubli ne se voit pas — les
   * tests qui n'éprouvent pas la limite passent des valeurs larges, ce qui est
   * un choix visible.
   */
  rateLimit: RateLimitPolicy;
  /** Horloge du service, injectable pour figer les âges en test. */
  now?: () => Date;
};

/** Les deux seaux : celui de tout le monde, et celui de la connexion. */
export type RateLimitPolicy = {
  global: { ratePerMinute: number; burst: number };
  /**
   * Connexion : plus serré, et pour une autre raison.
   *
   * Le verrouillage de compte (SECURITY.md §1) arrête l'acharnement sur **un**
   * compte ; il ne voit rien de l'essai d'un même mot de passe sur trois cents
   * comptes, qui ne déclenche aucun verrou. Et chaque tentative coûte un
   * argon2id — dix-neuf mébaoctets et quelques dizaines de millisecondes de
   * processeur, offerts à un anonyme.
   */
  login: { ratePerMinute: number; burst: number };
  /** Horloge du limiteur, en millisecondes. Injectable en test. */
  now?: () => number;
};

export function createApp(deps: AppDependencies): Express {
  const app = express();

  // Derrière le reverse proxy du poste de commandement. Sans ce réglage,
  // `req.ip` vaudrait l'adresse du proxy pour tout le monde — or SECURITY.md
  // §1 exige que l'IP figure au journal des échecs de connexion.
  app.set('trust proxy', true);
  app.disable('x-powered-by');

  /*
   * En-têtes de sécurité (SECURITY.md §4).
   *
   * Sur une API qui ne rend que du JSON, la plupart de ces en-têtes ne
   * s'appliquent à rien — c'est le frontend qui porte la CSP qui compte
   * (`apps/web/next.config.ts`). Ils sont posés quand même : une réponse JSON
   * ouverte dans un onglet, un fichier d'export téléchargé depuis cette origine,
   * une future route de tuiles — il suffit d'un cas pour que « ce n'est que du
   * JSON » cesse d'être vrai, et personne ne repasse ajouter les en-têtes ce
   * jour-là.
   */
  app.use(
    helmet({
      // La ressource **est** demandée depuis une autre origine : le poste sert
      // le frontend sur 3000 et l'API sur 4000. `same-origin`, le défaut,
      // n'interdirait rien à une requête CORS en règle, mais dirait le
      // contraire de ce que le déploiement fait.
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );

  // Plafond global de taille, avant toute route : un corps annoncé hors
  // gabarit est refusé sur son en-tête, sans être lu.
  app.use(contentLengthGuard());

  app.use(
    cors({
      // Une origine nommée, pas un miroir de l'en-tête `Origin` : renvoyer
      // l'origine reçue reviendrait à autoriser tout le monde tout en ayant
      // l'air de filtrer.
      origin: deps.webOrigin,
      // Nécessaire au cookie de rafraîchissement, que le navigateur n'envoie
      // pas en requête inter-origine sans cela.
      credentials: true,
      methods: ['GET', 'POST', 'PATCH', 'DELETE'],
      allowedHeaders: ['Authorization', 'Content-Type'],
    }),
  );

  /*
   * Limitation de débit, montée **après** CORS et **avant** tout le reste.
   *
   * Après CORS parce qu'une pré-vérification `OPTIONS` n'atteint aucune route et
   * ne coûte rien : la compter reviendrait à rationner un navigateur pour son
   * propre protocole. Avant tout le reste — `/health` compris — parce qu'une
   * route ouverte est la première qu'on inonde.
   */
  app.use(
    createRateLimit({
      ...deps.rateLimit.global,
      ...(deps.rateLimit.now ? { now: deps.rateLimit.now } : {}),
    }),
  );

  // Second seau, propre à la connexion. Il s'ajoute au premier : franchir
  // celui-ci n'exonère pas de celui-là.
  app.use(
    '/auth/login',
    createRateLimit({
      ...deps.rateLimit.login,
      ...(deps.rateLimit.now ? { now: deps.rateLimit.now } : {}),
    }),
  );

  // Ouvert : la supervision doit pouvoir constater que le service répond sans
  // détenir de compte. Ne divulgue rien d'exploitable — le tableau de bord
  // santé détaillé (PRD.md §2 F7) est une autre route, réservée.
  app.get('/health', (_req, res) => {
    res.json({ service: 'api', status: 'ok', time: new Date().toISOString() });
  });

  app.use(
    '/auth',
    createAuthRouter({ service: deps.authService, authenticate: deps.authenticate }),
  );

  app.use(
    '/fleet',
    createFleetRouter({
      authenticate: deps.authenticate,
      repository: deps.fleet,
      ...(deps.now ? { now: deps.now } : {}),
    }),
  );

  app.use(
    '/positions',
    createPositionsRouter({
      authenticate: deps.authenticate,
      repository: deps.positions,
      fleet: deps.fleet,
      audit: deps.audit,
      ...(deps.now ? { now: deps.now } : {}),
    }),
  );

  app.use(
    '/geofences',
    createGeofencesRouter({
      authenticate: deps.authenticate,
      repository: deps.geofences,
      audit: deps.audit,
    }),
  );

  app.use(
    '/messages',
    createMessagesRouter({
      authenticate: deps.authenticate,
      repository: deps.messages,
      fleet: deps.fleet,
      audit: deps.audit,
      ...(deps.now ? { now: deps.now } : {}),
    }),
  );

  // Monté à la racine : ce routeur porte `/alerts` **et** `/alert-rules`, deux
  // ressources distinctes de la matrice de permissions mais un seul module
  // (ARCHITECTURE.md §4).
  app.use(
    createAlertsRouter({
      authenticate: deps.authenticate,
      repository: deps.alerts,
      fleet: deps.fleet,
      audit: deps.audit,
      ...(deps.alertPublisher ? { alerts: deps.alertPublisher } : {}),
      ...(deps.now ? { now: deps.now } : {}),
    }),
  );

  app.use(
    '/annotations',
    createAnnotationsRouter({ authenticate: deps.authenticate, repository: deps.annotations }),
  );

  /*
   * Monté à la racine : ce routeur porte `/units` et `/vehicles` — des
   * répertoires que tout le monde lit — **et** le CRUD `/admin/…`, réservé à
   * l'administrateur par la matrice de permissions. Un seul module, deux
   * niveaux d'accès, comme le routeur d'alertes qui porte `/alerts` et
   * `/alert-rules`.
   */
  app.use(
    createDirectoryRouter({
      authenticate: deps.authenticate,
      repository: deps.directory,
      audit: deps.audit,
      ...(deps.now ? { now: deps.now } : {}),
    }),
  );

  app.use('/admin', createAuditRouter({ authenticate: deps.authenticate, audit: deps.audit }));

  app.use(
    '/admin',
    createHealthRouter({
      authenticate: deps.authenticate,
      repository: deps.systemHealth,
      ...(deps.now ? { now: deps.now } : {}),
    }),
  );

  app.use(errorHandler);

  return app;
}
