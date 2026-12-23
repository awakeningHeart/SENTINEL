'use client';

import { ANNOTATION_KINDS, can } from '@sentinel/shared';
import type { AnnotationKind, AnnotationView } from '@sentinel/shared';

import { useAnnotationUi } from '../../lib/annotations/store';
import { cn } from '../../lib/cn';
import { ANNOTATION_KIND_LABELS } from '../../lib/labels';
import { listState } from '../../lib/ui/list-state';
import { ListPlaceholder } from '../ui/list-placeholder';
import { useSession } from '../session-provider';
import { Button } from '../ui/button';

/** Forme du genre, en un caractère : la couleur ne distingue rien ici (PRD.md §5). */
const GLYPH: Record<AnnotationKind, string> = {
  MARKER: '•',
  LINE: '╱',
  AREA: '▱',
};

function AnnotationRow({
  annotation,
  selected,
  onSelect,
}: {
  annotation: AnnotationView;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={cn(
        'w-full rounded px-2 py-1.5 text-left transition-colors',
        selected ? 'bg-accent-soft ring-1 ring-accent' : 'hover:bg-elevated',
      )}
    >
      <span className="flex items-baseline gap-1.5">
        <span aria-hidden="true" className="shrink-0 text-ink-faint">
          {GLYPH[annotation.kind]}
        </span>
        <span className="truncate text-sm text-ink">{annotation.label}</span>
      </span>

      <span className="mt-0.5 flex items-baseline justify-between gap-2 text-[11px]">
        {/* L'auteur, toujours : une image commune est faite de paroles
            attribuées (PRD.md §2 F6). */}
        <span className="truncate text-ink-muted">{annotation.authorName}</span>
        <span className="shrink-0 text-ink-faint">{ANNOTATION_KIND_LABELS[annotation.kind]}</span>
      </span>
    </button>
  );
}

/**
 * Panneau des annotations partagées (TASKS.md 7.12, PRD.md §2 F6).
 *
 * Trois outils, un par genre : un marqueur pour désigner un point, une ligne
 * pour tracer un axe, une surface pour délimiter un secteur. Ce sont les trois
 * que le PRD nomme, et il n'y en a pas de quatrième — une annotation n'est pas
 * un dessin libre, c'est une phrase courte posée sur la carte.
 */
export function AnnotationPanel({
  annotations,
  pending,
  failed,
  onRetry,
}: {
  annotations: readonly AnnotationView[];
  pending: boolean;
  failed: boolean;
  onRetry: () => void;
}) {
  const user = useSession((state) => state.user);
  const visible = useAnnotationUi((state) => state.visible);
  const selectedId = useAnnotationUi((state) => state.selectedId);
  const sketch = useAnnotationUi((state) => state.sketch);
  const toggleVisible = useAnnotationUi((state) => state.toggleVisible);
  const select = useAnnotationUi((state) => state.select);
  const draw = useAnnotationUi((state) => state.draw);

  const mayCreate = user !== null && can(user, 'create', 'annotation');

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <div className="flex items-baseline justify-between gap-2 border-b border-line px-2 py-1.5">
        <h2 className="text-xs font-medium uppercase tracking-wide text-ink-faint">Annotations</h2>
        <span className="font-mono text-[11px] tabular-nums text-ink-faint">
          {annotations.length}
        </span>
      </div>

      <div className="space-y-2 border-b border-line px-2 py-2">
        <label className="flex cursor-pointer items-center gap-2 text-xs text-ink-muted">
          <input
            type="checkbox"
            checked={visible}
            onChange={toggleVisible}
            className="size-3.5 accent-accent"
          />
          Afficher sur la carte
        </label>

        {mayCreate ? (
          <div className="flex flex-wrap gap-1.5">
            {ANNOTATION_KINDS.map((kind) => (
              <Button
                key={kind}
                size="sm"
                variant={sketch?.kind === kind ? 'primary' : 'secondary'}
                aria-pressed={sketch?.kind === kind}
                onClick={() => {
                  draw(kind);
                }}
              >
                {ANNOTATION_KIND_LABELS[kind]}
              </Button>
            ))}
          </div>
        ) : null}

        <p className="text-[11px] leading-snug text-ink-faint">
          {/* Ce que « partagée » veut dire, dit une fois : toute l'unité les voit,
              y compris les sous-unités. */}
          Visibles par toute votre unité et ses sous-unités, avec leur auteur.
        </p>
      </div>

      <ListPlaceholder
        state={listState({ pending, failed, count: annotations.length })}
        loading="Chargement des annotations…"
        failure="Les annotations n’ont pas pu être chargées."
        empty={
          mayCreate
            ? 'Aucune annotation. Posez-en une avec les outils ci-dessus.'
            : 'Aucune annotation dans votre périmètre.'
        }
        onRetry={onRetry}
      />

      <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-1.5">
        {annotations.map((annotation) => (
          <li key={annotation.id}>
            <AnnotationRow
              annotation={annotation}
              selected={annotation.id === selectedId}
              onSelect={() => {
                select(annotation.id);
              }}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}
