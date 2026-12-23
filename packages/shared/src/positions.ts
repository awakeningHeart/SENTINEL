// Trame de position : la frontière d'entrée du système (PRD.md §2 F1).
//
// Un seul schéma, exporté d'ici. L'ingestion s'en sert pour
// accepter ou rejeter, le simulateur pour ne produire que des trames valides,
// et le futur adaptateur binaire pour vérifier ce qu'il décode. Trois copies
// dériveraient, et c'est la plus permissive qui ferait loi.
//
// Les règles de plausibilité viennent du PRD, pas d'une intuition :
// coordonnées dans leurs bornes, `deviceTime` pas plus de 48 h dans le passé
// ni plus de 5 minutes dans le futur, vitesse sous 300 km/h.

import { z } from 'zod';

/** Une trame plus ancienne est refusée : le rattrapage a ses limites. */
export const POSITION_MAX_AGE_MS = 48 * 60 * 60 * 1_000;

/**
 * Tolérance sur les horloges en avance. Un terminal dont la pendule dérive de
 * quelques minutes reste exploitable ; au-delà, l'horodatage ne fait plus foi
 * et fausserait l'ordre de l'historique comme le moteur d'alertes.
 */
export const POSITION_MAX_SKEW_MS = 5 * 60 * 1_000;

/** Au-dessus, ce n'est plus un véhicule terrestre mais une erreur de mesure. */
export const POSITION_MAX_SPEED_KMH = 300;

/**
 * Construit le schéma d'une trame pour un instant donné.
 *
 * L'instant est un paramètre parce que la fraîcheur d'une trame se juge par
 * rapport à maintenant : figer `Date.now()` à l'import rendrait la fenêtre
 * inexacte dès la première heure de service, et intestable par ailleurs.
 */
export function createPositionFrameSchema(options: { now: () => Date }) {
  return z
    .object({
      /**
       * Identifiant dont le terminal se réclame. Facultatif, et jamais utilisé
       * pour désigner la ligne à écrire : c'est la clé authentifiée qui fait
       * foi. Il ne sert qu'à détecter une incohérence de configuration.
       */
      deviceId: z.uuid().optional(),

      deviceTime: z.iso
        .datetime({ offset: true })
        .transform((value) => new Date(value))
        .refine(
          (date) => {
            const age = options.now().getTime() - date.getTime();
            return age <= POSITION_MAX_AGE_MS;
          },
          `trame trop ancienne : au-delà de ${POSITION_MAX_AGE_MS / 3_600_000} h`,
        )
        .refine(
          (date) => {
            const ahead = date.getTime() - options.now().getTime();
            return ahead <= POSITION_MAX_SKEW_MS;
          },
          `horodatage dans le futur : au-delà de ${POSITION_MAX_SKEW_MS / 60_000} min`,
        ),

      lat: z.number().min(-90).max(90),
      lon: z.number().min(-180).max(180),

      speedKmh: z.number().min(0).max(POSITION_MAX_SPEED_KMH).nullish(),
      headingDeg: z.number().int().min(0).max(359).nullish(),
      hdop: z.number().min(0).nullish(),
      batteryPct: z.number().int().min(0).max(100).nullish(),
      ignition: z.boolean().nullish(),
      seq: z.number().int().min(0).nullish(),
    })
    .strict()
    .refine(
      (frame) => !(frame.lat === 0 && frame.lon === 0),
      'position nulle : un récepteur sans fix renvoie 0,0',
    );
}

/**
 * Trame validée, telle que la manipule l'ingestion.
 *
 * Déduite du schéma plutôt que réécrite à la main : une règle ajoutée là-haut
 * ne peut pas laisser ce type en arrière.
 */
export type PositionFrame = z.infer<ReturnType<typeof createPositionFrameSchema>>;
