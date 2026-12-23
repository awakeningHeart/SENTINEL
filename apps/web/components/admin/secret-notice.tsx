'use client';

import { useState } from 'react';

import { Button } from '../ui/button';

/**
 * Un secret rendu une seule fois (TASKS.md 7.13).
 *
 * Mot de passe provisoire d'un compte, clé d'un terminal : la base n'en garde
 * qu'un hachage, et aucune route ne permet de les relire. Cet encart est donc
 * **le seul endroit et le seul instant** où ils existent en clair pour un
 * humain.
 *
 * Trois conséquences, toutes visibles à l'écran :
 *
 * - il le **dit** — « ce secret ne sera plus affiché » n'est pas une précaution
 *   de style, c'est la description exacte du système ;
 * - il donne de quoi le **copier** sans le retaper, parce qu'une clé de
 *   quarante-trois caractères recopiée à la main finit par une faute de frappe
 *   que personne ne comprendra à l'autre bout ;
 * - il se **ferme explicitement**, par un geste de l'administrateur. Le faire
 *   disparaître au bout de quelques secondes reviendrait à parier qu'il a fini
 *   de le transmettre.
 *
 * Il est en **ambre et non en rouge** : ce n'est pas une alerte, c'est une
 * consigne — le rouge reste réservé à ce qui appelle une réaction (PRD.md §5).
 */
export function SecretNotice({
  title,
  secret,
  hint,
  onDismiss,
}: {
  title: string;
  secret: string;
  /** Ce qu'il faut en faire, en une phrase. */
  hint: string;
  onDismiss: () => void;
}) {
  const [copied, setCopied] = useState(false);

  return (
    <div className="space-y-2 rounded border border-warn/60 bg-warn/10 p-3">
      <p className="text-xs font-medium text-warn">{title}</p>

      <p className="break-all rounded border border-line bg-elevated px-2 py-1.5 font-mono text-sm text-ink">
        {secret}
      </p>

      <p className="text-[11px] leading-snug text-ink-muted">
        {hint} Ce secret ne sera plus affiché : il n’est conservé nulle part en clair.
      </p>

      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            /*
             * Le presse-papiers peut être refusé — contexte non sécurisé,
             * réglage du navigateur —, et cet échec ne doit pas retirer le
             * secret de l'écran : il reste lisible et recopiable à la main.
             */
            void navigator.clipboard
              ?.writeText(secret)
              .then(() => {
                setCopied(true);
              })
              .catch(() => {
                setCopied(false);
              });
          }}
        >
          {copied ? 'Copié' : 'Copier'}
        </Button>

        <Button size="sm" variant="ghost" onClick={onDismiss}>
          J’ai noté ce secret
        </Button>
      </div>
    </div>
  );
}
