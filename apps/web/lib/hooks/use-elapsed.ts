'use client';

import { useEffect, useState } from 'react';

/**
 * Temps écoulé depuis un instant de référence, réévalué à intervalle régulier.
 *
 * Sert à faire vieillir l'affichage entre deux réponses du serveur : une
 * position vieille de quatre minutes passe en RETARD à la cinquième sans que
 * rien n'ait été rechargé (PRD.md §2 F2).
 *
 * **Deux mesures sur la même horloge, jamais deux horloges.** `since` est
 * `dataUpdatedAt` de TanStack Query — l'instant, pris sur le poste, où la
 * réponse est arrivée. La différence avec `Date.now()` est donc un temps
 * écoulé réel, insensible à la dérive entre le poste et le serveur. Comparer
 * `Date.now()` à `generatedAt`, qui vient du serveur, ferait passer toute la
 * flotte en rouge sur un poste dont la date est fausse.
 *
 * L'intervalle par défaut est de trente secondes : les seuils de statut se
 * comptent en minutes, et réveiller React chaque seconde pour redessiner deux
 * cents marqueurs coûterait sans rien apporter.
 */
export function useElapsed(since: number, intervalMs = 30_000): number {
  const [elapsed, setElapsed] = useState(() => Math.max(0, Date.now() - since));

  useEffect(() => {
    // Recalé immédiatement : `since` vient de changer (nouvelle réponse), et
    // attendre le premier battement laisserait afficher l'écoulement de la
    // réponse précédente.
    setElapsed(Math.max(0, Date.now() - since));

    const timer = setInterval(() => {
      setElapsed(Math.max(0, Date.now() - since));
    }, intervalMs);

    return () => {
      clearInterval(timer);
    };
  }, [since, intervalMs]);

  return elapsed;
}
