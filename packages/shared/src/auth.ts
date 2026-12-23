// Frontière d'authentification : schémas de saisie, forme d'un jeton, forme
// d'une session (TASKS.md 2.1).
//
// Un jeton d'accès est une donnée **entrante**, au même titre qu'un corps de
// requête : il arrive du client, et le fait qu'il soit signé prouve son
// origine, pas sa forme. Une signature valide portant un `role` inconnu ou un
// `sub` qui n'est pas un UUID doit être rejetée comme n'importe quelle entrée
// mal formée — d'où un schéma Zod ici plutôt qu'un `as` après décodage
//.

import { z } from 'zod';

import { ROLES } from './permissions';
import { createNewPasswordSchema, PASSWORD_MAX_LENGTH } from './passwords';

export const roleSchema = z.enum(ROLES);

/** Nom du cookie portant le jeton de rafraîchissement (SECURITY.md §1). */
export const REFRESH_COOKIE_NAME = 'sentinel_refresh';

/**
 * Chemin du cookie de rafraîchissement.
 *
 * Restreint aux routes d'authentification : le jeton long n'est alors pas
 * joint aux appels métier, où il n'a rien à faire et où une faille
 * d'échappement le rendrait lisible.
 */
export const REFRESH_COOKIE_PATH = '/auth';

/** Durées par défaut de SECURITY.md §1, surchargeables par l'environnement. */
export const ACCESS_TOKEN_TTL_MINUTES = 15;
export const REFRESH_TOKEN_TTL_DAYS = 7;

/** Verrouillage de compte : 5 échecs → 15 minutes (SECURITY.md §1). */
export const LOCKOUT_THRESHOLD = 5;
export const LOCKOUT_MINUTES = 15;

/**
 * Identifiants de connexion.
 *
 * Volontairement permissif sur la forme : c'est la recherche en base qui
 * tranche, pas le schéma. Un refus fondé sur la syntaxe se distinguerait d'un
 * refus fondé sur le mot de passe, et cette différence suffirait à trier les
 * noms de connexion plausibles.
 *
 * Le nom est normalisé (espaces retirés, minuscules) : `Admin ` et `admin`
 * désignent le même compte, et laisser les deux formes atteindre la base
 * créerait deux compteurs de verrouillage pour un seul utilisateur.
 */
export const loginSchema = z
  .object({
    username: z.string().trim().toLowerCase().min(1).max(64),
    password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
  })
  .strict();

export type LoginInput = z.infer<typeof loginSchema>;

/**
 * Changement de mot de passe.
 *
 * L'ancien est exigé même lorsque le changement est imposé à la première
 * connexion : le jeton d'accès peut avoir été volé, le secret courant non.
 *
 * Construit pour un compte donné, parce que la politique refuse un mot de
 * passe contenant le nom de connexion (SECURITY.md §1).
 */
export function createChangePasswordSchema(username?: string) {
  return z
    .object({
      currentPassword: z.string().min(1).max(PASSWORD_MAX_LENGTH),
      newPassword: createNewPasswordSchema(username),
    })
    .strict()
    .refine((input) => input.currentPassword !== input.newPassword, {
      message: 'le nouveau mot de passe doit différer du précédent',
      path: ['newPassword'],
    });
}

/**
 * Charge utile d'un jeton d'accès.
 *
 * Contient strictement ce qui permet de décider sans requête : identité, rôle,
 * unité de rattachement. Pas la liste des unités visibles — elle se recalcule
 * côté serveur (`visibleUnitIds`) et changerait au gré des réorganisations,
 * alors qu'un jeton reste valide quinze minutes. Un jeton qui transporterait
 * sa propre portée serait une autorisation figée que l'on ne peut plus
 * restreindre.
 *
 * `pwd` signale un compte devant changer de mot de passe : le middleware
 * d'authentification lui refuse tout sauf les routes `/auth`.
 */
