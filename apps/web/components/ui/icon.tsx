import { cn } from '../../lib/cn';

/**
 * Le vocabulaire d'icônes de l'écran, tracé à la main.
 *
 * shadcn/ui s'appuie d'ordinaire sur `lucide-react` ; le poste fonctionne hors
 * ligne et une trentaine de tracés ne justifient pas une dépendance
 *. Le style vient du design : **contour seul**, `viewBox 24×24`,
 * `stroke-width` 1.6 à 1.9, aucun remplissage. C'est ce qui les fait tenir
 * ensemble à 16 px comme à 24.
 *
 * Aucune icône ne porte seule son sens : partout, un libellé l'accompagne
 * (PRD.md §5 — « la couleur n'est jamais le seul porteur d'information », la
 * forme non plus). Elles sont donc toutes `aria-hidden`.
 */
const PATHS = {
  // Navigation
  dashboard: ['M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z'],
  map: ['M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2zM9 4v14M15 6v14'],
  fleet: ['M2 7h11v9H2zM13 10h5l3 3v3h-8M6 19a2 2 0 1 0 0-.01M17 19a2 2 0 1 0 0-.01'],
  messages: ['M4 5h16v11H9l-5 4z'],
  alerts: ['M6 16V11a6 6 0 0 1 12 0v5l2 3H4zM10 21h4'],
  history: ['M12 8v5l3 2M3.5 12a8.5 8.5 0 1 1 2 5.5M3.5 12H1M3.5 12l2.5-2'],
  admin: [
    'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 12l2-1-1-3-2.2.3-1.4-1.4L17 4l-3-1-1 2h-2L10 3 7 4l.6 2.9L6.2 8.3 4 8l-1 3 2 1v2l-2 1 1 3 2.2-.3 1.4 1.4L7 22l3 1 1-2h2l1 2 3-1-.6-2.9 1.4-1.4 2.2.3 1-3-2-1z',
  ],

  // En-tête et pied
  lock: ['M5 10h14v10H5zM8 10V7a4 4 0 0 1 8 0v3'],
  user: ['M12 8a4 4 0 1 0 0-.01M4 20c1.5-4 5-6 8-6s6.5 2 8 6'],
  shield: ['M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z', 'M8.5 12.5l2.5 2.5 4.5-5'],
  sync: ['M20 8a8.5 8.5 0 1 0 1.5 6M21 3v5h-5'],
  gps: [
    'M12 21s7-6.5 7-11.5A7 7 0 0 0 5 9.5C5 14.5 12 21 12 21zM12 12a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  ],
  radio: ['M5 9a8 8 0 0 1 14 0M8 12a4.5 4.5 0 0 1 8 0M12 14v7'],
  satellite: ['M7 11 13 5l6 6-6 6zM5 13l-2 2 6 6 2-2M16 2l6 6'],
  network: ['M12 3a9 9 0 0 1 9 9M12 7a5 5 0 0 1 5 5M12 11a1.2 1.2 0 1 0 .01 0M12 12v9'],
  database: [
    'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3z',
    'M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6',
    'M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
  ],
  gauge: ['M4.5 17a8.5 8.5 0 1 1 15 0', 'M12 14l3.5-4.5'],
  logout: ['M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4', 'M16 17l5-5-5-5', 'M21 12H9'],

  // Types d'alerte (PRD.md §2 F5)
  'alerte-immobilisation': ['M12 3v10M12 17v2'],
  'alerte-zone': ['M4 5h16v11H4zM12 16v5'],
  'alerte-liaison': ['M4 12a8 8 0 0 1 16 0M8 12a4 4 0 0 1 8 0M12 12v8', 'M3 3l18 18'],
  'alerte-batterie': ['M3 8h15v8H3zM18 10h3v4h-3z'],
  'alerte-vitesse': ['M12 4a9 9 0 0 1 9 9M12 4a9 9 0 0 0-9 9M12 13l5-4'],
  'alerte-deviation': ['M5 20c0-6 4-8 7-8s7-2 7-8', 'M15 2l4 2-4 2'],
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({
  name,
  size = 17,
  className,
  strokeWidth = 1.7,
}: {
  name: IconName;
  size?: number;
  className?: string;
  strokeWidth?: number;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
      className={cn('shrink-0', className)}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {PATHS[name].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}
