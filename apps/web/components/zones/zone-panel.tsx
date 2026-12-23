'use client';

import { can } from '@sentinel/shared';
import type { GeofenceView } from '@sentinel/shared';

import { useZoneUi } from '../../lib/geofences/store';
import { listState } from '../../lib/ui/list-state';
import { ListPlaceholder } from '../ui/list-placeholder';
import { useSession } from '../session-provider';
import { Button } from '../ui/button';
import { ZoneRow } from './zone-row';

/**
 * Panneau des zones (TASKS.md 7.7).
 *
 * Le répertoire des zones, à la place qu'occupe la flotte dans l'autre onglet :
 * une liste à gauche, une fiche à droite. C'est aussi le seul endroit d'où une
 * zone se désigne **au clavier** — sur la carte, il faut viser une surface.
 *
 * Les outils de dessin ne s'affichent que pour les rôles qui écrivent
 * (`ADMIN`, `COMMANDANT` — PRD.md §1). L'interface ne fait qu'éviter de
 * proposer une porte qui répondra 403 ; le serveur reste seul juge.
 */
export function ZonePanel({
  zones,
  pending,
  failed,
  onRetry,
  onPick,
}: {
  zones: readonly GeofenceView[];
  pending: boolean;
  failed: boolean;
  onRetry: () => void;
  onPick: (zone: GeofenceView) => void;
}) {
  const user = useSession((state) => state.user);
  const visible = useZoneUi((state) => state.visible);
  const selectedId = useZoneUi((state) => state.selectedId);
  const sketch = useZoneUi((state) => state.sketch);
  const toggleVisible = useZoneUi((state) => state.toggleVisible);
  const draw = useZoneUi((state) => state.draw);

  const mayCreate = user !== null && can(user, 'create', 'geofence');
  const inactive = zones.filter((zone) => !zone.isActive).length;

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <div className="flex items-baseline justify-between gap-2 border-b border-line px-2 py-1.5">
        <h2 className="text-xs font-medium uppercase tracking-wide text-ink-faint">Zones</h2>
        <span className="font-mono text-[11px] tabular-nums text-ink-faint">{zones.length}</span>
      </div>

      <div className="space-y-2 border-b border-line px-2 py-2">
        <label className="flex cursor-pointer items-center gap-2 text-xs text-ink-muted">
          <input
            type="checkbox"
            checked={visible}
            onChange={toggleVisible}
            className="size-3.5 accent-accent"
          />
          Afficher sur la carte
        </label>

        {mayCreate ? (
          <div className="flex gap-1.5">
            <Button
              size="sm"
              variant={sketch?.tool === 'polygone' ? 'primary' : 'secondary'}
              onClick={() => {
                draw('polygone');
              }}
              aria-pressed={sketch?.tool === 'polygone'}
            >
              Polygone
            </Button>
            <Button
              size="sm"
              variant={sketch?.tool === 'cercle' ? 'primary' : 'secondary'}
              onClick={() => {
                draw('cercle');
              }}
              aria-pressed={sketch?.tool === 'cercle'}
            >
              Cercle
            </Button>
          </div>
        ) : null}

        {inactive > 0 ? (
          <p className="text-[11px] text-ink-faint">
            {/* Une zone inactive reste listée : c'est le seul chemin pour la
                remettre en service. Le compte évite qu'on la croie perdue. */}
            {inactive === 1 ? '1 zone inactive' : `${inactive} zones inactives`} — contour en
            pointillés.
          </p>
        ) : null}
      </div>

      <ListPlaceholder
        state={listState({ pending, failed, count: zones.length })}
        loading="Chargement des zones…"
        failure="Les zones n’ont pas pu être chargées."
        empty={
          mayCreate
            ? 'Aucune zone. Dessinez-en une avec les outils ci-dessus.'
            : 'Aucune zone dans votre périmètre.'
        }
        onRetry={onRetry}
      />

      <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-1.5">
        {zones.map((zone) => (
          <li key={zone.id}>
            <ZoneRow
              zone={zone}
              selected={zone.id === selectedId}
              onSelect={() => {
                onPick(zone);
              }}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}
