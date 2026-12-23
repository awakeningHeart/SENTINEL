import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ACTIVE_ONLY } from '../lib/alerts/filters';
import { useAlertUi } from '../lib/alerts/store';
import { alertKeys, isActiveListKey } from '../lib/api/alerts';

const state = () => useAlertUi.getState();

beforeEach(() => {
  useAlertUi.setState({
    filters: ACTIVE_ONLY,
    muted: false,
    sound: 'inconnu',
    hiddenThrough: null,
  });
});

describe('filtres', () => {
  it('démarre sur l’entrée de cache du bandeau', () => {
    // Le partage n'est pas un hasard : c'est ce qui garantit un seul compte
    // d'alertes à l'écran, celui du bandeau et celui de la console.
    expect(isActiveListKey(alertKeys.list(state().filters))).toBe(true);
  });

  it('relâche une sévérité recliquée', () => {
    state().setSeverity('URGENTE');
    expect(state().filters.severity).toBe('URGENTE');

    state().setSeverity('URGENTE');
    expect(state().filters.severity).toBeNull();
  });

  it('revient aux alertes à traiter', () => {
    state().setStatus('TOUTES');
    state().setType('PERTE_COMM');
    state().clearFilters();

    expect(state().filters).toEqual(ACTIVE_ONLY);
  });
});

describe('bandeau masqué', () => {
  it('retient l’instant de la dernière alerte vue', () => {
    // Une date et non un booléen : masquer vaut pour ce qu'on a vu, pas pour ce
    // qui viendra — un « masquer » cliqué le matin éteindrait sinon la
    // surveillance pour la journée.
    state().hideBanner('2026-08-30T10:00:00.000Z');

    expect(state().hiddenThrough).toBe('2026-08-30T10:00:00.000Z');
  });
});

describe('réglage du son', () => {
  it('retient le silence d’une session à l’autre', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => {
          store.set(key, value);
        },
      },
    });

    state().setMuted(true);
    useAlertUi.setState({ muted: false });
    state().restore();

    expect(state().muted).toBe(true);
    vi.unstubAllGlobals();
  });

  it('reste sonore quand le stockage est indisponible', () => {
    /*
     * Navigation privée, stockage refusé : le réglage sûr est le son **actif**.
     * Retomber sur « coupé » ferait une console muette que rien n'explique.
     */
    vi.stubGlobal('window', {
      localStorage: {
        getItem: () => {
          throw new Error('stockage refusé');
        },
        setItem: () => {
          throw new Error('stockage refusé');
        },
      },
    });

    state().restore();
    expect(state().muted).toBe(false);

    // Le réglage vaut au moins pour la session en cours.
    state().setMuted(true);
    expect(state().muted).toBe(true);

    vi.unstubAllGlobals();
  });
});
