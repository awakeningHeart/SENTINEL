// Portée par unité (TASKS.md 2.4, SECURITY.md §3).
//
// « Un utilisateur appartient à une unité (arborescente). La visibilité par
// défaut se limite à son unité et à ses sous-unités » (PRD.md §1).
//
// C'est ce fichier qui répond à la tentative d'accès par identifiant deviné.
// La matrice de permissions dit ce qu'un rôle a le droit de faire ; elle ne
// dit rien de l'instance visée. Un `OPERATEUR` a le droit de lire un véhicule —
// la question restante est : *lequel*. Sans portée, `GET /vehicles/<uuid d'une
// autre unité>` passerait tous les contrôles.
//
// Deux règles d'usage, et elles ne sont pas décoratives :
//
//   1. **Filtrer dans la requête SQL, pas après.** `unitScopeFilter` produit
//      un fragment de clause `where`. Charger puis écarter en mémoire laisse
//      fuir le compte de lignes, la durée de réponse, et finit par laisser
//      fuir les lignes elles-mêmes le jour où quelqu'un ajoute une pagination
//      avant le filtre.
//   2. **404, pas 403, sur une ressource hors portée.** Répondre « interdit »
//      confirmerait l'existence de l'identifiant essayé. `assertUnitVisible`
//      s'en charge et ne laisse pas le choix à l'appelant.
//
// Le résolveur est indépendant d'Express : la phase 4 l'appellera au handshake
// Socket.IO pour décider des rooms auxquelles abonner un client
// (ARCHITECTURE.md §4). L'abonnement est décidé côté serveur à partir du
// jeton, jamais demandé par le client (SECURITY.md §3).

import type { Role, UnitScope } from '@sentinel/shared';

/**
 * Ce qu'un utilisateur a le droit de voir.
 *
 * Une union et non un simple tableau : « toutes les unités » n'est pas « la
 * liste de toutes les unités connues à cet instant ». La seconde forme
 * obligerait à énumérer la table à chaque requête, et laisserait un
 * administrateur aveugle sur une unité créée entre-temps.
 *
 * La forme est déclarée dans `@sentinel/shared` depuis la phase 7 : elle sort
 * telle quelle par `GET /auth/me`, où le frontend s'en sert pour ses filtres.
 * Réexportée ici parce que c'est ce module qui la calcule, et que les
 * appelants la lisent à côté de `visibleUnitIds`.
 */
export type { UnitScope };

/** Ce que la résolution de portée a besoin de savoir d'un utilisateur. */
export type ScopedUser = { readonly role: Role; readonly unitId: string };

/** Lecture de l'arborescence. Injectée pour que le résolveur reste testable. */
export type DescendantUnitIds = (rootUnitId: string) => Promise<readonly string[]>;

export type UnitScopeResolver = {
  /**
   * Unités visibles par cet utilisateur, lui-même compris.
   *
   * Le nom est celui de TASKS.md 2.4. La signature prend l'utilisateur entier
   * et non son seul `unitId` : le rôle entre dans la décision, et une
   * signature qui l'omettrait inviterait à recalculer la portée sans lui.
   */
  visibleUnitIds(user: ScopedUser): Promise<UnitScope>;
  /** Oublie l'arborescence mémorisée — après une réorganisation, ou en test. */
  reset(): void;
};

export type ResolverOptions = {
  descendantUnitIds: DescendantUnitIds;
  /** Durée de mémorisation de l'arbre. `0` désactive le cache. */
  ttlMs?: number;
  now?: () => number;
};

type CacheEntry = { unitIds: readonly string[]; expiresAt: number };

export function createUnitScopeResolver(options: ResolverOptions): UnitScopeResolver {
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? 60_000;
  const cache = new Map<string, CacheEntry>();

  /**
   * Requêtes en vol, indexées par unité racine.
   *
   * Sans cela, une rafale de requêtes simultanées sur un cache froid — un
   * poste de commandement qui ouvre douze onglets — lancerait douze récursions
   * identiques. Elles partagent la même promesse.
   */
  const inFlight = new Map<string, Promise<readonly string[]>>();

  async function resolveSubtree(rootUnitId: string): Promise<readonly string[]> {
    const cached = cache.get(rootUnitId);
    if (cached && cached.expiresAt > now()) return cached.unitIds;

    const pending = inFlight.get(rootUnitId);
    if (pending) return pending;

    const request = options
      .descendantUnitIds(rootUnitId)
      .then((unitIds) => {
        if (ttlMs > 0) cache.set(rootUnitId, { unitIds, expiresAt: now() + ttlMs });
        return unitIds;
      })
      .finally(() => {
        inFlight.delete(rootUnitId);
      });

    inFlight.set(rootUnitId, request);
    return request;
  }

  return {
    async visibleUnitIds(user: ScopedUser): Promise<UnitScope> {
      // `ADMIN` administre le système, pas une branche de l'organigramme
      // (PRD.md §1 : « Tout »). Le rattacher malgré tout à une unité garde le
      // modèle uniforme et donne un contexte à ses actions dans le journal ;
      // sa portée, elle, ne s'en déduit pas.
      if (user.role === 'ADMIN') return { all: true };

      const unitIds = await resolveSubtree(user.unitId);

      // L'unité de rattachement est toujours visible, même si la lecture de
      // l'arbre revient vide — une unité supprimée entre l'émission du jeton
      // et son usage ne doit pas transformer un opérateur en administrateur
      // d'un ensemble vide, ni le priver de sa propre unité.
      return unitIds.includes(user.unitId)
        ? { all: false, unitIds }
        : { all: false, unitIds: [user.unitId, ...unitIds] };
    },

    reset(): void {
      cache.clear();
      inFlight.clear();
    },
  };
}

/**
 * Fragment de clause `where` Prisma restreignant une table à la portée.
 *
 * À composer avec le reste des critères, jamais à appliquer après coup :
 *
 * ```ts
 * db.vehicle.findMany({ where: { ...unitScopeFilter(scope), isActive: true } });
 * ```
 *
 * Pour une portée totale, le fragment est vide : la requête n'est pas
 * restreinte, et elle ne l'est pas *par construction* plutôt que parce qu'un
 * `if` a été oublié quelque part.
 *
 * La liste est recopiée plutôt que partagée. Prisma attend un tableau mutable,
 * et lui passer celui de la portée — mémorisé, donc réutilisé par toutes les
 * requêtes suivantes — l'exposerait à une modification en place qui élargirait
 * silencieusement la visibilité d'un utilisateur.
 */
export function unitScopeFilter(scope: UnitScope): { unitId?: { in: string[] } } {
  return scope.all ? {} : { unitId: { in: [...scope.unitIds] } };
}

/**
 * Équivalent pour le SQL brut, où les requêtes géographiques sont écrites
 *.
 *
 * Renvoie la liste à passer en paramètre, ou `null` pour une portée totale.
 * La clause s'écrit alors `($1::uuid[] IS NULL OR unit_id = ANY($1))`, ce qui
 * évite de construire deux requêtes selon le rôle — donc d'en oublier une.
 *
 * Recopiée pour la même raison que ci-dessus : la liste mémorisée par le
 * résolveur ne quitte jamais le résolveur.
 */
export function unitScopeArray(scope: UnitScope): string[] | null {
  return scope.all ? null : [...scope.unitIds];
}

/** Cette unité tombe-t-elle dans la portée ? */
export function isUnitVisible(scope: UnitScope, unitId: string): boolean {
  return scope.all || scope.unitIds.includes(unitId);
}
