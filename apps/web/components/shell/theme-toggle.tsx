'use client';

import { useTheme } from '../theme-provider';
import { Button } from '../ui/button';

export function ThemeToggle() {
  const { theme, toggle } = useTheme();
  const next = theme === 'dark' ? 'clair' : 'sombre';

  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={toggle}
      // Le bouton ne porte qu'un pictogramme : sans nom accessible, il
      // s'annonce « bouton » et rien d'autre.
      aria-label={`Passer au thème ${next}`}
      title={`Passer au thème ${next}`}
    >
      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
        className="size-4"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {theme === 'dark' ? (
          <path d="M19 14.5A8 8 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5Z" />
        ) : (
          <>
            <circle cx="12" cy="12" r="4" />
            <path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M18.4 5.6 17 7M7 17l-1.4 1.4" />
          </>
        )}
      </svg>
    </Button>
  );
}
