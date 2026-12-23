import { describe, expect, it } from 'vitest';

import { AlertChime, CHIME_MIN_INTERVAL_MS } from '../lib/alerts/chime';

/**
 * Faux contexte audio.
 *
 * Il compte les oscillateurs démarrés — c'est la seule preuve observable qu'un
 * son est parti — et laisse le test décider s'il est `suspended`, ce qui est
 * l'état dans lequel un navigateur livre un contexte tant que l'utilisateur n'a
 * pas interagi avec la page.
 */
function fakeContext(initial: AudioContextState = 'running') {
  const started: number[] = [];
  let state = initial;

  const param = (): AudioParam =>
    ({
      setValueAtTime: () => param(),
      linearRampToValueAtTime: () => param(),
    }) as unknown as AudioParam;

  const context = {
    get state() {
      return state;
    },
    currentTime: 0,
    destination: {} as AudioNode,
    resume: () => {
      // Le navigateur ne reprend qu'après un geste : le test décide en
      // remplaçant `allow` avant l'appel.
      if (context.allow) state = 'running';
      return Promise.resolve();
    },
    createOscillator: () => ({
      type: 'sine',
      frequency: { value: 0 },
      connect: () => undefined,
      start: (at: number) => {
        started.push(at);
      },
      stop: () => undefined,
    }),
    createGain: () => ({
      gain: param(),
      connect: () => undefined,
    }),
    allow: false,
    started,
  };

  return context;
}

type Fake = ReturnType<typeof fakeContext>;

function chimeWith(context: Fake | null, now: () => number = () => 0): AlertChime {
  return new AlertChime({ create: () => context as unknown as AudioContext | null, now });
}

describe('sondage', () => {
  it('dit que le son est autorisé sans rien jouer', () => {
    // Créer un contexte ne produit aucun son ; seul son état est lu. C'est ce
    // qui permet d'annoncer « son bloqué » avant la première alerte urgente.
    const context = fakeContext('running');
    const chime = chimeWith(context);

    expect(chime.probe()).toBe('autorise');
    expect(context.started).toEqual([]);
  });

  it('dit que le son est bloqué tant que le navigateur suspend le contexte', () => {
    expect(chimeWith(fakeContext('suspended')).probe()).toBe('bloque');
  });

  it('dit que le son est indisponible sans API audio', () => {
    // Rendu serveur, ou navigateur sans `AudioContext` : ce n'est pas une
    // panne, c'est une console sans son — et l'interface saura le dire.
    expect(chimeWith(null).probe()).toBe('indisponible');
  });
});

describe('lecture', () => {
  it('démarre un oscillateur par note', () => {
    const context = fakeContext('running');
    const chime = chimeWith(context);

    return chime.play().then((state) => {
      expect(state).toBe('autorise');
      expect(context.started).toHaveLength(2);
    });
  });

  it('rend « bloqué » quand la reprise échoue, sans lever', () => {
    // Un son qui ne part pas ne doit jamais empêcher l'alerte de s'afficher :
    // le bandeau, lui, ne dépend de personne.
    const context = fakeContext('suspended');
    const chime = chimeWith(context);

    return chime.play().then((state) => {
      expect(state).toBe('bloque');
      expect(context.started).toEqual([]);
    });
  });

  it('joue dès que le navigateur a reçu son geste', async () => {
    const context = fakeContext('suspended');
    const chime = chimeWith(context);

    expect(await chime.play()).toBe('bloque');

    // L'opérateur a cliqué quelque part : la tentative suivante reprend le
    // contexte, sans qu'aucun bouton n'ait eu à être prévu pour cela.
    context.allow = true;

    expect(await chime.play()).toBe('autorise');
    expect(context.started).toHaveLength(2);
  });

  it('ne sonne qu’une fois pour une salve rapprochée', async () => {
    /*
     * Une rafale différée peut ouvrir plusieurs alertes dans le même lot. Une
     * console qui sonne cinq fois de suite se fait couper le son — après quoi
     * elle ne sonne plus jamais.
     */
    const context = fakeContext('running');
    let now = 0;
    const chime = chimeWith(context, () => now);

    await chime.play();
    now += CHIME_MIN_INTERVAL_MS - 1;
    await chime.play();

    expect(context.started).toHaveLength(2);

    now += 1;
    await chime.play();

    expect(context.started).toHaveLength(4);
  });
});
