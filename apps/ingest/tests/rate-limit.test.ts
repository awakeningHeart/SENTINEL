import { describe, expect, it } from 'vitest';

import { createRateLimiter } from '../src/devices/rate-limit';

function clock(start = 0): { now: () => number; advance: (ms: number) => void } {
  let current = start;
  return { now: () => current, advance: (ms) => (current += ms) };
}

function build(ratePerMinute = 60, burst = 600) {
  const time = clock();
  return { limiter: createRateLimiter({ ratePerMinute, burst, now: time.now }), time };
}

describe('débit soutenu', () => {
  it('compte les positions, pas les requêtes', () => {
    const { limiter } = build(60, 100);

    expect(limiter.consume('d1', 30)).toMatchObject({ allowed: true, remaining: 70 });
    expect(limiter.consume('d1', 70)).toMatchObject({ allowed: true, remaining: 0 });
    expect(limiter.consume('d1', 1)).toMatchObject({ allowed: false, reason: 'RATE' });
  });

  it('se recharge avec le temps', () => {
    const { limiter, time } = build(60, 100);

    limiter.consume('d1', 100);
    expect(limiter.consume('d1', 1)).toMatchObject({ allowed: false });

    // 60 par minute : une seconde rend un jeton.
    time.advance(1_000);
    expect(limiter.consume('d1', 1)).toMatchObject({ allowed: true });
  });

  it('ne dépasse jamais sa réserve, même après une longue inactivité', () => {
    const { limiter, time } = build(60, 100);

    limiter.consume('d1', 100);
    time.advance(24 * 60 * 60 * 1_000);

    expect(limiter.consume('d1', 100)).toMatchObject({ allowed: true, remaining: 0 });
    expect(limiter.consume('d1', 1)).toMatchObject({ allowed: false });
  });

  it('compte chaque terminal séparément', () => {
    const { limiter } = build(60, 60);

    limiter.consume('d1', 60);

    expect(limiter.consume('d1', 1)).toMatchObject({ allowed: false });
    expect(limiter.consume('d2', 60)).toMatchObject({ allowed: true });
  });
});

describe('rafale différée', () => {
  /**
   * Le scénario `rafale-differee` : une demi-heure de points
   * accumulés hors ligne, renvoyés d'un coup. C'est exactement ce que le
   * plafond de 60 positions par minute rejetterait sans réserve.
   */
  it('absorbe une remontée de 180 points, puis revient au régime nominal', () => {
    const { limiter, time } = build(60, 600);

    expect(limiter.consume('d1', 180)).toMatchObject({ allowed: true, remaining: 420 });

    time.advance(60_000);
    expect(limiter.consume('d1', 60)).toMatchObject({ allowed: true });
  });

  it('finit par refuser un terminal qui dépasse durablement son débit', () => {
    const { limiter, time } = build(60, 600);
    let refused = 0;

    // Deux fois le débit autorisé, pendant vingt minutes.
    for (let minute = 0; minute < 20; minute += 1) {
      if (!limiter.consume('d1', 120).allowed) refused += 1;
      time.advance(60_000);
    }

    expect(refused).toBeGreaterThan(0);
  });

  /**
   * Un lot plus gros que la réserve ne passera jamais, quelle que soit
   * l'attente : le dire franchement vaut mieux qu'un `Retry-After` mensonger.
   */
  it('distingue le lot hors gabarit du simple dépassement', () => {
    const { limiter } = build(60, 600);

    expect(limiter.consume('d1', 601)).toEqual({
      allowed: false,
      reason: 'BATCH_TOO_LARGE',
      capacity: 600,
    });
  });
});

describe('délai de reprise annoncé', () => {
  it('indique une attente suffisante pour que la demande passe', () => {
    const { limiter, time } = build(60, 100);

    limiter.consume('d1', 100);
    const decision = limiter.consume('d1', 30);

    expect(decision.allowed).toBe(false);
    if (decision.allowed || decision.reason !== 'RATE') throw new Error('refus de débit attendu');

    // Attendre le délai annoncé doit suffire — c'est la promesse faite au client.
    time.advance(decision.retryAfterSeconds * 1_000);
    expect(limiter.consume('d1', 30)).toMatchObject({ allowed: true });
  });

  it('annonce toujours au moins une seconde', () => {
    const { limiter } = build(60, 100);

    limiter.consume('d1', 100);
    const decision = limiter.consume('d1', 1);

    if (decision.allowed || decision.reason !== 'RATE') throw new Error('refus de débit attendu');
    expect(decision.retryAfterSeconds).toBeGreaterThanOrEqual(1);
  });

  /** Un refus ne consomme rien : un terminal en boucle doit pouvoir se rétablir. */
  it('ne consomme aucun jeton lors d’un refus', () => {
    const { limiter, time } = build(60, 100);

    limiter.consume('d1', 100);
    for (let i = 0; i < 50; i += 1) limiter.consume('d1', 10);

    time.advance(10_000);
    expect(limiter.consume('d1', 10)).toMatchObject({ allowed: true });
  });
});
