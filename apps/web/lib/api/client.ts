import type { z } from 'zod';

import type { AccessTokenVault } from '../session/vault';
import { ApiError, NetworkError, apiErrorFrom } from './errors';

export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'DELETE';

export type RequestOptions = {
  readonly method?: HttpMethod;
  readonly body?: unknown;
  readonly query?: Readonly<Record<string, string | number | boolean | undefined>>;
  readonly signal?: AbortSignal;
  /**
   * Requête sans jeton : connexion, rafraîchissement.
   *
   * Sans ce drapeau, `POST /auth/login` demanderait un jeton au coffre, qui
   * tenterait un rafraîchissement pour l'obtenir — depuis l'écran de
   * connexion, c'est-à-dire précisément là où il n'y a pas de session.
   */
  readonly anonymous?: boolean;
};

export type ClientOptions = {
  readonly baseUrl: string;
  readonly vault: AccessTokenVault;
  /** Injectable pour les tests ; `globalThis.fetch` en fonctionnement. */
  readonly fetch?: typeof fetch;
};

/**
 * Nom de fichier d'un en-tête `Content-Disposition`.
 *
 * Deux formes coexistent (RFC 6266) : `filename="…"` en ASCII et `filename*=`
 * encodé, que les serveurs ajoutent pour les caractères accentués. La seconde
 * est lue en premier quand elle est là, parce qu'elle est la plus fidèle.
 *
 * `null` quand l'en-tête manque ou ne se lit pas : l'appelant retombe alors sur
 * un nom construit localement. Un téléchargement sans nom vaut mieux qu'un
 * téléchargement refusé.
 */
export function filenameFrom(header: string | null): string | null {
  if (header === null) return null;

  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (encoded?.[1] !== undefined) {
    try {
      return decodeURIComponent(encoded[1].trim());
    } catch {
      // En-tête mal encodé : on tente la forme simple plutôt que d'échouer.
    }
  }

  const plain = /filename="?([^";]+)"?/i.exec(header);

  return plain?.[1]?.trim() ?? null;
}

/** Réponse sans corps (204). */
const NO_CONTENT = 204;

function buildUrl(baseUrl: string, path: string, query: RequestOptions['query']): string {
  const url = new URL(path.replace(/^\/+/, ''), `${baseUrl.replace(/\/+$/, '')}/`);

  for (const [key, value] of Object.entries(query ?? {})) {
    if (value === undefined) continue;
    url.searchParams.set(key, String(value));
  }

  return url.toString();
}

/**
 * Client HTTP de l'application.
 *
 * Il porte trois responsabilités, et pas une de plus : joindre le jeton,
 * traduire une réponse en échec en `ApiError`, et rejouer **une seule fois**
 * une requête dont le jeton venait d'expirer.
 *
 * Ce qu'il ne fait pas : mémoriser les réponses (c'est TanStack Query),
 * décider d'une redirection (c'est la garde de session), afficher quoi que ce
 * soit.
 */
export class ApiClient {
  private readonly baseUrl: string;
  private readonly vault: AccessTokenVault;
  private readonly fetchImpl: typeof fetch;

  constructor(options: ClientOptions) {
    this.baseUrl = options.baseUrl;
    this.vault = options.vault;
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  }

  /**
   * Exécute une requête et rend le corps analysé.
   *
   * `schema` est facultatif : toutes les routes n'ont pas encore de schéma
   * partagé. Là où il existe, la réponse est validée — une réponse au bon
   * statut mais à la mauvaise forme est une panne, et il vaut mieux la voir
   * au moment où elle arrive.
   */
  async request<T>(
    path: string,
    options: RequestOptions & { readonly schema: z.ZodType<T> },
  ): Promise<T>;
  async request(path: string, options?: RequestOptions): Promise<unknown>;
  async request<T>(
    path: string,
    options: RequestOptions & { readonly schema?: z.ZodType<T> } = {},
  ): Promise<unknown> {
    const response = await this.send(path, options, false);

    if (response.status === NO_CONTENT) return undefined;

    const payload: unknown = await response.json().catch(() => undefined);
    if (options.schema === undefined) return payload;

    const parsed = options.schema.safeParse(payload);
    if (!parsed.success) {
      throw new ApiError(
        response.status,
        'INTERNAL',
        `réponse inattendue de ${path}`,
        parsed.error,
      );
    }

    return parsed.data;
  }

