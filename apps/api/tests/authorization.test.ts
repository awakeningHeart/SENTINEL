// Contrôle d'accès de bout en bout (TASKS.md 2.7).
//
// « Un OPERATEUR de l'unité A ne peut lire aucune donnée de l'unité B », et le
// critère de sortie ajoute : « y compris tentatives de contournement par ID
// direct ».
//
// Les routes métier n'existent qu'en phase 3. Ce fichier monte donc une route
// **représentative**, assemblée à partir des middlewares réels
// (`authenticate`, `requirePermission`, `assertUnitVisible`, `unitScopeFilter`)
// et d'un jeu de véhicules en mémoire. Ce n'est pas un décor : c'est exactement
// la chaîne que `GET /vehicles/:id` empruntera, éprouvée avant d'être écrite —
// et si la phase 3 s'en écarte, ce fichier restera vert à tort. La couture avec
// de vraies données est faite dans `scope.db.test.ts`, contre la base seedée.
//
// Deux axes, ceux que SECURITY.md §3 rend obligatoires :
//   - **vertical** : un OPERATEUR sur une route ADMIN ;
//   - **horizontal** : Niamey vers Tillabéri, par liste et par identifiant.

import { hashSecret } from '@sentinel/shared/crypto';
import express from 'express';
import type { Express } from 'express';
import request from 'supertest';
import type { Response as SupertestResponse } from 'supertest';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { errorHandler, handle } from '../src/http/errors';
import { sessionOf } from '../src/middleware/authenticate';
import { assertUnitVisible, requirePermission } from '../src/middleware/require-permission';
import { unitScopeFilter } from '../src/modules/scope/visible-units';
import { authBody, bodyOf, buildHarness, errorBody, CMD, NIA, TIL } from './helpers/build-app';
import type { Harness } from './helpers/build-app';

const PASSWORD = 'Zephyr-4291-Dune';

/** Flotte réduite du seed, une par unité (packages/db/prisma/seed-data.ts). */
const VEHICLES = [
  { id: 'aaaaaaaa-0001-4000-8000-000000000001', callSign: 'NIA-01', unitId: NIA },
  { id: 'aaaaaaaa-0002-4000-8000-000000000002', callSign: 'TIL-01', unitId: TIL },
  { id: 'aaaaaaaa-0003-4000-8000-000000000003', callSign: 'CMD-01', unitId: CMD },
] as const;

const TILLABERI_VEHICLE = VEHICLES[1];
const UNKNOWN_VEHICLE = 'aaaaaaaa-9999-4000-8000-000000000999';

/** Formes rendues par la route représentative, nommées pour que les assertions portent. */
type FleetBody = { vehicles: { callSign: string; unitId: string }[] };
type VehicleBody = { vehicle?: { callSign: string; unitId: string } };

const fleetOf = (response: SupertestResponse): FleetBody => bodyOf(response);
const vehicleOf = (response: SupertestResponse): VehicleBody => bodyOf(response);

let passwordHash: string;
let decoyHash: string;

beforeAll(async () => {
  passwordHash = await hashSecret(PASSWORD);
  decoyHash = await hashSecret('leurre');
}, 30_000);

let harness: Harness;
let app: Express;

/**
 * Route représentative des lectures de la phase 3.
 *
 * `GET /vehicles` filtre en amont, à la façon d'un `where` SQL
 * (`unitScopeFilter`). `GET /vehicles/:id` lit par clé primaire, où aucun
 * filtre ne s'applique naturellement : c'est là que `assertUnitVisible`
 * intervient, et c'est précisément la forme qu'emprunte une tentative de
 * contournement par identifiant deviné.
 */
function mountFleet(harness: Harness): Express {
  const app = express();

  app.get(
    '/vehicles',
    harness.authenticate(),
    requirePermission('read', 'vehicle'),
    handle(async (req, res) => {
      const scope = await sessionOf(req).scope();
      const filter = unitScopeFilter(scope);

      // Le filtre est appliqué à la sélection, jamais après : charger puis
      // écarter laisserait fuir le compte de lignes et la durée de réponse.
      const visible = VEHICLES.filter(
        (vehicle) => filter.unitId === undefined || filter.unitId.in.includes(vehicle.unitId),
      );

      res.json({ vehicles: visible });
    }),
  );

  app.get(
    '/vehicles/:id',
    harness.authenticate(),
    requirePermission('read', 'vehicle'),
    handle(async (req, res) => {
      const scope = await sessionOf(req).scope();
      const vehicle = VEHICLES.find((candidate) => candidate.id === req.params['id']);

      assertUnitVisible(scope, vehicle?.unitId);

      res.json({ vehicle });
    }),
  );

  app.use(errorHandler);
  return app;
}

