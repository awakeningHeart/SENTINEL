// Zones de géorepérage : frontières de `GET/POST/PATCH/DELETE /geofences`
// (TASKS.md 3.5, PRD.md §2 F5).
//
// La forme acceptée en entrée est soit un **polygone GeoJSON**, soit un
// **cercle** décrit par son centre et son rayon. Le cercle est converti en
// polygone à l'enregistrement (`ST_Buffer`) : il n'y a ainsi qu'une seule forme
// à stocker, à indexer et à tester, ce qui vaut surtout pour le moteur d'alertes
// — sans cela, chaque règle de franchissement devrait traiter deux géométries.
//
// La validation est en deux temps, et les deux sont nécessaires :
//
//   1. **ici**, la grammaire — un anneau fermé, au moins quatre sommets, des
//      coordonnées dans leurs bornes ;
//   2. **en base**, la géométrie — `ST_IsValid` refuse un polygone qui se croise
//      ou dont un trou sort de l'enveloppe. Zod ne peut pas le voir : c'est une
//      propriété du tracé, pas de sa syntaxe.
//
// Un polygone auto-intersecté franchit tous les contrôles de forme et rend
// ensuite `ST_Contains` imprévisible — une alerte de sortie de zone qui se
// déclenche ou non selon le côté par lequel le véhicule passe.

import { z } from 'zod';

/**
 * Types de zone (PRD.md §2 F5, `GeofenceKind` côté Prisma).
 *
 * Redéclarés ici pour la même raison que les rôles : ce paquet ne peut pas
 * dépendre de `@sentinel/db`. Un test de `@sentinel/db` vérifie la coïncidence.
 */
export const GEOFENCE_KINDS = [
  'AUTORISEE',
  'INTERDITE',
  'SURVEILLANCE',
  'POINT_DE_CONTROLE',
] as const;
export type GeofenceKind = (typeof GEOFENCE_KINDS)[number];

/** Rayon minimal d'un cercle : en dessous, la zone tient dans le bruit GPS (± 5 m). */
export const GEOFENCE_MIN_RADIUS_M = 20;

/**
 * Rayon maximal : 100 km.
 *
 * Ce n'est pas une limite de calcul mais de sens. Une zone de plus de 100 km de
 * rayon couvrirait une région entière : elle ne déclencherait plus jamais de
 * franchissement et noierait la carte. Le plafond force à découper.
 */
export const GEOFENCE_MAX_RADIUS_M = 100_000;

/** Nombre maximal de sommets d'un polygone dessiné à la main. */
export const GEOFENCE_MAX_VERTICES = 1_000;

/**
 * Une position GeoJSON : longitude puis latitude (RFC 7946 §3.1.1).
 *
 * Cet ordre est la source d'erreur la plus courante du format — l'usage courant
 * dit « latitude, longitude » et l'inverse. Un tuple strict de deux nombres
 * bornés ne la rattrape pas dans tous les cas, mais il arrête au moins toute
 * latitude écrite en première position au-delà de 90.
 *
 * L'altitude, troisième élément admis par la norme, est refusée : le système ne
 * la collecte pas et une valeur silencieusement ignorée finirait par être crue.
 */
export const positionSchema = z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]);

const position = positionSchema;

/**
 * Un anneau : au moins quatre positions, la dernière égale à la première.
 *
 * Quatre parce qu'un triangle fermé en compte quatre — trois sommets plus la
 * répétition. C'est la règle de la RFC 7946 §3.1.6, et non une précaution : un
 * anneau ouvert produit une géométrie que PostGIS refusera de toute façon, mais
 * bien plus loin, avec un message illisible pour l'appelant.
 */
const ring = z
  .array(position)
  .min(4, 'un anneau compte au moins quatre positions')
  .max(GEOFENCE_MAX_VERTICES, `au plus ${GEOFENCE_MAX_VERTICES} sommets`)
  .refine((positions) => {
    const first = positions[0];
    const last = positions.at(-1);

    return (
      first !== undefined && last !== undefined && first[0] === last[0] && first[1] === last[1]
    );
  }, 'anneau non fermé : la dernière position doit répéter la première');

/**
 * Polygone GeoJSON, avec ses trous éventuels.
 *
 * Le premier anneau est l'enveloppe, les suivants sont des trous (RFC 7946
 * §3.1.6). `MultiPolygon` n'est pas accepté : la colonne est un
 * `geography(Polygon, 4326)`, et une zone en plusieurs morceaux est deux zones —
 * ce qui est plus lisible pour un opérateur qu'une entrée unique dont une moitié
 * est à trois cents kilomètres de l'autre.
 */
