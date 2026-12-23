// Simulateur de flotte — CLI.
//
// Ce fichier ne fait que brancher le temps réel, le réseau et l'affichage sur
// le moteur de `simulation.ts`. Toute la logique se teste sans lui.

import { CliError, HELP, parseArgs } from './cli';
import { loadDevices, MissingDevicesError } from './devices';
import { env } from './env';
import { getScenario } from './scenarios';
import { createSimulation } from './simulation';
import { createTransport } from './transport';
import type { Vehicle } from './vehicle';

/** Pas de simulation. Assez fin pour que les trames sortent à l'heure dite. */
const TICK_MS = 1_000;

/** Rythme du compte rendu affiché pendant la course. */
const REPORT_EVERY_MS = 30_000;

type Stats = {
  sent: number;
  stored: number;
  duplicates: number;
  rejected: number;
  throttled: number;
  refused: number;
  unreachable: number;
};

const stats: Stats = {
  sent: 0,
  stored: 0,
  duplicates: 0,
  rejected: 0,
  throttled: 0,
  refused: 0,
  unreachable: 0,
};

function formatDuration(ms: number): string {
  const seconds = Math.floor(ms / 1_000);
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

function report(elapsedMs: number, vehicles: Vehicle[]): void {
  const pending = vehicles.reduce((total, vehicle) => total + vehicle.outbox.length, 0);
  const silent = vehicles.filter((vehicle) => !vehicle.online).length;

  console.warn(
    `[sim ${formatDuration(elapsedMs)}] envoyées ${stats.sent} · écrites ${stats.stored} · ` +
      `doublons ${stats.duplicates} · rejetées ${stats.rejected} · en attente ${pending}` +
      (silent > 0 ? ` · hors ligne ${silent}` : '') +
      (stats.throttled > 0 ? ` · débit ${stats.throttled}` : '') +
      (stats.unreachable > 0 ? ` · injoignable ${stats.unreachable}` : ''),
  );
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));

  if (options.help) {
    console.warn(HELP);
    return;
  }

  const available = loadDevices();
  if (options.vehicles > available.length) {
    throw new CliError(
      `${options.vehicles} véhicules demandés, ${available.length} terminaux disponibles.\n` +
        'Réduire --vehicles, ou étoffer la flotte du seed.',
    );
  }

  const scenario = getScenario(options.scenario);
  const baseUrl = options.url ?? `http://localhost:${String(env.INGEST_PORT)}`;
  const transport = createTransport(baseUrl);
  const startedAt = new Date();

  const simulation = createSimulation({
    devices: available.slice(0, options.vehicles),
    scenario,
    center: options.center,
    intervalMinMs: options['interval-min'] * 1_000,
    intervalMaxMs: options['interval-max'] * 1_000,
    noiseM: options.noise,
    seed: options.seed,
    startedAt,
  });

  console.warn(
    `Simulateur SENTINEL — ${String(options.vehicles)} véhicules, scénario « ${scenario.name} »\n` +
      `  ingestion   ${baseUrl}\n` +
      `  intervalle  ${String(options['interval-min'])}–${String(options['interval-max'])} s, bruit ±${String(options.noise)} m\n` +
      `  graine      ${String(options.seed)} (rejouable avec --seed=${String(options.seed)})\n` +
      `  attendu     ${scenario.expectation}\n`,
  );

  /** Terminaux temporairement muselés par le débit, avec leur heure de reprise. */
  const backoff = new Map<string, number>();

  let elapsed = 0;
  let lastReport = 0;
  let stopping = false;

  process.on('SIGINT', () => {
    stopping = true;
  });

  const durationMs = options.duration * 1_000;

  while (!stopping && (durationMs === 0 || elapsed < durationMs)) {
    const startedTick = Date.now();
    simulation.step(elapsed, TICK_MS);

    for (const vehicle of simulation.ready()) {
      const resumeAt = backoff.get(vehicle.callSign);
      if (resumeAt !== undefined && elapsed < resumeAt) continue;

      // Le lot part en entier : c'est la remontée différée du terminal, et
      // c'est ce que l'ingestion doit savoir absorber.
      const batch = vehicle.outbox.slice();
      const result = await transport(vehicle.deviceKey, batch);

      if (result.status === 'accepted') {
        // Retirées seulement maintenant : un envoi non confirmé reste dû.
        vehicle.outbox.splice(0, batch.length);
        backoff.delete(vehicle.callSign);

        stats.sent += batch.length;
        stats.stored += result.outcome.stored;
        stats.duplicates += result.outcome.duplicates;
        stats.rejected += result.outcome.rejected;
        continue;
      }

      if (result.status === 'throttled') {
        stats.throttled += 1;
        backoff.set(vehicle.callSign, elapsed + result.retryAfterMs);
        continue;
      }

      if (result.status === 'refused') {
        // 401, 413 : rejouer ne changerait rien. On abandonne le lot, en le
        // disant — un terminal réel finit lui aussi par vider sa mémoire.
        stats.refused += 1;
        vehicle.outbox.splice(0, batch.length);
        console.error(
          `[sim] ${vehicle.callSign} : lot de ${String(batch.length)} refusé ` +
            `(HTTP ${String(result.httpStatus)}), abandonné`,
        );
        continue;
      }

      // Liaison coupée : le lot reste en file, exactement comme dans un vrai
      // terminal. Il repartira — et l'ingestion le dédoublonnera peut-être.
      stats.unreachable += 1;
    }

    if (elapsed - lastReport >= REPORT_EVERY_MS) {
      report(elapsed, simulation.vehicles);
      lastReport = elapsed;
    }

    elapsed += TICK_MS;

    // Le temps simulé suit le temps réel : on ne dort que ce qui reste du pas.
    const spent = Date.now() - startedTick;
    if (spent < TICK_MS) await new Promise((resolve) => setTimeout(resolve, TICK_MS - spent));
  }

  report(elapsed, simulation.vehicles);
  console.warn(
    `\nCourse terminée après ${formatDuration(elapsed)}.\n` +
      `  attendu : ${scenario.expectation}\n` +
      `  rejouer : pnpm sim -- --scenario=${scenario.name} --seed=${String(options.seed)}\n`,
  );
}

try {
  await main();
} catch (error) {
  if (error instanceof CliError || error instanceof MissingDevicesError) {
    console.error(`\n${error.message}\n`);
    process.exit(2);
  }

  throw error;
}
