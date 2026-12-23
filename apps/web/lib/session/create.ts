import { ApiClient } from '../api/client';
import { createAnonymousAuth } from './endpoints';
import type { AnonymousAuth } from './endpoints';
import { TokenRenewal } from './renewal';
import { createSessionStore } from './store';
import type { SessionStore } from './store';
import { AccessTokenVault } from './vault';
import type { AccessCredential } from './vault';
import { expiryOf } from './vault';

export type SessionRuntime = {
  readonly store: SessionStore;
  readonly client: ApiClient;
  readonly vault: AccessTokenVault;
  readonly auth: AnonymousAuth;
  readonly renewal: TokenRenewal;
};

/**
 * Assemble le coffre, le client HTTP et le magasin de session.
 *
 * L'ordre de construction n'est pas arbitraire : `auth` ne dépend de rien, le
 * coffre lui emprunte son `refresh`, le client emprunte le coffre, et le
 * magasin les emprunte tous. La seule dépendance en sens inverse — le coffre
 * devant prévenir le magasin qu'il a perdu la session — passe par une
 * indirection, résolue après coup.
 *
 * Rendu par une fabrique et non par un module à effet de bord : les tests en
 * construisent un par cas, avec leur propre `fetch`, sans se marcher dessus.
 */
export function createSessionRuntime(options: {
  readonly baseUrl: string;
  readonly fetch?: typeof fetch;
}): SessionRuntime {
  const auth = createAnonymousAuth(options);

  let notifyLost: () => void = () => {};
  let reschedule: (credential: AccessCredential | null) => void = () => {};

  const vault = new AccessTokenVault({
    renew: async () => {
      const response = await auth.refresh();
      if (response === null) return null;
      return {
        token: response.accessToken,
        expiresAt: expiryOf(response.accessTokenExpiresAt),
      };
    },
    onLost: () => {
      notifyLost();
    },
    // Chaque nouveau jeton reprogramme son propre remplacement : c'est la
    // boucle du rafraîchissement anticipé, et elle s'arrête d'elle-même quand
    // le coffre se vide (`null`).
    onChange: (credential) => {
      reschedule(credential);
    },
  });

  const renewal = new TokenRenewal({ renew: () => vault.renew() });
  reschedule = (credential) => {
    renewal.schedule(credential);
  };

  const client = new ApiClient({
    baseUrl: options.baseUrl,
    vault,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });

  const store = createSessionStore({ auth, vault, client });
  notifyLost = () => {
    store.getState().signalLost();
  };

  return { store, client, vault, auth, renewal };
}
