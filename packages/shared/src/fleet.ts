// État de la flotte : types de véhicule, statut de liaison, instantané.
//
// Le calcul du statut vit ici et non dans l'API parce que les deux côtés en ont
// besoin : le serveur le renvoie dans l'instantané, l'interface le recalcule
// entre deux trames pour faire vieillir un marqueur sans attendre une réponse
// du serveur (PRD.md §2 F2 — « ne jamais afficher une donnée sans son âge »).
// Deux implémentations divergeraient, et c'est l'opérateur qui verrait un
// marqueur vert sur une liaison morte.

import { z } from 'zod';

/**
 * Types de véhicule (PRD.md, `VehicleType` côté Prisma).
 *
 * Redéclarés ici pour la même raison que les rôles : `@sentinel/shared` est la
 * source de vérité partagée et ne peut pas dépendre de `@sentinel/db`, qui
 * dépend de lui. Un test de `@sentinel/db` vérifie que les deux listes
 * coïncident.
 */
export const VEHICLE_TYPES = [
  'LEGER',
  'CAMION',
  'CITERNE',
  'AMBULANCE',
  'PC_MOBILE',
  'AUTRE',
] as const;
export type VehicleType = (typeof VEHICLE_TYPES)[number];

/**
 * Statut de liaison d'un véhicule (PRD.md §2 F2).
 *
 * Quatre valeurs, dont trois mesurent l'âge de la dernière position et une
 * décrit le véhicule lui-même. La couleur associée est fixée par le PRD :
 * `EN_LIGNE` vert, `RETARD` ambre, `PERDU` rouge, `PANNE` gris.
 */
export const VEHICLE_STATUSES = ['EN_LIGNE', 'RETARD', 'PERDU', 'PANNE'] as const;
export type VehicleStatus = (typeof VEHICLE_STATUSES)[number];

/** Au-delà, le marqueur passe en ambre : la trame est en retard (PRD.md §2 F2). */
export const VEHICLE_STALE_AFTER_MS = 5 * 60 * 1_000;

/** Au-delà, en rouge : la liaison est considérée perdue. */
export const VEHICLE_LOST_AFTER_MS = 20 * 60 * 1_000;

/**
 * Statut d'un véhicule à partir de son état et de l'âge de sa position.
 *
 * **`PANNE` désigne un véhicule retiré du service** (`isActive = false`), pas
 * un véhicule qui a signalé une avarie par message. Le PRD nomme le statut et
 * sa couleur sans définir son déclencheur ; retenir le drapeau administratif
 * est la seule lecture qui ne dépende ni du moteur d'alertes (phase 5) ni de la
 * messagerie, donc la seule qui reste vraie quel que soit l'ordre de
 * construction. Le statut est délibérément prioritaire sur l'âge : un véhicule
 * hors service n'émet plus, et l'afficher en rouge « liaison perdue »
 * appellerait une réaction là où il n'y a rien à faire.
 *
 * `positionAgeMs` nul — aucune position connue — donne `PERDU` : c'est
 * littéralement le cas « aucune trame reçue ». L'appelant renvoie tout de même
 * l'absence de position telle quelle, pour que l'interface puisse écrire
 * « jamais vu » plutôt qu'un âge inventé.
 */
export function vehicleStatus(input: {
  isActive: boolean;
  positionAgeMs: number | null;
}): VehicleStatus {
  if (!input.isActive) return 'PANNE';
  if (input.positionAgeMs === null) return 'PERDU';
  if (input.positionAgeMs > VEHICLE_LOST_AFTER_MS) return 'PERDU';
  if (input.positionAgeMs > VEHICLE_STALE_AFTER_MS) return 'RETARD';

  return 'EN_LIGNE';
}

/**
 * Dernière position connue d'un véhicule, telle que l'API la rend.
 *
 * Les deux horodatages sont renvoyés, et les deux âges avec eux. Ce n'est
 * pas de la redondance : `deviceTime` dit de quand date la
 * position, `serverTime` dit de quand date sa réception. Un lot différé
 * (scénario `rafale-differee`) creuse l'écart entre les deux, et l'opérateur
 * doit pouvoir lire « position vieille de 30 min, reçue il y a 10 s » — sinon
 * il confond une trace rattrapée avec un véhicule immobile.
 */
export type FleetPosition = {
  readonly lat: number;
  readonly lon: number;
  readonly deviceTime: string;
  readonly serverTime: string;
  /** Âge de la position elle-même, en millisecondes. Porte le statut. */
  readonly ageMs: number;
  /** Âge de sa réception par le serveur. Mesure la santé de la liaison. */
  readonly receivedAgeMs: number;
  readonly speedKmh: number | null;
  readonly headingDeg: number | null;
  readonly batteryPct: number | null;
  readonly ignition: boolean | null;
};

/** Une ligne de l'instantané de flotte. */
export type FleetVehicle = {
  readonly vehicleId: string;
  readonly callSign: string;
  readonly type: VehicleType;
  readonly unitId: string;
  readonly maxSpeedKmh: number;
  readonly isActive: boolean;
  readonly status: VehicleStatus;
  /** Nulle pour un véhicule dont aucune trame n'est jamais arrivée. */
  readonly lastPosition: FleetPosition | null;
};

/**
 * Réponse de `GET /fleet/snapshot`.
 *
 * `generatedAt` est l'instant de référence des âges. Le client s'en sert pour
 * faire vieillir l'affichage entre deux requêtes sans supposer que son horloge
 * est à l'heure : ce sont des différences, pas des dates absolues, qui
 * décident de la couleur d'un marqueur.
 */
export type FleetSnapshot = {
  readonly generatedAt: string;
  readonly vehicles: readonly FleetVehicle[];
};

/**
 * Schémas de l'instantané de flotte.
 *
 * Même raison qu'en `auth.ts` : la réponse traverse une frontière, et c'est
 * sur elle que la carte place deux cents marqueurs. Une latitude arrivée en
 * chaîne de caractères, un statut inconnu d'un poste plus ancien que le
 * serveur — cela doit se voir à l'arrivée, pas sous la forme d'un marqueur
 * silencieusement absent au milieu du Niger.
 *
 * Les types restent écrits à la main, les schémas s'y conforment : ce sont eux
 * qui portent les `readonly`, que `z.infer` ne sait pas produire.
 */
export const fleetPositionSchema: z.ZodType<FleetPosition> = z.object({
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  deviceTime: z.iso.datetime(),
  serverTime: z.iso.datetime(),
  ageMs: z.number().nonnegative(),
  receivedAgeMs: z.number().nonnegative(),
  speedKmh: z.number().nullable(),
  headingDeg: z.number().nullable(),
  batteryPct: z.number().nullable(),
  ignition: z.boolean().nullable(),
});

export const fleetVehicleSchema: z.ZodType<FleetVehicle> = z.object({
  vehicleId: z.uuid(),
  callSign: z.string().min(1),
  type: z.enum(VEHICLE_TYPES),
  unitId: z.uuid(),
  maxSpeedKmh: z.number(),
  isActive: z.boolean(),
  status: z.enum(VEHICLE_STATUSES),
  lastPosition: fleetPositionSchema.nullable(),
});

export const fleetSnapshotSchema: z.ZodType<FleetSnapshot> = z.object({
  generatedAt: z.iso.datetime(),
  vehicles: z.array(fleetVehicleSchema),
});