async function tokenFor(username: string): Promise<string> {
  const response = await request(harness.app)
    .post('/auth/login')
    .send({ username, password: PASSWORD });

  if (response.status !== 200) {
    throw new Error(`connexion impossible pour ${username} : ${response.status}`);
  }

  return authBody(response).accessToken;
}

beforeEach(() => {
  harness = buildHarness({
    decoyHash,
    users: [
      { username: 'admin', passwordHash, role: 'ADMIN', unitId: CMD },
      { username: 'commandant', passwordHash, role: 'COMMANDANT', unitId: CMD },
      { username: 'operateur.niamey', passwordHash, role: 'OPERATEUR', unitId: NIA },
      { username: 'operateur.tillaberi', passwordHash, role: 'OPERATEUR', unitId: TIL },
      { username: 'analyste', passwordHash, role: 'ANALYSTE', unitId: CMD },
    ],
  });

  app = mountFleet(harness);
});

describe('escalade verticale — OPERATEUR vers une route ADMIN', () => {
  it.each(['operateur.niamey', 'commandant', 'analyste'])(
    "refuse l'accès au journal d'audit à %s",
    async (username) => {
      const response = await request(harness.app)
        .get('/admin/audit')
        .set('Authorization', `Bearer ${await tokenFor(username)}`);

      expect(response.status).toBe(403);
      expect(errorBody(response).code).toBe('FORBIDDEN');
    },
  );

  it("n'expose pas dans la réponse le motif exact du refus", async () => {
    const response = await request(harness.app)
      .get('/admin/audit')
      .set('Authorization', `Bearer ${await tokenFor('operateur.niamey')}`);

    // Le rôle et l'action demandée restent dans les journaux du serveur.
    expect(response.body).toEqual({ error: 'action non autorisée', code: 'FORBIDDEN' });
  });

  it('refuse aussi sans aucun jeton — le 403 ne remplace pas le 401', async () => {
    const response = await request(harness.app).get('/admin/audit');

    expect(response.status).toBe(401);
  });
});

