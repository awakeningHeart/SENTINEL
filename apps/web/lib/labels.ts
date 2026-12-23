import type {
  AlertStatus,
  AlertType,
  AnnotationKind,
  AuditAction,
  ExportFormat,
  GeofenceKind,
  MessageCode,
  MessageDirection,
  MessageStatus,
  Role,
  Severity,
  VehicleType,
} from '@sentinel/shared';

/**
 * Libellés en français.
 *
 * PRD.md §4 demande une interface française et une internationalisation
 * « prête », pas traduite. Cette table est le premier pas honnête vers cela :
 * les chaînes qui dépendent d'une valeur du domaine sont regroupées ici plutôt
 * que dispersées dans les composants. Le jour où `en` s'ajoute, c'est ce
 * fichier qui devient un catalogue — pas une chasse aux littéraux dans le JSX.
 */
export const ROLE_LABELS: Record<Role, string> = {
  ADMIN: 'Administrateur',
  COMMANDANT: 'Commandant',
  OPERATEUR: 'Opérateur',
  ANALYSTE: 'Analyste',
  TERMINAL: 'Terminal',
};

/** Types de véhicule (PRD.md §2 F2). */
export const VEHICLE_TYPE_LABELS: Record<VehicleType, string> = {
  LEGER: 'Léger',
  CAMION: 'Camion',
  CITERNE: 'Citerne',
  AMBULANCE: 'Ambulance',
  PC_MOBILE: 'PC mobile',
  AUTRE: 'Autre',
};

/** Types de zone (PRD.md §2 F5). */
export const GEOFENCE_KIND_LABELS: Record<GeofenceKind, string> = {
  AUTORISEE: 'Autorisée',
  INTERDITE: 'Interdite',
  SURVEILLANCE: 'Surveillance',
  POINT_DE_CONTROLE: 'Point de contrôle',
};

/**
 * Ce que chaque type **déclenche**, dit en clair.
 *
 * Le nom d'un type ne suffit pas à savoir ce qu'il produit : « autorisée »
 * n'annonce pas qu'en **sortir** lève une alerte, et c'est pourtant la seule
 * chose que l'opérateur a besoin de savoir au moment où il choisit un type
 * dans le formulaire. Les deux règles nommées sont celles de PRD.md §2 F5.
 */
export const GEOFENCE_KIND_EFFECTS: Record<GeofenceKind, string> = {
  AUTORISEE: 'en sortir lève une alerte',
  INTERDITE: 'y entrer lève une alerte',
  SURVEILLANCE: 'repère de situation, sans alerte',
  POINT_DE_CONTROLE: 'repère de passage, sans alerte',
};

/** Codes de message (PRD.md §2 F4). Le code fait le message ; le libellé le dit. */
export const MESSAGE_CODE_LABELS: Record<MessageCode, string> = {
  RENFORT: 'Demande de renfort',
  MISSION_RECUE: 'Mission reçue',
  OBSERVATION: 'Observation',
  CARBURANT: 'Carburant',
  PANNE: 'Panne',
  MEDICAL: 'Urgence médicale',
  RAS: 'Rien à signaler',
  LIBRE: 'Message libre',
};

export const MESSAGE_STATUS_LABELS: Record<MessageStatus, string> = {
  ENVOYE: 'Envoyé',
  RECU: 'Reçu',
  LU: 'Lu',
  TRAITE: 'Traité',
};

/**
 * Sens de circulation, dit du point de vue du poste.
 *
 * « Reçu » et « Envoyé » plutôt que les noms techniques : l'opérateur lit un
 * fil depuis sa position, pas depuis celle du véhicule.
 */
export const MESSAGE_DIRECTION_LABELS: Record<MessageDirection, string> = {
  VEHICULE_VERS_PC: 'Reçu',
  PC_VERS_VEHICULE: 'Envoyé',
};

/**
 * Sévérités (PRD.md §2 F4 et F5).
 *
 * Une seule échelle pour les messages et les alertes, comme dans
 * `@sentinel/shared/severity` : deux vocabulaires parallèles obligeraient
 * l'opérateur à traduire de l'un vers l'autre.
 */
export const SEVERITY_LABELS: Record<Severity, string> = {
  BASSE: 'Basse',
  NORMALE: 'Normale',
  HAUTE: 'Haute',
  URGENTE: 'Urgente',
};

