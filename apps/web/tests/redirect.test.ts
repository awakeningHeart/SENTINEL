import { describe, expect, it } from 'vitest';

import { resolveDestination, safeNextPath } from '../lib/redirect';

describe('safeNextPath', () => {
  it('accepte un chemin interne, requête et ancre comprises', () => {
    expect(safeNextPath('/history')).toBe('/history');
    expect(safeNextPath('/history?vehicle=NIA-01')).toBe('/history?vehicle=NIA-01');
    expect(safeNextPath('/map#zone-3')).toBe('/map#zone-3');
  });

  it('refuse ce qui sort du poste', () => {
    // Le cas d'école de la redirection ouverte : l'adresse du poste dans la
    // barre pendant que le navigateur part ailleurs.
    expect(safeNextPath('https://exemple.invalid')).toBeNull();
    expect(safeNextPath('javascript:alert(1)')).toBeNull();
    expect(safeNextPath('map')).toBeNull();
  });

  it('refuse la forme protocole-relatif', () => {
    // Un chemin en apparence, une autre origine en pratique — c'est
    // exactement ce qu'un contrôle « ça commence par un slash » laisse passer.
    expect(safeNextPath('//exemple.invalid')).toBeNull();
    expect(safeNextPath('//exemple.invalid/map')).toBeNull();
  });

  it('refuse la barre oblique inverse', () => {
    // Plusieurs navigateurs normalisent `\` en `/` après l'analyse : celui-ci
    // redeviendrait `//exemple.invalid` une fois le contrôle passé.
    expect(safeNextPath('/\\exemple.invalid')).toBeNull();
    expect(safeNextPath('/map\\..\\admin')).toBeNull();
  });

  it('refuse les caractères de contrôle et les espaces', () => {
    expect(safeNextPath('/\t/exemple.invalid')).toBeNull();
    expect(safeNextPath('/ /exemple.invalid')).toBeNull();
    expect(safeNextPath('/\n//exemple.invalid')).toBeNull();
  });

  it('refuse les écrans de session, qui boucleraient', () => {
    expect(safeNextPath('/login')).toBeNull();
    expect(safeNextPath('/login?next=/login')).toBeNull();
    expect(safeNextPath('/change-password')).toBeNull();
  });

  it('refuse le vide', () => {
    expect(safeNextPath(null)).toBeNull();
    expect(safeNextPath(undefined)).toBeNull();
    expect(safeNextPath('')).toBeNull();
  });
});

describe('resolveDestination', () => {
  const operateur = { role: 'OPERATEUR' } as const;
  const analyste = { role: 'ANALYSTE' } as const;

  it('honore une destination demandée et atteignable', () => {
    expect(resolveDestination(operateur, '/history?from=hier')).toBe('/history?from=hier');
    expect(resolveDestination(operateur, '/messages/NIA-01')).toBe('/messages/NIA-01');
  });

  it("retombe sur l'accueil quand rien n'est demandé", () => {
    // L'accueil de l'opérateur est le tableau de bord depuis la refonte SITAC.
    expect(resolveDestination(operateur, null)).toBe('/');
    expect(resolveDestination(analyste, null)).toBe('/history');
  });

  it("retombe sur l'accueil quand la destination est hors du rôle", () => {
    // Un lien vers la carte reçu par courrier et ouvert par un analyste, qui
    // n'a pas le temps réel : le déposer là serait le déposer sur un « accès
    // refusé » juste après une connexion réussie.
    expect(resolveDestination(analyste, '/map')).toBe('/history');
    // La flotte lui est fermée pour la même raison : elle affiche des
    // positions courantes (correctif de la tâche 7.5).
    expect(resolveDestination(analyste, '/fleet')).toBe('/history');
    expect(resolveDestination(operateur, '/admin')).toBe('/');
  });

  it("retombe sur l'accueil quand la destination est dangereuse", () => {
    expect(resolveDestination(operateur, '//exemple.invalid')).toBe('/');
    // La racine passe par l'accueil plutôt que d'être honorée telle quelle :
    // c'est ce qui évite qu'une entrée `/` rende toute destination
    // « atteignable » par préfixe.
    expect(resolveDestination(operateur, '/')).toBe('/');
  });
});
