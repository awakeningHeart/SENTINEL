// Administration : répertoires, comptes, véhicules, terminaux (TASKS.md 7.13).
//
// Le fichier éprouve trois choses que la matrice d'accès ne dit pas :
//
//   - **les secrets ne sortent qu'une fois et n'entrent jamais dans le
//     journal** — c'est la propriété la plus importante du module, et celle
//     qu'une régression rendrait invisible ;
//   - **deux traces pour une seule route** : modifier un compte et le désactiver
//     ne s'écrivent pas de la même façon (SECURITY.md §6) ;
//   - **un administrateur ne se rétrograde pas lui-même**, seule façon de se
//     fermer la porte de l'extérieur.

import {
  adminDeviceViewSchema,
  adminUserViewSchema,
  issuedCredentialsSchema,
  issuedDeviceKeySchema,
  unitsResponseSchema,
  vehiclesResponseSchema,
} from '@sentinel/shared';
import type { AdminDeviceView, AdminUserView, AdminVehicleView } from '@sentinel/shared';
import request from 'supertest';
import type { Response } from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';

import type { AuditRecord } from '../src/modules/audit/writer';
import { bodyOf, buildHarness, CMD, NIA, TIL } from './helpers/build-app';
import type { Harness } from './helpers/build-app';
import { createFakeDirectoryRepository } from './helpers/fake-repositories';
import { UNKNOWN_ID } from './helpers/fixtures';

const ADMIN_ID = '99999999-0001-4000-8000-000000000001';
const OTHER_ID = '99999999-0002-4000-8000-000000000002';

const NIAMEY_VEHICLE = 'cccccccc-0001-4000-8000-000000000001';
const TILLABERI_VEHICLE = 'cccccccc-0002-4000-8000-000000000002';
const DEVICE = 'dddddddd-0001-4000-8000-000000000001';

const bodyOfUser = (response: Response): AdminUserView => bodyOf(response);
const bodyOfVehicle = (response: Response): AdminVehicleView => bodyOf(response);
const bodyOfDevice = (response: Response): AdminDeviceView => bodyOf(response);

let harness: Harness;

beforeEach(() => {
  harness = buildHarness({
    decoyHash: 'sans objet : aucun test de ce fichier ne se connecte',
    users: [],
    directory: createFakeDirectoryRepository({
      // L'organigramme du seed : un groupement et deux compagnies.
      units: [
        { id: CMD, code: 'GN-CMD', name: 'Groupement de commandement', parentId: null },
        { id: NIA, code: 'GN-NIA', name: 'Compagnie de Niamey', parentId: CMD },
        { id: TIL, code: 'GN-TIL', name: 'Compagnie de Tillabéri', parentId: CMD },
      ],
      users: [
        { id: ADMIN_ID, username: 'admin', role: 'ADMIN', unitId: CMD },
        { id: OTHER_ID, username: 'operateur.niamey', role: 'OPERATEUR', unitId: NIA },
      ],
      vehicles: [
        { id: NIAMEY_VEHICLE, callSign: 'NIA-01', type: 'LEGER', unitId: NIA },
        { id: TILLABERI_VEHICLE, callSign: 'TIL-01', type: 'CAMION', unitId: TIL },
      ],
      devices: [{ id: DEVICE, serial: 'SN-0001', keyPrefix: 'abcd1234' }],
    }),
  });
});

type Actor = 'ADMIN' | 'COMMANDANT' | 'OPERATEUR' | 'ANALYSTE' | 'TERMINAL';

async function auth(actor: Actor, unitId: string, id = ADMIN_ID): Promise<string> {
  return `Bearer ${await harness.tokenFor({ role: actor, unitId, id })}`;
}

