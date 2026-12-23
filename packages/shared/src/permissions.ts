// Matrice d'autorisation — rôle × action × ressource (TASKS.md 2.3).
//
// Une seule matrice, une seule fonction `can()` (SECURITY.md §3). Aucun
// `if (user.role === 'ADMIN')` ailleurs dans le code : une règle éparpillée
// dans les contrôleurs finit toujours par exister en deux versions, dont l'une
// est fausse.
//
// Ce fichier décide **ce qu'un rôle a le droit de faire**, jamais **sur quelles
// données**. La portée par unité est un problème distinct, traité par
// `visibleUnitIds` côté API : confondre les deux produirait une matrice où
// chaque entrée dépendrait de l'instance visée, donc intestable.
//
// Il ne dépend de rien — ni de Prisma, ni d'Express, ni de Node. `apps/web`
// l'importe pour masquer les commandes inaccessibles ; le serveur reste seul
// juge, l'interface ne fait qu'éviter d'afficher un bouton qui renverra 403.

/**
 * Rôles de PRD.md §1.
 *
 * Déclarés ici et non importés de `@sentinel/db` : ce paquet est la source de
 * vérité partagée et ne peut pas dépendre de celui qui dépend de lui. Un test
 * de `@sentinel/db` vérifie que les deux listes coïncident exactement.
 */
export const ROLES = ['ADMIN', 'COMMANDANT', 'OPERATEUR', 'ANALYSTE', 'TERMINAL'] as const;
export type Role = (typeof ROLES)[number];

/**
 * Ressources protégées.
 *
 * `position` et `history` sont volontairement distinctes alors qu'elles
 * portent sur la même table : PRD.md §1 refuse le temps réel à l'`ANALYSTE`
 * tout en lui donnant l'historique. Sans cette séparation, la règle serait
 * inexprimable et finirait codée en dur dans une route.
 */
export const RESOURCES = [
  /** Arborescence des unités — nécessaire aux filtres et à l'affichage. */
  'unit',
  /** Fiche véhicule, liste de flotte, instantané. */
  'vehicle',
  /** Terminal embarqué : clés, révocation, état (PRD.md §2 F7). */
  'device',
  /** Position courante et flux temps réel. */
  'position',
  /** Positions passées : trace, rejeu, statistiques (PRD.md §2 F3). */
  'history',
  'message',
  'geofence',
  'alert',
  'alertRule',
  'annotation',
  'user',
  'audit',
  /** Tableau de bord santé du système (PRD.md §2 F7). */
  'health',
] as const;
export type Resource = (typeof RESOURCES)[number];

export const ACTIONS = [
  'read',
  'create',
  'update',
  'delete',
  /** Extraction de données vers un fichier. Toujours journalisée (SECURITY.md §5). */
  'export',
  /** Acquitter une alerte : « vue et prise en compte ». */
  'ack',
  /** Clôturer une alerte, avec commentaire de résolution. */
  'resolve',
  /** Diffuser un message à une unité entière plutôt qu'à un véhicule. */
  'broadcast',
] as const;
export type Action = (typeof ACTIONS)[number];

/**
 * Actions qui ont un sens pour chaque ressource.
 *
 * Ce n'est pas une permission : c'est le vocabulaire disponible. `ack` sur une
 * zone ne veut rien dire, et une matrice qui l'autoriserait décrirait une
 * règle inapplicable. Les tests s'appuient dessus pour vérifier que chaque
 * rôle a été positionné sur **toute** paire (action, ressource) réalisable —
 * l'exhaustivité exigée par TASKS.md 2.3.
 */
export const APPLICABLE_ACTIONS: Record<Resource, readonly Action[]> = {
  unit: ['read', 'create', 'update', 'delete'],
  vehicle: ['read', 'create', 'update', 'delete'],
  device: ['read', 'create', 'update', 'delete'],
  position: ['read'],
  history: ['read', 'export'],
  message: ['read', 'create', 'update', 'broadcast'],
  geofence: ['read', 'create', 'update', 'delete'],
  alert: ['read', 'ack', 'resolve'],
  alertRule: ['read', 'create', 'update', 'delete'],
  annotation: ['read', 'create', 'update', 'delete'],
  user: ['read', 'create', 'update', 'delete'],
  audit: ['read', 'export'],
  health: ['read'],
};

/** Ce qu'un rôle peut faire, ressource par ressource. */
export type RolePermissions = Record<Resource, readonly Action[]>;

/**
 * `ADMIN` : « Tout, y compris utilisateurs, terminaux, journal d'audit »
 * (PRD.md §1).
 *
 * Dérivé plutôt qu'énuméré. Une ressource ajoutée demain doit être couverte
 * par l'administrateur sans qu'on y pense : une liste recopiée à la main
 * finirait incomplète, et l'oubli ne se verrait qu'au moment où plus personne
 * ne peut administrer la fonction concernée.
 *
 * Seule exception : `audit`, en lecture et export uniquement. Personne ne
 * modifie le journal, pas même l'administrateur — c'est tout l'intérêt d'un
 * journal (SECURITY.md §6), et la base le refuserait de toute façon.
 */
function allPermissions(): RolePermissions {
  const entries = RESOURCES.map((resource) => [resource, APPLICABLE_ACTIONS[resource]] as const);
  return Object.fromEntries(entries) as RolePermissions;
}

