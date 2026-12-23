'use client';

import { ANNOTATION_LABEL_MAX, can } from '@sentinel/shared';
import type { AnnotationView } from '@sentinel/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import {
  annotationKeys,
  createAnnotation,
  deleteAnnotation,
  updateAnnotation,
} from '../../lib/api/annotations';
import { geometryOf, sketchIssue } from '../../lib/annotations/sketch';
import type { AnnotationSketch } from '../../lib/annotations/sketch';
import { useAnnotationUi } from '../../lib/annotations/store';
import { ApiError, NetworkError } from '../../lib/api/errors';
import { ANNOTATION_KIND_LABELS } from '../../lib/labels';
import { useApiClient, useSession } from '../session-provider';
import { Alert } from '../ui/alert';
import { Button } from '../ui/button';
import { TextField } from '../ui/text-field';

/**
 * Ce qu'on montre quand une écriture d'annotation échoue.
 *
 * Le 403 mérite sa phrase : c'est le refus le plus probable ici, et il ne vient
 * pas du rôle mais de l'**attribution** — on ne réécrit pas la parole d'un
 * autre. Un « action non autorisée » générique enverrait chercher du côté des
 * permissions, où il n'y a rien à trouver.
 */
function failureOf(error: unknown, verb: 'poser' | 'modifier' | 'retirer'): string {
  if (error instanceof NetworkError) return `Serveur injoignable : rien n’a été enregistré.`;

  if (error instanceof ApiError) {
    if (error.status === 403) {
      return verb === 'modifier'
        ? 'Seul l’auteur peut modifier son annotation.'
        : 'Votre rôle ne permet pas cette action.';
    }
    if (error.status === 404) return 'Cette annotation n’existe plus.';

    return error.message;
  }

  return `Échec inattendu : impossible de ${verb} l’annotation.`;
}

/** Gestes disponibles, écrits à l'écran : un tracé à la souris n'a aucune affordance. */
const HINTS: Record<AnnotationSketch['kind'], readonly string[]> = {
  MARKER: [
    'Cliquez sur la carte pour poser le marqueur.',
    'Un second clic le déplace ; Échap abandonne.',
  ],
  LINE: [
    'Cliquez pour poser chaque point de la ligne.',
    'Glissez un point pour le déplacer, Alt + clic pour le supprimer.',
    'Retour arrière annule le dernier point, Échap abandonne.',
  ],
  AREA: [
    'Cliquez pour poser chaque sommet du contour.',
    'Glissez un sommet pour le déplacer, Alt + clic pour le supprimer.',
    'Retour arrière annule le dernier sommet, Échap abandonne.',
  ],
};

/**
 * Panneau du tracé en cours : la pose d'une annotation (TASKS.md 7.12).
 *
 * Le libellé se saisit **pendant** qu'on trace, comme le nom d'une zone : c'est
 * lui qui fait d'un trait une annotation, et le demander après coup dans une
 * boîte de dialogue masquerait la carte au moment de vérifier ce qu'on vient de
 * dessiner.
 */
