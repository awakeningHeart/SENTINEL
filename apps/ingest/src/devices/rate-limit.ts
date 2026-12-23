// Limitation de débit par terminal (SECURITY.md §2).
//
// La mécanique — un seau à jetons — vit dans `@sentinel/shared` depuis la tâche
// 8.1 : l'API en a eu besoin pour limiter ses appelants, et deux
// implémentations du même seau auraient fini par diverger. Ce qui reste ici est
// ce qui est propre aux terminaux : le sens de la clé et celui du coût.
//
// C'est ce réglage qui tient ensemble deux exigences contradictoires en
// apparence : SECURITY.md §2 plafonne un terminal à 60 positions par minute,
// tandis que le scénario `rafale-differee` fait remonter d'un
// coup une demi-heure de points accumulés hors ligne. La réserve absorbe le
// rattrapage, le débit soutenu reprend ensuite ses droits.
//
// Le coût se compte en **positions**, jamais en requêtes : un lot différé est
// une seule requête et des dizaines de points.

export { createRateLimiter } from '@sentinel/shared';
export type { RateLimitDecision, RateLimiter, RateLimiterOptions } from '@sentinel/shared';
