'use client';

import { can } from '@sentinel/shared';
import type { AlertType, AlertView } from '@sentinel/shared';
import { useState } from 'react';

import { callSignOf, explain } from '../../lib/alerts/context';
import { alertWriteFailure } from '../../lib/alerts/errors';
import { cn } from '../../lib/cn';
import { formatHourMinute } from '../../lib/format';
import { ALERT_TYPE_LABELS } from '../../lib/labels';
import { listState } from '../../lib/ui/list-state';
import { useSession } from '../session-provider';
import { useAlertActions } from '../alerts/use-alert-actions';
import { Alert } from '../ui/alert';
import { Card, CardHeader } from '../ui/card';
import { Icon } from '../ui/icon';
import type { IconName } from '../ui/icon';
import { ListPlaceholder } from '../ui/list-placeholder';

/** Pictogramme par type d'alerte. Deux types de zone partagent le même : c'est la même frontière. */
const ALERT_ICON: Record<AlertType, IconName> = {
  IMMOBILISATION: 'alerte-immobilisation',
  SORTIE_DE_ZONE: 'alerte-zone',
  ENTREE_ZONE_INTERDITE: 'alerte-zone',
  PERTE_COMM: 'alerte-liaison',
  BATTERIE_FAIBLE: 'alerte-batterie',
  EXCES_VITESSE: 'alerte-vitesse',
  DEVIATION_ITINERAIRE: 'alerte-deviation',
};

function AlertItem({ alert, onPick }: { alert: AlertView; onPick: (vehicleId: string) => void }) {
  const user = useSession((state) => state.user);
  const { acknowledge, resolve } = useAlertActions();

  const [closing, setClosing] = useState(false);
  const [resolution, setResolution] = useState('');

  const mayAck = user !== null && can(user, 'ack', 'alert');
  const mayResolve = user !== null && can(user, 'resolve', 'alert');

  const acknowledged = alert.status === 'ACQUITTEE';
  const urgent = alert.severity === 'URGENTE' || alert.severity === 'HAUTE';
  const callSign = callSignOf(alert);
  const reason = explain(alert);
  const busy = acknowledge.isPending || resolve.isPending;

  return (
    <li
      className={cn(
        'grid gap-1 border-b border-divider border-l-[3px] px-3 py-2',
        acknowledged ? 'border-l-idle opacity-[.72]' : urgent ? 'border-l-alert' : 'border-l-warn',
      )}
    >
      <div className="flex items-center gap-2">
        <Icon
          name={ALERT_ICON[alert.type]}
          size={20}
          strokeWidth={1.8}
          className={acknowledged ? 'text-idle' : urgent ? 'text-alert' : 'text-warn'}
        />
        <span className="text-[14px] font-semibold tracking-[.8px]">
          {ALERT_TYPE_LABELS[alert.type]}
        </span>
        <time className="ml-auto font-mono text-[11.5px] text-ink-muted">
          {formatHourMinute(Date.parse(alert.triggeredAt))}
        </time>
      </div>

      <p className="pl-7 text-[12.5px] leading-[1.3] text-ink-muted">
        {/* L'indicatif désigne : un clic entoure le véhicule sur la carte et
            ouvre sa fiche. C'est le chemin le plus court entre « il se passe
            quelque chose » et « où ? ». */}
        <button
          type="button"
          onClick={() => {
            onPick(alert.vehicleId);
          }}
          className="font-mono text-[12px] text-ink underline decoration-dotted underline-offset-2 hover:text-accent-hi"
        >
          {callSign ?? 'véhicule'}
        </button>
        {reason === null ? null : <span> — {reason}</span>}
      </p>

      {acknowledged && alert.ackAt !== null ? (
        <p className="pl-7 font-mono text-[11.5px] text-ink-faint">
          Prise en compte {formatHourMinute(Date.parse(alert.ackAt))}
        </p>
      ) : null}

      {closing ? (
        <div className="flex flex-col gap-1.5 pl-7">
          {/* Le commentaire de clôture est **obligatoire** (PRD.md §2 F5) : la
              maquette clôturait d'un clic, mais une alerte close sans motif
              rend le journal d'incident illisible trois mois plus tard. */}
          <input
            type="text"
            autoFocus
            value={resolution}
            onChange={(event) => {
              setResolution(event.target.value);
            }}
            aria-label="Motif de clôture"
            placeholder="Ce qui a été fait…"
            className="rounded-[4px] border border-line bg-input px-2 py-1 text-[12.5px] text-ink outline-none placeholder:text-ink-faint focus:border-accent"
          />
          <div className="flex gap-1.5">
            <button
              type="button"
              disabled={busy || resolution.trim() === ''}
              onClick={() => {
                resolve.mutate({ id: alert.id, resolution: resolution.trim() });
              }}
              className="rounded border border-accent bg-accent-soft px-2.5 py-[2px] text-[12.5px] tracking-[1px] text-accent-hi disabled:opacity-50"
            >
              CONFIRMER
            </button>
            <button
              type="button"
              onClick={() => {
                setClosing(false);
              }}
              className="rounded border border-line-strong px-2.5 py-[2px] text-[12.5px] tracking-[1px] text-ink-muted hover:text-ink"
            >
              ANNULER
            </button>
          </div>
        </div>
      ) : (
        <div className="flex gap-1.5 pl-7">
          {!acknowledged && mayAck ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                acknowledge.mutate(alert.id);
              }}
              className="rounded border border-warn px-2.5 py-[2px] text-[12.5px] tracking-[1px] text-warn hover:bg-warn hover:text-warn-ink disabled:opacity-50"
            >
              PRENDRE EN COMPTE
            </button>
          ) : null}

          {mayResolve ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setClosing(true);
              }}
              className="rounded border border-accent px-2.5 py-[2px] text-[12.5px] tracking-[1px] text-accent-hi hover:bg-accent-soft disabled:opacity-50"
            >
              CLÔTURER
            </button>
          ) : null}
        </div>
      )}

      {acknowledge.isError || resolve.isError ? (
        <Alert tone="error" className="ml-7">
          {alertWriteFailure(acknowledge.error ?? resolve.error)}
        </Alert>
      ) : null}
    </li>
  );
}

