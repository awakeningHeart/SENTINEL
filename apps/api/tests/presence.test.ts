// Registre de présence (TASKS.md 4.5, PRD.md §2 F6).
//
// Deux propriétés à tenir, et la seconde est une propriété de sécurité :
// regrouper les connexions d'un même compte, et ne montrer que les postes de
// la portée du destinataire. Un opérateur de Niamey n'apprend pas qui veille
// sur Tillabéri (SECURITY.md §3).

import type { SessionUser } from '@sentinel/shared';
import { beforeEach, describe, expect, it } from 'vitest';

import { createPresenceRegistry } from '../src/realtime/presence';
import type { PresenceRegistry } from '../src/realtime/presence';
import { CMD, NIA, TIL } from './helpers/units';

const AT = new Date('2026-08-12T10:00:00.000Z');

function user(username: string, unitId: string, id = username): SessionUser {
  return {
    id: `99999999-0000-4000-8000-${id.padStart(12, '0')}`,
    username,
    fullName: username,
    role: 'OPERATEUR',
    unitId,
    mustChangePassword: false,
  };
}

const NIAMEY = user('veilleur-nia', NIA, '1');
const TILLABERI = user('veilleur-til', TIL, '2');

const SCOPE_NIA = { all: false, unitIds: [NIA] } as const;
const SCOPE_CMD = { all: false, unitIds: [CMD, NIA, TIL] } as const;
const SCOPE_ALL = { all: true } as const;

let presence: PresenceRegistry;

beforeEach(() => {
  presence = createPresenceRegistry();
});

describe('registre', () => {
  it('rend une entrée par compte connecté', () => {
    presence.join('socket-1', NIAMEY, AT);
    presence.join('socket-2', TILLABERI, AT);

    expect(presence.visibleTo(SCOPE_ALL).map((entry) => entry.username)).toEqual([
      'veilleur-nia',
      'veilleur-til',
    ]);
    expect(presence.size()).toBe(2);
  });

  /**
   * Deux onglets, une personne. Compter deux lignes ferait croire à un renfort
   * qui n'existe pas.
   */
  it('réunit les connexions d’un même compte', () => {
    presence.join('socket-1', NIAMEY, AT);
    presence.join('socket-2', NIAMEY, new Date(AT.getTime() + 60_000));

    const entries = presence.visibleTo(SCOPE_ALL);

    expect(entries).toHaveLength(1);
    expect(entries[0]?.connections).toBe(2);
  });

  it('garde l’heure de la plus ancienne connexion encore ouverte', () => {
    presence.join('socket-1', NIAMEY, new Date(AT.getTime() + 60_000));
    presence.join('socket-2', NIAMEY, AT);

    expect(presence.visibleTo(SCOPE_ALL)[0]?.since).toBe(AT.toISOString());
  });

  it('retire une connexion fermée et oublie le compte à la dernière', () => {
    presence.join('socket-1', NIAMEY, AT);
    presence.join('socket-2', NIAMEY, AT);

    presence.leave('socket-1');
    expect(presence.visibleTo(SCOPE_ALL)[0]?.connections).toBe(1);

    presence.leave('socket-2');
    expect(presence.visibleTo(SCOPE_ALL)).toEqual([]);
  });

  it('ignore la fermeture d’une connexion inconnue', () => {
    presence.join('socket-1', NIAMEY, AT);
    presence.leave('socket-inconnu');

    expect(presence.size()).toBe(1);
  });

  it('trie par nom de connexion, pour que la liste ne saute pas', () => {
    presence.join('socket-1', user('zoulou', NIA, '9'), AT);
    presence.join('socket-2', user('alpha', NIA, '8'), AT);

    expect(presence.visibleTo(SCOPE_NIA).map((entry) => entry.username)).toEqual([
      'alpha',
      'zoulou',
    ]);
  });
});

describe('cloisonnement', () => {
  it('ne montre à Niamey que les postes de Niamey', () => {
    presence.join('socket-1', NIAMEY, AT);
    presence.join('socket-2', TILLABERI, AT);

    expect(presence.visibleTo(SCOPE_NIA).map((entry) => entry.username)).toEqual(['veilleur-nia']);
  });

  it('montre au commandant du groupement les deux sous-unités', () => {
    presence.join('socket-1', NIAMEY, AT);
    presence.join('socket-2', TILLABERI, AT);

    expect(presence.visibleTo(SCOPE_CMD)).toHaveLength(2);
  });

  it('ne laisse filtrer ni identifiant de socket ni nom complet', () => {
    presence.join('socket-1', NIAMEY, AT);

    expect(Object.keys(presence.visibleTo(SCOPE_NIA)[0] ?? {}).sort()).toEqual([
      'connections',
      'role',
      'since',
      'unitId',
      'userId',
      'username',
    ]);
  });
});
