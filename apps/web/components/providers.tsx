'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import type { ReactNode } from 'react';

import { ApiError } from '../lib/api/errors';
import { SessionProvider } from './session-provider';
import { ThemeProvider } from './theme-provider';

/**
 * Réglages par défaut du cache de requêtes.
 *
 * Deux décisions méritent d'être écrites :
 *
 * - **Ne pas réessayer sur une décision du serveur.** Un 401, un 403 ou un 404
 *   ne changeront pas parce qu'on redemande : réessayer trois fois ne fait que
 *   retarder l'affichage de l'erreur et multiplier les lignes d'audit. Une
 *   panne réseau ou un 500, en revanche, méritent deux tentatives.
 * - **Pas de rechargement au retour sur l'onglet.** La fraîcheur des données
 *   vient du flux Socket.IO (phase 4), pas d'un sondage : vingt postes qui
 *   rechargent leur instantané de flotte chaque fois qu'un opérateur revient
 *   sur sa fenêtre produiraient une charge sans rapport avec l'activité réelle.
 */
function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: (failureCount, error) => {
          if (error instanceof ApiError && error.status < 500) return false;
          return failureCount < 2;
        },
        refetchOnWindowFocus: false,
        staleTime: 30_000,
      },
      mutations: { retry: false },
    },
  });
}

export function Providers({ children }: { children: ReactNode }) {
  // Un client par montage, jamais un singleton de module : sur le serveur,
  // un singleton serait partagé entre les requêtes de tous les utilisateurs.
  const [queryClient] = useState(createQueryClient);

  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <SessionProvider>{children}</SessionProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}
