import { describe, expect, it, vi } from 'vitest';

import { AccessTokenVault, expiryOf } from '../lib/session/vault';
import type { AccessCredential } from '../lib/session/vault';

const NOW = Date.parse('2026-08-24T10:00:00.000Z');

function credential(minutes: number, token = 'jeton'): AccessCredential {
  return { token, expiresAt: NOW + minutes * 60_000 };
}

describe('coffre du jeton d’accès', () => {
  it('rend le jeton détenu tant qu’il a de la marge', async () => {
    const renew = vi.fn();
    const vault = new AccessTokenVault({ renew, now: () => NOW });
    vault.set(credential(10));

    expect(await vault.token()).toBe('jeton');
    expect(renew).not.toHaveBeenCalled();
  });

  it('renouvelle un jeton qui expire dans la marge', async () => {
    // 20 secondes de reste pour 30 secondes de marge : le jeton serait
    // probablement encore valide, mais l'aller-retour se perdrait à le
    // découvrir en 401.
    const renew = vi.fn().mockResolvedValue(credential(15, 'neuf'));
    const vault = new AccessTokenVault({ renew, now: () => NOW, skewMs: 30_000 });
    vault.set({ token: 'vieux', expiresAt: NOW + 20_000 });

    expect(await vault.token()).toBe('neuf');
    expect(renew).toHaveBeenCalledTimes(1);
  });

  it('ne mène qu’un rafraîchissement pour plusieurs demandes simultanées', async () => {
    // Le cas qui compte : la rotation invalide le jeton consommé, et deux
    // rafraîchissements concurrents rejoueraient le même `jti` — le serveur y
    // verrait un vol et révoquerait la famille entière (SECURITY.md §1).
    let release: (value: AccessCredential) => void = () => {};
    const renew = vi.fn().mockReturnValue(
      new Promise<AccessCredential>((resolve) => {
        release = resolve;
      }),
    );

    const vault = new AccessTokenVault({ renew, now: () => NOW });

    const attempts = [vault.token(), vault.token(), vault.token()];
    release(credential(15, 'partagé'));

    expect(await Promise.all(attempts)).toEqual(['partagé', 'partagé', 'partagé']);
    expect(renew).toHaveBeenCalledTimes(1);
  });

  it('reste utilisable après un rafraîchissement en échec', async () => {
    const renew = vi
      .fn()
      .mockRejectedValueOnce(new Error('réseau'))
      .mockResolvedValueOnce(credential(15, 'après-panne'));

    const vault = new AccessTokenVault({ renew, now: () => NOW });

    await expect(vault.token()).rejects.toThrow('réseau');
    // Sans libération dans un `finally`, la promesse morte resterait en place
    // et plus aucun rafraîchissement ne partirait jusqu'au rechargement.
    expect(await vault.token()).toBe('après-panne');
  });

  it('signale la perte d’une session existante, une seule fois', async () => {
    const onLost = vi.fn();
    const vault = new AccessTokenVault({
      renew: () => Promise.resolve(null),
      now: () => NOW,
      onLost,
    });
    vault.set(credential(-1));

    expect(await vault.token()).toBeNull();
    expect(onLost).toHaveBeenCalledTimes(1);
  });

  it('ne signale rien quand il n’y avait pas de session', async () => {
    // Premier chargement d'un onglet : l'absence de session n'est pas une
    // perte, et prévenir la ferait passer pour une expiration.
    const onLost = vi.fn();
    const vault = new AccessTokenVault({
      renew: () => Promise.resolve(null),
      now: () => NOW,
      onLost,
    });

    expect(await vault.token()).toBeNull();
    expect(onLost).not.toHaveBeenCalled();
  });

  it('oublie le jeton sans prévenir personne à la déconnexion', () => {
    const onLost = vi.fn();
    const vault = new AccessTokenVault({
      renew: () => Promise.resolve(null),
      now: () => NOW,
      onLost,
    });
    vault.set(credential(10));

    vault.clear();

    expect(vault.peek()).toBeNull();
    expect(onLost).not.toHaveBeenCalled();
  });
});

describe('expiryOf', () => {
  it('lit l’instant donné par le serveur', () => {
    expect(expiryOf('2026-08-24T10:15:00.000Z')).toBe(Date.parse('2026-08-24T10:15:00.000Z'));
  });

  it('retombe sur la durée nominale si la date est illisible', () => {
    // `NaN` rendrait toute comparaison fausse, donc le jeton éternellement
    // « valide » : l'application ne le renouvellerait jamais.
    expect(expiryOf('pas une date', () => NOW)).toBe(NOW + 15 * 60_000);
  });
});
