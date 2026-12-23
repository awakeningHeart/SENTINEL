// Matrice d'accès de toutes les routes (TASKS.md 3.9).
//
// Les fichiers par module éprouvent chacun leur route en détail — nominal
// compris. Celui-ci fait autre chose, et c'est le seul à le faire : il balaie
// **l'ensemble** des routes montées, et vérifie sur chacune les trois refus qui
// doivent tenir partout.
//
//   - **401** sans jeton, sur toutes sauf les deux sondes publiques ;
//   - **403** pour un rôle sans le droit correspondant ;
//   - **422** sur une requête mal formée, là où il y a quelque chose à former.
//
// La liste des routes n'est pas recopiée à la main : elle est **extraite de
// l'application montée**, puis confrontée à la table ci-dessous. Une route
// ajoutée demain sans être déclarée ici fait échouer le test — c'est ce qui
// maintient le critère de sortie vrai après la phase 3, plutôt qu'au jour où il
// a été écrit.

import type { Express } from 'express';
import request from 'supertest';
import type { Response } from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';

import { buildHarness, errorBody, CMD, NIA } from './helpers/build-app';
import type { Harness } from './helpers/build-app';
import { NIAMEY_VEHICLE, UNKNOWN_ID } from './helpers/fixtures';

type Method = 'get' | 'post' | 'patch' | 'delete';
type Actor = 'ADMIN' | 'COMMANDANT' | 'OPERATEUR' | 'ANALYSTE' | 'TERMINAL';

type RouteCase = {
  method: Method;
  /** Chemin réel appelé, paramètres résolus. */
  path: string;
  /** Chemin de montage, tel qu'Express le déclare (`/messages/:id/status`). */
  declared: string;
  /** Ouverte sans jeton : les sondes de supervision, et elles seules. */
  public?: boolean;
  /** Rôles qui doivent recevoir 403. */
  forbidden: Actor[];
  /** Corps envoyé pour les cas 403 — un refus doit précéder toute validation. */
  body?: object;
  /** Variante volontairement invalide, qui doit rendre 422. */
  invalid?: { path?: string; body?: object; actor?: Actor; unitId?: string };
};

const VEHICLE = NIAMEY_VEHICLE.id;

/**
 * Une entrée par route montée.
 *
 * Les rôles listés en `forbidden` viennent de la matrice de permissions
 * (`@sentinel/shared/permissions`), jamais d'une intuition : ce test vérifie que
 * le montage la respecte, pas qu'il fait ce qu'on croit.
 */
