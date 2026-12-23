// Alertes et règles d'alerte : frontières de `GET /alerts`,
// `POST /alerts/:id/ack`, `POST /alerts/:id/resolve` et du CRUD `/alert-rules`
// (TASKS.md 3.7, PRD.md §2 F5).
//
// La phase 3 n'implémente **aucune** règle : le moteur est la phase 5. Ce
// fichier décrit ce qui se paramètre et ce qui se consulte, et rien de plus. La
// tentation serait d'y placer déjà la logique de déclenchement ; elle appartient
// à `packages/shared/rules/` (ARCHITECTURE.md §5), sous forme de fonctions pures
// et testables une par une.
//
// Les paramètres de chaque règle sont validés **par type** : `params` est une
// colonne `jsonb`, c'est-à-dire l'endroit du schéma où n'importe quoi peut
// entrer. Un seuil de batterie rangé sous `minutes` serait accepté par la base,
// ignoré par le moteur, et la règle ne se déclencherait jamais — sans que rien
// ne le signale.

import { z } from 'zod';

import { SEVERITIES } from './severity';

/** Les sept règles de PRD.md §2 F5. */
export const ALERT_TYPES = [
  'IMMOBILISATION',
  'SORTIE_DE_ZONE',
  'ENTREE_ZONE_INTERDITE',
  'PERTE_COMM',
  'BATTERIE_FAIBLE',
  'EXCES_VITESSE',
  'DEVIATION_ITINERAIRE',
] as const;
export type AlertType = (typeof ALERT_TYPES)[number];

/** Cycle de vie d'une alerte : `ACTIVE` → `ACQUITTEE` → `RESOLUE`. */
export const ALERT_STATUSES = ['ACTIVE', 'ACQUITTEE', 'RESOLUE'] as const;
export type AlertStatus = (typeof ALERT_STATUSES)[number];

/** Valeurs par défaut du tableau de PRD.md §2 F5. */
export const DEFAULT_IMMOBILISATION_MINUTES = 30;
export const DEFAULT_PERTE_COMM_MINUTES = 20;
export const DEFAULT_BATTERY_THRESHOLD_PCT = 20;
export const DEFAULT_DEVIATION_TOLERANCE_M = 2_000;

/**
 * Hystérésis des franchissements de zone (PRD.md §2 F5).
 *
 * 200 m, et deux positions consécutives hors zone avant déclenchement : c'est ce
 * qui absorbe le bruit GPS. Sans marge, un véhicule stationné sur la limite
 * d'une zone déclencherait une alerte à chaque trame — « une console noyée
 * d'alertes est une console ignorée ».
 */
export const DEFAULT_ZONE_HYSTERESIS_M = 200;
export const DEFAULT_ZONE_CONFIRMATIONS = 2;

/** Paramètres d'une règle, selon son type. */
export type AlertRuleParams =
  | { minutes: number }
  | { thresholdPct: number }
  | { hysteresisM: number; confirmations: number }
  | { toleranceKmh: number }
  | { toleranceM: number };

const minutes = (fallback: number) =>
  z.object({ minutes: z.number().int().min(1).max(1_440).default(fallback) }).strict();

const zoneCrossing = z
  .object({
    hysteresisM: z.number().min(0).max(5_000).default(DEFAULT_ZONE_HYSTERESIS_M),
    /** Nombre de positions consécutives hors zone avant de déclencher. */
    confirmations: z.number().int().min(1).max(10).default(DEFAULT_ZONE_CONFIRMATIONS),
  })
  .strict();

/**
 * Schéma de paramètres par type de règle.
 *
 * Une table plutôt qu'un `switch` : le routeur en a besoin à la modification,
 * où le type ne vient pas du corps de la requête mais de la règle déjà
 * enregistrée.
 */
