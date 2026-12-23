'use client';

import { EXPORT_FORMATS, STOP_MAX_SPEED_KMH, STOP_MIN_DURATION_MS, can } from '@sentinel/shared';
import type { ExportFormat, PositionsStats } from '@sentinel/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';

import { exportTrack, fetchStats, historyKeys } from '../../lib/api/history';
import { fallbackFilename, saveBlob } from '../../lib/history/download';
import { coverageOf, isEmpty, stopStart } from '../../lib/history/stats';
import { useHistoryUi } from '../../lib/history/store';
import type { Window } from '../../lib/history/window';
import {
  formatAge,
  formatClock,
  formatDistance,
  formatLatLon,
  formatSpeed,
} from '../../lib/format';
import { EXPORT_FORMAT_HINTS, EXPORT_FORMAT_LABELS } from '../../lib/labels';
import { listState } from '../../lib/ui/list-state';
import { useApiClient, useSession } from '../session-provider';
import { Alert } from '../ui/alert';
import { Button } from '../ui/button';
import { ListPlaceholder } from '../ui/list-placeholder';
import { Spinner } from '../ui/spinner';

/** Une donnée et son libellé, alignés en colonne — même forme qu'en fiche véhicule. */
function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-0.5">
      <span className="shrink-0 text-[11px] text-ink-faint">{label}</span>
      <span className="text-right text-xs tabular-nums text-ink">{children}</span>
    </div>
  );
}

/**
 * Statistiques et exports d'une fenêtre (TASKS.md 7.11, PRD.md §2 F3).
 *
 * Les chiffres viennent du serveur — distance géodésique, vitesses, arrêts —,
 * jamais recalculés ici : une somme de distances faite en JavaScript sur des
 * coordonnées dériverait de plusieurs pour cent, et l'écran afficherait alors un
 * kilométrage différent de celui de l'export du même trajet.
 *
 * **Ce que le panneau ajoute, c'est la couverture.** Une fenêtre de 24 h
 * contenant deux heures de trace ne dit rien des vingt-deux autres : le rapport
 * est écrit, faute de quoi « 40 min à l'arrêt » se lirait comme un bilan de la
 * journée. C'est le même raisonnement que côté serveur, où `movingMs` se compte
 * sur la durée **couverte** et non sur la fenêtre demandée.
 */
