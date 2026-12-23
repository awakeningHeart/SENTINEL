// Statistiques de latence (TASKS.md 4.6).
//
// La moyenne ne dit rien d'un flux temps réel : une diffusion qui tient 40 ms
// neuf fois sur dix et trois secondes la dixième a une bonne moyenne et une
// carte inutilisable. Ce sont les quantiles hauts qui décrivent ce que voit un
// opérateur, et le taux de livraison qui dit si l'information est arrivée.
//
// Le rang le plus proche, pas d'interpolation : sur quelques milliers
// d'échantillons la différence est nulle, et une valeur interpolée n'a pas été
// mesurée — elle se retrouverait dans un rapport comme si elle l'avait été.

export type LatencySummary = {
  count: number;
  min: number;
  mean: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
};

/**
 * Quantile d'un échantillon **déjà trié**, par rang le plus proche.
 *
 * Le tri est exigé de l'appelant plutôt que refait ici : `summarize` trie une
 * fois pour les cinq quantiles qu'il calcule.
 */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return Number.NaN;

  const rank = Math.ceil((p / 100) * sorted.length);
  const index = Math.min(sorted.length - 1, Math.max(0, rank - 1));

  return sorted[index] as number;
}

export function summarize(samples: readonly number[]): LatencySummary | null {
  if (samples.length === 0) return null;

  const sorted = [...samples].sort((left, right) => left - right);
  const total = sorted.reduce((sum, value) => sum + value, 0);

  return {
    count: sorted.length,
    min: sorted[0] as number,
    mean: total / sorted.length,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: sorted[sorted.length - 1] as number,
  };
}

export type RunReport = {
  clients: number;
  vehicles: number;
  intervalSeconds: number;
  durationSeconds: number;
  /** Positions écrites en base pendant la course. */
  framesSent: number;
  /** Positions reçues, toutes connexions confondues. */
  framesReceived: number;
  /** Lots reçus : mesure l'effet du regroupement. */
  batchesReceived: number;
  latency: LatencySummary | null;
};

/** Ce que chaque client aurait dû recevoir si rien ne s'était perdu. */
export function expectedReceptions(report: RunReport): number {
  return report.framesSent * report.clients;
}

const ms = (value: number): string => `${Math.round(value)} ms`;

export function formatReport(report: RunReport): string {
  const expected = expectedReceptions(report);
  const delivery = expected === 0 ? 0 : (report.framesReceived / expected) * 100;

  // Cadence visée : chaque véhicule émet une fois par intervalle.
  const targetRate = report.vehicles / report.intervalSeconds;
  const actualRate = report.durationSeconds === 0 ? 0 : report.framesSent / report.durationSeconds;

  const lines = [
    `Charge : ${report.clients} clients, ${report.vehicles} véhicules, ` +
      `1 trame / ${report.intervalSeconds} s, ${report.durationSeconds} s de mesure`,
    // La cadence atteinte est affichée à côté de la cible : une mesure de
    // latence obtenue sous une charge deux fois moindre ne vaudrait rien, et
    // rien d'autre dans le rapport ne le dirait.
    `Trames écrites      : ${report.framesSent} ` +
      `(${actualRate.toFixed(1)} / s, cible ${targetRate.toFixed(1)} / s)`,
    `Réceptions          : ${report.framesReceived} / ${expected} attendues ` +
      `(${delivery.toFixed(1)} %)`,
    // Le rapport lots/réceptions est la mesure directe du regroupement de 500 ms :
    // c'est le nombre de messages WebSocket épargnés à chaque poste.
    `Lots reçus          : ${report.batchesReceived}` +
      (report.batchesReceived > 0
        ? ` (${(report.framesReceived / report.batchesReceived).toFixed(1)} positions par lot)`
        : ''),
  ];

  if (report.latency === null) {
    lines.push('Latence             : aucune mesure — rien n’est arrivé');
    return lines.join('\n');
  }

  const { latency } = report;

  lines.push(
    `Latence médiane     : ${ms(latency.p50)}`,
    `Latence p95 / p99   : ${ms(latency.p95)} / ${ms(latency.p99)}`,
    `Latence min / max   : ${ms(latency.min)} / ${ms(latency.max)}`,
    '',
    // Rappelé dans le rapport : sans cette phrase, une médiane de 300 ms
    // passerait pour un problème de réseau alors que c'est le regroupement.
    'La diffusion est groupée toutes les 500 ms (ARCHITECTURE.md §7) : une trame',
    'attend en moyenne 250 ms avant de partir. Le critère de la phase 4 porte sur',
    'les 2 s perçues par l’opérateur, pas sur la latence brute du transport.',
  );

  return lines.join('\n');
}
