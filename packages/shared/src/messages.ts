// Messagerie tactique : frontières de `POST /messages`, `GET /messages`,
// `PATCH /messages/:id/status` et `POST /ingest/messages` (TASKS.md 3.6,
// PRD.md §2 F4).
//
// « Messages courts et structurés, pas de chat libre par défaut. » Le code fait
// le message ; `LIBRE` est l'exception, plafonnée à 200 caractères. Cette
// contrainte n'est pas cosmétique : le lien radio se paie à l'octet
//, et un code tient sur un octet là où une phrase en tient
// quarante.
//
// Le cycle de vie `ENVOYE → RECU → LU → TRAITE` est **monotone**. Un accusé ne
// se reprend pas : une fois qu'un opérateur a lu un message, le rendre « non
// lu » effacerait une trace que la messagerie a justement pour rôle de produire.

import { z } from 'zod';

import { POSITION_MAX_AGE_MS, POSITION_MAX_SKEW_MS } from './positions';
import { SEVERITIES } from './severity';
import type { Severity } from './severity';

/** Codes du PRD.md §2 F4. `LIBRE` est le seul à porter du texte. */
export const MESSAGE_CODES = [
  'RENFORT',
  'MISSION_RECUE',
  'OBSERVATION',
  'CARBURANT',
  'PANNE',
  'MEDICAL',
  'RAS',
  'LIBRE',
] as const;
export type MessageCode = (typeof MESSAGE_CODES)[number];

export const MESSAGE_DIRECTIONS = ['VEHICULE_VERS_PC', 'PC_VERS_VEHICULE'] as const;
export type MessageDirection = (typeof MESSAGE_DIRECTIONS)[number];

/** États d'un message, dans l'ordre où ils se succèdent (PRD.md §2 F4). */
export const MESSAGE_STATUSES = ['ENVOYE', 'RECU', 'LU', 'TRAITE'] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];

/** Longueur maximale d'un message libre (PRD.md §2 F4). */
export const MESSAGE_BODY_MAX = 200;

/**
 * Priorité par code, telle que la fixe le tableau de PRD.md §2 F4.
 *
 * Portée par le code et non choisie par l'expéditeur : une demande de renfort
 * est urgente que l'équipage la coche ou non, et laisser régler la priorité
 * ferait d'elle une opinion. C'est aussi ce qui décide de l'alerte sonore au
 * poste (« les messages urgents déclenchent une alerte sonore + visuelle »).
 */
export const MESSAGE_PRIORITY: Record<MessageCode, Severity> = {
  RENFORT: 'URGENTE',
  MEDICAL: 'URGENTE',
  OBSERVATION: 'HAUTE',
  PANNE: 'HAUTE',
  MISSION_RECUE: 'NORMALE',
  CARBURANT: 'NORMALE',
  LIBRE: 'NORMALE',
  RAS: 'BASSE',
};

/**
 * Contenu d'un message : un code, et un corps si — et seulement si — le code
 * est `LIBRE`.
 *
 * Le « seulement si » est aussi important que le « si ». Un `RENFORT`
 * accompagné de texte serait un message à deux lectures : le code, que la
 * machine traite, et la phrase, que la machine ignore. L'équipage croirait avoir
 * transmis une précision que personne ne verrait passer.
 */
const codeField = z.enum(MESSAGE_CODES);
const bodyField = z.string().trim().max(MESSAGE_BODY_MAX).optional();

type Content = { code: MessageCode; body?: string | undefined };

const carriesRequiredBody = (message: Content): boolean =>
  message.code !== 'LIBRE' || (message.body ?? '').length > 0;

const carriesNoStrayBody = (message: Content): boolean =>
  message.code === 'LIBRE' || message.body === undefined;

const BODY_REQUIRED = { message: 'un message LIBRE doit porter un texte', path: ['body'] };
const BODY_FORBIDDEN = { message: 'seul un message LIBRE porte un texte', path: ['body'] };

/**
 * Destinataire d'un message du poste de commandement (PRD.md §2 F4 :
 * « individuel, par unité, ou diffusion générale »).
 *
 * Une union discriminée plutôt que trois champs optionnels : trois champs
 * laisseraient exprimer « ce véhicule **et** cette unité », combinaison qui n'a
 * pas de sens et qu'il faudrait rejeter par une règle supplémentaire.
 *
 * `all` diffuse à l'unité de l'expéditeur, donc à toute sa branche de
 * l'organigramme — c'est ce que « générale » veut dire pour celui qui l'émet. Un
 * commandant de groupement atteint ses compagnies, un chef de compagnie atteint
 * la sienne.
 */
export const messageTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('vehicle'), vehicleId: z.uuid() }).strict(),
  z.object({ kind: z.literal('unit'), unitId: z.uuid() }).strict(),
  z.object({ kind: z.literal('all') }).strict(),
]);

export type MessageTarget = z.infer<typeof messageTargetSchema>;

/** `POST /messages` — poste de commandement vers véhicule. */
export const createMessageSchema = z
  .object({ code: codeField, body: bodyField, target: messageTargetSchema })
  .strict()
  .refine(carriesRequiredBody, BODY_REQUIRED)
  .refine(carriesNoStrayBody, BODY_FORBIDDEN);

export type CreateMessageInput = z.infer<typeof createMessageSchema>;

/**
 * `POST /ingest/messages` — véhicule vers poste de commandement.
 *
 * Le terminal ne se nomme pas : c'est sa clé qui l'identifie, et le véhicule est
 * dérivé en base de l'affectation en vigueur (SECURITY.md §2). Il ne fournit
 * donc que ce qu'il sait : ce qu'il veut dire, quand, et où il se trouvait.
 *
 * La position est **obligatoire** (« un message porte toujours la position au
 * moment de l'envoi », PRD.md §2 F4) : sans elle, une demande de renfort
 * n'indique pas où envoyer le renfort.
 */