const records = (): AuditRecord[] => harness.audit.mock.calls.map(([record]) => record);
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe('GET /units', () => {
  it('rend l’organigramme entier, à qui lit la carte', async () => {
    /*
     * Sans filtre de portée, et c'est voulu : une arborescence amputée de ses
     * ancêtres ne se dessine pas — un opérateur verrait sa compagnie sans savoir
     * de quel groupement elle relève. Il n'y a rien de sensible dans le nom
     * d'une unité.
     */
    const response = await request(harness.app)
      .get('/units')
      .set('Authorization', await auth('OPERATEUR', NIA, OTHER_ID));

    expect(response.status).toBe(200);
    expect(unitsResponseSchema.safeParse(bodyOf(response)).success).toBe(true);
  });
});

describe('GET /vehicles', () => {
  it('applique la portée par unité', async () => {
    // C'est la différence avec `/units` : un véhicule est une ressource
    // d'unité, et Niamey n'a pas à connaître la flotte de Tillabéri.
    const response = await request(harness.app)
      .get('/vehicles')
      .set('Authorization', await auth('OPERATEUR', NIA, OTHER_ID));

    const parsed = vehiclesResponseSchema.safeParse(bodyOf(response));
    expect(parsed.success).toBe(true);

    const callSigns = parsed.success ? parsed.data.vehicles.map((v) => v.callSign) : [];
    expect(callSigns).toEqual(['NIA-01']);
  });

  it('ouvre le répertoire à l’analyste, à qui l’instantané de flotte est fermé', async () => {
    /*
     * La raison d'être de cette route : l'`ANALYSTE` a `read vehicle` mais pas
     * `read position` (PRD.md §1). Sans elle, l'écran d'historique — son écran —
     * ne pouvait proposer aucun véhicule à choisir (écart signalé en 7.10).
     */
    const response = await request(harness.app)
      .get('/vehicles')
      .set('Authorization', await auth('ANALYSTE', CMD));

    expect(response.status).toBe(200);
  });
});

describe('POST /admin/users', () => {
  const nouveau = {
    username: 'nouvel.operateur',
    fullName: 'Nouvel Opérateur',
    role: 'OPERATEUR',
    unitId: NIA,
  };

  it('crée le compte et rend un mot de passe provisoire, une seule fois', async () => {
    const response = await request(harness.app)
      .post('/admin/users')
      .set('Authorization', await auth('ADMIN', CMD))
      .send(nouveau);

    expect(response.status).toBe(201);

    const parsed = issuedCredentialsSchema.safeParse(bodyOf(response));
    expect(parsed.success).toBe(true);

    if (parsed.success) {
      expect(parsed.data.temporaryPassword.length).toBeGreaterThanOrEqual(12);
      // Changement imposé à la première connexion (SECURITY.md §1) : ce secret
      // a voyagé par un canal que le système ne maîtrise pas.
      expect(parsed.data.user.mustChangePassword).toBe(true);
    }
  });

  it('n’écrit jamais le mot de passe dans le journal d’audit', async () => {
    /*
     * La propriété la plus importante du module. Une régression ici ne casserait
     * aucun test fonctionnel : le compte serait créé, l'écran fonctionnerait, et
     * le secret dormirait en clair dans une table conçue pour être relue des
     * mois plus tard.
     */
    const response = await request(harness.app)
      .post('/admin/users')
      .set('Authorization', await auth('ADMIN', CMD))
      .send(nouveau);

    await settle();

    const secret = issuedCredentialsSchema.parse(bodyOf(response)).temporaryPassword;
    const trace = JSON.stringify(records());

    expect(trace).not.toContain(secret);
    expect(records().at(-1)).toMatchObject({
      action: 'USER_CREATE',
      metadata: { username: 'nouvel.operateur', role: 'OPERATEUR' },
    });
  });

  it('refuse un identifiant déjà pris, en le nommant', async () => {
    // 409 et non 422 : la requête est bien formée, c'est l'état du système qui
    // la refuse — et la correction n'est pas la même.
    const response = await request(harness.app)
      .post('/admin/users')
      .set('Authorization', await auth('ADMIN', CMD))
      .send({ ...nouveau, username: 'admin' });

    expect(response.status).toBe(409);
    expect(bodyOf<{ code: string }>(response).code).toBe('CONFLICT');
  });

  it('refuse une unité inconnue', async () => {
    const response = await request(harness.app)
      .post('/admin/users')
      .set('Authorization', await auth('ADMIN', CMD))
      .send({ ...nouveau, unitId: UNKNOWN_ID });

    expect(response.status).toBe(422);
  });

  it('refuse le rôle machine', async () => {
    // Un `TERMINAL` ne se connecte pas par mot de passe : le compte créé serait
    // inemployable, et son créateur croirait avoir fait quelque chose.
    const response = await request(harness.app)
      .post('/admin/users')
      .set('Authorization', await auth('ADMIN', CMD))
      .send({ ...nouveau, role: 'TERMINAL' });

    expect(response.status).toBe(422);
  });
});

