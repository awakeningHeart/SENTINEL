// Historique des positions : frontières de `GET /positions`, `/positions/stats`
// et `/positions/export` (PRD.md §2 F3, TASKS.md 3.2 à 3.4).
//
// Les trois routes partagent la même sélection — un véhicule, une fenêtre
// temporelle — et le schéma de base est donc écrit une fois. Trois copies
// divergeraient sur le détail qui compte : la borne inversée, l'unité de la
// limite, le format de date accepté.
//
// La fenêtre est **facultative des deux côtés** et résolue par le serveur : le
// schéma ne connaît pas l'heure courante, et un défaut figé à l'import
// vieillirait avec le processus. `resolveWindow` porte cette résolution, ici,
// pour que les trois routes appliquent le même défaut.

import { z } from 'zod';

/** Fenêtre par défaut quand l'appelant n'en donne pas : la dernière heure (PRD.md §2 F2). */
export const HISTORY_DEFAULT_WINDOW_MS = 60 * 60 * 1_000;

/** Points rendus par défaut sur une page de trace. */
export const POSITIONS_PAGE_DEFAULT = 500;

/**
 * Plafond d'une page.
 *
 * Aligné sur le seuil de simplification : au-delà, l'appelant demande un volume
 * que le PRD destine à une trace simplifiée, pas à une liste de points.
 */
export const POSITIONS_PAGE_MAX = 5_000;

/**
 * Seuil de simplification (PRD.md §2 F3 : « au-delà de 5 000 points pour
 * l'affichage »).
 *
 * En dessous, `simplify=true` ne simplifie rien et le dit. Simplifier une trace
 * de 200 points ne gagnerait rien et déplacerait les sommets conservés d'une
 * dizaine de mètres, ce qui se voit sur un zoom fort.
 */
export const POSITIONS_SIMPLIFY_THRESHOLD = 5_000;

/**
 * Tolérance de Douglas-Peucker, en degrés (≈ 11 m à ces latitudes).
 *
 * En degrés parce que `ST_SimplifyPreserveTopology` travaille sur la géométrie
 * planaire ; la convertir en mètres exigerait une reprojection par trace pour un
 * gain nul à l'échelle d'affichage visée. Onze mètres restent sous ce qu'un
 * opérateur distingue sur une trace de plusieurs heures, et au-dessus du bruit
 * GPS (± 5 m) — simplifier plus fin reviendrait à conserver le
 * bruit.
 */
export const POSITIONS_SIMPLIFY_TOLERANCE_DEG = 0.0001;

/** Un arrêt : plus de dix minutes sous trois km/h (PRD.md §2 F3). */
export const STOP_MIN_DURATION_MS = 10 * 60 * 1_000;
export const STOP_MAX_SPEED_KMH = 3;