const ROUTES: RouteCase[] = [
  // --- Sondes publiques ------------------------------------------------------
  { method: 'get', path: '/health', declared: '/health', public: true, forbidden: [] },

  // --- Session ---------------------------------------------------------------
  // `/auth/*` a son propre fichier (`http-auth.test.ts`) : ces routes sont
  // ouvertes par construction — on ne peut pas exiger un jeton pour en obtenir un.
  { method: 'post', path: '/auth/login', declared: '/login', public: true, forbidden: [] },
  { method: 'post', path: '/auth/refresh', declared: '/refresh', public: true, forbidden: [] },
  { method: 'post', path: '/auth/logout', declared: '/logout', public: true, forbidden: [] },
  {
    method: 'post',
    path: '/auth/change-password',
    declared: '/change-password',
    forbidden: [],
  },
  { method: 'get', path: '/auth/me', declared: '/me', forbidden: [] },

  // --- Flotte ----------------------------------------------------------------
  {
    method: 'get',
    path: '/fleet/snapshot',
    declared: '/snapshot',
    // `position` refusée à l'analyste : « pas de temps réel » (PRD.md §1).
    forbidden: ['ANALYSTE', 'TERMINAL'],
  },

  // --- Historique ------------------------------------------------------------
  {
    method: 'get',
    path: `/positions?vehicleId=${VEHICLE}`,
    declared: '/',
    forbidden: ['TERMINAL'],
    invalid: { path: '/positions' },
  },
  {
    method: 'get',
    path: `/positions/stats?vehicleId=${VEHICLE}`,
    declared: '/stats',
    forbidden: ['TERMINAL'],
    invalid: { path: '/positions/stats?vehicleId=pas-un-uuid' },
  },
  {
    method: 'get',
    path: `/positions/export?vehicleId=${VEHICLE}`,
    declared: '/export',
    forbidden: ['TERMINAL'],
    invalid: { path: `/positions/export?vehicleId=${VEHICLE}&format=xlsx` },
  },

  // --- Zones -----------------------------------------------------------------
  {
    method: 'get',
    path: '/geofences',
    declared: '/',
    forbidden: ['TERMINAL'],
    invalid: { path: '/geofences?kind=NIMPORTE' },
  },
  {
    method: 'get',
    path: `/geofences/${UNKNOWN_ID}`,
    declared: '/:id',
    forbidden: ['TERMINAL'],
    invalid: { path: '/geofences/pas-un-uuid' },
  },
  {
    method: 'post',
    path: '/geofences',
    declared: '/',
    // « Pas de config » pour l'opérateur, rien du tout pour l'analyste (PRD.md §1).
    forbidden: ['OPERATEUR', 'ANALYSTE', 'TERMINAL'],
    body: { name: 'Zone', kind: 'AUTORISEE', shape: square() },
    invalid: { body: { name: 'Zone', kind: 'AUTORISEE' }, actor: 'COMMANDANT', unitId: CMD },
  },
  {
    method: 'patch',
    path: `/geofences/${UNKNOWN_ID}`,
    declared: '/:id',
    forbidden: ['OPERATEUR', 'ANALYSTE', 'TERMINAL'],
    body: { name: 'Zone' },
    invalid: { body: {}, actor: 'COMMANDANT', unitId: CMD },
  },
  {
    method: 'delete',
    path: `/geofences/${UNKNOWN_ID}`,
    declared: '/:id',
    forbidden: ['OPERATEUR', 'ANALYSTE', 'TERMINAL'],
    invalid: { path: '/geofences/pas-un-uuid', actor: 'COMMANDANT', unitId: CMD },
  },

  // --- Répertoires et administration (PRD.md §2 F7) ---------------------------
  //
  // Deux lectures ouvertes à tous ceux qui lisent la carte — un `unitId` sans
  // nom d'unité est une énigme, et l'analyste a besoin des indicatifs pour
  // choisir une trace —, et un CRUD réservé à l'administrateur par la matrice
  // de permissions.
  {
    method: 'get',
    path: '/units',
    declared: '/units',
    forbidden: ['TERMINAL'],
    invalid: { path: '/units?unite=1' },
  },
  {
    method: 'get',
    path: '/vehicles',
    declared: '/vehicles',
    forbidden: ['TERMINAL'],
    invalid: { path: '/vehicles?unitId=1' },
  },
  {
    method: 'get',
    path: '/admin/users',
    declared: '/admin/users',
    forbidden: ['COMMANDANT', 'OPERATEUR', 'ANALYSTE', 'TERMINAL'],
    invalid: { path: '/admin/users?role=ADMIN', actor: 'ADMIN', unitId: CMD },
  },
  {
    method: 'post',
    path: '/admin/users',
    declared: '/admin/users',
    forbidden: ['COMMANDANT', 'OPERATEUR', 'ANALYSTE', 'TERMINAL'],
    body: { username: 'nouveau.compte', fullName: 'Nouveau', role: 'OPERATEUR', unitId: NIA },
    // Un rôle machine ne se crée pas : il ne se connecte pas par mot de passe.
    invalid: {
      body: { username: 'terminal.x', fullName: 'Terminal', role: 'TERMINAL', unitId: NIA },
      actor: 'ADMIN',
      unitId: CMD,
    },
  },
  {
    method: 'patch',
    path: `/admin/users/${UNKNOWN_ID}`,
    declared: '/admin/users/:id',
    forbidden: ['COMMANDANT', 'OPERATEUR', 'ANALYSTE', 'TERMINAL'],
    body: { fullName: 'Autre nom' },
    invalid: { body: {}, actor: 'ADMIN', unitId: CMD },
  },
  {
    method: 'post',
    path: `/admin/users/${UNKNOWN_ID}/password`,
    declared: '/admin/users/:id/password',
    forbidden: ['COMMANDANT', 'OPERATEUR', 'ANALYSTE', 'TERMINAL'],
    invalid: { path: '/admin/users/pas-un-uuid/password', actor: 'ADMIN', unitId: CMD },
  },
  {
    method: 'post',
    path: '/admin/vehicles',
    declared: '/admin/vehicles',
    forbidden: ['COMMANDANT', 'OPERATEUR', 'ANALYSTE', 'TERMINAL'],
    body: { callSign: 'NIA-99', type: 'LEGER', unitId: NIA },
    invalid: {
      body: { callSign: 'minuscules', type: 'LEGER', unitId: NIA },
      actor: 'ADMIN',
      unitId: CMD,
    },
  },
  {
    method: 'patch',
    path: `/admin/vehicles/${UNKNOWN_ID}`,
    declared: '/admin/vehicles/:id',
    forbidden: ['COMMANDANT', 'OPERATEUR', 'ANALYSTE', 'TERMINAL'],
    body: { isActive: false },
    invalid: { body: { maxSpeedKmh: 5 }, actor: 'ADMIN', unitId: CMD },
  },
  {
    method: 'get',
    path: '/admin/devices',
    declared: '/admin/devices',
    // Le commandant lit les terminaux (état de la flotte), il ne les configure
    // pas — c'est la ligne `device: ['read']` de la matrice.
    forbidden: ['OPERATEUR', 'ANALYSTE', 'TERMINAL'],
    invalid: { path: '/admin/devices?revoked=true', actor: 'ADMIN', unitId: CMD },
  },
  {
    method: 'post',
    path: '/admin/devices',
    declared: '/admin/devices',
    forbidden: ['COMMANDANT', 'OPERATEUR', 'ANALYSTE', 'TERMINAL'],
    body: { serial: 'SN-0001' },
    invalid: { body: { serial: 'a' }, actor: 'ADMIN', unitId: CMD },
  },
  {
    method: 'post',
    path: `/admin/devices/${UNKNOWN_ID}/rotate-key`,
    declared: '/admin/devices/:id/rotate-key',
    forbidden: ['COMMANDANT', 'OPERATEUR', 'ANALYSTE', 'TERMINAL'],
    invalid: { path: '/admin/devices/pas-un-uuid/rotate-key', actor: 'ADMIN', unitId: CMD },
  },
  {
    method: 'post',
    path: `/admin/devices/${UNKNOWN_ID}/revoke`,
    declared: '/admin/devices/:id/revoke',
    forbidden: ['COMMANDANT', 'OPERATEUR', 'ANALYSTE', 'TERMINAL'],
    invalid: { path: '/admin/devices/pas-un-uuid/revoke', actor: 'ADMIN', unitId: CMD },
  },
  {
    method: 'post',
    path: `/admin/devices/${UNKNOWN_ID}/assignment`,
    declared: '/admin/devices/:id/assignment',
    forbidden: ['COMMANDANT', 'OPERATEUR', 'ANALYSTE', 'TERMINAL'],
    body: { vehicleId: null },
    invalid: { body: { vehicleId: 'pas-un-uuid' }, actor: 'ADMIN', unitId: CMD },
  },

  // --- Annotations partagées (PRD.md §2 F6) ----------------------------------
  //
  // L'`ANALYSTE` **lit** : les annotations font partie de la situation qu'il
  // analyse, au même titre que les zones et les alertes. Il n'en pose aucune,
  // et le `TERMINAL` n'a rien du tout.
  {
    method: 'get',
    path: '/annotations',
    declared: '/',
    forbidden: ['TERMINAL'],
    invalid: { path: '/annotations?kind=NIMPORTE' },
  },
  {
    method: 'get',
    path: `/annotations/${UNKNOWN_ID}`,
    declared: '/:id',
    forbidden: ['TERMINAL'],
    invalid: { path: '/annotations/pas-un-uuid' },
  },
  {
    method: 'post',
    path: '/annotations',
    declared: '/',
    forbidden: ['ANALYSTE', 'TERMINAL'],
    body: { kind: 'MARKER', label: 'Point de rendez-vous', geometry: marker() },
    // Genre et géométrie qui se contredisent : le refus doit venir de la
    // frontière, pas de la base.
    invalid: {
      body: {
        kind: 'MARKER',
        label: 'Incohérent',
        geometry: {
          type: 'LineString',
          coordinates: [
            [2, 13],
            [2.1, 13.1],
          ],
        },
      },
      actor: 'OPERATEUR',
      unitId: NIA,
    },
  },
  {
    method: 'patch',
    path: `/annotations/${UNKNOWN_ID}`,
    declared: '/:id',
    forbidden: ['ANALYSTE', 'TERMINAL'],
    body: { label: 'Autre libellé' },
    invalid: { body: {}, actor: 'OPERATEUR', unitId: NIA },
  },
  {
    method: 'delete',
    path: `/annotations/${UNKNOWN_ID}`,
    declared: '/:id',
    forbidden: ['ANALYSTE', 'TERMINAL'],
    invalid: { path: '/annotations/pas-un-uuid', actor: 'OPERATEUR', unitId: NIA },
  },

  // --- Messagerie ------------------------------------------------------------
  {
    method: 'get',
    path: '/messages',
    declared: '/',
    // « Pas de messagerie » pour l'analyste (PRD.md §1).
    forbidden: ['ANALYSTE', 'TERMINAL'],
    invalid: { path: '/messages?limit=500' },
  },
  {
    method: 'get',
    path: `/messages/${UNKNOWN_ID}`,
    declared: '/:id',
    forbidden: ['ANALYSTE', 'TERMINAL'],
    invalid: { path: '/messages/pas-un-uuid' },
  },
  {
    method: 'post',
    path: '/messages',
    declared: '/',
    forbidden: ['ANALYSTE', 'TERMINAL'],
    body: { code: 'RAS', target: { kind: 'vehicle', vehicleId: VEHICLE } },
    invalid: { body: { code: 'LIBRE', target: { kind: 'vehicle', vehicleId: VEHICLE } } },
  },
  {
    method: 'patch',
    path: `/messages/${UNKNOWN_ID}/status`,
    declared: '/:id/status',
    forbidden: ['ANALYSTE', 'TERMINAL'],
    body: { status: 'LU' },
    invalid: { body: { status: 'ARCHIVE' } },
  },

  // --- Alertes ---------------------------------------------------------------
  {
    method: 'get',
    path: '/alerts',
    declared: '/alerts',
    forbidden: ['TERMINAL'],
    invalid: { path: '/alerts?status=OUVERTE' },
  },
  {
    method: 'get',
    path: `/alerts/${UNKNOWN_ID}`,
    declared: '/alerts/:id',
    forbidden: ['TERMINAL'],
    invalid: { path: '/alerts/pas-un-uuid' },
  },
  {
    method: 'post',
    path: `/alerts/${UNKNOWN_ID}/ack`,
    declared: '/alerts/:id/ack',
    forbidden: ['ANALYSTE', 'TERMINAL'],
    invalid: { path: '/alerts/pas-un-uuid/ack' },
  },
  {
    method: 'post',
    path: `/alerts/${UNKNOWN_ID}/resolve`,
    declared: '/alerts/:id/resolve',
    // L'opérateur acquitte, le commandant clôt (PRD.md §1).
    forbidden: ['OPERATEUR', 'ANALYSTE', 'TERMINAL'],
    body: { resolution: 'ok' },
    invalid: { body: {}, actor: 'COMMANDANT', unitId: CMD },
  },
  {
    method: 'get',
    path: '/alert-rules',
    declared: '/alert-rules',
    forbidden: ['ANALYSTE', 'TERMINAL'],
    invalid: { path: '/alert-rules?type=PANNE_MOTEUR' },
  },
  {
    method: 'post',
    path: '/alert-rules',
    declared: '/alert-rules',
    // Seul l'administrateur configure le moteur d'alertes (PRD.md §1).
    forbidden: ['COMMANDANT', 'OPERATEUR', 'ANALYSTE', 'TERMINAL'],
    body: { type: 'PERTE_COMM', params: { minutes: 20 } },
    invalid: { body: { type: 'PERTE_COMM', params: { thresholdPct: 20 } }, actor: 'ADMIN' },
  },
  {
    method: 'patch',
    path: `/alert-rules/${UNKNOWN_ID}`,
    declared: '/alert-rules/:id',
    forbidden: ['COMMANDANT', 'OPERATEUR', 'ANALYSTE', 'TERMINAL'],
    body: { isEnabled: false },
    invalid: { body: {}, actor: 'ADMIN' },
  },
  {
    method: 'delete',
    path: `/alert-rules/${UNKNOWN_ID}`,
    declared: '/alert-rules/:id',
    forbidden: ['COMMANDANT', 'OPERATEUR', 'ANALYSTE', 'TERMINAL'],
    invalid: { path: '/alert-rules/pas-un-uuid', actor: 'ADMIN' },
  },

  // --- Administration --------------------------------------------------------
  {
    method: 'get',
    path: '/admin/audit',
    declared: '/audit',
    forbidden: ['COMMANDANT', 'OPERATEUR', 'ANALYSTE', 'TERMINAL'],
    invalid: { path: '/admin/audit?action=CE_QUE_JE_VEUX', actor: 'ADMIN' },
  },
  {
    method: 'get',
    path: '/admin/health',
    declared: '/health',
    forbidden: ['OPERATEUR', 'ANALYSTE', 'TERMINAL'],
  },
];

