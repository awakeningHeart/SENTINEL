import { annotationViewSchema, annotationsResponseSchema } from '@sentinel/shared';
import type {
  AnnotationView,
  CreateAnnotationInput,
  UpdateAnnotationInput,
} from '@sentinel/shared';

import type { ApiClient } from './client';

/**
 * Cadence de relève des annotations (TASKS.md 7.12).
 *
 * PRD.md §2 F6 veut que « tous les postes connectés voient le même état, sans
 * action de rafraîchissement ». Le contrat temps réel ne porte pourtant aucun
 * événement d'annotation — la note de la phase 4 le dit : `annotation:*` n'est
 * pas déclaré parce que rien ne l'émet. La relève automatique répond à
 * l'exigence avec quelques secondes de latence, et sans toucher au contrat.
 *
 * Vingt secondes, comme la messagerie, et pour la même raison : c'est borné à un
 * écran ouvert et à deux requêtes. Une annotation posée par un collègue apparaît
 * donc au plus tard vingt secondes après ; le jour où `annotation:new` existera,
 * cette constante disparaîtra avec lui.
 */
export const ANNOTATIONS_REFRESH_MS = 20_000;

export const annotationKeys = {
  all: ['annotations'] as const,
  list: () => [...annotationKeys.all, 'liste'] as const,
};

/**
 * Les annotations visibles, **échues exclues**.
 *
 * Le serveur écarte par défaut celles dont l'échéance est passée : c'est son
 * horloge qui tranche, et non celle du poste — sans quoi deux opérateurs
 * verraient deux images communes différentes selon le réglage de leur machine.
 */
export function fetchAnnotations(
  client: ApiClient,
  signal?: AbortSignal,
): Promise<readonly AnnotationView[]> {
  return client
    .request('/annotations', {
      schema: annotationsResponseSchema,
      ...(signal ? { signal } : {}),
    })
    .then((response) => response.annotations);
}

/**
 * Pose une annotation.
 *
 * Ni unité ni auteur dans la charge utile : le serveur les inscrit d'après le
 * jeton. Annoter la carte d'une unité voisine n'est pas un paramètre oublié,
 * c'est une décision de conception qui n'a pas été prise.
 */
export function createAnnotation(
  client: ApiClient,
  input: CreateAnnotationInput,
): Promise<AnnotationView> {
  return client.request('/annotations', {
    method: 'POST',
    body: input,
    schema: annotationViewSchema,
  });
}

/** Corrige une annotation. Le serveur ne l'accepte que de son auteur. */
export function updateAnnotation(
  client: ApiClient,
  id: string,
  input: UpdateAnnotationInput,
): Promise<AnnotationView> {
  return client.request(`/annotations/${id}`, {
    method: 'PATCH',
    body: input,
    schema: annotationViewSchema,
  });
}

/** Retire une annotation de l'image commune. Ouvert à la portée, pas au seul auteur. */
export async function deleteAnnotation(client: ApiClient, id: string): Promise<void> {
  await client.request(`/annotations/${id}`, { method: 'DELETE' });
}
