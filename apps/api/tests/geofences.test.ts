// CRUD des zones de géorepérage (TASKS.md 3.5 et 3.9).
//
// Quatre routes, la matrice complète — nominal, 401, 403, 422 — et les trois
// règles de portée qui font la particularité de ce module :
//
//   - une zone **sans unité** est visible de tous, et modifiable par personne
//     d'autre qu'un acteur de portée totale ;
//   - une zone d'une autre unité est introuvable (404), pas interdite (403) ;
//   - un `OPERATEUR` lit les zones mais n'en crée aucune (PRD.md §1 : « pas de
//     config »), alors que le `COMMANDANT` les crée (« création de zones »).
//
// Le refus d'un tracé auto-intersecté est ici simulé par le faux dépôt ; c'est
// PostGIS qui le prononce réellement, et `geofences.db.test.ts` le vérifie.

import { geofencesResponseSchema, geofenceViewSchema } from '@sentinel/shared';
import type { GeofenceView } from '@sentinel/shared';
import request from 'supertest';
import type { Response } from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';

import type { AuditRecord } from '../src/modules/audit/writer';
import { bodyOf, buildHarness, errorBody, CMD, NIA, TIL } from './helpers/build-app';
import type { Harness } from './helpers/build-app';
import { createFakeGeofencesRepository, SELF_INTERSECTING } from './helpers/fake-repositories';
import type { FakeGeofence } from './helpers/fake-repositories';
import { UNKNOWN_ID } from './helpers/fixtures';

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

const listOf = (response: Response): { geofences: GeofenceView[] } => bodyOf(response);
const viewOf = (response: Response): GeofenceView => bodyOf(response);

const NIAMEY_ZONE = 'cccccccc-0001-4000-8000-000000000001';
const TILLABERI_ZONE = 'cccccccc-0002-4000-8000-000000000002';
const GLOBAL_ZONE = 'cccccccc-0003-4000-8000-000000000003';
const INACTIVE_ZONE = 'cccccccc-0004-4000-8000-000000000004';

const ZONES: FakeGeofence[] = [
  { id: NIAMEY_ZONE, name: "Zone d'opérations — Niamey", kind: 'AUTORISEE', unitId: NIA },
  { id: TILLABERI_ZONE, name: 'Poste de contrôle nord', kind: 'SURVEILLANCE', unitId: TIL },
  // La berge interdite du seed : sans unité, donc opposable à toute la flotte.
  { id: GLOBAL_ZONE, name: 'Berge du fleuve — accès interdit', kind: 'INTERDITE', unitId: null },
  {
    id: INACTIVE_ZONE,
    name: 'Ancienne zone désactivée',
    kind: 'AUTORISEE',
    unitId: NIA,
    isActive: false,
  },
];

