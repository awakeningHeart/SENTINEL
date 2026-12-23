import type { AccessCredential } from './vault';

export type RenewalOptions = {
  /** Rejoue le rafraîchissement. En pratique, `vault.renew()`. */
  readonly renew: () => Promise<unknown>;
  /**
   * Avance prise sur l'expiration.
   *
   * Doit rester **supérieure à la marge du coffre** (30 s) : c'est ce qui fait
   * que le renouvellement anticipé arrive le premier et que le chemin
   * paresseux — renouveler au moment où une requête en a besoin — ne sert plus
   * que de filet.
   */
  readonly leadMs?: number;
  readonly now?: () => number;
};

const DEFAULT_LEAD_MS = 60_000;

/**
 * Plancher du délai.
 *
 * Un jeton rendu déjà expiré — horloge du poste en avance sur celle du
 * serveur — donnerait un délai négatif, donc un renouvellement immédiat, qui
 * rendrait un jeton tout aussi expiré : la boucle tournerait aussi vite que le
 * réseau le permet. Le plancher la ramène à une tentative toutes les cinq
 * secondes, le temps que quelqu'un s'en aperçoive, et la correction reste
 * assurée par le coffre côté requêtes.
 */
const MIN_DELAY_MS = 5_000;

/**
 * `setTimeout` compte sur 32 bits signés : au-delà, le délai déborde et la
 * minuterie se déclenche **immédiatement**. Un jeton de quinze minutes n'en
 * approche pas, mais la borne coûte une ligne et le débordement se
 * manifesterait par un renouvellement en boucle sans cause visible.
 */
const MAX_DELAY_MS = 2 ** 31 - 1;

/**
 * Rafraîchissement anticipé du jeton d'accès (TASKS.md 7.2).
 *
 * Le coffre sait déjà renouveler un jeton périmé au moment où une requête en
 * réclame un. Cela suffit à REST, où chaque appel est une occasion de le
 * faire — pas à un socket ouvert des heures (tâche 7.6), qui n'appelle rien et
 * dont la connexion est coupée à l'expiration du jeton (voir les notes de la
 * phase 4). Sans renouvellement anticipé, un poste de veille laissé ouvert
 * perdrait son flux temps réel toutes les quinze minutes.
 *
 * La classe ne connaît ni le coffre ni React : on lui donne une échéance, elle
 * rappelle avant. C'est ce qui la rend éprouvable avec des minuteries feintes.
 */
export class TokenRenewal {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly leadMs: number;
  private readonly now: () => number;
  private readonly renew: () => Promise<unknown>;

  constructor(options: RenewalOptions) {
    this.renew = options.renew;
    this.leadMs = options.leadMs ?? DEFAULT_LEAD_MS;
    this.now = options.now ?? Date.now;
  }

  /**
   * Programme le prochain renouvellement, ou l'annule.
   *
   * Appelée à chaque changement de jeton : `null` signifie qu'il n'y a plus de
   * session, donc plus rien à renouveler. Une minuterie laissée en place
   * après une déconnexion rejouerait un cookie révoqué, ce que le serveur
   * comptabilise comme une tentative de rejeu.
   */
  schedule(credential: AccessCredential | null): void {
    this.stop();
    if (credential === null) return;

    const delay = Math.min(
      MAX_DELAY_MS,
      Math.max(MIN_DELAY_MS, credential.expiresAt - this.leadMs - this.now()),
    );

    const timer = setTimeout(() => {
      this.timer = null;
      // Le résultat n'est pas attendu ici : le succès reprogramme la suite par
      // le `onChange` du coffre, et l'échec passe par son `onLost`, qui ferme
      // la session. Cette minuterie n'a rien à décider.
      void this.renew().catch(() => {
        /* Le coffre a déjà traité l'échec ; rien à ajouter ici. */
      });
    }, delay);

    this.timer = timer;

    // Sous Node, une minuterie armée maintient le processus en vie — un test
    // ou un rendu serveur resterait suspendu jusqu'à l'échéance. Le
    // navigateur, lui, rend un simple entier : d'où l'appel optionnel.
    (timer as { unref?: () => void }).unref?.();
  }

  /** Annule le renouvellement programmé. */
  stop(): void {
    if (this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
  }

  /** Instant du prochain renouvellement programmé, ou `null`. Pour les tests. */
  get armed(): boolean {
    return this.timer !== null;
  }
}
