// Traduction d'une portée par unité en rooms Socket.IO (TASKS.md 4.2).
//
// Deux fonctions, et elles ne sont pas symétriques :
//
//   - `roomsForScope` répond à « où doit entrer *ce client* » ;
//   - `roomsForUnit` répond à « à qui s'adresse *cette donnée* ».
//
// Les écrire séparément évite la confusion qui rendrait le cloisonnement faux
// dans un sens sans se voir dans l'autre.
//
// Un client de portée totale (`ADMIN`) entre dans la seule room `global` et
// dans aucune room d'unité. Y entrer une par une supposerait de connaître la
// liste des unités au moment du handshake, donc de rater celles créées ensuite
// — exactement ce que la forme `{ all: true }` de `UnitScope` sert à éviter.
// Une donnée d'unité est donc émise vers `global` **et** vers `unit:<id>` ;
// Socket.IO ne délivre qu'une fois à un socket présent dans plusieurs rooms
// d'une même émission.

import { GLOBAL_ROOM, unitRoom } from '@sentinel/shared';

import type { UnitScope } from '../modules/scope/visible-units';

/**
 * Rooms auxquelles abonner un client, d'après sa portée.
 *
 * Aucun paramètre venu du client : l'abonnement est décidé à partir du jeton
 * (SECURITY.md §3). C'est le point où la promesse de la phase 2 devient vraie
 * sur le transport temps réel.
 *
 * Une portée vide rend une liste vide : le socket reste connecté mais ne reçoit
 * rien. La connexion est refusée en amont pour les rôles sans droit au temps
 * réel ; ici, une liste vide traduit un compte rattaché à une unité inconnue,
 * cas où ne rien diffuser est la seule réponse sûre.
 */
export function roomsForScope(scope: UnitScope): string[] {
  return scope.all ? [GLOBAL_ROOM] : scope.unitIds.map(unitRoom);
}

/** Rooms destinataires d'une donnée appartenant à cette unité. */
export function roomsForUnit(unitId: string): string[] {
  return [GLOBAL_ROOM, unitRoom(unitId)];
}
