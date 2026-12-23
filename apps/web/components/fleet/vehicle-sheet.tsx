'use client';

import { can } from '@sentinel/shared';
import type { FleetVehicle } from '@sentinel/shared';
import { useEffect } from 'react';
import type { ReactNode } from 'react';

import { cn } from '../../lib/cn';
import type { BatteryLevel } from '../../lib/fleet/reading';
import { batteryLevel, readPosition } from '../../lib/fleet/reading';
import {
  formatAge,
  formatBattery,
  formatHeading,
  formatLatLon,
  formatSpeed,
} from '../../lib/format';
import { VEHICLE_TYPE_LABELS } from '../../lib/labels';
import { statusAt } from '../../lib/map/status';
import { useSession } from '../session-provider';
import { Button } from '../ui/button';
import { StatusBadge } from '../ui/status-badge';
import { VehicleMessages } from './vehicle-messages';

/** Une donnée et son libellé, alignés en colonne. */
function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-0.5">
      <span className="shrink-0 text-[11px] text-ink-faint">{label}</span>
      <span className="text-right text-xs text-ink">{children}</span>
    </div>
  );
}

const BATTERY_TONE: Record<BatteryLevel, string> = {
  critique: 'text-alert',
  faible: 'text-warn',
  normal: 'text-ink',
  inconnu: 'text-ink-faint',
};

const BATTERY_NOTE: Record<BatteryLevel, string | null> = {
  // Les mots reprennent la lecture de la règle d'alerte, qui hausse la
  // sévérité au même seuil : « perte de liaison prochaine ».
  critique: 'niveau critique — extinction prochaine du terminal',
  faible: 'sous le seuil d’alerte',
  normal: null,
  inconnu: null,
};

/**
 * Fiche véhicule (TASKS.md 7.5).
 *
 * Tout vient de l'instantané de flotte déjà en cache — position, âges,
 * batterie : aucune requête supplémentaire pour l'ouvrir. Seuls les messages
 * en demandent une, et seulement si le rôle y a droit.
 */
export function VehicleSheet({
  vehicle,
  elapsedMs,
  onClose,
}: {
  vehicle: FleetVehicle;
  elapsedMs: number;
  onClose: () => void;
}) {
  const user = useSession((state) => state.user);

  useEffect(() => {
    // Échap ferme la fiche, comme elle abandonne un tracé (TASKS.md 7.14) :
    // la croix est le seul chemin de sortie à la souris, et au clavier elle se
    // trouve en remontant toute la fiche. Aucune collision à craindre — la
    // fiche véhicule et les feuilles de dessin ne s'affichent jamais ensemble.
    // Un champ de saisie garde Échap pour lui, comme ailleurs.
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

  const position = vehicle.lastPosition;
  const status = statusAt(vehicle, elapsedMs);
  const battery = batteryLevel(position?.batteryPct ?? null);
  const reading = position === null ? null : readPosition(position, elapsedMs);

  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto bg-surface">
      <header className="flex items-start justify-between gap-2 border-b border-line p-2.5">
        <div>
          <h2 className="font-mono text-sm text-ink">{vehicle.callSign}</h2>
          <p className="mt-0.5 flex items-center gap-2 text-[11px] text-ink-faint">
            <StatusBadge status={status} className="text-ink-muted" />
            <span>{VEHICLE_TYPE_LABELS[vehicle.type]}</span>
          </p>
        </div>

        <Button size="sm" variant="ghost" onClick={onClose} aria-label="Fermer la fiche">
          ✕
        </Button>
      </header>

      {position === null || reading === null ? (
        <p className="p-2.5 text-xs text-ink-muted">
          {/* « Jamais vu » et non « position inconnue » : aucune trame n'est
              jamais arrivée de ce terminal, ce qui est une information sur la
              liaison, pas une lacune de l'affichage. */}
          Aucune trame reçue de ce véhicule. Ni position, ni batterie, ni cap.
        </p>
      ) : (
        <section className="p-2.5">
          <Field label="Position">
            <span className="font-mono">{formatLatLon(position.lat, position.lon)}</span>
          </Field>

          {/*
           * Les deux âges, toujours. `deviceTime` dit de quand
           * date la position, `serverTime` de quand date sa réception. N'en
           * montrer qu'un ferait passer un lot rattrapé pour un véhicule
           * immobile — ou l'inverse.
           */}
          <Field label="Position datée de">
            <span className="tabular-nums">il y a {formatAge(reading.positionAgeMs)}</span>
          </Field>

          <Field label="Reçue">
            <span className="tabular-nums">il y a {formatAge(reading.receivedAgeMs)}</span>
          </Field>

          {reading.delayed ? (
            <p className="my-1 rounded border border-warn/50 bg-warn/10 px-2 py-1 text-[11px] leading-snug text-warn">
              Trame différée : relevée {formatAge(reading.transitMs)} avant d’arriver. Le véhicule a
              pu se déplacer depuis.
            </p>
          ) : null}

          <Field label="Vitesse">
            <span className="tabular-nums">{formatSpeed(position.speedKmh)}</span>
          </Field>

          <Field label="Cap">
            <span className="tabular-nums">{formatHeading(position.headingDeg)}</span>
          </Field>

          <Field label="Contact">
            {position.ignition === null ? '—' : position.ignition ? 'mis' : 'coupé'}
          </Field>

          <Field label="Batterie">
            <span className={cn('tabular-nums', BATTERY_TONE[battery])}>
              {formatBattery(position.batteryPct)}
            </span>
          </Field>

          {BATTERY_NOTE[battery] === null ? null : (
            <p className={cn('text-[11px] leading-snug', BATTERY_TONE[battery])}>
              {BATTERY_NOTE[battery]}
            </p>
          )}
        </section>
      )}

      {/* La messagerie est refusée à l'`ANALYSTE` (PRD.md §1) : la section
          disparaît plutôt que de s'afficher vide, ce qui se lirait « aucun
          message » au lieu de « pas d'accès ». Le serveur refuse de toute
          façon la requête ; ceci évite d'aller la chercher pour rien. */}
      {user !== null && can(user, 'read', 'message') ? (
        <VehicleMessages vehicleId={vehicle.vehicleId} />
      ) : null}
    </div>
  );
}