/**
 * Alertes récentes (design SITAC v2, § 7).
 *
 * La colonne de droite du poste : ce qui appelle une réaction, trié par le
 * serveur du plus récent au plus ancien. Le cycle est celui du PRD — active →
 * acquittée → résolue — et non celui de la maquette, qui faisait disparaître
 * l'alerte d'un clic : ici la clôture réclame un motif, parce que c'est lui
 * qu'on relira.
 */
export function AlertFeed({
  alerts,
  pending,
  failed,
  onRetry,
  onPick,
}: {
  alerts: readonly AlertView[];
  pending: boolean;
  failed: boolean;
  onRetry: () => void;
  onPick: (vehicleId: string) => void;
}) {
  const fresh = alerts.filter((alert) => alert.status === 'ACTIVE').length;

  return (
    <Card className="flex-[1.3]">
      <CardHeader
        title="ALERTES RÉCENTES"
        icon={<Icon name="alerts" size={16} className="text-khaki" strokeWidth={1.8} />}
        action={
          fresh === 0 ? null : (
            <span className="rounded-[9px] bg-alert px-2 py-px font-mono text-[11px] font-semibold text-white">
              {fresh} {fresh === 1 ? 'NOUVELLE' : 'NOUVELLES'}
            </span>
          )
        }
      />

      <ListPlaceholder
        state={listState({ pending, failed, count: alerts.length })}
        loading="Chargement des alertes…"
        failure="Les alertes n’ont pas pu être chargées."
        empty="Aucune alerte à traiter."
        onRetry={onRetry}
      />

      {alerts.length === 0 ? null : (
        <ul className="min-h-0 flex-1 overflow-y-auto">
          {alerts.map((alert) => (
            <AlertItem key={alert.id} alert={alert} onPick={onPick} />
          ))}
        </ul>
      )}
    </Card>
  );
}
