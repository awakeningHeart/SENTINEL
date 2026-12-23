'use client';

import { can } from '@sentinel/shared';
import type { GeofenceKind, GeofenceView, UpdateGeofenceInput } from '@sentinel/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { deleteGeofence, geofenceKeys, updateGeofence } from '../../lib/api/geofences';
import { zoneWriteFailure } from '../../lib/geofences/errors';
import { useZoneUi } from '../../lib/geofences/store';
import { formatArea } from '../../lib/format';
import { GEOFENCE_KIND_EFFECTS, GEOFENCE_KIND_LABELS } from '../../lib/labels';
import { ZONE_COLORS } from '../../lib/map/zones';
import { useApiClient, useSession } from '../session-provider';
import { Alert } from '../ui/alert';
import { Button } from '../ui/button';
import { TextField } from '../ui/text-field';
import { KindChoice } from './kind-choice';

/** Une donnée et son libellé, alignés en colonne — même forme qu'en fiche véhicule. */
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-0.5">
      <span className="shrink-0 text-[11px] text-ink-faint">{label}</span>
      <span className="text-right text-xs text-ink">{children}</span>
    </div>
  );
}

/**
 * Fiche d'une zone désignée (TASKS.md 7.7).
 *
 * Trois écritures y vivent, et une seule est destructrice :
 *
 *   - **nom et type** se corrigent dans le formulaire ; le bouton n'apparaît
 *     que si quelque chose a changé, sinon on ne saurait pas ce qu'on envoie ;
 *   - **activer / désactiver** est une bascule à part, parce que c'en est une :
 *     une zone désactivée ne déclenche plus rien mais reste dessinée, ce que
 *     l'interface écrit noir sur blanc ;
 *   - **supprimer** demande une confirmation explicite (PRD.md §5). En deux
 *     temps sur place plutôt qu'en boîte de dialogue : le bouton devient sa
 *     propre confirmation, et la carte reste visible pendant qu'on décide.
 *
 * Le composant est monté avec `key={zone.id}` : changer de zone remonte la
 * fiche et remet le formulaire à l'état de la nouvelle zone. Sans cela, un nom
 * à demi corrigé passerait d'une zone à l'autre.
 */
export function ZoneSheet({ zone }: { zone: GeofenceView }) {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const user = useSession((state) => state.user);

  const select = useZoneUi((state) => state.select);
  const edit = useZoneUi((state) => state.edit);

  const [name, setName] = useState(zone.name);
  const [kind, setKind] = useState<GeofenceKind>(zone.kind);
  const [confirming, setConfirming] = useState(false);

  const mayUpdate = user !== null && can(user, 'update', 'geofence');
  const mayDelete = user !== null && can(user, 'delete', 'geofence');

  const patch = useMutation({
    mutationFn: (input: UpdateGeofenceInput) => updateGeofence(client, zone.id, input),
    onSuccess() {
      void queryClient.invalidateQueries({ queryKey: geofenceKeys.list() });
    },
  });

  const remove = useMutation({
    mutationFn: () => deleteGeofence(client, zone.id),
    onSuccess() {
      void queryClient.invalidateQueries({ queryKey: geofenceKeys.list() });
      // Plus rien à désigner : la fiche se referme d'elle-même plutôt que de
      // rester ouverte sur une zone qui n'existe plus.
      select(null);
    },
  });

  const trimmed = name.trim();
  const renamed = trimmed !== '' && trimmed !== zone.name;
  const retyped = kind !== zone.kind;
  const busy = patch.isPending || remove.isPending;

  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto bg-surface">
      <header className="flex items-start justify-between gap-2 border-b border-line p-2.5">
        <div className="min-w-0">
          <h2 className="flex items-center gap-1.5 text-sm text-ink">
            <span
              aria-hidden="true"
              className="size-2.5 shrink-0 rounded-full"
              style={{ backgroundColor: ZONE_COLORS[zone.kind] }}
            />
            <span className="truncate">{zone.name}</span>
          </h2>
          <p className="mt-0.5 text-[11px] text-ink-faint">
            {GEOFENCE_KIND_LABELS[zone.kind]} — {GEOFENCE_KIND_EFFECTS[zone.kind]}
          </p>
        </div>

        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            select(null);
          }}
          aria-label="Fermer la fiche de zone"
        >
          ✕
        </Button>
      </header>

      <div className="border-b border-line p-2.5">
        <Field label="Surface">
          <span className="font-mono tabular-nums">{formatArea(zone.areaM2)}</span>
        </Field>
        {/* L'unité est dite, pas nommée : l'interface n'a pas de répertoire des
            unités (aucune tâche de la phase 7 n'en installe un), et inventer un
            nom serait pire que de n'en donner aucun. Ce qui compte ici est la
            distinction entre une zone locale et une zone qui contraint tout le
            monde. */}
        <Field label="Portée">
          {zone.unitId === null ? 'toute la flotte' : 'rattachée à une unité'}
        </Field>
        <Field label="État">
          {zone.isActive ? (
            'active'
          ) : (
            // Ce que « inactive » veut dire, pas seulement le mot : c'est la
            // différence entre une zone qui décide et une zone qui décore.
            <span className="text-ink-muted">inactive — ne déclenche aucune alerte</span>
          )}
        </Field>
      </div>

      {mayUpdate ? (
        <div className="space-y-3 border-b border-line p-2.5">
          <TextField
            label="Nom"
            value={name}
            maxLength={120}
            disabled={busy}
            onChange={(event) => {
              setName(event.target.value);
            }}
          />

          <KindChoice value={kind} onChange={setKind} disabled={busy} />

          {renamed || retyped ? (
            <div className="flex gap-1.5">
              <Button
                size="sm"
                variant="primary"
                disabled={busy}
                onClick={() => {
                  patch.mutate({
                    ...(renamed ? { name: trimmed } : {}),
                    ...(retyped ? { kind } : {}),
                  });
                }}
              >
                Enregistrer
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setName(zone.name);
                  setKind(zone.kind);
                }}
              >
                Rétablir
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="space-y-2 p-2.5">
        {mayUpdate ? (
          <div className="flex flex-wrap gap-1.5">
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => {
                edit(zone);
              }}
            >
              Modifier le tracé
            </Button>

            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => {
                patch.mutate({ isActive: !zone.isActive });
              }}
            >
              {zone.isActive ? 'Désactiver' : 'Réactiver'}
            </Button>
          </div>
        ) : null}

        {mayDelete ? (
          confirming ? (
            <div className="space-y-1.5 rounded border border-alert/60 bg-alert/10 p-2">
              <p className="text-xs text-alert">
                Supprimer « {zone.name} » ? Les alertes qu’elle produisait cesseront.
              </p>
              <div className="flex gap-1.5">
                <Button
                  size="sm"
                  variant="danger"
                  disabled={busy}
                  onClick={() => {
                    remove.mutate();
                  }}
                >
                  {remove.isPending ? 'Suppression…' : 'Confirmer la suppression'}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    setConfirming(false);
                  }}
                >
                  Annuler
                </Button>
              </div>
            </div>
          ) : (
            <Button
              size="sm"
              variant="danger"
              disabled={busy}
              onClick={() => {
                setConfirming(true);
              }}
            >
              Supprimer
            </Button>
          )
        ) : null}

        {patch.isError ? <Alert tone="error">{zoneWriteFailure(patch.error)}</Alert> : null}
        {remove.isError ? <Alert tone="error">{zoneWriteFailure(remove.error)}</Alert> : null}
      </div>
    </div>
  );
}
