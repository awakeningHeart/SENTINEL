// Le registre (TASKS.md 5.1).
//
// Ce fichier vérifie ce qu'aucun test de règle ne peut voir : la cohérence de
// l'ensemble. Une règle correcte mais absente du registre ne s'évaluerait
// jamais, et rien dans son propre fichier de tests ne le dirait.

import { describe, expect, it } from 'vitest';

import {
  ALERT_TYPES,
  POSITION_RULES,
  RULES,
  RULE_ALERT_TYPES,
  TICK_RULES,
  isRuleAlertType,
} from '../src/index';
import { ctx, state, point, track } from './rules-fixtures';

describe('couverture des types', () => {
  /**
   * `DEVIATION_ITINERAIRE` est le seul type sans règle : le modèle de données
   * ne porte aucun itinéraire assigné, il n'y a rien à quoi mesurer un écart.
   * L'exclusion est nommée ici pour qu'un ajout futur la fasse échouer plutôt
   * que de passer inaperçu.
   */
  it("couvre tous les types d'alerte sauf DEVIATION_ITINERAIRE", () => {
    const covered = ALERT_TYPES.filter(isRuleAlertType);

    expect([...RULE_ALERT_TYPES].sort()).toEqual([...covered].sort());
    expect(Object.keys(RULES).sort()).toEqual([...covered].sort());
  });

  it('range chaque règle sous son propre type', () => {
    for (const [type, rule] of Object.entries(RULES)) {
      expect(rule.type).toBe(type);
    }
  });

  /** TASKS.md 5.2 : les trois règles par absence sont celles du balayage. */
  it('classe les règles par point de déclenchement', () => {
    expect(TICK_RULES.map((rule) => rule.type).sort()).toEqual([
      'BATTERIE_FAIBLE',
      'IMMOBILISATION',
      'PERTE_COMM',
    ]);

    expect(POSITION_RULES.map((rule) => rule.type).sort()).toEqual([
      'ENTREE_ZONE_INTERDITE',
      'EXCES_VITESSE',
      'SORTIE_DE_ZONE',
    ]);
  });

  it("n'appelle jamais un point d'entrée que la règle ne déclare pas", () => {
    const vehicle = state({});
    const trace = track([point({}, [])]);

    for (const rule of TICK_RULES) {
      expect(rule.evaluatePosition(ctx, trace, undefined)).toBeNull();
    }

    for (const rule of POSITION_RULES) {
      expect(rule.evaluateTick(ctx, vehicle, undefined)).toBeNull();
    }
  });
});

describe('résolution des paramètres', () => {
  /**
   * Le moteur lit des paramètres dans une colonne `jsonb` : ils peuvent être
   * absents (règle non configurée, cas le plus fréquent), partiels, ou
   * illisibles. Les trois doivent donner une règle qui fonctionne.
   */
  it("applique les valeurs par défaut quand rien n'est configuré", () => {
    const silent = state({ lastFrameAt: new Date(ctx.now.getTime() - 25 * 60_000) });

    expect(RULES.PERTE_COMM.evaluateTick(ctx, silent, undefined)).not.toBeNull();
    expect(RULES.PERTE_COMM.evaluateTick(ctx, silent, null)).not.toBeNull();
    expect(RULES.PERTE_COMM.evaluateTick(ctx, silent, {})).not.toBeNull();
  });

  it('applique des paramètres enregistrés valides', () => {
    const silent = state({ lastFrameAt: new Date(ctx.now.getTime() - 25 * 60_000) });

    expect(RULES.PERTE_COMM.evaluateTick(ctx, silent, { minutes: 30 })).toBeNull();
  });

  /**
   * Une ligne corrompue ne doit pas éteindre une surveillance en silence : le
   * repli sur les défauts garde la règle active, ce qui est le moins dangereux
   * des deux comportements.
   */
  it('se replie sur les défauts devant des paramètres illisibles', () => {
    const silent = state({ lastFrameAt: new Date(ctx.now.getTime() - 25 * 60_000) });

    expect(RULES.PERTE_COMM.evaluateTick(ctx, silent, { minutes: 'trente' })).not.toBeNull();
    expect(RULES.PERTE_COMM.evaluateTick(ctx, silent, { seuil: 30 })).not.toBeNull();
    expect(RULES.PERTE_COMM.evaluateTick(ctx, silent, 'nawak')).not.toBeNull();
  });

  it('expose les valeurs par défaut de PRD.md §2 F5', () => {
    expect(RULES.PERTE_COMM.defaults).toEqual({ minutes: 20 });
    expect(RULES.IMMOBILISATION.defaults).toEqual({ minutes: 30 });
    expect(RULES.BATTERIE_FAIBLE.defaults).toEqual({ thresholdPct: 20 });
    expect(RULES.SORTIE_DE_ZONE.defaults).toEqual({ hysteresisM: 200, confirmations: 2 });
    expect(RULES.ENTREE_ZONE_INTERDITE.defaults).toEqual({ hysteresisM: 200, confirmations: 2 });
    expect(RULES.EXCES_VITESSE.defaults).toEqual({ toleranceKmh: 5 });
  });
});

describe('sévérités', () => {
  /**
   * Le PRD ne fixe pas de sévérité par type. Celles-ci sont un choix, et ce
   * test les fige : elles décident du bandeau, du son et de l'ordre de la
   * console (PRD.md §2 F5). Les changer doit être délibéré.
   */
  it('attribue une sévérité par type', () => {
    expect(RULES.ENTREE_ZONE_INTERDITE.severity).toBe('URGENTE');
    expect(RULES.SORTIE_DE_ZONE.severity).toBe('HAUTE');
    expect(RULES.PERTE_COMM.severity).toBe('HAUTE');
    expect(RULES.IMMOBILISATION.severity).toBe('NORMALE');
    expect(RULES.EXCES_VITESSE.severity).toBe('NORMALE');
    expect(RULES.BATTERIE_FAIBLE.severity).toBe('BASSE');
  });
});
