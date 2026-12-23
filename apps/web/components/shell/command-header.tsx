'use client';

import type { SessionUser } from '@sentinel/shared';
import { useEffect, useState } from 'react';

import { formatClock, formatLongDate } from '../../lib/format';
import { ROLE_LABELS } from '../../lib/labels';
import { useRealtime } from '../../lib/realtime/store';
import type { LinkStatus } from '../../lib/realtime/store';
import { useSession } from '../session-provider';
import { Button } from '../ui/button';
import { Icon } from '../ui/icon';

/**
 * Emblème national, en dégradé plutôt qu'en image.
 *
 * Trois bandes et un disque : aucun fichier à charger, aucune requête, et le
 * rendu reste net à toute résolution. Un vrai fichier SVG serait préférable le
 * jour où l'écran porte des armoiries — celles-ci ne se dessinent pas en deux
 * dégradés.
 */
function Flag() {
  return (
    <span
      aria-hidden="true"
      className="relative h-11 w-16 shrink-0 overflow-hidden rounded border border-line-strong"
      style={{
        background: 'linear-gradient(180deg,#e05e10 33.4%,#f2ede0 33.4% 66.7%,#0f7038 66.7%)',
      }}
    >
      <span
        className="absolute left-1/2 top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full"
        style={{ background: '#e05e10' }}
      />
    </span>
  );
}

/** Bloc de l'en-tête : un libellé, une valeur, parfois une icône. */
function HeaderCard({
  icon,
  label,
  value,
  valueClassName,
  children,
}: {
  icon?: React.ReactNode;
  label?: string;
  value?: string;
  valueClassName?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex min-h-[52px] items-center gap-2.5 rounded-md border border-line bg-elevated px-3.5 py-1.5">
      {icon}
      {children ?? (
        <span className="flex flex-col leading-[1.15]">
          <span className="text-[12px] tracking-[1.5px] text-ink-muted">{label}</span>
          <span className={`text-[13.5px] font-semibold tracking-[1.5px] ${valueClassName ?? ''}`}>
            {value}
          </span>
        </span>
      )}
    </div>
  );
}

/** Ce que l'opérateur lit sur l'état du lien, et de quelle couleur. */
const LINK_READING: Record<LinkStatus, { text: string; tone: string; stroke: string }> = {
  connecte: { text: 'ÉTABLIE', tone: 'text-accent-hi', stroke: 'text-ok' },
  connexion: { text: 'EN COURS', tone: 'text-warn', stroke: 'text-warn' },
  reconnexion: { text: 'INTERROMPUE', tone: 'text-warn', stroke: 'text-warn' },
  refuse: { text: 'REFUSÉE', tone: 'text-alert', stroke: 'text-alert' },
  inactif: { text: 'HORS LIGNE', tone: 'text-ink-muted', stroke: 'text-idle' },
};

/**
 * En-tête du poste (design SITAC v2, § Header).
 *
 * Trois blocs à droite, et **aucun n'est décoratif**. Le design en proposait un
 * qui affichait « CONNEXION SÉCURISÉE » en dur ; une mention de sécurité qui ne
 * mesure rien est pire qu'absente — elle rassure sans raison. Il porte donc
 * l'état réel du lien temps réel, qui est ce que cet emplacement voulait dire :
 * l'opérateur sait, d'un coup d'œil, si ce qu'il regarde est vivant.
 *
 * L'horloge bat à la seconde. C'est le seul endroit de l'interface qui se
 * rafraîchit aussi vite, et c'est justifié : sur un écran où tous les âges sont
 * relatifs, il faut une heure absolue quelque part.
 */
export function CommandHeader({ user }: { user: SessionUser }) {
  const status = useRealtime((state) => state.status);
  const signOut = useSession((state) => state.signOut);
  const busy = useSession((state) => state.busy);
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    // Posée après le montage, jamais au rendu : l'heure du serveur de rendu
    // n'est pas celle du poste, et les faire diverger produit l'avertissement
    // d'hydratation de React — sur une horloge, il est garanti.
    setNow(Date.now());

    const timer = setInterval(() => {
      setNow(Date.now());
    }, 250);

    return () => {
      clearInterval(timer);
    };
  }, []);

  const link = LINK_READING[status];

  return (
    <header className="flex items-center gap-3.5 rounded-lg border border-line bg-surface px-3.5">
      <Flag />

      <div>
        <h1 className="text-[21px] font-bold leading-[1.05] tracking-[1.5px]">SENTINEL</h1>
        <p className="mt-0.5 text-[13.5px] font-medium tracking-[2.5px] text-khaki">
          SYSTÈME DE COMMANDEMENT ET DE SITUATION
        </p>
      </div>

      <div className="ml-auto flex items-center gap-2.5">
        <HeaderCard>
          <span className="flex flex-col items-center gap-px leading-none">
            <span className="text-[12.5px] tracking-[2px] text-khaki">
              {now === null ? '— — —' : formatLongDate(now)}
            </span>
            {/* `time` porte l'heure lisible ; le titre dit ce qu'elle mesure —
                l'horloge du poste, pas celle du serveur. */}
            <time
              className="font-mono text-[21px] font-semibold leading-[1.1] text-accent-hi"
              title="Heure locale du poste"
            >
              {now === null ? '--:--:--' : formatClock(now)}
            </time>
            <span className="text-[10.5px] tracking-[1.5px] text-ink-faint">HEURE LOCALE</span>
          </span>
        </HeaderCard>

        <HeaderCard
          icon={<Icon name="lock" size={24} strokeWidth={1.8} className={link.stroke} />}
          label="LIAISON"
          value={link.text}
          valueClassName={link.tone}
        />

        <HeaderCard
          icon={<Icon name="user" size={24} strokeWidth={1.8} className="text-khaki" />}
          label={ROLE_LABELS[user.role].toUpperCase()}
          value={user.username.toUpperCase()}
        />

        <Button
          variant="ghost"
          size="md"
          disabled={busy}
          title="Déconnexion"
          aria-label="Déconnexion"
          className="min-h-[52px] w-[52px] border border-line bg-elevated p-0 hover:border-line-strong hover:text-alert"
          onClick={() => {
            void signOut();
          }}
        >
          <Icon name="logout" size={20} strokeWidth={1.8} />
        </Button>
      </div>
    </header>
  );
}