export function AnnotationDraftSheet({ sketch }: { sketch: AnnotationSketch }) {
  const client = useApiClient();
  const queryClient = useQueryClient();

  const cancel = useAnnotationUi((state) => state.cancel);
  const select = useAnnotationUi((state) => state.select);
  const undo = useAnnotationUi((state) => state.undo);

  const [label, setLabel] = useState('');
  const [expiresAt, setExpiresAt] = useState('');

  const save = useMutation({
    mutationFn: () => {
      const geometry = geometryOf(sketch);
      if (geometry === null) throw new Error('tracé incomplet');

      /*
       * L'échéance est saisie en heure **locale** et envoyée en UTC, comme les
       * fenêtres d'historique : un champ `datetime-local` ne dit pas son fuseau,
       * et l'envoyer tel quel décalerait l'expiration de l'écart du poste.
       */
      const expiry = expiresAt === '' ? null : new Date(expiresAt);

      return createAnnotation(client, {
        kind: sketch.kind,
        label: label.trim(),
        geometry,
        ...(expiry === null || Number.isNaN(expiry.getTime())
          ? {}
          : { expiresAt: expiry.toISOString() }),
      } as Parameters<typeof createAnnotation>[1]);
    },
    onSuccess(annotation) {
      void queryClient.invalidateQueries({ queryKey: annotationKeys.list() });
      cancel();
      select(annotation.id);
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

      if (event.key === 'Backspace') {
        event.preventDefault();
        undo();
      }
    }

    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, [cancel, undo]);

  const issue = sketchIssue(sketch);
  const blocker = issue ?? (label.trim() === '' ? 'Donnez un libellé à l’annotation.' : null);
  const blocked = blocker !== null || save.isPending;

  return (
    <form
      className="flex h-full min-h-0 flex-col overflow-y-auto bg-surface"
      onSubmit={(event) => {
        event.preventDefault();
        if (!blocked) save.mutate();
      }}
    >
      <header className="border-b border-line p-2.5">
        <h2 className="text-sm text-ink">Nouvelle annotation</h2>
        <p className="mt-0.5 font-mono text-[11px] text-ink-faint">
          {ANNOTATION_KIND_LABELS[sketch.kind].toLowerCase()} · {sketch.points.length} point
          {sketch.points.length > 1 ? 's' : ''}
        </p>
      </header>

      <div className="space-y-3 p-2.5">
        <ul className="space-y-0.5 text-[11px] leading-snug text-ink-faint">
          {HINTS[sketch.kind].map((hint) => (
            <li key={hint}>{hint}</li>
          ))}
        </ul>

        {blocker === null ? null : <Alert tone="info">{blocker}</Alert>}

        <TextField
          label="Libellé"
          value={label}
          maxLength={ANNOTATION_LABEL_MAX}
          onChange={(event) => {
            setLabel(event.target.value);
          }}
          placeholder="Point de rendez-vous, axe de progression…"
        />

        <label className="block space-y-1">
          <span className="block text-xs font-medium text-ink-muted">Expire le (facultatif)</span>
          <input
            type="datetime-local"
            value={expiresAt}
            onChange={(event) => {
              setExpiresAt(event.target.value);
            }}
            className="h-9 w-full rounded border border-line bg-elevated px-3 text-sm text-ink"
          />
          <span className="block text-[11px] text-ink-faint">
            {/* Sans échéance, l'annotation reste jusqu'à ce que quelqu'un la
                retire — bon défaut pour un point de rendez-vous, mauvais pour la
                consigne du jour. */}
            Sans date, elle reste jusqu’à ce que quelqu’un la retire.
          </span>
        </label>

        {save.isError ? <Alert tone="error">{failureOf(save.error, 'poser')}</Alert> : null}
      </div>

      <div className="mt-auto flex flex-wrap gap-1.5 border-t border-line p-2.5">
        <Button type="submit" variant="primary" size="sm" disabled={blocked}>
          {save.isPending ? 'Enregistrement…' : 'Enregistrer'}
        </Button>

        <Button
          size="sm"
          variant="ghost"
          onClick={undo}
          disabled={sketch.points.length === 0 || save.isPending}
        >
          Annuler le dernier point
        </Button>

        <Button size="sm" variant="ghost" onClick={cancel} disabled={save.isPending}>
          Abandonner
        </Button>
      </div>
    </form>
  );
}

/**
 * Fiche d'une annotation désignée.
 *
 * Deux écritures, deux règles distinctes, et l'interface les dit plutôt que de
 * laisser le serveur refuser : **modifier appartient à l'auteur**, parce qu'un
 * libellé réécrit resterait signé de lui ; **retirer** appartient à la portée,
 * parce qu'entretenir l'image commune ne peut pas dépendre de la présence de
 * celui qui a posé le trait.
 */
export function AnnotationSheet({ annotation }: { annotation: AnnotationView }) {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const user = useSession((state) => state.user);
  const select = useAnnotationUi((state) => state.select);

  const [label, setLabel] = useState(annotation.label);
  const [confirming, setConfirming] = useState(false);

  const rename = useMutation({
    mutationFn: (next: string) => updateAnnotation(client, annotation.id, { label: next }),
    onSuccess() {
      void queryClient.invalidateQueries({ queryKey: annotationKeys.list() });
    },
  });

  const remove = useMutation({
    mutationFn: () => deleteAnnotation(client, annotation.id),
    onSuccess() {
      void queryClient.invalidateQueries({ queryKey: annotationKeys.list() });
      select(null);
    },
  });

  const isAuthor = user !== null && user.id === annotation.authorId;
  const mayDelete = user !== null && can(user, 'delete', 'annotation');
  const busy = rename.isPending || remove.isPending;
  const renamed = label.trim() !== '' && label.trim() !== annotation.label;

  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto bg-surface">
      <header className="flex items-start justify-between gap-2 border-b border-line p-2.5">
        <div className="min-w-0">
          <h2 className="truncate text-sm text-ink">{annotation.label}</h2>
          <p className="mt-0.5 text-[11px] text-ink-faint">
            {ANNOTATION_KIND_LABELS[annotation.kind]} · posée par {annotation.authorName}
          </p>
        </div>

        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            select(null);
          }}
          aria-label="Fermer la fiche d’annotation"
        >
          ✕
        </Button>
      </header>

      <div className="space-y-3 p-2.5">
        {annotation.expiresAt === null ? null : (
          <p className="text-[11px] text-ink-muted">
            Expire le {new Date(annotation.expiresAt).toLocaleString('fr-FR')}
          </p>
        )}

        {isAuthor ? (
          <>
            <TextField
              label="Libellé"
              value={label}
              maxLength={ANNOTATION_LABEL_MAX}
              disabled={busy}
              onChange={(event) => {
                setLabel(event.target.value);
              }}
            />

            {renamed ? (
              <div className="flex gap-1.5">
                <Button
                  size="sm"
                  variant="primary"
                  disabled={busy}
                  onClick={() => {
                    rename.mutate(label.trim());
                  }}
                >
                  Enregistrer
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    setLabel(annotation.label);
                  }}
                >
                  Rétablir
                </Button>
              </div>
            ) : null}
          </>
        ) : (
          <p className="text-[11px] leading-snug text-ink-faint">
            {/* Dit avant l'essai plutôt qu'après le refus. */}
            Seul son auteur peut en modifier le libellé. Vous pouvez la retirer de l’image commune.
          </p>
        )}

        {rename.isError ? <Alert tone="error">{failureOf(rename.error, 'modifier')}</Alert> : null}
        {remove.isError ? <Alert tone="error">{failureOf(remove.error, 'retirer')}</Alert> : null}

        {mayDelete ? (
          confirming ? (
            <div className="space-y-1.5 rounded border border-alert/60 bg-alert/10 p-2">
              <p className="text-xs text-alert">
                Retirer « {annotation.label} » de l’image commune ? Tous les postes de l’unité la
                perdront.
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
                  {remove.isPending ? 'Retrait…' : 'Confirmer le retrait'}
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
              Retirer
            </Button>
          )
        ) : null}
      </div>
    </div>
  );
}