describe('PATCH /admin/users/:id', () => {
  it('consigne une modification comme telle', async () => {
    const response = await request(harness.app)
      .patch(`/admin/users/${OTHER_ID}`)
      .set('Authorization', await auth('ADMIN', CMD))
      .send({ fullName: 'Nom corrigé' });

    await settle();

    expect(response.status).toBe(200);
    expect(bodyOfUser(response).fullName).toBe('Nom corrigé');
    expect(records().at(-1)).toMatchObject({
      action: 'USER_UPDATE',
      metadata: { fields: ['fullName'] },
    });
  });

  it('consigne une désactivation sous son propre mot', async () => {
    /*
     * `USER_DISABLE` existe dans le vocabulaire de SECURITY.md §6 : fermer un
     * accès n'est pas modifier une fiche. Les confondre obligerait, lors d'une
     * relecture d'incident, à ouvrir chaque `USER_UPDATE` pour savoir lesquels
     * étaient des fermetures.
     */
    const response = await request(harness.app)
      .patch(`/admin/users/${OTHER_ID}`)
      .set('Authorization', await auth('ADMIN', CMD))
      .send({ isActive: false });

    await settle();

    expect(response.status).toBe(200);
    expect(records().map((record) => record.action)).toContain('USER_DISABLE');
    expect(records().map((record) => record.action)).not.toContain('USER_UPDATE');
  });

  it('empêche un administrateur de se rétrograder ou de se désactiver', async () => {
    /*
     * Seule façon de se fermer la porte de l'extérieur : le compte qui vient de
     * se rétrograder n'a plus le droit de se rétablir, et il faudrait ouvrir la
     * base pour réparer.
     */
    const token = await auth('ADMIN', CMD);

    const demotion = await request(harness.app)
      .patch(`/admin/users/${ADMIN_ID}`)
      .set('Authorization', token)
      .send({ role: 'OPERATEUR' });

    const closure = await request(harness.app)
      .patch(`/admin/users/${ADMIN_ID}`)
      .set('Authorization', token)
      .send({ isActive: false });

    expect(demotion.status).toBe(422);
    expect(closure.status).toBe(422);
  });

  it('laisse rétrograder un autre administrateur', async () => {
    // La règle porte sur l'acteur, pas sur le rôle visé.
    const response = await request(harness.app)
      .patch(`/admin/users/${OTHER_ID}`)
      .set('Authorization', await auth('ADMIN', CMD))
      .send({ role: 'ANALYSTE' });

    expect(response.status).toBe(200);
    expect(bodyOfUser(response).role).toBe('ANALYSTE');
  });

  it('rend 404 sur un compte inconnu', async () => {
    const response = await request(harness.app)
      .patch(`/admin/users/${UNKNOWN_ID}`)
      .set('Authorization', await auth('ADMIN', CMD))
      .send({ fullName: 'Personne' });

    expect(response.status).toBe(404);
  });
});