describe('cloisonnement horizontal — Niamey ne voit pas Tillabéri', () => {
  it('ne liste que les véhicules de son unité', async () => {
    const response = await request(app)
      .get('/vehicles')
      .set('Authorization', `Bearer ${await tokenFor('operateur.niamey')}`);

    expect(response.status).toBe(200);
    expect(fleetOf(response).vehicles.map((v) => v.callSign)).toEqual(['NIA-01']);
  });

  it("ne laisse pas non plus voir l'unité parente", async () => {
    const response = await request(app)
      .get('/vehicles')
      .set('Authorization', `Bearer ${await tokenFor('operateur.niamey')}`);

    // La visibilité descend l'arbre, elle ne le remonte pas : un opérateur de
    // compagnie ne voit pas les moyens du groupement.
    expect(JSON.stringify(response.body)).not.toContain('CMD-01');
  });

  it('donne à un commandant du groupement tout son arbre', async () => {
    const response = await request(app)
      .get('/vehicles')
      .set('Authorization', `Bearer ${await tokenFor('commandant')}`);

    expect(
      fleetOf(response)
        .vehicles.map((v) => v.callSign)
        .sort(),
    ).toEqual(['CMD-01', 'NIA-01', 'TIL-01']);
  });

  describe('contournement par identifiant direct', () => {
    /**
     * Le cœur du critère de sortie. L'opérateur de Niamey connaît — ou devine —
     * l'identifiant d'un véhicule de Tillabéri et le demande explicitement.
     */
    it("répond 404, pas 403, sur un véhicule d'une autre unité", async () => {
      const response = await request(app)
        .get(`/vehicles/${TILLABERI_VEHICLE.id}`)
        .set('Authorization', `Bearer ${await tokenFor('operateur.niamey')}`);

      expect(response.status).toBe(404);
    });

    /**
     * C'est la propriété essentielle, et elle mérite son propre test : la
     * réponse doit être **indiscernable** de celle d'un identifiant qui
     * n'existe pas. Un 403 sur l'un et un 404 sur l'autre suffiraient à
     * énumérer la flotte adverse à coups d'UUID.
     */
    it('répond exactement comme pour un identifiant inexistant', async () => {
      const token = await tokenFor('operateur.niamey');

      const foreign = await request(app)
        .get(`/vehicles/${TILLABERI_VEHICLE.id}`)
        .set('Authorization', `Bearer ${token}`);

      const nonexistent = await request(app)
        .get(`/vehicles/${UNKNOWN_VEHICLE}`)
        .set('Authorization', `Bearer ${token}`);

      expect(foreign.status).toBe(nonexistent.status);
      expect(foreign.body).toEqual(nonexistent.body);
    });

    it('laisse passer le véhicule de sa propre unité', async () => {
      const response = await request(app)
        .get(`/vehicles/${VEHICLES[0].id}`)
        .set('Authorization', `Bearer ${await tokenFor('operateur.niamey')}`);

      expect(response.status).toBe(200);
      expect(vehicleOf(response).vehicle?.callSign).toBe('NIA-01');
    });

    it('laisse passer le même véhicule pour son propre opérateur', async () => {
      const response = await request(app)
        .get(`/vehicles/${TILLABERI_VEHICLE.id}`)
        .set('Authorization', `Bearer ${await tokenFor('operateur.tillaberi')}`);

      expect(response.status).toBe(200);
    });

    it("laisse passer l'administrateur, affranchi de la portée", async () => {
      const response = await request(app)
        .get(`/vehicles/${TILLABERI_VEHICLE.id}`)
        .set('Authorization', `Bearer ${await tokenFor('admin')}`);

      expect(response.status).toBe(200);
    });
  });

  /**
   * La portée est recalculée à chaque requête, jamais lue dans le jeton. Un
   * jeton qui la transporterait serait une autorisation figée pour quinze
   * minutes : un opérateur muté resterait quinze minutes de trop dans son
   * ancienne unité, et un jeton bricolé étendrait sa propre portée.
   */
  it('ne se laisse pas étendre par un jeton forgé côté client', async () => {
    const token = await tokenFor('operateur.niamey');
    const [header, payload, signature] = token.split('.');

    const claims = JSON.parse(Buffer.from(payload ?? '', 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >;
    claims['unitId'] = CMD;
    claims['role'] = 'ADMIN';

    const forged = [
      header,
      Buffer.from(JSON.stringify(claims)).toString('base64url'),
      signature,
    ].join('.');

    const response = await request(app)
      .get(`/vehicles/${TILLABERI_VEHICLE.id}`)
      .set('Authorization', `Bearer ${forged}`);

    // La signature ne couvre plus la charge utile modifiée.
    expect(response.status).toBe(401);
  });
});

describe("le temps réel est refusé à l'analyste (PRD.md §1)", () => {
  /**
   * `ANALYSTE` : « Historique et exports uniquement. Pas de temps réel. » La
   * matrice l'exprime par l'absence de `read` sur `position` ; la phase 4
   * appliquera le même refus à l'abonnement Socket.IO, à partir du même
   * `can()`.
   */
  it('lui refuse la lecture des positions courantes', async () => {
    const positions = express();
    positions.get(
      '/positions',
      harness.authenticate(),
      requirePermission('read', 'position'),
      (_req, res) => res.json({ positions: [] }),
    );
    positions.use(errorHandler);

    const response = await request(positions)
      .get('/positions')
      .set('Authorization', `Bearer ${await tokenFor('analyste')}`);

    expect(response.status).toBe(403);
  });

  it("lui laisse la flotte, qu'il lui faut pour choisir un véhicule", async () => {
    const response = await request(app)
      .get('/vehicles')
      .set('Authorization', `Bearer ${await tokenFor('analyste')}`);

    expect(response.status).toBe(200);
  });
});
