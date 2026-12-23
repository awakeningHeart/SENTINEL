// Hachage des secrets et génération des clés de terminal.
//
// Point d'entrée séparé de `@sentinel/shared` (`@sentinel/shared/crypto`), et
// pas ré-exporté depuis `index.ts` : `apps/web` dépend de ce paquet, et rien
// de tout cela n'a sa place dans un bundle navigateur.
//
// Les paramètres argon2id de SECURITY.md §1 n'existent qu'ici. Le seed, la
// vérification des mots de passe (phase 2) et celle des clés de terminal
// (phase 1.5) les partagent : trois copies dériveraient, et c'est toujours la
// copie la plus faible qui finit en production.

import { randomBytes } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import type { Algorithm } from '@node-rs/argon2';

/**
 * `Algorithm.Argon2id`.
 *
 * La bibliothèque n'expose cette énumération qu'en `const enum`, inaccessible
 * sous `verbatimModuleSyntax` : la valeur est reprise ici, contrainte au type
 * d'origine — une renumérotation en amont ne passerait donc pas inaperçue.
 * Elle est écrite explicitement plutôt que laissée au défaut de la
 * bibliothèque : l'algorithme est imposé par SECURITY.md §1, pas hérité.
 */
const ARGON2ID = 2 satisfies Algorithm;

/**
 * SECURITY.md §1 : `memoryCost` ≥ 19 MiB, `timeCost` ≥ 2, `parallelism` 1.
 * Exporté pour être vérifiable par un test, pas pour être ajusté à l'usage.
 */
export const ARGON2_OPTIONS = {
  algorithm: ARGON2ID,
  /** 19 MiB, exprimé en Kio comme l'attend argon2. */
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

/** Longueur du préfixe conservé en clair pour identifier une clé (SECURITY.md §2). */
export const DEVICE_KEY_PREFIX_LENGTH = 8;

/** Entropie d'une clé de terminal : 256 bits, comme l'exige SECURITY.md §2. */
const DEVICE_KEY_BYTES = 32;

/**
 * Hache un secret — mot de passe utilisateur ou clé de terminal.
 *
 * Le sel est tiré au hasard par argon2 et fait partie de l'empreinte : deux
 * appels sur le même secret ne donnent jamais le même résultat.
 */
export function hashSecret(secret: string): Promise<string> {
  return hash(secret, ARGON2_OPTIONS);
}

/**
 * Compare un secret à une empreinte.
 *
 * Ne renvoie jamais d'exception sur une empreinte illisible : une ligne
 * corrompue en base doit se traduire par un refus d'authentification, pas par
 * une erreur 500 qui signale à l'appelant que ce compte est particulier.
 */
export async function verifySecret(digest: string, secret: string): Promise<boolean> {
  try {
    return await verify(digest, secret, ARGON2_OPTIONS);
  } catch {
    return false;
  }
}

/**
 * Tire une clé de terminal et son préfixe.
 *
 * La clé complète n'est affichée qu'une fois, à la création (SECURITY.md §2) :
 * seuls l'empreinte et le préfixe sont conservés. `base64url` évite tout
 * caractère à échapper dans un en-tête HTTP.
 */
export function generateDeviceKey(): { key: string; prefix: string } {
  const key = randomBytes(DEVICE_KEY_BYTES).toString('base64url');

  return { key, prefix: key.slice(0, DEVICE_KEY_PREFIX_LENGTH) };
}

/**
 * Tire un mot de passe provisoire, pour un compte créé ou réinitialisé
 * (TASKS.md 7.13).
 *
 * Seize caractères `base64url` : bien au-delà des douze exigés par la politique
 * (`checkPassword`), sans caractère qui se recopie mal — ni ambiguïté entre le
 * texte affiché à l'administrateur et ce qu'il dictera à son destinataire.
 *
 * Il est **imposé au changement** dès la première connexion : ce secret voyage
 * par un canal que le système ne maîtrise pas — un écran lu à voix haute, un
 * papier —, et sa seule vertu est de n'être utilisable qu'une fois.
 */
export function generateTemporaryPassword(): string {
  return randomBytes(12).toString('base64url');
}
