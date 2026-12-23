// Statistiques de latence.
//
// Un rapport de charge sert à décider ; un quantile faux ferait décider de
// travers, et rien dans le reste de l'outil ne le signalerait — les chiffres
// paraissent toujours plausibles.

import { describe, expect, it } from 'vitest';

import { expectedReceptions, formatReport, percentile, summarize } from '../src/stats';
import type { RunReport } from '../src/stats';

describe('quantiles', () => {
  const sorted = Array.from({ length: 100 }, (_, index) => index + 1);

  it('rend la valeur au rang le plus proche', () => {
    expect(percentile(sorted, 50)).toBe(50);
    expect(percentile(sorted, 95)).toBe(95);
    expect(percentile(sorted, 99)).toBe(99);
    expect(percentile(sorted, 100)).toBe(100);
  });

  it('ne sort jamais de l’échantillon', () => {
    expect(percentile([7], 50)).toBe(7);
    expect(percentile([7], 99)).toBe(7);
    expect(percentile([1, 2], 1)).toBe(1);
  });

  it('rend NaN sur un échantillon vide, plutôt qu’un zéro trompeur', () => {
    expect(percentile([], 50)).toBeNaN();
  });
});

describe('résumé', () => {
  it('trie avant de résumer', () => {
    const summary = summarize([300, 100, 200]);

    expect(summary).toMatchObject({ count: 3, min: 100, max: 300, p50: 200, mean: 200 });
  });

  it('rend null quand rien n’a été mesuré', () => {
    expect(summarize([])).toBeNull();
  });
});

describe('rapport', () => {
  const report: RunReport = {
    clients: 20,
    vehicles: 200,
    intervalSeconds: 10,
    durationSeconds: 60,
    framesSent: 1_200,
    framesReceived: 24_000,
    batchesReceived: 2_400,
    latency: summarize([100, 200, 300]),
  };

  it('attend une réception par client et par trame', () => {
    expect(expectedReceptions(report)).toBe(24_000);
  });

  it('affiche le taux de livraison et les quantiles', () => {
    const text = formatReport(report);

    expect(text).toContain('24000 / 24000 attendues (100.0 %)');
    expect(text).toContain('Latence médiane     : 200 ms');
  });

  /**
   * Une latence mesurée sous une charge deux fois moindre que la charge visée
   * ne prouverait rien. La cadence atteinte figure donc à côté de la cible.
   */
  it('compare la cadence atteinte à la cadence visée', () => {
    const text = formatReport(report);

    expect(text).toContain('1200 (20.0 / s, cible 20.0 / s)');
  });

  it('dit franchement qu’il n’a rien reçu', () => {
    const text = formatReport({ ...report, framesReceived: 0, batchesReceived: 0, latency: null });

    expect(text).toContain('aucune mesure');
    expect(text).toContain('(0.0 %)');
  });
});
