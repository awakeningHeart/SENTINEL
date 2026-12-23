import { describe, expect, it } from 'vitest';

import { listState } from '../lib/ui/list-state';

/**
 * L'ordre de décision est la seule chose que ce module contient, et c'est la
 * seule chose que ces cas vérifient. Chacun correspond à un défaut vu à
 * l'écran, pas à une branche du code.
 */
describe('listState', () => {
  it('n’annonce pas « rien » tant que la réponse n’est pas arrivée', () => {
    // Le défaut d'origine : une liste vide parce qu'elle n'est pas remplie,
    // lue comme une liste vide parce qu'il n'y a rien.
    expect(listState({ pending: true, failed: false, count: 0 })).toBe('chargement');
  });

  it('annonce le vide une fois la réponse reçue', () => {
    expect(listState({ pending: false, failed: false, count: 0 })).toBe('vide');
  });

  it('s’efface dès qu’il y a quelque chose à montrer', () => {
    expect(listState({ pending: false, failed: false, count: 1 })).toBe('garni');
  });

  it('garde l’échec visible pendant la nouvelle tentative', () => {
    // TanStack Query laisse `isError` vrai et repasse `isPending` à vrai le
    // temps du rejeu : afficher « chargement » ferait disparaître la panne
    // sans que l'opérateur ait appris qu'elle a eu lieu.
    expect(listState({ pending: true, failed: true, count: 0 })).toBe('echec');
  });

  it('préfère dire l’échec plutôt que de montrer un reste périmé comme complet', () => {
    // Une page déjà reçue puis une requête en erreur : les lignes restent à
    // l'écran, mais l'état dit qu'elles ne sont pas toute la vérité.
    expect(listState({ pending: false, failed: true, count: 12 })).toBe('echec');
  });
});
