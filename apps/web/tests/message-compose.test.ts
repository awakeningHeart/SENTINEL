import { MESSAGE_BODY_MAX, createMessageSchema } from '@sentinel/shared';
import type { MessageTarget } from '@sentinel/shared';
import { describe, expect, it } from 'vitest';

import { EMPTY_DRAFT, draftIssue, remaining, toInput } from '../lib/messages/compose';

const VEHICLE: MessageTarget = {
  kind: 'vehicle',
  vehicleId: '11111111-0000-4000-8000-000000000001',
};

describe('draftIssue', () => {
  it('réclame un code avant tout', () => {
    expect(draftIssue(EMPTY_DRAFT)).toMatch(/code/i);
  });

  it('réclame un texte pour un message libre', () => {
    expect(draftIssue({ code: 'LIBRE', body: '   ' })).toMatch(/texte/i);
  });

  it('refuse un texte trop long', () => {
    const trop = 'a'.repeat(MESSAGE_BODY_MAX + 1);

    expect(draftIssue({ code: 'LIBRE', body: trop })).toMatch(/trop long/i);
    expect(remaining({ code: 'LIBRE', body: trop })).toBe(-1);
  });

  it('ne réclame rien pour un code sans texte', () => {
    expect(draftIssue({ code: 'RENFORT', body: '' })).toBeNull();
  });
});

describe('toInput', () => {
  it('n’envoie de texte que pour un message libre', () => {
    /*
     * Le serveur refuse un texte accompagnant un autre code : le joindre quand
     * même ferait échouer l'envoi pour une raison que l'opérateur ne
     * comprendrait pas — il n'a rien tapé.
     */
    const input = toInput({ code: 'RENFORT', body: 'texte oublié' }, VEHICLE);

    expect(input).toEqual({ code: 'RENFORT', target: VEHICLE });
  });

  it('joint le texte d’un message libre, sans les espaces autour', () => {
    expect(toInput({ code: 'LIBRE', body: '  au carrefour  ' }, VEHICLE)).toEqual({
      code: 'LIBRE',
      body: 'au carrefour',
      target: VEHICLE,
    });
  });

  it('rend null tant que le brouillon n’est pas valide', () => {
    expect(toInput(EMPTY_DRAFT, VEHICLE)).toBeNull();
    expect(toInput({ code: 'LIBRE', body: '' }, VEHICLE)).toBeNull();
  });

  it('produit une entrée que le schéma partagé accepte', () => {
    // C'est le contrôle qui compte : le schéma de `POST /messages` est la
    // frontière, et une composition qui ne le franchit pas serait refusée à
    // l'envoi plutôt qu'à la saisie.
    const cases = [
      toInput({ code: 'RAS', body: '' }, VEHICLE),
      toInput({ code: 'LIBRE', body: 'reçu' }, VEHICLE),
      toInput({ code: 'MEDICAL', body: '' }, { kind: 'all' }),
    ];

    for (const input of cases) {
      expect(createMessageSchema.safeParse(input).success).toBe(true);
    }
  });
});
