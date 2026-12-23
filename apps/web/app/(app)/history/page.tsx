'use client';

import { can } from '@sentinel/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo } from 'react';

import { HistorySelection } from '../../../components/history/history-selection';
import { ReplayBar } from '../../../components/history/replay-bar';
import { StatsPanel } from '../../../components/history/stats-panel';
import { TrackMap } from '../../../components/history/track-map';
import { useApiClient, useSession } from '../../../components/session-provider';
import { Card } from '../../../components/ui/card';
import { ListPlaceholder } from '../../../components/ui/list-placeholder';
import { adminKeys, fetchVehicles } from '../../../lib/api/admin';
import { fetchTrack, historyKeys } from '../../../lib/api/history';
import { REPLAY_TICK_MS, advance, buildTrack, frameAt } from '../../../lib/history/replay';
import { useHistoryUi } from '../../../lib/history/store';
import { listState } from '../../../lib/ui/list-state';

/**
 * Historique et rejeu (TASKS.md 7.10, PRD.md §2 F3).
 *
 * Trois bandes : la **sélection** en haut, la **trace** au milieu, le **rejeu**
 * en bas. La carte occupe tout ce qui reste — c'est elle qu'on regarde — et les
 * deux barres ne s'affichent que lorsqu'elles ont quelque chose à commander.
 *
 * Toute la mécanique de lecture est dans `lib/history/replay.ts`, en fonctions
 * pures : cette page ne fait que battre la mesure. Le battement est de dix par
 * seconde et mesure le temps **réellement** écoulé, jamais la période nominale —
 * un onglet en arrière-plan ou une machine chargée espacent les battements, et
 * compter des périodes ferait prendre du retard au rejeu sur son propre curseur.
 */
