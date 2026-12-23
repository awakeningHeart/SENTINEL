// TASKS.md 2.3 — « matrice rôle × action × ressource, testée exhaustivement ».
//
// Exhaustivement veut dire : les 5 × 13 × (actions applicables) paires sont
// parcourues, aucune n'est laissée à l'appréciation du lecteur. Ces tests
// tiennent deux rôles distincts, et il faut les deux :
//
//   - un **balayage** qui garantit qu'aucune combinaison n'est indéfinie et
//     qu'aucune permission accordée n'est hors vocabulaire ;
//   - des **assertions nominatives** qui figent les phrases de PRD.md §1. Une
//     ligne de la matrice élargie par mégarde doit faire rougir un test qui
//     cite le texte, pas seulement un compteur.

import { describe, expect, it } from 'vitest';

import {
  ACTIONS,
  APPLICABLE_ACTIONS,
  PERMISSIONS,
  RESOURCES,
  ROLES,
  can,
  canOpenSession,
} from '../src/permissions';
import type { Action, Resource, Role } from '../src/permissions';

/** Toutes les paires (action, ressource) qui ont un sens. */
const APPLICABLE_PAIRS: [Resource, Action][] = RESOURCES.flatMap((resource) =>
  APPLICABLE_ACTIONS[resource].map((action): [Resource, Action] => [resource, action]),
);

describe('structure de la matrice', () => {
  it('couvre les cinq rôles de PRD.md §1', () => {
    expect(Object.keys(PERMISSIONS).sort()).toEqual([...ROLES].sort());
  });

  it.each(ROLES)('déclare toutes les ressources pour %s', (role) => {
    expect(Object.keys(PERMISSIONS[role]).sort()).toEqual([...RESOURCES].sort());
  });

  // Une permission `ack` sur une zone décrirait une règle qu'aucun code ne
  // consultera jamais : elle donnerait l'illusion d'un droit accordé.
  it.each(ROLES)("n'accorde à %s aucune action hors du vocabulaire de la ressource", (role) => {
    for (const resource of RESOURCES) {
      for (const action of PERMISSIONS[role][resource]) {
        expect(APPLICABLE_ACTIONS[resource]).toContain(action);
      }
    }
  });

  it.each(ROLES)('ne répète aucune action pour %s', (role) => {
    for (const resource of RESOURCES) {
      const granted = PERMISSIONS[role][resource];
      expect(new Set(granted).size).toBe(granted.length);
    }
  });

  it('ne déclare aucune action inutilisée dans le vocabulaire', () => {
    const used = new Set(APPLICABLE_PAIRS.map(([, action]) => action));
    expect([...used].sort()).toEqual([...ACTIONS].sort());
  });
});

describe('can — balayage complet', () => {
  // Le point dur d'une matrice n'est pas ce qu'elle autorise, c'est ce qu'elle
  // laisse indéfini. `can` doit répondre `true` ou `false` pour chacune des
  // 5 × 13 × 8 combinaisons imaginables, y compris celles qui n'ont pas de sens.
  it('répond un booléen pour chaque combinaison, applicable ou non', () => {
    for (const role of ROLES) {
      for (const resource of RESOURCES) {
        for (const action of ACTIONS) {
          expect(typeof can({ role }, action, resource)).toBe('boolean');
        }
      }
    }
  });

  it('refuse toute action hors du vocabulaire de la ressource, quel que soit le rôle', () => {
    for (const role of ROLES) {
      for (const resource of RESOURCES) {
        const inapplicable = ACTIONS.filter((a) => !APPLICABLE_ACTIONS[resource].includes(a));
        for (const action of inapplicable) {
          expect(can({ role }, action, resource)).toBe(false);
        }
      }
    }
  });

  it('reflète exactement la matrice, entrée par entrée', () => {
    for (const role of ROLES) {
      for (const [resource, action] of APPLICABLE_PAIRS) {
        expect(can({ role }, action, resource)).toBe(PERMISSIONS[role][resource].includes(action));
      }
    }
  });
});

describe("ADMIN — « Tout, y compris utilisateurs, terminaux, journal d'audit »", () => {
  it('peut faire toute action applicable sur toute ressource', () => {
    for (const [resource, action] of APPLICABLE_PAIRS) {
      expect(can({ role: 'ADMIN' }, action, resource), `ADMIN ${action} ${resource}`).toBe(true);
    }
  });

  // SECURITY.md §6 : le journal est append-only. Le vocabulaire de `audit` ne
  // contient donc ni `update` ni `delete` — personne ne peut les demander.
  it("ne dispose sur le journal que de la lecture et de l'export", () => {
    expect(APPLICABLE_ACTIONS.audit).toEqual(['read', 'export']);
    expect(can({ role: 'ADMIN' }, 'update', 'audit')).toBe(false);
    expect(can({ role: 'ADMIN' }, 'delete', 'audit')).toBe(false);
  });
});