/** Formats d'export (PRD.md §2 F3). */
export const EXPORT_FORMATS = ['geojson', 'csv', 'kml'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/**
 * Sélection commune : un véhicule, une fenêtre.
 *
 * `.strict()` : un paramètre inconnu est refusé plutôt qu'ignoré. Une faute de
 * frappe sur `form` au lieu de `from` renverrait sinon la dernière heure sans
 * rien signaler, et l'opérateur conclurait que le véhicule n'a pas bougé.
 */
const historySelection = z
  .object({
    vehicleId: z.uuid(),
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
  })
  .strict();

/**
 * Refus d'une fenêtre inversée.
 *
 * Le prédicat est partagé, pas le schéma refiné : `.refine()` rend un schéma
 * qui ne s'étend plus, et une fonction générique qui l'enveloppe perdrait les
 * types d'entrée des champs à valeur par défaut. Deux lignes recopiées valent
 * mieux qu'une abstraction qui affaiblit le typage de la frontière.
 */
const isOrderedWindow = (query: { from?: string | undefined; to?: string | undefined }): boolean =>
  query.from === undefined || query.to === undefined || query.from <= query.to;

// Pas de `as const` : Zod attend un `path` mutable, et un tuple figé serait
// refusé à la compilation.
const WINDOW_REFUSAL = { message: 'fenêtre temporelle inversée', path: ['from'] };

export const positionsQuerySchema = historySelection
  .extend({
    /**
     * Trace simplifiée pour l'affichage plutôt que liste exhaustive.
     *
     * `z.stringbool` et non `z.coerce.boolean` : la coercition rendrait `true`
     * pour la chaîne `"false"` — toute valeur non vide est vraie en JavaScript —
     * et `simplify=false` activerait la simplification.
     */
    simplify: z.stringbool().default(false),
    limit: z.coerce.number().int().min(1).max(POSITIONS_PAGE_MAX).default(POSITIONS_PAGE_DEFAULT),
    /** Curseur opaque rendu par la page précédente. Sa forme est privée au serveur. */
    cursor: z.string().min(1).max(200).optional(),
  })
  .refine(isOrderedWindow, WINDOW_REFUSAL);

export type PositionsQuery = z.infer<typeof positionsQuerySchema>;

export const positionsStatsQuerySchema = historySelection.refine(isOrderedWindow, WINDOW_REFUSAL);
export type PositionsStatsQuery = z.infer<typeof positionsStatsQuerySchema>;

export const positionsExportQuerySchema = historySelection
  .extend({ format: z.enum(EXPORT_FORMATS).default('geojson') })
  .refine(isOrderedWindow, WINDOW_REFUSAL);

export type PositionsExportQuery = z.infer<typeof positionsExportQuerySchema>;

/**
 * Fenêtre effective d'une requête d'historique.
 *
 * Résolue côté serveur à partir de son horloge : les bornes renvoyées dans la
 * réponse sont celles qui ont réellement servi à interroger la base, et non
 * celles que le client croyait demander. Un export dont l'en-tête annonce une
 * fenêtre différente de son contenu serait une pièce inutilisable.
 */
export function resolveWindow(
  query: { from?: string | undefined; to?: string | undefined },
  now: Date,
): { from: Date; to: Date } {
  const to = query.to === undefined ? now : new Date(query.to);
  const from =
    query.from === undefined
      ? new Date(to.getTime() - HISTORY_DEFAULT_WINDOW_MS)
      : new Date(query.from);

  return { from, to };
}

/** Un point de trace, tel que l'API le rend. */
export type PositionPoint = {
  readonly deviceTime: string;
  readonly serverTime: string;
  readonly lat: number;
  readonly lon: number;
  readonly speedKmh: number | null;
  readonly headingDeg: number | null;
  readonly hdop: number | null;
  readonly batteryPct: number | null;
  readonly ignition: boolean | null;
  readonly seq: number | null;
};

/**
 * Page de trace.
 *
 * `simplified` n'est pas la recopie du paramètre `simplify` : il dit ce que le
 * serveur a effectivement fait. En dessous du seuil, une demande de
 * simplification est honorée par les points exacts, et le client doit pouvoir
 * savoir lesquels il regarde — c'est ce qui distingue « le véhicule a suivi
 * cette route » de « le véhicule a suivi à peu près cette route ».
 */
export type PositionsPage = {
  readonly vehicleId: string;
  readonly from: string;
  readonly to: string;
  readonly points: readonly PositionPoint[];
  /** Nombre de points bruts dans la fenêtre, simplification comprise ou non. */
  readonly totalCount: number;
  readonly simplified: boolean;
  /** À passer en `cursor` pour la page suivante ; nul en fin de fenêtre. */
  readonly nextCursor: string | null;
};

/** Un arrêt détecté (PRD.md §2 F3). */
export type Stop = {
  readonly from: string;
  readonly to: string;
  readonly durationMs: number;
  readonly lat: number;
  readonly lon: number;
};

/**
 * Statistiques d'une fenêtre (PRD.md §2 F3, TASKS.md 3.3).
 *
 * `distanceM` vient de `ST_Length` sur la trajectoire reconstituée, pas d'une
 * somme de distances calculée en JavaScript : la longueur d'une ligne
 * géographique est un calcul géodésique, et l'approximation euclidienne
 * dériverait de plusieurs pourcents.
 */
export type PositionsStats = {
  readonly vehicleId: string;
  readonly from: string;
  readonly to: string;
  readonly pointCount: number;
  readonly firstAt: string | null;
  readonly lastAt: string | null;
  readonly distanceM: number;
  readonly avgSpeedKmh: number | null;
  readonly maxSpeedKmh: number | null;
  /** Temps cumulé sous le seuil d'arrêt, arrêts détectés seulement. */
  readonly stoppedMs: number;
  readonly movingMs: number;
  readonly stops: readonly Stop[];
};

/**
 * Schémas de lecture de la trace.
 *
 * Même raison qu'ailleurs : la réponse traverse une frontière, et c'est sur
 * elle que le rejeu fait avancer un marqueur. Une latitude arrivée en chaîne,
 * un horodatage illisible, et le curseur temporel calculerait des positions à
 * partir de `NaN` — un marqueur qui disparaît sans un mot d'explication.
 *
 * Les types restent écrits à la main, les schémas s'y conforment : ce sont eux
 * qui portent les `readonly`, que `z.infer` ne sait pas produire.
 */
export const positionPointSchema: z.ZodType<PositionPoint> = z.object({
  deviceTime: z.iso.datetime(),
  serverTime: z.iso.datetime(),
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  speedKmh: z.number().nullable(),
  headingDeg: z.number().nullable(),
  hdop: z.number().nullable(),
  batteryPct: z.number().nullable(),
  ignition: z.boolean().nullable(),
  seq: z.number().nullable(),
});

export const positionsPageSchema: z.ZodType<PositionsPage> = z.object({
  vehicleId: z.uuid(),
  from: z.iso.datetime(),
  to: z.iso.datetime(),
  points: z.array(positionPointSchema),
  totalCount: z.number().int().nonnegative(),
  simplified: z.boolean(),
  nextCursor: z.string().nullable(),
});

export const stopSchema: z.ZodType<Stop> = z.object({
  from: z.iso.datetime(),
  to: z.iso.datetime(),
  durationMs: z.number().nonnegative(),
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
});

/**
 * Schéma des statistiques.
 *
 * Les vitesses sont **nullables** et le schéma le dit : une fenêtre sans trame
 * n'a ni moyenne ni maximum, et rendre zéro à la place ferait lire « véhicule à
 * l'arrêt » là où il faut lire « rien de mesuré ». C'est la même distinction que
 * partout ailleurs entre l'absence de donnée et la donnée nulle.
 */
export const positionsStatsSchema: z.ZodType<PositionsStats> = z.object({
  vehicleId: z.uuid(),
  from: z.iso.datetime(),
  to: z.iso.datetime(),
  pointCount: z.number().int().nonnegative(),
  firstAt: z.iso.datetime().nullable(),
  lastAt: z.iso.datetime().nullable(),
  distanceM: z.number().nonnegative(),
  avgSpeedKmh: z.number().nullable(),
  maxSpeedKmh: z.number().nullable(),
  stoppedMs: z.number().nonnegative(),
  movingMs: z.number().nonnegative(),
  stops: z.array(stopSchema),
});
