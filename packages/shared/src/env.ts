import type { z } from 'zod';

/**
 * Erreur de configuration.
 *
 * Ne porte que des **noms** de variables, jamais leurs valeurs : un message
 * d'erreur finit dans un journal, et un journal finit par être lu
 * (SECURITY.md §5).
 */
export class EnvError extends Error {
  readonly variables: readonly string[];

  constructor(appName: string, variables: readonly string[], details: string) {
    super(
      `[${appName}] Configuration d'environnement invalide.\n${details}\n` +
        `Voir .env.example pour la liste attendue.`,
    );
    this.name = 'EnvError';
    this.variables = variables;
  }
}

/**
 * Valide `process.env` contre un schéma Zod.
 *
 * Échoue bruyamment et immédiatement : une application qui démarre à moitié
 * configurée est plus dangereuse qu'une application qui refuse de démarrer.
 *
 * @param appName Nom de l'application, pour situer l'erreur.
 * @param schema  Schéma Zod décrivant les variables attendues.
 * @param source  Source des variables. Doit être fournie explicitement côté
 *                navigateur, où `process.env` n'est pas énumérable.
 */
export function parseEnv<T extends z.ZodType>(
  appName: string,
  schema: T,
  source: unknown = process.env,
): z.infer<T> {
  const result = schema.safeParse(source);

  if (!result.success) {
    const names = result.error.issues.map((issue) => issue.path.join('.') || '(racine)');
    const details = result.error.issues
      .map((issue, i) => `  - ${names[i] ?? '(racine)'} : ${issue.message}`)
      .join('\n');

    throw new EnvError(appName, names, details);
  }

  return result.data;
}
