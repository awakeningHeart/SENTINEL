'use client';

import { createContext, useContext, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { useStore } from 'zustand';

import type { ApiClient } from '../lib/api/client';
import type { AccessTokenVault } from '../lib/session/vault';
import { env } from '../lib/env';
import { createSessionRuntime } from '../lib/session/create';
import type { SessionRuntime } from '../lib/session/create';
import type { SessionState } from '../lib/session/store';

const SessionContext = createContext<SessionRuntime | null>(null);

/**
 * Porte la session de l'onglet.
 *
 * Le contexte transporte le **runtime** (magasin, client, coffre) et non
 * l'état : c'est ce qui permet aux tests d'en injecter un, et c'est ce qui
 * évite qu'un changement d'état ne rerende tout l'arbre — les composants
 * s'abonnent à la tranche qui les concerne par `useSession(selector)`.
 */
export function SessionProvider({
  children,
  runtime,
}: {
  children: ReactNode;
  /** Injecté en test ; construit à partir de l'environnement sinon. */
  runtime?: SessionRuntime;
}) {
  const [instance] = useState(
    () => runtime ?? createSessionRuntime({ baseUrl: env.NEXT_PUBLIC_API_URL }),
  );

  useEffect(() => {
    // Le jeton d'accès n'a pas survécu au chargement de la page — il ne vit
    // qu'en mémoire (SECURITY.md §1). Le cookie de rafraîchissement, si.
    void instance.store.getState().restore();
  }, [instance]);

  return <SessionContext.Provider value={instance}>{children}</SessionContext.Provider>;
}

function useRuntime(): SessionRuntime {
  const runtime = useContext(SessionContext);
  if (runtime === null) {
    throw new Error('useSession doit être appelé sous <SessionProvider>');
  }
  return runtime;
}

/** Tranche d'état de session, choisie par le sélecteur. */
export function useSession<T>(selector: (state: SessionState) => T): T {
  return useStore(useRuntime().store, selector);
}

/** Client HTTP authentifié. Stable pour la durée de vie de l'onglet. */
export function useApiClient(): ApiClient {
  return useRuntime().client;
}

/**
 * Coffre du jeton d'accès.
 *
 * Exposé pour le lien temps réel, qui a besoin d'un jeton frais avant chaque
 * tentative de connexion et non d'un client HTTP. Rien d'autre ne devrait
 * l'appeler : les requêtes passent par `useApiClient`, qui joint le jeton
 * lui-même.
 */
export function useVault(): AccessTokenVault {
  return useRuntime().vault;
}
