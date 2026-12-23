'use client';

import { can } from '@sentinel/shared';
import type { Actor } from '@sentinel/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { ACTIVE_ONLY } from '../../lib/alerts/filters';
import { alertKeys, fetchAlerts } from '../../lib/api/alerts';
import { cn } from '../../lib/cn';
import { navigationFor } from '../../lib/nav';
import { useApiClient, useSession } from '../session-provider';
import { Icon } from '../ui/icon';

/**
 * Une entrée est active sur sa page **et sur ses sous-pages** : `/history/abc`
 * doit garder « Historique » allumé. La comparaison stricte laisserait la
 * barre sans repère dès qu'on ouvre un détail.
 */
function isActive(pathname: string, href: string): boolean {
  return href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * Compteur d'alertes actives, sur l'entrée « ALERTES ».
 *
 * Il partage l'**entrée de cache** du bandeau et de la console (`ACTIVE_ONLY`) :
 * une seule requête pour trois affichages, et donc jamais deux comptes
 * différents sur le même écran.
 */
function AlertBadge() {
  const client = useApiClient();
  const user = useSession((state) => state.user);
  const mayRead = user !== null && can(user, 'read', 'alert');

  const alerts = useQuery({
    queryKey: alertKeys.list(ACTIVE_ONLY),
    queryFn: ({ signal }) => fetchAlerts(client, ACTIVE_ONLY, signal),
    enabled: mayRead,
  });

  const count = alerts.data?.alerts.length ?? 0;
  if (count === 0) return null;

  return (
    <span className="ml-auto rounded-[9px] bg-alert px-1.5 font-mono text-[11px] font-semibold text-white">
      {count}
    </span>
  );
}

/**
 * Barre de navigation (design SITAC v2, § Navigation latérale).
 *
 * Neuf entrées dans la maquette, sept ici : « COMMUNICATIONS », « RAPPORTS » et
 * « PARAMÈTRES » n'existent pas dans SENTINEL et les inventer aurait produit
 * trois portes qui ne mènent nulle part. Le tableau de bord, lui,
 * s'ajoute — c'est l'écran que le design décrit.
 *
 * Le filtrage passe par `can()`, jamais par un test de rôle : masquer une entrée
 * n'autorise rien, le serveur reste seul juge (SECURITY.md §3), mais l'interface
 * évite d'afficher une porte qui répondra 403.
 */
export function NavRail({ actor }: { actor: Actor }) {
  const pathname = usePathname();
  const entries = navigationFor(actor);

  return (
    <nav
      aria-label="Navigation principale"
      className="flex min-h-0 flex-col rounded-lg border border-line bg-surface p-2"
    >
      <ul className="flex flex-col gap-0.5">
        {entries.map((entry) => {
          const active = isActive(pathname, entry.href);

          return (
            <li key={entry.href}>
              <Link
                href={entry.href}
                // `aria-current` plutôt que la seule couleur : l'entrée active
                // doit s'annoncer, pas seulement s'éclairer (PRD.md §5).
                aria-current={active ? 'page' : undefined}
                title={entry.hint}
                className={cn(
                  'flex items-center gap-[11px] rounded-md border px-2.5 py-2',
                  'text-[14.5px] font-medium tracking-[1.5px]',
                  active
                    ? 'border-line-strong bg-head text-khaki'
                    : 'border-transparent text-ink-muted hover:bg-raise hover:text-ink',
                )}
              >
                <Icon name={entry.icon} size={17} />
                {entry.label}
                {entry.icon === 'alerts' ? <AlertBadge /> : null}
              </Link>
            </li>
          );
        })}
      </ul>

      {/* Devise et emblème : le design les place en pied de barre, et ils y
          tiennent le rôle d'une plaque — on ne les lit qu'une fois. */}
      <div className="mt-auto border-t border-line px-1.5 pb-2 pt-3.5 text-center">
        <span
          aria-hidden="true"
          className="mx-auto mb-2.5 grid size-[46px] place-items-center rounded-full border-[1.5px] border-khaki text-khaki"
        >
          <Icon name="shield" size={24} strokeWidth={1.6} />
        </span>
        <p className="text-[13px] font-semibold tracking-[2.5px] text-khaki">
          UNIS · FORTS · VICTORIEUX
        </p>
        <p className="mt-0.5 text-[11.5px] tracking-[1.5px] text-ink-faint">
          SAHEL NOTRE NATION, NOTRE MISSION
        </p>
      </div>
    </nav>
  );
}