function square(): object {
  return {
    type: 'Polygon',
    coordinates: [
      [
        [2.0, 13.4],
        [2.2, 13.4],
        [2.2, 13.6],
        [2.0, 13.6],
        [2.0, 13.4],
      ],
    ],
  };
}

let harness: Harness;

beforeEach(() => {
  harness = buildHarness({ decoyHash: 'sans objet', users: [] });
});

async function call(
  route: RouteCase,
  options: { actor?: Actor; unitId?: string; path?: string; body?: object } = {},
): Promise<Response> {
  const path = options.path ?? route.path;
  const agent = request(harness.app)[route.method](path);

  if (options.actor !== undefined) {
    const token = await harness.tokenFor({
      role: options.actor,
      unitId: options.unitId ?? (options.actor === 'OPERATEUR' ? NIA : CMD),
    });
    agent.set('Authorization', `Bearer ${token}`);
  }

  const body = options.body ?? route.body;

  return body === undefined ? agent : agent.send(body);
}

const label = (route: RouteCase): string => `${route.method.toUpperCase()} ${route.path}`;

describe('401 — toute route métier exige un jeton', () => {
  for (const route of ROUTES.filter((candidate) => candidate.public !== true)) {
    it(label(route), async () => {
      const response = await call(route);

      expect(response.status).toBe(401);
      expect(errorBody(response).code).toBe('UNAUTHENTICATED');
    });
  }
});

