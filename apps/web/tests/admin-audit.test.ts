import { AUDIT_ACTIONS } from '@sentinel/shared';
import { describe, expect, it } from 'vitest';

import { auditLabel, summarizeMetadata } from '../lib/admin/audit';
import { adminWriteFailure } from '../lib/admin/errors';
import { ApiError, NetworkError } from '../lib/api/errors';
import { AUDIT_ACTION_LABELS } from '../lib/labels';

describe('auditLabel', () => {
  it('traduit chaque action du vocabulaire', () => {
    // Un journal se relit des mois plus tard, souvent par quelqu'un qui n'a pas
    // écrit le code : `REFRESH_REPLAYED` ne lui dit rien.
    for (const action of AUDIT_ACTIONS) {
      expect(auditLabel(action)).toBe(AUDIT_ACTION_LABELS[action]);
      expect(auditLabel(action)).not.toBe(action);
    }
  });

  it('affiche telle quelle une action d’une version plus récente', () => {
    /*
     * La colonne `action` est un `text` exprès : le journal doit accueillir un
     * événement qu'un écran plus ancien ne connaît pas. Faire disparaître la
     * ligne serait le pire comportement possible — c'est après une mise à jour
     * qu'on relit un journal.
     */
    expect(auditLabel('QUELQUE_CHOSE_DE_NEUF')).toBe('QUELQUE_CHOSE_DE_NEUF');
  });
});

describe('summarizeMetadata', () => {
  it('rend les couples clé-valeur en une ligne', () => {
    expect(summarizeMetadata({ username: 'nouvel.operateur', role: 'OPERATEUR' })).toBe(
      'username : nouvel.operateur · role : OPERATEUR',
    );
  });

  it('déplie un tableau', () => {
    // `USER_UPDATE` consigne les champs touchés : « fullName, role » se lit,
    // « [object Array] » non.
    expect(summarizeMetadata({ fields: ['fullName', 'role'] })).toBe('fields : fullName, role');
  });

  it('écarte les valeurs vides', () => {
    // Un journal où la moitié des colonnes disent « rien » se parcourt moins
    // bien qu'un journal court.
    expect(summarizeMetadata({ name: 'Berge', unitId: null, kind: '' })).toBe('name : Berge');
  });

  it('ne rend jamais « [object Object] »', () => {
    /*
     * La métadonnée est libre par action : un objet imbriqué y est possible, et
     * `String()` en ferait une ligne qui n'apprend rien à un relecteur.
     */
    const summary = summarizeMetadata({ window: { from: '2026-08-30', to: '2026-08-31' } });

    expect(summary).not.toContain('[object');
    expect(summary).toContain('2026-08-30');
  });

  it('ne rend rien pour une métadonnée absente', () => {
    expect(summarizeMetadata(null)).toBe('');
    expect(summarizeMetadata(undefined)).toBe('');
    expect(summarizeMetadata({})).toBe('');
  });
});

describe('adminWriteFailure', () => {
  it('nomme le champ déjà pris', () => {
    /*
     * Le 409 est le refus propre à cet écran : la requête est bien formée,
     * c'est la valeur qui est prise. Savoir **lequel** des champs l'est — un
     * identifiant de connexion, pas un indicatif — est ce qui dit quoi
     * corriger.
     */
    const error = new ApiError(409, 'CONFLICT', 'valeur déjà utilisée', [
      { path: 'username', message: 'déjà utilisé' },
    ]);

    expect(adminWriteFailure(error)).toContain('username');
  });

  it('reste lisible quand le serveur ne nomme aucun champ', () => {
    const error = new ApiError(409, 'CONFLICT', 'valeur déjà utilisée');

    expect(adminWriteFailure(error)).toMatch(/déjà utilisée/);
  });

  it('distingue le refus de rôle de la panne réseau', () => {
    // Deux conduites différentes : l'une ne se retente pas, l'autre si.
    expect(adminWriteFailure(new ApiError(403, 'FORBIDDEN', 'action non autorisée'))).toMatch(
      /rôle/,
    );
    expect(adminWriteFailure(new NetworkError('injoignable', undefined))).toMatch(/injoignable/);
  });

  it('reprend le motif d’une saisie refusée', () => {
    const error = new ApiError(422, 'VALIDATION_FAILED', 'requête invalide', [
      { path: 'maxSpeedKmh', message: 'valeur hors bornes' },
    ]);

    expect(adminWriteFailure(error)).toBe('valeur hors bornes');
  });
});