export function createIngestMessageSchema(options: { now: () => Date }) {
  return z
    .object({
      code: codeField,
      body: bodyField,
      /**
       * Mêmes bornes de fraîcheur que pour une trame de position : au plus 48 h
       * dans le passé, 5 min dans le futur. Un message accumulé hors ligne
       * pendant deux jours reste exploitable ; au-delà, il fausserait l'ordre du
       * fil. Et un horodatage en avance placerait le message en tête de fil
       * indéfiniment, où il masquerait tout ce qui arrive ensuite.
       */
      deviceTime: z.iso
        .datetime({ offset: true })
        .refine(
          (value) => options.now().getTime() - Date.parse(value) <= POSITION_MAX_AGE_MS,
          `message trop ancien : au-delà de ${POSITION_MAX_AGE_MS / 3_600_000} h`,
        )
        .refine(
          (value) => Date.parse(value) - options.now().getTime() <= POSITION_MAX_SKEW_MS,
          `horodatage dans le futur : au-delà de ${POSITION_MAX_SKEW_MS / 60_000} min`,
        ),
      lat: z.number().min(-90).max(90),
      lon: z.number().min(-180).max(180),
    })
    .strict()
    .refine(carriesRequiredBody, BODY_REQUIRED)
    .refine(carriesNoStrayBody, BODY_FORBIDDEN)
    .refine(
      (message) => !(message.lat === 0 && message.lon === 0),
      'position nulle : un récepteur sans fix renvoie 0,0',
    );
}

export type IngestMessageInput = z.infer<ReturnType<typeof createIngestMessageSchema>>;

/**
 * `PATCH /messages/:id/status`.
 *
 * Seul l'état est modifiable : un message n'est pas un brouillon. Corriger son
 * contenu après envoi réécrirait ce qui a été transmis — dans un journal
 * d'opérations, c'est exactement ce qu'il ne faut pas permettre.
 */
export const updateMessageStatusSchema = z.object({ status: z.enum(MESSAGE_STATUSES) }).strict();

export type UpdateMessageStatusInput = z.infer<typeof updateMessageStatusSchema>;

export const messagesQuerySchema = z
  .object({
    vehicleId: z.uuid().optional(),
    status: z.enum(MESSAGE_STATUSES).optional(),
    code: z.enum(MESSAGE_CODES).optional(),
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    /** Curseur : les messages strictement antérieurs à cet instant. */
    before: z.iso.datetime({ offset: true }).optional(),
  })
  .strict()
  .refine((query) => query.from === undefined || query.to === undefined || query.from <= query.to, {
    message: 'fenêtre temporelle inversée',
    path: ['from'],
  });

export type MessagesQuery = z.infer<typeof messagesQuerySchema>;

/**
 * Cette transition est-elle recevable ?
 *
 * Strictement croissante. Les sauts en avant sont permis — un opérateur peut
 * traiter un message sans l'avoir marqué « lu », et l'obliger à passer par tous
 * les états ferait produire des accusés qui ne correspondent à rien. Le retour
 * en arrière et la répétition sont refusés : le second serait sans effet mais
 * renverrait un succès, ce qui laisse croire à une action.
 */
export function canTransition(from: MessageStatus, to: MessageStatus): boolean {
  return MESSAGE_STATUSES.indexOf(to) > MESSAGE_STATUSES.indexOf(from);
}

/** Un message, tel que l'API le rend. */
export type MessageView = {
  readonly id: string;
  readonly code: MessageCode;
  readonly body: string | null;
  readonly direction: MessageDirection;
  readonly priority: Severity;
  readonly vehicleId: string | null;
  readonly senderUserId: string | null;
  readonly targetUnitId: string | null;
  readonly deviceTime: string;
  readonly serverTime: string;
  /** Position à l'envoi. Nulle pour un message du poste de commandement. */
  readonly position: { lat: number; lon: number } | null;
  readonly status: MessageStatus;
  readonly readAt: string | null;
  readonly handledAt: string | null;
};

/**
 * Schémas de lecture de la messagerie.
 *
 * Même raison qu'ailleurs : la réponse traverse une frontière, et la fiche
 * véhicule décide sur elle. Un `code` inconnu — poste plus ancien que le
 * serveur — doit se voir à l'arrivée plutôt que se traduire par une ligne au
 * libellé vide dans un fil d'opérations.
 */
export const messageViewSchema: z.ZodType<MessageView> = z.object({
  id: z.uuid(),
  code: z.enum(MESSAGE_CODES),
  body: z.string().nullable(),
  direction: z.enum(MESSAGE_DIRECTIONS),
  priority: z.enum(SEVERITIES),
  vehicleId: z.uuid().nullable(),
  senderUserId: z.uuid().nullable(),
  targetUnitId: z.uuid().nullable(),
  deviceTime: z.iso.datetime(),
  serverTime: z.iso.datetime(),
  position: z.object({ lat: z.number(), lon: z.number() }).nullable(),
  status: z.enum(MESSAGE_STATUSES),
  readAt: z.iso.datetime().nullable(),
  handledAt: z.iso.datetime().nullable(),
});

/**
 * Réponse de `GET /messages`.
 *
 * `nextCursor` est l'instant du dernier message rendu, ou `null` quand la page
 * est la dernière. Le fil descend dans le temps : la page suivante est
 * strictement plus ancienne.
 */
export type MessagesPage = {
  readonly messages: readonly MessageView[];
  readonly nextCursor: string | null;
};

export const messagesPageSchema: z.ZodType<MessagesPage> = z.object({
  messages: z.array(messageViewSchema),
  nextCursor: z.iso.datetime().nullable(),
});
