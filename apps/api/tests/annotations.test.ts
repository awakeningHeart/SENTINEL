// Annotations partagées : `GET`, `POST`, `PATCH`, `DELETE /annotations`
// (TASKS.md 7.12, PRD.md §2 F6).
//
// Quatre routes, et trois règles qui ne se déduisent pas les unes des autres :
// la portée par unité, l'unité de création imposée à celle de l'auteur, et le
// partage de l'écriture — **modifier est réservé à l'auteur, supprimer ne l'est
// pas**. Cette dernière est la seule décision de conception du module ; les
// tests la fixent pour qu'elle ne dérive pas en silence.

import { annotationViewSchema, annotationsResponseSchema } from '@sentinel/shared';
import type { AnnotationView } from '@sentinel/shared';
import request from 'supertest';
import type { Response } from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';

import { bodyOf, buildHarness, errorBody, CMD, NIA, TIL } from './helpers/build-app';
import type { Harness } from './helpers/build-app';
import { createFakeAnnotationsRepository } from './helpers/fake-repositories';
import type { FakeAnnotation } from './helpers/fake-repositories';
import { UNKNOWN_ID } from './helpers/fixtures';

const listOf = (response: Response): { annotations: AnnotationView[] } => bodyOf(response);
const viewOf = (response: Response): AnnotationView => bodyOf(response);

const AUTHOR = '99999999-0001-4000-8000-000000000001';
const OTHER_AUTHOR = '99999999-0002-4000-8000-000000000002';

const NIAMEY_NOTE = 'dddddddd-0001-4000-8000-000000000001';
const TILLABERI_NOTE = 'dddddddd-0002-4000-8000-000000000002';
const EXPIRED_NOTE = 'dddddddd-0003-4000-8000-000000000003';
const OTHERS_NOTE = 'dddddddd-0004-4000-8000-000000000004';

const MARKER = { type: 'Point', coordinates: [2.1, 13.5] };
const LINE = {
  type: 'LineString',
  coordinates: [
    [2.0, 13.4],
    [2.2, 13.6],
  ],
};

const NOTES: FakeAnnotation[] = [
  { id: NIAMEY_NOTE, kind: 'MARKER', label: 'Point de rendez-vous', unitId: NIA, authorId: AUTHOR },
  { id: TILLABERI_NOTE, kind: 'LINE', label: 'Axe nord', unitId: TIL, authorId: OTHER_AUTHOR },
  {
    id: EXPIRED_NOTE,
    kind: 'MARKER',
    label: 'Consigne du matin',
    unitId: NIA,
    authorId: AUTHOR,
    expiresAt: new Date('2020-01-01T00:00:00.000Z'),
  },
  {
    id: OTHERS_NOTE,
    kind: 'AREA',
    label: 'Secteur d’un collègue',
    unitId: NIA,
    authorId: OTHER_AUTHOR,
  },
];

let harness: Harness;

beforeEach(() => {
  harness = buildHarness({
    decoyHash: 'sans objet : aucun test de ce fichier ne se connecte',
    users: [],
    annotations: createFakeAnnotationsRepository(NOTES),
  });
});

type Actor = 'ADMIN' | 'COMMANDANT' | 'OPERATEUR' | 'ANALYSTE' | 'TERMINAL';

async function auth(actor: Actor, unitId: string, id = AUTHOR): Promise<string> {
  return `Bearer ${await harness.tokenFor({ role: actor, unitId, id })}`;
}

