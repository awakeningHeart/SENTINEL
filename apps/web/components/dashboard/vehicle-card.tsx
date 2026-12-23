'use client';

import type { FleetVehicle, VehicleStatus } from '@sentinel/shared';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

import { cn } from '../../lib/cn';
import { batteryLevel } from '../../lib/fleet/reading';
import {
  formatAge,
  formatBattery,
  formatCardinal,
  formatHeading,
  formatHourMinute,
  formatSpeed,
} from '../../lib/format';
import { useHistoryUi } from '../../lib/history/store';
import { statusAt } from '../../lib/map/status';
import { useNavProgress } from '../../lib/nav/progress';
import { VEHICLE_TYPE_LABELS } from '../../lib/labels';

/** Ce que dit la pastille d'état, et sur quel fond. */
const STATE_BADGE: Record<VehicleStatus, { text: string; className: string }> = {
  EN_LIGNE: { text: 'LIAISON NORMALE', className: 'bg-accent-soft text-accent-hi' },
  RETARD: { text: 'RETARD DE TRANSMISSION', className: 'bg-warn-soft text-warn' },
  PERDU: { text: 'SILENCIEUX — EN DIFFICULTÉ', className: 'bg-alert-soft text-alert-ink' },
  PANNE: { text: 'HORS SERVICE', className: 'bg-raise text-ink-muted' },
};

const BATTERY_TONE = {
  critique: { text: 'text-alert', bar: 'bg-alert' },
  faible: { text: 'text-warn', bar: 'bg-warn' },
  normal: { text: 'text-ok', bar: 'bg-ok' },
  inconnu: { text: 'text-ink-muted', bar: 'bg-idle' },
} as const;

function Cell({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="bg-elevated px-2.5 py-[7px]">
      <p className="text-[11px] tracking-[1.5px] text-ink-faint">{label}</p>
      <div className="mt-0.5 font-mono text-[14px]">{children}</div>
    </div>
  );
}

/**
 * Fiche véhicule en surimpression de la carte (design SITAC v2, § 4).
 *
 * Quatre chiffres et deux gestes. Les quatre chiffres sont ceux qu'on lit avant
 * de décider : vitesse, cap, âge de la position, batterie du boîtier — le
 * dernier n'étant pas un détail, un boîtier à 12 % cessera d'émettre avant la
 * fin de la mission.
 *
 * **Le double horodatage est conservé** : la fiche donne
 * l'heure de la trame *et* son âge de réception quand les deux diffèrent. Un lot
 * remonté après une coupure porte une position d'il y a trente minutes reçue il
 * y a dix secondes ; confondre les deux ferait prendre une trace rattrapée pour
 * un véhicule immobile.
 *
 * Escape ferme la fiche, comme partout ailleurs dans l'application.
 */
export function VehicleCard({
  vehicle,
  elapsedMs,
  onClose,
  onContact,
}: {
  vehicle: FleetVehicle;
  elapsedMs: number;
  onClose: () => void;
  onContact: () => void;
}) {
  const router = useRouter();
  const setHistoryVehicle = useHistoryUi((state) => state.setVehicle);

  const status = statusAt(vehicle, elapsedMs);
  const position = vehicle.lastPosition;
  const badge = STATE_BADGE[status];
  const battery = BATTERY_TONE[batteryLevel(position?.batteryPct ?? null)];

  useEffect(() => {
    function onKey(event: KeyboardEvent): void {
      const target = event.target;
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    }

    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const ageMs = position === null ? null : position.ageMs + elapsedMs;
  const delayed = position !== null && position.ageMs - position.receivedAgeMs > 60_000;

  return (
    <aside className="absolute right-2.5 top-2.5 z-[950] w-[252px] overflow-hidden rounded-lg border border-line-strong bg-surface shadow-[0_6px_24px_rgba(0,0,0,.5)]">
      <div className="flex items-baseline gap-2 px-3 pb-1 pt-2.5">
        <h3 className="text-[20px] font-bold tracking-[1.5px]">{vehicle.callSign}</h3>
        <span className="text-[12.5px] tracking-[1.5px] text-khaki">
          {VEHICLE_TYPE_LABELS[vehicle.type]}
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Fermer la fiche"
          className="ml-auto text-[17px] leading-none text-ink-faint hover:text-ink"
        >
          ✕
        </button>
      </div>

      <span
        className={cn(
          'mx-3 mb-2 inline-block rounded-[3px] px-2.5 py-0.5 text-[12px] font-semibold tracking-[1.5px]',
          badge.className,
        )}
      >
        {badge.text}
      </span>

      <div className="grid grid-cols-2 gap-px border-t border-line bg-line">
        <Cell label="VITESSE">{formatSpeed(position?.speedKmh ?? null)}</Cell>
        <Cell label="DIRECTION">
          {position?.headingDeg === null || position === null
            ? '—'
            : `${formatHeading(position.headingDeg)} ${formatCardinal(position.headingDeg)}`}
        </Cell>
        <Cell label="DERNIÈRE POSITION">
          {position === null ? (
            '—'
          ) : (
            <>
              {formatHourMinute(Date.parse(position.deviceTime))}{' '}
              <span className="text-ink-faint">({formatAge(ageMs ?? 0)})</span>
            </>
          )}
        </Cell>
        <Cell label="BATTERIE BOÎTIER">
          <span className={battery.text}>{formatBattery(position?.batteryPct ?? null)}</span>
          {position?.batteryPct === null || position === null ? null : (
            <span className="mt-1.5 block h-[5px] overflow-hidden rounded-[3px] border border-line bg-input">
              <span
                className={cn('block h-full', battery.bar)}
                style={{ width: `${Math.max(0, Math.min(100, position.batteryPct))}%` }}
              />
            </span>
          )}
        </Cell>
      </div>

      {delayed && position !== null ? (
        <p className="border-t border-line px-3 py-1.5 font-mono text-[11px] text-warn">
          Trame différée : reçue il y a {formatAge(position.receivedAgeMs + elapsedMs)}
        </p>
      ) : null}

      <div className="flex gap-1.5 border-t border-line px-3 py-2.5">
        <button
          type="button"
          onClick={() => {
            // Le parcours n'est pas dessiné ici : l'écran d'historique le fait
            // déjà, avec son curseur et ses vitesses de rejeu. Y emmener le
            // véhicule désigné vaut mieux qu'une seconde trace, moins complète,
            // posée sur la carte du tableau de bord.
            setHistoryVehicle(vehicle.vehicleId);
            // `router.push`, pas un `<Link>` : `RouteProgress` ne peut pas
            // l'intercepter par le clic, il faut le lui dire.
            useNavProgress.getState().start();
            router.push('/history');
          }}
          className="flex-1 rounded-[5px] border border-line-strong bg-raise py-1.5 text-[13.5px] tracking-[1.5px] text-ink hover:border-khaki"
        >
          PARCOURS
        </button>
        <button
          type="button"
          onClick={onContact}
          className="flex-1 rounded-[5px] border border-accent bg-accent-soft py-1.5 text-[13.5px] tracking-[1.5px] text-accent-hi hover:bg-accent hover:text-accent-ink"
        >
          CONTACTER
        </button>
      </div>
    </aside>
  );
}
