// Annotations partagées : frontières de `GET/POST/PATCH/DELETE /annotations`
// (PRD.md §2 F6, TASKS.md 7.12).
//
// Une annotation est **une parole posée sur la carte** : un marqueur, une ligne
// ou une surface, un libellé, un auteur, un horodatage. Elle ne décide de rien —
// contrairement à une zone de géorepérage, qui déclenche des alertes — et c'est
// ce qui justifie qu'elle soit plus libre : pas de conversion, pas de contrôle
// de validité par PostGIS au-delà de la grammaire, pas de type imposé.
//
// **Le genre et la géométrie ne peuvent pas diverger.** Une union discriminée
// sur `kind` les lie à la frontière : un `MARKER` porte un point, une `LINE` une
// ligne, une `AREA` un polygone. Deux champs indépendants auraient laissé passer
// « marqueur + polygone », que la base aurait accepté — la colonne est un
// `geography(Geometry)` — et que la carte aurait dessiné n'importe comment.

import { z } from 'zod';

import { GEOFENCE_MAX_VERTICES, polygonSchema, positionSchema } from './geofences';

/** Genres d'annotation (PRD.md §2 F6, `AnnotationKind` côté Prisma). */
export const ANNOTATION_KINDS = ['MARKER', 'LINE', 'AREA'] as const;
export type AnnotationKind = (typeof ANNOTATION_KINDS)[number];

/**
 * Longueur maximale d'un libellé.
 *
 * Une annotation n'est pas un message : elle est lue **sur la carte**, à côté du
 * trait qu'elle nomme. Au-delà de quelques mots, le texte couvre ce qu'il
 * désigne. La messagerie est là pour ce qui doit se dire en phrases.
 */
export const ANNOTATION_LABEL_MAX = 120;

/** Un point isolé : le marqueur. */
export const pointGeometrySchema = z
  .object({ type: z.literal('Point'), coordinates: positionSchema })
  .strict();

export type PointGeometry = z.infer<typeof pointGeometrySchema>;

/**
 * Une ligne : au moins deux points.
 *
 * Le plafond est celui des polygones dessinés à la main : c'est la même main et
 * la même souris, et une limite différente n'aurait d'autre effet que d'être
 * oubliée.
 */
export const lineGeometrySchema = z
  .object({
    type: z.literal('LineString'),
    coordinates: z
      .array(positionSchema)
      .min(2, 'une ligne relie au moins deux points')
      .max(GEOFENCE_MAX_VERTICES, `au plus ${GEOFENCE_MAX_VERTICES} points`),
  })
  .strict();

export type LineGeometry = z.infer<typeof lineGeometrySchema>;

/**
 * Une surface : le polygone des zones, réemployé tel quel.
 *
 * Mêmes règles d'anneau fermé et de nombre de sommets. En écrire une seconde
 * version aurait produit deux définitions de « polygone valide » dans le même
 * paquet, dont l'une aurait fini par diverger.
 */
export const areaGeometrySchema = polygonSchema;
export type AreaGeometry = z.infer<typeof areaGeometrySchema>;

export type AnnotationGeometry = PointGeometry | LineGeometry | AreaGeometry;

const label = z.string().trim().min(1).max(ANNOTATION_LABEL_MAX);

/**
 * Instant d'expiration.
 *
 * Facultatif : une annotation sans échéance reste jusqu'à ce que quelqu'un la
 * retire. C'est le bon défaut pour un point de rendez-vous, le mauvais pour un
 * axe de progression du jour — d'où la possibilité de la dater, qui évite à
 * l'image commune de se remplir de traits que plus personne ne reconnaît.
 */
const expiresAt = z.iso.datetime({ offset: true }).nullable().optional();

/** Un genre, sa géométrie, et rien d'autre. */
function annotationFor<K extends AnnotationKind, G extends z.ZodTypeAny>(kind: K, geometry: G) {
  return z.object({ kind: z.literal(kind), label, geometry, expiresAt }).strict();
}

export const createAnnotationSchema = z.discriminatedUnion('kind', [
  annotationFor('MARKER', pointGeometrySchema),
  annotationFor('LINE', lineGeometrySchema),
  annotationFor('AREA', areaGeometrySchema),
]);

export type CreateAnnotationInput = z.infer<typeof createAnnotationSchema>;

/**
 * Modification.
 *
 * Le **genre ne change pas** : en changer ferait d'une géométrie enregistrée
 * celle d'une autre forme. Ce qu'on veut alors, c'est une autre annotation. Le
 * tracé, lui, se corrige — sa forme est vérifiée par le routeur contre le genre
 * déjà enregistré, comme les paramètres d'une règle d'alerte le sont contre son
 * type.
 */
export const updateAnnotationSchema = z
  .object({
    label: label.optional(),
    geometry: z.union([pointGeometrySchema, lineGeometrySchema, areaGeometrySchema]).optional(),
    expiresAt,
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, 'aucune modification demandée');

export type UpdateAnnotationInput = z.infer<typeof updateAnnotationSchema>;

export const annotationsQuerySchema = z
  .object({
    kind: z.enum(ANNOTATION_KINDS).optional(),
    /**
     * Par défaut, les annotations encore valides.
     *
     * Une annotation expirée n'a pas disparu : elle a cessé d'être affichée.
     * Pouvoir la redemander sert au diagnostic — « pourquoi ce marqueur a-t-il
     * disparu » se répond, plutôt que de laisser croire à une suppression.
     */
    includeExpired: z.stringbool().default(false),
  })
  .strict();

export type AnnotationsQuery = z.infer<typeof annotationsQuerySchema>;

/**
 * Une annotation telle que l'API la rend.
 *
 * `authorName` accompagne `authorId` : PRD.md §2 F6 demande que l'auteur soit
 * visible, et un UUID ne se lit pas. Le nom est joint à la lecture plutôt que
 * recopié dans la table — un compte renommé doit se lire sous son nom actuel.
 */
export type AnnotationView = {
  readonly id: string;
  readonly kind: AnnotationKind;
  readonly label: string;
  readonly geometry: AnnotationGeometry;
  readonly unitId: string;
  readonly authorId: string;
  readonly authorName: string;
  readonly expiresAt: string | null;
  readonly createdAt: string;
};

export const annotationViewSchema: z.ZodType<AnnotationView> = z.object({
  id: z.uuid(),
  kind: z.enum(ANNOTATION_KINDS),
  label: z.string().min(1),
  geometry: z.union([pointGeometrySchema, lineGeometrySchema, areaGeometrySchema]),
  unitId: z.uuid(),
  authorId: z.uuid(),
  authorName: z.string(),
  expiresAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
});

export type AnnotationsResponse = { readonly annotations: readonly AnnotationView[] };

export const annotationsResponseSchema: z.ZodType<AnnotationsResponse> = z.object({
  annotations: z.array(annotationViewSchema),
});

/** Le genre auquel correspond une géométrie. Sert à vérifier une modification. */
export function kindOfGeometry(geometry: AnnotationGeometry): AnnotationKind {
  if (geometry.type === 'Point') return 'MARKER';

  return geometry.type === 'LineString' ? 'LINE' : 'AREA';
}
