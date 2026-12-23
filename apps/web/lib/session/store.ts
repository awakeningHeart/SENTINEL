import type { LoginInput, SessionUser, UnitScope } from '@sentinel/shared';
import { createStore } from 'zustand/vanilla';
import type { StoreApi } from 'zustand/vanilla';

import type { ApiClient } from '../api/client';
import { ApiError, NetworkError, firstValidationMessage } from '../api/errors';
import type { AnonymousAuth } from './endpoints';
import { changePassword as callChangePassword, fetchMe } from './endpoints';
import type { AccessTokenVault } from './vault';
import { expiryOf } from './vault';

/**
 * État de la session, du point de vue de l'interface.
 *
 * `unknown` et `unreachable` sont distincts d'`anonymous`, et c'est le cœur du
 * modèle : au premier rendu on ne **sait pas** encore s'il y a une session, et
 * si le serveur ne répond pas on ne le saura pas davantage. Les confondre avec
 * « pas connecté » enverrait l'opérateur sur un écran de connexion qui ne peut
 * pas aboutir, en lui faisant croire que sa session a expiré alors que c'est
 * le lien qui est tombé.
 */
export type SessionStatus =
  /** Avant toute tentative : rien n'est encore décidé. */
  | 'unknown'
  /** Le serveur a répondu : il n'y a pas de session. */
  | 'anonymous'
  /** Le serveur n'a pas répondu. On ne sait toujours pas. */
  | 'unreachable'
  /** Session ouverte, mais bloquée sur le changement de mot de passe. */
  | 'password-change-required'
  | 'active';

export type ChangePasswordInput = {
  readonly currentPassword: string;
  readonly newPassword: string;
};

/**
 * Issue d'un changement de mot de passe.
 *
 * `field` désigne la saisie fautive quand le serveur l'a fait savoir : mot de
 * passe courant erroné d'un côté, politique enfreinte de l'autre. Sans lui, le
 * message atterrirait sous le formulaire entier et l'opérateur devrait deviner
 * lequel des deux champs reprendre.
 */
export type ChangePasswordResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly message: string;
      readonly field?: 'currentPassword' | 'newPassword';
    };

export type SessionState = {
  readonly status: SessionStatus;
  readonly user: SessionUser | null;
  /** Portée calculée par le serveur. Sert aux **filtres**, jamais aux contrôles. */
  readonly scope: UnitScope | null;
  /** Dernier échec présentable à l'opérateur. */
  readonly error: string | null;
  /** Un appel de session est en cours (connexion, restauration). */
  readonly busy: boolean;

  /** Tente de retrouver une session à partir du cookie de rafraîchissement. */
  restore: () => Promise<void>;
  /** Ouvre une session. Renvoie `true` si elle est ouverte. */
  signIn: (input: LoginInput) => Promise<boolean>;
  signOut: () => Promise<void>;
  /**
   * Change le mot de passe, puis ferme la session.
   *
   * Le serveur révoque **toutes** les sessions du compte, celle-ci comprise
   * (SECURITY.md §1). Ce n'est pas un effet de bord à corriger : c'est la
   * seule réponse correcte quand on ignore pourquoi le mot de passe change —
   * s'il change parce qu'il a fuité, laisser vivre les autres sessions
   * annulerait l'opération. L'appelant renvoie à l'écran de connexion.
   */
  changePassword: (input: ChangePasswordInput) => Promise<ChangePasswordResult>;
  /** Le coffre a perdu la session pendant une requête : plus rien n'est valide. */
  signalLost: () => void;
};

export type SessionStoreDeps = {
  readonly auth: AnonymousAuth;
  readonly vault: AccessTokenVault;
  readonly client: ApiClient;
};

export type SessionStore = StoreApi<SessionState>;

/**
 * Message présentable pour une erreur de session.
 *
 * Les textes viennent du serveur pour les décisions qu'il a prises (compte
 * verrouillé, identifiants faux) : les reformuler ici créerait deux versions
 * de la même règle. Seule la panne de transport est nommée localement — le
 * serveur, par définition, n'a rien dit.
 */
function readable(error: unknown): string {
  if (error instanceof NetworkError) return 'serveur injoignable';
  if (error instanceof ApiError) return error.message;
  return 'erreur inattendue';
}

