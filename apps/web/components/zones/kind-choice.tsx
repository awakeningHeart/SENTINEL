'use client';

import { GEOFENCE_KINDS } from '@sentinel/shared';
import type { GeofenceKind } from '@sentinel/shared';
import { useId } from 'react';

import { cn } from '../../lib/cn';
import { GEOFENCE_KIND_EFFECTS, GEOFENCE_KIND_LABELS } from '../../lib/labels';
import { ZONE_COLORS } from '../../lib/map/zones';

/**
 * Choix du type de zone.
 *
 * De vrais boutons radio dans un `<fieldset>`, et non quatre boutons à
 * `aria-pressed` : le clavier doit pouvoir parcourir le groupe aux flèches et
 * comprendre qu'un seul choix est possible, ce qu'un groupe de boutons
 * n'exprime pas (PRD.md §5).
 *
 * Chaque type annonce **ce qu'il déclenche**, pas seulement son nom. « Zone
 * autorisée » ne dit pas qu'en sortir lève une alerte, et c'est pourtant la
 * seule chose à savoir au moment de choisir : le type d'une zone est une règle
 * d'alerte déguisée en couleur.
 */
export function KindChoice({
  value,
  onChange,
  disabled = false,
}: {
  value: GeofenceKind;
  onChange: (kind: GeofenceKind) => void;
  disabled?: boolean;
}) {
  const name = useId();

  return (
    <fieldset disabled={disabled} className="space-y-1.5">
      <legend className="mb-1 text-xs font-medium text-ink-muted">Type</legend>

      <div className="space-y-1">
        {GEOFENCE_KINDS.map((kind) => (
          <label
            key={kind}
            className={cn(
              'flex cursor-pointer items-start gap-2 rounded border px-2 py-1.5 transition-colors',
              value === kind
                ? 'border-accent bg-accent-soft'
                : 'border-line hover:border-line-strong',
              disabled && 'cursor-not-allowed opacity-60',
            )}
          >
            <input
              type="radio"
              name={name}
              value={kind}
              checked={value === kind}
              onChange={() => {
                onChange(kind);
              }}
              // `accent-accent` : la case cochée prend le jeton d'accent, donc
              // suit le thème clair comme le sombre.
              className="mt-0.5 size-3 shrink-0 accent-accent"
            />

            <span className="min-w-0">
              <span className="flex items-center gap-1.5 text-xs text-ink">
                <span
                  aria-hidden="true"
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: ZONE_COLORS[kind] }}
                />
                {GEOFENCE_KIND_LABELS[kind]}
              </span>
              <span className="mt-0.5 block text-[11px] leading-snug text-ink-faint">
                {GEOFENCE_KIND_EFFECTS[kind]}
              </span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
