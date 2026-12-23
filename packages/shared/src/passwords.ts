// Politique de mot de passe (SECURITY.md §1) : 12 caractères minimum et refus
// des mots de passe compromis courants.
//
// Portée honnête de ce fichier : il écarte les mots de passe qu'un attaquant
// essaie **en premier**, pas ceux qu'il finira par trouver. La liste embarquée
// tient en quelques dizaines de racines ; un déploiement réel branche ici la
// liste complète de Have I Been Pwned (plus de 800 millions d'empreintes),
// interrogée localement puisque le poste n'a pas d'accès Internet. Le point
// d'entrée est fait pour ça : une seule fonction à remplacer.
//
// Aucune dépendance à Node : `apps/web` valide la saisie avec le même schéma
// que le serveur, ce qui donne un message d'erreur immédiat sans dupliquer la
// règle.

import { z } from 'zod';

/** SECURITY.md §1. En dessous, le hachage argon2id ne rattrape rien. */
export const PASSWORD_MIN_LENGTH = 12;

/**
 * Plafond. Argon2id hache une entrée de n'importe quelle taille, mais rien
 * n'oblige à lui laisser mouliner un mégaoctet envoyé par un anonyme sur la
 * route de connexion.
 */
export const PASSWORD_MAX_LENGTH = 128;

/**
 * Nombre minimal de caractères distincts.
 *
 * `azertyazerty` fait douze caractères et ne vaut rien. Un compte de longueur
 * seul se satisfait de la répétition ; celui-ci ne s'en satisfait pas.
 */
export const PASSWORD_MIN_DISTINCT_CHARS = 6;

/**
 * Racines des mots de passe les plus courants.
 *
 * Écrites en clair ici, mais **comparées sous forme réduite** (voir
 * `reductions`) : `Password2024` et `P@ssw0rd-123` se ramènent tous deux à la
 * réduction de `password`. Sans cette étape, une liste de mots de passe courts
 * n'écarterait rien du tout — le minimum de douze caractères les exclut déjà
 * tous, et l'utilisateur contourne la règle en ajoutant l'année en cours.
 */
const COMMON_PASSWORDS: readonly string[] = [
  // Anglais, tête de toutes les fuites publiques.
  'password',
  'passw0rd',
  'letmein',
  'welcome',
  'monkey',
  'dragon',
  'sunshine',
  'princess',
  'football',
  'baseball',
  'superman',
  'batman',
  'iloveyou',
  'trustno',
  'whatever',
  'freedom',
  'starwars',
  'computer',
  'internet',
  'shadow',
  'master',
  'ninja',
  'access',
  'secret',
  'changeme',
  'default',
  'temporary',
  'qwerty',
  'qwertyuiop',
  'asdfgh',
  'zxcvbn',
  // Dispositions de clavier françaises — la liste anglophone les manque.
  'azerty',
  'azertyuiop',
  'qsdfgh',
  'wxcvbn',
  'motdepasse',
  'bonjour',
  'soleil',
  'chouchou',
  'coucou',
  'jetaime',
  'nicolas',
  'camille',
  'chocolat',
  'liberte',
  'bienvenue',
  'administrateur',
  // Vocabulaire du domaine : le premier essai d'un attaquant qui sait devant
  // quel système il se trouve.
  'sentinel',
  'sentinelle',
  'gendarmerie',
  'commandement',
  'operateur',
  'operationnel',
  'vehicule',
  'terminal',
  'admin',
  'administrator',
  'niamey',
  'tillaberi',
];

/** Substitutions de caractères les plus employées pour maquiller un mot. */
const LEET: Record<string, string> = {
  '@': 'a',
  '4': 'a',
  '3': 'e',
  '1': 'i',
  '!': 'i',
  '0': 'o',
  '5': 's',
  $: 's',
  '7': 't',
};

/**
 * Efface ce qui distingue deux écritures d'un même mot : les lettres doublées
 * (`Passsssword`) et la répétition d'un motif entier (`azertyazerty`).
 *
 * Appliqué des deux côtés de la comparaison — aux saisies comme aux racines —
 * sans quoi `password` réduit à `pasword` ne se reconnaîtrait plus lui-même.
 */
function collapse(letters: string): string {
  return letters.replace(/(.)\1+/g, '$1').replace(/^(.+?)\1+$/, '$1');
}

/**
 * Formes comparables d'un secret.
 *
 * Deux, et pas une seule, parce qu'un chiffre est ambigu : le `0` de
 * `passw0rd` remplace un `o`, celui de `Password2024` fait partie d'une année.
 * Une réduction unique trancherait mal dans un cas sur deux. On produit donc
 * la variante **littérale** (chiffres et ponctuation retirés) et la variante
 * **substituée** (`0`→`o` d'abord), et un mot de passe est écarté si l'une ou
 * l'autre correspond.
 *
 * Exportée pour être éprouvée directement : c'est cette fonction, et non la
 * liste, qui détermine si la politique mord réellement.
 */
