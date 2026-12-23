// Présence des opérateurs connectés (TASKS.md 4.5, PRD.md §2 F6).
//
// Un registre en mémoire, indexé par socket. Pas de table, pas de Redis : la
// présence n'a de sens que pour le processus qui tient les connexions, et la
// persister obligerait à nettoyer après un arrêt brutal — un poste redémarré
// resterait « connecté » jusqu'à ce que quelqu'un s'en aperçoive. Le
// déploiement est mono-machine ; le jour où il ne le serait
// plus, c'est l'adaptateur Socket.IO qui porterait le partage, pas ce fichier.
//
// L'agrégation par compte est calculée à la lecture plutôt que maintenue par
// compteur. Un compteur incrémenté à la connexion et décrémenté à la
// déconnexion finit toujours par dériver — une déconnexion manquée, et la
// personne reste affichée pour toujours. Sur quelques dizaines de postes, le
// regroupement coûte moins qu'un bug de comptage.

import type { PresenceEntry, SessionUser } from '@sentinel/shared';

import { isUnitVisible } from '../modules/scope/visible-units';
import type { UnitScope } from '../modules/scope/visible-units';

export type PresenceRegistry = {
  /** Enregistre une connexion. */
  join(socketId: string, user: SessionUser, at: Date): void;
  /** Retire une connexion. Sans effet si elle est inconnue. */
  leave(socketId: string): void;
  /** Liste des comptes connectés, restreinte à ce qu'une portée laisse voir. */
  visibleTo(scope: UnitScope): PresenceEntry[];
  /** Nombre de connexions ouvertes, tous comptes confondus. */
  size(): number;
};

type Connection = { user: SessionUser; since: Date };

export function createPresenceRegistry(): PresenceRegistry {
  const connections = new Map<string, Connection>();

  return {
    join(socketId: string, user: SessionUser, at: Date): void {
      connections.set(socketId, { user, since: at });
    },

    leave(socketId: string): void {
      connections.delete(socketId);
    },

    visibleTo(scope: UnitScope): PresenceEntry[] {
      const byUser = new Map<string, { entry: PresenceEntry; since: Date }>();

      for (const { user, since } of connections.values()) {
        // La présence est une donnée d'unité comme une autre : un opérateur de
        // l'unité A n'apprend pas qui veille sur l'unité B (SECURITY.md §3).
        if (!isUnitVisible(scope, user.unitId)) continue;

        const known = byUser.get(user.id);

        if (known === undefined) {
          byUser.set(user.id, {
            since,
            entry: {
              userId: user.id,
              username: user.username,
              role: user.role,
              unitId: user.unitId,
              since: since.toISOString(),
              connections: 1,
            },
          });
          continue;
        }

        // La plus ancienne connexion encore ouverte donne l'heure d'arrivée :
        // ouvrir un second onglet ne doit pas faire croire que la personne
        // vient de prendre son poste.
        const earliest = since < known.since ? since : known.since;

        byUser.set(user.id, {
          since: earliest,
          entry: {
            ...known.entry,
            since: earliest.toISOString(),
            connections: known.entry.connections + 1,
          },
        });
      }

      // Trié par nom de connexion : une liste dont l'ordre change à chaque
      // diffusion se relit mal, et le tri par ancienneté ferait sauter les
      // lignes à chaque reconnexion.
      return [...byUser.values()]
        .map(({ entry }) => entry)
        .sort((a, b) => a.username.localeCompare(b.username, 'fr'));
    },

    size(): number {
      return connections.size;
    },
  };
}
