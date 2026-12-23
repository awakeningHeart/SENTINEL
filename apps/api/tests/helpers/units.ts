// Arborescence des unités du seed, telle que les tests la connaissent.
//
// Dans son propre fichier plutôt que dans `build-app.ts` : le jeu de données de
// la phase 3 en a besoin, et `build-app.ts` a besoin des faux dépôts qui
// s'appuient sur ce jeu. Les laisser ensemble fermerait un cycle d'imports, au
// terme duquel ces trois constantes vaudraient `undefined` au moment où le jeu
// de données les lit — un cloisonnement qui « passe » parce que la portée est
// vide, ce qui est la façon la plus discrète de ne rien vérifier.
//
// Les identifiants sont ceux du seed (`packages/db/prisma/seed-data.ts`) :
// GN-CMD porte GN-NIA et GN-TIL.

export const CMD = '11111111-1111-4111-8111-111111111111';
export const NIA = '22222222-2222-4222-8222-222222222222';
export const TIL = '33333333-3333-4333-8333-333333333333';

/** Descente d'arbre attendue, par unité racine. */
export const UNIT_TREE: Record<string, string[]> = {
  [CMD]: [CMD, NIA, TIL],
  [NIA]: [NIA],
  [TIL]: [TIL],
};
