import { HISTORY_DEFAULT_WINDOW_MS } from '@sentinel/shared';
import { describe, expect, it } from 'vitest';

import {
  PRESETS,
  durationOf,
  fromLocalInput,
  toLocalInput,
  windowEndingNow,
  windowIssue,
} from '../lib/history/window';

const NOW = new Date('2026-08-30T12:00:00.000Z');

describe('windowEndingNow', () => {
  it('remonte de la durée demandée', () => {
    const window = windowEndingNow(HISTORY_DEFAULT_WINDOW_MS, NOW);

    expect(window.to).toBe('2026-08-30T12:00:00.000Z');
    expect(window.from).toBe('2026-08-30T11:00:00.000Z');
    expect(durationOf(window)).toBe(HISTORY_DEFAULT_WINDOW_MS);
  });

  it('propose la dernière heure en premier, comme le défaut de l’API', () => {
    // Une interface qui proposerait un autre défaut que le serveur ferait deux
    // « dernière heure » différentes selon qu'on clique ou qu'on omet.
    expect(PRESETS[0]?.ms).toBe(HISTORY_DEFAULT_WINDOW_MS);
  });
});

describe('windowIssue', () => {
  it('accepte une fenêtre ordonnée', () => {
    expect(windowIssue(windowEndingNow(3_600_000, NOW))).toBeNull();
  });

  it('refuse une fenêtre inversée', () => {
    // Le serveur la refuse déjà ; le dire ici évite un aller-retour et surtout
    // une ligne d'audit nominative pour une faute de saisie.
    const issue = windowIssue({
      from: '2026-08-30T12:00:00.000Z',
      to: '2026-08-30T11:00:00.000Z',
    });

    expect(issue).toMatch(/antérieure/);
  });

  it('refuse une fenêtre vide', () => {
    const same = '2026-08-30T12:00:00.000Z';

    expect(windowIssue({ from: same, to: same })).toMatch(/vide/);
  });

  it('refuse une date illisible', () => {
    expect(windowIssue({ from: 'hier', to: '2026-08-30T12:00:00.000Z' })).toMatch(/illisibles/);
    expect(durationOf({ from: 'hier', to: 'demain' })).toBe(0);
  });
});

describe('saisie locale', () => {
  it('fait l’aller-retour sans décaler l’instant', () => {
    /*
     * C'est la source d'erreur du domaine. `toISOString().slice(0, 16)` — le
     * raccourci habituel — rend l'heure UTC dans un champ que le navigateur
     * interprète en heure locale : sur un poste à UTC+1, l'opérateur verrait
     * 13 h 00 pour une trace de 14 h 00. L'aller-retour le prouverait faux quel
     * que soit le fuseau de la machine qui exécute ce test.
     */
    const iso = '2026-08-30T14:37:00.000Z';
    const round = fromLocalInput(toLocalInput(iso));

    expect(round).toBe(iso);
  });

  it('rend une saisie à la minute', () => {
    expect(toLocalInput('2026-08-30T14:37:12.000Z')).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
  });

  it('rend null sur une saisie vide ou illisible', () => {
    // Une date invalide traverserait l'interface jusqu'à la requête.
    expect(fromLocalInput('')).toBeNull();
    expect(fromLocalInput('   ')).toBeNull();
    expect(fromLocalInput('30 août')).toBeNull();
  });

  it('rend une chaîne vide pour un instant illisible', () => {
    expect(toLocalInput('jamais')).toBe('');
  });
});
