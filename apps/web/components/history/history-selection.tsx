'use client';

import type { AdminVehicleView } from '@sentinel/shared';

import { cn } from '../../lib/cn';
import { useHistoryUi } from '../../lib/history/store';
import { PRESETS, fromLocalInput, toLocalInput, windowIssue } from '../../lib/history/window';
import { Alert } from '../ui/alert';
import { Button } from '../ui/button';

const FIELD =
  'h-8 rounded border border-line bg-elevated px-2 text-xs text-ink disabled:opacity-60';

/**
 * Sélection d'un historique : un véhicule, une fenêtre (TASKS.md 7.10).
 *
 * **Rien ne part avant le bouton.** Chaque consultation d'historique est
 * journalisée nominativement (`VIEW_HISTORY`, SECURITY.md §6) : interroger le
 * serveur à chaque frappe dans un champ de date remplirait le journal d'audit
 * de consultations que personne n'a voulues, et qu'il faudrait pourtant
 * justifier. La requête part d'un geste, une fois.
 *
 * Les durées relatives sont proposées d'un clic parce que c'est ce qu'on
 * demande neuf fois sur dix ; les bornes absolues restent saisissables pour
 * relire une mission précise. Les deux écrivent dans les mêmes champs — un
 * raccourci qui remplit un formulaire, pas un second formulaire caché.
 */
export function HistorySelection({
  vehicles,
  directoryUnavailable,
  directoryFailed,
  loading,
}: {
  vehicles: readonly AdminVehicleView[];
  /** Le répertoire des véhicules n'est pas accessible à ce rôle. */
  directoryUnavailable: boolean;
  /** Il l'est, mais la requête a échoué. */
  directoryFailed: boolean;
  loading: boolean;
}) {
  const vehicleId = useHistoryUi((state) => state.vehicleId);
  const window = useHistoryUi((state) => state.window);
  const setVehicle = useHistoryUi((state) => state.setVehicle);
  const setWindow = useHistoryUi((state) => state.setWindow);
  const usePreset = useHistoryUi((state) => state.usePreset);
  const apply = useHistoryUi((state) => state.apply);

  const issue = windowIssue(window);
  const blocked = vehicleId === null || issue !== null || loading;

  return (
    <div className="shrink-0 space-y-2 border-b border-line px-3 py-2">
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-ink-faint">Véhicule</span>
          <select
            value={vehicleId ?? ''}
            disabled={vehicles.length === 0}
            onChange={(event) => {
              setVehicle(event.target.value === '' ? null : event.target.value);
            }}
            className={cn(FIELD, 'min-w-40')}
          >
            <option value="">— choisir —</option>
            {vehicles.map((vehicle) => (
              <option key={vehicle.id} value={vehicle.id}>
                {vehicle.callSign}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-ink-faint">Début</span>
          <input
            type="datetime-local"
            value={toLocalInput(window.from)}
            onChange={(event) => {
              const from = fromLocalInput(event.target.value);
              if (from !== null) setWindow({ ...window, from });
            }}
            className={FIELD}
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-ink-faint">Fin</span>
          <input
            type="datetime-local"
            value={toLocalInput(window.to)}
            onChange={(event) => {
              const to = fromLocalInput(event.target.value);
              if (to !== null) setWindow({ ...window, to });
            }}
            className={FIELD}
          />
        </label>

        <Button variant="primary" size="sm" disabled={blocked} onClick={apply}>
          {loading ? 'Chargement…' : 'Charger la trace'}
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-[11px] uppercase tracking-wide text-ink-faint">Fenêtre</span>
        {PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            onClick={() => {
              usePreset(preset.ms);
            }}
            className="rounded border border-line px-2 py-0.5 text-[11px] text-ink-muted transition-colors hover:border-line-strong hover:text-ink"
          >
            {preset.label}
          </button>
        ))}
      </div>

      {issue === null ? null : <Alert tone="info">{issue}</Alert>}

      {directoryFailed && !directoryUnavailable ? (
        <Alert tone="error">
          {/* Une liste déroulante vide se lit comme « aucun véhicule », ce qui
              est une conclusion sur la flotte. Ce n'en est pas une : c'est une
              requête qui n'a pas abouti (TASKS.md 7.14). */}
          Le répertoire des véhicules n’a pas pu être chargé : la liste de sélection reste vide.
        </Alert>
      ) : null}

      {directoryUnavailable ? (
        <Alert tone="error">
          {/* Depuis la tâche 7.13, `GET /vehicles` est ouverte à tout rôle qui a
              `read vehicle` — l'analyste compris, pour qui cet écran existe. Ce
              message ne concerne donc plus que les comptes machine, et il reste
              parce qu'un écran doit dire pourquoi il ne propose rien. */}
          Le répertoire des véhicules n’est pas accessible à votre rôle : la sélection d’un véhicule
          est donc impossible depuis cet écran.
        </Alert>
      ) : null}
    </div>
  );
}