export const accessClaimsSchema = z
  .object({
    /** Identifiant de l'utilisateur. */
    sub: z.uuid(),
    /** Type de jeton — un jeton de rafraîchissement ne doit jamais passer ici. */
    typ: z.literal('access'),
    username: z.string().min(1),
    role: roleSchema,
    unitId: z.uuid(),
    pwd: z.boolean(),
    /** Émission et expiration, en secondes epoch. Posées et vérifiées par `jose`. */
    iat: z.number().int().optional(),
    exp: z.number().int().optional(),
  })
  // Non `strict()` : `jose` ajoute ses propres revendications (`iss`, `aud`),
  // et un jeton refusé pour un champ en trop serait un refus incompréhensible.
  .loose();

export type AccessClaims = z.infer<typeof accessClaimsSchema>;

/**
 * Charge utile d'un jeton de rafraîchissement.
 *
 * `fam` identifie la famille de jetons issue d'une même connexion, `jti` ce
 * jeton précis. La rotation remplace `jti` en conservant `fam` ; rejouer un
 * `jti` déjà consommé révoque la famille entière (SECURITY.md §1).
 */
export const refreshClaimsSchema = z
  .object({
    sub: z.uuid(),
    typ: z.literal('refresh'),
    jti: z.uuid(),
    fam: z.uuid(),
    iat: z.number().int().optional(),
    exp: z.number().int().optional(),
  })
  .loose();

export type RefreshClaims = z.infer<typeof refreshClaimsSchema>;

/**
 * Utilisateur tel que le voient les routes et le frontend.
 *
 * Ne porte jamais `passwordHash`, ni les compteurs de verrouillage : ce type
 * est sérialisé vers le client.
 */
export type SessionUser = {
  readonly id: string;
  readonly username: string;
  readonly fullName: string;
  readonly role: z.infer<typeof roleSchema>;
  readonly unitId: string;
  readonly mustChangePassword: boolean;
};

/**
 * Schéma de `SessionUser`.
 *
 * Une réponse du serveur n'est pas une donnée de confiance a priori — mais
 * elle traverse une frontière, et c'est sur elle que le
 * frontend décide quoi afficher et où rediriger. Un `role` inconnu (serveur
 * plus récent que le poste) doit être vu comme tel au moment où il arrive,
 * pas trois écrans plus loin sous la forme d'une navigation vide.
 *
 * Le type reste écrit à la main, et le schéma s'y conforme : c'est lui qui
 * porte les `readonly`, que `z.infer` ne sait pas produire.
 */
export const sessionUserSchema: z.ZodType<SessionUser> = z.object({
  id: z.uuid(),
  username: z.string().min(1),
  fullName: z.string(),
  role: roleSchema,
  unitId: z.uuid(),
  mustChangePassword: z.boolean(),
});

/**
 * Portée par unité, telle que le serveur l'a calculée (`visibleUnitIds`).
 *
 * Renvoyée au frontend pour ses **filtres**, jamais pour ses contrôles : elle
 * ne lui accorde rien, chaque requête étant refiltrée côté serveur
 * (SECURITY.md §3). Déclarée ici plutôt que dans `apps/api` depuis la phase 7,
 * les deux côtés lisant désormais la même forme.
 */
export type UnitScope =
  { readonly all: true } | { readonly all: false; readonly unitIds: readonly string[] };

export const unitScopeSchema: z.ZodType<UnitScope> = z.discriminatedUnion('all', [
  z.object({ all: z.literal(true) }),
  z.object({ all: z.literal(false), unitIds: z.array(z.uuid()) }),
]);

/** Réponse de `POST /auth/login` et de `POST /auth/refresh`. */
export type AuthResponse = {
  readonly user: SessionUser;
  readonly accessToken: string;
  /** Instant d'expiration du jeton d'accès, ISO 8601 UTC. */
  readonly accessTokenExpiresAt: string;
};

export const authResponseSchema: z.ZodType<AuthResponse> = z.object({
  user: sessionUserSchema,
  accessToken: z.string().min(1),
  accessTokenExpiresAt: z.iso.datetime(),
});

/** Réponse de `GET /auth/me` : l'identité et la portée qui en découle. */
export type MeResponse = {
  readonly user: SessionUser;
  readonly scope: UnitScope;
};

export const meResponseSchema: z.ZodType<MeResponse> = z.object({
  user: sessionUserSchema,
  scope: unitScopeSchema,
});
