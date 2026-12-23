import type { AlertType, AlertView } from '@sentinel/shared';
import { describe, expect, it } from 'vitest';

import { callSignOf, explain, positionOf } from '../lib/alerts/context';

function alert(type: AlertType, context: unknown): AlertView {
  return {
    id: '11111111-0000-4000-8000-000000000001',
    type,
    vehicleId: '22222222-0000-4000-8000-000000000001',
    severity: 'HAUTE',
    status: 'ACTIVE',
    triggeredAt: '2026-08-30T10:00:00.000Z',
    context,
    ackById: null,
    ackAt: null,
    resolvedAt: null,
    resolution: null,
  };
}

describe('callSignOf', () => {
  it('lit l’indicatif figé au déclenchement', () => {
    /*
     * C'est ce qui rend la console lisible **sans charger la flotte** :
     * l'`ANALYSTE` lit les alertes mais n'a pas `read position` (PRD.md §1),
     * donc pas d'instantané de flotte. Une console qui en dépendrait lui serait
     * vide.
     */
    expect(callSignOf(alert('PERTE_COMM', { callSign: 'NIA-01' }))).toBe('NIA-01');
  });

  it('rend null quand le contexte n’en porte pas', () => {
    expect(callSignOf(alert('PERTE_COMM', {}))).toBeNull();
    expect(callSignOf(alert('PERTE_COMM', null))).toBeNull();
    expect(callSignOf(alert('PERTE_COMM', 'illisible'))).toBeNull();
  });
});

describe('explain', () => {
  it('dit le fait **et** son seuil', () => {
    // « batterie à 19 % » ne dit pas si c'est anormal ; « seuil 20 % » seul ne
    // dit pas ce qui s'est passé.
    const phrase = explain(
      alert('BATTERIE_FAIBLE', { batteryPct: 19, thresholdPct: 20, critical: false }),
    );

    expect(phrase).toContain('19 %');
    expect(phrase).toContain('20 %');
  });

  it('signale le niveau critique de batterie', () => {
    // C'est lui qui annonce l'extinction du terminal, donc la perte de liaison
    // qui suivra.
    expect(explain(alert('BATTERIE_FAIBLE', { batteryPct: 4, critical: true }))).toContain(
      'critique',
    );
  });

  it('traduit un silence de liaison en minutes lisibles', () => {
    const phrase = explain(alert('PERTE_COMM', { silenceMinutes: 22, thresholdMinutes: 20 }));

    expect(phrase).toBe('silence de 22 min, seuil 20 min');
  });

  it('nomme la zone franchie', () => {
    // Sans le nom, l'opérateur doit ouvrir la carte pour savoir de quelle
    // frontière il s'agit.
    expect(
      explain(
        alert('ENTREE_ZONE_INTERDITE', {
          geofenceName: 'Berge du fleuve',
          depthInsideM: 340,
        }),
      ),
    ).toBe('340 m à l’intérieur de « Berge du fleuve »');

    expect(
      explain(alert('SORTIE_DE_ZONE', { geofenceName: 'Secteur nord', distanceOutsideM: 1_200 })),
    ).toBe('à 1,2 km hors de « Secteur nord »');
  });

  it('situe un excès de vitesse par rapport au seuil du type', () => {
    expect(explain(alert('EXCES_VITESSE', { speedKmh: 92, maxSpeedKmh: 70, overByKmh: 17 }))).toBe(
      '92 km/h, 17 km/h au-dessus du seuil du type (70 km/h)',
    );
  });

  it('se contente de ce qu’il a quand un champ manque', () => {
    // Le contexte est une colonne `jsonb` : rien n'en garantit la forme au
    // client. Une phrase amputée vaut mieux qu'un « undefined » affiché.
    expect(explain(alert('IMMOBILISATION', { stillMinutes: 34 }))).toBe('à l’arrêt depuis 34 min');
  });

  it('n’invente rien sans contexte exploitable', () => {
    expect(explain(alert('IMMOBILISATION', {}))).toBeNull();
    expect(explain(alert('SORTIE_DE_ZONE', { distanceOutsideM: 12 }))).toBeNull();
  });

  it('reste muet sur le type sans règle', () => {
    // `DEVIATION_ITINERAIRE` figure dans l'énumération mais aucune règle ne
    // l'écrit (note de la phase 5) : rien à décrire.
    expect(explain(alert('DEVIATION_ITINERAIRE', { toleranceM: 2_000 }))).toBeNull();
  });
});

describe('positionOf', () => {
  it('rend la position du fait constaté', () => {
    expect(positionOf(alert('EXCES_VITESSE', { lat: 13.51, lon: 2.11 }))).toEqual({
      lat: 13.51,
      lon: 2.11,
    });
  });

  it('rend le dernier point connu d’une perte de liaison', () => {
    // `PERTE_COMM` nomme ses champs autrement : c'est de là que part une
    // recherche, et l'affichage n'a pas à savoir quelle règle a écrit quoi.
    expect(positionOf(alert('PERTE_COMM', { lastLat: 13.4, lastLon: 2.2 }))).toEqual({
      lat: 13.4,
      lon: 2.2,
    });
  });

  it('rend null quand la règle n’en retient aucune', () => {
    expect(positionOf(alert('BATTERIE_FAIBLE', { batteryPct: 19 }))).toBeNull();
    expect(positionOf(alert('PERTE_COMM', { lastLat: null, lastLon: null }))).toBeNull();
  });
});
