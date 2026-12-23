// Session portée par la requête.
//
// Déclarée sur `Request` plutôt que rangée dans `res.locals`, qui n'est pas
// typé : une faute de frappe sur le nom du champ y deviendrait une requête
// anonyme traitée comme authentifiée.

import type { SessionUser } from '@sentinel/shared';

import type { UnitScope } from '../modules/scope/visible-units';

declare global {
  namespace Express {
    interface Request {
      /**
       * Renseignée par le middleware `authenticate`, et par lui seul. Son
       * absence signifie que la requête n'est pas authentifiée.
       */
      session?: {
        user: SessionUser;
        /**
         * Unités visibles par cet utilisateur (TASKS.md 2.4).
         *
         * Une fonction, et non une valeur : la résolution coûte une récursion
         * SQL, que les routes n'ayant pas de données à filtrer n'ont pas à
         * payer. Le résultat est mémorisé pour la durée de la requête.
         */
        scope(): Promise<UnitScope>;
      };

      /**
       * Fenêtre d'historique effectivement interrogée (phase 3).
       *
       * Posée par le routeur `positions`, lue par l'extracteur d'audit. Celui-ci
       * tourne après la réponse, quand les variables du contrôleur ont disparu :
       * sans ce relais, la trace consignerait les bornes **demandées** — souvent
       * absentes, la fenêtre par défaut étant résolue côté serveur — au lieu de
       * celles qui ont servi.
       */
      historyWindow?: { vehicleId: string; from: Date; to: Date };

      /** Vrai si la trace rendue a été simplifiée. Consigné avec la consultation. */
      historySimplified?: boolean;

      /** Zone créée par la requête : son identifiant n'existe qu'après l'écriture. */
      createdGeofence?: { id: string; name: string; kind: string; unitId: string | null };

      /**
       * Zone supprimée par la requête.
       *
       * Relevée avant la suppression : après, il ne reste rien à lire, et le
       * journal ne porterait qu'un identifiant sans nom — inexploitable lors
       * d'une relecture d'incident.
       */
      deletedGeofence?: { name: string; kind: string };

      /**
       * Compte créé par la requête : son identifiant n'existe qu'après l'écriture.
       *
       * Ni mot de passe ni hachage n'y figurent : le journal enregistre qu'un
       * compte a été ouvert, pas de quoi s'y connecter.
       */
      createdUser?: { id: string; username: string; role: string };

      /**
       * Compte modifié par la requête.
       *
       * `disabled` décide **laquelle** des deux traces est écrite : fermer un
       * accès n'est pas modifier une fiche, et SECURITY.md §6 donne à chacun son
       * mot (`USER_DISABLE`, `USER_UPDATE`).
       */
      updatedUser?: { id: string; fields: string[]; disabled: boolean };

      /** Préfixe de la clé issue d'une rotation. Jamais la clé elle-même. */
      rotatedDevice?: { keyPrefix: string };

      /** Véhicule visé par une réaffectation de terminal, ou `null` pour un retrait. */
      assignedVehicle?: string | null;

      /**
       * Diffusion demandée par la requête.
       *
       * Absente pour un message individuel — et c'est ce qui décide qu'aucune
       * trace n'est écrite : le journal enregistre les actes dont la portée
       * dépasse leur destinataire (SECURITY.md §6, `BROADCAST_MESSAGE`), pas
       * chaque échange de service.
       */
      broadcast?: { unitId: string; code: string; scope: 'unite' | 'generale' };

      /**
       * Règle d'alerte touchée par la requête.
       *
       * Le type est relevé par le contrôleur : à la suppression il n'existe plus
       * rien à lire quand l'audit s'exécute, et à la création l'identifiant
       * n'existe pas avant l'écriture.
       */
      ruleChange?: { id: string; type: string };
    }
  }
}

export {};
