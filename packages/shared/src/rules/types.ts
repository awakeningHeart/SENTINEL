// Contrat du moteur de règles (ARCHITECTURE.md §5, TASKS.md 5.1).
//
// Une règle est une **fonction pure** : entrée = état observé + paramètres,
// sortie = décision ou rien. Aucun accès à la base, aucune horloge propre,
// aucune écriture. Tout ce dont la règle a besoin lui est apporté par le
// contexte, et c'est ce qui la rend vérifiable en quelques microsecondes plutôt
// qu'en montant un PostgreSQL.
//
// Deux points d'entrée, et la distinction n'est pas cosmétique :
//
//   - `onPosition` s'évalue quand une trame arrive. Elle voit une **fenêtre**
//     des dernières positions, pas seulement la dernière : la confirmation sur
//     deux points de PRD.md §2 F5 en dépend, et la lire d'un état accumulé en
//     mémoire ne survivrait pas à un redémarrage.
//   - `onTick` s'évalue périodiquement, pour les règles **par absence** —
//     `PERTE_COMM` se déclenche précisément parce que rien n'arrive, et aucune
//     trame ne viendra jamais la réveiller.
//
// **Ce que les règles ne font pas.** Elles ne connaissent pas les alertes déjà
// ouvertes : l'anti-rebond (TASKS.md 5.5) est tenu par le moteur et par une
// contrainte d'unicité en base. Une règle répond à « la condition est-elle
// remplie maintenant ? », jamais à « faut-il prévenir ? ». Mêler les deux
// rendrait chaque règle dépendante de l'état du système, donc intestable seule.

import type { AlertType } from '../alerts';
import type { GeofenceKind } from '../geofences';
import type { Severity } from '../severity';

/**
 * Ce qu'une alerte conserve de ce qui l'a produite (`alerts.context`).
 *
 * Volontairement plat et scalaire : la colonne est un `jsonb` relu des mois
 * plus tard, à la relecture d'incident, par du code qui n'existe pas encore.
 * Une structure imbriquée y invite des objets dont personne ne tient le schéma ;
 * un tableau de paires nommées se lit sans documentation.
 */
export type AlertEvidence = Readonly<Record<string, string | number | boolean | null>>;

/**
 * Décision d'une règle : l'alerte à ouvrir.
 *
 * `triggeredAt` est l'instant du **fait constaté**, pas celui de l'évaluation.
 * Un lot différé (scénario `rafale-differee`) est analysé longtemps après les
 * faits ; dater l'alerte de son traitement placerait dans la console une sortie
 * de zone survenue une demi-heure plus tôt comme si elle venait d'avoir lieu.
 */
export type AlertDecision = {
  readonly type: AlertType;
  readonly severity: Severity;
  readonly triggeredAt: Date;
  readonly evidence: AlertEvidence;
};

/**
 * Une position, telle que les règles la lisent.
 *
 * Les deux horodatages, toujours : `deviceTime` dit de quand
 * date la mesure, `serverTime` de quand date sa réception. `PERTE_COMM` a
 * besoin du second — c'est le silence de la *liaison* qu'elle mesure — tandis
 * qu'`IMMOBILISATION` raisonne sur le premier, puisqu'elle mesure une durée
 * vécue par le véhicule.
 */
export type VehicleFix = {
  readonly lat: number;
  readonly lon: number;
  readonly speedKmh: number | null;
  readonly headingDeg: number | null;
  readonly deviceTime: Date;
  readonly serverTime: Date;
  readonly batteryPct: number | null;
};

/**
 * Position d'un véhicule relativement à une zone, mesurée par PostGIS.
 *
 * `signedDistanceM` est **signée** : positive à l'intérieur (distance à la
 * frontière, c'est-à-dire profondeur de pénétration), négative à l'extérieur
 * (distance au bord de la zone). Une seule grandeur pour les deux règles de
 * franchissement, et l'hystérésis s'y exprime d'un seul côté ou de l'autre sans
 * changer de formule.
 *
 * Deux valeurs séparées — « dedans ? » et « à quelle distance ? » — auraient
 * laissé possible la combinaison absurde « dedans, à 300 m dehors ».
 */
