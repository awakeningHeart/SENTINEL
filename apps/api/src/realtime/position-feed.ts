// Regroupement et diffusion des positions (TASKS.md 4.3, ARCHITECTURE.md §7).
//
// « Agréger les positions sur 500 ms et envoyer un lot, plutôt qu'un message
// WebSocket par trame. » Trois décisions découlent de cette phrase, et aucune
// n'est un détail :
//
//   1. **Une entrée par véhicule dans un lot.** Deux positions du même véhicule
//      dans la même période ne se cumulent pas : la seconde remplace la
//      première. Un marqueur ne peut occuper qu'un endroit, et envoyer la
//      position dépassée avec la suivante ferait clignoter la carte. La trace
//      complète, elle, se lit par `GET /positions`.
//   2. **Aucun recul.** Une trame en retard — lot différé, réseau qui rattrape
//      son retard — porte un `deviceTime` antérieur à ce qui a déjà été diffusé
//      pour ce véhicule. La diffuser ramènerait le marqueur en arrière. Elle est
//      donc écartée : elle n'est pas perdue pour autant, elle est en base et
//      apparaîtra dans la trace.
//   3. **Groupement par unité.** La diffusion vise `unit:<id>` et `global` ; un
//      client ne reçoit que les véhicules de sa portée, sans qu'aucun filtrage
//      n'ait lieu à la réception (SECURITY.md §3).
//
// Un lot vide n'est jamais émis : une flotte immobile ne doit pas réveiller
// vingt postes deux fois par seconde.

import { POSITION_BATCH_INTERVAL_MS } from '@sentinel/shared';
import type { PositionBatch, PositionUpdate } from '@sentinel/shared';

import type { VehicleDirectory } from './directory';
import { roomsForUnit } from './rooms';

export type PositionFeed = {
  /** Prend une position en compte pour le prochain lot. */
  accept(position: PositionUpdate): void;
  /** Émet immédiatement ce qui est en attente. Appelée par la minuterie. */
  flush(): Promise<void>;
  start(): void;
  stop(): void;
};

export type FeedOptions = {
  directory: VehicleDirectory;
  /**
   * Émission proprement dite. Injectée plutôt que le serveur Socket.IO
   * lui-même : le regroupement se teste alors sans ouvrir de port, et ce qui
   * est vérifié est bien ce qui part — les rooms visées et le contenu du lot.
   */
  emit: (rooms: string[], batch: PositionBatch) => void;
  /** Signalement des pannes de diffusion. Journalisé par l'appelant. */
  onError?: (error: Error) => void;
  intervalMs?: number;
  now?: () => Date;
};

export function createPositionFeed(options: FeedOptions): PositionFeed {
  const intervalMs = options.intervalMs ?? POSITION_BATCH_INTERVAL_MS;
  const now = options.now ?? ((): Date => new Date());

  /** Positions en attente, la plus récente par véhicule. */
  const pending = new Map<string, PositionUpdate>();

  /**
   * Dernier `deviceTime` diffusé par véhicule, en millisecondes.
   *
   * Borné par la taille de la flotte, pas par le volume de trames : une entrée
   * par véhicule, remplacée à chaque diffusion. Sur 200 véhicules, quelques
   * kilo-octets.
   */
  const emitted = new Map<string, number>();

  let timer: NodeJS.Timeout | null = null;

  /**
   * File d'attente des diffusions.
   *
   * La résolution des unités est asynchrone : sans mise en file, une base lente
   * laisserait deux lots se chevaucher, et le second pourrait partir avant le
   * premier — des positions dans le désordre, précisément ce que l'écart de
   * fraîcheur sert à éviter.
   */
  let queue: Promise<void> = Promise.resolve();

  function isNewer(position: PositionUpdate): boolean {
    const at = Date.parse(position.deviceTime);
    if (Number.isNaN(at)) return false;

    const previousPending = pending.get(position.vehicleId);
    if (previousPending && Date.parse(previousPending.deviceTime) >= at) return false;

    const previousEmitted = emitted.get(position.vehicleId);
    return previousEmitted === undefined || at > previousEmitted;
  }

  async function drain(): Promise<void> {
    if (pending.size === 0) return;

    // Vidée avant tout appel asynchrone : les positions qui arrivent pendant la
    // résolution des unités appartiennent au lot suivant, et non à celui-ci —
    // sans quoi elles seraient diffusées deux fois.
    const batchPositions = [...pending.values()];
    pending.clear();

    const units = await options.directory.unitOf(batchPositions.map((p) => p.vehicleId));

    const byUnit = new Map<string, PositionUpdate[]>();

    for (const position of batchPositions) {
      const unitId = units.get(position.vehicleId);

      // Véhicule inconnu de la base : rien à faire d'une position qu'on ne sait
      // pas à qui adresser. La diffuser à `global` la montrerait à des postes
      // qui n'y ont peut-être pas droit — le silence est le seul choix sûr.
      if (unitId === undefined) continue;

      const group = byUnit.get(unitId);
      if (group) group.push(position);
      else byUnit.set(unitId, [position]);

      emitted.set(position.vehicleId, Date.parse(position.deviceTime));
    }

    const at = now().toISOString();

    for (const [unitId, positions] of byUnit) {
      options.emit(roomsForUnit(unitId), { at, positions });
    }
  }

  function flush(): Promise<void> {
    queue = queue.then(drain).catch((error: unknown) => {
      // Une panne de diffusion ne doit pas rompre la file : le lot suivant
      // repartira d'une carte à jour, puisque `pending` a déjà été vidé.
      options.onError?.(error instanceof Error ? error : new Error(String(error)));
    });

    return queue;
  }

  return {
    accept(position: PositionUpdate): void {
      if (!isNewer(position)) return;
      pending.set(position.vehicleId, position);
    },

    flush,

    start(): void {
      if (timer !== null) return;
      timer = setInterval(() => void flush(), intervalMs);
    },

    stop(): void {
      if (timer === null) return;
      clearInterval(timer);
      timer = null;
    },
  };
}
