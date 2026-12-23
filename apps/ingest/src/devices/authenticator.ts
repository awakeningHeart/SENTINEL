// Authentification d'un terminal par sa clé (SECURITY.md §2, ARCHITECTURE.md §2).
//
// Indépendant du transport : l'adaptateur HTTP l'appelle aujourd'hui, un
// adaptateur TCP binaire l'appellera demain sans rien changer ici.
//
// Deux hachages cohabitent, et pour de bonnes raisons :
//
//   - argon2id en base. Volontairement lent (19 MiB, 2 passes) : c'est ce qui
//     rend une base volée inexploitable.
//   - SHA-256 en mémoire, pour la clé du cache. Une clé de terminal fait
//     256 bits d'aléa — il n'y a rien à deviner par force brute, contrairement
//     à un mot de passe humain. Un hachage rapide suffit donc ici, et il évite
//     de conserver la clé en clair en mémoire.
//
// Sans ce cache, chaque trame coûterait un argon2id complet : à 12 terminaux
// émettant toutes les 10 s, le service passerait son temps à hacher.

import { createHash } from 'node:crypto';

import { verifySecret } from '@sentinel/shared/crypto';

/** SECURITY.md §2 : une clé révoquée est refusée en moins de 60 s. */
export const DEVICE_CACHE_TTL_MS = 60_000;

/**
 * Plafond du cache. Une clé inconnue y laisse aussi une trace — c'est ce qui
 * évite de refaire une requête en base à chaque tentative — mais un flot de
 * clés aléatoires ne doit pas pouvoir faire enfler la mémoire du service.
 */
const MAX_CACHE_ENTRIES = 5_000;

/**
 * Forme attendue d'une clé : le `base64url` produit par `generateDeviceKey`.
 * Filtre de premier tri, pas un contrôle de sécurité — il évite simplement
 * d'interroger la base pour un en-tête manifestement hors sujet.
 */
const KEY_SHAPE = /^[A-Za-z0-9_-]{20,200}$/;

/** Ce que l'authentification a besoin de savoir d'un terminal. */
export type DeviceRecord = {
  id: string;
  keyHash: string;
  isRevoked: boolean;
};

export type FindDeviceByPrefix = (prefix: string) => Promise<DeviceRecord | null>;

/**
 * Motif du refus. Conservé pour les journaux uniquement : la réponse renvoyée
 * au terminal est la même dans tous les cas, sans quoi elle indiquerait à un
 * attaquant lequel de ses préfixes correspond à un vrai terminal.
 */
export type AuthFailure = 'MISSING' | 'MALFORMED' | 'UNKNOWN' | 'REVOKED';

export type AuthResult =
  | { ok: true; deviceId: string; prefix: string }
  | { ok: false; reason: AuthFailure; prefix: string | null };

/**
 * Les échecs se mémorisent comme les succès, et avec leur motif : une clé
 * révoquée doit continuer d'être journalisée comme telle pendant toute la
 * durée du cache, pas se confondre avec une clé inconnue.
 */
type CacheEntry = {
  outcome: { ok: true; deviceId: string } | { ok: false; reason: AuthFailure };
  expiresAt: number;
};

export type Authenticator = {
  authenticate(key: string | undefined): Promise<AuthResult>;
  /** Vide le cache — la rotation d'une clé n'a pas à attendre 60 s en test. */
  reset(): void;
  readonly cacheSize: number;
};

export type AuthenticatorOptions = {
  findDeviceByPrefix: FindDeviceByPrefix;
  /** Injectable pour les tests ; `Date.now` en exploitation. */
  now?: () => number;
  ttlMs?: number;
  prefixLength: number;
};

function fingerprint(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

export function createDeviceAuthenticator(options: AuthenticatorOptions): Authenticator {
  const { findDeviceByPrefix, prefixLength } = options;
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? DEVICE_CACHE_TTL_MS;

  // L'ordre d'insertion d'une `Map` est stable : la plus ancienne entrée est
  // toujours la première, ce qui suffit à l'éviction.
  const cache = new Map<string, CacheEntry>();

  function remember(cacheKey: string, outcome: CacheEntry['outcome']): void {
    if (cache.size >= MAX_CACHE_ENTRIES) {
      const current = now();
      for (const [key, entry] of cache) {
        if (entry.expiresAt <= current) cache.delete(key);
      }

      // Rien n'a expiré : on sacrifie la plus ancienne entrée.
      if (cache.size >= MAX_CACHE_ENTRIES) {
        const oldest = cache.keys().next();
        if (!oldest.done) cache.delete(oldest.value);
      }
    }

    cache.set(cacheKey, { outcome, expiresAt: now() + ttlMs });
  }

  return {
    async authenticate(key: string | undefined): Promise<AuthResult> {
      if (key === undefined || key.length === 0) {
        return { ok: false, reason: 'MISSING', prefix: null };
      }

      if (!KEY_SHAPE.test(key)) {
        return { ok: false, reason: 'MALFORMED', prefix: null };
      }

      const prefix = key.slice(0, prefixLength);
      const digest = fingerprint(key);
      // Le préfixe seul ne suffirait pas : deux clés le partageant se
      // confondraient dans le cache. C'est la clé entière qui l'indexe.
      const cacheKey = `${prefix}:${digest}`;

      const cached = cache.get(cacheKey);
      if (cached && cached.expiresAt > now()) {
        return { ...cached.outcome, prefix };
      }

      const device = await findDeviceByPrefix(prefix);

      if (device === null) {
        remember(cacheKey, { ok: false, reason: 'UNKNOWN' });
        return { ok: false, reason: 'UNKNOWN', prefix };
      }

      // Une clé révoquée n'est jamais vérifiée : inutile de dépenser un
      // argon2id pour un terminal qu'on refusera de toute façon.
      if (device.isRevoked) {
        remember(cacheKey, { ok: false, reason: 'REVOKED' });
        return { ok: false, reason: 'REVOKED', prefix };
      }

      if (!(await verifySecret(device.keyHash, key))) {
        // La mauvaise clé est mémorisée elle aussi : une tentative répétée ne
        // doit pas relancer un argon2id à chaque coup.
        remember(cacheKey, { ok: false, reason: 'UNKNOWN' });
        return { ok: false, reason: 'UNKNOWN', prefix };
      }

      remember(cacheKey, { ok: true, deviceId: device.id });
      return { ok: true, deviceId: device.id, prefix };
    },

    reset(): void {
      cache.clear();
    },

    get cacheSize(): number {
      return cache.size;
    },
  };
}