describe('COMMANDANT — vue complète, zones, diffusion, clôture', () => {
  const commandant = { role: 'COMMANDANT' } as const;

  it('crée et modifie les zones', () => {
    for (const action of ['create', 'update', 'delete'] as const) {
      expect(can(commandant, action, 'geofence')).toBe(true);
    }
  });

  it('diffuse des messages à une unité entière', () => {
    expect(can(commandant, 'broadcast', 'message')).toBe(true);
  });

  it('clôt les alertes', () => {
    expect(can(commandant, 'resolve', 'alert')).toBe(true);
  });

  // Le PRD nomme les zones, et seulement les zones, parmi ses droits
  // d'écriture : régler un seuil de règle change le comportement de tout le
  // système.
  it('ne configure pas le moteur de règles', () => {
    for (const action of ['create', 'update', 'delete'] as const) {
      expect(can(commandant, action, 'alertRule')).toBe(false);
    }
  });

  it("ne gère ni les comptes ni le journal d'audit", () => {
    expect(PERMISSIONS.COMMANDANT.user).toEqual([]);
    expect(PERMISSIONS.COMMANDANT.audit).toEqual([]);
  });
});

describe('OPERATEUR — vue complète, messagerie, acquittement, pas de config', () => {
  const operateur = { role: 'OPERATEUR' } as const;

  it('acquitte une alerte mais ne la clôt pas', () => {
    expect(can(operateur, 'ack', 'alert')).toBe(true);
    expect(can(operateur, 'resolve', 'alert')).toBe(false);
  });

  it('envoie des messages individuels sans pouvoir diffuser', () => {
    expect(can(operateur, 'create', 'message')).toBe(true);
    expect(can(operateur, 'broadcast', 'message')).toBe(false);
  });

  it('lit les zones sans les modifier', () => {
    expect(can(operateur, 'read', 'geofence')).toBe(true);
    for (const action of ['create', 'update', 'delete'] as const) {
      expect(can(operateur, action, 'geofence')).toBe(false);
    }
  });

  // « Pas de config » ne veut pas dire « pas d'export » : l'acte est tracé
  // nominativement, ce qui est la garantie recherchée.
  it("conserve l'historique et l'export", () => {
    expect(can(operateur, 'read', 'history')).toBe(true);
    expect(can(operateur, 'export', 'history')).toBe(true);
  });

  it("n'atteint ni l'administration ni le journal d'audit", () => {
    for (const resource of ['user', 'device', 'audit', 'health'] as const) {
      for (const action of ACTIONS) {
        expect(can(operateur, action, resource), `OPERATEUR ${action} ${resource}`).toBe(false);
      }
    }
  });
});

describe('ANALYSTE — historique et exports uniquement', () => {
  const analyste = { role: 'ANALYSTE' } as const;

  it("dispose de l'historique et de l'export", () => {
    expect(can(analyste, 'read', 'history')).toBe(true);
    expect(can(analyste, 'export', 'history')).toBe(true);
  });

  // C'est cette ligne qui traduit « pas de temps réel » : le même refus
  // s'appliquera à l'abonnement Socket.IO (phase 4).
  it("n'a aucun accès au temps réel", () => {
    expect(can(analyste, 'read', 'position')).toBe(false);
  });

  it("n'a aucun accès à la messagerie", () => {
    for (const action of ACTIONS) {
      expect(can(analyste, action, 'message')).toBe(false);
    }
  });

  it('lit les zones et les alertes, sans agir dessus', () => {
    expect(can(analyste, 'read', 'geofence')).toBe(true);
    expect(can(analyste, 'read', 'alert')).toBe(true);
    expect(can(analyste, 'ack', 'alert')).toBe(false);
    expect(can(analyste, 'resolve', 'alert')).toBe(false);
    expect(can(analyste, 'create', 'geofence')).toBe(false);
  });
});

describe('TERMINAL — compte machine', () => {
  const terminal = { role: 'TERMINAL' } as const;

  it("n'a aucune permission sur la console, sur aucune ressource", () => {
    for (const resource of RESOURCES) {
      for (const action of ACTIONS) {
        expect(can(terminal, action, resource), `TERMINAL ${action} ${resource}`).toBe(false);
      }
    }
  });

  it('ne peut pas ouvrir de session, contrairement aux rôles humains', () => {
    expect(canOpenSession(terminal)).toBe(false);

    for (const role of ROLES.filter((r): r is Exclude<Role, 'TERMINAL'> => r !== 'TERMINAL')) {
      expect(canOpenSession({ role })).toBe(true);
    }
  });
});

describe('escalade verticale', () => {
  // Le contrôle d'accès vertical exigé par SECURITY.md §3 se lit ici : hors
  // ADMIN, aucun rôle n'atteint l'administration des comptes ni le journal.
  it.each(['COMMANDANT', 'OPERATEUR', 'ANALYSTE', 'TERMINAL'] as const)(
    "%s n'atteint aucune ressource d'administration",
    (role) => {
      for (const resource of ['user', 'audit'] as const) {
        for (const action of ACTIONS) {
          expect(can({ role }, action, resource)).toBe(false);
        }
      }
    },
  );

  it('seul ADMIN administre les terminaux', () => {
    for (const role of ROLES) {
      const expected = role === 'ADMIN';
      for (const action of ['create', 'update', 'delete'] as const) {
        expect(can({ role }, action, 'device')).toBe(expected);
      }
    }
  });
});