/** Un carré simple autour de Niamey, tracé valide. */
const SQUARE = {
  type: 'Polygon' as const,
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

let harness: Harness;

beforeEach(() => {
  harness = buildHarness({
    decoyHash: 'sans objet : aucun test de ce fichier ne se connecte',
    users: [],
    geofences: createFakeGeofencesRepository(ZONES),
  });
});

type Actor = 'ADMIN' | 'COMMANDANT' | 'OPERATEUR' | 'ANALYSTE' | 'TERMINAL';

async function auth(actor: Actor, unitId: string): Promise<string> {
  return `Bearer ${await harness.tokenFor({ role: actor, unitId })}`;
}

const records = (): AuditRecord[] => harness.audit.mock.calls.map(([record]) => record);

describe('GET /geofences', () => {
  it('refuse une requête sans jeton', async () => {
    const response = await request(harness.app).get('/geofences');

    expect(response.status).toBe(401);
  });

  it('refuse un compte machine', async () => {
    const response = await request(harness.app)
      .get('/geofences')
      .set('Authorization', await auth('TERMINAL', NIA));

    expect(response.status).toBe(403);
  });

  /**
   * L'`ANALYSTE` lit les zones : une trace se relit à côté des zones qu'elle
   * traverse, et les lui retirer rendrait l'analyse post-mission impraticable.
   */
  it("ouvre la lecture à l'analyste", async () => {
    const response = await request(harness.app)
      .get('/geofences')
      .set('Authorization', await auth('ANALYSTE', CMD));

    expect(response.status).toBe(200);
  });

  it("rend les zones de l'unité et les zones globales, actives seulement", async () => {
    const response = await request(harness.app)
      .get('/geofences')
      .set('Authorization', await auth('OPERATEUR', NIA));

    const names = listOf(response).geofences.map((zone) => zone.name);
    expect(names).toEqual(['Berge du fleuve — accès interdit', "Zone d'opérations — Niamey"]);
  });

  /**
   * La zone globale doit rester visible partout : elle s'applique à tout le
   * monde, et l'écarter du filtre la ferait disparaître des cartes tout en
   * continuant à déclencher des alertes.
   */
  it("montre la zone sans unité à une unité qui n'en est pas propriétaire", async () => {
    const response = await request(harness.app)
      .get('/geofences')
      .set('Authorization', await auth('OPERATEUR', TIL));

    const ids = listOf(response).geofences.map((zone) => zone.id);
    expect(ids).toContain(GLOBAL_ZONE);
    expect(ids).not.toContain(NIAMEY_ZONE);
  });

  it('inclut les zones désactivées sur demande', async () => {
    const response = await request(harness.app)
      .get('/geofences?includeInactive=true')
      .set('Authorization', await auth('OPERATEUR', NIA));

    expect(listOf(response).geofences.map((zone) => zone.id)).toContain(INACTIVE_ZONE);
  });

  it('filtre par type', async () => {
    const response = await request(harness.app)
      .get('/geofences?kind=INTERDITE')
      .set('Authorization', await auth('COMMANDANT', CMD));

    expect(listOf(response).geofences.map((zone) => zone.id)).toEqual([GLOBAL_ZONE]);
  });

  it('refuse un type inconnu et un paramètre inconnu', async () => {
    const kind = await request(harness.app)
      .get('/geofences?kind=NIMPORTE')
      .set('Authorization', await auth('COMMANDANT', CMD));
    const unknown = await request(harness.app)
      .get('/geofences?zone=1')
      .set('Authorization', await auth('COMMANDANT', CMD));

    expect(kind.status).toBe(422);
    expect(unknown.status).toBe(422);
  });

  it('rend un polygone GeoJSON et une surface', async () => {
    const response = await request(harness.app)
      .get('/geofences')
      .set('Authorization', await auth('OPERATEUR', NIA));

    const zone = listOf(response).geofences[0];
    expect(zone?.shape.type).toBe('Polygon');
    expect(zone?.shape.coordinates[0]?.length).toBeGreaterThanOrEqual(4);
    expect(zone?.areaM2).toBeGreaterThan(0);
  });

  it('rend une réponse conforme au schéma que le poste applique', async () => {
    /*
     * Le contrat vu du client (TASKS.md 7.7).
     *
     * `apps/web` valide cette réponse par `geofencesResponseSchema` avant de
     * dessiner quoi que ce soit : une réponse au bon statut mais à la mauvaise
     * forme y devient une erreur, pas un polygone absent de la carte. Vérifier
     * le schéma **ici**, contre le vrai routeur, est le seul endroit où les deux
     * côtés de la frontière se rencontrent — sans quoi une divergence ne se
     * verrait qu'à l'écran, sur un poste, un jour de démonstration.
     */
    const response = await request(harness.app)
      .get('/geofences?includeInactive=true')
      .set('Authorization', await auth('COMMANDANT', CMD));

    const parsed = geofencesResponseSchema.safeParse(bodyOf(response));

    expect(parsed.success).toBe(true);
    // La zone inactive est bien du lot : c'est la requête que fait le poste,
    // faute de quoi désactiver une zone la ferait disparaître de l'interface.
    expect(listOf(response).geofences.map((zone) => zone.id)).toContain(INACTIVE_ZONE);
  });
});

describe('GET /geofences/:id', () => {
  it('rend la zone demandée', async () => {
    const response = await request(harness.app)
      .get(`/geofences/${NIAMEY_ZONE}`)
      .set('Authorization', await auth('OPERATEUR', NIA));

    expect(response.status).toBe(200);
    expect(viewOf(response).id).toBe(NIAMEY_ZONE);
  });

  it("rend 404 sur une zone d'une autre unité, comme sur une zone inexistante", async () => {
    const foreign = await request(harness.app)
      .get(`/geofences/${TILLABERI_ZONE}`)
      .set('Authorization', await auth('OPERATEUR', NIA));
    const unknown = await request(harness.app)
      .get(`/geofences/${UNKNOWN_ID}`)
      .set('Authorization', await auth('OPERATEUR', NIA));

    expect(foreign.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(errorBody(foreign)).toEqual(errorBody(unknown));
  });

  it("refuse un identifiant qui n'est pas un UUID", async () => {
    const response = await request(harness.app)
      .get('/geofences/zone-1')
      .set('Authorization', await auth('OPERATEUR', NIA));

    expect(response.status).toBe(422);
  });
});

describe('POST /geofences', () => {
  const body = { name: 'Nouvelle zone', kind: 'SURVEILLANCE', shape: SQUARE };

  it('refuse une requête sans jeton', async () => {
    expect((await request(harness.app).post('/geofences').send(body)).status).toBe(401);
  });

  /** PRD.md §1 : l'opérateur n'a « pas de config ». */
  it("refuse l'opérateur, qui ne configure rien", async () => {
    const response = await request(harness.app)
      .post('/geofences')
      .set('Authorization', await auth('OPERATEUR', NIA))
      .send(body);

    expect(response.status).toBe(403);
    expect(errorBody(response).code).toBe('FORBIDDEN');
  });

  it('accepte le commandant, à qui le PRD confie les zones', async () => {
    const response = await request(harness.app)
      .post('/geofences')
      .set('Authorization', await auth('COMMANDANT', CMD))
      .send(body);

    expect(response.status).toBe(201);
    expect(viewOf(response)).toMatchObject({ name: 'Nouvelle zone', kind: 'SURVEILLANCE' });
  });

  it("rattache la zone à l'unité de son auteur par défaut", async () => {
    const response = await request(harness.app)
      .post('/geofences')
      .set('Authorization', await auth('COMMANDANT', NIA))
      .send(body);

    expect(viewOf(response).unitId).toBe(NIA);
  });

  /**
   * Une zone globale contraint des unités que son auteur ne voit pas
   * nécessairement : ce n'est pas une décision d'échelon local.
   */
  it('réserve la zone sans unité à une portée totale', async () => {
    const refused = await request(harness.app)
      .post('/geofences')
      .set('Authorization', await auth('COMMANDANT', CMD))
      .send({ ...body, unitId: null });

    const accepted = await request(harness.app)
      .post('/geofences')
      .set('Authorization', await auth('ADMIN', CMD))
      .send({ ...body, unitId: null });

    expect(refused.status).toBe(403);
    expect(accepted.status).toBe(201);
    expect(viewOf(accepted).unitId).toBeNull();
  });

  it("rend 404 quand l'unité visée est hors portée", async () => {
    const response = await request(harness.app)
      .post('/geofences')
      .set('Authorization', await auth('COMMANDANT', NIA))
      .send({ ...body, unitId: TIL });

    expect(response.status).toBe(404);
  });

  it('convertit un cercle en polygone', async () => {
    const response = await request(harness.app)
      .post('/geofences')
      .set('Authorization', await auth('COMMANDANT', CMD))
      .send({
        name: 'Poste de contrôle',
        kind: 'POINT_DE_CONTROLE',
        shape: { type: 'Circle', center: [2.05, 13.7], radiusM: 3_000 },
      });

    expect(response.status).toBe(201);
    // Le cercle est un geste d'interface ; la donnée enregistrée est un polygone.
    expect(viewOf(response).shape.type).toBe('Polygon');
    // Et la zone créée est relue par le poste avec le même schéma que la liste :
    // c'est elle qu'il remet dans son cache, pas la forme qu'il a envoyée.
    expect(geofenceViewSchema.safeParse(bodyOf(response)).success).toBe(true);
  });

  describe('validation du tracé', () => {
    const post = async (shape: unknown): Promise<Response> =>
      request(harness.app)
        .post('/geofences')
        .set('Authorization', await auth('COMMANDANT', CMD))
        .send({ name: 'Zone', kind: 'AUTORISEE', shape });

    it('refuse un anneau non fermé', async () => {
      const response = await post({
        type: 'Polygon',
        coordinates: [
          [
            [2.0, 13.4],
            [2.2, 13.4],
            [2.2, 13.6],
            [2.0, 13.6],
          ],
        ],
      });

      expect(response.status).toBe(422);
      expect(JSON.stringify(errorBody(response).details)).toContain('anneau non fermé');
    });

    it('refuse un anneau de moins de quatre positions', async () => {
      const response = await post({
        type: 'Polygon',
        coordinates: [
          [
            [2.0, 13.4],
            [2.2, 13.4],
            [2.0, 13.4],
          ],
        ],
      });

      expect(response.status).toBe(422);
    });

    /** L'ordre GeoJSON est longitude, latitude : une latitude en tête est refusée. */
    it('refuse une coordonnée hors bornes', async () => {
      const response = await post({
        type: 'Polygon',
        coordinates: [
          [
            [200, 13.4],
            [2.2, 13.4],
            [2.2, 13.6],
            [200, 13.4],
          ],
        ],
      });

      expect(response.status).toBe(422);
    });

    it('refuse une géométrie qui n’est ni un polygone ni un cercle', async () => {
      const response = await post({ type: 'Point', coordinates: [2.1, 13.5] });

      expect(response.status).toBe(422);
    });

    it('refuse un rayon hors bornes', async () => {
      const tooSmall = await post({ type: 'Circle', center: [2.1, 13.5], radiusM: 5 });
      const tooLarge = await post({ type: 'Circle', center: [2.1, 13.5], radiusM: 500_000 });

      expect(tooSmall.status).toBe(422);
      expect(tooLarge.status).toBe(422);
    });

    /**
     * Le refus de PostGIS, traduit avec son motif : sans lui, « géométrie
     * invalide » n'aide personne à corriger un polygone de cinquante sommets.
     */
    it('refuse un polygone auto-intersecté et rend le motif', async () => {
      const response = await post(SELF_INTERSECTING);

      expect(response.status).toBe(422);
      expect(errorBody(response).details).toEqual([
        { path: 'shape', message: 'Self-intersection' },
      ]);
    });

    it('refuse un corps sans tracé, ou avec un champ inconnu', async () => {
      const missing = await request(harness.app)
        .post('/geofences')
        .set('Authorization', await auth('COMMANDANT', CMD))
        .send({ name: 'Zone', kind: 'AUTORISEE' });

      const extra = await request(harness.app)
        .post('/geofences')
        .set('Authorization', await auth('COMMANDANT', CMD))
        .send({ name: 'Zone', kind: 'AUTORISEE', shape: SQUARE, couleur: 'rouge' });

      expect(missing.status).toBe(422);
      expect(extra.status).toBe(422);
    });
  });
});

describe('PATCH /geofences/:id', () => {
  it('refuse une requête sans jeton', async () => {
    expect(
      (await request(harness.app).patch(`/geofences/${NIAMEY_ZONE}`).send({ name: 'X' })).status,
    ).toBe(401);
  });

  it("refuse l'opérateur", async () => {
    const response = await request(harness.app)
      .patch(`/geofences/${NIAMEY_ZONE}`)
      .set('Authorization', await auth('OPERATEUR', NIA))
      .send({ name: 'Autre nom' });

    expect(response.status).toBe(403);
  });

  it('modifie le nom, le type et l’état', async () => {
    const response = await request(harness.app)
      .patch(`/geofences/${NIAMEY_ZONE}`)
      .set('Authorization', await auth('COMMANDANT', CMD))
      .send({ name: 'Zone rebaptisée', kind: 'INTERDITE', isActive: false });

    expect(response.status).toBe(200);
    expect(viewOf(response)).toMatchObject({
      name: 'Zone rebaptisée',
      kind: 'INTERDITE',
      isActive: false,
    });
  });

  /** `isActive: false` doit passer : un `COALESCE` confondrait « absent » et « faux ». */
  it('désactive bien une zone', async () => {
    await request(harness.app)
      .patch(`/geofences/${NIAMEY_ZONE}`)
      .set('Authorization', await auth('COMMANDANT', CMD))
      .send({ isActive: false });

    const listed = await request(harness.app)
      .get('/geofences')
      .set('Authorization', await auth('OPERATEUR', NIA));

    expect(listOf(listed).geofences.map((zone) => zone.id)).not.toContain(NIAMEY_ZONE);
  });

  it('refuse une modification vide', async () => {
    const response = await request(harness.app)
      .patch(`/geofences/${NIAMEY_ZONE}`)
      .set('Authorization', await auth('COMMANDANT', CMD))
      .send({});

    expect(response.status).toBe(422);
  });

  it("rend 404 sur une zone d'une autre unité, sans la modifier", async () => {
    const response = await request(harness.app)
      .patch(`/geofences/${TILLABERI_ZONE}`)
      .set('Authorization', await auth('COMMANDANT', NIA))
      .send({ name: 'Renommée par le voisin' });

    expect(response.status).toBe(404);

    const untouched = await request(harness.app)
      .get(`/geofences/${TILLABERI_ZONE}`)
      .set('Authorization', await auth('ADMIN', CMD));

    expect(viewOf(untouched).name).toBe('Poste de contrôle nord');
  });

  it('refuse un tracé auto-intersecté', async () => {
    const response = await request(harness.app)
      .patch(`/geofences/${NIAMEY_ZONE}`)
      .set('Authorization', await auth('COMMANDANT', CMD))
      .send({ shape: SELF_INTERSECTING });

    expect(response.status).toBe(422);
  });
});

describe('DELETE /geofences/:id', () => {
  it('refuse une requête sans jeton', async () => {
    expect((await request(harness.app).delete(`/geofences/${NIAMEY_ZONE}`)).status).toBe(401);
  });

  it("refuse l'opérateur", async () => {
    const response = await request(harness.app)
      .delete(`/geofences/${NIAMEY_ZONE}`)
      .set('Authorization', await auth('OPERATEUR', NIA));

    expect(response.status).toBe(403);
  });

  it('supprime la zone et rend 204', async () => {
    const response = await request(harness.app)
      .delete(`/geofences/${NIAMEY_ZONE}`)
      .set('Authorization', await auth('COMMANDANT', CMD));

    expect(response.status).toBe(204);

    const gone = await request(harness.app)
      .get(`/geofences/${NIAMEY_ZONE}`)
      .set('Authorization', await auth('ADMIN', CMD));

    expect(gone.status).toBe(404);
  });

  it("rend 404 sur une zone d'une autre unité, sans la supprimer", async () => {
    const response = await request(harness.app)
      .delete(`/geofences/${TILLABERI_ZONE}`)
      .set('Authorization', await auth('COMMANDANT', NIA));

    expect(response.status).toBe(404);

    const alive = await request(harness.app)
      .get(`/geofences/${TILLABERI_ZONE}`)
      .set('Authorization', await auth('ADMIN', CMD));

    expect(alive.status).toBe(200);
  });
});

describe('journal d’audit (SECURITY.md §6)', () => {
  it('consigne une création avec son identifiant et son unité', async () => {
    const created = await request(harness.app)
      .post('/geofences')
      .set('Authorization', await auth('COMMANDANT', NIA))
      .send({ name: 'Zone tracée', kind: 'AUTORISEE', shape: SQUARE });
    await settle();

    expect(records()).toHaveLength(1);
    expect(records()[0]).toMatchObject({
      action: 'GEOFENCE_CREATE',
      targetType: 'geofence',
      targetId: viewOf(created).id,
      metadata: { name: 'Zone tracée', kind: 'AUTORISEE', unitId: NIA },
    });
  });

  it('consigne une modification et les champs touchés, pas le tracé', async () => {
    await request(harness.app)
      .patch(`/geofences/${NIAMEY_ZONE}`)
      .set('Authorization', await auth('COMMANDANT', CMD))
      .send({ name: 'Autre nom', shape: SQUARE });
    await settle();

    expect(records()[0]).toMatchObject({
      action: 'GEOFENCE_UPDATE',
      targetId: NIAMEY_ZONE,
      metadata: { fields: ['name', 'shape'] },
    });
    expect(JSON.stringify(records()[0])).not.toContain('13.4');
  });

  /** La ligne n'existe plus : le journal est tout ce qui reste de la zone. */
  it('consigne une suppression avec le nom et le type disparus', async () => {
    await request(harness.app)
      .delete(`/geofences/${NIAMEY_ZONE}`)
      .set('Authorization', await auth('COMMANDANT', CMD));
    await settle();

    expect(records()[0]).toMatchObject({
      action: 'GEOFENCE_DELETE',
      targetId: NIAMEY_ZONE,
      metadata: { name: "Zone d'opérations — Niamey", kind: 'AUTORISEE' },
    });
  });

  it("n'écrit rien quand l'écriture est refusée", async () => {
    await request(harness.app)
      .post('/geofences')
      .set('Authorization', await auth('OPERATEUR', NIA))
      .send({ name: 'Zone', kind: 'AUTORISEE', shape: SQUARE });

    await request(harness.app)
      .delete(`/geofences/${TILLABERI_ZONE}`)
      .set('Authorization', await auth('COMMANDANT', NIA));

    await request(harness.app)
      .post('/geofences')
      .set('Authorization', await auth('COMMANDANT', CMD))
      .send({ name: 'Zone', kind: 'AUTORISEE', shape: SELF_INTERSECTING });

    await settle();

    expect(records()).toEqual([]);
  });

  /** Une lecture de zones n'est pas un événement du journal (SECURITY.md §6). */
  it('ne consigne aucune lecture', async () => {
    await request(harness.app)
      .get('/geofences')
      .set('Authorization', await auth('OPERATEUR', NIA));
    await settle();

    expect(records()).toEqual([]);
  });
});