export function createSessionStore(deps: SessionStoreDeps): SessionStore {
  return createStore<SessionState>()((set) => {
    /**
     * Restauration en cours, partagée par les appels concurrents.
     *
     * Sans elle, le double montage d'effet du mode strict de React lancerait
     * deux `POST /auth/refresh` de suite. Or la rotation invalide le jeton
     * consommé : le second rejouerait un `jti` déjà utilisé, ce que le serveur
     * traite comme un vol — et il révoquerait la famille entière
     * (SECURITY.md §1). L'application se déconnecterait toute seule au premier
     * chargement, en développement uniquement, ce qui est la pire des façons
     * de découvrir le problème.
     */
    let restoring: Promise<void> | null = null;

    /**
     * Installe le jeton, puis relit l'identité par `GET /auth/me`.
     *
     * L'utilisateur retenu est celui que rend `/auth/me`, pas celui de la
     * réponse de connexion. C'est le même à une seconde près, mais l'appel
     * apporte deux choses que la connexion ne donne pas : la portée par unité,
     * et la preuve que le jeton qu'on vient de ranger fonctionne réellement.
     * Un jeton accepté à l'émission et refusé à l'usage — horloge décalée,
     * clé tournée entre-temps — se verrait ici plutôt qu'au premier écran.
     */
    async function establish(response: {
      accessToken: string;
      accessTokenExpiresAt: string;
    }): Promise<void> {
      deps.vault.set({
        token: response.accessToken,
        expiresAt: expiryOf(response.accessTokenExpiresAt),
      });

      const me = await fetchMe(deps.client);

      set({
        status: me.user.mustChangePassword ? 'password-change-required' : 'active',
        user: me.user,
        scope: me.scope,
        error: null,
        busy: false,
      });
    }

    function forget(
      status: Extract<SessionStatus, 'anonymous' | 'unreachable'>,
      error: string | null,
    ): void {
      deps.vault.clear();
      set({ status, user: null, scope: null, error, busy: false });
    }

    return {
      status: 'unknown',
      user: null,
      scope: null,
      error: null,
      busy: false,

      restore(): Promise<void> {
        if (restoring !== null) return restoring;

        set({ busy: true });

        restoring = (async () => {
          try {
            const response = await deps.auth.refresh();
            if (response === null) {
              forget('anonymous', null);
              return;
            }
            await establish(response);
          } catch (error) {
            // Une panne de transport laisse la question ouverte ; un refus du
            // serveur la tranche. Les deux effacent le jeton local, mais ils
            // ne mènent pas au même écran.
            forget(error instanceof NetworkError ? 'unreachable' : 'anonymous', readable(error));
          } finally {
            restoring = null;
          }
        })();

        return restoring;
      },

      async signIn(input: LoginInput): Promise<boolean> {
        set({ busy: true, error: null });
        try {
          await establish(await deps.auth.login(input));
          return true;
        } catch (error) {
          forget('anonymous', readable(error));
          return false;
        }
      },

      async changePassword(input: ChangePasswordInput): Promise<ChangePasswordResult> {
        set({ busy: true, error: null });

        try {
          await callChangePassword(deps.client, input);
          forget('anonymous', null);
          return { ok: true };
        } catch (error) {
          if (error instanceof ApiError) {
            // Mot de passe courant erroné : la session reste ouverte, et le
            // compte se rapproche du verrouillage — le serveur compte cet
            // échec comme un échec de connexion. Effacer la session ici
            // masquerait le motif derrière un retour à l'écran de connexion.
            if (error.code === 'INVALID_CREDENTIALS') {
              set({ busy: false });
              return { ok: false, field: 'currentPassword', message: error.message };
            }

            if (error.code === 'VALIDATION_FAILED') {
              set({ busy: false });
              return {
                ok: false,
                field: 'newPassword',
                message: firstValidationMessage(error) ?? error.message,
              };
            }

            // Session morte pendant la saisie : il n'y a plus rien à changer.
            if (error.code === 'UNAUTHENTICATED') {
              forget('anonymous', readable(error));
              return { ok: false, message: readable(error) };
            }
          }

          set({ busy: false });
          return { ok: false, message: readable(error) };
        }
      },

      async signOut(): Promise<void> {
        set({ busy: true });
        await deps.auth.logout();
        forget('anonymous', null);
      },

      signalLost(): void {
        forget('anonymous', 'session expirée');
      },
    };
  });
}