export const polygonSchema = z
  .object({
    type: z.literal('Polygon'),
    coordinates: z.array(ring).min(1, 'un polygone a au moins une enveloppe'),
  })
  .strict();

export type PolygonGeometry = z.infer<typeof polygonSchema>;

/** Cercle dessiné dans l'interface, converti en polygone à l'enregistrement. */
export const circleSchema = z
  .object({
    type: z.literal('Circle'),
    center: position,
    radiusM: z.number().min(GEOFENCE_MIN_RADIUS_M).max(GEOFENCE_MAX_RADIUS_M),
  })
  .strict();

export type CircleShape = z.infer<typeof circleSchema>;

/** Forme acceptée en entrée : polygone ou cercle. */
export const geofenceShapeSchema = z.discriminatedUnion('type', [polygonSchema, circleSchema]);
export type GeofenceShape = z.infer<typeof geofenceShapeSchema>;

const name = z.string().trim().min(1).max(120);

export const createGeofenceSchema = z
  .object({
    name,
    kind: z.enum(GEOFENCE_KINDS),
    /**
     * Unité propriétaire.
     *
     * Omise, la zone est rattachée à l'unité de son auteur. Explicitement nulle,
     * elle vaut pour toute la flotte — ce que seul un acteur de portée totale
     * peut décider, la zone s'appliquant alors à des unités qu'il ne voit pas
     * forcément. Le serveur tranche, pas ce schéma.
     */
    unitId: z.uuid().nullable().optional(),
    shape: geofenceShapeSchema,
  })
  .strict();

export type CreateGeofenceInput = z.infer<typeof createGeofenceSchema>;

/**
 * Modification partielle.
 *
 * Au moins un champ, sinon la requête ne demande rien : une `PATCH` vide qui
 * répond 200 laisse croire à une modification enregistrée.
 */
export const updateGeofenceSchema = z
  .object({
    name: name.optional(),
    kind: z.enum(GEOFENCE_KINDS).optional(),
    isActive: z.boolean().optional(),
    shape: geofenceShapeSchema.optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, 'aucune modification demandée');

export type UpdateGeofenceInput = z.infer<typeof updateGeofenceSchema>;

export const geofencesQuerySchema = z
  .object({
    kind: z.enum(GEOFENCE_KINDS).optional(),
    /** Par défaut, les zones actives seulement : ce sont celles qui décident. */
    includeInactive: z.stringbool().default(false),
  })
  .strict();

export type GeofencesQuery = z.infer<typeof geofencesQuerySchema>;

/**
 * Une zone telle que l'API la rend.
 *
 * `shape` est toujours un polygone, même pour une zone dessinée en cercle : la
 * conversion est faite à l'écriture et n'est pas réversible. C'est assumé — le
 * cercle est un geste d'interface, le polygone est la donnée.
 */
export type GeofenceView = {
  readonly id: string;
  readonly name: string;
  readonly kind: GeofenceKind;
  readonly unitId: string | null;
  readonly isActive: boolean;
  readonly createdById: string;
  readonly createdAt: string;
  readonly shape: PolygonGeometry;
  /** Surface en mètres carrés, calculée par PostGIS. Repère d'échelle pour l'opérateur. */
  readonly areaM2: number;
};

/**
 * Schéma de lecture d'une zone.
 *
 * Même raison qu'ailleurs : la réponse traverse une frontière, et l'interface
 * dessine des polygones avec. Une coordonnée arrivée en chaîne de caractères
 * ferait un tracé absent de la carte sans un mot d'explication, et un `kind`
 * inconnu — poste plus ancien que le serveur — une zone sans couleur ni
 * libellé au milieu des autres.
 *
 * Le type reste écrit à la main et le schéma s'y conforme : c'est lui qui porte
 * les `readonly`, que `z.infer` ne sait pas produire.
 */
export const geofenceViewSchema: z.ZodType<GeofenceView> = z.object({
  id: z.uuid(),
  name: z.string().min(1),
  kind: z.enum(GEOFENCE_KINDS),
  unitId: z.uuid().nullable(),
  isActive: z.boolean(),
  createdById: z.uuid(),
  createdAt: z.iso.datetime(),
  shape: polygonSchema,
  areaM2: z.number().nonnegative(),
});

/** Réponse de `GET /geofences`. */
export type GeofencesResponse = { readonly geofences: readonly GeofenceView[] };

export const geofencesResponseSchema: z.ZodType<GeofencesResponse> = z.object({
  geofences: z.array(geofenceViewSchema),
});
