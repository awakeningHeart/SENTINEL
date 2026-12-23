// Terminal authentifié, porté par la requête.
//
// Déclaré ici plutôt que transporté dans `res.locals`, qui n'est pas typé :
// une faute de frappe sur le nom du champ deviendrait une requête anonyme
// acceptée en silence.

declare global {
  namespace Express {
    interface Request {
      /**
       * Renseigné par le middleware `deviceAuth`, et par lui seul. Son absence
       * signifie que la requête n'a pas été authentifiée.
       */
      device?: {
        id: string;
        /** Préfixe de la clé : le seul élément journalisable (SECURITY.md §2). */
        keyPrefix: string;
      };
    }
  }
}

export {};
