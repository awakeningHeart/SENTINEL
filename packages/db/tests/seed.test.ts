import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { MAX_SPEED_BY_TYPE, UNITS, USERS, VEHICLES, ZONES } from '../prisma/seed-data';

const unitCodes = new Set(UNITS.map((unit) => unit.code));

/**
 * Le seed n'est pas décoratif : c'est le socle des tests de permission de la
 * phase 2 et du simulateur de la phase 1. Un jeu de données incomplet ne casse
 * rien tout de suite — il rend juste les tests suivants moins probants qu'ils
 * n'en ont l'air.
 */
describe('unités', () => {
  it('en décrit trois, dont une seule racine', () => {
    expect(UNITS).toHaveLength(3);
    expect(UNITS.filter((unit) => unit.parentCode === null)).toHaveLength(1);
  });

  /** `visibleUnitIds` (TASKS.md 2.4) est récursif : il lui faut un vrai arbre. */
  it('rattache les sous-unités à une unité déclarée avant elles', () => {
    const seen = new Set<string>();

    for (const unit of UNITS) {
      if (unit.parentCode !== null) expect(seen).toContain(unit.parentCode);
      seen.add(unit.code);
    }
  });
});

describe('utilisateurs', () => {
  it('en crée six, aux identifiants distincts', () => {
    expect(USERS).toHaveLength(6);
    expect(new Set(USERS.map((user) => user.username)).size).toBe(6);
  });

  it('couvre les cinq rôles du PRD §1', () => {
    expect(new Set(USERS.map((user) => user.role))).toEqual(
      new Set(['ADMIN', 'COMMANDANT', 'OPERATEUR', 'ANALYSTE', 'TERMINAL']),
    );
  });

  /**
   * Le test de cloisonnement de la tâche 2.7 — un opérateur de l'unité A ne lit
   * aucune donnée de l'unité B — n'est possible que s'il existe deux opérateurs
   * dans deux unités différentes.
   */
  it('place deux opérateurs dans deux unités distinctes', () => {
    const units = USERS.filter((user) => user.role === 'OPERATEUR').map((user) => user.unitCode);

    expect(units).toHaveLength(2);
    expect(new Set(units).size).toBe(2);
  });

  it("rattache chaque compte à une unité qu'il déclare", () => {
    for (const user of USERS) {
      expect(unitCodes, user.username).toContain(user.unitCode);
    }
  });
});

describe('flotte', () => {
  it('décrit douze véhicules aux indicatifs distincts', () => {
    expect(VEHICLES).toHaveLength(12);
    expect(new Set(VEHICLES.map((vehicle) => vehicle.callSign)).size).toBe(12);
  });

  it('les répartit sur toutes les unités', () => {
    expect(new Set(VEHICLES.map((vehicle) => vehicle.unitCode))).toEqual(unitCodes);
  });

  /** Sans seuil, la règle `EXCES_VITESSE` (PRD.md §2 F5) n'a rien à comparer. */
  it('donne une vitesse maximale plausible à chaque type employé', () => {
    for (const vehicle of VEHICLES) {
      const max = MAX_SPEED_BY_TYPE[vehicle.type];
      expect(max, vehicle.type).toBeGreaterThan(0);
      expect(max, vehicle.type).toBeLessThanOrEqual(200);
    }
  });
});

describe('zones', () => {
  it('en décrit trois, de trois natures différentes', () => {
    expect(ZONES).toHaveLength(3);
    expect(new Set(ZONES.map((zone) => zone.kind)).size).toBe(3);
  });

  /**
   * Un contour ouvert ou dégénéré est refusé par `ST_GeomFromGeoJSON`, et un
   * contour qui se recoupe passerait sans erreur pour donner ensuite de
   * mauvaises réponses à `ST_Contains`. Le seed vérifie `ST_IsValid` en base ;
   * ici on garde la forme minimale.
   */
  it('ferme ses polygones et leur donne au moins trois sommets', () => {
    for (const zone of ZONES) {
      if (zone.shape !== 'polygon') continue;

      expect(zone.ring.length, zone.name).toBeGreaterThanOrEqual(4);
      expect(zone.ring.at(0), zone.name).toEqual(zone.ring.at(-1));
    }
  });

  it('donne un rayon strictement positif aux zones circulaires', () => {
    for (const zone of ZONES) {
      if (zone.shape !== 'circle') continue;

      expect(zone.radiusM, zone.name).toBeGreaterThan(0);
    }
  });

  it('situe toutes les zones autour de Niamey', () => {
    const points = ZONES.flatMap((zone) => (zone.shape === 'polygon' ? zone.ring : [zone.center]));

    for (const [lon, lat] of points) {
      expect(lon).toBeGreaterThan(1);
      expect(lon).toBeLessThan(3);
      expect(lat).toBeGreaterThan(12);
      expect(lat).toBeLessThan(15);
    }
  });

  it("n'attache une zone qu'à une unité déclarée, ou à aucune", () => {
    for (const zone of ZONES) {
      if (zone.unitCode !== null) expect(unitCodes, zone.name).toContain(zone.unitCode);
    }
  });
});

/**
 * Le seed écrit les douze clés de terminal dans ce fichier. Une entrée de
 * `.gitignore` retirée par mégarde publierait douze secrets au commit suivant,
 * sans le moindre avertissement.
 */
describe('fuite de secrets', () => {
  it('ignore le fichier de clés produit par le seed', () => {
    const gitignore = readFileSync(
      join(import.meta.dirname, '..', '..', '..', '.gitignore'),
      'utf8',
    );

    expect(gitignore).toMatch(/^devices\.local\.json$/m);
  });
});
