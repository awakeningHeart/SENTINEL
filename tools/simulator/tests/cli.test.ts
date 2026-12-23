import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';

import { CliError, parseArgs } from '../src/cli';
import { loadDevices, MissingDevicesError } from '../src/devices';

describe('arguments de la ligne de commande', () => {
  it('applique les défauts attendus du simulateur', () => {
    const options = parseArgs([]);

    expect(options.vehicles).toBe(12);
    expect(options.scenario).toBe('nominal');
    expect(options['interval-min']).toBe(10);
    expect(options['interval-max']).toBe(60);
    expect(options.noise).toBe(5);
    expect(options.center).toEqual({ lat: 13.51, lon: 2.11 });
  });

  it("lit l'exemple d'invocation documenté", () => {
    const options = parseArgs(['--vehicles=12', '--scenario=nominal']);

    expect(options).toMatchObject({ vehicles: 12, scenario: 'nominal' });
  });

  it.each([
    'nominal',
    'perte-comm',
    'immobilisation',
    'sortie-de-zone',
    'batterie-faible',
    'rafale-differee',
  ])('accepte le scénario %s', (scenario) => {
    expect(parseArgs([`--scenario=${scenario}`]).scenario).toBe(scenario);
  });

  it('lit un centre de zone', () => {
    expect(parseArgs(['--center=48.85,2.35']).center).toEqual({ lat: 48.85, lon: 2.35 });
  });

  /**
   * Une frontière comme une autre : mieux vaut un refus au lancement qu'une
   * flotte de `NaN` véhicules découverte trois minutes plus tard.
   */
  it.each([
    ['un nombre de véhicules non numérique', '--vehicles=douze'],
    ['un scénario inconnu', '--scenario=chaos'],
    ['un centre mal formé', '--center=Niamey'],
    ['une option inconnue', '--turbo=1'],
    ['une URL sans protocole', '--url=localhost:4001'],
    ['zéro véhicule', '--vehicles=0'],
  ])('refuse %s', (_label, argument) => {
    expect(() => parseArgs([argument])).toThrow(CliError);
  });

  it('refuse un intervalle inversé', () => {
    expect(() => parseArgs(['--interval-min=60', '--interval-max=10'])).toThrow(CliError);
  });

  it('nomme le paramètre fautif dans son message', () => {
    expect(() => parseArgs(['--vehicles=douze'])).toThrow(/--vehicles/);
  });

  /** `pnpm sim -- --help` passe un `--` littéral, qui ne doit rien casser. */
  it('ignore le séparateur de pnpm', () => {
    expect(parseArgs(['--', '--vehicles=3']).vehicles).toBe(3);
  });

  it('rejoue la même course à graine égale', () => {
    expect(parseArgs(['--seed=99']).seed).toBe(99);
  });
});

describe('clés de terminal', () => {
  /** Le simulateur ne fabrique aucune clé : sans seed, il doit le dire clairement. */
  it('oriente vers « pnpm db:seed » quand le fichier manque', () => {
    expect(() => loadDevices(join(tmpdir(), 'sentinel-absent.json'))).toThrow(MissingDevicesError);
    expect(() => loadDevices(join(tmpdir(), 'sentinel-absent.json'))).toThrow(/db:seed/);
  });

  it('refuse un fichier au format inattendu', () => {
    const path = join(tmpdir(), 'sentinel-devices-invalide.json');
    writeFileSync(path, JSON.stringify({ terminaux: [{ serial: 'SNT-0001' }] }), 'utf8');

    expect(() => loadDevices(path)).toThrow(MissingDevicesError);
  });

  it('lit une flotte bien formée', () => {
    const path = join(tmpdir(), 'sentinel-devices-valide.json');
    writeFileSync(
      path,
      JSON.stringify({
        terminaux: [{ serial: 'SNT-0001', callSign: 'NIA-01', prefix: 'abcd1234', key: 'secret' }],
      }),
      'utf8',
    );

    expect(loadDevices(path)).toEqual([
      { serial: 'SNT-0001', callSign: 'NIA-01', prefix: 'abcd1234', key: 'secret' },
    ]);
  });
});
