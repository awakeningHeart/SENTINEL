'use client';

import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { ReactNode } from 'react';

export type Theme = 'dark' | 'light';

const STORAGE_KEY = 'sentinel.theme';

const ThemeContext = createContext<{
  theme: Theme;
  toggle: () => void;
} | null>(null);

function readStored(): Theme | null {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    return value === 'dark' || value === 'light' ? value : null;
  } catch {
    // Stockage refusé (mode privé, politique d'entreprise) : le thème par
    // défaut fait l'affaire, l'application n'en dépend pas.
    return null;
  }
}

/**
 * Thème sombre par défaut, clair en option (PRD.md §5).
 *
 * La classe `light` est posée après le montage, jamais par un script en ligne
 * dans le document. Un script en ligne obligerait la CSP de la tâche 8.1 à
 * accepter `unsafe-inline` sur `script-src` — payer l'ouverture d'un vecteur
 * d'injection pour supprimer un scintillement serait un mauvais marché.
 *
 * Le coût est un bref passage en sombre au chargement, **pour les seuls
 * postes ayant choisi le thème clair**. Le défaut, lui, est déjà celui du
 * document rendu par le serveur : il ne scintille pas.
 *
 * La préférence n'est pas une donnée de session : elle vit dans
 * `localStorage`, où sa fuite n'apprendrait rien à personne, et elle survit à
 * la déconnexion — c'est une propriété du poste, pas du compte.
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<Theme>('dark');

  useEffect(() => {
    const stored = readStored();
    if (stored !== null) setTheme(stored);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('light', theme === 'light');
    document.documentElement.style.colorScheme = theme;
  }, [theme]);

  const toggle = useCallback(() => {
    setTheme((current) => {
      const next: Theme = current === 'dark' ? 'light' : 'dark';
      try {
        window.localStorage.setItem(STORAGE_KEY, next);
      } catch {
        /* voir `readStored` */
      }
      return next;
    });
  }, []);

  return <ThemeContext.Provider value={{ theme, toggle }}>{children}</ThemeContext.Provider>;
}

export function useTheme(): { theme: Theme; toggle: () => void } {
  const value = useContext(ThemeContext);
  if (value === null) throw new Error('useTheme doit être appelé sous <ThemeProvider>');
  return value;
}