/** Types d'alerte (PRD.md §2 F5). */
export const ALERT_TYPE_LABELS: Record<AlertType, string> = {
  IMMOBILISATION: 'Immobilisation',
  SORTIE_DE_ZONE: 'Sortie de zone',
  ENTREE_ZONE_INTERDITE: 'Entrée en zone interdite',
  PERTE_COMM: 'Perte de liaison',
  BATTERIE_FAIBLE: 'Batterie faible',
  EXCES_VITESSE: 'Excès de vitesse',
  DEVIATION_ITINERAIRE: 'Déviation d’itinéraire',
};

/**
 * États d'une alerte, dits du point de vue de l'opérateur.
 *
 * « À traiter » plutôt qu'« active » : le mot d'une console est celui de
 * l'action qu'elle attend. Les trois états sont ceux du cycle de vie de
 * PRD.md §2 F5, et le vocabulaire technique reste dans le code.
 */
export const ALERT_STATUS_LABELS: Record<AlertStatus, string> = {
  ACTIVE: 'À traiter',
  ACQUITTEE: 'Acquittée',
  RESOLUE: 'Résolue',
};

/** Formats d'export (PRD.md §2 F3). */
export const EXPORT_FORMAT_LABELS: Record<ExportFormat, string> = {
  geojson: 'GeoJSON',
  csv: 'CSV',
  kml: 'KML',
};

/**
 * À quoi chaque format sert, dit en trois mots.
 *
 * Trois sigles côte à côte ne guident personne : ce qui décide du choix, c'est
 * l'outil dans lequel le fichier sera ouvert, pas le nom du format.
 */
export const EXPORT_FORMAT_HINTS: Record<ExportFormat, string> = {
  geojson: 'pour un SIG',
  csv: 'pour un tableur',
  kml: 'pour Google Earth',
};

/**
 * Genres d'annotation (PRD.md §2 F6 : « marqueur, ligne, zone libre + libellé »).
 *
 * « Surface » plutôt que « zone » : le mot « zone » est pris par le
 * géorepérage, qui déclenche des alertes. Deux objets qui portent le même nom
 * dans la même interface et n'ont pas les mêmes effets, c'est une confusion par
 * jour et par opérateur.
 */
export const ANNOTATION_KIND_LABELS: Record<AnnotationKind, string> = {
  MARKER: 'Marqueur',
  LINE: 'Ligne',
  AREA: 'Surface',
};

/**
 * Actions du journal d'audit, dites en français (SECURITY.md §6).
 *
 * Un journal se relit des mois plus tard, souvent par quelqu'un qui n'a pas
 * écrit le code : `REFRESH_REPLAYED` ne veut rien dire pour lui, « jeton de
 * rafraîchissement rejoué » si. La table couvre le vocabulaire fermé de
 * `@sentinel/shared` ; une action venue d'une version plus récente s'affiche
 * telle quelle plutôt que de faire disparaître la ligne.
 */
export const AUDIT_ACTION_LABELS: Record<AuditAction, string> = {
  LOGIN: 'Connexion',
  LOGIN_FAILED: 'Échec de connexion',
  LOGIN_DENIED: 'Connexion refusée',
  LOGOUT: 'Déconnexion',
  ACCOUNT_LOCKED: 'Compte verrouillé',
  PASSWORD_CHANGED: 'Mot de passe changé',
  REFRESH_REPLAYED: 'Jeton de rafraîchissement rejoué',
  AUDIT_VIEW: 'Consultation du journal',
  VIEW_HISTORY: 'Consultation d’historique',
  EXPORT_HISTORY: 'Export d’historique',
  GEOFENCE_CREATE: 'Zone créée',
  GEOFENCE_UPDATE: 'Zone modifiée',
  GEOFENCE_DELETE: 'Zone supprimée',
  DEVICE_KEY_ROTATE: 'Clé de terminal renouvelée',
  DEVICE_REVOKE: 'Terminal révoqué',
  DEVICE_ASSIGN: 'Terminal réaffecté',
  USER_CREATE: 'Compte créé',
  USER_UPDATE: 'Compte modifié',
  USER_DISABLE: 'Compte désactivé',
  RULE_UPDATE: 'Règle d’alerte modifiée',
  BROADCAST_MESSAGE: 'Diffusion de message',
};
