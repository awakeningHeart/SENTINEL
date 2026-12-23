import { parseEnv } from '@sentinel/shared';
import { z } from 'zod';

/**
 * `z.url()` seul ne suffit pas : `new URL('localhost:8080')` est valide au
 * sens de la spécification (schéma `localhost:`, chemin `8080`). Sans
 * contrainte de protocole, une adresse mal saisie passerait silencieusement
 * et ne casserait qu'à la première requête.
 */
const httpUrl = () => z.url({ protocol: /^https?$/ });

const schema = z.object({
  /** URL de l'API REST, telle que joignable depuis le navigateur du poste. */
  NEXT_PUBLIC_API_URL: httpUrl().default('http://localhost:4000'),

  /** Socket.IO. Généralement la même origine que l'API. */
  NEXT_PUBLIC_SOCKET_URL: httpUrl().default('http://localhost:4000'),

  /*
   * Le serveur de tuiles ne figure pas ici, et ce n'est pas un oubli.
   *
   * Le navigateur ne le joint jamais directement : il demande `/tiles/…` sur
   * sa propre origine, que `next.config.ts` réachemine côté serveur vers
   * `TILES_UPSTREAM_URL`. Une variable `NEXT_PUBLIC_TILES_URL` publierait
   * dans le bundle une adresse interne dont le navigateur n'a aucun usage —
   * et laisserait croire qu'il s'y adresse, alors que la CSP
   * `default-src 'self'` de SECURITY.md §4 le lui interdit.
   */
});

/**
 * Les variables sont listées une par une, littéralement.
 *
 * Next.js n'inline dans le bundle navigateur que les `process.env.NEXT_PUBLIC_*`
 * qu'il voit écrites en toutes lettres : un accès dynamique ou un spread de
 * `process.env` produirait `undefined` côté client.
 */
const source = {
  NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL,
  NEXT_PUBLIC_SOCKET_URL: process.env.NEXT_PUBLIC_SOCKET_URL,
};

export const env = parseEnv('web', schema, source);
export type Env = typeof env;
