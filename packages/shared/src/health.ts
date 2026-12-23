// Tableau de bord santé du système (TASKS.md 3.8, PRD.md §2 F7).
//
// « Terminaux actifs/silencieux, débit d'ingestion, taille de la base, trames en
// `dead_letter`. » Quatre indicateurs, et ce qu'ils ont en commun mérite d'être
// dit : **aucun ne porte de donnée opérationnelle**. Ce sont des compteurs et des
// volumes. Un tableau de bord santé qui laisserait filtrer une position ou un
// indicatif deviendrait une porte dérobée sur la flotte, ouverte au prétexte de
// la supervision.

/** Un terminal est « silencieux » au-delà de ce délai sans trame. */
export const DEVICE_SILENT_AFTER_MS = 20 * 60 * 1_000;

/** Fenêtre sur laquelle le débit d'ingestion est mesuré. */
export const INGEST_RATE_WINDOW_MS = 5 * 60 * 1_000;

export type HealthReport = {
  readonly generatedAt: string;
  readonly database: {
    /** État de la connexion. `false` accompagne des compteurs à zéro. */
    readonly reachable: boolean;
    /** Taille sur disque, en octets (`pg_database_size`). */
    readonly sizeBytes: number;
    /**
     * Nombre **estimé** de positions.
     *
     * Estimé et non compté : `count(*)` sur une table partitionnée de plusieurs
     * millions de lignes balaie tout, et un tableau de bord ne doit pas coûter
     * plus cher que ce qu'il surveille. L'estimation vient des statistiques du
     * planificateur, rafraîchies par `ANALYZE`.
     */
    readonly estimatedPositions: number;
  };
  readonly devices: {
    readonly total: number;
    /** Vus depuis moins de vingt minutes. */
    readonly active: number;
    /** Vus il y a plus longtemps, ou jamais. */
    readonly silent: number;
    readonly revoked: number;
  };
  readonly ingestion: {
    /** Positions reçues sur la fenêtre de mesure. */
    readonly positionsInWindow: number;
    readonly windowMs: number;
    /** Débit moyen sur la fenêtre, en trames par minute. */
    readonly positionsPerMinute: number;
    /** Réception la plus récente, tous terminaux confondus. */
    readonly lastPositionAt: string | null;
  };
  readonly deadLetter: {
    readonly total: number;
    /** Rebuts des dernières 24 h : c'est cette valeur qui doit alerter. */
    readonly last24h: number;
    readonly lastAt: string | null;
  };
};