describe('POST /admin/users/:id/password', () => {
  it('remet un secret provisoire et rouvre le compte', async () => {
    /*
     * Réinitialiser un mot de passe est aussi ce qu'on fait pour débloquer un
     * compte verrouillé par cinq échecs (SECURITY.md §1) : laisser le verrou en
     * place obligerait à attendre quinze minutes après avoir remis un secret en
     * main propre.
     */
    const response = await request(harness.app)
      .post(`/admin/users/${OTHER_ID}/password`)
      .set('Authorization', await auth('ADMIN', CMD));

    await settle();

    expect(response.status).toBe(200);

    const parsed = issuedCredentialsSchema.parse(bodyOf(response));
    expect(parsed.user.mustChangePassword).toBe(true);
    expect(parsed.user.lockedUntil).toBeNull();

    // Le fait, jamais le secret.
    expect(JSON.stringify(records())).not.toContain(parsed.temporaryPassword);
    expect(records().at(-1)).toMatchObject({
      action: 'USER_UPDATE',
      metadata: { fields: ['motDePasse'] },
    });
  });
});

describe('véhicules', () => {
  it('crée un véhicule et refuse un indicatif déjà pris', async () => {
    const token = await auth('ADMIN', CMD);

    const created = await request(harness.app)
      .post('/admin/vehicles')
      .set('Authorization', token)
      .send({ callSign: 'NIA-42', type: 'AMBULANCE', unitId: NIA, maxSpeedKmh: 120 });

    const duplicate = await request(harness.app)
      .post('/admin/vehicles')
      .set('Authorization', token)
      .send({ callSign: 'NIA-01', type: 'LEGER', unitId: NIA });

    expect(created.status).toBe(201);
    expect(bodyOfVehicle(created)).toMatchObject({ callSign: 'NIA-42', maxSpeedKmh: 120 });
    expect(duplicate.status).toBe(409);
  });

  it('corrige le seuil de vitesse, qui est un paramètre de règle', async () => {
    // `maxSpeedKmh` alimente `EXCES_VITESSE` (PRD.md §2 F5) : ce n'est pas une
    // décoration de fiche.
    const response = await request(harness.app)
      .patch(`/admin/vehicles/${NIAMEY_VEHICLE}`)
      .set('Authorization', await auth('ADMIN', CMD))
      .send({ maxSpeedKmh: 70 });

    expect(response.status).toBe(200);
    expect(bodyOfVehicle(response).maxSpeedKmh).toBe(70);
  });

  it('refuse un seuil hors des bornes du domaine', async () => {
    const response = await request(harness.app)
      .patch(`/admin/vehicles/${NIAMEY_VEHICLE}`)
      .set('Authorization', await auth('ADMIN', CMD))
      .send({ maxSpeedKmh: 400 });

    expect(response.status).toBe(422);
  });
});