/**
 * Matrice de référence.
 *
 * Le type impose une entrée par ressource pour chaque rôle : ajouter une
 * ressource casse la compilation tant que les cinq rôles ne se sont pas
 * prononcés, fût-ce par un tableau vide. C'est délibéré — un oubli doit
 * empêcher de construire, pas produire une permission implicite.
 */
export const PERMISSIONS: Record<Role, RolePermissions> = {
  ADMIN: allPermissions(),

  /**
   * `COMMANDANT` — « Vue complète, création de zones, diffusion de messages,
   * clôture d'alertes » (PRD.md §1).
   *
   * La configuration du moteur d'alertes reste à l'administrateur : le PRD
   * nomme les zones et seulement les zones parmi les droits d'écriture du
   * chef de centre. Modifier un seuil de règle change le comportement de tout
   * le système, pas la conduite d'une opération.
   */
  COMMANDANT: {
    unit: ['read'],
    vehicle: ['read'],
    device: ['read'],
    position: ['read'],
    history: ['read', 'export'],
    message: ['read', 'create', 'update', 'broadcast'],
    geofence: ['read', 'create', 'update', 'delete'],
    alert: ['read', 'ack', 'resolve'],
    alertRule: ['read'],
    annotation: ['read', 'create', 'update', 'delete'],
    user: [],
    audit: [],
    health: ['read'],
  },

  /**
   * `OPERATEUR` — « Vue complète, messagerie, acquittement d'alertes. Pas de
   * config » (PRD.md §1).
   *
   * L'export lui est accordé : la seule restriction énoncée porte sur la
   * configuration, et extraire une trace pour la transmettre fait partie du
   * métier de veille. L'acte est tracé nominativement (SECURITY.md §5), ce qui
   * est la garantie recherchée — pas l'interdiction.
   *
   * `annotation: update/delete` vaut pour ses propres annotations ; la
   * propriété se vérifie sur l'instance, pas ici (PRD.md §2 F6).
   */
  OPERATEUR: {
    unit: ['read'],
    vehicle: ['read'],
    device: [],
    position: ['read'],
    history: ['read', 'export'],
    message: ['read', 'create', 'update'],
    geofence: ['read'],
    alert: ['read', 'ack'],
    alertRule: ['read'],
    annotation: ['read', 'create', 'update', 'delete'],
    user: [],
    audit: [],
    health: [],
  },

  /**
   * `ANALYSTE` — « Historique et exports uniquement. Pas de temps réel, pas de
   * messagerie » (PRD.md §1).
   *
   * `position` lui est donc refusée : c'est ce qui traduit « pas de temps
   * réel », et la même règle vaudra pour l'abonnement Socket.IO (phase 4).
   *
   * `geofence` et `alert` restent lisibles : une trace se lit à côté des zones
   * qu'elle traverse et des alertes qu'elle a déclenchées. Les leur retirer ne
   * protégerait rien — ce sont des données de la mission qu'il analyse — et
   * rendrait l'analyse post-mission impraticable.
   */
  ANALYSTE: {
    unit: ['read'],
    vehicle: ['read'],
    device: [],
    position: [],
    history: ['read', 'export'],
    message: [],
    geofence: ['read'],
    alert: ['read'],
    alertRule: [],
    annotation: ['read'],
    user: [],
    audit: [],
    health: [],
  },

  /**
   * `TERMINAL` — compte machine (PRD.md §1).
   *
   * Aucune permission sur la console : un terminal s'authentifie par
   * `X-Device-Key` auprès du service d'ingestion, qui ne consulte jamais cette
   * matrice. La ligne existe pour que la matrice soit exhaustive et pour que
   * ce vide soit **écrit** plutôt que sous-entendu. Le module d'authentification
   * refuse d'ouvrir une session à un compte portant ce rôle.
   */
  TERMINAL: {
    unit: [],
    vehicle: [],
    device: [],
    position: [],
    history: [],
    message: [],
    geofence: [],
    alert: [],
    alertRule: [],
    annotation: [],
    user: [],
    audit: [],
    health: [],
  },
};

/** Ce que `can` a besoin de savoir d'un utilisateur : son rôle, rien d'autre. */
export type Actor = { readonly role: Role };

/**
 * Le rôle de cet acteur autorise-t-il cette action sur ce type de ressource ?
 *
 * Réponse purement catégorielle. Un `true` ne dit rien de l'instance visée :
 * l'appelant doit encore vérifier que la ressource tombe dans la portée de
 * l'utilisateur (`visibleUnitIds`). Les deux contrôles sont nécessaires, et
 * c'est le second qui arrête la tentative d'accès par identifiant deviné.
 */
export function can(actor: Actor, action: Action, resource: Resource): boolean {
  return PERMISSIONS[actor.role][resource].includes(action);
}

/**
 * Rôles autorisés à ouvrir une session sur la console.
 *
 * `TERMINAL` en est exclu par construction : il n'a aucune permission, mais
 * l'exclure explicitement à la connexion évite qu'une permission ajoutée par
 * mégarde à cette ligne de la matrice ne lui ouvre soudain la porte.
 */
export function canOpenSession(actor: Actor): boolean {
  return actor.role !== 'TERMINAL';
}
