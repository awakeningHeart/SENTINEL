'use client';

import { can } from '@sentinel/shared';
import type { AlertView } from '@sentinel/shared';
import { useState } from 'react';

import { callSignOf, explain, positionOf } from '../../lib/alerts/context';
import { alertWriteFailure } from '../../lib/alerts/errors';
import { cn } from '../../lib/cn';
import { formatAge, formatLatLon } from '../../lib/format';
import { ALERT_STATUS_LABELS, ALERT_TYPE_LABELS } from '../../lib/labels';
import { useSession } from '../session-provider';
import { Alert } from '../ui/alert';
import { Button } from '../ui/button';
import { SeverityBadge } from '../ui/severity-badge';
import { useAlertActions } from './use-alert-actions';

/**
 * Âge d'une alerte, mesuré sur l'horloge du poste.
 *
 * `triggeredAt` vient du serveur ; le comparer à `Date.now()` suppose les deux
 * horloges alignées. L'approximation est acceptable ici, pour la même raison
 * qu'en messagerie et pas pour les statuts de véhicule : **rien ne bascule sur
 * ce calcul**. La sévérité est décidée par le serveur, la couleur en découle, et
 * l'âge n'est qu'une lecture. L'API ne rend pas d'âge précalculé pour les
 * alertes comme elle le fait pour les positions ; la nuance est notée pour
 * qu'on ne croie pas à un oubli.
 */
function ageOf(alert: AlertView, now: number): number {
  return Math.max(0, now - Date.parse(alert.triggeredAt));
}

/**
 * Une alerte de la console (TASKS.md 7.8).
 *
 * Quatre choses, dans cet ordre : **quoi** (type et sévérité), **qui**
 * (l'indicatif figé au déclenchement), **quand** (l'âge), **pourquoi** (le fait
 * constaté et son seuil). Sans la quatrième, une console ne dit que « il s'est
 * passé quelque chose » et l'opérateur doit aller chercher ailleurs ce qui
 * décide de sa conduite.
 *
 * Les deux gestes du cycle de vie sont ici, et pas ailleurs : acquitter — « vue
 * et prise en compte » — et clore, avec un commentaire **obligatoire** (PRD.md
 * §2 F5). Le formulaire de clôture s'ouvre sur place plutôt qu'en boîte de
 * dialogue : la liste reste lisible pendant qu'on écrit ce qu'on a fait.
 */
export function AlertRow({ alert, now }: { alert: AlertView; now: number }) {
  const user = useSession((state) => state.user);
  const { acknowledge, resolve } = useAlertActions();

  const [closing, setClosing] = useState(false);
  const [resolution, setResolution] = useState('');

  const mayAck = user !== null && can(user, 'ack', 'alert');
  const mayResolve = user !== null && can(user, 'resolve', 'alert');

  const busy = acknowledge.isPending || resolve.isPending;
  const reason = explain(alert);
  const callSign = callSignOf(alert);
  const position = positionOf(alert);

  const failure =
    acknowledge.error !== null
      ? alertWriteFailure(acknowledge.error)
      : resolve.error !== null
        ? alertWriteFailure(resolve.error)
        : null;

  return (
    <li
      className={cn(
        'rounded border px-2.5 py-2',
        // L'urgence se voit avant d'être lue : une bordure, pas un fond plein,
        // qui rendrait le texte moins lisible que celui des autres lignes.
        alert.severity === 'URGENTE' && alert.status === 'ACTIVE'
          ? 'border-alert/60 bg-alert/5'
          : 'border-line bg-surface',
      )}
    >
      <div className="flex items-baseline justify-between gap-2">
        <div className="flex min-w-0 items-baseline gap-2">
          <SeverityBadge severity={alert.severity} />
          <span className="truncate text-sm text-ink">{ALERT_TYPE_LABELS[alert.type]}</span>
          {callSign === null ? null : (
            <span className="shrink-0 font-mono text-xs text-ink-muted">{callSign}</span>
          )}
        </div>

        {/* Aucune donnée sans son âge (PRD.md §5). */}
        <span className="shrink-0 text-[11px] tabular-nums text-ink-faint">
          il y a {formatAge(ageOf(alert, now))}
        </span>
      </div>

      {reason === null ? null : (
        <p className="mt-1 text-xs leading-snug text-ink-muted">{reason}</p>
      )}

      {position === null ? null : (
        // L'endroit du fait constaté — pour une perte de liaison, le dernier
        // point connu, c'est-à-dire celui d'où part une recherche. En degrés
        // décimaux, la forme qui se recopie dans un autre outil sans conversion.
        <p className="mt-0.5 font-mono text-[11px] text-ink-faint">
          {formatLatLon(position.lat, position.lon)}
        </p>
      )}

      <p className="mt-1 text-[11px] text-ink-faint">
        {ALERT_STATUS_LABELS[alert.status]}
        {alert.status === 'RESOLUE' && alert.resolution !== null ? (
          // Le commentaire de clôture est la trace de ce qui a été fait : le
          // masquer reviendrait à l'avoir exigé pour rien.
          <span className="text-ink-muted"> · {alert.resolution}</span>
        ) : null}
      </p>

      {failure === null ? null : (
        <Alert tone="error" className="mt-1.5">
          {failure}
        </Alert>
      )}

      {closing ? (
        <form
          className="mt-2 space-y-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            const comment = resolution.trim();
            if (comment === '' || busy) return;

            resolve.mutate(
              { id: alert.id, resolution: comment },
              {
                onSuccess: () => {
                  setClosing(false);
                  setResolution('');
                },
              },
            );
          }}
        >
          <label className="block text-[11px] text-ink-muted" htmlFor={`resolution-${alert.id}`}>
            Ce qui a été fait — obligatoire
          </label>
          <textarea
            id={`resolution-${alert.id}`}
            value={resolution}
            maxLength={500}
            rows={2}
            disabled={busy}
            onChange={(event) => {
              setResolution(event.target.value);
            }}
            className="w-full rounded border border-line bg-elevated px-2 py-1 text-xs text-ink placeholder:text-ink-faint disabled:opacity-60"
            placeholder="Équipage joint, véhicule reparti."
          />

          <div className="flex gap-1.5">
            <Button
              type="submit"
              size="sm"
              variant="primary"
              disabled={busy || resolution.trim() === ''}
            >
              {resolve.isPending ? 'Clôture…' : 'Clore l’alerte'}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setClosing(false);
              }}
            >
              Annuler
            </Button>
          </div>
        </form>
      ) : (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {mayAck && alert.status === 'ACTIVE' ? (
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => {
                acknowledge.mutate(alert.id);
              }}
            >
              {acknowledge.isPending ? 'Acquittement…' : 'Acquitter'}
            </Button>
          ) : null}

          {mayResolve && alert.status !== 'RESOLUE' ? (
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => {
                setClosing(true);
              }}
            >
              Clore…
            </Button>
          ) : null}
        </div>
      )}
    </li>
  );
}
