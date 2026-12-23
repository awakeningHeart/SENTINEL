// Test de charge du flux temps réel (TASKS.md 4.6).
//
//   pnpm loadtest -- --clients=20 --vehicles=200 --interval=10 --duration=60
//
// Déroulé : création d'une flotte synthétique et d'un compte de service,
// connexion des postes, injection des positions au rythme demandé, mesure des
// latences, rapport, nettoyage. Le nettoyage a lieu même en cas d'erreur ou
// d'interruption : deux cents véhicules fantômes fausseraient tous les
// instantanés de flotte suivants.
//
// Ce que l'outil mesure : trigger → `pg_notify` → API → regroupement 500 ms →
// Socket.IO → client. Ce qu'il ne mesure pas : l'ingestion HTTP, qui a son
// propre simulateur, et le rendu de la carte, qui n'existe pas encore.

import { disconnectDb } from '@sentinel/db';

import { CliError, HELP, parseArgs } from './cli';
import { connectClients, login } from './clients';
import { cleanup, provision, USERNAME } from './fleet';
import { inject } from './injector';
import { formatReport, summarize } from './stats';
import type { RunReport } from './stats';

/**
 * Délai laissé aux derniers lots après la fin de l'injection.
 *
 * Sans lui, les positions écrites dans la dernière demi-seconde seraient
 * comptées comme envoyées et jamais comme reçues : le taux de livraison
 * afficherait une perte qui n'en est pas une.
 */
const DRAIN_MS = 2_000;

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));

  if (options.help) {
    console.warn(HELP);
    return;
  }

  console.warn(`Préparation : ${options.vehicles} véhicules synthétiques, compte « ${USERNAME} »…`);

  const fleet = await provision(options.vehicles);
  let interrupted = false;

  // Ctrl+C pendant la course doit passer par le nettoyage, pas court-circuiter
  // le `finally`.
  const onSignal = (): void => {
    interrupted = true;
  };
  process.once('SIGINT', onSignal);

  try {
    const token = await login(options.api, USERNAME, fleet.password);
    const pool = await connectClients(options.api, token, options.clients);

    console.warn(`${options.clients} postes connectés. Injection pendant ${options.duration} s…`);

    const failures: Error[] = [];

    const { framesSent } = await inject({
      deviceIds: fleet.deviceIds,
      intervalMs: options.interval * 1_000,
      durationMs: options.duration * 1_000,
      onError: (error) => failures.push(error),
    });

    await new Promise((resolve) => setTimeout(resolve, DRAIN_MS));
    pool.close();

    const report: RunReport = {
      clients: options.clients,
      vehicles: options.vehicles,
      intervalSeconds: options.interval,
      durationSeconds: options.duration,
      framesSent,
      framesReceived: pool.measurements.positions,
      batchesReceived: pool.measurements.batches,
      latency: summarize(pool.measurements.latencies),
    };

    console.warn(`\n${formatReport(report)}\n`);

    if (failures.length > 0) {
      console.error(`${failures.length} écritures ont échoué — ${failures[0]?.message}`);
    }
    if (interrupted) {
      console.error('Course interrompue : les chiffres portent sur une durée écourtée.');
    }
  } finally {
    if (options.keep) {
      console.warn(`Flotte conservée (--keep) : « pnpm loadtest -- --duration=5 » la réutilise.`);
    } else {
      await cleanup();
      console.warn('Flotte synthétique et compte de service retirés.');
    }

    await disconnectDb();
  }
}

try {
  await main();
} catch (error) {
  if (error instanceof CliError) {
    console.error(`${error.message}\n\n${HELP}`);
    process.exit(2);
  }

  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
