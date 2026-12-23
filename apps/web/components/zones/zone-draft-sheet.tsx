'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { GeofenceKind, GeofenceView } from '@sentinel/shared';
import { useEffect, useState } from 'react';
// Alias : `KeyboardEvent` tout court désigne déjà l'évènement DOM natif du
// raccourci Échap/Retour arrière plus bas dans ce fichier.
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';

import { createGeofence, geofenceKeys, updateGeofence } from '../../lib/api/geofences';
import { zoneWriteFailure } from '../../lib/geofences/errors';
import { parseLngLat } from '../../lib/geofences/geometry';
import { shapeOf, sketchIssue, verticesOf } from '../../lib/geofences/sketch';
import type { Sketch } from '../../lib/geofences/sketch';
import { useZoneUi } from '../../lib/geofences/store';
import { formatDistance } from '../../lib/format';
import { useApiClient, useSession } from '../session-provider';
import { Alert } from '../ui/alert';
import { Button } from '../ui/button';
import { TextField } from '../ui/text-field';
import { KindChoice } from './kind-choice';

/**
 * Gestes disponibles, selon ce qu'on est en train de tracer.
 *
 * Écrits à l'écran et non appris : un tracé à la souris n'a aucun affordance —
 * rien, sur une carte, n'indique qu'un sommet se supprime en Alt + clic. Sans
 * ces trois lignes, la moitié des outils resterait invisible.
 */
const HINTS: Record<Sketch['tool'], readonly string[]> = {
  polygone: [
    'Cliquez sur la carte pour poser chaque sommet.',
    'Glissez un sommet pour le déplacer, Alt + clic pour le supprimer.',
    'Retour arrière annule le dernier sommet, Échap abandonne le tracé.',
    'Sans souris : saisissez des coordonnées ci-dessous.',
  ],
  cercle: [
    'Premier clic : le centre. Second clic : le rayon.',
    'Retour arrière reprend le geste précédent, Échap abandonne le tracé.',
    'Sans souris : saisissez des coordonnées ci-dessous.',
  ],
  edition: [
    'Glissez un sommet pour le déplacer, Alt + clic pour le supprimer.',
    'Cliquez une poignée creuse pour ajouter un sommet.',
    'Échap abandonne les modifications.',
  ],
};

/**
 * Repli clavier du clic sur la carte : un point se saisit en coordonnées,
 * jamais en pixels (TASKS.md 7.7, audit d'accessibilité de la vue carte).
 *
 * N'existe que pour créer — polygone ou cercle. Reprendre un sommet d'une
 * zone en édition demanderait de savoir lequel parmi trente, ce qu'une simple
 * paire de champs ne dit pas ; cette zone-là reste à la souris pour l'instant.
 *
 * **Le rayon d'un cercle se saisit en mètres, pas en second point.** `Sketch`
 * porte déjà le rayon sous cette forme (`lib/geofences/sketch.ts`) : demander
 * un second couple de coordonnées obligerait l'opérateur à calculer lui-même
 * un point à la bonne distance du centre, quand le nombre qu'il a en tête est
 * justement le rayon.
 */