export const ALERT_RULE_PARAMS: Record<AlertType, z.ZodType<AlertRuleParams>> = {
  IMMOBILISATION: minutes(DEFAULT_IMMOBILISATION_MINUTES),
  PERTE_COMM: minutes(DEFAULT_PERTE_COMM_MINUTES),
  BATTERIE_FAIBLE: z
    .object({
      thresholdPct: z.number().int().min(1).max(100).default(DEFAULT_BATTERY_THRESHOLD_PCT),
    })
    .strict(),
  SORTIE_DE_ZONE: zoneCrossing,
  ENTREE_ZONE_INTERDITE: zoneCrossing,
  /**
   * Le seuil vient du véhicule (`maxSpeedKmh`), pas de la règle : PRD.md §2 F5
   * dit « au-dessus du seuil du type de véhicule ». Le paramètre n'ajoute qu'une
   * tolérance commune, pour ne pas déclencher sur un dépassement d'un km/h.
   */
  EXCES_VITESSE: z.object({ toleranceKmh: z.number().min(0).max(50).default(5) }).strict(),
  DEVIATION_ITINERAIRE: z
    .object({ toleranceM: z.number().min(100).max(50_000).default(DEFAULT_DEVIATION_TOLERANCE_M) })
    .strict(),
};

/**
 * Portée d'une règle : globale (les deux champs nuls), par unité, ou par
 * véhicule.
 *
 * Les deux ensemble sont refusés. La combinaison n'a pas de sens — un véhicule
 * appartient déjà à une unité — et il faudrait décider laquelle l'emporte, ce
 * qui donnerait deux lectures possibles de la même ligne.
 */
const ruleScope = {
  scopeUnitId: z.uuid().nullable().optional(),
  scopeVehicleId: z.uuid().nullable().optional(),
  isEnabled: z.boolean().optional(),
};

const singleScope = (rule: {
  scopeUnitId?: string | null | undefined;
  scopeVehicleId?: string | null | undefined;
}): boolean =>
  !(
    rule.scopeUnitId !== null &&
    rule.scopeUnitId !== undefined &&
    rule.scopeVehicleId !== null &&
    rule.scopeVehicleId !== undefined
  );

const SCOPE_REFUSAL = {
  message: 'une règle porte sur une unité ou sur un véhicule, pas les deux',
  path: ['scopeVehicleId'],
};

/** Membre de l'union : un type de règle et les paramètres qui vont avec. */
function ruleFor<T extends AlertType>(type: T) {
  return z
    .object({ type: z.literal(type), params: ALERT_RULE_PARAMS[type], ...ruleScope })
    .strict()
    .refine(singleScope, SCOPE_REFUSAL);
}

/**
 * `POST /alert-rules`.
 *
 * Union discriminée sur le type : c'est elle qui interdit de créer une règle
 * `BATTERIE_FAIBLE` paramétrée en minutes. Le refus est prononcé à la frontière,
 * là où l'appelant peut encore corriger.
 */
export const createAlertRuleSchema = z.discriminatedUnion('type', [
  ruleFor('IMMOBILISATION'),
  ruleFor('SORTIE_DE_ZONE'),
  ruleFor('ENTREE_ZONE_INTERDITE'),
  ruleFor('PERTE_COMM'),
  ruleFor('BATTERIE_FAIBLE'),
  ruleFor('EXCES_VITESSE'),
  ruleFor('DEVIATION_ITINERAIRE'),
]);

export type CreateAlertRuleInput = z.infer<typeof createAlertRuleSchema>;

/**
 * `PATCH /alert-rules/:id`.
 *
 * Le **type ne change pas**. En changer ferait des paramètres enregistrés une
 * configuration d'une autre règle : ce qu'on veut alors, c'est une autre règle.
 * `params` est validé par le routeur contre le type de la règle existante.
 */
