// Arguments du test de charge.
//
// Les valeurs par défaut sont celles que TASKS.md 4.6 impose : les vérifier
// ici, c'est s'assurer qu'une exécution sans argument exécute bien la mesure
// demandée, et non une variante commode.

import { describe, expect, it } from 'vitest';

import { CliError, parseArgs } from '../src/cli';

describe('valeurs par défaut', () => {
  it('reprend la charge de TASKS.md 4.6', () => {
    const options = parseArgs([]);

    expect(options).toMatchObject({
      clients: 20,
      vehicles: 200,
      interval: 10,
      duration: 60,
      api: 'http://localhost:4000',
      keep: false,
      help: false,
    });
  });
});

describe('analyse des options', () => {
  it('lit les nombres et l’URL', () => {
    const options = parseArgs(['--clients=5', '--vehicles=50', '--api=http://poste:4000']);

    expect(options.clients).toBe(5);
    expect(options.vehicles).toBe(50);
    expect(options.api).toBe('http://poste:4000');
  });

  it('traite --keep comme un drapeau', () => {
    expect(parseArgs(['--keep']).keep).toBe(true);
  });

  it('rend l’aide sans valider le reste', () => {
    expect(parseArgs(['--help', '--clients=zéro']).help).toBe(true);
  });
});

describe('refus', () => {
  it('refuse une option inconnue plutôt que de l’ignorer', () => {
    expect(() => parseArgs(['--vehicules=200'])).toThrow(CliError);
  });

  it('refuse une valeur non numérique', () => {
    expect(() => parseArgs(['--clients=vingt'])).toThrow(CliError);
  });

  it('refuse une durée trop courte pour mesurer quoi que ce soit', () => {
    expect(() => parseArgs(['--duration=1'])).toThrow(CliError);
  });

  it('refuse une URL sans protocole', () => {
    expect(() => parseArgs(['--api=localhost:4000'])).toThrow(CliError);
  });
});
