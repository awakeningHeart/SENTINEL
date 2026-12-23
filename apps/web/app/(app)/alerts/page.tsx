'use client';

import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo } from 'react';

import { AlertFilters } from '../../../components/alerts/alert-filters';
import { AlertRow } from '../../../components/alerts/alert-row';
import { useApiClient } from '../../../components/session-provider';
import { Button } from '../../../components/ui/button';
import { Card, CardHeader } from '../../../components/ui/card';
import { Icon } from '../../../components/ui/icon';
import { ListPlaceholder } from '../../../components/ui/list-placeholder';
import { sharedChime } from '../../../lib/alerts/chime';
import type { ChimeState } from '../../../lib/alerts/chime';
import { ALERTS_PAGE_SIZE, isFiltered, sortForConsole } from '../../../lib/alerts/filters';
import { useAlertUi } from '../../../lib/alerts/store';
import { alertKeys, fetchAlerts } from '../../../lib/api/alerts';
import { useNow } from '../../../lib/hooks/use-now';
import { listState } from '../../../lib/ui/list-state';

/** Ce que l'opérateur lit à propos du son, selon ce que le navigateur autorise. */
const SOUND_LABELS: Record<ChimeState, string> = {
  inconnu: 'état inconnu',
  autorise: 'actif sur les alertes urgentes',
  bloque: 'bloqué par le navigateur',
  indisponible: 'non disponible sur ce navigateur',
};

/**
 * Console d'alertes (TASKS.md 7.8, PRD.md §2 F5).
 *
 * Une liste triée **par urgence**, pas par heure : le serveur rend les plus
 * récentes, ce qui est le bon ordre pour une page et le mauvais pour une
 * console — une entrée en zone interdite d'il y a trois minutes passe avant une
 * batterie faible d'il y a une minute.
 *
 * Aucun défilement infini. La console montre les cinquante premières et **dit**
 * qu'il en reste : « une console noyée d'alertes est une console ignorée », et
 * la réponse au « il en manque » est un filtre, pas un défilement de mille
 * lignes qu'on parcourt en diagonale.
 *
 * Le réglage du **son** vit ici plutôt que dans un menu de préférences : c'est
 * l'écran de celui qui veille, et l'état réel — autorisé, bloqué, coupé — doit
 * pouvoir se lire au moment où l'on se demande si l'on entendra la prochaine
 * alerte.
 */
export default function AlertsPage() {
  const client = useApiClient();
  const now = useNow();

  const filters = useAlertUi((state) => state.filters);
  const muted = useAlertUi((state) => state.muted);
  const sound = useAlertUi((state) => state.sound);
  const setMuted = useAlertUi((state) => state.setMuted);
  const noteSound = useAlertUi((state) => state.noteSound);
  const restore = useAlertUi((state) => state.restore);

  const alerts = useQuery({
    queryKey: alertKeys.list(filters),
    queryFn: ({ signal }) => fetchAlerts(client, filters, signal),
  });

  useEffect(() => {
    restore();
    // Sondage sans le moindre son : on lit seulement si le navigateur
    // autoriserait la lecture. Sans lui, « son bloqué » ne se découvrirait
    // qu'en n'entendant pas la première alerte urgente.
    noteSound(sharedChime().probe());
  }, [restore, noteSound]);

  const shown = useMemo(() => sortForConsole(alerts.data?.alerts ?? []), [alerts.data]);
  const truncated = alerts.data?.nextCursor !== null && alerts.data?.nextCursor !== undefined;

  return (
    <Card className="h-full">
      <CardHeader
        title="CONSOLE D’ALERTES"
        icon={<Icon name="alerts" size={16} className="text-khaki" strokeWidth={1.8} />}
        count={shown.length === 0 ? '—' : `(${shown.length})`}
      />

      <AlertFilters />

      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-3 py-1.5 text-[11px] text-ink-faint">
        <span>
          Son : {muted ? 'coupé' : SOUND_LABELS[sound]}
          {muted && sound === 'bloque' ? ' (et bloqué par le navigateur)' : ''}
        </span>

        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setMuted(!muted);
          }}
          aria-pressed={muted}
        >
          {muted ? 'Rétablir le son' : 'Couper le son'}
        </Button>

        {sound === 'indisponible' ? null : (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              // Ce clic **est** le geste que le navigateur attend : la lecture
              // qui suit lève le blocage pour toutes les alertes à venir, et
              // fait entendre à l'opérateur ce qu'il devra reconnaître.
              void sharedChime()
                .play()
                .then(noteSound, () => {
                  noteSound('indisponible');
                });
            }}
          >
            {sound === 'bloque' ? 'Autoriser le son' : 'Écouter le signal'}
          </Button>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {/* Deux vides, deux causes, deux phrases : « rien ne correspond » se
            corrige en relâchant un filtre, « rien à traiter » est une bonne
            nouvelle. */}
        <ListPlaceholder
          state={listState({
            pending: alerts.isPending,
            failed: alerts.isError,
            count: shown.length,
          })}
          loading="Chargement des alertes…"
          failure="Les alertes n’ont pas pu être chargées."
          empty={
            isFiltered(filters)
              ? 'Aucune alerte ne correspond aux filtres.'
              : 'Aucune alerte à traiter.'
          }
          onRetry={() => {
            void alerts.refetch();
          }}
        />

        {shown.length === 0 ? null : (
          <ul className="space-y-1.5">
            {shown.map((alert) => (
              <AlertRow key={alert.id} alert={alert} now={now} />
            ))}
          </ul>
        )}

        {truncated ? (
          <p className="mt-3 text-[11px] text-ink-faint">
            {ALERTS_PAGE_SIZE} alertes affichées, les plus récentes. Affinez les filtres pour
            atteindre les plus anciennes.
          </p>
        ) : null}
      </div>
    </Card>
  );
}
