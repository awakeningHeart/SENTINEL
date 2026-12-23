// Visibilité d'un véhicule désigné par identifiant.
//
// Toutes les routes de la phase 3 qui prennent un `vehicleId` passent par ici :
// historique, statistiques, export, messagerie, alertes. C'est le point de
// passage obligé qu'exige la note de TASKS.md 2.4 — « chaque lecture de la phase
// 3 doit passer par l'un de ces quatre points d'entrée » — et il n'y en a qu'un
// seul, pour qu'un oubli se voie à la relecture d'un routeur.
//
// La réponse est **toujours 404**, jamais 403, aussi bien pour un identifiant
// inconnu que pour un véhicule d'une autre unité. Deux réponses distinctes
// transformeraient l'API en annuaire : en essayant des UUID, on distinguerait
// les véhicules réels des inexistants, et on apprendrait la taille de la flotte
// voisine.

import { notFound } from '../../http/errors';
import { assertUnitVisible } from '../../middleware/require-permission';
import type { UnitScope } from '../scope/visible-units';
import type { FleetRepository, VehicleRecord } from './repository';

/**
 * Rend le véhicule s'il est visible, lève une 404 sinon.
 *
 * Le véhicule est rendu plutôt que jeté : l'appelant en a besoin — son indicatif
 * pour nommer un fichier d'export, son seuil de vitesse pour une règle — et le
 * relire serait une seconde requête sur la même ligne.
 */
export async function assertVehicleVisible(
  repository: FleetRepository,
  scope: UnitScope,
  vehicleId: string,
): Promise<VehicleRecord> {
  const vehicle = await repository.findVehicle(vehicleId);

  // Message **identique** à celui d'`assertUnitVisible`, volontairement : les
  // deux réponses doivent être indiscernables octet pour octet. Un libellé
  // propre à l'identifiant inconnu — « véhicule introuvable » d'un côté,
  // « ressource introuvable » de l'autre — rendrait la distinction lisible depuis
  // l'extérieur, et l'énumération d'UUID redeviendrait un annuaire de la flotte.
  // Le motif exact reste dans `logDetail`, qui ne quitte pas le serveur.
  if (vehicle === null) throw notFound('ressource introuvable', `véhicule inconnu : ${vehicleId}`);

  assertUnitVisible(scope, vehicle.unitId);

  return vehicle;
}