describe('GET /annotations', () => {
  it('refuse une requête sans jeton', async () => {
    expect((await request(harness.app).get('/annotations')).status).toBe(401);
  });

  it('refuse un compte machine', async () => {
    const response = await request(harness.app)
      .get('/annotations')
      .set('Authorization', await auth('TERMINAL', NIA));

    expect(response.status).toBe(403);
  });

  /**
   * L'`ANALYSTE` lit les annotations : elles font partie de la situation qu'il
   * relit, au même titre que les zones et les alertes.
   */
  it("ouvre la lecture à l'analyste", async () => {
    const response = await request(harness.app)
      .get('/annotations')
      .set('Authorization', await auth('ANALYSTE', CMD));

    expect(response.status).toBe(200);
  });

  it('ne rend à Niamey que les annotations de sa portée', async () => {
    // Une annotation est la vue d'une unité sur sa situation : elle ne
    // s'exporte pas chez le voisin, contrairement à une zone globale.
    const response = await request(harness.app)
      .get('/annotations')
      .set('Authorization', await auth('OPERATEUR', NIA));

    const ids = listOf(response).annotations.map((note) => note.id);

    expect(ids).toContain(NIAMEY_NOTE);
    expect(ids).not.toContain(TILLABERI_NOTE);
  });

  it('écarte les annotations échues, et les rend sur demande', async () => {
    /*
     * Une annotation expirée n'a pas été supprimée : elle a cessé d'être
     * affichée. Pouvoir la redemander répond à « pourquoi ce marqueur a-t-il
     * disparu » sans laisser croire à une suppression.
     */
    const token = await auth('OPERATEUR', NIA);

    const current = await request(harness.app).get('/annotations').set('Authorization', token);
    const all = await request(harness.app)
      .get('/annotations?includeExpired=true')
      .set('Authorization', token);

    expect(listOf(current).annotations.map((note) => note.id)).not.toContain(EXPIRED_NOTE);
    expect(listOf(all).annotations.map((note) => note.id)).toContain(EXPIRED_NOTE);
  });

  it('filtre par genre', async () => {
    const response = await request(harness.app)
      .get('/annotations?kind=AREA')
      .set('Authorization', await auth('OPERATEUR', NIA));

    expect(listOf(response).annotations.map((note) => note.id)).toEqual([OTHERS_NOTE]);
  });

  it('rend une réponse conforme au schéma que la carte applique', async () => {
    // Le contrat vu du poste : `apps/web` valide cette réponse avant de dessiner
    // quoi que ce soit, nom de l'auteur compris — PRD.md §2 F6 le demande, et un
    // UUID ne se lit pas.
    const response = await request(harness.app)
      .get('/annotations')
      .set('Authorization', await auth('OPERATEUR', NIA));

    expect(annotationsResponseSchema.safeParse(bodyOf(response)).success).toBe(true);
    expect(listOf(response).annotations[0]?.authorName).not.toBe('');
  });
});