describe('terminaux', () => {
  it('crée un terminal et rend sa clé une seule fois', async () => {
    const response = await request(harness.app)
      .post('/admin/devices')
      .set('Authorization', await auth('ADMIN', CMD))
      .send({ serial: 'SN-0002', model: 'Teltonika FMB920' });

    expect(response.status).toBe(201);

    const parsed = issuedDeviceKeySchema.safeParse(bodyOf(response));
    expect(parsed.success).toBe(true);

    if (parsed.success) {
      // Le préfixe est le début de la clé : c'est lui qui permet de reconnaître
      // le terminal dans un journal sans jamais y écrire son secret.
      expect(parsed.data.key.startsWith(parsed.data.device.keyPrefix)).toBe(true);
    }
  });

  it('n’écrit jamais la clé dans le journal, seulement son préfixe', async () => {
    const response = await request(harness.app)
      .post(`/admin/devices/${DEVICE}/rotate-key`)
      .set('Authorization', await auth('ADMIN', CMD));

    await settle();

    const issued = issuedDeviceKeySchema.parse(bodyOf(response));
    const trace = JSON.stringify(records());

    expect(response.status).toBe(200);
    expect(trace).not.toContain(issued.key);
    expect(records().at(-1)).toMatchObject({
      action: 'DEVICE_KEY_ROTATE',
      metadata: { keyPrefix: issued.device.keyPrefix },
    });
  });

  it('relève la révocation en changeant de clé', async () => {
    /*
     * C'est le geste par lequel on remet en service un terminal retrouvé, avec
     * un secret neuf. Le maintenir révoqué obligerait à créer un second terminal
     * pour le même matériel, et l'historique d'affectation s'en trouverait
     * coupé.
     */
    const token = await auth('ADMIN', CMD);

    await request(harness.app).post(`/admin/devices/${DEVICE}/revoke`).set('Authorization', token);

    const rotated = await request(harness.app)
      .post(`/admin/devices/${DEVICE}/rotate-key`)
      .set('Authorization', token);

    expect(issuedDeviceKeySchema.parse(bodyOf(rotated)).device.isRevoked).toBe(false);
  });

  it('révoque sans défaire l’affectation', async () => {
    const token = await auth('ADMIN', CMD);

    await request(harness.app)
      .post(`/admin/devices/${DEVICE}/assignment`)
      .set('Authorization', token)
      .send({ vehicleId: NIAMEY_VEHICLE });

    const revoked = await request(harness.app)
      .post(`/admin/devices/${DEVICE}/revoke`)
      .set('Authorization', token);

    await settle();

    expect(bodyOfDevice(revoked).isRevoked).toBe(true);
    // Le terminal reste rattaché : l'historique d'affectation ne porte pas de
    // trou, et une rotation suffit à le remettre en service.
    expect(bodyOfDevice(revoked).assignment?.callSign).toBe('NIA-01');
    expect(records().map((record) => record.action)).toContain('DEVICE_REVOKE');
  });

  it('affecte puis retire, et consigne les deux', async () => {
    const token = await auth('ADMIN', CMD);

    const assigned = await request(harness.app)
      .post(`/admin/devices/${DEVICE}/assignment`)
      .set('Authorization', token)
      .send({ vehicleId: NIAMEY_VEHICLE });

    const released = await request(harness.app)
      .post(`/admin/devices/${DEVICE}/assignment`)
      .set('Authorization', token)
      .send({ vehicleId: null });

    await settle();

    expect(bodyOfDevice(assigned).assignment).toMatchObject({ callSign: 'NIA-01' });
    expect(bodyOfDevice(released).assignment).toBeNull();

    /*
     * Réaffecter décide à quel véhicule seront attribuées les positions
     * suivantes : c'est pour cela que `DEVICE_ASSIGN` a été ajouté au
     * vocabulaire d'audit, que SECURITY.md §6 n'imposait pas.
     */
    const assigns = records().filter((record) => record.action === 'DEVICE_ASSIGN');
    expect(assigns).toHaveLength(2);
    expect(assigns[1]).toMatchObject({ metadata: { vehicleId: null } });
  });

  it('rend une vue conforme au schéma que l’écran applique', async () => {
    const response = await request(harness.app)
      .get('/admin/devices')
      .set('Authorization', await auth('ADMIN', CMD));

    const devices = bodyOf<{ devices: unknown[] }>(response).devices;

    expect(response.status).toBe(200);
    expect(devices.every((device) => adminDeviceViewSchema.safeParse(device).success)).toBe(true);
  });

  it('rend 404 sur un terminal inconnu', async () => {
    const response = await request(harness.app)
      .post(`/admin/devices/${UNKNOWN_ID}/revoke`)
      .set('Authorization', await auth('ADMIN', CMD));

    expect(response.status).toBe(404);
  });
});

describe('lecture des comptes', () => {
  it('ne rend jamais de hachage', async () => {
    // Le schéma partagé ne porte aucun champ de secret ; ce test vérifie que la
    // réponse n'en porte pas davantage.
    const response = await request(harness.app)
      .get('/admin/users')
      .set('Authorization', await auth('ADMIN', CMD));

    const raw = JSON.stringify(bodyOf(response));

    expect(raw).not.toContain('passwordHash');
    expect(raw).not.toContain('argon2');
    expect(
      bodyOf<{ users: unknown[] }>(response).users.every(
        (user) => adminUserViewSchema.safeParse(user).success,
      ),
    ).toBe(true);
  });
});
