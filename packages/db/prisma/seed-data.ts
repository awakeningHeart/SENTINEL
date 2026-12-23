// Jeu de données de démonstration (TASKS.md 1.4) : 3 unités, 6 utilisateurs,
// 12 véhicules, 3 zones.
//
// Séparé de `seed.ts`, qui écrit en base : ces déclarations n'ont aucun effet
// de bord et restent donc vérifiables par un test sans PostgreSQL.

import type { GeofenceKind, Role, VehicleType } from '../src/index';

export const UNITS: { code: string; name: string; parentCode: string | null }[] = [
  { code: 'GN-CMD', name: 'Groupement — poste de commandement', parentCode: null },
  { code: 'GN-NIA', name: 'Compagnie de Niamey', parentCode: 'GN-CMD' },
  { code: 'GN-TIL', name: 'Compagnie de Tillabéri', parentCode: 'GN-CMD' },
];

/**
 * Un compte par rôle, plus un second `OPERATEUR` dans une autre unité : sans
 * lui, on ne peut pas écrire le test de la tâche 2.7 — un opérateur de l'unité
 * A ne doit lire aucune donnée de l'unité B.
 */
export const USERS: { username: string; fullName: string; role: Role; unitCode: string }[] = [
  { username: 'admin', fullName: 'Administrateur système', role: 'ADMIN', unitCode: 'GN-CMD' },
  { username: 'commandant', fullName: 'Chef de centre', role: 'COMMANDANT', unitCode: 'GN-CMD' },
  {
    username: 'operateur.niamey',
    fullName: 'Opérateur Niamey',
    role: 'OPERATEUR',
    unitCode: 'GN-NIA',
  },
  {
    username: 'operateur.tillaberi',
    fullName: 'Opérateur Tillabéri',
    role: 'OPERATEUR',
    unitCode: 'GN-TIL',
  },
  { username: 'analyste', fullName: 'Analyste post-mission', role: 'ANALYSTE', unitCode: 'GN-CMD' },
  // Compte machine (PRD.md §1) : il n'ouvre pas de session sur la console, les
  // terminaux s'authentifient par `X-Device-Key`. Présent pour que la matrice
  // de permissions puisse être éprouvée sur tous les rôles.
  {
    username: 'terminal.demo',
    fullName: 'Compte terminal de démonstration',
    role: 'TERMINAL',
    unitCode: 'GN-NIA',
  },
];

/** Vitesse maximale par type, seuil de la règle `EXCES_VITESSE` (PRD.md §2 F5). */
export const MAX_SPEED_BY_TYPE: Record<VehicleType, number> = {
  LEGER: 110,
  AMBULANCE: 120,
  PC_MOBILE: 90,
  CAMION: 80,
  CITERNE: 70,
  AUTRE: 90,
};

export const VEHICLES: { callSign: string; type: VehicleType; unitCode: string }[] = [
  { callSign: 'NIA-01', type: 'LEGER', unitCode: 'GN-NIA' },
  { callSign: 'NIA-02', type: 'LEGER', unitCode: 'GN-NIA' },
  { callSign: 'NIA-03', type: 'CAMION', unitCode: 'GN-NIA' },
  { callSign: 'NIA-04', type: 'AMBULANCE', unitCode: 'GN-NIA' },
  { callSign: 'NIA-05', type: 'CITERNE', unitCode: 'GN-NIA' },
  { callSign: 'NIA-06', type: 'LEGER', unitCode: 'GN-NIA' },
  { callSign: 'TIL-01', type: 'LEGER', unitCode: 'GN-TIL' },
  { callSign: 'TIL-02', type: 'CAMION', unitCode: 'GN-TIL' },
  { callSign: 'TIL-03', type: 'AMBULANCE', unitCode: 'GN-TIL' },
  { callSign: 'TIL-04', type: 'AUTRE', unitCode: 'GN-TIL' },
  { callSign: 'CMD-01', type: 'PC_MOBILE', unitCode: 'GN-CMD' },
  { callSign: 'CMD-02', type: 'LEGER', unitCode: 'GN-CMD' },
];

/**
 * Zone de géorepérage. Un cercle est décrit par son centre et son rayon : la
 * conversion en polygone se fait à l'enregistrement (`ST_Buffer`), il n'y a
 * ainsi qu'une seule forme à stocker, à indexer et à tester.
 */
export type Zone = {
  name: string;
  kind: GeofenceKind;
  /** Nul pour une zone qui vaut pour toute la flotte. */
  unitCode: string | null;
} & (
  | { shape: 'polygon'; ring: [number, number][] }
  | { shape: 'circle'; center: [number, number]; radiusM: number }
);

/**
 * Zones autour de Niamey (13.51 N, 2.11 E), la région par défaut du simulateur
 *.
 */
export const ZONES: Zone[] = [
  {
    name: "Zone d'opérations — Niamey",
    kind: 'AUTORISEE',
    unitCode: 'GN-NIA',
    shape: 'polygon',
    ring: [
      [2.0, 13.42],
      [2.28, 13.42],
      [2.28, 13.62],
      [2.0, 13.62],
      [2.0, 13.42],
    ],
  },
  {
    name: 'Berge du fleuve — accès interdit',
    kind: 'INTERDITE',
    unitCode: null,
    shape: 'polygon',
    ring: [
      [2.07, 13.49],
      [2.14, 13.52],
      [2.135, 13.535],
      [2.065, 13.505],
      [2.07, 13.49],
    ],
  },
  {
    name: 'Poste de contrôle nord',
    kind: 'SURVEILLANCE',
    unitCode: 'GN-TIL',
    shape: 'circle',
    center: [2.05, 13.7],
    radiusM: 3_000,
  },
];