export const updateAlertRuleSchema = z
  .object({
    params: z.record(z.string(), z.unknown()).optional(),
    isEnabled: z.boolean().optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, 'aucune modification demandée');

export type UpdateAlertRuleInput = z.infer<typeof updateAlertRuleSchema>;

export const alertsQuerySchema = z
  .object({
    status: z.enum(ALERT_STATUSES).optional(),
    severity: z.enum(['BASSE', 'NORMALE', 'HAUTE', 'URGENTE']).optional(),
    type: z.enum(ALERT_TYPES).optional(),
    vehicleId: z.uuid().optional(),
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    /** Curseur : les alertes strictement antérieures à cet instant. */
    before: z.iso.datetime({ offset: true }).optional(),
  })
  .strict()
  .refine((query) => query.from === undefined || query.to === undefined || query.from <= query.to, {
    message: 'fenêtre temporelle inversée',
    path: ['from'],
  });

export type AlertsQuery = z.infer<typeof alertsQuerySchema>;

/**
 * `POST /alerts/:id/resolve`.
 *
 * Le commentaire est **obligatoire** (PRD.md §2 F5 : « `RESOLUE` (+ commentaire) »).
 * Clore une alerte sans dire ce qui a été fait revient à la faire disparaître ;
 * la relecture d'incident, quelques semaines plus tard, ne trouverait qu'une
 * ligne close sans motif.
 */
export const resolveAlertSchema = z
  .object({ resolution: z.string().trim().min(1).max(500) })
  .strict();

export type ResolveAlertInput = z.infer<typeof resolveAlertSchema>;

/** Une alerte, telle que l'API la rend. */
export type AlertView = {
  readonly id: string;
  readonly type: AlertType;
  readonly vehicleId: string;
  readonly severity: 'BASSE' | 'NORMALE' | 'HAUTE' | 'URGENTE';
  readonly status: AlertStatus;
  readonly triggeredAt: string;
  /** Ce qui a permis de décider, figé au déclenchement. */
  readonly context: unknown;
  readonly ackById: string | null;
  readonly ackAt: string | null;
  readonly resolvedAt: string | null;
  readonly resolution: string | null;
};

/** Une règle d'alerte, telle que l'API la rend. */
export type AlertRuleView = {
  readonly id: string;
  readonly type: AlertType;
  readonly scopeUnitId: string | null;
  readonly scopeVehicleId: string | null;
  readonly params: unknown;
  readonly isEnabled: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
};

/**
 * Schémas de lecture des alertes.
 *
 * Même raison qu'ailleurs : la réponse traverse une frontière, et la console
 * décide sur elle — un bandeau, un son, un acquittement. Une sévérité inconnue
 * d'un poste plus ancien que le serveur doit se voir à l'arrivée, plutôt que
 * de produire une ligne sans couleur au milieu de celles qui appellent une
 * réaction.
 *
 * `context` reste `unknown`, exactement comme le type : c'est une colonne
 * `jsonb`, et la forme de son contenu dépend de la règle qui l'a écrite. Le
 * lire est le travail de qui l'affiche, contrôle par contrôle — un schéma qui
 * prétendrait le décrire ici deviendrait faux à la première règle ajoutée, et
 * ferait alors rejeter des alertes parfaitement valides.
 */
export const alertViewSchema: z.ZodType<AlertView> = z.object({
  id: z.uuid(),
  type: z.enum(ALERT_TYPES),
  vehicleId: z.uuid(),
  severity: z.enum(SEVERITIES),
  status: z.enum(ALERT_STATUSES),
  triggeredAt: z.iso.datetime(),
  context: z.unknown(),
  ackById: z.uuid().nullable(),
  ackAt: z.iso.datetime().nullable(),
  resolvedAt: z.iso.datetime().nullable(),
  resolution: z.string().nullable(),
});

/**
 * Réponse de `GET /alerts`.
 *
 * `nextCursor` est l'instant de la dernière alerte rendue, ou `null` quand la
 * page est la dernière. La liste descend dans le temps : la suivante est
 * strictement plus ancienne.
 */
export type AlertsPage = {
  readonly alerts: readonly AlertView[];
  readonly nextCursor: string | null;
};

export const alertsPageSchema: z.ZodType<AlertsPage> = z.object({
  alerts: z.array(alertViewSchema),
  nextCursor: z.iso.datetime().nullable(),
});