export function StatsPanel({
  vehicleId,
  window,
  callSign,
}: {
  vehicleId: string;
  window: Window;
  /** Sert au nom de repli d'un export, si l'en-tête du serveur manque. */
  callSign: string;
}) {
  const client = useApiClient();
  const user = useSession((state) => state.user);
  const seek = useHistoryUi((state) => state.seek);

  const stats = useQuery({
    queryKey: historyKeys.stats(vehicleId, window),
    queryFn: ({ signal }) => fetchStats(client, vehicleId, window, signal),
    // Une fenêtre passée ne change plus : la recharger n'écrirait qu'une ligne
    // d'audit de plus.
    staleTime: Number.POSITIVE_INFINITY,
  });

  const download = useMutation({
    async mutationFn(format: ExportFormat) {
      const file = await exportTrack(client, vehicleId, window, format);

      saveBlob(file.blob, file.filename ?? fallbackFilename(callSign, window, format));
    },
  });

  const mayExport = user !== null && can(user, 'export', 'history');

  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto bg-surface">
      <header className="border-b border-line p-2.5">
        <h2 className="text-sm text-ink">Statistiques</h2>
        <p className="mt-0.5 text-[11px] text-ink-faint">
          {formatClock(Date.parse(window.from))} → {formatClock(Date.parse(window.to))}
        </p>
      </header>

      {/* Rien de mesuré n'est pas la même chose qu'un véhicule immobile :
          afficher « 0 km » et « 0 km/h » ferait passer un silence pour un
          stationnement. Le vide se dit donc, et se dit comme partout ailleurs
          (TASKS.md 7.14). */}
      <ListPlaceholder
        state={listState({
          pending: stats.isPending,
          failed: stats.isError,
          count: stats.data === undefined || isEmpty(stats.data) ? 0 : 1,
        })}
        loading="Calcul en cours…"
        failure="Les statistiques n’ont pas pu être calculées."
        empty="Aucune trame dans cette fenêtre : rien à mesurer."
        onRetry={() => {
          void stats.refetch();
        }}
      />

      {stats.data === undefined || isEmpty(stats.data) ? null : (
        <Figures stats={stats.data} onSeek={seek} />
      )}

      {mayExport ? (
        <div className="mt-auto space-y-2 border-t border-line p-2.5">
          <h3 className="text-[11px] font-medium uppercase tracking-wide text-ink-faint">Export</h3>

          <div className="flex flex-wrap gap-1.5">
            {EXPORT_FORMATS.map((format) => (
              <Button
                key={format}
                size="sm"
                variant="secondary"
                disabled={download.isPending}
                onClick={() => {
                  download.mutate(format);
                }}
              >
                {EXPORT_FORMAT_LABELS[format]}
                <span className="text-ink-faint"> · {EXPORT_FORMAT_HINTS[format]}</span>
              </Button>
            ))}
          </div>

          {/* Dit avant le clic, pas découvert après : SECURITY.md §5 fait de
              toute extraction un acte tracé nominativement. */}
          <p className="text-[11px] text-ink-faint">
            Toute extraction est enregistrée au journal d’audit, à votre nom.
          </p>

          {download.isPending ? <Spinner label="Extraction…" /> : null}

          {download.isError ? (
            <Alert tone="error">
              L’export n’a pas abouti. Rien n’a été enregistré sur le poste.
            </Alert>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** Les chiffres, une fois qu'ils existent. */
function Figures({ stats, onSeek }: { stats: PositionsStats; onSeek: (atMs: number) => void }) {
  const coverage = coverageOf(stats);

  return (
    <>
      <div className="border-b border-line p-2.5">
        <Field label="Distance">{formatDistance(stats.distanceM)}</Field>
        <Field label="Vitesse moyenne">{formatSpeed(stats.avgSpeedKmh)}</Field>
        <Field label="Vitesse maximale">{formatSpeed(stats.maxSpeedKmh)}</Field>
        <Field label="En mouvement">{formatAge(stats.movingMs)}</Field>
        <Field label="À l’arrêt">{formatAge(stats.stoppedMs)}</Field>
        <Field label="Points">{stats.pointCount}</Field>
      </div>

      <div className="border-b border-line p-2.5">
        <Field label="Couverture">
          {formatAge(coverage.coveredMs)} sur {formatAge(coverage.windowMs)}
        </Field>

        {coverage.partial ? (
          <p className="mt-1 text-[11px] leading-snug text-warn">
            {/* La nuance qui évite la fausse lecture : hors de cette période, le
                système ne sait rien — ni arrêt, ni mouvement. */}
            La trace ne couvre qu’une partie de la fenêtre. Hors de cette période, aucune trame n’a
            été reçue : ni arrêt ni mouvement ne peuvent en être déduits.
          </p>
        ) : null}
      </div>

      <div className="p-2.5">
        <h3 className="mb-1 text-[11px] font-medium uppercase tracking-wide text-ink-faint">
          Arrêts détectés
        </h3>

        {stats.stops.length === 0 ? (
          <p className="text-[11px] text-ink-muted">
            Aucun arrêt de plus de {formatAge(STOP_MIN_DURATION_MS)} sous {STOP_MAX_SPEED_KMH} km/h.
          </p>
        ) : (
          <ul className="space-y-1">
            {stats.stops.map((stop) => (
              <li key={`${stop.from}-${stop.to}`}>
                <button
                  type="button"
                  // Le seul lien entre les deux moitiés de l'écran : cliquer un
                  // arrêt place le curseur de rejeu à son début. Sans cela,
                  // retrouver un arrêt de dix minutes dans une trace de six
                  // heures se ferait à la souris, au jugé.
                  onClick={() => {
                    onSeek(stopStart(stop));
                  }}
                  className="w-full rounded px-1.5 py-1 text-left transition-colors hover:bg-elevated"
                >
                  <span className="flex items-baseline justify-between gap-2 text-xs">
                    <span className="tabular-nums text-ink">{formatClock(stopStart(stop))}</span>
                    <span className="tabular-nums text-ink-muted">
                      {formatAge(stop.durationMs)}
                    </span>
                  </span>
                  <span className="mt-0.5 block font-mono text-[11px] text-ink-faint">
                    {formatLatLon(stop.lat, stop.lon)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