  /**
   * Récupère un fichier plutôt qu'un corps JSON.
   *
   * L'export d'historique est un flux : le serveur pousse des tranches dès la
   * première ligne lue en base, avec un `Content-Disposition` qui porte le nom
   * du fichier. Il ne peut donc pas passer par `request`, qui analyse du JSON —
   * et il ne peut pas non plus être ouvert par un simple lien : un `<a href>`
   * ne porte pas l'en-tête `Authorization`, et mettre le jeton dans l'URL le
   * ferait atterrir dans les journaux du proxy et l'historique du navigateur
   * (SECURITY.md §1).
   *
   * Le nom vient du serveur, jamais du client : c'est lui qui connaît
   * l'indicatif du véhicule et les bornes réellement appliquées à la fenêtre.
   */
  async download(
    path: string,
    options: RequestOptions = {},
  ): Promise<{ readonly blob: Blob; readonly filename: string | null }> {
    const response = await this.send(path, options, false);

    return {
      blob: await response.blob(),
      filename: filenameFrom(response.headers.get('Content-Disposition')),
    };
  }

  private async send(path: string, options: RequestOptions, isRetry: boolean): Promise<Response> {
    const anonymous = options.anonymous === true;
    const token = anonymous ? null : await this.vault.token();

    if (!anonymous && token === null) {
      // Aucun jeton et aucun moyen d'en obtenir : inutile de partir sur le
      // réseau pour se faire répondre 401. L'erreur est celle que la garde de
      // session sait interpréter.
      throw new ApiError(401, 'UNAUTHENTICATED', 'session absente ou expirée');
    }

    const headers = new Headers();
    if (token !== null) headers.set('Authorization', `Bearer ${token}`);
    if (options.body !== undefined) headers.set('Content-Type', 'application/json');

    let response: Response;
    try {
      response = await this.fetchImpl(buildUrl(this.baseUrl, path, options.query), {
        method: options.method ?? 'GET',
        headers,
        // Nécessaire au cookie de rafraîchissement, que le navigateur ne joint
        // pas à une requête inter-origine sans cela. Il ne part de toute façon
        // que vers `/auth`, son chemin (SECURITY.md §1).
        credentials: 'include',
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
        ...(options.signal ? { signal: options.signal } : {}),
      });
    } catch (cause) {
      // Une requête annulée n'est pas une panne réseau : elle est demandée par
      // l'application elle-même (démontage d'un composant, filtre changé).
      if (cause instanceof DOMException && cause.name === 'AbortError') throw cause;
      throw new NetworkError(`serveur injoignable (${path})`, cause);
    }

    if (response.ok) return response;

    const error = await apiErrorFrom(response);

    /*
     * Un seul nouvel essai, et seulement sur `TOKEN_EXPIRED`.
     *
     * Le serveur distingue `TOKEN_EXPIRED` (jeton bon, mais périmé) de
     * `UNAUTHENTICATED` (jeton absent, faux, ou session révoquée). Rejouer
     * sur le second boucle : le rafraîchissement échouera pour la même
     * raison. Rejouer une seule fois, aussi — si un jeton fraîchement obtenu
     * se fait répondre « expiré », l'horloge du poste est fausse, et la
     * boucle serait infinie.
     */
    if (error.code === 'TOKEN_EXPIRED' && !isRetry && options.anonymous !== true) {
      const renewed = await this.vault.renew();
      if (renewed !== null) return this.send(path, options, true);
    }

    throw error;
  }
}
