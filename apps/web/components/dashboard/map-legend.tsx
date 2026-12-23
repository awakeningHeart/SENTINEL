import { STATUS_COLORS, STATUS_LABELS } from '../../lib/map/status';
import { ZONE_COLORS } from '../../lib/map/zones';

/**
 * Légende de la carte (design SITAC v2, § « Légende »).
 *
 * Posée dans le coin bas gauche, sur la carte, plutôt que dans un panneau : on
 * la lit en regardant la carte, pas en la quittant. Elle ne liste que ce que
 * cette carte affiche — trois états de liaison et trois genres de zone. La
 * maquette y ajoutait « menace détectée » et « base militaire » ; ni l'une ni
 * l'autre n'existe dans SENTINEL, et une légende qui nomme des symboles absents
 * fait chercher ce qui n'est pas là.
 */
export function MapLegend() {
  return (
    <div className="absolute bottom-2.5 left-2.5 z-[900] grid gap-1 rounded-md border border-line bg-surface px-3 py-2 text-[12.5px] tracking-[.8px] text-ink-muted">
      <p className="text-[11.5px] font-semibold tracking-[2px] text-khaki">LÉGENDE</p>

      {(['EN_LIGNE', 'RETARD', 'PERDU'] as const).map((status) => (
        <p key={status} className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className="size-[11px] shrink-0 rounded-full"
            style={{ background: STATUS_COLORS[status] }}
          />
          {STATUS_LABELS[status]}
        </p>
      ))}

      <p className="flex items-center gap-2">
        <span
          aria-hidden="true"
          className="h-[9px] w-[14px] shrink-0 border-[1.5px] border-dashed"
          style={{ borderColor: ZONE_COLORS.AUTORISEE }}
        />
        Zone autorisée
      </p>
      <p className="flex items-center gap-2">
        <span
          aria-hidden="true"
          className="h-[9px] w-[14px] shrink-0 border-[1.5px] border-dashed"
          style={{ borderColor: ZONE_COLORS.INTERDITE }}
        />
        Zone interdite
      </p>
    </div>
  );
}
