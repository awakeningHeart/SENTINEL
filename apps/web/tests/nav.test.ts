import { APPLICABLE_ACTIONS, ROLES } from '@sentinel/shared';
import type { Role } from '@sentinel/shared';
import { describe, expect, it } from 'vitest';

import { NAV_ENTRIES, landingPathFor, navigationFor } from '../lib/nav';

const paths = (role: Role): string[] => navigationFor({ role }).map((entry) => entry.href);

describe('navigation', () => {
  it("ferme la flotte à qui n'a pas le temps réel", () => {
    // L'entrée doit exiger exactement ce qu'exige `GET /fleet/snapshot`.
    // Toute divergence produit un lien qui mène à une erreur 403.
    const flotte = NAV_ENTRIES.find((entry) => entry.href === '/fleet');
    expect(flotte?.needs).toEqual({ action: 'read', resource: 'position' });
  });

  it('ne déclare que des permissions applicables', () => {
    // Une entrée exigeant `ack` sur `unit` ne s'afficherait jamais, sans que
    // rien ne le signale : la matrice répondrait `false` pour tous les rôles.
    for (const entry of NAV_ENTRIES) {
      expect(APPLICABLE_ACTIONS[entry.needs.resource]).toContain(entry.needs.action);
    }
  });

  it('ne déclare pas deux fois la même destination', () => {
    const hrefs = NAV_ENTRIES.map((entry) => entry.href);
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });

  it("ouvre l'administration au seul ADMIN", () => {
    for (const role of ROLES) {
      expect(paths(role).includes('/admin')).toBe(role === 'ADMIN');
    }
  });

  it("refuse tout le temps réel à l'ANALYSTE", () => {
    // PRD.md §1 : « Historique et exports uniquement. Pas de temps réel, pas
    // de messagerie ». La flotte en fait partie : le panneau affiche des
    // positions courantes et des statuts de liaison, et `GET /fleet/snapshot`
    // est fermé par `read position`. Une entrée fondée sur `read vehicle` lui
    // aurait montré un lien menant droit sur un 403 — c'est le défaut corrigé
    // en tâche 7.5.
    expect(paths('ANALYSTE')).toEqual(['/history', '/alerts']);
  });

  it("donne à l'OPERATEUR tout sauf l'administration", () => {
    expect(paths('OPERATEUR')).toEqual(['/', '/map', '/fleet', '/history', '/messages', '/alerts']);
  });

  it('ne laisse aucune destination au compte machine', () => {
    expect(paths('TERMINAL')).toEqual([]);
  });

  it('mène chacun à sa première destination autorisée', () => {
    expect(landingPathFor({ role: 'COMMANDANT' })).toBe('/');
    expect(landingPathFor({ role: 'OPERATEUR' })).toBe('/');
    // La preuve que l'accueil n'est pas codé en dur : celui-ci n'a aucune vue
    // temps réel, et atterrit sur la première entrée qui lui reste —
    // l'historique, c'est-à-dire son métier.
    expect(landingPathFor({ role: 'ANALYSTE' })).toBe('/history');
    // Aucune destination : renvoyé à la connexion plutôt que dans le vide.
    expect(landingPathFor({ role: 'TERMINAL' })).toBe('/login');
  });
});
