// Le moteur d'alertes, sans base (TASKS.md 5.5, 5.6).
//
// Ce que les tests de règles ne peuvent pas voir : la précédence des
// configurations, l'anti-rebond, et le fait qu'une alerte n'est diffusée que
// lorsqu'elle est réellement ouverte. Une règle correcte branchée sur un moteur
// qui la rappelle en boucle produirait une console inutilisable, et tous ses
// tests unitaires resteraient verts.

import { describe, expect, it, vi } from 'vitest';
import type { AlertDecision, VehicleState, VehicleTrack } from '@sentinel/shared';

import { createAlertEngine, selectRule } from '../src/modules/alerts/engine';
import type { EvaluationRepository, RuleConfig } from '../src/modules/alerts/evaluation-repository';
import type { AlertRow } from '../src/modules/alerts/repository';

const NOW = new Date('2026-08-17T12:00:00.000Z');
const minutesAgo = (minutes: number): Date => new Date(NOW.getTime() - minutes * 60_000);

const CMD = '00000000-0000-4000-8000-00000000cmd0'.replace('cmd0', '0001');
const NIA = '00000000-0000-4000-8000-000000000002';
const VEHICLE = '11111111-1111-4111-8111-111111111111';

/** Groupement → compagnie : la chaîne va du plus proche vers la racine. */
const ANCESTRY = new Map<string, string[]>([
  [NIA, [NIA, CMD]],
  [CMD, [CMD]],
]);

function track(overrides: Partial<VehicleTrack> = {}): VehicleTrack {
  return {
    vehicleId: VEHICLE,
    unitId: NIA,
    callSign: 'NIA-01',
    maxSpeedKmh: 110,
    isActive: true,
    recent: [
      {
        fix: {
          lat: 13.51,
          lon: 2.11,
          // Très au-dessus de 110 + 5 : la trace nominale déclenche
          // `EXCES_VITESSE` et rien d'autre — aucune zone n'est lue.
          speedKmh: 180,
          headingDeg: 90,
          deviceTime: NOW,
          serverTime: NOW,
          batteryPct: 80,
        },
        zones: [],
      },
    ],
    ...overrides,
  };
}

function state(overrides: Partial<VehicleState> = {}): VehicleState {
  return {
    vehicleId: VEHICLE,
    unitId: NIA,
    callSign: 'NIA-01',
    maxSpeedKmh: 110,
    isActive: true,
    lastFix: null,
    // Silencieux depuis quarante minutes : la flotte nominale déclenche
    // `PERTE_COMM` et rien d'autre.
    lastFrameAt: minutesAgo(40),
    stationarySince: null,
    batteryPct: 80,
    ...overrides,
  };
}

function alertRow(decision: AlertDecision, vehicleId: string): AlertRow {
  return {
    id: `alerte-${decision.type}`,
    type: decision.type,
    vehicleId,
    severity: decision.severity,
    status: 'ACTIVE',
    triggeredAt: decision.triggeredAt,
    context: decision.evidence,
    ackById: null,
    ackAt: null,
    resolvedAt: null,
    resolution: null,
  };
}

type FakeOptions = {
  tracks?: VehicleTrack[];
  states?: VehicleState[];
  rules?: RuleConfig[];
  /** Types pour lesquels une alerte est déjà ouverte : `openAlert` rendra `null`. */
  suppressed?: string[];
};

/**
 * Un dépôt de test dont les espions sont nommés à part.
 *
 * Les rendre séparément plutôt que de lire `repository.tracks` : les membres de
 * `EvaluationRepository` sont déclarés comme des méthodes, et les citer sans les
 * appeler les détacherait de leur objet — ce que la règle `unbound-method`
 * refuse à juste titre, puisque la même écriture sur un vrai dépôt perdrait son
 * `this`.
 */
function fakeRepository(options: FakeOptions = {}) {
  const opened: AlertDecision[] = [];

  const tracks = vi.fn((_ids: readonly string[]) => Promise.resolve(options.tracks ?? []));
  const states = vi.fn(() => Promise.resolve(options.states ?? []));
  const rules = vi.fn(() => Promise.resolve(options.rules ?? []));
  const unitAncestry = vi.fn(() => Promise.resolve(ANCESTRY));

  const openAlert = vi.fn((vehicleId: string, decision: AlertDecision) => {
    if (options.suppressed?.includes(decision.type) === true) return Promise.resolve(null);

    opened.push(decision);

    return Promise.resolve(alertRow(decision, vehicleId));
  });

  const repository: EvaluationRepository = { tracks, states, rules, unitAncestry, openAlert };

  return { repository, opened, tracks, states, rules, unitAncestry, openAlert };
}

