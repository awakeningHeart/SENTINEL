import {
  ACCESS_TOKEN_TTL_MINUTES,
  LOCKOUT_MINUTES,
  LOCKOUT_THRESHOLD,
  REFRESH_TOKEN_TTL_DAYS,
  parseEnv,
} from '@sentinel/shared';
import { z } from 'zod';

/**
 * Longueur minimale du secret de signature.
 *
 * HS256 dérive une clé HMAC de ce secret : sa résistance est celle du secret,
 * pas celle de l'algorithme. 32 caractères imposent qu'il ait été tiré au sort
 * et non choisi — aucune phrase saisie à la main n'atteint cette longueur par
 * accident.
 */
const JWT_SECRET_MIN_LENGTH = 32;

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

  /** Port REST + Socket.IO. Reste sur le réseau du poste de commandement. */
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),

  DATABASE_URL: z
    .string()
    .min(1)
    .refine((v) => v.startsWith('postgresql://') || v.startsWith('postgres://'), {
      message: 'doit être une URL de connexion PostgreSQL',
    }),

  /**
   * Origine autorisée en CORS. Jamais `*` (SECURITY.md §4).
   *
   * Le protocole est contraint : `z.url()` seul accepterait `localhost:3000`,
   * que `new URL()` interprète comme un schéma `localhost:`.
   */
  WEB_ORIGIN: z.url({ protocol: /^https?$/ }).default('http://localhost:3000'),

  /**
   * Secret de signature des jetons. Sans valeur par défaut, volontairement :
   * une valeur de repli finit toujours par tourner en production, et un secret
   * de signature connu vaut un système sans authentification (SECURITY.md §7).
   *
   * Le générer par exemple avec :
   *   node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
   */
  JWT_SECRET: z
    .string()
    .min(JWT_SECRET_MIN_LENGTH, `doit faire au moins ${JWT_SECRET_MIN_LENGTH} caractères`),

  /**
   * Durées de vie des jetons (SECURITY.md §1).
   *
   * Configurables pour être **abaissées** en exercice ou en test, pas pour
   * être allongées : un jeton d'accès de longue durée annule l'intérêt de la
   * rotation. Le plafond est posé ici plutôt que laissé à la discipline.
   */
  AUTH_ACCESS_TTL_MINUTES: z.coerce
    .number()
    .int()
    .min(1)
    .max(ACCESS_TOKEN_TTL_MINUTES)
    .default(ACCESS_TOKEN_TTL_MINUTES),

  AUTH_REFRESH_TTL_DAYS: z.coerce
    .number()
    .int()
    .min(1)
    .max(REFRESH_TOKEN_TTL_DAYS)
    .default(REFRESH_TOKEN_TTL_DAYS),

  /** Verrouillage de compte : 5 échecs → 15 min (SECURITY.md §1). */
  AUTH_LOCKOUT_THRESHOLD: z.coerce.number().int().min(1).default(LOCKOUT_THRESHOLD),
  AUTH_LOCKOUT_MINUTES: z.coerce.number().int().min(1).default(LOCKOUT_MINUTES),

  /**
   * Durée de mémorisation de l'arborescence des unités par le résolveur de
   * portée (TASKS.md 2.4).
   *
   * L'arbre des unités ne bouge qu'à une réorganisation. Le relire à chaque
   * requête coûterait une récursion SQL par appel ; le mémoriser trop
   * longtemps retarderait la prise d'effet d'un rattachement. Une minute est
   * le même compromis que le cache des clés de terminal (SECURITY.md §2).
   */
  AUTH_UNIT_SCOPE_TTL_SECONDS: z.coerce.number().int().min(0).default(60),

  /**
   * Limitation de débit par adresse (SECURITY.md §4, TASKS.md 8.1).
   *
   * Le défaut est large à dessein : un opérateur qui ouvre la carte déclenche
   * une dizaine de requêtes, la messagerie et les alertes se relèvent
   * périodiquement, et plusieurs postes peuvent partager une adresse derrière
   * un routeur. Une limite qui gêne le travail normal est désactivée le premier
   * jour ; celle-ci ne se remarque qu'en cas de boucle.
   */
  API_RATE_LIMIT_PER_MIN: z.coerce.number().int().min(1).default(300),
  API_RATE_LIMIT_BURST: z.coerce.number().int().min(1).default(600),

  /**
   * Connexion : bien plus serré, parce qu'une tentative coûte un argon2id et
   * que le verrouillage de compte ne voit pas l'essai d'un même mot de passe
   * sur trois cents comptes.
   */
  AUTH_RATE_LIMIT_PER_MIN: z.coerce.number().int().min(1).default(10),
  AUTH_RATE_LIMIT_BURST: z.coerce.number().int().min(1).default(20),

  /**
   * Rétention des positions détaillées, en jours (SECURITY.md §5, TASKS.md
   * 8.4). Au-delà, seuls les agrégats quotidiens (`vehicle_daily_stats`)
   * subsistent — jamais purgés par ce réglage.
   */
  POSITION_RETENTION_DAYS: z.coerce.number().int().min(1).default(180),
});

export const env = parseEnv('api', schema);
export type Env = typeof env;
