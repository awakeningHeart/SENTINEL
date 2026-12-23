'use client';

import { useEffect, useState } from 'react';

/**
 * L'heure courante du poste, réévaluée à intervalle régulier.
 *
 * Distincte de `useElapsed`, et la nuance vaut d'être dite. `useElapsed` mesure
 * un **temps écoulé** depuis un instant pris sur la même horloge — insensible à
 * la dérive entre le poste et le serveur, c'est ce qu'exigent les statuts de
 * véhicule. Celle-ci rend l'horloge murale, pour vieillir des horodatages
 * **venus du serveur** : l'âge d'une alerte, celui d'un message. L'approximation
 * y est assumée là où rien ne bascule sur le calcul (voir `alert-row.tsx`).
 *
 * Trente secondes : un âge affiché en minutes n'a pas besoin d'être recalculé
 * plus souvent, et réveiller React chaque seconde pour redessiner une console
 * coûterait sans rien apporter.
 */
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, intervalMs);

    return () => {
      clearInterval(timer);
    };
  }, [intervalMs]);

  return now;
}