export function reductions(secret: string): readonly string[] {
  // Les décorations de tête et de queue — `2024`, `-123`, `!!` — sont retirées
  // avant tout le reste. Sans cela, la variante substituée les traduirait en
  // lettres (`-123` → `ie`) et collerait à la racine une queue qui l'empêche
  // d'être reconnue : c'est précisément la forme qu'un utilisateur produit
  // pour satisfaire un minimum de longueur.
  const core = secret
    .toLowerCase()
    .replace(/^[^a-z]+/, '')
    .replace(/[^a-z]+$/, '');

  const literal = collapse(core.replace(/[^a-z]/g, ''));
  const substituted = collapse(
    core.replace(/[@43!105$7]/g, (char) => LEET[char] ?? char).replace(/[^a-z]/g, ''),
  );

  return literal === substituted ? [literal] : [literal, substituted];
}

/** Racines réduites, calculées une fois au chargement du module. */
const COMMON_ROOTS: ReadonlySet<string> = new Set(
  COMMON_PASSWORDS.flatMap((password) => reductions(password)),
);

/** Motif exclu et raison, ou `null` si le mot de passe passe la politique. */
export type PasswordRejection =
  | { reason: 'TOO_SHORT' }
  | { reason: 'TOO_LONG' }
  | { reason: 'TOO_FEW_DISTINCT' }
  | { reason: 'COMMON' }
  | { reason: 'CONTAINS_USERNAME' };

/**
 * Applique la politique.
 *
 * Le nom de connexion est un paramètre parce qu'un mot de passe contenant
 * l'identifiant du compte est deviné avant tous les autres, et qu'aucune liste
 * générique ne peut le prévoir.
 */
export function checkPassword(password: string, username?: string): PasswordRejection | null {
  if (password.length < PASSWORD_MIN_LENGTH) return { reason: 'TOO_SHORT' };
  if (password.length > PASSWORD_MAX_LENGTH) return { reason: 'TOO_LONG' };

  if (new Set(password).size < PASSWORD_MIN_DISTINCT_CHARS) {
    return { reason: 'TOO_FEW_DISTINCT' };
  }

  const reduced = reductions(password);

  if (username !== undefined && username.length >= 4) {
    // Le nom de connexion est réduit comme le mot de passe, et les deux
    // variantes sont croisées : `commandant` se retrouve dans
    // `C0mm4nd4nt-Zephyr`.
    const reducedUsername = reductions(username).filter((form) => form.length >= 4);

    if (reducedUsername.some((user) => reduced.some((form) => form.includes(user)))) {
      return { reason: 'CONTAINS_USERNAME' };
    }
  }

  if (reduced.some((form) => COMMON_ROOTS.has(form))) return { reason: 'COMMON' };

  return null;
}

/** Message rendu à l'utilisateur. Explique la règle sans souffler de réponse. */
const REJECTION_MESSAGES: Record<PasswordRejection['reason'], string> = {
  TOO_SHORT: `mot de passe trop court : ${PASSWORD_MIN_LENGTH} caractères au minimum`,
  TOO_LONG: `mot de passe trop long : ${PASSWORD_MAX_LENGTH} caractères au maximum`,
  TOO_FEW_DISTINCT: `mot de passe trop répétitif : ${PASSWORD_MIN_DISTINCT_CHARS} caractères distincts au minimum`,
  COMMON: 'mot de passe trop courant : il figure parmi les premiers essayés',
  CONTAINS_USERNAME: 'mot de passe contenant le nom de connexion',
};

export function rejectionMessage(rejection: PasswordRejection): string {
  return REJECTION_MESSAGES[rejection.reason];
}

/**
 * Schéma d'un mot de passe **nouveau**.
 *
 * Le nom de connexion étant nécessaire au contrôle, le schéma est construit
 * pour un compte donné plutôt que déclaré une fois pour toutes.
 *
 * À ne jamais employer pour valider un mot de passe *soumis à la connexion* :
 * un ancien compte peut porter un secret qui ne satisfait plus la politique du
 * jour, et le refuser à l'entrée indiquerait à un attaquant que le mot de
 * passe essayé est hors politique — donc que les autres ne le sont pas.
 */
export function createNewPasswordSchema(username?: string) {
  return z.string().superRefine((value, ctx) => {
    const rejection = checkPassword(value, username);
    if (rejection) {
      ctx.addIssue({ code: 'custom', message: rejectionMessage(rejection) });
    }
  });
}