describe('GET /annotations/:id', () => {
  it("rend 404 sur une annotation d'une autre unité, comme sur une inconnue", async () => {
    // « Interdit » confirmerait l'existence de l'identifiant essayé.
    const token = await auth('OPERATEUR', NIA);

    const foreign = await request(harness.app)
      .get(`/annotations/${TILLABERI_NOTE}`)
      .set('Authorization', token);
    const unknown = await request(harness.app)
      .get(`/annotations/${UNKNOWN_ID}`)
      .set('Authorization', token);

    expect(foreign.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(errorBody(foreign)).toEqual(errorBody(unknown));
  });
});

describe('POST /annotations', () => {
  const marker = { kind: 'MARKER', label: 'Point de rendez-vous', geometry: MARKER };

  it("refuse l'analyste", async () => {
    // « Historique et exports uniquement » (PRD.md §1) : il lit l'image commune,
    // il n'y écrit pas.
    const response = await request(harness.app)
      .post('/annotations')
      .set('Authorization', await auth('ANALYSTE', CMD))
      .send(marker);

    expect(response.status).toBe(403);
  });

  it('laisse un opérateur annoter la carte', async () => {
    // C'est la différence avec les zones : annoter est un geste de conduite
    // d'opération, pas de configuration.
    const response = await request(harness.app)
      .post('/annotations')
      .set('Authorization', await auth('OPERATEUR', NIA))
      .send(marker);

    expect(response.status).toBe(201);
    expect(viewOf(response)).toMatchObject({ kind: 'MARKER', label: 'Point de rendez-vous' });
    expect(annotationViewSchema.safeParse(bodyOf(response)).success).toBe(true);
  });

  it("inscrit l'unité de l'auteur, sans la demander", async () => {
    /*
     * Annoter la carte d'une unité voisine reviendrait à écrire dans son image
     * commune. L'unité n'est donc pas un paramètre : elle est celle du jeton.
     */
    const response = await request(harness.app)
      .post('/annotations')
      .set('Authorization', await auth('OPERATEUR', NIA))
      .send(marker);

    expect(viewOf(response).unitId).toBe(NIA);
    expect(viewOf(response).authorId).toBe(AUTHOR);
  });

  it('refuse une géométrie qui contredit le genre', async () => {
    // L'union discriminée lie les deux à la frontière : la base, elle, aurait
    // accepté — sa colonne est un `geography(Geometry)`.
    const response = await request(harness.app)
      .post('/annotations')
      .set('Authorization', await auth('OPERATEUR', NIA))
      .send({ kind: 'MARKER', label: 'Incohérent', geometry: LINE });

    expect(response.status).toBe(422);
  });

  it('refuse un champ inconnu et un libellé vide', async () => {
    const token = await auth('OPERATEUR', NIA);

    const stray = await request(harness.app)
      .post('/annotations')
      .set('Authorization', token)
      .send({ ...marker, couleur: 'rouge' });
    const empty = await request(harness.app)
      .post('/annotations')
      .set('Authorization', token)
      .send({ ...marker, label: '   ' });

    expect(stray.status).toBe(422);
    expect(empty.status).toBe(422);
  });

  it('accepte une échéance et la rend', async () => {
    // Une annotation datée évite à l'image commune de se remplir de traits que
    // plus personne ne reconnaît.
    const expiresAt = '2026-09-01T10:00:00.000Z';

    const response = await request(harness.app)
      .post('/annotations')
      .set('Authorization', await auth('OPERATEUR', NIA))
      .send({ ...marker, expiresAt });

    expect(viewOf(response).expiresAt).toBe(expiresAt);
  });
});

describe('PATCH /annotations/:id', () => {
  it("laisse l'auteur corriger son libellé", async () => {
    const response = await request(harness.app)
      .patch(`/annotations/${NIAMEY_NOTE}`)
      .set('Authorization', await auth('OPERATEUR', NIA))
      .send({ label: 'Point de rendez-vous — déplacé' });

    expect(response.status).toBe(200);
    expect(viewOf(response).label).toBe('Point de rendez-vous — déplacé');
  });

  it("refuse la modification de l'annotation d'un autre", async () => {
    /*
     * Ce n'est pas une question de rôle : un `ADMIN` est refusé comme les
     * autres. Un libellé modifié resterait attribué à son auteur d'origine, ce
     * qui est une falsification — et l'image commune est faite de paroles
     * attribuées.
     */
    const operator = await request(harness.app)
      .patch(`/annotations/${OTHERS_NOTE}`)
      .set('Authorization', await auth('OPERATEUR', NIA))
      .send({ label: 'Réécrit' });

    const admin = await request(harness.app)
      .patch(`/annotations/${OTHERS_NOTE}`)
      .set('Authorization', await auth('ADMIN', CMD))
      .send({ label: 'Réécrit' });

    expect(operator.status).toBe(403);
    expect(admin.status).toBe(403);
  });

  it('refuse une géométrie d’un autre genre que celui enregistré', async () => {
    // Le genre ne change pas : ce qu'on veut alors, c'est une autre annotation.
    const response = await request(harness.app)
      .patch(`/annotations/${NIAMEY_NOTE}`)
      .set('Authorization', await auth('OPERATEUR', NIA))
      .send({ geometry: LINE });

    expect(response.status).toBe(422);
  });

  it('efface une échéance sur demande explicite', async () => {
    // `null` efface, `undefined` laisse : la distinction est ce qui permet de
    // rendre une annotation permanente après coup.
    const response = await request(harness.app)
      .patch(`/annotations/${EXPIRED_NOTE}`)
      .set('Authorization', await auth('OPERATEUR', NIA))
      .send({ expiresAt: null });

    expect(response.status).toBe(200);
    expect(viewOf(response).expiresAt).toBeNull();
  });

  it('rend 404 sur une annotation hors de la portée', async () => {
    const response = await request(harness.app)
      .patch(`/annotations/${TILLABERI_NOTE}`)
      .set('Authorization', await auth('OPERATEUR', NIA))
      .send({ label: 'Ailleurs' });

    expect(response.status).toBe(404);
  });
});

describe('DELETE /annotations/:id', () => {
  it("laisse retirer l'annotation d'un autre, dans la portée", async () => {
    /*
     * La décision de conception du module, et son revers assumé : retirer un
     * trait périmé fait partie de l'entretien de l'image commune, et son auteur
     * peut être absent ce jour-là. La modification, elle, reste à l'auteur.
     */
    const response = await request(harness.app)
      .delete(`/annotations/${OTHERS_NOTE}`)
      .set('Authorization', await auth('OPERATEUR', NIA));

    expect(response.status).toBe(204);
  });

  it("refuse l'analyste", async () => {
    const response = await request(harness.app)
      .delete(`/annotations/${NIAMEY_NOTE}`)
      .set('Authorization', await auth('ANALYSTE', CMD));

    expect(response.status).toBe(403);
  });

  it('rend 404 hors de la portée, sans rien supprimer', async () => {
    const response = await request(harness.app)
      .delete(`/annotations/${TILLABERI_NOTE}`)
      .set('Authorization', await auth('OPERATEUR', NIA));

    expect(response.status).toBe(404);

    // L'annotation est toujours là pour qui la voit.
    const still = await request(harness.app)
      .get(`/annotations/${TILLABERI_NOTE}`)
      .set('Authorization', await auth('OPERATEUR', TIL, OTHER_AUTHOR));

    expect(still.status).toBe(200);
  });
});
