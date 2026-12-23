import { ACCESS_TOKEN_TTL_MINUTES } from '@sentinel/shared';

/** Jeton d'accès et son instant d'expiration, en millisecondes epoch. */
export type AccessCredential = {
  readonly token: string;
  readonly expiresAt: number;
};

export type VaultOptions = {
  /**
   * Rejoue `POST /auth/refresh`. Rend le nouveau jeton, ou `null` si le
   * cookie de rafraîchissement est absent, périmé ou révoqué — c'est-à-dire
   * s'il n'y a plus de session à sauver.
   */
  readonly renew: () => Promise<AccessCredential | null>;
  /** Appelé quand une session existante vient d'être perdue. */
  readonly onLost?: () => void;
  /**
   * Appelé à **chaque** changement de jeton — pose, renouvellement, effacement.
   *
   * C'est par là que le planificateur de rafraîchissement (`TokenRenewal`)
   * apprend la nouvelle échéance. Le faire remonter d'ici plutôt que de le
   * laisser interroger le coffre garantit qu'aucun chemin ne lui échappe : il
   * n'y a qu'un endroit où `credential` change.
   */
  readonly onChange?: (credential: AccessCredential | null) => void;
  readonly now?: () => number;
  /**
   * Marge avant expiration en deçà de laquelle le jeton est renouvelé plutôt
   * qu'utilisé. Elle couvre le trajet de la requête et la dérive d'horloge
   * entre le poste et le serveur : un jeton expirant dans deux secondes est
   * déjà expiré à l'arrivée, et le 401 qui s'ensuit coûte un aller-retour de
   * plus que de l'avoir renouvelé tout de suite.
   */
  readonly skewMs?: number;
};

const DEFAULT_SKEW_MS = 30_000;

/**
 * Coffre du jeton d'accès.
 *
 * **En mémoire, et nulle part ailleurs** (SECURITY.md §1). Ni `localStorage`,
 * ni `sessionStorage`, ni cookie lisible : ce sont les trois endroits qu'une
 * injection de script sait lire. Le prix est qu'un rechargement de page perd
 * le jeton — mais pas la session, car le cookie de rafraîchissement, lui, est
 * `httpOnly` et survit. `token()` le rejoue au premier appel : l'utilisateur
 * ne voit pas la différence, l'attaquant si.
 *
 * La classe ne connaît ni React ni `fetch` : on lui passe `renew`. C'est ce
 * qui la rend éprouvable sans navigateur ni serveur.
 */
export class AccessTokenVault {
  private credential: AccessCredential | null = null;
  /**
   * Rafraîchissement en cours, partagé.
   *
   * Sans lui, cinq requêtes parallèles butant sur le même jeton expiré
   * lanceraient cinq rafraîchissements. Or la rotation invalide le jeton
   * consommé (SECURITY.md §1) : les quatre suivants rejoueraient un `jti`
   * déjà utilisé, ce que le serveur traite — à raison — comme un vol, et il
   * révoquerait la famille entière. Le comportement se déclencherait
   * précisément au moment le plus banal : l'ouverture d'un écran qui charge
   * trois panneaux à la fois.
   */
  private pending: Promise<AccessCredential | null> | null = null;

  private readonly options: Required<Omit<VaultOptions, 'onLost' | 'onChange'>> & {
    onLost: (() => void) | undefined;
    onChange: ((credential: AccessCredential | null) => void) | undefined;
  };

  constructor(options: VaultOptions) {
    this.options = {
      renew: options.renew,
      onLost: options.onLost,
      onChange: options.onChange,
      now: options.now ?? Date.now,
      skewMs: options.skewMs ?? DEFAULT_SKEW_MS,
    };
  }

  /** Seul endroit où le jeton détenu change. */
  private hold(credential: AccessCredential | null): void {
    this.credential = credential;
    this.options.onChange?.(credential);
  }

  /** Enregistre le jeton issu d'une connexion ou d'un rafraîchissement. */
  set(credential: AccessCredential): void {
    this.hold(credential);
  }

  /** Oublie le jeton. N'appelle pas `onLost` : la déconnexion est voulue. */
  clear(): void {
    this.pending = null;
    this.hold(null);
  }

  /** Jeton détenu, sans rafraîchir. Peut être périmé. */
  peek(): AccessCredential | null {
    return this.credential;
  }

  /** Reste-t-il assez de marge pour utiliser ce jeton tel quel ? */
  private usable(credential: AccessCredential): boolean {
    return credential.expiresAt - this.options.skewMs > this.options.now();
  }

  /**
   * Jeton utilisable, en rafraîchissant si nécessaire.
   *
   * Rend `null` lorsqu'il n'y a plus de session — à l'appelant de renvoyer
   * vers l'écran de connexion.
   */
  async token(): Promise<string | null> {
    const held = this.credential;
    if (held !== null && this.usable(held)) return held.token;

    const renewed = await this.renew();
    return renewed?.token ?? null;
  }

  /**
   * Force un rafraîchissement, en n'en menant qu'un à la fois.
   *
   * Les appels concurrents attendent le même résultat. Le drapeau est libéré
   * dans un `finally` : une panne réseau ne doit pas laisser le coffre
   * bloqué sur une promesse morte, sans quoi la reconnexion serait impossible
   * jusqu'au rechargement de la page.
   */
  async renew(): Promise<AccessCredential | null> {
    if (this.pending !== null) return this.pending;

    const hadSession = this.credential !== null;

    const attempt = this.options
      .renew()
      .then((credential) => {
        this.hold(credential);
        if (credential === null && hadSession) this.options.onLost?.();
        return credential;
      })
      .finally(() => {
        this.pending = null;
      });

    this.pending = attempt;
    return attempt;
  }
}

/**
 * Expiration lue dans la réponse d'authentification.
 *
 * Le serveur donne l'instant, pas une durée : c'est son horloge qui fait foi
 * pour la validité du jeton. Si la date est illisible — proxy fantaisiste,
 * réponse tronquée —, on retombe sur la durée nominale plutôt que sur `NaN`,
 * qui rendrait toute comparaison fausse et le jeton éternellement « valide ».
 */
export function expiryOf(isoDate: string, now: () => number = Date.now): number {
  const parsed = Date.parse(isoDate);
  return Number.isNaN(parsed) ? now() + ACCESS_TOKEN_TTL_MINUTES * 60_000 : parsed;
}