describe('403 — chaque rôle est arrêté sur ce que la matrice lui refuse', () => {
  for (const route of ROUTES.filter((candidate) => candidate.forbidden.length > 0)) {
    for (const actor of route.forbidden) {
      it(`${label(route)} — ${actor}`, async () => {
        const response = await call(route, { actor });

        expect(response.status).toBe(403);
        expect(errorBody(response).code).toBe('FORBIDDEN');
      });
    }
  }
});

describe('422 — une requête mal formée est refusée avant tout traitement', () => {
  for (const route of ROUTES.filter((candidate) => candidate.invalid !== undefined)) {
    it(label(route), async () => {
      const invalid = route.invalid ?? {};
      const response = await call(route, {
        actor: invalid.actor ?? 'OPERATEUR',
        ...(invalid.unitId === undefined ? {} : { unitId: invalid.unitId }),
        ...(invalid.path === undefined ? {} : { path: invalid.path }),
        ...(invalid.body === undefined ? {} : { body: invalid.body }),
      });

      expect(response.status).toBe(422);
      expect(errorBody(response).code).toBe('VALIDATION_FAILED');
      // Le détail nomme le champ fautif : sans lui, « requête invalide » n'aide
      // personne à corriger sa requête.
      expect(response.body).toHaveProperty('details');
    });
  }
});

