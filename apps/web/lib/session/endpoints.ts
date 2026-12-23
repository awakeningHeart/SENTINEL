import { authResponseSchema, meResponseSchema } from '@sentinel/shared';
import type { AuthResponse, LoginInput, MeResponse } from '@sentinel/shared';

import type { ApiClient } from '../api/client';
import { ApiError, NetworkError, apiErrorFrom } from '../api/errors';

export type AnonymousOptions = {
  readonly baseUrl: string;
  readonly fetch?: typeof fetch;
};

/**
 * Appels d'authentification qui ne portent **pas** de jeton.
 *
 * Ils n'utilisent pas `ApiClient`, et ce n'est pas une redite : le client
 * demande son jeton au coffre, et le coffre l'obtient précisément en appelant
 * `refresh`. Les faire passer par lui fermerait le cycle sur lui-même.
 *
 * Leur seule pièce d'identité est le cookie de rafraîchissement, `httpOnly`,
 * envoyé par le navigateur sans que l'application le voie jamais.
 */
export function createAnonymousAuth(options: AnonymousOptions) {
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  const base = options.baseUrl.replace(/\/+$/, '');

  async function call(path: string, body?: unknown): Promise<Response> {
    try {
      return await fetchImpl(`${base}${path}`, {
        method: 'POST',
        credentials: 'include',
        ...(body === undefined
          ? {}
          : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      });
    } catch (cause) {
      throw new NetworkError(`serveur injoignable (${path})`, cause);
    }
  }

  async function session(path: string, body?: unknown): Promise<AuthResponse> {
    const response = await call(path, body);
    if (!response.ok) throw await apiErrorFrom(response);

    const parsed = authResponseSchema.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success) {
      throw new ApiError(response.status, 'INTERNAL', `réponse inattendue de ${path}`);
    }

    return parsed.data;
  }

  return {
    login: (input: LoginInput): Promise<AuthResponse> => session('/auth/login', input),

    /**
     * Rejoue le cookie de rafraîchissement.
     *
     * Rend `null` — et non une erreur — quand le serveur refuse : « pas de
     * session » est une réponse ordinaire au premier chargement d'un onglet,
     * pas un incident. Une panne réseau, elle, reste une erreur : confondre
     * les deux déconnecterait l'opérateur au premier hoquet du lien.
     */
    async refresh(): Promise<AuthResponse | null> {
      try {
        return await session('/auth/refresh');
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) return null;
        throw error;
      }
    },

    /**
     * Ferme la session côté serveur.
     *
     * N'échoue jamais du point de vue de l'appelant : le jeton local est
     * oublié quoi qu'il arrive, et une déconnexion qui resterait bloquée parce
     * que le serveur ne répond pas serait le pire des comportements — l'écran
     * reste ouvert sur des données que l'opérateur voulait justement quitter.
     */
    async logout(): Promise<void> {
      try {
        await call('/auth/logout');
      } catch {
        /* volontairement ignoré */
      }
    },
  };
}

export type AnonymousAuth = ReturnType<typeof createAnonymousAuth>;

/** Identité et portée, telles que le serveur les calcule à cet instant. */
export function fetchMe(client: ApiClient, signal?: AbortSignal): Promise<MeResponse> {
  return client.request('/auth/me', {
    schema: meResponseSchema,
    ...(signal ? { signal } : {}),
  });
}

/**
 * Change le mot de passe du compte connecté.
 *
 * Authentifiée, donc passée par le client : c'est la seule route `/auth` qui
 * exige un jeton. Le serveur répond 204 puis **révoque toutes les sessions**,
 * celle-ci comprise (SECURITY.md §1) — l'appelant doit oublier la sienne et
 * renvoyer à l'écran de connexion.
 */
export function changePassword(
  client: ApiClient,
  input: { readonly currentPassword: string; readonly newPassword: string },
): Promise<unknown> {
  return client.request('/auth/change-password', { method: 'POST', body: input });
}
