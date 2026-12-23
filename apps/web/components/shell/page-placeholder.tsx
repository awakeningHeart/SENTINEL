/**
 * Jalon d'un écran non encore écrit.
 *
 * Il nomme la tâche de `TASKS.md` qui le remplacera. Une page vide, ou une
 * page qui ment en affichant un cadre sans données, coûte plus cher qu'un
 * message net : le shell de la tâche 7.1 doit pouvoir se parcourir en entier
 * sans qu'on se demande, devant chaque écran, s'il est cassé ou seulement à
 * venir.
 */
export function PagePlaceholder({
  title,
  task,
  body,
}: {
  title: string;
  task: string;
  body: string;
}) {
  return (
    <div className="h-full overflow-auto p-6">
      <div className="max-w-xl space-y-2">
        <h1 className="text-lg font-medium text-ink">{title}</h1>
        <p className="text-sm text-ink-muted">{body}</p>
        <p className="font-mono text-xs text-ink-faint">TASKS.md — tâche {task}</p>
      </div>
    </div>
  );
}