export type ZoneReading = {
  readonly geofenceId: string;
  readonly name: string;
  readonly kind: GeofenceKind;
  readonly signedDistanceM: number;
};

/** Une position, accompagnée de sa lecture des zones applicables. */
export type TrackPoint = {
  readonly fix: VehicleFix;
  readonly zones: readonly ZoneReading[];
};

/** Ce qu'une règle sait du véhicule lui-même, quel que soit son point d'entrée. */
export type VehicleIdentity = {
  readonly vehicleId: string;
  readonly unitId: string;
  readonly callSign: string;
  /** Seuil de la règle `EXCES_VITESSE`, porté par le véhicule (PRD.md §2 F5). */
  readonly maxSpeedKmh: number;
  readonly isActive: boolean;
};

/**
 * Fenêtre glissante des dernières positions, la plus récente **en tête**.
 *
 * Ordonnée par `deviceTime` décroissant et non par ordre d'arrivée : une trame
 * en retard ne doit pas passer pour la position courante. C'est ce qui protège
 * la confirmation sur deux points d'un faux positif lorsqu'un lot différé
 * remonte des points antérieurs à ce qui est déjà connu.
 *
 * La fenêtre peut être plus courte que demandé — un véhicule qui vient d'entrer
 * en service n'a qu'une position. Les règles qui exigent une confirmation
 * doivent alors s'abstenir, et non se contenter de ce qu'elles trouvent.
 */
export type VehicleTrack = VehicleIdentity & {
  readonly recent: readonly TrackPoint[];
};

/**
 * État d'un véhicule pour l'évaluation périodique.
 *
 * `stationarySince` et `batteryPct` sont calculés par le moteur, non par la
 * règle : le premier demande un balayage de `positions` en SQL, le second la
 * jointure vers le terminal affecté. Les faire faire à la règle lui donnerait
 * accès à la base, ce que le contrat interdit.
 */
export type VehicleState = VehicleIdentity & {
  /** Nulle si le véhicule n'a jamais émis. */
  readonly lastFix: VehicleFix | null;
  /**
   * Instant de réception de la dernière trame, **quel que soit son horodatage
   * terminal** (`devices.last_seen_at`).
   *
   * Distinct de `lastFix.serverTime`, et la distinction est ce qui empêche un
   * faux `PERTE_COMM` : une trame en retard n'entre pas dans le cache de flotte
   * — sa date terminal est antérieure à ce qui y figure — mais elle prouve que
   * la liaison est vivante. Lire la fraîcheur sur le cache ferait passer pour
   * silencieux un terminal en train de vider sa file.
   */
  readonly lastFrameAt: Date | null;
  /**
   * Instant de la première position d'une série ininterrompue sous
   * `STOP_MAX_SPEED_KMH`. Nul dès que la dernière position dépasse ce seuil.
   */
  readonly stationarySince: Date | null;
  /** Batterie du terminal actuellement affecté. */
  readonly batteryPct: number | null;
};

/**
 * Contexte d'évaluation.
 *
 * Réduit à l'horloge, et c'est délibéré : chaque champ ajouté ici est une
 * donnée que *toutes* les règles pourraient lire, donc une dépendance qui ne
 * se voit pas dans leur signature. Ce dont une règle a besoin passe par son
 * entrée.
 */
export type RuleContext = {
  readonly now: Date;
};

/**
 * Une règle du moteur.
 *
 * `trigger` dit lequel des deux points d'entrée est renseigné, et le registre
 * s'en sert pour ne réveiller que les règles concernées. Le déclarer plutôt que
 * de tester la présence de la méthode rend le classement lisible à la lecture
 * du registre, sans dérouler chaque fichier.
 */
export type Rule<P> = {
  readonly type: AlertType;
  /**
   * Sévérité par défaut. Une règle peut en rendre une autre dans sa décision —
   * la place reste ouverte pour une batterie à 3 % qui n'a pas la même urgence
   * qu'à 19 %.
   */
  readonly severity: Severity;
  readonly trigger: 'position' | 'tick';
  onPosition?(ctx: RuleContext, track: VehicleTrack, params: P): AlertDecision | null;
  onTick?(ctx: RuleContext, vehicle: VehicleState, params: P): AlertDecision | null;
};