function CoordinateEntry({ sketch }: { sketch: Sketch }) {
  const point = useZoneUi((state) => state.point);
  const setRadius = useZoneUi((state) => state.setRadius);

  const [lat, setLat] = useState('');
  const [lon, setLon] = useState('');
  const [radiusText, setRadiusText] = useState('');
  const [error, setError] = useState<string | null>(null);

  if (sketch.tool === 'edition') return null;

  const awaitingRadius = sketch.tool === 'cercle' && sketch.center !== null;

  const submitPoint = (): void => {
    const parsed = parseLngLat(lat, lon);
    if (parsed === null) {
      setError('Coordonnées invalides : latitude entre -90 et 90, longitude entre -180 et 180.');
      return;
    }

    setError(null);
    point(parsed);
    setLat('');
    setLon('');
  };

  const submitRadius = (): void => {
    const value = Number(radiusText.trim());
    if (!Number.isFinite(value) || value <= 0) {
      setError('Rayon invalide : un nombre de mètres supérieur à zéro.');
      return;
    }

    setError(null);
    setRadius(value);
  };

  // Entrée valide le champ plutôt que le formulaire : sans ce blocage, la
  // même touche enregistrerait la zone à la place d'ajouter un sommet — le
  // geste que l'opérateur vient de faire disparaîtrait dans un autre.
  const onEnter =
    (submit: () => void) =>
    (event: ReactKeyboardEvent<HTMLInputElement>): void => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      submit();
    };

  return (
    <div className="space-y-1.5 rounded border border-line bg-elevated p-2">
      {awaitingRadius ? (
        <div className="flex items-end gap-1.5">
          <div className="flex-1">
            <TextField
              label="Rayon (m)"
              type="text"
              inputMode="decimal"
              value={radiusText}
              onChange={(event) => {
                setRadiusText(event.target.value);
              }}
              onKeyDown={onEnter(submitRadius)}
            />
          </div>
          <Button size="sm" variant="secondary" onClick={submitRadius}>
            Fixer le rayon
          </Button>
        </div>
      ) : (
        <div className="flex items-end gap-1.5">
          <div className="flex-1">
            <TextField
              label="Latitude"
              type="text"
              inputMode="decimal"
              value={lat}
              onChange={(event) => {
                setLat(event.target.value);
              }}
              onKeyDown={onEnter(submitPoint)}
            />
          </div>
          <div className="flex-1">
            <TextField
              label="Longitude"
              type="text"
              inputMode="decimal"
              value={lon}
              onChange={(event) => {
                setLon(event.target.value);
              }}
              onKeyDown={onEnter(submitPoint)}
            />
          </div>
          <Button size="sm" variant="secondary" onClick={submitPoint}>
            {sketch.tool === 'cercle' ? 'Poser le centre' : 'Ajouter le sommet'}
          </Button>
        </div>
      )}

      {error === null ? null : (
        <p role="alert" className="text-[11px] text-alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** Ce que le tracé pèse, en une ligne : c'est le seul retour chiffré du dessin. */
function summaryOf(sketch: Sketch): string {
  if (sketch.tool === 'cercle') {
    if (sketch.center === null) return 'centre à poser';

    return sketch.radiusM === null ? 'rayon à fixer' : `rayon ${formatDistance(sketch.radiusM)}`;
  }

  const count = verticesOf(sketch).length;

  return count === 1 ? '1 sommet' : `${count} sommets`;
}

/**
 * Panneau du tracé en cours : création d'une zone, ou correction d'un tracé
 * existant (TASKS.md 7.7).
 *
 * Le formulaire vit **à côté** du dessin, jamais après : le nom et le type se
 * saisissent pendant qu'on trace, et le bouton d'enregistrement dit en
 * permanence ce qui manque encore. Une boîte de dialogue ouverte à la fin
 * aurait masqué la carte au moment de vérifier le tracé.
 *
 * Le motif du refus est toujours écrit (`sketchIssue`), jamais réduit à un
 * bouton grisé : un tracé qui se croise se corrige en trois secondes quand on
 * sait qu'il se croise, et se recommence en entier sinon.
 */
export function ZoneDraftSheet({
  sketch,
  edited,
}: {
  sketch: Sketch;
  edited: GeofenceView | null;
}) {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const scope = useSession((state) => state.scope);

  const cancel = useZoneUi((state) => state.cancel);
  const select = useZoneUi((state) => state.select);
  const undo = useZoneUi((state) => state.undo);

  const [name, setName] = useState('');
  const [kind, setKind] = useState<GeofenceKind>('SURVEILLANCE');
  const [global, setGlobal] = useState(false);

  const creating = sketch.tool !== 'edition';
  const issue = sketchIssue(sketch);
  const shape = shapeOf(sketch);

  const save = useMutation({
    async mutationFn(): Promise<GeofenceView> {
      if (shape === null) throw new Error('tracé incomplet');

      if (sketch.tool === 'edition') {
        return updateGeofence(client, sketch.geofenceId, { shape });
      }

      return createGeofence(client, {
        name: name.trim(),
        kind,
        shape,
        // Absent, le serveur rattache la zone à l'unité de son auteur — le cas
        // courant. Explicitement nul, elle vaut pour toute la flotte, ce que
        // seule une portée totale peut demander.
        ...(global ? { unitId: null } : {}),
      });
    },
    onSuccess(zone) {
      void queryClient.invalidateQueries({ queryKey: geofenceKeys.list() });
      cancel();
      // La zone enregistrée devient la zone désignée : on vient de la dessiner,
      // c'est celle qu'on regarde.
      select(zone.id);
    },
  });

  useEffect(() => {
    function onKey(event: KeyboardEvent): void {
      // Les raccourcis ne valent que sur la carte : dans un champ de saisie,
      // Retour arrière efface une lettre et rien d'autre.
      const target = event.target;
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;

      if (event.key === 'Escape') {
        event.preventDefault();
        cancel();
        return;
      }

      if (event.key === 'Backspace' && creating) {
        event.preventDefault();
        undo();
      }
    }

    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, [cancel, undo, creating]);

  /*
   * Ce qui empêche d'enregistrer, en une phrase.
   *
   * Le tracé d'abord, le nom ensuite : tant que la forme ne tient pas debout,
   * réclamer un nom ferait croire que c'est lui qui manque. Un bouton grisé
   * sans motif est la façon la plus sûre de faire recommencer trois fois le
   * même tracé.
   */
  const blocker = issue ?? (creating && name.trim() === '' ? 'Donnez un nom à la zone.' : null);
  const blocked = blocker !== null || save.isPending;

  /** Rien à défaire : aucun sommet posé, ou pas encore de centre. */
  const nothingToUndo =
    sketch.tool === 'cercle' ? sketch.center === null : verticesOf(sketch).length === 0;

  return (
    <form
      className="flex h-full min-h-0 flex-col overflow-y-auto bg-surface"
      onSubmit={(event) => {
        event.preventDefault();
        if (!blocked) save.mutate();
      }}
    >
      <header className="border-b border-line p-2.5">
        <h2 className="text-sm text-ink">
          {creating ? 'Nouvelle zone' : `Tracé de « ${edited?.name ?? 'la zone'} »`}
        </h2>
        <p className="mt-0.5 font-mono text-[11px] text-ink-faint">
          {sketch.tool === 'cercle' ? 'cercle' : 'polygone'} · {summaryOf(sketch)}
        </p>
      </header>

      <div className="space-y-3 p-2.5">
        <ul className="space-y-0.5 text-[11px] leading-snug text-ink-faint">
          {HINTS[sketch.tool].map((hint) => (
            <li key={hint}>{hint}</li>
          ))}
        </ul>

        {creating ? <CoordinateEntry sketch={sketch} /> : null}

        {blocker === null ? null : <Alert tone="info">{blocker}</Alert>}

        {creating ? (
          <>
            <TextField
              label="Nom"
              value={name}
              maxLength={120}
              // Pas de focus automatique : le premier geste est un clic sur la
              // carte, et un curseur posé dans ce champ détournerait Retour
              // arrière — qui doit défaire un sommet, pas une lettre.
              onChange={(event) => {
                setName(event.target.value);
              }}
              placeholder="Berge interdite, PC avancé…"
            />

            <KindChoice value={kind} onChange={setKind} />

            {scope?.all === true ? (
              <label className="flex cursor-pointer items-start gap-2 text-xs text-ink-muted">
                <input
                  type="checkbox"
                  checked={global}
                  onChange={(event) => {
                    setGlobal(event.target.checked);
                  }}
                  className="mt-0.5 size-3.5 shrink-0 accent-accent"
                />
                <span>
                  Zone globale
                  <span className="mt-0.5 block text-[11px] text-ink-faint">
                    {/* La portée d'une zone décide de qui la voit et de qui elle
                        contraint : elle ne se devine pas, elle se dit. */}
                    S’applique à toute la flotte. Sans cela, la zone est rattachée à votre unité.
                  </span>
                </span>
              </label>
            ) : null}
          </>
        ) : null}

        {save.isError ? <Alert tone="error">{zoneWriteFailure(save.error)}</Alert> : null}
      </div>

      <div className="mt-auto flex flex-wrap gap-1.5 border-t border-line p-2.5">
        <Button type="submit" variant="primary" size="sm" disabled={blocked}>
          {save.isPending
            ? 'Enregistrement…'
            : creating
              ? 'Enregistrer la zone'
              : 'Enregistrer le tracé'}
        </Button>

        {creating ? (
          <Button size="sm" variant="ghost" onClick={undo} disabled={nothingToUndo}>
            Annuler le dernier geste
          </Button>
        ) : null}

        <Button size="sm" variant="ghost" onClick={cancel}>
          Abandonner
        </Button>
      </div>
    </form>
  );
}
