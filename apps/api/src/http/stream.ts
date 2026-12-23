// Écriture en flux vers le client, avec respect de la contre-pression.
//
// `res.write()` rend `false` quand le tampon du socket est plein. Ignorer ce
// signal — et c'est ce que fait une boucle qui écrit sans attendre — fait
// grossir le tampon en mémoire jusqu'à la taille de l'export entier : le flux
// n'aurait alors de flux que le nom, et l'économie de mémoire visée par
// TASKS.md 3.4 serait perdue. Un export de trente jours vers un client lent est
// exactement le cas où cela se produit.

import type { Response } from 'express';

/**
 * Le client a fermé la connexion avant la fin de l'écriture.
 *
 * Ce n'est pas une erreur du serveur : un opérateur qui annule un export ou
 * ferme son onglet produit exactement cela. Distinguée pour être journalisée
 * comme un abandon et non comme une panne.
 */
export class ClientGone extends Error {
  constructor() {
    super('client déconnecté avant la fin du flux');
    this.name = 'ClientGone';
  }
}

/**
 * Écrit un fragment, en attendant que le socket se vide si nécessaire.
 *
 * L'attente est arbitrée entre deux événements : `drain`, qui reprend
 * l'écriture, et `close`, qui l'abandonne. N'attendre que `drain` suspendrait la
 * requête indéfiniment sur un client parti — la promesse ne serait jamais
 * tenue, et la tranche de lecture en cours resterait en mémoire jusqu'à l'arrêt
 * du processus.
 */
export async function writeChunk(res: Response, chunk: string): Promise<void> {
  if (res.destroyed || res.writableEnded) throw new ClientGone();

  if (res.write(chunk)) return;

  await new Promise<void>((resolve, reject) => {
    const cleanup = (): void => {
      res.off('drain', onDrain);
      res.off('close', onClose);
      res.off('error', onError);
    };

    const onDrain = (): void => {
      cleanup();
      resolve();
    };

    const onClose = (): void => {
      cleanup();
      reject(new ClientGone());
    };

    const onError = (error: Error): void => {
      cleanup();
      reject(error);
    };

    res.once('drain', onDrain);
    res.once('close', onClose);
    res.once('error', onError);
  });
}
