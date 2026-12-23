// Signature et vérification des jetons (TASKS.md 2.1).
//
// `jose` plutôt qu'une signature écrite à la main : la vérification d'un JWT
// n'est pas une comparaison de HMAC, c'est une liste de pièges — confusion
// d'algorithme (`alg: none`, RS256 accepté sur une clé HMAC), fenêtre de
// tolérance d'horloge, comparaison en temps constant, encodage `base64url`
// strict. `jose` n'a aucune dépendance transitive et s'appuie sur la
// cryptographie de Node (dépendance hors §3, signalée).
//
// HS256 et non une paire de clés : un seul service signe et vérifie. Une
// signature asymétrique n'a d'intérêt que lorsqu'un tiers doit vérifier sans
// pouvoir émettre, ce qui n'est le cas d'aucun composant de SENTINEL.
//
// L'algorithme est **imposé à la vérification** (`algorithms: ['HS256']`), pas
// lu dans l'en-tête du jeton. C'est la protection contre la confusion
// d'algorithme, et elle doit être explicite.

import { randomUUID } from 'node:crypto';

import { accessClaimsSchema, refreshClaimsSchema } from '@sentinel/shared';
import type { AccessClaims, RefreshClaims, SessionUser } from '@sentinel/shared';
import { SignJWT, jwtVerify, errors as joseErrors } from 'jose';

const ALGORITHM = 'HS256';

/** Émetteur et destinataire. Vérifiés, pour qu'un jeton d'un autre système ne passe pas. */
const ISSUER = 'sentinel';
const AUDIENCE = 'sentinel-console';

/** Motif du rejet. Distingué pour le journal et pour le code renvoyé au client. */
export type TokenFailure = 'EXPIRED' | 'INVALID';

export type VerifyResult<T> = { ok: true; claims: T } | { ok: false; reason: TokenFailure };

export type IssuedToken = { token: string; expiresAt: Date };

export type TokenService = {
  signAccess(user: SessionUser): Promise<IssuedToken>;
  signRefresh(input: { userId: string; jti: string; familyId: string }): Promise<IssuedToken>;
  verifyAccess(token: string): Promise<VerifyResult<AccessClaims>>;
  verifyRefresh(token: string): Promise<VerifyResult<RefreshClaims>>;
  /** Identifiant d'un jeton ou d'une famille. Isolé ici pour être remplaçable en test. */
  newId(): string;
};

export type TokenServiceOptions = {
  secret: string;
  accessTtlMinutes: number;
  refreshTtlDays: number;
  /** Horloge injectable : un test doit pouvoir franchir une expiration sans attendre. */
  now?: () => Date;
  newId?: () => string;
};

export function createTokenService(options: TokenServiceOptions): TokenService {
  const key = new TextEncoder().encode(options.secret);
  const now = options.now ?? ((): Date => new Date());
  const newId = options.newId ?? randomUUID;

  const accessTtlMs = options.accessTtlMinutes * 60_000;
  const refreshTtlMs = options.refreshTtlDays * 24 * 60 * 60_000;

  async function sign(payload: Record<string, unknown>, ttlMs: number): Promise<IssuedToken> {
    const issuedAt = now();
    const expiresAt = new Date(issuedAt.getTime() + ttlMs);

    const token = await new SignJWT(payload)
      .setProtectedHeader({ alg: ALGORITHM })
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      // Les dates sont posées explicitement à partir de l'horloge injectée :
      // `jose` prendrait sinon `Date.now()`, et un test qui déplace le temps
      // signerait des jetons datés d'aujourd'hui.
      .setIssuedAt(issuedAt)
      .setExpirationTime(expiresAt)
      .sign(key);

    return { token, expiresAt };
  }

  /**
   * Vérifie la signature, puis **valide la charge utile par son schéma Zod**.
   *
   * Les deux étapes sont nécessaires et ne disent pas la même chose : la
   * signature prouve que le jeton vient de nous, le schéma prouve qu'il a la
   * forme attendue. Un jeton de rafraîchissement porte notre signature ; c'est
   * `typ: 'access'` qui l'empêche de servir de jeton d'accès.
   */
  async function verify<T>(
    token: string,
    schema: { safeParse(value: unknown): { success: boolean; data?: T } },
  ): Promise<VerifyResult<T>> {
    try {
      const { payload } = await jwtVerify(token, key, {
        algorithms: [ALGORITHM],
        issuer: ISSUER,
        audience: AUDIENCE,
        // `jose` compare à l'horloge système ; l'horloge injectée sert de
        // référence pour que les tests de durée de vie restent déterministes.
        currentDate: now(),
        // Aucune tolérance d'horloge : émetteur et vérificateur sont le même
        // processus. En accorder une ne ferait que prolonger les jetons.
        clockTolerance: 0,
      });

      const parsed = schema.safeParse(payload);
      if (!parsed.success || parsed.data === undefined) return { ok: false, reason: 'INVALID' };

      return { ok: true, claims: parsed.data };
    } catch (error) {
      // L'expiration est le seul échec « normal » : le client sait qu'il doit
      // rafraîchir. Tout le reste est une anomalie et se traite pareillement,
      // sans en dire davantage à l'appelant.
      if (error instanceof joseErrors.JWTExpired) return { ok: false, reason: 'EXPIRED' };
      return { ok: false, reason: 'INVALID' };
    }
  }

  return {
    signAccess(user: SessionUser): Promise<IssuedToken> {
      return sign(
        {
          sub: user.id,
          typ: 'access',
          username: user.username,
          role: user.role,
          unitId: user.unitId,
          pwd: user.mustChangePassword,
        },
        accessTtlMs,
      );
    },

    signRefresh(input: { userId: string; jti: string; familyId: string }): Promise<IssuedToken> {
      return sign(
        { sub: input.userId, typ: 'refresh', jti: input.jti, fam: input.familyId },
        refreshTtlMs,
      );
    },

    verifyAccess: (token: string) => verify<AccessClaims>(token, accessClaimsSchema),
    verifyRefresh: (token: string) => verify<RefreshClaims>(token, refreshClaimsSchema),
    newId,
  };
}
