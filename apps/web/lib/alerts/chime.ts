/**
 * Signal sonore des alertes urgentes (TASKS.md 7.8, PRD.md §2 F5 : « bandeau +
 * son au PC »).
 *
 * **Le son est synthétisé, pas joué depuis un fichier.** Le poste fonctionne
 * sans accès Internet et l'application se sert elle-même : un
 * `.mp3` serait un actif de plus à embarquer, à versionner et à servir — et un
 * 404 silencieux le jour où il manque, c'est-à-dire une console muette dont
 * personne ne s'aperçoit. Deux oscillateurs et une enveloppe de gain ne peuvent
 * pas manquer à l'appel.
 *
 * **Le navigateur peut refuser de jouer**, et c'est le cas normal, pas
 * l'exception : les politiques de lecture automatique exigent un geste de
 * l'utilisateur avant tout son. Un poste de veille ouvert le matin et laissé
 * tel quel n'a peut-être jamais reçu ce geste. Le refus est donc **rendu** —
 * `bloque` — pour que l'interface puisse le dire au lieu de laisser croire à
 * une surveillance sonore qui n'existe pas.
 */

/** Ce que le navigateur autorise, pour autant qu'on le sache. */
export type ChimeState =
  /** Rien n'a encore été tenté ni sondé. */
  | 'inconnu'
  /** Le contexte audio tourne : le son partira. */
  | 'autorise'
  /** Le navigateur attend un geste de l'opérateur avant d'autoriser le son. */
  | 'bloque'
  /** Pas d'API audio dans ce navigateur : il n'y aura pas de son du tout. */
  | 'indisponible';

/**
 * Délai minimal entre deux signaux.
 *
 * Une rafale différée peut ouvrir plusieurs alertes dans le même lot, et une
 * console qui sonne cinq fois de suite se fait couper le son — après quoi elle
 * ne sonne plus jamais. Trois secondes : assez pour qu'un second incident
 * s'entende, assez peu pour que la salve n'en fasse qu'un.
 */
export const CHIME_MIN_INTERVAL_MS = 3_000;

/** Amplitude de crête. Un signal de console s'entend sans faire sursauter. */
const PEAK_GAIN = 0.18;

/**
 * Deux notes montantes, brèves.
 *
 * Montantes parce qu'elles se distinguent d'une sonnerie de téléphone et d'un
 * bip d'onduleur ; brèves parce que le signal doit laisser la place à la voix.
 */
const TONES: readonly { readonly hz: number; readonly at: number; readonly dur: number }[] = [
  { hz: 880, at: 0, dur: 0.18 },
  { hz: 1_175, at: 0.2, dur: 0.26 },
];

export type ChimeOptions = {
  /** Injectable pour les tests ; `window.AudioContext` en fonctionnement. */
  readonly create?: () => AudioContext | null;
  readonly now?: () => number;
  readonly minIntervalMs?: number;
};

function defaultCreate(): AudioContext | null {
  // `window` est absent au rendu serveur, et `AudioContext` peut l'être dans un
  // navigateur ancien. Aucun des deux n'est une panne : c'est une console sans
  // son, ce que l'interface saura dire.
  if (typeof window === 'undefined' || typeof window.AudioContext !== 'function') return null;

  return new window.AudioContext();
}

export class AlertChime {
  private context: AudioContext | null = null;
  private lastPlayedAt = Number.NEGATIVE_INFINITY;
  private current: ChimeState = 'inconnu';

  private readonly create: () => AudioContext | null;
  private readonly now: () => number;
  private readonly minIntervalMs: number;

  constructor(options: ChimeOptions = {}) {
    this.create = options.create ?? defaultCreate;
    this.now = options.now ?? Date.now;
    this.minIntervalMs = options.minIntervalMs ?? CHIME_MIN_INTERVAL_MS;
  }

  get state(): ChimeState {
    return this.current;
  }

  /**
   * Dit si le son serait autorisé, **sans rien jouer**.
   *
   * Créer un contexte audio ne produit aucun son ; seul son état est lu. C'est
   * ce qui permet à la console d'annoncer « son bloqué » **avant** la première
   * alerte urgente, au lieu de le découvrir en ne l'entendant pas.
   */
  probe(): ChimeState {
    const context = this.context ?? this.create();
    this.context = context;

    this.current =
      context === null ? 'indisponible' : context.state === 'running' ? 'autorise' : 'bloque';

    return this.current;
  }

  /**
   * Joue le signal, si le navigateur l'autorise et si le précédent est assez
   * loin.
   *
   * Rend l'état obtenu plutôt que de lever : un son qui ne part pas ne doit
   * jamais empêcher l'alerte de s'afficher. Le bandeau, lui, est toujours là —
   * c'est la partie du signal qui ne dépend de personne.
   */
  async play(): Promise<ChimeState> {
    const at = this.now();
    if (at - this.lastPlayedAt < this.minIntervalMs) return this.current;

    const context = this.context ?? this.create();
    this.context = context;

    if (context === null) {
      this.current = 'indisponible';
      return this.current;
    }

    if (context.state === 'suspended') {
      // La reprise n'aboutit qu'après un geste de l'opérateur ; l'appeler à
      // chaque tentative fait qu'elle réussira au premier clic venu, sans
      // qu'aucun bouton n'ait à être prévu pour cela.
      await context.resume().catch(() => undefined);
    }

    if (context.state !== 'running') {
      this.current = 'bloque';
      return this.current;
    }

    this.ring(context);
    this.lastPlayedAt = at;
    this.current = 'autorise';

    return this.current;
  }

  private ring(context: AudioContext): void {
    const start = context.currentTime;

    for (const tone of TONES) {
      const oscillator = context.createOscillator();
      const gain = context.createGain();

      oscillator.type = 'sine';
      oscillator.frequency.value = tone.hz;

      /*
       * Enveloppe : montée en 20 ms, descente jusqu'à zéro.
       *
       * Un oscillateur démarré et arrêté sec produit un claquement — la
       * discontinuité du signal — bien plus désagréable que la note elle-même,
       * et qui porte sur toutes les fréquences.
       */
      gain.gain.setValueAtTime(0, start + tone.at);
      gain.gain.linearRampToValueAtTime(PEAK_GAIN, start + tone.at + 0.02);
      gain.gain.linearRampToValueAtTime(0, start + tone.at + tone.dur);

      oscillator.connect(gain);
      gain.connect(context.destination);

      oscillator.start(start + tone.at);
      oscillator.stop(start + tone.at + tone.dur + 0.02);
    }
  }
}

let shared: AlertChime | null = null;

/**
 * Le carillon de l'onglet.
 *
 * Un seul, partagé par le pont temps réel — qui le déclenche — et par la
 * console — qui l'éprouve et affiche son état. Deux instances ouvriraient deux
 * contextes audio, dont l'un serait « autorisé » et l'autre « bloqué » selon
 * lequel a reçu le geste de l'opérateur, et l'interface annoncerait alors
 * l'inverse de ce qu'elle fait.
 *
 * Il n'est jamais fermé : un contexte audio par onglet est ce que le navigateur
 * attend, et le fermer à la déconnexion obligerait l'opérateur suivant à
 * redonner son geste d'autorisation.
 */
export function sharedChime(): AlertChime {
  shared ??= new AlertChime();

  return shared;
}