function buildEngine(repository: EvaluationRepository) {
  const publish = vi.fn<(unitId: string, alert: AlertRow) => void>();
  const onError = vi.fn<(error: Error) => void>();

  const engine = createAlertEngine({ repository, publish, onError, now: () => NOW });

  return { engine, publish, onError };
}

describe('règles à la position', () => {
  it("n'évalue que les véhicules qui ont émis", async () => {
    const fake = fakeRepository({ tracks: [track()] });
    const { engine } = buildEngine(fake.repository);

    await engine.flush();
    expect(fake.tracks).not.toHaveBeenCalled();

    engine.accept(VEHICLE);
    await engine.flush();
    expect(fake.tracks).toHaveBeenCalledWith([VEHICLE]);
  });

  it("ouvre l'alerte décidée par la règle et la diffuse à l'unité du véhicule", async () => {
    const fake = fakeRepository({ tracks: [track()] });
    const { engine, publish } = buildEngine(fake.repository);

    engine.accept(VEHICLE);
    await engine.flush();

    expect(fake.opened.map((decision) => decision.type)).toEqual(['EXCES_VITESSE']);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish.mock.calls[0]?.[0]).toBe(NIA);
  });

  /**
   * L'anti-rebond est tenu en base ; ce qui se vérifie ici est sa conséquence
   * visible — pas de seconde diffusion. Sans cela, le bandeau resonnerait deux
   * fois par seconde tant que la condition dure.
   */
  it('ne diffuse rien quand une alerte du même type est déjà ouverte', async () => {
    const fake = fakeRepository({ tracks: [track()], suppressed: ['EXCES_VITESSE'] });
    const { engine, publish } = buildEngine(fake.repository);

    engine.accept(VEHICLE);
    await engine.flush();

    expect(fake.openAlert).toHaveBeenCalledTimes(1);
    expect(publish).not.toHaveBeenCalled();
  });

  it('regroupe plusieurs trames du même véhicule en une évaluation', async () => {
    const fake = fakeRepository({ tracks: [track()] });
    const { engine } = buildEngine(fake.repository);

    engine.accept(VEHICLE);
    engine.accept(VEHICLE);
    engine.accept(VEHICLE);
    await engine.flush();

    expect(fake.tracks).toHaveBeenCalledTimes(1);
    expect(fake.openAlert).toHaveBeenCalledTimes(1);
  });

  it("ignore un véhicule dont aucune position n'est connue", async () => {
    const fake = fakeRepository({ tracks: [track({ recent: [] })] });
    const { engine } = buildEngine(fake.repository);

    engine.accept(VEHICLE);
    await engine.flush();

    expect(fake.openAlert).not.toHaveBeenCalled();
  });

  /** Le cycle suivant repart d'une file vide : rien n'est évalué deux fois. */
  it('vide la file après un cycle', async () => {
    const fake = fakeRepository({ tracks: [track()] });
    const { engine } = buildEngine(fake.repository);

    engine.accept(VEHICLE);
    await engine.flush();
    await engine.flush();

    expect(fake.tracks).toHaveBeenCalledTimes(1);
  });
});

describe('balayage périodique', () => {
  it('évalue toute la flotte sans attendre de trame', async () => {
    const fake = fakeRepository({ states: [state()] });
    const { engine, publish } = buildEngine(fake.repository);

    await engine.tick();

    expect(fake.opened.map((decision) => decision.type)).toEqual(['PERTE_COMM']);
    expect(publish).toHaveBeenCalledTimes(1);
  });

  /**
   * Les règles à la position ne doivent pas s'exécuter au balayage : sans
   * fenêtre de positions, elles n'auraient rien à juger et une trace vide
   * pourrait leur faire prendre une décision par défaut.
   */
  it("n'applique que les règles par absence", async () => {
    const stationary = state({
      lastFrameAt: minutesAgo(1),
      stationarySince: minutesAgo(90),
      lastFix: {
        lat: 13.51,
        lon: 2.11,
        speedKmh: 0,
        headingDeg: null,
        deviceTime: minutesAgo(1),
        serverTime: minutesAgo(1),
        batteryPct: 80,
      },
    });

    const fake = fakeRepository({ states: [stationary] });
    const { engine } = buildEngine(fake.repository);

    await engine.tick();

    expect(fake.opened.map((decision) => decision.type)).toEqual(['IMMOBILISATION']);
  });
});

