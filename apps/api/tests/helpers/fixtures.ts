// Jeu de données commun aux tests de routes de la phase 3.
//
// Il reproduit la forme du seed (`packages/db/prisma/seed-data.ts`) — trois
// unités, une flotte répartie entre elles — sans PostgreSQL. Ce n'est pas un
// substitut aux tests d'intégration : les requêtes SQL, les fonctions PostGIS
// et le curseur de pagination s'éprouvent contre la base seedée dans les
// fichiers `*.db.test.ts`. Ce jeu-là sert la matrice de TASKS.md 3.9 — nominal,
// 401, 403, 422 — qui doit tourner sur un dépôt fraîchement cloné.
//
// Une flotte répartie sur deux unités est indispensable : la moitié des cas de
// test vérifie qu'un opérateur de Niamey ne voit rien de Tillabéri.

import type { VehicleType } from '@sentinel/shared';

import { CMD, NIA, TIL } from './units';

export type FixtureVehicle = {
  id: string;
  callSign: string;
  type: VehicleType;
  unitId: string;
  maxSpeedKmh: number;
  isActive: boolean;
};

/** Un véhicule par unité, plus un hors service pour le statut `PANNE`. */
export const VEHICLES: FixtureVehicle[] = [
  {
    id: 'aaaaaaaa-0001-4000-8000-000000000001',
    callSign: 'NIA-01',
    type: 'LEGER',
    unitId: NIA,
    maxSpeedKmh: 110,
    isActive: true,
  },
  {
    id: 'aaaaaaaa-0002-4000-8000-000000000002',
    callSign: 'NIA-02',
    type: 'CAMION',
    unitId: NIA,
    maxSpeedKmh: 80,
    isActive: false,
  },
  {
    id: 'aaaaaaaa-0003-4000-8000-000000000003',
    callSign: 'TIL-01',
    type: 'AMBULANCE',
    unitId: TIL,
    maxSpeedKmh: 120,
    isActive: true,
  },
  {
    id: 'aaaaaaaa-0004-4000-8000-000000000004',
    callSign: 'CMD-01',
    type: 'PC_MOBILE',
    unitId: CMD,
    maxSpeedKmh: 90,
    isActive: true,
  },
];

export const NIAMEY_VEHICLE = VEHICLES[0] as FixtureVehicle;
export const OUT_OF_SERVICE_VEHICLE = VEHICLES[1] as FixtureVehicle;
export const TILLABERI_VEHICLE = VEHICLES[2] as FixtureVehicle;

/** Identifiant bien formé qui ne désigne rien : la 404 franche. */
export const UNKNOWN_ID = 'aaaaaaaa-9999-4000-8000-000000000999';

/** Instant de référence des tests, celui de l'horloge du harnais. */
export const NOW = '2026-08-12T10:00:00.000Z';
