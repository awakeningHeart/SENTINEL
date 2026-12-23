import { VEHICLE_LOST_AFTER_MS, VEHICLE_STALE_AFTER_MS, VEHICLE_STATUSES } from '@sentinel/shared';
import type { VehicleStatus } from '@sentinel/shared';

import { formatAge } from '../../lib/format';
import { GEOFENCE_KIND_EFFECTS, GEOFENCE_KIND_LABELS } from '../../lib/labels';
import { STATUS_COLORS, STATUS_LABELS } from '../../lib/map/status';
import { zoneKindColors } from '../../lib/map/zones';

/**
 * Seuil à partir duquel chaque statut s'applique, dit en clair.
 *
 * Les durées viennent de `@sentinel/shared` : la légende ne peut pas annoncer
 * un seuil différent de celui qui colore réellement les marqueurs.
 */
const THRESHOLDS: Record<VehicleStatus, string> = {
  EN_LIGNE: `moins de ${formatAge(VEHICLE_STALE_AFTER_MS)}`,
  RETARD: `plus de ${formatAge(VEHICLE_STALE_AFTER_MS)}`,
  PERDU: `plus de ${formatAge(VEHICLE_LOST_AFTER_MS)}`,
  PANNE: 'retiré du service',
};

/**
 * Légende de la carte.
 *
 * Elle n'est pas décorative. PRD.md §5 exige que la couleur ne soit jamais
 * seule à porter l'information : sans ce tableau, « ambre » ne veut rien dire
 * pour qui prend son poste, et rien à l'écran ne dit qu'une trame de six
 * minutes suffit à faire basculer un marqueur.
 *
 * Le bloc des zones ne s'affiche **que lorsque la couche est allumée** : trois
 * des quatre couleurs de zone sont celles des statuts de véhicule (voir
 * `lib/map/zones.ts`), et les annoncer côte à côte alors qu'aucune surface
 * n'est visible ferait douter de ce qu'on lit sur les marqueurs.
 */
export function MapLegend({ showZones }: { showZones: boolean }) {
  return (
    <div className="glass pointer-events-none absolute bottom-3 right-3 rounded border border-line p-2.5 text-xs">
      <h2 className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-ink-faint">
        Liaison
      </h2>

      <ul className="space-y-1">
        {VEHICLE_STATUSES.map((status) => (
          <li key={status} className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className="size-2.5 shrink-0 rounded-full"
              style={{ backgroundColor: STATUS_COLORS[status] }}
            />
            <span className="text-ink">{STATUS_LABELS[status]}</span>
            <span className="text-ink-faint">{THRESHOLDS[status]}</span>
          </li>
        ))}
      </ul>

      <p className="mt-2 max-w-52 border-t border-line pt-1.5 text-[11px] leading-snug text-ink-faint">
        Marqueur en flèche : cap connu. Disque : cap inconnu.
      </p>

      {showZones ? (
        <>
          <h2 className="mb-1.5 mt-2.5 border-t border-line pt-2 text-[11px] font-medium uppercase tracking-wide text-ink-faint">
            Zones
          </h2>

          <ul className="space-y-1">
            {zoneKindColors().map(({ kind, color }) => (
              <li key={kind} className="flex items-center gap-2">
                {/* Un carré, pas un disque : c'est une surface, là où le
                    marqueur d'un véhicule est un point. La forme porte la
                    distinction que la couleur ne porte pas. */}
                <span
                  aria-hidden="true"
                  className="size-2.5 shrink-0 rounded-[2px] border"
                  style={{ backgroundColor: `${color}33`, borderColor: color }}
                />
                <span className="text-ink">{GEOFENCE_KIND_LABELS[kind]}</span>
                <span className="text-ink-faint">{GEOFENCE_KIND_EFFECTS[kind]}</span>
              </li>
            ))}
          </ul>

          <p className="mt-2 max-w-52 text-[11px] leading-snug text-ink-faint">
            Contour en pointillés : zone inactive, qui ne déclenche aucune alerte.
          </p>
        </>
      ) : null}
    </div>
  );
}