describe('robustesse', () => {
  it('signale une panne de lecture sans interrompre les cycles suivants', async () => {
    const fake = fakeRepository({ tracks: [track()] });
    const failure = new Error('base injoignable');

    fake.tracks.mockRejectedValueOnce(failure);

    const { engine, onError } = buildEngine(fake.repository);

    engine.accept(VEHICLE);
    await engine.flush();
    expect(onError).toHaveBeenCalledWith(failure);

    // Le cycle suivant repart : une base momentanément injoignable ne doit pas
    // éteindre la surveillance jusqu'au prochain redémarrage.
    engine.accept(VEHICLE);
    await engine.flush();
    expect(fake.opened).toHaveLength(1);
  });

  it("signale un échec d'insertion sans abandonner les véhicules suivants", async () => {
    const other = '22222222-2222-4222-8222-222222222222';

    const fake = fakeRepository({
      tracks: [track(), track({ vehicleId: other, callSign: 'NIA-02' })],
    });

    fake.openAlert.mockRejectedValueOnce(new Error('écriture refusée'));

    const { engine, onError, publish } = buildEngine(fake.repository);

    engine.accept(VEHICLE);
    await engine.flush();

    expect(onError).toHaveBeenCalledTimes(1);
    // Le second véhicule est tout de même évalué et son alerte diffusée.
    expect(publish).toHaveBeenCalledTimes(1);
  });
});

describe('précédence des règles enregistrées', () => {
  const rule = (overrides: Partial<RuleConfig>): RuleConfig => ({
    type: 'PERTE_COMM',
    scopeUnitId: null,
    scopeVehicleId: null,
    params: null,
    isEnabled: true,
    ...overrides,
  });

  const vehicle = { vehicleId: VEHICLE, unitId: NIA };

  /**
   * PRD.md §2 F5 donne un « paramètre défaut » à chaque règle : une console où
   * rien ne partirait avant qu'un administrateur ait créé sept lignes serait un
   * mauvais défaut, et l'oubli ne se verrait qu'à l'incident.
   */
  it("applique les défauts quand rien n'est enregistré", () => {
    expect(selectRule([], ANCESTRY, vehicle, 'PERTE_COMM')).toEqual({
      enabled: true,
      params: undefined,
    });
  });

  it('préfère une règle portant sur le véhicule', () => {
    const configs = [
      rule({ params: { minutes: 10 } }),
      rule({ scopeUnitId: NIA, params: { minutes: 20 } }),
      rule({ scopeVehicleId: VEHICLE, params: { minutes: 30 } }),
    ];

    expect(selectRule(configs, ANCESTRY, vehicle, 'PERTE_COMM').params).toEqual({ minutes: 30 });
  });

  it("préfère l'unité du véhicule à une unité au-dessus", () => {
    const configs = [
      rule({ scopeUnitId: CMD, params: { minutes: 10 } }),
      rule({ scopeUnitId: NIA, params: { minutes: 20 } }),
    ];

    expect(selectRule(configs, ANCESTRY, vehicle, 'PERTE_COMM').params).toEqual({ minutes: 20 });
  });

  /**
   * Une règle posée au niveau du groupement doit valoir pour ses compagnies :
   * la limiter à l'unité exacte la rendrait sans effet, aucun véhicule
   * n'appartenant directement au groupement.
   */
  it('hérite de la règle du groupement', () => {
    const configs = [rule({ scopeUnitId: CMD, params: { minutes: 10 } })];

    expect(selectRule(configs, ANCESTRY, vehicle, 'PERTE_COMM').params).toEqual({ minutes: 10 });
  });

  it('ne retient pas une règle portant sur une unité étrangère', () => {
    const other = '00000000-0000-4000-8000-000000000009';
    const configs = [rule({ scopeUnitId: other, params: { minutes: 10 } })];

    expect(selectRule(configs, ANCESTRY, vehicle, 'PERTE_COMM')).toEqual({
      enabled: true,
      params: undefined,
    });
  });

  it('ne mélange pas les types', () => {
    const configs = [rule({ type: 'IMMOBILISATION', params: { minutes: 5 } })];

    expect(selectRule(configs, ANCESTRY, vehicle, 'PERTE_COMM').params).toBeUndefined();
  });

  /** Désactiver une surveillance passe par une règle `isEnabled: false`. */
  it('respecte une règle désactivée', async () => {
    const fake = fakeRepository({
      states: [state()],
      rules: [rule({ isEnabled: false })],
    });

    const { engine, publish } = buildEngine(fake.repository);
    await engine.tick();

    expect(fake.openAlert).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it('applique un seuil reconfiguré au véhicule', async () => {
    const fake = fakeRepository({
      states: [state()],
      rules: [rule({ scopeVehicleId: VEHICLE, params: { minutes: 60 } })],
    });

    const { engine } = buildEngine(fake.repository);
    await engine.tick();

    // Quarante minutes de silence, seuil porté à soixante : rien ne part.
    expect(fake.openAlert).not.toHaveBeenCalled();
  });
});