/**
 * La couture entre cette table et l'application réelle.
 *
 * Les routes sont lues sur la pile d'Express plutôt que recopiées : une route
 * ajoutée sans être déclarée ici ferait échouer ce test, et le critère de sortie
 * de la phase 3 — « une collection couvrant toute l'API » — resterait vrai après
 * la phase 3.
 */
describe('exhaustivité', () => {
  it('couvre toutes les routes montées par l’application', () => {
    const mounted = mountedRoutes(harness.app);
    const declared = new Set(ROUTES.map((route) => `${route.method} ${route.declared}`));

    const missing = [...mounted].filter((route) => !declared.has(route));

    expect(missing).toEqual([]);
  });

  it('ne déclare aucune route que l’application ne monte pas', () => {
    const mounted = mountedRoutes(harness.app);
    const extra = ROUTES.map((route) => `${route.method} ${route.declared}`).filter(
      (route) => !mounted.has(route),
    );

    expect(extra).toEqual([]);
  });
});

/**
 * Chemins montés, lus sur la pile de routage d'Express.
 *
 * `app._router` est une propriété interne : c'est le prix à payer pour une
 * vérification qui ne dépend pas de la mémoire du relecteur. Le chemin rendu est
 * celui **déclaré par le routeur** (`/:id/status`), sans son préfixe de montage —
 * reconstituer ce dernier demanderait de désassembler l'expression régulière du
 * point de montage, ce qui serait autrement plus fragile que ce que ce test
 * cherche à éviter.
 */
/** Un marqueur valide, pour les corps de requête qui doivent passer la validation. */
function marker(): unknown {
  return { type: 'Point', coordinates: [2.1, 13.5] };
}

function mountedRoutes(app: Express): Set<string> {
  type Layer = {
    route?: { path: string; methods: Record<string, boolean> };
    handle?: { stack?: Layer[] };
  };

  const routes = new Set<string>();

  const walk = (layers: Layer[]): void => {
    for (const layer of layers) {
      if (layer.route) {
        for (const [method, enabled] of Object.entries(layer.route.methods)) {
          if (enabled) routes.add(`${method} ${layer.route.path}`);
        }
        continue;
      }

      if (layer.handle?.stack) walk(layer.handle.stack);
    }
  };

  walk((app as unknown as { _router: { stack: Layer[] } })._router.stack);

  return routes;
}