export default function HistoryPage() {
  const client = useApiClient();
  const user = useSession((state) => state.user);

  const applied = useHistoryUi((state) => state.applied);
  const playing = useHistoryUi((state) => state.playing);
  const atMs = useHistoryUi((state) => state.atMs);

  /*
   * Le répertoire des véhicules vient de `GET /vehicles`, fermé par
   * `read vehicle`.
   *
   * **C'est le correctif de l'écart signalé en 7.10.** L'écran lisait alors
   * l'instantané de flotte, fermé par `read position` : l'`ANALYSTE` — à qui
   * PRD.md §1 réserve pourtant l'historique — ne pouvait choisir aucun véhicule.
   * La route qui manquait a été écrite avec l'administration (tâche 7.13), et
   * elle rend exactement ce qu'il faut ici : un indicatif et un identifiant,
   * filtrés par la portée, sans rien dire des positions courantes.
   */
  const mayListVehicles = user !== null && can(user, 'read', 'vehicle');

  const directory = useQuery({
    queryKey: adminKeys.vehicles(),
    queryFn: ({ signal }) => fetchVehicles(client, signal),
    enabled: mayListVehicles,
  });

  const track = useQuery({
    queryKey: historyKeys.track(applied?.vehicleId ?? '', applied?.window ?? { from: '', to: '' }),
    queryFn: ({ signal }) =>
      fetchTrack(client, applied?.vehicleId ?? '', applied?.window ?? { from: '', to: '' }, signal),
    enabled: applied !== null,
    // Une trace passée ne change pas : la garder fraîche indéfiniment évite une
    // seconde requête — et une seconde ligne d'audit — au retour sur l'écran.
    staleTime: Number.POSITIVE_INFINITY,
  });

  const points = useMemo(() => track.data?.points ?? [], [track.data]);

  // L'indicatif ne sert qu'au nom de repli d'un export : le serveur nomme
  // lui-même le fichier, et il est le seul à connaître les bornes qu'il a
  // réellement appliquées.
  const vehicle = useMemo(
    () => directory.data?.find((candidate) => candidate.id === applied?.vehicleId) ?? null,
    [directory.data, applied],
  );
  const replay = useMemo(() => buildTrack(points), [points]);

  const frame = useMemo(
    () => (replay === null || atMs === null ? null : frameAt(replay, atMs)),
    [replay, atMs],
  );

  useEffect(() => {
    // Une trace neuve place le curseur à son début. Le cas « hors bornes »
    // couvre le retour sur une fenêtre plus courte : un curseur resté au-delà
    // collerait le marqueur sur la borne d'arrivée sans que rien ne l'explique.
    if (replay === null) return;

    const current = useHistoryUi.getState().atMs;
    if (current === null || current < replay.startMs || current > replay.endMs) {
      useHistoryUi.getState().advanceTo(replay.startMs);
    }
  }, [replay]);

  useEffect(() => {
    if (!playing || replay === null) return;

    const store = useHistoryUi.getState();

    // Relancer la lecture depuis la fin la reprend au début : c'est le geste
    // de quelqu'un qui veut revoir, et laisser le curseur collé à la borne
    // n'aurait produit qu'un bouton sans effet.
    if ((store.atMs ?? replay.startMs) >= replay.endMs) store.advanceTo(replay.startMs);

    let last = Date.now();

    const timer = setInterval(() => {
      const now = Date.now();
      const elapsed = now - last;
      last = now;

      // L'état est relu à chaque battement plutôt que capturé : changer de
      // vitesse en cours de lecture ne doit pas redémarrer la boucle.
      const state = useHistoryUi.getState();
      const next = advance(state.atMs ?? replay.startMs, elapsed, state.speed, replay.endMs);

      state.advanceTo(next.atMs);
      if (next.finished) state.pause();
    }, REPLAY_TICK_MS);

    return () => {
      clearInterval(timer);
    };
  }, [playing, replay]);

  const simplified = track.data?.simplified === true;
  const totalCount = track.data?.totalCount ?? 0;

  return (
    <Card className="h-full">
      <HistorySelection
        vehicles={directory.data ?? []}
        directoryUnavailable={!mayListVehicles}
        directoryFailed={directory.isError}
        loading={track.isFetching}
      />

      {applied === null ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <p className="max-w-sm text-center text-xs text-ink-muted">
            Choisissez un véhicule et une fenêtre, puis chargez la trace.
          </p>
        </div>
      ) : null}

      {/* Rien tant qu'aucune fenêtre n'est demandée : la requête est désactivée,
          donc éternellement « en attente », et annoncer un chargement qui n'a pas
          commencé serait faux. Le vide passe ici de l'encadré d'information à la
          phrase ordinaire de tous les autres écrans (TASKS.md 7.14) : une
          fenêtre sans trame n'est pas une erreur, c'est un véhicule qui n'a rien
          émis — ce qui est en soi une information. */}
      {applied === null ? null : (
        <ListPlaceholder
          state={listState({
            pending: track.isPending,
            failed: track.isError,
            count: replay === null ? 0 : 1,
          })}
          loading="Chargement de la trace…"
          failure="La trace n’a pas pu être chargée."
          empty="Aucune trame dans cette fenêtre."
          onRetry={() => {
            void track.refetch();
          }}
        />
      )}

      {replay !== null && applied !== null ? (
        <div className="flex min-h-0 flex-1">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <p className="shrink-0 border-b border-line px-3 py-1 text-[11px] text-ink-faint">
              <span className="tabular-nums">{points.length}</span> points affichés
              {simplified ? (
                // Ce que l'opérateur regarde, dit sans détour : la différence
                // entre « il a suivi cette route » et « à peu près cette route ».
                <span className="text-warn">
                  {' '}
                  · trace simplifiée pour l’affichage, sur {totalCount} points bruts
                </span>
              ) : (
                <span> · points exacts</span>
              )}
            </p>

            <div className="min-h-0 flex-1">
              <TrackMap points={points} frame={frame} />
            </div>

            {frame === null ? null : <ReplayBar track={replay} frame={frame} />}
          </div>

          {/* Les chiffres à côté de la trace, pas en dessous : on les lit **en
              regardant** le trajet, et un panneau sous la carte aurait volé à
              celle-ci la hauteur dont elle a besoin. */}
          <aside className="flex w-72 min-h-0 shrink-0 flex-col border-l border-line">
            <StatsPanel
              vehicleId={applied.vehicleId}
              window={applied.window}
              callSign={vehicle?.callSign ?? 'vehicule'}
            />
          </aside>
        </div>
      ) : null}
    </Card>
  );
}
