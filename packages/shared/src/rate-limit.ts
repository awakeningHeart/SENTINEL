// Seau à jetons — la mécanique commune à toutes les limitations de débit.
//
// Elle a été écrite en phase 2 pour les terminaux (SECURITY.md §2) et vit ici
// depuis la tâche 8.1, où l'API en a eu besoin à son tour. Une seconde
// implémentation aurait divergé : celle-ci a des propriétés qu'on ne redécouvre
// pas par hasard — un refus ne consomme rien, le lot trop gros se distingue du
// lot trop rapide, et les seaux pleins s'oublient.
//
// Seau à jetons, et non fenêtre fixe : le **débit soutenu** et la **rafale
// tolérée** sont deux réglages distincts, ce que la fenêtre fixe ne sait pas
// exprimer. Une fenêtre de 60 requêtes par minute laisse passer 120 requêtes à
// cheval sur deux fenêtres, puis refuse tout pendant une minute entière.
//
// Le module ne connaît ni Express ni les terminaux : il compte des jetons pour
// une clé. Ce que la clé désigne — un terminal, une adresse IP — et ce qu'un
// jeton coûte — une position, une requête — appartiennent à l'appelant.

/** Jetons restants et instant du dernier calcul, pour une clé. */
type Bucket = {
  tokens: number;
  updatedAt: number;
};

export type RateLimitDecision =
  | { allowed: true; remaining: number }
  | { allowed: false; reason: 'RATE'; retryAfterSeconds: number }
  /**
   * Le coût dépasse à lui seul la réserve : aucune attente ne le fera passer.
   * Le distinguer évite de renvoyer un `Retry-After` qui serait un mensonge.
   */
  | { allowed: false; reason: 'BATCH_TOO_LARGE'; capacity: number };

export type RateLimiter = {
  consume(key: string, cost: number): RateLimitDecision;
  reset(): void;
  readonly size: number;
};

export type RateLimiterOptions = {
  /** Débit soutenu, en jetons par minute. */
  ratePerMinute: number;
  /** Réserve de jetons : la taille de la rafale tolérée. */
  burst: number;
  now?: () => number;
};

/**
 * Au-delà de ce nombre de clés suivies, les seaux pleins et inactifs sont
 * oubliés : un seau plein est indiscernable d'un seau jamais créé.
 *
 * Sans ce balayage, la table grandirait avec le nombre d'adresses vues depuis
 * le démarrage — ce qui est exactement ce qu'un attaquant peut faire croître.
 */
const PRUNE_THRESHOLD = 1_000;

export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
  const { ratePerMinute, burst } = options;
  const now = options.now ?? Date.now;
  const tokensPerMs = ratePerMinute / 60_000;

  const buckets = new Map<string, Bucket>();

  function prune(current: number): void {
    for (const [key, bucket] of buckets) {
      const refilled = Math.min(burst, bucket.tokens + (current - bucket.updatedAt) * tokensPerMs);
      if (refilled >= burst) buckets.delete(key);
    }
  }

  return {
    consume(key: string, cost: number): RateLimitDecision {
      if (cost > burst) {
        return { allowed: false, reason: 'BATCH_TOO_LARGE', capacity: burst };
      }

      const current = now();
      if (buckets.size > PRUNE_THRESHOLD) prune(current);

      const bucket = buckets.get(key) ?? { tokens: burst, updatedAt: current };
      const tokens = Math.min(burst, bucket.tokens + (current - bucket.updatedAt) * tokensPerMs);

      if (tokens < cost) {
        // Le seau reste dans l'état où il est : un refus ne consomme rien,
        // sans quoi un client en boucle ne se rétablirait jamais.
        buckets.set(key, { tokens, updatedAt: current });

        return {
          allowed: false,
          reason: 'RATE',
          retryAfterSeconds: Math.max(1, Math.ceil((cost - tokens) / tokensPerMs / 1_000)),
        };
      }

      const remaining = tokens - cost;
      buckets.set(key, { tokens: remaining, updatedAt: current });

      return { allowed: true, remaining: Math.floor(remaining) };
    },

    reset(): void {
      buckets.clear();
    },

    get size(): number {
      return buckets.size;
    },
  };
}
